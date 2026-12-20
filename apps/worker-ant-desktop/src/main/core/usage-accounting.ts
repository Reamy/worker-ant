/**
 * zx_20261205_2「账·衡」— 主步进 / 旁路 usage 的**纯函数**记账口。
 *
 * 背景（真库标本 d592b71b）：`ai` SDK v4 的 `onStepFinish` 给的是**本步** usage；
 *   旧实现按 `cur − prev` 求增量，等价于把累计输入压成"最后一步的 prompt"（少报 10–30 倍）。
 *   本模块只做三件纯事，便于 rr 直测：
 *     ① `reconcileUsage`：逐步累加 vs `result.usage`（SDK 官方"所有步之和"）对账；
 *     ② `usagePairOf`：从 generateText/streamText 结果取 input/output（缺 usage 时字符估并标 estimated）；
 *     ③ `buildUsageBreakdown` / `priceUsage`：main/side/prelude/bg 四源 + total 的统一形状与计价。
 *
 * 纪律：零 import（除 token-estimate 的纯函数），不碰 DB/electron，可在任何一侧引用。
 */
import { estimateTokensFromChars, type StepUsageLike } from './token-estimate.js';

export type UsageReconciled = 'ok' | 'mismatch' | 'fallback';

export interface UsagePair {
  input: number;
  output: number;
  /** true ⇒ 至少一项是字符估的（provider 没回 usage）。 */
  estimated?: boolean;
}

/** 旁路（验收/内容校验/目标偏离）的 input/output 分账。 */
export interface SideUsage {
  input: number;
  output: number;
  estimated?: boolean;
}

/** 把一次旁路 usage 累加进执行期瞬态账本（与 `sideTokens` 同源；只增不减）。
 *  zx_20261220_3 S1：可选第 3 参 `costCny` 累加到 `sideCostCny`（独立字段，不改 `sideUsage` 形状）。 */
export function addSideUsage(
  acc: { sideTokens?: number; sideUsage?: SideUsage; sideCostCny?: number } | null | undefined,
  pair: { input?: number; output?: number; estimated?: boolean } | null | undefined,
  costCny?: number | null,
): void {
  if (!acc || !pair) return;
  const input = Math.max(0, Math.round(Number(pair.input) || 0));
  const output = Math.max(0, Math.round(Number(pair.output) || 0));
  if (input === 0 && output === 0) return;
  const prev = acc.sideUsage;
  acc.sideUsage = {
    input: (prev?.input || 0) + input,
    output: (prev?.output || 0) + output,
    ...(prev?.estimated || pair.estimated ? { estimated: true } : {}),
  };
  acc.sideTokens = (acc.sideTokens || 0) + input + output;
  if (costCny !== null && costCny !== undefined && Number.isFinite(costCny) && costCny >= 0) {
    acc.sideCostCny = Math.round(((acc.sideCostCny || 0) + costCny) * 1_000_000) / 1_000_000;
  }
}

export interface UsageBreakdown {
  main: UsagePair;
  side: UsagePair;
  prelude: UsagePair;
  bg_review: UsagePair;
  total: UsagePair;
}

export interface ReconcileInput {
  /** 本 run 的逐步累加值（已减去续跑基线）。 */
  stepPrompt: number;
  stepComp: number;
  /** `result.usage`（SDK 官方的所有步之和）；缺失/NaN/负值 ⇒ 不采信。 */
  official?: { promptTokens?: number; completionTokens?: number };
}

export interface ReconcileResult {
  prompt: number;
  completion: number;
  reconciled: UsageReconciled;
}

/** 对账：官方值有限且非全零 ⇒ 以官方为准；与逐步累加不一致标 `mismatch`。 */
export function reconcileUsage(input: ReconcileInput): ReconcileResult {
  const stepPrompt = Math.max(0, Math.round(Number(input.stepPrompt) || 0));
  const stepComp = Math.max(0, Math.round(Number(input.stepComp) || 0));
  const p = Number(input.official?.promptTokens);
  const c = Number(input.official?.completionTokens);
  const usable = Number.isFinite(p) && Number.isFinite(c) && p >= 0 && c >= 0 && (p > 0 || c > 0);
  if (!usable) return { prompt: stepPrompt, completion: stepComp, reconciled: 'fallback' };
  const op = Math.round(p);
  const oc = Math.round(c);
  if (stepPrompt === op && stepComp === oc) return { prompt: op, completion: oc, reconciled: 'ok' };
  return { prompt: op, completion: oc, reconciled: 'mismatch' };
}

/** 从一次 generateText/streamText 结果取 input/output；缺 usage ⇒ 按 prompt/text 字÷4 估并标 estimated。 */
export function usagePairOf(
  result: { usage?: StepUsageLike; text?: string },
  promptText?: string,
): UsagePair {
  const u = result?.usage;
  const p = Number(u?.promptTokens);
  const c = Number(u?.completionTokens ?? u?.outputTokens);
  if (Number.isFinite(p) && Number.isFinite(c) && p >= 0 && c >= 0 && (p > 0 || c > 0)) {
    return { input: Math.round(p), output: Math.round(c) };
  }
  return {
    input: estimateTokensFromChars(String(promptText ?? '').length),
    output: estimateTokensFromChars(String(result?.text ?? '').length),
    estimated: true,
  };
}

/** 从 `prelude_usage` / `bg_review_usage` 这类既有形状取 input/output（缺省 0；estTokens 视为 output 估）。 */
export function usagePairFromRaw(raw: unknown): UsagePair {
  const o = raw as { tokens_in?: unknown; tokens_out?: unknown; input?: unknown; output?: unknown; estTokens?: unknown; estimated?: unknown } | undefined;
  const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  };
  const input = num(o?.tokens_in ?? o?.input);
  const output = num(o?.tokens_out ?? o?.output);
  const est = num(o?.estTokens);
  if (output === 0 && est > 0) return { input, output: est, estimated: true };
  return { input, output, ...(o?.estimated === true ? { estimated: true } : {}) };
}

/** 四源之和；任何一项缺失按 0（调用方负责区分"未记录"与"0"）。 */
export function buildUsageBreakdown(parts: Partial<Omit<UsageBreakdown, 'total'>>): UsageBreakdown {
  const norm = (x?: UsagePair): UsagePair => ({
    input: Math.max(0, Math.round(Number(x?.input) || 0)),
    output: Math.max(0, Math.round(Number(x?.output) || 0)),
    ...(x?.estimated ? { estimated: true } : {}),
  });
  const main = norm(parts.main);
  const side = norm(parts.side);
  const prelude = norm(parts.prelude);
  const bg_review = norm(parts.bg_review);
  const total: UsagePair = {
    input: main.input + side.input + prelude.input + bg_review.input,
    output: main.output + side.output + prelude.output + bg_review.output,
    ...(side.estimated || prelude.estimated || bg_review.estimated ? { estimated: true } : {}),
  };
  return { main, side, prelude, bg_review, total };
}

/**
 * zx_20261205_2 A4：上下文水位的唯一口径。
 *   当前上下文大小 = **最后一步的 promptTokens**（provider 实测的整段 prompt）；
 *   usage 缺席时回退到开局消息字符 ÷ 4（估算，标 `estimate`）。
 *   不再用 `初始快照 + 累计 token`——修好累计值后那样会重复相加、水位虚高。
 */
export function contextWaterOf(input: {
  lastPromptTokens: number;
  initialChars: number;
  windowTokens: number;
}): { tokens: number; pct: number; source: 'prompt' | 'estimate' } {
  const last = Number(input.lastPromptTokens);
  const hasPrompt = Number.isFinite(last) && last > 0;
  const tokens = hasPrompt ? Math.round(last) : estimateTokensFromChars(Number(input.initialChars) || 0);
  const win = Number(input.windowTokens);
  const pct = Number.isFinite(win) && win > 0 ? Math.min(100, Math.round((tokens / win) * 100)) : 0;
  return { tokens, pct, source: hasPrompt ? 'prompt' : 'estimate' };
}

/** 按单价（每 1k token）计价；`cnyRate` 用于 USD 定价模型换算。 */
export function priceUsage(
  pair: UsagePair,
  inputPricePer1k: number,
  outputPricePer1k: number,
  cnyRate = 1,
): number {
  const raw = (Math.max(0, pair.input) / 1000) * Number(inputPricePer1k || 0)
    + (Math.max(0, pair.output) / 1000) * Number(outputPricePer1k || 0);
  const v = raw * (Number.isFinite(cnyRate) && cnyRate > 0 ? cnyRate : 1);
  return Math.round(v * 1_000_000) / 1_000_000;
}

/** 全口径成本分项（zx_20261220_3 S1）。`costCny=null` = 无价可算（调用方不得编数）。 */
export interface CostPart {
  tokensIn: number;
  tokensOut: number;
  costCny: number | null;
  /** 该项成本是否为估算（缺真实价/缺 usage 时 true）。 */
  estimated?: boolean;
  /** true = 用了真实记录成本；false = 按主模型单价回退估算。 */
  priced: boolean;
}

export interface AllInCostRollup {
  main: CostPart;
  side: CostPart;
  prelude: CostPart;
  bg_review: CostPart;
  /** 四项之和（CNY，6 位小数）。 */
  allInCostCny: number;
  allInTokens: number;
  anyEstimated: boolean;
}

export interface RollupAllInCostInput {
  /** 主循环逐步真实成本（`cost_estimate.cost`）。 */
  mainCostCny: number;
  mainPricing: { inputPricePer1k: number; outputPricePer1k: number; cnyRate: number };
  breakdown: UsageBreakdown;
  /** 旁路已记录的累计成本（来自 `ctx.sideCostCny`）；缺省 ⇒ 回退主模型价估算。 */
  sideCostCny?: number | null;
  preludeRaw?: unknown;
  bgReviewRaw?: unknown;
}

function rawRecordedCost(raw: unknown): { cost: number | null; estimated: boolean } {
  if (!raw || typeof raw !== 'object') return { cost: null, estimated: false };
  const o = raw as { cost_cny?: unknown; costCny?: unknown; estimated?: unknown };
  const n = Number(o.cost_cny ?? o.costCny);
  const cost = Number.isFinite(n) && n >= 0 ? Math.round(n * 1_000_000) / 1_000_000 : null;
  return { cost, estimated: o.estimated === true };
}

/**
 * 全口径成本合成（zx_20261220_3 S1，纯函数）：
 *   allInCost = 主真实成本 + side + prelude + bg_review
 * 各项：有真实记录成本（`sideCostCny` / 原始记录 `cost_cny`）就用它；缺省按主模型单价回退估算并标
 * `estimated:true`（与旧公式逐值一致——旧数据的 `all_in_cost` 数值不因本轮漂移）。
 */
export function rollupAllInCost(input: RollupAllInCostInput): AllInCostRollup {
  const { breakdown, mainPricing } = input;
  const rate = Number.isFinite(mainPricing.cnyRate) && mainPricing.cnyRate > 0 ? mainPricing.cnyRate : 1;
  const fallbackCost = (pair: UsagePair): number => priceUsage(pair, mainPricing.inputPricePer1k, mainPricing.outputPricePer1k, rate);
  const round6 = (v: number): number => Math.round(v * 1_000_000) / 1_000_000;

  const mainCost = Number.isFinite(input.mainCostCny) && input.mainCostCny >= 0 ? round6(input.mainCostCny) : 0;
  const main: CostPart = {
    tokensIn: breakdown.main.input,
    tokensOut: breakdown.main.output,
    costCny: mainCost,
    ...(breakdown.main.estimated ? { estimated: true } : {}),
    priced: true,
  };

  const sideHasRecorded = input.sideCostCny !== null && input.sideCostCny !== undefined
    && Number.isFinite(Number(input.sideCostCny)) && Number(input.sideCostCny) >= 0;
  const sideTokens = breakdown.side.input + breakdown.side.output;
  const sideCost = sideTokens === 0 ? 0 : (sideHasRecorded ? round6(Number(input.sideCostCny)) : fallbackCost(breakdown.side));
  const sideEstimated = sideTokens > 0 && (sideHasRecorded ? !!breakdown.side.estimated : true);
  const side: CostPart = {
    tokensIn: breakdown.side.input,
    tokensOut: breakdown.side.output,
    costCny: sideCost,
    ...(sideEstimated ? { estimated: true } : {}),
    priced: sideHasRecorded,
  };

  const partOfRaw = (pair: UsagePair, raw: unknown): CostPart => {
    const rec = rawRecordedCost(raw);
    const hasRecorded = rec.cost !== null;
    const tokens = pair.input + pair.output;
    if (tokens === 0) {
      return {
        tokensIn: 0,
        tokensOut: 0,
        costCny: hasRecorded ? rec.cost : 0,
        ...(rec.estimated || pair.estimated ? { estimated: true } : {}),
        priced: hasRecorded,
      };
    }
    const cost = hasRecorded ? rec.cost : fallbackCost(pair);
    const estimated = !hasRecorded || rec.estimated || !!pair.estimated;
    return {
      tokensIn: pair.input,
      tokensOut: pair.output,
      costCny: cost,
      ...(estimated ? { estimated: true } : {}),
      priced: hasRecorded,
    };
  };

  const prelude = partOfRaw(breakdown.prelude, input.preludeRaw);
  const bg_review = partOfRaw(breakdown.bg_review, input.bgReviewRaw);
  const allInCostCny = round6(
    mainCost
    + (side.costCny ?? 0)
    + (prelude.costCny ?? 0)
    + (bg_review.costCny ?? 0),
  );
  const anyEstimated = !!(main.estimated || side.estimated || prelude.estimated || bg_review.estimated);
  return {
    main,
    side,
    prelude,
    bg_review,
    allInCostCny,
    allInTokens: breakdown.total.input + breakdown.total.output,
    anyEstimated,
  };
}
