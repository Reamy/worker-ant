/**
 * zx_20261011_4 M2（维特根斯坦·意义即使用 / 道德经·知止）: 跨机**编排**的右半场——
 *   把"已外派他机"的本地子任务**读回**并**收口**：远端 `done` ⇒ 本地子任务真 `completed` ∧ 真写回传结果
 *   ∧ 真走既有 `checkParentTaskAfterChildDone` 让父任务真恢复；远端 `error` ⇒ 本地如实 `failed`。
 *
 * 病根（`plans/improve/zx_20261011_4.md` §哲学三源「意义即使用」）：外派若只打了个「已外派」的标、
 *   远端却从不回流，那不是外派，是**假装外派**。判据是**端到端**（本地任务树真的动了），不是"键写进去了"。
 *
 * ⚠ 本模块**不触网**：`io` / `emit` / `enqueue` 皆可注入（真机＝`makeAnsDispatchIo` / `eventBus.emit` /
 *   `enqueueJob`；回归喂假），故受控回归可不出网直跑真实现（同 `node-dispatcher.ts` 纪律）。
 * ⚠ **永不抛**：失败装进返回值（`errors` 计数 + 逐条 `logger.warn`），由调用方（心跳拍）自行决定下一步。
 * ⚠ 状态写一律 **CAS**（`WHERE id=? AND status='pending'`）——心跳与人工操作可能并发，`changes=0` 即
 *   "已被别的路处理"，本拍**不再落账**（幂等；防同一单被读回多次时重复 emit / 重复恢复父）。
 */
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { createLogger } from './logger.js';
import { cancelNodeRequest, refreshDispatchResult, type DispatchIo, type DispatchEventSink } from './node-dispatcher.js';
import { isNodeOnline, NODE_RELAY_CONFIRM_LABEL, type NodeRelayConfirmMode } from '@worker-ant/shared-types';
import {
  REMOTE_ASSIGN_AT_KEY,
  REMOTE_ASSIGN_NODE_KEY,
  REMOTE_ASSIGN_REQUEST_KEY,
  REMOTE_RESULT_AT_KEY,
  REMOTE_RESULT_KEY,
  REMOTE_SUMMARY_KEY,
  clearRemoteAssigned,
  markRemoteAttemptResult,
  remoteAssignOf,
  type OrchestrateDb,
} from './node-orchestrate.js';
// zx_20261101_2 M4：确认失败后的有界改派（本模块只负责"何时试"，选人/记账在 redispatch.ts）。
import { attemptRedispatch } from './redispatch.js';
import type { NodeLedger } from './node-list.js';
import { checkParentTaskAfterChildDone } from './jobs/ai-task.js';
import { clearTerminalPauseKeysInDb } from './pause-settlement.js';
// zx_20261202_1 S4「裁」：远端收口的裁决账也落 `dispatch_decision`（沿用既有列，不新建表）。
import { persistDispatchVerdict, scheduleDependentDispatch } from './collab-dispatch.js';
// zx_20261202_1 S4「验」：回执/验收/CAS 三道闸 + 裁决账 + 失败出路（方案 §4.2.2 / §4.2.3）。
import {
  degradeReasonText,
  remoteDoneToLocal,
  routeFailure,
  settleRemoteDone,
  verifyReceipt,
  type VerdictRecord,
} from './dispatch-verdict.js';
import { buildTaskOutcome } from './task-outcome.js';
import { enqueueJob } from './job-enqueuer.js';
import { markTaskFailed, type TaskTerminalDb } from './task-terminal.js';
// zx_20261030_1 M3：远端被叫停 ⇒ 本地子任务**归档**（唯一写入口；既非完成也非失败）。
import { archiveTask } from './task-archive.js';
// zx_20261030_1 M4：远端 done 的回执**自洽核对**（三选一；不符即不记完成）。
import { applyArtifactReport, receiptNote, verifyRemoteReceipt, type RemoteArtifactReport } from './node-receipt.js';
// zx_20261204_2 S1–S3「交·落」：随单产出的解析/落地/去内容摘要（一处真源）。
import { artifactBundleSummary, parseRemoteArtifactBundle } from './remote-artifact.js';
import { landRemoteArtifacts } from './remote-artifact-landing.js';
// zx_20261122_3 M4「回」：远端教训回原项目（只产 pending；开关仍开才收）。
import { ingestRemoteLessons, sanitizeRemoteLessons } from './cross-node-lessons.js';

const logger = createLogger('node-remote-driver');

/**
 * 外派**等远端回传**的上限（毫秒）。取"relay 侧上限 10min + 余量"（见方案 §5 风险）：
 *   远端若在 relay 上限 10min 内自决，本侧 15min 足够收；超过仍非终态（对端崩/断网）⇒ **撤归属**退回本地。
 *   ⚠ 上限取固定值（非可调）：本轮只打编排一处，不引入新设置面；如实边界写入日志。
 */
export const REMOTE_ASSIGN_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * zx_20261104_3 M2「未认领回收」：单子仍是 `pending`（对端**从未认领**）且目标节点已离线时，
 *   等这么久即收回——不必空耗满 15 分钟。
 * 只对"从未认领"生效：`assigned`/`awaiting_answer` 说明对端已在跑，仍走 15 分钟上限（不误收正在跑的活）。
 * 门槛取 **≥2 个心跳周期**（`NODE_OFFLINE_SEC` 60s，`isNodeOnline` 同判），避免把"恰好没打上心跳"当离线。
 */
export const REMOTE_UNCLAIMED_RECLAIM_MS = 120_000;

/** 事件出口（真机＝`eventBus.emit`）——收 `task.*` 与 `node.request_*` 两类；回归喂假。 */
export type DriverEventSink = (type: string, data: Record<string, unknown>) => unknown;

export interface DriveRemoteDeps {
  /** 注入 IO（缺省懒建真实现 `makeAnsDispatchIo(db)`，经 `refreshDispatchResult` 内的解析）。 */
  io?: DispatchIo;
  /** 注入事件出口（缺省懒取 `eventBus.emit`）。 */
  emit?: DriverEventSink;
  /** 父任务恢复所需的入队出口（缺省＝`enqueueJob` 写库 + 入调度器内存队列）。 */
  enqueue?: (type: string, payload: Record<string, unknown>) => Promise<unknown>;
  /** `now` 注入（回归不依赖墙钟；缺省 `Date.now`）。 */
  now?: () => number;
  /** zx_20261204_2 S2：随单成果物落盘的根（缺省不落件，如实记 `no_data_dir`）。 */
  dataDir?: string;
  /** 超时上限覆盖（回归免等 15min；缺省 `REMOTE_ASSIGN_TIMEOUT_MS`）。 */
  timeoutMs?: number;
  /** "未认领回收"门槛覆盖（回归免等 120s；缺省 `REMOTE_UNCLAIMED_RECLAIM_MS`）。 */
  reclaimMs?: number;
  /**
   * 台账读取（真机＝`fetchNodes`）。**可选**：不注入 ⇒ 不改派（老调用方/老回归行为不变）。
   *   只有注入后才在"已确认失败"分支尝试换一台。
   */
  listLedger?: () => Promise<NodeLedger>;
}

/** 一拍驱动结局（供 rr 正面断言与日志）。 */
export interface DriveRemoteResult {
  /** 本拍扫到的"已外派"子任务数。 */
  checked: number;
  /** 远端 `done` ⇒ 本地置 `completed` 的条数。 */
  completed: number;
  /** 远端 `error` ⇒ 本地置 `failed` 的条数。 */
  failed: number;
  /** zx_20261101_2 M4：确认失败后**改派成功**的条数（超时不改派）。 */
  redispatched: number;
  /** zx_20261030_1 M3：远端 `cancelled` ⇒ 本地子任务**归档**的条数（叫停不是失败）。 */
  cancelled: number;
  /** 超时撤归属退回 `pending` 的条数。 */
  reclaimed: number;
  /** 读回失败（网络/凭据）——本拍**不动**该任务，下拍再试的条数。 */
  errors: number;
}

/** 懒取事件出口——只在没注入时才引 eventBus（保持本模块 import 图不绑死总线）。 */
async function resolveEmit(injected?: DriverEventSink): Promise<DriverEventSink> {
  if (injected) return injected;
  const { eventBus } = await import('./event-bus.js');
  return (type, data) => eventBus.emit(type as Parameters<typeof eventBus.emit>[0], data);
}

/**
 * 列本项目里"已外派 ∧ 仍 `pending`"的子任务——**SQL 粗筛 + 解析精判**（同 `countRemoteAssignedPending` 手法）。
 * 粗筛用 `LIKE '%assigned_request_id%'` 只为**少读几行**；真判一律由 `remoteAssignOf` 定（不把"含子串"当外派）。
 */
function listRemoteAssignedPending(db: Database.Database): Array<{ id: string; project_id: string; context_json: string | null }> {
  try {
    return db
      .prepare(
        "SELECT id, project_id, context_json FROM wa_tasks WHERE status = 'pending' AND context_json LIKE ?",
      )
      .all(`%${REMOTE_ASSIGN_REQUEST_KEY}%`) as Array<{ id: string; project_id: string; context_json: string | null }>;
  } catch {
    return [];
  }
}

/** 读-改-写整份 context_json（与 `node-orchestrate` 同一 RMW 纪律：不抹兄弟键）。成功 ⇒ true。 */
function patchContext(db: Database.Database, taskId: string, patch: Record<string, unknown>): boolean {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: unknown } | undefined;
    if (!row) return false;
    let ctx: Record<string, unknown> = {};
    try {
      const raw = row.context_json;
      const s = raw == null ? '' : Buffer.isBuffer(raw) ? raw.toString('utf-8') : String(raw);
      const o = s ? JSON.parse(s) : null;
      if (o && typeof o === 'object' && !Array.isArray(o)) ctx = o as Record<string, unknown>;
    } catch { /* 坏 JSON 当空对象（不把"读不成"当成"有值"） */ }
    Object.assign(ctx, patch);
    const r = db
      .prepare("UPDATE wa_tasks SET context_json = ?, updated_at = datetime('now') WHERE id = ?")
      .run(JSON.stringify(ctx), taskId) as { changes?: number } | undefined;
    return (r?.changes ?? 0) > 0;
  } catch {
    return false;
  }
}

/** 落一条 system 会话记录（如实登记——与 `exec-finalize` 同形）。 */
function appendSystemNote(db: Database.Database, taskId: string, content: string): void {
  try {
    db.prepare(
      "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))",
    ).run(crypto.randomUUID(), taskId, content);
  } catch { /* 会话记录缺失不该改收口结局 */ }
}

/**
 * zx_20261030_1 M4：本机事件台账里「这单」是否有痕（回执核对的一项）——**任务或本次派发**二者之一。
 *   派发事件（`node.request_dispatched`，聚合 id＝requestId）是外派子任务在台账上的第一道痕；
 *   任务事件（`task.*`，聚合 id＝taskId）在本地执行展开后才会有。二者取或，才不把"外派件还没跑"误判为无痕。
 *   查不到表/查询失败 ⇒ `false`——**不把"读不成"当成"有痕"**（诚实方向与在线判据同）。
 */
function hasTaskEvent(db: Database.Database, taskId: string, requestId: string): boolean {
  try {
    return db.prepare('SELECT 1 AS ok FROM wa_event_log WHERE aggregate_id IN (?, ?) LIMIT 1').get(taskId, requestId) != null;
  } catch { return false; }
}

/** 从远端 `result` 摘一句**人话摘要**（供父任务逐子简报与面板下钻；取不出则如实说明）。 */
function summarizeResult(status: string, result: Record<string, unknown> | null): string {
  if (!result) return `远端 ${status}（无回传摘要）`;
  const err = result.error;
  if (typeof err === 'string' && err.trim()) return err.trim();
  const ts = result.taskStatus;
  if (typeof ts === 'string' && ts.trim()) return `远端任务态：${ts.trim()}`;
  try {
    const s = JSON.stringify(result);
    return s.length > 200 ? `${s.slice(0, 200)}…` : s;
  } catch {
    return `远端 ${status}（回传摘要不可序列化）`;
  }
}

/**
 * zx_20261122_3 M4「回」：把远端回传的教训写进**原项目**的 pending 候选。
 * 只产待批、幂等、有界；失败只留日志，绝不改收口结局。
 */
function absorbRemoteLessons(
  db: Database.Database,
  projectId: string,
  taskId: string,
  nodeId: string,
  result: Record<string, unknown> | null | undefined,
): void {
  try {
    const lessons = sanitizeRemoteLessons(result?.lessons);
    if (lessons.length === 0) return;
    ingestRemoteLessons(db, { projectId, taskId, nodeId, lessons });
  } catch (e) {
    logger.warn({ taskId, nodeId, err: (e as Error)?.message }, '远端教训回流失败（不改收口结局）');
  }
}

/** 归属时刻（ISO8601）是否已超上限；解析不出时刻 ⇒ **不判超时**（不把"读不成"当成"超时了"）。 */
function isTimedOut(assignedAt: string, nowMs: number, timeoutMs: number): boolean {
  if (!assignedAt) return false;
  const t = Date.parse(assignedAt);
  if (!Number.isFinite(t)) return false;
  return nowMs - t > timeoutMs;
}

/**
 * zx_20261104_3 M2：台账**确认**目标节点离线（供未认领回收）。
 *   读失败 / 目标不在台账 ⇒ `false`（**确认不了就不动手**——误收一张可能还在等人接的单，比多等一拍更糟）。
 */
function targetConfirmedOffline(ledger: NodeLedger | null, nodeId: string, nowMs: number): boolean {
  if (!ledger || ledger.error) return false;
  const node = ledger.nodes.find((n) => n.node_id === nodeId);
  if (!node) return false;
  return !isNodeOnline(node.last_seen_at, nowMs);
}

/**
 * zx_20261101_2 M4：**已确认失败**时尝试有界改派。成功 ⇒ 留痕 + emit，返回 true（本拍不再置 failed）。
 *   - 未注入 `listLedger`（老调用方/老回归）⇒ 直接 false，行为与改派前一致；
 *   - 改派自身永不抛（`attemptRedispatch` 保证），这里再兜一层；
 *   - **超时不走这里**（毛选：没有调查没有发言权——对端可能还在跑）。
 */
async function tryRedispatch(
  db: Database.Database,
  taskId: string,
  projectId: string,
  failed: { nodeId: string; requestId: string; reason: string },
  deps: DriveRemoteDeps,
  emit: DriverEventSink,
): Promise<boolean> {
  if (!deps.listLedger) return false;
  let outcome;
  try {
    outcome = await attemptRedispatch(db, taskId, failed, {
      listLedger: deps.listLedger,
      ...(deps.io ? { io: deps.io } : {}),
      ...(deps.emit ? { emit: deps.emit as DispatchEventSink } : {}),
      ...(deps.now ? { nowMs: deps.now() } : {}),
    });
  } catch (e) {
    logger.warn({ taskId, err: (e as Error)?.message }, '改派尝试异常（按原失败收口）');
    return false;
  }
  if (!outcome.ok) {
    logger.info({ taskId, fromNode: failed.nodeId, reason: outcome.reason }, '改派未成（按原失败收口）');
    return false;
  }
  appendSystemNote(
    db,
    taskId,
    `[协同·改派] 子任务在 ${failed.nodeId.slice(0, 8)} 已确认失败（${failed.reason}），已改派给 ${outcome.toNode?.slice(0, 8)} 重跑（第 ${outcome.attempt} 次外派）。`,
  );
  try {
    await emit('task.remote_redispatched', {
      taskId,
      task_id: taskId,
      projectId,
      fromNode: failed.nodeId,
      toNode: outcome.toNode,
      requestId: outcome.requestId,
      attempt: outcome.attempt,
      reason: failed.reason,
    });
  } catch { /* 事件失败不该改收口结局 */ }
  return true;
}

/**
 * 驱动一拍：把本项目"已外派他机"的 `pending` 子任务逐个读回并收口。**永不抛**。
 *
 * 逐条处置（承方案 §批二）：
 *   - `done` ⇒ CAS 置 `completed`（命中才落账）→ 写回传摘要进 context → system 会话留痕 →
 *     emit `task.completed`（满足 invariant #1：completed 必有事件）→ 既有 `checkParentTaskAfterChildDone` 恢复父。
 *   - `error`（且非"等作答"）⇒ CAS 置 `failed`（如实）→ emit `task.failed` → 父按既有 children-gate 处置（不静默恢复）。
 *   - `cancelled`（M3，远端被叫停）⇒ CAS 置 `archived`（`archiveTask` 唯一写入口）→ 放行父（既非完成也非失败）。
 *   - `error` ∧ `question_status='asked'`（B 端在问）⇒ **非终态**，不动（等作答；与 `refreshDispatchResult` 同判据）。
 *   - `pending`/`assigned`/`awaiting_answer` ⇒ 非终态，不动。
 *   - **超时**（`now - assignedAt > 上限` ∧ 仍非终态）⇒ `clearRemoteAssigned` 退回 `pending` + 留痕（知止：不无限等一个可能已死的对端）。
 *
 * 读回失败（`errors`）⇒ 本拍**不动**（下拍再试；超时兜底仍会把它收回）。
 */
export async function driveRemoteSubtasks(db: Database.Database, deps: DriveRemoteDeps = {}): Promise<DriveRemoteResult> {
  const out: DriveRemoteResult = { checked: 0, completed: 0, failed: 0, redispatched: 0, cancelled: 0, reclaimed: 0, errors: 0 };
  const nowMs = () => (deps.now ? deps.now() : Date.now());
  const timeoutMs = deps.timeoutMs ?? REMOTE_ASSIGN_TIMEOUT_MS;
  const reclaimMs = deps.reclaimMs ?? REMOTE_UNCLAIMED_RECLAIM_MS;
  // 台账一拍至多取一次（懒取：本拍没有可回收的候选就不触网）。
  let ledgerCache: NodeLedger | null | undefined;

  const rows = listRemoteAssignedPending(db);
  if (rows.length === 0) return out;

  const emit = await resolveEmit(deps.emit);
  const enqueue = deps.enqueue
    ?? (async (type: string, payload: Record<string, unknown>) => { enqueueJob(db, type, payload); return ''; });

  for (const row of rows) {
    const taskId = row.id;
    const assign = remoteAssignOf(row.context_json);
    if (!assign) continue; // 粗筛误捞（含子串但非外派）——精判否决，不动
    out.checked++;

    let read;
    try {
      read = await refreshDispatchResult(db, assign.requestId, { ...(deps.io ? { io: deps.io } : {}), ...(deps.emit ? { emit: deps.emit as DispatchEventSink } : {}) });
    } catch (e) {
      out.errors++;
      logger.warn({ taskId, requestId: assign.requestId, err: (e as Error)?.message }, '读回外派结果失败（本拍不动，下拍再试）');
      continue;
    }

    // 读不回（网络/凭据）⇒ 本拍不动（下拍再试）；超时兜底仍在下方（但此处无 request ⇒ 只能等下一拍读到）
    if (!read.ok || !read.request) {
      out.errors++;
      // 读不回也可能超时——但本轮保守：读不回时**不撤归属**（可能是本机网络抽风而远端在跑），
      //   只留痕。超时撤归属只在"真读到非终态"时进行（宁可多等一拍，不误收正在跑的远端活）。
      logger.warn({ taskId, requestId: assign.requestId, note: read.note }, '读回外派结果未果（本拍不动，下拍再试）');
      continue;
    }

    const req = read.request;

    if (req.status === 'done') {
      // zx_20261030_1 M4「认」：先核回执再改状态——回执不符（任务号不对/终态非法）**不记完成**，
      //   如实按失败收口；符合但缺项 ⇒ 完成并标明"自报/核对通过"到哪一档（不越界说"本机验收"）。
      const checkedAt = new Date(nowMs()).toISOString();
      const baseReceipt = verifyRemoteReceipt({
        localTaskId: taskId,
        result: req.result,
        hasLocalEvent: hasTaskEvent(db, taskId, assign.requestId),
        checkedAt,
      });
      // zx_20261204_2 S1–S3：远端随单包是**不可信输入**，解析失败/缺键 ⇒ 空包；
      //   内容只在本次收口的内存里流转（落盘后只持久化去内容摘要）。
      const bundle = parseRemoteArtifactBundle((req.result ?? {}).artifacts);
      const hasBundle = bundle.artifacts.length > 0 || bundle.omitted.length > 0;
      const baseResult = {
        ...(req.result ?? {}),
        receipt: baseReceipt,
        ...(hasBundle ? { artifacts: artifactBundleSummary(bundle) } : {}),
      };
      /**
       * zx_20261202_1 S4「验」（方案 §4.2.2 硬规则一：「回执件必须过 `acceptance-check.ts` 的判据，
       * **不认"我说完成了"**」）：把"回执自洽核对"的结论**翻译成验收结论**，再过同一道闸。
       *
       * 两件事分开记（不混名）：
       *   · `receipt.verdict` —— 本机回执**自洽**核对（任务号对不对 / 终态合不合法 / 有没有痕）；
       *   · `acceptance.ok`  —— 这条回执**算不算通过验收**（远端收口处的等价判据：
       *     `failed` ⇒ 不算；`passed`/`partial` ⇒ 算，`partial` 的缺项仍在 `receipt.missing` 里）。
       * ⚠ 本机不重跑远端产出（`node-receipt` 的既有边界），故"验收"在此处＝回执自洽 + 缺项可追溯。
       */
      // 第一道：先核**身份/终态/事件**（沿用今日口径），不符就不落件、不改状态。
      const baseAcceptance = {
        ok: baseReceipt.verdict !== 'failed',
        basis: receiptNote(baseReceipt),
        evidence_ref: `node-request:${assign.requestId}`,
      };
      const baseGate = verifyReceipt(
        { status: req.status, verdict: baseReceipt.verdict, missing: baseReceipt.missing, task_id: taskId },
        baseAcceptance,
      );
      if (baseReceipt.verdict === 'failed' || !baseGate.ok) {
        const reason = receiptNote(baseReceipt);
        // zx_20261101_2 M4：回执不符＝**已确认失败**⇒ 先试换一台；改派成则本拍不再置 failed。
        if (await tryRedispatch(db, taskId, row.project_id, { nodeId: assign.nodeId, requestId: assign.requestId, reason }, deps, emit)) {
          out.redispatched++;
          continue;
        }
        const failed = markTaskFailed(db as unknown as TaskTerminalDb, taskId, { expectStatus: 'pending', reason });
        if (!failed.changed) continue; // 已被别的路处理（幂等）
        out.failed++;
        markRemoteAttemptResult(db as unknown as OrchestrateDb, taskId, assign.requestId, 'failed', reason);
        patchContext(db, taskId, {
          [REMOTE_RESULT_KEY]: baseResult,
          [REMOTE_SUMMARY_KEY]: reason,
          [REMOTE_RESULT_AT_KEY]: checkedAt,
        });
        absorbRemoteLessons(db, String(row.project_id ?? ''), taskId, assign.nodeId, req.result);
        appendSystemNote(db, taskId, `[协同·回执不符] 子任务由他机（${assign.nodeId.slice(0, 8)}）回传 done，但${reason}。本机如实置 failed（不把不符的回执记成完成）。`);
        try {
          await emit('task.failed', { taskId, task_id: taskId, projectId: row.project_id, error: reason, phase: 'remote' });
        } catch { /* 事件失败不该改收口结局 */ }
        try { checkParentTaskAfterChildDone(db, taskId, { enqueue }); } catch { /* 同下 */ }
        logger.warn({ taskId, requestId: req.id, nodeId: assign.nodeId, missing: baseReceipt.missing }, '远端 done 回执不符 ⇒ 本地如实 failed');
        continue;
      }
      const cas = db
        .prepare("UPDATE wa_tasks SET status = 'completed', updated_at = datetime('now') WHERE id = ? AND status = 'pending'")
        .run(taskId) as { changes?: number };
      if ((cas?.changes ?? 0) === 0) continue; // 已被别的路处理（幂等：不再落账）
      // zx_20261203_5 S5「净」：远端完成也是终态——清残留的等待键（不动 pause_note）。
      try { clearTerminalPauseKeysInDb(db, taskId); } catch { /* 清理失败不阻断收口 */ }
      out.completed++;
      // zx_20261204_2 S2–S3「落·缺」：CAS 命中后才落件（避免两路同时收口各落一份）；
      //   落地结果回写回执（缺件 ⇒ self-reported + artifact_status=partial），但**不改任务终态**。
      let receipt = baseReceipt;
      let resultWithReceipt = baseResult;
      let artifactStatus: 'complete' | 'partial' | undefined;
      let artifactReport: RemoteArtifactReport | null = null;
      if (hasBundle) {
        try {
          const landing = landRemoteArtifacts(db, {
            dataDir: deps.dataDir,
            localTaskId: taskId,
            projectId: String(row.project_id ?? ''),
            nodeId: assign.nodeId,
            bundle,
          });
          artifactReport = {
            declared: bundle.declared,
            landed: landing.landed.length,
            omitted: bundle.omitted.length,
            failed: landing.failed.length,
          };
          receipt = applyArtifactReport(baseReceipt, artifactReport);
          artifactStatus = artifactReport.failed === 0
            && artifactReport.landed >= artifactReport.declared
            && artifactReport.omitted === 0
            ? 'complete'
            : 'partial';
          resultWithReceipt = { ...(req.result ?? {}), receipt, artifacts: artifactBundleSummary(bundle) };
          patchContext(db, taskId, {
            remote_artifacts: {
              nodeId: assign.nodeId,
              at: checkedAt,
              targetDir: landing.targetDir,
              landed: landing.landed.map((x) => ({ name: x.name, sha1: x.sha1, bytes: x.bytes, deliverableId: x.deliverableId })),
              omitted: bundle.omitted,
              failed: landing.failed,
              report: artifactReport,
            },
          });
        } catch (e) {
          // 落件失败 ≠ 活没做：不改终态，只把缺件如实写进回执与任务上下文。
          artifactReport = { declared: bundle.declared, landed: 0, omitted: bundle.omitted.length, failed: bundle.artifacts.length };
          receipt = applyArtifactReport(baseReceipt, artifactReport);
          artifactStatus = 'partial';
          resultWithReceipt = { ...(req.result ?? {}), receipt, artifacts: artifactBundleSummary(bundle) };
          patchContext(db, taskId, {
            remote_artifacts: {
              nodeId: assign.nodeId,
              at: checkedAt,
              targetDir: null,
              landed: [],
              omitted: bundle.omitted,
              failed: bundle.artifacts.map((a) => ({ name: a.name, reason: 'write_failed' })),
              report: artifactReport,
            },
          });
          logger.warn({ taskId, requestId: req.id, nodeId: assign.nodeId, err: (e as Error)?.message }, '随单成果物落地失败（任务终态不改，缺件如实记账）');
        }
      }
      const acceptance = {
        ok: receipt.verdict !== 'failed',
        basis: receiptNote(receipt),
        evidence_ref: `node-request:${assign.requestId}`,
      };
      const receiptGate = verifyReceipt(
        { status: req.status, verdict: receipt.verdict, missing: receipt.missing, task_id: taskId },
        acceptance,
      );
      if (receiptGate.partial) {
        logger.info({ taskId, requestId: req.id, nodeId: assign.nodeId }, '回执自洽但成果物缺件（按自报完成收口，不触发改派）');
      }
      /**
       * zx_20261202_1 S4「收」（方案 §4.2.2 硬规则二：「远端 `done` **不等于**本地 `completed`
       * （沿用 `node-remote-driver` 的 CAS 收口）」）：
       *
       * 走到这里说明 CAS 刚命中（`changes > 0`），但**判定仍走判据函数**——
       * `remoteDoneToLocal` 回答"远端 done 是否真的落成了本地 completed"，
       * `settleRemoteDone` 再把三道闸（回执 / CAS / 裁决账三件）串起来给出终点。
       * 这样"哪一步挡下了它"在账上是**有名字的**（`E_RECEIPT_REJECTED` /
       * `E_REMOTE_DONE_NOT_COMPLETED` / `E_NO_VERDICT_BASIS`），而不是一句"没成"。
       */
      const casResult = { ok: (cas?.changes ?? 0) > 0, reason: 'UPDATE ... WHERE id=? AND status=\'pending\' 命中' };
      const remoteMapping = remoteDoneToLocal(req.status, casResult);
      const verdictRecord: VerdictRecord = {
        task_id: taskId,
        verdict: 'accepted',
        // 谁验的：回执自洽核对（`node-receipt`）+ 远端收口（本模块）。
        verified_by: 'node-receipt + node-remote-driver（回执自洽核对）',
        // 依据哪条判据：回执 verdict + 验收结论（可复核，不写空话）；缺件时把四数写进依据。
        basis: `回执 verdict=${receipt.verdict}；验收 ok=${acceptance.ok}；CAS ok=${casResult.ok}`
          + (artifactReport ? `；成果物 ${artifactReport.landed}/${artifactReport.declared}（未传 ${artifactReport.omitted}，失败 ${artifactReport.failed}）` : ''),
        // 证据链接：本次派发单号（ANS 侧可按单号回查完整回传）。
        evidence_ref: `node-request:${assign.requestId}`,
        at: checkedAt,
        ...(artifactStatus ? { artifact_status: artifactStatus } : {}),
      };
      const settlement = settleRemoteDone({
        remoteStatus: req.status,
        receipt: { status: req.status, verdict: receipt.verdict, missing: receipt.missing, task_id: taskId },
        acceptanceResult: acceptance,
        casResult,
        verdict: verdictRecord,
      });
      if (!settlement.ok) {
        // 三道闸在这里**理论上**都过了（回执已在上方拦、CAS 命中已判、裁决账本拍齐备）；
        // 真走到这里说明有闸没对上——如实记一笔，但**不回滚已置的 completed**（CAS 已生效，
        // 回滚会把"远端真跑完"的活退成未完成）。留痕供复盘，不改结局。
        logger.warn({ taskId, requestId: req.id, code: settlement.code, reason: settlement.reason, mapping: remoteMapping.reason }, '远端收口裁决未全过（已按 CAS 结果置完成，留痕待复盘）');
      } else {
        // 裁决账落库：`dispatch_decision.verdict`（方案 §4.2.3「谁验的/依据/证据」三件齐才写）。
        persistDispatchVerdict(db, taskId, { verdict: verdictRecord });
      }
      markRemoteAttemptResult(db as unknown as OrchestrateDb, taskId, assign.requestId, 'done');
      const summary = summarizeResult('done', req.result);
      // 先写 context（含 `completion_summary` ⇒ 父任务逐子简报取得到），再恢复父。
      patchContext(db, taskId, {
        [REMOTE_RESULT_KEY]: resultWithReceipt,
        [REMOTE_SUMMARY_KEY]: summary,
        [REMOTE_RESULT_AT_KEY]: checkedAt,
      });
      absorbRemoteLessons(db, String(row.project_id ?? ''), taskId, assign.nodeId, req.result);
      const shortfall = artifactStatus === 'partial' && artifactReport
        ? ` [协同·缺件] 成果物声明 ${artifactReport.declared} 件，本机落地 ${artifactReport.landed} 件；未随单 ${artifactReport.omitted} 件，落地失败 ${artifactReport.failed} 件。任务按“自报完成”收口，件未全到。`
        : '';
      appendSystemNote(db, taskId, `[协同·远端完成] 子任务已由他机（${assign.nodeId.slice(0, 8)}）执行并回传 done。${receiptNote(receipt)}（只核回执自洽，未重跑其产出）。回传摘要：${summary}${shortfall}`);
      try {
        await emit('task.completed', { taskId, task_id: taskId, projectId: row.project_id, ...buildTaskOutcome(db, taskId, 0), remote_result: resultWithReceipt });
      } catch { /* 事件失败不该改收口结局 */ }
      try { checkParentTaskAfterChildDone(db, taskId, { enqueue }); } catch { /* 放行父失败不阻断本子收口 */ }
      // zx_20261023_5 批一：上游在本机到站 ⇒ 依赖它的后继**重新走一次派发决策**（有依赖也照样能跨机）。
      //   与本地完成处共用同一个触发口；开关未开时一次库查询后即返回，不发网络请求。
      scheduleDependentDispatch(db, taskId);
      logger.info({ taskId, requestId: req.id, nodeId: assign.nodeId }, '远端 done ⇒ 本地子任务已置 completed 并放行父任务');
      continue;
    }

    // zx_20261030_1 M3「止」：远端已**真停**（派活方叫停）⇒ 本地子任务归档（唯一写入口）。
    //   不用 `failed`：叫停不是失败（不该进复盘/告警）；不用 `completed`：没办成不能说办成。
    //   `archiveTask` 自带 `task.status_changed` 事件与 CAS（`expectStatus:'pending'` ⇒ 幂等）。
    if (req.status === 'cancelled') {
      const summary = summarizeResult('cancelled', req.result);
      const archived = archiveTask(db as unknown as TaskTerminalDb, { taskId, reason: `remote_cancelled: ${summary}`, expectStatus: 'pending' });
      if (!archived.changed) continue; // 已被别的路处理（幂等）
      out.cancelled++;
      markRemoteAttemptResult(db as unknown as OrchestrateDb, taskId, assign.requestId, 'cancelled');
      patchContext(db, taskId, { [REMOTE_RESULT_KEY]: req.result, [REMOTE_RESULT_AT_KEY]: new Date(nowMs()).toISOString() });
      appendSystemNote(db, taskId, `[协同·远端已停] 子任务由他机（${assign.nodeId.slice(0, 8)}）执行时被叫停，远端已真停并回传 cancelled；本地子任务如实归档（既非完成，也非失败）。`);
      // 归档是"了结"，放行父任务（children-gate 不把 archived 当失败子）。
      try { checkParentTaskAfterChildDone(db, taskId, { enqueue }); } catch { /* 放行父失败不阻断本子收口 */ }
      logger.info({ taskId, requestId: req.id, nodeId: assign.nodeId }, '远端 cancelled ⇒ 本地子任务已归档');
      continue;
    }

    if (req.status === 'error' && req.question_status !== 'asked') {
      const summary = summarizeResult('error', req.result);
      // zx_20261101_2 M4：远端传 error＝**已确认失败**⇒ 先试换一台；改派成则本拍不再置 failed。
      if (await tryRedispatch(db, taskId, row.project_id, { nodeId: assign.nodeId, requestId: assign.requestId, reason: summary }, deps, emit)) {
        out.redispatched++;
        continue;
      }
      // 走**唯一写手**（`markTaskFailed`）而非手写 SQL：`failed` 全树一个落笔口，同一个 CAS 语义
      //   （`expectStatus:'pending'` ⇒ `WHERE id=? AND status='pending'`）**外加**翻掉上一次 run 的判卷
      //   （G12「账要能自己翻篇」——一次远端失败不被读成"质量 90 分"）。手写一句 SQL 即弄红 M6-A。
      // 批五 M5: 因由先算、随翻状态交出（失败 IM 由 `markTaskFailed` 一处发）——不依赖下面那条
      //   `task.failed` 事件经投影器绕一圈（投影器在 rr/未注册场景缺席，而通知不该因此丢）。
      const failed = markTaskFailed(db as unknown as TaskTerminalDb, taskId, { expectStatus: 'pending', reason: summary });
      if (!failed.changed) continue; // 已被别的路处理（幂等）
      out.failed++;
      markRemoteAttemptResult(db as unknown as OrchestrateDb, taskId, assign.requestId, 'failed', summary);
      patchContext(db, taskId, { [REMOTE_RESULT_KEY]: req.result, [REMOTE_RESULT_AT_KEY]: new Date(nowMs()).toISOString() });
      absorbRemoteLessons(db, String(row.project_id ?? ''), taskId, assign.nodeId, req.result);
      appendSystemNote(db, taskId, `[协同·远端失败] 子任务由他机（${assign.nodeId.slice(0, 8)}）执行后回传 error，本机如实置 failed。回传：${summary}`);
      try {
        await emit('task.failed', { taskId, task_id: taskId, projectId: row.project_id, error: summary, phase: 'remote' });
      } catch { /* 同上 */ }
      try { checkParentTaskAfterChildDone(db, taskId, { enqueue }); } catch { /* 有失败子 ⇒ 该函数只升级父的暂停因，不静默恢复 */ }
      logger.warn({ taskId, requestId: req.id, nodeId: assign.nodeId }, '远端 error ⇒ 本地子任务已置 failed');
      continue;
    }

    // zx_20261104_3 M2「未认领回收」：单子**从未被认领**（`pending`）∧ 已等 ≥120s ∧ 台账确认目标离线
    //   ⇒ 当场收回（cancel → 清归属 → 记账 → 本地退回 pending 由调度器接手），不必空耗满 15 分钟。
    //   只认"从未认领"：`assigned`/`awaiting_answer` 说明对端已在跑，仍走下方 15 分钟上限（不误收）。
    if (req.status === 'pending' && deps.listLedger && isTimedOut(assign.assignedAt, nowMs(), reclaimMs)) {
      if (ledgerCache === undefined) {
        try { ledgerCache = await deps.listLedger(); } catch { ledgerCache = null; }
      }
      if (targetConfirmedOffline(ledgerCache ?? null, assign.nodeId, nowMs())) {
        let cancelled: Awaited<ReturnType<typeof cancelNodeRequest>>;
        try {
          cancelled = await cancelNodeRequest(db, assign.requestId, {
            ...(deps.io ? { io: deps.io } : {}),
            ...(deps.emit ? { emit: deps.emit as DispatchEventSink } : {}),
          });
        } catch (e) {
          logger.warn({ taskId, requestId: assign.requestId, err: (e as Error)?.message }, '未认领回收叫停失败（本拍不动，下拍再试）');
          cancelled = { ok: false, request: null, note: (e as Error)?.message || String(e) };
        }
        if (cancelled.ok && cancelled.request?.status === 'cancelled' && clearRemoteAssigned(db as unknown as OrchestrateDb, taskId)) {
          out.reclaimed++;
          markRemoteAttemptResult(db as unknown as OrchestrateDb, taskId, assign.requestId, 'reclaimed', 'target-offline-unclaimed');
          patchContext(db, taskId, { remote_reclaimed_at: new Date(nowMs()).toISOString() });
          appendSystemNote(db, taskId, `[协同·未认领收回] 外派给 ${assign.nodeId.slice(0, 8)} 的单子 ${Math.round(reclaimMs / 1000)} 秒内无人认领，且该节点已离线；已撤回外派归属、退回本机调度（未执行，不记失败）。`);
          logger.warn({ taskId, requestId: req.id, nodeId: assign.nodeId, reclaimMs }, '对端未认领且已离线 ⇒ 收回外派归属，退回本机调度');
          continue;
        }
        if (!cancelled.ok) {
          logger.warn({ taskId, requestId: assign.requestId, note: cancelled.note }, '未认领回收未成（本拍不动，下拍再试）');
        }
        // cancel 成功但清归属失败 / ANS 未置 cancelled ⇒ 落到下方超时兜底，不谎称"已收回"。
      }
    }

    // 非终态（pending/assigned/awaiting_answer，或 error∧等作答）⇒ 超时才收（知止：不无限等）
    if (isTimedOut(assign.assignedAt, nowMs(), timeoutMs)) {
      if (clearRemoteAssigned(db as unknown as OrchestrateDb, taskId)) {
        out.reclaimed++;
        // 超时不改派（对端可能还在跑）——只把尝试账如实标成 timeout。
        markRemoteAttemptResult(db as unknown as OrchestrateDb, taskId, assign.requestId, 'timeout');
        const mins = Math.round(timeoutMs / 60000);
        patchContext(db, taskId, { remote_reclaimed_at: new Date(nowMs()).toISOString() });
        /**
         * zx_20261202_1 S4「降」（方案 §4.2.3 第二行「超时/失联 ⇒ 回收租约 → 重派 → 降级本机；
         * **用户可见"为什么降级"**」）：
         *
         * 步骤①（回收租约）刚在上面完成（`clearRemoteAssigned` = 撤归属）；本处把**出路链与原因**
         * 写进裁决账与系统会话——否则用户只看到"活回到本机了"，不知道为什么。
         * 取证：全仓无 `lease_expires_at` 列，跨节点"租约"的实际形态就是
         * `assigned_at + 超时上限`（`isTimedOut`），故此处即"回收租约"的落地点。
         */
        const routing = routeFailure({ kind: 'timeout_or_lost' });
        persistDispatchVerdict(db, taskId, {
          verdict: {
            task_id: taskId,
            verdict: 'degraded',
            verified_by: 'node-remote-driver（归属超时判定）',
            basis: `超过 ${mins} 分钟未回传终态；出路链：${routing.chain.join(' → ')}`,
            evidence_ref: `node-request:${assign.requestId}`,
            at: new Date(nowMs()).toISOString(),
          },
        });
        appendSystemNote(db, taskId, `[协同·为什么降级] ${degradeReasonText('timeout_or_lost')}`);
        let dutyHint = '';
        // zx_20261220_3 S4：超时不额外读台账（保「超时不改派也不触网」不变式）；若本拍已为回收/改派读过台账，则据其提示对端有人值守。
        try {
          const peer = ledgerCache?.nodes.find((n) => n.node_id === assign.nodeId);
          const modeRaw = peer?.status && typeof peer.status === 'object' ? (peer.status as Record<string, unknown>).relay_confirm_mode : undefined;
          if (modeRaw === 'accept' || modeRaw === 'full') {
            dutyHint = `（对端为${NODE_RELAY_CONFIRM_LABEL[modeRaw as NodeRelayConfirmMode]}，确认可能延迟）`;
          }
        } catch { /* 已缓存台账读不到不改变超时处置 */ }
        appendSystemNote(db, taskId, `[协同·超时收回] 外派给 ${assign.nodeId.slice(0, 8)} 的子任务已等待超过 ${mins} 分钟仍未回传终态（对端崩/断网/慢），已**撤回外派归属**、退回本机调度。远端若稍后回传，本机不再据此改状态（该子任务已按本地路径重跑）。${dutyHint}`);
        logger.warn({ taskId, requestId: req.id, nodeId: assign.nodeId, status: req.status, timeoutMs }, '外派超时 ⇒ 撤归属退回本机调度');
      }
    }
  }

  return out;
}

/** 供调试/回归读取三键名（避免测试重复字面量）。 */
export const REMOTE_DRIVER_KEYS = { node: REMOTE_ASSIGN_NODE_KEY, request: REMOTE_ASSIGN_REQUEST_KEY, at: REMOTE_ASSIGN_AT_KEY } as const;
