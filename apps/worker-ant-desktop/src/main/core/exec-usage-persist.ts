/**
 * zx_20261205_2「账」— 主循环 usage 的**落账出口**（从 `agent-executor.ts` 抽出，压回 R-75a < 4000 行）。
 *
 * 只做一件事：把真值/旧值、四源分账、全口径费用、预算比例与迁移 WARN 写到 `ctxJson`。
 * 两个收口出口（正常 run_close / finalize 提前终止）共用同一实现，避免两处各拼一份。
 */
import { buildUsageBreakdown, rollupAllInCost, usagePairFromRaw, type UsagePair } from './usage-accounting.js';
import { readCacheReadings } from './fold-cache-math.js';

/**
 * zx_20261214_3 B3（M19）：真实口径接近/超过预算时的**迁移 WARN 唯一成文处**（纯函数，零 IO）。
 *
 * 病根：旧文案把 `input.maxTokens`（任务 `context_json.budget_max_tokens`）说成「项目预算」，
 *   且只给真实数、不给旧口径数与闸当前口径，读的人看不出「真实比旧口径高多少 / 闸眼下按哪把尺」。
 *   这里把值与措辞同源：真实/旧口径两数、任务 Token 预算占比、旧口径占比、当前闸口径一次说全。
 *   ⚠ 只改文案与指标诚实，不切闸：`engine.token_gate_on_real_usage` 缺省仍 false、行为不变。
 */
export function formatUsageAccountingWarn(input: {
  realTokens: number;
  legacyTokens: number;
  maxTokens: number;
  realRatio: number;
  gateMode: string;
}): string {
  const real = Number(input.realTokens) || 0;
  const legacy = Number(input.legacyTokens) || 0;
  const max = Number(input.maxTokens) || 0;
  const realRatio = Number.isFinite(Number(input.realRatio)) ? Number(input.realRatio) : (max > 0 ? real / max : 0);
  const legacyRatio = max > 0 ? legacy / max : 0;
  const realPct = Math.round(realRatio * 100);
  const legacyPct = Math.round(legacyRatio * 100);
  const over = realRatio >= 1 ? '超过' : '接近';
  return `[WARN] 记账口径已修正：本次真实用量 ${real} / 旧口径 ${legacy}；`
    + `已按真实口径${over}任务 Token 预算 ${max}（${realPct}%，旧口径占比 ${legacyPct}%）；`
    + `闸仍按${input.gateMode === 'real' ? '真实口径' : '旧口径'}（budget_gate_mode=${input.gateMode}），未硬停，请复核预算后开启真实硬闸`;
}

export interface UsagePersistInput {
  ctxJson: Record<string, unknown>;
  main: { prompt: number; completion: number; tokens: number; cost: number };
  side?: UsagePair;
  sideTokens?: number;
  /** zx_20261220_3 S1：旁路已记录的真实成本（CNY）；缺省 ⇒ 全口径按主模型价回退估算。 */
  sideCostCny?: number;
  legacy: { prompt: number; completion: number; tokens: number; cost: number };
  accountingV2: boolean;
  tokenGateOnReal: boolean;
  usageReconciled: 'ok' | 'mismatch' | 'fallback';
  pricing: { inputPricePer1k: number; outputPricePer1k: number; cnyRate: number; inUsd: boolean; cacheReadPricePer1k?: number | null };
  modelName: string;
  maxTokens: number;
  maxCost: number;
  costGateActive: boolean;
  runId?: string | null;
  mergeChecks: (prev: unknown, fresh: string[], runId?: string | null) => string[];
}

/** 写 `cost_estimate` / `usage_breakdown` / 预算比例 / 迁移 WARN（只写 ctxJson，不碰 DB）。 */
export function persistMainUsage(input: UsagePersistInput): void {
  const { ctxJson, pricing } = input;
  const accPrompt = input.accountingV2 ? input.main.prompt : input.legacy.prompt;
  const accComp = input.accountingV2 ? input.main.completion : input.legacy.completion;
  const accTokens = input.accountingV2 ? input.main.tokens : input.legacy.tokens;
  // zx_20261212_1 P2（A-F10，用户拍板「对齐逐步真值」）：`cost_estimate.cost` 改用**逐步真实入账** `input.main.cost`
  //   （Σ 各步按各步模型价累加的 CNY），不再用"累计 token × 末模型单价"重算——换模型时后者把便宜模型跑的 token
  //   也按末模型价算，偏高 10–31%（真标本 S1 68.19 vs 52.16、75d9203b 114.02 vs 100.89）。与 `cost_used`（硬闸读它）同源。
  const trueCny = Number(input.main.cost) || 0;
  const ce: Record<string, unknown> = {
    cost: Math.round(trueCny * 1_000_000) / 1_000_000,
    currency: 'CNY',
    tokens: accTokens,
    inputTokens: accPrompt,
    outputTokens: accComp,
    inputPricePer1k: pricing.inputPricePer1k,
    outputPricePer1k: pricing.outputPricePer1k,
    model: input.modelName,
  };
  if (pricing.inUsd) { ce.cost_usd = Math.round((trueCny / (Number(pricing.cnyRate) > 0 ? Number(pricing.cnyRate) : 1)) * 1_000_000) / 1_000_000; ce.cny_rate = pricing.cnyRate; }
  if (input.usageReconciled !== 'fallback') ce.usage_reconciled = input.usageReconciled;
  if (input.sideTokens && input.sideTokens > 0) { ce.tokens = accTokens + input.sideTokens; ce.sideTokens = input.sideTokens; }
  // zx_20261206_2 S7「cache 三读数入账」：读 `context_json.provider_usage_raw`（run 每步由 `run-stream-sdk` 留痕）。
  //   病根（反例 7-1）：此前账本只有"省了多少字"，没有"是不是缓存更贵"的反面。
  //   纪律：provider 没返回 cache 计数 ⇒ 三项一律 **null** + `cache_readings_source` 标注，
  //   **绝不补 0**（0 = 真的没有命中，null = 我们不知道，两者不可混）。
  const cacheReadings = readCacheReadings(ctxJson.provider_usage_raw);
  ce.cache_read_tokens = cacheReadings.cache_read_tokens;
  ce.cache_write_tokens = cacheReadings.cache_write_tokens;
  ce.cache_hit_rate = cacheReadings.cache_hit_rate;
  ce.cache_readings_source = cacheReadings.cache_readings_source;
  // zx_20261219_3 S3：成本已按缓存折扣计价（exec-step/model-cost 同源）；记录所用缓存单价供核对（缺省不写）。
  if (pricing.cacheReadPricePer1k !== undefined) {
    ce.cache_read_price_per_1k = pricing.cacheReadPricePer1k;
    ce.cache_pricing_source = pricing.cacheReadPricePer1k !== null ? 'catalog:cache_read_price_per_1k' : 'list-price-fallback';
  }
  const breakdown = buildUsageBreakdown({
    main: { input: accPrompt, output: accComp },
    side: input.side ?? { input: 0, output: 0 },
    prelude: usagePairFromRaw(ctxJson.prelude_usage),
    bg_review: usagePairFromRaw(ctxJson.bg_review_usage),
  });
  ce.all_in_tokens = breakdown.total.input + breakdown.total.output;
  // zx_20261220_3 S1「同账」：全口径成本统一由 `rollupAllInCost` 合成——各项有真实记录成本就用真实值
  //   （sideCostCny / prelude_usage.cost_cny / bg_review_usage.cost_cny），缺省回退主模型价估算并标 estimated
  //   （与旧公式逐值一致：旧数据数值不漂移）。旧 `usage_breakdown` 形状不变，分项成本纯追加到 `cost_breakdown`。
  const rollup = rollupAllInCost({
    mainCostCny: trueCny,
    mainPricing: { inputPricePer1k: pricing.inputPricePer1k, outputPricePer1k: pricing.outputPricePer1k, cnyRate: pricing.cnyRate },
    breakdown,
    sideCostCny: input.sideCostCny,
    preludeRaw: ctxJson.prelude_usage,
    bgReviewRaw: ctxJson.bg_review_usage,
  });
  ce.all_in_cost = rollup.allInCostCny;
  ce.cost_breakdown = rollup;
  ce.cost_breakdown_estimated = rollup.anyEstimated;
  ctxJson.cost_estimate = ce;
  ctxJson.usage_breakdown = breakdown;
  ctxJson.last_model = input.modelName;

  const realTokens = input.main.tokens;
  const realCost = input.main.cost;
  ctxJson.budget_usage_ratio = input.maxTokens > 0 ? realTokens / input.maxTokens : 0;
  ctxJson.budget_gate_ratio = input.maxTokens > 0 ? (input.tokenGateOnReal ? realTokens : input.legacy.tokens) / input.maxTokens : 0;
  ctxJson.budget_gate_mode = input.tokenGateOnReal ? 'real' : 'legacy';
  ctxJson.budget_accum = realTokens;
  ctxJson.cost_usage_ratio = input.costGateActive && input.maxCost > 0 ? realCost / input.maxCost : 0;
  ctxJson.cost_gate_ratio = input.costGateActive && input.maxCost > 0 ? (input.tokenGateOnReal ? realCost : input.legacy.cost) / input.maxCost : 0;
  ctxJson.cost_used = realCost;

  if (!input.tokenGateOnReal && input.maxTokens > 0) {
    const realRatio = realTokens / input.maxTokens;
    if (realRatio >= 0.6) {
      ctxJson.finalize_checks = input.mergeChecks(ctxJson.finalize_checks, [
        formatUsageAccountingWarn({
          realTokens,
          legacyTokens: input.legacy.tokens,
          maxTokens: input.maxTokens,
          realRatio,
          // 本分支只在 `!input.tokenGateOnReal` 时进入；闸口径与上方 budget_gate_mode 同源。
          gateMode: input.tokenGateOnReal ? 'real' : 'legacy',
        }),
      ], input.runId);
    }
  }
  if (input.usageReconciled === 'mismatch') {
    try {
      ctxJson.finalize_checks = input.mergeChecks(ctxJson.finalize_checks, ['[WARN] usage 对账不一致：逐步累加与 result.usage 不同，已以官方值为准'], input.runId);
    } catch { /* 留痕失败不阻断收口 */ }
  }
}
