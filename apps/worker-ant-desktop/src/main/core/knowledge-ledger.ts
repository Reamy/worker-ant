/**
 * zx_20261125_1 批5「知·我」（道德经·知不知上 / 王阳明·知行合一）：
 * **项目 / 岗位 / 用户三视角的只读知识总账**。
 *
 * 回答同一组问题：**有什么、从哪来、最近一次是什么时候**。三视角各指向既有真源表，
 * 本模块**不新增表、不写库**（`INSERT/UPDATE/DELETE` 一处都没有）。
 *
 * 两条纪律：
 *   1. **读不到 ≠ 0**：每项独立查表；表缺失/查询失败 ⇒ `available:false` + `reason`，
 *      不回落成"这类知识没有"（那会把"没读到"说成一个事实）。
 *   2. **计数用 COUNT(*)**：不取行数再 `length`，避免展示上限悄悄改变计数。
 *
 * ⚠ 零 electron / 零网络 / 零 LLM：rr 可用 `node:sqlite` 内存库直跑真实现。
 */
import { MEM_LIVE_SQL } from './memory-lifecycle.js';
import { habitSuggestions } from './user-habits.js';

/** 本模块用到的库窄面（只读）——rr 传内存库即可跑真实现。 */
export interface LedgerDb {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
  };
}

export type LedgerScope = 'project' | 'position' | 'user';

/** 一项台账：计数 + 最近时刻；读不到就如实 `available:false`（不补 0）。 */
export interface LedgerItem {
  /** 稳定键（界面/断言按它定位，不按中文名）。 */
  key: string;
  label: string;
  count: number;
  /** 该来源里最新一行的时刻（DB 原样，UTC 无 Z）；空串 = 无行或该表无时间列。 */
  latestAt: string;
  available: boolean;
  /** `available:false` 时的原因（缺表 / 读失败 / 对象不存在）。 */
  reason?: string;
  /** 派生项（不是一张表里的行，例如习惯建议）——界面据此不把它当"存量条数"。 */
  derived?: boolean;
}

export interface ScopeLedger {
  scope: LedgerScope;
  id: string;
  items: LedgerItem[];
}

function errText(e: unknown): string {
  return (e as Error)?.message || String(e);
}

function tableExists(db: LedgerDb, name: string): boolean {
  try {
    const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as
      | { ok?: number }
      | undefined;
    return Number(row?.ok) === 1;
  } catch {
    return false;
  }
}

function rowExists(db: LedgerDb, table: string, id: string): boolean {
  if (!tableExists(db, table)) return false;
  try {
    return !!db.prepare(`SELECT 1 AS ok FROM ${table} WHERE id = ?`).get(id);
  } catch {
    return false;
  }
}

function toCount(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function toLatest(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

function unavailable(key: string, label: string, reason: string): LedgerItem {
  return { key, label, count: 0, latestAt: '', available: false, reason };
}

/**
 * 一项「COUNT(*) + MAX(时间列)」。`tables` 里的任何一张缺失都算读不到（联表项尤需）。
 * `latestExpr` 缺省取 `updated_at`，没有该列的表显式传 `created_at` 或 `''`。
 */
function readCountItem(
  db: LedgerDb,
  opts: {
    key: string;
    label: string;
    tables: string[];
    sql: string;
    params: unknown[];
  },
): LedgerItem {
  const missing = opts.tables.find((t) => !tableExists(db, t));
  if (missing) return unavailable(opts.key, opts.label, `缺少表 ${missing}`);
  try {
    const row = db.prepare(opts.sql).get(...opts.params) as Record<string, unknown> | undefined;
    return {
      key: opts.key,
      label: opts.label,
      count: toCount(row?.c),
      latestAt: toLatest(row?.latest),
      available: true,
    };
  } catch (e) {
    return unavailable(opts.key, opts.label, errText(e));
  }
}

/** 项目不存在 ⇒ 整组如实不可用（不是"这个项目有 0 条知识"）。 */
function projectMissing(db: LedgerDb): string | null {
  if (!tableExists(db, 'wa_projects')) return '缺少表 wa_projects';
  return null;
}

/* ── 项目视角 ───────────────────────────────────────────────── */

/**
 * `projectLedger(db, projectId)`：项目知识 / 须知 / 技能 / 绑定岗位经验 / 项目记忆 / 知识卡。
 *
 * 与 `knowledge:stats` 的分界：那个回答"注入成效"；这个回答"**存量**有哪些、各多少、最近何时"。
 */
export function projectLedger(db: LedgerDb, projectId: string): ScopeLedger {
  const id = String(projectId ?? '').trim();
  const items: LedgerItem[] = [];
  if (!id) {
    return { scope: 'project', id, items: [unavailable('project', '项目', '缺少项目 id')] };
  }
  const missing = projectMissing(db);
  if (missing) {
    return {
      scope: 'project',
      id,
      items: [
        unavailable('knowledge', '项目知识', missing),
        unavailable('brief', '项目须知', missing),
        unavailable('skills', '项目技能', missing),
        unavailable('lessons', '岗位经验', missing),
        unavailable('memories', '项目记忆', missing),
        unavailable('cards', '知识卡', missing),
      ],
    };
  }
  if (!rowExists(db, 'wa_projects', id)) {
    return { scope: 'project', id, items: [unavailable('project', '项目', '项目不存在')] };
  }

  items.push(readCountItem(db, {
    key: 'knowledge', label: '项目知识', tables: ['wa_project_knowledge'],
    sql: 'SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), \'\') AS latest FROM wa_project_knowledge WHERE project_id = ?',
    params: [id],
  }));
  items.push(readCountItem(db, {
    key: 'brief', label: '项目须知', tables: ['wa_project_briefs'],
    sql: 'SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), \'\') AS latest FROM wa_project_briefs WHERE project_id = ?',
    params: [id],
  }));
  items.push(readCountItem(db, {
    key: 'skills', label: '项目技能', tables: ['wa_project_skills'],
    sql: 'SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), \'\') AS latest FROM wa_project_skills WHERE project_id = ?',
    params: [id],
  }));
  items.push(readCountItem(db, {
    key: 'lessons', label: '绑定岗位经验', tables: ['wa_position_lessons'],
    sql: 'SELECT COUNT(*) AS c, COALESCE(MAX(created_at), \'\') AS latest FROM wa_position_lessons WHERE project_id = ?',
    params: [id],
  }));
  items.push(readCountItem(db, {
    key: 'memories', label: '项目记忆', tables: ['wa_memories'],
    sql: `SELECT COUNT(*) AS c, COALESCE(MAX(COALESCE(updated_at, created_at)), '') AS latest
            FROM wa_memories WHERE project_id = ? AND ${MEM_LIVE_SQL}`,
    params: [id],
  }));
  items.push(readCountItem(db, {
    key: 'cards', label: '知识卡', tables: ['wa_knowledge_cards'],
    sql: 'SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), \'\') AS latest FROM wa_knowledge_cards WHERE project_id = ?',
    params: [id],
  }));

  return { scope: 'project', id, items };
}

/* ── 岗位视角 ───────────────────────────────────────────────── */

/** 岗位知识 `knowledge_json` 的条数（数组长度；坏 JSON 如实不可用，不按 0 交差）。 */
function positionKnowledgeItem(db: LedgerDb, positionId: string): LedgerItem {
  if (!tableExists(db, 'wa_positions')) return unavailable('knowledge', '岗位知识', '缺少表 wa_positions');
  try {
    const row = db.prepare(
      "SELECT knowledge_json AS k, COALESCE(updated_at, created_at) AS latest FROM wa_positions WHERE id = ?",
    ).get(positionId) as { k?: unknown; latest?: unknown } | undefined;
    if (!row) return unavailable('knowledge', '岗位知识', '岗位不存在');
    const raw = String(row.k ?? '[]');
    let arr: unknown;
    try {
      arr = JSON.parse(raw);
    } catch {
      return unavailable('knowledge', '岗位知识', 'knowledge_json 不是合法 JSON');
    }
    if (!Array.isArray(arr)) return unavailable('knowledge', '岗位知识', 'knowledge_json 不是数组');
    return {
      key: 'knowledge',
      label: '岗位知识',
      count: arr.length,
      latestAt: toLatest(row.latest),
      available: true,
    };
  } catch (e) {
    return unavailable('knowledge', '岗位知识', errText(e));
  }
}

/**
 * `positionLedger(db, positionId)`：经验（待审/已采纳/已退役）、技能、岗位知识、
 * 任务数、注入账实绩。经验按**状态与退役戳**分项——一个数说不清三种去处。
 */
export function positionLedger(db: LedgerDb, positionId: string): ScopeLedger {
  const id = String(positionId ?? '').trim();
  const items: LedgerItem[] = [];
  if (!id) {
    return { scope: 'position', id, items: [unavailable('position', '岗位', '缺少岗位 id')] };
  }
  if (!tableExists(db, 'wa_positions')) {
    return { scope: 'position', id, items: [unavailable('position', '岗位', '缺少表 wa_positions')] };
  }
  if (!rowExists(db, 'wa_positions', id)) {
    return { scope: 'position', id, items: [unavailable('position', '岗位', '岗位不存在')] };
  }

  items.push(readCountItem(db, {
    key: 'lessons_pending', label: '待审经验', tables: ['wa_position_lessons'],
    sql: `SELECT COUNT(*) AS c, COALESCE(MAX(created_at), '') AS latest
            FROM wa_position_lessons WHERE position_id = ? AND status = 'pending'`,
    params: [id],
  }));
  items.push(readCountItem(db, {
    key: 'lessons_accepted', label: '已采纳经验', tables: ['wa_position_lessons'],
    sql: `SELECT COUNT(*) AS c, COALESCE(MAX(COALESCE(decided_at, created_at)), '') AS latest
            FROM wa_position_lessons WHERE position_id = ? AND status = 'accepted'`,
    params: [id],
  }));
  items.push(readCountItem(db, {
    key: 'lessons_retired', label: '已退役经验', tables: ['wa_position_lessons'],
    sql: `SELECT COUNT(*) AS c, COALESCE(MAX(COALESCE(retired_at, created_at)), '') AS latest
            FROM wa_position_lessons
           WHERE position_id = ? AND retired_at IS NOT NULL AND retired_at <> ''`,
    params: [id],
  }));
  items.push(readCountItem(db, {
    key: 'skills', label: '岗位技能', tables: ['wa_position_skills'],
    sql: 'SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), \'\') AS latest FROM wa_position_skills WHERE position_id = ?',
    params: [id],
  }));
  items.push(positionKnowledgeItem(db, id));
  items.push(readCountItem(db, {
    key: 'tasks', label: '任务数', tables: ['wa_tasks'],
    sql: `SELECT COUNT(*) AS c, COALESCE(MAX(COALESCE(updated_at, created_at)), '') AS latest
            FROM wa_tasks WHERE position_id = ?`,
    params: [id],
  }));
  items.push(readCountItem(db, {
    key: 'injections', label: '注入实绩', tables: ['wa_context_injections', 'wa_tasks'],
    sql: `SELECT COUNT(*) AS c, COALESCE(MAX(ci.created_at), '') AS latest
            FROM wa_context_injections ci JOIN wa_tasks t ON t.id = ci.task_id
           WHERE t.position_id = ? AND ci.source = 'position'`,
    params: [id],
  }));

  return { scope: 'position', id, items };
}

/* ── 用户视角 ───────────────────────────────────────────────── */

/**
 * `userLedger(db, userId)`：偏好（第三中心 `wa_user_preferences`；旧库回落 semantic 全局）、
 * 习惯建议（派生，不落库）、偏好注入账（`source='memory'` 且 `ref_id` 指向该用户偏好的行）。
 *
 * 注入账没有 user_id 列；按"被注入的是谁的偏好"归属——这是既有表能给出的唯一忠实归法。
 */
export function userLedger(db: LedgerDb, userId: string): ScopeLedger {
  const id = String(userId ?? '').trim();
  if (!id) {
    return { scope: 'user', id, items: [unavailable('user', '用户', '缺少用户 id')] };
  }

  const preferenceSql = `WHERE user_id = ? AND memory_type = 'semantic' AND project_id IS NULL AND ${MEM_LIVE_SQL}`;
  // zx_20261129_3 B1：第三记忆中心接管后，偏好不再写 `wa_memories`——账本须以新表为准；
  //   旧构建/未迁移库回落到旧查询（同一标签，读数源随迁移状态切换，不双计）。
  const centerReady = tableExists(db, 'wa_user_preferences');
  const items: LedgerItem[] = [];
  items.push(readCountItem(db, {
    key: 'preferences', label: '已记住的偏好', tables: centerReady ? ['wa_user_preferences'] : ['wa_memories'],
    sql: centerReady
      ? `SELECT COUNT(*) AS c, COALESCE(MAX(COALESCE(updated_at, created_at)), '') AS latest
           FROM wa_user_preferences WHERE user_id = ? AND status = 'accepted'`
      : `SELECT COUNT(*) AS c, COALESCE(MAX(COALESCE(updated_at, created_at)), '') AS latest
           FROM wa_memories ${preferenceSql}`,
    params: [id],
  }));

  // 习惯建议是**读时派生**的，不是一行存量；样本不足时就是 0 条建议（count=0 但不代表"没有习惯"）。
  if (tableExists(db, 'wa_tasks') && tableExists(db, 'wa_projects')) {
    try {
      const suggestions = habitSuggestions(db, id);
      items.push({
        key: 'habits', label: '习惯建议', count: suggestions.length, latestAt: '',
        available: true, derived: true,
      });
    } catch (e) {
      items.push(unavailable('habits', '习惯建议', errText(e)));
    }
  } else {
    items.push(unavailable('habits', '习惯建议', '缺少表 wa_tasks / wa_projects'));
  }

  items.push(readCountItem(db, {
    key: 'injections', label: '偏好注入账', tables: centerReady ? ['wa_context_injections', 'wa_user_preferences'] : ['wa_context_injections', 'wa_memories'],
    // zx_20261126_2 B2：新来源 `user_preference` 是偏好区的真账；`memory` 保留为历史行（偏好也可能被
    //   记忆检索顺带注入过）。两源都算，才算"这条偏好被用上过几次"的完整事实。
    // zx_20261129_3：偏好 id 的来源随迁移状态切换（新表生效 / 旧表兜底），不双计。
    sql: `SELECT COUNT(*) AS c, COALESCE(MAX(ci.created_at), '') AS latest
            FROM wa_context_injections ci
           WHERE ci.source IN ('memory', 'user_preference')
             AND ci.ref_id IN (
               ${
                 centerReady
                   ? `SELECT id FROM wa_user_preferences WHERE user_id = ? AND status = 'accepted'
                      UNION SELECT id FROM wa_memories ${preferenceSql}`
                   : `SELECT id FROM wa_memories ${preferenceSql}`
               }
             )`,
    // 新表 + 旧表两段各一个 `?`（历史注入账指向旧记忆 id，不能被迁移"洗掉"）。
    params: centerReady ? [id, id] : [id],
  }));

  return { scope: 'user', id, items };
}

/** 统一的 IPC 入口：按 scope 分派，未知 scope 不猜（返回空 + 不可用项）。 */
export function knowledgeLedger(db: LedgerDb, scope: LedgerScope, id: string): ScopeLedger {
  switch (scope) {
    case 'project': return projectLedger(db, id);
    case 'position': return positionLedger(db, id);
    case 'user': return userLedger(db, id);
    default: return { scope, id, items: [unavailable('scope', '范围', `未知 scope ${String(scope)}`)] };
  }
}
