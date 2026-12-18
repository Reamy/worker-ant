/**
 * zx_20261218_14 S2：广告触发用到的**运行态读数**（零 electron、零网络；rr 可喂内存库直跑）。
 * 从 `ipc/ads.ipc.ts` 抽出，是为了让「长后台任务起点」「本地日界」这两条判据可被受控回归钉住。
 */
import { parseDbTime } from '@worker-ant/shared-types';

export interface AdRuntimeDb {
  prepare(sql: string): { get(...args: unknown[]): unknown };
}

/** 本地时区当日 0 点（ms）——用于「每日 ≤20」计数窗。 */
export function localDayStartMs(nowMs: number): number {
  const d = new Date(nowMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}

/**
 * 最早一条「长后台工作」的起点（ms）；无则 `null`。
 * 两个数据源（缺表/缺列 ⇒ 该源无数据，不抛）：
 *   · `wa_jobs`：`status='running' AND type IN ('ai-task','resume-ai-task')`
 *   · `wa_background_jobs`：`status='running'`
 * 库内时刻是 UTC 无 Z 串 ⇒ 一律走 `parseDbTime`（唯一真源），不手拼 Z。
 */
export function longRunningSinceMs(db: AdRuntimeDb, nowMs: number): number | null {
  const candidates: number[] = [];
  const readMin = (sql: string): void => {
    try {
      const row = db.prepare(sql).get() as { t?: string | null } | undefined;
      const d = parseDbTime(row?.t);
      if (d && Number.isFinite(d.getTime())) candidates.push(d.getTime());
    } catch { /* 缺表/缺列 ⇒ 该源无数据 */ }
  };
  readMin("SELECT MIN(started_at) AS t FROM wa_jobs WHERE status = 'running' AND type IN ('ai-task','resume-ai-task') AND started_at IS NOT NULL");
  readMin("SELECT MIN(started_at) AS t FROM wa_background_jobs WHERE status = 'running' AND started_at IS NOT NULL");
  if (candidates.length === 0) return null;
  const min = Math.min(...candidates);
  if (!Number.isFinite(min) || min > nowMs) return null;
  return min;
}
