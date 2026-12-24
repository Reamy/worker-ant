/**
 * zx_20261219_3 S1（管子·度量衡 / 王阳明·知行合一）：**provider 用量读数归一**——纯函数，零 IO。
 *
 * 病根（方案 §2.1）：@ai-sdk/openai 已把流式 `usage.prompt_tokens_details.cached_tokens` 与
 *   `completion_tokens_details.reasoning_tokens` 映射到 `providerMetadata.openai.cachedPromptTokens /
 *   reasoningTokens`，但 step-model-router 的 finish 观测与 run-stream-sdk 的 fullStream 循环都没读它
 *   ⇒ `provider_usage_raw` 只有 `{promptTokens, completionTokens}` ⇒ `cost_estimate.cache_*` 恒空。
 *
 * 三条纪律：
 *   ① **有读数才写**：任一步给出 `cached_tokens`（含真实 0 命中）才产出 cache 字段；所有步都没给 ⇒
 *      cache/reasoning 字段缺席（下游保持 null + unavailable，**绝不补 0**）；
 *   ② **同一把尺**：读路径复用 `fold-cache-math.readCacheReadings`（不另写第二份 provider 字段表）；
 *   ③ **纯函数**：不读库、不读时钟、不读 env —— rr 可直跑真实现。
 */
import { readCacheReadings } from './fold-cache-math.js';

export interface ProviderCacheReadings {
  /** 输入缓存命中 tokens；provider 未返回 ⇒ null（不是 0）。 */
  cacheReadTokens: number | null;
  /** 缓存写/未命中重写 tokens；provider 未返回 ⇒ null。 */
  cacheWriteTokens: number | null;
  /** 推理（思考）输出 tokens；provider 未返回 ⇒ null。 */
  reasoningTokens: number | null;
  /** `provider-usage:<路径>` 或 null（无读数）。 */
  source: string | null;
}

function pickFirst(root: unknown, paths: readonly string[]): { value: number; path: string } | null {
  for (const p of paths) {
    let cur: unknown = root;
    let ok = true;
    for (const seg of p.split('.')) {
      if (cur && typeof cur === 'object' && seg in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[seg];
      } else { ok = false; break; }
    }
    if (!ok) continue;
    const n = Number(cur);
    if (Number.isFinite(n) && n >= 0) return { value: n, path: p };
  }
  return null;
}

/** providerMetadata / usage 上的推理 tokens 路径（只列已知字段，不猜）。 */
export const REASONING_PATHS = [
  'openai.reasoningTokens',
  'completion_tokens_details.reasoning_tokens',
  'completionTokensDetails.reasoningTokens',
  'reasoning_tokens',
  'reasoningTokens',
] as const;

/** 从 providerMetadata（AI SDK 形状，如 `{ openai: { cachedPromptTokens, reasoningTokens } }`）取读数。 */
export function readingsFromProviderMetadata(meta: unknown): ProviderCacheReadings {
  const cache = readCacheReadings(meta);
  const r = pickFirst(meta, REASONING_PATHS);
  return {
    cacheReadTokens: cache.cache_read_tokens,
    cacheWriteTokens: cache.cache_write_tokens,
    reasoningTokens: r ? Math.round(r.value) : null,
    source: cache.cache_readings_source !== 'provider-usage-unavailable' ? cache.cache_readings_source : null,
  };
}

export interface UsagePart {
  promptTokens?: number | null;
  completionTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  reasoningTokens?: number | null;
}

export interface AccumulatedUsage {
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
  /** 给出过缓存读数的步数（含真实 0 命中）。 */
  cacheSteps: number;
  /** 给出过推理读数的步数。 */
  reasoningSteps: number;
}

export function emptyAccumulatedUsage(): AccumulatedUsage {
  return {
    promptTokens: 0, completionTokens: 0,
    cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null,
    cacheSteps: 0, reasoningSteps: 0,
  };
}

function finiteNonNeg(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** 按步累加（不改入参，返回新对象）。null/缺省不参与累加，也不把已有读数置空。 */
export function mergeUsagePart(acc: AccumulatedUsage, part: UsagePart | null | undefined): AccumulatedUsage {
  const next: AccumulatedUsage = { ...acc };
  const pt = finiteNonNeg(part?.promptTokens);
  const ct = finiteNonNeg(part?.completionTokens);
  if (pt !== null) next.promptTokens += pt;
  if (ct !== null) next.completionTokens += ct;
  const cr = finiteNonNeg(part?.cacheReadTokens);
  if (cr !== null) { next.cacheReadTokens = (next.cacheReadTokens ?? 0) + cr; next.cacheSteps += 1; }
  const cw = finiteNonNeg(part?.cacheWriteTokens);
  if (cw !== null) next.cacheWriteTokens = (next.cacheWriteTokens ?? 0) + cw;
  const rt = finiteNonNeg(part?.reasoningTokens);
  if (rt !== null) { next.reasoningTokens = (next.reasoningTokens ?? 0) + rt; next.reasoningSteps += 1; }
  return next;
}

/**
 * 产出 `context_json.provider_usage_raw`（兼容旧两键形状；有读数才追加缓存/推理字段）：
 *   · `cacheReadTokens` —— `readCacheReadings` READ_PATHS 已认；
 *   · `prompt_cache_miss_tokens` —— 仅当 prompt 与 cached 都有效且 cached ≤ prompt 时派生
 *     （`max(0, prompt - cached)`；DeepSeek 的 miss 与 OpenAI 的 uncached 都同此口径）；
 *   · `cacheWriteTokens`（provider 明确给出时）/ `reasoningTokens`；
 *   · `cache_read_source`（来源路径，可核）。
 * 无任何缓存读数时**不写**这些键（旧调用方读到的仍只是两键）。
 */
export function toProviderUsageRaw(acc: AccumulatedUsage): Record<string, unknown> {
  const raw: Record<string, unknown> = {
    promptTokens: Math.max(0, Math.round(acc.promptTokens)),
    completionTokens: Math.max(0, Math.round(acc.completionTokens)),
  };
  if (acc.cacheReadTokens !== null) {
    raw.cacheReadTokens = Math.round(acc.cacheReadTokens);
    if (acc.promptTokens > 0 && acc.cacheReadTokens <= acc.promptTokens) {
      raw.prompt_cache_miss_tokens = Math.round(acc.promptTokens - acc.cacheReadTokens);
    }
  }
  if (acc.cacheWriteTokens !== null) raw.cacheWriteTokens = Math.round(acc.cacheWriteTokens);
  if (acc.reasoningTokens !== null) raw.reasoningTokens = Math.round(acc.reasoningTokens);
  if (acc.cacheReadTokens !== null || acc.cacheWriteTokens !== null) {
    raw.cache_read_source = acc.cacheReadTokens !== null ? 'cacheReadTokens' : 'cacheWriteTokens';
  }
  return raw;
}

/** 从已累积 usage（run-step-loop 的 usage 对象）转为可累加 part。 */
export function usagePartOf(o: {
  promptTokens?: unknown; completionTokens?: unknown;
  cacheReadTokens?: unknown; cacheWriteTokens?: unknown; reasoningTokens?: unknown;
} | null | undefined): UsagePart {
  return {
    promptTokens: finiteNonNeg(o?.promptTokens),
    completionTokens: finiteNonNeg(o?.completionTokens),
    cacheReadTokens: finiteNonNeg(o?.cacheReadTokens),
    cacheWriteTokens: finiteNonNeg(o?.cacheWriteTokens),
    reasoningTokens: finiteNonNeg(o?.reasoningTokens),
  };
}

/**
 * zx_20261221_2 B7（M-23）：**跨轮累计** `provider_usage_raw`——把既有累计值与本轮 usage 合并后再归一。
 * 病根：`run-stream-sdk` 每轮用 `emptyAccumulatedUsage()` 起算覆盖写 ⇒ 多轮 resume 后只剩最后一轮 cache 读数
 *   （promptTokens 累计与 cacheRead 单轮混在一份 cost_estimate 里，展示口径自相矛盾）。
 * 纪律：沿用 mergeUsagePart 同尺——某轮无 cache 读数不置 null/不补 0；两轮都无 cache 读数 ⇒ 仍只有旧两键。
 */
export function mergeProviderUsageRaw(prevRaw: unknown, currentUsage: {
  promptTokens?: unknown; completionTokens?: unknown;
  cacheReadTokens?: unknown; cacheWriteTokens?: unknown; reasoningTokens?: unknown;
} | null | undefined): Record<string, unknown> {
  const prevObj = prevRaw && typeof prevRaw === 'object' && !Array.isArray(prevRaw)
    ? prevRaw as Record<string, unknown> : {};
  const prevPart: UsagePart = {
    promptTokens: finiteNonNeg(prevObj.promptTokens),
    completionTokens: finiteNonNeg(prevObj.completionTokens),
    cacheReadTokens: finiteNonNeg(prevObj.cacheReadTokens),
    cacheWriteTokens: finiteNonNeg(prevObj.cacheWriteTokens),
    reasoningTokens: finiteNonNeg(prevObj.reasoningTokens),
  };
  const merged = mergeUsagePart(mergeUsagePart(emptyAccumulatedUsage(), prevPart), usagePartOf(currentUsage));
  return toProviderUsageRaw(merged);
}
