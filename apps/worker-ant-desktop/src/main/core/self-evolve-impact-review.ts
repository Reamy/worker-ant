/**
 * zx_20261222_2 S2「复盘」：自演进闭环最后一公里 —— **生效后到期复盘排程**。
 *
 * 病根：`self-evolve-impact.ts` 是**只读读模型**，无人按时调用 ⇒ applied 之后
 *   「同类拒绝频率有没有降」没人按期看；rolled_back 都是人工发现的（方案 §S2 G5）。
 *
 * 做什么：对 `status='applied'` ∧ 生效（`decided_at`）满 7 天 ∧ `apply_result` 无 `[复盘 …]` 段
 *   的提案，调既有的 `proposalImpact()`（**复用、不改**），结果**追加** `apply_result` 段
 *   `[复盘 <ISO>] …`；判负向（同类拒绝频率**未降或回升**：`worse` / `flat`）⇒
 *   emit `self_evolve.impact_demote_candidate`（**只陈述事实**；降权/隔离仍走既有
 *   `quarantineProposal`，由人确认——与 `feedback_retire_candidate` 同一分层）。
 *
 * 纪律：
 *   · 为什么不把写库放 `self-evolve-impact.ts`：那个文件被 rr 钉住「写库关键字计数为 0」（只读模块），
 *     故本文件独立成模块，只 import 它的 `proposalImpact` / `parseDbUtcMs`；
 *   · 「生效时刻」取 `decided_at`：表里**没有** `applied_at` 列；approve 即 applied 的路径
 *     由 `decideProposal` 写 `decided_at = datetime('now')`，它就是生效时刻的既有真源；
 *   · 固定 `nowMs` 可注入（rr 不依赖真实墙钟）；段里的 `<ISO>` 就用注入的 `nowMs`；
 *   · `proposalImpact` 返回 `null`（非三类 / 未生效）⇒ **不写段、不 emit**（没有尺子就不编结论）。
 *
 * 零 electron / 零网络 / 零 LLM。
 */
import type Database from 'better-sqlite3';
import {
  proposalImpact,
  parseDbUtcMs,
  type ImpactProposalRow,
  type ImpactReport,
} from './self-evolve-impact.js';

/** 生效满几天才到期复盘。 */
export const IMPACT_REVIEW_AFTER_DAYS = 7;
/** 每轮最多复盘几条（有界，防单轮扫爆；缺省 20）。 */
export const IMPACT_REVIEW_MAX_PER_ROUND = 20;

const DAY_MS = 86_400_000;

/** 复盘域事件类型（与 `event-bus.ts` 的 EventType 同名——加 union 不加映射 ⇒ 不落库，两边都要加）。 */
export type ImpactReviewEventType = 'self_evolve.impact_demote_candidate';

type ImpactReviewEmitter = (type: ImpactReviewEventType, data: Record<string, unknown>) => unknown;

let _reviewEmitter: ImpactReviewEmitter | null = null;

/**
 * 注入复盘域事件发射器（生产＝`index.ts` 传 `eventBus.emit`；rr 夹具注入 spy）。
 *
 * 未注入时：复盘段照写，事件一行不落——调用方检查结果里的 `emitterMissing` 如实上告（不假装留过痕）。
 */
export function setImpactReviewEmitter(fn: ImpactReviewEmitter | null): void {
  _reviewEmitter = fn;
}

/** 复盘选条所需的最小行形状（`wa_self_evolve_proposals` 的一行）。 */
export interface ImpactReviewRow {
  id: string;
  kind: string;
  target: string;
  status: string;
  decided_at: string | null;
  payload_json: string | null;
  apply_result: string | null;
}

/** `apply_result` 里是否已有复盘段（`[复盘 <ISO>] …`）。 */
export function hasImpactReview(applyResult: unknown): boolean {
  return /\[复盘\s+[^\]]+\]/.test(String(applyResult ?? ''));
}

/**
 * 是否「到期且未复盘」：已生效（applied 或 unverified）∧ decided_at 可解析且 +7 天 ≤ now ∧ 无复盘段。
 *
 * zx_20261222_3 B4（M-16）：`unverified` 与 `applied` 同属「已生效」一侧（`proposalImpact` 同尺，见
 *   `self-evolve-impact.ts:466`）——无 `verify_cmds` 的提案 apply 后落 `unverified`，同样要到期复盘。
 * 时间不可解析 ⇒ 不选（不编「已满 7 天」）。
 */
export function dueForImpactReview(row: ImpactReviewRow, nowMs: number): boolean {
  const st = String(row.status ?? '');
  if (st !== 'applied' && st !== 'unverified') return false;
  const decidedMs = parseDbUtcMs(row.decided_at);
  if (decidedMs === null) return false;
  if (nowMs < decidedMs + IMPACT_REVIEW_AFTER_DAYS * DAY_MS) return false;
  if (hasImpactReview(row.apply_result)) return false;
  return true;
}

/** 选条（纯函数）：到期且未复盘者，按 decided_at 升序取前 N。 */
export function selectImpactReviewCandidates(
  rows: readonly ImpactReviewRow[],
  nowMs: number,
  limit: number = IMPACT_REVIEW_MAX_PER_ROUND,
): ImpactReviewRow[] {
  const rawLimit = Math.floor(Number(limit));
  const cap = Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : IMPACT_REVIEW_MAX_PER_ROUND);
  return [...rows]
    .filter((r) => dueForImpactReview(r, nowMs))
    .sort((a, b) => (parseDbUtcMs(a.decided_at) ?? 0) - (parseDbUtcMs(b.decided_at) ?? 0))
    .slice(0, cap);
}

/**
 * 复盘「负向」判据：同类拒绝频率**未降或回升** ⇒ `worse` / `flat`。
 *
 * `better` 不是负向；`insufficient` 是「没算出来」（不知道），也不冒充负向。
 */
export function isNegativeImpactVerdict(verdict: unknown): boolean {
  return verdict === 'worse' || verdict === 'flat';
}

function fmtRate(v: number | null | undefined): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(2) : '未知';
}

function fmtCount(v: number | null | undefined): string {
  return typeof v === 'number' && Number.isFinite(v) ? String(v) : '未知';
}

/**
 * 把一份 `ImpactReport` 格式化为 `apply_result` 复盘段。
 *
 * 形态：`[复盘 <ISO>] <verdict>：<signalKey> <metricLabel> 前 x 次/天 → 后 y 次/天（前 n 后 m，观察 d 天）`
 *   · `null` 读数显示「未知」——**不补 0**（读不到 ≠ 0 次）；
 *   · `insufficient` 附 `（<reason>）`，把「为什么不足」一并留痕。
 */
export function formatImpactReviewSegment(report: ImpactReport, atIso: string): string {
  const key = String(report.signalKey || report.target || 'n/a');
  const metric = String(report.metricLabel || report.metric || '');
  const days = Number.isFinite(report.daysSince) ? report.daysSince.toFixed(1) : '未知';
  const reason = report.reason ? `（${report.reason}）` : '';
  return `[复盘 ${atIso}] ${report.verdict}${reason}：${key} ${metric} 前 ${fmtRate(report.beforePerDay)} 次/天 → 后 ${fmtRate(report.afterPerDay)} 次/天（前 ${fmtCount(report.before)} 后 ${fmtCount(report.after)}，观察 ${days} 天）`;
}

/** 本模块需的最小 DB 形状（只 prepare）。 */
type ReviewDb = Pick<Database.Database, 'prepare'>;

export interface ImpactReviewDeps {
  /** 受控回归注入的「现在」（缺省 Date.now）。 */
  nowMs?: number;
  /** 事件发射器覆盖（缺省模块级 `_reviewEmitter`）。 */
  emit?: ImpactReviewEmitter | null;
  /** 每轮上限（缺省 20）。 */
  limit?: number;
}

export interface ImpactReviewedItem {
  id: string;
  kind: string;
  verdict: string;
  negative: boolean;
  emitted: boolean;
  /** 本次追加的那一段原文。 */
  segment: string;
}

export interface ImpactReviewRoundResult {
  scanned: number;
  reviewed: ImpactReviewedItem[];
  skipped: Array<{ id: string; reason: string }>;
  /** 负向但发射器未注入 / 发射失败 ⇒ 如实上告（不假装留过痕）。 */
  emitterMissing: boolean;
}

/**
 * 跑一轮到期复盘（含写 `apply_result` 段与负向发事件）。
 *
 * 写库只一句：`UPDATE ... SET apply_result = COALESCE(apply_result,'') || ? WHERE id = ? AND status IN ('applied','unverified')`
 *   —— 既有 `apply_result` 前缀逐字节保留；`status` 一动不动（只陈述事实，不自动降权/退役）。
 */
export function runImpactReviewRound(db: ReviewDb, deps: ImpactReviewDeps = {}): ImpactReviewRoundResult {
  const nowMs = Number.isFinite(Number(deps.nowMs)) ? Number(deps.nowMs) : Date.now();
  const atIso = new Date(nowMs).toISOString();
  const emit = deps.emit ?? _reviewEmitter;

  let rows: ImpactReviewRow[];
  try {
    rows = db.prepare(
      'SELECT id, kind, target, status, decided_at, payload_json, apply_result FROM wa_self_evolve_proposals ' +
      "WHERE status IN ('applied','unverified') ORDER BY decided_at ASC, rowid ASC LIMIT 200",
    ).all() as ImpactReviewRow[];
  } catch {
    return { scanned: 0, reviewed: [], skipped: [], emitterMissing: !emit };
  }

  const candidates = selectImpactReviewCandidates(rows, nowMs, deps.limit);
  const reviewed: ImpactReviewedItem[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  let emitterMissing = false;

  for (const row of candidates) {
    let report: ImpactReport | null = null;
    try {
      report = proposalImpact(
        db as unknown as Database.Database,
        {
          kind: row.kind,
          status: row.status,
          target: row.target,
          decided_at: row.decided_at,
          payload_json: row.payload_json,
        } as ImpactProposalRow,
        { now: nowMs },
      );
    } catch {
      report = null;
    }
    if (!report) {
      // 没有尺子可量（非三类 / 载荷读不出）⇒ 不写段、不 emit（不编结论）。
      skipped.push({ id: String(row.id ?? ''), reason: 'no_impact_report' });
      continue;
    }
    const segment = formatImpactReviewSegment(report, atIso);
    const prev = String(row.apply_result ?? '');
    const suffix = prev.length > 0 ? ` · ${segment}` : segment;
    try {
      db.prepare(
        "UPDATE wa_self_evolve_proposals SET apply_result = COALESCE(apply_result,'') || ? WHERE id = ? AND status IN ('applied','unverified')",
      ).run(suffix, row.id);
    } catch {
      skipped.push({ id: String(row.id ?? ''), reason: 'write_failed' });
      continue;
    }
    const negative = isNegativeImpactVerdict(report.verdict);
    let emitted = false;
    if (negative) {
      if (!emit) {
        emitterMissing = true;
      } else {
        try {
          emit('self_evolve.impact_demote_candidate', {
            proposalId: String(row.id ?? ''),
            kind: String(row.kind ?? ''),
            target: String(row.target ?? ''),
            verdict: report.verdict,
            signalKey: report.signalKey,
            metricLabel: report.metricLabel,
            before: report.before,
            after: report.after,
            beforePerDay: report.beforePerDay,
            afterPerDay: report.afterPerDay,
            daysSince: report.daysSince,
            at: atIso,
          });
          emitted = true;
        } catch {
          emitterMissing = true;
        }
      }
    }
    reviewed.push({ id: String(row.id ?? ''), kind: String(row.kind ?? ''), verdict: report.verdict, negative, emitted, segment });
  }

  return { scanned: rows.length, reviewed, skipped, emitterMissing };
}
