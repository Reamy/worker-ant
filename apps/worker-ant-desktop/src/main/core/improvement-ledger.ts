/**
 * S8 · RSI 算账账本（方案 `plans/improve/zx_20261202_1.md` §4.5）
 *
 * 方案原句：「**纪律**：没有前后指标、没有回滚点的改进，**不得标"已采纳"**——
 *   这是"改了个寂寞"的唯一防线。」
 * 验收口径（§5 S8 ①）：每条"已采纳"改进**四件齐**（前后指标 / 回滚点 / 证据 / 观察窗）。
 *
 * 本文件只做三件事（**纯函数、零 IO**，rr 可直接 import 断言）：
 *   ① 把方案 §4.5 的**五字段**收成唯一真源（`IMPROVEMENT_LEDGER_FIELDS` + 中文标签）；
 *   ② 账本块 ⇄ 对象的**往返**（写进改进任务描述，日后从描述里读回）；
 *   ③ **采纳闸门** `judgeAdoption`——四件不齐就不允许置 `adopted`，并给出可读原因码。
 *
 * 为什么闸门放在这里而不是改进卡的 UI 里：改进卡的三个来源（简化审查 / 自省提案 / 主要矛盾）
 *   都会走到"立项 → 人批 → 采纳"这条链上；把判据封成纯函数，才可能对**每条**采纳都同一把尺，
 *   也才能被 `rr_zx_20261202_4_s8.ts` 逐例钉住（缺哪件、报哪个原因码）。
 */

// zx_20261217_2 S4：维度前后值解析只认标准卡五维（`eval-rubric.ts` 唯一真源，不另抄一份维度名）。
import { RUBRIC_DIMENSIONS, type RubricDimensionId } from './eval-rubric.js';

/**
 * 方案 §4.5 表头逐字列出的五字段（顺序即展示顺序）。
 *
 * 这是**唯一真源**：改进卡的任务描述模板、解析、校验、界面都从这里派生，
 * 不允许在别处再手抄一份"预期收益/影响面/…"清单（rr K1 断言定义恰 1 处）。
 */
export const IMPROVEMENT_LEDGER_FIELDS = [
  'expected_gain',
  'impact_surface',
  'shadow_verify',
  'before_after',
  'rollback_point',
] as const;

export type ImprovementLedgerField = (typeof IMPROVEMENT_LEDGER_FIELDS)[number];

/** 字段 → 中文标签（方案用词，逐字一致）。 */
export const IMPROVEMENT_FIELD_LABEL: Record<ImprovementLedgerField, string> = {
  expected_gain: '预期收益',
  impact_surface: '影响面',
  shadow_verify: '影子验证',
  before_after: '前后指标',
  rollback_point: '回滚点',
};

/** 采纳所需的最小观察窗（天）——方案 §4.5「观察窗 7 天」。 */
export const ADOPTION_MIN_OBSERVATION_DAYS = 7;

/** 账本块在任务描述里的标题（解析/渲染同一处真源）。 */
export const ACCOUNT_BLOCK_HEADING = '改进账（方案 §4.5 五字段）';

/**
 * 一份改进账。
 *
 * 五字段对应方案表；`evidence` 与 `observation_days` 是**采纳四件**里方案单列的两件
 * （证据 = 能复核的文件:行 / 命令输出；观察窗 = 采纳后观察天数）。
 */
export interface ImprovementAccount {
  /** 预期收益（要有量或可判定的目标，不写"更好用"） */
  expected_gain?: string;
  /** 影响面（哪些文件/模块/用户路径会变） */
  impact_surface?: string;
  /** 影子验证（先在 rr 子集/影子环境跑过什么） */
  shadow_verify?: string;
  /** 前后指标（成功/时长/返工率任选其一，须有前后两个值） */
  before_after?: string;
  /**
   * zx_20261217_2 S4：账本条目所依的**标准卡版本**（`context_json.quality_rubric.version`）。
   * 有值 ⇒ 采纳闸要求 `before_after` 至少有一个**维度前后值**（`correctness: 62→78`）；
   * 缺省（旧账）⇒ 仍按自由文本放行（不改写旧账、不追溯）。
   */
  rubric_version?: string;
  /** 回滚点（一条能退回的命令或提交） */
  rollback_point?: string;
  /** 证据（可复核的文件:行 / 命令与输出） */
  evidence?: string;
  /** 观察窗（天）；采纳需 ≥ ADOPTION_MIN_OBSERVATION_DAYS */
  observation_days?: number;
}

/** 采纳被拒的原因码（唯一词表；界面与脚本都读它，不各写一份中文）。 */
export type AdoptionRejectReason =
  | 'account_incomplete'
  | 'missing_before_after'
  | 'missing_rollback_point'
  | 'missing_evidence'
  | 'observation_too_short';

export const ADOPTION_REJECT_LABEL: Record<AdoptionRejectReason, string> = {
  account_incomplete: '五字段未补齐',
  missing_before_after: '缺前后指标',
  missing_rollback_point: '缺回滚点',
  missing_evidence: '缺可复核证据',
  observation_too_short: `观察窗不足 ${ADOPTION_MIN_OBSERVATION_DAYS} 天`,
};

function text(v: unknown): string {
  return String(v ?? '').trim();
}

/** 字段是否已填（去空白后非空即算填；`before_after` 也接受 "12s → 8s" 这类一行两个值）。 */
export function isFieldFilled(account: ImprovementAccount, field: ImprovementLedgerField): boolean {
  return text(account[field]).length > 0;
}

/** 校验五字段：返回缺失清单与齐备清单（缺哪项报哪项，不一次性含糊说"不完整"）。 */
export function validateImprovementAccount(account: ImprovementAccount): {
  ok: boolean;
  missing: ImprovementLedgerField[];
  filled: ImprovementLedgerField[];
} {
  const missing: ImprovementLedgerField[] = [];
  const filled: ImprovementLedgerField[] = [];
  for (const f of IMPROVEMENT_LEDGER_FIELDS) {
    if (isFieldFilled(account, f)) filled.push(f);
    else missing.push(f);
  }
  return { ok: missing.length === 0, missing, filled };
}

/**
 * 渲染账本块（写进改进任务的 description）。
 *
 * 空字段渲染成 `- 预期收益：（待补：写量与目标，不写"更好用"）`——**留占位而不是留空**，
 * 这样人一眼能看出还缺什么，也让 `parseAccountBlock` 能把"未填"读回成空串（不把占位当已填）。
 */
export function formatAccountBlock(account: ImprovementAccount = {}): string {
  const lines: string[] = [`## ${ACCOUNT_BLOCK_HEADING}`, ''];
  for (const f of IMPROVEMENT_LEDGER_FIELDS) {
    const v = text(account[f]);
    lines.push(`- ${IMPROVEMENT_FIELD_LABEL[f]}：${v || '（待补）'}`);
  }
  lines.push(`- 证据：${text(account.evidence) || '（待补：文件:行 / 命令与输出）'}`);
  lines.push(
    `- 观察窗：${
      typeof account.observation_days === 'number' && Number.isFinite(account.observation_days)
        ? `${Math.max(0, Math.floor(account.observation_days))} 天`
        : `（待补：采纳后观察天数，需 ≥ ${ADOPTION_MIN_OBSERVATION_DAYS} 天）`
    }`,
  );
  return lines.join('\n');
}

/**
 * 从任务描述/会话文本里读回账本块。
 *
 * 只认 `- <中文标签>：<值>` 形状（本文件 `formatAccountBlock` 的产物）；
 * 「（待补…）」一律读成空串——**不把占位符当已填**，否则闸门会被占位符骗过。
 */
export function parseAccountBlock(input: string): ImprovementAccount {
  const out: ImprovementAccount = {};
  const src = String(input ?? '');
  const labelToField = new Map<string, ImprovementLedgerField>(
    IMPROVEMENT_LEDGER_FIELDS.map((f) => [IMPROVEMENT_FIELD_LABEL[f], f]),
  );
  for (const rawLine of src.split('\n')) {
    const line = rawLine.trim();
    const m = /^[-*]\s*([^：:]+)[：:]\s*(.*)$/.exec(line);
    if (!m) continue;
    const label = text(m[1]);
    const value = text(m[2]);
    const isPlaceholder = value === '' || value.startsWith('（待补');
    if (label === '证据') {
      out.evidence = isPlaceholder ? '' : value;
      continue;
    }
    if (label === '观察窗') {
      const n = /(\d+)\s*天/.exec(value);
      out.observation_days = isPlaceholder || !n ? undefined : Number(n[1]);
      continue;
    }
    const field = labelToField.get(label);
    if (field) {
      out[field] = isPlaceholder ? '' : value;
    }
  }
  return out;
}

/** 采纳闸门的判定结果。`allowed=false` 时 `reasons` 至少 1 项。 */
export interface AdoptionVerdict {
  allowed: boolean;
  reasons: AdoptionRejectReason[];
  /** 人读一句话（界面直接用；与 reasons 同源，不另写一份判断） */
  text: string;
}

/**
 * `before_after` 里的**结构化维度记法**（`correctness: 62→78`；可多段，用 `;` / `、` / 换行分隔）。
 *
 * 只认标准卡五维（`RUBRIC_DIMENSIONS` 唯一真源）；前后各一个数（0–100）。
 * 认不出就是认不出——**不把自由文本猜成维度**（猜错比不认更坏）。
 */
export interface DimBeforeAfter {
  dim: RubricDimensionId;
  before: number;
  after: number;
}

const DIM_BEFORE_AFTER_RE =
  /(correctness|completeness|traceability|efficiency|reliability)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:→|->|=>|⇒|~|至|到)\s*(\d+(?:\.\d+)?)/g;

/** 解析 `before_after` 文本里的维度前后值（无匹配 ⇒ 空数组）。 */
export function parseDimBeforeAfter(input: unknown): DimBeforeAfter[] {
  const src = String(input ?? '');
  const out: DimBeforeAfter[] = [];
  const re = new RegExp(DIM_BEFORE_AFTER_RE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const dim = m[1] as RubricDimensionId;
    const before = Number(m[2]);
    const after = Number(m[3]);
    if (!RUBRIC_DIMENSIONS.includes(dim) || !Number.isFinite(before) || !Number.isFinite(after)) continue;
    out.push({ dim, before, after });
  }
  return out;
}

/** 把维度前后值渲染回 `before_after` 文本（与 `parseDimBeforeAfter` 往返一致）。 */
export function formatDimBeforeAfter(entries: readonly DimBeforeAfter[]): string {
  return entries.map((e) => `${e.dim}: ${e.before}→${e.after}`).join('；');
}

/** `judgeAdoption` 的可选上下文（传 rubric 版本 ⇒ 走「按维度校验」那一支）。 */
export interface JudgeAdoptionOptions {
  /** 标准卡版本（有值 ⇒ 要求 at least 一维前后值；也可写在 account.rubric_version 上）。 */
  rubricVersion?: string | null;
}

/**
 * 采纳闸门（方案 §4.5 纪律的可执行形态）。
 *
 * 允许 `adopted` 的条件（缺一不可）：
 *   ① 五字段齐（`account_incomplete`）；
 *   ② 有前后指标（`missing_before_after`）；
 *   ③ 有回滚点（`missing_rollback_point`）；
 *   ④ 有可复核证据（`missing_evidence`）；
 *   ⑤ 观察窗 ≥ 7 天（`observation_too_short`）。
 *
 * zx_20261217_2 S4（按维度校验）：**存在 rubric 版本**时，②不再是"有字就行"——
 *   `before_after` 至少要有**一个维度前后值**（`parseDimBeforeAfter` 非空），否则同样报
 *   `missing_before_after`；**旧格式自由文本（无 rubric 版本）仍可通过**（不追溯、不改旧账）。
 *
 * 注意 ⑤：**未填**观察窗也算不足——"没说看多久"与"看得太短"同样不能证明有效。
 */
export function judgeAdoption(account: ImprovementAccount, opts?: JudgeAdoptionOptions): AdoptionVerdict {
  const reasons: AdoptionRejectReason[] = [];
  const v = validateImprovementAccount(account);
  if (!v.ok) reasons.push('account_incomplete');
  const rubricVersion = text(opts?.rubricVersion ?? '').trim() || text(account.rubric_version);
  if (!isFieldFilled(account, 'before_after')) reasons.push('missing_before_after');
  else if (rubricVersion && parseDimBeforeAfter(account.before_after).length === 0) reasons.push('missing_before_after');
  if (!isFieldFilled(account, 'rollback_point')) reasons.push('missing_rollback_point');
  if (text(account.evidence).length === 0) reasons.push('missing_evidence');
  const days = typeof account.observation_days === 'number' && Number.isFinite(account.observation_days)
    ? account.observation_days
    : 0;
  if (days < ADOPTION_MIN_OBSERVATION_DAYS) reasons.push('observation_too_short');
  const allowed = reasons.length === 0;
  return {
    allowed,
    reasons,
    text: allowed
      ? '四件齐（前后指标 / 回滚点 / 证据 / 观察窗），可标已采纳'
      : `不可标已采纳：${reasons.map((r) => ADOPTION_REJECT_LABEL[r]).join('、')}`,
  };
}

/** 采纳要求的一句话（写进改进任务的验收标准，与 judgeAdoption 同源）。 */
export const ADOPTION_REQUIREMENT_TEXT =
  `采纳前须四件齐：前后指标、回滚点（一条能退回的命令）、可复核证据（文件:行 / 命令输出）、`
  + `观察窗 ≥ ${ADOPTION_MIN_OBSERVATION_DAYS} 天；缺一不得标「已采纳」。`;

// ==================== zx_20261216_4 S5：参数回流的观察期闸（纯函数，与采纳闸门同一把尺） ====================

/**
 * 参数回流的最小观察天数——**直接复用**采纳闸门的 `ADOPTION_MIN_OBSERVATION_DAYS`（7 天）。
 *
 * 方案 §S5「以真实指标与用户反馈为唯一定标依据」：一条 feedback → 参数回流不能立刻改生效值，
 * 先落「待观察提案」（`proposedAt`），观察满 7 天才转生效。天数不另写一份（改一处两处一起变）。
 */
export const PARAM_TUNING_OBSERVATION_DAYS = ADOPTION_MIN_OBSERVATION_DAYS;

/** 一天的毫秒数（观察期换算用；集中一处免得到处写 86_400_000）。 */
export const MS_PER_DAY = 86_400_000;

/** 两个时刻之间**整过**的天数（不足一天按 0 计；非法值/时间倒挂也 0，不抛）。 */
export function observationDaysBetween(fromMs: number, toMs: number): number {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return 0;
  return Math.floor((toMs - fromMs) / MS_PER_DAY);
}

/** 参数回流未满观察期的唯一原因码。 */
export type TuningActivationReject = 'observation_too_short';

/** `judgeTuningActivation` 的判决。 */
export interface TuningActivationVerdict {
  allowed: boolean;
  /** 实算观察天数（时钟口径与声明口径取大）。 */
  days: number;
  /** 未满观察期时的原因码；可生效时为 null。 */
  reason: TuningActivationReject | null;
  /** 人读一句话（与 allowed/reason 同源）。 */
  text: string;
}

/**
 * 参数回流能否转生效：观察期 ≥ `PARAM_TUNING_OBSERVATION_DAYS`（7 天）天才放行。
 *
 * 两个口径取大：`nowMs - proposedAtMs` 的**时钟**口径（主口径，防「刚提就生效」），
 * 以及调用方声明的 `observationDays`（可选，兼容已有「前后指标已观测 N 天」的账）。
 * 未满 7 天 ⇒ `allowed=false / reason='observation_too_short'`，生效值保持不动。
 *
 * 纯函数、零 IO：`nowMs` 由调用方注入 ⇒ rr 可直接喂 0 天 / 3 天 / 6 天 23h / 7 天的钟。
 */
export function judgeTuningActivation(input: {
  proposedAtMs: number;
  nowMs: number;
  /** 调用方声明的观察天数（可选；与时钟口径取大，不替代时钟）。 */
  observationDays?: number;
}): TuningActivationVerdict {
  const elapsed = observationDaysBetween(input.proposedAtMs, input.nowMs);
  const declared = typeof input.observationDays === 'number' && Number.isFinite(input.observationDays)
    ? Math.max(0, Math.floor(input.observationDays))
    : 0;
  const days = Math.max(elapsed, declared);
  const allowed = days >= PARAM_TUNING_OBSERVATION_DAYS;
  return {
    allowed,
    days,
    reason: allowed ? null : 'observation_too_short',
    text: allowed
      ? `观察 ${days} 天 ≥ ${PARAM_TUNING_OBSERVATION_DAYS} 天，可转生效`
      : `观察 ${days} 天 < ${PARAM_TUNING_OBSERVATION_DAYS} 天，暂不生效`,
  };
}
