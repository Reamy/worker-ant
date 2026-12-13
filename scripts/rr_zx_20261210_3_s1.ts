/**
 * rr_zx_20261210_3_s1 —— I16「暂停后作业自启」的受控回归。
 *
 * 病灶（真库事故 `71615725`）：用户暂停时 `supersedeExecutionJobs` 只把 `wa_jobs` 行置 done，
 *   调度器内存 `pending` 里的条目无人清理；`processPending` 消费前不复核作业行状态，
 *   无条件把行改回 running 并执行 handler ⇒ 06:55:32 用户暂停、06:55:46 同一 resume 作业
 *   又把任务拉回 executing，烧掉 10.2M tokens。
 *
 * 治法：消费前回读真源；行已不在 pending/running 即丢弃内存条目——handler 零调用、行零改写。
 *
 * 纪律（承 rr_zx_20261208_1_fix_d9）：
 *   · 直引**真 TaskScheduler** 与真私有方法 `processPending`，不扫字符串冒充行为。
 *   · 正反两侧标本：作废行（不执行） vs 正常 pending（执行，0→1 正面计数）。
 *   · 断言文案不含失败字形（`rr:all` 汇总器按字形计数）。
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TaskScheduler } from '../apps/worker-ant-desktop/src/main/core/task-scheduler.js';
import { supersedeExecutionJobs } from '../apps/worker-ant-desktop/src/main/core/task-jobs.js';
import { checkBuildPins } from './lib/rr-pins.js';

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

/* ── 夹具 schema：只含本套件触达的表/列（processPending + enqueue + supersede + priority）── */
const SCHEMA = `
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT 'p1', title TEXT DEFAULT '',
  status TEXT DEFAULT 'paused', priority INTEGER DEFAULT 0,
  context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT DEFAULT '{}',
  status TEXT DEFAULT 'pending', retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3,
  scheduled_at TEXT, started_at TEXT, completed_at TEXT, error TEXT,
  created_at TEXT DEFAULT (datetime('now')));
`;

type AnyDb = import('better-sqlite3').Database;
const mkdb = (): AnyDb => {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  d.prepare("INSERT INTO wa_tasks (id, project_id, status) VALUES ('t1', 'p1', 'paused')").run();
  return d as unknown as AnyDb;
};

const jobStatus = (db: AnyDb, jobId: string): string =>
  (db.prepare('SELECT status FROM wa_jobs WHERE id = ?').get(jobId) as { status: string }).status;
const pendingKeys = (sch: TaskScheduler): string[] =>
  [...(sch as unknown as { pending: Map<string, unknown> }).pending.keys()];
const inflightKeys = (sch: TaskScheduler): string[] =>
  [...(sch as unknown as { inflight: Map<string, unknown> }).inflight.keys()];
const runPending = (sch: TaskScheduler): Promise<void> =>
  (sch as unknown as { processPending(): Promise<void> }).processPending();

/* ══════════════════ A. 作废行不得执行（缺陷标本） ══════════════════ */
async function groupA(): Promise<void> {
  console.log('\n【A】用户暂停作废作业后：调度器不得再拉起它');
  const db = mkdb();
  const sch = new TaskScheduler(db as never);
  let calls = 0;
  sch.register('resume-ai-task', async () => { calls++; });

  const jobId = await sch.enqueue('resume-ai-task', { taskId: 't1', projectId: 'p1' });
  eq(jobStatus(db, jobId), 'pending', '夹具：作业行 pending 且已入内存队列');
  // 用户暂停：生产路径 `task:updateStatus('paused')` / IM 暂停都走这一句。
  supersedeExecutionJobs(db as never, 't1', 'superseded_by_pause');
  eq(jobStatus(db, jobId), 'done', '夹具：暂停已把作业行作废为 done');

  await runPending(sch);
  eq(calls, 0, 'handler 零调用（作废作业不被执行）');
  eq(jobStatus(db, jobId), 'done', '作业行保持 done（未被改回 running）');
  eq(pendingKeys(sch), [], '内存条目已丢弃');
  eq(inflightKeys(sch), [], '未写入在途键');
}

/* ══════════════════ B. 正常待执行作业照常执行（正证，计数 0→1） ══════════════════ */
async function groupB(): Promise<void> {
  console.log('\n【B】未被作废的 pending 作业照常执行');
  const db = mkdb();
  const sch = new TaskScheduler(db as never);
  let calls = 0;
  sch.register('resume-ai-task', async () => { calls++; });

  const jobId = await sch.enqueue('resume-ai-task', { taskId: 't1', projectId: 'p1' });
  await runPending(sch);
  eq(calls, 1, 'handler 调用 0→1');
  eq(jobStatus(db, jobId), 'done', '执行完成后作业行 done');
  eq(pendingKeys(sch), [], '队列已清空');
  eq(inflightKeys(sch), [], '在途键已释放');
}

/* ══════════════════ C. 启动恢复的 running 行不被误杀 ══════════════════ */
async function groupC(): Promise<void> {
  console.log('\n【C】启动恢复路径的 running 行仍在允许集（不被本闸误杀）');
  const db = mkdb();
  const sch = new TaskScheduler(db as never);
  let calls = 0;
  sch.register('resume-ai-task', async () => { calls++; });

  // 照 `start()` 的恢复逻辑：running 的 ai-task 转成 resume 条目（行仍是 running）。
  const jobId = 'job-running-1';
  const payload = { taskId: 't1', projectId: 'p1' };
  db.prepare("INSERT INTO wa_jobs (id, type, payload, status, started_at) VALUES (?, 'ai-task', ?, 'running', datetime('now'))")
    .run(jobId, JSON.stringify(payload));
  (sch as unknown as { pending: Map<string, unknown> }).pending.set('t1', { type: 'resume-ai-task', payload, jobId });

  await runPending(sch);
  eq(calls, 1, 'running 行照常执行（handler 0→1）');
  eq(jobStatus(db, jobId), 'done', '执行完成后作业行 done');
}

async function main(): Promise<void> {
  checkBuildPins(ok, { scriptsDir: path.join(__dirname) });
  await groupA();
  await groupB();
  await groupC();
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}
void main();
