/**
 * zx_20261011_4 M1（道德经·知止 / 维特根斯坦·意义即使用）: 跨机**编排**的最小真源——
 *   "本机某件子任务已交由他机执行"这**一个事实**的唯一记法。
 *
 * 为什么不新增持久化 status（用户 2026-10-11 裁定，见方案 §决策）：
 *   本仓纪律要求新增持久化枚举值须**穷举全部读取谓词**（SQL / 内存 / 局部变量 / 第二进程词表落点四形态），
 *   漏一处即静默错。故"已外派"不落成 status，而落成 `context_json` 三键：
 *   - 子任务仍留 `status='pending'`（本地调度器据本模块的判据**显式排除**它、并留可见理由，防静默分叉）；
 *   - 三个键同此一处读写，键名散落即"同一件事两个名字"，必有一处漂（承 `NODE_REQUEST_ID_KEY` 的教训）。
 *
 * ⚠ `TaskManager.updateContext` 是**整体替换** context_json（`UPDATE wa_tasks SET context_json=?`）——
 *   故本模块的写口一律**读-改-写整份**（在此一处实现，调用点不得各写一份 RMW，否则相互抹键）。
 * ⚠ 本模块**不触网、不引 electron/better-sqlite3**：只吃最小库接口（`OrchestrateDb`），
 *   故受控回归可**直引真实现**直跑（同 `node-identity.ts` / `node-card.ts` 范式）。
 */
import { NODE_SETTING_KEYS, readNodeSetting, type NodeSettingDb } from './node-identity.js';
import { REMOTE_ASSIGN_NODE_KEY } from './remote-assign-key.js';

/** 读设置 / 读写 `wa_tasks` 的最小库接口（使本模块可脱 better-sqlite3 被 rr 直跑）。 */
export interface OrchestrateDb extends NodeSettingDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    run(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
}

/**
 * "已外派"三键——**一处真源**。
 *   - `assigned_node_id`：承接该子任务的他机 node_id（面板上屏用）。
 *   - `assigned_request_id`：对应的 ANS `ans_node_requests.id`（远端驱动据它读回；它**非空即"单已出去"**）。
 *   - `assigned_at`：外派时刻（ISO8601，UTC）——远端驱动的**超时收回**据此判定。
 */
export { REMOTE_ASSIGN_NODE_KEY };
export const REMOTE_ASSIGN_REQUEST_KEY = 'assigned_request_id';
export const REMOTE_ASSIGN_AT_KEY = 'assigned_at';

/**
 * M4: 远端**回传结果**在 `context_json` 的落点键——**一处真源**（写口 `node-remote-driver.ts`，
 *   读口任务详情投影）。
 *   - `remote_result`：远端回传的原始结果（结构化）。
 *   - `completion_summary`：人话摘要（父任务逐子简报与面板下钻同引它）。
 *   - `remote_result_at`：回传时刻（ISO）。
 *   ⚠ 名字散落即"同一件事两个名字"（承三键的教训）——写读两侧一律引此常量，不再手抄字面量。
 */
export const REMOTE_RESULT_KEY = 'remote_result';
export const REMOTE_SUMMARY_KEY = 'completion_summary';
export const REMOTE_RESULT_AT_KEY = 'remote_result_at';

/**
 * zx_20261101_2 M4（毛选·没有调查没有发言权 / 道德经·知止）: **外派尝试账**——一处真源。
 *   - `remote_attempts`：每次**真派出去**一记（首派与每次改派各一条），带该次的节点/单号/时刻/结局；
 *   - `remote_category`：首次派发时定下的**类目**（改派按它再选人，不靠回猜标题）。
 * 上限（`REMOTE_DISPATCH_MAX`）在这里定：首派 1 次 + 改派 ≤2 次；超限不再改派，交回原失败收口。
 * 记录最多留 `REMOTE_ATTEMPT_RECORDS_MAX` 条（超限丢最旧，防 context 无界增长）。
 */
export const REMOTE_ATTEMPTS_KEY = 'remote_attempts';
export const REMOTE_CATEGORY_KEY = 'remote_category';
/**
 * zx_20261104_3 M2：**派单理由**（ANS 择机快照）在 `context_json` 的落点键。
 *   只存 ANS 给的那份，不裁剪不补默认值（没给 = `null`，界面如实说"ANS 未提供"）。
 */
export const REMOTE_SELECTION_KEY = 'remote_selection_json';
export const REMOTE_DISPATCH_MAX = 3;
export const REMOTE_ATTEMPT_RECORDS_MAX = 5;

/** 一次外派的记账（`result` 取 `dispatched|done|failed|cancelled|timeout`）。 */
export interface RemoteAttempt {
  nodeId: string;
  requestId: string;
  at: string;
  result: string;
  reason?: string;
}

/** 从已解析的 context 对象里取尝试账（只认字段齐的条目；坏形状一律丢弃，不伪造记录）。 */
export function attemptsFromCtx(ctx: Record<string, unknown>): RemoteAttempt[] {
  const raw = ctx[REMOTE_ATTEMPTS_KEY];
  if (!Array.isArray(raw)) return [];
  const out: RemoteAttempt[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    const nodeId = typeof o.nodeId === 'string' ? o.nodeId : '';
    const requestId = typeof o.requestId === 'string' ? o.requestId : '';
    if (!nodeId && !requestId) continue;
    out.push({
      nodeId,
      requestId,
      at: typeof o.at === 'string' ? o.at : '',
      result: typeof o.result === 'string' && o.result ? o.result : 'dispatched',
      ...(typeof o.reason === 'string' && o.reason ? { reason: o.reason } : {}),
    });
  }
  return out;
}

/** 从 context_json 各形态取尝试账。 */
export function remoteAttemptsOf(contextJson: string | Buffer | null | undefined): RemoteAttempt[] {
  return attemptsFromCtx(parseCtx(contextJson));
}

/** 首次派发时记下的类目（未记 / 非串 ⇒ `''`，调用方自行回落任务形态）。 */
export function remoteCategoryOf(contextJson: string | Buffer | null | undefined): string {
  const v = parseCtx(contextJson)[REMOTE_CATEGORY_KEY];
  return typeof v === 'string' ? v : '';
}

/**
 * zx_20261104_3 M2：ANS 择机快照（"为什么派给它"）。未记 / 坏形状 ⇒ `null`（**不伪造理由**）。
 *   形状原样透传：字段随 ANS 演进，桌面不在这里裁剪或补默认值。
 */
export function remoteSelectionOf(contextJson: string | Buffer | null | undefined): Record<string, unknown> | null {
  const v = parseCtx(contextJson)[REMOTE_SELECTION_KEY];
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** 追加一记尝试（读-改-写整份；超上限丢最旧）。任务不存在 / 写失败 ⇒ `false`。 */
export function appendRemoteAttempt(db: OrchestrateDb, taskId: string, attempt: RemoteAttempt): boolean {
  const ctx = readTaskCtx(db, taskId);
  if (ctx === null) return false;
  const list = attemptsFromCtx(ctx);
  list.push(attempt);
  ctx[REMOTE_ATTEMPTS_KEY] = list.slice(-REMOTE_ATTEMPT_RECORDS_MAX);
  return writeTaskCtx(db, taskId, ctx);
}

/**
 * 更新某次派发的结局（按 `requestId` 找**最后**一条）。找不到 / 写失败 ⇒ `false`
 *   ——**不新建**一条假记录（没派过就是没派过）。
 */
export function markRemoteAttemptResult(
  db: OrchestrateDb,
  taskId: string,
  requestId: string,
  result: string,
  reason?: string,
): boolean {
  const ctx = readTaskCtx(db, taskId);
  if (ctx === null) return false;
  const list = attemptsFromCtx(ctx);
  let hit = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]!.requestId === requestId) { hit = i; break; }
  }
  if (hit < 0) return false;
  const cur = list[hit]!;
  list[hit] = { ...cur, result, ...(reason ? { reason } : {}) };
  ctx[REMOTE_ATTEMPTS_KEY] = list;
  return writeTaskCtx(db, taskId, ctx);
}

/**
 * 编排模式词表——**一处真源**（渲染层/后端同引；增删一格须同步全部读点）。
 *
 * zx_20261106_3 B3：加 `overflow`（显式语义）与 `capability`（能力优先）。
 *   `auto` **保留为合法别名**——旧库/旧断言里存的就是它，删掉会让存量设置静默回落 `off`；
 *   行为上 `auto` ≡ `overflow`（`normalizeOrchestrateMode` 一处归一）。
 */
export const ORCHESTRATE_MODES = ['off', 'auto', 'overflow', 'capability'] as const;
export type OrchestrateMode = (typeof ORCHESTRATE_MODES)[number];

/** 行为归一后的三态（`auto` 与 `overflow` 同义）。 */
export type ResolvedOrchestrateMode = 'off' | 'overflow' | 'capability';

export function isOrchestrateMode(value: unknown): value is OrchestrateMode {
  return typeof value === 'string' && (ORCHESTRATE_MODES as readonly string[]).includes(value);
}

/** 模式归一：`auto`/`overflow` ⇒ `overflow`；`capability` ⇒ `capability`；其余 ⇒ `off`。 */
export function normalizeOrchestrateMode(mode: OrchestrateMode | string | null | undefined): ResolvedOrchestrateMode {
  if (mode === 'capability') return 'capability';
  if (mode === 'overflow' || mode === 'auto') return 'overflow';
  return 'off';
}

/** 读编排模式：设置项 `node.orchestrate_mode`；未配 / 非法 ⇒ **`off`**（未配即关，不惊扰既有行为）。 */
export function readOrchestrateMode(db: NodeSettingDb): OrchestrateMode {
  const raw = readNodeSetting(db, NODE_SETTING_KEYS.orchestrateMode);
  return isOrchestrateMode(raw) ? raw : 'off';
}

/** 一件"已外派"的归属（三键齐备时才有值）。 */
export interface RemoteAssign {
  nodeId: string;
  requestId: string;
  assignedAt: string;
}

/** 把 context_json 各形态（string / Buffer / null）归一成对象；非法 ⇒ `{}`（不把"读不成"当成"有值"）。 */
function parseCtx(contextJson: string | Buffer | null | undefined): Record<string, unknown> {
  if (contextJson == null) return {};
  const s = Buffer.isBuffer(contextJson) ? contextJson.toString('utf-8') : String(contextJson);
  if (!s) return {};
  try {
    const o = JSON.parse(s);
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * 取"已外派"归属——`node_id` 与 `request_id` **两者皆非空串**才算数（单已出去且知去向）。
 * 非外派（或键不全）⇒ `null`（＝"这不是一件外派的活"）。
 */
export function remoteAssignOf(contextJson: string | Buffer | null | undefined): RemoteAssign | null {
  const c = parseCtx(contextJson);
  const nodeId = c[REMOTE_ASSIGN_NODE_KEY];
  const requestId = c[REMOTE_ASSIGN_REQUEST_KEY];
  if (typeof nodeId !== 'string' || nodeId.length === 0) return null;
  if (typeof requestId !== 'string' || requestId.length === 0) return null;
  const at = c[REMOTE_ASSIGN_AT_KEY];
  return { nodeId, requestId, assignedAt: typeof at === 'string' ? at : '' };
}

/** 该任务的 context_json 是否表示"已外派"（调度器据此让位；**一处判据**，勿在别处另写一份）。 */
export function isRemoteAssigned(contextJson: string | Buffer | null | undefined): boolean {
  return remoteAssignOf(contextJson) !== null;
}

/**
 * M4: 一件"已外派"子任务的**展示投影**（供任务详情 `tasks:children` 与面板下钻）。
 *   有归属（`node_id` ∧ `request_id` 皆非空）才返回；否则 `null`（＝"这不是一件外派的活"）。
 *   回传三键各可缺省（**尚未回传**即 `result=null` / `summary=''`）——**不把"没回传"伪造成有值**。
 */
export interface RemoteTaskView {
  nodeId: string;
  requestId: string;
  assignedAt: string;
  /** 远端回传的原始结果（结构化）；未回传 ⇒ `null`。 */
  result: unknown;
  /** 人话摘要（`completion_summary`）；未回传 ⇒ `''`。 */
  summary: string;
  /** 回传时刻（ISO）；未回传 ⇒ `''`。 */
  resultAt: string;
  /** zx_20261101_2 M4：本次派发的类目（未记 ⇒ `''`）。 */
  category: string;
  /** zx_20261101_2 M4：外派尝试账（首派 + 改派；旧行无账 ⇒ `[]`，不伪造）。 */
  attempts: RemoteAttempt[];
  /** zx_20261104_3 M2：ANS 择机快照（派单理由）；旧行 / ANS 未给 ⇒ `null`。 */
  selection: Record<string, unknown> | null;
}

/** 把一份 context_json 投影成"已外派"展示视图；非外派 / 键不全 ⇒ `null`。 */
export function remoteTaskView(contextJson: string | Buffer | null | undefined): RemoteTaskView | null {
  const assign = remoteAssignOf(contextJson);
  if (!assign) return null;
  const c = parseCtx(contextJson);
  const result = c[REMOTE_RESULT_KEY];
  const summary = c[REMOTE_SUMMARY_KEY];
  const resultAt = c[REMOTE_RESULT_AT_KEY];
  return {
    nodeId: assign.nodeId,
    requestId: assign.requestId,
    assignedAt: assign.assignedAt,
    result: result === undefined ? null : result,
    summary: typeof summary === 'string' ? summary : '',
    resultAt: typeof resultAt === 'string' ? resultAt : '',
    category: remoteCategoryOf(contextJson),
    attempts: attemptsFromCtx(c),
    selection: remoteSelectionOf(contextJson),
  };
}

/** 读一份任务的 context_json 为对象；任务不存在 ⇒ `null`（与"context 为空"区分）。 */
function readTaskCtx(db: OrchestrateDb, taskId: string): Record<string, unknown> | null {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: unknown } | undefined;
    if (!row) return null;
    return parseCtx(row.context_json as string | Buffer | null | undefined);
  } catch {
    return null;
  }
}

/** 读-改-写整份 context_json（RMW 只此一处）。成功 ⇒ true。 */
function writeTaskCtx(db: OrchestrateDb, taskId: string, ctx: Record<string, unknown>): boolean {
  try {
    const r = db
      .prepare("UPDATE wa_tasks SET context_json = ?, updated_at = datetime('now') WHERE id = ?")
      .run(JSON.stringify(ctx), taskId) as { changes?: number } | undefined;
    return (r?.changes ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * 记"这件子任务已外派给他机"。**读-改-写整份**（不抹兄弟键）。任务不存在 / 写失败 ⇒ `false`（如实）。
 * `at` 可注入（回归不依赖墙钟）；缺省取 `new Date().toISOString()`（UTC，与库内 `datetime('now')` 同基准）。
 *
 * zx_20261101_2 M4：给了 `meta` 时**顺手**记类目并追加一记尝试账（首派/改派共用这一处；
 *   旧调用方不传 `meta` ⇒ 行为与本轮之前完全一致，不凭空造账）。
 */
export function markRemoteAssigned(
  db: OrchestrateDb,
  taskId: string,
  assign: { nodeId: string; requestId: string },
  at?: string,
  meta?: { category?: string; result?: string; reason?: string; selection?: Record<string, unknown> | null; positionId?: string; positionMissing?: boolean },
): boolean {
  const ctx = readTaskCtx(db, taskId);
  if (ctx === null) return false;
  const assignedAt = at ?? new Date().toISOString();
  ctx[REMOTE_ASSIGN_NODE_KEY] = assign.nodeId;
  ctx[REMOTE_ASSIGN_REQUEST_KEY] = assign.requestId;
  ctx[REMOTE_ASSIGN_AT_KEY] = assignedAt;
  if (meta) {
    if (meta.category) ctx[REMOTE_CATEGORY_KEY] = meta.category;
    // 本次派发的择机快照：ANS 给了就原样存；明确没给（`null`）即清掉上一单的旧理由（不拿旧证据说新派发）。
    if (meta.selection !== undefined) {
      if (meta.selection) ctx[REMOTE_SELECTION_KEY] = meta.selection;
      else delete ctx[REMOTE_SELECTION_KEY];
    }
    // zx_20261128_3 P1-b（DSP-8）：对端**明确上报了岗位但不含该 id** ⇒ 只合并打标（不否决、不覆写兄弟键）；
    //   成功派到具备该岗位的对端时删掉三键，避免界面一直显示陈旧提示。
    if (meta.positionMissing !== undefined) {
      const pm: Record<string, unknown> = { ...((ctx.position_match as Record<string, unknown> | undefined) ?? {}) };
      if (meta.positionMissing) {
        pm.remote_position_missing = true;
        if (meta.positionId) pm.remote_position_id = meta.positionId;
        pm.remote_position_node = assign.nodeId;
      } else {
        delete pm.remote_position_missing;
        delete pm.remote_position_id;
        delete pm.remote_position_node;
      }
      ctx.position_match = pm;
    }
    const list = attemptsFromCtx(ctx);
    list.push({
      nodeId: assign.nodeId,
      requestId: assign.requestId,
      at: assignedAt,
      result: meta.result ?? 'dispatched',
      ...(meta.reason ? { reason: meta.reason } : {}),
    });
    ctx[REMOTE_ATTEMPTS_KEY] = list.slice(-REMOTE_ATTEMPT_RECORDS_MAX);
  }
  return writeTaskCtx(db, taskId, ctx);
}

/** 撤"已外派"归属（超时收回 / 外派失败回滚）。**只删三键与本次派单理由、留其余**。任务不存在 / 写失败 ⇒ `false`。 */
export function clearRemoteAssigned(db: OrchestrateDb, taskId: string): boolean {
  const ctx = readTaskCtx(db, taskId);
  if (ctx === null) return false;
  delete ctx[REMOTE_ASSIGN_NODE_KEY];
  delete ctx[REMOTE_ASSIGN_REQUEST_KEY];
  delete ctx[REMOTE_ASSIGN_AT_KEY];
  delete ctx[REMOTE_SELECTION_KEY];
  return writeTaskCtx(db, taskId, ctx);
}

/**
 * zx_20261018_3 批三（老子·知止 / 王阳明·知行合一）: **派单在途占位**。
 *
 * 病根：三键只在 ANS **回包之后**才写 ⇒ 回包前那一小段里，任务与"没派过"毫无区别：
 *   调度器会把它当就绪件拉起、GUI/IM「执行」也会认领它——本机与对端**同一件活跑两遍**。
 * 占位键 `dispatch_offered_at` 就是补上这一段：派单**提交前**先落一记时刻，回包后让位给三键。
 *
 * ⚠ 占位**有寿命**（`REMOTE_OFFER_TTL_MS`）：写占位的进程若在回包前崩掉，没有清除者；
 *   过了 TTL 即当"没派成"，认领路顺手清掉并放行（否则一件任务被一记陈旧占位永久钉死）。
 * ⚠ 只占一个键（不记目标节点——回包前本就不知道谁接）；判"是否在途"只此一处。
 */
export const REMOTE_OFFER_AT_KEY = 'dispatch_offered_at';

/** 占位寿命：须**明显长于**一次 ANS 提交的时限（`ansSignedRequest` 缺省 5s），又短到崩溃后不会久钉。 */
export const REMOTE_OFFER_TTL_MS = 60_000;

/** 占位时刻（ms）；键缺 / 非串 / 坏时刻 ⇒ `null`（读不成不当作"在途"）。 */
function offerAtMs(contextJson: string | Buffer | null | undefined): number | null {
  const raw = parseCtx(contextJson)[REMOTE_OFFER_AT_KEY];
  if (typeof raw !== 'string' || raw === '') return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : null;
}

/** 是否**仍在寿命内**的占位（未来时刻按过期算：时钟回拨留下的坏值不该把任务永久钉住）。 */
export function isRemoteOffered(contextJson: string | Buffer | null | undefined, nowMs: number = Date.now()): boolean {
  const t = offerAtMs(contextJson);
  if (t === null) return false;
  const age = nowMs - t;
  return age >= 0 && age <= REMOTE_OFFER_TTL_MS;
}

/** 键是否**在场**（不论寿数）——认领路据此分辨"该顺手清一记过期占位"。 */
export function hasRemoteOfferMark(contextJson: string | Buffer | null | undefined): boolean {
  const raw = parseCtx(contextJson)[REMOTE_OFFER_AT_KEY];
  return typeof raw === 'string' && raw !== '';
}

/** 落占位（读-改-写整份）。`at` 可注入；缺省取当前时刻（ISO）。任务不存在 / 写失败 ⇒ `false`。 */
export function markRemoteOffered(db: OrchestrateDb, taskId: string, at?: string): boolean {
  const ctx = readTaskCtx(db, taskId);
  if (ctx === null) return false;
  ctx[REMOTE_OFFER_AT_KEY] = at ?? new Date().toISOString();
  return writeTaskCtx(db, taskId, ctx);
}

/** 撤占位。**只删这一键、留其余**；本就没有 ⇒ `true`（幂等）。任务不存在 / 写失败 ⇒ `false`。 */
export function clearRemoteOffered(db: OrchestrateDb, taskId: string): boolean {
  const ctx = readTaskCtx(db, taskId);
  if (ctx === null) return false;
  if (!(REMOTE_OFFER_AT_KEY in ctx)) return true;
  delete ctx[REMOTE_OFFER_AT_KEY];
  return writeTaskCtx(db, taskId, ctx);
}

/** 一件任务为何不该由本机碰：已派定（三键）或派单在途（占位还在寿命内）。 */
export type RemoteBlock = { kind: 'assigned' } | { kind: 'offered' };

/**
 * **一处判据**：已外派 ∨ 派单在途 ⇒ 返回拦因，否则 `null`。
 * 三键优先于占位（回包成功后若占位清除失败，仍按"已派定"拦，不放本地抢跑）。
 */
export function remoteBlockOf(contextJson: string | Buffer | null | undefined, nowMs: number = Date.now()): RemoteBlock | null {
  if (isRemoteAssigned(contextJson)) return { kind: 'assigned' };
  if (isRemoteOffered(contextJson, nowMs)) return { kind: 'offered' };
  return null;
}

/** 调度器/认领路共用：该任务此刻是否该让位（判据本体在 `remoteBlockOf`，此处只做薄壳）。 */
export function isRemoteBlocked(contextJson: string | Buffer | null | undefined, nowMs: number = Date.now()): boolean {
  return remoteBlockOf(contextJson, nowMs) !== null;
}

/**
 * 本项目里"已外派给本机以外、仍在 pending"的任务数——供调度器**留可见理由**（"不抢跑"要说得明白）。
 * 与 `isRemoteAssigned` **同一判据**（此处只做 SQL 粗筛 + 本判据精判，不另写第二套）。
 */
export function countRemoteAssignedPending(db: OrchestrateDb, projectId: string): number {
  try {
    const rows = db
      .prepare("SELECT context_json FROM wa_tasks WHERE project_id = ? AND status = 'pending'")
      .all(projectId) as Array<{ context_json?: unknown }>;
    return rows.filter((r) => isRemoteAssigned(r.context_json as string | Buffer | null | undefined)).length;
  } catch {
    return 0;
  }
}

/** 每拍最多外派的件数——**知止**：不一拍把整批溢出全推给对端（对端也有自己的并发与队列）。 */
export const ORCHESTRATE_OVERFLOW_PER_TICK = 3;

/** `planOffloads` 的入参——各数**皆由既有真源派生**（不在此处重算并发/就绪）。 */
export interface PlanOffloadsInput {
  /** 该项目的**就绪**任务行（真源＝`TaskScheduler.getReadyTasks`：依赖满足 ∧ 未外派 ∧ pending）。 */
  ready: Array<Record<string, unknown>>;
  /** 该项目此刻**已在跑**的并发位占用数（真源＝`resolveProjectConcurrency().running`）。 */
  localOccupied: number;
  /** 该项目此刻**还空着**的并发位（真源＝`resolveProjectConcurrency().available`）。 */
  available: number;
  /** 编排模式（真源＝`readOrchestrateMode`）。 */
  mode: OrchestrateMode;
  /** 本拍上限覆盖（缺省 `ORCHESTRATE_OVERFLOW_PER_TICK`）。 */
  maxPerTick?: number;
}

/**
 * **外派决策纯函数**（M3）：给定本项目此刻的就绪任务与本机并发余量，算出"该外派哪几件"。
 *
 * 知止缺省（方案 §5 风险 / §1 N3）：**只有本机自己跑不过来时才外派**——
 *   ① 归一名不是 `overflow` ⇒ 不外派（`off`/`capability` 都不走溢出路；能力模式另有决策器）；
 *   ② 本机该项目**并发位未占满**（`available > 0`）⇒ 不外派（"跑得过来就不外派"，不自足者不外派）；
 *   ③ 并发位占满 ∧ 本机确有在跑的（`localOccupied > 0`，排除"上限=0"这类误配而不把整批倒给对端）
 *      ⇒ 取**溢出**的就绪任务（按既有优先级序原样取前 N，不再排一次），有界（`maxPerTick`）。
 *
 * ⚠ **纯函数**：不读库、不触网（喂标本即可直跑，见 rr 【D】）。排序/就绪判据**沿用既有真源**，
 *   此处只做"取多少"的截断，不自作主张重排。
 */
export function planOffloads(input: PlanOffloadsInput): string[] {
  if (normalizeOrchestrateMode(input.mode) !== 'overflow') return [];
  if (input.available > 0) return [];
  if (input.localOccupied <= 0) return [];
  const max = input.maxPerTick ?? ORCHESTRATE_OVERFLOW_PER_TICK;
  if (max <= 0) return [];
  return input.ready
    .slice(0, max)
    .map((r) => (typeof r.id === 'string' ? r.id : ''))
    .filter((id) => id !== '');
}
