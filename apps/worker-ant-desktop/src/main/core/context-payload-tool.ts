/**
 * zx_20261207_1 S6（裁定 A/B）「入口即折」的**句柄回取工具**——`retrieve_context_payload` 的唯一定义处。
 *
 * 与 `tool-output.ts` 的 `retrieve_tool_output` 分工：
 *   · `retrieve_tool_output` 回取的是**本 run 内存仓**里的折叠原文（`h-…` 句柄，run 结束即失效）；
 *   · 本工具回取的是**本机 SQLite** 里落盘的原文副本（`p-…` 句柄，带 `ctx:` 前缀，跨轮/跨 run 有效，
 *     受 `CONTEXT_PAYLOAD_CAP_BYTES` 容量上限驱逐）。
 *
 * 三条纪律（与 `context-payloads.retrieveContextPayload` 同源，本文件不复制判断）：
 *   ① **不假装可取回**：已驱逐（`evicted=1`）⇒ 返回 `error` + `evicted:true`，文案写「已驱逐，不可取回」；
 *   ② **不返回半份**：校验不符（sha256 与落盘记录不一致）⇒ 不返回疑似损坏的正文；
 *   ③ **只读无副作用**：取不回就明说，不重跑命令（重跑可能有副作用）。
 */
import { jsonSchema, type Tool } from 'ai';
import {
  CONTEXT_PAYLOAD_HANDLE_PREFIX,
  retrieveContextPayload,
  type ContextPayloadDb,
} from './context-payloads.js';

/** 单次回取上限（与 `retrieve_tool_output` 同值，防止一次把全文灌回上下文）。 */
const MAX_RETRIEVE_CHARS = 12000;

export function contextPayloadTools(db: ContextPayloadDb) {
  return {
    retrieve_context_payload: {
      description:
        `回取本机落盘的**原文副本**（入口折叠时折掉的那段正文）。参数：handle（折叠提示里 ctx: 后面那串，形如 p-xxxxxxxxxxxxxxxx）、`
        + `offset（起始字符，0 起）、limit（最多返回多少字符，缺省 ${MAX_RETRIEVE_CHARS}）、query（只回含该串的行，忽略大小写）。`
        + '已被容量驱逐的副本取不回——会明确回 evicted:true，不返回半份原文。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          handle: { type: 'string', description: `句柄（可带 ${CONTEXT_PAYLOAD_HANDLE_PREFIX} 前缀；形如 p-xxxxxxxxxxxxxxxx）` },
          offset: { type: 'number', description: '起始字符（0-based）' },
          limit: { type: 'number', description: `最多返回字符数（缺省 ${MAX_RETRIEVE_CHARS}）` },
          query: { type: 'string', description: '只返回包含该串的行（可选，忽略大小写）' },
        },
        required: ['handle'],
      }),
      execute: async (args: unknown) => {
        const a = (args ?? {}) as { handle?: unknown; offset?: unknown; limit?: unknown; query?: unknown };
        const handle = typeof a.handle === 'string' ? a.handle.trim() : '';
        if (!handle) {
          return JSON.stringify({ error: `缺少 handle（应在 ${CONTEXT_PAYLOAD_HANDLE_PREFIX} 后给出，形如 p-xxxxxxxxxxxxxxxx）` });
        }
        const r = retrieveContextPayload(db, handle);
        if (!r.ok) {
          // evicted / 校验不符 / 句柄不存在：三种都如实回，不编一份"看起来完整"的正文。
          return JSON.stringify({
            error: r.reason ?? '原文本机副本取不回',
            handle: r.handle || handle,
            evicted: r.evicted === true,
            retrievable: false,
          });
        }
        const text = r.text;
        const query = typeof a.query === 'string' ? a.query.trim() : '';
        if (query) {
          const q = query.toLowerCase();
          const hits = text.split('\n').filter((line) => line.toLowerCase().includes(q));
          const joined = hits.join('\n');
          return JSON.stringify({
            handle: r.handle,
            totalChars: text.length,
            matchedLines: hits.length,
            text: joined.slice(0, MAX_RETRIEVE_CHARS),
            truncated: joined.length > MAX_RETRIEVE_CHARS,
          });
        }
        const offset = Math.max(0, Math.floor(Number(a.offset) || 0));
        const limit = Math.max(1, Math.min(MAX_RETRIEVE_CHARS, Math.floor(Number(a.limit) || MAX_RETRIEVE_CHARS)));
        const slice = text.slice(offset, offset + limit);
        const next = offset + slice.length;
        return JSON.stringify({
          handle: r.handle,
          totalChars: text.length,
          offset,
          text: slice,
          nextOffset: next < text.length ? next : null,
        });
      },
    } as Tool,
  };
}

/** 单件取用口（胶水层/rr 用）；定义仍在 `contextPayloadTools` 的键上。 */
export function makeContextRetrieveTool(db: ContextPayloadDb): Tool {
  return contextPayloadTools(db).retrieve_context_payload;
}
