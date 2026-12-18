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
  unclaimedMilestones,
  type AccountingDb,
} from './task-accounting.js';

/**
 * zx_20261217_5 B5（M-30）：方案任务 context 的旧字段 `milestones_without_child_tasks` 刷新（纯函数）。
 *
 * 该字段在规划收口时按"板上有行、尚无同名子任务"写入；方案重扫（v2 删 S6/S7）与实施子任务建出后
 * 并未更新，仍残留旧号。回填后按**当前板** + 当前子任务标题重算并写回（无该字段⇒原样返回不改）。
 */
export function updatedMilestoneContext(
  ctx: Record<string, unknown>,
  boardMilestones: readonly string[],
  childTitles: readonly (string | null | undefined)[],
): Record<string, unknown> {
  if (!Object.prototype.hasOwnProperty.call(ctx, 'milestones_without_child_tasks')) return ctx;
  const current = ctx.milestones_without_child_tasks;
  const next = unclaimedMilestones(boardMilestones, childTitles);
  const same = Array.isArray(current) && current.length === next.length
    && current.every((v, i) => String(v) === next[i]);
  if (same) return ctx;
  return { ...ctx, milestones_without_child_tasks: next };
}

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

/** 自动登板的结果（`infoLine` 即进 `finalize_checks` 的那一行，两条收口路逐字同形）。 */
export interface AutoBoardPlanMilestonesResult {
  ok: boolean;
  reason?: string;
  registered?: string[];
  linked?: number;
  pruned?: string[];
  /** 进 `finalize_checks` 的一行账（`[INFO] …`）：按完成登板 / 门未过原因 / 失败原因。 */
  infoLine: string;
}

/**
 * zx_20261218_12 S7（M-04）：方案里程碑**自动登板**的唯一实现 —— `finalize_task` 与 `run_close`
 * 两条收口路都只调它（此前只有 finalize_task 路有，撞步数/预算上限的 run_close 路从不登板）。
 *
 * 语义（不新造判据，全部复用既有真源）：
 *   · gate 用 `shouldAutoBoardPlanMilestones`（根方案任务 ∧ 非 reference）；`isRootPlan` 在此**读库**判定
 *     （`parent_task_id` 为空），调用方不必各自先算一份；
 *   · 回填用 `backfillPlanMilestones`（与 GUI「重新扫描方案」同一实现；`INSERT OR IGNORE` 幂等；
 *     零文档/零发现不清理，只删 pending 未声明）；
 *   · **失败不抛、不阻断收口**：异常 / 门未过一律收成 `{ ok:false, reason, infoLine }`，如实给原因；
 *   · `infoLine` 逐字沿用 finalize_task 既有账行（`[INFO] 方案里程碑已登板 …`），两路同一行文案。
 */
export function autoBoardPlanMilestones(
  db: AccountingDb,
  taskId: string,
  opts: { schemeRefMode?: string | null } = {},
): AutoBoardPlanMilestonesResult {
  try {
    const row = db.prepare('SELECT id, parent_task_id FROM wa_tasks WHERE id = ?').get(taskId) as
      { id: string; parent_task_id?: string | null } | undefined;
    if (!row) return { ok: false, reason: '方案任务不存在：未登板', infoLine: '[INFO] 方案任务不存在：未登板' };
    const isRootPlan = !String(row.parent_task_id ?? '').trim();
    const gate = shouldAutoBoardPlanMilestones({ isRootPlan, schemeRefMode: opts.schemeRefMode });
    if (!gate.ok) return { ok: false, reason: gate.reason, infoLine: `[INFO] ${gate.reason}` };
    const bf = backfillPlanMilestones(db, taskId);
    if (!bf) return { ok: false, reason: '方案任务不存在：未登板', infoLine: '[INFO] 方案任务不存在：未登板' };
    return {
      ok: true,
      registered: bf.registered,
      linked: bf.linked,
      pruned: bf.pruned,
      infoLine: `[INFO] 方案里程碑已登板 ${bf.registered.length} 枚${bf.registered.length > 0 ? `：${bf.registered.join('、')}` : ''}${bf.linked > 0 ? `（自动关联落地 ${bf.linked} 个）` : ''}${bf.pruned.length > 0 ? `；清理未声明 pending ${bf.pruned.length} 个：${bf.pruned.join('、')}` : ''}`,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const reason = `自动登板失败（不阻断收口）：${msg}`;
    return { ok: false, reason, infoLine: `[INFO] ${reason}` };
  }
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

  // zx_20261217_5 B5（M-30）：回填后按当前板 + 子任务标题刷新方案任务旧 context 字段。
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(planTaskId) as { context_json?: string | null } | undefined;
    if (row?.context_json) {
      const ctx = JSON.parse(row.context_json) as Record<string, unknown>;
      const board = (db.prepare('SELECT milestone FROM wa_plan_milestones WHERE plan_task_id = ?').all(planTaskId) as Array<{ milestone?: unknown }>)
        .map((r) => String(r.milestone ?? '')).filter(Boolean);
      const titles = (db.prepare('SELECT title FROM wa_tasks WHERE parent_task_id = ?').all(planTaskId) as Array<{ title?: unknown }>)
        .map((r) => (typeof r.title === 'string' ? r.title : null));
      const next = updatedMilestoneContext(ctx, board, titles);
      if (next !== ctx) db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(next), planTaskId);
    }
  } catch { /* 刷新旧字段 best-effort，不阻断回填 */ }

  return { registered: msList, linked, docCount, pruned, repaired };
}
