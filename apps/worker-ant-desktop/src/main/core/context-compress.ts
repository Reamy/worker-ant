/**
 * zx_20261204_8 S5「确定性压缩层（三类 + fail-open）」——**纯函数，零 IO，永不抛**。
 *
 * zx_20261218_1 S2「上下文压缩扩容：三类 → 六类」：在既有三类（terminal / diff / log）**之后**增补
 *   `search` / `listing` / `json` 三类高频结构（判定序 diff > log > terminal > search > listing > json，
 *   既有三类原序不动，新三类不抢既有样例）；四条硬纪律原样沿用，阈值仍**只在** `COMPRESS_LIMITS` 一处。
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

/**
 * 可识别的确定性压缩类型（**唯一名单**，全仓不另立第二份）。
 *   · 首轮三类（zx_20261204_8 S5，裁定 Q4）：terminal / diff / log —— 原序不动；
 *   · 扩三类（zx_20261218_1 S2）：search / listing / json —— 排在既有三类之后，
 *     `detectKind` 的判定序与名单同向（diff > log > terminal > search > listing > json）。
 */
export const COMPRESS_KINDS = ['terminal', 'diff', 'log', 'search', 'listing', 'json'] as const;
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
  // ↑ zx_20261218_1 S2 裁定：`search` / `listing` 的「同模板行占比」**复用这同一把尺**（0.6，不另立数值）。
  /** 日志：单个 error 模板组最多完整保留多少条记录（超过则只留首末 + 计数）。 */
  logMaxErrorRecords: 20,

  // ── zx_20261218_1 S2：新三类（search / listing / json）───────────────
  /**
   * search：判定为搜索命中输出所需的**最少同模板行数**（`path:line: text` 形状的命中行；
   * 裁定 N=5，与 `logMinLines` 同尺）。占比门槛复用 `logMinRatio`（0.6）。
   */
  searchMinLines: 5,
  /** search：同文件同模板命中行达到此条数才折中段（2 条不折，太常见）。 */
  searchFoldMinGroup: 3,
  /** search：同模板组折叠后保留的**首**条数（证据不丢）。 */
  searchKeepHead: 1,
  /** search：同模板组折叠后保留的**尾**条数（证据不丢）。 */
  searchKeepTail: 1,
  /**
   * listing：判定为清单输出所需的**最少同模板行数**（树形连线行 / `ls -l` 行 / 等宽缩进路径行；
   * 裁定 N=5）。占比门槛复用 `logMinRatio`（0.6）。
   */
  listingMinLines: 5,
  /** listing：同一层（同形状 key）连续行**超过**此条数才折，且每组保留前这么多条（同层/同目录聚合）。 */
  listingKeepHead: 5,
  /** json：数组元素达到此条数才折中段（项太少折了不划算）。 */
  jsonMinItems: 12,
  /** json：折叠后保留的**首**项数（「前 n 项」）。 */
  jsonKeepHead: 5,
  /** json：折叠后保留的**尾**项数（「后 n 项」）。 */
  jsonKeepTail: 5,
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

// ── ④ search（zx_20261218_1 S2）────────────────────────────────────────

/** 一条搜索命中行（`grep -n` / `ripgrep` 的 `path:line:text` 形状）。 */
export interface SearchHit {
  /** 文件路径（不含空白与冒号，且须含 `/` 或 `.`——否则 `10:00:00` 这种时刻行也会被当成 `path:line:`）。 */
  path: string;
  /** 行号。 */
  line: number;
  /** 列号（`rg --column` 才有；没有则 `null`）。 */
  column: number | null;
  /** 命中文本（行号之后的内容）。 */
  text: string;
}

/** `path:line: text` / `path:line:col: text`（路径不含空白与冒号；行号后的空白可有可无、可多个）。 */
const SEARCH_HIT_RE = /^([^\s:]+):(\d+)(?::(\d+))?:[ \t]*(\S.*)$/;

/** 解析一行搜索命中；不是这个形状 ⇒ `null`（认不出就不当命中，绝不猜）。 */
export function parseSearchHit(line: string): SearchHit | null {
  const m = line.match(SEARCH_HIT_RE);
  if (!m) return null;
  const path = m[1] ?? '';
  if (!path.includes('/') && !path.includes('.')) return null;
  return { path, line: Number(m[2] ?? '0'), column: m[3] ? Number(m[3]) : null, text: m[4] ?? '' };
}

/** 同文件同模板的聚合 key：路径 + 命中文本模板（数字 / 引号内值等易变部分抹平）。 */
function searchGroupKey(hit: SearchHit): string {
  return `${hit.path}\u0000${templateOf(hit.text)}`;
}

/**
 * search 面貌（S2）：**同模板行**（`path:line: text` 形状的命中行）≥ `searchMinLines`
 * 且占全文行数 ≥ `logMinRatio`（与 log 同一把尺）。两个门槛都过才算，防普通叙述被认成搜索输出。
 */
function looksLikeSearch(lines: readonly string[]): boolean {
  if (lines.length < COMPRESS_LIMITS.searchMinLines) return false;
  let hits = 0;
  for (const line of lines) if (parseSearchHit(line)) hits += 1;
  return hits >= COMPRESS_LIMITS.searchMinLines && hits / lines.length >= COMPRESS_LIMITS.logMinRatio;
}

/**
 * 搜索命中压缩（S2 规则）：
 *   · 同文件 + 同模板的命中行 ≥ `searchFoldMinGroup` 条才折中段（2 条不折，太常见）；
 *   · 每组留首 `searchKeepHead` 条与末 `searchKeepTail` 条（证据不丢），中段折为一行 `… （同模板 ×N）`；
 *   · 其它行（不同模板的命中、非命中行）一律原样保留；被折行原样进 `dropped`（`dropped ⊆ 原文`）。
 */
export function compressSearch(text: string): CompressResult {
  const sourceLines = text.split('\n');
  // ① 分组统计（同文件同模板）。
  const counts = new Map<string, number>();
  const keys: Array<string | null> = sourceLines.map((line) => {
    const hit = parseSearchHit(line);
    if (!hit) return null;
    const key = searchGroupKey(hit);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return key;
  });

  // ② 输出：够大的组留首尾、中段折为计数（留首处紧跟一行可读注解）。
  const out: string[] = [];
  const dropped: string[] = [];
  const seen = new Map<string, number>();
  let foldedGroups = 0;
  for (let i = 0; i < sourceLines.length; i += 1) {
    const line = sourceLines[i] ?? '';
    const key = keys[i] ?? null;
    if (key === null) {
      out.push(line);
      continue;
    }
    const count = counts.get(key) ?? 0;
    const ordinal = (seen.get(key) ?? 0) + 1;
    seen.set(key, ordinal);
    if (count < COMPRESS_LIMITS.searchFoldMinGroup) {
      out.push(line);
      continue;
    }
    const head = COMPRESS_LIMITS.searchKeepHead;
    const tail = COMPRESS_LIMITS.searchKeepTail;
    if (ordinal <= head) {
      out.push(line);
      if (ordinal === head) {
        out.push(`… （同模板 ×${count}）`);
        foldedGroups += 1;
      }
      continue;
    }
    if (ordinal > count - tail) {
      out.push(line);
      continue;
    }
    dropped.push(line);
  }

  const folded = dropped.length;
  if (folded === 0) return noop(text);

  const parts = [`同文件同模板 ${foldedGroups} 组`, `折叠 ${folded} 行`];
  const outText = withAnnotation(parts, out);
  return {
    text: outText,
    folded,
    savedChars: text.length - outText.length,
    annotations: parts,
    dropped: dropped.join('\n'),
  };
}

// ── ⑤ listing（zx_20261218_1 S2）───────────────────────────────────────

/** 树形连线行：`├── x` / `└── x`（前缀可带 `│` 与空格表示层级）。 */
const LISTING_TREE_RE = /^([│| ]*)(?:├──|└──|├─|└─)[ \t]*(\S.*)$/;
/** `ls -l` 长格式行：10 位权限串 + 链接数 + 属主 + 属组。 */
const LISTING_LS_RE = /^[-dlcbps][rwxstST-]{9}[.+@]?\s+\d+\s+\S+\s+\S+\s+\d+\s+/;
/** 等宽缩进（或无缩进）的裸路径行：只含路径字符、不含空白。 */
const LISTING_PATH_RE = /^([ \t]*)([A-Za-z0-9_.@+\-/]+)\/?\s*$/;

/** 一条清单行的解析结果。 */
export interface ListingLine {
  /** 判定用的行模板类别（tree / ls / path）。 */
  template: 'tree' | 'ls' | 'path';
  /** 折叠用的同层 key：tree = 缩进前缀；path = 缩进 + 所在目录；ls = 常量。 */
  levelKey: string;
}

/** 解析一行清单（树形连线 / `ls -l` / 裸路径）；不是这个形状 ⇒ `null`。 */
export function parseListingLine(line: string): ListingLine | null {
  const tree = line.match(LISTING_TREE_RE);
  if (tree) {
    if ((tree[2] ?? '').trim() === '') return null;
    return { template: 'tree', levelKey: `tree:${tree[1] ?? ''}` };
  }
  if (LISTING_LS_RE.test(line)) return { template: 'ls', levelKey: 'ls' };
  const p = line.match(LISTING_PATH_RE);
  if (p) {
    const raw = p[2] ?? '';
    // 全由 `-` / `.` 之类的符号组成的行（如 `---`）不是路径：至少要有一个字母或数字。
    if (!/[A-Za-z0-9]/.test(raw)) return null;
    const slash = raw.lastIndexOf('/');
    const dir = slash >= 0 ? raw.slice(0, slash) : '.';
    return { template: 'path', levelKey: `path:${p[1] ?? ''}|${dir}` };
  }
  return null;
}

/**
 * listing 面貌（S2）：**同模板行**（清单行：树形连线 / `ls -l` / 等宽缩进路径行）≥ `listingMinLines`
 * 且占全文行数 ≥ `logMinRatio`（与 log 同一把尺）。
 */
function looksLikeListing(lines: readonly string[]): boolean {
  if (lines.length < COMPRESS_LIMITS.listingMinLines) return false;
  let items = 0;
  for (const line of lines) if (parseListingLine(line)) items += 1;
  return items >= COMPRESS_LIMITS.listingMinLines && items / lines.length >= COMPRESS_LIMITS.logMinRatio;
}

/**
 * 清单压缩（S2 规则）：
 *   · 连续的同层行（tree 同缩进前缀 / 同目录路径 / ls 行）超过 `listingKeepHead` 条才折；
 *   · 每组留前 `listingKeepHead` 条 + 一行计数 `… （同层折叠 N 项）`（同目录/同层聚合）；
 *   · 被折行原样进 `dropped`；其它行（目录标题、说明文字等）一律原样保留。
 */
export function compressListing(text: string): CompressResult {
  const sourceLines = text.split('\n');
  const out: string[] = [];
  const dropped: string[] = [];
  let foldedGroups = 0;
  let i = 0;
  while (i < sourceLines.length) {
    const head = parseListingLine(sourceLines[i] ?? '');
    if (!head) {
      out.push(sourceLines[i] ?? '');
      i += 1;
      continue;
    }
    let end = i + 1;
    while (end < sourceLines.length) {
      const next = parseListingLine(sourceLines[end] ?? '');
      if (!next || next.levelKey !== head.levelKey) break;
      end += 1;
    }
    const run = sourceLines.slice(i, end);
    if (run.length > COMPRESS_LIMITS.listingKeepHead) {
      out.push(...run.slice(0, COMPRESS_LIMITS.listingKeepHead));
      const foldedRun = run.slice(COMPRESS_LIMITS.listingKeepHead);
      dropped.push(...foldedRun);
      out.push(`… （同层折叠 ${foldedRun.length} 项）`);
      foldedGroups += 1;
    } else {
      out.push(...run);
    }
    i = end;
  }

  const folded = dropped.length;
  if (folded === 0) return noop(text);

  const parts = [`同层聚合 ${foldedGroups} 组`, `折叠 ${folded} 行`];
  const outText = withAnnotation(parts, out);
  return {
    text: outText,
    folded,
    savedChars: text.length - outText.length,
    annotations: parts,
    dropped: dropped.join('\n'),
  };
}

// ── ⑥ json（zx_20261218_1 S2）──────────────────────────────────────────

/**
 * json 面貌（S2）：整段是**合法 JSON** 且顶层为对象/数组（`{…}` / `[…]` 括号成对闭合）。
 * 注：压缩产物首行是 `[folded: …]` 注解 ⇒ 再跑一次时 JSON.parse 失败 ⇒ 认不出（天然幂等）。
 */
function looksLikeJson(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 2) return false;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if (first === '{' && last !== '}') return false;
  if (first === '[' && last !== ']') return false;
  if (first !== '{' && first !== '[') return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === 'object' && parsed !== null;
  } catch {
    return false;
  }
}

/**
 * 找出「根容器直接包含」的数组的 `[` 下标：
 *   · 顶层数组 ⇒ 文档自身的 `[`；
 *   · 顶层对象 ⇒ 它的一级数组值（键序原样，不重排）。
 * 只做括号/字符串状态机；认不出就返回空（调用方 fail-open）。
 */
function rootArrayOpenIndexes(text: string): number[] {
  const opens: number[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let rootSeen = false;
  let rootIsArray = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[') {
      if (!rootSeen) {
        rootSeen = true;
        rootIsArray = ch === '[';
        depth = 1;
        if (rootIsArray) opens.push(i);
        continue;
      }
      if (!rootIsArray && depth === 1 && ch === '[') opens.push(i);
      depth += 1;
      continue;
    }
    if (ch === '}' || ch === ']') {
      if (rootSeen && depth > 0) depth -= 1;
      continue;
    }
  }
  return opens;
}

/** 一个数组元素在原文里的字符区间（`[start, end)`，不含分隔逗号）。 */
export interface JsonSpan {
  start: number;
  end: number;
}

/** 解析 `[` 起的一个数组的元素区间（字符串/转义/嵌套括号都正确跳过）。认不出 ⇒ 空。 */
function arrayItemSpans(text: string, openIndex: number): JsonSpan[] {
  const spans: JsonSpan[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  const close = (end: number): void => {
    if (start >= 0 && end > start) spans.push({ start, end });
    start = -1;
  };
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      if (depth === 1 && start < 0) start = i;
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[') {
      if (depth === 1 && start < 0) start = i;
      depth += 1;
      continue;
    }
    if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth <= 0) {
        close(i); // 该数组闭合：收尾最后一个元素（不含 `]`）
        break;
      }
      if (depth === 1) close(i + 1); // 一个对象/数组元素闭合
      continue;
    }
    if (ch === ',' && depth === 1) {
      close(i);
      continue;
    }
    if (depth === 1 && start < 0 && ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') start = i;
  }
  return spans;
}

/**
 * JSON 压缩（S2 规则）：
 *   · 顶层数组（或顶层对象的一级数组值）项数 ≥ `jsonMinItems` 才折中段；
 *   · 折为「首 `jsonKeepHead` 项 + `… （省略 N 项）` + 末 `jsonKeepTail` 项」，**只切片不重排**（键序原样）；
 *   · 被折掉的原文片段原样进 `dropped`；其余字符逐字保留。
 */
export function compressJson(text: string): CompressResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim());
  } catch {
    return noop(text);
  }
  if (parsed === null || typeof parsed !== 'object') return noop(text);

  interface JsonEdit {
    start: number;
    end: number;
    replacement: string;
    dropped: string;
    omitted: number;
  }
  const edits: JsonEdit[] = [];
  for (const open of rootArrayOpenIndexes(text)) {
    const spans = arrayItemSpans(text, open);
    const head = COMPRESS_LIMITS.jsonKeepHead;
    const tail = COMPRESS_LIMITS.jsonKeepTail;
    if (spans.length < COMPRESS_LIMITS.jsonMinItems) continue;
    const omitted = spans.length - head - tail;
    if (omitted <= 0) continue;
    const headEnd = spans[head - 1]?.end ?? -1;
    const tailStart = spans[spans.length - tail]?.start ?? -1;
    if (headEnd < 0 || tailStart < 0 || tailStart <= headEnd) continue;
    const lineStart = text.lastIndexOf('\n', tailStart - 1) + 1;
    const indent = (text.slice(lineStart, tailStart).match(/^[ \t]*/) ?? [''])[0] ?? '';
    edits.push({
      start: headEnd,
      end: tailStart,
      // 保留首项后的那个逗号（丢弃区里含它），再插一行可读省略计数。
      replacement: `,\n${indent}… （省略 ${omitted} 项）\n${indent}`,
      dropped: text.slice(headEnd, tailStart).trim(),
      omitted,
    });
  }
  if (edits.length === 0) return noop(text);

  let body = '';
  let cursor = 0;
  let omittedTotal = 0;
  const droppedParts: string[] = [];
  for (const edit of edits) {
    body += text.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
    omittedTotal += edit.omitted;
    if (edit.dropped.length > 0) droppedParts.push(edit.dropped);
  }
  body += text.slice(cursor);

  const dropped = droppedParts.join('\n');
  const folded = dropped.split('\n').filter((l) => l.trim() !== '').length;
  const parts = [`省略 ${omittedTotal} 项`, `折叠 ${folded} 行`];
  // 这里 body 是**整段字符串**（不是行数组），故直接拼注解行，不套 `withAnnotation`。
  const outText = `[folded: ${parts.join(' / ')}]\n${body}`;
  return {
    text: outText,
    folded,
    savedChars: text.length - outText.length,
    annotations: parts,
    dropped,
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
 * 优先级 **diff > log > terminal > search > listing > json**：
 *   · diff 结构最死（hunk 头 + 文件头），误判代价最高（折错会破坏补丁语义），故最先判；
 *   · 日志次之（时间戳 + 级别 + 占比阈值）；
 *   · 终端最宽（只要出现一个勾叉就算），排第三兜底；
 *   · zx_20261218_1 S2 新三类**一律排在其后**（search > listing > json），
 *     既有三类样例的判定结果不变（不抢既有样例）。
 * 都认不出 ⇒ `null`（调用方据此原样返回，绝不猜）。
 */
export function detectKind(text: string): CompressKind | null {
  if (typeof text !== 'string' || text.trim() === '') return null;
  const lines = text.split('\n');
  if (looksLikeDiff(lines)) return 'diff';
  if (looksLikeLog(lines)) return 'log';
  if (looksLikeTerminal(text)) return 'terminal';
  if (looksLikeSearch(lines)) return 'search';
  if (looksLikeListing(lines)) return 'listing';
  if (looksLikeJson(text)) return 'json';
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
    case 'search':
      return compressSearch(text);
    case 'listing':
      return compressListing(text);
    case 'json':
      return compressJson(text);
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
    if (!kind) return passthrough('认不出类型（terminal / diff / log / search / listing / json 均不匹配）');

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
