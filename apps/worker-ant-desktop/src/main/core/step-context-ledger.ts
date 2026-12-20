/**
 * zx_20261219_2 S4（管子·度量衡 / 大野耐一·消除浪费）：**步级上下文来源账**——纯函数，零 IO。
 *
 * 病根（zx_20261219_2 §2.2）：真任务 `28d5ea65` 的 `injection_bill.step_attribution` 120 行里
 *   `history/tools/memory/knowledge` 全为 0、仅 `output` 非零且与 `promptTokens` 差一个量级——
 *   装配期七源账只在 run 开头算一次，run 内增长全被糊成 output，说不清「下一步该折哪一桶」。
 *
 * 本模块只做一件事：把**一步实际要发给模型的 messages**按来源分桶统计字符与估算 token
 *   （÷4 走 `token-estimate.ts` 唯一口径，不另写分度）：system 稳定前缀 / system 动态 / user /
 *   assistant 文本 / assistant 工具参数 / 工具结果（证据=read_file·read_document / shell / search /
 *   write / other）/ 其它；并给出 toolCalls、evidenceCalls、topTools（按字符降序前 5，确定性 tie-break）。
 *
 * 纪律：
 *   · 零依赖（仅引 `token-estimate.ts`）；不改 messages、不取时钟、不触网、不写库；
 *   · 不可解析的 part / 未知角色 ⇒ 归 `other`，**不抛**、不丢总字数；
 *   · `stablePrefixEnd` 缺省/越界 ⇒ 全部 system 记 `systemDynamic`（不猜哪段是稳定前缀）；
 *   · 同一份 messages 必得同值（无随机、无环境依赖）。
 */
import { estimateTokensFromChars } from './token-estimate.js';

export const STEP_CONTEXT_BUCKETS = [
  'systemPrefix',
  'systemDynamic',
  'user',
  'assistantText',
  'assistantToolArgs',
  'toolEvidence',
  'toolShell',
  'toolSearch',
  'toolWrite',
  'toolOther',
  'other',
] as const;
export type StepContextBucket = (typeof STEP_CONTEXT_BUCKETS)[number];

export type StepContextCounts = Record<StepContextBucket, number>;

export interface StepContextSummary {
  chars: StepContextCounts;
  tokens: StepContextCounts;
  totalChars: number;
  totalTokens: number;
  toolCalls: number;
  evidenceCalls: number;
  /** 按字符降序前 5（同字数按工具名码点序；只含有名的工具）。 */
  topTools: Array<{ tool: string; chars: number }>;
}

const EVIDENCE_TOOLS = new Set(['read_file', 'read_document']);
const SHELL_TOOLS = new Set(['bash', 'execute_command']);
const SEARCH_TOOLS = new Set(['search_content', 'file_retrieval', 'list_files', 'search_web', 'read_web', 'browser_read']);
const WRITE_TOOLS = new Set(['write_file', 'edit_file']);

function emptyCounts(): StepContextCounts {
  const o = {} as StepContextCounts;
  for (const b of STEP_CONTEXT_BUCKETS) o[b] = 0;
  return o;
}

function jsonLen(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'string') return v.length;
  try {
    const s = JSON.stringify(v);
    return typeof s === 'string' ? s.length : 0;
  } catch {
    return 0;
  }
}

function partText(p: Record<string, unknown>): string {
  if (p.type === 'tool-result') {
    const r = p.result ?? p.output;
    if (typeof r === 'string') return r;
    if (r === null || r === undefined) return '';
    try { const s = JSON.stringify(r); return typeof s === 'string' ? s : ''; } catch { return ''; }
  }
  if (typeof p.text === 'string') return p.text;
  return '';
}

function toolBucketOf(name: string): StepContextBucket {
  if (EVIDENCE_TOOLS.has(name)) return 'toolEvidence';
  if (SHELL_TOOLS.has(name)) return 'toolShell';
  if (SEARCH_TOOLS.has(name)) return 'toolSearch';
  if (WRITE_TOOLS.has(name)) return 'toolWrite';
  return 'toolOther';
}

export function summarizeStepMessages(
  messages: readonly unknown[] | null | undefined,
  opts: { stablePrefixEnd?: number } = {},
): StepContextSummary {
  const chars = emptyCounts();
  const tools = new Map<string, number>();
  let toolCalls = 0;
  let evidenceCalls = 0;
  const list = Array.isArray(messages) ? messages : [];
  const prefixEnd = typeof opts.stablePrefixEnd === 'number' && Number.isFinite(opts.stablePrefixEnd)
    ? Math.max(0, Math.min(list.length, Math.floor(opts.stablePrefixEnd)))
    : -1;
  const addTool = (name: string, n: number): void => {
    if (!name || n <= 0) return;
    tools.set(name, (tools.get(name) ?? 0) + n);
  };

  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object') { chars.other += 1; continue; }
    const m = raw as { role?: unknown; content?: unknown };
    const role = typeof m.role === 'string' ? m.role : '';
    const content = m.content;
    if (role === 'system') {
      const n = typeof content === 'string' ? content.length : jsonLen(content);
      if (prefixEnd >= 0 && i < prefixEnd) chars.systemPrefix += n; else chars.systemDynamic += n;
      continue;
    }
    if (role === 'user') {
      chars.user += typeof content === 'string' ? content.length : jsonLen(content);
      continue;
    }
    if (role === 'assistant') {
      if (typeof content === 'string') { chars.assistantText += content.length; continue; }
      if (!Array.isArray(content)) { chars.other += jsonLen(content); continue; }
      for (const rawPart of content) {
        if (!rawPart || typeof rawPart !== 'object') { chars.other += 1; continue; }
        const p = rawPart as Record<string, unknown>;
        if (p.type === 'tool-call') {
          const name = typeof p.toolName === 'string' ? p.toolName : (typeof p.name === 'string' ? p.name : '');
          const argsLen = jsonLen(p.args ?? p.input ?? {});
          chars.assistantToolArgs += argsLen;
          toolCalls++;
          if (EVIDENCE_TOOLS.has(name)) evidenceCalls++;
          addTool(name, argsLen);
        } else {
          chars.assistantText += partText(p).length;
        }
      }
      continue;
    }
    if (role === 'tool') {
      if (typeof content === 'string') {
        chars.toolOther += content.length;
        continue;
      }
      if (!Array.isArray(content)) { chars.toolOther += jsonLen(content); continue; }
      for (const rawPart of content) {
        if (!rawPart || typeof rawPart !== 'object') { chars.toolOther += 1; continue; }
        const p = rawPart as Record<string, unknown>;
        const name = typeof p.toolName === 'string' ? p.toolName : '';
        const n = partText(p).length;
        chars[toolBucketOf(name)] += n;
        addTool(name, n);
      }
      continue;
    }
    chars.other += typeof content === 'string' ? content.length : jsonLen(content);
  }

  const tokens = emptyCounts();
  let totalChars = 0;
  let totalTokens = 0;
  for (const b of STEP_CONTEXT_BUCKETS) {
    tokens[b] = estimateTokensFromChars(chars[b]);
    totalChars += chars[b];
    totalTokens += tokens[b];
  }
  const topTools = [...tools.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)))
    .slice(0, 5)
    .map(([tool, n]) => ({ tool, chars: n }));
  return { chars, tokens, totalChars, totalTokens, toolCalls, evidenceCalls, topTools };
}
