/**
 * S2（`plans/improve/zx_20261208_4.md` §5）「可计数即计数，不造数」——
 *   **导航徽标的唯一计数真源**（单文件、零 electron、零网络、零 IO，rr 可用内存库直跑）。
 *
 * 病根（方案 §5 现状锚点）：`/im` 的未读红点早已证明「main 算一次 → 推送 → renderer 只 setState」这条范式可行，
 *   但另外三处口径（`/tasks` 需你管、`/inbox` 待审、`/` 自进化待批）在侧栏上是**空白**——
 *   用户要逐页翻才知道「有没有事等我」。本模块把这四处合成**一次计算、一次推送**。
 *
 * 只做两件事：
 *   ① `computeNavBadges(db)`：四个口径各读一次**既有真源**（不新存一份账、不改任务状态机、不动任何写口）；
 *   ② 刷新入口（定义在本文件，全仓唯一）+ 合并窗口 `scheduleNavBadgesRefresh`：算完交给注入的 sink
 *      （main 注入成 `appEventForwarder.forward('nav.badges', …)`，与 `im.unread` 同一条出口），
 *      并返回这一次算得的值（供 `nav:badges` IPC 的初值自取）。
 *
 * 四条纪律（对应方案 §5 的「不做」逐条）：
 *   1. **不自起时钟**：本模块没有 `setInterval`；`scheduleNavBadgesRefresh` 只是把同一批事件**合并成一个 300ms 窗口**
 *      （与 S6 事件通道「100ms 合并」同一取舍）。驱动来自既有事件与既有 20s 在场扫描，**没有新增轮询定时器**。
 *   2. **不造数**：任一路读不到 ⇒ 该键为 0（徽标即不渲染，宁缺不编），且不影响其余三路；
 *      「0」在这里表示「没有可显示的件数」，不表示「已确认为 0」（读失败与真空在界面上都表现为无徽标）。
 *   3. **同一条尺**：IM 未读仍只由 `im/im-unread.ts` 的 `computeImUnread` 算（本模块**不写** inbound COUNT SQL，
 *      `rr_zx_20260914_2` S4.1 的「inbound 计数读点全落在 im-unread.ts」结构钉照旧成立）；
 *      待办仍只由 `im/approval-inbox.ts` 的 `buildApprovalInbox` 派生；待批提案仍只由 `knowledge-inbox` 的同一条判据。
 *   4. **跃迁才说**：与上一次推出去的值相同 ⇒ 不再推（避免 20s 一次的空推把 renderer 的 `approvals` 键刷新叫醒）。
 */
import type Database from 'better-sqlite3';
import { computeImUnread } from './im/im-unread.js';
import { buildApprovalInbox } from './im/approval-inbox.js';
import { pendingProposalCount } from './knowledge-inbox.js';

/** 四个带徽标入口的计数键（与 `renderer/src/lib/navConfig.ts` 里 `badge.key` 一一对应）。 */
export type NavBadgeKey = 'tasks' | 'inbox' | 'selfEvolve' | 'im';

/** 一次算得的四数（键齐全：缺省即 0，不写 undefined——renderer 一端直接取值，不再判空）。 */
export type NavBadges = Record<NavBadgeKey, number>;

/** 键清单（renderer 侧与 rr 用它核对「一一对应」；顺序即语义顺序，不参与排序展示）。 */
export const NAV_BADGE_KEYS: readonly NavBadgeKey[] = ['tasks', 'inbox', 'selfEvolve', 'im'];

/**
 * 零人工自解的暂停因由——这两类**不算**「需你管」：
 *   · `children_incomplete`：因**等自己的子任务**而暂停，子任务全部结束会零人工自解（见 `dep-graph.ts:27`）；
 *   · `waiting_background_job`：因**等后台作业**而暂停，作业到终态由调度器续跑（见 `task-scheduler.ts:616`）。
 * 其余暂停（`awaiting_input` 等你答、验收未过、人工冻结……）都要人动手，故计入。
 */
const SELF_RESOLVING_PAUSE_REASONS = ['children_incomplete', 'waiting_background_job'] as const;

/** 显示端（main 注入）。未注入时只算不显示（回归/无 GUI 场景）。 */
let _sink: ((b: NavBadges) => void) | null = null;
/** 上一次真正推出去的值——用于「跃迁才说」。 */
let _last: NavBadges | null = null;
/** 合并窗口句柄（同一批事件只算一次）。 */
let _pendingTimer: NodeJS.Timeout | null = null;

/** 注入/撤销显示端（main 侧接到 `appEventForwarder`）。 */
export function setNavBadgesSink(fn: ((b: NavBadges) => void) | null): void {
  _sink = fn;
  // 换 sink 时清掉「上次推过什么」：新窗口（或新进程）还没有这份数，必须重新推一次。
  _last = null;
}

/** 单路读的安全壳：读不到 ⇒ 0（本路不显示徽标），异常不外溢、不影响其余三路。 */
function safeCount(fn: () => number): number {
  try {
    const n = fn();
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

/**
 * 需你管的任务数——`paused` 且暂停因由**不是**零人工自解那两类。
 *
 * 为什么按 `context_json.pause_reason` 判、而不是按 `status='paused'` 一锅端：
 *   等子任务 / 等后台作业这两类暂停会自动解开，把它们计入「需你管」就是**造数**（用户白点一趟）。
 * `json_valid` 守卫：历史脏 `context_json` 不让整条 SQL 抛错（抛错即整路为 0，宁可少算也不编）。
 */
function countTasksNeedYou(db: Database.Database): number {
  const marks = SELF_RESOLVING_PAUSE_REASONS.map(() => '?').join(',');
  const sql = `SELECT COUNT(*) AS n FROM wa_tasks
                WHERE status = 'paused'
                  AND COALESCE(
                        CASE WHEN json_valid(context_json) THEN json_extract(context_json, '$.pause_reason') END,
                        ''
                      ) NOT IN (${marks})`;
  const row = db.prepare(sql).get(...SELF_RESOLVING_PAUSE_REASONS) as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

/** 待审件数——与 `/inbox` 页、与 IM「授权待办」提示同一份 `buildApprovalInbox`（五段合计；S5 起含跨机派单待确认）。 */
function countInbox(db: Database.Database): number {
  const inbox = buildApprovalInbox(db);
  return inbox.terminals.length + inbox.devices.length + inbox.questions.length + inbox.schedules.length + inbox.relays.length;
}

/**
 * 算一次四数。**纯读**：不写库、不发事件、不动状态机（调用方决定推不推）。
 *
 * 键与落点（与 `renderer/src/lib/navConfig.ts` 的四处 `badge` 一一对应）：
 *   · `tasks`      → `/tasks`  「N 件任务需你管」
 *   · `inbox`      → `/inbox`  「N 件授权待办（知识待办见待办页）」
 *   · `selfEvolve` → `/`       「N 件自进化提案待批」（用户裁定：挂既有「总览」入口，不新增入口）
 *   · `im`         → `/im`     「N 条未读消息」
 */
export function computeNavBadges(db: Database.Database): NavBadges {
  return {
    tasks: safeCount(() => countTasksNeedYou(db)),
    inbox: safeCount(() => countInbox(db)),
    selfEvolve: safeCount(() => pendingProposalCount(db as unknown as Parameters<typeof pendingProposalCount>[0])),
    im: safeCount(() => computeImUnread(db)),
  };
}

/**
 * 内部实现：算 → 有变化才推 → 返回本次值。
 *
 * 「有变化才推」的理由：20s 在场扫描会定期调到这里，若每次都推，renderer 的 `approvals` 键
 *   订阅方（`/inbox` 页的 liveQuery）会被无谓叫醒——那是噪声，不是「跃迁」。
 */
function runRefresh(db: Database.Database): NavBadges {
  const next = computeNavBadges(db);
  const changed = !_last || NAV_BADGE_KEYS.some((k) => _last![k] !== next[k]);
  _last = next;
  if (changed) {
    try { _sink?.(next); } catch { /* 显示端异常不影响记账 */ }
  }
  return next;
}

/**
 * 本模块**唯一**的刷新入口：算子现在跑一次，并按需推给显示端。
 *
 * @returns 本次算得的四数（`nav:badges` IPC 的初值自取也走这里，保证「自取」与「推送」同一把尺）。
 */
export function refreshNavBadges(db: Database.Database): NavBadges {
  return runRefresh(db);
}

/**
 * 合并刷新：同一批事件（如一次任务收口连发 status_changed + completed + 内存沉淀）只算一次。
 *
 * ⚠ 这**不是**轮询定时器：没有它也会算（下一跳事件/20s 扫描照样触发），它只是把同一批里的重复触发收成一次。
 * `delayMs = 0` 用于启动首推（下一个 tick 立刻算，不阻塞启动路径）。
 */
export function scheduleNavBadgesRefresh(db: Database.Database, delayMs = 300): void {
  if (_pendingTimer) return; // 窗口内已在排队：这一批合并进去，不重复算
  _pendingTimer = setTimeout(() => {
    _pendingTimer = null;
    try { runRefresh(db); } catch { /* 扫描失败不影响主流程 */ }
  }, Math.max(0, delayMs));
  // 不让合并窗口把进程吊住（退出时无需专门清理）。
  _pendingTimer.unref?.();
}
