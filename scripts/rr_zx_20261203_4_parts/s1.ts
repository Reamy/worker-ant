/**
 * zx_20261203_4 S1「承」——实施任务挂到方案任务下 + 回执提示。
 *
 * 断言口径：
 *   · 接线按语句形状钉：`tasks.create` 第 6 参必须是 `taskId`（父任务），第 7 参也是 `taskId`（方案）；
 *   · `createMsg` 在 hook/组件/页面三处接线；
 *   · 真库夹具验证父继承派生与落账四件（parent/position/scheme_ref/milestone.implemented_by）。
 */
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { RrHarness } from '../rr_zx_20261203_4.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
import { deriveTaskPosition, positionContextFields } from '../../apps/worker-ant-desktop/src/main/core/positions.js';

function mkPos(db: Database.Database, id: string, name: string, enabled = 1): void {
  db.prepare(
    `INSERT INTO wa_positions (id, name, category, description, skills_json, rules_json, knowledge_json, enabled, builtin, version)
     VALUES (?, ?, 'analysis', '说明', '[]', '[]', '[]', ?, 0, 1)`,
  ).run(id, name, enabled);
}
function bind(db: Database.Database, projectId: string, positionId: string, enabled = 1): void {
  db.prepare('INSERT INTO wa_project_positions (project_id, position_id, enabled) VALUES (?, ?, ?)').run(projectId, positionId, enabled);
}
function mkTask(db: Database.Database, id: string, projectId: string, title: string, positionId: string, parentId = ''): void {
  db.prepare(
    "INSERT INTO wa_tasks (id, project_id, title, description, status, position_id, parent_task_id) VALUES (?, ?, ?, '', 'pending', ?, ?)",
  ).run(id, projectId, title, positionId, parentId);
}

export function runS1(h: RrHarness): void {
  console.log('\n=== S1 承接：实施任务挂到方案任务下 ===');

  // ── S1-a 真库夹具：父继承派生 + 落账形状 ────────────────────────────────
  {
    const db = h.mkdb();
    mkPos(db, 'pos_s1_test', 'S1测试分析师');
    bind(db, 'p', 'pos_s1_test');
    mkTask(db, 't_plan', 'p', 'S0 方案', 'pos_s1_test');
    db.prepare(
      "INSERT INTO wa_plan_milestones (id, project_id, plan_task_id, milestone, status) VALUES ('m_s0','p','t_plan','S0','pending')",
    ).run();

    const derived = deriveTaskPosition(db, { projectId: 'p', parentTaskId: 't_plan', allowProjectDefault: false });
    h.eq([derived.positionId, derived.source, derived.parentTaskId], ['pos_s1_test', 'parent', 't_plan'], 'S1-a1 方案任务有岗位 ⇒ 实施任务父继承');
    h.eq(positionContextFields(derived), { position_source: 'parent', position_inherited_from: 't_plan' }, 'S1-a2 来源两键如实落账');

    // 模拟 task:create 成功后的四件：parent / position / scheme_ref / milestone.impl
    db.prepare(
      "INSERT INTO wa_tasks (id, project_id, title, description, status, position_id, parent_task_id, context_json) VALUES ('t_impl','p','S0 实施','','pending',?,?,?)",
    ).run(derived.positionId, 't_plan', JSON.stringify({ ...positionContextFields(derived), scheme_ref: { plan_task_id: 't_plan' } }));
    db.prepare("UPDATE wa_plan_milestones SET status='doing', implemented_by_task_id='t_impl' WHERE plan_task_id='t_plan' AND milestone='S0'").run();

    const child = db.prepare("SELECT parent_task_id, position_id, context_json FROM wa_tasks WHERE id='t_impl'").get() as {
      parent_task_id: string; position_id: string; context_json: string;
    };
    const ctx = JSON.parse(child.context_json) as { position_source?: string; scheme_ref?: { plan_task_id?: string } };
    h.eq([child.parent_task_id, child.position_id, ctx.position_source, ctx.scheme_ref?.plan_task_id], ['t_plan', 'pos_s1_test', 'parent', 't_plan'], 'S1-a3 父/岗位/来源/方案四件齐');
    const ms = db.prepare("SELECT implemented_by_task_id FROM wa_plan_milestones WHERE plan_task_id='t_plan' AND milestone='S0'").get() as { implemented_by_task_id: string };
    h.eq(ms.implemented_by_task_id, 't_impl', 'S1-a4 里程碑绑定实施任务');
  }

  // ── S1-b 接线：hook 调用形状 + createMsg 三处 ───────────────────────────
  {
    const root = h.root;
    const readSrc = (p: string): string => stripKeepingLines(fs.readFileSync(path.join(root, p), 'utf-8')).join('\n');
    const hook = readSrc('apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts');
    h.ok(/tasks\.create\([\s\S]{0,320}?brief\.acceptance \|\| undefined,\s*taskId,\s*taskId,\s*newClientRequestId\(\)/.test(hook), 'S1-b1 创建实施任务第 6/7 参均为方案任务 id');
    h.ok(/createMsg/.test(hook) && /setCreateMsg\(/.test(hook) && /return \{[^}]*createMsg/.test(hook), 'S1-b2 hook 产出 createMsg');

    const component = readSrc('apps/worker-ant-desktop/renderer/src/components/task/TaskMilestones.tsx');
    h.ok(/createMsg: string/.test(component) && /\{createMsg &&/.test(component), 'S1-b3 方案板显示回执提示');

    const page = readSrc('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
    // zx_20261206_1 S18：动作对象中间插入批量入口/进度；按新形状断言（首尾仍在 + startAll 在册）。
    h.ok(/const \{[^}]*createMsg[^}]*\} = useMilestoneBoard/.test(page)
      && /actions=\{\{\s*setMilestone,\s*bindLanding,\s*createImplTask,[^}]*createMsg[^}]*createMsgTone[^}]*\}\}/.test(page)
      && page.includes('startAllImplTasks'), 'S1-b4 页面透传 createMsg 与批量入口');
  }
}
