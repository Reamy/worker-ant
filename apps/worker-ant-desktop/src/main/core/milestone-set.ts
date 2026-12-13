/**
 * zx_20261205_3「见」：`plan:milestoneSet` 的**唯一写实现**（可脱 electron 直跑回归）。
 *
 * 病根：
 *   · 旧写法无条件 `implemented_by_task_id = opts.implementedByTaskId || null`，板上的手动置状态
 *     `setMilestone` 不传该字段 ⇒ 一改状态就把落地任务清空；
 *   · 行不存在时 UPDATE 零变更仍返回 `{ok:true}`，前端以为成功。
 *
 * 语义：未传 `implementedByTaskId`（用 hasOwnProperty 判，而不是 `|| null`）⇒ **保留原值**；
 * 零变更 ⇒ `not_found`；状态非法 ⇒ `bad_status`。
 */
export interface MilestoneSetDb {
  prepare(sql: string): { run(...args: unknown[]): { changes?: number } };
}

export type MilestoneStatus = 'pending' | 'doing' | 'done';

export interface MilestoneSetOpts {
  planTaskId: string;
  milestone: string;
  status: MilestoneStatus;
  implementedByTaskId?: string;
}

export interface MilestoneSetResult {
  ok: boolean;
  changes: number;
  error?: 'not_found' | 'bad_status';
}

const VALID: readonly MilestoneStatus[] = ['pending', 'doing', 'done'];

export function setMilestoneStatus(db: MilestoneSetDb, opts: MilestoneSetOpts): MilestoneSetResult {
  if (!VALID.includes(opts.status)) return { ok: false, changes: 0, error: 'bad_status' };
  const hasImpl = Object.prototype.hasOwnProperty.call(opts, 'implementedByTaskId');
  const res = hasImpl
    ? db.prepare(
        "UPDATE wa_plan_milestones SET status = ?, implemented_by_task_id = ?, updated_at = datetime('now') WHERE plan_task_id = ? AND milestone = ?",
      ).run(opts.status, opts.implementedByTaskId ?? null, opts.planTaskId, opts.milestone)
    : db.prepare(
        "UPDATE wa_plan_milestones SET status = ?, updated_at = datetime('now') WHERE plan_task_id = ? AND milestone = ?",
      ).run(opts.status, opts.planTaskId, opts.milestone);
  const changes = Number(res?.changes) || 0;
  if (changes <= 0) return { ok: false, changes: 0, error: 'not_found' };
  return { ok: true, changes };
}
