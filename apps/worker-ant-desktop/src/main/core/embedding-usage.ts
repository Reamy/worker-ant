/**
 * zx_20261204_1 S4「账」: 向量调用的 token 真记账（纯解析 + 一条上报口）。
 *
 * 病根：`memory-manager._embedText` 的 `tokens_in/out/cost` 写死 0；`embed-memory` 作业连上报都没有。
 *   于是总览「Token 消耗（按模型）」里 embedding 行恒为 0，即使远端向量模型按 token 计费。
 * 治法：从回包取真实用量（OpenAI 兼容 `usage.prompt_tokens`，Ollama 顶层 `prompt_eval_count`）；
 *   取不到就记 0（不按字符估算——估算会把「不知道」伪装成「知道」）。
 *
 * cost 仍记 0：本轮只做 token 可见；价格折算涉及模型定价与币种口径，另案。
 */
import { createLogger } from './logger.js';

const logger = createLogger('embedding-usage');

/** 只取本模块用得到的那一个方法（`AnsClient` 结构上满足）。 */
export interface BillingPostClient {
  post(path: string, body: unknown): Promise<unknown>;
}

/** 从向量回包取 prompt token 数；认 OpenAI 兼容与 Ollama 两种形状，取不到/非法 ⇒ 0。 */
export function embeddingTokensFromResponse(json: unknown): number {
  const o = json as
    | {
        usage?: { prompt_tokens?: unknown; total_tokens?: unknown; input_tokens?: unknown };
        prompt_eval_count?: unknown;
      }
    | null
    | undefined;
  const raw = o?.usage?.prompt_tokens ?? o?.usage?.total_tokens ?? o?.usage?.input_tokens ?? o?.prompt_eval_count;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * 上报一条向量用量。`modelRef` 为空 ⇒ 跳过（不冒名）。
 * 异步、失败只 warn：记账不阻塞记忆写入。
 */
export function reportEmbeddingUsage(
  client: BillingPostClient | null | undefined,
  modelRef: string | null | undefined,
  tokens: number,
  currency = 'CNY',
): void {
  const ref = String(modelRef ?? '').trim();
  if (!client?.post || !ref) return;
  const tokensIn = Number.isFinite(tokens) && tokens > 0 ? Math.floor(tokens) : 0;
  const tokensOut = 0;
  const cost = 0;
  void client.post('/api/v1/billing/records', {
      endpoint_id: 'memory-embed',
      model_id: ref,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
      cost,
      currency,
    })
    .catch((e: unknown) => logger.warn('embedding 用量上报失败 %s', (e as Error)?.message || String(e)));
}
