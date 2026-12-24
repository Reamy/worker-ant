/**
 * zx_20261221_1 S3（维特根斯坦·意义即用法 / 泰勒·用测量取代经验）：**每步成本/缓存/档位明细视图**——
 * 纯函数，零 electron / 零 DB / 零网络（只复用 `cost-cache-view.ts` 的既有账）。
 *
 * 只做两件事：
 *   1. `buildStepCostView(ctx)`：从 `context_json.step_models.steps[]`（步级路由既有落账）逐条派生
 *      每步 `{step, attempt, tier, model, promptTokens, completionTokens, cacheReadTokens,
 *      cacheMissTokens, cost, switchReason, fallbackReason, fellBack, missSpike}`，并把**汇总**交给
 *      `buildCostCacheView`（同一份账，不另算一份——rr 逐字段比对相等）；同时回显账头
 *      `step_models.flashUnavailableReason` / `flashModel`（为什么没启用 flash，仅解释、不改决策）。
 *   2. `markCacheMissSpikes(steps, {k=5, factor=5})`：某步 `cacheMissTokens` > 前 k 步（不足 k 用已有）
 *      中位 × factor ⇒ `missSpike=true`（稳定前缀边界被打破的信号，标出来而不是猜）。
 *
 * 三条纪律（与 `step-model-router.ts` 同一条尺）：
 *   · **读不到写 null、绝不补 0**：缺 `cacheReadTokens` 的步 ⇒ 该字段是 `null`（不是 0）；
 *   · **不另算汇总**：汇总 = `buildCostCacheView({ costEstimate, stepModels })` 原样引用，不复制公式；
 *   · **不新增 IPC 字段**：renderer 直接拿既有 `context_json`（`TaskDetailState.ctx`）调用本模块派生。
 */
import { buildCostCacheView, type CostCacheView } from './cost-cache-view.js';

/** miss 突增判据：看前多少步（不足 k 用已有的）。 */
export const CACHE_MISS_SPIKE_K = 5;
/** miss 突增判据：超过前 k 步中位的多少倍才算突增。 */
export const CACHE_MISS_SPIKE_FACTOR = 5;

/** `finiteNonNeg`（与 `cost-cache-view.ts` 同尺）：null/undefined/空串是「没有这个数」，不是 0。 */
function finiteNonNeg(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** 字符串读数：非字符串/空串 ⇒ null（不编一个看起来像原因的空串）。 */
function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

/** 普通对象过滤（数组/基本类型 ⇒ 空对象）。 */
function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** 中位数（偶数取中间两数均值；空数组调用方不会走到——调用前已判 window.length > 0）。 */
function median(nums: readonly number[]): number {
  const a = [...nums].sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 === 1 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

/** 每步成本/缓存/档位明细的一行（取自 `step_models.steps[]`，缺字段一律 null）。 */
export interface StepCostRow {
  /** 本 run 内步号（1 起；缺/非法 ⇒ null）。 */
  step: number | null;
  /** 本步第几次模型调用（≥2 ＝ SDK 重试升档；缺 ⇒ null）。 */
  attempt: number | null;
  /** 实际执行档位（flash / pro）；缺 ⇒ null。 */
  tier: string | null;
  /** 实际执行本步的模型名；缺 ⇒ null。 */
  model: string | null;
  /** 本步输入 token；缺 ⇒ null（不补 0）。 */
  promptTokens: number | null;
  /** 本步输出 token；缺 ⇒ null（不补 0）。 */
  completionTokens: number | null;
  /** 本步输入缓存命中 tokens；缺 ⇒ null（**不是 0**）。 */
  cacheReadTokens: number | null;
  /** 本步未命中输入 tokens（= prompt − cacheRead，落账时派生）；缺 ⇒ null。 */
  cacheMissTokens: number | null;
  /** 本步成本（CNY）；价格/用量缺 ⇒ null（不编数）。 */
  cost: number | null;
  /** 路由理由（落账 `switchReason`；旧记录只有 `reason` 时按别名取，两者同义）；缺 ⇒ null。 */
  switchReason: string | null;
  /** 请求 flash 却没走 flash 时的可读回落原因；非回落 ⇒ null。 */
  fallbackReason: string | null;
  /** true ＝ 想走 flash 但不可得、实际落到非 flash 族的 pro（槽位回落如实记）。 */
  fellBack: boolean;
  /** 本步 cacheMissTokens 相对前 k 步中位突增（见 `markCacheMissSpikes`）。 */
  missSpike: boolean;
}

/** 每步成本视图（明细 + 与 `buildCostCacheView` 同值的汇总 + 账头 flash 说明）。 */
export interface StepCostView {
  /** 逐步骤明细（与 `step_models.steps[]` 同序）。 */
  steps: StepCostRow[];
  /** 汇总：逐字段 = `buildCostCacheView({ costEstimate, stepModels })`（不另算一份）。 */
  summary: CostCacheView;
  /** flash 档未启用的可读原因（`step_models.flashUnavailableReason`；无 ⇒ null）。 */
  flashUnavailableReason: string | null;
  /** flash 档模型名（`step_models.flashModel`；无 ⇒ null）。 */
  flashModel: string | null;
  /** 是否有步级模型账（false ＝ 旧任务 / 未走步级路由：界面显示「未采集」而非 0）。 */
  hasStepModels: boolean;
}

/** `markCacheMissSpikes` 的入参形状（只关心 `cacheMissTokens`）。 */
export interface CacheMissStepLike {
  cacheMissTokens?: number | null;
}

export interface CacheMissSpikeOpts {
  /** 看前多少步（缺省 5）。 */
  k?: number;
  /** 超过前 k 步中位的多少倍才算突增（缺省 5）。 */
  factor?: number;
}

/**
 * 标出 **miss 突增** 的步（纯函数，不修改入参）：
 *   · 某步 `cacheMissTokens`（有限数） > 前 k 步（不足 k 用已有；只取有读数的步）中位 × factor ⇒ `missSpike=true`；
 *   · 本步无 `cacheMissTokens` 读数，或前 k 步一个读数都没有（无基线）⇒ `missSpike=false`（不猜）；
 *   · 返回新数组（每条附 `missSpike`），入参数组与对象一字不动。
 *
 * 例：miss 序列 `[300,300,300,300,300,9000]`，k=5，factor=5 ⇒ 第 6 步 `9000 > 300×5` ⇒ 只有第 6 步 true。
 */
export function markCacheMissSpikes<T extends CacheMissStepLike>(
  steps: readonly T[],
  opts: CacheMissSpikeOpts = {},
): Array<T & { missSpike: boolean }> {
  const rawK = Number(opts.k);
  const k = Number.isFinite(rawK) && rawK >= 1 ? Math.floor(rawK) : CACHE_MISS_SPIKE_K;
  const rawFactor = Number(opts.factor);
  const factor = Number.isFinite(rawFactor) && rawFactor > 0 ? rawFactor : CACHE_MISS_SPIKE_FACTOR;
  const history: number[] = [];
  const out: Array<T & { missSpike: boolean }> = [];
  for (let i = 0; i < steps.length; i++) {
    const cur = finiteNonNeg(steps[i]?.cacheMissTokens);
    const window = history.slice(-k);
    let spike = false;
    if (cur !== null && window.length > 0) spike = cur > median(window) * factor;
    out.push({ ...(steps[i] as T), missSpike: spike });
    if (cur !== null) history.push(cur);
  }
  return out;
}

/**
 * 从任务 `context_json`（对象或 JSON 串）派生**每步成本视图**。坏输入 ⇒ 空视图（不抛）：
 * `steps=[]`、`summary` 全 null 且 `available=false`、`hasStepModels=false`。
 *
 * 汇总逐字段复用 `buildCostCacheView`（同输入同输出——不在这里抄第二份公式）；每步只读既有落账字段，
 * 缺什么写 null，**不补 0**。
 */
export function buildStepCostView(ctx: unknown): StepCostView {
  let raw: unknown = ctx;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { raw = {}; }
  }
  const obj = asObject(raw);
  const costEstimate = obj.cost_estimate && typeof obj.cost_estimate === 'object' && !Array.isArray(obj.cost_estimate)
    ? (obj.cost_estimate as Record<string, unknown>) : null;
  const stepModels = obj.step_models && typeof obj.step_models === 'object' && !Array.isArray(obj.step_models)
    ? (obj.step_models as Record<string, unknown>) : null;
  const rawSteps = stepModels && Array.isArray(stepModels.steps) ? (stepModels.steps as unknown[]) : [];

  const derived = rawSteps
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object' && !Array.isArray(s))
    .map((s) => ({
      step: finiteNonNeg(s.step),
      attempt: finiteNonNeg(s.attempt),
      tier: strOrNull(s.tier),
      model: strOrNull(s.model),
      promptTokens: finiteNonNeg(s.promptTokens),
      completionTokens: finiteNonNeg(s.completionTokens),
      cacheReadTokens: finiteNonNeg(s.cacheReadTokens),
      cacheMissTokens: finiteNonNeg(s.cacheMissTokens),
      cost: finiteNonNeg(s.cost),
      // 落账里 `switchReason` 是 `reason` 的只读别名（StepRouteRecord）；旧记录只有 `reason` ⇒ 按别名取。
      switchReason: strOrNull(s.switchReason) ?? strOrNull(s.reason),
      fallbackReason: strOrNull(s.fallbackReason),
      fellBack: s.fellBack === true,
    }));
  const steps = markCacheMissSpikes(derived);

  return {
    steps,
    // 汇总不另算一份：同输入直调既有真源（rr 逐字段比对与 buildCostCacheView 相等）。
    summary: buildCostCacheView({
      costEstimate,
      stepModels: stepModels ? { steps: stepModels.steps } : null,
    }),
    flashUnavailableReason: strOrNull(stepModels?.flashUnavailableReason),
    flashModel: strOrNull(stepModels?.flashModel),
    hasStepModels: steps.length > 0,
  };
}
