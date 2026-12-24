/**
 * zx_20261221_1 S2（M-04）：「在场扫描」的唯一真源（零 electron / 零 UI，rr 可直跑真实现）。
 *
 * 病根（真标本 9b198186 · `plans/improve/zx_20261221_1.md` §1.1 G3）：
 *   `main/index.ts` 的 20s 在场扫描只按 `wa_jobs WHERE status='running' AND type IN ('ai-task','resume-ai-task')`
 *   统计在场；而 `scanReadyTasks` 自动拉起 `pending` 任务走**内存软闸、不写 wa_jobs 行**
 *   （`task-scheduler.ts:910`）⇒ auto-pull 首跑期间顶部「执行中 N」在场条 / 窗口标题 / 托盘运行菜单**全空**。
 *
 * 治法：真源改为「`wa_tasks` 执行态（planning/preparing/executing/running）∪ `wa_jobs` running 作业」，
 *   按 `taskId` **union 去重**（有作业行时优先用作业行那一份，`started_at` 沿用既有口径）。
 *
 * 起跑时刻的回落次序（依次取、取不到不编）：
 *   ① 作业行 `started_at`（仅作业行来源有）；
 *   ② `context_json.run_start_baseline.at`（run 起点基线，ISO）；
 *   ③ 最近一次进入执行态的 `task.status_changed.occurred_at`（读 `wa_event_log`）；
 *   ④ `wa_tasks.updated_at`；
 *   ⑤ 全取不到 ⇒ `elapsedSec = 0`（不编假时长），仍如实列在场。
 *
 * ⚠ 载荷形状（`PresenceTask`）与原扫描**逐字段同形** —— `presence.update` 的形状与开关一字未改；
 *   本模块只换「数据源」，不碰窗口标题/托盘菜单/`PresenceBar.tsx` 的消费面。
 */
import type Database from 'better-sqlite3';

/** 在场快照的一项（`presence.update` 载荷里的元素，**逐字段**沿用既有形状）。 */
export interface PresenceTask {
  taskId: string;
  projectId?: string;
  title: string;
  tokens: number;
  elapsedSec: number;
  staleSec: number;
  updatedAt: string | null;
}

/** 一次扫描的结果：`tasks` 即载荷；`runKeys` 与之对齐（每项的 run 身份，供超长回话「每 run 一次」判重）。 */
export interface PresenceSnapshot {
  tasks: PresenceTask[];
  runKeys: string[];
}

/** 在册的「任务执行态」——本轮新增的真源面。 */
export const PRESENCE_TASK_STATUSES: readonly string[] = ['planning', 'preparing', 'executing', 'running'];
/** 在册的执行作业类型（原真源，保留为优先来源）。 */
export const PRESENCE_JOB_TYPES: readonly string[] = ['ai-task', 'resume-ai-task'];
/** 刚起跑的静默窗（秒）：沿用既有门槛（`now - st < 20_000` ⇒ 不入场）。 */
export const PRESENCE_MIN_ELAPSED_SEC = 20;

export interface PresenceCollectOpts {
  minElapsedSec?: number;
  taskStatuses?: readonly string[];
  jobTypes?: readonly string[];
}

/** 把 DB 里两种时间写法（`YYYY-MM-DD HH:MM:SS` 的 UTC / ISO）统一成毫秒；取不到 ⇒ 0（不编）。 */
export function presenceTimeMs(value: unknown): number {
  const s = String(value ?? '').trim();
  if (!s) return 0;
  const iso = /(?:Z|[+-]\d\d:?\d\d)$/.test(s) ? s : `${s.replace(' ', 'T')}Z`;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

/** 任务行（只取本扫描用到的列）。 */
interface PresenceTaskRow {
  id: string;
  project_id?: string | null;
  title?: string | null;
  updated_at?: string | null;
  context_json?: string | null;
}

function countTokens(db: Database.Database, taskId: string): number {
  try {
    const r = db.prepare('SELECT COALESCE(SUM(token_count), 0) AS t FROM wa_task_conversations WHERE task_id = ?').get(taskId) as { t?: number } | undefined;
    return Math.max(0, Number(r?.t) || 0);
  } catch { return 0; }
}

function staleSecOf(updatedAt: string | null | undefined, now: number): number {
  const upMs = presenceTimeMs(updatedAt);
  return upMs > 0 ? Math.max(0, Math.floor((now - upMs) / 1000)) : 0;
}

/**
 * 无作业行的执行中任务：起跑时刻按「run 起点基线 → 最近一次进入执行态事件 → updated_at」依次回落。
 * 全取不到 ⇒ 0（`elapsedSec` 写 0，不编）。
 */
export function taskStartedMs(db: Database.Database, row: PresenceTaskRow): number {
  // ② run 起点基线（`context_json.run_start_baseline.at`，ISO）
  try {
    const ctx = JSON.parse(row.context_json || '{}') as { run_start_baseline?: { at?: unknown } };
    const at = presenceTimeMs(ctx?.run_start_baseline?.at);
    if (at > 0) return at;
  } catch { /* 坏账 ⇒ 回落下一支 */ }
  // ③ 最近一次进入执行态的 status_changed 事件
  try {
    const st = db.prepare(
      `SELECT occurred_at FROM wa_event_log
        WHERE aggregate_id = ? AND event_type = 'task.status_changed'
          AND json_valid(payload) AND json_extract(payload, '$.newStatus') IN (${PRESENCE_TASK_STATUSES.map(() => '?').join(',')})
        ORDER BY id DESC LIMIT 1`,
    ).get(row.id, ...PRESENCE_TASK_STATUSES) as { occurred_at?: string } | undefined;
    const at = presenceTimeMs(st?.occurred_at);
    if (at > 0) return at;
  } catch { /* 表不在 / 查询失败 ⇒ 回落下一支 */ }
  // ④ updated_at
  return presenceTimeMs(row.updated_at);
}

/**
 * 采集在场快照：`wa_jobs` running 作业 ∪ `wa_tasks` 执行态，按 `taskId` 去重。
 *
 * ⚠ 去重次序：**先作业行、后任务行**——有作业行的任务沿用作业行的 `started_at`（既有口径），
 *   任务行只补「没有作业行的执行中任务」（auto-pull 首跑形态）。
 */
export function collectPresenceSnapshot(
  db: Database.Database,
  now: number,
  opts: PresenceCollectOpts = {},
): PresenceSnapshot {
  const minElapsedMs = Math.max(0, Number(opts.minElapsedSec ?? PRESENCE_MIN_ELAPSED_SEC)) * 1000;
  const taskStatuses = opts.taskStatuses ?? PRESENCE_TASK_STATUSES;
  const jobTypes = opts.jobTypes ?? PRESENCE_JOB_TYPES;
  const tasks: PresenceTask[] = [];
  const runKeys: string[] = [];
  const seen = new Set<string>();

  // ① 作业行（原真源，保留为优先来源）
  let jobRows: Array<{ payload: string; started_at: string | null }> = [];
  try {
    jobRows = db.prepare(
      `SELECT payload, started_at FROM wa_jobs WHERE status = 'running' AND type IN (${jobTypes.map(() => '?').join(',')})`,
    ).all(...jobTypes) as Array<{ payload: string; started_at: string | null }>;
  } catch { jobRows = []; }

  for (const j of jobRows) {
    const payload = (() => { try { return JSON.parse(j.payload) as { taskId?: string; projectId?: string }; } catch { return {} as { taskId?: string; projectId?: string }; } })();
    const tid = payload.taskId;
    if (!tid || seen.has(tid)) continue;
    const st = presenceTimeMs(j.started_at);
    if (!st || now - st < minElapsedMs) continue;
    const tRow = db.prepare('SELECT title, updated_at FROM wa_tasks WHERE id = ?').get(tid) as { title?: string; updated_at?: string | null } | undefined;
    seen.add(tid);
    tasks.push({
      taskId: tid, projectId: payload.projectId, title: tRow?.title || '',
      tokens: countTokens(db, tid), elapsedSec: Math.floor((now - st) / 1000),
      staleSec: staleSecOf(tRow?.updated_at, now), updatedAt: tRow?.updated_at ?? null,
    });
    runKeys.push(String(j.started_at || ''));
  }

  // ② 任务执行态（本轮新增：auto-pull 首跑等无作业行的执行也进场）
  let taskRows: PresenceTaskRow[] = [];
  try {
    taskRows = db.prepare(
      `SELECT id, project_id, title, updated_at, context_json FROM wa_tasks WHERE status IN (${taskStatuses.map(() => '?').join(',')})`,
    ).all(...taskStatuses) as PresenceTaskRow[];
  } catch { taskRows = []; }

  for (const r of taskRows) {
    const tid = r.id;
    if (!tid || seen.has(tid)) continue;
    const st = taskStartedMs(db, r);
    // 已知刚起跑（< 静默窗）⇒ 不入场（与作业行同尺）；取不到起跑时刻 ⇒ 仍列在场、elapsedSec 写 0（不编）。
    if (st > 0 && now - st < minElapsedMs) continue;
    seen.add(tid);
    tasks.push({
      taskId: tid, projectId: r.project_id ?? undefined, title: r.title || '',
      tokens: countTokens(db, tid), elapsedSec: st > 0 ? Math.floor((now - st) / 1000) : 0,
      staleSec: staleSecOf(r.updated_at, now), updatedAt: r.updated_at ?? null,
    });
    runKeys.push(st > 0 ? new Date(st).toISOString() : '');
  }

  return { tasks, runKeys };
}

/** 只要载荷（= `presence.update` 的 `tasks`）时的薄壳；判据与取数全在 `collectPresenceSnapshot` 一处。 */
export function collectPresenceTasks(db: Database.Database, now: number, opts: PresenceCollectOpts = {}): PresenceTask[] {
  return collectPresenceSnapshot(db, now, opts).tasks;
}
