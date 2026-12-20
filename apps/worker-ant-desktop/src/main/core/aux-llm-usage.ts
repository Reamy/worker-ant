/**
 * zx_20261204_1 S5「账」: 辅助 LLM 调用的统一记账（非 `agent-step` 主执行循环）。
 *
 * 病根：记忆巩固/复盘/知识提取等辅助调用全走 `createSafeProvider` 直连模型端点，
 *   既不进 ANS 网关也不写 `ans_billing_records`。于是「每小时都在烧 token」在总览里看不见，
 *   只在模型供应商账单里出现。任务主循环（`exec-step` 的 `agent-step`）已有逐笔记账，不走本模块，避免双计。
 *
 * zx_20261220_3 S1「同账」：回包带价（`/api/v1/models/optimal` 的
 *   `input_price_per_1k` / `output_price_per_1k` / `cache_read_price_per_1k`）时，按**唯一计价函数**
 *   `stepCostWithCache`（`model-cost.ts`）+ `cnyFactor` 折 CNY 上报 `cost`；无价保持 `cost=0` 不编价。
 *   无 usage 或 token 全 0 ⇒ 不写空账。
 */
import { stepCostWithCache } from './model-cost.js';
import { cnyFactor } from './exec-strategy.js';

/** 只取本模块用得到的那一个方法（`AnsClient` 结构上满足）。 */
export interface BillingPostClient {
  post(path: string, body: unknown): Promise<unknown>;
}

/** 辅助调用的价格（每 1k tokens，与 input_price_per_1k 同币种；由回包映射，缺字段留 null/undefined）。 */
export interface AuxPricing {
  inputPricePer1k: number;
  outputPricePer1k: number;
  /** 缓存命中价；缺省/null ⇒ 全价（与 `stepCostWithCache` 同口径）。 */
  cacheReadPricePer1k?: number | null;
  /** 用于币种折算（`cnyFactor`）；缺省用调用方传入的 modelRef 判定。 */
  modelName?: string | null;
}

function nonNegInt(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function nonNegNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** 把 AI SDK v4 usage / OpenAI 裸回包里的 usage 拆出 in/out/cache（cache 未知 ⇒ null，不补 0）。 */
export interface AuxUsageDetail {
  tokensIn: number;
  tokensOut: number;
  cacheReadTokens: number | null;
}

function usageObjectOf(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.usage && typeof o.usage === 'object') return o.usage as Record<string, unknown>;
  return o;
}

export function auxUsageDetail(raw: unknown): AuxUsageDetail {
  const u = usageObjectOf(raw);
  let tokensIn = nonNegInt(u?.promptTokens ?? u?.inputTokens ?? u?.prompt_tokens ?? u?.input_tokens);
  let tokensOut = nonNegInt(u?.completionTokens ?? u?.outputTokens ?? u?.completion_tokens ?? u?.output_tokens);
  if (tokensIn === 0 && tokensOut === 0) {
    tokensIn = nonNegInt(u?.totalTokens ?? u?.total_tokens);
  }
  const details = (u?.prompt_tokens_details ?? u?.input_tokens_details ?? u?.promptTokensDetails ?? u?.inputTokensDetails) as
    | Record<string, unknown>
    | undefined;
  const cacheRaw =
    details && typeof details === 'object'
      ? (details.cached_tokens ?? details.cachedTokens)
      : (u?.cacheReadTokens ?? u?.cache_read_tokens);
  const cacheReadTokens = nonNegNum(cacheRaw);
  return { tokensIn, tokensOut, cacheReadTokens };
}

/**
 * 从 AI SDK v4 usage 取输入/输出 token。也兼容 `inputTokens/outputTokens`。
 * 只有总数时记入 `tokens_in`——不臆造拆分。
 * ⚠ 返回形状保持 `{ tokensIn, tokensOut }`（既有 rr 深比对），cache 另走 `auxUsageDetail`。
 */
export function auxTokensFromUsage(usage: unknown): { tokensIn: number; tokensOut: number } {
  const d = auxUsageDetail(usage);
  return { tokensIn: d.tokensIn, tokensOut: d.tokensOut };
}

/** 从 `/api/v1/models/optimal` 回包映射价格；缺 input/output 价 ⇒ undefined（不编 0 价）。 */
export function auxPricingFromOptimal(model: unknown): AuxPricing | undefined {
  if (!model || typeof model !== 'object') return undefined;
  const m = model as Record<string, unknown>;
  const input = nonNegNum(m.input_price_per_1k);
  const output = nonNegNum(m.output_price_per_1k);
  if (input === null || output === null) return undefined;
  const cache = nonNegNum(m.cache_read_price_per_1k);
  return {
    inputPricePer1k: input,
    outputPricePer1k: output,
    cacheReadPricePer1k: cache,
    ...(typeof m.model_name === 'string' ? { modelName: m.model_name } : {}),
  };
}

/** 从主模型落账 pricing 构造辅助计价（`.cacheReadPricePer1k` 可缺省/null）。 */
export function auxPricingFromMain(
  pricing: { inputPricePer1k: number; outputPricePer1k: number; cacheReadPricePer1k?: number | null },
  modelName?: string | null,
): AuxPricing | undefined {
  const input = nonNegNum(pricing?.inputPricePer1k);
  const output = nonNegNum(pricing?.outputPricePer1k);
  if (input === null || output === null) return undefined;
  return {
    inputPricePer1k: input,
    outputPricePer1k: output,
    cacheReadPricePer1k: nonNegNum(pricing?.cacheReadPricePer1k),
    ...(modelName ? { modelName } : {}),
  };
}

/** 算一次辅助调用的 CNY 成本；无价/usage 不合法 ⇒ null（调用方如实不写价）。复用唯一计价函数。 */
export function auxCostFromUsage(usage: unknown, pricing: AuxPricing | undefined | null, modelRef?: string | null): number | null {
  if (!pricing) return null;
  const d = auxUsageDetail(usage);
  if (d.tokensIn + d.tokensOut <= 0) return null;
  const name = String(pricing.modelName ?? modelRef ?? '').trim();
  try {
    return stepCostWithCache(
      {
        promptTokens: d.tokensIn,
        completionTokens: d.tokensOut,
        cacheReadTokens: d.cacheReadTokens,
      },
      {
        input: pricing.inputPricePer1k,
        output: pricing.outputPricePer1k,
        cacheRead: pricing.cacheReadPricePer1k ?? null,
      },
      cnyFactor,
      name,
    );
  } catch {
    return null;
  }
}

/** 上报一条辅助 LLM 用量；模型名为空或 token 全 0 ⇒ 跳过（不写空账、不冒名）。异步失败只 warn。 */
export function reportAuxLlmUsage(
  client: BillingPostClient | null | undefined,
  modelRef: string | null | undefined,
  usage: unknown,
  projectId?: string | null,
  pricing?: AuxPricing | null,
): void {
  const ref = String(modelRef ?? '').trim();
  if (!client?.post || !ref) return;
  const { tokensIn, tokensOut } = auxTokensFromUsage(usage);
  if (tokensIn + tokensOut <= 0) return;
  const costCny = auxCostFromUsage(usage, pricing ?? undefined, ref);
  const cost = costCny !== null && Number.isFinite(costCny) && costCny >= 0 ? Math.round(costCny * 1_000_000) / 1_000_000 : 0;
  void client.post('/api/v1/billing/records', {
      endpoint_id: 'aux-llm',
      model_id: ref,
      project_id: projectId ?? undefined,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
      cost,
      currency: 'CNY',
    })
    .catch((e: unknown) => console.warn('[aux-llm-usage] 辅助 LLM 用量上报失败', (e as Error)?.message || String(e)));
}


/** 统一 usage 记录形状（prelude_usage / bg_review_usage 共用）：有真实 usage 用真值+成本；无则回落估算并标 estimated。 */
export interface AuxUsageRecord {
  tokens_in: number;
  tokens_out: number;
  tokens: number;
  model?: string;
  cost_cny?: number;
  estimated?: boolean;
}

export function buildAuxUsageRecord(
  usage: unknown,
  opts: { fallbackIn?: number; fallbackOut?: number; model?: string | null; pricing?: AuxPricing | null } = {},
): AuxUsageRecord {
  const d = auxUsageDetail(usage);
  const real = d.tokensIn + d.tokensOut > 0;
  const tokensIn = real ? d.tokensIn : Math.max(0, Math.floor(Number(opts.fallbackIn) || 0));
  const tokensOut = real ? d.tokensOut : Math.max(0, Math.floor(Number(opts.fallbackOut) || 0));
  const cost = real ? auxCostFromUsage(usage, opts.pricing ?? undefined, opts.model ?? undefined) : null;
  return {
    tokens_in: tokensIn,
    tokens_out: tokensOut,
    tokens: tokensIn + tokensOut,
    ...(opts.model ? { model: String(opts.model) } : {}),
    ...(cost !== null ? { cost_cny: cost } : {}),
    ...(real ? {} : { estimated: true }),
  };
}

/** 直接从 `generateText` 结果取 `usage` 上报（少一处手抄形状）。 */
export function reportAuxLlmResult(
  client: BillingPostClient | null | undefined,
  modelRef: string | null | undefined,
  result: unknown,
  projectId?: string | null,
  pricing?: AuxPricing | null,
): void {
  const usage = (result as { usage?: unknown } | null | undefined)?.usage;
  reportAuxLlmUsage(client, modelRef, usage, projectId, pricing);
}

/** 裸 fetch 回包（OpenAI 兼容 chat/completions JSON）取 `usage` 走同一出口。 */
export function reportAuxChatCompletion(
  client: BillingPostClient | null | undefined,
  modelRef: string | null | undefined,
  responseJson: unknown,
  projectId?: string | null,
  pricing?: AuxPricing | null,
): void {
  reportAuxLlmUsage(client, modelRef, responseJson, projectId, pricing);
}
