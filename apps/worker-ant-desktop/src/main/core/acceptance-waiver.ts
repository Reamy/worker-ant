/**
 * zx_20261118_2 M5「豁」：**用户逐条豁免验收**的纯判据（零依赖，rr 可直跑）。
 *
 * 病根（真库 S3）：`a7fbd7e0` 的验收条 3 是「提交包含 backend/ 修复代码与方案文件变更」，
 * 但 `plans/` 不在任何 git 仓内——这条**任何模型都做不到**。`finalize_task` 按合取条件拒收
 * （`验收标准未达成（1 项），请补齐后再 finalize`），用户只能在 GUI 手动「标记完成」，
 * 而那条路**记不下"豁免了哪一条、为什么"**。
 *
 * 本模块只做一件事：把用户写下的豁免**按 criterion 逐字**套到 failed 条目上——
 *   · 只对 `passed === false` 的条目生效（已通过的条目上写豁免，记 `unmatched`，不静默）；
 *   · **不改 `passed`**（不把拒收伪造成通过），只加 `waived: true`；
 *   · 未匹配的豁免原样回传，供调用方如实报"这条豁免没落到任何未达项上"。
 *
 * 写口只开**人**的两条路径（`zx_20261124_3` 批3 起）：GUI 按钮 `task:waiveAcceptance`，
 * 以及 `task:resume` / `task:respond` 里用户的**明确跳过回复**（`parseWaiverReply` 认词）。
 * `finalize_task` 工具**不提供**豁免参数，引擎只读账上已有豁免——agent 不能自己给自己发豁免。
 */

/** 一条用户裁定（落 `context_json.acceptance_waiver.items[]`）。 */
export interface AcceptanceWaiverItem {
  /** 与 `acceptance_check.failed[].criterion` 逐字匹配 */
  criterion: string;
  /** 必填——豁免是"人担了这条"，理由必须留痕 */
  reason: string;
  by: 'user';
  /** ISO 时刻 */
  at: string;
}

/** 可被豁免的最小条目形状（结构类型，不 import acceptance-check，避免类型环）。 */
export interface WaivableCheck {
  criterion?: string;
  passed?: boolean;
  waived?: boolean;
}

export interface WaiverApplication<T extends WaivableCheck> {
  /** 套用后的条目（命中的 failed 条目带 `waived: true`；其余原样） */
  checks: T[];
  /** 真落到 failed 条目上的豁免 */
  waived: AcceptanceWaiverItem[];
  /** 没落到任何未达项上的豁免（已通过 / 已不存在 / 文本不一致）——不得静默 */
  unmatched: AcceptanceWaiverItem[];
}

/** 把用户豁免套到条目上。纯函数：不改入参、不写库、不抛。 */
export function applyAcceptanceWaivers<T extends WaivableCheck>(
  checks: readonly T[],
  waivers: readonly AcceptanceWaiverItem[],
): WaiverApplication<T> {
  const byCriterion = new Map<string, AcceptanceWaiverItem>();
  for (const w of waivers) {
    const key = String(w.criterion ?? '').trim();
    if (key && !byCriterion.has(key)) byCriterion.set(key, w);
  }
  const matched = new Set<string>();
  const out = checks.map((c) => {
    const key = String(c.criterion ?? '').trim();
    const w = byCriterion.get(key);
    if (w && c.passed === false) {
      matched.add(key);
      return { ...c, waived: true } as T;
    }
    return c;
  });
  const waived: AcceptanceWaiverItem[] = [];
  const unmatched: AcceptanceWaiverItem[] = [];
  for (const w of waivers) {
    (matched.has(String(w.criterion ?? '').trim()) ? waived : unmatched).push(w);
  }
  return { checks: out, waived, unmatched };
}

/**
 * 从任务 `context_json` 读豁免清单（只读、容忍脏数据）。
 * 坏 JSON / 缺键 / 条目缺 criterion 或 reason 一律跳过——不拿半条豁免去放行。
 */
export function readAcceptanceWaivers(ctx: Record<string, unknown> | null | undefined): AcceptanceWaiverItem[] {
  const raw = (ctx ?? {}).acceptance_waiver as { items?: unknown } | undefined;
  if (!raw || !Array.isArray(raw.items)) return [];
  const out: AcceptanceWaiverItem[] = [];
  for (const it of raw.items) {
    if (!it || typeof it !== 'object') continue;
    const o = it as Record<string, unknown>;
    const criterion = typeof o.criterion === 'string' ? o.criterion.trim() : '';
    const reason = typeof o.reason === 'string' ? o.reason.trim() : '';
    if (!criterion || !reason) continue;
    out.push({
      criterion,
      reason,
      by: 'user',
      at: typeof o.at === 'string' ? o.at : '',
    });
  }
  return out;
}

/**
 * zx_20261127_2 B4「豁」：**未豁免的未达判据**——人工收口与父任务放行的同一把尺。
 *
 * 判据（与 `children-gate.isUnmetCompleted` 原逻辑一致）：
 *   · `acceptance_check.failed[]` 中 `waived !== true`，且其 `criterion` 不在 `acceptance_waiver.items[]`；
 *   · 空 criterion **保留**（旧逻辑对空串也算未豁免），由展示层写成「（未命名判据）」；
 *   · 坏 ctx / 无 `failed` / `no_criteria` ⇒ []（读不到不等于有未达）。
 */
export function unwaivedFailedCriteria(ctx: Record<string, unknown> | null | undefined): string[] {
  if (!ctx || typeof ctx !== 'object') return [];
  const acc = ctx.acceptance_check;
  if (!acc || typeof acc !== 'object') return [];
  const failed = Array.isArray((acc as { failed?: unknown }).failed)
    ? (acc as { failed: Array<Record<string, unknown>> }).failed
    : [];
  if (failed.length === 0) return [];
  const waiver = ctx.acceptance_waiver;
  const items = waiver && typeof waiver === 'object' && Array.isArray((waiver as { items?: unknown }).items)
    ? (waiver as { items: Array<Record<string, unknown>> }).items
    : [];
  const waived = new Set(items.map((i) => String(i?.criterion ?? '').trim()).filter(Boolean));
  return failed
    .filter((f) => f && f.waived !== true)
    .map((f) => String(f.criterion ?? '').trim())
    .filter((c) => !c || !waived.has(c)); // 空 criterion 保留（旧逻辑对空串也算未豁免）
}

/**
 * zx_20261124_3 批3「豁」（王阳明·知行合一）：**用户的聊天回复**也要能落成豁免。
 *
 * 病根（真标本 `9abf3fc8`）：用户两次回答「跳过（接受结构证据，直接收尾）」，验收在 08:39:23
 * 仍判该条未达——因为豁免只有 GUI 按钮那一条写口，聊天回复停在对话里，没落到 `acceptance_waiver` 账上。
 *
 * 本函数只**认明确的跳过词**（前缀），不把普通回复误判为豁免：
 *   `跳过 / 不用 / 免了 / 接受结构证据 / 以结构证据 / waive / skip`（可带「全部/都/两条/这几条」前缀）。
 * `reason` 保留用户原话（trim 后的整句）——豁免是"人担了这条"，理由必须可查。
 * 非跳过回复一律 `{ waive: false, reason: '' }`；空串 false。
 */
export function parseWaiverReply(reply: string): { waive: boolean; reason: string } {
  const text = String(reply ?? '').trim();
  if (!text) return { waive: false, reason: '' };
  // 前缀限定（非全文搜索）：`不用改代码` 在**句首**才是裁定，句中出现的「跳过」只是叙述。
  const WAIVER_REPLY_RE = /^(?:全部|都|两条|这几条|这些|以上)?\s*(跳过|不用|免了|接受结构证据|以结构证据|waive|skip)/i;
  if (!WAIVER_REPLY_RE.test(text)) return { waive: false, reason: '' };
  return { waive: true, reason: text };
}

/** 归一化：去空白与标点（含全角/引号/路径分隔符），只留下可比对的实质字符。 */
function normalizeWaiverText(s: string): string {
  return String(s ?? '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[，。、；：！？,.;:!?（）()「」『』【】\[\]{}<>《》“”"'‘’·|\/\\\-—_~`]+/g, '');
}

/** 判据名按标点切出的**实质片段**（长度 ≥6，太短的片段不足以点名）。 */
function criterionFragments(s: string): string[] {
  return String(s ?? '')
    .split(/[\s，。、；：！？,.;:!?（）()「」『』【】\[\]{}<>《》“”"'‘’·|\/\\\-—_~`]+/)
    .map(normalizeWaiverText)
    .filter((f) => f.length >= 6);
}

/** 从问题文本里取被引号括起来的短语（`「…」`/`『…』`/`【…】`/`“…”`/`"…"`/`'…'`）。 */
function quotedFragments(s: string): string[] {
  const out: string[] = [];
  const re = /(?:「([^」]+)」|『([^』]+)』|【([^】]+)】|“([^”]+)”|"([^"]+)"|'([^']+)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(s ?? ''))) !== null) {
    const raw = m.slice(1).find((x) => typeof x === 'string' && x.trim().length > 0);
    if (raw && raw.trim().length >= 4) out.push(raw.trim());
  }
  return out;
}

function bigramSet(s: string): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i + 1 < s.length; i++) set.add(s.slice(i, i + 2));
  return set;
}

/** 字符二元组 Dice 系数（0..1）——"高相似"的量化。 */
function diceCoefficient(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const A = bigramSet(a);
  const B = bigramSet(b);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return (2 * inter) / (A.size + B.size);
}

/** 单条判据与最后问题的匹配分：逐字包含 1.0 / 问题引用点名 0.9 / 实质片段包含 0.8 / 二元组相似（≤1）。 */
function criterionQuestionScore(criterion: string, question: string, quoted: string[]): number {
  const c = normalizeWaiverText(criterion);
  const q = normalizeWaiverText(question);
  if (!c || !q) return 0;
  if (q.includes(c)) return 1;
  for (const frag of quoted) {
    const n = normalizeWaiverText(frag);
    if (n.length >= 4 && c.includes(n)) return 0.9;
  }
  for (const frag of criterionFragments(criterion)) {
    if (q.includes(frag)) return 0.8;
  }
  return diceCoefficient(c, q);
}

/**
 * 从用户回复 + 最后一次提问，判定这次「跳过」覆盖**哪几条**未达判据（保守）。
 *
 * 规则：
 *  - 回复本身必须过 `parseWaiverReply`（「好的 / 继续跑」不是裁定 ⇒ 返回空）；
 *  - 回复含「全部/都/两条/这几条」⇒ 全部 `failed`（用户自己说了全跳过）；
 *  - 否则用最后一条 `ask_user` 问题去匹配 `failed`：逐字包含 / 问题里被引号点名的短语 / 判据实质片段
 *    出现在问题里 / 字符二元组相似 ≥0.5；
 *  - 找不到 ⇒ 空数组（**不猜**）。空数组调用方不得写豁免。
 *
 * 输入来源与真库一致：`reply` 取用户聊天回复（或 `context_json.pause_response.value`），
 * `lastQuestion` 取 `wa_task_conversations` 最近一条 `role='system' AND content LIKE '[工具调用] ask_user%'`。
 */
export function waiverCriteriaForReply(input: {
  reply: string;
  lastQuestion?: string;
  failed: string[];
}): string[] {
  const failed = Array.from(new Set((input.failed ?? []).map((s) => String(s ?? '').trim()).filter(Boolean)));
  if (failed.length === 0) return [];
  const reply = String(input.reply ?? '').trim();
  // 「好的 / 继续跑」不是裁定——本函数不得把普通回复当成对全部判据的跳过。
  if (!parseWaiverReply(reply).waive) return [];
  if (/(全部|都|两条|这几条)/.test(reply)) return failed;
  const question = String(input.lastQuestion ?? '').trim();
  if (!question) return [];
  const quoted = quotedFragments(question);
  return failed
    .map((criterion) => ({ criterion, score: criterionQuestionScore(criterion, question, quoted) }))
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.criterion);
}
