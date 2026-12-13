/**
 * zx_20261022_2 批三（毛选·矛盾论）: 孤立刻 `running` 的周期对账。
 *
 * 病根：`TaskScheduler.start()` 的对账只在**进程启动时**跑一次（`zx_20260907 M5`）。
 * 运行期的任务是"状态行写了 running、却没有执行作业消费"的僵尸时，只等重启这**一次偶然**——
 * 真库 `0ba7a0d4` 的两个 M1 子任务正是这样躺到重启才被救起。
 *
 * 判据默认只认 `running`，**不碰 `executing`**：后者是执行体已认领的态，运行期误判会双跑。
 * `hasPendingExecutionJob` 取既有真源（`task-jobs.ts`），不在此手抄载荷匹配式。
 *
 * zx_20261208_1 D4b「进程重启后执行中的任务成僵尸」：运行期不碰 `executing` 是对的；但**进程刚起**
 *   时内存里没有任何执行体，上一进程遗留的执行态也是僵尸。此前启动对账同样只认 `running`，
 *   于是它们只能等用户手点「继续」。
 *
 *   ⚠ 生产里真正躺在库里的**不是** `executing`：`main/index.ts` 先 `initDatabase()`、后 `scheduler.start()`，
 *   而 `database.ts` 的启动清扫已把全部 `executing/preparing` 经 `pauseTask` 改写成
 *   `paused + pause_reason='startup_sweep'`。故启动对账开 `includeExecuting` 时必须一并认
 *   **这个扫后形态**，否则判据恒匹配 0、等于没修。真库标本 `57dcf166` 正是此形（自 2026-11-15 躺尸）。
 *
 *   **叶子限定**：扫后 paused 的任务只在「无未终态子任务」时纳入。父若同时被拉起，会经
 *   `chainBlockReason` 挡子，而自愈的 `reconcileStalledSubtasks` 又绕过扫描直派悬空子 ⇒ 父子并发；
 *   叶子无此问题（等价用户手点「继续」的断点续跑）。`running/executing/preparing` 分支维持原判据。
 *   **只有启动对账传 true**；周期对账仍走默认，运行期防双跑的意图一字不改。
 */
import { hasPendingExecutionJob, TERMINAL_STATUSES, type TaskJobDb } from './task-jobs.js';
import { PAUSE_REASON_STARTUP_SWEEP } from './pause-reason.js';
import { utcSql } from './sql-time.js';

export interface OrphanRunningTask {
  id: string;
  project_id: string | null;
}

/** 默认判据只认 `running`（运行期用，防双跑）。`includeExecuting` 时扩为"在跑但可能没执行体"的全集。 */
export const ORPHAN_RUNNING_STATUSES = ['running'] as const;
export const ORPHAN_INFLIGHT_STATUSES = ['running', 'executing', 'preparing'] as const;

/**
 * zx_20261208_1 D4b+：「启动续跑 startup_sweep 叶子」的**新鲜度窗口**（小时）。
 * 只捡近期被扫暂停的（真·崩溃/重启中断）自动续跑；三周前就卡死的陈旧 startup_sweep 叶子
 * （如 `57dcf166`）不翻出来白跑——那类应留在 `paused` 待人工处置。24h 足以覆盖"崩溃→重启"。
 */
export const STARTUP_SWEEP_RESUME_WINDOW_HOURS = 24;

export interface FindOrphanRunningOptions {
  /**
   * 启动对账专用：一并纳入「在跑但可能没执行体」的上一进程残留——
   *   · `executing` / `preparing` / `running`；
   *   · 以及被启动清扫改写的 `paused + pause_reason='startup_sweep'`，**仅限叶子**
   *     （无未终态子任务，避免父+子并发，见文件头注记）。
   * 运行期不得传——那时执行体可能在跑，纳入 executing 即误判双跑。
   */
  includeExecuting?: boolean;
}

/**
 * 找出「status ∈ 在跑态 ∧ 无在途执行作业 ∧ 已过宽限窗」的任务（**只找不动**）。
 *
 * @param graceMinutes 宽限分钟数；`0`/缺省表示不设时间约束（启动对账用——进程刚起，
 *   时间不是判据，缺作业才是）。周期对账传 2：刚被置 running、作业尚在途中者不得误判。
 * @param opts.includeExecuting 启动路传 true，把 `executing`/`preparing` 及启动清扫的扫后形态
 *   （`paused + startup_sweep` 的叶子）也纳入孤儿候选；缺省（周期路）只认 `running`，
 *   **不碰 executing**——运行期执行体可能正在跑。
 */
export function findOrphanRunningTasks(
  db: TaskJobDb,
  graceMinutes = 0,
  opts: FindOrphanRunningOptions = {},
): OrphanRunningTask[] {
  const minutes = Math.max(0, Math.floor(Number(graceMinutes) || 0));
  const timeFilter = minutes > 0 ? ` AND ${utcSql('t.updated_at')} < datetime('now', ?)` : '';
  const params: unknown[] = [];
  let statusFilter: string;

  if (opts.includeExecuting) {
    const statuses = ORPHAN_INFLIGHT_STATUSES;
    // 启动清扫的扫后形态：paused + startup_sweep，且**叶子**（无未终态子任务）才纳入——
    //   父同时被拉起会与自愈直派的子并发（见文件头注记）。
    // zx_20261208_1 D4b+：再叠一道**新鲜度窗口**——`updated_at`（=被扫暂停的时刻）在窗口内才续跑，
    //   避免把三周前就卡死的陈旧 startup_sweep 叶子翻出来白跑；刚崩溃重启的照常自愈。
    const terminalPlaceholders = TERMINAL_STATUSES.map(() => '?').join(',');
    const pausedSweep = `(t.status = 'paused'`
      + ` AND json_valid(t.context_json)`
      + ` AND json_extract(t.context_json, '$.pause_reason') = ?`
      + ` AND ${utcSql('t.updated_at')} > datetime('now', ?)`
      + ` AND NOT EXISTS (SELECT 1 FROM wa_tasks c WHERE c.parent_task_id = t.id`
      + ` AND c.status NOT IN (${terminalPlaceholders})))`;
    statusFilter = `(t.status IN (${statuses.map(() => '?').join(',')}) OR ${pausedSweep})`;
    params.push(...statuses, PAUSE_REASON_STARTUP_SWEEP, `-${STARTUP_SWEEP_RESUME_WINDOW_HOURS} hours`, ...TERMINAL_STATUSES);
  } else {
    statusFilter = `t.status IN (${ORPHAN_RUNNING_STATUSES.map(() => '?').join(',')})`;
    params.push(...ORPHAN_RUNNING_STATUSES);
  }

  if (minutes > 0) params.push(`-${minutes} minutes`);
  const rows = db.prepare(
    `SELECT t.id, t.project_id FROM wa_tasks t WHERE ${statusFilter}${timeFilter}`
  ).all(...params) as OrphanRunningTask[];
  return rows.filter(t => !hasPendingExecutionJob(db, t.id));
}
