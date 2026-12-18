/**
 * zx_20261218_12 S2「记忆回执效果上屏」的**零依赖**视图纯函数与文案真源。
 *
 * 为什么单列一个零依赖文件（承 S1 `memory-receipt.ts` 的同一条纪律）：
 *   · renderer（`MemoriesPage.tsx`）要在「回执效果」卡上屏 `memoryFeedbackEffect` 的结果 ——
 *     若直引 `memory-injection-stats.ts`，会把 `team-gate` / `license` 等主进程依赖一并拖进渲染包；
 *   · main 侧 `memory-injection-stats.ts` 的 `memoryFeedbackEffect` 与本文件共用**同一份形状**，
 *     不另抄第二份口径（维特根斯坦·意义即用法）。
 *
 * 边界（方案 §5.2）：本文件**只**决定「空态还是数字」（`records === 0` ⇒ `empty:true` +
 *   `emptyLabel='尚无回执'`，此时 `items: []` —— **不拿数字 0 冒充「已统计为 0」**）；
 *   不改任何权重 / 判据 / 词表（`MEMORY_FEEDBACK_VERDICTS` 等仍在 `memory-feedback.ts` 原地）。
 */

/**
 * 空态文案唯一真源（`records === 0` 时上屏这一句；**不**用「0 条」冒充）。
 * 页面与 rr 共用本常量，不在各自文件里手抄字面量。
 */
export const MEMORY_FEEDBACK_EFFECT_EMPTY_LABEL = '尚无回执';

/**
 * `memoryFeedbackEffect` 的**结构形状**（只读投影）。
 * main 侧 `memory-injection-stats.ts` 的 `MemoryFeedbackEffect` 结构上满足它——
 * 这里不 import 主进程模块，renderer 可直接拿它做 `invoke<MemoryFeedbackEffectLike>` 的泛型。
 */
export interface MemoryFeedbackEffectLike {
  /** 当前生效的模式（on / shadow / off）。 */
  mode: string;
  /** 回执总行数（含冷静期内、尚未计分的）。 */
  records: number;
  helped: number;
  misled: number;
  /** 此刻被硬闸拦下的记忆条数。 */
  blocked: number;
  /** 此刻被净负降权的记忆条数。 */
  downweighted: number;
  /** 硬闸时长（天）。 */
  gateDays: number;
  /** 最近一次回执时刻（库时刻串原样；无回执 / 旧表 / 不可解析 ⇒ null）。 */
  lastFeedbackAt: string | null;
}

/** 卡上一项（`key` 与 `memoryFeedbackEffect` 字段同名，便于 rr 逐项对账）。 */
export interface MemoryFeedbackEffectItem {
  key: 'records' | 'downweighted' | 'blocked' | 'lastFeedbackAt';
  label: string;
  /** 已格式化好的上屏文本（数字逐字取真值，不四舍五入、不编占位时刻）。 */
  value: string;
}

/** 「回执效果」卡的只读视图模型。 */
export interface MemoryFeedbackEffectCard {
  /** `records === 0` ⇒ true（此时 `items` 为空数组，页面渲染 `emptyLabel`，不渲染数字 0）。 */
  empty: boolean;
  /** 空态文案（仅 `empty:true` 时非空串；非空态为 `''`）。 */
  emptyLabel: string;
  /** 当前模式（原样带出，页面只说事实）。 */
  mode: string;
  /** 非空态的四项数字/时刻；空态为空数组。 */
  items: MemoryFeedbackEffectItem[];
}

/**
 * 把 `memoryFeedbackEffect` 的结果转成「回执效果」卡的视图（纯函数，不读库、不读时钟）。
 *
 * 两条口径：
 *   1. **0 回执就是空态**：`records <= 0` ⇒ `{ empty:true, emptyLabel:'尚无回执', items: [] }`——
 *      不用数字 0 冒充「已统计为 0」（方案 §5.1）。
 *   2. `lastFeedbackAt` 为空（`null` / 空串）而又有回执时，上屏 `—`，**不把 null 显示成时间**。
 */
export function feedbackEffectCardOf(effect: MemoryFeedbackEffectLike | null | undefined): MemoryFeedbackEffectCard {
  const mode = typeof effect?.mode === 'string' ? effect.mode : '';
  const records = Number(effect?.records) || 0;
  if (records <= 0) {
    return { empty: true, emptyLabel: MEMORY_FEEDBACK_EFFECT_EMPTY_LABEL, mode, items: [] };
  }
  const downweighted = Number(effect?.downweighted) || 0;
  const blocked = Number(effect?.blocked) || 0;
  const gateDays = Number(effect?.gateDays) || 0;
  const lastRaw = typeof effect?.lastFeedbackAt === 'string' ? effect.lastFeedbackAt.trim() : '';
  return {
    empty: false,
    emptyLabel: '',
    mode,
    items: [
      { key: 'records', label: '被回执', value: String(records) },
      { key: 'downweighted', label: '被降权', value: String(downweighted) },
      { key: 'blocked', label: `被闸（硬闸 ${gateDays} 天内不注入）`, value: String(blocked) },
      { key: 'lastFeedbackAt', label: '最近回执', value: lastRaw || '—' },
    ],
  };
}
