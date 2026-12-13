/**
 * zx_20261208_1 S1「一屏一事」：设置页用到的**只读视图类型**（原住 `SettingsPage.tsx` 顶部）。
 *
 * 搬到此处的原因与 `settings-options.ts` 相同：分区组件（`ContextSection`）要用它们，
 * 而「页面 import 分区、分区 import 页面」是循环依赖。**只搬类型，不改一字**：
 * 字段语义与注释逐字保留——它们本身就是「界面不许猜」的纪律记录。
 */

/** zx_20261204_4 S4：折叠 A/B 的只读摘要（main 侧 `core/tool-fold-ab-summary.ts` 的形状）。 */
export type ToolFoldAbView = {
  found: boolean;
  reason?: string;
  tasks?: number;
  pairs?: number;
  medianDeltaPct?: number;
  qualityOk?: boolean;
  acceptanceOk?: boolean;
  decision?: 'can_flip' | 'keep_shadow';
  note?: string;
  at?: string;
};

/**
 * zx_20261204_8 S7「留」：本机原文副本的容量口径（`context:payloadUsage`，S6 已在 preload 暴露）。
 * 只读三项：上限 / 已用 / 句柄与已驱逐行数——**不显示"节省"**（省账在任务侧按真实裁剪算，不在这里凑数）。
 */
export type PayloadUsageView = {
  /** zx_20261204_10 S7：false ⇒ 界面必须说「读不到」，不得把降级全零显示成 0 条。 */
  ok?: boolean;
  error?: string;
  rows: number;
  liveRows: number;
  evictedRows: number;
  usedBytes: number;
  usedChars: number;
  capBytes: number;
};
