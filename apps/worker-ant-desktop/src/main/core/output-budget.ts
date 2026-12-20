/**
 * zx_20261219_3 S4（老子·知止 / 大野耐一·防失控）：**步级输出上限与截断判据**——纯函数，零 IO。
 *
 * 病根：`maxOutputTokens` 直接取端点 `max_output_tokens`（DeepSeek 可达 384,000），单步可合法产出 35K+ tokens；
 *   且 `finishReason='length'` 被截断时无任何记录/提示，用户分不清「说完了」与「被切断了」。
 *
 * 口径（常量唯一真源）：
 *   · 默认单步上限 `OUTPUT_BUDGET_LIMITS.defaultStepCap = 32768`；模型端点上限更小时取模型上限；
 *   · 端点未配/非法（≤0/NaN）⇒ 维持既有 8192 缺省；
 *   · `isOutputTruncated(finishReason)` 仅 `'length'` 为真（其他/缺省 false，不猜）；
 *   · 不改任何循环停止/重试逻辑（仅把上限压在有界值 + 如实标记截断）。
 */
export const OUTPUT_BUDGET_LIMITS = {
  defaultStepCap: 32768,
  fallbackLegacyCap: 8192,
} as const;

export function resolveStepOutputCap(input: { modelMaxOutputTokens?: unknown }): number {
  const rawMax = input?.modelMaxOutputTokens;
  const n = rawMax === null || rawMax === undefined || rawMax === '' ? NaN : Number(rawMax);
  if (Number.isFinite(n) && n > 0) return Math.min(Math.floor(n), OUTPUT_BUDGET_LIMITS.defaultStepCap);
  return OUTPUT_BUDGET_LIMITS.fallbackLegacyCap;
}

export function isOutputTruncated(finishReason: unknown): boolean {
  return String(finishReason ?? '').trim() === 'length';
}
