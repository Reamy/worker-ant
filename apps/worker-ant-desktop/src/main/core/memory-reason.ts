/**
 * 记忆召回理由（从 `agent-executor.ts` 抽出，纯函数、零 IO）
 *
 * E1 (2026-09-03_1)：召回理由 = 记忆类型 + 「存储时 encoding 关键词与任务文本命中」——
 *   维特根斯坦私人语言论证：召回必须**可公共检验**（别人看同一份任务文本与同一条记忆，能得出同一个理由）。
 *
 * 为什么单独成文件（zx_20261204_8 S9「统一回归」）：
 *   R-75a 要求「执行体（`agent-executor.ts`）只保留编排、行数 < 4000」——本函数是纯展示口径
 *   （label + 关键词命中），不参与编排；S7 在 `agent-executor.ts` 里接了注入账单的句柄后该闸报警，
 *   故把这段**原样搬出**，行为一比一，`agent-executor.ts` 只 import 调用。
 */

/** 记忆类型的人话名（唯一词表：界面与 rr 都经此处取，不各写一份中文）。 */
export const MEMORY_TYPE_LABEL: Record<string, string> = {
  semantic: '项目知识·语义',
  procedural: '项目知识·程序',
  episodic: '近期经验·情景',
  panorama: '项目知识全景',
  retrospective: '任务复盘',
  negative: '反面教训',
  exemplar: '范例经验',
  prospective: '前瞻待办',
};

/**
 * 一条记忆的召回理由：`<类型人话名> · 命中:a/b/c`（最多 3 个关键词）。
 *
 * 规则：
 *   ① 类型名未知 ⇒ 回落原始 `memory_type`；连 `memory_type` 都没有 ⇒ `记忆`（不编一个假类型）；
 *   ② 关键词取自 `context_json.encoding_context.keywords`（坏 JSON ⇒ 视为无关键词，不抛）；
 *   ③ 关键词只算**真出现在任务文本里**的（`includes`），最多取 3 个；一个都没命中 ⇒ 只回类型名。
 */
export function deriveMemoryReason(m: { memory_type?: string; context_json?: string }, taskText: string): string {
  const label = MEMORY_TYPE_LABEL[m.memory_type ?? ''] ?? (m.memory_type || '记忆');
  let kw: string[] = [];
  try {
    const c = JSON.parse(m.context_json || '{}') as { encoding_context?: { keywords?: unknown } };
    if (Array.isArray(c.encoding_context?.keywords)) kw = c.encoding_context.keywords as string[];
  } catch { /* 坏 JSON 按无关键词处置 */ }
  const hits = kw.filter((k) => taskText.includes(String(k))).slice(0, 3);
  return hits.length > 0 ? `${label} · 命中:${hits.join('/')}` : label;
}
