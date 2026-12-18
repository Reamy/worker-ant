/**
 * zx_20261201_1 S4 生产接线（F8 异步任务面 / O2 在途配额）——**把端口接到真任务引擎**。
 *
 * §18.9 未接线项 #2 的收口：`async-tasks.ts` 的 `AsyncTaskStore` 此前只有 rr 的假 store，
 *   真机 `POST /api/v1/tasks` 落不到任何地方（404/无处可去）。本模块是**唯一的生产实现**：
 *   把端交来的活落成一条 `wa_tasks`（`status='pending'`、`source='terminal'`），由既有调度器
 *   按 `pending` 拾起——**不另造一套任务执行器**（复用既有 `task-scheduler` 的取件口径）。
 *
 * 三条纪律：
 *   ① **归属可查**：`context_json.terminal_id` 是「这件活是谁交的」的唯一来源；
 *      `ownerOf` 只认 `source='terminal'` 且带 `terminal_id` 的行——旧的用户/中继任务不属于任何端。
 *   ② **在途可数**：`inFlight` 只数**非终态**（completed/failed/archived 不算在跑），与 `async-tasks.ts`
 *      的配额判据同一把尺（"终态"只此一处）。
 *   ③ **叫停真落账**：`cancel` 把非终态行置 `archived`（本仓的"停"就是归档；不新增状态值）。
 *      已终态 ⇒ 返回 false（不谎称"停成功"）。
 *   ④ **定时任务的 cron 行不沾端**（zx_20261215_2 S2）：`source='cron'` 的定时计划任务行
 *      不属于任何端——`ownerOf` 对它回 null（端口查它 403）；`inFlight` 只数 `source='terminal'`，
 *      故 cron 行天然不占端配额（不新增配额代码）。
 *
 * 零 electron：只认一个窄 DB 面（`prepare().get/all/run`），rr 用 node:sqlite 内存库直跑真实现。
 */

import { randomUUID } from 'node:crypto';
import type { AsyncTaskState, AsyncTaskStore, AsyncTaskView } from './async-tasks.js';

/** 本模块用到的最小 DB 面（`node:sqlite` 与 `better-sqlite3` 同形）。 */
export interface AsyncTaskStoreDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): { changes?: number };
  };
}

/** 任务库里算「终态」的三个值（与 `inFlight`/`cancel` 同一把尺）。 */
const TERMINAL_STATUSES: readonly string[] = ['completed', 'failed', 'archived'];

/**
 * `wa_tasks.status` → 端口三态口径（`AsyncTaskState`）。
 *
 * 映射原则：**不认识的当"还没成"，绝不谎称 done**。`paused` 是在途（人可能恢复它），
 *   故归 `running` 而非终态——端据此知道"还没完"，而不是收到一个假 "done"。
 */
export function asyncStateOf(status: unknown): AsyncTaskState {
  switch (String(status ?? '')) {
    case 'pending':
    case 'planning':
    case 'preparing':
      return 'queued';
    case 'executing':
    case 'running':
    case 'investigating':
    case 'stabilizing':
    case 'paused':
      return 'running';
    case 'completed':
      return 'done';
    case 'failed':
      return 'failed';
    case 'archived':
      return 'cancelled';
    default:
      return 'queued';
  }
}

/** 标题派生：取那句话前 40 字（与中继任务标题同一取舍——人能认出"这件活是什么"）。 */
export function asyncTaskTitle(prompt: string): string {
  const p = String(prompt ?? '').replace(/\s+/g, ' ').trim();
  if (!p) return '端交来的一件事';
  return p.length > 40 ? `${p.slice(0, 40)}…` : p;
}

export interface AsyncTaskStoreDeps {
  db: AsyncTaskStoreDb;
  /** 选/建一个承接端任务的**活跃**项目（生产＝`ensureRelayProject`）。 */
  ensureProject(): string;
}

function contextOf(raw: unknown): Record<string, unknown> {
  try {
    const o = JSON.parse(String(raw ?? '{}'));
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * 造一个落 `wa_tasks` 的 `AsyncTaskStore`。
 *
 * `create` **同步**返回 id（端口判据 1：提交耗时与任务时长无关）——这里只做一次 INSERT，
 *   不 await 任何执行器。
 */
export function createAsyncTaskStore(deps: AsyncTaskStoreDeps): AsyncTaskStore {
  const { db } = deps;

  const create = (input: {
    terminalId: string;
    kind: string;
    requestId: string | null;
    prompt: string;
    acceptance: string | null;
    threadId: string | null;
  }): string => {
    const projectId = deps.ensureProject();
    if (!projectId) throw new Error('no active project for terminal task');
    const id = randomUUID();
    const ctx: Record<string, unknown> = {
      terminal_id: input.terminalId,
      terminal_kind: input.kind,
      async_task: true,
      ...(input.requestId ? { request_id: input.requestId } : {}),
      ...(input.threadId ? { thread_id: input.threadId } : {}),
    };
    db.prepare(
      'INSERT INTO wa_tasks (id, project_id, title, description, status, source, position_id, acceptance_criteria, priority, context_json, thread_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      id,
      projectId,
      asyncTaskTitle(input.prompt),
      input.prompt,
      'pending',
      'terminal',
      '',
      input.acceptance ?? '',
      0,
      JSON.stringify(ctx),
      // zx_20261201_3 C4-a 修：`thread_id` 也要写进**列**（`onCompleted` 从列读；只写 context_json 会让
      //   任务完成的 thread 事件永远写不进去）。
      input.threadId ?? '',
    );
    return id;
  };

  const status = (taskId: string): AsyncTaskView | null => {
    const row = db.prepare('SELECT id, status, context_json FROM wa_tasks WHERE id = ?').get(taskId) as
      | { id?: string; status?: string; context_json?: string }
      | undefined;
    if (!row?.id) return null;
    const ctx = contextOf(row.context_json);
    const summary = typeof ctx.async_summary === 'string'
      ? ctx.async_summary
      : typeof ctx.result_summary === 'string'
        ? ctx.result_summary
        : undefined;
    return {
      taskId: row.id,
      state: asyncStateOf(row.status),
      ...(summary ? { summary } : {}),
    };
  };

  const inFlight = (terminalId: string): number => {
    // 只数 `source = 'terminal'` 的行：`source='cron'` 的定时任务行与用户/中继行不占任何端的在途配额。
    const row = db.prepare(
      `SELECT COUNT(*) AS c FROM wa_tasks
        WHERE source = 'terminal'
          AND json_extract(context_json, '$.terminal_id') = ?
          AND status NOT IN ('completed','failed','archived')`,
    ).get(terminalId) as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  };

  const ownerOf = (taskId: string): string | null => {
    const row = db.prepare('SELECT source, context_json FROM wa_tasks WHERE id = ?').get(taskId) as
      | { source?: string; context_json?: string }
      | undefined;
    // 只认端交的任务：用户/中继/cron 的任务不属于任何端（返回 null ⇒ 端口回 403 not_your_task）。
    // 归属排除：**`source='cron'` 的定时计划任务行即便在库，也回 null**（见 `isCronTaskSource`）。
    if (row?.source && isCronTaskSource(row.source)) return null;
    if (!row || row.source !== 'terminal') return null;
    const ctx = contextOf(row.context_json);
    const tid = typeof ctx.terminal_id === 'string' ? ctx.terminal_id.trim() : '';
    return tid || null;
  };

  const cancel = (taskId: string): boolean => {
    const r = db.prepare(
      `UPDATE wa_tasks SET status = 'archived', updated_at = datetime('now')
        WHERE id = ? AND status NOT IN ('completed','failed','archived')`,
    ).run(taskId);
    return Number(r?.changes ?? 0) > 0;
  };

  return { create, status, inFlight, cancel, ownerOf };
}

/** 终态清单（供 rr 与调用方引用，避免在两处各抄一份字面量）。 */
export function isTerminalAsyncStatus(status: unknown): boolean {
  return TERMINAL_STATUSES.includes(String(status ?? ''));
}

/** 定时计划促发的任务行来源值（`wa_schedules` → `wa_tasks`，见 core/schedule-trigger.ts）。 */
export const CRON_TASK_SOURCE = 'cron';

/**
 * 是否定时计划促发的任务行（`source='cron'`）。
 *
 * 这是「归属排除」与「配额排除」的同一把尺：cron 行**不属于任何端**（`ownerOf` 回 null）且
 *   **不占端在途配额**（`inFlight` 只数 `source='terminal'`）。rr 多源归属标本直跑本谓词。
 */
export function isCronTaskSource(source: unknown): boolean {
  return String(source ?? '') === CRON_TASK_SOURCE;
}
