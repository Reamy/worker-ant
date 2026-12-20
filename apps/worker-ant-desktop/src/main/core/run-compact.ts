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
 *
 * zx_20261219_2 S5「按步龄折叠」：在旧口径（只折更早的非证据 tool 消息）之上**纯追加**两层：
 *   ① 证据按步龄：`read_file`/`read_document` 的**最近 evidenceKeep 条**（缺省 8）保持完整，更早的折成
 *      「路径/首行预览/原大小/句柄」一行摘要（原文先落 store，可 `retrieve_tool_output` 逐字回取）；
 *      同路径的旧重读优先折叠（dedupeFolded 计数）；`evidenceKeep<=0` 关闭本层（旧行为：证据永不折）；
 *   ② 旧写工具参数：`write_file`/`edit_file` 的 tool-call **最近 argKeep 个**（缺省 4）保持原参数，
 *      更早的 `args` 换成 `{__folded:true,tool,path,origChars,handle}` 桩（原 args JSON 落 store 同句柄）；
 *      `argKeep<=0` 关闭本层；`toolCallId` 不变。
 *   两层都只在折后显著更短时替换；`mode='shadow'` 只记账不改 messages；`off` 逐字旧行为；fail-open。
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
  /** zx_20261219_2 S5：最近多少条证据（read_file/read_document）保持完整（缺省 8；<=0 关闭证据按步龄折叠）。 */
  evidenceKeep?: number;
  /** zx_20261219_2 S5：最近多少个 write/edit tool-call 参数保持完整（缺省 4；<=0 关闭参数折叠）。 */
  argKeep?: number;
  /**
   * zx_20261219_3 S2：缓存保护（由 `evaluateCacheProtect` 判得）——true 时**跳过全部旧消息折叠**，
   * 原样返回浅拷贝（不改任何消息内容），`skippedReason='cache_protected'`。缺省 false = 旧行为逐字不变。
   */
  cacheProtect?: boolean;
}

/**
 * zx_20261219_2 S5：按步龄折叠的**唯一阈值**（单处真源；改这里即改全仓行为）。
 *   · `evidenceKeep`：最近多少条 read_file/read_document 结果保持完整；
 *   · `argKeep`：最近多少个 write_file/edit_file tool-call 参数保持完整；
 *   · `evidencePreviewChars`：折叠摘要保留的首行预览字符上限。
 */
export const RUN_COMPACT_AGING_LIMITS = {
  evidenceKeep: 8,
  argKeep: 4,
  evidencePreviewChars: 160,
} as const;

/** zx_20261219_2 S5：可折参数的写工具（其它工具参数一律不动）。 */
export const ARG_FOLDABLE_TOOL_NAMES: ReadonlySet<string> = new Set(['write_file', 'edit_file']);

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
  /** zx_20261219_2 S5：超步龄窗口被折的证据条数（read_file/read_document）。 */
  evidenceFolded: number;
  /** zx_20261219_2 S5：超步龄窗口被折的 write/edit 参数个数。 */
  argsFolded: number;
  /** zx_20261219_2 S5：其中因同路径旧重读被折的证据条数（含在 evidenceFolded 内）。 */
  dedupeFolded: number;
  /** zx_20261219_2 S5：参数折叠省下的字符数（原 args JSON 长度 − 桩 JSON 长度）。 */
  foldedArgsChars: number;
  /** zx_20261219_2 S5：因处于近期窗口而未被折的证据条数（如实计数，便于看窗口是否生效）。 */
  evidenceSkippedRecent: number;
  /** zx_20261219_3 S2：因缓存保护整轮跳过旧消息折叠的次数（0/1）。 */
  cacheProtectedSkips: number;
  skippedReason?: 'off' | 'no_old_tool_messages' | 'below_min_chars' | 'evidence_skipped' | 'store_unavailable' | 'all_skipped' | 'cache_protected';
}

/**
 * zx_20261215_1 B4（M-13）：**证据工具**名单（read_file / read_document）——与 `tool-result-fold` 同尺。
 * zx_20261219_2 S5 订正：**近期窗口内**（最近 `evidenceKeep` 条）证据不折（原 M-13 保护保留）；
 *   超出步龄窗口的更早证据才折成带路径/预览/句柄的摘要（先落 store，可逐字回取）；`evidenceKeep<=0` 关闭该层。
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

/** 从 tool-call args 取路径（字符串或对象；取不到 ⇒ 空串，不猜）。 */
function pathOfArgs(args: unknown): string {
  let a = args;
  if (typeof a === 'string') {
    try { a = JSON.parse(a); } catch { return ''; }
  }
  if (!a || typeof a !== 'object') return '';
  const o = a as Record<string, unknown>;
  for (const k of ['path', 'file_path', 'filePath', 'target']) {
    if (typeof o[k] === 'string' && (o[k] as string).trim()) return (o[k] as string).trim();
  }
  return '';
}

/** toolCallId → { toolName, path }（来自 assistant 的 tool-call parts；用于证据路径/参数折叠）。 */
function toolCallInfoMap(messages: readonly CoreMessage[]): Map<string, { toolName: string; path: string }> {
  const out = new Map<string, { toolName: string; path: string }>();
  for (const m of messages) {
    if ((m as { role?: string }).role !== 'assistant') continue;
    const c = (m as { content?: unknown }).content;
    if (!Array.isArray(c)) continue;
    for (const part of c as Array<Record<string, unknown>>) {
      if (!part || typeof part !== 'object' || part.type !== 'tool-call') continue;
      const id = typeof part.toolCallId === 'string' ? part.toolCallId : '';
      const toolName = typeof part.toolName === 'string' ? part.toolName : '';
      if (!id) continue;
      out.set(id, { toolName, path: pathOfArgs(part.args ?? part.input) });
    }
  }
  return out;
}

/** 取 tool 消息的 toolCallId（数组 content 的 tool-result part；取不到 ⇒ 空串）。 */
function toolCallIdOfMessage(m: CoreMessage): string {
  const c = (m as { content?: unknown }).content;
  if (!Array.isArray(c)) return '';
  for (const p of c as Array<Record<string, unknown>>) {
    if (p && typeof p === 'object' && p.type === 'tool-result' && typeof p.toolCallId === 'string') return p.toolCallId;
  }
  return '';
}

/** 证据折叠成一行摘要：工具名 + 路径（若有）+ 首行预览 + 原大小 + 句柄。 */
function foldEvidenceSummary(raw: string, info: {
  toolName: string | null; path: string; handleText: string; previewChars: number; dedupe: boolean;
}): string {
  const flat = raw.replace(/\s+/g, ' ').trim().slice(0, info.previewChars);
  const p = info.path ? ` · 文件 ${info.path}` : '';
  const tag = info.dedupe ? '旧证据已折叠（重复读取）' : '旧证据已折叠';
  const tool = info.toolName || 'read_file';
  return `[run-compact: ${tag}（${tool}${p}），原 ${raw.length} 字符；摘要：${flat}；${info.handleText}]`;
}

/**
 * 压缩 messages 里的旧 tool 正文（+ zx_20261219_2 S5 按步龄折叠证据与旧写工具参数），返回**新数组**（不修改入参）。
 * 非 tool 消息（system/user/assistant 文本）与最后 K 条 tool 消息原样保留；toolCallId 不变。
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
  const evidenceKeepOpt = opts.evidenceKeep === undefined ? RUN_COMPACT_AGING_LIMITS.evidenceKeep : Math.floor(Number(opts.evidenceKeep) || 0);
  const argKeepOpt = opts.argKeep === undefined ? RUN_COMPACT_AGING_LIMITS.argKeep : Math.floor(Number(opts.argKeep) || 0);
  const agingEnabled = evidenceKeepOpt > 0 || argKeepOpt > 0;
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
    evidenceFolded: 0,
    argsFolded: 0,
    dedupeFolded: 0,
    foldedArgsChars: 0,
    evidenceSkippedRecent: 0,
    cacheProtectedSkips: 0,
  };
  if (mode === 'off') {
    stats.skippedReason = 'off';
    return { messages: out, stats };
  }
  // zx_20261219_3 S2：缓存保护——跳过旧消息折叠（不改写历史前缀，保住 provider 前缀缓存）。
  if (opts.cacheProtect === true) {
    let toolCount = 0;
    for (const m of out) if ((m as { role?: string }).role === 'tool') toolCount++;
    stats.toolMessages = toolCount;
    stats.protectedToolMessages = Math.min(toolCount, keep);
    stats.cacheProtectedSkips = 1;
    stats.skippedReason = 'cache_protected';
    return { messages: out, stats };
  }

  const toolIndices: number[] = [];
  for (let i = 0; i < out.length; i++) if ((out[i] as { role?: string }).role === 'tool') toolIndices.push(i);
  stats.toolMessages = toolIndices.length;
  if (toolIndices.length <= keep) {
    if (!agingEnabled) {
      stats.skippedReason = 'no_old_tool_messages';
      return { messages: out, stats };
    }
  }
  if (toolIndices.length > keep) {
    stats.protectedToolMessages = keep;
  } else {
    stats.protectedToolMessages = toolIndices.length;
  }
  const oldIndices = toolIndices.length > keep ? toolIndices.slice(0, toolIndices.length - keep) : [];
  let seq = 0;
  let evidenceSkipped = 0;

  /** 落 store（on 才真存；shadow 直接认为可折）并返回展示形句柄；失败 ⇒ null。 */
  const prepareFold = (raw: string): { displayHandle: string; handleText: string } | null => {
    seq += 1;
    const handle = handleOf(seq);
    const displayHandle = `${handleLabel}${handle}`;
    const handleText = `原文句柄 ${displayHandle}（本 run 可取回）`;
    if (mode === 'shadow') return { displayHandle, handleText };
    if (!opts.store) { stats.skippedReason = 'store_unavailable'; return null; }
    let stored = false;
    try { stored = opts.store.put(displayHandle, raw); } catch { stored = false; }
    if (!stored) { stats.skippedReason = 'store_unavailable'; return null; }
    return { displayHandle, handleText };
  };

  // ── 层一（旧口径）：更早的非证据 tool 消息（证据由层三分级处理） ──
  for (const idx of oldIndices) {
    if (stats.compressed >= maxReplace) break;
    // zx_20261215_1 B4（M-13）：读文件/读文档是证据，走层三分级（近期不折、超窗才折）。
    if (isEvidenceToolName(toolNameOfMessage(out[idx]!))) { evidenceSkipped += 1; continue; }
    const raw = contentString(out[idx]!);
    if (raw === null || raw.length < minChars) continue;
    if (!writableContent(out[idx]!)) continue; // 结构不可安全回写 ⇒ 不折（计入"不可折"，不进 eligible）
    stats.eligible += 1;
    const handle = prepareFold(raw);
    if (!handle) continue;
    const folded = opts.aggressive ? foldOldSummary(raw, handle.handleText) : foldGeneric(raw, handle.handleText);
    // 连同句柄提示一起算，必须更短；否则原文照旧。
    if (folded.length + 64 >= raw.length) continue;
    stats.compressed += 1;
    stats.rawChars += raw.length;
    stats.foldedChars += folded.length;
    if (mode === 'shadow') continue;
    if (!opts.store) { stats.skippedReason = 'store_unavailable'; continue; }
    // 保留 role/toolCallId，只换正文（字符串 or 单 part tool-result 数组，结构安全）。
    applyFolded(out[idx]!, folded);
    stats.applied += 1;
    stats.storeEntries += 1;
  }

  // ── 层三（zx_20261219_2 S5）：证据按步龄折叠 ──
  if (evidenceKeepOpt > 0) {
    const callInfo = toolCallInfoMap(messages);
    const evidenceEntries = toolIndices
      .map((idx) => ({ idx, name: toolNameOfMessage(out[idx]!) }))
      .filter((x) => isEvidenceToolName(x.name));
    // 只统计老于 "最后 keep 条 tool" 之外的证据（最后 keep 条 tool 本条层不动，保持旧保护）。
    const protectedAt = toolIndices.length - keep;
    const evidenceProtectedSet = new Set<number>(toolIndices.slice(Math.max(0, protectedAt)));
    const recentEvidence = new Set(evidenceEntries.slice(-evidenceKeepOpt).map((e) => e.idx));
    stats.evidenceSkippedRecent = evidenceEntries.filter((e) => recentEvidence.has(e.idx)).length;
    // 每个路径「最新一条证据」下标（用于同路径旧重读判定）。
    const latestByPath = new Map<string, number>();
    for (const e of evidenceEntries) {
      const info = callInfo.get(toolCallIdOfMessage(out[e.idx]!));
      const p = info?.path ?? '';
      if (p) latestByPath.set(p, e.idx);
    }
    let evidenceFoldsThisCall = 0;
    for (const e of evidenceEntries) {
      if (evidenceFoldsThisCall >= maxReplace) break;
      if (recentEvidence.has(e.idx) || evidenceProtectedSet.has(e.idx)) continue;
      const raw = contentString(out[e.idx]!);
      if (raw === null || raw.length < Math.min(minChars, 400)) continue;
      if (!writableContent(out[e.idx]!)) continue;
      const info = callInfo.get(toolCallIdOfMessage(out[e.idx]!));
      const path = info?.path ?? '';
      const isDedupe = !!path && (latestByPath.get(path) ?? -1) > e.idx;
      const handle = prepareFold(raw);
      if (!handle) continue;
      const folded = foldEvidenceSummary(raw, {
        toolName: toolNameOfMessage(out[e.idx]!),
        path,
        handleText: handle.handleText,
        previewChars: RUN_COMPACT_AGING_LIMITS.evidencePreviewChars,
        dedupe: isDedupe,
      });
      if (folded.length + 64 >= raw.length) continue;
      stats.eligible += 1;
      stats.compressed += 1;
      stats.rawChars += raw.length;
      stats.foldedChars += folded.length;
      stats.evidenceFolded += 1;
      if (isDedupe) stats.dedupeFolded += 1;
      evidenceFoldsThisCall += 1;
      if (mode === 'shadow') continue;
      if (!opts.store) { stats.skippedReason = 'store_unavailable'; continue; }
      applyFolded(out[e.idx]!, folded);
      stats.applied += 1;
      stats.storeEntries += 1;
    }
  }

  // ── 层四（zx_20261219_2 S5）：旧 write/edit tool-call 参数折叠 ──
  if (argKeepOpt > 0) {
    type CallRef = { idx: number; part: number; toolName: string };
    const calls: CallRef[] = [];
    for (let i = 0; i < out.length; i++) {
      const m = out[i] as { role?: string; content?: unknown };
      if (m.role !== 'assistant' || !Array.isArray(m.content)) continue;
      const parts = m.content as Array<Record<string, unknown>>;
      for (let j = 0; j < parts.length; j++) {
        const p = parts[j];
        if (!p || typeof p !== 'object' || p.type !== 'tool-call') continue;
        const name = typeof p.toolName === 'string' ? p.toolName : '';
        if (ARG_FOLDABLE_TOOL_NAMES.has(name)) calls.push({ idx: i, part: j, toolName: name });
      }
    }
    const oldCalls = calls.slice(0, Math.max(0, calls.length - argKeepOpt));
    let argsFoldsThisCall = 0;
    for (const c of oldCalls) {
      if (argsFoldsThisCall >= maxReplace || stats.compressed >= maxReplace) break;
      const m = out[c.idx] as { content?: unknown };
      const parts = m.content as Array<Record<string, unknown>>;
      const part = parts[c.part];
      if (!part) continue;
      const origArgs = part.args ?? part.input ?? {};
      // 已折成桩的旧调用不再二次折叠（重入安全：同一 messages 再次 compact 不越折越小）。
      if (origArgs && typeof origArgs === 'object' && (origArgs as { __folded?: unknown }).__folded === true) continue;
      let origJson: string;
      try { origJson = JSON.stringify(origArgs); } catch { continue; }
      if (!origJson || origJson.length < 40) continue;
      const handle = prepareFold(origJson);
      if (!handle) continue;
      const stub = {
        __folded: true,
        tool: c.toolName,
        path: pathOfArgs(origArgs),
        origChars: origJson.length,
        handle: handle.displayHandle,
      };
      const stubJson = JSON.stringify(stub);
      if (stubJson.length + 64 >= origJson.length) continue;
      stats.eligible += 1;
      stats.compressed += 1;
      stats.rawChars += origJson.length;
      stats.foldedChars += stubJson.length;
      stats.argsFolded += 1;
      stats.foldedArgsChars += origJson.length - stubJson.length;
      argsFoldsThisCall += 1;
      if (mode === 'shadow') continue;
      if (!opts.store) { stats.skippedReason = 'store_unavailable'; continue; }
      // 不改原 content 数组（只换 out 里这条消息的新数组 + 新 part；toolCallId 保留）。
      const nextParts = [...parts];
      const nextPart: Record<string, unknown> = { ...part, args: stub };
      if ('input' in part) delete nextPart.input;
      nextParts[c.part] = nextPart;
      (out[c.idx] as { content?: unknown }).content = nextParts;
      stats.applied += 1;
      stats.storeEntries += 1;
    }
  }

  if (stats.skippedReason === 'store_unavailable') {
    /* 保留如实原因：有可折候选但 store 不可用（fail-open 已保住原文） */
  } else if (stats.eligible === 0) {
    stats.skippedReason = evidenceSkipped > 0 ? 'evidence_skipped' : (toolIndices.length <= keep && !agingEnabled ? 'no_old_tool_messages' : 'below_min_chars');
  } else if (stats.compressed === 0) stats.skippedReason = 'all_skipped';
  return { messages: out, stats };
}
