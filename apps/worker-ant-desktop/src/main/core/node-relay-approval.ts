/**
 * zx_20261218_14 S4（罗尔斯·无知之幕 / 康德·自由以他人自由为界 / 维特根斯坦·意义即用法）：
 * **跨机派单「接收方管理员确认」**——企业工作场景第 3 步的存储与状态机半边。
 *
 * 三阶段（均由 `node.relay_confirm_mode` 控制，**缺省 `off` 保持现行为逐字不变**）：
 *   · `accept`：拉到 `assigned` 件先落一行 pending，管理员批「接单（可附补充说明）」后才执行；
 *     拒绝则不执行并向派活方回传 `cancelled`。
 *   · `clarify`（仅 `full`）：执行中 `ask_user` 先问本机管理员（有界等待），答不到再退回既有「问上游」。
 *   · `complete`（仅 `full`）：任务跑完先 hold，管理员「交单」后才回传原 outcome；「退回」回传
 *     `error`（reason `admin_rejected_completion`）。
 *
 * 纪律：
 *   · 零 electron / 零网络；DB 最小接口注入；时钟/睡眠可注入 ⇒ rr 用内存库直跑生产同一份。
 *   · 只读不到表/列 ⇒ `[]` / `null` / `not_pending`，不抛、不编。
 *   · 永不自建第二套账：待办读口 `listPendingRelayApprovals` 被授权台/IM/面板共用。
 */
import { NODE_SETTING_KEYS, readNodeSetting, writeNodeSetting, type NodeSettingDb } from './node-identity.js';
import { readSettingRaw } from './settings-bool.js';
import { NODE_RELAY_CONFIRM_LABEL, type AnsNodeRequest } from '@worker-ant/shared-types';

export const RELAY_CONFIRM_MODES = ['off', 'accept', 'full'] as const;
export type RelayConfirmMode = (typeof RELAY_CONFIRM_MODES)[number];

/**
 * zx_20261219_1 S3：值守方式的人话视图（**唯一词表**；渲染层经 `nodes:getRelayConfirm` 的 `views` 消费，
 * 不在页面里写第二份字面量表）。行为判据仍是上方 `off/accept/full` 三值，本表只描述语义、不改门禁：
 *   · `off`    无人值守：直接接单执行，执行中提问走上游（派单方）有界等待，完成直接回传；
 *   · `accept` 有人值守 · 接单前确认：接单前问本机管理员，执行中提问仍问派单方；
 *   · `full`   有人值守 · 全程确认：接单、执行中提问、完成交单都先问本机管理员。
 */
export interface RelayConfirmModeView {
  value: RelayConfirmMode;
  label: string;
  summary: string;
  description: string;
}

export const RELAY_CONFIRM_MODE_VIEWS: Record<RelayConfirmMode, RelayConfirmModeView> = {
  off: {
    value: 'off',
    label: NODE_RELAY_CONFIRM_LABEL.off,
    summary: '直接接单执行，需决策时问派单方',
    description:
      '收到派单直接执行；执行中需要人决定时向派单方反馈并等待答复（缺省 180 秒，超时按既有自决兜底）；完成后直接回传。',
  },
  accept: {
    value: 'accept',
    label: NODE_RELAY_CONFIRM_LABEL.accept,
    summary: '接单前先由本机管理员确认',
    description:
      '收到派单先通知本机管理员（桌面待办 / IM）；管理员接单（可附补充要求）后才执行；执行中提问仍问派单方。',
  },
  full: {
    value: 'full',
    label: NODE_RELAY_CONFIRM_LABEL.full,
    summary: '接单、提问、完成都经本机管理员',
    description: '接单前、执行中需要决策、完成后交单都先问本机管理员；确认后才回传派单方。',
  },
};

/** 返回值守方式视图的安全拷贝（顺序恒为 `RELAY_CONFIRM_MODES`）。 */
export function relayConfirmModeViews(): RelayConfirmModeView[] {
  return RELAY_CONFIRM_MODES.map((m) => ({ ...RELAY_CONFIRM_MODE_VIEWS[m] }));
}

export const RELAY_APPROVAL_STAGES = ['accept', 'clarify', 'complete'] as const;
export type RelayApprovalStage = (typeof RELAY_APPROVAL_STAGES)[number];

export const RELAY_APPROVAL_DECISIONS = ['pending', 'approved', 'rejected'] as const;
export type RelayApprovalDecision = (typeof RELAY_APPROVAL_DECISIONS)[number];

/** 补充说明/拒绝理由/答复的长度上限（存库前截断）。 */
export const RELAY_TEXT_MAX = 2000;
/** 授权台一次最多列几条（与 `MAX_INBOX_ITEMS` 同量级）。 */
export const RELAY_PENDING_MAX = 50;
/** 本机管理员澄清默认轮询间隔。 */
export const RELAY_CLARIFY_POLL_MS = 500;

/** 真源 DDL（`database.ts` 与 rr 内存库同引这一份）。 */
export const RELAY_APPROVALS_DDL = `
CREATE TABLE IF NOT EXISTS wa_relay_approvals (
  request_id TEXT NOT NULL,
  stage TEXT NOT NULL CHECK(stage IN ('accept','clarify','complete')),
  decision TEXT NOT NULL DEFAULT 'pending' CHECK(decision IN ('pending','approved','rejected')),
  node_id TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  requester_key_prefix TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  supplement TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL DEFAULT '',
  answer TEXT NOT NULL DEFAULT '',
  outcome_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  decided_at TEXT,
  PRIMARY KEY (request_id, stage)
);
CREATE INDEX IF NOT EXISTS idx_wa_relay_approvals_pending ON wa_relay_approvals(decision, updated_at DESC);
`;

export interface RelayApprovalDb {
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
}

interface RelayApprovalRow {
  request_id: string;
  stage: string;
  decision: string;
  node_id: string;
  category: string;
  requester_key_prefix: string;
  title: string;
  summary: string;
  supplement: string;
  note: string;
  question: string;
  answer: string;
  outcome_json: string;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
}

function isoOf(nowMs: number): string {
  const t = Number.isFinite(nowMs) ? nowMs : Date.now();
  return new Date(t).toISOString();
}

function clipText(raw: unknown): string {
  return String(raw ?? '').trim().slice(0, RELAY_TEXT_MAX);
}

export function isRelayConfirmMode(v: unknown): v is RelayConfirmMode {
  return typeof v === 'string' && (RELAY_CONFIRM_MODES as readonly string[]).includes(v);
}

/** 读接收端管理员确认模式——缺省/非法/读不到 ⇒ `off`（不静默收紧存量）。 */
export function readRelayConfirmMode(db: NodeSettingDb & RelayApprovalDb): RelayConfirmMode {
  const raw = readSettingRaw(db, NODE_SETTING_KEYS.relayConfirmMode) ?? readNodeSetting(db, NODE_SETTING_KEYS.relayConfirmMode);
  return isRelayConfirmMode(raw) ? raw : 'off';
}

/** 写确认模式；非法值拒（返回 false，不写）。 */
export function writeRelayConfirmMode(db: NodeSettingDb, mode: unknown): boolean {
  if (!isRelayConfirmMode(mode)) return false;
  return writeNodeSetting(db, NODE_SETTING_KEYS.relayConfirmMode, mode);
}

/** 派来的一句话：结构化 title 优先，其次 prompt，最后类目占位（与 runner 的 `relayTaskTitle` 同口径，截 80）。 */
export function relayApprovalTitle(req: AnsNodeRequest): string {
  const p = req?.payload ?? {};
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');
  const src = str((p as Record<string, unknown>).title) || str((p as Record<string, unknown>).prompt);
  return src ? src.slice(0, 80) : `[跨机任务·${String(req?.category ?? '')}]`;
}

/** 派来的摘要（description/prompt，截 200）。 */
export function relayApprovalSummary(req: AnsNodeRequest): string {
  const p = (req?.payload ?? {}) as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');
  return (str(p.description) || str(p.prompt)).slice(0, 200);
}

function metaOf(req: AnsNodeRequest, nodeId: string): { nodeId: string; category: string; prefix: string; title: string; summary: string } {
  return {
    nodeId,
    category: String(req?.category ?? ''),
    prefix: String(req?.requester_key_prefix ?? '').slice(0, 8),
    title: relayApprovalTitle(req),
    summary: relayApprovalSummary(req),
  };
}

function getRow(db: RelayApprovalDb, requestId: string, stage: RelayApprovalStage): RelayApprovalRow | null {
  try {
    const row = db.prepare('SELECT * FROM wa_relay_approvals WHERE request_id = ? AND stage = ?').get(requestId, stage) as RelayApprovalRow | undefined;
    return row ?? null;
  } catch {
    return null;
  }
}

export type BeforeRunResult =
  | { action: 'run'; supplement?: string }
  | { action: 'wait'; firstTime: boolean }
  | { action: 'reject'; reason: string };

/** 接单前门：`off` 直放；`accept/full` 待管理员批（可带补充说明）；拒绝返原因。 */
export function gateBeforeRun(
  db: RelayApprovalDb,
  req: AnsNodeRequest,
  mode: RelayConfirmMode,
  opts: { nodeId?: string; nowMs?: number } = {},
): BeforeRunResult {
  if (mode !== 'accept' && mode !== 'full') return { action: 'run' };
  const nowMs = opts.nowMs ?? Date.now();
  const existing = getRow(db, req.id, 'accept');
  if (!existing) {
    const m = metaOf(req, opts.nodeId ?? '');
    const nowIso = isoOf(nowMs);
    try {
      db.prepare(
        `INSERT INTO wa_relay_approvals (request_id, stage, decision, node_id, category, requester_key_prefix, title, summary, created_at, updated_at)
         VALUES (?, 'accept', 'pending', ?, ?, ?, ?, ?, ?, ?)`,
      ).run(req.id, m.nodeId, m.category, m.prefix, m.title, m.summary, nowIso, nowIso);
    } catch { /* 写失败不拦执行：放行会失去确认语义，故仍返 wait 但 firstTime=true —— 不假装已记过 */ }
    return { action: 'wait', firstTime: true };
  }
  if (existing.decision === 'pending') return { action: 'wait', firstTime: false };
  if (existing.decision === 'approved') return { action: 'run', ...(existing.supplement ? { supplement: existing.supplement } : {}) };
  return { action: 'reject', reason: existing.note || '管理员拒绝' };
}

export interface RelayDecideResult {
  ok: boolean;
  reason?: string;
  row?: RelayApprovalRow;
}

/** 管理员决定接单（approved 可附补充说明；rejected 可附理由）。只改 pending 行。 */
export function decideRelayAccept(
  db: RelayApprovalDb,
  requestId: string,
  decision: 'approved' | 'rejected',
  text: string = '',
  nowMs: number = Date.now(),
): RelayDecideResult {
  return decideStage(db, requestId, 'accept', decision, text, nowMs);
}

function decideStage(
  db: RelayApprovalDb,
  requestId: string,
  stage: RelayApprovalStage,
  decision: 'approved' | 'rejected',
  text: string,
  nowMs: number,
): RelayDecideResult {
  if (decision !== 'approved' && decision !== 'rejected') return { ok: false, reason: 'bad_decision' };
  const existing = getRow(db, requestId, stage);
  if (!existing || existing.decision !== 'pending') return { ok: false, reason: 'not_pending' };
  const clipped = clipText(text);
  const nowIso = isoOf(nowMs);
  try {
    const supplement = decision === 'approved' ? clipped : '';
    const note = decision === 'rejected' ? clipped : '';
    db.prepare(
      `UPDATE wa_relay_approvals
          SET decision = ?, supplement = ?, note = ?, decided_at = ?, updated_at = ?
        WHERE request_id = ? AND stage = ? AND decision = 'pending'`,
    ).run(decision, supplement, note, nowIso, nowIso, requestId, stage);
  } catch (e) {
    return { ok: false, reason: (e as Error)?.message || 'update_failed' };
  }
  return { ok: true, row: getRow(db, requestId, stage) ?? undefined };
}

export interface RelayOutcomeLike {
  status: 'done' | 'error' | 'cancelled';
  result: Record<string, unknown>;
}

export type AfterRunResult =
  | { action: 'report'; outcome: RelayOutcomeLike }
  | { action: 'hold'; firstTime: boolean };

/**
 * 完成/失败后门：仅 `full` 且 outcome 为 done/error 时 hold，待管理员「交单/退回」；
 * 其它模式/状态（含 cancelled）直接回传。
 */
export function gateAfterRun(
  db: RelayApprovalDb,
  req: AnsNodeRequest,
  outcome: RelayOutcomeLike,
  mode: RelayConfirmMode,
  opts: { nodeId?: string; nowMs?: number } = {},
): AfterRunResult {
  if (mode !== 'full') return { action: 'report', outcome };
  if (outcome.status !== 'done' && outcome.status !== 'error') return { action: 'report', outcome };
  const nowMs = opts.nowMs ?? Date.now();
  const existing = getRow(db, req.id, 'complete');
  if (!existing) {
    const m = metaOf(req, opts.nodeId ?? '');
    const nowIso = isoOf(nowMs);
    const r = outcome.result;
    const resultSummary = typeof r.summary === 'string' ? r.summary.slice(0, 300) : '';
    try {
      db.prepare(
        `INSERT INTO wa_relay_approvals (request_id, stage, decision, node_id, category, requester_key_prefix, title, summary, outcome_json, created_at, updated_at)
         VALUES (?, 'complete', 'pending', ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(req.id, m.nodeId, m.category, m.prefix, m.title, resultSummary, JSON.stringify(outcome), nowIso, nowIso);
    } catch { /* 写失败仍返 hold（不谎报已回传） */ }
    return { action: 'hold', firstTime: true };
  }
  if (existing.decision === 'pending') return { action: 'hold', firstTime: false };
  if (existing.decision === 'approved') {
    try {
      const parsed = JSON.parse(existing.outcome_json || '{}') as Partial<RelayOutcomeLike>;
      if (parsed && (parsed.status === 'done' || parsed.status === 'error')) {
        const result = parsed.result && typeof parsed.result === 'object' ? parsed.result : {};
        return { action: 'report', outcome: { status: parsed.status, result } };
      }
    } catch { /* 坏 JSON ⇒ 用本次 outcome */ }
    return { action: 'report', outcome };
  }
  const r = outcome.result;
  const taskId = typeof r.taskId === 'string' ? r.taskId : undefined;
  const summary = typeof r.summary === 'string' ? r.summary.slice(0, 500) : '';
  return {
    action: 'report',
    outcome: {
      status: 'error',
      result: {
        error: 'admin_rejected_completion',
        reason: existing.note || '管理员未确认完成',
        ...(taskId ? { taskId } : {}),
        ...(summary ? { summary } : {}),
      },
    },
  };
}

/** 管理员决定完成确认（approved=交单 / rejected=退回）。 */
export function decideRelayComplete(
  db: RelayApprovalDb,
  requestId: string,
  decision: 'approved' | 'rejected',
  note: string = '',
  nowMs: number = Date.now(),
): RelayDecideResult {
  return decideStage(db, requestId, 'complete', decision, note, nowMs);
}

export interface ClarifyOpts {
  timeoutMs?: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  nodeId?: string;
}

/**
 * 执行中提问先问本机管理员（有界等待）。返回答案串；拒绝/超时/写失败 ⇒ `null`（调用方退回上游/自决）。
 * 插入 pending clarify 行（同 request 再次提问会重置为 pending 并清旧答案）。
 */
export async function requestAdminClarify(
  db: RelayApprovalDb,
  requestId: string,
  question: string,
  opts: ClarifyOpts = {},
): Promise<string | null> {
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Math.max(0, Math.floor(opts.timeoutMs as number)) : 180_000;
  const pollMs = Number.isFinite(opts.pollMs) ? Math.max(1, Math.floor(opts.pollMs as number)) : RELAY_CLARIFY_POLL_MS;
  const nowIso = isoOf(now());
  const q = clipText(question);
  try {
    db.prepare(
      `INSERT INTO wa_relay_approvals (request_id, stage, decision, node_id, question, created_at, updated_at)
       VALUES (?, 'clarify', 'pending', ?, ?, ?, ?)
       ON CONFLICT(request_id, stage) DO UPDATE SET
         decision = 'pending', question = excluded.question, answer = '', note = '', decided_at = NULL, updated_at = excluded.updated_at`,
    ).run(requestId, String(opts.nodeId ?? ''), q, nowIso, nowIso);
  } catch {
    return null;
  }
  const start = now();
  for (;;) {
    const row = getRow(db, requestId, 'clarify');
    if (!row) return null;
    if (row.decision === 'approved') return row.answer || '';
    if (row.decision === 'rejected') return null;
    if (now() - start >= timeoutMs) {
      try {
        const endIso = isoOf(now());
        db.prepare(
          "UPDATE wa_relay_approvals SET decision = 'rejected', note = ?, decided_at = ?, updated_at = ? WHERE request_id = ? AND stage = 'clarify' AND decision = 'pending'",
        ).run('等待管理员答复超时', endIso, endIso, requestId);
      } catch { /* ignore */ }
      return null;
    }
    await sleep(pollMs);
  }
}

/** 管理员回复执行中提问（「回单」）。 */
export function answerRelayClarify(db: RelayApprovalDb, requestId: string, answer: string, nowMs: number = Date.now()): RelayDecideResult {
  const existing = getRow(db, requestId, 'clarify');
  if (!existing || existing.decision !== 'pending') return { ok: false, reason: 'not_pending' };
  const a = clipText(answer);
  if (!a) return { ok: false, reason: 'empty_answer' };
  const nowIso = isoOf(nowMs);
  try {
    db.prepare(
      "UPDATE wa_relay_approvals SET decision = 'approved', answer = ?, decided_at = ?, updated_at = ? WHERE request_id = ? AND stage = 'clarify' AND decision = 'pending'",
    ).run(a, nowIso, nowIso, requestId);
  } catch (e) {
    return { ok: false, reason: (e as Error)?.message || 'update_failed' };
  }
  return { ok: true, row: getRow(db, requestId, 'clarify') ?? undefined };
}

export interface PendingRelayApproval {
  requestId: string;
  shortCode: string;
  stage: RelayApprovalStage;
  decision: 'pending';
  category: string;
  requesterKeyPrefix: string;
  title: string;
  summary: string;
  supplement: string;
  question: string;
  note: string;
  outcomeSummary: string;
  createdAt: string;
  updatedAt: string;
}

function outcomeSummaryOf(outcomeJson: string): string {
  if (!outcomeJson) return '';
  try {
    const o = JSON.parse(outcomeJson) as { status?: string; result?: Record<string, unknown> };
    const r = o?.result ?? {};
    const txt = typeof r.summary === 'string' && r.summary.trim()
      ? r.summary
      : typeof r.error === 'string' && r.error.trim()
        ? r.error
        : typeof r.note === 'string' && r.note.trim()
          ? r.note
          : '';
    return txt.replace(/\s+/g, ' ').slice(0, 200);
  } catch {
    return '';
  }
}

function toPending(row: RelayApprovalRow): PendingRelayApproval {
  return {
    requestId: row.request_id,
    shortCode: row.request_id.slice(0, 8),
    stage: (RELAY_APPROVAL_STAGES as readonly string[]).includes(row.stage) ? (row.stage as RelayApprovalStage) : 'accept',
    decision: 'pending',
    category: row.category || '',
    requesterKeyPrefix: row.requester_key_prefix || '',
    title: row.title || '',
    summary: row.summary || '',
    supplement: row.supplement || '',
    question: row.question || '',
    note: row.note || '',
    outcomeSummary: outcomeSummaryOf(row.outcome_json || ''),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 授权台/面板/IM 共用的待办读口：只列 `decision='pending'` 的行；读不到表 ⇒ `[]`。 */
export function listPendingRelayApprovals(db: RelayApprovalDb, limit = RELAY_PENDING_MAX): PendingRelayApproval[] {
  try {
    const rows = db.prepare(
      "SELECT * FROM wa_relay_approvals WHERE decision = 'pending' ORDER BY updated_at DESC, created_at DESC LIMIT ?",
    ).all(limit) as RelayApprovalRow[];
    return rows.map(toPending);
  } catch {
    return [];
  }
}

export type RelayCodeResolution =
  | { kind: 'ok'; row: PendingRelayApproval }
  | { kind: 'ambiguous'; rows: PendingRelayApproval[] }
  | { kind: 'not_found' };

function stripPunct(s: string): string {
  return s.replace(/[，,。.！!？?；;：:]+$/g, '').trim();
}

/** 短码（request_id 前 8 位）找待确认行：≥4 位前缀；歧义列候选不猜。 */
export function resolveRelayByCode(db: RelayApprovalDb, code: string, stage?: RelayApprovalStage): RelayCodeResolution {
  const c = stripPunct(String(code ?? '')).toLowerCase();
  if (c.length < 4) return { kind: 'not_found' };
  const all = listPendingRelayApprovals(db).filter((r) => (stage ? r.stage === stage : true));
  const hits = all.filter((r) => r.requestId.toLowerCase().startsWith(c));
  if (hits.length === 1) return { kind: 'ok', row: hits[0]! };
  if (hits.length > 1) return { kind: 'ambiguous', rows: hits };
  return { kind: 'not_found' };
}

export interface AskLocallyInput {
  db: RelayApprovalDb & NodeSettingDb;
  requestId: string;
  question: string;
  timeoutMs: number;
  askUpstream: () => Promise<string | null>;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  nodeId?: string;
  onPending?: () => void;
}

/**
 * 澄清路由：仅 `full` 模式先问本机管理员（有界等待）；其余模式 / 答不到 / 异常 ⇒ 回落既有上游路径。
 * 永不抛。
 */
export async function askLocallyThenUpstream(i: AskLocallyInput): Promise<string | null> {
  let mode: RelayConfirmMode = 'off';
  try { mode = readRelayConfirmMode(i.db); } catch { mode = 'off'; }
  if (mode === 'full') {
    try {
      i.onPending?.();
    } catch { /* 通知失败不影响提问 */ }
    try {
      const local = await requestAdminClarify(i.db, i.requestId, i.question, {
        timeoutMs: i.timeoutMs,
        ...(i.pollMs !== undefined ? { pollMs: i.pollMs } : {}),
        ...(i.now ? { now: i.now } : {}),
        ...(i.sleep ? { sleep: i.sleep } : {}),
        ...(i.nodeId ? { nodeId: i.nodeId } : {}),
      });
      if (local !== null && local !== '') return local;
    } catch { /* 本地失败回落上游 */ }
  }
  try {
    return await i.askUpstream();
  } catch {
    return null;
  }
}
