/**
 * zx_20261218_12 S4「岗·零」：岗位技能草案的**资格解释**与**一键生成回执**（renderer 纯模块，零 import）。
 *
 * 为什么单列纯模块（沿用 `routine-view.ts` / main 侧 `memory-feedback-view.ts` 的既有范式）：
 *   · 两侧判据（`eligible > 0` ⇒ 按钮可用；`eligible === 0` ⇒ 按钮 disabled 且显示原因）与文案
 *     必须可被受控回归**直测**（`scripts/rr_zx_20261218_12_s4.ts` 直接 import 本文件），
 *     不把判据埋在 JSX 里、也不在页面里手抄第二份中文；
 *   · 形状与 main 侧真源逐字段对齐（`core/position-skills.ts` 的
 *     `PositionSkillDraftabilityReport` / `ensurePositionSkillDraftsFromLessons` 返回）——
 *     本文件**只做展示派生**，绝不重算分诊、绝不写库。
 *
 * 口径（与 S3 分诊同源，一字不改拒因键名）：
 *   `not_accepted`（未采纳）/ `not_promoted_to_skills`（未晋升技能）/ `not_reusable`（未标可复用）/
 *   `retired_or_superseded`（已退役或被替代）/ `already`（已有草案）/ `duplicate`（同名重复）/
 *   `empty_content`（内容为空）/ `other`（其他）。
 */

/** 与 main 侧 `SkillDraftabilityReasons` 同形（八键；`SKILL_DRAFTABILITY_REASON_KEYS` 同源）。 */
export interface SkillDraftabilityReasonsLike {
  not_accepted: number;
  not_reusable: number;
  not_promoted_to_skills: number;
  retired_or_superseded: number;
  already: number;
  duplicate: number;
  empty_content: number;
  other: number;
}

/** 与 main 侧 `PositionSkillDraftabilityReport` 同形（`positions:skillDraftability` 的 `data`）。 */
export interface SkillDraftabilityReportLike {
  /** `false` = 旧库缺表读不到（**读不到 ≠ 0**，此时不编数字）。 */
  readable: boolean;
  total: number;
  eligible: number;
  reasons: SkillDraftabilityReasonsLike;
}

/** 与 main 侧 `ensurePositionSkillDraftsFromLessons` 返回同形（`positions:ensureSkillDrafts` 的 `data`）。 */
export interface SkillDraftEnsureResultLike {
  created: number;
  skipped: number;
  /** 写后分诊快照（与分诊同形同键）。 */
  reasons: SkillDraftabilityReasonsLike;
}

/** 解释句前缀（「可生成 N 条（…）」）。 */
export const SKILL_DRAFT_EXPLAIN_PREFIX = '可生成';
/** 可生成 > 0 时的按钮文案。 */
export const SKILL_DRAFT_BUTTON_LABEL = '生成技能草案';
/** 可生成 = 0 时的按钮文案前缀（按钮禁用，不留空按钮）。 */
export const SKILL_DRAFT_NONE_PREFIX = '暂无可生成草案';
/** 分诊尚未返回时的占位句（不编 0）。 */
export const SKILL_DRAFT_READING_TEXT = '技能草案分诊读取中…';
/** 旧库缺表读不到时的如实句（不把读不到当成 0 条）。 */
export const SKILL_DRAFT_UNREADABLE_TEXT = '技能草案分诊读不到（旧库缺表，不当作 0 条）';

/**
 * 拒因明细：三项主因**恒列**（未采纳 / 未晋升 / 未标可复用，键名与分诊同源），
 * 其余非 0 项才追加（0 不写，避免噪声）。
 */
export function skillDraftReasonBreakdown(r: SkillDraftabilityReasonsLike): string {
  const parts = [
    `未采纳 ${r.not_accepted}`,
    `未晋升 ${r.not_promoted_to_skills}`,
    `未标可复用 ${r.not_reusable}`,
  ];
  if (r.retired_or_superseded > 0) parts.push(`已退役或被替代 ${r.retired_or_superseded}`);
  if (r.already > 0) parts.push(`已有草案 ${r.already}`);
  if (r.duplicate > 0) parts.push(`同名重复 ${r.duplicate}`);
  if (r.empty_content > 0) parts.push(`内容为空 ${r.empty_content}`);
  if (r.other > 0) parts.push(`其他 ${r.other}`);
  return parts.join(' / ');
}

/** 资格解释与按钮两侧的**唯一**展示形状（页面只消费，不自己算）。 */
export interface SkillDraftabilityView {
  /** 分诊报告是否可读（`false` = 读取中或读不到：页面只显示一句说明，**不画按钮**、不编 0）。 */
  ready: boolean;
  /** 覆盖率行旁的解释句：「可生成 N 条（未采纳 a / 未晋升 c / 未标可复用 b…）」。 */
  explainText: string;
  /** 按钮文案：可生成 ⇒「生成技能草案」；= 0 ⇒「暂无可生成草案（原因：未采纳 a / 未晋升 c）」。 */
  buttonLabel: string;
  /** 按钮是否禁用：`eligible = 0` ⇒ true（旁有原因）；`busy` ⇒ true。 */
  disabled: boolean;
  /** 禁用原因（`disabled` 时非空——不留空按钮；可点时为空串）。 */
  disabledReason: string;
}

/**
 * 由一次分诊报告派生出「解释句 + 按钮两侧」。
 * 两侧标本：`eligible > 0` ⇒ `disabled:false` / `buttonLabel === '生成技能草案'`；
 * `eligible === 0` ⇒ `disabled:true` / `buttonLabel` 含「暂无可生成草案」与原因数字。
 */
export function skillDraftabilityViewOf(
  report: SkillDraftabilityReportLike | null,
  opts: { busy?: boolean } = {},
): SkillDraftabilityView {
  if (!report || !report.readable) {
    const text = report ? SKILL_DRAFT_UNREADABLE_TEXT : SKILL_DRAFT_READING_TEXT;
    return { ready: false, explainText: text, buttonLabel: text, disabled: true, disabledReason: text };
  }
  const breakdown = skillDraftReasonBreakdown(report.reasons);
  const explainText = `${SKILL_DRAFT_EXPLAIN_PREFIX} ${report.eligible} 条（${breakdown}）`;
  if (report.eligible <= 0) {
    const label = `${SKILL_DRAFT_NONE_PREFIX}（原因：${breakdown}）`;
    return { ready: true, explainText, buttonLabel: label, disabled: true, disabledReason: label };
  }
  const busy = Boolean(opts.busy);
  return {
    ready: true,
    explainText,
    buttonLabel: SKILL_DRAFT_BUTTON_LABEL,
    disabled: busy,
    disabledReason: busy ? '生成中…' : '',
  };
}

/**
 * 一键生成后的回执（**含 created 条数**；跳过如实说明原因，不静默吞）。
 * 说明：`reasons` 是**写后**分诊快照——刚生成的草案在 `already` 里，故只在 `skipped > 0` 时才引用其数字。
 */
export function skillDraftReceiptOf(r: SkillDraftEnsureResultLike): string {
  const head = `已生成 ${r.created} 条草案，待审`;
  if (r.created <= 0 && r.skipped <= 0) return `${head}（当前没有可生成的经验）。`;
  if (r.skipped <= 0) return `${head}。`;
  const why: string[] = [];
  if (r.reasons.already > 0) why.push(`已有草案 ${r.reasons.already}`);
  if (r.reasons.duplicate > 0) why.push(`同名重复 ${r.reasons.duplicate}`);
  if (r.reasons.empty_content > 0) why.push(`内容为空 ${r.reasons.empty_content}`);
  if (r.reasons.other > 0) why.push(`其他 ${r.reasons.other}`);
  return `${head}；跳过 ${r.skipped} 条${why.length ? `（${why.join(' / ')}）` : ''}。`;
}
