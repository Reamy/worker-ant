/**
 * zx_20261204_3 S2「省」：`retrieve_tool_output` 工具的**唯一定义处**（`core/tools/**` 约定：
 * 工具体与元数据表同尺，`rr_zx_20260920_1` 的静态扫面据此核对）。
 *
 * 只读、无副作用；原文不在 ⇒ 明确说"不可回取"，不重跑命令（重跑可能有副作用）。
 */
import { jsonSchema, type Tool } from 'ai';
import { TOOL_FOLD_LIMITS, TOOL_FOLD_RETRIEVE_HINT } from '../tool-result-fold.js';
import type { ToolOutputStore } from '../tool-output-store.js';

export function toolOutputTools(store: ToolOutputStore) {
  return {
    retrieve_tool_output: {
    description:
      `${TOOL_FOLD_RETRIEVE_HINT} 参数：handle（折叠提示里给的那个）、offset（起始字符，0 起）、`
      + `limit（最多返回多少字符，缺省 ${TOOL_FOLD_LIMITS.maxRetrieveChars}）、query（只回含该串的行，忽略大小写）。`,
    parameters: jsonSchema({
      type: 'object' as const,
      properties: {
        handle: { type: 'string', description: '折叠提示里的 handle（形如 h-xxxxxxxx-0001）' },
        offset: { type: 'number', description: '起始字符（0-based）' },
        limit: { type: 'number', description: `最多返回字符数（缺省 ${TOOL_FOLD_LIMITS.maxRetrieveChars}）` },
        query: { type: 'string', description: '只返回包含该串的行（可选，忽略大小写）' },
      },
      required: ['handle'],
    }),
    execute: async (args: unknown) => {
      const a = (args ?? {}) as { handle?: unknown; offset?: unknown; limit?: unknown; query?: unknown };
      const handle = typeof a.handle === 'string' ? a.handle.trim() : '';
      const raw = handle ? store.get(handle) : null;
      if (raw == null) {
        return JSON.stringify({
          error: '原文已不可回取（本次运行已结束或超出内存上限）；请重跑该命令或改用 read_file。',
        });
      }
      const query = typeof a.query === 'string' ? a.query.trim() : '';
      if (query) {
        const q = query.toLowerCase();
        const hits = raw.split('\n').filter((line) => line.toLowerCase().includes(q));
        const text = hits.join('\n');
        return JSON.stringify({
          handle,
          totalChars: raw.length,
          matchedLines: hits.length,
          text: text.slice(0, TOOL_FOLD_LIMITS.maxRetrieveChars),
          truncated: text.length > TOOL_FOLD_LIMITS.maxRetrieveChars,
        });
      }
      const offset = Math.max(0, Math.floor(Number(a.offset) || 0));
      const limit = Math.max(1, Math.min(TOOL_FOLD_LIMITS.maxRetrieveChars, Math.floor(Number(a.limit) || TOOL_FOLD_LIMITS.maxRetrieveChars)));
      const text = raw.slice(offset, offset + limit);
      const next = offset + text.length;
      return JSON.stringify({
        handle,
        totalChars: raw.length,
        offset,
        text,
        nextOffset: next < raw.length ? next : null,
      });
    },
    } as Tool,
  };
}

/** 单件取用口（胶水层/rr 用）；定义仍在 `toolOutputTools` 的键上。 */
export function makeRetrieveTool(store: ToolOutputStore): Tool {
  return toolOutputTools(store).retrieve_tool_output;
}
