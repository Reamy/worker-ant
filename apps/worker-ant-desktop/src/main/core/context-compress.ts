/**
 * zx_20261204_8 S5「确定性压缩层（三类 + fail-open）」——**纯函数，零 IO，永不抛**。
 *
 * 方案出处：`plans/improve/zx_20261204_8.md` §1.2（B1 新增模块 / 2.2 三类压缩规则 / 三条硬不变量 /
 *   2.6 判据与反例）；§三 S5 行（改动面 = 本文件，回退 = 删本文件即无影响）。
 *
 * 为什么要有这一层（病根）：`context-compaction.ts` 只有三种手段——LLM 摘要、规则回退摘要、尾部截断，
 *   三者对**结构完全确定的噪声**（测试输出、diff、日志）都用"模型去理解"或"整段丢弃"来处理：
 *   前者慢且不可预期，后者会丢证据。本模块只做**不需要模型**的那部分：
 *   认得出的结构 ⇒ 按规则折叠（中段折叠、同模板聚合），认不出的 ⇒ **一个字都不动**。
 *
 * 四条硬纪律（改本文件前先读）：
 *   ① **fail-open**：认不出类型 / 压完不比原文小 / 没有真的折叠 / 任何异常 ⇒ 调用方拿到的
 *      `compressed === false`，且 `text` 与原文字节相等，**输出里不得出现任何"省了多少"字样**。
 *      压缩不得成为新的丢内容来源，也不得阻断主流程（本模块 `try/catch` 兜住一切，永不抛）。
 *   ② **不静默丢失**：被折叠掉的行一律原样放进 `dropped`，调用方（S6）**必须先落盘再替换**；
 *      单测口径：`dropped` 的每一行都能在原文里找到（`dropped ⊆ 原文`）。
 *   ③ **不承诺百分比**：本模块只报 `folded`（折叠了多少行）与 `savedChars`（仅用于与原文比较，
 *      **不是账单**，不得对外标成真值；省账一律 inferred 估算），与 caveman 自报的降幅数字明确脱钩。
 *   ④ **一处真源**：可识别类型的名单、阈值、注释文案格式都只在这里；rr 直接 import 真实现，不猜文本。
 *
 * 接入点（S5 不接线，S6/B3 才接）：方案 §三 S5 的回退口径是「删新文件（未被引用即无影响）」，
 *   故本步**零调用点**。S6 在 `context-compaction.ts` 的 `truncateHistoryTail` 处接：
 *
 *   ```ts
 *   const r = safeCompress(foldedText, { kind: undefined }); // 自动识别
 *   if (r.compressed) {
 *     await payloads.store(r.dropped);   // ① 先落盘（S6 的 context-payloads）
 *     return { ...base, text: r.text, handle: ... };  // ② 再替换
 *   }
 *   return base;                        // ③ fail-open：逐字节原样，继续跑
 *   ```
 */

// ── 类型 ────────────────────────────────────────────────────────────────

/** 本轮固定三类（裁定 Q4）：现场最高频、结构最确定、可确定性单测。其余类型留作下一轮候选。 */
export const COMPRESS_KINDS = ['terminal', 'diff', 'log'] as const;
export type CompressKind = (typeof COMPRESS_KINDS)[number];

/** 单次压缩的结果（`compress` 的返回体，对应方案 §1.2 的接口契约）。 */
export interface CompressResult {
  /** 压缩后文本（首行带 `[folded: …]` 注解）。 */
  text: string;
  /** 折叠掉了多少**行**（不是字节、不是 token）。 */
  folded: number;
  /** `原文字符数 - 输出字符数`，**只用于与原文比较**，不对外当账单。 */
  savedChars: number;
  /** 折叠了什么——必须可读的中文短语，逐条列（如 `重复 12 行` / `堆栈 84 行`）。 */
  annotations: string[];
  /**
   * 被折叠掉的**原文行**（换行连接）。S6 必须先把它落盘、拿到 handle，才允许用 `text` 替换原文；
   * 否则就是「既未落盘又未进上下文」的静默丢失（方案 §1.2 不变量②）。
   */
  dropped: string;
}

/** `safeCompress` 的可选项。 */
export interface SafeCompressOptions {
  /** 强制指定类型；缺省按 `detectKind()` 自动识别。传 `null` 等价于「不指定」。 */
  kind?: CompressKind | null;
  /** 低于此字符数直接不压（缺省取 `COMPRESS_LIMITS.minChars`）。 */
  minChars?: number;
}

/** fail-open 包装的返回体：`compressed === false` 时调用方**必须**继续用自己手里的原文。 */
export interface SafeCompressResult extends CompressResult {
  /** 实际使用的类型（未压缩时为识别到的类型或 `null`）。 */
  kind: CompressKind | null;
  /** 是否真的压缩了；`false` ⇒ 丢弃本结果的 `text`、继续用原文（不阻断主流程）。 */
  compressed: boolean;
  /** 为什么没压（fail-open 时**必有**，供日志/观测，不进模型上下文）。 */
  reason?: string;
  originalChars: number;
  outputChars: number;
}

// ── 阈值（唯一真源） ───────────────────────────────────────────────────

/**
 * 所有数值阈值集中于此——单测与生产共用一份，杜绝「测试里写的 3 和线上写的 4」。
 * 调这里即调全仓行为。
 */
export const COMPRESS_LIMITS = {
  /** 低于此字符数不压：短文本折了反而增加噪声（与 `tool-result-fold` 的 minChars 同思路）。 */
  minChars: 1_200,
  /** 终端：连续相同行达到此条数才折叠为 `… ×N`（2 条不折，太常见）。 */
  terminalDedupMinRun: 3,
  /** 终端：堆栈块折叠后保留的头/尾帧数（首 5 / 末 5，方案 2.2 原文）。 */
  stackHeadFrames: 5,
  stackTailFrames: 5,
  /** 终端：堆栈块至少这么多帧才折中段（少于则不折）。 */
  stackMinFrames: 10,
  /** diff：每个 hunk 折叠后保留的上下文行数（方案 2.2「保留 3 行上下文」）。 */
  diffContextLines: 3,
  /** diff：每段连续 hunk 超过 head+tail 时，只展开前 3 个与后 3 个。 */
  diffKeepHunksHead: 3,
  diffKeepHunksTail: 3,
  /** diff：每个 hunk 中段额外保留的「关键行（含函数签名）」上限。 */
  diffMaxSignatureLines: 4,
  /** 日志：判定为日志文件所需的最少「带时间戳 + 级别」行数。 */
  logMinLines: 5,
  /** 日志：上述行数占全文行数的最小占比（低于则不算日志，交给终端/diff 或原样）。 */
  logMinRatio: 0.6,
  /** 日志：单个 error 模板组最多完整保留多少条记录（超过则只留首末 + 计数）。 */
  logMaxErrorRecords: 20,
} as const;

// ── ANSI 转义（终端压缩的第 0 步：颜色码不是内容） ──────────────────────

/**
 * 一条正则覆盖三类转义：OSC（`\u001B]…BEL/ST`）、两字符转义（`\u001B=` 等）、CSI（`\u001B[…m`）。
 * 只删转义、不动可见字符——所以「逐字节原样」的反面仍可核：删了多少处由 `countAnsi` 如实计数。
 */
const ANSI_ANY_RE = /\u001B(?:\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

/** 去掉 ANSI 转义序列（导出供 rr 与 S6 复用，避免各写一份正则）。 */
export function stripAnsi(text: string): string {
  // 全局正则走 `String#replace`，匹配完 lastIndex 会归零，可安全复用同一个字面量。
  return text.replace(ANSI_ANY_RE, '');
}

/** 数出有多少处 ANSI 转义（用于注解里如实交代「删了什么」）。 */
export function countAnsi(text: string): number {
  return (text.match(ANSI_ANY_RE) ?? []).length;
}

// ── 通用小工具 ─────────────────────────────────────────────────────────

/** 空结果（原样返回）——所有「没压」的出口都走这里，保证形状一致。 */
function noop(text: string): CompressResult {
  return { text, folded: 0, savedChars: 0, annotations: [], dropped: '' };
}

/** 把 `[folded: …]` 注解与正文拼成输出。注解**必须在首行**（方案 2.2「写进输出首行」）。 */
function withAnnotation(parts: string[], body: string[]): string {
  return `[folded: ${parts.join(' / ')}]\n${body.join('\n')}`;
}

// ── ① 终端 / 测试输出 ─────────────────────────────────────────────────

/**
 * 堆栈帧识别（只管两种最常见、结构最死的写法）：
 *   · V8/Node：`    at fn (/path/file.ts:12:5)`、`    at async x`、`    ... 3 lines matching cause stack trace ...`
 *   · Python：`  File "/path/x.py", line 12, in foo`
 * 故意不猜 Go/Rust/Java 的帧格式——认不出就不折，比折错便宜。
 */
const STACK_FRAME_RES: readonly RegExp[] = [
  /^\s+at\s+\S/,
  /^\s+File "[^"]+",\s+line\s+\d+/,
  /^\s+\.{3}\s+\d+\s+lines? matching/, // Node 的 cause 省略行，跟着帧块一起走
];

/** 是否堆栈帧行。 */
function isStackFrame(line: string): boolean {
  return STACK_FRAME_RES.some((re) => re.test(line));
}

/**
 * 终端 / 测试输出压缩（方案 2.2 第一行规则）：
 *   ① 去 ANSI 转义；
 *   ② 连续相同行折叠为 `<行> … ×N`；
 *   ③ 堆栈块中段折叠，保留首 5 帧与末 5 帧；
 *   ④ 其它行（失败用例名、断言原文、退出码、耗时、汇总行）**一律原样保留**——
 *      本压缩器只折「重复」与「帧堆」，从不按关键词删行，故不存在「把证据折掉」的路径。
 */
export function compressTerminal(text: string): CompressResult {
  const ansiRemoved = countAnsi(text);
  const stripped = stripAnsi(text);
  const sourceLines = stripped.split('\n');
  const droppedLines: string[] = [];

  // ② 先折堆栈块（在去重之前，避免把帧块的重复帧先合并掉导致块长度算错）。
  const noStack: string[] = [];
  let stackFolded = 0;
  let i = 0;
  while (i < sourceLines.length) {
    const line = sourceLines[i] ?? '';
    if (!isStackFrame(line)) {
      noStack.push(line);
      i += 1;
      continue;
    }
    let end = i;
    while (end < sourceLines.length && isStackFrame(sourceLines[end] ?? '')) end += 1;
    const block = sourceLines.slice(i, end);
    const head = COMPRESS_LIMITS.stackHeadFrames;
    const tail = COMPRESS_LIMITS.stackTailFrames;
    if (block.length >= COMPRESS_LIMITS.stackMinFrames) {
      const middle = block.slice(head, block.length - tail);
      droppedLines.push(...middle);
      stackFolded += middle.length;
      noStack.push(
        ...block.slice(0, head),
        `… （堆栈折叠 ${middle.length} 行）`,
        ...block.slice(block.length - tail),
      );
    } else {
      noStack.push(...block);
    }
    i = end;
  }

  // ③ 再把连续相同行折成 `<行> … ×N`（保留首行原文，计数写在同一行尾，读起来不丢信息）。
  const body: string[] = [];
  let dupFolded = 0;
  let k = 0;
  while (k < noStack.length) {
    const current = noStack[k] ?? '';
    let end = k + 1;
    while (end < noStack.length && (noStack[end] ?? '') === current) end += 1;
    const run = end - k;
    if (current.trim() !== '' && run >= COMPRESS_LIMITS.terminalDedupMinRun) {
      body.push(`${current} … ×${run}`);
      droppedLines.push(...noStack.slice(k + 1, end));
      dupFolded += run - 1;
    } else {
      body.push(...noStack.slice(k, end));
    }
    k = end;
  }

  const parts: string[] = [];
  if (dupFolded > 0) parts.push(`重复 ${dupFolded} 行`);
  if (stackFolded > 0) parts.push(`堆栈 ${stackFolded} 行`);
  if (ansiRemoved > 0) parts.push(`ANSI 转义 ${ansiRemoved} 处`);
  const folded = dupFolded + stackFolded;
  if (parts.length === 0) return noop(text); // 什么都没折 ⇒ 原样（fail-open 在 safeCompress 里再说一次）

  const outText = withAnnotation(parts, body);
  return {
    text: outText,
    folded,
    savedChars: text.length - outText.length,
    annotations: parts,
    dropped: droppedLines.join('\n'),
  };
}

// ── ② diff ─────────────────────────────────────────────────────────────

/** 文件级头部行：这些行**永不折叠**（文件名是取回原文的唯一线索）。 */
const DIFF_HEAD_RE =
  /^(?:diff --git |index |--- (?:a\/|\/dev\/null)|new file mode |deleted file mode |old mode |new mode |similarity index |rename (?:from|to) |Binary files )/;

/** hunk 头：`@@ -1,7 +1,9 @@ fn foo()`——必须保留（行号与上下文函数名都在里面）。 */
const DIFF_HUNK_RE = /^@@ /;

/**
 * hunk 体内的「关键行」：带函数/类型/成员的签名行（`+function a(` / `-  def b(` / `+export const c =` …）。
 * 这些行即使落在中段也要捞出来保留（方案 2.2 diff 行的「被删/增的关键行（含函数签名）」）。
 */
const DIFF_SIGNATURE_RE =
  /^[+-](?!\+\+|--).*(?:\b(?:function|def|class|func|method|interface|type|const|let|var|export|public|private|protected|static|async|await)\b|=>)/;

interface DiffHeadBlock {
  kind: 'head';
  lines: string[];
}

interface DiffHunkBlock {
  kind: 'hunk';
  header: string;
  body: string[];
}

/**
 * 把 diff 切成「文件头块 / hunk 块」序列。hunk 体只吃以 ` `、`+`、`-`、`\` 开头的行；
 * 一旦遇到文件级头部就结束当前 hunk（否则下一个文件的 `--- a/x` 会被当成删除行吞进上一个 hunk）。
 */
export function parseDiffBlocks(lines: readonly string[]): Array<DiffHeadBlock | DiffHunkBlock> {
  const blocks: Array<DiffHeadBlock | DiffHunkBlock> = [];
  let head: string[] = [];
  let current: DiffHunkBlock | null = null;

  const flushHead = (): void => {
    if (head.length > 0) {
      blocks.push({ kind: 'head', lines: head });
      head = [];
    }
  };

  for (const line of lines) {
    if (DIFF_HUNK_RE.test(line)) {
      flushHead();
      if (current) blocks.push(current);
      current = { kind: 'hunk', header: line, body: [] };
      continue;
    }
    if (DIFF_HEAD_RE.test(line)) {
      if (current) {
        blocks.push(current);
        current = null;
      }
      head.push(line);
      continue;
    }
    if (current && /^[ +\-\\]/.test(line)) {
      current.body.push(line);
      continue;
    }
    if (current) {
      blocks.push(current);
      current = null;
    }
    head.push(line);
  }
  flushHead();
  if (current) blocks.push(current);
  return blocks;
}

/**
 * 输出一个 hunk：头部 + 前 3 行 + 中段的签名行 + 折叠计数 + 后 3 行。
 * 被折掉的行按原文推进 `dropped`（每行都是原文行，故 `dropped ⊆ 原文` 可断言）。
 */
function emitDiffHunk(hunk: DiffHunkBlock, out: string[], dropped: string[]): void {
  out.push(hunk.header);
  const context = COMPRESS_LIMITS.diffContextLines;
  const body = hunk.body;
  /** hunk 本身很短时不折（前 3 + 后 3 + 签名 + 少量中段，折了不划算）。 */
  if (body.length <= context * 2 + COMPRESS_LIMITS.diffMaxSignatureLines + 4) {
    out.push(...body);
    return;
  }
  const headLines = body.slice(0, context);
  const tailLines = body.slice(body.length - context);
  const middle = body.slice(context, body.length - context);

  const signatures: string[] = [];
  const foldedMiddle: string[] = [];
  for (const line of middle) {
    if (signatures.length < COMPRESS_LIMITS.diffMaxSignatureLines && DIFF_SIGNATURE_RE.test(line)) {
      signatures.push(line);
    } else {
      foldedMiddle.push(line);
    }
  }
  const added = foldedMiddle.filter((l) => l.startsWith('+')).length;
  const removed = foldedMiddle.filter((l) => l.startsWith('-')).length;
  dropped.push(...foldedMiddle);
  out.push(...headLines, ...signatures);
  out.push(`… （折叠 ${foldedMiddle.length} 行：+${added} / -${removed}）`);
  out.push(...tailLines);
}

/**
 * diff 压缩（方案 2.2 第二行规则）：
 *   · 每个 hunk 保留 3 行上下文（首 3 + 末 3），中段折为计数；
 *   · 同文件 hunk 数 > 6 时只展开前 3 + 后 3，中段 hunk 折为「N 个 hunk 未展开」；
 *   · 被删/增的签名行尽量捞出保留；
 *   · 文件名、hunk 头、`\ No newline at end of file` 一律不动。
 */
export function compressDiff(text: string): CompressResult {
  const blocks = parseDiffBlocks(text.split('\n'));
  const out: string[] = [];
  const droppedLines: string[] = [];
  let foldedHunks = 0;

  let i = 0;
  while (i < blocks.length) {
    const block = blocks[i];
    if (!block) break;
    if (block.kind === 'head') {
      out.push(...block.lines);
      i += 1;
      continue;
    }
    // 收集**连续**的 hunk 段：同一文件的 hunk 之间不会隔文件头，故连续即同文件。
    let end = i;
    while (end < blocks.length && blocks[end]?.kind === 'hunk') end += 1;
    const hunks = blocks.slice(i, end) as DiffHunkBlock[];
    const headKeep = COMPRESS_LIMITS.diffKeepHunksHead;
    const tailKeep = COMPRESS_LIMITS.diffKeepHunksTail;

    if (hunks.length > headKeep + tailKeep) {
      for (const hunk of hunks.slice(0, headKeep)) emitDiffHunk(hunk, out, droppedLines);
      const middleHunks = hunks.slice(headKeep, hunks.length - tailKeep);
      let middleLines = 0;
      for (const hunk of middleHunks) {
        droppedLines.push(hunk.header, ...hunk.body);
        middleLines += hunk.header.length > 0 ? 1 + hunk.body.length : hunk.body.length;
      }
      foldedHunks += middleHunks.length;
      out.push(`… （${middleHunks.length} 个 hunk 未展开，原始 ${middleLines} 行）`);
      for (const hunk of hunks.slice(hunks.length - tailKeep)) emitDiffHunk(hunk, out, droppedLines);
    } else {
      for (const hunk of hunks) emitDiffHunk(hunk, out, droppedLines);
    }
    i = end;
  }

  const folded = droppedLines.length;
  if (folded === 0) return noop(text);

  const parts: string[] = [];
  if (foldedHunks > 0) parts.push(`${foldedHunks} 个 hunk 未展开`);
  parts.push(`折叠 ${folded} 行`);
  const outText = withAnnotation(parts, out);
  return {
    text: outText,
    folded,
    savedChars: text.length - outText.length,
    annotations: parts,
    dropped: droppedLines.join('\n'),
  };
}

// ── ③ 日志 ─────────────────────────────────────────────────────────────

/** 行首时间戳：ISO 日期时间（可带毫秒/时区）或裸 `HH:MM:SS`。 */
const LOG_TS_RE =
  /^\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?|\d{2}:\d{2}:\d{2}(?:[.,]\d{1,6})?)\]?/;

/** 级别词（`WARNING` 归一为 `WARN`）。 */
const LOG_LEVEL_RE = /\b(FATAL|ERROR|WARN|WARNING|INFO|DEBUG|TRACE)\b/;

/** 级别展示顺序（固定，避免同一份日志每次跑输出顺序变）。 */
const LOG_LEVEL_ORDER = ['FATAL', 'ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'] as const;

interface LogRecord {
  ts: string;
  level: string;
  msg: string;
  /** 该记录的原文行（含续行，如堆栈）。 */
  lines: string[];
}

/** 级别归一：`WARNING` → `WARN`；其它原样大写。 */
function normalizeLevel(raw: string): string {
  const upper = raw.toUpperCase();
  return upper === 'WARNING' ? 'WARN' : upper;
}

/**
 * 解析一行日志：行首时间戳 + 首 120 字符内出现级别词 ⇒ 是一条日志记录；否则返回 `null`（视为续行）。
 * 只认「行首时间戳」，是因为没有时间戳的 `ERROR xxx` 更像代码/文本，硬当日志会误折。
 */
export function parseLogLine(line: string): LogRecord | null {
  const tsMatch = line.match(LOG_TS_RE);
  if (!tsMatch) return null;
  const rest = line.slice(tsMatch[0].length);
  const levelMatch = rest.slice(0, 120).match(LOG_LEVEL_RE);
  if (!levelMatch) return null;
  const level = normalizeLevel(levelMatch[1] ?? 'INFO');
  const msg = rest
    .slice((levelMatch.index ?? 0) + levelMatch[0].length)
    .replace(/^[\s:|\-–—]+/, '')
    .trim();
  return { ts: tsMatch[1] ?? '', level, msg, lines: [line] };
}

/**
 * 消息模板：把易变部分（UUID / 十六进制 / 数字 / 引号内的值）替换为占位符后剩下的骨架。
 * 同模板 ⇒ 同一类事件，可聚合计数（方案 2.2「按级别 + 消息模板聚合计数」）。
 */
export function templateOf(message: string): string {
  return message
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/0x[0-9a-f]+/gi, '<hex>')
    // ⚠ 这里**不能**加 `\b`：`12ms` 的 `2` 与 `m` 都是字词字符，之间没有边界，
    //   加了 `\b` 会导致 `request handled in 12ms` 与 `... 987ms` 被当成两个模板、永远聚合不起来。
    .replace(/\d+(?:\.\d+)?/g, '<n>')
    .replace(/"[^"]*"/g, '"<s>"')
    .replace(/'[^']*'/g, "'<s>'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 日志压缩（方案 2.2 第三行规则）：
 *   · 首行注解给出**时间范围**与**各级别计数**；
 *   · 同级别同模板的记录：只留第一条与最后一条，中间折为 `… （同模板 ×N）`；
 *   · `ERROR/FATAL` 组（唯一错误消息）**全文保留**，至多 `logMaxErrorRecords` 条（超出才折）；
 *   · 解析不出的行原样保留（续行并入上一条记录，保持堆栈完整）。
 */
export function compressLog(text: string): CompressResult {
  const sourceLines = text.split('\n');

  // ① 切成单元：每条日志记录（含续行）或一行无法解析的原文。
  type Unit = { kind: 'rec'; rec: LogRecord; key: string } | { kind: 'raw'; line: string };
  const units: Unit[] = [];
  for (const line of sourceLines) {
    const rec = parseLogLine(line);
    if (rec) {
      units.push({ kind: 'rec', rec, key: `${rec.level}\u0000${templateOf(rec.msg)}` });
      continue;
    }
    const lastUnit = units[units.length - 1];
    // 非空且紧随一条记录 ⇒ 视为续行（堆栈/多行消息），并入该记录，绝不丢。
    if (lastUnit && lastUnit.kind === 'rec' && line.trim() !== '') {
      lastUnit.rec.lines.push(line);
      continue;
    }
    units.push({ kind: 'raw', line });
  }

  // ② 按「级别 + 模板」分组统计（首末位置用于留首末条）。
  interface GroupStat {
    count: number;
    first: number;
    last: number;
  }
  const stats = new Map<string, GroupStat>();
  const levelCounts = new Map<string, number>();
  units.forEach((unit, index) => {
    if (unit.kind !== 'rec') return;
    levelCounts.set(unit.rec.level, (levelCounts.get(unit.rec.level) ?? 0) + 1);
    const stat = stats.get(unit.key);
    if (stat) {
      stat.count += 1;
      stat.last = index;
    } else {
      stats.set(unit.key, { count: 1, first: index, last: index });
    }
  });

  if (stats.size === 0) return noop(text);

  // ③ 输出：首条与末条必留（时间窗口首尾），中段按模板聚合折叠。
  const out: string[] = [];
  const dropped: string[] = [];
  const seen = new Map<string, number>();
  for (const unit of units) {
    if (unit.kind === 'raw') {
      out.push(unit.line);
      continue;
    }
    const stat = stats.get(unit.key);
    if (!stat) {
      out.push(...unit.rec.lines);
      continue;
    }
    const ordinal = (seen.get(unit.key) ?? 0) + 1;
    seen.set(unit.key, ordinal);
    if (stat.count === 1) {
      out.push(...unit.rec.lines);
      continue;
    }
    const isError = unit.rec.level === 'ERROR' || unit.rec.level === 'FATAL';
    // 唯一错误消息全文保留（阈值内），因为排障时读的就是它。
    if (isError && stat.count <= COMPRESS_LIMITS.logMaxErrorRecords) {
      out.push(...unit.rec.lines);
      continue;
    }
    if (ordinal === 1) {
      out.push(...unit.rec.lines);
      out.push(`… （同模板 ×${stat.count}）`);
      continue;
    }
    if (ordinal === stat.count) {
      out.push(...unit.rec.lines);
      continue;
    }
    dropped.push(...unit.rec.lines);
  }

  const folded = dropped.length;
  if (folded === 0) return noop(text);

  const firstTs = (units.find((u) => u.kind === 'rec') as { rec: LogRecord } | undefined)?.rec.ts ?? '';
  const lastRec = [...units].reverse().find((u) => u.kind === 'rec') as { rec: LogRecord } | undefined;
  const lastTs = lastRec?.rec.ts ?? '';
  const levelText = LOG_LEVEL_ORDER.filter((level) => levelCounts.has(level))
    .map((level) => `${level} ×${levelCounts.get(level) ?? 0}`)
    .join(', ');

  const annotations: string[] = [`时间范围 ${firstTs} → ${lastTs}`];
  if (levelText) annotations.push(levelText);
  annotations.push(`同模板去重 ${folded} 行`);

  const header = `[log ${firstTs} → ${lastTs}] [folded: ${levelText || '无级别'}${
    folded > 0 ? `, 同模板去重 ${folded} 行` : ''
  }]`;
  const outText = `${header}\n${out.join('\n')}`;
  return {
    text: outText,
    folded,
    savedChars: text.length - outText.length,
    annotations,
    dropped: dropped.join('\n'),
  };
}

// ── 类型识别 ───────────────────────────────────────────────────────────

/** diff 面貌：至少 1 个 hunk 头 **且** 有文件级标记（避免把普通文本里的 `@@` 当 diff）。 */
function looksLikeDiff(lines: readonly string[]): boolean {
  let hunks = 0;
  let fileMarks = 0;
  let gitDiff = 0;
  for (const line of lines) {
    if (DIFF_HUNK_RE.test(line)) hunks += 1;
    else if (/^(?:\+\+\+ |--- )/.test(line)) fileMarks += 1;
    else if (line.startsWith('diff --git ')) gitDiff += 1;
  }
  return hunks >= 1 && (fileMarks >= 1 || gitDiff >= 1);
}

/** 日志面貌：带时间戳+级别的行数与占比都过阈值。 */
function looksLikeLog(lines: readonly string[]): boolean {
  if (lines.length < COMPRESS_LIMITS.logMinLines) return false;
  let records = 0;
  for (const line of lines) if (parseLogLine(line)) records += 1;
  return records >= COMPRESS_LIMITS.logMinLines && records / lines.length >= COMPRESS_LIMITS.logMinRatio;
}

/** 终端/测试输出面貌：出现勾叉、PASS/FAIL、`Ran N tests`、`error:`、Traceback、退出码、`at x:1:2` 等。 */
const TERMINAL_SIGNAL_RE =
  /[✓✔✗✕]|(?:\bPASS\b|\bFAIL\b|\bFAILED\b)|Ran \d+ tests?|\berror:|\bTraceback\b|\bexit(?:ed)?(?: with)? code\b|^\s*at\s+\S+.*:\d+:\d+/m;

/** 终端面貌。 */
function looksLikeTerminal(text: string): boolean {
  return TERMINAL_SIGNAL_RE.test(text);
}

/**
 * 判定文本类型（方案 §1.2 契约：`detectKind(text): CompressKind | null`）。
 *
 * 优先级 **diff > log > terminal**：
 *   · diff 结构最死（hunk 头 + 文件头），误判代价最高（折错会破坏补丁语义），故最先判；
 *   · 日志次之（时间戳 + 级别 + 占比阈值）；
 *   · 终端最宽（只要出现一个勾叉就算），放最后兜底。
 * 都认不出 ⇒ `null`（调用方据此原样返回，绝不猜）。
 */
export function detectKind(text: string): CompressKind | null {
  if (typeof text !== 'string' || text.trim() === '') return null;
  const lines = text.split('\n');
  if (looksLikeDiff(lines)) return 'diff';
  if (looksLikeLog(lines)) return 'log';
  if (looksLikeTerminal(text)) return 'terminal';
  return null;
}

// ── 统一入口 ───────────────────────────────────────────────────────────

/**
 * 按类型压缩（方案 §1.2 契约：`compress(kind, text)`）。
 * 未知 `kind`（运行期脏值）⇒ 原样返回，**永不抛**。
 */
export function compress(kind: CompressKind, text: string): CompressResult {
  switch (kind) {
    case 'terminal':
      return compressTerminal(text);
    case 'diff':
      return compressDiff(text);
    case 'log':
      return compressLog(text);
    default:
      return noop(text);
  }
}

/**
 * fail-open 的统一入口——**调用方只需看 `compressed` 一个字段**。
 *
 * 判据（方案 §1.2 三条硬不变量之一，逐条在此落实）：
 *   ① 入参不是字符串 ⇒ 不压；
 *   ② 短于 `minChars` ⇒ 不压（折了反增噪声）；
 *   ③ 认不出类型 ⇒ 不压；
 *   ④ 压完不比原文小 ⇒ 不压（严格执行「不比原文小」，不是「差不多就行」）；
 *   ⑤ 任何异常 ⇒ catch 住，不压、不抛（压缩绝不阻断主流程）。
 * 上述任一条命中：`compressed === false`、`text` 与原文字节相等、`annotations` 为空、
 * 且输出里**没有任何**"省了多少"的字样（`savedChars` 归零）。
 */
export function safeCompress(text: string, options: SafeCompressOptions = {}): SafeCompressResult {
  const originalChars = typeof text === 'string' ? text.length : 0;
  const passthrough = (reason: string, kind: CompressKind | null = null): SafeCompressResult => ({
    text: typeof text === 'string' ? text : '',
    kind,
    compressed: false,
    folded: 0,
    savedChars: 0,
    annotations: [],
    dropped: '',
    reason,
    originalChars,
    outputChars: originalChars,
  });

  try {
    if (typeof text !== 'string') return passthrough('输入不是字符串');
    const rawMin = Number(options.minChars ?? COMPRESS_LIMITS.minChars);
    const minChars = Number.isFinite(rawMin) ? Math.max(0, Math.floor(rawMin)) : COMPRESS_LIMITS.minChars;
    if (text.length < minChars) {
      return passthrough(`低于最小压缩阈值（${text.length} < ${minChars} 字符）`);
    }
    const kind = options.kind ?? detectKind(text);
    if (!kind) return passthrough('认不出类型（terminal / diff / log 均不匹配）');

    const result = compress(kind, text);
    if (!(result.text.length < text.length)) return passthrough('压完不比原文小', kind);
    if (result.folded <= 0) return passthrough('无折叠发生', kind);

    return {
      text: result.text,
      kind,
      compressed: true,
      folded: result.folded,
      savedChars: text.length - result.text.length,
      annotations: result.annotations,
      dropped: result.dropped,
      originalChars: text.length,
      outputChars: result.text.length,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return passthrough(`压缩异常（fail-open）：${message}`);
  }
}
