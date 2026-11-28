/**
 * 「父任务为什么还不能收口」的**失败子**判据（zx_20260915 P0-3(c)）。
 *
 * 病根：收口闸的终态白名单一直是 `NOT IN ('completed','failed','archived')`——
 * `failed` 被当作"已了结"，于是**子任务失败不阻塞父任务完成**。
 * 实测 `02adce34` 失败（事件仅 `{"newStatus":"failed"}`），**106 秒后**父任务 M0 `completed`：
 * 父把子的失败**静默吸收**了，里程碑达成与成果汇总随之失真。
 *
 * 判据全仓有 **5 处**同一把尺（只堵一处 = 另外四处照放行，同形复发）：
 *   - `agent-executor.ts` run_close 收口闸 / finalize 收口闸
 *   - `agent-executor.ts` `finalize_task` 工具的两道子任务闸
 *   - `jobs/ai-task.ts` `checkParentTaskAfterChildDone`（D1 兄弟判据）
 * 故「有 failed 子」这一问**只此一处**回答，五处皆从此取——勿在别处手抄 `status = 'failed'`。
 *
 * 顺序要求：**先失败、后未完成**。一个子任务失败时它同时"不在未完成集里"，
 * 若先问未完成，失败子会被静默略过（正是本病灶）。
 *
 * 后路（防死锁）：失败子被处置——重试至 `completed`、或人工 `archived`/标记完成——
 * 之后 `checkParentTaskAfterChildDone` 再判即归零，父任务自动恢复（沿用既有 D1，不新增机制）。
 */

import { boolSetting } from './settings-bool.js';
// zx_20261127_2 B4：「未豁免判据」的唯一判据（人工收口闸与父任务放行同取）。
import { unwaivedFailedCriteria } from './acceptance-waiver.js';

/** 只需 prepare().get()/.all() 的最小库接口（同 settings-bool 范式：可脱 better-sqlite3 跑真实现） */
export interface ChildrenGateDb {
  prepare(sql: string): { get(...args: unknown[]): unknown; all(...args: unknown[]): unknown[] };
}

export interface ChildRow {
  id: string;
  title: string;
}

/**
 * 本父任务下**尚未处置**的失败子任务。空数组 = 无失败子（可继续走既有未完成判据）。
 *
 * 只查 `status = 'failed'` 一态：`archived` 是用户/引擎已处置过的终态（M3-6 已确立不该挡父），
 * 而 `completed` 本就了结。
 *
 * 回退开关 `engine.children_failed_pause`（默认 true）**在本模块内**判（`failedGateOn`，两处读点共用）——
 * 五处调用点因此都是同一句 `failedChildren(db, taskId)`：开关的"键名 + 判据 + 读取动作"三者同源一处。
 * 若把开关留在五处各读一遍，就又回到「一条规则写在多处必然分家」（见 settings-bool.ts 头注释）。
 */
/** 「有 failed 子」的唯一 SQL——`failedChildren` 与严格读数共用（本文件内仍只此一处谓词）。 */
const FAILED_CHILDREN_SQL = "SELECT id, title FROM wa_tasks WHERE parent_task_id = ? AND status = 'failed' ORDER BY created_at ASC";

/** 回退开关是否开着（缺省即开）；读设置失败按"开"论（不因读不到就悄悄放宽一道闸）。 */
function failedGateOn(db: ChildrenGateDb): boolean {
  try {
    const sw = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get('engine.children_failed_pause') as { value?: string } | undefined;
    return boolSetting(sw?.value);
  } catch {
    return true;
  }
}

export function failedChildren(db: ChildrenGateDb, parentId: string): ChildRow[] {
  if (!failedGateOn(db)) return []; // 关 ⇒ 回到旧单判据（failed 视为终态放行）
  try {
    return db.prepare(FAILED_CHILDREN_SQL).all(parentId) as ChildRow[];
  } catch {
    /* 查不出时**不放行**也不拦：按"无失败子"论，由既有未完成判据兜底（不因读库失败把父永久扣住） */
    return [];
  }
}

/**
 * zx_20261116_1 M1（续）：failed 子任务的**严格计数**——只给“暂停因由回退”用。
 *
 * 与 `failedChildren` 同一 SQL、同一开关；区别只在**读失败返回 `null`**（不返回 0）。
 * 「读不到 ⇒ 按无失败子论」只适用于**不放行**的收口闸（读不出时不拦住父收口）；
 * 而这里要做的是**改世界**（把 `children_failed` 降回 `children_incomplete`），
 * 绝不能把“读不到”当成“确无失败子”——否则一次 DB 抖动就会把真正的失败子静默放过。
 */
export function countFailedChildrenStrict(db: ChildrenGateDb, parentId: string): number | null {
  if (!failedGateOn(db)) return 0;
  try {
    const rows = db.prepare(FAILED_CHILDREN_SQL).all(parentId) as ChildRow[];
    return rows.length;
  } catch {
    return null;
  }
}

/** 失败子标题串（系统会话行 / 通知理由共用同一拼法，避免两处各拼一遍） */
export function childNames(rows: ChildRow[]): string {
  return rows.map((c) => c.title).join('; ');
}

/**
 * zx_20261124_3 批4「收」：**已完成但验收未达**的子任务。
 *
 * 病根（怡寿里 2026-11-24 真标本 `9abf3fc8`）：子任务 `status='completed'`，但
 * `goal_achieved=0` / `completion_quality.goal_evidence='acceptance_failed'`；
 * 主任务收口时 `blockFailedChildrenCompletion` 只查 `failed`，于是父任务照常 completed，
 * `finalize_checks` 只打一行 `[PASS] 已完成 4（其中未达目标 1 个）`。
 *
 * 判据：
 *   · 只认**显式** `goal_achieved=0/false`（或 `completion_quality.goal_achieved=false`）；
 *     老数据没有该键 ⇒ 不拦（避免把历史 completed 全部翻红）。
 *   · 已 `acceptance_passed` / `acceptance_passed_with_waivers` ⇒ 不拦。
 *   · `acceptance_check.failed[]` 中仍有**未被豁免**（`waived!==true` 且不在
 *     `acceptance_waiver.items[]`）的条目 ⇒ 拦；failed 为空但 goal=false ⇒ 也拦（交给人工核验）。
 *   · 读库失败按“无未达子”论（返回空），不因一次读失败把父永久扣住。
 *
 * 与 `failedChildren` 互补：那个答“到了头但结果失败”，本函数答“到了头但验收没达成”。
 */
export function unmetCompletedChildren(db: ChildrenGateDb, parentId: string): ChildRow[] {
  try {
    const rows = db.prepare(
      "SELECT id, title, context_json FROM wa_tasks WHERE parent_task_id = ? AND status = 'completed' ORDER BY created_at ASC",
    ).all(parentId) as Array<{ id?: unknown; title?: unknown; context_json?: unknown }>;
    return rows
      .filter((r) => isUnmetCompleted(r.context_json))
      .map((r) => ({ id: String(r.id ?? ''), title: String(r.title ?? '') }))
      .filter((r) => r.id);
  } catch {
    return [];
  }
}

/** 单行判定（纯函数，rr 可直测）：`true` = 已完成但验收未达且仍有未豁免项。 */
export function isUnmetCompleted(rawContext: unknown): boolean {
  let ctx: Record<string, unknown>;
  try {
    ctx = typeof rawContext === 'string'
      ? JSON.parse(rawContext || '{}') as Record<string, unknown>
      : (rawContext && typeof rawContext === 'object' ? rawContext as Record<string, unknown> : {});
  } catch {
    return false;
  }
  // 先取局部再判型：避免 `completion_quality ===` 被 C-3 的“赋值点”正则误读成写入（比较不是写账）。
  const cq = ctx.completion_quality;
  const quality = (cq && typeof cq === 'object') ? cq as Record<string, unknown> : {};
  const goal = ctx.goal_achieved;
  const goalFalse = goal === 0 || goal === false || quality.goal_achieved === false;
  if (!goalFalse) return false;
  // zx_20261125_4 批三「题」：**没有题目**不等于**没通过**。
  //   真标本：`[Sub] 代跑 git status`（2aee102d）无验收标准，`acceptance_check.reason='no_criteria'`、
  //   `criteria_total=0`、`failed=[]`、`goal_achieved=false` ⇒ 本函数判“验收未达”，父任务
  //   `aad0b67e` 被 `children_unmet` 永久卡住；而 `writeAcceptanceWaiver` 对空 failed 回 `NO_CRITERIA`，
  //   GUI 对已完成子任务也没有豁免入口——形成**没有任何出路的死锁**。
  //   这与 `pause-reason.ts` 自己写的口径矛盾（`no_criteria` 那一类不暂停）。故：显式“无题”一律不罚；
  //   有题未判成（`unjudged`）与判了未过（`acceptance_failed`）仍照旧拦。
  const accRaw = (ctx.acceptance_check && typeof ctx.acceptance_check === 'object')
    ? ctx.acceptance_check as { reason?: unknown; criteria_total?: unknown; checked_at?: unknown }
    : undefined;
  const accReason = String(accRaw?.reason ?? '');
  const accTotal = Number(accRaw?.criteria_total);
  const noQuestion = !!accRaw && !!accRaw.checked_at && (
    accReason === 'no_criteria'
    || accReason === 'no_user_criteria'
    || (Number.isFinite(accTotal) && accTotal === 0)
  );
  if (noQuestion) return false;
  const evidence = String(quality.goal_evidence ?? '');
  if (evidence === 'acceptance_passed' || evidence === 'acceptance_passed_with_waivers') return false;
  const check = (ctx.acceptance_check && typeof ctx.acceptance_check === 'object')
    ? ctx.acceptance_check as { failed?: unknown }
    : {};
  const failed = Array.isArray(check.failed) ? check.failed as Array<Record<string, unknown>> : [];
  if (failed.length === 0) return true; // 显式 goal=false 但没留 failed 明细：交给人工核验
  // zx_20261127_2 B4：未豁免判据的唯一判据在 `acceptance-waiver.ts`——人工收口闸同取，不再各抄一份。
  return unwaivedFailedCriteria(ctx).length > 0;
}

/**
 * 本父任务下**非终态**的子任务（`status NOT IN ('completed','failed','archived')`）。
 *
 * 与 `failedChildren` 互补：它答"还没到头的"，`failedChildren` 答"到了头但结果不可接受的"。
 *
 * ⚠ **不读开关**：`engine.children_failed_pause` 只决定"failed 是否算妨碍收口"，而"还在跑"的子任务
 *   在任何口径下都妨碍父收口（旧判据亦然）。故本函数恒用同一把尺、恒不受开关影响。
 *
 * 收口闸（`exec-finalize.ts` 的 `unfinishedAtClose`）与"过早结束"闸（`exec-close.ts` 的 `prematureEnd`）
 *   **同取此处**——同一条"还没了结"若写两处，就会从缝里溜回"闸说没 pending、判卷说有过早"的分家
 *   （zx_20261013_2 批二即从这条缝里照出真库标本 `7c39678e`）。
 */
export function unfinishedChildren(db: ChildrenGateDb, parentId: string): ChildRow[] {
  return db
    .prepare("SELECT id, title FROM wa_tasks WHERE parent_task_id = ? AND status NOT IN ('completed','failed','archived')")
    .all(parentId) as ChildRow[];
}

/**
 * 父任务此刻**是否在等子任务**（收口前的"还没了结"信号）。
 *
 * 用于 `exec-close.ts` 的 `prematureEnd` 闸：预算/步数到顶 + 还有子任务没了结 ⇒
 *   **"过早结束"这一判断本身不成立**（不是过早，是**在等**）⇒ 该闸不得抢在良性子任务闸之前
 *   把父判成"低分过早结束"。真库标本 `7c39678e`（2026-10-13）：整份 8 里程碑方案只做完 M0
 *   ⇒ 拿整份方案判卷必得 45 分、落 `quality_below_bar`；而按良性闸本应落 `children_incomplete`
 *   （"非故障，待子任务完成自动恢复"）——**门是自己关的，锁也是自己上的**。
 *
 * 判据 = 失败子 ∪ 非终态子，**先失败、后未完成**（同本文件头注释的顺序要求：失败子同时
 *   "不在未完成集里"，只问未完成会把它静默略过）。
 *
 * 读库失败按"没在等"论（false）：闸门退回改动前的行为（照常判 `prematureEnd`），方向是
 *   **不因判据自身读不到库而更放宽或更收紧**——与 `failedChildren` 的降级同向。
 */
export function childrenPendingAttention(db: ChildrenGateDb, parentId: string): boolean {
  try {
    return failedChildren(db, parentId).length > 0 || unfinishedChildren(db, parentId).length > 0;
  } catch {
    return false;
  }
}
