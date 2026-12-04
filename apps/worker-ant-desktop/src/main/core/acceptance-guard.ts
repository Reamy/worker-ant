/**
 * zx_20261202_5 S3（A5）——**验收不可用**的唯一判据（零依赖，rr 可直跑）。
 *
 * 病根（真标本 zx_20261202_1 批一）：ANS 在 12:37–12:40 中断，S1/S3/S5 的收口验收
 *   `checkAcceptanceCriteria` 抛异常 ⇒ `reason='error'`；finalize 只落一句 `[WARN] 验收未核验`
 *   **不阻断收口** ⇒ 任务 completed / q60 / goal=false，而界面与父任务摘要仍可写成“已完成”。
 *
 * 处置：验收**不可用**（AI 服务不可达/无模型）不是“验收通过”，也不是“验收失败”——
 *   任务不得据此记完成；finalize 应**暂停**（`ai_provider_failed`），ANS 恢复后由「恢复」重跑收口/验收。
 *   `no_json`/`criteria_echo_missing` 等“模型回了但不可解析”不在此列（保留既有 WARN，给 agent 修正机会）。
 */
export interface AcceptanceOutcomeLike {
  ran: boolean;
  reason?: string | null;
}

/** 验收核对是否因“AI 服务不可用”而未执行（应暂停、不记完成）。 */
export function acceptanceUnavailable(outcome: AcceptanceOutcomeLike | null | undefined): boolean {
  if (!outcome || outcome.ran) return false;
  return outcome.reason === 'error' || outcome.reason === 'no_model';
}
