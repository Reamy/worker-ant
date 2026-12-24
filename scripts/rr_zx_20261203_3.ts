/**
 * zx_20261203_3 受控复跑 —— 「队」团队包 v2：可执行团队（工作流模板 + 角色位）。
 *
 * 本轮判据（随批增量落册）：
 *   C-1 `resolveStepPosition` 三态：命中且项目可用 / 角色不存在 / 角色存在但项目未启用；
 *   C-2 `applyStoredTemplateSubtasks`：角色命中落 `position_id` + `position_step.role`；
 *       缺角色回落 + `position_step.missing`；依赖序号照常映射；
 *   C-3 静态：`project.ipc.ts` 模板块引用抽取函数、`task:get` 投影 `positionStep`。
 *
 * 纪律：用生产函数真实现；夹具 DDL 取生产导出（`POSITIONS_DDL`）；轮次由载体派生。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  POSITIONS_DDL,
  createPosition,
  resolveStepPosition,
} from '../apps/worker-ant-desktop/src/main/core/positions.js';
import { POSITION_SKILLS_DDL } from '../apps/worker-ant-desktop/src/main/core/position-skills.js';
import { applyStoredTemplateSubtasks } from '../apps/worker-ant-desktop/src/main/core/template-apply.js';
import {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  buildBundle,
  validateBundle,
} from '../apps/worker-ant-desktop/src/main/core/team-bundle.js';
import { previewTeamBody } from '../apps/worker-ant-desktop/src/main/core/team-library.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const RD = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf-8');
const SELF_ROUND = path.basename(__filename).replace(/^rr_/, '').replace(/\.ts$/, '');

/** 生产同形 `wa_tasks`（列取 database.ts；省略 REFERENCES，行为不依赖外键）。 */
const TASKS_DDL = `
  CREATE TABLE IF NOT EXISTS wa_tasks (
    id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, description TEXT DEFAULT '',
    status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', workflow_config TEXT DEFAULT '{}',
    priority INTEGER DEFAULT 0, depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '',
    source TEXT DEFAULT 'user', acceptance_criteria TEXT DEFAULT '',
    position_id TEXT NOT NULL DEFAULT '', source_ref TEXT DEFAULT '', thread_id TEXT DEFAULT '',
    deadline_at TEXT, permission_scope TEXT, deliverable_format TEXT, aggregate_version INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
  );
`;

const TEMPLATES_DDL = `
  CREATE TABLE IF NOT EXISTS wa_task_templates (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT DEFAULT 'custom',
    description TEXT DEFAULT '', subtasks TEXT DEFAULT '[]', keywords TEXT DEFAULT '[]',
    status TEXT DEFAULT 'active', priority INTEGER DEFAULT 0,
    source TEXT DEFAULT 'user', match_count INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
  );
`;

function makeDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(POSITIONS_DDL);
  d.exec(POSITION_SKILLS_DDL);
  d.exec(TASKS_DDL);
  d.exec(TEMPLATES_DDL);
  return d;
}

function seedPosition(d: DatabaseSync, name: string, bindProjectId?: string): string {
  const r = createPosition(d as never, {
    name,
    category: 'business',
    description: '',
    rules: ['先对账'],
    skills: [],
    knowledge: [],
    mcp: [],
  });
  if (!r.ok) throw new Error(`seed position failed: ${r.message}`);
  if (bindProjectId) {
    d.prepare(
      'INSERT INTO wa_project_positions (project_id, position_id, enabled) VALUES (?, ?, 1)',
    ).run(bindProjectId, r.position.id);
  }
  return r.position.id;
}

function main(): void {
  // ═══ C-1 角色解析三态 ═══════════════════════════════════════════════════
  console.log('\n【C-1】resolveStepPosition：命中 / 不存在 / 未在项目启用');
  {
    const d = makeDb();
    const finId = seedPosition(d, '财务', 'proj-1');
    const unboundId = seedPosition(d, '未绑定岗');
    const hit = resolveStepPosition(d as never, { projectId: 'proj-1', roleName: '财务', fallbackPositionId: 'fb' });
    eq([hit.positionId, hit.stepRole ?? null, hit.missingRole ?? null], [finId, '财务', null],
      'C-1a 命中且项目可用 ⇒ 用角色岗位');
    const missing = resolveStepPosition(d as never, { projectId: 'proj-1', roleName: '不存在', fallbackPositionId: 'fb' });
    eq([missing.positionId, missing.stepRole ?? null, missing.missingRole ?? null], ['fb', null, '不存在'],
      'C-1b 角色不存在 ⇒ 回落 + missingRole');
    const notBound = resolveStepPosition(d as never, { projectId: 'proj-1', roleName: '未绑定岗', fallbackPositionId: 'fb' });
    eq([notBound.positionId, notBound.stepRole ?? null, notBound.missingRole ?? null], ['fb', null, '未绑定岗'],
      'C-1c 岗位存在但项目未启用 ⇒ 回落 + missingRole');
    ok(unboundId !== finId, 'C-1d 两个岗位确为不同行（标本独立）');
    const none = resolveStepPosition(d as never, { projectId: 'proj-1', roleName: '', fallbackPositionId: 'fb' });
    eq([none.positionId, none.stepRole ?? null, none.missingRole ?? null], ['fb', null, null],
      'C-1e 无角色 ⇒ 原样回落');
    d.close();
  }

  // ═══ C-2 模板落行：角色 / 依赖 / 回落 ═══════════════════════════════════
  console.log('\n【C-2】applyStoredTemplateSubtasks：角色命中、依赖映射、缺角色回落');
  {
    const d = makeDb();
    const finId = seedPosition(d, '财务', 'proj-1');
    let n = 0;
    const newId = () => `c${++n}`;
    const r = applyStoredTemplateSubtasks(d as never, {
      parentTaskId: 'parent-1',
      projectId: 'proj-1',
      template: {
        id: 'tpl-1',
        subtasks: [
          { title: 'A', description: '', acceptance_criteria: 'acc-A', position: '财务' },
          { title: 'B', description: '', acceptance_criteria: 'acc-B', dependsOn: [1] },
        ],
      },
      fallbackPositionId: 'fb',
      newId,
    });
    eq([r.created, r.childIds.length, r.refusals.length], [2, 2, 0], 'C-2a 建出两条子任务、无拒因');
    const rows = d
      .prepare("SELECT id, position_id, depends_on, context_json FROM wa_tasks WHERE parent_task_id = 'parent-1' ORDER BY priority DESC")
      .all() as Array<{ id: string; position_id: string; depends_on: string; context_json: string }>;
    eq(rows.map((x) => x.id), ['c1', 'c2'], 'C-2b 按模板序落行');
    const a = JSON.parse(rows[0]!.context_json) as Record<string, unknown>;
    eq([rows[0]!.position_id, (a.position_step as { role?: string } | undefined)?.role], [finId, '财务'],
      'C-2c 角色命中 ⇒ 子任务岗位 = 角色岗位、position_step.role 在场');
    eq((a.position_match as { source?: string } | undefined)?.source, 'step_role',
      'C-2d 来源写 step_role');
    eq(a.position_source, 'explicit', 'C-2e position_source = explicit（既有词表）');
    eq([rows[1]!.position_id, rows[1]!.depends_on], ['fb', 'c1'],
      'C-2f 无角色步回落 fallback；依赖序号映射到真实 id');
    const b = JSON.parse(rows[1]!.context_json) as Record<string, unknown>;
    eq(b.position_step ?? null, null, 'C-2g 无角色步不写 position_step（不编造）');

    // 缺角色：整步回落 + missing 标记
    const d2 = makeDb();
    seedPosition(d2, '财务', 'proj-1');
    let m = 0;
    const r2 = applyStoredTemplateSubtasks(d2 as never, {
      parentTaskId: 'parent-2',
      projectId: 'proj-1',
      template: { id: 'tpl-2', subtasks: [{ title: 'X', description: '', acceptance_criteria: '', position: '不存在' }] },
      fallbackPositionId: 'fb',
      newId: () => `x${++m}`,
    });
    const x = d2.prepare("SELECT position_id, context_json FROM wa_tasks WHERE parent_task_id = 'parent-2'").get() as {
      position_id: string;
      context_json: string;
    };
    const xc = JSON.parse(x.context_json) as Record<string, unknown>;
    eq([r2.created, x.position_id], [1, 'fb'], 'C-2h 缺角色 ⇒ 子任务回落 fallback');
    eq(xc.position_step, { role: '不存在', missing: true }, 'C-2i 缺角色 ⇒ position_step.missing 如实落账');
    d2.close();
    d.close();
  }

  // ═══ C-4 打包：角色覆盖 / 包内校验 / 格式版本 ═══════════════════════════
  console.log('\n【C-4】buildBundle：角色覆盖、包内校验、单步拒、格式版本');
  {
    const d = makeDb();
    const finId = seedPosition(d, '财务', 'proj-1');
    const opsId = seedPosition(d, '运营', 'proj-1');
    const mkTpl = (id: string, name: string, subtasks: unknown[]): void => {
      d.prepare(
        `INSERT INTO wa_task_templates (id, name, category, description, subtasks, keywords)
         VALUES (?, ?, 'report', '', ?, '[]')`,
      ).run(id, name, JSON.stringify(subtasks));
    };
    mkTpl('tpl-1', '双步', [
      { title: 'A', description: '', acceptance_criteria: '' },
      { title: 'B', description: '', acceptance_criteria: '', dependsOn: [1] },
    ]);
    const built = buildBundle(d as never, {
      name: '财务队',
      positionIds: [finId, opsId],
      templateIds: ['tpl-1'],
      templateRoles: { 'tpl-1': ['财务', '运营'] },
    });
    ok(built.ok, 'C-4a 打包成功', built.ok ? '' : `${built.code}: ${built.message}`);
    if (built.ok) {
      eq(built.value.formatVersion, BUNDLE_FORMAT_VERSION, 'C-4b 产出格式版本 = 2');
      const steps = built.value.components.templates[0]!.subtasks as Array<{ position?: string }>;
      eq(steps.map((s) => s.position ?? null), ['财务', '运营'], 'C-4c 角色写进模板副本');
    }
    const badRole = buildBundle(d as never, {
      name: '坏队',
      positionIds: [finId],
      templateIds: ['tpl-1'],
      templateRoles: { 'tpl-1': ['运营', null] },
    });
    eq(!badRole.ok && badRole.code, 'BAD_INPUT', 'C-4d 角色不在本包岗位 ⇒ 拒');
    mkTpl('tpl-2', '单步', [{ title: 'Only', description: '', acceptance_criteria: '' }]);
    const one = buildBundle(d as never, {
      name: '单步队',
      positionIds: [finId],
      templateIds: ['tpl-2'],
      templateRoles: { 'tpl-2': ['财务'] },
    });
    eq(!one.ok && one.code, 'BAD_INPUT', 'C-4e 单步模板带角色 ⇒ 拒');
    mkTpl('tpl-3', '带旧角色', [
      { title: 'A', description: '', acceptance_criteria: '', position: '财务' },
      { title: 'B', description: '', acceptance_criteria: '' },
    ]);
    const cleared = buildBundle(d as never, {
      name: '清角色',
      positionIds: [finId],
      templateIds: ['tpl-3'],
      templateRoles: { 'tpl-3': [null, null] },
    });
    ok(cleared.ok, 'C-4f 清角色打包成功');
    if (cleared.ok) {
      const first = cleared.value.components.templates[0]!.subtasks[0] as Record<string, unknown>;
      ok(!('position' in first), 'C-4g null = 显式清掉原有角色（不残留）');
    }
    const v1 = validateBundle({
      format: BUNDLE_FORMAT,
      formatVersion: 1,
      manifest: { id: 'v1', version: '1.0.0', name: '旧包' },
      components: {
        positions: [],
        templates: [{
          name: 'T',
          subtasks: [
            { title: 'A', description: '', acceptance_criteria: '' },
            { title: 'B', description: '', acceptance_criteria: '' },
          ],
        }],
      },
    });
    ok(v1.ok, 'C-4h v1 旧包仍可解析（无角色位）');
    const v4 = validateBundle({ format: BUNDLE_FORMAT, formatVersion: 4 });
    eq(!v4.ok && v4.code, 'BAD_VERSION', 'C-4i 不认识的格式版本 ⇒ 拒');
    d.close();
  }

  // ═══ C-5 预览：工作流节（步骤 ← 角色 / 依赖）═════════════════════════════
  console.log('\n【C-5】previewTeamBody：工作流节列出角色与依赖');
  {
    const bundle = {
      format: BUNDLE_FORMAT,
      formatVersion: BUNDLE_FORMAT_VERSION,
      manifest: { id: 'team-1', version: '1.0.0', name: '财务队', description: '', requires: { mcpServers: ['mcp-a'] } },
      components: {
        positions: [],
        templates: [{
          name: '双步', category: 'report', description: '', keywords: [],
          subtasks: [
            { title: 'A', description: '', acceptance_criteria: '', position: '财务' },
            { title: 'B', description: '', acceptance_criteria: '', position: '运营', dependsOn: [1] },
          ],
        }],
      },
    };
    const pv = previewTeamBody('bundle', '财务队', bundle as unknown as Record<string, unknown>);
    const wf = pv.sections.find((s) => s.label.startsWith('工作流'));
    ok(!!wf, 'C-5a 预览含工作流节', pv.sections.map((s) => s.label).join(' / '));
    ok(
      !!wf && wf.content.includes('1. A ← 财务') && wf.content.includes('2. B ← 运营（依赖 #1）'),
      'C-5b 逐步列出角色与依赖',
      wf?.content,
    );
    ok(wf?.content.includes('继承/自动') === false, 'C-5c 有角色时不写「继承/自动」');
  }

  // ═══ C-3 接线静态断言 ═══════════════════════════════════════════════════
  console.log('\n【C-3】接线：模板块引用抽取函数；task:get 投影 positionStep');
  {
    const ipc = stripKeepingLines(RD(`${A}/src/main/ipc/project.ipc.ts`)).join('\n');
    ok(/applyStoredTemplateSubtasks\(/.test(ipc), 'C-3a task:create 模板块引用 applyStoredTemplateSubtasks');
    ok(/positionStep/.test(ipc), 'C-3b task:get 投影 positionStep');
    const pos = stripKeepingLines(RD(`${A}/src/main/core/positions.ts`)).join('\n');
    ok(/export function resolveStepPosition/.test(pos), 'C-3c 角色解析唯一实现 resolveStepPosition 在册');
    const labels = stripKeepingLines(RD(`${A}/src/main/core/position-match-labels.ts`)).join('\n');
    ok(/step_role/.test(labels), 'C-3d step_role 人话名在册');
    const teamIpc = stripKeepingLines(RD(`${A}/src/main/ipc/team.ipc.ts`)).join('\n');
    ok(/team:bundleTemplateSteps/.test(teamIpc), 'C-3e 模板步骤读取通道在册');
    const lib = stripKeepingLines(RD(`${A}/renderer/src/lib/ipc.ts`)).join('\n');
    ok(/bundleTemplateSteps/.test(lib), 'C-3f 渲染层步骤读取出口在册');
    const page = stripKeepingLines(RD(`${A}/renderer/src/pages/TeamLibraryPage.tsx`)).join('\n');
    ok(/启用岗位/.test(page) && /positionsApi\.projectToggle/.test(page), 'C-3g 已装行可启用岗位到项目');
    const deps = stripKeepingLines(RD(`${A}/renderer/src/components/task/TaskDepsCard.tsx`)).join('\n');
    ok(/工作流角色/.test(deps), 'C-3h 任务详情显示工作流角色');
    const detail = stripKeepingLines(RD(`${A}/renderer/src/pages/TaskDetailPage.tsx`)).join('\n');
    ok(/positionStep/.test(detail), 'C-3i 任务详情投影 positionStep');
    const teamLib = stripKeepingLines(RD(`${A}/src/main/core/team-library.ts`)).join('\n');
    ok(/工作流（模板/.test(teamLib), 'C-3j 预览工作流节在册');
    const bundleSrc = stripKeepingLines(RD(`${A}/src/main/core/team-bundle.ts`)).join('\n');
    ok(!/bundlePreviewSections/.test(bundleSrc), 'C-3k 预览二源 bundlePreviewSections 已删');
  }

  // ═══ S 哑雷自检 + build 钉 ═════════════════════════════════════════════
  console.log('\n【S】哑雷自检 + build 钉（派生核对，不写轮次字面量）');
  {
    const selfLines = stripKeepingLines(RD(`scripts/${path.basename(__filename)}`)).join('\n');
    const selfPins = [...selfLines.matchAll(/(?<![A-Za-z0-9_])(?:build:\s*|ROUND\s*=\s*|includes\()'(zx_[0-9_]+)'/g)];
    ok(selfPins.length === 0, 'S1 本文件零 build 轮次字面量（G-6）', selfPins.map((x) => x[1]).join(',') || '0 处');
    ok(/zx_\d{8}/.test(SELF_ROUND) && fs.existsSync(path.join(root, `plans/improve/${SELF_ROUND}.md`)),
      'S2 ★方向性自指：本轮方案文件在场', `plans/improve/${SELF_ROUND}.md`);
    ok(fs.existsSync(path.join(root, `scripts/rr_${SELF_ROUND}.ts`)), 'S3 本套件在册');
    checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
  }
}

main();
console.log(`\n${fail === 0 ? '✅' : '❌'} rr_${SELF_ROUND}: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
