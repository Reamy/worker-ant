/**
 * zx_20261018_3 批一（维特根斯坦·意义即用法 / 管子·度量衡）: **注入账的读者**。
 *
 * 病根：`wa_context_injections` 早已把每次注入记成明细账，但 `source='memory'` 的行**全仓无人读**
 * ——账写了、没读者，等于没写。本模块给记忆页和 rr 一个统一的读口：
 *   · `injected`        = 注入行数（记忆·次；同一任务重复注入按唯一键只留一行，与写口同尺）
 *   · `distinctMemories`= 被注入过的**不同记忆**条数
 *   · `usedTimes`       = 这些记忆的 `use_count` 之和（**主动引用**，与注入分账）
 *   · 结局三态           = completed / failed / pending（由 `backfillInjectionOutcomes` 回填）
 *
 * zx_20261101_2 M5（管子·度量衡）：再把「值不值」变成可算的数——
 *   · `charsInjected` = 注入字符数之和（`SUM(chars)`；记忆行按写入规则封顶 300 字/条）
 *   · `hitRate`       = `usedTimes / distinctMemories`（每条被注入的记忆平均被主动引用了多少次；
 *                       0 条被注入时记 0，不除零）
 *   · `failedShare`   = 落进失败任务的注入行 / 总注入行（"注入了但任务没成"的占比）
 *   · `wasteChars`    = 失败结局对应行的字符数之和（"白注了"的字数）
 *
 * 口径与 `knowledgeInjectionStats` 对称：都按 `task_id` 归到项目；本函数只看 `source='memory'`。
 * 纯 SQL、零 electron 依赖（rr 直跑）。
 */
import type Database from 'better-sqlite3';
import { INJECTION_SOURCES, injectionSourceLabel } from './injection-sources.js';
import { teamFeatureRefusal } from './team-gate.js';
import type { ResolveLicenseOpts } from './license.js';
// zx_20261206_2 §9 S4（R2 / D1）: 回执效果账直引 `memory-feedback.ts` 的**同一份**裁决与词表
//   （模式判据 / 冷静期 / 7 天闸 / 降权算式都只在那处定义，本文件不复制第二份）。
import {
  MEMORY_FEEDBACK_TABLE, FEEDBACK_GATE_DAYS, memoryFeedbackMode, feedbackAdjustment,
  type MemoryFeedbackMode, type MemoryFeedbackRecord,
} from './memory-feedback.js';
// zx_20261218_12 S1「任务记忆回执」：截断尺 / 返回形状 / 回执姿态纯判据同出零依赖 `memory-receipt.ts`
//   （renderer 与 main 共用同一份，不在这里另写一套截断或状态判断）。
import {
  memoryExcerptOf, TASK_INJECTED_MEMORY_DEFAULT_LIMIT,
  type InjectedMemoryItem, type TaskInjectedMemories,
} from './memory-receipt.js';
// zx_20261218_12 S2「记忆回执效果上屏」：最近回执时刻的比较用**库里同一份**时刻解析
//   （`dbTimeMs` 已在 memory-decay.ts 一处真源，本文件不另写一份日期解析）。
import { dbTimeMs } from './memory-decay.js';
export {
  MEMORY_RECEIPT_STATUSES, isTaskMemoryReceiptStatus,
  INJECTED_MEMORY_EXCERPT_MAX, TASK_INJECTED_MEMORY_DEFAULT_LIMIT,
  memoryExcerptOf,
  type InjectedMemoryItem, type TaskInjectedMemories,
} from './memory-receipt.js';

export interface MemoryInjectionStats {
  /** 注入行数（记忆·次）。 */
  injected: number;
  /** 被注入过的不同记忆条数。 */
  distinctMemories: number;
  /** 这些记忆的主动引用次数之和（`use_count`）。 */
  usedTimes: number;
  completed: number;
  failed: number;
  pending: number;
  /** zx_20261101_2 M5：注入字符数之和（`SUM(chars)`）。 */
  charsInjected: number;
  /** `usedTimes / distinctMemories`（0..∞；无注入记录时 0）。 */
  hitRate: number;
  /** 失败任务的注入行 / 总注入行（0..1；无注入记录时 0）。 */
  failedShare: number;
  /** 失败结局对应行的字符数之和（白注入的字数）。 */
  wasteChars: number;
}

type ReadDb = Pick<Database.Database, 'prepare'>;

export function memoryInjectionStats(db: ReadDb, projectId?: string): MemoryInjectionStats {
  const scope = projectId ? 't.project_id = ? AND ' : '';
  const params = projectId ? [projectId] : [];

  const outcomes = db.prepare(
    `SELECT ci.outcome AS outcome, COUNT(*) AS cnt
       FROM wa_context_injections ci
       JOIN wa_tasks t ON t.id = ci.task_id
      WHERE ${scope}ci.source = 'memory'
      GROUP BY ci.outcome`,
  ).all(...params) as Array<{ outcome: string | null; cnt: number }>;

  const distinct = db.prepare(
    `SELECT COUNT(DISTINCT ci.ref_id) AS n
       FROM wa_context_injections ci
       JOIN wa_tasks t ON t.id = ci.task_id
      WHERE ${scope}ci.source = 'memory'`,
  ).get(...params) as { n: number } | undefined;

  const used = db.prepare(
    `SELECT COALESCE(SUM(m.use_count), 0) AS n
       FROM (SELECT DISTINCT ci.ref_id AS id
               FROM wa_context_injections ci
               JOIN wa_tasks t ON t.id = ci.task_id
              WHERE ${scope}ci.source = 'memory') x
       JOIN wa_memories m ON m.id = x.id`,
  ).get(...params) as { n: number } | undefined;

  const chars = db.prepare(
    `SELECT COALESCE(SUM(ci.chars), 0) AS total,
            COALESCE(SUM(CASE WHEN ci.outcome = 'failed' THEN ci.chars ELSE 0 END), 0) AS waste
       FROM wa_context_injections ci
       JOIN wa_tasks t ON t.id = ci.task_id
      WHERE ${scope}ci.source = 'memory'`,
  ).get(...params) as { total: number; waste: number } | undefined;

  const stats: MemoryInjectionStats = {
    injected: 0,
    distinctMemories: Number(distinct?.n) || 0,
    usedTimes: Number(used?.n) || 0,
    completed: 0,
    failed: 0,
    pending: 0,
    charsInjected: Number(chars?.total) || 0,
    hitRate: 0,
    failedShare: 0,
    wasteChars: Number(chars?.waste) || 0,
  };
  for (const r of outcomes) {
    const n = Number(r.cnt) || 0;
    stats.injected += n;
    if (r.outcome === 'completed') stats.completed += n;
    else if (r.outcome === 'failed') stats.failed += n;
    else stats.pending += n;
  }
  if (stats.distinctMemories > 0) stats.hitRate = stats.usedTimes / stats.distinctMemories;
  if (stats.injected > 0) stats.failedShare = stats.failed / stats.injected;
  return stats;
}

/* ════════════════════════════════════════════════════════════════════════════
 * zx_20261107_1 B4（管子·度量衡 / 夏克特·来源标注）: **注入 ROI 的只读读口**
 *
 * 此前每个来源各有一个窄读口（memory / knowledge / knowledge_card / domain_pack / project_profile），
 * 拼不成一张「注入了什么、成了没有、白注多少」的总账。本段只做一件事：把同一本
 * `wa_context_injections` 按**来源**与**任务**两个切面摊开，**只读**——
 * 不自动降权、不删记忆、不改写任何行（账是事实，不是待优化的队列）。
 *
 * 档位：来源合计**全档可看**；每任务明细归 Team「审计视图」（复用 `audit_view` 软闸）。
 * 锁定 ⇒ 明细**先闸后读**（零查询），如实回拒因，不是"查完再藏起来"。
 * 词表外历史来源不丢弃：如实以原始 `source` 上屏。
 * ════════════════════════════════════════════════════════════════════════════ */

/** 单一来源的 ROI 一行（`source` 为词表键或历史原值）。 */
export interface InjectionSourceRoi {
  source: string;
  label: string;
  injections: number;
  chars: number;
  estTokens: number;
  completed: number;
  failed: number;
  pending: number;
  /** 落进失败任务的字数（"白注了"）。 */
  wasteChars: number;
  /** `completed / (completed + failed)`；无已结算行 ⇒ 0（不除零，`pending` 自己会说话）。 */
  successRate: number;
}

export interface InjectionRoiSummary {
  projectId: string | null;
  /** 词表五源**固定顺序**（无行的也如实给 0）+ 词表外历史来源（按名排序）。 */
  sources: InjectionSourceRoi[];
  totals: InjectionSourceRoi;
}

/** 单任务明细（按来源再拆一次；只列真有的来源）。 */
export interface InjectionTaskRoi {
  taskId: string;
  title: string;
  status: string;
  injections: number;
  chars: number;
  estTokens: number;
  completed: number;
  failed: number;
  pending: number;
  wasteChars: number;
  lastAt: string;
  bySource: Array<{
    source: string;
    label: string;
    injections: number;
    chars: number;
    completed: number;
    failed: number;
  }>;
}

export interface InjectionTaskDetail {
  rows: InjectionTaskRoi[];
  /** 命中 `limit` 且还有更多 ⇒ true（界面如实说"还有更多"，不静默截断）。 */
  truncated: boolean;
}

export interface InjectionRoiView {
  summary: InjectionRoiSummary;
  detail: { unlocked: boolean; refusal: string; rows: InjectionTaskRoi[]; truncated: boolean };
}

/** 明细默认条数：够一屏；上限 200（不让一次读拖垮界面）。 */
export const INJECTION_DETAIL_DEFAULT_LIMIT = 50;
export const INJECTION_DETAIL_MAX_LIMIT = 200;

interface SourceAggRow {
  source: string;
  n: number;
  chars: number | null;
  tokens: number | null;
  completed: number | null;
  failed: number | null;
  pending: number | null;
  waste: number | null;
}

function roiRow(source: string, r: Partial<SourceAggRow> | undefined): InjectionSourceRoi {
  const completed = Number(r?.completed) || 0;
  const failed = Number(r?.failed) || 0;
  const settled = completed + failed;
  return {
    source,
    label: injectionSourceLabel(source),
    injections: Number(r?.n) || 0,
    chars: Number(r?.chars) || 0,
    estTokens: Number(r?.tokens) || 0,
    completed,
    failed,
    pending: Number(r?.pending) || 0,
    wasteChars: Number(r?.waste) || 0,
    successRate: settled > 0 ? completed / settled : 0,
  };
}

/** 按来源摊开合计账（全档可看）。`projectId` 缺省＝全库口径（与 `memoryInjectionStats` 同归法）。 */
export function injectionRoiSummary(db: ReadDb, projectId?: string): InjectionRoiSummary {
  const scope = projectId ? 't.project_id = ? AND ' : '';
  const params = projectId ? [projectId] : [];
  const rows = db.prepare(
    `SELECT ci.source AS source,
            COUNT(*) AS n,
            COALESCE(SUM(ci.chars), 0) AS chars,
            COALESCE(SUM(ci.est_tokens), 0) AS tokens,
            SUM(CASE WHEN ci.outcome = 'completed' THEN 1 ELSE 0 END) AS completed,
            SUM(CASE WHEN ci.outcome = 'failed' THEN 1 ELSE 0 END) AS failed,
            SUM(CASE WHEN ci.outcome NOT IN ('completed', 'failed') THEN 1 ELSE 0 END) AS pending,
            COALESCE(SUM(CASE WHEN ci.outcome = 'failed' THEN ci.chars ELSE 0 END), 0) AS waste
       FROM wa_context_injections ci
       JOIN wa_tasks t ON t.id = ci.task_id
      WHERE ${scope}1 = 1
      GROUP BY ci.source`,
  ).all(...params) as SourceAggRow[];

  const byKey = new Map<string, SourceAggRow>();
  for (const r of rows) byKey.set(String(r.source ?? ''), r);

  const sources: InjectionSourceRoi[] = INJECTION_SOURCES.map((s) => roiRow(s, byKey.get(s)));
  const extras = [...byKey.keys()]
    .filter((s) => !(INJECTION_SOURCES as readonly string[]).includes(s))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const s of extras) sources.push(roiRow(s, byKey.get(s)));

  // 合计按**全部**行算（含词表外），逐项相加与 SQL 同值——两处不一致即为读坏。
  const totals = roiRow('*', rows.reduce<Partial<SourceAggRow>>((acc, r) => ({
    n: (acc.n ?? 0) + (Number(r.n) || 0),
    chars: (acc.chars ?? 0) + (Number(r.chars) || 0),
    tokens: (acc.tokens ?? 0) + (Number(r.tokens) || 0),
    completed: (acc.completed ?? 0) + (Number(r.completed) || 0),
    failed: (acc.failed ?? 0) + (Number(r.failed) || 0),
    pending: (acc.pending ?? 0) + (Number(r.pending) || 0),
    waste: (acc.waste ?? 0) + (Number(r.waste) || 0),
  }), {}));
  totals.label = '合计';

  return { projectId: projectId ?? null, sources, totals };
}

/**
 * 每任务明细（Team 审计视图）。按最后更新时间倒序；`limit` 有界，多出的如实标 `truncated`。
 * **只读**：全程 SELECT。
 */
export function injectionTaskDetail(db: ReadDb, projectId?: string, limit?: number): InjectionTaskDetail {
  const cap = Math.min(
    INJECTION_DETAIL_MAX_LIMIT,
    Math.max(1, Number.isFinite(limit) ? Math.floor(Number(limit)) : INJECTION_DETAIL_DEFAULT_LIMIT),
  );
  const scope = projectId ? 't.project_id = ? AND ' : '';
  const params = projectId ? [projectId] : [];
  const heads = db.prepare(
    `SELECT ci.task_id AS task_id,
            t.title AS title,
            t.status AS status,
            COUNT(*) AS n,
            COALESCE(SUM(ci.chars), 0) AS chars,
            COALESCE(SUM(ci.est_tokens), 0) AS tokens,
            SUM(CASE WHEN ci.outcome = 'completed' THEN 1 ELSE 0 END) AS completed,
            SUM(CASE WHEN ci.outcome = 'failed' THEN 1 ELSE 0 END) AS failed,
            SUM(CASE WHEN ci.outcome NOT IN ('completed', 'failed') THEN 1 ELSE 0 END) AS pending,
            COALESCE(SUM(CASE WHEN ci.outcome = 'failed' THEN ci.chars ELSE 0 END), 0) AS waste,
            MAX(ci.updated_at) AS last_at
       FROM wa_context_injections ci
       JOIN wa_tasks t ON t.id = ci.task_id
      WHERE ${scope}1 = 1
      GROUP BY ci.task_id
      ORDER BY last_at DESC, ci.task_id
      LIMIT ?`,
  ).all(...params, cap + 1) as Array<SourceAggRow & { task_id: string; title: string | null; status: string | null; last_at: string | null }>;

  const truncated = heads.length > cap;
  const kept = truncated ? heads.slice(0, cap) : heads;
  const rows: InjectionTaskRoi[] = kept.map((h) => ({
    taskId: String(h.task_id ?? ''),
    title: String(h.title ?? ''),
    status: String(h.status ?? ''),
    injections: Number(h.n) || 0,
    chars: Number(h.chars) || 0,
    estTokens: Number(h.tokens) || 0,
    completed: Number(h.completed) || 0,
    failed: Number(h.failed) || 0,
    pending: Number(h.pending) || 0,
    wasteChars: Number(h.waste) || 0,
    lastAt: String(h.last_at ?? ''),
    bySource: [],
  }));

  if (rows.length > 0) {
    const places = rows.map(() => '?').join(', ');
    const parts = db.prepare(
      `SELECT ci.task_id AS task_id,
              ci.source AS source,
              COUNT(*) AS n,
              COALESCE(SUM(ci.chars), 0) AS chars,
              SUM(CASE WHEN ci.outcome = 'completed' THEN 1 ELSE 0 END) AS completed,
              SUM(CASE WHEN ci.outcome = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM wa_context_injections ci
        WHERE ci.task_id IN (${places})
        GROUP BY ci.task_id, ci.source
        ORDER BY ci.source`,
    ).all(...rows.map((r) => r.taskId)) as Array<{ task_id: string; source: string; n: number; chars: number | null; completed: number | null; failed: number | null }>;
    const byTask = new Map(rows.map((r) => [r.taskId, r]));
    for (const p of parts) {
      const row = byTask.get(String(p.task_id ?? ''));
      if (!row) continue;
      row.bySource.push({
        source: String(p.source ?? ''),
        label: injectionSourceLabel(String(p.source ?? '')),
        injections: Number(p.n) || 0,
        chars: Number(p.chars) || 0,
        completed: Number(p.completed) || 0,
        failed: Number(p.failed) || 0,
      });
    }
  }

  return { rows, truncated };
}

/**
 * 面板唯一读口：合计账全档可看；每任务明细**先过 Team 审计视图闸，再**查库。
 * `opts` 只把 `now`/`fingerprint` 等验签参数透传给档位判定；`limit` 不参与闸。
 */
export function injectionRoi(
  db: ReadDb,
  licDb: ReadDb | null | undefined,
  projectId?: string,
  opts: ResolveLicenseOpts & { limit?: number } = {},
): InjectionRoiView {
  const summary = injectionRoiSummary(db, projectId);
  const { limit, ...licOpts } = opts;
  const refusal = teamFeatureRefusal(licDb, 'audit_view', licOpts);
  if (refusal) {
    return { summary, detail: { unlocked: false, refusal, rows: [], truncated: false } };
  }
  const detail = injectionTaskDetail(db, projectId, limit);
  return { summary, detail: { unlocked: true, refusal: '', rows: detail.rows, truncated: detail.truncated } };
}

/* ════════════════════════════════════════════════════════════════════════════
 * zx_20261206_2 §9 S4（R2 / D1）: **回执转正的效果账**（只读）
 *
 * 改前：回执只写独立表，注入侧三件事（强度 / 排序 / 下次是否注入）**都不变**——账上只有\"点了几次\"，
 * 没有\"因此少注了几条\"。本段把同一本 `wa_memory_feedback` 按**记忆**归集，再走 `feedbackAdjustment`
 * 同一份裁决：得到\"此刻被硬闸拦下的有几条、被净负降权的有几条\"。
 * ⚠ 只读：不改权重、不改注入、不删记忆（账是事实，不是待执行的队列）。
 * ════════════════════════════════════════════════════════════════════════════ */

export interface MemoryFeedbackEffect {
  /** 当前生效的模式（`on` / `shadow` / `off`；脏值已在读断言里回落 `shadow`）。 */
  mode: MemoryFeedbackMode;
  /** 回执总行数（含冷静期内、尚未计分的）。 */
  records: number;
  /** 过了冷静期、计入降权的两账。 */
  helped: number;
  misled: number;
  /** 此刻**被硬闸拦下**（本次不注入）的记忆条数。 */
  blocked: number;
  /** 此刻被**净负降权**（`factor < 1` 且未被拦）的记忆条数。 */
  downweighted: number;
  /** 硬闸时长（天）——与 `MEM_HALF_LIFE_DAYS.episodic` 同源，上屏的数字不另算。 */
  gateDays: number;
  /**
   * zx_20261218_12 S2：**最近一次回执时刻**（`wa_memory_feedback.created_at` 原样，取时刻最大的一行）。
   *
   * 口径（方案 §5.2#2「同源扩字段」）：由**同一** `memoryFeedbackEffect` 汇总本次读到的 `rows`
   * 得出，不另查一次库（不重算第二份）；旧库缺表 / 空表 / 全不可解析 ⇒ `null`
   * （**不是** `''`、**不是**假时刻）。既有字段语义一字不改。
   */
  lastFeedbackAt: string | null;
}

/**
 * zx_20261218_12 S2：从同一批回执行（`{ created_at }`）里取**时刻最大的一行原样串**。
 *
 * 纪律：
 *   · 只认**可解析**的时刻（解析交给 `dbTimeMs`，与裁决同一份解析）——不可解析的行跳过，不编时刻；
 *   · 同刻并列时取串字典序较大者（结果与入参顺序无关，稳定）；
 *   · 空数组 / 全不可解析 ⇒ `null`（「没有」不是「0 时刻」）。
 */
export function latestFeedbackAtOf(rows: ReadonlyArray<{ created_at?: unknown }>): string | null {
  let bestRaw: string | null = null;
  let bestMs = -Infinity;
  for (const r of rows) {
    const raw = typeof r?.created_at === 'string' ? r.created_at.trim() : '';
    if (!raw) continue;
    const ms = dbTimeMs(raw);
    if (Number.isNaN(ms)) continue;
    if (bestRaw === null || ms > bestMs || (ms === bestMs && raw > bestRaw)) {
      bestRaw = raw;
      bestMs = ms;
    }
  }
  return bestRaw;
}

/**
 * 回执效果账。`mode !== 'on'` 时 `blocked`/`downweighted` 恒为 0（`shadow` 回到今天的行为：
 * 只记账不生效——这句话在数字上也要成立，不能只在注释里成立）。
 */
export function memoryFeedbackEffect(db: ReadDb, nowMs: number = Date.now()): MemoryFeedbackEffect {
  const mode = memoryFeedbackMode(db);
  let rows: Array<{ memory_id: string; verdict: string; created_at: string }> = [];
  try {
    rows = db.prepare(
      `SELECT memory_id, verdict, created_at FROM ${MEMORY_FEEDBACK_TABLE}`,
    ).all() as Array<{ memory_id: string; verdict: string; created_at: string }>;
  } catch {
    rows = []; // 旧库无此表 ⇒ 真 0（不是\"读不到\"，账里没有行就是没有回执）
  }

  const byId = new Map<string, MemoryFeedbackRecord[]>();
  for (const r of rows) {
    const key = String(r.memory_id ?? '');
    if (!key) continue;
    const list = byId.get(key);
    const record: MemoryFeedbackRecord = { verdict: String(r.verdict ?? ''), created_at: String(r.created_at ?? '') };
    if (list) list.push(record);
    else byId.set(key, [record]);
  }

  const effect: MemoryFeedbackEffect = {
    mode,
    records: rows.length,
    helped: 0,
    misled: 0,
    blocked: 0,
    downweighted: 0,
    gateDays: FEEDBACK_GATE_DAYS,
    // zx_20261218_12 S2：最近回执时刻取自**本次同一批 rows**（不另查一次库）；空/旧表 ⇒ null。
    lastFeedbackAt: latestFeedbackAtOf(rows),
  };
  for (const records of byId.values()) {
    const adj = feedbackAdjustment(records, { nowMs, mode });
    effect.helped += adj.helped;
    effect.misled += adj.misled;
    if (adj.blocked) effect.blocked += 1;
    else if (adj.factor < 1) effect.downweighted += 1;
  }
  return effect;
}

/* ════════════════════════════════════════════════════════════════════════════
 * zx_20261218_12 S1「任务记忆回执：收口那一刻问一句」：**本任务注入过的记忆清单**（只读）
 *
 * 病根：`wa_memory_feedback` 实查 0 行 —— 回执入口在「本次注入账单」的明细里，但任务收口后
 * 没有人把「本任务注入过哪几条记忆」摊成一份可回执的清单；提问没落在正确时刻，反馈维度空转。
 *
 * 口径（方案 §4.2#2）：
 *   · 只读 `wa_context_injections` 里 `task_id = ? AND source = 'memory'` 的行；
 *   · 按 `est_tokens` **降序**取 Top `limit`（缺省 5）；`content` 取自 `wa_memories` 并截 ≤60 字；
 *   · `total` = 全量注入条数（供 IM「本次注入记忆 N 条」用，不是只 Top N）；
 *   · 旧库缺 `wa_context_injections` / `wa_memories` 表或查询抛 ⇒ `readable:false`
 *     （**不抛、不把读不到当 0 条**）；
 *   · 全程 SELECT，不改库（账是事实）。
 * ════════════════════════════════════════════════════════════════════════════ */

/**
 * 本任务注入过的记忆 Top N（按 `est_tokens` 降序；正文摘 ≤60 字；只读）。
 *
 * 返回 `{ readable, total, items }`：`readable:false` 时 `total=0 / items=[]` 只是占位，
 * 调用方**必须**先看 `readable`（界面显示「读不到」而非「0 条」；IM 不写这句）。
 */
export function listTaskInjectedMemories(
  db: ReadDb,
  taskId: string,
  limit: number = TASK_INJECTED_MEMORY_DEFAULT_LIMIT,
): TaskInjectedMemories {
  const id = typeof taskId === 'string' ? taskId.trim() : '';
  const cap = Number.isFinite(limit) && Number(limit) > 0
    ? Math.floor(Number(limit))
    : TASK_INJECTED_MEMORY_DEFAULT_LIMIT;
  if (!id) return { readable: true, total: 0, items: [] };
  try {
    const totalRow = db.prepare(
      "SELECT COUNT(*) AS n FROM wa_context_injections WHERE task_id = ? AND source = 'memory'",
    ).get(id) as { n?: unknown } | undefined;
    const total = Number(totalRow?.n) || 0;
    // LEFT JOIN：`wa_memories` 缺表时 SQLite 会在 prepare 阶段抛 ⇒ catch 回落 `readable:false`
    // （旧库如实说读不到，不编 0 条）；记忆正文缺失（行被删）则 excerpt 为空串（如实缺，不编）。
    const rows = db.prepare(
      `SELECT ci.ref_id AS memory_id,
              ci.est_tokens AS est_tokens,
              m.content AS content
         FROM wa_context_injections ci
         LEFT JOIN wa_memories m ON m.id = ci.ref_id
        WHERE ci.task_id = ? AND ci.source = 'memory'
        ORDER BY COALESCE(ci.est_tokens, 0) DESC, ci.ref_id ASC
        LIMIT ?`,
    ).all(id, cap) as Array<{ memory_id?: unknown; est_tokens?: unknown; content?: unknown }>;
    const items: InjectedMemoryItem[] = rows.map((r) => ({
      memoryId: String(r.memory_id ?? ''),
      excerpt: memoryExcerptOf(r.content),
      estTokens: Number(r.est_tokens) || 0,
    }));
    return { readable: true, total, items };
  } catch {
    // 旧库缺表 / 查询失败 ⇒ 如实 readable:false（调用方负责不把它说成 0 条）。
    return { readable: false, total: 0, items: [] };
  }
}
