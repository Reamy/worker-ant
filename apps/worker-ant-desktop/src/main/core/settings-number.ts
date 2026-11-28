/**
 * zx_20261125_2 B1「时」：**数值型 setting** 的唯一读口（零依赖，rr 可直跑真实现）。
 *
 * 既有 `policy-config.ts` 内有一份私有 `readNumberSetting`，但那是 policy 专用；
 * B1 的 `engine.run_timeout_ms` 不能经 policy 模块（会把 policy 引擎拖进执行器依赖）。
 * 故单列一份最小读口：空 / 非有限数 / 负数 / 低于 min / 高于 max 一律回落缺省，
 * **不把脏值当 0**（0 对时限是非法值，不是“关”）。
 */
export interface NumberSettingDb {
  prepare(sql: string): { get(...args: unknown[]): unknown };
}

export interface NumberSettingOpts {
  /** 允许的最小值（含）。低于它按缺省。缺省不限。 */
  min?: number;
  /** 允许的最大值（含）。高于它按缺省。缺省不限。 */
  max?: number;
  /** 是否允许 0（缺省 false：0 视为非法/未配置，回落 fallback）。 */
  allowZero?: boolean;
}

export function readNumberSetting(
  db: NumberSettingDb,
  key: string,
  fallback: number,
  opts: NumberSettingOpts = {},
): number {
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(key) as { value?: string } | undefined;
    if (row?.value == null || String(row.value).trim() === '') return fallback;
    const n = Number(row.value);
    if (!Number.isFinite(n)) return fallback;
    if (n === 0 && opts.allowZero !== true) return fallback;
    if (n < 0) return fallback;
    if (opts.min !== undefined && n < opts.min) return fallback;
    if (opts.max !== undefined && n > opts.max) return fallback;
    return Math.floor(n);
  } catch {
    return fallback;
  }
}
