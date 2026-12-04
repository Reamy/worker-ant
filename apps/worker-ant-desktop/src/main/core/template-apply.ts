/**
 * zx_20261203_3「队」：**存储模板 → 子任务行**的唯一落行实现（从 `task:create` 的模板块抽出）。
 *
 * 为什么单独成件：`project.ipc.ts` 的模板块是团队包模板**唯一**的生产应用路径；把它抽成
 * 零 electron 的纯函数，rr 才能用真库直接跑「角色位 → 子任务岗位」这条链，而不是测一条
 * 团队包永远走不到的路。
 *
 * 行为与抽取前逐字一致（同一 SQL、同一广度闸、同一 `decomposePriority`、同一依赖序号解析），
 * 只多两件事：
 *   · 每步按 `position`（岗位名）解析角色；解析不到/项目未启用 ⇒ 回落 `fallbackPositionId`；
 *   · 命中写 `position_step.role`，回落写 `position_step.{role,missing}`，供任务详情显示。
 *
 * ⚠ **角色必须属于本包**在 `buildBundle` 一侧校验；本函数只负责落行，不做包内包含性检查。
 */
import { randomUUID } from 'node:crypto';
import { childBreadthRefusal, decomposePriority, type AccountingDb } from './task-accounting.js';
import { resolveIndexDeps } from './dep-graph.js';
import { positionContextFields, resolveStepPosition, type PositionReadDb } from './positions.js';

export interface StoredTemplateStep {
  title: string;
  description: string;
  acceptance_criteria: string;
  /** 团队工作流角色位（岗位名）；空/缺省 = 继承或默认。 */
  position?: string;
  dependsOn?: unknown;
}

export interface ApplyStoredTemplateOpts {
  parentTaskId: string;
  projectId: string;
  template: { id: string; subtasks: StoredTemplateStep[] };
  /** 既有派生岗位（父继承 / 项目默认 / 无）。 */
  fallbackPositionId: string;
  /** 测试注入 id 生成器；生产缺省 randomUUID。 */
  newId?: () => string;
}

export interface ApplyStoredTemplateResult {
  created: number;
  childIds: string[];
  /** 建不下的真因（广度闸）；建满为空。 */
  refusals: string[];
}

/** 落行所需的最小库接口（可脱 better-sqlite3，rr 用 node:sqlite 直跑）。 */
export interface TemplateApplyDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): unknown;
  };
}

export function applyStoredTemplateSubtasks(
  db: TemplateApplyDb,
  opts: ApplyStoredTemplateOpts,
): ApplyStoredTemplateResult {
  const newId = opts.newId ?? (() => randomUUID());
  const steps = Array.isArray(opts.template?.subtasks) ? opts.template.subtasks : [];
  const childIds = steps.map(() => newId());
  const createdIds: string[] = [];
  const refusals: string[] = [];
  const fallback = String(opts.fallbackPositionId ?? '').trim();

  for (let i = 0; i < steps.length; i++) {
    // 广度闸：先查在途（与 `task:create` 抽取前同一句、同一处真源）。
    const refusal = childBreadthRefusal(db as unknown as AccountingDb, opts.parentTaskId);
    if (refusal) {
      refusals.push(refusal);
      break;
    }
    const step = steps[i]!;
    const childId = childIds[i]!;
    // 依赖：同批序号 → 真实 id；自身序号在建行前滤掉（自环）。
    const depIds = resolveIndexDeps(step.dependsOn, childIds, childId);
    const resolved = resolveStepPosition(db as unknown as PositionReadDb, {
      projectId: opts.projectId,
      roleName: step.position,
      fallbackPositionId: fallback,
    });
    const hit = !!resolved.stepRole;
    const source = hit
      ? ({ positionId: resolved.positionId, source: 'explicit' as const } as const)
      : ({
          positionId: fallback,
          source: fallback ? ('parent' as const) : ('none' as const),
          ...(fallback ? { parentTaskId: opts.parentTaskId } : {}),
        } as const);
    const ctx: Record<string, unknown> = {
      depth: 1,
      auto_decomposed: true,
      parent_task_id: opts.parentTaskId,
      template: opts.template.id,
      ...positionContextFields(source),
      ...(hit
        ? {
            position_match: { source: 'step_role', step: resolved.stepRole },
            position_step: { role: resolved.stepRole },
          }
        : resolved.missingRole
          ? {
              position_match: { step_role_missing: resolved.missingRole },
              position_step: { role: resolved.missingRole, missing: true },
            }
          : {}),
    };
    db.prepare(
      'INSERT INTO wa_tasks (id, project_id, title, description, status, priority, context_json, parent_task_id, source, acceptance_criteria, depends_on, position_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      childId,
      opts.projectId,
      step.title,
      step.description,
      'pending',
      decomposePriority(steps.length, i),
      JSON.stringify(ctx),
      opts.parentTaskId,
      'template',
      step.acceptance_criteria || '',
      depIds,
      resolved.positionId,
    );
    createdIds.push(childId);
  }

  return { created: createdIds.length, childIds: createdIds, refusals };
}
