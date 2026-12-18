/**
 * zx_20260911_4 M5-3（庄子·得鱼忘筌 / 管子·度量衡）：上下文压缩的**纯**规划与回退——单一真源，可测。
 *
 * 不变式：**被遮蔽的行 ⟺ 进入摘要输入的行**（即 `compacted_up_to_rowid` 之前的每一行，都必须真的被送去摘要过）。
 * 此前 `compressConversations` 只摘 `conversations.slice(-maxRows)`（尾部 40 条），
 * 而边界 `compacted_up_to_rowid` 却落在整块最后一行 ⇒ 中间行**被遮蔽却从未进入摘要**（静默丢失）。
 * 真库实测任务 `4fe7de46`：该次被遮蔽 881 行，旧实现至多 40 行能进摘要。
 *
 * 注意不变式说的是"进入了摘要**输入**"（谁被看到），不是"原文被逐字保留"——
 * 输出摘要仍受既有长度约束（每段 ≤500 字、合并后另有上限），故只保证"没有一行被跳过"。
 */
// zx_20261012_3 批二（「算得真」）：字÷4 的分度走**一处真源**（core/token-estimate.ts），不各写一份。
import { estimateTokensFromChars } from './token-estimate.js';

export interface ConvRow {
  role: string;
  content: string;
}

/**
 * zx_20261110_2 B5「损」：**一次上下文压缩的总预算**（跨 chunk 累计，ms）——一处真源。
 *
 * 病根：`compressConversations` 每段各自 `AbortSignal.timeout(30s)`，段数无界 ⇒ 总等待无界
 * （真标本：收口段压缩 150 条历史，多个 30s 段串起来，界面陪着等）。整批给一个截止时刻，
 * 到点即放弃压缩、回退规则摘要且**不推进边界**（下一轮再试），绝不"压一半就当作压完"。
 */
export const COMPACTION_BUDGET_MS = 25_000;

/**
 * zx_20261116_3 M6「轻」：压缩总预算随会话量缩放（25s + 每 50 条约 5s，上限 90s）。
 *
 * 病根（真标本 2026-11-16 17:21:54）：`convCount=224`、`budgetMs=25000`，压缩超预算后
 * “本轮不推进压缩边界” ⇒ 上下文继续涨。固定 25s 对大会话明显不够；按量给时间，仍保留 90s 硬上限。
 */
export function compactionBudgetMs(convCount: number): number {
  const n = Math.max(0, Number(convCount) || 0);
  return Math.min(90_000, COMPACTION_BUDGET_MS + Math.floor(n / 50) * 5_000);
}

/**
 * 按 maxRows 分段：每段即一次 LLM 调用的输入上限（沿用原 maxRows 的"限制单次输入规模"语义），
 * 各段并集**覆盖全部输入**且保持原序。空输入返回空数组。
 */
export function planSummaryChunks<T extends ConvRow>(rows: T[], maxRows = 40): T[][] {
  const size = Math.max(1, Math.floor(Number(maxRows)) || 1);
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

/**
 * 规则回退摘要（LLM 不可用时）：逐条覆盖**全部**行，每行预算 = cap/n 字符，
 * 使回退分支同样满足不变式，且不再谎称"仅保留最近 N 轮"（那 N 轮同样落在被遮蔽区间内）。
 *
 * 若行数多到每行配额小于 minPerRow，返回 '' ——**宁可本轮不压缩**（边界不推进、历史留窗内），
 * 也不产生"看着像摘要、实则丢了大半"的假摘要。
 */
export function buildRuleDigest(rows: ConvRow[], cap = 6000, minPerRow = 30): string {
  const n = rows.length;
  if (n === 0) return '';
  // 每行扣掉 `[role] ` 与换行的固定开销后再算内容配额
  const budget = Math.floor(cap / n) - 12;
  if (budget < minPerRow) return '';
  const limit = Math.min(200, budget);
  const lines = rows.map(c => `[${c.role}] ${(c.content || '').replace(/\s+/g, ' ').trim().slice(0, limit)}`);
  return `（规则回退摘要：共${n}轮，逐条首句）\n${lines.join('\n')}`;
}

/**
 * zx_20260913 M4-4（道德经·知止 / 管子·度量衡）：把一段历史按**字符预算**裁剪为尾部。
 *
 * 病灶：无 LLM 摘要时，历史逐条原样回放**无任何上限**——长任务每次 resume 都整段重放，首部无界膨胀。
 * 现改用与其它上下文段相同的容量口径（`CTX_HISTORY_TAIL_MAX_CHARS`）：从**最早**那条起丢，保留尾部。
 *
 * 两条硬约束（皆可在本函数上直接断言）：
 * ① `dropped + kept.length === msgs.length`——只搬移、不改写，调用方据此如实交代"省略了几条"；
 * ② **至少保留 1 条**：单条自身即超预算时也不再切（宁可多留，不产生空历史）。
 */
export function truncateHistoryTail<T extends ConvRow>(msgs: T[], maxChars: number): { kept: T[]; dropped: number } {
  let total = msgs.reduce((a, m) => a + String(m.content || '').length, 0);
  let dropped = 0;
  while (dropped < msgs.length - 1 && total > maxChars) {
    total -= String(msgs[dropped]!.content || '').length;
    dropped++;
  }
  return { kept: msgs.slice(dropped), dropped };
}

/**
 * zx_20261018_3 批四「度」: 系统提示 token 超预算时的**截断规划**——纯函数，可被回归直跑真实现。
 *
 * 病根（方案 D-6）：原截断段在 `buildTaskContext` 返回后**立刻**执行，而验收标准 / 需求卡 / 上游要求
 *   是**之后**才追加的 system 消息。于是截断时看不见它们（预算按残缺集合算），等于"先删便宜的、
 *   再往已满的袋子里塞最贵的"；且 `sysEnd` 只数**连续 system 前缀**，历史段一夹 user/assistant 回放
 *   就停在第一条非 system 处，后面的系统块**根本没进测量面**。
 *
 * 现口径：
 *   ① 测量面 = **所有** `role === 'system'` 的消息（不是连续前缀）；
 *   ② 可删区间由调用方给 `[optionalStart, optionalEnd)`——只删低优先级层（尾部最不痛的先删），
 *      头部稳定前缀与核心提示不动；`optionalEnd` 取历史段起点 ⇒ 历史与关键注入天然不在可删面内；
 *   ③ **从区间尾部往前删**（`guidance/planning/task_line/current_date` 先走，memory/success 后走）。
 *
 * `overBudgetAfterTrim` 是"可删的都删了仍超"的诚实态——不声称已解决，由调用方如实告警。
 * 区间内**只应有 system 消息**（调用方保证）；本函数按 system 计数、按区间整段删除。
 */
export interface SystemCompactionPlan {
  /** 首个被删下标（含）。 */
  dropStart: number;
  /** 删除区间右端（不含）。== 调用方给的 `optionalEnd`。 */
  dropEnd: number;
  /** 实际删除条数（= `dropEnd - dropStart`）。 */
  removed: number;
  beforeTokens: number;
  afterTokens: number;
  overBudgetAfterTrim: boolean;
}

export function planSystemContextCompaction(
  messages: ReadonlyArray<{ role: string; content: unknown }>,
  opts: { budgetTokens: number; optionalStart: number; optionalEnd: number },
): SystemCompactionPlan {
  const len = messages.length;
  const end = Math.max(0, Math.min(len, Math.floor(opts.optionalEnd)));
  const start = Math.max(0, Math.min(end, Math.floor(opts.optionalStart)));
  const budget = Math.max(1, Math.floor(opts.budgetTokens));
  let beforeTokens = 0;
  for (let i = 0; i < len; i++) {
    if (messages[i]!.role === 'system') beforeTokens += estimateContentTokens(messages[i]!.content);
  }
  if (beforeTokens <= budget) {
    return { dropStart: end, dropEnd: end, removed: 0, beforeTokens, afterTokens: beforeTokens, overBudgetAfterTrim: false };
  }
  let afterTokens = beforeTokens;
  let dropStart = end;
  while (dropStart > start && afterTokens > budget) {
    dropStart--;
    if (messages[dropStart]!.role === 'system') afterTokens -= estimateContentTokens(messages[dropStart]!.content);
  }
  return {
    dropStart,
    dropEnd: end,
    removed: end - dropStart,
    beforeTokens,
    afterTokens,
    overBudgetAfterTrim: afterTokens > budget,
  };
}

/**
 * zx_20260921 M2（亚里士多德·潜能与现实）：**多模态 content 的字符量**——文本按字面，图片按经验值折算。
 *
 * 病灶：轮次内 token 估算此前一律 `String(m.content).length`。M2 起用户消息的 content 可能是
 * `Array<TextPart|ImagePart>`，`String([...])` 得到 `[object Object]`（恒定 15 字符）——
 * 一张 2MB 的图与一张 20KB 的图**估出来一样**，超限闸据此判定等于没有闸。
 *
 * ⚠ **这是估算，不是计量**：图像的"字符数"没有真值，`IMAGE_PART_TOKEN_ESTIMATE` 是经验折算
 * （≈1100 token，对齐 OpenAI/Anthropic 对 ~1024×1024 图的常见计费档），再 ×4 折成"字符"以与
 * 既有 `chars` 口径（`CTX_*_MAX_CHARS` 家族）同尺。**如实标注为估算**，不冒充精确 token 计数。
 */
export const IMAGE_PART_TOKEN_ESTIMATE = 1_100;

/** 把 `CoreMessage.content` 估成 token 数：`string` → `len/4`；数组 → 文本累加 + 每个非文本 part 计经验值。 */
export function estimateContentTokens(content: unknown): number {
  if (typeof content === 'string') return estimateTokensFromChars(content.length);
  if (!Array.isArray(content)) return 0;
  let t = 0;
  for (const part of content) {
    const p = (part ?? {}) as { type?: unknown; text?: unknown };
    if (p.type === 'text' && typeof p.text === 'string') t += estimateTokensFromChars(p.text.length);
    else t += IMAGE_PART_TOKEN_ESTIMATE;
  }
  return t;
}

/** 同上，折算回**字符**口径（×4）——与 `CTX_*_MAX_CHARS` 同尺，供 `ctxAssembledChars` 这类现场记账用。 */
export function contentChars(content: unknown): number {
  return estimateContentTokens(content) * 4;
}

/**
 * zx_20261113_2 M12：合并新旧压缩摘要，**不重复拼接同一段**。
 *
 * 病根：多次 resume 时 `prev + [续]next` 无条件拼接；若模型这轮产出的摘要与上一份相同
 *   （或上一份已包含本轮），摘要会按 resume 次数线性膨胀——而 `[压缩]` 会话行又把膨胀后的
 *   摘要再喂回下一轮，形成重复注入。
 *
 * 口径：完全相同 / 旧的是新的后缀 / 新的是旧的前缀 ⇒ 不重复；否则按 `[续]` 拼接。
 * 超长截断仍由调用方负责（本函数只做"是否重复"这一件事）。
 */
// ═══════════════ zx_20261213_3 S6「少重复提交」：不变件 / 可变件分账 + 装配即裁剪 ═══════════════
//
// 病根（T6）：每步都要把**同一批静态块**重发给模型——系统提示 / 工具清单 / 项目须知 / 沙箱 / 自我规则
//   （`exec-context.ts` 的 `STABLE_PREFIX_BLOCKS`，其末尾下标即 `stablePrefixEnd`）。这些块逐字不变，
//   却**每步付费一次**；而既有压缩只在**总预算（64K）被撑破后**才动手，且动的是尾部低优先级层。
//   即："浪费最大的那批字，从来没有被单独计量过，更没有在装配时被单独压过。"
//
// 本轮口径（只压不变件、只删不编、不改语义）：
//   ① 分账：`splitContextParts` 把装配结果按 `stablePrefixEnd` 切成**不变件 / 可变件**并各自估 token；
//      字符先分、再折算 token——故 `totalTokens` 与水位读数（`estimateTokensFromChars(Σ contentChars)`）
//      **同一真源同一个值**（不是第二套估法）。
//   ② 前置裁剪：`compactUnchangedParts` 在装配时立刻对稳定前缀做一次**结构性**去冗余——
//      逐字相同的段落（≥ `UNCHANGED_DEDUPE_MIN_CHARS`）只留首次出现、空白折叠；
//      **不摘要、不改写、不新增一个字**（删掉的每一段都还能在上面找到原文）。
//   ③ 预算：`UNCHANGED_PARTS_BUDGET_TOKENS` 是**不变件自己的**预算，与 64K 总预算分开——不变件超了
//      如实告警，但**不靠删语义**去凑数。

/**
 * 不变件预算（token）：稳定前缀（系统提示/工具清单/项目须知/沙箱/自我规则）每步原样重发的总量上限。
 *
 * 取值依据 S1 线三的量化基线：稳定前缀是**常数项**，不随步数增长，却每步重发一次；
 * 16K 约为常见稳定前缀体量的 1.5–2 倍，作为一个"该回头看看是不是又塞了整份文档"的告警线，
 * 而不是一条需要牺牲语义去满足的硬闸。
 */
export const UNCHANGED_PARTS_BUDGET_TOKENS = 16_000;

/**
 * 段落去重的**最小长度**（字符）：太短的重复（`---`、单行标题、列表符号）不算冗余。
 * 折叠它们只会让上下文看起来"被动过手脚"，收益却近零——不划算，故设下限。
 */
export const UNCHANGED_DEDUPE_MIN_CHARS = 120;

/** 不变件 / 可变件的分账结果（`totalTokens` 与水位读数同尺同值）。 */
export interface ContextPartsSplit {
  /** 稳定前缀里参与计量的消息条数（`[0, stablePrefixEnd)`）。 */
  unchangedMessages: number;
  /** 其余消息条数（随步增长：岗位/技能/记忆/历史/user）。 */
  variableMessages: number;
  /** 不变件的**字符**量（= Σ `contentChars`），与 `ctxAssembledChars` 同一口径。 */
  unchangedChars: number;
  /** 可变件的字符量。 */
  variableChars: number;
  /** 不变件估算 token（`estimateTokensFromChars(unchangedChars)`）。 */
  unchangedTokens: number;
  /** 可变件估算 token。 */
  variableTokens: number;
  /** 全量估算 token（= 水位 `approxTokens`，由**总字符**一次折算，故无累加误差）。 */
  totalTokens: number;
  unchangedBudgetTokens: number;
  /** 不变件是否超出它**自己的**预算（与 64K 总预算无关）。 */
  unchangedOverBudget: boolean;
}

/**
 * 把装配结果切成**不变件（稳定前缀）/ 可变件（其余）**并分别估算 token——纯函数，可被回归直跑。
 *
 * 为什么用字符先分再折算：`estimateTokensFromChars` 是 `ceil(字/4)`，**逐条折算再相加 ≠ 总量折算**
 *   （差最多 1/条）。水位读数是"总字符一次折算"，故这里也按字符分组、各组一次折算，
 *   这样 `unchangedChars + variableChars === 总字符`、`totalTokens === 水位 approxTokens` 严格成立。
 */
export function splitContextParts(
  messages: ReadonlyArray<{ role: string; content: unknown }>,
  stablePrefixEnd: number,
  unchangedBudgetTokens: number = UNCHANGED_PARTS_BUDGET_TOKENS,
): ContextPartsSplit {
  const len = messages.length;
  const split = Math.max(0, Math.min(len, Math.floor(Number(stablePrefixEnd)) || 0));
  let unchangedChars = 0;
  let variableChars = 0;
  for (let i = 0; i < len; i++) {
    const chars = contentChars(messages[i]!.content);
    if (i < split) unchangedChars += chars;
    else variableChars += chars;
  }
  const budget = Math.max(1, Math.floor(Number(unchangedBudgetTokens)) || UNCHANGED_PARTS_BUDGET_TOKENS);
  const unchangedTokens = estimateTokensFromChars(unchangedChars);
  return {
    unchangedMessages: split,
    variableMessages: len - split,
    unchangedChars,
    variableChars,
    unchangedTokens,
    variableTokens: estimateTokensFromChars(variableChars),
    totalTokens: estimateTokensFromChars(unchangedChars + variableChars),
    unchangedBudgetTokens: budget,
    unchangedOverBudget: unchangedTokens > budget,
  };
}

/** 不变件前置裁剪的结果（`messages` 为**新数组**，不改入参；`stablePrefixEnd` 已按删除条数前移）。 */
export interface UnchangedCompactionResult<T> {
  messages: T[];
  /** 裁剪后仍在原位的稳定前缀末尾下标（整条重复块被删时随之前移）。 */
  stablePrefixEnd: number;
  /** 裁剪前不变件估算 token。 */
  beforeTokens: number;
  /** 裁剪后不变件估算 token。 */
  afterTokens: number;
  /** 省下的估算 token（`estimateTokensFromChars(beforeChars - afterChars)`）。 */
  savedTokens: number;
  /** 被删掉的重复段落字符数。 */
  dedupedChars: number;
  /** 空白折叠省下的字符数（行尾空白 / 连续空行）。 */
  foldedChars: number;
  /** 因"整条都是已出现过的段落"而被移除的消息条数（只发生在稳定前缀内的 system 消息上）。 */
  removedMessages: number;
}

/** 段落切分：空行（≥2 换行）即段落边界；保持原序。 */
const PARAGRAPH_SEP = /\n{2,}/;

/** 段落归一化：只用于**判等**，不回写正文（内部空白折成单空格后比较）。 */
function normalizeParagraph(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * 装配阶段的**不变件前置裁剪**——纯函数，只动 `[0, stablePrefixEnd)` 里的 `role === 'system'` 且
 * `content` 为字符串的消息；其余原样返回。三条硬约束（皆可在本函数上直接断言）：
 *
 * ① **只删不编**：不摘要、不改写、不新增任何字——被删段落必能在**更早**位置逐字（归一化后）找到；
 * ② **只压不变件**：可变件（历史/记忆/user）一个字都不碰，它们仍走既有 `planSystemContextCompaction`
 *    （总预算闸）与 `compactTaskConversations`（LLM 摘要）；
 * ③ **无需等超预算**：装配时就跑一次（结构性去冗余的代价近零），不靠"总预算被撑破"来触发。
 *
 * 整条 system 消息若全由"已出现过的段落"组成，则该条不再携带新语义 ⇒ 移除，并让 `stablePrefixEnd`
 * 同步前移（调用方据此修正历史区间下标）。
 */
export function compactUnchangedParts<T extends { role: string; content: unknown }>(
  messages: ReadonlyArray<T>,
  opts: { stablePrefixEnd: number; dedupeMinChars?: number },
): UnchangedCompactionResult<T> {
  const len = messages.length;
  const end = Math.max(0, Math.min(len, Math.floor(Number(opts.stablePrefixEnd)) || 0));
  const minChars = Math.max(1, Math.floor(Number(opts.dedupeMinChars)) || UNCHANGED_DEDUPE_MIN_CHARS);
  const seen = new Set<string>();
  const out: T[] = [];
  let beforeChars = 0;
  let afterChars = 0;
  let dedupedChars = 0;
  let foldedChars = 0;
  let removedMessages = 0;

  for (let i = 0; i < len; i++) {
    const msg = messages[i]!;
    const content = msg.content;
    const inPrefix = i < end;
    const isPlainSystem = msg.role === 'system' && typeof content === 'string';
    if (inPrefix) beforeChars += contentChars(content);
    // 可变件 / 非字符串 content（多模态）：一个字都不动。
    if (!inPrefix || !isPlainSystem) {
      out.push(msg);
      if (inPrefix) afterChars += contentChars(content);
      continue;
    }
    const raw = content as unknown as string;
    const kept: string[] = [];
    for (const paragraph of raw.split(PARAGRAPH_SEP)) {
      const norm = normalizeParagraph(paragraph);
      if (norm.length === 0) continue; // 纯空白段：直接折掉（不携带语义）
      if (norm.length >= minChars) {
        if (seen.has(norm)) {
          // 前面已有逐字相同的段落 ⇒ 删掉这一份（原文仍在上面，语义不丢）。
          dedupedChars += paragraph.length;
          continue;
        }
        seen.add(norm);
      }
      // 空白折叠：行尾空白去除、连续空行压成两行——只改排版，不改文字。
      const folded = paragraph.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
      if (folded.length < paragraph.length) foldedChars += paragraph.length - folded.length;
      kept.push(folded);
    }
    const next = kept.join('\n\n');
    if (next.length === 0) {
      // 整条都是"已出现过的段落"/空白 ⇒ 该条不再携带新语义，移除。
      dedupedChars += raw.length;
      removedMessages++;
      continue;
    }
    out.push(next === raw ? msg : ({ ...msg, content: next } as unknown as T));
    afterChars += contentChars(next);
  }

  return {
    messages: out,
    stablePrefixEnd: end - removedMessages,
    beforeTokens: estimateTokensFromChars(beforeChars),
    afterTokens: estimateTokensFromChars(afterChars),
    savedTokens: estimateTokensFromChars(Math.max(0, beforeChars - afterChars)),
    dedupedChars,
    foldedChars,
    removedMessages,
  };
}

export function mergeCompactionSummaries(prev: string, next: string): string {
  const p = (prev || '').trim();
  const n = (next || '').trim();
  if (!p) return n;
  if (!n) return p;
  if (p === n || p.endsWith(n)) return p;
  if (n.startsWith(p)) return n;
  return `${p}\n[续]${n}`;
}
