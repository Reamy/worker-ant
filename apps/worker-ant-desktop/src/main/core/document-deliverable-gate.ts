/**
 * zx_20261221_2 B1（M-20）：**文档类任务完成门**——`archetype==='document'` 的 run_close 收口前，
 * 须在本任务名下存在至少一件在册（非 retired）的 `type='doc'` 交付物。
 *
 * 病根（A股投顾午盘任务 `5d62f204`）：单步输出截断被当最终答复 → run_close；本轮只登记了 3 个
 *   `data/_sandbox/*.py`（type=code）与 `data/analysis/*.json`，**题面要求的报告 `data/report/20261221/2`
 *   从未落盘**；但验收判卷按沙箱/JSON 证据判 4/4、score 90 ⇒ `completed`。仅 code/探针交付物不算文档类交付。
 *
 * 零依赖（只吃最小 db 形状，rr 可直跑真实现）；读不到交付物表时 **fail-open**（不因基础设施读失败拦任务）。
 */
export interface DocumentGateDb {
  prepare(sql: string): { get(...args: unknown[]): unknown };
}

export function documentDeliverableGate(
  db: DocumentGateDb,
  taskId: string,
  archetype: string | null | undefined,
): { ok: boolean; reason?: string } {
  if (String(archetype ?? '') !== 'document') return { ok: true };
  try {
    const row = db.prepare(
      "SELECT COUNT(*) AS c FROM wa_deliverables WHERE task_id = ? AND type = 'doc' AND COALESCE(status, '') <> 'retired'",
    ).get(taskId) as { c?: number } | undefined;
    if (Number(row?.c ?? 0) > 0) return { ok: true };
    return { ok: false, reason: '文档类任务本轮未登记任何在册 doc 型交付物（仅沙箱 code/探针件不算报告已交付）' };
  } catch {
    return { ok: true };
  }
}
