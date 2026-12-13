/**
 * zx_20261204_4 S5「进」：自动隔离的**判据与作业体**。
 *
 * 只回答一件事：哪些 `applied` 提案在影响复盘里被判「恶化」，应当**暂时停效**？
 *
 * 三条纪律：
 *   ① 只停效、不终结：走 `quarantineProposal`（可人工 `release` 解除），**绝不**自动 `rolled_back`；
 *   ② 证据不足不动手：`proposalImpact` 的 `insufficient/too_early/no_signal_source` 一律不隔离；
 *   ③ 防抖：同一提案 30 天内只自动隔离一次（解除后再次恶化必须由人决定）。
 *
 * 零 electron / 零网络 / 零 LLM：rr 拿内存库可直跑真实现。
 */
import type Database from 'better-sqlite3';
import { proposalImpact, type ImpactReport } from './self-evolve-impact.js';
import { quarantineProposal, type DecideResult } from './self-evolve.js';

/** 自动隔离的冷却期：同一提案 30 天内不重复自动停效（解除后再坏由人决定）。 */
export const QUARANTINE_COOLDOWN_DAYS = 30;

export interface QuarantineCandidate {
  id: string;
  kind: string;
  target: string;
  note: string;
  report: ImpactReport;
}

export interface QuarantineScan {
  scanned: number;
  candidates: QuarantineCandidate[];
  skipped: Array<{ id: string; reason: string }>;
}

export interface QuarantineRun extends QuarantineScan {
  applied: Array<{ id: string; status: string; detail?: string }>;
  failed: Array<{ id: string; reason: string }>;
  /** false = 只扫不写（预演）。 */
  wrote: boolean;
}

interface ProposalRow {
  id: string;
  kind: string;
  target: string;
  status: string;
  note: string | null;
  decided_at: string | null;
  payload_json: string | null;
  quarantine_at: string | null;
}

/** SQL `datetime('now')` 文本 → 毫秒；认不出 ⇒ null（不猜）。 */
function parseDbTime(v: unknown): number | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const ms = Date.parse(s.includes('T') ? s : s.replace(' ', 'T') + 'Z');
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 找出应当自动隔离的提案（只读）。`now` 可注入，便于 rr 不依赖真实墙钟。
 */
export function scanQuarantineCandidates(
  db: Database.Database,
  opts: { now?: number; cooldownDays?: number } = {},
): QuarantineScan {
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const cooldownMs = Math.max(0, Number(opts.cooldownDays ?? QUARANTINE_COOLDOWN_DAYS)) * 24 * 60 * 60 * 1000;
  let rows: ProposalRow[] = [];
  try {
    rows = db.prepare(
      // zx_20261208_1 S4：`unverified`（生效但未绑校验命令）也已改动世界 ⇒ 同样须能被自动停效。
      "SELECT id, kind, target, status, note, decided_at, payload_json, quarantine_at FROM wa_self_evolve_proposals WHERE status IN ('applied','unverified')",
    ).all() as ProposalRow[];
  } catch (err) {
    return { scanned: 0, candidates: [], skipped: [{ id: '', reason: `read_failed: ${(err as Error).message}` }] };
  }

  const candidates: QuarantineCandidate[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  for (const row of rows) {
    const last = parseDbTime(row.quarantine_at);
    if (last != null && now - last < cooldownMs) {
      skipped.push({ id: row.id, reason: 'cooldown' });
      continue;
    }
    let report: ImpactReport | null = null;
    try {
      report = proposalImpact(db, row);
    } catch {
      report = null;
    }
    if (!report) { skipped.push({ id: row.id, reason: 'no_report' }); continue; }
    if (report.verdict !== 'worse') { skipped.push({ id: row.id, reason: `verdict_${report.verdict}` }); continue; }
    candidates.push({ id: row.id, kind: row.kind, target: row.target, note: String(row.note ?? ''), report });
  }
  return { scanned: rows.length, candidates, skipped };
}

/**
 * 跑一轮自动隔离。`apply=false` 只预演（不写库）。
 *
 * 隔离理由只陈述事实：「同类信号从批准前 X 次/天升到 Y 次/天」，不写因果。
 */
export function runAutoQuarantine(
  db: Database.Database,
  opts: { now?: number; apply?: boolean; by?: string } = {},
): QuarantineRun {
  const scan = scanQuarantineCandidates(db, opts);
  const apply = opts.apply !== false;
  const applied: QuarantineRun['applied'] = [];
  const failed: QuarantineRun['failed'] = [];
  if (!apply) return { ...scan, applied, failed, wrote: false };

  for (const c of scan.candidates) {
    const r = c.report;
    const reason = `影响复盘判为恶化：同类信号批准前 ${fmt(r.beforePerDay)}/天 → 批准后 ${fmt(r.afterPerDay)}/天（${r.daysSince.toFixed(1)} 天样本）`;
    let res: DecideResult;
    try {
      res = quarantineProposal(db, { id: c.id, by: opts.by ?? 'system:auto', reason });
    } catch (err) {
      failed.push({ id: c.id, reason: `quarantine_failed: ${(err as Error).message}` });
      continue;
    }
    if (res.ok) applied.push({ id: c.id, status: String(res.status ?? 'quarantined'), detail: res.detail });
    else failed.push({ id: c.id, reason: res.detail || res.reason || 'unknown' });
  }
  return { ...scan, applied, failed, wrote: true };
}

function fmt(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '未采集';
  return v.toFixed(2);
}
