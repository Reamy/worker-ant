/**
 * zx_20261122_1 M4「自·见」（维特根斯坦·一个用途一个词 / 毛选·实事求是）:
 *   **自省规则的影响复盘**——只回答一件事：批准这条规则之后，同类工具拒绝**变多还是变少**。
 *
 * 纪律：
 *   ① 只报**频率**（次/天），不报因果；窗口按天归一，长短窗口可比；
 *   ② 证据不足就说不足：批准后 < 3 天、或批准前一个都没有 ⇒ `insufficient`；
 *   ③ 只对 `rule` 且 `applied/rolled_back` 的提案算；未生效的提案没有「前后」。
 *
 * ⚠ 零 electron / 零网络 / 零 LLM：rr 拿内存库可直跑真实现。
 */
import type Database from 'better-sqlite3';
import type { SelfEvolveProposal } from './self-evolve.js';

export type ImpactVerdict = 'better' | 'worse' | 'flat' | 'insufficient';

export interface RuleProposalImpact {
  denyKind: string;
  windowDays: number;
  before: number;
  beforePerDay: number;
  after: number;
  afterPerDay: number;
  daysSince: number;
  verdict: ImpactVerdict;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** 批准后至少观察几天才敢说好坏。 */
export const IMPACT_MIN_AFTER_DAYS = 3;
/** 好/坏阈值（相对批准前每日频率）。 */
export const IMPACT_BETTER_RATIO = 0.7;
export const IMPACT_WORSE_RATIO = 1.2;

function utcSqlText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** 库内 UTC 时间串（可带 Z / T / 毫秒）→ epoch ms；解析不了 ⇒ null。 */
export function parseDbUtcMs(raw: unknown): number | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const iso = s.includes('T') ? (s.endsWith('Z') ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function countDenials(db: Database.Database, kind: string, fromText: string, toText: string): number {
  try {
    const row = db.prepare(
      "SELECT COUNT(*) AS c FROM wa_task_runtime_evidence WHERE deny_reason LIKE 'deny_kind=' || ? || ';%' AND created_at >= ? AND created_at < ?",
    ).get(kind, fromText, toText) as { c?: unknown } | undefined;
    const n = Number(row?.c);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

/**
 * 计算一条 rule 提案的影响；不适用（非 rule / 未生效 / 无 denyKind / 时间坏）⇒ `null`。
 */
export function ruleProposalImpact(
  db: Database.Database,
  proposal: Pick<SelfEvolveProposal, 'kind' | 'status' | 'decided_at' | 'payload_json'>,
  opts: { now?: number } = {},
): RuleProposalImpact | null {
  if (String(proposal.kind ?? '') !== 'rule') return null;
  const status = String(proposal.status ?? '');
  if (status !== 'applied' && status !== 'quarantined' && status !== 'rolled_back') return null;
  const decidedMs = parseDbUtcMs(proposal.decided_at);
  if (decidedMs === null) return null;
  let payload: { denyKind?: unknown; windowDays?: unknown } = {};
  try { payload = JSON.parse(String(proposal.payload_json ?? '{}')) as typeof payload; } catch { return null; }
  const denyKind = typeof payload.denyKind === 'string' ? payload.denyKind.trim() : '';
  if (!denyKind) return null;
  const windowDays = Math.max(1, Math.floor(Number(payload.windowDays) || 30));
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  if (now <= decidedMs) return null;

  const beforeFrom = decidedMs - windowDays * DAY_MS;
  const before = countDenials(db, denyKind, utcSqlText(beforeFrom), utcSqlText(decidedMs));
  const after = countDenials(db, denyKind, utcSqlText(decidedMs), utcSqlText(now));
  const daysSince = Math.max(0, (now - decidedMs) / DAY_MS);
  const beforePerDay = before / windowDays;
  const afterPerDay = daysSince > 0 ? after / daysSince : 0;

  let verdict: ImpactVerdict;
  if (daysSince < IMPACT_MIN_AFTER_DAYS || before === 0) verdict = 'insufficient';
  else if (afterPerDay < beforePerDay * IMPACT_BETTER_RATIO) verdict = 'better';
  else if (afterPerDay > beforePerDay * IMPACT_WORSE_RATIO) verdict = 'worse';
  else verdict = 'flat';

  return { denyKind, windowDays, before, beforePerDay, after, afterPerDay, daysSince, verdict };
}

/* ══════════════════════════════════════════════════════════════════════════
 * zx_20261130_2 S4「三类提案同尺」+ S5「一张改进账」（批二 · 闭环）
 *
 * 病根（G3 / C3，2026-11-30 只读核过）：上面这套算账**只有 rule 一条路**——
 *   `SELF_EVOLVE_KINDS` 是 `['skill','rule','threshold']` 三类，skill / threshold 提案
 *   生效之后**无从判断是好是坏**（`ruleProposalImpact` 对非 rule 直接 `null`）。
 *
 * 治法：给三类提案**同一把尺**（同一个 `ImpactReport` 形状），按 kind 分派三个
 *   **信号适配器**；每个适配器只回答「生效前后同一类信号出现了多少次」。
 *
 * 三条纪律（与既有 rule 实现同源，别在新增路径上松掉）：
 *   ① **只读**：本模块零写库、零网络、零 LLM——任何增 / 改 / 删的写库语句一句都不许有
 *      （机检口径见方案 S4：本文件里写库关键字的计数必须为 0），
 *      rr 拿内存库可直跑真实现；
 *   ② **读不到 ≠ 0**：真源缺失/读失败 ⇒ `before/after` 为 `null` + `verdict:'insufficient'`
 *      + `reason:'no_signal_source'`；**绝不补 0**（补 0 会被后续判成 `flat`，等于造假）；
 *   ③ **不为指标好看编信号源**：某类提案在本机根本没有可查真源，就如实说没有
 *      （`no_signal_source`），不臆造「成功率」之类表里不存在的列。
 *
 * 信号真源（2026-11-30 盘点实得，改这里必须同步改注释与 rr）：
 *   · rule      → `wa_task_runtime_evidence.deny_reason`（`deny_kind=<kind>;` 前缀计数），
 *                 键取提案载荷的 `payload.denyKind`（生产者 `self-evolve-scan.ts` 就写这一项）；
 *   · threshold → 同表同列，键取 `payload.denyKind`，缺则取 `target` 末段
 *                 （`self_threshold.<kind>`）；两者都没有 ⇒ `no_signal_source`（不猜 kind）；
 *   · skill     → `wa_task_runtime_evidence` 的 `tool='skill'` 行（`command` 含技能名），
 *                 数 `ok=0`（**失败次数**）。**为什么不用 `wa_skills`**：该表只有
 *                 `enabled/status/config`，**没有 `use_count`/`last_used_at`**；且
 *                 `applySkillProposal` 落的是 `status='draft', enabled=0` 的行，永不注册
 *                 ⇒ 表里根本没有「被调用」信号（这是盘点结论，不是没找到）。
 *                 若执行器不给 `skill` 工具落证据，该类在生产里恒为「样本不足」——
 *                 这是「不知道就说不知道」的正确结果。
 *
 * 阈值常量（`IMPACT_MIN_AFTER_DAYS` / `IMPACT_BETTER_RATIO` / `IMPACT_WORSE_RATIO`）
 * **原样复用，不新增、不调值**：改值＝改生产判定行为，须单独立论（方案红线 7）。
 * ══════════════════════════════════════════════════════════════════════════ */

/** 三类提案（与 `self-evolve.ts` 的 `SELF_EVOLVE_KINDS` 同尺；此处只读镜像，不新增第四类）。 */
export type ImpactKind = 'rule' | 'skill' | 'threshold';

/** 计数口径：rule/threshold 数「同类拒绝」，skill 数「技能调用失败」。 */
export type ImpactMetric = 'deny' | 'skill_fail';

/** 信号真源（`表.列` 如实写出，便于人工复核；不在此模块里做任何写操作）。 */
export interface ImpactSignalSource {
  table: string;
  column: string;
  /** 计数口径机器值。 */
  metric: ImpactMetric;
  /** 计数口径人话（上屏用；渲染层不再抄一份中文名）。 */
  metricLabel: string;
}

/**
 * 「不足」的因由。说不出为什么不足，就等于把「不知道」写成了事实，
 * 所以每一种 `insufficient` 都必须带得出去因。
 */
export type ImpactReason = 'no_signal_source' | 'bad_payload' | 'too_early' | 'no_before_sample';

/**
 * 三类提案共用的影响报告（**同一把尺**）。
 *
 * `before/after` 为 `null` ⇒ 该窗口读不到真源（不是 0）。
 * 判读优先级：`verdict` 是结论，`reason` 是「为什么不足」的证据，二者不可互相冒充
 * （例如 `insufficient` 绝不能混进 `flat` 的「无变化」统计）。
 */
export interface ImpactReport {
  kind: ImpactKind;
  target: string;
  /** 计数对象的键：rule/threshold = `deny_kind`；skill = 技能名。 */
  signalKey: string;
  /** 真源；`null` ⇒ 本机没有任何可查真源（此时 `verdict` 必为 `insufficient`）。 */
  source: ImpactSignalSource | null;
  metric: ImpactMetric;
  metricLabel: string;
  windowDays: number;
  /** 批准前窗口内的信号次数；读不到真源 ⇒ `null`（**不补 0**）。 */
  before: number | null;
  beforePerDay: number | null;
  /** 批准后窗口内的信号次数；读不到真源 ⇒ `null`（**不补 0**）。 */
  after: number | null;
  afterPerDay: number | null;
  daysSince: number;
  verdict: ImpactVerdict;
  /** 仅 `insufficient` 时有：不足的因由（三种不足不混说）。 */
  reason?: ImpactReason;
}

/** 拒绝计数真源（rule / threshold 共用）：运行证据表的 `deny_reason` 前缀。 */
const DENY_SOURCE: ImpactSignalSource = {
  table: 'wa_task_runtime_evidence',
  column: 'deny_reason',
  metric: 'deny',
  metricLabel: '同类拒绝',
};

/** 技能失败真源：运行证据表按 `tool` 逐调用记账，`command` 记技能名。 */
const SKILL_SOURCE: ImpactSignalSource = {
  table: 'wa_task_runtime_evidence',
  column: 'command',
  metric: 'skill_fail',
  metricLabel: '技能调用失败',
};

export interface ProposalImpactOpts {
  /** 观察窗口（天）；缺省 30。 */
  windowDays?: number;
  /** 受控回归注入的「现在」。 */
  now?: number;
}

/** 三类提案同尺所需的最小行形状（`SelfEvolveProposal` 天然满足）。 */
export type ImpactProposalRow = Pick<
  SelfEvolveProposal,
  'kind' | 'status' | 'target' | 'decided_at' | 'payload_json'
>;

/** kind 是否在三类之内（不是就老实说不是，不硬套）。 */
export function isImpactKind(v: unknown): v is ImpactKind {
  const s = String(v ?? '');
  return s === 'rule' || s === 'skill' || s === 'threshold';
}

/** 载荷解析：坏 JSON ⇒ 空对象（由各适配器按缺字段处置，**不猜默认值**）。 */
function parsePayload(raw: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(raw ?? '{}')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * 运行证据表在不在（只读探测）。
 *
 * 为什么必须单独探一次：`countDenials` 出错时返回 **0**（既有实现，不改），
 * 于是「缺表」会被读成「0 次拒绝」——那正好是纪律②禁止的补 0。
 * 有了这道探测，缺表 ⇒ `null` ⇒ `no_signal_source`，语义才分开。
 */
function hasEvidenceTable(db: Database.Database): boolean {
  try {
    const row = db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'wa_task_runtime_evidence'")
      .get() as { ok?: unknown } | undefined;
    return Number(row?.ok) === 1;
  } catch {
    return false;
  }
}

/**
 * 数「某技能在该窗口内以 `tool='skill'` 落下的失败证据」。
 *
 * 读失败 ⇒ `null`（= 无真源），**不是 0**：0 表示「查过了，这窗口真的一次失败都没有」，
 * 两者在结论上是两件事（后者才是 `no_before_sample` / `flat` 的地基）。
 */
function countSkillFailures(
  db: Database.Database,
  name: string,
  fromText: string,
  toText: string,
): number | null {
  try {
    const row = db
      .prepare(
        "SELECT COUNT(*) AS c FROM wa_task_runtime_evidence WHERE tool = 'skill' AND ok = 0 AND command LIKE '%' || ? || '%' AND created_at >= ? AND created_at < ?",
      )
      .get(name, fromText, toText) as { c?: unknown } | undefined;
    const n = Number(row?.c);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  } catch {
    return null;
  }
}

/** `self_threshold.<kind>` → `<kind>`；不是这个形 ⇒ 空串（不猜）。 */
export function thresholdDenyKind(target: unknown): string {
  const m = /^self_threshold\.([A-Za-z0-9_]+)$/.exec(String(target ?? '').trim());
  return m ? m[1] : '';
}

interface SeriesView {
  windowDays: number;
  before: number | null;
  beforePerDay: number | null;
  after: number | null;
  afterPerDay: number | null;
  daysSince: number;
  verdict: ImpactVerdict;
  reason?: ImpactReason;
}

/**
 * **唯一**的窗口计算处（三个适配器共用；判定阈值与既有 rule 实现逐条同源）。
 *
 * 返回 `null` 只表示「这条提案没有前后可言」（未定或没有 `decided_at` / 时间倒挂），
 * 不表示「算出来是坏」——调用方据此返回 `null`，而不是编一个 `flat`。
 */
function computeSeries(
  decidedAtRaw: unknown,
  opts: ProposalImpactOpts,
  count: (fromText: string, toText: string) => number | null,
): SeriesView | null {
  const decidedMs = parseDbUtcMs(decidedAtRaw);
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  if (decidedMs === null || now <= decidedMs) return null;
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || 30));
  const daysSince = Math.max(0, (now - decidedMs) / DAY_MS);

  const before = count(utcSqlText(decidedMs - windowDays * DAY_MS), utcSqlText(decidedMs));
  const after = count(utcSqlText(decidedMs), utcSqlText(now));
  if (before === null || after === null) {
    return { windowDays, before: null, beforePerDay: null, after: null, afterPerDay: null, daysSince, verdict: 'insufficient', reason: 'no_signal_source' };
  }

  const beforePerDay = before / windowDays;
  const afterPerDay = daysSince > 0 ? after / daysSince : 0;
  if (daysSince < IMPACT_MIN_AFTER_DAYS) {
    return { windowDays, before, beforePerDay, after, afterPerDay, daysSince, verdict: 'insufficient', reason: 'too_early' };
  }
  if (before === 0) {
    // 批准前一次都没有 ⇒ 没有「基线」，说不了好坏（既有 rule 实现同此判据）。
    return { windowDays, before, beforePerDay, after, afterPerDay, daysSince, verdict: 'insufficient', reason: 'no_before_sample' };
  }
  const verdict: ImpactVerdict =
    afterPerDay < beforePerDay * IMPACT_BETTER_RATIO
      ? 'better'
      : afterPerDay > beforePerDay * IMPACT_WORSE_RATIO
        ? 'worse'
        : 'flat';
  return { windowDays, before, beforePerDay, after, afterPerDay, daysSince, verdict };
}

/** 组装一份「算不出」的报告：真源/样本缺失时的唯一出口（三态如实，不落成 flat）。 */
function emptyReport(
  kind: ImpactKind,
  row: ImpactProposalRow,
  source: ImpactSignalSource | null,
  signalKey = '',
  reason: ImpactReason = 'no_signal_source',
): ImpactReport {
  return {
    kind,
    target: String(row.target ?? ''),
    signalKey,
    source,
    metric: source?.metric ?? 'deny',
    metricLabel: source?.metricLabel ?? '同类信号',
    windowDays: 30,
    before: null,
    beforePerDay: null,
    after: null,
    afterPerDay: null,
    daysSince: 0,
    verdict: 'insufficient',
    reason,
  };
}

/** 把统一窗口结果装进报告（三处适配器共用一处出口，防「形状各写一遍」）。 */
function seriesToReport(
  kind: ImpactKind,
  row: ImpactProposalRow,
  source: ImpactSignalSource,
  signalKey: string,
  series: SeriesView,
): ImpactReport {
  return {
    kind,
    target: String(row.target ?? ''),
    signalKey,
    source,
    metric: source.metric,
    metricLabel: source.metricLabel,
    windowDays: series.windowDays,
    before: series.before,
    beforePerDay: series.beforePerDay,
    after: series.after,
    afterPerDay: series.afterPerDay,
    daysSince: series.daysSince,
    verdict: series.verdict,
    ...(series.reason ? { reason: series.reason } : {}),
  };
}

/**
 * **rule 适配器**：原样复用既有 `ruleProposalImpact`（签名/语义/阈值一行不动），
 * 只把它的结果装进同一把尺。既有函数返回 `null` 时**分因**，不笼统说「算不出」。
 */
function ruleAdapter(db: Database.Database, row: ImpactProposalRow, opts: ProposalImpactOpts): ImpactReport {
  const payload = parsePayload(row.payload_json);
  const denyKind = typeof payload.denyKind === 'string' ? payload.denyKind.trim() : '';
  // 先探真源：既有 `countDenials` 出错返回 0，缺表会被它读成「0 次拒绝」（=补 0，纪律②禁）。
  // 判据与 threshold / skill 两个适配器同源（`hasEvidenceTable`），三条路对「缺表」说法一致。
  if (!hasEvidenceTable(db)) return emptyReport('rule', row, null, denyKind, 'no_signal_source');
  const legacy = ruleProposalImpact(db, row, opts);
  if (legacy) {
    return seriesToReport('rule', row, DENY_SOURCE, legacy.denyKind, {
      windowDays: legacy.windowDays,
      before: legacy.before,
      beforePerDay: legacy.beforePerDay,
      after: legacy.after,
      afterPerDay: legacy.afterPerDay,
      daysSince: legacy.daysSince,
      verdict: legacy.verdict,
      ...(legacy.verdict === 'insufficient' ? { reason: (legacy.before === 0 ? 'no_before_sample' : 'too_early') as ImpactReason } : {}),
    });
  }
  // 既有函数返回 null 的因由：缺信号键（规则类必须知道在数哪个 deny_kind）/ 时间不可解析。
  if (!denyKind) return emptyReport('rule', row, null, '', 'no_signal_source');
  return emptyReport('rule', row, DENY_SOURCE, denyKind, 'bad_payload');
}

/**
 * **threshold 适配器**：阈值提案治的是「某一类拒绝的阈值」，所以信号就是那类拒绝的频率。
 * 键优先取载荷 `denyKind`（生产者写它），缺则取 `target` 末段；两者都没有 ⇒ 如实说无真源。
 */
function thresholdAdapter(db: Database.Database, row: ImpactProposalRow, opts: ProposalImpactOpts): ImpactReport {
  const payload = parsePayload(row.payload_json);
  const fromPayload = typeof payload.denyKind === 'string' ? payload.denyKind.trim() : '';
  const denyKind = fromPayload || thresholdDenyKind(row.target);
  if (!denyKind) return emptyReport('threshold', row, null, '', 'no_signal_source');
  if (!hasEvidenceTable(db)) return emptyReport('threshold', row, null, denyKind, 'no_signal_source');

  const series = computeSeries(row.decided_at, { windowDays: opts.windowDays ?? (Number(payload.windowDays) || undefined), now: opts.now },
    (from, to) => countDenials(db, denyKind, from, to));
  if (!series) return emptyReport('threshold', row, DENY_SOURCE, denyKind, 'bad_payload');
  return seriesToReport('threshold', row, DENY_SOURCE, denyKind, series);
}

/**
 * **skill 适配器**：数「该技能在运行证据里的失败次数」。
 * 技能名取值与 `applySkillProposal` 同一口径（`name` 优先、缺则 `text`），
 * 这样「生效落成哪个技能」与「按哪个键数账」不会各叫各的名字。
 */
function skillAdapter(db: Database.Database, row: ImpactProposalRow, opts: ProposalImpactOpts): ImpactReport {
  const payload = parsePayload(row.payload_json);
  const name = String(payload.name ?? payload.text ?? '').trim().slice(0, 60);
  if (!name) return emptyReport('skill', row, null, '', 'no_signal_source');
  if (!hasEvidenceTable(db)) return emptyReport('skill', row, null, name, 'no_signal_source');

  const series = computeSeries(row.decided_at, { windowDays: opts.windowDays ?? (Number(payload.windowDays) || undefined), now: opts.now },
    (from, to) => countSkillFailures(db, name, from, to));
  if (!series) return emptyReport('skill', row, SKILL_SOURCE, name, 'bad_payload');
  return seriesToReport('skill', row, SKILL_SOURCE, name, series);
}

/**
 * **三类提案同尺的入口**：`rule` / `skill` / `threshold` 都走这一个函数。
 *
 * 返回 `null` 的情形（都不编造结论）：
 *   · 提案**未生效**（不是 `applied` / `rolled_back`）——没有「前后」可言；
 *   · `kind` 不在三类之内——没有尺子能量它（如实说没有，不硬套 rule 的形状）。
 * 其余情形一定返回 `ImpactReport`，即便算不出也是 `insufficient` + `reason`。
 */
export function proposalImpact(
  db: Database.Database,
  proposal: ImpactProposalRow,
  opts: ProposalImpactOpts = {},
): ImpactReport | null {
  const status = String(proposal.status ?? '');
  if (status !== 'applied' && status !== 'quarantined' && status !== 'rolled_back') return null;
  const kind = String(proposal.kind ?? '');
  if (!isImpactKind(kind)) return null;
  if (kind === 'rule') return ruleAdapter(db, proposal, opts);
  if (kind === 'threshold') return thresholdAdapter(db, proposal, opts);
  return skillAdapter(db, proposal, opts);
}

/* ── S5：一张改进账（三类的分布汇总，批量算、单条坏不中断） ─────────────── */

/** 一个计数格：四态各自多少条 + 该类合计。 */
export interface ImpactKindCount {
  better: number;
  flat: number;
  worse: number;
  insufficient: number;
  total: number;
}

/** 改进账：一屏回答「已生效的自我改进整体是变好还是变坏」。 */
export interface ImpactSummary extends ImpactKindCount {
  /** 按类摊开（三类各一格；键全在，缺的类是全 0，不是缺席）。 */
  byKind: Record<ImpactKind, ImpactKindCount>;
}

function zeroCount(): ImpactKindCount {
  return { better: 0, flat: 0, worse: 0, insufficient: 0, total: 0 };
}

export interface ImpactSummaryOpts {
  now?: number;
  /** 只算某一类（缺省三类全算）。 */
  kind?: ImpactKind;
}

/**
 * 批量算「已生效 / 已回滚」提案的影响分布。
 *
 * 三条纪律：
 *  ① **不用 LIMIT 取样冒充全量**（`knowledge-ledger.ts` 头注已明令）：逐行读全部，
 *     `total` 即 `COUNT(*)` 口径的条数；
 *  ② **单条失败只跳过并计入 `insufficient`**，不中断整张账（一条坏载荷不该让全表失明）；
 *  ③ 表读不到 ⇒ **抛出**，由调用方如实标 `error`——本函数不把「读不到」写成「全 0」
 *     （「全 0」是「查过了，确实一条都没有」的意思，两者不能混）。
 */
export function impactSummary(db: Database.Database, opts: ImpactSummaryOpts = {}): ImpactSummary {
  const byKind: Record<ImpactKind, ImpactKindCount> = {
    rule: zeroCount(),
    skill: zeroCount(),
    threshold: zeroCount(),
  };
  const summary: ImpactSummary = { ...zeroCount(), byKind };

  const rows = db
    .prepare(
      "SELECT id, kind, target, status, decided_at, payload_json FROM wa_self_evolve_proposals WHERE status IN ('applied','quarantined','rolled_back')",
    )
    .all() as Array<Record<string, unknown>>;

  for (const r of rows) {
    const kind = String(r.kind ?? '');
    if (!isImpactKind(kind)) continue; // 三类之外的提案没有尺子：不计格（也不冒充「样本不足」）
    if (opts.kind && kind !== opts.kind) continue;
    let verdict: ImpactVerdict = 'insufficient';
    try {
      const report = proposalImpact(
        db,
        {
          kind,
          status: String(r.status ?? ''),
          target: String(r.target ?? ''),
          decided_at: r.decided_at as never,
          payload_json: r.payload_json as never,
        },
        { now: opts.now },
      );
      verdict = report?.verdict ?? 'insufficient';
    } catch {
      // 单条算账抛错 ⇒ 计入「样本不足」，继续算下一条。
      verdict = 'insufficient';
    }
    summary[verdict] += 1;
    summary.total += 1;
    byKind[kind][verdict] += 1;
    byKind[kind].total += 1;
  }
  return summary;
}
