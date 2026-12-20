/**
 * zx_20261204_4 S6「进」：自省周报的**只读读模型**。
 *
 * 回答「这一周系统学到了什么、哪些变好了、哪些被隔离了」。零 LLM、零写库、不新表。
 *
 * 纪律：
 *   ① 每格独立 try/catch：一段读不到就写 `error`，**不回落成 0**（读不到 ≠ 没有）；
 *   ② 环比只在**能从既有表按周派生**的格上做（拒绝次数、质量中位、自愈成功率）；
 *      需要历史快照的格（记分卡五格）只给当前值，不编"上周"；
 *   ③ 时间一律按 DB 的 UTC 文本窗口算，窗口边界由注入的 `now` 决定（rr 不依赖真实墙钟）。
 */
import type Database from 'better-sqlite3';
import { impactSummary, type ImpactSummary } from './self-evolve-impact.js';
import { buildPendingHealth, type PendingHealthResult } from './self-evolve-pending-health.js';

export const DIGEST_DEFAULT_WINDOW_DAYS = 7;

export type Cell<T> = { ok: true; value: T } | { ok: false; error: string };

function utcText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function safe<T>(fn: () => T): Cell<T> {
  try { return { ok: true, value: fn() }; } catch (e) { return { ok: false, error: (e as Error).message || String(e) }; }
}

export interface ProposalCounts {
  created: number;
  byKind: Record<string, number>;
  applied: number;
  /** S4：已生效但未绑校验命令（`unverified`）——单列，不混进 `applied`（否则"生效"就成了免检章）。 */
  unverified: number;
  rejected: number;
  rolledBack: number;
  quarantined: number;
  /**
   * zx_20261208_4 S4：本周**退役**（`retired`）几条——单列，不混进 `rolledBack`。
   * 两者是不同终态路径：回滚是"这次改动被否"，退役是"这条提案被判死"。
   */
  retired: number;
  pending: number;
}

export interface QuarantineItem {
  id: string;
  kind: string;
  target: string;
  note: string;
  reason: string;
  at: string;
}

export interface WeekPair {
  thisWeek: number | null;
  lastWeek: number | null;
}

export interface HealingPair {
  thisWeek: { success: number; total: number };
  lastWeek: { success: number; total: number };
}

export interface SelfEvolveDigest {
  windowDays: number;
  generatedAt: string;
  proposals: Cell<ProposalCounts>;
  quarantined: Cell<QuarantineItem[]>;
  impact: Cell<ImpactSummary>;
  denials: Cell<WeekPair>;
  qualityMedian: Cell<WeekPair>;
  healing: Cell<HealingPair>;
  /** zx_20261220_2 S4：待决提案的证据时效复核（holds / insufficient / unknown + stale14）；读不到独立报错。 */
  pendingHealth: Cell<PendingHealthResult>;
  /** 记分卡需要历史快照才能环比；本机不存 ⇒ 只给当前值，界面不得编"上周"。 */
  note: string;
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function buildSelfEvolveDigest(
  db: Database.Database,
  opts: { now?: number; windowDays?: number } = {},
): SelfEvolveDigest {
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || DIGEST_DEFAULT_WINDOW_DAYS));
  const weekMs = windowDays * 24 * 60 * 60 * 1000;
  const since = utcText(now - weekMs);
  const prevSince = utcText(now - 2 * weekMs);
  const prevTo = since;

  const proposals = safe<ProposalCounts>(() => {
    const created = db.prepare('SELECT kind, COUNT(*) AS c FROM wa_self_evolve_proposals WHERE created_at >= ? GROUP BY kind').all(since) as Array<{ kind?: unknown; c?: number }>;
    const byKind: Record<string, number> = {};
    let total = 0;
    for (const r of created) {
      const k = String(r.kind ?? 'unknown');
      const n = Number(r.c) || 0;
      byKind[k] = n;
      total += n;
    }
    const one = (status: string): number => {
      const row = db.prepare('SELECT COUNT(*) AS c FROM wa_self_evolve_proposals WHERE status = ? AND decided_at >= ?').get(status, since) as { c?: number } | undefined;
      return Number(row?.c) || 0;
    };
    const q = db.prepare("SELECT COUNT(*) AS c FROM wa_self_evolve_proposals WHERE status = 'quarantined' AND quarantine_at >= ?").get(since) as { c?: number } | undefined;
    // zx_20261208_4 S4：退役按 `retire_at` 落窗（退役不改 `decided_at`——那是"生效时刻"，两件事）。
    const rt = db.prepare("SELECT COUNT(*) AS c FROM wa_self_evolve_proposals WHERE status = 'retired' AND retire_at >= ?").get(since) as { c?: number } | undefined;
    const pending = db.prepare("SELECT COUNT(*) AS c FROM wa_self_evolve_proposals WHERE status = 'pending'").get() as { c?: number } | undefined;
    return {
      created: total,
      byKind,
      applied: one('applied'),
      unverified: one('unverified'),
      rejected: one('rejected'),
      rolledBack: one('rolled_back'),
      quarantined: Number(q?.c) || 0,
      retired: Number(rt?.c) || 0,
      pending: Number(pending?.c) || 0,
    };
  });

  const quarantined = safe<QuarantineItem[]>(() => {
    const rows = db.prepare(
      "SELECT id, kind, target, note, quarantine_reason, quarantine_at FROM wa_self_evolve_proposals WHERE status = 'quarantined' ORDER BY COALESCE(quarantine_at, created_at) DESC LIMIT 20",
    ).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id ?? ''),
      kind: String(r.kind ?? ''),
      target: String(r.target ?? ''),
      note: String(r.note ?? ''),
      reason: String(r.quarantine_reason ?? ''),
      at: String(r.quarantine_at ?? ''),
    }));
  });

  const impact = safe(() => impactSummary(db));
  const pendingHealth = safe(() => buildPendingHealth(db, { nowMs: now }));

  const denials = safe<WeekPair>(() => {
    const count = (from: string, to: string): number => {
      const row = db.prepare(
        "SELECT COUNT(*) AS c FROM wa_task_runtime_evidence WHERE deny_reason LIKE 'deny_kind=%' AND created_at >= ? AND created_at < ?",
      ).get(from, to) as { c?: number } | undefined;
      return Number(row?.c) || 0;
    };
    return { thisWeek: count(since, utcText(now)), lastWeek: count(prevSince, prevTo) };
  });

  const qualityMedian = safe<WeekPair>(() => {
    const med = (from: string, to: string): number | null => {
      const rows = db.prepare(
        'SELECT quality_score AS q FROM wa_tasks WHERE quality_score IS NOT NULL AND updated_at >= ? AND updated_at < ? LIMIT 5000',
      ).all(from, to) as Array<{ q?: number }>;
      const xs = rows.map((r) => Number(r.q)).filter((n) => Number.isFinite(n));
      return median(xs);
    };
    return { thisWeek: med(since, utcText(now)), lastWeek: med(prevSince, prevTo) };
  });

  const healing = safe<HealingPair>(() => {
    const pair = (from: string, to: string): { success: number; total: number } => {
      const row = db.prepare(
        'SELECT COUNT(*) AS total, COALESCE(SUM(success), 0) AS ok FROM wa_self_healing_logs WHERE created_at >= ? AND created_at < ?',
      ).get(from, to) as { total?: number; ok?: number } | undefined;
      return { success: Number(row?.ok) || 0, total: Number(row?.total) || 0 };
    };
    return { thisWeek: pair(since, utcText(now)), lastWeek: pair(prevSince, prevTo) };
  });

  return {
    windowDays,
    generatedAt: new Date(now).toISOString(),
    proposals,
    quarantined,
    impact,
    denials,
    qualityMedian,
    healing,
    pendingHealth,
    note: '记分卡五格只有当前值（本机不存历史快照）；拒绝次数、质量中位、自愈成功率按周从既有表派生。',
  };
}
