/**
 * zx_20261207_4「折·板」受控回归。
 *
 * A S1 折叠箭头归本层：`FoldHead` 不再用祖先组 `group-open/fold`，改 `fold-arrow` +
 *   `details[open] > summary .fold-arrow`（直接子级锚定，嵌套 details 互不影响）。
 * B S2 反向实施者解析：先认本板后代 / 显式 scheme_ref；多板同号不猜；单板旧启发式不回归。
 * C S2 跨板同名自愈：只回退「它板同号也以同一任务为实现者」的 done 行，人工别处链接不动。
 * D 接线：回填把 planTaskId 传给解析并调用自愈；返回值含 repaired。
 * E build pins。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  resolveMilestoneImplementer,
  repairCrossBoardMilestoneLinks,
} from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
type Db = Parameters<typeof resolveMilestoneImplementer>[0];

function mkdb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, title TEXT, status TEXT, project_id TEXT, updated_at TEXT,
      parent_task_id TEXT DEFAULT '', context_json TEXT DEFAULT '{}'
    );
    CREATE TABLE wa_plan_milestones (
      id TEXT PRIMARY KEY, project_id TEXT, plan_task_id TEXT, milestone TEXT, status TEXT,
      implemented_by_task_id TEXT, updated_at TEXT
    );
  `);
  return db;
}

function addTask(
  db: DatabaseSync,
  id: string,
  title: string,
  project: string,
  status: string,
  updated: string,
  parent = '',
  schemeRef = '',
): void {
  const ctx = schemeRef ? JSON.stringify({ scheme_ref: { plan_task_id: schemeRef } }) : '{}';
  db.prepare('INSERT INTO wa_tasks (id,title,status,project_id,updated_at,parent_task_id,context_json) VALUES (?,?,?,?,?,?,?)')
    .run(id, title, status, project, updated, parent, ctx);
}

function addBoard(db: DatabaseSync, project: string, planTaskId: string, milestone: string, status: string, impl: string | null): void {
  db.prepare('INSERT INTO wa_plan_milestones (id,project_id,plan_task_id,milestone,status,implemented_by_task_id,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(`row-${planTaskId}-${milestone}`, project, planTaskId, milestone, status, impl, '2026-12-07 00:00:00');
}

function groupA(): void {
  console.log('\n【A】折叠箭头归本层（S1）');
  const fold = read(`${A}/renderer/src/components/task/FoldHead.tsx`);
  ok(fold.includes('fold-arrow'), 'A1 details 形箭头用 fold-arrow');
  ok(!fold.includes('group-open/fold:rotate-90'), 'A2 不再用祖先组 group-open/fold（同名嵌套会误亮）');
  const css = read(`${A}/renderer/src/index.css`);
  ok(css.includes('details[open] > summary .fold-arrow'), 'A3 CSS 以 details[open] > summary 直接子级锚定');
  ok(/details\[open\]\s*>\s*summary\s+\.fold-arrow\s*\{[^}]*rotate:\s*90deg/.test(css), 'A4 规则内容为 rotate: 90deg');
  ok(fold.includes('FOLD_DETAILS_CLASS'), 'A5 折叠 details 仍走统一 FOLD_DETAILS_CLASS');
}

function groupB(): void {
  console.log('\n【B】反向解析先认本板（S2）');
  const db = mkdb();
  // 旧板 OP（上一方案）与它自己的 S1 实施任务
  addTask(db, 'OP', '旧方案', 'p1', 'completed', '2026-12-05 00:00:00');
  addTask(db, 'oldS1', 'S1 旧方案实施', 'p1', 'completed', '2026-12-05 01:00:00', 'OP', 'OP');
  addBoard(db, 'p1', 'OP', 'S1', 'done', 'oldS1');
  // 新板 NP（本轮刚完成的规划）——同名 S1
  addTask(db, 'NP', '新方案', 'p1', 'completed', '2026-12-07 06:41:00');
  addBoard(db, 'p1', 'NP', 'S1', 'pending', null);

  // 新板自己的后代实施任务（标题同号）
  addTask(db, 'newS1', 'S1 新方案实施', 'p1', 'completed', '2026-12-07 07:00:00', 'NP', 'NP');
  eq(resolveMilestoneImplementer(db as unknown as Db, 'p1', 'S1', 'NP'), 'newS1', 'B1 新板优先取本板后代');
  eq(resolveMilestoneImplementer(db as unknown as Db, 'p1', 'S1', 'OP'), 'oldS1', 'B2 旧板仍取自己的后代');

  // 本板无候选 + 两板同号 ⇒ 不猜
  db.prepare("UPDATE wa_tasks SET status='executing' WHERE id='newS1'").run();
  eq(resolveMilestoneImplementer(db as unknown as Db, 'p1', 'S1', 'NP'), null, 'B3 多板同号且无本板候选 ⇒ null（不取旧板任务）');

  // 显式 scheme_ref 也不算「无本板候选」
  addTask(db, 'sr1', 'S1 显式关联实施', 'p1', 'completed', '2026-12-07 08:00:00', '', 'NP');
  eq(resolveMilestoneImplementer(db as unknown as Db, 'p1', 'S1', 'NP'), 'sr1', 'B4 scheme_ref 指向本板 ⇒ 可认');

  // 不传 planTaskId ⇒ 旧行为（全项目最新 completed）
  eq(resolveMilestoneImplementer(db as unknown as Db, 'p1', 'S1'), 'sr1', 'B5 未传 planTaskId 保持旧行为');

  // 单板项目：旧标题启发式仍生效（防回归）
  addTask(db, 'L1', '单板方案', 'p2', 'completed', '2026-12-07 00:00:00');
  addBoard(db, 'p2', 'L1', 'S1', 'pending', null);
  addTask(db, 'lOld', 'S1 单板旧式实施', 'p2', 'completed', '2026-12-07 01:00:00');
  eq(resolveMilestoneImplementer(db as unknown as Db, 'p2', 'S1', 'L1'), 'lOld', 'B6 单板项目回落旧启发式（不误伤历史）');
  db.close();
}

function groupC(): void {
  console.log('\n【C】跨板同名自愈（S2）');
  const db = mkdb();
  addTask(db, 'OP', '旧方案', 'p1', 'completed', '2026-12-05 00:00:00');
  addTask(db, 'oldS1', 'S1 旧方案实施', 'p1', 'completed', '2026-12-05 01:00:00', 'OP', 'OP');
  addBoard(db, 'p1', 'OP', 'S1', 'done', 'oldS1');
  addTask(db, 'NP', '新方案', 'p1', 'completed', '2026-12-07 06:41:00');
  // 新板被错误置 done（实施者来自旧板）
  addBoard(db, 'p1', 'NP', 'S1', 'done', 'oldS1');
  // 另一行 done：实施者未被它板占用（人工在别处选的），不得回退
  addTask(db, 'manualTask', '别处人工任务', 'p1', 'completed', '2026-12-06 00:00:00');
  addBoard(db, 'p1', 'NP', 'S2', 'done', 'manualTask');

  const repaired = repairCrossBoardMilestoneLinks(db as unknown as Db, 'NP');
  eq(repaired, ['S1'], 'C1 只回退跨板同名的那一行');
  const npS1 = db.prepare("SELECT status, implemented_by_task_id AS impl FROM wa_plan_milestones WHERE plan_task_id='NP' AND milestone='S1'").get() as { status: string; impl: string | null };
  eq([npS1.status, npS1.impl], ['pending', null], 'C2 新板 S1 回退 pending + 清空实施者');
  const npS2 = db.prepare("SELECT status, implemented_by_task_id AS impl FROM wa_plan_milestones WHERE plan_task_id='NP' AND milestone='S2'").get() as { status: string; impl: string | null };
  eq([npS2.status, npS2.impl], ['done', 'manualTask'], 'C3 未被它板占用的别处链接保留');
  const opS1 = db.prepare("SELECT status, implemented_by_task_id AS impl FROM wa_plan_milestones WHERE plan_task_id='OP' AND milestone='S1'").get() as { status: string; impl: string | null };
  eq([opS1.status, opS1.impl], ['done', 'oldS1'], 'C4 旧板自己的链接保持不动');
  db.close();
}

function groupD(): void {
  console.log('\n【D】接线（S2）');
  const bf = read(`${A}/src/main/core/plan-milestone-backfill.ts`);
  ok(bf.includes('resolveMilestoneImplementer(db, t.project_id, ms, planTaskId)'), 'D1 回填把 planTaskId 传给解析');
  ok(bf.includes('repairCrossBoardMilestoneLinks(db, planTaskId)'), 'D2 回填调用跨板同名自愈');
  ok(bf.includes('repaired'), 'D3 回填返回值含 repaired（审计可见）');
}

function main(): void {
  groupA();
  groupB();
  groupC();
  groupD();
  console.log('\n【E】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, A, 'dist') });
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
