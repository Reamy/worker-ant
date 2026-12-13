/**
 * S2（`plans/improve/zx_20261208_4.md` §5）「可计数即计数，不造数」——导航徽标的**初值自取出口**。
 *
 * 只做一件事：`nav:badges` 回一次 `computeNavBadges(db)` 的结果。
 *
 * 为什么需要它（与 `im:unread` 的初值自取同一取舍）：
 *   启动首推（`scheduleNavBadgesRefresh(db, 0)`）可能早于渲染进程订阅——窗口还没建好，
 *   那一次推送就丢了；不自取的话 `renderer` 要等下一跳事件（或 20s 扫描）才亮徽标。
 *
 * ⚠ **只回数、不算账**：四个口径的真源仍只在 `core/nav-badges.ts`（本文件不写任何 SQL、不写库）。
 * ⚠ 只读、无闸（承 `devices:list` / `approval:inbox` 先例）：徽标只是「有几件」，不构成动作。
 */
import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import { computeNavBadges } from '../core/nav-badges.js';

/** 与其它 ipc 模块同一失败信封形状（renderer 的 `ipcCall` 靠它判成败）。 */
interface IpcFailure { error: { code: string; message: string } }

export function initNavBadgesIpc(db: Database.Database): void {
  ipcMain.handle('nav:badges', async () => {
    try {
      return { data: computeNavBadges(db) };
    } catch (e) {
      return { error: { code: 'INTERNAL', message: (e as Error)?.message || String(e) } } satisfies IpcFailure;
    }
  });
}
