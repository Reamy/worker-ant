/**
 * rr_zx_20261208_1_fix_d4b —— 缺陷 D4b「崩溃后 executing 成僵尸」的受控回归。
 *
 * 病灶：`findOrphanRunningTasks` 只认 `status='running'`、刻意不碰 `executing`（防运行期双跑）。
 *   这对**运行期**正确；但进程重启后内存里没有执行体，停在 `executing`（或 `preparing`）且无在途
 *   作业的任务就成了僵尸——只能等用户手点「继续」。
 *
 * 治法：给查找器加 `opts.includeExecuting`（默认假，行为不变）；**只有启动对账**传 true，
 *   周期对账保持默认。防双跑的意图一字不改。
 *
 * ⚠ 生产真形态：`initDatabase()` 在 `scheduler.start()` **之前**就把全部 executing/preparing
 *   改写成 `paused + pause_reason='startup_sweep'`（`database.ts` 启动清扫）。故只认 executing 等于空转；
 *   启动路必须一并认这个扫后形态，且**只收叶子**（无未终态子任务）——父同时拉起会与自愈直派的
 *   悬空子并发。本套件把这条也钉住。
 *
 * 纪律（承 rr_zx_20261022_2 / rr_zx_20261208_1_s*）：
 *   · 直引**生产函数 / 真调度器方法**（被删/改名即编译期失败，不扫字符串冒充）。
 *   · 两侧标本同试：默认 vs includeExecuting、无作业 vs 有在途作业，都要各给一条。
 *   · 计数器类断言给 0→1 正面值，不以"不抛"代替。
 *   · 断言文案不含失败字形（`pnpm rr:all` 汇总器按字形计数）。
 *   · 静态断言先 `stripKeepingLines` 剥注释，防注释里的关键词造成假阳性。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  findOrphanRunningTasks,
  ORPHAN_INFLIGHT_STATUSES,
  ORPHAN_RUNNING_STATUSES,
} from '../apps/worker-ant-desktop/src/main/core/task-running-reconcile.js';
import { TaskScheduler } from '../apps/worker-ant-desktop/src/main/core/task-scheduler.js';
import { PAUSE_REASON_STARTUP_SWEEP } from '../apps/worker-ant-desktop/src/main/core/pause-reason.js';
import { stripKeepingLines } from './lib/rr-pins.js';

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

const ROOT = path.join(__dirname, '..');
const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-d4b-'));

/* ── 夹具 schema：照抄 database.ts 中本套件触达的两表（不缺列、不放宽 NOT NULL）── */
const SCHEMA = `
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT 'p', parent_task_id TEXT DEFAULT '',
  title TEXT DEFAULT '', description TEXT DEFAULT '', status TEXT DEFAULT 'pending', priority INTEGER DEFAULT 0,
  context_json TEXT DEFAULT '{}', depends_on TEXT DEFAULT '', source TEXT DEFAULT 'test',
  acceptance_criteria TEXT DEFAULT '', quality_score REAL, aggregate_version INTEGER DEFAULT 0,
  position_id TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT DEFAULT '{}',
  status TEXT DEFAULT 'pending', retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3,
  scheduled_at TEXT, started_at TEXT, completed_at TEXT, error TEXT,
  created_at TEXT DEFAULT (datetime('now')));
`;

type AnyDb = import('better-sqlite3').Database;
const mkdb = (): AnyDb => {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  return d as unknown as AnyDb;
};
const addTask = (db: AnyDb, id: string, status: string, updatedAt?: string): void => {
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, updated_at) VALUES (?, 'p', ?, ?, COALESCE(?, datetime('now')))")
    .run(id, `任务${id}`, status, updatedAt ?? null);
};
/** 启动清扫的扫后形态：paused + pause_reason（真库标本 57dcf166 即此形）。 */
const addPausedSweepTask = (
  db: AnyDb,
  id: string,
  opts: { parent?: string; reason?: string; updatedAt?: string } = {},
): void => {
  db.prepare("INSERT INTO wa_tasks (id, project_id, parent_task_id, title, status, context_json, updated_at) VALUES (?, 'p', ?, ?, 'paused', ?, COALESCE(?, datetime('now')))")
    .run(id, opts.parent ?? '', `任务${id}`, JSON.stringify({ pause_reason: opts.reason ?? PAUSE_REASON_STARTUP_SWEEP }), opts.updatedAt ?? null);
};
const addJob = (db: AnyDb, taskId: string, type: string, status: string): void => {
  db.prepare("INSERT INTO wa_jobs (id, type, payload, status, created_at) VALUES (?, ?, ?, ?, datetime('now'))")
    .run(crypto.randomUUID(), type, JSON.stringify({ taskId }), status);
};
const jobCount = (db: AnyDb, taskId: string): number =>
  (db.prepare("SELECT COUNT(*) AS c FROM wa_jobs WHERE type IN ('ai-task','resume-ai-task') AND payload LIKE ?").get(`%"taskId":"${taskId}"%`) as { c: number }).c;
const jobPayload = (db: AnyDb, taskId: string): { source?: string } | undefined => {
  const r = db.prepare("SELECT payload FROM wa_jobs WHERE payload LIKE ? ORDER BY created_at DESC LIMIT 1").get(`%"taskId":"${taskId}"%`) as { payload: string } | undefined;
  return r ? JSON.parse(r.payload) as { source?: string } : undefined;
};

/** 访问调度器私有对账口：本套件要验的是**真启动路径的产出**，不是复刻一份入队逻辑。 */
type SchedPriv = {
  reconcileOrphanRunningTasks(graceMinutes: number, source: string, opts?: { includeExecuting?: boolean }): number;
  pending: Map<string, { type: string; payload: Record<string, unknown> }>;
};
const sched = (db: AnyDb): SchedPriv => new TaskScheduler(db as never) as unknown as SchedPriv;

// ───────────────────────── A 查找器：默认 vs includeExecuting ─────────────────────────
function groupA(): void {
  eq([...ORPHAN_RUNNING_STATUSES], ['running'], 'A-1 默认状态集仍只有 running（运行期防双跑的判据面不变）');
  eq([...ORPHAN_INFLIGHT_STATUSES], ['running', 'executing', 'preparing'], 'A-2 启动状态集 = 在跑但可能没执行体的全集');

  {
    const db = mkdb();
    const old = new Date(Date.now() - 20 * 60_000).toISOString();
    addTask(db, 'ex-orphan', 'executing', old);
    addTask(db, 'prep-orphan', 'preparing', old);
    addTask(db, 'run-orphan', 'running', old);
    addTask(db, 'ex-has-job', 'executing', old);
    addJob(db, 'ex-has-job', 'ai-task', 'pending');
    addTask(db, 'run-has-job', 'running', old);
    addJob(db, 'run-has-job', 'resume-ai-task', 'running');

    const def = findOrphanRunningTasks(db, 0).map((t) => t.id).sort();
    const inc = findOrphanRunningTasks(db, 0, { includeExecuting: true }).map((t) => t.id).sort();

    eq(def, ['run-orphan'], 'A-3 ★默认（无 opts）不碰 executing/preparing——防双跑意图一字不改');
    eq(inc, ['ex-orphan', 'prep-orphan', 'run-orphan'], 'A-4 ★includeExecuting 纳入 executing/preparing 僵尸（有在途作业者仍被挡住）');
    ok(!inc.includes('ex-has-job') && !inc.includes('run-has-job'),
      'A-5 反证：有 pending/running 执行作业者即使开了 includeExecuting 也不命中（hasPendingExecutionJob 挡住）');
    ok(def.includes('run-orphan') && inc.includes('run-orphan'),
      'A-6 running 行为两端一致（无作业时默认与 includeExecuting 都命中）');
  }
  {
    // 宽限窗对 includeExecuting 同样生效：刚置 executing 的不该在周期尺度上被误判。
    const db = mkdb();
    addTask(db, 'ex-fresh', 'executing', new Date().toISOString());
    const old = new Date(Date.now() - 20 * 60_000).toISOString();
    addTask(db, 'ex-old', 'executing', old);
    eq(findOrphanRunningTasks(db, 2, { includeExecuting: true }).map((t) => t.id), ['ex-old'],
      'A-7 宽限窗照旧生效：2 分钟内的 executing 不命中，20 分钟前的命中');
    ok(findOrphanRunningTasks(db, 0, { includeExecuting: true }).map((t) => t.id).sort().join(',') === 'ex-fresh,ex-old',
      'A-8 启动宽限 0 ⇒ 刚置的也救（进程刚起，时间不是判据）');
  }
  {
    // 生产真形态：启动清扫已把 executing 改写成 paused + startup_sweep（叶子限定）。
    const db = mkdb();
    addPausedSweepTask(db, 'sweep-leaf'); // 真库 57dcf166 的形态
    addPausedSweepTask(db, 'sweep-parent'); // 有未终态子 ⇒ 不算叶子
    addTask(db, 'sweep-kid', 'pending');
    db.prepare("UPDATE wa_tasks SET parent_task_id = 'sweep-parent' WHERE id = 'sweep-kid'").run();
    addPausedSweepTask(db, 'sweep-done-parent'); // 子任务全终态 ⇒ 等价叶子
    addTask(db, 'sweep-done-kid', 'completed');
    db.prepare("UPDATE wa_tasks SET parent_task_id = 'sweep-done-parent' WHERE id = 'sweep-done-kid'").run();
    addPausedSweepTask(db, 'sweep-has-job');
    addJob(db, 'sweep-has-job', 'ai-task', 'pending');
    addPausedSweepTask(db, 'user-paused', { reason: 'user_interrupt' }); // 用户停的不得自动续
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES ('sweep-bad-json', 'p', '坏账', 'paused', '{bad')").run();
    // zx_20261208_1 D4b+：陈旧僵尸——更新于 3 天前（用 SQL 造，不写死墙钟），应被新鲜度窗口挡下。
    addPausedSweepTask(db, 'sweep-old');
    db.prepare("UPDATE wa_tasks SET updated_at = datetime('now','-3 days') WHERE id = 'sweep-old'").run();

    eq(findOrphanRunningTasks(db, 0).map((t) => t.id), [], 'A-9 默认（周期同口径）对扫后形态一律不命中');
    eq(findOrphanRunningTasks(db, 0, { includeExecuting: true }).map((t) => t.id).sort(),
      ['sweep-done-parent', 'sweep-leaf'],
      'A-10 ★启动纳入 paused+startup_sweep 的叶子（含子全终态者）；父有未终态子、有在途作业、用户停的均不命中');
    ok(!findOrphanRunningTasks(db, 0, { includeExecuting: true }).some((t) => t.id === 'sweep-bad-json'),
      'A-11 坏 JSON 的 paused 行不命中且不使整条查询抛错（json_valid 护栏）');
    ok(!findOrphanRunningTasks(db, 0, { includeExecuting: true }).some((t) => t.id === 'sweep-old'),
      'A-12 ★陈旧 startup_sweep 叶子（updated_at 3 天前）不续跑——新鲜度窗口 24h 挡住白跑');
    ok(findOrphanRunningTasks(db, 0, { includeExecuting: true }).some((t) => t.id === 'sweep-leaf'),
      'A-13 近期 startup_sweep 叶子仍在窗口内、照常续跑（自愈不受窗口误伤）');
  }
}

// ───────────────────────── B 调度器启动 vs 周期：真方法产出 ─────────────────────────
function groupB(): void {
  {
    // 启动路：includeExecuting=true ⇒ executing/running 僵尸都重排，各 0→1 条 ai-task。
    const db = mkdb();
    const old = new Date(Date.now() - 20 * 60_000).toISOString();
    addTask(db, 'ex-orphan', 'executing', old);
    addTask(db, 'run-orphan', 'running', old);
    addTask(db, 'ex-has-job', 'executing', old);
    addJob(db, 'ex-has-job', 'ai-task', 'pending');

    const s = sched(db);
    const before = [jobCount(db, 'ex-orphan'), jobCount(db, 'run-orphan'), jobCount(db, 'ex-has-job')];
    const n = s.reconcileOrphanRunningTasks(0, 'startup_reconcile_running', { includeExecuting: true });
    const after = [jobCount(db, 'ex-orphan'), jobCount(db, 'run-orphan'), jobCount(db, 'ex-has-job')];

    eq([before, after], [[0, 0, 1], [1, 1, 1]], 'B-1 ★启动重排 0→1：executing 与 running 僵尸各重生一条 ai-task，有作业者不重排');
    eq(n, 2, 'B-2 返回值如实计数（恰 2 个孤儿被救）');
    eq(jobPayload(db, 'ex-orphan')?.source, 'startup_reconcile_running', 'B-3 作业载荷 source=startup_reconcile_running（可区分周期路）');
    eq(s.pending.size, 2, 'B-4 内存队列同步入队 2 条（写库与入队两者同形）');
  }
  {
    // 周期路：不传 opts ⇒ 只认 running，executing 僵尸**不动**（运行期防双跑不变）。
    const db = mkdb();
    const old = new Date(Date.now() - 20 * 60_000).toISOString();
    addTask(db, 'ex-orphan', 'executing', old);
    addTask(db, 'run-orphan', 'running', old);

    const s = sched(db);
    const n = s.reconcileOrphanRunningTasks(2, 'periodic_reconcile_running');
    eq([n, jobCount(db, 'ex-orphan'), jobCount(db, 'run-orphan')], [1, 0, 1],
      'B-5 ★周期路只救 running、绝不碰 executing（执行体可能正在跑 ⇒ 不双跑）');
    eq(jobPayload(db, 'run-orphan')?.source, 'periodic_reconcile_running', 'B-6 周期作业载荷 source 正确');
  }
  {
    // 生产真形态走真启动路：paused+startup_sweep 的叶子重生 ai-task；父（有未终态子）不动。
    const db = mkdb();
    addPausedSweepTask(db, 'sweep-leaf');
    addPausedSweepTask(db, 'sweep-parent');
    addTask(db, 'sweep-kid', 'pending');
    db.prepare("UPDATE wa_tasks SET parent_task_id = 'sweep-parent' WHERE id = 'sweep-kid'").run();

    const s = sched(db);
    const before = [jobCount(db, 'sweep-leaf'), jobCount(db, 'sweep-parent'), jobCount(db, 'sweep-kid')];
    const n = s.reconcileOrphanRunningTasks(0, 'startup_reconcile_running', { includeExecuting: true });
    const after = [jobCount(db, 'sweep-leaf'), jobCount(db, 'sweep-parent'), jobCount(db, 'sweep-kid')];
    eq([before, after], [[0, 0, 0], [1, 0, 0]],
      'B-7 ★启动重排 0→1：扫后叶子重生 ai-task，父有未终态子则不重排（不制造父子并发）');
    eq([n, jobPayload(db, 'sweep-leaf')?.source], [1, 'startup_reconcile_running'],
      'B-8 启动返回数如实、载荷 source 正确');
  }
  {
    // 周期路：扫后形态一律不碰（只认 running）。
    const db = mkdb();
    const old = new Date(Date.now() - 20 * 60_000).toISOString();
    addPausedSweepTask(db, 'sweep-leaf', { updatedAt: old });
    const n = sched(db).reconcileOrphanRunningTasks(2, 'periodic_reconcile_running');
    eq([n, jobCount(db, 'sweep-leaf')], [0, 0], 'B-9 ★周期路对 paused+startup_sweep 不命中（防双跑口径不变）');
  }
}

// ───────────────────────── C 接线：启动传参、周期不传（剥注释后比对）─────────────────────────
function groupC(): void {
  const src = stripKeepingLines(fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/task-scheduler.ts'), 'utf-8')).join('\n');
  const lines = src.split('\n');
  const startup = lines.filter((l) => l.includes('startup_reconcile_running'));
  const periodic = lines.filter((l) => l.includes('periodic_reconcile_running'));
  eq(startup.length, 1, 'C-1 启动对账调用恰一处');
  eq(periodic.length, 1, 'C-2 周期对账调用恰一处');
  ok(startup[0]!.includes('includeExecuting: true'), 'C-3 ★启动调用传 includeExecuting: true', startup[0]?.trim());
  ok(!/includeExecuting\s*:\s*true/.test(periodic[0]!),
    'C-4 ★周期调用不传 includeExecuting: true（防双跑意图不变）', periodic[0]?.trim());
  ok(src.includes('opts: { includeExecuting?: boolean } = {}') || /includeExecuting\?: boolean/.test(src),
    'C-5 对账口签名透传 includeExecuting 给查找器');
  ok(/findOrphanRunningTasks\(this\.db,\s*graceMinutes,\s*opts\)/.test(src),
    'C-6 查找器调用透传 opts（不是只改签名不改调用）');
}

function main(): void {
  console.log('\n=== D4b A 查找器：默认 vs includeExecuting ===');
  groupA();
  console.log('\n=== D4b B 调度器启动 vs 周期：真方法产出 ===');
  groupB();
  console.log('\n=== D4b C 接线：启动传参、周期不传 ===');
  groupC();
}

try {
  main();
} catch (e) {
  console.error('套件异常：', e);
  fail++;
} finally {
  try { fs.rmSync(tmpdir, { recursive: true, force: true }); } catch { /* best-effort */ }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261208_1_fix_d4b: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}
