/**
 * zx_20261222_2 S2「预验证」：自演进闭环最后一公里 —— **待决提案预验证**（pending 预跑既有 rr，不改状态）。
 *
 * 病根：`self-evolve.ts` 的 `decideProposal` 是**唯一生效口**（设计使然，不动）；
 *   `runVerifyCmds` 只在 decide 的 apply 路径跑。pending 期间无人跑验证 ⇒ 用户面对待决提案
 *   只凭 `self-evolve-pending-health.ts` 的 `holds / insufficient / unknown` 三态猜「现在还成不成立」，
 *   看不到「回归过不过」（方案 §S2 G4）。
 *
 * 做什么：
 *   · 选条：`status='pending'` ∧ pending-health 判 `holds` ∧ `verify_cmds` 非空 ∧ 无 7 天内预验证记录；
 *     **串行**最多 3 条 / 轮（与 `SELF_EVOLVE_PROPOSE_LIMIT=3` 同口径）；
 *   · 执行：每条调注入的 `runVerify`（生产 = 既有 `runVerifyCmds`，**不改 runner**）；
 *   · 落账：只**追加** `apply_result` 段 `[预验证 <ISO>] ok | failed:<cmd> | skipped:<reason>`；
 *     `status` 一动不动（人工闸不绕过、不新增状态枚举）；
 *   · 三态分写：runner 返回 `skipped(...)` ⇒ 写 `skipped`，**不写 `failed`**（不制造假失败）。
 *
 * 依赖纪律：本模块**不 import** `self-evolve-pending-health.ts`（后者要引本文件的
 *   `parseLatestPreverify` 来填 pending 的 `preverify` 字段）——健康度由调用方（作业）
 *   算好传入，保持单向依赖、无环。
 *
 * 零 electron / 零网络 / 零 LLM；固定 `nowMs` 可注入（rr 不依赖真实墙钟）。
 */
import type Database from 'better-sqlite3';
import { sanitizeVerifyCmds, type VerifyRunResult } from './self-evolve.js';
import { parseDbUtcMs } from './self-evolve-impact.js';

/** 预验证三态（`skipped` 是**结论**：没跑成，不等于失败）。 */
export type PreverifyVerdict = 'ok' | 'failed' | 'skipped';

/** 解析出来的一条预验证段。 */
export interface PreverifyRecord {
  /** 段里写的 ISO 时刻（写什么读什么）。 */
  at: string;
  verdict: PreverifyVerdict;
  /** ok 为空串；failed = 失败的 rr 命令；skipped = 因由（no_repo / no_tsx）。 */
  detail: string;
}

/** 每轮最多预验证几条（与 `SELF_EVOLVE_PROPOSE_LIMIT=3` 同口径）。 */
export const PREVERIFY_MAX_PER_ROUND = 3;
/** 同一条提案的预验证冷却（天）：7 天内不重跑。 */
export const PREVERIFY_COOLDOWN_DAYS = 7;

const DAY_MS = 86_400_000;

/**
 * 预验证段的正则原文（唯一口径：格式化与解析共用）。
 *
 * 段形态：`[预验证 <ISO>] ok` / `[预验证 <ISO>] failed:<cmd>` / `[预验证 <ISO>] skipped:<reason>`。
 * detail 只收 `[A-Za-z0-9_./-]`（命令与因由都是这几种字符），避免把 ` · ` 分隔符吃进 detail。
 */
const PREVERIFY_SEGMENT_SOURCE = '\\[预验证\\s+([^\\]]+)\\]\\s+(ok|failed|skipped)(?::([A-Za-z0-9_./-]+))?';

/** detail 归一：空白与非法字符折成 `_`，有界（≤80 字符）。 */
function normalizeDetail(detail: unknown): string {
  return String(detail ?? '').trim().replace(/[^A-Za-z0-9_./-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);
}

/**
 * 把一次预验证结果格式化为 `apply_result` 段。
 *
 * `ok` 不带 detail（通过就是通过）；`failed` / `skipped` 带 `:<detail>`（写清哪条脚本 / 什么因由）。
 */
export function formatPreverifySegment(atIso: string, verdict: PreverifyVerdict, detail = ''): string {
  const base = `[预验证 ${atIso}] ${verdict}`;
  const d = normalizeDetail(detail);
  return verdict === 'ok' || !d ? base : `${base}:${d}`;
}

/**
 * 解析 `apply_result` 里**最新**一条预验证段（无则 `null`）。
 *
 * 「最新」= 文本里最后一次出现；只读不改，坏文本不抛。
 */
export function parseLatestPreverify(applyResult: unknown): PreverifyRecord | null {
  const text = String(applyResult ?? '');
  if (!text.includes('[预验证')) return null;
  const re = new RegExp(PREVERIFY_SEGMENT_SOURCE, 'g');
  let last: PreverifyRecord | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    last = { at: String(m[1] ?? '').trim(), verdict: m[2] as PreverifyVerdict, detail: String(m[3] ?? '') };
  }
  return last;
}

/**
 * runner 结果 → 预验证三态（**skipped 优先于 ok**）。
 *
 * `runVerifyCmds` 在无 repo / 无 tsx 时返回 `{ ok: true, skipped: 'no_repo' }`——
 * 那是「没跑成」而不是「跑过且过」，必须落 `skipped`；只有 `ok && !skipped` 才算 `ok`。
 */
export function preverifyVerdictOf(r: VerifyRunResult | null | undefined): { verdict: PreverifyVerdict; detail: string } {
  if (r && r.skipped) return { verdict: 'skipped', detail: String(r.skipped) };
  if (r && r.ok) return { verdict: 'ok', detail: '' };
  const cmd = normalizeDetail(r?.failedCmd);
  return { verdict: 'failed', detail: cmd || 'unknown' };
}

/** 读 `apply_result` 既有内容 + 新段 → 要追加的后缀（既有前缀**逐字节保留**）。 */
export function appendSegmentSuffix(existing: string | null | undefined, segment: string): string {
  const prev = String(existing ?? '');
  return prev.length > 0 ? ` · ${segment}` : segment;
}

/** 预验证选条所需的最小行形状（`wa_self_evolve_proposals` 的一行）。 */
export interface PreverifyRow {
  id: string;
  kind: string;
  target: string;
  status: string;
  payload_json: string | null;
  apply_result: string | null;
  created_at: string | null;
}

export interface PreverifyCandidate {
  id: string;
  kind: string;
  target: string;
  verifyCmds: string[];
  applyResult: string;
}

/** 从载荷里取合法 `verify_cmds`（复用 `sanitizeVerifyCmds` 一处真源，不另抄正则）。 */
export function parseVerifyCmds(payloadJson: unknown): string[] {
  try {
    const o = JSON.parse(String(payloadJson ?? '{}')) as { verify_cmds?: unknown };
    return sanitizeVerifyCmds(o.verify_cmds);
  } catch {
    return [];
  }
}

export type EligibilityResult =
  | { ok: true; verifyCmds: string[] }
  | { ok: false; reason: 'not_pending' | 'health_not_holds' | 'no_verify_cmds' | 'preverified_within_cooldown' };

/**
 * 单条提案能不能进本轮预验证（纯函数，reason 如实说出为什么不能）。
 *
 * 四条：pending / health=holds / 有合法 verify_cmds / 无 7 天内预验证记录。
 */
export function preverifyEligibility(row: PreverifyRow, healthVerdict: string | undefined, nowMs: number): EligibilityResult {
  if (String(row.status ?? '') !== 'pending') return { ok: false, reason: 'not_pending' };
  if (String(healthVerdict ?? '') !== 'holds') return { ok: false, reason: 'health_not_holds' };
  const verifyCmds = parseVerifyCmds(row.payload_json);
  if (verifyCmds.length === 0) return { ok: false, reason: 'no_verify_cmds' };
  const latest = parseLatestPreverify(row.apply_result);
  if (latest) {
    const at = parseDbUtcMs(latest.at);
    if (at !== null && nowMs - at < PREVERIFY_COOLDOWN_DAYS * DAY_MS) {
      return { ok: false, reason: 'preverified_within_cooldown' };
    }
  }
  return { ok: true, verifyCmds };
}

/**
 * 选条（纯函数）：pending ∧ holds ∧ 有命令 ∧ 无 7 天内预验证记录，按 created_at 升序取前 N（≤3）。
 */
export function selectPreverifyCandidates(
  rows: readonly PreverifyRow[],
  verdictOf: (id: string) => string | undefined,
  nowMs: number,
  limit: number = PREVERIFY_MAX_PER_ROUND,
): PreverifyCandidate[] {
  const rawLimit = Math.floor(Number(limit));
  const cap = Math.max(1, Math.min(PREVERIFY_MAX_PER_ROUND, Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : PREVERIFY_MAX_PER_ROUND));
  const sorted = [...rows].sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
  const out: PreverifyCandidate[] = [];
  for (const row of sorted) {
    const id = String(row.id ?? '');
    const e = preverifyEligibility(row, verdictOf(id), nowMs);
    if (!e.ok) continue;
    out.push({
      id,
      kind: String(row.kind ?? ''),
      target: String(row.target ?? ''),
      verifyCmds: e.verifyCmds,
      applyResult: String(row.apply_result ?? ''),
    });
    if (out.length >= cap) break;
  }
  return out;
}

/** 本模块需的最小 DB 形状（只 prepare；不持写句柄以外的任何东西）。 */
type PreverifyDb = Pick<Database.Database, 'prepare'>;

export interface PreverifyRoundDeps {
  /** 受控回归注入的「现在」（缺省 Date.now）。 */
  nowMs?: number;
  /** `buildPendingHealth` 的产出（只用到 items[].id / verdict）；空 ⇒ 一条都不选。 */
  health: { items: ReadonlyArray<{ id: string; verdict: string }> };
  /** 注入的执行器（生产 = `runVerifyCmds`；rr = 假 runner，不真跑子进程）。 */
  runVerify: (cmds: readonly string[]) => Promise<VerifyRunResult>;
  /** 每轮上限（≤3；缺省 3）。 */
  limit?: number;
}

export interface PreverifyOutcome {
  id: string;
  verdict: PreverifyVerdict;
  detail: string;
  /** 本次追加的那一段原文。 */
  segment: string;
}

export interface PreverifyRoundResult {
  scanned: number;
  selected: string[];
  results: PreverifyOutcome[];
}

/**
 * 跑一轮预验证（**串行**：`for..of` + `await`，一条跑完再下一条）。
 *
 * 只 `UPDATE ... apply_result = COALESCE(apply_result,'') || ? WHERE id = ? AND status = 'pending'`：
 *   · 既有 `apply_result` 前缀逐字节保留（追加，不覆盖）；
 *   · `WHERE ... status = 'pending'` 保证状态一个字节都不动（也防并发下改到非 pending 行）。
 */
export async function runPreverifyRound(db: PreverifyDb, deps: PreverifyRoundDeps): Promise<PreverifyRoundResult> {
  const nowMs = Number.isFinite(Number(deps.nowMs)) ? Number(deps.nowMs) : Date.now();
  const atIso = new Date(nowMs).toISOString();
  const verdictMap = new Map<string, string>();
  for (const it of deps.health?.items ?? []) verdictMap.set(String(it.id), String(it.verdict));

  let rows: PreverifyRow[];
  try {
    rows = db.prepare(
      "SELECT id, kind, target, status, payload_json, apply_result, created_at FROM wa_self_evolve_proposals " +
      "WHERE status = 'pending' ORDER BY created_at ASC, rowid ASC LIMIT 200",
    ).all() as PreverifyRow[];
  } catch {
    return { scanned: 0, selected: [], results: [] };
  }

  const candidates = selectPreverifyCandidates(rows, (id) => verdictMap.get(id), nowMs, deps.limit);
  const results: PreverifyOutcome[] = [];
  // zx_20261222_3 B4（M-17）：同轮按 `verify_cmds` 内容去重——多条提案绑定同一命令时只真跑一次，
  //   结果按提案分别追加（真库 7 条 pending 同绑一条 rr 脚本，旧实现一轮重复跑 3 次）。
  const verifyCache = new Map<string, VerifyRunResult>();
  for (const c of candidates) {
    // 串行执行：一条 await 完再下一条（方案 §S2 风险表「串行 3 条 / 轮」）。
    const cacheKey = c.verifyCmds.join('\u0000');
    let r: VerifyRunResult;
    if (verifyCache.has(cacheKey)) {
      r = verifyCache.get(cacheKey)!;
    } else {
      try {
        r = await deps.runVerify(c.verifyCmds);
      } catch (err) {
        r = { ok: false, failedCmd: 'runner_error', tail: (err as Error).message };
      }
      verifyCache.set(cacheKey, r);
    }
    const { verdict, detail } = preverifyVerdictOf(r);
    const segment = formatPreverifySegment(atIso, verdict, detail);
    const suffix = appendSegmentSuffix(c.applyResult, segment);
    try {
      db.prepare(
        "UPDATE wa_self_evolve_proposals SET apply_result = COALESCE(apply_result,'') || ? WHERE id = ? AND status = 'pending'",
      ).run(suffix, c.id);
    } catch { /* 留痕失败不中断后续条；本段仍如实回传 results */ }
    results.push({ id: c.id, verdict, detail, segment });
  }
  return { scanned: rows.length, selected: candidates.map((c) => c.id), results };
}
