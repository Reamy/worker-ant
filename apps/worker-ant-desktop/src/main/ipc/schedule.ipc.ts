/**
 * zx_20261215_2 S2（主线一·定时任务）：**定时计划管理面的 IPC**。
 *
 * 四个通道（方案 §S2 钉死的名字，renderer 管理页与 preload 消费同一份）：
 *   · `schedule:list`   —— 列表（含最近一次促发的 cron 任务链接；读不到如实回 error，不编 0）;
 *   · `schedule:create` —— 新建（prompt 非空 / cron 合法 / interval 正整数，校验真源在 schedule-store）;
 *   · `schedule:toggle` —— 启停（不传 enabled ⇒ 取反；重新启用按裁定对齐排期）;
 *   · `schedule:update` —— 调整计划（zx_20261215_5：一次性/每N分钟/cron 与任务字段；仅 generic 可改）;
 *   · `schedule:delete` —— 删除计划（已促发的任务行保留作历史）。
 *
 * 边界：**这里只写 `wa_schedules`**——到点扫/落任务行在 core/schedule-trigger.ts（主进程挂载），
 *   任务执行走既有 `task-scheduler`。写库与 async-task-store / schedule-store 同一窄 DB 面口径。
 */
import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import {
  ScheduleInputError,
  createSchedule,
  deleteSchedule,
  listSchedules,
  toggleSchedule,
  updateSchedule,
  type ScheduleCreateInput,
  type ScheduleDb,
  type ScheduleUpdatePatch,
} from '../core/schedule-store.js';

/** 统一错误信封（与 improvement.ipc / renderer 的 `ipcCall` 同形）。 */
function fail(code: string, err: unknown): { error: { code: string; message: string } } {
  const message = err instanceof Error ? err.message : String(err);
  const errorCode = err instanceof ScheduleInputError ? err.code : code;
  return { error: { code: errorCode, message } };
}

export function initScheduleIpc(
  db: Database.Database,
  opts: { ensureProject?: () => string } = {},
): void {
  const sdb = db as unknown as ScheduleDb;

  ipcMain.handle('schedule:list', async () => {
    try {
      return { data: { items: listSchedules(sdb) } };
    } catch (err) {
      return fail('SCHEDULE_LIST_FAILED', err);
    }
  });

  ipcMain.handle('schedule:create', async (_event, input?: ScheduleCreateInput) => {
    try {
      const item = createSchedule(sdb, (input ?? {}) as ScheduleCreateInput, {
        ...(opts.ensureProject ? { ensureProject: opts.ensureProject } : {}),
      });
      return { data: { item } };
    } catch (err) {
      return fail('SCHEDULE_CREATE_FAILED', err);
    }
  });

  ipcMain.handle('schedule:toggle', async (_event, id?: unknown, enabled?: unknown) => {
    try {
      const sid = String(id ?? '').trim();
      if (!sid) return { error: { code: 'BAD_REQUEST', message: '缺少计划 id' } };
      const flag = typeof enabled === 'boolean' ? enabled : undefined;
      const item = toggleSchedule(sdb, sid, flag);
      if (!item) return { error: { code: 'NOT_FOUND', message: `计划不存在：${sid}` } };
      return { data: { item } };
    } catch (err) {
      return fail('SCHEDULE_TOGGLE_FAILED', err);
    }
  });

  ipcMain.handle('schedule:update', async (_event, id?: unknown, patch?: ScheduleUpdatePatch) => {
    try {
      const sid = String(id ?? '').trim();
      if (!sid) return { error: { code: 'BAD_REQUEST', message: '缺少计划 id' } };
      const item = updateSchedule(sdb, sid, (patch ?? {}) as ScheduleUpdatePatch);
      if (!item) return { error: { code: 'NOT_FOUND', message: `计划不存在：${sid}` } };
      return { data: { item } };
    } catch (err) {
      return fail('SCHEDULE_UPDATE_FAILED', err);
    }
  });

  ipcMain.handle('schedule:delete', async (_event, id?: unknown) => {
    try {
      const sid = String(id ?? '').trim();
      if (!sid) return { error: { code: 'BAD_REQUEST', message: '缺少计划 id' } };
      const deleted = deleteSchedule(sdb, sid);
      if (!deleted) return { error: { code: 'NOT_FOUND', message: `计划不存在：${sid}` } };
      return { data: { ok: true, id: sid } };
    } catch (err) {
      return fail('SCHEDULE_DELETE_FAILED', err);
    }
  });
}
