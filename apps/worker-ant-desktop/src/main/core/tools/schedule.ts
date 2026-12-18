/**
 * zx_20261217_2 S1（周易·变通趣时 / 孙子·先胜后战 / 道德经·少则得）：**定时任务工具面**——Agent 可建、可查、可停计划。
 *
 * 定性（方案 §4.2）：让 Agent 在执行任务时能「给自己排班」——三件工具把计划写进 `wa_schedules`，
 *   由既有触发器 `schedule-trigger.ts` 到点落 `source='cron'` 的任务行。**不新增执行器、不新增表、不新增第二套校验。**
 *
 * 与 `core/tools/*.ts` 同形：**不靠隐式闭包**——`db` / `taskId` / `projectId` 全部经 `ToolDeps` 显式注入，
 *   在 `agent-executor.ts` 的 `buildTools` 装配点展开 `scheduleTools(deps)`。
 *
 * 五条纪律：
 *   ① **校验唯一真源**：入参先过 `validateScheduleDraft`（`schedule-store.ts`），非法回
 *      `{ error: { code: 'SCHEDULE_INVALID_INPUT', message } }`，**不落坏行**；本文件不写第二套 cron/interval 判据。
 *   ② **数量闸**：每项目 `enabled=1` 的计划上限 `SCHEDULE_MAX_ACTIVE_PER_PROJECT`（一处定义），超限回可读错误（含当前计数）。
 *   ③ **幂等闸**：`dedupe_key = sha1(prompt|kind|cron|intervalSeconds|timezone|projectId)`（`scheduleDedupeKey`），
 *      同键已有行 ⇒ 返回既有计划（不重复建）；列与部分唯一索引早已存在，本处只补写口，**不另建索引/表**。
 *   ④ **高危内容不自动启用**：`schedule-risk.ts` 命中 ⇒ 强制 `enabled=false` 落草稿，返回 `requires_approval: true`
 *      与一句指引；是否启用交给授权台 / 桌面端二次确认（建计划本身仍是 `permissionLevel: 'normal'`，不抬权限级别）。
 *   ⑤ **留痕**：`schedule.created` / `schedule.cancelled` 经 `audit-log.ts` 的 `recordAudit` 落 `wa_audit_events`
 *      （团队审计视图「谁在什么时候改了什么」读的正是这本账；`audit-log.ts` 的既有写法即此，不另写 `wa_event_log`）。
 *
 * Token 预算（方案 §4.2 第 6 点）：三件 schema 合计控制在 ~800 字符内；rr 断言装配后 `toolsChars` 增量 < 1000。
 */
import { jsonSchema } from 'ai';
import type { ToolDeps } from './deps.js';
import { recordAudit } from '../audit-log.js';
import { SCHEDULE_HIGH_RISK_GUIDANCE, assessScheduleRisk } from '../schedule-risk.js';
import {
  ScheduleInputError,
  createSchedule,
  listSchedules,
  resolveScheduleProject,
  scheduleDedupeKey,
  toggleSchedule,
  validateScheduleDraft,
  type ScheduleDb,
  type ScheduleView,
} from '../schedule-store.js';

/**
 * 数量闸（方案 §4.2 第 3 点）：每项目 `enabled=1` 的计划上限。**一处定义**，rr 可断言；
 * 超限回可读错误（含当前计数），不静默截断。
 */
export const SCHEDULE_MAX_ACTIVE_PER_PROJECT = 20;

/** 三件工具名（rr / 收窄断言 / 审计共用同一份字面量）。 */
export const SCHEDULE_TOOL_NAMES = ['schedule_create', 'schedule_list', 'schedule_cancel'] as const;

/** 统一错误信封（与 `schedule.ipc.ts` 的 `fail()` 同形：`{ error: { code, message } }`）。 */
function fail(code: string, message: string): string {
  return JSON.stringify({ error: { code, message } });
}

/** 审计旁账：永不抛（`recordAudit` 自身不抛；此处再兜一层，主动作不因旁账失败而变）。 */
function audit(deps: ToolDeps, action: 'schedule.created' | 'schedule.cancelled', detail: Record<string, unknown>): void {
  try {
    recordAudit(deps.db as never, {
      actorKind: 'local',
      actorRef: deps.taskId,
      action,
      targetType: 'schedule',
      targetId: String(detail.schedule_id ?? ''),
      detail,
    });
  } catch {
    /* 审计失败不阻断动作 */
  }
}

/** `schedule_list` 的裁剪视图（方案 §4.2 第 1 点钉死的字段集；不把整行 30 列都塞给模型）。 */
function trimView(v: ScheduleView): Record<string, unknown> {
  return {
    id: v.id,
    title: v.title,
    prompt: v.prompt,
    kind: v.kind,
    cron: v.cron,
    interval: v.interval_seconds,
    next_run_at: v.next_run_at,
    last_run_at: v.last_run_at,
    enabled: v.enabled,
    last_task: v.last_task,
  };
}

/** `schedule_create` 入参（与 `ScheduleCreateInput` 同形；`dedupeKey` 由工具面自己算，不对模型暴露）。 */
interface ScheduleCreateArgs {
  prompt: string;
  title?: string;
  acceptance?: string;
  kind?: 'cron' | 'interval' | 'once' | string;
  cron?: string;
  intervalSeconds?: number;
  runAt?: string;
  timezone?: string;
  projectId?: string;
  positionId?: string;
  priority?: number;
  enabled?: boolean;
}

export function scheduleTools(deps: ToolDeps) {
  const { db, taskId, projectId: ctxProjectId } = deps;
  const sdb = db as unknown as ScheduleDb;

  return {
    schedule_create: {
      description: '建定时计划（到点自动落任务；高危只建草稿待授权）',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          prompt: { type: 'string' },
          title: { type: 'string' },
          acceptance: { type: 'string' },
          kind: { type: 'string', enum: ['cron', 'interval', 'once'] },
          cron: { type: 'string' },
          intervalSeconds: { type: 'number' },
          runAt: { type: 'string' },
          timezone: { type: 'string' },
          projectId: { type: 'string' },
          positionId: { type: 'string' },
          priority: { type: 'number' },
          enabled: { type: 'boolean', description: '高危强制 false' },
        },
        required: ['prompt'],
      }),
      execute: async (args: ScheduleCreateArgs) => {
        // ① 校验（唯一真源）——非法直接回错，不碰库。
        const verdict = validateScheduleDraft(args);
        if (!verdict.ok) return fail('SCHEDULE_INVALID_INPUT', verdict.error);

        // ② 定项目 + 幂等键（键按归一后的草稿算，空格/写法差异不会算成两个计划）。
        const wantProject = String(args.projectId ?? '').trim() || String(ctxProjectId ?? '').trim();
        const projectId = resolveScheduleProject(sdb, wantProject);
        if (!projectId) return fail('SCHEDULE_INVALID_INPUT', '没有可用项目：请先创建项目，到点计划才有处落任务');
        const timezone = String(args.timezone ?? '').trim();
        const dedupeKey = scheduleDedupeKey({
          prompt: verdict.prompt,
          kind: verdict.kind,
          cron: verdict.cron,
          intervalSeconds: verdict.intervalSeconds,
          timezone,
          projectId,
        });
        const risk = assessScheduleRisk(verdict.prompt);
        const existing = sdb
          .prepare('SELECT id, enabled FROM wa_schedules WHERE dedupe_key = ?')
          .get(dedupeKey) as { id?: string; enabled?: number } | undefined;
        if (existing?.id) {
          // 同键已有行（启用或停用）⇒ 返回既有计划，不重复建（唯一索引也不允许第二条）。
          //   停用的既有行**不自动启用**（可能是高危草稿或用户主动停的）——启用交给授权台 / 桌面端。
          return JSON.stringify({
            id: existing.id,
            status: 'existing',
            dedupe: 'existing',
            enabled: Number(existing.enabled ?? 0) ? 1 : 0,
            ...(risk.highRisk ? { requires_approval: true, guidance: SCHEDULE_HIGH_RISK_GUIDANCE } : {}),
          });
        }

        // ③ 高危内容不自动启用：命中 ⇒ 强制草稿。
        const wantEnabled = risk.highRisk ? false : args.enabled !== false;

        // ④ 数量闸：只对「建出来就启用」的计划计；停用草稿不占额度。
        if (wantEnabled) {
          const n = (
            sdb.prepare('SELECT COUNT(*) AS c FROM wa_schedules WHERE project_id = ? AND enabled = 1').get(projectId) as { c?: number }
          )?.c;
          const count = Number(n ?? 0);
          if (count >= SCHEDULE_MAX_ACTIVE_PER_PROJECT) {
            return fail(
              'SCHEDULE_LIMIT_REACHED',
              `本项目启用中的定时计划已达上限 ${SCHEDULE_MAX_ACTIVE_PER_PROJECT} 条（当前 ${count} 条）；请先停用不再需要的计划再新建`,
            );
          }
        }

        // ⑤ 落库（createSchedule 内部再过一次同一把尺；抛 ScheduleInputError ⇒ 回错不落坏行）。
        try {
          const view = createSchedule(sdb, { ...args, projectId, timezone, enabled: wantEnabled, dedupeKey });
          audit(deps, 'schedule.created', {
            schedule_id: view.id,
            task_id: taskId,
            project_id: projectId,
            prompt: view.prompt.slice(0, 80),
            kind: view.kind,
            enabled: view.enabled,
            ...(risk.highRisk ? { risk_hits: risk.hits.map((h) => h.category) } : {}),
          });
          return JSON.stringify({
            id: view.id,
            status: 'created',
            kind: view.kind,
            enabled: view.enabled,
            next_run_at: view.next_run_at,
            ...(risk.highRisk
              ? { requires_approval: true, guidance: SCHEDULE_HIGH_RISK_GUIDANCE, risk_hits: risk.hits.map((h) => h.label) }
              : {}),
          });
        } catch (e) {
          if (e instanceof ScheduleInputError) return fail(e.code, e.message);
          // 并发下被唯一索引拦下（同键刚被别处建了）⇒ 如实回既有行，不把约束错误抛给模型。
          if (/UNIQUE constraint/i.test((e as Error)?.message ?? '')) {
            const hit = sdb.prepare('SELECT id, enabled FROM wa_schedules WHERE dedupe_key = ?').get(dedupeKey) as
              | { id?: string; enabled?: number }
              | undefined;
            if (hit?.id) {
              return JSON.stringify({ id: hit.id, status: 'existing', dedupe: 'existing', enabled: Number(hit.enabled ?? 0) ? 1 : 0 });
            }
          }
          throw e;
        }
      },
    },

    schedule_list: {
      description: '列出定时计划（可按启用态/项目过滤）',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          enabled: { type: 'boolean' },
          projectId: { type: 'string' },
          limit: { type: 'number' },
        },
        required: [],
      }),
      execute: async (args: { enabled?: boolean; projectId?: string; limit?: number }) => {
        let items = listSchedules(sdb);
        if (typeof args?.enabled === 'boolean') items = items.filter((s) => (s.enabled === 1) === args.enabled);
        const pid = String(args?.projectId ?? '').trim();
        if (pid) items = items.filter((s) => s.project_id === pid);
        const limit = Math.min(Math.max(Math.trunc(Number(args?.limit) || 20), 1), 100);
        const rows = items.slice(0, limit).map(trimView);
        return JSON.stringify({ count: items.length, items: rows });
      },
    },

    schedule_cancel: {
      description: '停用定时计划（软停用，保留历史）',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          id: { type: 'string', description: '计划 id' },
          reason: { type: 'string' },
        },
        required: ['id'],
      }),
      execute: async (args: { id: string; reason?: string }) => {
        const id = String(args?.id ?? '').trim();
        if (!id) return fail('SCHEDULE_INVALID_INPUT', '缺少计划 id');
        try {
          const view = toggleSchedule(sdb, id, false);
          if (!view) return fail('SCHEDULE_NOT_FOUND', `计划不存在：${id}`);
          audit(deps, 'schedule.cancelled', {
            schedule_id: id,
            task_id: taskId,
            prompt: view.prompt.slice(0, 80),
            reason: String(args?.reason ?? '').slice(0, 200),
          });
          return JSON.stringify({ id, status: 'cancelled', enabled: view.enabled });
        } catch (e) {
          // 非 generic 行（项目 cron / 岗位例行）⇒ 既有错误原文透传（「请在项目或岗位页面管理」）。
          if (e instanceof ScheduleInputError) return fail(e.code, e.message);
          throw e;
        }
      },
    },
  };
}
