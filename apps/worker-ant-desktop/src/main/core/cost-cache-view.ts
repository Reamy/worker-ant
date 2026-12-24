/**
 * zx_20261219_3 S5（维特根斯坦·意义即用法 / 乔布斯·简洁）：**成本与缓存视图**——纯函数，零依赖。
 *
 * 只做「读账 → 一行人话」：
 *   · 输入缓存命中率 / 命中 tokens（来自 `cost_estimate.cache_*` 或 `step_models.steps[]` 聚合）；
 *   · 推理输出 tokens、输出截断步数（S1/S4 落账）；
 *   · 三态：无任何缓存读数 ⇒ `available:false` +「输入缓存读数不可得」（不补 0、不编百分比）；
 *   · 缓存价缺失 ⇒ 不报「节省」；两者都有才给估算节省（标「估算」）。
 * 渲染层与 rr 同引这一份（一个词一个用法）；格式成文只在 `formatCostCacheLine` 一处。
 */
export interface CostCacheInput {
  costEstimate?: Record<string, unknown> | null;
  stepModels?: { steps?: unknown } | null;
}

export interface CostCacheView {
  available: boolean;
  promptTokens: number | null;
  completionTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  cacheHitRate: number | null;
  reasoningTokens: number | null;
  truncatedSteps: number | null;
  cacheReadPricePer1k: number | null;
  /** 缓存命中相对全价输入估算节省（CNY）；任一价缺/非法 ⇒ null（不编）。 */
  savedCostCny: number | null;
  line: string;
}

function finiteNonNeg(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function compactCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function formatCostCacheLine(view: CostCacheView): string {
  const parts: string[] = [];
  if (view.cacheReadTokens !== null && view.promptTokens !== null) {
    // zx_20261221_2 B7（M-23）：百分比必须与分子/分母同口径——以 cacheReadTokens/promptTokens 派生为准，
    //   仅当派生不可得（prompt=0）才回落 view.cacheHitRate；两者都无 ⇒ 不可得（不再拼出自相矛盾百分比）。
    const derived = view.promptTokens > 0 ? Math.min(1, Math.max(0, view.cacheReadTokens / view.promptTokens)) : view.cacheHitRate;
    if (derived !== null) {
      parts.push(`输入缓存命中 ${compactCount(view.cacheReadTokens)}/${compactCount(view.promptTokens)}（${(derived * 100).toFixed(1)}%）`);
    } else {
      parts.push('输入缓存读数不可得');
    }
  } else {
    parts.push('输入缓存读数不可得');
  }
  if (view.reasoningTokens !== null && view.reasoningTokens > 0) parts.push(`推理输出 ${compactCount(view.reasoningTokens)}`);
  if (view.truncatedSteps !== null && view.truncatedSteps > 0) parts.push(`输出截断 ${view.truncatedSteps} 步`);
  if (view.savedCostCny !== null && view.savedCostCny > 0) parts.push(`缓存估算省 ¥${view.savedCostCny.toFixed(4)}`);
  return parts.join(' · ');
}

export function buildCostCacheView(input: CostCacheInput): CostCacheView {
  const ce = (input?.costEstimate && typeof input.costEstimate === 'object' && !Array.isArray(input.costEstimate))
    ? input.costEstimate as Record<string, unknown> : {};
  const rawSteps = input?.stepModels && Array.isArray((input.stepModels as { steps?: unknown }).steps)
    ? (input.stepModels as { steps: unknown[] }).steps : [];
  const steps = rawSteps.filter((s): s is Record<string, unknown> => !!s && typeof s === 'object');

  let stepPrompt = 0; let stepComp = 0; let stepCacheRead = 0; let stepCacheReadSeen = false;
  let stepReasoning = 0; let stepReasoningSeen = false; let stepTruncated = 0;
  for (const s of steps) {
    const pt = finiteNonNeg(s.promptTokens); if (pt !== null) stepPrompt += pt;
    const ct = finiteNonNeg(s.completionTokens); if (ct !== null) stepComp += ct;
    const cr = finiteNonNeg(s.cacheReadTokens); if (cr !== null) { stepCacheRead += cr; stepCacheReadSeen = true; }
    const rt = finiteNonNeg(s.reasoningTokens); if (rt !== null) { stepReasoning += rt; stepReasoningSeen = true; }
    if (s.outputTruncated === true) stepTruncated += 1;
  }

  const promptTokens = finiteNonNeg(ce.inputTokens) ?? (stepPrompt > 0 ? stepPrompt : null);
  const completionTokens = finiteNonNeg(ce.outputTokens) ?? (stepComp > 0 ? stepComp : null);
  const cacheReadTokens = finiteNonNeg(ce.cache_read_tokens) ?? (stepCacheReadSeen ? stepCacheRead : null);
  const cacheWriteTokens = finiteNonNeg(ce.cache_write_tokens) ?? null;
  let cacheHitRate = finiteNonNeg(ce.cache_hit_rate);
  // zx_20261221_2 B7（M-23）：cacheReadTokens 与 promptTokens 都在 ⇒ 以 cacheReadTokens/promptTokens 重算命中率
  //   （旧的单轮 ce.cache_hit_rate 只是参考；多轮任务下两者口径混用会自相矛盾）。
  if (cacheReadTokens !== null && promptTokens !== null && promptTokens > 0) {
    cacheHitRate = Math.min(1, Math.max(0, Math.round((cacheReadTokens / promptTokens) * 10_000) / 10_000));
  }
  const reasoningTokens = finiteNonNeg(ce.reasoningTokens) ?? (stepReasoningSeen ? stepReasoning : null);
  const truncatedSteps = steps.length > 0 ? stepTruncated : null;
  const cacheReadPricePer1k = finiteNonNeg(ce.cache_read_price_per_1k);

  // 估算节省（CNY）：仅当命中价、全价、命中 tokens、prompt 与折算系数都可算时才给；否则 null（不编）。
  let savedCostCny: number | null = null;
  const inputPrice = finiteNonNeg(ce.inputPricePer1k);
  const cached = cacheReadTokens;
  if (inputPrice !== null && cacheReadPricePer1k !== null && cached !== null && cached > 0) {
    const rateRaw = ce.cny_rate;
    const factor = rateRaw === undefined || rateRaw === null ? 1 : Number(rateRaw);
    if (Number.isFinite(factor) && factor > 0) {
      const saved = (cached / 1000) * Math.max(0, inputPrice - cacheReadPricePer1k) * factor;
      savedCostCny = Math.round(saved * 1_000_000) / 1_000_000;
    }
  }

  const available = cacheReadTokens !== null || cacheHitRate !== null;
  const view: CostCacheView = {
    available, promptTokens, completionTokens, cacheReadTokens, cacheWriteTokens, cacheHitRate,
    reasoningTokens, truncatedSteps, cacheReadPricePer1k, savedCostCny, line: '',
  };
  view.line = formatCostCacheLine(view);
  return view;
}

/** 从任务 `context_json`（对象或 JSON 串）派生视图；坏输入 ⇒ 全 null 视图（不抛）。 */
export function buildCostCacheViewFromTaskContext(ctx: unknown): CostCacheView {
  let raw: unknown = ctx;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { raw = {}; }
  }
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const costEstimate = (obj.cost_estimate && typeof obj.cost_estimate === 'object' ? obj.cost_estimate : null) as Record<string, unknown> | null;
  const stepModels = (obj.step_models && typeof obj.step_models === 'object' ? obj.step_models : null) as { steps?: unknown } | null;
  return buildCostCacheView({ costEstimate, stepModels });
}
