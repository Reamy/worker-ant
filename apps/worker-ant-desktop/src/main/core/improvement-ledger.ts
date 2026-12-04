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
 * 采纳闸门（方案 §4.5 纪律的可执行形态）。
 *
 * 允许 `adopted` 的条件（缺一不可）：
 *   ① 五字段齐（`account_incomplete`）；
 *   ② 有前后指标（`missing_before_after`）；
 *   ③ 有回滚点（`missing_rollback_point`）；
 *   ④ 有可复核证据（`missing_evidence`）；
 *   ⑤ 观察窗 ≥ 7 天（`observation_too_short`）。
 *
 * 注意 ⑤：**未填**观察窗也算不足——"没说看多久"与"看得太短"同样不能证明有效。
 */
export function judgeAdoption(account: ImprovementAccount): AdoptionVerdict {
  const reasons: AdoptionRejectReason[] = [];
  const v = validateImprovementAccount(account);
  if (!v.ok) reasons.push('account_incomplete');
  if (!isFieldFilled(account, 'before_after')) reasons.push('missing_before_after');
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
