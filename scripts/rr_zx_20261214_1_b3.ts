/**
 * zx_20261214_1 B3 受控回归 —— 恢复 run 续步（M10）+ 完成事件补发（M15）。
 *
 * 钉住四件事：
 *   S-1 跨重启累计：看门狗/后台等待后的新 run 从上次步号续（45 步后重启 ⇒ 第 46 步）；
 *   S-2 用户重试清零：最近一次 `status_changed(newStatus=pending)` 之后的步重新数（3 步）；
 *   E-1 完成事件以**落库事实**为准：账上缺就补发（即使本 run 已被内存去重账记过）；
 *   E-2 两处出口都 `await` 发射后再自检（消除“刚发完就查”的竞态）。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3（`node:sqlite` 自建最小 DDL）。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { countStepsSinceLastPending } from '../apps/worker-ant-desktop/src/main/core/exec-step.js';

const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

function main(): void {
  console.log('\n【S-1/S-2】续步累计 + 用户重试清零');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_event_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT, event_type TEXT, aggregate_type TEXT,
    aggregate_id TEXT, aggregate_version INTEGER DEFAULT 0, payload TEXT DEFAULT '{}', metadata TEXT DEFAULT '{}',
    occurred_at TEXT DEFAULT '', created_at TEXT DEFAULT ''
  );`);
  const ev = db.prepare('INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, payload, occurred_at) VALUES (?,?,?,?,?,?)');
  for (let i = 0; i < 45; i++) ev.run(`e-${i}`, 'task.step_finished', 'task', 't1', '{}', '2026-12-14 10:00:00');
  ok(countStepsSinceLastPending(db as never, 't1') === 45, 'S-1a 无 pending 记录 ⇒ 累计 45 步', `count=${countStepsSinceLastPending(db as never, 't1')}`);
  ev.run('e-pending', 'task.status_changed', 'task', 't1', JSON.stringify({ newStatus: 'pending' }), '2026-12-14 11:00:00');
  for (let i = 0; i < 3; i++) ev.run(`e-retry-${i}`, 'task.step_finished', 'task', 't1', '{}', '2026-12-14 11:01:00');
  ok(countStepsSinceLastPending(db as never, 't1') === 3, 'S-2a 最近一次 pending 之后重新计数 ⇒ 3', `count=${countStepsSinceLastPending(db as never, 't1')}`);
  ok(countStepsSinceLastPending(db as never, 't2') === 0, 'S-2b 无记录的任务 ⇒ 0（不抛）');

  console.log('\n【E-1/E-2】完成事件以落库事实为准并 await 发射');
  const ce = readCode('apps/worker-ant-desktop/src/main/core/completion-emit.ts');
  ok(/hasCompletionEvent\(db,\s*taskId\)/.test(ce), 'E-1a 发射前先查账上是否已有完成事件');
  ok(/补发一次/.test(ce), 'E-1b 本 run 已记过但账上缺 ⇒ 补发（不再静默跳过）');
  ok(/await eventBus\s*\n?\s*\.emit|await eventBus\.emit/.test(ce), 'E-2a 发射以 await 落库（消除 verify 竞态）');
  const ef = readCode('apps/worker-ant-desktop/src/main/core/exec-finalize.ts');
  ok(/await emitCompletionEvent\(\{[\s\S]{0,200}tag: 'run_close'/.test(ef), 'E-2b run_close 出口 await 发射');
  const ae = readCode('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  ok(/await emitCompletionEvent\(\{[\s\S]{0,200}tag: 'finalize_task'/.test(ae), 'E-2c finalize_task 出口 await 发射');
  ok(/let stepCount = countStepsSinceLastPending\(db, taskId\)/.test(ae), 'S-1b executeTask 以累计步号起跑');

  console.log('\n【S-3】看门狗重试文案不再承诺“从第 1 步重来”');
  const si = readCode('apps/worker-ant-desktop/src/main/core/sdk-incident.ts');
  ok(!/从第 1 步重新执行/.test(si) && /步号累计/.test(si), 'S-3a 文案与续步语义一致');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
