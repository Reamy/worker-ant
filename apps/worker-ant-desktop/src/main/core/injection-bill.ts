/**
 * zx_20261202_1 S2「最少 Token 注入账单」——预算器 + 四步检索 + 账单（方案 §4.1.3 / §5 S2）。
 *
 * ## 它回答什么问题
 * 病根（方案 §3 缺口 **G4**）：`context-budget.ts` 有预算，但"**哪段记忆为什么入选、占多少 token、
 * 哪些被挡在外面**"没有统一账单 ⇒ 省 token 只能靠感觉，无法证明"更少 token 且不掉质量"。
 * 本模块把这件事做成**可算、可查、可复盘**的三件套：
 *   1. **预算器**：`computeTaskBudget` / `SLOT_RATIOS` / `allocateSlots`（方案 §4.1.3 公式与槽位初值）；
 *   2. **四步检索**：过滤 → 打分 → 去重 → 截断（顺序不可颠倒，方案 §4.1.3 原句）；
 *   3. **注入账单**：`InjectionBill`（一条任务一份，`dropped` 必须留因，界面可查——验收②③）。
 *
 * ## 三条硬纪律（写进代码，不靠自觉）
 * 1. **`contract` 槽位永不被截断**（方案 §4.1.3「交付契约 20%（目标/验收/约束——不省）」+
 *    §5 S2「不做：不为省 token 砍交付契约与验收标准」）。截断函数里 contract **先做且不受限**，
 *    即使 evidence 极端挤压也不砍；rr E4 有专项断言。
 * 2. **三心词表只认 S1 的 `MEMORY_CENTERS`**（`packages/shared-types/src/memory-centers.ts`）。
 *    本文件**不定义**任何中心字面量数组；中心 → 槽位的归属表用 `Record<MemoryCenter, BillSlot>`
 *    钉死（S1 若新增中心，TypeScript 当场报缺键）。
 * 3. **纯函数不读库、不取时钟**：`selectWithinBudget` 等不碰 db、不调 `Date.now()`；
 *    账单里的 `at` 由**调用方**传入。落库/读回另成三件（`mergeInjectionBill` / `persistInjectionBill`
 *    / `readInjectionBill`），写法与 S3 的 `dispatch_decision` 同源：**只覆盖 `context_json` 的一个键**，
 *    兄弟键逐字节保留，**不新建数据库表**（DB 迁移风险高）。
 *
 * ## token 口径
 * 复用 `core/token-estimate.ts` 的唯一估算器（`ceil(chars / 4)`）——**不另写一份**，
 * 并在账单里用 `estimate` 字段如实标注"这是估算值，不是 provider 真值"。
 */
import type Database from 'better-sqlite3';
// zx_20261206_1 S13：三心→槽位 / 来源→槽位两张表拆到零依赖的 `injection-vocab.ts`
//   （渲染层要直引它们分组，而本文件的值依赖链含 `node:crypto`）。此处原样重导出，既有路径不变。
import { CENTER_SLOT, SOURCE_KIND_SLOT, isKnownCenter } from './injection-vocab.js';
import { estimateTokensFromChars, TOKEN_CHARS_PER_UNIT } from './token-estimate.js';
import type { StepContextSummary } from './step-context-ledger.js';
// zx_20261204_8 S7「账」：句柄前缀只认真源（`ctx:` 不在此文件另写一份字面量）。
// zx_20261216_4 S6（修 M-24）：真源改从零依赖 `context-handle-view.ts` 取（原从 `context-payloads.ts`，
//   会把 `node:crypto` 拖进 renderer 链：`exec-metrics.ts` → 本文件 ⇒ Vite 构建 `createHash` 报错）。
import { CONTEXT_PAYLOAD_HANDLE_PREFIX, normalizeContextPayloadHandle } from './context-handle-view.js';

export { CENTER_SLOT, SOURCE_KIND_SLOT, isKnownCenter };

// ══════════════════════════════════════════════════════════════════
// 一、预算器（方案 §4.1.3「预算公式」）
// ══════════════════════════════════════════════════════════════════

/** 模型窗口的可用份额：方案 §4.1.3 原句 `task_budget = min( model_ctx * 0.35 , task_class_cap )`。 */
export const MODEL_CTX_SHARE = 0.35;

/** 五个槽位（顺序即截断顺序：契约最先，证据最后）。 */
export const BILL_SLOTS = ['contract', 'profile', 'position', 'user', 'evidence'] as const;
export type BillSlot = (typeof BILL_SLOTS)[number];

/** 槽位序号（排序/截断的确定性次键，不依赖对象键顺序）。 */
export const SLOT_INDEX: Record<BillSlot, number> = {
  contract: 0,
  profile: 1,
  position: 2,
  user: 3,
  evidence: 4,
};

/**
 * 槽位份额初值——**逐字来自方案 §4.1.3**：
 *   交付契约 20%（目标/验收/约束——不省）· 项目上下文 10% · 岗位规程 15% · 用户口径 5% · 证据与工具 50%。
 * 方案原文标注"实施时标定"，本轮按初值落地、不做调参（调参需要 A/B 数据，见 §4.1.3 判据）。
 */
export const SLOT_RATIOS: Record<BillSlot, number> = {
  contract: 0.20,
  profile: 0.10,
  position: 0.15,
  user: 0.05,
  evidence: 0.50,
};

/** 每个槽位一份预算（token，整数）。 */
export type SlotBudgets = Record<BillSlot, number>;

export interface TaskBudgetInput {
  /** 模型上下文窗口（token）。 */
  modelCtx: number;
  /** 任务类档位上限（token）——接线处取 `ARCHETYPE_BUDGETS[archetype].tokens`，不新立阈值。 */
  taskClassCap: number;
}

/** 非负有限数（"量不出"不当数字用）。 */
function nonNeg(n: unknown): number {
  const v = typeof n === 'number' ? n : Number(n);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * 任务级注入预算（token，向下取整）：
 *   `min(modelCtx × 0.35, taskClassCap)`。
 *
 * · `taskClassCap ≤ 0` ⇒ 视为"没有档位上限"，只受窗口约束（docstring 写明，不是偷偷兜底）；
 * · 两者都量不出 ⇒ **0**（不编一个"最小预算"）；
 * · 结果向下取整：预算必须是整数 token，避免 `allocateSlots` 里出现小数尾差。
 */
export function computeTaskBudget(input: TaskBudgetInput): number {
  const ctx = nonNeg(input?.modelCtx);
  const cap = nonNeg(input?.taskClassCap);
  const byCtx = ctx * MODEL_CTX_SHARE;
  if (cap <= 0) return Math.floor(byCtx);
  return Math.floor(Math.min(byCtx, cap));
}

/**
 * 按份额切分预算（纯函数）。
 *
 * **取整规则（写死在注释里，rr E1 逐槽核对）**：前四槽各自 `floor(b × 份额)`，
 * **尾差全部归 `evidence`**（`evidence = b − 其余四槽之和`）⇒ Σ槽位 **严格等于** b。
 * 尾差归 evidence 的理由：它是"按需拉取"的一栏（方案 §4.1.3「按需拉，不预载」），
 * 多给它几个 token 不会挤掉契约/规程；反过来若归契约，会让"不省"的槽位实际数值随取整漂移。
 */
export function allocateSlots(budget: number): SlotBudgets {
  const b = Math.floor(nonNeg(budget));
  const contract = Math.floor(b * SLOT_RATIOS.contract);
  const profile = Math.floor(b * SLOT_RATIOS.profile);
  const position = Math.floor(b * SLOT_RATIOS.position);
  const user = Math.floor(b * SLOT_RATIOS.user);
  const evidence = b - (contract + profile + position + user);
  return { contract, profile, position, user, evidence };
}

// ══════════════════════════════════════════════════════════════════
// 二、候选与槽位归属（三心词表只认 S1）
// ══════════════════════════════════════════════════════════════════

// `CENTER_SLOT` / `SOURCE_KIND_SLOT` / `isKnownCenter` 定义已移至 `injection-vocab.ts`
// （同一份定义，本文件重导出；见顶部 import）。

/**
 * 一条注入候选（检索四步的输入）。
 *
 * · `center` 可缺省：契约/证据不是"记忆"，不强行归三心；**声明了**就必须在 S1 词表内。
 * · `relevance / strength / freshness` **必填**：三者是方案 §4.1.3 的打分因子，
 *   本模块不替调用方猜（缺省 0.5 这类"中性值"会把"不知道"伪装成一个数——承 S1/M2-c 纪律）。
 * · `tokens` 可缺省：缺省按 `text` 字符数用唯一估算器折算。
 */
export interface InjectionCandidate {
  /** 记忆中心（可缺省；声明则必须在 S1 词表内）。 */
  center?: string | null;
  /** 作用域（项目 id / `global`）；配合 `allowedScopes` 做过滤。 */
  scope?: string | null;
  /** 显式槽位（缺省按 `source_kind` → 中心 → `evidence` 推导）。 */
  slot?: BillSlot;
  source_kind: string;
  source_id: string;
  /** 原文（用于 token 估算与同义去重）。 */
  text: string;
  /** 已估好的 token（缺省按 `estimateTokensFromChars(text.length)`）。 */
  tokens?: number;
  relevance: number;
  strength: number;
  freshness: number;
  /** 同义合并键（缺省按归一化文本）。 */
  dedupeKey?: string;
  /** 可点回原文的定位串（缺省 `source_kind:source_id`）。 */
  source_hint?: string;
}

/** 丢弃原因（方案 §4.1.3：`dropped` 必须带原因，否则无法复盘）。 */
export type DropReason = 'over-budget' | 'deduped' | 'filtered' | 'low-score';
export const DROP_REASONS: readonly DropReason[] = ['over-budget', 'deduped', 'filtered', 'low-score'];

/** 夹到 [0,1]；非数按 0（不编中性值）。 */
function clamp01(n: unknown): number {
  const v = typeof n === 'number' ? n : Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

/** 候选的 token（整数；先认显式值，否则按字符估）。 */
export function tokensOfCandidate(c: InjectionCandidate): number {
  const t = nonNeg(c?.tokens);
  if (t > 0) return Math.ceil(t);
  return estimateTokensFromChars(String(c?.text ?? '').length);
}

/** 候选归属的槽位（显式 → 来源类型 → 中心 → evidence 兜底；只有这一处推导）。 */
export function slotOfCandidate(c: InjectionCandidate): BillSlot {
  if (c?.slot && (BILL_SLOTS as readonly string[]).includes(c.slot)) return c.slot;
  const byKind = c?.source_kind ? SOURCE_KIND_SLOT[c.source_kind] : undefined;
  if (byKind) return byKind;
  if (isKnownCenter(c?.center)) return CENTER_SLOT[c.center];
  return 'evidence';
}

/** 可点回原文的定位串（`memory:<id>` / `file:<path>` / `contract:acceptance` …）。 */
export function sourceHintOf(c: InjectionCandidate): string {
  const hint = String(c?.source_hint ?? '').trim();
  if (hint) return hint;
  return `${c?.source_kind ?? 'unknown'}:${c?.source_id ?? 'unknown'}`;
}

/** 同义去重键：小写 + 去空白与常见标点（确定性，不依赖语言模型）。 */
export function dedupeKeyOf(c: InjectionCandidate): string {
  const explicit = String(c?.dedupeKey ?? '').trim();
  if (explicit) return explicit;
  return String(c?.text ?? '')
    .toLowerCase()
    .replace(/[\s，。、；：！？“”"'（）()【】[\],.;:!?]/g, '');
}

// ══════════════════════════════════════════════════════════════════
// 三、检索四步（方案 §4.1.3：「过滤 → 打分 → 去重 → 截断」顺序不可颠倒）
// ══════════════════════════════════════════════════════════════════

/** 一条被丢弃的候选 + 原因（四步的内部口径）。 */
export interface CandidateDrop {
  candidate: InjectionCandidate;
  reason: DropReason;
}

/** 打过分的候选（保留三个因子，供 `why` 说清楚"凭什么进"）。 */
export interface ScoredCandidate {
  candidate: InjectionCandidate;
  slot: BillSlot;
  score: number;
  relevance: number;
  strength: number;
  freshness: number;
}

export interface FilterOptions {
  /** 允许的作用域集合；缺省/空 ⇒ 不按作用域过滤（**不是**放行一切非法中心）。 */
  allowedScopes?: readonly string[] | null;
}

/**
 * 第①步 **过滤（中心/作用域）**——最便宜、必须最先做：
 *   · 空文本 / token ≤ 0 ⇒ `filtered`（没有内容的候选不该占用预算）；
 *   · 声明了 `center` 但不在 S1 词表 ⇒ `filtered`（禁止第二套中心词表混进来）；
 *   · `scope` 不在允许集合 ⇒ `filtered`（跨项目串味的第一道闸；`scope` 缺省视为全局）。
 *
 * 顺序的意义：先过滤再打分，**被过滤的高分项不会挤掉任何预算**——rr E2 用"relevance=1 但作用域不符"
 * 的候选把这条钉死。
 */
export function filterCandidates(
  candidates: readonly InjectionCandidate[],
  opts: FilterOptions = {},
): { kept: InjectionCandidate[]; dropped: CandidateDrop[] } {
  const allowed = Array.isArray(opts.allowedScopes) ? opts.allowedScopes.filter((s) => typeof s === 'string') : null;
  const kept: InjectionCandidate[] = [];
  const dropped: CandidateDrop[] = [];
  for (const c of candidates) {
    if (!c || tokensOfCandidate(c) <= 0) { dropped.push({ candidate: c, reason: 'filtered' }); continue; }
    if (c.center != null && !isKnownCenter(c.center)) { dropped.push({ candidate: c, reason: 'filtered' }); continue; }
    if (allowed && allowed.length > 0 && c.scope != null && !allowed.includes(String(c.scope))) {
      dropped.push({ candidate: c, reason: 'filtered' });
      continue;
    }
    kept.push(c);
  }
  return { kept, dropped };
}

export interface ScoreOptions {
  /** 低于该分即丢（`low-score`）；缺省 0 = 不设门（0 分仍保留，由截断决定去留）。 */
  minScore?: number;
}

/**
 * 第②步 **打分（相关性 × 记忆强度 × 新鲜度）**——方案 §4.1.3 原句。
 * 三个因子各自夹到 [0,1]；排序固定为：**分数降序 → 槽位序（契约先）→ source_id 升序**，
 * 即使全部同分也有确定次序（不靠 `Array.sort` 之外的偶然性，也不靠入参顺序）。
 */
export function scoreCandidates(
  candidates: readonly InjectionCandidate[],
  opts: ScoreOptions = {},
): { kept: ScoredCandidate[]; dropped: CandidateDrop[] } {
  const minScore = Number.isFinite(opts.minScore as number) ? Number(opts.minScore) : 0;
  const kept: ScoredCandidate[] = [];
  const dropped: CandidateDrop[] = [];
  for (const c of candidates) {
    const relevance = clamp01(c.relevance);
    const strength = clamp01(c.strength);
    const freshness = clamp01(c.freshness);
    const score = relevance * strength * freshness;
    if (score < minScore) { dropped.push({ candidate: c, reason: 'low-score' }); continue; }
    kept.push({ candidate: c, slot: slotOfCandidate(c), score, relevance, strength, freshness });
  }
  kept.sort((a, b) =>
    b.score - a.score
    || SLOT_INDEX[a.slot] - SLOT_INDEX[b.slot]
    || (a.candidate.source_id < b.candidate.source_id ? -1 : a.candidate.source_id > b.candidate.source_id ? 1 : 0),
  );
  return { kept, dropped };
}

/**
 * 第③步 **去重（同义合并）**——必须早于截断，否则"同一个意思"的两条会**各占一份预算**，
 * 账上还会把"被去重"误报成"被预算砍掉"（rr E2 用"低分但同义"的候选钉死：它的原因必须是 `deduped`）。
 * 同键保留**分数最高者**（输入通常已按分数降序；本函数仍按分数比较，不依赖入参顺序）。
 */
export function dedupeCandidates(scored: readonly ScoredCandidate[]): { kept: ScoredCandidate[]; dropped: CandidateDrop[] } {
  const kept: ScoredCandidate[] = [];
  const index = new Map<string, number>();
  const dropped: CandidateDrop[] = [];
  for (const s of scored) {
    const key = dedupeKeyOf(s.candidate);
    const at = index.get(key);
    if (at === undefined) {
      index.set(key, kept.length);
      kept.push(s);
      continue;
    }
    const incumbent = kept[at]!;
    if (s.score > incumbent.score) {
      // 后来者更强：换人，旧的那条记 deduped（同键只留一条）。
      kept[at] = s;
      dropped.push({ candidate: incumbent.candidate, reason: 'deduped' });
    } else {
      dropped.push({ candidate: s.candidate, reason: 'deduped' });
    }
  }
  return { kept, dropped };
}

export interface TruncateOptions {
  /** 各槽位预算；缺省 ⇒ 不按槽位卡（只用总预算）。 */
  slotBudgets?: SlotBudgets | null;
  /** 总预算（token）。 */
  totalBudget: number;
}

/** 入选一条（账单结构，见 §4.1.3 字段表）。 */
export interface InjectionBillItem {
  slot: BillSlot;
  source_kind: string;
  source_id: string;
  tokens: number;
  /** 入选理由（相关性分 / 强度 / 新鲜度 / 契约豁免）。 */
  why: string;
  /** 可点回原文：`memory:<id>` / `file:<path>` / `contract:acceptance` … */
  source_hint: string;
}

/** 被丢弃一条（**必须带 reason**，否则无法复盘——方案 §4.1.3 字段表 `dropped`）。 */
export interface InjectionDroppedItem {
  slot: BillSlot;
  source_kind: string;
  source_id: string;
  tokens: number;
  reason: DropReason;
  source_hint: string;
  /**
   * zx_20261204_8 S7「账」：原文副本句柄条目的原文口径（可选）。
   * `chars/bytes` 是**落盘原文的真实尺寸**；`tokens` 由 `chars÷4` **估**出（`inferred:true` +
   * `estimator` 写明估算器）——不把估算值标成真值，也不给它一个「账单」的名分。
   */
  chars?: number;
  bytes?: number;
  /** 该副本覆盖的被裁/被折叠条数（有则写，无则不编）。 */
  dropped?: number;
  inferred?: boolean;
  estimator?: string;
}

/** 入选理由文案（确定性、可核对；不含"很好看"这类无据评价）。 */
function whyOf(s: ScoredCandidate, extra?: string): string {
  const base = `相关 ${s.relevance.toFixed(2)} × 强度 ${s.strength.toFixed(2)} × 新鲜 ${s.freshness.toFixed(2)} = ${s.score.toFixed(4)}`;
  return extra ? `${base}；${extra}` : base;
}

/** 把内部候选转成账单条目（丢弃侧）。 */
function toDropped(c: InjectionCandidate, reason: DropReason): InjectionDroppedItem {
  return {
    slot: slotOfCandidate(c),
    source_kind: String(c?.source_kind ?? 'unknown'),
    source_id: String(c?.source_id ?? 'unknown'),
    tokens: tokensOfCandidate(c),
    reason,
    source_hint: sourceHintOf(c),
  };
}

/**
 * 第④步 **截断（超预算即停，并记账）**。
 *
 * 顺序：**契约先做且不受任何预算限制**（方案 §4.1.3「交付契约 20%——不省」），
 * 之后按 `profile → position → user → evidence` 逐槽累加；槽满即停（同槽后续一律 `over-budget`），
 * 总预算同样兜底。被停下的每一条都进 `dropped`（`reason='over-budget'`），一条不漏。
 *
 * ⚠ 契约豁免的代价是"总额可能超过预算"——这是**如实记账**：账上照样能看到契约花了多少，
 * 不以砍契约来凑预算（§5 S2「不做」）。
 */
export function truncateWithinBudget(
  scored: readonly ScoredCandidate[],
  opts: TruncateOptions,
): { selected: InjectionBillItem[]; dropped: InjectionDroppedItem[] } {
  const totalBudget = Math.floor(nonNeg(opts?.totalBudget));
  const slotBudgets = opts?.slotBudgets ?? null;
  // 槽位序 → 分数降序 → source_id 升序（确定性）
  const ordered = [...scored].sort((a, b) =>
    SLOT_INDEX[a.slot] - SLOT_INDEX[b.slot]
    || b.score - a.score
    || (a.candidate.source_id < b.candidate.source_id ? -1 : a.candidate.source_id > b.candidate.source_id ? 1 : 0),
  );

  const selected: InjectionBillItem[] = [];
  const dropped: InjectionDroppedItem[] = [];
  const usedPerSlot: SlotBudgets = { contract: 0, profile: 0, position: 0, user: 0, evidence: 0 };
  let usedTotal = 0;
  // 每槽是否已满：满后同槽后续不再尝试（"超预算即停"）
  const slotClosed: Record<BillSlot, boolean> = { contract: false, profile: false, position: false, user: false, evidence: false };

  for (const s of ordered) {
    const tokens = tokensOfCandidate(s.candidate);
    // ── 契约槽：永不被截断（先做且跳过一切预算判断） ──
    if (s.slot === 'contract') {
      usedPerSlot.contract += tokens;
      usedTotal += tokens;
      selected.push({
        slot: 'contract',
        source_kind: String(s.candidate.source_kind),
        source_id: String(s.candidate.source_id),
        tokens,
        why: whyOf(s, '契约槽豁免：交付契约不参与截断（方案 §4.1.3）'),
        source_hint: sourceHintOf(s.candidate),
      });
      continue;
    }
    if (slotClosed[s.slot]) { dropped.push(toDropped(s.candidate, 'over-budget')); continue; }
    const slotCap = slotBudgets ? slotBudgets[s.slot] : Number.POSITIVE_INFINITY;
    const overSlot = usedPerSlot[s.slot] + tokens > slotCap;
    const overTotal = usedTotal + tokens > totalBudget;
    if (overSlot || overTotal) {
      slotClosed[s.slot] = true;
      dropped.push(toDropped(s.candidate, 'over-budget'));
      continue;
    }
    usedPerSlot[s.slot] += tokens;
    usedTotal += tokens;
    selected.push({
      slot: s.slot,
      source_kind: String(s.candidate.source_kind),
      source_id: String(s.candidate.source_id),
      tokens,
      why: whyOf(s),
      source_hint: sourceHintOf(s.candidate),
    });
  }
  return { selected, dropped };
}

export interface SelectOptions extends FilterOptions, ScoreOptions {
  /** 各槽位预算（缺省不按槽卡，只用总预算）。 */
  slotBudgets?: SlotBudgets | null;
}

/**
 * 四步检索的**组合入口**（生产与 rr 共用这一份实现）：
 * `过滤 → 打分 → 去重 → 截断`，返回 `{ selected, dropped }`。
 *
 * 纯度：不读 db、不写 db、不取时钟、不改入参（`filterCandidates` 等只读 + 新对象回传）。
 * 四步都导出为独立函数，rr E2 才能对"谁先谁后"做可观测断言（而不是只能看最终结果猜）。
 */
export function selectWithinBudget(
  candidates: readonly InjectionCandidate[],
  budget: number,
  opts: SelectOptions = {},
): { selected: InjectionBillItem[]; dropped: InjectionDroppedItem[] } {
  const f = filterCandidates(candidates, { allowedScopes: opts.allowedScopes });
  const s = scoreCandidates(f.kept, { minScore: opts.minScore });
  const d = dedupeCandidates(s.kept);
  const t = truncateWithinBudget(d.kept, { slotBudgets: opts.slotBudgets ?? null, totalBudget: budget });
  return {
    selected: t.selected,
    dropped: [
      ...f.dropped.map((x) => toDropped(x.candidate, x.reason)),
      ...s.dropped.map((x) => toDropped(x.candidate, x.reason)),
      ...d.dropped.map((x) => toDropped(x.candidate, x.reason)),
      ...t.dropped,
    ],
  };
}

// ══════════════════════════════════════════════════════════════════
// 四、账单结构（方案 §4.1.3「注入账单字段」）
// ══════════════════════════════════════════════════════════════════

/** 账单里的估算口径（诚实标注：token 是估的，不是 provider 真值）。 */
export interface BillEstimate {
  method: 'chars/4';
  chars_per_token: number;
}

/**
 * **注入账单**（一条任务一份，界面可查——验收②）。
 * 字段与方案 §4.1.3 的字段表逐项对齐，一个不少：
 * `slot` / `source_kind` / `source_id` / `tokens` / `why` / `dropped`；
 * 另加 `source_hint`（可点回原文——验收③）、`slot_budgets`（分槽预算，便于核对截断是否按账走）、
 * `estimate`（估算口径）、`at`（生成时刻，由调用方传入）。
 */
export interface InjectionBill {
  taskId: string;
  /** 任务总预算（token）。 */
  budget: number;
  /** 各槽位预算（`allocateSlots` 的结果，Σ 严格等于 `budget`）。 */
  slot_budgets: SlotBudgets;
  slots: InjectionBillItem[];
  dropped: InjectionDroppedItem[];
  estimate: BillEstimate;
  at: string;
}

const ESTIMATE: BillEstimate = { method: 'chars/4', chars_per_token: TOKEN_CHARS_PER_UNIT };

export interface BuildInjectionBillInput {
  taskId: string;
  /** 预算：可直接给 token 数，也可给 `{modelCtx, taskClassCap}` 走公式。 */
  budget: TaskBudgetInput | number;
  candidates: readonly InjectionCandidate[];
  /** 生成时刻（ISO）；本模块不取时钟。 */
  at: string;
  allowedScopes?: readonly string[] | null;
  minScore?: number;
}

/** 由候选集生成完整账单（纯函数；rr E8 的 A/B 与未来调用方共用）。 */
export function buildInjectionBill(input: BuildInjectionBillInput): InjectionBill {
  const total = typeof input.budget === 'number'
    ? Math.floor(nonNeg(input.budget))
    : computeTaskBudget(input.budget);
  const slotBudgets = allocateSlots(total);
  const { selected, dropped } = selectWithinBudget(input.candidates, total, {
    allowedScopes: input.allowedScopes,
    minScore: input.minScore,
    slotBudgets,
  });
  return {
    taskId: input.taskId,
    budget: total,
    slot_budgets: slotBudgets,
    slots: selected,
    dropped,
    estimate: { ...ESTIMATE },
    at: input.at,
  };
}

/* ── 记忆块分段账 → 账单（接线处用；方案 §5.1 的"最小侵入点"） ────────── */

/**
 * 段名 → 槽位（**只此一处**）。
 *
 * ⚠ 为什么 `任务立志` / `任务关键约束` 归 `profile` 而不归 `contract`：
 * 它们是记忆管线**派生**出来的上下文（`buildMemoryContext` 产出），会被记忆预算整段省略；
 * 而契约槽的语义是"目标/验收/约束——**不省**"。若把可省略的段记成 contract，
 * "契约永不被截断"这条硬纪律就成了空话。**契约槽只认任务验收标准原文**（见 `contractText`）。
 */
export const SECTION_SLOT: Record<string, BillSlot> = {
  项目画像: 'profile',
  项目知识卡: 'profile',
  项目域知识: 'profile',
  领域包: 'profile',
  项目经验: 'profile',
  执行打法: 'profile',
  历史同类经验: 'profile',
  同类验收标准参考: 'profile',
  任务立志: 'profile',
  任务关键约束: 'profile',
};

/** `buildMemoryContext` 回传的逐段账（形状与 `segmentChars` 一致）。 */
export interface MemorySegmentFact {
  name: string;
  chars: number;
  kept: boolean;
}

export interface BuildBillFromMemoryContextInput {
  taskId: string;
  /** 任务验收标准原文（契约槽的唯一来源；空串 ⇒ 契约槽不放条目，不编）。 */
  contractText: string;
  /** 本 run 的真分段账（kept=true 入文；false 被记忆预算省略）。 */
  segments: readonly MemorySegmentFact[];
  modelCtx: number;
  taskClassCap: number;
  /** 生成时刻（ISO）。 */
  at: string;
  /** 契约条目的 source_id（缺省 `task:acceptance_criteria`）。 */
  contractSourceId?: string;
}

/**
 * 由 `buildMemoryContext` 的**真分段账**生成账单（接线处调用；纯函数）。
 *
 * 诚实口径：
 *   · `kept=true` 的段 = 真的进了上下文 ⇒ `slots`；`kept=false` = 真被记忆预算省略 ⇒ `dropped.over-budget`；
 *   · 段的 `relevance/strength/freshness` 在检索层已计入（`memory-select` 的分层与 `selectMemorySections`
 *     的段优先级），此处不二次打分，`why` 里写明"分段账"来源与字数（不编分数）；
 *   · 契约条目**永不被截断**（不参与任何预算判断），只在账上如实计 token。
 */
export function buildInjectionBillFromMemoryContext(input: BuildBillFromMemoryContextInput): InjectionBill {
  const total = computeTaskBudget({ modelCtx: input.modelCtx, taskClassCap: input.taskClassCap });
  const slotBudgets = allocateSlots(total);
  const items: InjectionBillItem[] = [];
  const dropped: InjectionDroppedItem[] = [];

  // 契约槽（唯一来源：任务验收标准原文）。空 ⇒ 不放条目（"没写验收标准"不伪装成"契约 0 token"）。
  const contractText = String(input.contractText ?? '');
  if (contractText.trim()) {
    items.push({
      slot: 'contract',
      source_kind: 'contract',
      source_id: input.contractSourceId ?? 'task:acceptance_criteria',
      tokens: estimateTokensFromChars(contractText.length),
      why: '契约槽豁免：任务验收标准原文，不参与截断（方案 §4.1.3 / §5 S2）',
      source_hint: 'contract:acceptance',
    });
  }

  for (const seg of input.segments ?? []) {
    const name = String(seg?.name ?? '');
    if (!name) continue;
    const chars = Math.max(0, Math.floor(nonNeg(seg?.chars)));
    const tokens = estimateTokensFromChars(chars);
    const slot = SECTION_SLOT[name] ?? 'evidence';
    const hint = `section:${name}`;
    if (seg.kept && tokens > 0) {
      items.push({
        slot,
        source_kind: 'memory_section',
        source_id: name,
        tokens,
        why: `分段账：buildMemoryContext 选入（段「${name}」，${chars} 字）`,
        source_hint: hint,
      });
    } else {
      dropped.push({
        slot,
        source_kind: 'memory_section',
        source_id: name,
        tokens,
        reason: 'over-budget',
        source_hint: hint,
      });
    }
  }

  // 按槽位序 → 体积降序排（确定性；契约恒在最前）。
  items.sort((a, b) => SLOT_INDEX[a.slot] - SLOT_INDEX[b.slot] || b.tokens - a.tokens || (a.source_id < b.source_id ? -1 : 1));
  dropped.sort((a, b) => SLOT_INDEX[a.slot] - SLOT_INDEX[b.slot] || b.tokens - a.tokens || (a.source_id < b.source_id ? -1 : 1));

  return {
    taskId: input.taskId,
    budget: total,
    slot_budgets: slotBudgets,
    slots: items,
    dropped,
    estimate: { ...ESTIMATE },
    at: String(input.at ?? ''),
  };
}

// ══════════════════════════════════════════════════════════════════
// 五、落库与读回（沿用 `context_json` 的既有列写法，**不新建表**）
// ══════════════════════════════════════════════════════════════════

/** 账单在 `context_json` 里的键名（唯一一处；界面/调用方不手抄）。 */
export const INJECTION_BILL_CONTEXT_KEY = 'injection_bill';

function rawCtxToString(rawCtx: unknown): string | null {
  if (rawCtx == null) return null;
  if (Buffer.isBuffer(rawCtx)) return rawCtx.toString('utf-8');
  if (typeof rawCtx === 'string') return rawCtx;
  return null;
}

/**
 * 把账单**只合并**进 `context_json.injection_bill`（纯函数，不改库）。
 *
 * 纪律（承 S3 `mergeDispatchDecision`）：只覆盖这一个键，兄弟键逐字节保留；
 * 解析失败/空 ⇒ 以 `{ injection_bill }` 起新对象并带 `_parse_error`，不假装原内容为空。
 */
export function mergeInjectionBill(rawCtx: unknown, bill: InjectionBill): { json: string; parsed: boolean } {
  const s = rawCtxToString(rawCtx) ?? '';
  let obj: Record<string, unknown> = {};
  let parsed = true;
  if (s.trim()) {
    try {
      const o: unknown = JSON.parse(s);
      if (o && typeof o === 'object' && !Array.isArray(o)) obj = o as Record<string, unknown>;
      else parsed = false;
    } catch { parsed = false; }
  }
  obj[INJECTION_BILL_CONTEXT_KEY] = bill;
  if (!parsed) obj._parse_error = true;
  return { json: JSON.stringify(obj), parsed };
}

/**
 * 落库（读-合并-写一处；**永不抛**，失败返回 `false` 交由调用方按 best-effort 处置）。
 * 任务行不存在 ⇒ `false`（没行可写，不凭空建行）。
 */
export function persistInjectionBill(db: Database.Database, taskId: string, bill: InjectionBill): boolean {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: unknown } | undefined;
    if (!row) return false;
    // zx_20261216_4 S3「步级上下文瘦身」：新 run 重写账单时**续写**既有步级归因（同一账单键的兄弟字段，不因换 run 断链）。
    const prevSteps = readStepAttribution(row.context_json);
    const nextBill: InjectionBill = prevSteps.length > 0
      ? ({ ...bill, [STEP_ATTRIBUTION_FIELD]: prevSteps } as InjectionBill)
      : bill;
    const { json } = mergeInjectionBill(row.context_json, nextBill);
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(json, taskId);
    return true;
  } catch {
    return false;
  }
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

// ══════════════════════════════════════════════════════════════════
// 五之二、句柄入账（zx_20261204_8 S7）
// ══════════════════════════════════════════════════════════════════

/** 句柄条目的 `source_kind`（账单卡按它 + `source_hint` 前缀分辨「原文副本」）。 */
export const CONTEXT_HANDLE_SOURCE_KIND = 'context_payload';

/** 一条待入账的原文副本句柄（由装配侧回传：handle 永驻、chars/bytes 是落盘原文的真实尺寸）。 */
export interface BillContextHandleInput {
  handle: string;
  chars: number;
  bytes?: number;
  /** 该副本覆盖了多少条被裁/被折叠的对话（有则写进 `why`；无则不编）。 */
  dropped?: number;
}

/**
 * 把原文副本句柄**并入账单的 `dropped` 侧**（纯函数，不改库、不取时钟）。
 *
 * 为什么进 `dropped` 而不是 `slots`：句柄对应的正文**没有进上下文**（正是被裁掉的那段），
 * 记进「入选」会让账面把「省下来的」说成「送进模型的」——那就是虚报。`reason='over-budget'`
 * 即真实原因（历史尾部超预算被裁），与预算器的口径同一个词。
 *
 * 四条硬口径（回归逐条断言）：
 *   ① 句柄归一化后为空 / `chars<=0` ⇒ **不写行**（没有原文就没有省账，宁缺不吹）；
 *   ② 同一句柄（同 `source_hint`）已在账单里 ⇒ 不重复追加（幂等）；
 *   ③ `tokens` 一律 `chars÷4` **估**出，且带 `inferred:true` + `estimator`（估算器名）；
 *   ④ 账单本身没有 `slots/dropped` 结构 ⇒ 原样返回、`attached:0`（不凭空造一份空账）。
 */
export function withContextHandles(
  bill: InjectionBill,
  handles: readonly BillContextHandleInput[],
): { bill: InjectionBill; attached: number } {
  if (!bill || !Array.isArray(bill.slots) || !Array.isArray(bill.dropped)) return { bill, attached: 0 };
  const seen = new Set<string>();
  for (const it of bill.dropped) if (typeof it?.source_hint === 'string') seen.add(it.source_hint);
  for (const it of bill.slots) if (typeof it?.source_hint === 'string') seen.add(it.source_hint);

  const added: InjectionDroppedItem[] = [];
  for (const h of handles ?? []) {
    const handle = normalizeContextPayloadHandle(h?.handle);
    const chars = Math.floor(Number(h?.chars));
    if (!handle || !Number.isFinite(chars) || chars <= 0) continue;
    const hint = `${CONTEXT_PAYLOAD_HANDLE_PREFIX}${handle}`;
    if (seen.has(hint)) continue;
    seen.add(hint);
    const tokens = estimateTokensFromChars(chars);
    if (tokens <= 0) continue;
    const bytes = Number(h?.bytes);
    const dropped = Number(h?.dropped);
    const item: InjectionDroppedItem = {
      slot: 'evidence',
      source_kind: CONTEXT_HANDLE_SOURCE_KIND,
      source_id: handle,
      tokens,
      reason: 'over-budget',
      source_hint: hint,
      chars,
      inferred: true,
      estimator: `chars÷${TOKEN_CHARS_PER_UNIT}（core/token-estimate.ts）`,
    } as InjectionDroppedItem;
    if (Number.isFinite(bytes) && bytes > 0) item.bytes = Math.floor(bytes);
    if (Number.isFinite(dropped) && dropped > 0) item.dropped = Math.floor(dropped);
    added.push(item);
  }
  if (added.length === 0) return { bill, attached: 0 };
  // 排序：与既有 dropped 同序（槽位序 → 体积降序 → source_id 升序），确定性。
  const dropped = [...bill.dropped, ...added].sort(
    (a, b) => SLOT_INDEX[a.slot] - SLOT_INDEX[b.slot] || b.tokens - a.tokens || (a.source_id < b.source_id ? -1 : a.source_id > b.source_id ? 1 : 0),
  );
  return { bill: { ...bill, dropped }, attached: added.length };
}

/**
 * 落库：读-合并-写（**永不抛**），返回本次新入账的句柄条数。
 *
 * 任务行不存在 / 还没有账单 / JSON 坏了 ⇒ `0`（不算失败，也**不造账单**）。
 */
export function persistInjectionContextHandles(
  db: Database.Database,
  taskId: string,
  handles: readonly BillContextHandleInput[],
): number {
  try {
    if (!Array.isArray(handles) || handles.length === 0) return 0;
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: unknown } | undefined;
    if (!row) return 0;
    const bill = readInjectionBill(row.context_json);
    if (!bill) return 0;
    const { bill: next, attached } = withContextHandles(bill, handles);
    if (attached === 0) return 0;
    const { json } = mergeInjectionBill(row.context_json, next);
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(json, taskId);
    return attached;
  } catch {
    return 0;
  }
}

/**
 * 校验一条入选（形状不全 ⇒ 账单整体作废，返回 null——"缺字段"与"没账单"都按未记录处置，
 * 不把半份账单画成完整账单）。
 */
function sanitizeItem(raw: unknown): InjectionBillItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.slot !== 'string' || !(BILL_SLOTS as readonly string[]).includes(o.slot)) return null;
  if (typeof o.source_kind !== 'string' || typeof o.source_id !== 'string') return null;
  if (!isFiniteNumber(o.tokens) || o.tokens < 0) return null;
  if (typeof o.why !== 'string' || typeof o.source_hint !== 'string') return null;
  return o as unknown as InjectionBillItem;
}

function sanitizeDropped(raw: unknown): InjectionDroppedItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.slot !== 'string' || !(BILL_SLOTS as readonly string[]).includes(o.slot)) return null;
  if (typeof o.source_kind !== 'string' || typeof o.source_id !== 'string') return null;
  if (!isFiniteNumber(o.tokens)) return null;
  if (typeof o.reason !== 'string' || !(DROP_REASONS as readonly string[]).includes(o.reason)) return null;
  if (typeof o.source_hint !== 'string') return null;
  return o as unknown as InjectionDroppedItem;
}

/** 校验 `slot_budgets` 五槽齐备且都是非负有限数。 */
function sanitizeSlotBudgets(raw: unknown): SlotBudgets | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  for (const slot of BILL_SLOTS) {
    if (!isFiniteNumber(o[slot]) || (o[slot] as number) < 0) return null;
  }
  return o as unknown as SlotBudgets;
}

/**
 * 从 `wa_tasks.context_json`（字符串/Buffer）**读回账单**——验收②「每任务账单可查率」的读口。
 *
 * 返回 `null`（而不是抛错）的四种情形，各自含义如实分开：
 *   · 入参为空 / 空串 ⇒ 任务还没有 context（未记录）；
 *   · JSON 坏了 ⇒ 坏数据（不冒充"没记录"）；
 *   · 没有 `injection_bill` 键 ⇒ 这一 run 没生成账单；
 *   · 形状不全（缺 taskId/budget/slots/dropped/slot_budgets/estimate/at 或条目字段缺）⇒ 半份账单，整体作废。
 */
export function readInjectionBill(rawCtx: unknown): InjectionBill | null {
  const s = rawCtxToString(rawCtx);
  if (s == null || !s.trim()) return null;
  let obj: unknown;
  try { obj = JSON.parse(s); } catch { return null; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const billRaw = (obj as Record<string, unknown>)[INJECTION_BILL_CONTEXT_KEY];
  if (!billRaw || typeof billRaw !== 'object' || Array.isArray(billRaw)) return null;
  const b = billRaw as Record<string, unknown>;
  if (typeof b.taskId !== 'string' || !b.taskId) return null;
  if (!isFiniteNumber(b.budget) || b.budget < 0) return null;
  if (!sanitizeSlotBudgets(b.slot_budgets)) return null;
  if (!Array.isArray(b.slots) || !Array.isArray(b.dropped)) return null;
  if (!b.estimate || typeof b.estimate !== 'object') return null;
  const est = b.estimate as Record<string, unknown>;
  if (est.method !== 'chars/4' || !isFiniteNumber(est.chars_per_token)) return null;
  if (typeof b.at !== 'string') return null;
  for (const it of b.slots) { if (!sanitizeItem(it)) return null; }
  for (const it of b.dropped) { if (!sanitizeDropped(it)) return null; }
  // 形状校验通过后**原样返回**（保留原键序/数值，往返读写逐字节可比）。
  return b as unknown as InjectionBill;
}

// ══════════════════════════════════════════════════════════════════
// 六、步级归因（zx_20261216_4 S3「步级上下文瘦身」）
// ══════════════════════════════════════════════════════════════════
//
// 病根（本轮实测）：单步 promptTokens 从 27,989 涨到 92,313——总量看得到，**涨在哪一源**看不到：
//   `execution_metrics.token_breakdown` 只有收口一份静态七源账，而 `tool_fold` 因接线断链恒报 `off`。
// 治法（不新建表、不另造注入器）：每步在既有 `context_json.injection_bill.step_attribution`
//   （同一账单键的兄弟字段）追加一行——五源（tools/history/memory/knowledge/output）字符·token·占比
//   ＋折叠命中（工具结果折叠 + 入口折叠，本步增量与累计快照）；收口时 `execution_metrics.token_breakdown.step_attribution`
//   取末行汇总（`summarizeStepAttribution`，由 exec-metrics 的 `writeExecutionMetrics` 挂上）。
// 口径一律复用：token = `estimateTokensFromChars`（chars÷4，与账单同一把尺）；五源名与
//   `token-ledger.TOKEN_SOURCES` 同名同义（子集，不另立词表）。

/** 步级归因在 `injection_bill` 里的字段名（唯一一处；读方不手抄）。 */
export const STEP_ATTRIBUTION_FIELD = 'step_attribution';

/** 步级归因行上限（滑窗，防长任务把 `context_json` 撑大）。 */
export const STEP_ATTRIBUTION_MAX_ROWS = 120;

/** 步级归因的五个源（`token-ledger.TOKEN_SOURCES` 的子集，名字逐字相同）。 */
export const STEP_ATTRIBUTION_SOURCES = ['tools', 'history', 'memory', 'knowledge', 'output'] as const;
export type StepAttributionSource = (typeof STEP_ATTRIBUTION_SOURCES)[number];
export type StepAttributionCounts = Record<StepAttributionSource, number>;

/** 折叠命中快照（工具结果折叠 `tool-result-fold-wire` ＋ 入口折叠 `entry-fold-run` 两本账合成一行）。 */
export interface StepFoldSnapshot {
  /** 工具结果折叠：可折工具调用次数。 */
  toolCalls: number;
  /** 工具结果折叠：真折（`shadow` 下为「若开启将折」）次数。 */
  toolFoldedCalls: number;
  /** 工具结果折叠：原始字符合计。 */
  toolRawChars: number;
  /** 工具结果折叠：折叠后字符合计（`shadow` 下为「若开启将折」的文本长度）。 */
  toolFoldedChars: number;
  /** 入口折叠：命中折叠的条数（`shadow` 下为「若开启将折」）。 */
  entryFolded: number;
  /** 入口折叠：真替换的条数（只有 `on` 才 > 0）。 */
  entryApplied: number;
  /** 入口折叠：折掉的字符数（`shadow` 下为「若开启将省」）。 */
  entryFoldedChars: number;
}

/** 全 0 的折叠快照（没有折叠账时用它，读方不必判 `undefined`）。 */
export function emptyStepFoldSnapshot(): StepFoldSnapshot {
  return { toolCalls: 0, toolFoldedCalls: 0, toolRawChars: 0, toolFoldedChars: 0, entryFolded: 0, entryApplied: 0, entryFoldedChars: 0 };
}

/** 一步的上下文归因行（`injection_bill.step_attribution[]` 的一条）。 */
export interface StepAttributionRow {
  /** 步号（`computeStepsTotal(stepsTotalBase, stepCount)` 口径，与 `task.step_finished.step` 同源）。 */
  step: number;
  /** 本步 provider 实测 promptTokens（usage 缺席时为字符估，并如实标 `promptEstimated`）。 */
  promptTokens: number;
  promptEstimated: boolean;
  /** 五源字符数（非负整数）。 */
  chars: StepAttributionCounts;
  /** 五源 token（`estimateTokensFromChars`，与账单同一把尺）。 */
  tokens: StepAttributionCounts;
  /** 五源占比（0..1，四位小数；五源 token 之和为 0 ⇒ 全 0，不编）。 */
  share: StepAttributionCounts;
  /** 本步折叠命中（对上一行 `foldTotal` 的增量）。 */
  fold: StepFoldSnapshot;
  /** 至本步的折叠累计快照（末行即本 run 折叠总账）。 */
  foldTotal: StepFoldSnapshot;
  /** 生成时刻（ISO）。 */
  at: string;
  /** zx_20261219_2 S4：本步 messages 的按来源账（真实形状；旧行缺此键）。 */
  sources?: StepContextSummary;
  /** zx_20261219_3 S4：本步输出是否被 length 截断（true 才在场；旧行缺键=未截断）。 */
  outputTruncated?: boolean;
}

export interface BuildStepAttributionInput {
  step: number;
  promptTokens: number;
  promptEstimated?: boolean;
  /** 装配期七源字符账（`context_watermark.token_breakdown.chars`）；缺 ⇒ 五源全 0（不编）。 */
  ledgerChars?: Partial<Record<string, number>> | null;
  /** 装配期消息字符之和（七源里除 tools/output）；缺/0 ⇒ 不推 run 内增长（不编）。 */
  assembledMsgChars?: number;
  /** 本步当前上下文消息字符（`ctxAssembledChars`）；超出装配基线的差额计入 history（回放变长）。 */
  ctxChars?: number;
  /** 累计完成 token（→ output 字符，公式与 `buildTokenBreakdown` 同一处）。 */
  completionTokens?: number;
  /** zx_20261219_2 S4：本步 messages 按来源统计（由 `summarizeStepMessages` 给；缺省 ⇒ 不写 `sources` 键）。 */
  sources?: StepContextSummary | null;
  /** zx_20261219_3 S4：本步输出被 length 截断（true 才写该键）。 */
  outputTruncated?: boolean;
  at: string;
}

/** 非负整数取数（负数/NaN/Infinity/缺省 ⇒ 0）。 */
function nonNegFloor(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** 装配期消息字符之和（七源里除 `tools` / `output` 的其余五源）——`ctxAssembledChars` 的同口径基线。 */
export function assembledMsgCharsOf(ledgerChars: Partial<Record<string, number>> | null | undefined): number {
  const lc = (ledgerChars ?? {}) as Record<string, unknown>;
  return nonNegFloor(lc.system) + nonNegFloor(lc.memory) + nonNegFloor(lc.knowledge) + nonNegFloor(lc.history) + nonNegFloor(lc.user);
}

/**
 * 纯函数：造一行的五源字符 / token / 占比（不读库、不取时钟）。
 *
 * · `history` = 装配期回放 + 本 run 内上下文增长（`ctxChars − assembledMsgChars`，两者都 > 0 才计）；
 * · `output` = 累计完成 token × `TOKEN_CHARS_PER_UNIT`（与收口 `token_breakdown` 的 output 同公式）；
 * · 缺账（`ledgerChars` 缺席）⇒ 对应源记 0，方向不猜（不编）。
 */
export function buildStepAttributionRow(input: BuildStepAttributionInput): StepAttributionRow {
  const lc = (input.ledgerChars ?? {}) as Record<string, unknown>;
  const ctxChars = nonNegFloor(input.ctxChars);
  const baseMsgChars = nonNegFloor(input.assembledMsgChars);
  const growth = baseMsgChars > 0 && ctxChars > baseMsgChars ? ctxChars - baseMsgChars : 0;
  const outputChars = Math.max(0, Math.round(Number(input.completionTokens) || 0)) * TOKEN_CHARS_PER_UNIT;
  const chars: StepAttributionCounts = {
    tools: nonNegFloor(lc.tools),
    history: nonNegFloor(lc.history) + growth,
    memory: nonNegFloor(lc.memory),
    knowledge: nonNegFloor(lc.knowledge),
    output: outputChars,
  };
  const tokens = {} as StepAttributionCounts;
  for (const s of STEP_ATTRIBUTION_SOURCES) tokens[s] = estimateTokensFromChars(chars[s]);
  const total = STEP_ATTRIBUTION_SOURCES.reduce((n, s) => n + tokens[s], 0);
  const share = {} as StepAttributionCounts;
  for (const s of STEP_ATTRIBUTION_SOURCES) share[s] = total > 0 ? Math.round((tokens[s] / total) * 10000) / 10000 : 0;
  return {
    step: nonNegFloor(input.step),
    promptTokens: nonNegFloor(input.promptTokens),
    promptEstimated: input.promptEstimated === true,
    chars,
    tokens,
    share,
    fold: emptyStepFoldSnapshot(),
    foldTotal: emptyStepFoldSnapshot(),
    at: String(input.at ?? ''),
    ...(input.sources ? { sources: input.sources } : {}),
    ...(input.outputTruncated === true ? { outputTruncated: true } : {}),
  };
}

/**
 * 本步折叠增量：`total − prev`（逐字段非负）。
 * `prev` 缺失或本 run 重置过计数器（任一字段小于 prev）⇒ 以全 0 为基线（新 run 的累计本来就是从 0 起）。
 */
export function stepFoldDeltaOf(total: StepFoldSnapshot, prev: StepFoldSnapshot | null): StepFoldSnapshot {
  const fields = Object.keys(emptyStepFoldSnapshot()) as Array<keyof StepFoldSnapshot>;
  const t = { ...emptyStepFoldSnapshot(), ...(total ?? {}) } as StepFoldSnapshot;
  const p = prev ? ({ ...emptyStepFoldSnapshot(), ...prev } as StepFoldSnapshot) : null;
  const reset = !p || fields.some((k) => Number(t[k]) < Number(p[k]));
  const out = emptyStepFoldSnapshot();
  for (const k of fields) {
    const v = reset ? Number(t[k]) : Number(t[k]) - Number(p[k]);
    out[k] = Number.isFinite(v) && v > 0 ? v : 0;
  }
  return out;
}

export interface RecordStepAttributionInput extends Omit<BuildStepAttributionInput, 'at'> {
  db: Database.Database;
  taskId: string;
  /** 至本步的折叠累计快照（由 `stepFoldSnapshotOf(tools)` 给）；缺 ⇒ 全 0。 */
  foldTotal?: StepFoldSnapshot;
  /** 显式给的装配期七源字符账（缺 ⇒ 读 `context_watermark.token_breakdown.chars`）。 */
  ledgerChars?: Partial<Record<string, number>> | null;
  /** 生成时刻（缺省取当前时刻——写库函数可取时钟，纯函数 `buildStepAttributionRow` 不取）。 */
  at?: string;
}

/**
 * 落库：把本步归因行追加进 `context_json.injection_bill.step_attribution`（读-合并-写，只改这一键的兄弟字段）。
 *
 * 纪律：
 *   · 任务行/账单不存在 ⇒ `false`，不凭空造账单（同 `persistInjectionContextHandles` 的既有纪律）；
 *   · **永不抛**（失败返回 `false`，调用方 best-effort）；
 *   · 只追加，不重写既有行；超过 `STEP_ATTRIBUTION_MAX_ROWS` 丢最旧（滑窗）。
 */
export function recordStepAttribution(input: RecordStepAttributionInput): boolean {
  try {
    const row = input.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(input.taskId) as { context_json?: unknown } | undefined;
    if (!row) return false;
    const s = rawCtxToString(row.context_json) ?? '';
    let obj: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(s.trim() ? s : '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
      obj = parsed as Record<string, unknown>;
    } catch { return false; }
    const billRaw = obj[INJECTION_BILL_CONTEXT_KEY];
    if (!billRaw || typeof billRaw !== 'object' || Array.isArray(billRaw)) return false;
    const bill = billRaw as Record<string, unknown>;
    const wm = obj.context_watermark as { token_breakdown?: { chars?: Record<string, number> } } | undefined;
    const ledgerChars = input.ledgerChars ?? wm?.token_breakdown?.chars ?? null;
    const foldTotal: StepFoldSnapshot = { ...emptyStepFoldSnapshot(), ...(input.foldTotal ?? {}) };
    const prevRows = Array.isArray(bill[STEP_ATTRIBUTION_FIELD]) ? (bill[STEP_ATTRIBUTION_FIELD] as StepAttributionRow[]) : [];
    const prevTotal = prevRows.length > 0 ? (prevRows[prevRows.length - 1]?.foldTotal ?? null) : null;
    const built = buildStepAttributionRow({
      step: input.step,
      promptTokens: input.promptTokens,
      promptEstimated: input.promptEstimated,
      ledgerChars,
      assembledMsgChars: assembledMsgCharsOf(ledgerChars),
      ctxChars: input.ctxChars,
      completionTokens: input.completionTokens,
      sources: input.sources ?? null,
      outputTruncated: input.outputTruncated === true,
      at: input.at ?? new Date().toISOString(),
    });
    const nextRow: StepAttributionRow = { ...built, fold: stepFoldDeltaOf(foldTotal, prevTotal), foldTotal };
    bill[STEP_ATTRIBUTION_FIELD] = [...prevRows, nextRow].slice(-STEP_ATTRIBUTION_MAX_ROWS);
    input.db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(obj), input.taskId);
    return true;
  } catch {
    return false;
  }
}

/** 从**已解析的** `context_json` 对象取归因行（收口汇总用；与 `readStepAttribution` 同一判断）。 */
export function stepAttributionRowsOf(ctx: unknown): StepAttributionRow[] {
  if (!ctx || typeof ctx !== 'object' || Array.isArray(ctx)) return [];
  const bill = (ctx as Record<string, unknown>)[INJECTION_BILL_CONTEXT_KEY];
  if (!bill || typeof bill !== 'object' || Array.isArray(bill)) return [];
  const rows = (bill as Record<string, unknown>)[STEP_ATTRIBUTION_FIELD];
  return Array.isArray(rows) ? (rows as StepAttributionRow[]) : [];
}

/** 从账上读步级归因行（`injection_bill.step_attribution`）——读方（收口汇总 / rr）共用；没有 ⇒ `[]`。 */
export function readStepAttribution(rawCtx: unknown): StepAttributionRow[] {
  // 已解析的 context 对象直接读（与字符串/Buffer 同判）。
  if (rawCtx && typeof rawCtx === 'object' && !Buffer.isBuffer(rawCtx)) return stepAttributionRowsOf(rawCtx);
  const s = rawCtxToString(rawCtx);
  if (!s || !s.trim()) return [];
  try { return stepAttributionRowsOf(JSON.parse(s)); } catch { return []; }
}

/** 收口汇总（挂 `execution_metrics.token_breakdown.step_attribution`）：首/末/峰值 promptTokens + 末行占比与折叠总账。 */
export interface StepAttributionSummary {
  /** 有归因行的步数。 */
  steps: number;
  firstPromptTokens: number;
  lastPromptTokens: number;
  peakPromptTokens: number;
  /** 末行五源占比（当前上下文构成）。 */
  share: StepAttributionCounts;
  /** 末行折叠累计快照（本 run 折叠总账）。 */
  fold: StepFoldSnapshot;
  /** zx_20261219_2 S4：首行/峰值步的按来源账（有 `sources` 的行才给；旧行 ⇒ 不出现该键）。 */
  firstSources?: StepContextSummary;
  peakSources?: StepContextSummary;
}

/** 从归因行求汇总（纯函数）；没有行 / 形状不对 ⇒ `null`（不编）。 */
export function summarizeStepAttribution(rows: unknown): StepAttributionSummary | null {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const valid = rows.filter(
    (r): r is StepAttributionRow => !!r && typeof r === 'object' && Number.isFinite(Number((r as StepAttributionRow).promptTokens)),
  );
  if (valid.length === 0) return null;
  const prompts = valid.map((r) => Number(r.promptTokens) || 0);
  const last = valid[valid.length - 1]!;
  const share = {} as StepAttributionCounts;
  const lastShare = (last.share ?? {}) as Record<string, unknown>;
  for (const s of STEP_ATTRIBUTION_SOURCES) share[s] = Number(lastShare[s]) || 0;
  let peakIdx = 0;
  for (let i = 1; i < prompts.length; i++) if (prompts[i]! > prompts[peakIdx]!) peakIdx = i;
  const firstSources = valid.find((r) => r.sources && typeof r.sources === 'object')?.sources;
  const peakSources = valid[peakIdx]?.sources && typeof valid[peakIdx]!.sources === 'object' ? valid[peakIdx]!.sources : undefined;
  return {
    steps: valid.length,
    firstPromptTokens: prompts[0]!,
    lastPromptTokens: prompts[prompts.length - 1]!,
    peakPromptTokens: Math.max(...prompts),
    share,
    fold: { ...emptyStepFoldSnapshot(), ...(last.foldTotal ?? {}) },
    ...(firstSources ? { firstSources } : {}),
    ...(peakSources ? { peakSources } : {}),
  };
}
