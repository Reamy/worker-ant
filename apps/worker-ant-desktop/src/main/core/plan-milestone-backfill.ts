/**
 * zx_20261206_1 S19：方案里程碑回填的**唯一实现**（原内联在 `admin.ipc.ts` 的 `plan:backfill`）。
 *
 * 为什么要抽出来：方案任务收口时要**自动登板**（S19），而 GUI 的「重新扫描方案」也要回填。
 * 两处若各写一份扫描/关联/对账，必然分家——本模块是唯一真源，两个调用点都只调它。
 *
 * 语义与旧 handler 逐字一致：
 *   · 取文档走 `resolvePlanDocRows`（本任务有自有文档用自有，否则下钻后代子任务）；
 *   · 取号走 `collectMilestones`（声明式号段 / 无声明按标题/表行推断）；
 *   · `INSERT OR IGNORE` 登记 pending；再把已完成实施任务按标题关联成 done；
 *   · 重扫对账：只删「pending + 无落地 + 不在本次 found」的假里程碑；零文档不删。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  collectMilestones,
  pruneUndeclaredPendingMilestones,
  repairCrossBoardMilestoneLinks,
  resolveMilestoneImplementer,
  resolvePlanDocRows,
  type AccountingDb,
} from './task-accounting.js';

export interface PlanMilestoneBackfillResult {
  registered: string[];
  linked: number;
  docCount: number;
  pruned: string[];
  /** zx_20261207_4 S2：本轮回退的跨板同名错误链接（done → pending）。 */
  repaired: string[];
}

/**
 * zx_20261206_3 S1「板」：**自动登板 gate**（纯函数，rr 直测）。
 *
 * 病根：S19 收口自动登板对**每个题面提到 plans/improve 的子任务**都跑，且不读 reference 模式，
 * 于是「梳理现状 / 撰写详情页 / 撰写记忆」这些中间稿子任务各自登板，父板再把后代并集（19 枚）。
 *
 * 规则：只有**根方案任务**、且**非 reference 模式**才自动登板；其余一律不登，并如实给理由
 * （「没登记」与「登记失败」在用户眼里必须长得不一样）。
 */
export function shouldAutoBoardPlanMilestones(
  input: { isRootPlan: boolean; schemeRefMode?: string | null },
): { ok: true } | { ok: false; reason: string } {
  if (String(input.schemeRefMode ?? '') === 'reference') {
    return { ok: false, reason: '方案引用模式（reference）：仅引用既有方案里程碑，不登记、不置"待实施"' };
  }
  if (!input.isRootPlan) {
    return { ok: false, reason: '非根方案任务：里程碑只由根方案任务登板（中间稿不登板）' };
  }
  return { ok: true };
}

/** 方案任务不存在 ⇒ null（调用方如实回 NOT_FOUND，不伪造空成功）。 */
export function backfillPlanMilestones(db: AccountingDb, planTaskId: string): PlanMilestoneBackfillResult | null {
  const t = db.prepare('SELECT id, project_id FROM wa_tasks WHERE id = ?').get(planTaskId) as
    { id: string; project_id: string } | undefined;
  if (!t) return null;

  // zx_20261206_3 S1：有顶层终稿就只认顶层终稿（中间稿在 zx_YYYYMMDD_N/ 子目录，不参与登板取号）。
  const docs = resolvePlanDocRows(db, planTaskId, { topLevelOnly: true });
  const found = new Set<string>();
  let docCount = 0;
  for (const d of docs) {
    if (!d.file_path) continue;
    let c = '';
    try { c = fs.readFileSync(d.file_path, 'utf-8'); } catch { continue; }
    docCount++;
    for (const ms of collectMilestones(c)) found.add(ms);
  }

  const msList = [...found].sort();
  const ins = db.prepare(
    "INSERT OR IGNORE INTO wa_plan_milestones (id, project_id, plan_task_id, milestone, status, updated_at) VALUES (?, ?, ?, ?, 'pending', datetime('now'))",
  );
  for (const ms of msList) ins.run(crypto.randomUUID(), t.project_id, planTaskId, ms);

  const upd = db.prepare(
    "UPDATE wa_plan_milestones SET status = 'done', implemented_by_task_id = ?, updated_at = datetime('now') WHERE plan_task_id = ? AND milestone = ? AND status != 'done'",
  );
  let linked = 0;
  for (const ms of msList) {
    // zx_20261207_4 S2：必须带 planTaskId——实施者只认本板后代/显式 scheme_ref，多板同号不猜。
    const implId = resolveMilestoneImplementer(db, t.project_id, ms, planTaskId);
    if (implId) { upd.run(implId, planTaskId, ms); linked++; }
  }

  // zx_20261207_4 S2：修既有错配（历史已写坏的 done 行）——只回退「它板同号也以同一任务为实现者」者。
  const repaired = repairCrossBoardMilestoneLinks(db, planTaskId);

  // 零文档/零发现不清理（无证据不删）；只删 pending + 无落地 + 不在 found 的窄类。
  const pruned = (docCount > 0 && found.size > 0)
    ? pruneUndeclaredPendingMilestones(db, planTaskId, found)
    : [];

  return { registered: msList, linked, docCount, pruned, repaired };
}
