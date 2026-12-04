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

export interface NumberSettingResolution {
  /** 生效值（合法配置或 fallback）。 */
  value: number;
  /** `setting` = 库里有合法值；`default` = 未配置 / 非法 / 读失败，用了 fallback。 */
  source: 'setting' | 'default';
  /** 库内原始值（未配置/读失败为 null）。 */
  raw: string | null;
}

/**
 * zx_20261204_11 A「放」：与 `readNumberSetting` 同一套判据，额外回「这个值是不是缺省」。
 *
 * 为什么要多一个 source：首屏预检要把「未落库 ⇒ 用引擎缺省」如实标成**缺省口径**，
 *   不能显示得像用户配过；而判据仍只在这里一份（`readNumberSetting` 改为取本函数的 `.value`）。
 */
export function readNumberSettingWithSource(
  db: NumberSettingDb,
  key: string,
  fallback: number,
  opts: NumberSettingOpts = {},
): NumberSettingResolution {
  let raw: string | null = null;
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(key) as { value?: string } | undefined;
    raw = row?.value == null ? null : String(row.value);
    if (raw === null || raw.trim() === '') return { value: fallback, source: 'default', raw };
    const n = Number(raw);
    if (!Number.isFinite(n)) return { value: fallback, source: 'default', raw };
    if (n === 0 && opts.allowZero !== true) return { value: fallback, source: 'default', raw };
    if (n < 0) return { value: fallback, source: 'default', raw };
    if (opts.min !== undefined && n < opts.min) return { value: fallback, source: 'default', raw };
    if (opts.max !== undefined && n > opts.max) return { value: fallback, source: 'default', raw };
    return { value: Math.floor(n), source: 'setting', raw };
  } catch {
    return { value: fallback, source: 'default', raw };
  }
}

export function readNumberSetting(
  db: NumberSettingDb,
  key: string,
  fallback: number,
  opts: NumberSettingOpts = {},
): number {
  return readNumberSettingWithSource(db, key, fallback, opts).value;
}
