/**
 * zx_20261113_2 M6「名」——端点测试请求的**协议自适应**（一处真源，纯函数）。
 *
 * 病根（2026-11-13 真标本）：`POST /api/v1/models/endpoints/:id/test` 固定请求
 *   `GET {url}/models`。对 Ollama 原生嵌入端点 `http://localhost:11434/api/embed`，
 *   实际请求的是 `.../api/embed/models` —— 实测 **404**，而 `POST /api/embed` 是通的。
 *
 * 判据：
 *   - `/api/embeddings`（Ollama 旧版）⇒ POST 原 URL，body `{model, prompt:'ping'}`
 *   - `/api/embed` 或其它以 `/embeddings` 结尾的 OpenAI 兼容嵌入端点 ⇒ POST 原 URL，body `{model, input:'ping'}`
 *   - 其余视为 OpenAI 兼容基址 ⇒ GET `{base}/models`（沿用原行为）
 *
 * zx_20261211_3「用」：`GET {base}/models` **不是每个 OpenAI 兼容网关都认**。
 *   真标本：火山方舟 Agent Plan（`https://ark.cn-beijing.volces.com/api/plan/v3`）对
 *   Bearer API Key 的 `GET .../models` 回 401 `Required authenticated query context is missing.`，
 *   而**同一把 Key** 的 `POST .../chat/completions` 正常 200 ⇒ 旧探测把可用端点判成失败。
 *   修法：主探针被拒时，按**产品真实调用路径**（`resolveChatCompletionsUrl`，一处真源）再探一次；
 *   不做「按 host 打表」的 provider 白名单（那正是 chat-url 归一时已弃掉的形态）。
 */
import { resolveChatCompletionsUrl } from '@worker-ant/ans-client';

export interface EndpointTestRequest {
  method: 'GET' | 'POST';
  url: string;
  body?: unknown;
}

export function buildEndpointTestRequest(url: string, modelName = ''): EndpointTestRequest {
  const clean = (url || '').replace(/\/$/, '');
  if (/\/api\/embeddings$/i.test(clean)) {
    return { method: 'POST', url: clean, body: { model: modelName, prompt: 'ping' } };
  }
  if (/\/api\/embed$/i.test(clean) || /\/embeddings$/i.test(clean)) {
    return { method: 'POST', url: clean, body: { model: modelName, input: 'ping' } };
  }
  return { method: 'GET', url: `${clean}/models` };
}

/**
 * zx_20261211_3：`GET {base}/models` 被网关拒绝时的兜底探针。
 *   **必须与产品真实调用同路径**——chat URL 的唯一真源是 `resolveChatCompletionsUrl`
 *   （`packages/ans-client/src/chat-url.ts`），这里不另拼一份。
 *   body 压到 1 token：只验「鉴权 + 路由 + 模型可用」，不产生有意义的生成开销。
 */
export function buildChatProbeRequest(baseUrl: string, modelName: string): EndpointTestRequest {
  return {
    method: 'POST',
    url: resolveChatCompletionsUrl(baseUrl),
    body: { model: modelName, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false },
  };
}

/**
 * 是否允许走 chat 兜底：只有「通用基址的 GET /models」这一种主探针才兜底。
 * 嵌入端点的主探针本身已是 POST（原 URL），再打 chat/completions 是另一条链路，不兜。
 */
export function shouldFallbackToChat(primary: EndpointTestRequest, capabilities: readonly string[]): boolean {
  return primary.method === 'GET' && capabilities.includes('chat');
}

/**
 * 把上游的拒绝变成一句可读原因：`HTTP <status> [<code>: ]<message>`。
 * 旧实现只回 `HTTP 401`，丢掉了「Required authenticated query context is missing.」
 * 这类能直接指出「是探测路径不被认，不是 Key 错」的上游原话。
 * 响应体不是 JSON / 为空 ⇒ 退回 `HTTP <status>`（既有断言 `toContain('500')` 仍成立）。
 */
export function formatProbeFailure(status: number, bodyText: string): string {
  const head = `HTTP ${status}`;
  let detail = '';
  const raw = (bodyText || '').trim();
  if (raw) {
    try {
      const j = JSON.parse(raw) as {
        error?: { code?: unknown; message?: unknown };
        code?: unknown;
        message?: unknown;
      };
      const code = typeof j?.error?.code === 'string' ? j.error.code : typeof j?.code === 'string' ? j.code : '';
      const msg =
        typeof j?.error?.message === 'string' ? j.error.message : typeof j?.message === 'string' ? j.message : '';
      detail = [code, msg].filter(Boolean).join(': ');
    } catch {
      detail = raw.replace(/\s+/g, ' ');
    }
  }
  detail = detail.slice(0, 300).trim();
  return detail ? `${head} ${detail}` : head;
}
