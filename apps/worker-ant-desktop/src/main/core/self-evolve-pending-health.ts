/**
 * zx_20261220_2 S4：**待决自省提案的证据时效复核**——只读读模型，零写口、零 LLM、不自动决策。
 *
 * 病根：pending 提案里的 `evidenceCount` 是**立规那一刻的快照**；30 天滚动窗里信号可能已自然下降，
 *   用户看不到「现在还成不成立」，只能逐条猜。真库 8 条 pending 最早积压 22 天（2026-11-28 起）。
 *
 * 做什么：对每条 pending 给 `ageDays` 与 `now`（当前窗口证据计数 + 阈值），三态如实分：
 *   · `holds`       当前计数 ≥ 阈值 —— 证据仍成立；
 *   · `insufficient` 当前计数 < 阈值 —— 证据已不足；
 *   · `unknown`      无现查口径 / 读不到 —— 证据未知（**不编 0、不编仍成立**）。
 *
 * 纪律：
 *   · 只读：绝不 UPDATE/INSERT/DELETE `wa_self_evolve_proposals`；人工闸与状态机不动；
 *   · 固定 `nowMs` 可注入（rr 不依赖真实墙钟）；
 *   · 计数 SQL 与各生产者同窗口/同阈值常量（从 `self-evolve-scan.ts` 引，不另抄数字）；
 *   · 任一信号读取失败 ⇒ 该条 `unknown`（不把「读不到」当「0」）。
 */
import type Database from 'better-sqlite3';
import { parseDbUtcMs } from './self-evolve-impact.js';
// zx_20261222_2 S2：最近一次预验证段（只解析 `apply_result`，不新建表、不写库）。
import { parseLatestPreverify, type PreverifyVerdict } from './self-evolve-preverify.js';
import {
  DENIAL_SCAN_WINDOW_DAYS,
  DENIAL_SCAN_MIN_COUNT,
  SIGNAL_SCAN_WINDOW_DAYS,
  SIGNAL_SCAN_MIN_COUNT,
  ASK_USER_SCAN_WINDOW_DAYS,
  ASK_USER_SCAN_MIN_COUNT,
  REGISTRATION_SCAN_WINDOW_DAYS,
  REGISTRATION_SCAN_MIN_COUNT,
  FEEDBACK_REWORK_SCAN_WINDOW_DAYS,
  FEEDBACK_REWORK_MIN_COUNT,
  ZERO_FEEDBACK_DEFAULT_MIN_INJECTIONS,
  ZERO_FEEDBACK_MIN_INJECTIONS_KEY,
  ZERO_FEEDBACK_WINDOW_DAYS_KEY,
  ZERO_FEEDBACK_DEFAULT_WINDOW_DAYS,
  parseDenyKind,
  collectFeedbackReworks,
  collectAskUserRefusals,
} from './self-evolve-scan.js';
import { readLatestSimplificationReport } from './simplification-audit.js';

export type PendingEvidenceNow =
  | { status: 'ok'; count: number; threshold: number }
  | { status: 'unknown'; reason: string };

export type PendingHealthVerdict = 'holds' | 'insufficient' | 'unknown';

export interface PendingHealthItem {
  id: string;
  kind: string;
  target: string;
  createdAt: string;
  ageDays: number | null;
  thenEvidence: number | null;
  now: PendingEvidenceNow;
  verdict: PendingHealthVerdict;
  /**
   * zx_20261222_2 S2：最近一次**预验证**（解析 `apply_result` 最新 `[预验证 …]` 段；无记录 ⇒ `null`）。
   * 只读；`verdict` 三态 ok / failed / skipped（skipped 是「没跑成」，不等于失败）。
   */
  preverify: { at: string; verdict: PreverifyVerdict } | null;
  /** 给人看的一句话（与 verdict 同源；界面原样显示，不另拼第二份）。 */
  text: string;
}

export interface PendingHealthSummary {
  total: number;
  stale14: number;
  insufficient: number;
  unknown: number;
  holds: number;
}

export interface PendingHealthResult {
  readable: boolean;
  error?: string;
  items: PendingHealthItem[];
  summary: PendingHealthSummary;
}

type HealthDb = Pick<Database.Database, 'prepare'>;

function sqlUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function positiveInt(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function readPositiveSetting(db: HealthDb, key: string, fallback: number): number {
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(key) as { value?: unknown } | undefined;
    const n = positiveInt(row?.value);
    return n ?? fallback;
  } catch {
    return fallback;
  }
}

function parsePayload(raw: unknown): Record<string, unknown> {
  try {
    const o = JSON.parse(String(raw ?? '{}'));
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function numOrNull(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.floor(v);
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0) return Math.floor(Number(v));
  return null;
}

const UNKNOWN = (reason: string): PendingEvidenceNow => ({ status: 'unknown', reason });

/** 按提案载荷里的信号类型现查当前窗口证据计数；无口径/读失败 ⇒ unknown。 */
export function currentEvidenceNow(db: HealthDb, payload: Record<string, unknown>, kind: string, nowMs: number): PendingEvidenceNow {
  const signal = String(payload.signal ?? '').trim();
  const windowDays = positiveInt(payload.windowDays);

  // ① zero_feedback：当前 0 回执且注入 ≥ 阈值才算信号仍成立
  if (signal === 'zero_feedback' || typeof payload.weekKey === 'string') {
    try {
      const wd = windowDays ?? readPositiveSetting(db, ZERO_FEEDBACK_WINDOW_DAYS_KEY, ZERO_FEEDBACK_DEFAULT_WINDOW_DAYS);
      const since = sqlUtc(nowMs - wd * 86_400_000);
      const inj = Number((db.prepare(
        "SELECT COUNT(*) AS n FROM wa_context_injections WHERE source = 'memory' AND datetime(created_at) >= datetime(?)",
      ).get(since) as { n?: unknown } | undefined)?.n) || 0;
      const fb = Number((db.prepare(
        'SELECT COUNT(*) AS n FROM wa_memory_feedback WHERE datetime(created_at) >= datetime(?)',
      ).get(since) as { n?: unknown } | undefined)?.n) || 0;
      const threshold = readPositiveSetting(db, ZERO_FEEDBACK_MIN_INJECTIONS_KEY, ZERO_FEEDBACK_DEFAULT_MIN_INJECTIONS);
      return { status: 'ok', count: fb === 0 ? inj : 0, threshold };
    } catch {
      return UNKNOWN('零回执证据表读不到');
    }
  }

  // ② 工具拒绝 denyKind（wa_task_runtime_evidence）
  if (typeof payload.denyKind === 'string' && payload.denyKind.trim()) {
    const targetKind = payload.denyKind.trim();
    try {
      const wd = windowDays ?? DENIAL_SCAN_WINDOW_DAYS;
      const since = sqlUtc(nowMs - wd * 86_400_000);
      const rows = db.prepare(
        "SELECT deny_reason FROM wa_task_runtime_evidence WHERE created_at >= ? AND deny_reason LIKE 'deny_kind=%'",
      ).all(since) as Array<{ deny_reason?: unknown }>;
      let count = 0;
      for (const r of rows) if (parseDenyKind(r.deny_reason) === targetKind) count += 1;
      return { status: 'ok', count, threshold: DENIAL_SCAN_MIN_COUNT };
    } catch {
      return UNKNOWN('拒绝证据表读不到');
    }
  }

  // ③ 暂停原因（wa_event_log task.status_changed）
  if (typeof payload.pauseReason === 'string' && payload.pauseReason.trim()) {
    const targetReason = payload.pauseReason.trim();
    try {
      const wd = windowDays ?? SIGNAL_SCAN_WINDOW_DAYS;
      const since = sqlUtc(nowMs - wd * 86_400_000);
      const rows = db.prepare(
        "SELECT COALESCE(json_extract(payload, '$.new_status'), json_extract(payload, '$.newStatus')) AS st, " +
        "json_extract(payload, '$.reason') AS reason FROM wa_event_log " +
        "WHERE event_type = 'task.status_changed' AND json_valid(payload) AND datetime(occurred_at) >= datetime(?)",
      ).all(since) as Array<{ st?: unknown; reason?: unknown }>;
      let count = 0;
      for (const r of rows) if (String(r.st ?? '') === 'paused' && String(r.reason ?? '').trim() === targetReason) count += 1;
      return { status: 'ok', count, threshold: SIGNAL_SCAN_MIN_COUNT };
    } catch {
      return UNKNOWN('暂停事件表读不到');
    }
  }

  // ④ 低质量收口（quality_low / band）
  if (signal === 'quality_low' || payload.band !== undefined) {
    const band = Number(payload.band);
    if (!Number.isFinite(band)) return UNKNOWN('缺少质量分带阈值');
    try {
      const wd = windowDays ?? SIGNAL_SCAN_WINDOW_DAYS;
      const since = sqlUtc(nowMs - wd * 86_400_000);
      const count = Number((db.prepare(
        'SELECT COUNT(*) AS c FROM wa_tasks WHERE updated_at >= ? AND quality_score IS NOT NULL AND quality_score < ?',
      ).get(since, band) as { c?: unknown } | undefined)?.c) || 0;
      return { status: 'ok', count, threshold: SIGNAL_SCAN_MIN_COUNT };
    } catch {
      return UNKNOWN('任务质量表读不到');
    }
  }

  // ⑤ 验收判据反复失败
  if (signal === 'acceptance_fail' || (signal === '' && typeof payload.criterion === 'string')) {
    const criterion = String(payload.criterion ?? '').trim();
    if (!criterion) return UNKNOWN('缺少验收判据原文');
    try {
      const wd = windowDays ?? SIGNAL_SCAN_WINDOW_DAYS;
      const since = sqlUtc(nowMs - wd * 86_400_000);
      const rows = db.prepare(
        "SELECT context_json FROM wa_tasks WHERE updated_at >= ? AND json_extract(context_json, '$.acceptance_check.failed') IS NOT NULL",
      ).all(since) as Array<{ context_json?: unknown }>;
      let count = 0;
      for (const r of rows) {
        let failed: Array<{ criterion?: unknown; waived?: unknown }> = [];
        try {
          const acc = (JSON.parse(String(r.context_json ?? '{}')) as { acceptance_check?: { failed?: typeof failed } }).acceptance_check;
          failed = Array.isArray(acc?.failed) ? acc.failed : [];
        } catch { continue; }
        for (const f of failed) {
          if (f && f.waived !== true && String(f.criterion ?? '').trim() === criterion) count += 1;
        }
      }
      return { status: 'ok', count, threshold: SIGNAL_SCAN_MIN_COUNT };
    } catch {
      return UNKNOWN('验收失败账读不到');
    }
  }

  // ⑥ 关键约束重复
  if (signal === 'principal_contradiction' || (typeof payload.contradiction === 'string' && payload.contradiction.trim())) {
    const targetText = String(payload.contradiction ?? '').trim().replace(/\s+/g, ' ');
    if (!targetText) return UNKNOWN('缺少关键约束原文');
    try {
      const wd = windowDays ?? SIGNAL_SCAN_WINDOW_DAYS;
      const since = sqlUtc(nowMs - wd * 86_400_000);
      const rows = db.prepare(
        "SELECT context_json FROM wa_tasks WHERE updated_at >= ? AND json_valid(context_json) " +
        "AND json_extract(context_json, '$.principal_contradiction') IS NOT NULL",
      ).all(since) as Array<{ context_json?: unknown }>;
      let count = 0;
      for (const r of rows) {
        try {
          const raw = (JSON.parse(String(r.context_json ?? '{}')) as { principal_contradiction?: unknown }).principal_contradiction;
          if (String(raw ?? '').trim().replace(/\s+/g, ' ') === targetText) count += 1;
        } catch { /* 单行坏 JSON 跳过 */ }
      }
      return { status: 'ok', count, threshold: SIGNAL_SCAN_MIN_COUNT };
    } catch {
      return UNKNOWN('任务约束账读不到');
    }
  }

  // ⑦ 用户反馈打回（复用生产者同一收集函数）
  if (signal === 'feedback_rework') {
    try {
      const wd = windowDays ?? FEEDBACK_REWORK_SCAN_WINDOW_DAYS;
      const collected = collectFeedbackReworks(db as Database.Database, { windowDays: wd, now: nowMs });
      if (!collected.readOk) return UNKNOWN('反省记忆表读不到');
      const via = String(payload.via ?? '');
      const taskId8 = String(payload.taskId8 ?? '');
      const imSample = String(payload.imSample ?? '').slice(0, 60);
      const hit = collected.candidates.find((c) =>
        via === 'task' ? c.via === 'task' && c.taskId8 === taskId8 : c.via === 'im' && c.imSample === imSample);
      return { status: 'ok', count: hit?.count ?? 0, threshold: FEEDBACK_REWORK_MIN_COUNT };
    } catch {
      return UNKNOWN('反馈打回收集失败');
    }
  }

  // ⑧ 架构简化审查发现（最新报告快照）
  if (signal === 'simplification_finding') {
    try {
      const report = readLatestSimplificationReport(db as Database.Database);
      if (!report) return { status: 'ok', count: 0, threshold: 1 };
      const type = String(payload.findingType ?? '');
      const location = String(payload.location ?? '');
      const hit = report.findings.some((f) => {
        const o = f as { type?: unknown; location?: unknown };
        return String(o.type ?? '') === type && String(o.location ?? '') === location;
      });
      return { status: 'ok', count: hit ? 1 : 0, threshold: 1 };
    } catch {
      return UNKNOWN('简化审查报告读不到');
    }
  }

  // ⑨ ask_user 被拒 / 超时
  if (signal === 'ask_user_denied' || signal === 'ask_user_timeout' || kind === 'ask_user') {
    try {
      const wd = windowDays ?? ASK_USER_SCAN_WINDOW_DAYS;
      const collected = collectAskUserRefusals(db as Database.Database, { windowDays: wd, now: nowMs });
      if (!collected.readOk) return UNKNOWN('等待输入事件表读不到');
      const outcome = signal === 'ask_user_denied' || String(payload.outcome ?? '') === 'denied' ? 'denied' : 'timeout';
      const decisionType = String(payload.decisionType ?? '');
      const hit = collected.candidates.find((c) => c.outcome === outcome && c.decisionType === decisionType);
      return { status: 'ok', count: hit?.count ?? 0, threshold: ASK_USER_SCAN_MIN_COUNT };
    } catch {
      return UNKNOWN('ask_user 收集失败');
    }
  }

  // ⑩ 负空间 / 盲区重复登记
  if (signal === 'repeated_registration') {
    const memoryType = String(payload.memoryType ?? '').trim();
    const content = String(payload.content ?? '').trim().replace(/\s+/g, ' ');
    if (!memoryType || !content) return UNKNOWN('缺少登记类型或正文');
    try {
      const wd = windowDays ?? REGISTRATION_SCAN_WINDOW_DAYS;
      const since = sqlUtc(nowMs - wd * 86_400_000);
      const rows = db.prepare(
        "SELECT content FROM wa_memories WHERE memory_type = ? AND (deleted_at IS NULL OR deleted_at = '') " +
        "AND datetime(updated_at) >= datetime(?)",
      ).all(memoryType, since) as Array<{ content?: unknown }>;
      let count = 0;
      for (const r of rows) if (String(r.content ?? '').trim().replace(/\s+/g, ' ') === content) count += 1;
      return { status: 'ok', count, threshold: REGISTRATION_SCAN_MIN_COUNT };
    } catch {
      return UNKNOWN('负空间/盲区记忆表读不到');
    }
  }

  // ⑪ 岗位经验晋升技能
  if (kind === 'skill') {
    const lessonId = String(payload.lessonId ?? '').trim();
    if (!lessonId) return UNKNOWN('技能提案缺 lessonId');
    try {
      const row = db.prepare(
        "SELECT 1 AS ok FROM wa_position_lessons WHERE id = ? AND status = 'accepted' AND promoted_to = 'skills' " +
        "AND (retired_at IS NULL OR retired_at = '') AND (superseded_by IS NULL OR superseded_by = '') LIMIT 1",
      ).get(lessonId);
      return { status: 'ok', count: row ? 1 : 0, threshold: 1 };
    } catch {
      return UNKNOWN('岗位经验表读不到');
    }
  }

  if (kind === 'threshold') return UNKNOWN('阈值调整类无现查证据口径');
  return UNKNOWN('该信号暂无现查口径');
}

/** 把一条待决提案的健康度格式化为一行（与 verdict 同源，界面原样显示）。 */
export function pendingHealthText(item: Pick<PendingHealthItem, 'ageDays' | 'thenEvidence' | 'now' | 'verdict'>): string {
  const age = item.ageDays === null ? '待决天数未知' : `待决 ${item.ageDays} 天`;
  const then = item.thenEvidence === null ? '未知' : String(item.thenEvidence);
  if (item.now.status === 'ok') {
    const base = `${age} · 证据：当时 ${then} → 现在 ${item.now.count}（阈值 ${item.now.threshold}）`;
    return item.verdict === 'insufficient' ? `${base} · 证据已不足` : base;
  }
  return `${age} · 证据未知（${item.now.reason}）`;
}

/**
 * 构建全部待决提案的健康度读模型。
 * 读不到表/行 ⇒ `readable:false` + 错误因由（items 空、summary 全 0——调用方据此显示「读不到」而不是「没有问题」）。
 */
export function buildPendingHealth(db: HealthDb, opts: { nowMs?: number } = {}): PendingHealthResult {
  const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
  let rows: Array<{ id?: unknown; kind?: unknown; target?: unknown; payload_json?: unknown; created_at?: unknown; apply_result?: unknown }>;
  try {
    rows = db.prepare(
      "SELECT id, kind, target, payload_json, created_at, apply_result FROM wa_self_evolve_proposals WHERE status = 'pending' " +
      'ORDER BY created_at ASC, rowid ASC LIMIT 200',
    ).all() as typeof rows;
  } catch (e) {
    return {
      readable: false,
      error: (e as Error).message || '读不到 wa_self_evolve_proposals',
      items: [],
      summary: { total: 0, stale14: 0, insufficient: 0, unknown: 0, holds: 0 },
    };
  }
  const items: PendingHealthItem[] = rows.map((row) => {
    const id = String(row.id ?? '');
    const kind = String(row.kind ?? '');
    const target = String(row.target ?? '');
    const createdAt = String(row.created_at ?? '');
    const payload = parsePayload(row.payload_json);
    const ms = parseDbUtcMs(createdAt);
    const ageDays = ms === null ? null : Math.max(0, Math.floor((nowMs - ms) / 86_400_000));
    const thenEvidence = numOrNull(payload.evidenceCount) ?? numOrNull(payload.injections);
    const now = currentEvidenceNow(db, payload, kind, nowMs);
    const verdict: PendingHealthVerdict = now.status === 'ok'
      ? (now.count >= now.threshold ? 'holds' : 'insufficient')
      : 'unknown';
    const preverify = parseLatestPreverify(row.apply_result);
    const item: PendingHealthItem = {
      id, kind, target, createdAt, ageDays, thenEvidence, now, verdict,
      preverify: preverify ? { at: preverify.at, verdict: preverify.verdict } : null,
      text: '',
    };
    item.text = pendingHealthText(item);
    return item;
  });
  const summary: PendingHealthSummary = {
    total: items.length,
    stale14: items.filter((i) => i.ageDays !== null && i.ageDays >= 14).length,
    insufficient: items.filter((i) => i.verdict === 'insufficient').length,
    unknown: items.filter((i) => i.verdict === 'unknown').length,
    holds: items.filter((i) => i.verdict === 'holds').length,
  };
  return { readable: true, items, summary };
}
