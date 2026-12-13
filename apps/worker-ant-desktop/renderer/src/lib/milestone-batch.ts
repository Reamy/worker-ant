/**
 * zx_20261206_1 S18：方案里程碑「开始实施」批量建单的**唯一目标集合判据**。
 *
 * 纯函数、零 IO：只回答「哪些行该建、按什么顺序」；空判据/前置依赖/建单失败
 * 由调用方（`useMilestoneBoard`）逐条判，不在本文件猜。
 *
 * 纪律：
 *   · 只选 `status='pending'` 且 `implemented_by_task_id` 为空的行；
 *     doing / done / 已有落地任务一律不碰（与单条按钮同一条闸）。
 *   · 顺序按里程碑号**自然序**（S2 < S10），不按字典序（S10 会排在 S2 前面）。
 *   · 前缀不同时按前缀字典序；解析不了的行保持原相对顺序（稳定排序）。
 */

export interface BatchMilestoneRow {
  milestone: string;
  status: string;
  implemented_by_task_id?: string | null;
  /** zx_20261212_1 P1-e（A-F19）：本板同名实施子任务已存在（任意状态）⇒ 不算待建，防重复建单。 */
  existing_impl_id?: string | null;
}

export interface MilestoneSortKey {
  prefix: string;
  num: number;
  sub: number;
  raw: string;
}

/** 里程碑号 → 排序键（`S10` / `M2` / `S3.1`）；解析失败返回 null。 */
export function milestoneSortKey(raw: string): MilestoneSortKey | null {
  const t = String(raw ?? '').trim();
  const m = /^([A-Za-z]+)(\d{1,3})(?:\.(\d{1,2}))?$/.exec(t);
  if (m) {
    return {
      prefix: m[1]!.toUpperCase(),
      num: Number(m[2]),
      sub: m[3] !== undefined ? Number(m[3]) : 0,
      raw: t,
    };
  }
  // zx_20261209_2 F6 补：`S_final` 一类**非数字收口里程碑**，同前缀视为最后一枚。
  //   病根：解析失败落到 `localeCompare`（ICU 忽略下划线）⇒ `S_final` 排在 `S1` 之前；
  //   批量建单时收口单第一个跑，前置全未建 ⇒ 被跳过。真标本 2026-12-09：6/7 建出、S_final 缺失。
  const tail = /^([A-Za-z]+)[_\-]?[A-Za-z0-9_\-]*$/.exec(t);
  if (tail) return { prefix: tail[1]!.toUpperCase(), num: Number.MAX_SAFE_INTEGER, sub: 0, raw: t };
  return null;
}

/** 自然序比较：前缀 → 主号 → 小数号；解析不了的两行按原串比较（保持确定性）。 */
export function compareMilestone(a: string, b: string): number {
  const ka = milestoneSortKey(a);
  const kb = milestoneSortKey(b);
  if (!ka || !kb) return String(a).localeCompare(String(b));
  if (ka.prefix !== kb.prefix) return ka.prefix < kb.prefix ? -1 : 1;
  if (ka.num !== kb.num) return ka.num - kb.num;
  if (ka.sub !== kb.sub) return ka.sub - kb.sub;
  return 0;
}

/** 待建单的目标里程碑（自然序）。 */
export function planBatchTargets(rows: readonly BatchMilestoneRow[]): string[] {
  return rows
    .filter((r) => String(r?.status ?? '') === 'pending'
      && !String(r?.implemented_by_task_id ?? '').trim()
      && !String(r?.existing_impl_id ?? '').trim()) // zx_20261212_1 P1-e（A-F19）：已有本板同名实施子任务 ⇒ 不算待建
    .map((r) => String(r.milestone))
    .sort(compareMilestone);
}
