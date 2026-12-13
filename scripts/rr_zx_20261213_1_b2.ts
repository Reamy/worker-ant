/**
 * zx_20261213_1 B2 受控回归：累计调用/重跑数（F10/F11）。
 *
 * 病根：`execution_metrics.stepsUsed` 只记最后一次 run；token 是跨 run 累计 ⇒ 界面
 *   「13 步 / 33.5M」看似每步千万。修法：收口时从 `task.step_model` 数 callsTotal/runsTotal，
 *   落 `execution_metrics`，界面标「累计（N 次调用 / M 次重跑）」。
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { countModelUsage, writeExecutionMetrics } from '../apps/worker-ant-desktop/src/main/core/exec-metrics.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const read = (p: string) => fs.readFileSync(p, 'utf8');

function main(): void {
  checkBuildPins(ok);

  console.log('\n【A】从事件流数调用/重跑');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT, event_type TEXT, aggregate_type TEXT, aggregate_id TEXT, payload TEXT, occurred_at TEXT);
           CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}')`);
  const ins = db.prepare("INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, payload, occurred_at) VALUES (?,?,?,?,?,datetime('now'))");
  ins.run('e1', 'task.step_model', 'task', 't1', JSON.stringify({ runId: 'r1' }));
  ins.run('e2', 'task.step_model', 'task', 't1', JSON.stringify({ runId: 'r1' }));
  ins.run('e3', 'task.step_model', 'task', 't1', JSON.stringify({ runId: 'r2' }));
  ins.run('e4', 'task.step_finished', 'task', 't1', JSON.stringify({ runId: 'r2' }));
  ins.run('e5', 'task.step_model', 'task', 't2', JSON.stringify({ runId: 'r9' }));
  ok(countModelUsage(db as never, 't1').callsTotal === 3, 'A1 调用总数 = 3');
  ok(countModelUsage(db as never, 't1').runsTotal === 2, 'A2 重跑数（distinct runId）= 2');
  ok(countModelUsage(db as never, 'none').callsTotal === 0, 'A3 无事件 = 0（不补假数）');

  console.log('\n【B】writeExecutionMetrics 保留并写入 calls/runs');
  db.prepare("INSERT INTO wa_tasks (id, context_json) VALUES ('t1','{}')").run();
  writeExecutionMetrics(db as never, 't1', {
    archetype: 'code', stepsUsed: 13, totalTokens: 33_000_000, hasDeliverable: true,
    callsTotal: 556, runsTotal: 17,
  });
  const em = JSON.parse((db.prepare("SELECT context_json FROM wa_tasks WHERE id='t1'").get() as { context_json: string }).context_json).execution_metrics;
  ok(em.callsTotal === 556 && em.runsTotal === 17, 'B1 callsTotal/runsTotal 落账', JSON.stringify(em));
  ok(em.stepsUsed === 13 && em.totalTokens === 33_000_000, 'B2 原有字段不被覆盖');

  console.log('\n【C】接线');
  const fin = read('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
  ok(fin.includes('countModelUsage(db, taskId)'), 'C1 收口写入累计计数');
  const seat = read('apps/worker-ant-desktop/renderer/src/components/task/TaskBudgetSeat.tsx');
  ok(seat.includes('callsTotal') && seat.includes('次调用'), 'C2 账位显示累计调用数');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
