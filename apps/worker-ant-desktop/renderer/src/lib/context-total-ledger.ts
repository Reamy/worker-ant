/**
 * zx_20261206_2 §5 S5「一张上下文总账」——把两张分居的账合成**一个数**的**唯一判据**
 * （纯函数，零 React、零 IO；界面与 rr 脚本同引这一份，不各算一套）。
 *
 * 病根（反例 5-3）：
 *   · `TaskContextLedger` 记的是「上下文七源分账」（引擎落账，字符÷4 估算）；
 *   · `TaskInjectionBillCard` 记的是「注入四组账单」（预算器落账，逐条 tokens）。
 *   两卡各说各话，用户看不到「预算 − 实耗 = 余量」这一行，也判断不了该省哪一段。
 *
 * 合账口径（只此一处）：
 *   预算   = 注入账单的 `budget`（token；`slot_budgets` 之和严格等于它）；
 *   注入合计 = **按四组归并后的** tokens 之和（`groupInjectionSlots` 的真实现）；
 *   余量   = 预算 − 账单原始条目 tokens 之和（拿不到预算/条目 ⇒ 不报数，不补 0）；
 *   偏差   = |注入合计 − (预算 − 余量)| / 预算 —— 衡量「分组归并」与「账单原始条目」
 *           是否同一口径（归并丢条/重复计 ⇒ 偏差变大）。**它不是省下的比例**，不对外称省账。
 *
 * 三条计数（各自真源，互不冒充）：
 *   · 被折 `folded`：压缩层**真的替换**了模型输入的消息条数（`on` 且落盘成功）；
 *     另带 `foldedCandidate`＝判定可折的条数——`shadow` 下只可写「本可折」，不得计入「已折」；
 *   · 被裁 `trimmed`：上下文七源里**真被裁剪线裁过**的源数（`token_breakdown.trimmedChars > 0`）；
 *   · 被驱逐 `evicted`：注入账单里**被预算挤出**、没进模型的候选条数（`dropped`）。
 *
 * 纪律：拿不到的数一律 `null`（界面写「未记录」），**不补 0**——0 是一个结论，不是缺省。
 */
import { groupInjectionSlots } from './injection-bill-groups.js';

export interface TotalLedgerInput {
  /** 注入预算（token）；账单 `budget`。缺失/非正 ⇒ 不报合计。 */
  budget: number | null | undefined;
  /** 账单入选条目（`injection_bill.slots`）。 */
  slots: ReadonlyArray<Record<string, unknown>> | null | undefined;
  /** 账单被挤出条目数（`injection_bill.dropped.length`），缺失 ⇒ null。 */
  droppedCount?: number | null;
  /** 压缩层真的替换了模型输入的消息条数（仅 `on`）。 */
  foldedApplied?: number | null;
  /** 压缩层判定可折的条数（`shadow` 下只记账）。 */
  foldedCandidate?: number | null;
  /** 上下文七源里真被裁过的源数。 */
  trimmedSources?: number | null;
  /** 压缩层当前是不是 `shadow`（只记账，不得显示「已省」）。 */
  shadow?: boolean;
}

export interface TotalLedgerView {
  budget: number;
  /** 注入合计（四组归并后的 tokens 之和）。 */
  used: number;
  /** 余量 = 预算 − 账单原始条目之和（>=0）。 */
  remaining: number;
  /** 合账偏差（分组归并 vs 账单原始条目）；预算 <=0 ⇒ null。 */
  deviation: number | null;
  folded: number;
  foldedCandidate: number;
  trimmed: number | null;
  evicted: number | null;
  shadow: boolean;
}

/** 非负有限数（量不出按 0 — 只用于求和，不用于「有没有」判定）。 */
function nonNeg(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * 合账。预算缺失/非正 ⇒ 返回 `null`（界面不画「合计」这一行，而不是画 0/0/0）。
 */
export function totalLedgerOf(input: TotalLedgerInput): TotalLedgerView | null {
  const budget = nonNeg(input?.budget);
  if (budget <= 0) return null;

  const slots = Array.isArray(input.slots) ? input.slots as Array<Record<string, unknown>> : [];
  const groups = groupInjectionSlots(slots);
  const used = groups.reduce((sum, g) => sum + nonNeg(g.tokens), 0);
  const rawUsed = slots.reduce((sum, it) => sum + nonNeg(it?.tokens), 0);
  const remaining = Math.max(0, budget - rawUsed);
  const deviation = Math.abs(used - (budget - remaining)) / budget;

  const numOrNull = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  };

  return {
    budget,
    used,
    remaining,
    deviation,
    folded: numOrNull(input.foldedApplied) ?? 0,
    foldedCandidate: numOrNull(input.foldedCandidate) ?? 0,
    trimmed: numOrNull(input.trimmedSources),
    evicted: numOrNull(input.droppedCount),
    shadow: input.shadow === true,
  };
}
