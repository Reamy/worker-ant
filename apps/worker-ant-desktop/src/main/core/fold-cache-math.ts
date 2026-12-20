/**
 * zx_20261206_2 S7「cache 数学 + cache 三读数入账」——**折前算账**与**cache 读数**的唯一真源。
 *
 * 病根（方案 §12.1 反例 7-1 / 7-2）：
 *   · 全仓此前只有"折了多少字"的**单边账**，没有"折了是不是反而更贵"的判据；
 *   · 典型更贵场景无人拦：折掉 200 字、导致其后 8,000 字**稳定前缀**缓存失效 ⇒
 *     界面显示"已省 200 字"，账单实际更贵（8000×0.25 的写溢价 ≫ 200 的省）。
 *
 * 本模块两件事（纯函数，不读库、不读时钟、不读 env）：
 *   ① `evaluateFoldCost`：折前先算「改写成本 vs 不折成本」——
 *        · 改写成本 = `writeMultiplier(1.25) × 写价 × 改写 token`（改写 token = 折叠后文本 + 被失效的稳定前缀）
 *        · 不折成本 = `readMultiplier(1.0) × 读价 × 原 token`（原 token = 原文 + 同一段稳定前缀）
 *        · **改写成本 ≥ 不折成本 ⇒ 不折**（原样穿过，`Object.is(out, input) === true`）
 *      价格用**相对单位**（缺省读价 = 写价 = 1.0/token）：真实单价按 1k/1M token 计，
 *      比值不变 ⇒ 判据与供应商单价解耦（单价变了不必改判据，只换系数）。
 *   ② `readCacheReadings`：把 provider 返回的 usage 折成三个**只读**账本字段
 *      `cache_read_tokens` / `cache_write_tokens` / `cache_hit_rate`。
 *      **不可得 ⇒ 三项一律 `null` + `cache_readings_source = 'provider-usage-unavailable'`**，
 *      绝不补 0（"账不补 0"纪律：0 是"真的没有缓存命中"，null 是"我们不知道"——两者不可混）。
 *
 * 纪律：
 *   · 本模块**不**做折叠决策的最终否决权之外的任何副作用；判据纯函数，回归可直接断言；
 *   · 入参不合法（NaN/负数）⇒ 回**旧行为**（`fold: true`，交给折叠器自己的 fail-safe），
 *     不因为"算不出来"就把工具返回整段塞进上下文；
 *   · 支持多家 provider 的原生字段（Anthropic / DeepSeek / OpenAI 兼容 / AI SDK v5 归一字段），
 *     逐条列出而不猜——命中第一个有限值即用，全不命中 ⇒ null。
 */

/** provider 计价系数（相对单位；缺省读价 = 写价 = 1.0/token）。 */
export interface FoldPrices {
  /** 读价（缓存命中时每 token 的相对价）。 */
  readPerToken: number;
  /** 写价（写进缓存/缓存未命中重写时每 token 的相对价）。 */
  writePerToken: number;
  /** 读溢价系数（方案口径 1.0）。 */
  readMultiplier: number;
  /** 写溢价系数（方案口径 1.25）。 */
  writeMultiplier: number;
}

/** 方案 §12.2 改动点 1 的缺省系数（`1.25 × 写价` vs `1.0 × 读价`）。 */
export const DEFAULT_FOLD_PRICES: FoldPrices = {
  readPerToken: 1,
  writePerToken: 1,
  readMultiplier: 1,
  writeMultiplier: 1.25,
};

/** 字符 → token 的估算（与执行体 `CTX_WINDOW_EST_TOKENS` 同一把尺：4 字符 ≈ 1 token）。 */
export function estimateTokensForChars(chars: number): number {
  const n = Number(chars);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.ceil(n / 4);
}

/** 折前算账的入参（单位：**字符**——token 由本模块按同一把尺折算，避免调用方各折一份）。 */
export interface FoldCostInput {
  /** 不折时被读的那段原文长度（字符）。 */
  origChars: number;
  /** 折叠后文本长度（字符）。 */
  foldedChars: number;
  /**
   * 折了会让其后多少**字符**的稳定前缀失效。
   *
   * 来源二选一：① provider `cache_read_tokens` 折算（本模块 `readCacheReadings` → `× 4`）；
   * ② 调用方对"这条工具返回之后的稳定上下文"的估计。缺省 0（= 后面没有可失效的缓存前缀）。
   */
  stablePrefixChars?: number;
  /** 计价系数（可只覆盖想要的项）。 */
  prices?: Partial<FoldPrices>;
}

/** 折不折的判决（每个中间量都回传，回归与任务详情页都能逐项核对）。 */
export interface FoldCostDecision {
  /** `true` = 照折；`false` = **不折**（原样穿过）。 */
  fold: boolean;
  origTokens: number;
  foldedTokens: number;
  stablePrefixTokens: number;
  /** 不折成本（`readMultiplier × 读价 × 原 token`）。 */
  noFoldCost: number;
  /** 改写成本（`writeMultiplier × 写价 × 改写 token`）。 */
  foldCost: number;
  reason: 'fold-cheaper' | 'rewrite-not-cheaper' | 'invalid-input';
}

/**
 * 折前算账：`改写成本 ≥ 不折成本 ⇒ 不折`。
 *
 * 注意"改写 token"里**必然包含被失效的稳定前缀**——那正是本判据要拦的钱：
 * 折掉 200 字只省 200 token 的读价，却把其后 8,000 字按写价重刷一遍。
 */
export function evaluateFoldCost(input: FoldCostInput): FoldCostDecision {
  const prices: FoldPrices = { ...DEFAULT_FOLD_PRICES, ...(input.prices ?? {}) };
  const origChars = Number(input.origChars);
  const foldedChars = Number(input.foldedChars);
  const stableChars = Number(input.stablePrefixChars ?? 0);
  const sane =
    Number.isFinite(origChars) && origChars >= 0 &&
    Number.isFinite(foldedChars) && foldedChars >= 0 &&
    Number.isFinite(stableChars) && stableChars >= 0 &&
    Number.isFinite(prices.readPerToken) && prices.readPerToken >= 0 &&
    Number.isFinite(prices.writePerToken) && prices.writePerToken >= 0 &&
    Number.isFinite(prices.readMultiplier) && prices.readMultiplier >= 0 &&
    Number.isFinite(prices.writeMultiplier) && prices.writeMultiplier >= 0;
  if (!sane) {
    // 算不出来 ⇒ 回旧行为（折叠器自己还有"必须更短"的 fail-safe），不因算术失败而整段塞回去。
    return {
      fold: true,
      origTokens: 0,
      foldedTokens: 0,
      stablePrefixTokens: 0,
      noFoldCost: 0,
      foldCost: 0,
      reason: 'invalid-input',
    };
  }
  const origTokens = estimateTokensForChars(origChars);
  const foldedTokens = estimateTokensForChars(foldedChars);
  const stablePrefixTokens = estimateTokensForChars(stableChars);
  const noFoldCost = prices.readMultiplier * prices.readPerToken * (origTokens + stablePrefixTokens);
  const foldCost = prices.writeMultiplier * prices.writePerToken * (foldedTokens + stablePrefixTokens);
  const fold = foldCost < noFoldCost;
  return {
    fold,
    origTokens,
    foldedTokens,
    stablePrefixTokens,
    noFoldCost,
    foldCost,
    reason: fold ? 'fold-cheaper' : 'rewrite-not-cheaper',
  };
}

/** 三个**只读**账本字段 + 一句来源标注（不可得时必须说清为什么是 null）。 */
export interface CacheReadings {
  /** 本次调用有多少 prompt token 由缓存**读**得；不可得 ⇒ `null`（**不是 0**）。 */
  cache_read_tokens: number | null;
  /** 本次调用有多少 token **写**进缓存（缓存未命中的重写部分）；不可得 ⇒ `null`。 */
  cache_write_tokens: number | null;
  /** 命中率（0–1，4 位小数）：`cache_read / prompt_total`；不可得 ⇒ `null`。 */
  cache_hit_rate: number | null;
  /** 读数来源：`provider-usage:<字段名>` 或 `provider-usage-unavailable`（写进账单，禁止静默 null）。 */
  cache_readings_source: string;
}

/** 全 `null` 的读数（"我们不知道"的唯一表示）。 */
export function emptyCacheReadings(source = 'provider-usage-unavailable'): CacheReadings {
  return {
    cache_read_tokens: null,
    cache_write_tokens: null,
    cache_hit_rate: null,
    cache_readings_source: source,
  };
}

/** 按路径取值（`a.b.c`），命中第一个有限非负值即返回——不顺带做类型转换的"猜测"。 */
function pickFirstFinite(root: unknown, paths: readonly string[]): { value: number; path: string } | null {
  for (const p of paths) {
    let cur: unknown = root;
    let ok = true;
    for (const seg of p.split('.')) {
      if (cur && typeof cur === 'object' && seg in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[seg];
      } else {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const n = Number(cur);
    if (Number.isFinite(n) && n >= 0) return { value: n, path: p };
  }
  return null;
}

/** 各家 provider 的"缓存读"字段名（含 AI SDK v5 归一形状与原生返回）。 */
const READ_PATHS = [
  'cache_read_tokens',
  'cache_read_input_tokens',
  'cacheReadTokens',
  'cachedInputTokens',
  'prompt_cache_hit_tokens',
  // zx_20261219_3 S1：AI SDK providerMetadata（openai）携带的缓存命中字段。
  'openai.cachedPromptTokens',
  'inputTokenDetails.cacheReadTokens',
  'promptTokensDetails.cachedTokens',
  'prompt_tokens_details.cached_tokens',
  'raw.cache_read_input_tokens',
  'raw.prompt_cache_hit_tokens',
] as const;

/** 各家 provider 的"缓存写"字段名（DeepSeek 的 `prompt_cache_miss_tokens` 即按写价计费的重写部分）。 */
const WRITE_PATHS = [
  'cache_write_tokens',
  'cache_creation_input_tokens',
  'cacheWriteTokens',
  'cache_creation_tokens',
  'inputTokenDetails.cacheWriteTokens',
  'prompt_cache_miss_tokens',
  'raw.cache_creation_input_tokens',
  'raw.prompt_cache_miss_tokens',
] as const;

/** prompt 总 token 的字段名（算命中率的分母）。 */
const PROMPT_TOTAL_PATHS = [
  'promptTokens',
  'inputTokens',
  'prompt_tokens',
  'input_tokens',
  'raw.prompt_tokens',
] as const;

/**
 * 把 provider 的 usage 折成三个只读账本字段。
 *
 * `usage` 传什么都可以（AI SDK 的 usage 对象 / 原生 response.usage / `undefined`）：
 * 命中即取值，**全不命中 ⇒ 三项 `null` + 来源标注为 unavailable**，绝不补 0。
 */
export function readCacheReadings(usage: unknown): CacheReadings {
  if (!usage || typeof usage !== 'object') return emptyCacheReadings();
  const read = pickFirstFinite(usage, READ_PATHS);
  const write = pickFirstFinite(usage, WRITE_PATHS);
  const total = pickFirstFinite(usage, PROMPT_TOTAL_PATHS);
  if (!read && !write) return emptyCacheReadings();
  const cacheRead = read ? Math.round(read.value) : null;
  const cacheWrite = write ? Math.round(write.value) : null;
  const denom = total && total.value > 0 ? Math.round(total.value) : (cacheRead ?? 0) + (cacheWrite ?? 0);
  const hitRate = cacheRead !== null && denom > 0
    ? Math.min(1, Math.max(0, Math.round((cacheRead / denom) * 10_000) / 10_000))
    : null;
  const source = `provider-usage:${read?.path ?? write?.path ?? 'unknown'}`;
  return { cache_read_tokens: cacheRead, cache_write_tokens: cacheWrite, cache_hit_rate: hitRate, cache_readings_source: source };
}

/**
 * 把三个只读字段写进账本（`context_json.cost_estimate`）——**唯一写口**（读改写，保留兄弟键；永不抛）。
 *
 * 为什么住 `cost_estimate`：那一处已经是"这次花了多少钱"的唯一落点（`inputTokens` / `all_in_cost` 同住），
 * cache 读数与费用是同一笔账的两面；另开一张表就又要人肉对齐口径。
 */
export function writeCacheReadingsToLedger(
  ctxJson: Record<string, unknown>,
  readings: CacheReadings,
): Record<string, unknown> {
  try {
    const cur = ctxJson.cost_estimate;
    const ce: Record<string, unknown> =
      cur && typeof cur === 'object' && !Array.isArray(cur) ? { ...(cur as Record<string, unknown>) } : {};
    ce.cache_read_tokens = readings.cache_read_tokens;
    ce.cache_write_tokens = readings.cache_write_tokens;
    ce.cache_hit_rate = readings.cache_hit_rate;
    ce.cache_readings_source = readings.cache_readings_source;
    ctxJson.cost_estimate = ce;
  } catch {
    /* 账写失败不阻断收口（与 entry_fold / context_compress 同纪律） */
  }
  return ctxJson;
}
