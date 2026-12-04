/**
 * zx_20261127_10 DSP-6：`position_match.source` 的**纯词表**（零依赖）。
 *
 * 为什么单独一格：渲染层要显示「自动匹配（人工采纳）」，但它**不能** import `positions.ts`——
 * 那条依赖链上有 `logger`（pino），渲染层一引就整页白屏（本仓既有教训）。
 * 故把词表放这里，main 与 renderer 同引同一份，不产生第二套说法。
 */
export const POSITION_MATCH_SOURCE_LABEL: Record<string, string> = {
  manual_adopt: '自动匹配（人工采纳）',
  keyword: '自动匹配',
  form_fallback: '形态兜底',
  suggested_not_applied: '仅建议（未采纳）',
  // zx_20261203_3：团队工作流里显式声明的角色位。
  step_role: '团队工作流角色',
};

/** 取人话名；未知来源 ⇒ 空串（不编名字，展示层据此不显示）。 */
export function positionMatchSourceLabel(raw: unknown): string {
  const k = String(raw ?? '').trim();
  return k ? (POSITION_MATCH_SOURCE_LABEL[k] ?? '') : '';
}

/**
 * zx_20261128_2 B2：`position_match.reason` 的**纯词表**（与 `positions.ts` 的枚举同源，零依赖）。
 * 目的：DSP-3 落下的因由不再只躺在 context_json 里——任务详情能对每个子任务读出一句人话。
 */
export const POSITION_FALLBACK_REASON_LABEL: Record<string, string> = {
  auto_apply_off: '自动采纳开关关（只给建议，未改岗位）',
  below_margin: '有候选，但没过多道置信闸',
  no_candidate: '没有匹配的岗位候选',
};

export function positionFallbackReasonLabel(raw: unknown): string {
  const k = String(raw ?? '').trim();
  return k ? (POSITION_FALLBACK_REASON_LABEL[k] ?? '') : '';
}
