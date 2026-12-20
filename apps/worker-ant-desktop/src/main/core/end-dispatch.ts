/**
 * zx_20261201_3 C5（F12 端参与派活）：轻活（记录/查询/确认）派给**最近的端**，超时回落桌面。
 *
 * 边界（方案 §1/§5，必须写死）：
 *   · **端不是节点**：端动作只落 `wa_end_actions`，**不建子任务**、不进 ANS 台账；
 *   · 端动作有短 TTL（60s）与单端在途上限（3 件）；超时 ⇒ `expired` + `end_no_response`，
 *     由装配层注入的回落函数建一条**桌面任务**（不是“端上的子任务”）；
 *   · 选端复用 `presence-router.routePresence`（不另写排序）；判据 `isEndDispatchable` 只此一处。
 *
 * 零 electron / 零网络；rr 直跑真实现。
 */
import { randomUUID } from 'node:crypto';
import { isEndChannel } from '@worker-ant/shared-types';
import { PRESENCE_ONLINE_SEC, routePresence, type EndPresence } from './presence-router.js';

export type EndActionKind = 'capture' | 'query' | 'confirm';

/** 能力名（默认不授；端要接活必须由用户显式勾选）。 */
export const END_ACTION_CAPABILITY = 'end_action' as const;
/** 端动作寿命（毫秒）——超时即 `end_no_response`。 */
export const END_ACTION_TTL_MS = 60_000;
/** 单端在途上限（件）。 */
export const END_ACTION_MAX_INFLIGHT = 3;

export interface EndDispatchDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): { changes?: number };
  };
}

/** 一条端动作（读面）。 */
export interface EndActionRow {
  id: string;
  terminalId: string;
  kind: EndActionKind;
  payload: Record<string, unknown>;
  status: string;
  createdAt: string;
  expiresAt: string;
  deliveredAt: string | null;
  result: Record<string, unknown>;
  fallbackTaskId: string | null;
}

function dbUtc(at: Date): string {
  return at.toISOString().slice(0, 19).replace('T', ' ');
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function parseJson(raw: unknown): Record<string, unknown> {
  try { return asRecord(JSON.parse(String(raw ?? '{}'))); } catch { return {}; }
}

/**
 * 能不能把轻活派给这个端。
 *
 * 判据：已批准 ∧ 在线（与 `presence-router` 同一把 `PRESENCE_ONLINE_SEC` 尺）∧
 *   有可交互通道（`voice`/`haptic`）∧ 用户授了 `end_action`。
 * ⚠ 端自报的 `kind` **不**参与放行——放行看用户勾选的能力（承 S1 风险栏）。
 */
export function isEndDispatchable(
  end: EndPresence & { capabilities?: readonly string[] },
  nowMs: number,
): boolean {
  if (!end || typeof end.terminalId !== 'string' || !end.terminalId) return false;
  if (end.approved === false) return false;
  const seen = Number(end.lastSeenAt);
  if (!Number.isFinite(seen) || nowMs - seen > PRESENCE_ONLINE_SEC * 1000) return false;
  const ch = Array.isArray(end.channels) ? end.channels.filter(isEndChannel) : [];
  if (!ch.includes('voice') && !ch.includes('haptic')) return false;
  return Array.isArray(end.capabilities) && end.capabilities.includes(END_ACTION_CAPABILITY);
}

export type DispatchEndActionResult =
  | { ok: true; actionId: string; terminalId: string }
  | { ok: false; reason: 'no_end' | 'quota' };

/**
 * 派一件端动作。选端复用 `routePresence`（最近交互优先），逐端试配额；都不行 ⇒ `quota`。
 */
export function dispatchEndAction(
  db: EndDispatchDb,
  input: {
    ends: ReadonlyArray<EndPresence & { capabilities?: readonly string[] }>;
    nowMs: number;
    action: { kind: EndActionKind; payload: Record<string, unknown> };
  },
): DispatchEndActionResult {
  const eligible = (input.ends ?? []).filter((e) => isEndDispatchable(e, input.nowMs));
  if (eligible.length === 0) return { ok: false, reason: 'no_end' };
  // 有 `voice` 的端优先；只有 `haptic`（戒指）的端也要能接——否则“可派判据”放行、路由却永远不选它。
  let ranked = routePresence({ ends: eligible, need: 'voice', nowMs: input.nowMs, desktopAvailable: false });
  if (!ranked.some((d) => d.target.to === 'terminal')) {
    ranked = routePresence({ ends: eligible, need: 'haptic', nowMs: input.nowMs, desktopAvailable: false });
  }
  for (const d of ranked) {
    if (d.target.to !== 'terminal') continue;
    const terminalId = d.target.terminalId;
    const used = Number((db.prepare(
      "SELECT COUNT(*) AS c FROM wa_end_actions WHERE terminal_id = ? AND status IN ('pending','delivered')",
    ).get(terminalId) as { c?: number } | undefined)?.c ?? 0);
    if (used >= END_ACTION_MAX_INFLIGHT) continue;
    const id = randomUUID();
    db.prepare(
      `INSERT INTO wa_end_actions (id, terminal_id, kind, payload_json, status, expires_at)
       VALUES (?, ?, ?, ?, 'pending', ?)`,
    ).run(id, terminalId, input.action.kind, JSON.stringify(input.action.payload ?? {}), dbUtc(new Date(input.nowMs + END_ACTION_TTL_MS)));
    return { ok: true, actionId: id, terminalId };
  }
  return { ok: false, reason: 'quota' };
}

/**
 * 收割超时端动作：`pending|delivered` 且 `expires_at <= now` ⇒ `expired` + `end_no_response`。
 * 返回被收割的动作（装配层据此回落桌面；**不**在这里建任务）。
 */
export function reapEndActions(
  db: EndDispatchDb,
  nowMs: number,
): Array<{ actionId: string; terminalId: string; kind: EndActionKind; payload: Record<string, unknown>; reason: 'end_no_response' }> {
  const now = dbUtc(new Date(nowMs));
  const rows = db.prepare(
    "SELECT id, terminal_id, kind, payload_json FROM wa_end_actions WHERE status IN ('pending','delivered') AND expires_at <= ?",
  ).all(now) as Array<Record<string, unknown>>;
  const out: Array<{ actionId: string; terminalId: string; kind: EndActionKind; payload: Record<string, unknown>; reason: 'end_no_response' }> = [];
  for (const r of rows) {
    const id = String(r.id ?? '');
    const res = db.prepare(
      "UPDATE wa_end_actions SET status = 'expired', result_json = ? WHERE id = ? AND status IN ('pending','delivered')",
    ).run(JSON.stringify({ reason: 'end_no_response' }), id);
    if (Number(res.changes ?? 0) > 0) {
      out.push({
        actionId: id,
        terminalId: String(r.terminal_id ?? ''),
        kind: (String(r.kind ?? 'capture') as EndActionKind),
        payload: parseJson(r.payload_json),
        reason: 'end_no_response',
      });
    }
  }
  return out;
}

/**
 * zx_20261220_4 S2：当前是否有**已到期**待收割的端动作（与 `reapEndActions` 同一判据/同一 SQL 谓词）。
 * 供后台作业的 30s 轮询做空转闸：没有到期动作就不入 `wa_jobs` 队列（此前每 30s 无条件落一行，
 * 真库 `end-action-reaper` 26,151 行而 `wa_end_actions` 实查 0 行）。表缺失/异常 ⇒ false（不编造）。
 */
export function hasDueEndActions(db: EndDispatchDb): boolean {
  try {
    const row = db.prepare(
      "SELECT 1 AS hit FROM wa_end_actions WHERE status IN ('pending','delivered') AND expires_at <= datetime('now') LIMIT 1",
    ).get();
    return !!row;
  } catch {
    return false;
  }
}

/** 端拉取自己的待办（`pending` → `delivered`；只认本端）。 */
export function claimEndActions(db: EndDispatchDb, terminalId: string, nowMs: number): EndActionRow[] {
  const now = dbUtc(new Date(nowMs));
  const rows = db.prepare(
    "SELECT * FROM wa_end_actions WHERE terminal_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at ASC LIMIT 20",
  ).all(terminalId, now) as Array<Record<string, unknown>>;
  const out: EndActionRow[] = [];
  for (const r of rows) {
    const id = String(r.id ?? '');
    const res = db.prepare(
      "UPDATE wa_end_actions SET status = 'delivered', delivered_at = ? WHERE id = ? AND status = 'pending'",
    ).run(now, id);
    if (Number(res.changes ?? 0) > 0) {
      out.push({
        id,
        terminalId: String(r.terminal_id ?? terminalId),
        kind: (String(r.kind ?? 'capture') as EndActionKind),
        payload: parseJson(r.payload_json),
        status: 'delivered',
        createdAt: String(r.created_at ?? ''),
        expiresAt: String(r.expires_at ?? ''),
        deliveredAt: now,
        result: {},
        fallbackTaskId: r.fallback_task_id == null ? null : String(r.fallback_task_id),
      });
    }
  }
  return out;
}

/** 端回报结果（只认本端且已 delivered）。 */
export function completeEndAction(
  db: EndDispatchDb,
  terminalId: string,
  actionId: string,
  result: { ok: boolean; text?: string },
): boolean {
  const res = db.prepare(
    "UPDATE wa_end_actions SET status = ?, result_json = ? WHERE id = ? AND terminal_id = ? AND status = 'delivered'",
  ).run(result.ok ? 'done' : 'failed', JSON.stringify(result), String(actionId), String(terminalId));
  return Number(res.changes ?? 0) > 0;
}

/** 门内端动作端口（`inbound-gate` 消费的窄面）。 */
export interface EndActionPort {
  claim(terminalId: string, capabilities: readonly string[], nowMs?: number): { status: number; body: unknown };
  complete(terminalId: string, capabilities: readonly string[], actionId: string, body: unknown): { status: number; body: unknown };
}

export function createEndActionPort(db: EndDispatchDb): EndActionPort {
  return {
    claim(terminalId, capabilities, nowMs = Date.now()) {
      if (!capabilities.includes(END_ACTION_CAPABILITY)) return { status: 403, body: { error: 'capability_not_granted' } };
      const actions = claimEndActions(db, terminalId, nowMs).map((a) => ({
        id: a.id, kind: a.kind, payload: a.payload, expires_at: a.expiresAt,
      }));
      return { status: 200, body: { actions } };
    },
    complete(terminalId, capabilities, actionId, body) {
      if (!capabilities.includes(END_ACTION_CAPABILITY)) return { status: 403, body: { error: 'capability_not_granted' } };
      const row = db.prepare('SELECT terminal_id, status FROM wa_end_actions WHERE id = ?').get(String(actionId)) as
        | { terminal_id?: string; status?: string }
        | undefined;
      if (!row || String(row.terminal_id ?? '') !== terminalId) return { status: 404, body: { error: 'not_found' } };
      if (row.status !== 'delivered') return { status: 409, body: { error: 'not_delivered' } };
      const b = asRecord(body);
      const done = completeEndAction(db, terminalId, actionId, {
        ok: b.ok === true,
        ...(typeof b.text === 'string' ? { text: b.text } : {}),
      });
      return done ? { status: 200, body: { ok: true } } : { status: 409, body: { error: 'not_delivered' } };
    },
  };
}
