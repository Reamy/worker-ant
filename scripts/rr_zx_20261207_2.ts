/**
 * zx_20261207_2「折·板·闸」受控回归。
 *
 * A S1 折叠图标：命名 group `group/fold` + 箭头归本层（zx_20261207_4 起改 `fold-arrow` + 直接子级锚定）。
 * B S1 里程碑行：有落地任务时也渲染「完成/重开」状态控件（A4）。
 * C S2 重扫：`resolveMilestoneImplementer` 按请求前缀解析 `S6 …` / `M6 …`（L1）。
 * D S5 跨方案历史归属：旧 owner 已完成 + scheme_ref ⇒ 放行。
 * E S3 探索配额熔断：第 5 次拒绝 ⇒ 暂停 + abort。
 * F S4 入口折叠 shadow 读数：账本只读行 + 详情页传入 + 0 条不渲染。
 * G S6 runner 终止摘要：SIGINT/SIGTERM ⇒ 显式半截汇总、退出码 1。
 * H build pins。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { resolveMilestoneImplementer } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import { crossTaskDeliverableRefusal } from '../apps/worker-ant-desktop/src/main/core/tools/write.js';
import { ExploreQuotaLedger } from '../apps/worker-ant-desktop/src/main/core/tool-registry.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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

function groupA(): void {
  console.log('\n【A】折叠图标（A3）');
  const fold = read(`${A}/renderer/src/components/task/FoldHead.tsx`);
  ok(fold.includes("FOLD_DETAILS_CLASS = 'group/fold"), 'A1 折叠 details 用命名 group/fold');
  // zx_20261207_4 S1：命名 group 在**同名嵌套**下仍被祖先 [open] 命中，箭头改 `fold-arrow` + 直接子级锚定。
  ok(fold.includes('fold-arrow') && !fold.includes('group-open/fold:rotate-90'),
    'A2 箭头只随本 details（fold-arrow；不再用祖先组 group-open/fold）');
  const css = read(`${A}/renderer/src/index.css`);
  ok(css.includes('details[open] > summary .fold-arrow'), 'A2b CSS 以 details[open] > summary 直接子级锚定（嵌套互不影响）');
  const naked = fold.split('\n').filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//') && /group-open:/.test(l));
  eq(naked, [], 'A3 非注释行不再有裸 group-open:（防嵌套误旋转）');
}

function groupB(): void {
  console.log('\n【B】里程碑行状态控件（A4）');
  // S_final（zx_20261211_5）：S3 拍平里程碑行后，状态控件改为**按 status 直接给**（不再先判 `implemented_by_task_id`）；
  //   判据钉更强的一条：`x.status!=='done'` 分支里**直接**渲染「完成」按钮（状态控件不被任何落地分支独占）。
  const ms = read(`${A}/renderer/src/components/task/TaskMilestones.tsx`);
  ok(/x\.status!=='done' && <button[^>]*onClick=\{\(\)=>setMilestone\(x\.milestone,'done'\)\}/.test(ms),
    'B1 状态控件不再被 implemented 分支独占');
  ok(ms.includes("setMilestone(x.milestone,'done')"), 'B2 「完成」按钮仍在册');
  ok(ms.includes("setMilestone(x.milestone,'pending')"), 'B3 「重开」按钮仍在册');
}

function groupC(): void {
  console.log('\n【C】重扫认 S 前缀（L1）');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, title TEXT, status TEXT, project_id TEXT, updated_at TEXT)`);
  const ins = db.prepare('INSERT INTO wa_tasks (id,title,status,project_id,updated_at) VALUES (?,?,?,?,?)');
  ins.run('s6', 'S6 工具返回入口即折', 'completed', 'p1', '2026-12-07 02:58:32');
  ins.run('m6', 'M6 旧里程碑', 'completed', 'p1', '2026-12-01 00:00:00');
  ins.run('s7missing', 'S7 不存在', 'pending', 'p1', '2026-12-07 00:00:00');
  eq(resolveMilestoneImplementer(db as unknown as Parameters<typeof resolveMilestoneImplementer>[0], 'p1', 'S6'), 's6', 'C1 S6 completed ⇒ 解析到');
  eq(resolveMilestoneImplementer(db as unknown as Parameters<typeof resolveMilestoneImplementer>[0], 'p1', 'M6'), 'm6', 'C2 M6 旧行为不变');
  eq(resolveMilestoneImplementer(db as unknown as Parameters<typeof resolveMilestoneImplementer>[0], 'p1', 'S7'), null, 'C3 未完成/不在 ⇒ null');
}

function groupD(): void {
  console.log('\n【D】跨方案历史归属（I1）');
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, type TEXT, name TEXT, description TEXT, file_path TEXT, status TEXT);
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, parent_task_id TEXT, status TEXT, context_json TEXT);
  `);
  const insT = db.prepare('INSERT INTO wa_tasks (id,parent_task_id,status,context_json) VALUES (?,?,?,?)');
  const insD = db.prepare("INSERT INTO wa_deliverables (id,project_id,task_id,type,name,file_path,status) VALUES (?, 'p1', ?, 'code', 'shared', ?, 'completed')");
  const fp = '/wd/plans/shared.ts';
  insT.run('old', 'p0', 'completed', '{}');
  insT.run('s6', 'p1', 'executing', JSON.stringify({ scheme_ref: { plan_task_id: 'plan' } }));
  insT.run('plain', 'p2', 'executing', '{}');
  insT.run('running', 'p3', 'executing', '{}');
  insT.run('a', 'pp', 'executing', '{}');
  insT.run('b', 'pp', 'executing', '{}');
  insD.run('d1', 'old', fp);
  const g = (writer: string): unknown => crossTaskDeliverableRefusal(db as unknown as Parameters<typeof crossTaskDeliverableRefusal>[0], 'p1', fp, writer);
  eq(g('s6'), null, 'D1 旧 owner 已完成 + 当前任务有 scheme_ref ⇒ 放行');
  ok(!!g('plain'), 'D2 无 scheme_ref ⇒ 仍拒');
  // 另造一个未完成的 owner
  insD.run('d2', 'running', '/wd/plans/other.ts');
  ok(!!crossTaskDeliverableRefusal(db as unknown as Parameters<typeof crossTaskDeliverableRefusal>[0], 'p1', '/wd/plans/other.ts', 's6'), 'D3 owner 未完成 ⇒ 仍拒');
  insD.run('d3', 'a', '/wd/plans/same.ts');
  eq(crossTaskDeliverableRefusal(db as unknown as Parameters<typeof crossTaskDeliverableRefusal>[0], 'p1', '/wd/plans/same.ts', 'b'), null, 'D4 同父兄弟仍放行（旧能力不变）');
}

function groupE(): void {
  console.log('\n【E】探索配额熔断（S3）');
  const step = read(`${A}/src/main/core/exec-step.ts`);
  const reg = read(`${A}/src/main/core/tool-registry.ts`);
  ok(reg.includes('noteDenial(): number') && reg.includes('private denials = 0'),
    'E1 拒绝计数在 ExploreQuotaLedger（每 run 新实例 ⇒ 从 0 起）');
  ok(step.includes('d.quotaLedger.noteDenial()'), 'E2 拒绝桩逐次计数');
  ok(step.includes('d.quotaLedger.noteDenial() === 5'), 'E3 第 5 次触发');
  // zx_20261217_1 B2（修 M-23）：配额熔断不再暂停/中止任务——改为落提示、探索调用继续拒、任务继续运行。
  ok(step.includes('探索类调用已限流（继续按配额拒绝）') && step.includes('任务继续运行'),
    'E4 熔断只落限流提示（不再 paused）');
  ok(!step.includes("d.controller.abort(new Error('探索配额连续拒绝熔断'))"),
    'E5 不再 abort 本 run（任务保持 executing 以便非探索工具收尾）');
  const exec = read(`${A}/src/main/core/agent-executor.ts`);
  ok(exec.includes('new ExploreQuotaLedger()') && reg.includes('noteDenial'),
    'E6 每 run 新建账本（额度续算、拒绝计数不续），执行体不增行');
  // 计数器正面断言（项目纪律）：值从 0 变 1，且第 5 次可达（熔断阈值）。
  const ledger = new ExploreQuotaLedger();
  eq(ledger.noteDenial(), 1, 'E7 拒绝计数 0→1（正面断言）');
  eq([ledger.noteDenial(), ledger.noteDenial(), ledger.noteDenial(), ledger.noteDenial()], [2, 3, 4, 5],
    'E8 第 5 次可达（熔断阈值）');
}

function groupF(): void {
  console.log('\n【F】入口折叠 shadow 读数（S4）');
  const ledger = read(`${A}/renderer/src/components/task/TaskContextLedger.tsx`);
  ok(ledger.includes('entryFold?: { mode?: string; folded?: number; foldedChars?: number }'), 'F1 账本接收 entryFold 只读形状');
  ok(ledger.includes('Number(entryFold.folded) > 0'), 'F2 0 条不渲染（不补 0 制造“已省”）');
  ok(ledger.includes('影子（未生效）'), 'F3 shadow 如实标注');
  const page = read(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  ok(page.includes('entryFold={(ctx as { entry_fold?:'), 'F4 详情页从 ctx.entry_fold 传入');
}

function groupG(): void {
  console.log('\n【G】runner 终止摘要（S6）');
  const runner = read('scripts/run-rr-all.mjs');
  ok(runner.includes("process.on('SIGINT'") && runner.includes("process.on('SIGTERM'"), 'G1 注册 SIGINT/SIGTERM');
  ok(runner.includes('[未跑完·${signal}]'), 'G2 显式半截汇总（不把未跑完当通过）');
  ok(runner.includes('process.exit(1)'), 'G3 未跑完退出码 1');
}

function main(): void {
  groupA();
  groupB();
  groupC();
  groupD();
  groupE();
  groupF();
  groupG();
  console.log('\n【H】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, A, 'dist') });
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
