/**
 * zx_20261220_3 S2「硬闸」：后台记忆巩固 / 后台复盘的**每轮 LLM 调用预算**与紧输出预算常量。
 *
 * 病根：间隔重复/再巩固等 Phase 在循环里逐条调模型且不设总次数上限；「是/否」判定也吃
 *   `m.max_output_tokens || 4096`；job 结果里查不到本轮调了几次、花了多少。
 * 本模块只做纯计量（零 electron / 零 IO）；DB 读取收在唯一 `readMemoryConsolidationMaxCalls`。
 */
import { auxUsageDetail, auxCostFromUsage, auxPricingFromOptimal, reportAuxLlmResult, type AuxPricing, type BillingPostClient } from './aux-llm-usage.js';
import { MEMORY_CONSOLIDATION_MAX_CALLS_KEY as MAX_CALLS_KEY, MEMORY_CONSOLIDATION_MAX_CALLS_DEFAULT, parseMemoryConsolidationMaxCallsSetting } from './settings-keys.js';

/** 每轮巩固 LLM 调用上限的设置键（缺省 12；0 = 纯规则不调 LLM；非法/缺失回落缺省）。 */
export { MEMORY_CONSOLIDATION_MAX_CALLS_KEY } from './settings-keys.js';
export const DEFAULT_MEMORY_CONSOLIDATION_MAX_CALLS = MEMORY_CONSOLIDATION_MAX_CALLS_DEFAULT;
/** 后台复盘单个任务的子调用上限（缺省 8：三元组+主提取+加工深度≤3+复盘+行动转化）。 */
export const DEFAULT_BACKGROUND_REVIEW_MAX_CALLS = 8;

/** 是/否类极短判定的输出预算上限。 */
export const MEMORY_VERDICT_MAX_TOKENS = 32;
/** 短 JSON / 归纳类辅助调用的输出预算上限。 */
export const MEMORY_SHORT_JSON_MAX_TOKENS = 512;
/** 长结构化提取（技能步骤/复盘/缘起/三元组）的输出预算上限。 */
export const MEMORY_LONG_JSON_MAX_TOKENS = 1024;
/** 后台复盘主提取的输出预算上限（提示词只要求最多 3 条、每条 <=200 字）。 */
export const BACKGROUND_REVIEW_EXTRACT_MAX_TOKENS = 1024;

/** `/api/v1/models/optimal` 回包最小形状（供各 Phase 缓存复用与价格折算）。 */
export interface LlmModelMeta {
  url?: string;
  api_key?: string;
  model_name?: string;
  max_output_tokens?: number;
  input_price_per_1k?: number;
  output_price_per_1k?: number;
  cache_read_price_per_1k?: number | null;
}

export interface LlmCallBudget {
  maxCalls: number;
  calls: number;
  skipped: number;
  tokensIn: number;
  tokensOut: number;
  costCny: number;
}

export function createLlmCallBudget(maxCalls: number): LlmCallBudget {
  const n = Number(maxCalls);
  const max = Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_MEMORY_CONSOLIDATION_MAX_CALLS;
  return { maxCalls: max, calls: 0, skipped: 0, tokensIn: 0, tokensOut: 0, costCny: 0 };
}

/** 申请一次 LLM 调用额度：无预算 ⇒ 放行（旧调用零变化）；耗尽 ⇒ 记 skipped 并拒绝。 */
export function tryConsumeLlmCall(budget: LlmCallBudget | null | undefined): boolean {
  if (!budget) return true;
  if (budget.calls >= budget.maxCalls) {
    budget.skipped += 1;
    return false;
  }
  budget.calls += 1;
  return true;
}

/** 把一次调用的真实 usage/成本计入预算（缺 usage 不记；缺价不编成本）。 */
export function recordLlmBudgetUsage(
  budget: LlmCallBudget | null | undefined,
  usage: unknown,
  pricing?: AuxPricing | null,
  modelRef?: string | null,
): void {
  if (!budget) return;
  const d = auxUsageDetail(usage);
  budget.tokensIn += d.tokensIn;
  budget.tokensOut += d.tokensOut;
  const cost = auxCostFromUsage(usage, pricing ?? undefined, modelRef ?? undefined);
  if (cost !== null && Number.isFinite(cost) && cost >= 0) {
    budget.costCny = Math.round((budget.costCny + cost) * 1_000_000) / 1_000_000;
  }
}

export interface LlmBudgetSummary {
  maxCalls: number;
  llmCalls: number;
  skippedByBudget: number;
  tokensIn: number;
  tokensOut: number;
  costCny: number;
}

export function budgetSummary(budget: LlmCallBudget): LlmBudgetSummary {
  return {
    maxCalls: budget.maxCalls,
    llmCalls: budget.calls,
    skippedByBudget: budget.skipped,
    tokensIn: budget.tokensIn,
    tokensOut: budget.tokensOut,
    costCny: Math.round(budget.costCny * 1_000_000) / 1_000_000,
  };
}


/** 每 Phase 模型端点缓存（首次解析后复用，不在循环里逐条请求 ANS）。 */
export interface PhaseModelCache { model?: LlmModelMeta | null; }

/** 消耗一次预算并取（缓存的）端点；预算耗尽 / 端点缺字段 ⇒ null。 */
export async function nextBudgetedModel(
  cache: PhaseModelCache,
  getModel: () => Promise<unknown>,
  budget?: LlmCallBudget,
): Promise<LlmModelMeta | null> {
  if (!tryConsumeLlmCall(budget)) return null;
  if (cache.model === undefined) cache.model = (await getModel()) as LlmModelMeta | null;
  const m = cache.model;
  return m?.url && m?.api_key && m?.model_name ? m : null;
}

/** 一次辅助调用结算三件套（价格折算 + 报 ANS + 记预算）的唯一出口。 */
export function reportBudgetedAux(
  client: unknown,
  model: LlmModelMeta | null | undefined,
  result: unknown,
  projectId?: string,
  budget?: LlmCallBudget,
): void {
  if (!model?.model_name) return;
  const pricing = auxPricingFromOptimal(model);
  reportAuxLlmResult(client as BillingPostClient, model.model_name, result, projectId, pricing);
  recordLlmBudgetUsage(budget, (result as { usage?: unknown } | null | undefined)?.usage, pricing, model.model_name);
}

/** 读每轮巩固 LLM 上限：缺省/非法回落 12；0 合法（禁用 LLM）；读不到也回落缺省（不因脏库停摆）。 */
export function readMemoryConsolidationMaxCalls(db: { prepare(sql: string): { get(...args: unknown[]): unknown } }): number {
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(MAX_CALLS_KEY) as { value?: unknown } | undefined;
    const raw = typeof row?.value === 'string' ? row.value : '';
    return parseMemoryConsolidationMaxCallsSetting(raw);
  } catch {
    return DEFAULT_MEMORY_CONSOLIDATION_MAX_CALLS;
  }
}
