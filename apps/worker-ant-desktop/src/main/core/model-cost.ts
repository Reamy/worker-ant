/**
 * zx_20261219_3 S3（管子·度量衡）：**单步模型成本（含输入缓存折扣）唯一计价函数**——纯函数，零 IO。
 *
 * 口径（与 `step-model-router` 既有 `stepCostCny` 同单位：价格按每 1k tokens 的 provider 币种）。
 *   · 有缓存读数（`cacheReadTokens` 有效）且模型目录给出 `cacheRead` 单价 ⇒
 *       uncached = max(0, prompt − cached)
 *       usd = uncached/1000×input + cached/1000×cacheRead + completion/1000×output
 *   · 缓存价缺失 / 缓存读数缺失 ⇒ **逐字旧公式** `prompt/1000×input + completion/1000×output`
 *     （保守全价，不虚报节省）；
 *   · 用量或输入/输出单价缺失 ⇒ `null`（不编数，与旧 `stepCostCny` 同尺）；
 *   · 结果按 `cnyFactorOf(modelName)` 折 CNY 并四舍五入 6 位（与旧口径同舍入）。
 */
export interface StepCostUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  cacheReadTokens?: number | null;
}

export interface StepCostPrice {
  input: number | null;
  output: number | null;
  /** 缓存命中价（每 1k tokens，同币种）；缺省/非法 ⇒ 回全价。 */
  cacheRead?: number | null;
}

function finiteNonNeg(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function stepCostWithCache(
  usage: StepCostUsage,
  price: StepCostPrice,
  cnyFactorOf: (modelName: string) => number,
  modelName: string,
): number | null {
  const pt = finiteNonNeg(usage.promptTokens);
  const ct = finiteNonNeg(usage.completionTokens);
  const input = finiteNonNeg(price.input);
  const output = finiteNonNeg(price.output);
  if (pt === null || ct === null || input === null || output === null) return null;
  const cached = finiteNonNeg(usage.cacheReadTokens);
  const cacheRead = finiteNonNeg(price.cacheRead);
  let usd: number;
  if (cached !== null && cacheRead !== null) {
    const cachedUsed = Math.min(cached, pt);
    const uncached = Math.max(0, pt - cachedUsed);
    usd = (uncached / 1000) * input + (cachedUsed / 1000) * cacheRead + (ct / 1000) * output;
  } else {
    usd = (pt / 1000) * input + (ct / 1000) * output;
  }
  return Math.round(usd * cnyFactorOf(modelName) * 1_000_000) / 1_000_000;
}
