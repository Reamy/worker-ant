/**
 * zx_20261219_1 S2：**桌面端基本信息匿名上报**的 IPC 壳（`usage:getState` / `usage:setEnabled`）。
 *
 * 判定与上报真源在 `core/desktop-usage-report.ts`；本文件只读写设置开关并返回状态，不复制校验。
 * `usage_report.enabled` 缺省开（`readBoolSetting` 语义），写 `'true'`/`'false'`。
 */
import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import { readBoolSetting, readSettingRaw } from '../core/settings-bool.js';
import { DESKTOP_USAGE_ENDPOINT, DESKTOP_USAGE_SETTING_KEYS } from '../core/desktop-usage-report.js';

export interface UsageReportStatePayload {
  enabled: boolean;
  lastReportedAt: string | null;
  endpoint: string;
}

export function initUsageReportIpc(db: Database.Database): void {
  ipcMain.handle('usage:getState', () => {
    try {
      const payload: UsageReportStatePayload = {
        enabled: readBoolSetting(db, DESKTOP_USAGE_SETTING_KEYS.enabled),
        lastReportedAt: readSettingRaw(db, DESKTOP_USAGE_SETTING_KEYS.lastReportedAt) || null,
        endpoint: DESKTOP_USAGE_ENDPOINT,
      };
      return { data: payload };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });

  ipcMain.handle('usage:setEnabled', (_event, input?: { enabled?: unknown }) => {
    try {
      if (typeof input?.enabled !== 'boolean') {
        return { error: { code: 'INVALID_REQUEST', message: 'enabled 必须是布尔值' } };
      }
      const enabled = input.enabled;
      db.prepare(
        `INSERT INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(DESKTOP_USAGE_SETTING_KEYS.enabled, enabled ? 'true' : 'false');
      return { data: { ok: true, enabled } };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } };
    }
  });
}
