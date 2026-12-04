/**
 * zx_20261204_1 S5「账」: 辅助 LLM 调用的统一记账（非 `agent-step` 主执行循环）。
 *
 * 病根：记忆巩固/复盘/知识提取等辅助调用全走 `createSafeProvider` 直连模型端点，
 *   既不进 ANS 网关也不写 `ans_billing_records`。于是「每小时都在烧 token」在总览里看不见，
 *   只在模型供应商账单里出现。任务主循环（`exec-step` 的 `agent-step`）已有逐笔记账，不走本模块，避免双计。
 *
 * 口径：先只记 token、`cost=0`（价格折算与币种另案）；无 usage 或 token 全 0 ⇒ 不写空账。
 */
import { createLogger } from './logger.js';

const logger = createLogger('aux-llm-usage');

/** 只取本模块用得到的那一个方法（`AnsClient` 结构上满足）。 */
export interface BillingPostClient {
  post(path: string, body: unknown): Promise<unknown>;
}

function nonNegInt(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * 从 AI SDK v4 usage 取输入/输出 token。也兼容 `inputTokens/outputTokens`。
 * 只有总数时记入 `tokens_in`——不臆造拆分。
 */
export function auxTokensFromUsage(usage: unknown): { tokensIn: number; tokensOut: number } {
  const u = usage as
    | {
        promptTokens?: unknown;
        completionTokens?: unknown;
        inputTokens?: unknown;
        outputTokens?: unknown;
        totalTokens?: unknown;
      }
    | null
    | undefined;
  let tokensIn = nonNegInt(u?.promptTokens ?? u?.inputTokens);
  let tokensOut = nonNegInt(u?.completionTokens ?? u?.outputTokens);
  if (tokensIn === 0 && tokensOut === 0) tokensIn = nonNegInt(u?.totalTokens);
  return { tokensIn, tokensOut };
}

/** 上报一条辅助 LLM 用量；模型名为空或 token 全 0 ⇒ 跳过（不写空账、不冒名）。异步失败只 warn。 */
export function reportAuxLlmUsage(
  client: BillingPostClient | null | undefined,
  modelRef: string | null | undefined,
  usage: unknown,
  projectId?: string | null,
): void {
  const ref = String(modelRef ?? '').trim();
  if (!client?.post || !ref) return;
  const { tokensIn, tokensOut } = auxTokensFromUsage(usage);
  if (tokensIn + tokensOut <= 0) return;
  const cost = 0;
  void client.post('/api/v1/billing/records', {
      endpoint_id: 'aux-llm',
      model_id: ref,
      project_id: projectId ?? undefined,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
      cost,
      currency: 'CNY',
    })
    .catch((e: unknown) => logger.warn('辅助 LLM 用量上报失败 %s', (e as Error)?.message || String(e)));
}

/** 直接从 `generateText` 结果取 `usage` 上报（少一处手抄形状）。 */
export function reportAuxLlmResult(
  client: BillingPostClient | null | undefined,
  modelRef: string | null | undefined,
  result: unknown,
  projectId?: string | null,
): void {
  const usage = (result as { usage?: unknown } | null | undefined)?.usage;
  reportAuxLlmUsage(client, modelRef, usage, projectId);
}
