/**
 * zx_20261219_3 S2（孙子·以镒称铢 / 范蠡·与时逐）：**缓存保护折叠判据**——纯函数，零 IO。
 *
 * 病根（方案 §2.1-3）：`run-compact` 默认从**最旧**的旧工具消息开始改写字历史；一旦改写了较早位置，
 *   其后整段历史与上一步请求不再逐字节相同 ⇒ provider 自动前缀缓存只能命中其之前的固定前缀。
 *   当 provider 已给出**真实缓存命中**且上下文尚未逼近模型窗口时，保护缓存比重写旧消息更省。
 *
 * 判据（唯一常量，单处真源）：
 *   ① 上一步有真实缓存命中读数（`prevCacheReadTokens !== null` 且 `prevPromptTokens > 0`）；
 *   ② 命中率 ≥ `CACHE_PROTECT_MIN_HIT_RATIO`（0.25）；
 *   ③ 本步估算 prompt tokens < `contextWindowTokens × CACHE_PROTECT_CONTEXT_SAFE_RATIO`（0.6）；
 *   ④ 窗口未知/估算缺失 ⇒ **不保护**（保守回旧折叠，上下文安全优先）。
 * 任一不满足 ⇒ `protect:false` 且 `reason` 可读；不读库/时钟/env，rr 直跑真实现。
 */
export const CACHE_PROTECT_MIN_HIT_RATIO = 0.25;
export const CACHE_PROTECT_CONTEXT_SAFE_RATIO = 0.6;

export interface CacheProtectInput {
  prevCacheReadTokens?: number | null;
  prevPromptTokens?: number | null;
  estimatedPromptTokens?: number | null;
  contextWindowTokens?: number | null;
}

export type CacheProtectReason =
  | 'cache-healthy'
  | 'no-cache'
  | 'low-hit'
  | 'no-window'
  | 'no-estimate'
  | 'context-pressure';

export interface CacheProtectDecision {
  protect: boolean;
  reason: CacheProtectReason;
  hitRatio: number | null;
}

function finiteNonNeg(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function evaluateCacheProtect(input: CacheProtectInput): CacheProtectDecision {
  const cacheRead = finiteNonNeg(input?.prevCacheReadTokens);
  const prompt = finiteNonNeg(input?.prevPromptTokens);
  if (cacheRead === null || prompt === null || prompt <= 0) {
    return { protect: false, reason: 'no-cache', hitRatio: null };
  }
  const hitRatio = Math.round((cacheRead / prompt) * 10_000) / 10_000;
  if (cacheRead / prompt < CACHE_PROTECT_MIN_HIT_RATIO) {
    return { protect: false, reason: 'low-hit', hitRatio };
  }
  const window = finiteNonNeg(input?.contextWindowTokens);
  if (window === null || window <= 0) {
    return { protect: false, reason: 'no-window', hitRatio };
  }
  const est = finiteNonNeg(input?.estimatedPromptTokens);
  if (est === null || est <= 0) {
    return { protect: false, reason: 'no-estimate', hitRatio };
  }
  if (est >= window * CACHE_PROTECT_CONTEXT_SAFE_RATIO) {
    return { protect: false, reason: 'context-pressure', hitRatio };
  }
  return { protect: true, reason: 'cache-healthy', hitRatio };
}
