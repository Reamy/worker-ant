/**
 * zx_20261205_4 A1/A2「省」：**run 内历史压缩/滑动窗口**的纯函数。
 *
 * 病根（S1/S2）：`streamText({maxSteps})` 的 messages 由 SDK 持有，逐步只增不减；
 *   每一步都把全历史（含旧工具结果）重发给模型 ⇒ 累计 token 接近二次增长。
 *   S1 46 步 3.06M、S2 24 步 1.22M，而 max_steps 是 75/88。
 *
 * 本模块只做纯替换，不碰 SDK：
 *   · 保护全部 system 消息、最后 K 条 tool 消息、所有非 tool 消息；
 *   · 只压缩**更早**的 tool 消息正文（同 role/toolCallId，**不删消息**，配对不破）；
 *   · `shadow` 只记账，消息逐字不变；`on` 先落盘原文拿句柄，再替换；
 *   · fail-open：认不出/压完不更小/落盘失败/替换后更长 ⇒ 原文不动。
 */
import type { CoreMessage } from 'ai';

export type RunCompactMode = 'off' | 'shadow' | 'on';

export interface RunCompactStore {
  put(handle: string, raw: string): boolean;
}

export interface RunCompactOptions {
  mode: RunCompactMode;
  /** 保留最近多少条 tool 消息不压（默认 4）。 */
  keepToolMessages?: number;
  /** 低于此字符数的 tool 正文不压（默认 1200）。 */
  minChars?: number;
  /**
   * zx_20261211_2 ②「温和窗口」：为 true 时，**保留最近 `keepToolMessages` 条完整**，更早的旧 tool 消息
   * 折成「一行摘要 + `ctx:<句柄>`」的短引用（原文可 `retrieve_tool_output` 回取），而非头尾截断。
   * 缺省 false = 旧的头尾折叠（对中等消息几乎不缩，见 baseline）。仍走 fail-open（折后不更小 ⇒ 原文）。
   */
  aggressive?: boolean;
  /** 单轮最多替换多少条（默认 8）。 */
  maxReplace?: number;
  /** `on` 时的原文仓；缺省 = 不替换（fail-open，只记账）。 */
  store?: RunCompactStore;
  /** 句柄生成器；生产传入与 retrieve_tool_output 同仓的 handle。 */
  handle?: (seq: number) => string;
  /** 句柄提示前缀（默认 `h-`，与 retrieve_tool_output 文案同族）。 */
  handleLabel?: string;
}

export interface RunCompactStats {
  mode: RunCompactMode;
  messages: number;
  toolMessages: number;
  protectedToolMessages: number;
  eligible: number;
  compressed: number;
  applied: number;
  rawChars: number;
  foldedChars: number;
  storeEntries: number;
  skippedReason?: 'off' | 'no_old_tool_messages' | 'below_min_chars' | 'evidence_skipped' | 'store_unavailable' | 'all_skipped';
}

/**
 * zx_20261215_1 B4（M-13）：**证据不折**白名单——与 `tool-result-fold.ts` 的 `FOLDABLE_TOOL_NAMES`
 * 同尺：`read_file`/`read_document` 的返回是精确证据，不得折成一行摘要（折了只能靠 retrieve 回取，
 * 模型往往在取回失败/多费一步后反复重读同一文件）。其它工具维持旧口径（仍按 minChars/keep 折叠）。
 */
export const NON_FOLDABLE_TOOL_NAMES: ReadonlySet<string> = new Set(['read_file', 'read_document']);

/** 该 toolName 是否属于「证据不折」工具（非字符串/缺省 ⇒ false，不猜）。 */
export function isEvidenceToolName(name: string | null | undefined): boolean {
  return typeof name === 'string' && NON_FOLDABLE_TOOL_NAMES.has(name);
}

/**
 * 取 tool 消息的 toolName（纯函数，便于单测）。
 *   · 数组 content（AI SDK `CoreToolMessage` 生产形状）⇒ 取 `tool-result` part 的 `toolName`；
 *   · 字符串 content（旧形/夹具形）拿不到 toolName ⇒ 返回 `null`。
 *     ⚠ 不从正文猜工具名（猜错会把普通输出误当读文件漏折，或把读文件误折）——字符串形态维持旧行为。
 */
export function toolNameOfMessage(m: CoreMessage): string | null {
  const c = (m as { content?: unknown }).content;
  if (!Array.isArray(c)) return null;
  for (const p of c as Array<Record<string, unknown>>) {
    if (!p || typeof p !== 'object') continue;
    if (p.type === 'tool-result' && typeof p.toolName === 'string' && p.toolName) return p.toolName;
  }
  return null;
}

/** 头 + 省略标注 + 尾；单条超长单行时按字符切。 */
function foldGeneric(raw: string, handleText: string, headLines = 10, tailLines = 10): string {
  const lines = raw.split('\n');
  const marker = `[run-compact: 原文 ${raw.length} 字符 / ${lines.length} 行；`;
  if (lines.length > headLines + tailLines + 4) {
    const omitted = lines.length - headLines - tailLines;
    const head = lines.slice(0, headLines).join('\n');
    const tail = lines.slice(-tailLines).join('\n');
    return `${marker}省略 ${omitted} 行；${handleText}]\n${head}\n…[省略 ${omitted} 行]…\n${tail}`;
  }
  const headChars = 800;
  const tailChars = 800;
  if (raw.length > headChars + tailChars + 200) {
    const omitted = raw.length - headChars - tailChars;
    return `${marker}省略 ${omitted} 字符；${handleText}]\n${raw.slice(0, headChars)}\n…[省略 ${omitted} 字符]…\n${raw.slice(-tailChars)}`;
  }
  return raw;
}

/**
 * zx_20261211_2 ②「温和窗口」：旧 tool 消息折成「一行摘要 + 句柄引用」。
 * 保留首行前 120 字作摘要（给模型一个"这是什么"的钩子），正文靠 `handleText` 回取。
 * 仍不猜：折后若不比原文小，调用方的 fail-open 会丢弃、保留原文。
 */
function foldOldSummary(raw: string, handleText: string): string {
  const firstLine = raw.split('\n', 1)[0].slice(0, 120);
  return `[run-compact: 旧工具结果已折叠，原 ${raw.length} 字符；摘要：${firstLine}；原文见 ${handleText}]`;
}

function contentString(m: CoreMessage): string | null {
  const c = (m as { content?: unknown }).content;
  if (typeof c === 'string') return c;
  // zx_20261211_2 ②：生产 tool 消息是 AI SDK `CoreToolMessage`，content 为 `ToolResultPart[]`（数组）。
  //   旧实现只认字符串 ⇒ 生产里所有 tool 消息被判 null、eligible 恒 0（折叠成死代码，旧 minChars 掩盖）。
  //   这里把数组拼成一个可比对/可折叠的字符串：tool-result 取 result（串或 JSON）、text 取 text。
  if (Array.isArray(c)) {
    const parts: string[] = [];
    for (const p of c as Array<Record<string, unknown>>) {
      if (!p || typeof p !== 'object') continue;
      if (p.type === 'tool-result') { const r = p.result; parts.push(typeof r === 'string' ? r : r == null ? '' : JSON.stringify(r)); }
      else if (p.type === 'text' && typeof p.text === 'string') parts.push(p.text);
    }
    return parts.length ? parts.join('\n') : null;
  }
  return null;
}

/**
 * zx_20261211_2 ②：该 tool 消息正文能否被**安全回写**（折叠后不破坏 SDK 的 CoreToolMessage 结构）。
 *   · 字符串 content ⇒ 可（整串替换）；
 *   · 数组且**恰一个 `tool-result` part** ⇒ 可（只改该 part 的 `result`，保留 toolCallId/toolName）；
 *   · 其它（多 part / 异形）⇒ 不可（fail-open，不折以免破坏 toolCallId 配对）。
 */
function writableContent(m: CoreMessage): boolean {
  const c = (m as { content?: unknown }).content;
  if (typeof c === 'string') return true;
  return Array.isArray(c) && c.length === 1 && (c[0] as Record<string, unknown> | undefined)?.type === 'tool-result';
}

/** 把折叠后的正文写回（结构安全；调用前须经 `writableContent` 判过）。 */
function applyFolded(m: CoreMessage, folded: string): boolean {
  const mm = m as { content?: unknown };
  const c = mm.content;
  if (typeof c === 'string') { mm.content = folded; return true; }
  if (Array.isArray(c) && c.length === 1 && (c[0] as Record<string, unknown>)?.type === 'tool-result') {
    mm.content = [{ ...(c[0] as Record<string, unknown>), result: folded }];
    return true;
  }
  return false;
}

/**
 * 压缩 messages 里的旧 tool 正文，返回**新数组**（不修改入参）。
 * 非 tool 消息与最后 K 条 tool 消息原样保留；toolCallId 不变。
 */
export function compactRunHistory(
  messages: readonly CoreMessage[],
  opts: RunCompactOptions,
): { messages: CoreMessage[]; stats: RunCompactStats } {
  const out = messages.map((m) => ({ ...m })) as CoreMessage[];
  const mode = opts.mode;
  const keep = Math.max(0, Math.floor(Number(opts.keepToolMessages ?? 4) || 0));
  const minChars = Math.max(0, Math.floor(Number(opts.minChars ?? 1200) || 0));
  const maxReplace = Math.max(1, Math.floor(Number(opts.maxReplace ?? 8) || 1));
  // 句柄口径（zx_20261215 热修 M-12）：`handle` 是**核心 id**（不自带前缀），展示形 = `handleLabel + handle`；
  //   store 键必须与**展示形**一致（模型按折叠文案里看到的句柄去 retrieve_tool_output 回取，
  //   旧实现 put(handle) 而文案写 handleLabel+handle ⇒ 双前缀必 miss）。
  const handleOf = opts.handle ?? ((seq: number) => `run-${seq}`);
  const handleLabel = opts.handleLabel ?? 'h-';
  const stats: RunCompactStats = {
    mode,
    messages: out.length,
    toolMessages: 0,
    protectedToolMessages: 0,
    eligible: 0,
    compressed: 0,
    applied: 0,
    rawChars: 0,
    foldedChars: 0,
    storeEntries: 0,
  };
  if (mode === 'off') {
    stats.skippedReason = 'off';
    return { messages: out, stats };
  }

  const toolIndices: number[] = [];
  for (let i = 0; i < out.length; i++) if ((out[i] as { role?: string }).role === 'tool') toolIndices.push(i);
  stats.toolMessages = toolIndices.length;
  if (toolIndices.length <= keep) {
    stats.skippedReason = 'no_old_tool_messages';
    return { messages: out, stats };
  }
  stats.protectedToolMessages = keep;
  const oldIndices = toolIndices.slice(0, toolIndices.length - keep);
  let seq = 0;
  let evidenceSkipped = 0;
  for (const idx of oldIndices) {
    if (stats.compressed >= maxReplace) break;
    // zx_20261215_1 B4（M-13）：读文件/读文档是证据，不折叠（不占 eligible、不占句柄序号）。
    if (isEvidenceToolName(toolNameOfMessage(out[idx]!))) { evidenceSkipped += 1; continue; }
    const raw = contentString(out[idx]!);
    if (raw === null || raw.length < minChars) continue;
    if (!writableContent(out[idx]!)) continue; // 结构不可安全回写 ⇒ 不折（计入"不可折"，不进 eligible）
    stats.eligible += 1;
    seq += 1;
    const handle = handleOf(seq);
    const displayHandle = `${handleLabel}${handle}`;
    const handleText = `原文句柄 ${displayHandle}（本 run 可取回）`;
    const folded = opts.aggressive ? foldOldSummary(raw, handleText) : foldGeneric(raw, handleText);
    // 连同句柄提示一起算，必须更短；否则原文照旧。
    if (folded.length + 64 >= raw.length) continue;
    stats.compressed += 1;
    stats.rawChars += raw.length;
    stats.foldedChars += folded.length;
    if (mode === 'shadow') continue;
    if (!opts.store) {
      stats.skippedReason = 'store_unavailable';
      continue;
    }
    let stored = false;
    // 键 = 文案里给模型看的展示形（不是裸 handle）——retrieve_tool_output 按它取。
    try { stored = opts.store.put(displayHandle, raw); } catch { stored = false; }
    if (!stored) {
      stats.skippedReason = 'store_unavailable';
      continue;
    }
    // 保留 role/toolCallId，只换正文（字符串 or 单 part tool-result 数组，结构安全）。
    applyFolded(out[idx]!, folded);
    stats.applied += 1;
    stats.storeEntries += 1;
  }
  if (stats.eligible === 0) stats.skippedReason = evidenceSkipped > 0 ? 'evidence_skipped' : 'below_min_chars';
  else if (stats.compressed === 0) stats.skippedReason = 'all_skipped';
  return { messages: out, stats };
}
