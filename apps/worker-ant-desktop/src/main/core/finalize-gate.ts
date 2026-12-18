/**
 * zx_20261216_2 B1（M-11）：**预算强制收尾时的完成门判据**（纯函数，零依赖，rr 可直跑）。
 *
 * 病根：`forcedByBudget`（band=5，预算耗尽）时 `finalize_task` 整段跳过内容充分性校验与子任务门，
 *   只写一条 WARN，然后把 80 分任务照记 `completed`——"完成了、内容却从未校验"在账面上留下假通过。
 *
 * 口径（道德经·知止）：预算紧 ≠ 可以跳过完成门；但也不制造"预算紧 ⇒ 不许完成"的死锁（真库 `a290ae2b`）。
 *   · 门都通过：照常按自评/既有封顶计分（不额外压分）；
 *   · 强制收尾且门未通过（内容不充分 / 子任务未了结）：**封顶 45（<60）** → 走既有 `paused_partial`
 *     暂停待人工，不冒充 `completed`。
 *   · 非强制路径不经过本函数（门未过直接拒收 finalize）。
 */
export const FORCED_GATE_FAIL_CAP = 45;

export function forcedFinalizeGateCap(
  forcedByBudget: boolean,
  gateFailures: readonly string[],
  baseScore: number,
): { score: number; cappedByGate: boolean; note: string } {
  const base = Number.isFinite(baseScore) ? baseScore : 0;
  const failed = forcedByBudget && Array.isArray(gateFailures) && gateFailures.length > 0;
  if (!failed) return { score: base, cappedByGate: false, note: '' };
  const score = Math.min(base, FORCED_GATE_FAIL_CAP);
  const note = `；预算强制收尾但完成门未过（${gateFailures.join('；')}），封顶 ${FORCED_GATE_FAIL_CAP} 并暂停待人工`;
  return { score, cappedByGate: true, note };
}
