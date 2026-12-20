/**
 * zx_20261209_1 S6「评估维度与判据」——评估域**写侧**（罗尔斯《正义论》：反思平衡——
 * 自评的尺要与用户反馈的尺互相校对，偏了就把「什么算好」的权重往真实数据那边拉）。
 *
 * 病根（承接 S5 收尾时的账面现状）：
 *   · 收口自评（`completion_quality`，via='finalize_task'）与用户真实反馈（S5 管道逐条留痕）
 *     **各记各的账**，没有任何一处把它们摆在一起对——自评 95 分被用户打回，账上纹丝不动；
 *   · 评估维度本身**没有版本**——「什么算好」改了口径，历史账无法回答「当时用的是哪版尺」；
 *   · 反馈触发的自动停效只覆盖「影响复盘判坏」一条路（`self-evolve-quarantine.ts`）——
 *     用户反复打回同一规则管辖的任务时，规则照常生效（异常不停，坏件流到下一道工序）。
 *
 * 治法（三件事，全部**复用既有状态机与既有真源**，只加触发路径与账面）：
 *   ① **双栏对照**：自评（`quality-recompute.ts` 的归一口径读账）与用户反馈（S5 管道的
 *      `feedback.ingested` 事件）按任务配对，偏差行入**统计表** `wa_eval_pair_stats`
 *      （每行带 `dims_version`——账随尺走）；偏差率超阈值 → emit `self_evolve.candidate`
 *      提案候选事件（只陈述事实，产提案是 `self-evolve-scan.ts` 的事——本模块不写提案）；
 *   ② **维度版本化**：`EVAL_DIMENSIONS_VERSION`（真源在 `self-evolve-impact.ts`，此处只读引用）
 *      + `recordDimensionsChanged` / `ensureDimensionsBaseline` 落 `self_evolve.dimensions_changed`
 *      事件（旧版本 → 新版本 + 维度清单），事件流可回放（周易：评估体系本身循环演进）；
 *   ③ **反馈触发的降权/退役**（大野耐一：异常即停）：同一规则生效后，其管辖任务被用户
 *      连续打回 N 次（N 与 S5 提案阈值 `FEEDBACK_REWORK_MIN_COUNT` 同源）→
 *      · 生效中（`applied`）→ 自动**降权**（`quarantineProposal`，by='system:auto'——复用
 *        既有隔离路径，不另起状态机）并 emit `self_evolve.feedback_demoted`；
 *      · 已隔离（`quarantined`）且反馈继续 → emit `self_evolve.feedback_retire_candidate`
 *        （**建议**退役）；真正落 `retired` 终态仍由人工确认走既有 `retireProposal`
 *        （自动路径被它拒绝是设计使然——退役只能由人拍板）。**零新状态枚举**。
 *
 * 边界（设计红线，命中即回炉）：
 *   · **评估维度只增不改**：本模块不改 `self-evolve-impact.ts` 的任何既有口径，只读其导出；
 *   · **不直连提案系统**：偏差超阈值只 emit 事件（提案候选），`recordProposal` 一行不调
 *     （反馈先入账再入提案的分层纪律与 S5 同源）；
 *   · **读不到 ≠ 0**：自评分缺、反馈缺、引擎分缺都如实落 `NULL` 判读（`no_self`/`no_feedback`），
 *     绝不补 0（补 0 会把「没打分」写成「打了 0 分」）；
 *   · 零 electron / 零网络 / 零 LLM：rr 拿内存库 + 真 EventStore 可直跑真实现。
 */
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { quarantineProposal, type DecideResult } from './self-evolve.js';
import {
  EVAL_DIMENSIONS_VERSION,
  EVAL_DIMENSIONS,
  type EvalDimensionSpec,
} from './self-evolve-impact.js';
import { FEEDBACK_REWORK_MIN_COUNT } from './self-evolve-scan.js';
import { isSelfAssessedQualityVia } from './quality-label.js';

// ─────────────────────────────────────────────────────────────────────────────
// 统计表（双栏偏差的唯一落账表；判据 4「偏差入统计表」的真源）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 双栏偏差统计表 DDL（**幂等**建表；不挂外键——任务/反馈都可能先于本表存在）。
 *
 * 一行 = 一次「任务 × 用户反馈」的对照。`self_score`/`engine_score` 缺侧如实 NULL
 * （判读见 `EVAL_PAIR_VERDICTS`）；`dims_version` 记对账当时用的评估维度版本——
 * 尺改版后旧账不改写（回放时知道每行是哪版尺量的）。
 */
export const EVAL_PAIR_DDL = `
  CREATE TABLE IF NOT EXISTS wa_eval_pair_stats (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    self_score REAL,
    self_via TEXT,
    engine_score REAL,
    engine_via TEXT,
    user_kind TEXT,
    feedback_ref TEXT NOT NULL,
    gap REAL,
    verdict TEXT NOT NULL,
    dims_version INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_eval_pair_task ON wa_eval_pair_stats(task_id, created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_eval_pair_ref ON wa_eval_pair_stats(task_id, feedback_ref);
`;

/** 建表/补索引（幂等；调用方无需关心是否已建）。 */
export function ensureEvalPairTable(db: Database.Database): void {
  db.exec(EVAL_PAIR_DDL);
}

/**
 * 双栏判读词表（**本模块唯一口径**；渲染层不复读第二份中文）。
 *
 *   · `self_high_rework`  自评 ≥ SELF_HIGH 且用户打回（正向偏差：自评说好，用户说不行）；
 *   · `self_low_praise`   自评 ≤ SELF_LOW 且用户认可（反向偏差：自评过谦）；
 *   · `agree_feedback`    自评与反馈方向一致（高+认可 / 低+打回）；
 *   · `no_self`           账上没有可读的自评分（缺就是缺，不补 0）；
 *   · `no_feedback`       该任务还没有任何用户反馈（对账行照落，供覆盖率统计）。
 */
export type EvalPairVerdict =
  | 'self_high_rework'
  | 'self_low_praise'
  | 'agree_feedback'
  | 'no_self'
  | 'no_feedback';

/** 「自评说好」的下界（0–100 分尺；≥ 此值再被打回才算正向偏差）。 */
export const EVAL_PAIR_SELF_HIGH = 80;
/** 「自评说差」的上界（≤ 此值再被认可才算反向偏差）。 */
export const EVAL_PAIR_SELF_LOW = 60;

/** 判读 → 人话（与 `quality-label.ts` 同纪律：真源一处，rr 共读）。 */
export const EVAL_PAIR_VERDICT_LABEL: Record<EvalPairVerdict, string> = {
  self_high_rework: '自评高分但用户打回',
  self_low_praise: '自评低分但用户认可',
  agree_feedback: '自评与反馈一致',
  no_self: '无自评分',
  no_feedback: '无用户反馈',
};

/** 偏差率告警阈（偏差行 / 有反馈行 ≥ 此值且样本 ≥ 下限 ⇒ emit 提案候选事件）。 */
export const EVAL_PAIR_DEVIATION_RATE = 0.5;
/** 偏差率告警最小样本（样本太少不说话——防一条偏差就把候选事件吵出来）。 */
export const EVAL_PAIR_MIN_SAMPLES = 3;

/** 反馈触发降权的连续打回阈值（与 S5 提案阈值同源同一常量——一把尺量两端）。 */
export const FEEDBACK_RETIRE_MIN_STREAK = FEEDBACK_REWORK_MIN_COUNT;

// ─────────────────────────────────────────────────────────────────────────────
// 事件发射器（`feedback-ingest.ts` 同范式：装配处注入，函数级 opts 优先；未注入如实上告）
// ─────────────────────────────────────────────────────────────────────────────

/** 评估域事件类型（与 `event-bus.ts` 的 EventType 同名——加 union 不加映射 ⇒ 不落库，两边都要加）。 */
export type EvalEventType =
  | 'self_evolve.dimensions_changed'
  | 'self_evolve.candidate'
  | 'self_evolve.feedback_demoted'
  | 'self_evolve.feedback_retire_candidate';

type EvalEventEmitter = (type: EvalEventType, data: Record<string, unknown>) => unknown;

let _evalEmitter: EvalEventEmitter | null = null;

/**
 * 注入评估域事件发射器（生产＝`index.ts` 传 `eventBus.emit`；rr 夹具同款注入真 EventStore）。
 *
 * ⚠ 未注入时函数照常写表/写台账，但评估域事件一行不落——调用方检查结果里的
 * `emitterMissing`，为 `true` 时如实补注（不假装留过痕）。
 */
export function setEvalEventEmitter(fn: EvalEventEmitter | null): void {
  _evalEmitter = fn;
}

// ─────────────────────────────────────────────────────────────────────────────
// 维度版本化事件（判据 3：维度变更事件可回放）
// ─────────────────────────────────────────────────────────────────────────────

/** 维度变更事件的数据形状（payload 逐字落 `wa_event_log`）。 */
export interface DimensionsChangedData {
  /** 维度注册表键（恒为 `eval-dimensions`——聚合根 id）。 */
  dimensionsKey: string;
  /** 变更后的评估维度版本。 */
  version: number;
  /** 变更前的版本（首次落基线时为 0）。 */
  fromVersion: number;
  /** 变更内容的一句话（如 `+reliability(失败率趋势/重试成本/打回率)`）。 */
  change: string;
  /** 变更后生效的完整维度注册表（含权重与生效区间——上屏可核，不必回读常量）。 */
  dimensions: readonly EvalDimensionSpec[];
  /** 变更时刻（ISO）。 */
  at: string;
}

/** `self_evolve.dimensions_changed` 的复算 SQL 原文（判据 5：版本事件可回查）。 */
export const DIMENSIONS_CHANGED_SQL =
  "SELECT payload FROM wa_event_log WHERE event_type = 'self_evolve.dimensions_changed' "
  + "ORDER BY id ASC";

/** 事件流里是否已有「指定版本」的维度变更记录（幂等判据：同版本只落一条）。 */
function hasDimensionsVersionEvent(db: Database.Database, version: number): boolean {
  try {
    const row = db
      .prepare(
        "SELECT 1 AS ok FROM wa_event_log WHERE event_type = 'self_evolve.dimensions_changed' "
        + "AND json_valid(payload) AND json_extract(payload, '$.version') = ? LIMIT 1",
      )
      .get(version) as { ok?: unknown } | undefined;
    return Number(row?.ok) === 1;
  } catch {
    return false;
  }
}

/**
 * 落**维度基线事件**（幂等）：事件流里还没有当前 `EVAL_DIMENSIONS_VERSION` 的记录时，
 * 落一条「0 → 当前版本」的变更事件。首次部署与 rr 各调一次，重复调不重复落。
 *
 * 为什么要有基线事件：版本常量只回答「现在是 v几」，事件流才回答「几时变的、变了什么」
 * ——评估体系循环演进（周易），演进史必须可回放（判据 3）。
 */
export function ensureDimensionsBaseline(
  db: Database.Database,
  opts: { emit?: EvalEventEmitter; now?: number } = {},
): { ok: boolean; emitted: boolean; version: number; emitterMissing: boolean } {
  const emit = opts.emit ?? _evalEmitter;
  const version = EVAL_DIMENSIONS_VERSION;
  if (hasDimensionsVersionEvent(db, version)) return { ok: true, emitted: false, version, emitterMissing: false };
  if (!emit) return { ok: true, emitted: false, version, emitterMissing: true };
  const data: DimensionsChangedData = {
    dimensionsKey: 'eval-dimensions',
    version,
    fromVersion: 0,
    change: `v${version}：+可靠性维度（失败率趋势/重试成本/打回率），与能力维度同表`,
    dimensions: EVAL_DIMENSIONS,
    at: new Date(Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now()).toISOString(),
  };
  try {
    emit('self_evolve.dimensions_changed', { ...data });
    return { ok: true, emitted: true, version, emitterMissing: false };
  } catch {
    return { ok: true, emitted: false, version, emitterMissing: true };
  }
}

/**
 * 落一次**版本升级**事件（幂等按新版本号；评估维度口径增/改时调用）。
 *
 * 与 `ensureDimensionsBaseline` 的差别：这是「尺改版」的显式记录（fromVersion > 0），
 * 基线是「首次记账」。两者共用同一事件类型与同一张事件流表——一套账，两种入账原因。
 */
export function recordDimensionsChanged(
  db: Database.Database,
  o: { toVersion: number; fromVersion?: number; change: string; now?: number; emit?: EvalEventEmitter },
): { ok: boolean; emitted: boolean; emitterMissing: boolean } {
  const emit = o.emit ?? _evalEmitter;
  const to = Math.max(1, Math.floor(Number(o.toVersion) || 0));
  if (to < 1) return { ok: false, emitted: false, emitterMissing: !emit };
  if (hasDimensionsVersionEvent(db, to)) return { ok: true, emitted: false, emitterMissing: !emit };
  if (!emit) return { ok: true, emitted: false, emitterMissing: true };
  const data: DimensionsChangedData = {
    dimensionsKey: 'eval-dimensions',
    version: to,
    fromVersion: Math.max(0, Math.floor(Number(o.fromVersion) || to - 1)),
    change: String(o.change ?? '').slice(0, 200),
    dimensions: EVAL_DIMENSIONS,
    at: new Date(Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now()).toISOString(),
  };
  try {
    emit('self_evolve.dimensions_changed', { ...data });
    return { ok: true, emitted: true, emitterMissing: false };
  } catch {
    return { ok: true, emitted: false, emitterMissing: true };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 双栏对照（判据 4：偏差入统计表 + 超阈值提案候选事件可查）
// ─────────────────────────────────────────────────────────────────────────────

/** 读数的一侧（quality-recompute 同款形状：缺侧如实 null，不补 0）。 */
interface SideReading {
  score: number | null;
  via: string | null;
}

/** 把库里的未知值归一成 0–100 分读数（与 `quality-recompute.qualityReadingOf` 同判据）。 */
function scoreOf(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 100 ? raw : null;
}

/** 双栏对照结果行（统计表行形状 + 判读人话，供调用方展示）。 */
export interface EvalPairRow {
  taskId: string;
  self: SideReading;
  engine: SideReading;
  userKind: 'rework' | 'praise' | null;
  feedbackRef: string;
  /** `self − engine`；任一缺 ⇒ null（quality-recompute 同口径：不补 0）。 */
  gap: number | null;
  verdict: EvalPairVerdict;
  verdictLabel: string;
  dimsVersion: number;
}

/** `self_evolve.candidate`（双栏偏差超阈值）事件的数据形状。 */
export interface EvalCandidateEventData {
  /** 候选键（聚合根 id；固定形状——同版本偏差候选幂等）。 */
  candidateKey: string;
  signal: 'eval_pair_deviation';
  dimsVersion: number;
  /** 有反馈样本的任务数。 */
  samples: number;
  /** 其中偏差行数（self_high_rework + self_low_praise）。 */
  deviations: number;
  /** 偏差率（deviations / samples；分母 0 ⇒ null，不编 0）。 */
  deviationRate: number | null;
  thresholds: { rate: number; minSamples: number; selfHigh: number; selfLow: number };
  at: string;
}

/** 双栏偏差候选事件的复算 SQL 原文（判据 4/5：跑一单后可查）。 */
export const EVAL_CANDIDATE_SQL =
  "SELECT payload FROM wa_event_log WHERE event_type = 'self_evolve.candidate' "
  + "AND json_extract(payload, '$.signal') = 'eval_pair_deviation' ORDER BY id ASC";

/** 双栏偏差候选事件的幂等判据（同版本已有候选事件 ⇒ 不再吵第二次）。 */
function hasEvalCandidateEvent(db: Database.Database, version: number): boolean {
  try {
    const row = db
      .prepare(
        "SELECT 1 AS ok FROM wa_event_log WHERE event_type = 'self_evolve.candidate' "
        + "AND json_valid(payload) AND json_extract(payload, '$.signal') = 'eval_pair_deviation' "
        + "AND json_extract(payload, '$.dimsVersion') = ? LIMIT 1",
      )
      .get(version) as { ok?: unknown } | undefined;
    return Number(row?.ok) === 1;
  } catch {
    return false;
  }
}

/**
 * 读任务的用户反馈（S5 管道的唯一事件真源，**只读**）。
 *
 * 返回该任务全部 `feedback.ingested` 事件（kind/ref/时刻，旧→新）。
 * IM 反馈（taskId 为空）在收集阶段就被排除——没有任务归属的反馈参与不了任务级双栏（不猜）。
 */
function feedbackEventsForTask(db: Database.Database, taskId: string): Array<{ eventId: string; kind: 'rework' | 'praise'; occurredAt: string }> {
  if (!taskId) return [];
  try {
    const rows = db
      .prepare(
        "SELECT event_id, payload, occurred_at FROM wa_event_log WHERE event_type = 'feedback.ingested' "
        + "AND json_valid(payload) AND json_extract(payload, '$.taskId') = ? ORDER BY id ASC",
      )
      .all(taskId) as Array<Record<string, unknown>>;
    const out: Array<{ eventId: string; kind: 'rework' | 'praise'; occurredAt: string }> = [];
    for (const r of rows) {
      let payload: Record<string, unknown> = {};
      try { payload = JSON.parse(String(r.payload ?? '{}')) as typeof payload; } catch { /* 坏载荷跳过 */ }
      const kind = String(payload.kind ?? '');
      if (kind !== 'rework' && kind !== 'praise') continue;
      out.push({ eventId: String(r.event_id ?? ''), kind, occurredAt: String(r.occurred_at ?? '') });
    }
    return out;
  } catch {
    return [];
  }
}

/** 读任务的引擎复算分（优先 `context_json.engine_quality`；再回落 `task.completed` 事件的非自评快照）。 */
function engineScoreForTask(db: Database.Database, taskId: string): SideReading {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
    const ctx = JSON.parse(String(row?.context_json ?? '{}')) as { engine_quality?: { score?: unknown; via?: unknown } };
    const eq = ctx.engine_quality;
    if (eq && typeof eq === 'object') {
      const sc = scoreOf(eq.score);
      const evia = typeof eq.via === 'string' && eq.via.trim() !== '' ? eq.via : null;
      // 只认 non-self via 的读数（与 quality-recompute 同一条来路判据：自评来路不冒充引擎分）。
      if (sc !== null && evia !== null && !isSelfAssessedQualityVia(evia)) return { score: sc, via: evia };
    }
  } catch { /* 读失败回落事件路 */ }
  try {
    const rows = db
      .prepare(
        "SELECT payload, occurred_at FROM wa_event_log WHERE event_type = 'task.completed' "
        + "AND json_valid(payload) AND aggregate_id = ? ORDER BY id DESC LIMIT 1",
      )
      .all(taskId) as Array<Record<string, unknown>>;
    for (const r of rows) {
      let payload: { quality?: { score?: unknown; via?: unknown } } = {};
      try { payload = JSON.parse(String(r.payload ?? '{}')) as typeof payload; } catch { continue; }
      const q = payload.quality;
      if (!q || typeof q !== 'object') continue;
      const score = scoreOf(q.score);
      if (score !== null) {
        const via = typeof q.via === 'string' && q.via.trim() !== '' ? q.via : null;
        // 引擎复算分 = 引擎给的快照；自评来路的快照不是引擎分（同一分不冒充两把尺）。
        return { score: via && isSelfAssessedQualityVia(via) ? null : score, via };
      }
    }
  } catch { /* 读失败 ⇒ null（如实缺侧） */ }
  return { score: null, via: null };
}

/**
 * 读账上自评分（**只读**；`completion_quality` 账 + `quality-label.isSelfAssessedQualityVia`
 * 判来路——quality-recompute 的真源口径，本模块不另设第二把尺）。
 */
function selfScoreForTask(db: Database.Database, taskId: string): SideReading {
  try {
    const row = db
      .prepare('SELECT context_json FROM wa_tasks WHERE id = ?')
      .get(taskId) as { context_json?: string | null } | undefined;
    const ctx = JSON.parse(String(row?.context_json ?? '{}')) as {
      completion_quality?: { score?: unknown; via?: unknown };
    };
    const q = ctx.completion_quality;
    if (!q || typeof q !== 'object') return { score: null, via: null };
    const score = scoreOf(q.score);
    const via = typeof q.via === 'string' && q.via.trim() !== '' ? q.via : null;
    return { score, via };
  } catch {
    return { score: null, via: null };
  }
}

/** 判读（本模块唯一口径；只述关系不判谁错——背离本身就是要暴露的事实）。 */
function evalPairVerdictOf(self: SideReading, userKind: 'rework' | 'praise' | null): EvalPairVerdict {
  if (self.score === null) return 'no_self';
  if (userKind === null) return 'no_feedback';
  const isSelfAssessed = !self.via || isSelfAssessedQualityVia(self.via);
  if (!isSelfAssessed) return 'agree_feedback'; // 账上的分已是引擎分的任务，本行只记账不判偏差
  if (self.score >= EVAL_PAIR_SELF_HIGH && userKind === 'rework') return 'self_high_rework';
  if (self.score <= EVAL_PAIR_SELF_LOW && userKind === 'praise') return 'self_low_praise';
  return 'agree_feedback';
}

/**
 * 双栏对照主入口：自评 vs 用户反馈，逐任务×反馈落统计表；偏差率超阈值 emit 提案候选事件。
 *
 * 幂等：`(task_id, feedback_ref)` 唯一索引——重复跑不重复落行；候选事件同版本只落一条。
 *
 * 覆盖面：**只对账「有自评分的任务」**（自评缺失的任务没有可对照的第一栏，
 * 强行落行只会把「没打分」算成偏差——如实不在对照面内）。
 */
export function reconcileQualityPairFeedback(
  db: Database.Database,
  opts: { emit?: EvalEventEmitter; now?: number } = {},
): {
  ok: boolean;
  rows: number;
  inserted: number;
  deviations: number;
  withFeedback: number;
  deviationRate: number | null;
  candidateEmitted: boolean;
  emitterMissing: boolean;
} {
  ensureEvalPairTable(db);
  const emit = opts.emit ?? _evalEmitter;
  const nowIso = new Date(Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now()).toISOString();
  const result = { ok: true, rows: 0, inserted: 0, deviations: 0, withFeedback: 0, deviationRate: null as number | null, candidateEmitted: false, emitterMissing: !emit };

  // 对照面：有自评分的任务（账 = `completion_quality` 单槽）。
  let tasks: Array<{ id: string }> = [];
  try {
    tasks = db
      .prepare(
        "SELECT id FROM wa_tasks WHERE json_valid(context_json) "
        + "AND json_extract(context_json, '$.completion_quality.score') IS NOT NULL",
      )
      .all() as Array<{ id: string }>;
  } catch {
    result.ok = false;
    return result;
  }
  result.rows = tasks.length;

  const insert = db.prepare(
    "INSERT OR IGNORE INTO wa_eval_pair_stats (id, task_id, self_score, self_via, engine_score, engine_via, user_kind, feedback_ref, gap, verdict, dims_version, created_at) "
    + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );

  for (const t of tasks) {
    const taskId = String(t.id ?? '');
    if (!taskId) continue;
    const self = selfScoreForTask(db, taskId);
    if (self.score === null) continue; // 双保险：账面 JSON 有效但分数不可读 ⇒ 不入对照面
    const engine = engineScoreForTask(db, taskId);
    const feedbacks = feedbackEventsForTask(db, taskId);
    const userKind: 'rework' | 'praise' | null = feedbacks.length
      ? (feedbacks.some((f) => f.kind === 'rework') ? 'rework' : 'praise')
      : null;
    if (userKind !== null) result.withFeedback += 1;
    const verdict = evalPairVerdictOf(self, userKind);
    if (verdict === 'self_high_rework' || verdict === 'self_low_praise') result.deviations += 1;
    // 每条反馈一行（多条反馈的偏差任务逐行可查）；无反馈的任务也落一行 no_feedback（覆盖率可算）。
    const refs = feedbacks.length ? feedbacks.map((f) => `feedback:${f.eventId}`) : ['feedback:none'];
    for (const ref of refs) {
      const gap = self.score !== null && engine.score !== null ? self.score - engine.score : null;
      const id = randomUUID();
      const r = insert.run(
        id, taskId, self.score, self.via, engine.score, engine.via, userKind, ref, gap, verdict, EVAL_DIMENSIONS_VERSION, nowIso,
      );
      if (Number(r.changes) > 0) result.inserted += 1;
    }
  }

  if (result.withFeedback >= EVAL_PAIR_MIN_SAMPLES) {
    result.deviationRate = result.deviations / result.withFeedback;
  }
  // 超阈值 → 提案候选事件（幂等：同版本已有候选不再 emit；本模块不产提案——产提案是 scan 的事）。
  if (
    result.deviationRate !== null
    && result.deviationRate >= EVAL_PAIR_DEVIATION_RATE
    && !hasEvalCandidateEvent(db, EVAL_DIMENSIONS_VERSION)
  ) {
    if (!emit) {
      result.emitterMissing = true;
    } else {
      const data: EvalCandidateEventData = {
        candidateKey: `eval_pair_deviation_v${EVAL_DIMENSIONS_VERSION}`,
        signal: 'eval_pair_deviation',
        dimsVersion: EVAL_DIMENSIONS_VERSION,
        samples: result.withFeedback,
        deviations: result.deviations,
        deviationRate: result.deviationRate,
        thresholds: { rate: EVAL_PAIR_DEVIATION_RATE, minSamples: EVAL_PAIR_MIN_SAMPLES, selfHigh: EVAL_PAIR_SELF_HIGH, selfLow: EVAL_PAIR_SELF_LOW },
        at: nowIso,
      };
      try {
        emit('self_evolve.candidate', { ...data });
        result.candidateEmitted = true;
        result.emitterMissing = false;
      } catch {
        result.emitterMissing = true;
      }
    }
  }
  return result;
}

/** 双栏统计表的复算 SQL 原文（判据 5：偏差可查）。 */
export const EVAL_PAIR_STATS_SQL =
  'SELECT task_id, self_score, engine_score, user_kind, verdict, dims_version, created_at '
  + 'FROM wa_eval_pair_stats WHERE verdict IN (\'self_high_rework\',\'self_low_praise\') ORDER BY id ASC';

// ─────────────────────────────────────────────────────────────────────────────
// 反馈触发的降权 / 退役候选（判据 6：退役事件与触发反馈可关联；复用既有终态零新枚举）
// ─────────────────────────────────────────────────────────────────────────────

/** 一条规则的反馈触发判定结论（只读结论；动作在 `runFeedbackTriggeredRetireScan`）。 */
export interface FeedbackRetireCandidate {
  proposalId: string;
  kind: 'rule';
  target: string;
  status: string;
  /** 信号键：denial 规则 = `denyKind`；feedback_rework 任务规则 = `rework_task:<taskId8>`；说不出键 ⇒ 空串。 */
  signalKey: string;
  /** 规则生效后的连续打回反馈数（streak）。 */
  streak: number;
  /** 触发反馈的事件 id 列表（与 `feedback.ingested` 行可 JOIN——判据 6 的关联键）。 */
  triggerFeedbackIds: string[];
  /** 建议动作：applied → demote；quarantined → retire_candidate。 */
  suggestedAction: 'demote' | 'retire_candidate';
}

/** 扫描/执行结果。 */
export interface FeedbackRetireScan {
  scanned: number;
  candidates: FeedbackRetireCandidate[];
  /** 实际执行的写动作（apply=false 时为空）。 */
  demoted: Array<{ proposalId: string; detail: string }>;
  retireCandidateEmitted: string[];
  skipped: Array<{ proposalId: string; reason: string }>;
  emitterMissing: boolean;
}

/** `self_evolve.feedback_demoted` / `feedback_retire_candidate` 事件的复算 SQL 原文（判据 6）。 */
export const FEEDBACK_RETIRE_EVENTS_SQL =
  "SELECT e.event_type, json_extract(e.payload, '$.proposalId') AS proposal_id, "
  + "json_extract(e.payload, '$.triggerFeedbackIds') AS feedback_ids, e.occurred_at, p.status "
  + "FROM wa_event_log e LEFT JOIN wa_self_evolve_proposals p ON p.id = json_extract(e.payload, '$.proposalId') "
  + "WHERE e.event_type IN ('self_evolve.feedback_demoted','self_evolve.feedback_retire_candidate') ORDER BY e.id ASC";

/** 同提案同事件的幂等判据（事件流里已有 ⇒ 不重复降权/不重复吵候选）。 */
function hasFeedbackRetireEvent(db: Database.Database, eventType: string, proposalId: string): boolean {
  try {
    const row = db
      .prepare(
        "SELECT 1 AS ok FROM wa_event_log WHERE event_type = ? "
        + "AND json_valid(payload) AND json_extract(payload, '$.proposalId') = ? LIMIT 1",
      )
      .get(eventType, proposalId) as { ok?: unknown } | undefined;
    return Number(row?.ok) === 1;
  } catch {
    return false;
  }
}

/**
 * 规则生效后的连续打回证据（只读；两条口径，键说不出 ⇒ 空证据不猜）：
 *
 *   · **denial 规则**（`payload.denyKind` 存在）：该 denyKind 在运行证据里命中的任务
 *     （`wa_task_runtime_evidence.deny_reason LIKE 'deny_kind=<kind>;%`）中，规则生效时刻
 *     （`decided_at`——台账「生效时刻」真源，缺则 `quarantine_at`）之后被用户打回
 *     （S5 `feedback.ingested` kind='rework'）的条数——规则生效了，用户还在它的地盘上打回，
 *     就是「规则没治住」的直接证据；
 *   · **feedback_rework 任务规则**（`payload.signal='feedback_rework'` 且带 taskId8）：
 *     同一任务在规则生效时刻之后的新打回条数——规则就是为它产的，打回还在继续 = 规则没用。
 */
function feedbackStreakForProposal(
  db: Database.Database,
  row: { id: string; payload_json: unknown; decided_at: unknown; quarantine_at: unknown },
): { signalKey: string; streak: number; feedbackIds: string[] } {
  let payload: Record<string, unknown> = {};
  try { payload = JSON.parse(String(row.payload_json ?? '{}')) as typeof payload; } catch { /* 坏载荷 ⇒ 键为空 */ }
  const sinceRaw = String(row.decided_at ?? row.quarantine_at ?? '').trim();
  const denyKind = typeof payload.denyKind === 'string' ? payload.denyKind.trim() : '';
  const taskId8 = typeof payload.taskId8 === 'string' ? payload.taskId8.trim() : '';
  const isFeedbackReworkSignal = String(payload.signal ?? '') === 'feedback_rework';

  try {
    if (denyKind) {
      const rows = db
        .prepare(
          "SELECT e.event_id FROM wa_event_log e WHERE e.event_type = 'feedback.ingested' "
          + "AND json_valid(e.payload) AND json_extract(e.payload, '$.kind') = 'rework' "
          + "AND json_extract(e.payload, '$.taskId') <> '' "
          + "AND json_extract(e.payload, '$.taskId') IN ( "
          + "  SELECT DISTINCT task_id FROM wa_task_runtime_evidence "
          + "  WHERE deny_reason LIKE 'deny_kind=' || ? || ';%' ) "
          + "AND datetime(e.occurred_at) >= datetime(COALESCE(NULLIF(?,''), '1970-01-01')) "
          + "ORDER BY e.id ASC",
        )
        .all(denyKind, sinceRaw) as Array<{ event_id?: unknown }>;
      return {
        signalKey: `deny_kind:${denyKind}`,
        streak: rows.length,
        feedbackIds: rows.map((r) => String(r.event_id ?? '')).filter(Boolean),
      };
    }
    if (isFeedbackReworkSignal && taskId8) {
      const rows = db
        .prepare(
          "SELECT e.event_id FROM wa_event_log e WHERE e.event_type = 'feedback.ingested' "
          + "AND json_valid(e.payload) AND json_extract(e.payload, '$.kind') = 'rework' "
          + "AND substr(json_extract(e.payload, '$.taskId'), 1, 8) = ? "
          + "AND datetime(e.occurred_at) >= datetime(COALESCE(NULLIF(?,''), '1970-01-01')) "
          + "ORDER BY e.id ASC",
        )
        .all(taskId8, sinceRaw) as Array<{ event_id?: unknown }>;
      return {
        signalKey: `rework_task:${taskId8}`,
        streak: rows.length,
        feedbackIds: rows.map((r) => String(r.event_id ?? '')).filter(Boolean),
      };
    }
  } catch {
    return { signalKey: denyKind ? `deny_kind:${denyKind}` : '', streak: 0, feedbackIds: [] };
  }
  // 键说不出（IM 词面规则 / 非 denial 非 feedback_rework 的规则）：如实 0 证据，不猜。
  return { signalKey: '', streak: 0, feedbackIds: [] };
}

/**
 * 反馈触发的降权/退役候选——**一轮扫描，两段动作**（大野耐一：异常即停，绝不让坏件流到下一道工序）：
 *
 *   · `applied` 规则 streak ≥ N → 自动**降权**：复用 `quarantineProposal`（既有隔离路径，
 *     by='system:auto'——写设置回滚点、停效、可 `release` 解除，**不新增任何状态枚举**）
 *     + emit `self_evolve.feedback_demoted`（payload.proposalId + triggerFeedbackIds——
 *     降权事件与触发它的反馈行可 SQL 关联）；
 *   · `quarantined` 规则 streak ≥ N（反馈还在继续）→ emit `self_evolve.feedback_retire_candidate`
 *     （**建议**退役）；真正落 `retired` 终态由人工确认走既有 `retireProposal`（它对自动
 *     写入人拒绝是设计使然——退役只能由人拍板，本模块绝不代签）。
 *
 * 幂等：同提案同事件类型只落一条事件（事件流查重）；已降权的规则下一轮自然走退役候选段。
 * `apply=false` 只预演（不写台账、不 emit）。
 */
export function runFeedbackTriggeredRetireScan(
  db: Database.Database,
  opts: { now?: number; apply?: boolean; minStreak?: number; emit?: EvalEventEmitter } = {},
): FeedbackRetireScan {
  const emit = opts.emit ?? _evalEmitter;
  const apply = opts.apply !== false;
  const minStreak = Math.max(1, Math.floor(Number(opts.minStreak) || FEEDBACK_RETIRE_MIN_STREAK));
  const scan: FeedbackRetireScan = { scanned: 0, candidates: [], demoted: [], retireCandidateEmitted: [], skipped: [], emitterMissing: !emit };

  let rows: Array<Record<string, unknown>> = [];
  try {
    ensureEvalPairTable(db); // 顺手保证统计表在位（本模块的两张账一起维护）
    rows = db
      .prepare(
        "SELECT id, target, status, payload_json, decided_at, quarantine_at FROM wa_self_evolve_proposals "
        + "WHERE kind = 'rule' AND status IN ('applied','quarantined') ORDER BY id ASC",
      )
      .all() as Array<Record<string, unknown>>;
  } catch (err) {
    scan.skipped.push({ proposalId: '', reason: `read_failed: ${String(err)}` });
    return scan;
  }
  scan.scanned = rows.length;

  for (const r of rows) {
    const id = String(r.id ?? '');
    const status = String(r.status ?? '');
    if (!id) continue;
    const hit = feedbackStreakForProposal(db, {
      id,
      payload_json: r.payload_json,
      decided_at: r.decided_at,
      quarantine_at: r.quarantine_at,
    });
    if (!hit.signalKey) {
      scan.skipped.push({ proposalId: id, reason: 'no_signal_key' });
      continue;
    }
    if (hit.streak < minStreak) {
      scan.skipped.push({ proposalId: id, reason: `below_threshold:${hit.streak}/${minStreak}` });
      continue;
    }
    const candidate: FeedbackRetireCandidate = {
      proposalId: id,
      kind: 'rule',
      target: String(r.target ?? ''),
      status,
      signalKey: hit.signalKey,
      streak: hit.streak,
      triggerFeedbackIds: hit.feedbackIds,
      suggestedAction: status === 'applied' ? 'demote' : 'retire_candidate',
    };
    scan.candidates.push(candidate);
    if (!apply) continue;

    if (status === 'applied') {
      // 降权：复用既有隔离路径（回滚点/停效/release 全由既有实现负责，本模块零状态机代码）。
      let res: DecideResult;
      try {
        res = quarantineProposal(db, {
          id,
          by: 'system:auto',
          reason: `反馈触发降权：规则生效后其管辖信号被用户连续打回 ${hit.streak} 次（阈值 ${minStreak}；反馈 ${hit.feedbackIds.length} 条可回查）`,
        });
      } catch (err) {
        scan.skipped.push({ proposalId: id, reason: `quarantine_failed: ${String(err)}` });
        continue;
      }
      if (res.ok) {
        scan.demoted.push({ proposalId: id, detail: String(res.detail ?? '') });
        if (!hasFeedbackRetireEvent(db, 'self_evolve.feedback_demoted', id)) {
          if (emit) {
            try {
              emit('self_evolve.feedback_demoted', {
                proposalId: id,
                target: candidate.target,
                signalKey: hit.signalKey,
                streak: hit.streak,
                minStreak,
                triggerFeedbackIds: hit.feedbackIds,
                at: new Date(Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now()).toISOString(),
              });
            } catch { /* 事件失败不回滚降权（台账是真源），结果如实可见 */ }
          }
        }
      } else {
        scan.skipped.push({ proposalId: id, reason: `quarantine_rejected:${res.reason}` });
      }
      continue;
    }

    // 已隔离 + 反馈继续 ⇒ 退役候选（建议；真正退役由人工确认走既有 retireProposal）。
    if (!hasFeedbackRetireEvent(db, 'self_evolve.feedback_retire_candidate', id)) {
      scan.retireCandidateEmitted.push(id);
      if (emit) {
        try {
          emit('self_evolve.feedback_retire_candidate', {
            proposalId: id,
            target: candidate.target,
            signalKey: hit.signalKey,
            streak: hit.streak,
            minStreak,
            triggerFeedbackIds: hit.feedbackIds,
            suggestConfirmRetire: true,
            at: new Date(Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now()).toISOString(),
          });
        } catch { /* 事件失败不阻断扫描（候选清单在返回值里如实可见） */ }
      }
    }
  }
  return scan;
}
