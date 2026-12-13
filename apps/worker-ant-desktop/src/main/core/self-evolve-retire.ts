/**
 * zx_20261208_4 S4「退役终态」：自进化提案的**第三条终态路径**（方案 `plans/improve/zx_20261208_4.md` §5 S4）。
 *
 * 只回答一件事：哪些**已被自动隔离**的提案，应当被**正式退役**（不再进入候选池）？
 *
 * 为什么需要它（方案 §1.5 断点四）：
 *   此前一条规则被反复证明"没用 / 变差"，只有两种收尾——自动停效（`quarantined`，可被 `release` 放回来）
 *   或回滚（`rolled_back`，一次动作的否定）。**缺"正式退役"**：账上永远留着一条"随时可能被放回生效"
 *   的条目，候选池（`pending` / 自动隔离扫描）也没有任何一处记得"这条已经判死了"。
 *
 * 三条纪律（**逐条沿用 `self-evolve-quarantine.ts`**，不在此另立一套松口径）：
 *   ① **只停效不终结**：隔离已把效果停掉了；本模块**再不改世界**——不写设置、不删技能、不删提案行。
 *      退役只是**账上终态**（`status='retired'`），台账行与证据全部保留（可复查、可恢复）。
 *   ② **证据不足不动手**：任一观察窗 `proposalImpact` 判 `insufficient` ⇒ 直接**不判退役**并如实回因
 *      （`insufficient_evidence`）——与 quarantine 的"`insufficient` 一律不隔离"同一把尺。
 *   ③ **防抖**：本模块**不是定时作业**（方案边界①：不新建定时任务体系）；它是**只读扫描 + 人工确认写**，
 *      且只在隔离期满 `RETIRE_MIN_QUARANTINE_DAYS` 天后才可能给出建议（天然冷却）。
 *
 * 与回滚严格分开（红线）：
 *   · `rolled_back` = 恢复旧值 + 账上终结（不可再解除）；
 *   · `retired`    = **必须人工确认**才落（本模块 `retireProposal` 要求 `confirmed === true` 且写入人不是
 *                    `system*` / `auto*`），落定后不再进入候选池（`isApplyCandidate` 只认 `pending`），
 *                    但可 `undoRetire` 退回 `quarantined`（仍停效，**不会**因此自动生效）。
 *
 * 零 electron / 零网络 / 零 LLM：rr 拿内存库可直跑真实现。
 */
import type Database from 'better-sqlite3';
import {
  proposalImpact,
  parseDbUtcMs,
  type ImpactReason,
  type ImpactReport,
  type ImpactVerdict,
} from './self-evolve-impact.js';
import {
  RETIRED_STATUS,
  type DecideResult,
  type SelfEvolveProposal,
  type SelfEvolveStatus,
} from './self-evolve.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** 判退役要求"连续 N 个观察窗都判 worse"。3 窗≈三周连续恶化，够长以避开一次抖动。 */
export const RETIRE_MIN_WORSE_WINDOWS = 3;
/** 一个观察窗多少天（与 digest 默认周窗口同尺度，便于"一周一窗"地对账）。 */
export const RETIRE_OBSERVE_WINDOW_DAYS = 7;
/** 隔离必须**满期**多少天，才允许建议退役（隔离期内先观察，不急着判死）。 */
export const RETIRE_MIN_QUARANTINE_DAYS = 14;

/**
 * 判定因由（唯一词表）。
 *
 * `eligible` 之外的每一种都**必须**带得出去因——"不建议退役"若说不出为什么，界面就只能显示"—"，
 * 那正是方案 P6 明令禁止的"无口径的空格"。
 */
export type RetireReason =
  | 'eligible'
  | 'already_retired'
  | 'not_quarantined'
  | 'no_quarantine_time'
  | 'quarantine_too_early'
  | 'insufficient_evidence'
  | 'streak_broken'
  | 'no_impact';

/** 因由的人话（界面与 rr 共读这一份，不在渲染层再抄一遍中文）。 */
export const RETIRE_REASON_LABEL: Record<RetireReason, string> = {
  eligible: '建议退役（待人工确认）',
  already_retired: '已退役',
  not_quarantined: '未隔离，不适用退役',
  no_quarantine_time: '隔离时刻不可解析',
  quarantine_too_early: '隔离未满期',
  insufficient_evidence: '证据不足（不动手）',
  streak_broken: '恶化不连续',
  no_impact: '算不出影响',
};

/** 一个观察窗的判定快照（**证据**：退役后仍能逐窗复核"凭什么退"）。 */
export interface RetireWindowSample {
  /** 该窗观察结束时刻（ISO，UTC）。 */
  windowEnd: string;
  verdict: ImpactVerdict;
  /** 该窗判定时"距生效多少天"（`proposalImpact` 原样带出，不重算）。 */
  daysSince: number;
  /** 批准后窗口内的信号次数；读不到真源 ⇒ `null`（**不补 0**）。 */
  after: number | null;
  afterPerDay: number | null;
  /** 仅 `insufficient` 时有：不足的因由。 */
  reason?: ImpactReason;
}

/** 判退役用的阈值（随判定一并回传，便于界面说明"按什么尺子判的"）。 */
export interface RetireThresholds {
  worseWindows: number;
  windowDays: number;
  quarantineDays: number;
}

/** 一条提案的退役判定结论（**只读结论**，不含任何写动作）。 */
export interface RetireVerdict {
  id: string;
  kind: string;
  target: string;
  note: string;
  eligible: boolean;
  reason: RetireReason;
  /** 一句话人话：为什么建议退役 / 为什么不建议（可直接上屏）。 */
  detail: string;
  /** 隔离已满多少天；时刻不可解析 ⇒ `null`（不是 0）。 */
  quarantineDays: number | null;
  /** 从最新一窗往前数，连续判 `worse` 的窗数。 */
  streak: number;
  thresholds: RetireThresholds;
  windows: RetireWindowSample[];
  evaluatedAt: string;
}

/** 一轮只读扫描的结果。 */
export interface RetireScan {
  /** 参与评估的台账行数（隔离中 + 已退役；其余状态不适用退役，不参与）。 */
  scanned: number;
  /** `eligible === true` 的（= **建议**退役，未写任何东西）。 */
  candidates: RetireVerdict[];
  /** 全部被评估过的（界面据此说明"为什么这一条没被建议退役"）。 */
  evaluated: RetireVerdict[];
  /** 不建议退役的因由清单（与 `evaluated` 一一对应，便于机检）。 */
  skipped: Array<{ id: string; reason: RetireReason }>;
  /** 读台账失败时的原因（读不到 ⇒ 不写成"没有候选"）。 */
  error?: string;
}

export interface RetireOpts {
  /** 受控回归注入的"现在"（毫秒）。 */
  now?: number;
  /** 覆盖"连续 N 窗"（缺省 `RETIRE_MIN_WORSE_WINDOWS`）。 */
  worseWindows?: number;
  /** 覆盖"一窗几天"（缺省 `RETIRE_OBSERVE_WINDOW_DAYS`）。 */
  windowDays?: number;
  /** 覆盖"隔离满期几天"（缺省 `RETIRE_MIN_QUARANTINE_DAYS`）。 */
  quarantineDays?: number;
}

/** 评估所需的台账行形状（`SelfEvolveProposal` 天然满足）。 */
type RetireRow = Pick<
  SelfEvolveProposal,
  'id' | 'kind' | 'target' | 'status' | 'note' | 'decided_at' | 'payload_json' | 'quarantine_at'
>;

function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

function intOr(v: unknown, fallback: number, min: number): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= min ? n : fallback;
}

/**
 * 评估**一条**提案是否应当（被建议）退役。
 *
 * 判定链（顺序即优先级，先"更不该动手"的在前）：
 *   1. 已是 `retired` ⇒ `already_retired`（终态，可在台账恢复为已隔离）；
 *   2. 不是 `quarantined` ⇒ `not_quarantined`（回滚是另一条路径，不在此判）；
 *   3. 隔离时刻不可解析 ⇒ `no_quarantine_time`（不猜）；
 *   4. 隔离未满 `M` 天 ⇒ `quarantine_too_early`；
 *   5. 逐窗算影响：任一份报告 `null` ⇒ `no_impact`；任一窗 `insufficient` ⇒ `insufficient_evidence`（**不动手**）；
 *   6. 从最新窗往前数连续 `worse`：< `N` ⇒ `streak_broken`；
 *   7. 全过 ⇒ `eligible`。
 *
 * 该函数**零写库**；`db` 只用于 `proposalImpact` 的只读计数。
 */
export function evaluateRetire(db: Database.Database, row: RetireRow, opts: RetireOpts = {}): RetireVerdict {
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const thresholds: RetireThresholds = {
    worseWindows: intOr(opts.worseWindows, RETIRE_MIN_WORSE_WINDOWS, 1),
    windowDays: intOr(opts.windowDays, RETIRE_OBSERVE_WINDOW_DAYS, 1),
    quarantineDays: intOr(opts.quarantineDays, RETIRE_MIN_QUARANTINE_DAYS, 0),
  };
  const base = {
    id: String(row.id ?? ''),
    kind: String(row.kind ?? ''),
    target: String(row.target ?? ''),
    note: String(row.note ?? ''),
    quarantineDays: null as number | null,
    streak: 0,
    thresholds,
    windows: [] as RetireWindowSample[],
    evaluatedAt: isoOf(now),
  };
  const status = String(row.status ?? '');

  if (status === RETIRED_STATUS) {
    return { ...base, eligible: false, reason: 'already_retired', detail: '已退役（终态；台账与证据保留，可在自进化页恢复为「已隔离」）' };
  }
  if (status !== 'quarantined') {
    return { ...base, eligible: false, reason: 'not_quarantined', detail: `当前状态 ${status || '未知'}：只有「已隔离（停效中）」的提案才谈退役；回滚（rolled_back）是另一条路径` };
  }

  const quarantinedAtMs = parseDbUtcMs(row.quarantine_at);
  if (quarantinedAtMs === null) {
    return { ...base, eligible: false, reason: 'no_quarantine_time', detail: '台账里没有可解析的隔离时刻，无法判断隔离是否满期（不猜）' };
  }
  const quarantinedDays = Math.max(0, (now - quarantinedAtMs) / DAY_MS);
  base.quarantineDays = quarantinedDays;
  if (quarantinedDays < thresholds.quarantineDays) {
    return {
      ...base,
      eligible: false,
      reason: 'quarantine_too_early',
      detail: `隔离已 ${quarantinedDays.toFixed(1)} 天 < 满期 ${thresholds.quarantineDays} 天（隔离期内先观察，不判死）`,
    };
  }

  // 观察窗：第 0 窗 = 最近一个窗 [now - W, now]；第 i 窗再往前推 i*W 天。
  // 逐窗都问同一把尺（`proposalImpact` 原样复用，不改判定口径——方案红线）。
  const samples: RetireWindowSample[] = [];
  for (let i = 0; i < thresholds.worseWindows; i++) {
    const endMs = now - i * thresholds.windowDays * DAY_MS;
    let report: ImpactReport | null = null;
    try {
      report = proposalImpact(db, row, { now: endMs });
    } catch {
      report = null;
    }
    if (!report) {
      return {
        ...base,
        windows: samples,
        eligible: false,
        reason: 'no_impact',
        detail: '这条提案算不出影响（未生效过 / 缺信号键），没有"变差"的证据可用，不据此退役',
      };
    }
    samples.push({
      windowEnd: isoOf(endMs),
      verdict: report.verdict,
      daysSince: report.daysSince,
      after: report.after,
      afterPerDay: report.afterPerDay,
      ...(report.reason ? { reason: report.reason } : {}),
    });
    // 纪律②：证据不足不动手——与 quarantine「insufficient 一律不隔离」同一把尺。
    if (report.verdict === 'insufficient') {
      return {
        ...base,
        windows: samples,
        eligible: false,
        reason: 'insufficient_evidence',
        detail: `第 ${i + 1} 个观察窗（截至 ${isoOf(endMs)}）证据不足：${report.reason ?? 'insufficient'} ⇒ 不判退役`,
      };
    }
  }

  let streak = 0;
  for (const s of samples) {
    if (s.verdict === 'worse') streak += 1;
    else break;
  }
  base.streak = streak;
  if (streak < thresholds.worseWindows) {
    const brokenAt = samples[streak];
    return {
      ...base,
      windows: samples,
      eligible: false,
      reason: 'streak_broken',
      detail: `连续 worse 只有 ${streak} 窗（要 ${thresholds.worseWindows} 窗）${brokenAt ? `；第 ${streak + 1} 窗判为 ${brokenAt.verdict}` : ''}`,
    };
  }

  return {
    ...base,
    windows: samples,
    eligible: true,
    reason: 'eligible',
    detail: `连续 ${streak} 个观察窗（每窗 ${thresholds.windowDays} 天）判为恶化，且隔离已满 ${thresholds.quarantineDays} 天（实测 ${quarantinedDays.toFixed(1)} 天）`,
  };
}

/**
 * 只读扫描：把「隔离中 / 已退役」的台账行逐条评一遍，**只给建议，绝不写库**。
 *
 * 读不到台账 ⇒ `error` 如实回传（不把"读不到"写成"没有候选"）。
 */
export function scanRetireCandidates(db: Database.Database, opts: RetireOpts = {}): RetireScan {
  let rows: RetireRow[] = [];
  try {
    rows = db.prepare(
      "SELECT id, kind, target, status, note, decided_at, payload_json, quarantine_at FROM wa_self_evolve_proposals WHERE status IN ('quarantined','retired')",
    ).all() as RetireRow[];
  } catch (err) {
    return { scanned: 0, candidates: [], evaluated: [], skipped: [], error: `read_failed: ${(err as Error).message}` };
  }

  const evaluated: RetireVerdict[] = [];
  const candidates: RetireVerdict[] = [];
  const skipped: Array<{ id: string; reason: RetireReason }> = [];
  for (const row of rows) {
    let v: RetireVerdict;
    try {
      v = evaluateRetire(db, row, opts);
    } catch (err) {
      // 单条算不出来不该让整张表失明：记成 no_impact（说不出好坏就别说坏）并继续。
      v = {
        id: String(row.id ?? ''),
        kind: String(row.kind ?? ''),
        target: String(row.target ?? ''),
        note: String(row.note ?? ''),
        eligible: false,
        reason: 'no_impact',
        detail: `评估出错：${(err as Error).message}`,
        quarantineDays: null,
        streak: 0,
        thresholds: {
          worseWindows: intOr(opts.worseWindows, RETIRE_MIN_WORSE_WINDOWS, 1),
          windowDays: intOr(opts.windowDays, RETIRE_OBSERVE_WINDOW_DAYS, 1),
          quarantineDays: intOr(opts.quarantineDays, RETIRE_MIN_QUARANTINE_DAYS, 0),
        },
        windows: [],
        evaluatedAt: isoOf(Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now()),
      };
    }
    evaluated.push(v);
    if (v.eligible) candidates.push(v);
    else skipped.push({ id: v.id, reason: v.reason });
  }
  return { scanned: rows.length, candidates, evaluated, skipped };
}

/** 写口的入参。`confirmed` **必须显式传 `true`**——这是"人工确认"这道闸的唯一开关。 */
export interface RetireWriteOpts extends RetireOpts {
  id: string;
  /** 谁点的（人）。`system*` / `auto*` 一律拒（自动路径不得落 retired）。 */
  by?: string;
  /** 人工确认标记：只有 `=== true` 才允许写。 */
  confirmed?: boolean;
  /** 建议退役的原因原文（缺省用判定结论的 `detail`）。 */
  reason?: string;
}

/**
 * 自动路径的**禁入判据**：`system` / `system:xxx` / `auto` / `auto:xxx` / `cron*` 这类写入人一律不得落 retired。
 * 理由（方案边界③）：退役是账上终态，只能由人拍板；任何"定时自动退役"都是新的自动化红线。
 */
export function isAutoActor(by: unknown): boolean {
  const s = String(by ?? '').trim().toLowerCase();
  return s.startsWith('system') || s.startsWith('auto') || s.startsWith('cron');
}

/**
 * **人工确认后才落 `retired`**（唯一写口）。
 *
 * 拒绝的三种情形都**原样不动**并如实回因（不做半截事）：
 *   · `confirmed !== true` ⇒ `needs_human_confirm`（没点确认，就不退）；
 *   · 写入人是自动路径（`isAutoActor`）⇒ `needs_human_confirm`（自动不得终结一条提案）；
 *   · 当前不是 `quarantined` ⇒ `bad_state`（回滚与退役不混同）；
 *   · 判定不 eligible（证据不足 / 隔离未满期 / 恶化不连续）⇒ `not_eligible:<因由>`（**写口再判一次**，
 *     防止"扫描建议过期后仍被照抄落库"）。
 *
 * 写什么：`status='retired'` + `retire_at/by/reason/evidence` 四列；**不动** `decided_at`（那是"生效时刻"，
 * 与"退役时刻"是两件事），**不删**任何行/证据，**不再改世界**（效果早在隔离时就停掉了）。
 */
export function retireProposal(db: Database.Database, o: RetireWriteOpts): DecideResult {
  const by = String(o.by ?? '').trim() || 'user';
  if (o.confirmed !== true) {
    return { ok: false, reason: 'needs_human_confirm', detail: '退役须人工确认（未收到确认标记，未改动任何状态）' };
  }
  if (isAutoActor(by)) {
    return { ok: false, reason: 'needs_human_confirm', detail: `写入人 ${by} 属自动路径：退役只能由人拍板（未改动任何状态）` };
  }

  let row: SelfEvolveProposal | undefined;
  try {
    row = db.prepare('SELECT * FROM wa_self_evolve_proposals WHERE id = ?').get(o.id) as SelfEvolveProposal | undefined;
  } catch (err) {
    return { ok: false, reason: `read_failed: ${String(err)}` };
  }
  if (!row) return { ok: false, reason: 'not_found' };
  const status = String(row.status ?? '');
  if (status === RETIRED_STATUS) return { ok: false, status: RETIRED_STATUS, reason: 'already_retired', detail: '这条提案已退役（终态）' };
  if (status !== 'quarantined') {
    return { ok: false, status: status as SelfEvolveStatus, reason: 'bad_state', detail: `只有「已隔离」的提案才能退役（当前 ${status || '未知'}）；回滚请走 rollback` };
  }

  const verdict = evaluateRetire(db, row, o);
  if (!verdict.eligible) {
    return { ok: false, status: 'quarantined', reason: `not_eligible:${verdict.reason}`, detail: verdict.detail };
  }

  const reason = String(o.reason ?? '').trim() || verdict.detail;
  const evidence = JSON.stringify({
    evaluatedAt: verdict.evaluatedAt,
    thresholds: verdict.thresholds,
    quarantineDays: verdict.quarantineDays,
    streak: verdict.streak,
    windows: verdict.windows,
  });
  try {
    db.prepare(
      "UPDATE wa_self_evolve_proposals SET status = 'retired', retire_at = datetime('now'), retire_by = ?, retire_reason = ?, retire_evidence = ?, apply_result = COALESCE(apply_result,'') || ? WHERE id = ? AND status = 'quarantined'",
    ).run(by, reason, evidence, ` · 已退役（人工确认 ${by}）：${reason}`, o.id);
  } catch (err) {
    return { ok: false, status: 'quarantined', reason: `retire_failed: ${String(err)}` };
  }
  return { ok: true, status: 'retired', detail: `已退役：${reason}` };
}

/**
 * 恢复（撤回退役）：`retired` → `quarantined`。
 *
 * **不会**让它重新生效——恢复只回到"已隔离（停效中）"，要不要真正放回生效是 `release` 的事
 * （那一步会真改世界，属另一条路径）。`retire_*` 四列**不删**（证据保留，可复查"曾退过、何时退、谁退的"）。
 */
export function undoRetire(db: Database.Database, o: { id: string; by?: string; confirmed?: boolean }): DecideResult {
  const by = String(o.by ?? '').trim() || 'user';
  if (o.confirmed !== true) {
    return { ok: false, reason: 'needs_human_confirm', detail: '恢复退役须人工确认（未收到确认标记）' };
  }
  if (isAutoActor(by)) {
    return { ok: false, reason: 'needs_human_confirm', detail: `写入人 ${by} 属自动路径：恢复退役只能由人拍板` };
  }
  let row: SelfEvolveProposal | undefined;
  try {
    row = db.prepare('SELECT * FROM wa_self_evolve_proposals WHERE id = ?').get(o.id) as SelfEvolveProposal | undefined;
  } catch (err) {
    return { ok: false, reason: `read_failed: ${String(err)}` };
  }
  if (!row) return { ok: false, reason: 'not_found' };
  if (String(row.status ?? '') !== RETIRED_STATUS) {
    return { ok: false, status: row.status as SelfEvolveStatus, reason: 'bad_state', detail: `只有已退役的提案可恢复（当前 ${String(row.status ?? '未知')}）` };
  }
  try {
    db.prepare(
      "UPDATE wa_self_evolve_proposals SET status = 'quarantined', apply_result = COALESCE(apply_result,'') || ? WHERE id = ? AND status = 'retired'",
    ).run(` · 已撤回退役（${by}）：回到「已隔离」（仍停效，未重新生效）`, o.id);
  } catch (err) {
    return { ok: false, status: RETIRED_STATUS, reason: `undo_failed: ${String(err)}` };
  }
  return { ok: true, status: 'quarantined', detail: '已撤回退役：回到「已隔离」（仍停效；要重新生效请用 release）' };
}

/**
 * 台账里"已退役"的提案是否还该被任何候选池选中？——**永远不该**。
 *
 * 这是本模块对外提供的一句判据，供界面对按钮做禁用/隐藏（服务端已有 `isApplyCandidate` 兜底，
 * 界面这层只是"别给一个点了必然失败的按钮"）。
 */
export function isRetiredStatus(status: unknown): boolean {
  return String(status ?? '') === RETIRED_STATUS;
}
