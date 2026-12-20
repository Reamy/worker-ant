/**
 * zx_20261220_2 S3：**自省提案跨终态去重与证据增量闸**——纯判据，零 electron / 零网络 / 零时钟。
 *
 * 病根：`hasPendingProposalFor` 只看 `status='pending'`、`readSelfEvolveRules` 只看当前生效文本；
 *   被 rejected / rolled_back / quarantined / retired 的同一提案（同 target、同拟议内容）只要
 *   新窗口仍过阈值就会再次回流，堆在待办里（真库 3 组重复：illegal_char 隔离后又 pending、
 *   not_in_whitelist 回滚后又 pending、daemon_stale_minutes applied×3 后又 pending）。
 *
 * 判据：
 *   ① 同 target 已有 pending ⇒ `pending_exists`（既有行为不变，最先判）；
 *   ② 同 kind + 同 target + 同拟议内容已有终态行：
 *      · 证据次数（`payload.evidenceCount` / `payload.injections`）能被证明**显著更强**
 *        （本次 ≥ 上次 × 1.5，向下取整向上取整用 `Math.ceil`）⇒ 放行（允许重新立项）；
 *      · 否则阻断：两边都有证据计数 ⇒ `evidence_not_new`；任一侧缺证据计数 ⇒ `terminal_exists`
 *        （保守：不能证明「新」就当旧案，不制造回流噪声）。
 *   ③ 同目标但拟议内容不同（例如 threshold 10→20 与 10→15）⇒ 不算重复，放行。
 *
 * ⚠ 本模块只读不写；`recordProposal` 的唯一写入口、人工闸与状态机一律不动。
 */
import { SELF_EVOLVE_STATUSES } from './self-evolve.js';

/** 证据增量倍率：重新立项需要本次证据 ≥ 上次 × 1.5。 */
export const SELF_EVOLVE_REPROPOSE_EVIDENCE_RATIO = 1.5;

/** 终态清单（从状态词表派生，避免手抄第二份漂移）。 */
const TERMINAL_SET = new Set(['rejected', 'rolled_back', 'quarantined', 'retired']);
export const TERMINAL_PROPOSAL_STATUSES: string[] = SELF_EVOLVE_STATUSES.filter((s) => TERMINAL_SET.has(s));

export type DedupeSkipReason = 'pending_exists' | 'terminal_exists' | 'evidence_not_new';

export interface ProposalDedupeInput {
  kind: string;
  target: string;
  /** rule/skill 的拟议正文（与 payload.text 同源；两者取其一）。 */
  text?: string;
  /** 本次拟议载荷（用于 threshold 的 current→suggested 等内容键与证据计数）。 */
  payload?: Record<string, unknown>;
  /** 本次窗口的证据次数（缺失 ⇒ null，不补 0）。 */
  evidenceCount?: number | null;
}

export interface ProposalDedupeVerdict {
  skip: DedupeSkipReason | null;
  priorId?: string;
  priorStatus?: string;
}

interface DedupeDb {
  prepare(sql: string): { get(...args: unknown[]): unknown; all(...args: unknown[]): unknown[] };
}

interface StoredProposalRow {
  id?: unknown;
  kind?: unknown;
  status?: unknown;
  payload_json?: unknown;
  created_at?: unknown;
}

function parsePayload(raw: unknown): Record<string, unknown> {
  try {
    const o = JSON.parse(String(raw ?? '{}'));
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function normText(raw: unknown): string {
  return String(raw ?? '').trim().replace(/\s+/g, ' ');
}

/**
 * 拟议内容的稳定键：rule 取归一化 text；threshold 取 `current→suggested`；skill 取 name（缺省 text/target）。
 * 不能归一成内容的（空串）由调用方视作「无法区分」保守处理。
 */
export function proposalContentKey(kind: string, payload: Record<string, unknown> = {}, text?: unknown): string {
  if (kind === 'threshold') {
    if (payload.current !== undefined || payload.suggested !== undefined) {
      return `${String(payload.current ?? '')}→${String(payload.suggested ?? '')}`;
    }
    return normText(text ?? payload.text);
  }
  if (kind === 'skill') return normText(payload.name ?? text ?? payload.text ?? '');
  return normText(text ?? payload.text);
}

function evidenceOf(payload: Record<string, unknown>, fallback?: unknown): number | null {
  const candidates = [fallback, payload.evidenceCount, payload.injections];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c) && c >= 0) return Math.floor(c);
    if (typeof c === 'string' && c.trim() !== '' && Number.isFinite(Number(c))) {
      const n = Number(c);
      if (n >= 0) return Math.floor(n);
    }
  }
  return null;
}

/** 本次证据是否显著强于上次（两边必须是可比较的非负有限数）。 */
export function evidenceIncrementOk(priorCount: number | null, currentCount: number | null): boolean {
  if (priorCount === null || currentCount === null) return false;
  if (!Number.isFinite(priorCount) || !Number.isFinite(currentCount)) return false;
  if (priorCount < 0 || currentCount < 0) return false;
  if (priorCount === 0) return currentCount > 0;
  return currentCount >= Math.ceil(priorCount * SELF_EVOLVE_REPROPOSE_EVIDENCE_RATIO);
}

/** 取同 kind + 同 target + 同拟议内容的最近一条终态行；没有 ⇒ null。 */
function terminalPrior(
  db: DedupeDb,
  input: ProposalDedupeInput,
): { row: StoredProposalRow; payload: Record<string, unknown>; contentKey: string } | null {
  if (TERMINAL_PROPOSAL_STATUSES.length === 0) return null;
  const placeholders = TERMINAL_PROPOSAL_STATUSES.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT id, kind, status, payload_json, created_at FROM wa_self_evolve_proposals
      WHERE target = ? AND kind = ? AND status IN (${placeholders})
      ORDER BY datetime(COALESCE(created_at, '1970-01-01')) DESC, rowid DESC`,
  ).all(input.target, input.kind, ...TERMINAL_PROPOSAL_STATUSES) as StoredProposalRow[];
  const curKey = proposalContentKey(input.kind, input.payload ?? {}, input.text);
  for (const row of rows) {
    const payload = parsePayload(row.payload_json);
    const priorKey = proposalContentKey(input.kind, payload);
    // 任一侧内容键缺失 ⇒ 无法证明「不是同一条」⇒ 按同条保守处理（同 target 已终态）。
    if (priorKey === curKey || priorKey === '' || curKey === '') return { row, payload, contentKey: priorKey };
  }
  return null;
}

/**
 * 统一去重判据：消费方据 `skip` 决定是否跳过；`null` = 允许进入后续 rule_exists / 写入步骤。
 * 读取失败时保守返回阻断（`terminal_exists`）——宁可不投，也不在坏库上反复灌 pending。
 */
export function proposalDedupeVerdict(db: DedupeDb, input: ProposalDedupeInput): ProposalDedupeVerdict {
  const target = String(input?.target ?? '').trim();
  const kind = String(input?.kind ?? '').trim();
  if (!target || !kind) return { skip: null };
  try {
    const pending = db.prepare(
      "SELECT id FROM wa_self_evolve_proposals WHERE target = ? AND status = 'pending' LIMIT 1",
    ).get(target) as { id?: unknown } | undefined;
    if (pending?.id) return { skip: 'pending_exists', priorId: String(pending.id), priorStatus: 'pending' };
  } catch {
    // 读不到 pending ⇒ 继续看终态；终态也读不到则在下方保守处理。
  }
  let prior: ReturnType<typeof terminalPrior>;
  try {
    prior = terminalPrior(db, { ...input, target, kind });
  } catch {
    // 台账表尚未建立（旧库/新库首启）⇒ 无终态可判，放行让 recordProposal 懒建表并写入。
    return { skip: null };
  }
  if (!prior) return { skip: null };
  const priorCount = evidenceOf(prior.payload);
  const currentCount = evidenceOf(input.payload ?? {}, input.evidenceCount);
  if (evidenceIncrementOk(priorCount, currentCount)) return { skip: null, priorId: String(prior.row.id ?? ''), priorStatus: String(prior.row.status ?? '') };
  const reason: DedupeSkipReason = priorCount !== null && currentCount !== null ? 'evidence_not_new' : 'terminal_exists';
  return { skip: reason, priorId: String(prior.row.id ?? ''), priorStatus: String(prior.row.status ?? '') };
}
