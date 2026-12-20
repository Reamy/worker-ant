/**
 * zx_20261220_4 S2 回归 —— 后台运行账收口与空转治理。
 *
 * 覆盖：
 *   A `reconcileInterruptedCommandRuns`：只收口 created+command_dispatched 为 failed/interrupted_on_restart；
 *     其它状态/reason 不动；幂等；olderThanMs 两侧；缺表不抛；
 *   B `hasDueEndActions`：空表/未来/到期(pending|delivered)/已终态/缺表 五态；
 *   C `pruneNoopReaperRows`：只删旧 done end-action-reaper；其它类型/近窗/failed 不碰；keepDays 下限 1；
 *   D 静态接线：main/index 启动对账在 createScheduleTrigger 之后、runScheduleScan 之前；
 *     jobs 30s 回调受 hasDueEndActions 守卫且仅一处 enqueue；每日回执清理末尾调用 pruneNoopReaperRows。
 * 纪律：断言文案不含失败字形；零网络；时间用 SQLite datetime('now') 相对式。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { reconcileInterruptedCommandRuns } from '../apps/worker-ant-desktop/src/main/core/schedule-trigger.js';
import { hasDueEndActions } from '../apps/worker-ant-desktop/src/main/core/end-dispatch.js';
import { pruneNoopReaperRows } from '../apps/worker-ant-desktop/src/main/core/jobs/index.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

const SCHED_RUNS_DDL = `
CREATE TABLE wa_schedule_runs (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL DEFAULT '',
  routine_id TEXT NOT NULL DEFAULT '',
  task_id TEXT NOT NULL DEFAULT '',
  period_key TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'created',
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;
const END_ACTIONS_DDL = `
CREATE TABLE wa_end_actions (
  id TEXT PRIMARY KEY,
  terminal_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  delivered_at TEXT,
  result_json TEXT NOT NULL DEFAULT '{}',
  fallback_task_id TEXT
);
`;
const JOBS_DDL = `
CREATE TABLE wa_jobs (
  id TEXT PRIMARY KEY, type TEXT, payload TEXT DEFAULT '{}', status TEXT DEFAULT 'pending',
  retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3, scheduled_at TEXT,
  started_at TEXT, completed_at TEXT, error TEXT, created_at TEXT DEFAULT (datetime('now'))
);
`;
function makeDb(ddl: string): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(ddl);
  return d;
}

function main(): void {
  console.log('\n【A】reconcileInterruptedCommandRuns');
  {
    const d = makeDb(SCHED_RUNS_DDL);
    const ins = d.prepare(
      "INSERT INTO wa_schedule_runs (id, schedule_id, routine_id, task_id, period_key, status, reason, created_at) VALUES (?, 'S1', '', '', ?, ?, ?, ?)",
    );
    ins.run('r1', 'p1', 'created', 'command_dispatched', '2026-12-17 06:45:31');
    ins.run('r2', 'p2', 'created', 'command_dispatched', '2026-12-18 08:30:01');
    ins.run('r3', 'p3', 'completed', '', '2026-12-18 08:30:00');
    ins.run('r4', 'p4', 'created', '', '2026-12-18 08:30:02');
    ins.run('r5', 'p5', 'failed', 'command_failed', '2026-12-18 08:30:03');

    const n1 = reconcileInterruptedCommandRuns(d as never);
    eq(n1, 2, 'A-1 只收口 2 行 created+command_dispatched（0→2 正面）');
    const rows = d.prepare('SELECT id, status, reason FROM wa_schedule_runs ORDER BY id').all() as Array<{ id: string; status: string; reason: string }>;
    const byId = Object.fromEntries(rows.map((r) => [r.id, [r.status, r.reason]]));
    eq(byId.r1, ['failed', 'interrupted_on_restart'], 'A-2 r1 收口为 failed/interrupted_on_restart');
    eq(byId.r2, ['failed', 'interrupted_on_restart'], 'A-3 r2 收口为 failed/interrupted_on_restart');
    eq(byId.r3, ['completed', ''], 'A-4 completed 行原样');
    eq(byId.r4, ['created', ''], 'A-5 非 command_dispatched 的 created 行不动');
    eq(byId.r5, ['failed', 'command_failed'], 'A-6 既有 failed 行原样');
    eq(reconcileInterruptedCommandRuns(d as never), 0, 'A-7 幂等：再调返回 0');

    // olderThanMs 两侧
    const d2 = makeDb(SCHED_RUNS_DDL);
    const ins2 = d2.prepare(
      "INSERT INTO wa_schedule_runs (id, schedule_id, routine_id, task_id, period_key, status, reason, created_at) VALUES (?, 'S1', '', '', ?, 'created', 'command_dispatched', datetime('now', ?))",
    );
    ins2.run('old', 'p1', '-10 minutes');
    ins2.run('fresh', 'p2', '-1 minutes');
    const n2 = reconcileInterruptedCommandRuns(d2 as never, { olderThanMs: 5 * 60_000 });
    eq(n2, 1, 'A-8 olderThanMs=5min：只处理 10 分钟前的行（1 行）');
    const st2 = d2.prepare('SELECT id, status FROM wa_schedule_runs ORDER BY id').all() as Array<{ id: string; status: string }>;
    eq(st2, [{ id: 'fresh', status: 'created' }, { id: 'old', status: 'failed' }], 'A-9 新行保持 created、旧行 failed');

    const d3 = new DatabaseSync(':memory:');
    eq(reconcileInterruptedCommandRuns(d3 as never), 0, 'A-10 缺表返回 0 不抛');
  }

  console.log('\n【B】hasDueEndActions 五态');
  {
    const d = makeDb(END_ACTIONS_DDL);
    eq(hasDueEndActions(d as never), false, 'B-1 空表 false');
    const ins = d.prepare(
      "INSERT INTO wa_end_actions (id, terminal_id, kind, status, expires_at) VALUES (?, 'T1', 'capture', ?, ?)",
    );
    ins.run('future', 'pending', '2099-01-01 00:00:00');
    eq(hasDueEndActions(d as never), false, 'B-2 pending 未到期 false');
    ins.run('due', 'pending', '2020-01-01 00:00:00');
    eq(hasDueEndActions(d as never), true, 'B-3 pending 已到期 true');
    d.prepare("UPDATE wa_end_actions SET status='expired' WHERE id='due'").run();
    ins.run('delivered-due', 'delivered', '2020-01-01 00:00:00');
    eq(hasDueEndActions(d as never), true, 'B-4 delivered 已到期 true');
    d.prepare("UPDATE wa_end_actions SET status='expired' WHERE id='delivered-due'").run();
    eq(hasDueEndActions(d as never), false, 'B-5 全部终态后 false');
    const d2 = new DatabaseSync(':memory:');
    eq(hasDueEndActions(d2 as never), false, 'B-6 缺表 false 不抛');
  }

  console.log('\n【C】pruneNoopReaperRows 正反标本');
  {
    const d = makeDb(JOBS_DDL);
    const ins = d.prepare("INSERT INTO wa_jobs (id, type, status, created_at) VALUES (?, ?, ?, datetime('now', ?))");
    ins.run('old-reaper-1', 'end-action-reaper', 'done', '-8 days');
    ins.run('old-reaper-2', 'end-action-reaper', 'done', '-8 days');
    ins.run('fresh-reaper', 'end-action-reaper', 'done', '-1 days');
    ins.run('old-embed', 'embed-memory', 'done', '-8 days');
    ins.run('old-reaper-failed', 'end-action-reaper', 'failed', '-8 days');

    const n = pruneNoopReaperRows(d as never, 7);
    eq(n, 2, 'C-1 只删 2 行旧 done end-action-reaper');
    const left = (d.prepare('SELECT id FROM wa_jobs ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);
    eq(left, ['fresh-reaper', 'old-embed', 'old-reaper-failed'], 'C-2 近窗/其它类型/failed 行原样保留');
    eq(pruneNoopReaperRows(d as never, 7), 0, 'C-3 再调返回 0（幂等）');

    // keepDays 下限 1：传 0 按 1 天处理（2 天前的 reaper 行会被清，1 小时前的不动）
    const d2 = makeDb(JOBS_DDL);
    const ins2 = d2.prepare("INSERT INTO wa_jobs (id, type, status, created_at) VALUES (?, ?, ?, datetime('now', ?))");
    ins2.run('two-days', 'end-action-reaper', 'done', '-2 days');
    ins2.run('one-hour', 'end-action-reaper', 'done', '-1 hours');
    eq(pruneNoopReaperRows(d2 as never, 0), 1, 'C-4 keepDays=0 夹到下限 1 天（只清 2 天前那行）');
    const left2 = (d2.prepare('SELECT id FROM wa_jobs').all() as Array<{ id: string }>).map((r) => r.id);
    eq(left2, ['one-hour'], 'C-5 1 小时前的行保留');

    const d3 = new DatabaseSync(':memory:');
    eq(pruneNoopReaperRows(d3 as never, 7), 0, 'C-6 缺表返回 0 不抛');
  }

  console.log('\n【D】静态接线');
  {
    const idx = read('apps/worker-ant-desktop/src/main/index.ts');
    ok(/reconcileInterruptedCommandRuns/.test(idx), 'D-1 main/index 引入对账函数');
    const createAt = idx.indexOf('createScheduleTrigger({');
    const reconcileAt = idx.indexOf('reconcileInterruptedCommandRuns(db');
    const scanAt = idx.indexOf('const runScheduleScan =');
    ok(createAt >= 0 && reconcileAt > createAt && scanAt > reconcileAt,
      'D-2 对账调用位于 createScheduleTrigger 之后、runScheduleScan 之前');

    const trig = read('apps/worker-ant-desktop/src/main/core/schedule-trigger.ts');
    ok((trig.match(/interrupted_on_restart/g) ?? []).length >= 2, 'D-3 schedule-trigger 写 interrupted_on_restart（含注释与两分支）');
    ok(/status = 'created' AND reason = 'command_dispatched'/.test(trig), 'D-4 对账只命中 created+command_dispatched');

    const jobs = read('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
    ok(/import \{[^}]*hasDueEndActions[^}]*\} from '\.\.\/end-dispatch\.js'/.test(jobs), 'D-5 jobs/index 从 end-dispatch 引入 hasDueEndActions');
    const enq = jobs.indexOf("scheduler.enqueue('end-action-reaper'");
    ok(enq > 0, 'D-6 仍保留 end-action-reaper 入队调用');
    const around = jobs.slice(Math.max(0, enq - 220), enq + 20);
    ok(/hasDueEndActions\(db\)/.test(around) && /if\s*\(!hasDueEndActions\(db\)\)\s*return/.test(around),
      'D-7 30s 回调受 hasDueEndActions 守卫（无到期直接 return）');
    eq((jobs.match(/scheduler\.enqueue\('end-action-reaper'/g) ?? []).length, 1, 'D-8 end-action-reaper 入队点仅此一处（守卫不漏）');
    ok(/pruneNoopReaperRows\(db,\s*7\)/.test(jobs), 'D-9 每日 end-receipt-retention 调用 pruneNoopReaperRows(db, 7)');
    ok(/export function pruneNoopReaperRows\(/.test(jobs), 'D-10 jobs/index 导出 pruneNoopReaperRows');
  }

  console.log(`\n汇总：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
