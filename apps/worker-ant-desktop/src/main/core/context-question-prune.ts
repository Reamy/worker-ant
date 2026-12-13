/**
 * zx_20261206_1 S16「按问裁剪」：把**与当前问题无关的历史工具输出**在压缩/截断之前先降级为
 * 「首 3 行 + 尾 3 行 + 折了 N 行 + 句柄」，未命中的非工具正文（user/assistant）原样保留。
 *
 * ## 为什么在压缩之前
 * 压缩层（`context-compress.ts`）只看"单条有多长"，不认识"这条跟当前问题有没有关系"——
 * 长而无用的旧工具输出照压，压完仍占预算；短的无关输出根本不进压缩器。先按问题筛一遍，
 * 压/截的输入本身就更小（方案 §5 S16：`context-budget` 装配前插入关键词打分）。
 *
 * ## 三条硬边界（可被回归直跑真实现断言）
 *   ① **约束类永不裁**：内容含验收/判据/口径/边界/约束/必须/不得 任一 ⇒ 保留原文；
 *   ② **只裁工具输出**：`isToolResult` 为真的历史消息才可能降级，user/assistant 正文不动；
 *   ③ **不假装可取回**：`store` 成功才写 `ctx:<handle>`，失败/未注入只写折叠说明。
 *
 * 纯函数：不读库、不读时钟、不改入参数组；落盘由调用方注入 `store`。
 */
import { CONTEXT_PAYLOAD_HANDLE_PREFIX } from './context-handle-view.js';

/** 与 `exec-context.ts` 的 `replay` 兼容（`isToolResult` 从 DB 的 `role='tool'` 转来）。 */
export interface HistoryMessage {
  role: 'user' | 'assistant';
  content: string;
  isToolResult?: boolean;
}

export interface PruneHistoryOptions {
  /** 当前问题（本任务最近一条 user 消息；调用方无 question 时应**不调用**本函数）。 */
  question: string;
  /** 任务目标（标题/描述），与 question 一并抽关键词。 */
  goal?: string;
  /**
   * 行数超过此值的工具输出才折叠（折叠后固定留 `3 + keepTail` 行，低于此值折不出东西）。
   * 缺省 6（= 首 3 + 尾 3），与折叠形状同源。
   */
  maxToolOutputLines?: number;
  /** 折叠后保留的尾行数（缺省 3）。 */
  keepTail?: number;
  /** 原文落盘口；返回 `{ handle }` 才在折叠文本里写句柄，返回 null/抛错 ⇒ 只写折叠说明。 */
  store?: (text: string) => { handle: string } | null;
}

export interface PruneHistoryResult {
  messages: HistoryMessage[];
  /** 被折叠的**条数**。 */
  folded: number;
  /** 折叠省下的**字符数**（原文 − 折叠后，只累计真变短的条目）。 */
  foldedChars: number;
  /** 返回消息的字符总数（折叠后口径）。 */
  keptChars: number;
}

/** 折叠后固定保留的头行数（首 3 行）。 */
export const PRUNE_HEAD_LINES = 3;
/** 缺省尾行数（尾 3 行）。 */
export const PRUNE_TAIL_LINES = 3;
/** 工具输出超过此值（且未命中问题）才折叠。 */
export const PRUNE_MIN_LINES = PRUNE_HEAD_LINES + PRUNE_TAIL_LINES;
/**
 * zx_20261206_1 S16 补齐：真实工具行 p50 = **1 行 / 507 字**（近 30 天 20,970 行实测），
 * 只按“行数 > 6”折叠时 73% 的单行摘要根本不进折叠器 ⇒ 真实 p50 仅省 8.1%。
 * 故对**单行/少行但长**的工具输出增加**字符折叠**：头 100 字 + 尾 30 字 + 折了 N 字 + 句柄。
 * 多行 > 6 的仍走「首 3 行 + 尾 3 行」；约束类与命中问题的条目不折。
 * 实测（2026-12-06，近 30 天 202 个任务 / 20,970 行）：p50 省 31.1%、总量省 33.3%、p90 42.3%。
 */
export const PRUNE_CHAR_FOLD_MIN_CHARS = 160;
export const PRUNE_HEAD_CHARS = 100;
export const PRUNE_TAIL_CHARS = 30;

/** 约束类标记：任何一条命中即整条保留（方案判据 3：「裁剪后仍在，丢失数 = 0」）。 */
export const PRUNE_CONSTRAINT_RE = /验收|判据|口径|边界|约束|必须|不得/;

/** 关键词抽面的有界上限（问题 + 目标合成后），防超长描述把打分面撑爆。 */
const MAX_KEYWORDS = 32;

/**
 * 从「问题 + 目标」抽关键词：中文连续串（≤4 字原样，>4 字按 4 字窗切）与英文/数字词。
 * 抽不到任何 ≥2 字的关键词 ⇒ 返回空数组（调用方据此**不折叠**——没有"问题"就没有"按问"）。
 */
export function questionKeywords(question: string, goal?: string): string[] {
  const text = `${String(question ?? '')}\n${String(goal ?? '')}`;
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (k: string): void => {
    const v = k.trim();
    if (v.length < 2 || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };
  for (const m of text.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const run = m[0];
    // 中文串按 **2–4 字滑窗**穷举（长窗优先）：宁可多命中、少折叠，也不把与问题相关的旧输出折掉
    //   ——省 token 不能省约束（方案 §5 S16 判据 3 的同一条边界）。
    for (let len = Math.min(4, run.length); len >= 2 && out.length < MAX_KEYWORDS; len--) {
      for (let i = 0; i + len <= run.length && out.length < MAX_KEYWORDS; i++) push(run.slice(i, i + len));
    }
    if (out.length >= MAX_KEYWORDS) return out;
  }
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9_.-]{1,}/g)) {
    push(m[0].toLowerCase());
    if (out.length >= MAX_KEYWORDS) break;
  }
  return out;
}

/** 关键词命中计分（同一条内每个关键词至多记 1 分，不去重后重复计）。 */
export function scoreByKeywords(content: string, keywords: readonly string[]): number {
  const low = content.toLowerCase();
  let score = 0;
  for (const k of keywords) if (low.includes(k.toLowerCase())) score += 1;
  return score;
}

/**
 * 把一条工具输出折成「首 3 行 + 折了 N 行 + 尾 3 行（+ 句柄）」。
 * 行数不足 / 折完反而更长 ⇒ 返回 null（调用方保持原文，不记折叠）。
 */
function foldToolOutput(
  content: string,
  opts: { keepTail: number; store?: PruneHistoryOptions['store'] },
): string | null {
  const lines = content.split('\n');
  let body: string;
  if (lines.length > PRUNE_HEAD_LINES + opts.keepTail) {
    // 多行长输出：首 3 行 + 尾 N 行。
    const head = lines.slice(0, PRUNE_HEAD_LINES).join('\n');
    const tail = lines.slice(-opts.keepTail).join('\n');
    const omitted = lines.length - PRUNE_HEAD_LINES - opts.keepTail;
    body = `[已折叠：原文 ${lines.length} 行 / ${content.length} 字]\n${head}\n…折了 ${omitted} 行…\n${tail}`;
  } else if (content.length > PRUNE_CHAR_FOLD_MIN_CHARS) {
    // 单行/少行但长（真实 p50 形态）：按字符折叠，保留头尾两段。
    const head = content.slice(0, PRUNE_HEAD_CHARS);
    const tail = content.slice(-PRUNE_TAIL_CHARS);
    const omitted = content.length - PRUNE_HEAD_CHARS - PRUNE_TAIL_CHARS;
    body = `[已折叠：原文 ${lines.length} 行 / ${content.length} 字]\n${head}\n…折了 ${omitted} 字…\n${tail}`;
  } else {
    return null;
  }
  let handle = '';
  if (opts.store) {
    try {
      const stored = opts.store(content);
      if (stored && typeof stored.handle === 'string' && stored.handle) handle = stored.handle;
    } catch {
      handle = ''; // 落盘失败 ⇒ 不写句柄（不假装可取回）
    }
  }
  if (handle) body += `\n句柄 ${CONTEXT_PAYLOAD_HANDLE_PREFIX}${handle}`;
  // fail-safe：连同折叠说明 + 句柄一起算，必须更短；否则保持原文。
  if (body.length >= content.length) return null;
  return body;
}

/**
 * 按当前问题裁剪历史：未命中问题的**历史工具输出**降级为三行折叠 + 句柄；其余原样。
 *
 * 返回**新数组**（入参不被修改）。`question` 为空/抽不出关键词 ⇒ 原样返回（与改前逐字节一致），
 * 调用方再把本函数的异常整体 fail-open 掉即得"装配永不因裁剪而中断"。
 */
export function pruneHistoryByQuestion(
  messages: readonly HistoryMessage[],
  opts: PruneHistoryOptions,
): PruneHistoryResult {
  const keywords = questionKeywords(opts.question, opts.goal);
  const keepTail = Math.max(1, Math.floor(Number(opts.keepTail) || PRUNE_TAIL_LINES));
  const minLines = Math.max(
    PRUNE_HEAD_LINES + keepTail,
    Math.floor(Number(opts.maxToolOutputLines) || PRUNE_MIN_LINES),
  );
  const out: HistoryMessage[] = [];
  let folded = 0;
  let foldedChars = 0;
  let keptChars = 0;

  for (const m of messages) {
    const content = String(m.content ?? '');
    const lineCount = content.split('\n').length;
    // 行折叠（>6 行）或字符折叠（单行长 >240 字）二选一；真实工具行 p50 是 1 行长摘要。
    const foldable = lineCount > minLines || content.length > PRUNE_CHAR_FOLD_MIN_CHARS;
    const canFold =
      keywords.length > 0 &&
      m.isToolResult === true &&
      !PRUNE_CONSTRAINT_RE.test(content) &&
      foldable &&
      // 关键词打分：命中任意一个（score > 0）⇒ 与当前问题相关，保留原文。
      scoreByKeywords(content, keywords) === 0;
    if (canFold) {
      const next = foldToolOutput(content, { keepTail, store: opts.store });
      if (next !== null) {
        folded += 1;
        foldedChars += content.length - next.length;
        keptChars += next.length;
        out.push({ ...m, content: next });
        continue;
      }
    }
    keptChars += content.length;
    out.push({ ...m });
  }

  return { messages: out, folded, foldedChars, keptChars };
}
