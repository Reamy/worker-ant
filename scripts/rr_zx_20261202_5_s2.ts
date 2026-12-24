/**
 * zx_20261202_5 S2 受控回归 —— 「调度与依赖不静默」。
 *
 * 覆盖（对应方案 §4 S2 的 A3/A6/A7）：
 *   N 根任务死前置通知：archived/failed 前置 ⇒ 通知一次并写去重签名；paused 前置不按“永不可满足”刷；
 *                       非根任务不由本函数处理；重复扫描不重复通知。
 *   F 修复任务前置：只依赖报告任务；`extraDependsOn` 仍可用但不被 finalize 调用。
 *   D 方案明确不做：`留待专门一轮/本轮不…` ⇒ 进 advisory，不进 items、不派修复任务；
 *                   `留待后续批：X 未实现`（真缺口）仍进 items。
 *   接线：self-healing 的 runHealthScan 调 `noticeRootDeadDepTasks`；详情页有「移除不可满足的前置」。
 *
 * 纪律：直引生产真实现；断言文案不含失败字形；不新增 build 钉字面量；`checkBuildPins(ok)` 不传 distDir。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { extractDeferredItems, createVerificationFixTask } from '../apps/worker-ant-desktop/src/main/core/verification-issues.js';
import { noticeRootDeadDepTasks } from '../apps/worker-ant-desktop/src/main/core/self-healing-monitor.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const rootDir = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (p: string): string => fs.readFileSync(path.join(rootDir, p), 'utf-8');

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT DEFAULT 'p', title TEXT DEFAULT '', description TEXT DEFAULT '',
      status TEXT DEFAULT 'pending', priority INTEGER DEFAULT 0, parent_task_id TEXT DEFAULT '', depends_on TEXT DEFAULT '',
      source TEXT DEFAULT 'agent', acceptance_criteria TEXT DEFAULT '', position_id TEXT DEFAULT '',
      context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT, status TEXT, payload TEXT);
    CREATE TABLE wa_notifications (id TEXT PRIMARY KEY, type TEXT, task_id TEXT, project_id TEXT, title TEXT, body TEXT, created_at TEXT DEFAULT (datetime('now')));
  `);
  return db;
}

function groupNoticeRootDeadDep(): void {
  const db = makeDb();
  const ins = db.prepare("INSERT INTO wa_tasks (id,title,status,parent_task_id,depends_on,context_json) VALUES (?,?,?,?,?,?)");
  ins.run('dep-dead', '已归档前置', 'archived', '', '', '{}');
  ins.run('dep-ok', '已完成前置', 'completed', '', '', '{}');
  ins.run('dep-paused', '暂停前置', 'paused', '', '', '{"pause_reason":"user_interrupt"}');
  ins.run('root-dead', '根任务死前置', 'pending', '', 'dep-dead', '{}');
  ins.run('root-ok', '根任务前置已完成', 'pending', '', 'dep-ok', '{}');
  ins.run('root-paused', '根任务前置暂停', 'pending', '', 'dep-paused', '{}');
  ins.run('child-dead', '子任务死前置', 'pending', 'root-ok', 'dep-dead', '{}');

  const first = noticeRootDeadDepTasks(db as never);
  eq(first.noticed, ['root-dead'], 'N1 只对根任务 + archived 前置发通知');
  const n1 = db.prepare('SELECT COUNT(*) c FROM wa_notifications WHERE task_id = ?').get('root-dead') as { c: number };
  eq(Number(n1.c), 1, 'N2 通知落库一次');
  const ctx = JSON.parse(String((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('root-dead') as { context_json: string }).context_json));
  ok(String(ctx.blocked_dead_deps_notified || '').startsWith('dead:'), 'N3 去重签名写入 context_json');
  const second = noticeRootDeadDepTasks(db as never);
  eq(second.noticed, [], 'N4 重复扫描不重复通知');
  const n2 = db.prepare('SELECT COUNT(*) c FROM wa_notifications WHERE task_id = ?').get('root-dead') as { c: number };
  eq(Number(n2.c), 1, 'N5 第二次没有新增通知');
  ok(!db.prepare('SELECT 1 FROM wa_notifications WHERE task_id = ?').get('root-paused'), 'N6 paused 前置不按“永不可满足”通知');
  ok(!db.prepare('SELECT 1 FROM wa_notifications WHERE task_id = ?').get('child-dead'), 'N7 子任务不由本函数处理（仍走 reconcileStalledSubtasks）');
  db.close();
}

function groupFixTaskDeps(): void {
  const db = makeDb();
  const fix = createVerificationFixTask({ db: db as never, taskId: 'report-1', projectId: 'p', issues: ['未落地：X'], reportTitle: '报告' });
  eq(fix.dependsOn, 'report-1', 'F1 修复任务只依赖报告任务（不再串在途兄弟）');
  const withExtra = createVerificationFixTask({ db: db as never, taskId: 'report-2', projectId: 'p', issues: ['未落地：Y'], extraDependsOn: ['sib-a'] });
  eq(withExtra.dependsOn, 'report-2,sib-a', 'F2 extraDependsOn 显式传入时仍生效（纯函数不被删能力）');
  db.close();

  const cf = read(`${A}/src/main/core/tools/control-finalize.ts`);
  ok(/const inFlightSibs = inFlightSiblingIds\(db, taskId\)/.test(cf), 'F3 finalize 仍统计在途兄弟（用于提醒）');
  ok(!/createVerificationFixTask\(\{[\s\S]*?extraDependsOn:/.test(cf), 'F4 finalize 不再把在途兄弟写进 depends_on');
  ok(cf.includes('未**作为修复任务前置'), 'F5 finalize 对在途兄弟有如实提醒');
}

function groupDeferredScope(): void {
  const s5Line = '尚未做的（见 §五）：边框线全站压减、全站令牌迁移、阴影两层收敛为单层、圆角 8/10 对齐方案 4/10、字号档位重排——五项均需全站级视觉改动，留待专门一轮，本轮不擅自改值';
  const r1 = extractDeferredItems([s5Line]);
  eq(r1.items.length, 0, 'D1 方案明确「留待专门一轮/本轮不」⇒ 不进 items（不派修复任务）');
  ok(r1.advisories.some((s) => s.includes('边框线全站压减')), 'D2 但登记为 advisory（只读账，不丢）');
  ok(r1.advisories.some((s) => s.startsWith('[本轮不做]')), 'D3 advisory 带「本轮不做」标记');

  const r2 = extractDeferredItems(['留待后续批：登录页未实现错误提示']);
  ok(r2.items.some((s) => s.includes('登录页未实现错误提示')), 'D4 真缺口（未实现）仍进 items');
}

function groupWiring(): void {
  const sh = read(`${A}/src/main/core/self-healing-monitor.ts`);
  ok(sh.includes('export function noticeRootDeadDepTasks('), 'W1 self-healing 导出根任务死前置通知');
  ok(sh.includes('noticeRootDeadDepTasks(db)'), 'W2 runHealthScan 已接线');
  ok(sh.includes("parent_task_id IS NULL OR parent_task_id = ''"), 'W3 扫描面含无父任务');
  const vi = read(`${A}/src/main/core/verification-issues.ts`);
  ok(vi.includes('本轮不|专门一轮|另立一轮|留待专门'), 'W4 out-of-scope 词表含「本轮不/专门一轮」');
  const card = read(`${A}/renderer/src/components/task/TaskDepsCard.tsx`);
  ok(card.includes('移除不可满足的前置'), 'W5 详情依赖卡提供「移除不可满足的前置」');
  ok(card.includes('deadDepIds'), 'W6 依赖卡用 deadDepIds 计算（不猜状态）');
  const page = read(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  ok(page.includes('const deadDepIds = depIds.filter('), 'W7 详情页按 failed/archived 计算死前置');
}

function main(): void {
  console.log('\n=== zx_20261202_5 S2 根任务死前置通知 ===');
  groupNoticeRootDeadDep();
  console.log('\n=== zx_20261202_5 S2 修复任务前置 ===');
  groupFixTaskDeps();
  console.log('\n=== zx_20261202_5 S2 方案 out-of-scope ===');
  groupDeferredScope();
  console.log('\n=== zx_20261202_5 S2 接线 ===');
  groupWiring();
  console.log('\n=== build pins ===');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
