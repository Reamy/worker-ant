/**
 * zx_20261120_1 M7「省·尺」：上下文注入的**来源 ROI**（相关，非因果）与影子预算。
 *
 * 病根：`wa_context_injections` 已把「哪一单注入了什么、后来成没成」记全，预算器却按固定顺序硬砍，
 *   不看「注入过的那几单后来有没有成」。
 *
 * 三条纪律：
 *   ① 只报**相关**：来源成功率与同期总成功率的差（`lift`），**不是**因果；
 *   ② 样本不足/结局未结清 ⇒ `lift=null`，**不给建议**（不拿 3 条样本改预算）；
 *   ③ 首轮影子：`context.roi_budget='0'`（缺省）⇒ 只算只显示，行为零变化。
 */
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { applyContextBudget, type ContextBudgetResult } from './context-budget.js';
import { readBoolSettingDefaultOff, readSettingRaw, type BoolSettingDb } from './settings-bool.js';
// zx_20261208_5 S2（一把尺串起"省"与"界面"）：降回判据**读 S1 的复算分**，不另写一套质量口径。
//   `deriveQualityPair` = S1 的唯一派生点（自评 / 引擎两路读数 → pair）；本模块只取 `pair.engine` / `pair.verdict`。
import { deriveQualityPair } from './quality-recompute.js';
// 分带阈值唯一定义在 `quality-gate.ts`（`mid = 60`）；本模块**不重写 60**。
import { QUALITY_BANDS } from './quality-gate.js';
// 「是不是自评」（用来把事件流里的自评分挡在"引擎尺"之外）；判据只此一处。
import { isSelfAssessedQualityVia } from './quality-label.js';
// zx_20261209_1 S3「注入分槽与分型配额」：半衰期**只引用**真源表（艾宾浩斯曲线），
//   本模块**不写值、不改值**——`memory-decay.ts` 的 `git diff` 必须为空（方案 §5 S3 判据 6）。
import { MEM_HALF_LIFE_DAYS } from './memory-decay.js';

export const ROI_BUDGET_KEY = 'context.roi_budget';
export const ROI_DEFAULT_MIN_SAMPLES = 20;
export const ROI_FLOOR_RATIO = 0.1;

/**
 * zx_20261208_5 S2：**三道护栏**——常量集中一处，不散落（方案 §5 S2 · 治法）。
 *
 *   ① `MAX_TRIM_RATIO`：单源单次最多砍 25%，防"一次砍到底"（ROI 真开后的第一道闸）；
 *   ② 下限仍**复用** `ROI_FLOOR_RATIO`（0.1，zx_20261120_1 已有），不新造第二个下限；
 *   ③ `DEGRADE_STREAK`：判据窗口 = 近 3 单（用户 2026-12-08 裁定 **A**），窗口内命中即 `on → shadow`。
 *
 * 三个具名别名同值同源：方案原文用独立常量名（`ROI_MAX_TRIM_RATIO` 等），
 * 数值只在 `ROI_GUARD` 里写一次——两个名字读同一个格子，不会分家。
 */
export const ROI_GUARD = {
  /** 单源单次最大裁剪比例（占该源当前字符数）。 */
  MAX_TRIM_RATIO: 0.25,
  /** 判据窗口 = 连续样本数（近 N 单）。 */
  DEGRADE_STREAK: 3,
  /** 复算缺席占比上限：超过它就"没有尺"，**不许省**。 */
  MIN_ENGINE_COVERAGE: 0.5,
} as const;

export const ROI_MAX_TRIM_RATIO = ROI_GUARD.MAX_TRIM_RATIO;
export const ROI_DEGRADE_STREAK = ROI_GUARD.DEGRADE_STREAK;
export const ROI_MIN_ENGINE_COVERAGE = ROI_GUARD.MIN_ENGINE_COVERAGE;

/**
 * 三档：`off` 不算不裁 / `shadow` 算+记账+出建议但**不裁**（＝改造前的缺省行为）/ `on` 真裁（受三道护栏）。
 *
 * 为什么要有 `shadow` 这一档而不是"关/开"两态：改造前"关"这一档其实**一直在算**（只是不裁），
 * 若把它读成 `off`（不算），影子期的账就断了——那是行为变化，违反 S2 的"影子逐字节不变"。
 */
export type RoiBudgetMode = 'off' | 'shadow' | 'on';

/**
 * 原始库值 → 三档。**纯函数**（可直喂数试）。
 *
 *   · `'off'`                      ⇒ `off`（唯一"不算"的写法）；
 *   · `'on'` / `'1'` / `'true'`    ⇒ `on`；
 *   · `'0'` / `'false'` / `'shadow'` / 缺省 / 脏值 ⇒ `shadow`。
 *
 * 缺省与 `'0'` 走**同一分支**——这正是改造前的语义（zx_20261120_1：缺省 `'0'`、只算不裁），
 * 故本映射对存量库是恒等的（E8）。`'shadow'` 是本轮降回时**落盘**的写法（见 `persistRoiShadowMode`），
 * 让"已自动降回"在下一次装配时仍读作 shadow，而不是又翻回 on（硬切换，不留模糊态）。
 */
export function roiBudgetModeOf(raw: string | null | undefined): RoiBudgetMode {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'off') return 'off';
  if (v === 'on' || v === '1' || v === 'true') return 'on';
  return 'shadow';
}

/** 读当前档位。读失败按 `shadow`（与缺省同向，严格模式不会被读失败悄悄点开裁剪）。 */
export function readRoiBudgetMode(db: BoolSettingDb): RoiBudgetMode {
  try {
    return roiBudgetModeOf(readSettingRaw(db, ROI_BUDGET_KEY));
  } catch {
    return 'shadow';
  }
}

/** 可裁三源里，注入账能直接对应的两源（历史无注入账，不参与提案）。 */
export type RoiCapSource = 'knowledge' | 'memory';

export interface SourceRoiRow {
  source: string;
  /** 注入明细条数。 */
  injections: number;
  /** 估算 token 合计。 */
  tokens: number;
  /** 结局未回填的条数。 */
  pending: number;
  /** 有结局的任务数（completed+failed，去重）。 */
  evaluatedTasks: number;
  completed: number;
  failed: number;
  /** 来源成功率；样本不足/无结局 ⇒ `null`。 */
  successRate: number | null;
  /** 来源成功率 − 同期总成功率；任一为空 ⇒ `null`。 */
  lift: number | null;
  basis: 'correlation' | 'insufficient';
}

export interface RoiCapsProposal {
  caps: Partial<Record<RoiCapSource, number>>;
  rationale: string[];
  /** 无任何可执行建议（样本不足或全部非负）。 */
  unchanged: boolean;
  reason: string;
  rows: SourceRoiRow[];
  baseline: number | null;
  samples: number;
}

/**
 * `context_json.roi_budget` 的**既有槽**（不新建表，S2-3）。
 *
 * 老账只有三格 `{ applied, proposal, at }`——**逐字节保留**：`shadow` 档（＝改造前行为）
 * 写下的记录与改造前完全相同，一个字段都不加，故"影子零行为变化"在账上也是可核的。
 * 新增两格都是**可选**且只在新增路径上出现：
 *   · `mode`  —— `on` 档真裁时带上（让收口账能说清"这一次是开的"）；
 *   · `guard` —— 自动降回时的留痕（S2-3）。
 */
export interface RoiBudgetRecord {
  applied: boolean;
  proposal: RoiCapsProposal;
  at: string;
  /** 仅 `on` 档真裁 / `off` 档留痕时出现；`shadow` 档不写（保持老账形状）。 */
  mode?: RoiBudgetMode;
  /** 自动降回留痕（仅降回那一次出现）。 */
  guard?: RoiGuardRecord;
}

/** 自动降回的留痕（S2-3）：复用 `context_json.roi_budget` 槽，不新建表。 */
export interface RoiGuardRecord {
  degraded: true;
  /** 降回时刻（ISO）。 */
  at: string;
  /** 人读原因（含触发的是 a 还是 b、样本几单）。 */
  reason: string;
  /** 判据窗口实际样本数。 */
  samples: number;
  /** 窗口内"命中"的单数（复算分低于 mid 或复算缺席）。 */
  hits: number;
  /** 判据落点：低于 mid 的单数 / 复算缺席的单数。 */
  lowCount: number;
  noEngineCount: number;
  /** 降回前档位（恒为 `on`）与降回后档位（恒为 `shadow`）。 */
  fromMode: RoiBudgetMode;
  toMode: RoiBudgetMode;
  /** 参与判定的任务 id（可回溯到 S1 的双栏读数）。 */
  taskIds: string[];
}

export interface RoiReadOpts {
  projectId?: string;
  sinceDays?: number;
  minSamples?: number;
}

/**
 * 按来源读 ROI。只读；任何读失败回空（`baseline=null`），不编 0。
 * 成功率按**任务**去重（同任务多条注入只算一票）。
 */
export function sourceRoiRows(db: Database.Database, opts: RoiReadOpts = {}): { rows: SourceRoiRow[]; baseline: number | null; samples: number } {
  const days = Math.max(1, Math.trunc(opts.sinceDays ?? 60));
  const minSamples = Math.max(1, Math.trunc(opts.minSamples ?? ROI_DEFAULT_MIN_SAMPLES));
  const where = ['t.created_at >= datetime(\'now\', ?)'];
  const args: unknown[] = [`-${days} days`];
  if (opts.projectId) { where.push('t.project_id = ?'); args.push(opts.projectId); }
  const scope = where.join(' AND ');

  let baseline: number | null = null;
  let samples = 0;
  try {
    const b = db.prepare(
      `SELECT SUM(status = 'completed') AS done, SUM(status = 'failed') AS bad
         FROM wa_tasks t WHERE ${scope} AND t.status IN ('completed','failed')`,
    ).get(...args) as { done?: number | null; bad?: number | null } | undefined;
    const done = Number(b?.done) || 0;
    const bad = Number(b?.bad) || 0;
    samples = done + bad;
    baseline = samples > 0 ? done / samples : null;
  } catch { baseline = null; samples = 0; }

  type Agg = { injections: number; tokens: number; pending: number; completed: number; failed: number };
  const agg = new Map<string, Agg>();
  try {
    const rows = db.prepare(
      `SELECT i.source AS source, COUNT(*) AS n, COALESCE(SUM(i.est_tokens), 0) AS tokens,
              SUM(CASE WHEN i.outcome = 'pending' THEN 1 ELSE 0 END) AS pending
         FROM wa_context_injections i JOIN wa_tasks t ON t.id = i.task_id
        WHERE ${scope}
        GROUP BY i.source`,
    ).all(...args) as Array<{ source: string; n: number; tokens: number; pending: number }>;
    for (const r of rows) {
      agg.set(String(r.source), { injections: Number(r.n) || 0, tokens: Number(r.tokens) || 0, pending: Number(r.pending) || 0, completed: 0, failed: 0 });
    }
    const outcomes = db.prepare(
      `SELECT i.source AS source, t.status AS status, COUNT(DISTINCT t.id) AS n
         FROM wa_context_injections i JOIN wa_tasks t ON t.id = i.task_id
        WHERE ${scope} AND t.status IN ('completed','failed')
        GROUP BY i.source, t.status`,
    ).all(...args) as Array<{ source: string; status: string; n: number }>;
    for (const r of outcomes) {
      const a = agg.get(String(r.source));
      if (!a) continue;
      if (r.status === 'completed') a.completed += Number(r.n) || 0;
      else a.failed += Number(r.n) || 0;
    }
  } catch { /* 读不到 ⇒ 无行 */ }

  const rows: SourceRoiRow[] = [...agg.entries()].map(([source, a]): SourceRoiRow => {
    const evaluatedTasks = a.completed + a.failed;
    const successRate = evaluatedTasks >= minSamples ? a.completed / evaluatedTasks : null;
    const lift = successRate != null && baseline != null ? successRate - baseline : null;
    return {
      source, injections: a.injections, tokens: a.tokens, pending: a.pending,
      evaluatedTasks, completed: a.completed, failed: a.failed,
      successRate, lift,
      basis: successRate != null && lift != null ? 'correlation' : 'insufficient',
    };
  }).sort((x, y) => y.injections - x.injections);
  return { rows, baseline, samples };
}

/**
 * 只给**负 lift 且样本足**的来源降上限（floor = 预算的 10%）；其余不动。
 * 样本不足或结局未结清（pending 过半）⇒ `unchanged`。
 */
export function roiCapsProposal(
  input: { rows: SourceRoiRow[]; baseline: number | null; samples: number },
  opts: { budgetTokens: number; minSamples?: number; floorRatio?: number },
): RoiCapsProposal {
  const budget = Math.max(1, Math.trunc(opts.budgetTokens));
  const minSamples = Math.max(1, Math.trunc(opts.minSamples ?? ROI_DEFAULT_MIN_SAMPLES));
  const floor = Math.max(1, Math.round(budget * (opts.floorRatio ?? ROI_FLOOR_RATIO)));
  const caps: Partial<Record<RoiCapSource, number>> = {};
  const rationale: string[] = [];
  const cand = input.rows.filter((r): r is SourceRoiRow & { source: RoiCapSource; lift: number } =>
    (r.source === 'knowledge' || r.source === 'memory') && r.lift != null && r.evaluatedTasks >= minSamples);
  for (const r of cand) {
    const pendingShare = r.injections > 0 ? r.pending / r.injections : 0;
    if (pendingShare >= 0.5) {
      rationale.push(`${r.source}：${Math.round(pendingShare * 100)}% 结局未结清，不下结论`);
      continue;
    }
    if (r.lift < 0) {
      caps[r.source] = floor;
      rationale.push(`${r.source}：成功率 ${Math.round((r.successRate ?? 0) * 100)}% 低于同期基线 ${Math.round((input.baseline ?? 0) * 100)}%（样本 ${r.evaluatedTasks}），上限降至 ${floor}`);
    }
  }
  const unchanged = Object.keys(caps).length === 0;
  const reason = unchanged
    ? (input.samples < minSamples ? `样本不足（${input.samples}/${minSamples}）` : '无可执行建议（无负 lift 或结局未结清）')
    : rationale.join('；');
  return { caps, rationale, unchanged, reason, rows: input.rows, baseline: input.baseline, samples: input.samples };
}

/**
 * 影子/生效两态预算：影子（`apply=false`）⇒ 与旧实现**逐字节相同**，只把建议带出；
 * 生效 ⇒ 先把建议上限折成字符数压 **knowledge/memory**，再交给既有 `applyContextBudget`
 *   （顺序、永不裁源、超预算如实 `overAfter` 全部不变），差额计入 `trimmedChars` 供下游真删。
 */
export function applyRoiAwareBudget(input: {
  chars: Partial<Record<string, number>>;
  budgetTokens: number;
  capsTokens?: Partial<Record<string, number>>;
  proposal: RoiCapsProposal;
  apply: boolean;
}): { budget: ContextBudgetResult; applied: boolean } {
  const baseInput = { chars: input.chars, budgetTokens: input.budgetTokens, capsTokens: input.capsTokens };
  if (!input.apply || input.proposal.unchanged) {
    return { budget: applyContextBudget(baseInput), applied: false };
  }
  const reduced: Partial<Record<string, number>> = { ...input.chars };
  const extra = new Map<string, number>();
  for (const [src, capTok] of Object.entries(input.proposal.caps) as Array<[RoiCapSource, number]>) {
    const cur = Math.max(0, Math.floor(Number(input.chars[src]) || 0));
    const capChars = Math.max(0, Math.floor(capTok * 4));
    if (cur > capChars) {
      reduced[src] = capChars;
      extra.set(src, cur - capChars);
    }
  }
  const budget = applyContextBudget({ ...baseInput, chars: reduced });
  for (const [src, chars] of extra) {
    budget.trimmedChars[src as keyof typeof budget.trimmedChars] += chars;
  }
  return { budget, applied: true };
}

/**
 * 兼容壳（S2-1 要求保留）：布尔读口 = 「是否真裁」。
 *
 * 三档下只有 `on` 才真裁，故这里**必须**与 `readRoiBudgetMode(db) === 'on'` 同值——
 * 否则老调用点（以及 zx_20261120_1 的 H3 断言：缺省关 / '0' 关 / '1' 开 / 脏值按关）
 * 会与新档位分家。实现上直接由档位派生，不另写一条布尔判据（判据只此一处）。
 */
export function readRoiBudgetSwitch(db: BoolSettingDb): boolean {
  return readRoiBudgetMode(db) === 'on';
}

// ── S2-2 「降回判据」：三道护栏里的第三道（自动降回） ──────────────────────────

/** 参与降回判定的一单样本（= S1 双栏里的一行，只取判据要用的两格）。 */
export interface RoiGuardSample {
  taskId: string;
  /** S1 复算分（`pair.engine`）；`null` = 复算缺席（**不补 0**）。 */
  engine: number | null;
  /** S1 判读（`pair.verdict`）；`no_engine` 即"没有尺"。 */
  verdict: string;
  /** 自评分（仅作回溯展示，**不参与判据**——自评分不能给自己发驾照）。 */
  self?: number | null;
}

/** 降回判定结果——可直接断言，也是落账与事件 payload 的唯一来源。 */
export interface RoiDegradeVerdict {
  /** 是否降回（`on → shadow`）。 */
  degrade: boolean;
  /** 本次判据是否命中（与 `degrade` 的区别：样本不足时 `hit=false` 且 `degrade=false`）。 */
  hit: boolean;
  /** 窗口内"命中"的单数（每单：复算分 < mid 或复算缺席）。 */
  hits: number;
  /** 判据窗口实际样本数。 */
  samples: number;
  /** 判据 a：复算分低于 `QUALITY_BANDS.mid` 的单数。 */
  lowCount: number;
  /** 判据 b：复算缺席的单数。 */
  noEngineCount: number;
  /** 参与判定的任务 id。 */
  taskIds: string[];
  /** 人读原因（含触发判据与样本数）。 */
  reason: string;
  /** 本次判据用到的阈值（落账可核，不必回读常量）。 */
  threshold: { mid: number; minCoverage: number; window: number };
}

/**
 * **纯判据**：给定近 N 单的 S1 复算读数，判"该不该把 `on` 降回 `shadow`"。零 IO、零时钟。
 *
 * 判据（方案 §5 S2 · 治法；窗口按用户 2026-12-08 裁定 **A** = 近 3 单）：
 *   · **a**：窗口内 **≥2 单** `pair.engine < QUALITY_BANDS.mid`（60）——"引擎认为多数单子不够好"；
 *   · **b**：窗口内 `pair.verdict === 'no_engine'`（复算缺席）占比 **>** `ROI_MIN_ENGINE_COVERAGE`（0.5）
 *     ——**没有尺就不许省**。
 *
 * 三条纪律：
 *   ① **不补 0**：`engine === null` 不是"0 分"，只进判据 b（缺席），不进判据 a（低分）；
 *   ② **样本不足不判**：窗口没满（< 3 单）⇒ `degrade=false`、`reason` 如实写"N/3"，
 *      不由两单就下结论（承 `roiCapsProposal` 的"样本不足不下结论"纪律）；
 *   ③ **不做模糊态**：命中即降回，没有"再观察一轮"。
 */
export function shouldDegrade(samples: readonly RoiGuardSample[]): RoiDegradeVerdict {
  const window = ROI_DEGRADE_STREAK;
  const mid = QUALITY_BANDS.mid;
  const picked = samples.slice(0, window);
  const n = picked.length;
  const lowCount = picked.filter((s) => s.engine != null && s.engine < mid).length;
  // 缺席计数：以 `engine === null` 为准（`verdict === 'no_engine'` 同义；两侧都缺时
  // `deriveQualityPair` 会判 `no_self`，若只数 verdict 就会漏掉"同样没有引擎尺"的情形）。
  const noEngineCount = picked.filter((s) => s.engine == null || s.verdict === 'no_engine').length;
  const taskIds = picked.map((s) => s.taskId);
  const threshold = { mid, minCoverage: ROI_MIN_ENGINE_COVERAGE, window };
  const hits = picked.filter((s) => s.engine == null || s.engine < mid).length;

  if (n < window) {
    return {
      degrade: false, hit: false, hits, samples: n, lowCount, noEngineCount, taskIds, threshold,
      reason: `样本不足（${n}/${window} 单）：本单不降回`,
    };
  }
  const enoughLow = lowCount >= Math.floor(window / 2) + 1; // 3 单 ⇒ ≥2 单（多数）
  const tooFewEngine = noEngineCount / n > ROI_MIN_ENGINE_COVERAGE;
  const hit = enoughLow || tooFewEngine;
  const why: string[] = [];
  if (enoughLow) why.push(`近 ${n} 单中 ${lowCount} 单复算分低于 ${mid}`);
  if (tooFewEngine) why.push(`近 ${n} 单中 ${noEngineCount} 单无引擎复算分（占比 >${ROI_MIN_ENGINE_COVERAGE}）`);
  return {
    degrade: hit,
    hit,
    hits,
    samples: n,
    lowCount,
    noEngineCount,
    taskIds,
    threshold,
    reason: hit
      ? why.join('；')
      : `判据未命中（低于 ${mid}：${lowCount} 单；复算缺席：${noEngineCount}/${n}）`,
  };
}

/** 从 `completed_quality` 单槽取"自评/账上读数"（结构不认就返回空对象，交给 `deriveQualityPair` 归一）。 */
function selfQualityOf(ctxJson: unknown): { score?: unknown; via?: unknown } {
  try {
    const raw = typeof ctxJson === 'string' ? (JSON.parse(ctxJson) as unknown) : (ctxJson ?? {});
    const q = (raw as { completion_quality?: { score?: unknown; via?: unknown } | null }).completion_quality;
    return { score: q?.score, via: q?.via };
  } catch {
    return {};
  }
}

/**
 * 读**本任务**的引擎复算读数（`wa_event_log` 里 `task.completed` 的 `payload.quality`）。
 *
 * 与 `task-notice.ts` 的同名取数**同源同口径**（同一条 SQL、同一条"自评不算引擎"的过滤），
 * 差别只在：本处只服务降回判据，读不到就如实 `null`（不阻断装配）。
 */
function readEngineQualityOfTask(db: Database.Database, taskId: string): { score: number; via: string } | null {
  try {
    const rows = db
      .prepare(
        "SELECT payload FROM wa_event_log WHERE aggregate_id = ? AND event_type = 'task.completed' ORDER BY rowid DESC LIMIT 8",
      )
      .all(taskId) as Array<{ payload?: unknown }>;
    for (const row of rows) {
      let q: { score?: unknown; via?: unknown } | null | undefined;
      try {
        q = (JSON.parse(String(row.payload || '{}')) as { quality?: { score?: unknown; via?: unknown } | null }).quality;
      } catch {
        continue;
      }
      const sc = q?.score;
      const via = typeof q?.via === 'string' && q.via !== '' ? q.via : null;
      // 自评分**不得**冒充引擎尺（否则"踩刹车的人给自己发驾照"）。
      if (via !== null && !isSelfAssessedQualityVia(via) && typeof sc === 'number' && Number.isFinite(sc)) {
        return { score: sc, via };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 取**近 N 单**（同项目、已完成、不含本单）的 S1 双栏读数，作为降回判据的窗口。
 *
 * 口径（用户 2026-12-08 裁定 A）：**近 3 单**，不开时间窗、不分任务类型——
 * 窗口就是"这个项目最近交付的三单"，与 `ROI_DEGRADE_STREAK` 一一对应。
 * 读失败 ⇒ 空数组（`shouldDegrade` 会判"样本不足"，**不会**凭空降回）。
 */
export function readRoiGuardSamples(
  db: Database.Database,
  opts: { projectId: string; excludeTaskId?: string; limit?: number },
): RoiGuardSample[] {
  const limit = Math.max(1, Math.min(ROI_DEGRADE_STREAK, Math.trunc(opts.limit ?? ROI_DEGRADE_STREAK)));
  let rows: Array<{ id: string; context_json?: string | null }> = [];
  try {
    rows = db
      .prepare(
        `SELECT id, context_json FROM wa_tasks
          WHERE project_id = ? AND status = 'completed' AND id <> ?
          ORDER BY COALESCE(updated_at, created_at) DESC, rowid DESC
          LIMIT ?`,
      )
      .all(opts.projectId, opts.excludeTaskId ?? '', limit) as Array<{ id: string; context_json?: string | null }>;
  } catch {
    return [];
  }
  return rows.map((r) => {
    const pair = deriveQualityPair(selfQualityOf(r.context_json), readEngineQualityOfTask(db, r.id));
    return {
      taskId: String(r.id),
      engine: pair.engine.score,
      self: pair.self.score,
      verdict: pair.verdict,
    };
  });
}

/**
 * 护栏①的落点：把提案上限**夹到"单源单次最多砍 25%"**以内（纯函数，可直喂数试）。
 *
 * ⚠ 刻意**不动** `applyRoiAwareBudget`：函数体保持逐字节不变（zx_20261120_1 G3 断言
 * "2000 → 400、trimmed ≥1600" 的既有语义不许回归）。夹逼只在 `on` 档的**上游**做一次：
 * `applyRoiAwareBudget` 收到的已是夹过的提案，它对夹逼无感。
 *
 * 夹逼规则：某源当前 `cur` 字符、提案上限 `capTok` token（⇒ `capTok*4` 字符），
 * 实际下限取 `max(capChars, cur − floor(cur × 0.25))`——既不到上限以下，也不一次砍超 25%。
 */
export function clampRoiCaps(
  chars: Partial<Record<string, number>>,
  caps: Partial<Record<RoiCapSource, number>>,
  maxTrimRatio: number = ROI_MAX_TRIM_RATIO,
): Partial<Record<RoiCapSource, number>> {
  const ratio = Math.min(1, Math.max(0, Number.isFinite(maxTrimRatio) ? maxTrimRatio : ROI_MAX_TRIM_RATIO));
  const out: Partial<Record<RoiCapSource, number>> = {};
  for (const [src, capTok] of Object.entries(caps) as Array<[RoiCapSource, number]>) {
    const cur = Math.max(0, Math.floor(Number(chars[src]) || 0));
    const capChars = Math.max(0, Math.floor(Number(capTok) * 4));
    if (cur <= capChars) continue; // 上限已不低于现状 ⇒ 无需夹逼（也无从裁）
    const maxTrimChars = Math.floor(cur * ratio);
    const effectiveChars = Math.max(capChars, cur - maxTrimChars);
    // 回写成 token 时**向上取整**，免得 `applyRoiAwareBudget` 再乘 4 后比夹逼值少一截。
    out[src] = Math.max(1, Math.ceil(effectiveChars / 4));
  }
  return out;
}

/** `off` 档的账：不读 ROI 账、不提案，但**如实留痕**"这次没算"（不再掩盖数据）。 */
function roiOffProposal(): RoiCapsProposal {
  return {
    caps: {}, rationale: [], unchanged: true,
    reason: 'roi_budget=off：不算不裁（本轮未读取 ROI 账）',
    rows: [], baseline: null, samples: 0,
  };
}

/** 写 `context_json.roi_budget`（失败不影响装配——记账是副产品，不是前置）。 */
function writeRoiBudgetRecord(db: Database.Database, taskId: string, rec: RoiBudgetRecord): void {
  try {
    db.prepare("UPDATE wa_tasks SET context_json = json_set(context_json, '$.roi_budget', json(?)) WHERE id = ?")
      .run(JSON.stringify(rec), taskId);
  } catch { /* 记账失败不影响装配 */ }
}

/**
 * 降回**硬切换**：把档位落盘成 `'shadow'`。
 *
 * 为什么必须落盘：不落盘 ⇒ 下一单又按 `'1'` 读成 `on`、又裁一次，所谓"降回"就成了空话。
 * 落盘的写法是 `'shadow'`（不是 `'0'`/'false'）：布尔读口仍判"关"（不裁），
 * 而三态读口能区分"用户自己关的影子期"与"被护栏降回来的"——后者另有 `guard` 留痕。
 */
function persistRoiShadowMode(db: Database.Database): void {
  try {
    db.prepare(
      "INSERT INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')",
    ).run(ROI_BUDGET_KEY, 'shadow');
  } catch { /* 落盘失败不阻断本单装配（本单已按 shadow 走） */ }
}

/**
 * 降回**进事件流**（S2-4）：`roi.budget_degraded`——"果也要进事件流"（zx_20260915 P0-3）。
 *
 * payload 自带 `reason` / `samples` / `hit` / 样本 taskId，**不必回读 `context_json`** 就能解释
 * "为什么降回、凭哪几单降回、降回前是哪一档"。
 */
function emitRoiDegradedEvent(
  db: Database.Database,
  input: { taskId: string; projectId: string },
  verdict: RoiDegradeVerdict,
): void {
  try {
    db.prepare(
      'INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, aggregate_version, payload, metadata, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      crypto.randomUUID(),
      'roi.budget_degraded',
      'task',
      input.taskId,
      0,
      JSON.stringify({
        taskId: input.taskId,
        projectId: input.projectId,
        fromMode: 'on',
        toMode: 'shadow',
        reason: verdict.reason,
        samples: verdict.samples,
        hits: verdict.hits,
        lowCount: verdict.lowCount,
        noEngineCount: verdict.noEngineCount,
        threshold: verdict.threshold,
        sampleTaskIds: verdict.taskIds,
      }),
      JSON.stringify({ source: 'context-roi', round: 'zx_20261208_5_s2' }),
      new Date().toISOString(),
      new Date().toISOString().slice(0, 19).replace('T', ' '),
    );
  } catch { /* 老库无事件表 ⇒ 不阻断装配（账上仍有 guard 留痕） */ }
}

/**
 * 装配段的一跳：**读档位** → （`off` 直接不算）→ 读 ROI → 提案 → （`on` 先过降回判据 + 夹逼）→ 两态预算
 * → 落 `context_json.roi_budget`。**永不抛**；失败回落到旧 `applyContextBudget`（与改前逐字节一致）。
 *
 * 三档的实际走向（S2 的核心）：
 *
 * | 档位 | 读 ROI 账 | 提案 | 裁剪 | 账上记录 |
 * |---|---|---|---|---|
 * | `off`    | 否 | `{unchanged}` | 否 | `{applied:false, mode:'off', proposal, at}` |
 * | `shadow` | 是 | 是 | 否 | `{applied:false, proposal, at}` ← **与改造前逐字节相同** |
 * | `on`     | 是 | 是 | 是（受 25% 夹逼） | `{applied, mode:'on', proposal, at}` |
 * | `on`→降回 | 是 | 是 | **否**（硬切换） | `{applied:false, mode:'shadow', guard, proposal, at}` + 事件 + 落盘 shadow |
 *
 * 降回判据读的是**上一批已收口任务的 S1 复算分**（不是自评分、也不是本单还没产生的分），
 * 所以 `excludeTaskId` 传入本单 id——本单此刻还在跑，没有完成读数。
 */
export function computeRoiBudget(db: Database.Database, input: {
  taskId: string;
  projectId: string;
  chars: Partial<Record<string, number>>;
  budgetTokens: number;
  capsTokens?: Partial<Record<string, number>>;
}): { budget: ContextBudgetResult; applied: boolean; mode: RoiBudgetMode } {
  const base = { chars: input.chars, budgetTokens: input.budgetTokens, capsTokens: input.capsTokens };
  let mode: RoiBudgetMode = 'shadow';
  try {
    mode = readRoiBudgetMode(db as unknown as BoolSettingDb);
  } catch {
    mode = 'shadow'; // 读不到档位 ⇒ 按改造前的缺省（影子）走，绝不因此变"敢开"
  }

  try {
    const at = new Date().toISOString();

    // ── off：不算、不裁（如实留痕"这次没算"，不掩盖成"样本不足"） ──
    if (mode === 'off') {
      const budget = applyContextBudget(base);
      writeRoiBudgetRecord(db, input.taskId, { applied: false, mode: 'off', proposal: roiOffProposal(), at });
      return { budget, applied: false, mode };
    }

    const roiRows = sourceRoiRows(db, { projectId: input.projectId });
    const proposal = roiCapsProposal(roiRows, { budgetTokens: input.budgetTokens });

    // ── on：先判"该不该降回"，再决定这一次到底裁不裁 ──
    let apply = mode === 'on';
    let guard: RoiGuardRecord | null = null;
    let verdict: RoiDegradeVerdict | null = null;
    if (apply) {
      verdict = shouldDegrade(readRoiGuardSamples(db, { projectId: input.projectId, excludeTaskId: input.taskId }));
      if (verdict.degrade) {
        apply = false; // 硬切换：本单即按 shadow 走（不裁），不留"再观察一轮"
        guard = {
          degraded: true,
          at,
          reason: verdict.reason,
          samples: verdict.samples,
          hits: verdict.hits,
          lowCount: verdict.lowCount,
          noEngineCount: verdict.noEngineCount,
          fromMode: 'on',
          toMode: 'shadow',
          taskIds: verdict.taskIds,
        };
      }
    }

    const roi = applyRoiAwareBudget({
      ...base,
      proposal: apply ? { ...proposal, caps: clampRoiCaps(input.chars, proposal.caps) } : proposal,
      apply,
    });

    // 账：影子档**一字不多**（沿用老三格），只有新增路径才加字段。
    const record: RoiBudgetRecord = guard
      ? { applied: false, mode: 'shadow', guard, proposal, at }
      : apply
        ? { applied: roi.applied, mode: 'on', proposal, at }
        : { applied: false, proposal, at };
    writeRoiBudgetRecord(db, input.taskId, record);

    // 降回的两笔后手：落盘（否则下一单又翻回 on）+ 进事件流。
    if (guard && verdict) {
      persistRoiShadowMode(db);
      emitRoiDegradedEvent(db, { taskId: input.taskId, projectId: input.projectId }, verdict);
    }
    return { budget: roi.budget, applied: roi.applied, mode: guard ? 'shadow' : mode };
  } catch {
    return { budget: applyContextBudget(base), applied: false, mode };
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// zx_20261209_1 S3「注入分槽与分型配额」（事项二 · 注入侧）
//
// 病根：注入侧此前只有「条数 + 字符上限」两把尺——**没有类型**。于是
//   · 情景记忆（一次性事件，最不可外推）与用户偏好（人不容易变）在同一池里争名额，
//     情景一多就把偏好与岗位经验挤出去（治 #11 ③）；
//   · 每段能塞几条没有上限，米勒 7±2 的工作记忆容量被无视；
//   · 弱相关条目只要凑得出 top-K 就照样进文，无关内容零成本地占预算。
//
// 治法（顺序固定，不可调换）：**先分型 → 后分槽 → 再按半衰期×新鲜度加权排序 → 最后按相关度阈值过滤**。
//   ① 分型：每条候选按其**来源**归入五槽之一（goal / constraint / skill / memory / tool）；
//   ② 分槽：每槽条目 ≤ `MAX_ITEMS_PER_SLOT`（7，米勒 7±2 + 巴德利工作记忆），中央执行槽 goal 恒首位；
//   ③ 排序：`0.5 ** (ageDays / 半衰期)`（艾宾浩斯遗忘曲线，半衰期**只引用** `memory-decay.ts` 的真源）；
//   ④ 过滤：归一化相关度 < `MEMORY_RELEVANCE_FLOOR` 的条目**不注入**，并逐条留痕「未注入及原因」。
//
// 三条红线（与方案 §5 S3 一致）：
//   · 半衰期真源与记忆库 schema **零改动**——本模块只 `import` 常量，不写值、不建表；
//   · 分型配额**有保底**（`TYPE_FLOOR_SHARES`）——偏好与岗位经验不被情景挤占；
//   · 低于阈值的条目**不得静默丢弃**——`filtered` 里逐条带原因，落 `context_json.injection_slots`。
// ══════════════════════════════════════════════════════════════════════════════

/**
 * 五槽（**唯一定义处**）。次序即物化次序：`goal` 是中央执行槽，**恒首位**（巴德利·中央执行）。
 *
 *   · `goal`       —— 任务立志 / 关键约束 / 工作记忆（"这次要干什么、卡在哪"）；
 *   · `constraint` —— 验收标准 / 判据 / 口径 / 边界（"什么算做完"）；
 *   · `skill`      —— 岗位、岗位技能、项目技能、执行打法（"怎么干"）；
 *   · `memory`     —— 项目知识、近期经验、任务相关记忆、复盘教训等（"以前怎么干成的"）；
 *   · `tool`       —— 工具面与工具简报（"手上有什么"）。
 */
export const INJECTION_SLOTS = ['goal', 'constraint', 'skill', 'memory', 'tool'] as const;
export type InjectionSlot = (typeof INJECTION_SLOTS)[number];

/** 每槽条目上限（米勒 7±2 / 巴德利·工作记忆）：**每槽**都 ≤7，不是总量 ≤7。 */
export const MAX_ITEMS_PER_SLOT = 7;

/**
 * 分型保底份额（占该槽名额的比例，`0..1`）。
 *
 * 为什么要有保底：槽内排序是「半衰期 × 新鲜度」——情景记忆半衰期最短（7 天）却最新，
 *   语义/程序记忆半衰期长（30 天）但往往更旧；纯按分数排，情景会把语义/程序/偏好整层挤出去。
 *   保底 = 先给这些类型留位，剩下的名额才按分数竞争（**不是均分**：保底之和 < 1，余量仍按分数）。
 *
 * 键是**记忆类型**（`wa_memories.memory_type` 的取值），不是槽名——保底是"分型"的保底。
 */
export const TYPE_FLOOR_SHARES: Record<string, number> = {
  // 用户偏好：人不容易变，且它是注入时的最高优先源之一（忘掉＝每次都问一遍）。
  preference: 0.3,
  // 程序记忆：可复用的打法/配方，最该被复用的一层。
  procedural: 0.2,
  // 语义记忆：项目事实与结论。
  semantic: 0.2,
  // 情景记忆：一次性事件，最不可外推 ⇒ 只给最低保底（有位置即可，不挤别人）。
  episodic: 0.1,
};

/** 相关度阈值（与 `memory-retrieval.ts` 的 `MEMORY_RELEVANCE_FLOOR` 同值同源；此处只做**引用**）。 */
export const SLOT_RELEVANCE_FLOOR = 0.25;

/** 一条候选注入条目（分槽前的统一形状）。 */
export interface SlotCandidate {
  /** 稳定标识（记忆 id / 段名 / 条目 ref_id）——留痕与去重都靠它。 */
  id: string;
  /** 所属槽。 */
  slot: InjectionSlot;
  /** 分型键（记忆类型；非记忆条目给来源名，如 `position` / `project_skill`）。 */
  type: string;
  /** 归一化相关度 ∈ [0,1]（1 = 与当前任务强相关；`null` = 不适用，视为通过）。 */
  relevance: number | null;
  /** 龄期（天）——半衰期曲线的横轴。 */
  ageDays: number;
  /** 条目字符数（落账用）。 */
  chars: number;
  /** 人读摘要（留痕用，≤40 字）。 */
  preview?: string;
}

/** 一条**未注入**条目的留痕（夏克特：关键信息不被淹没，也不静默丢弃）。 */
export interface SlotFiltered {
  id: string;
  slot: InjectionSlot;
  type: string;
  /** 未注入原因（人读，含阈值/分数）。 */
  reason: string;
  relevance: number | null;
}

/** 一条**被槽位上限挤出**的条目（与"低于阈值"分开记：原因不同，处置也不同）。 */
export interface SlotOverflow {
  id: string;
  slot: InjectionSlot;
  type: string;
  score: number;
}

/** 分槽结果——可直接断言，也是落账的唯一来源。 */
export interface SlotPlan {
  /** 每槽最终入选的条目（按分数降序；`goal` 恒首位）。 */
  slots: Record<InjectionSlot, SlotCandidate[]>;
  /** 每槽入选条数。 */
  counts: Record<InjectionSlot, number>;
  /** 低于相关度阈值 ⇒ 未注入（逐条带原因）。 */
  filtered: SlotFiltered[];
  /** 槽位满额 ⇒ 未注入（逐条带分数）。 */
  overflow: SlotOverflow[];
  /** 入选条目字符数合计。 */
  chars: number;
  /** 入选条目数合计。 */
  items: number;
}

/**
 * 半衰期（天）——**只引用** `memory-decay.ts` 的真源表，不写第二份数值。
 * 类型不在表里 ⇒ 取 `default`（与 `baseHalfLifeDays` 同口径）。
 */
function halfLifeOf(type: string): number {
  const v = MEM_HALF_LIFE_DAYS[type];
  return typeof v === 'number' && v > 0 ? v : (MEM_HALF_LIFE_DAYS.default ?? 30);
}

/**
 * 加权分 = 半衰期 × 新鲜度（艾宾浩斯遗忘曲线）。
 *
 * `0.5 ** (ageDays / halfLife)` ∈ (0,1]：刚发生的 = 1，过了一个半衰期 = 0.5。
 * 再乘 `(1 + halfLife/30)` 让"更耐久的类型"在同新鲜度下略占先（偏好 90 天 > 语义 30 天 > 情景 7 天），
 * 但**不压过**新鲜度本身（乘子范围 1.23～4.0，而新鲜度可跨两个数量级）。
 */
export function slotScore(c: Pick<SlotCandidate, 'type' | 'ageDays'>): number {
  const hl = halfLifeOf(c.type);
  const freshness = Math.pow(0.5, Math.max(0, c.ageDays) / hl);
  return freshness * (1 + hl / 30);
}

/**
 * **纯函数**：先分槽 → 再排序 → 最后过滤。零 IO、零时钟（`ageDays` 由调用方算好传入）。
 *
 * 顺序是刻意的（方案 §5 S3 设计红线「先分槽后排序再过滤，顺序固定」）：
 *   ① 分槽：按 `candidate.slot` 归组——**先**把类型分开，避免情景挤占偏好；
 *   ② 排序：槽内按 `slotScore` 降序（同分按 `id` 稳定序，保证可复现）；
 *   ③ 过滤：`relevance != null && relevance < floor` ⇒ 出局并留痕；其余按保底 + 分数取前 `MAX_ITEMS_PER_SLOT`。
 *
 * 保底怎么落：先把该槽内**有保底类型**的条目按分数各取 `ceil(MAX × share)` 条（不超过该类型实际条数），
 *   再把剩余名额按分数从高到低补满（已入选的不重复）。保底只保证"有位置"，不保证"全进"。
 */
export function planInjectionSlots(
  candidates: readonly SlotCandidate[],
  opts?: { maxPerSlot?: number; floor?: number; floorShares?: Record<string, number> },
): SlotPlan {
  const maxPerSlot = Math.max(1, Math.trunc(opts?.maxPerSlot ?? MAX_ITEMS_PER_SLOT));
  const floor = Number.isFinite(opts?.floor) ? Number(opts!.floor) : SLOT_RELEVANCE_FLOOR;
  const shares = opts?.floorShares ?? TYPE_FLOOR_SHARES;

  const slots = Object.fromEntries(INJECTION_SLOTS.map((s) => [s, [] as SlotCandidate[]])) as Record<InjectionSlot, SlotCandidate[]>;
  const counts = Object.fromEntries(INJECTION_SLOTS.map((s) => [s, 0])) as Record<InjectionSlot, number>;
  const filtered: SlotFiltered[] = [];
  const overflow: SlotOverflow[] = [];

  for (const slot of INJECTION_SLOTS) {
    const group = candidates.filter((c) => c.slot === slot);
    // ③ 过滤（先于排序取位：低于阈值的条目**不占名额**，也不静默消失）
    const passed: SlotCandidate[] = [];
    for (const c of group) {
      if (c.relevance != null && c.relevance < floor) {
        filtered.push({
          id: c.id, slot, type: c.type, relevance: c.relevance,
          reason: `相关度 ${c.relevance.toFixed(2)} < 阈值 ${floor}（${c.preview ?? ''}）`.trim(),
        });
        continue;
      }
      passed.push(c);
    }
    // ② 排序（同分按 id 稳定序）
    const ranked = [...passed].sort((a, b) => slotScore(b) - slotScore(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // 保底：按类型各留位（保底之和 < 1，余量仍按分数竞争）
    const picked: SlotCandidate[] = [];
    const pickedIds = new Set<string>();
    for (const [type, share] of Object.entries(shares)) {
      const quota = Math.max(0, Math.ceil(maxPerSlot * share));
      if (quota <= 0) continue;
      let taken = 0;
      for (const c of ranked) {
        if (taken >= quota || picked.length >= maxPerSlot) break;
        if (c.type !== type || pickedIds.has(c.id)) continue;
        picked.push(c); pickedIds.add(c.id); taken += 1;
      }
    }
    // 余量按分数补满
    for (const c of ranked) {
      if (picked.length >= maxPerSlot) break;
      if (pickedIds.has(c.id)) continue;
      picked.push(c); pickedIds.add(c.id);
    }
    // 槽位满额 ⇒ 未注入（逐条留痕，不静默）
    for (const c of ranked) {
      if (pickedIds.has(c.id)) continue;
      overflow.push({ id: c.id, slot, type: c.type, score: Math.round(slotScore(c) * 1000) / 1000 });
    }
    // 槽内最终次序：按分数降序（保底入选的也回到分数序，避免"保底条目排在最前"的假象）
    picked.sort((a, b) => slotScore(b) - slotScore(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    slots[slot] = picked;
    counts[slot] = picked.length;
  }

  const all = INJECTION_SLOTS.flatMap((s) => slots[s]);
  return {
    slots, counts, filtered, overflow,
    chars: all.reduce((n, c) => n + Math.max(0, c.chars), 0),
    items: all.length,
  };
}

/** 落账形状（挂 `context_json.injection_slots`；**不新建表**，与 `roi_budget` 同槽位纪律）。 */
export interface InjectionSlotsRecord {
  at: string;
  /** 五槽入选条目（`id` / `type` / `chars` / `score`）——命中率复算的分子来源。 */
  slots: Record<InjectionSlot, Array<{ id: string; type: string; chars: number; score: number }>>;
  counts: Record<InjectionSlot, number>;
  /** 低于阈值未注入（逐条带原因）。 */
  filtered: SlotFiltered[];
  /** 槽位满额未注入。 */
  overflow: SlotOverflow[];
  items: number;
  chars: number;
  /** 本次用的阈值与上限（落账可核，不必回读常量）。 */
  threshold: { floor: number; maxPerSlot: number };
}

/** 把分槽结果折成落账形状（纯函数）。 */
export function toInjectionSlotsRecord(plan: SlotPlan, at: string): InjectionSlotsRecord {
  const slots = Object.fromEntries(
    INJECTION_SLOTS.map((s) => [s, plan.slots[s].map((c) => ({ id: c.id, type: c.type, chars: c.chars, score: Math.round(slotScore(c) * 1000) / 1000 }))]),
  ) as InjectionSlotsRecord['slots'];
  return {
    at, slots, counts: plan.counts, filtered: plan.filtered, overflow: plan.overflow,
    items: plan.items, chars: plan.chars,
    threshold: { floor: SLOT_RELEVANCE_FLOOR, maxPerSlot: MAX_ITEMS_PER_SLOT },
  };
}

/** 写 `context_json.injection_slots`（失败不影响装配——记账是副产品，不是前置）。 */
export function writeInjectionSlotsRecord(db: Database.Database, taskId: string, rec: InjectionSlotsRecord): void {
  try {
    db.prepare("UPDATE wa_tasks SET context_json = json_set(context_json, '$.injection_slots', json(?)) WHERE id = ?")
      .run(JSON.stringify(rec), taskId);
  } catch { /* 记账失败不影响装配 */ }
}

/** 读 `context_json.injection_slots`（无记录 ⇒ `null`；不编空账）。 */
export function readInjectionSlotsRecord(db: Database.Database, taskId: string): InjectionSlotsRecord | null {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
    const ctx = JSON.parse(String(row?.context_json ?? '{}')) as { injection_slots?: InjectionSlotsRecord };
    const rec = ctx.injection_slots;
    return rec && typeof rec === 'object' ? rec : null;
  } catch {
    return null;
  }
}

/**
 * 注入命中率（**可 SQL 复算**）：入选条目里，其记忆后来被证明"有用"的占比。
 *
 * 口径（与 `wa_context_injections` 同源，不另建表）：
 *   · 分母 = 本任务 `injection_slots` 里入选的**记忆类**条目数（`slot='memory'` 且 id 在 `wa_memories` 里）；
 *   · 分子 = 其中在 `wa_context_injections` 里 `outcome='completed'` 的条数（结局回填由既有收口路做）。
 * 读不到 ⇒ `null`（不编 0——"没算"与"算出来是 0"是两件事）。
 */
export function injectionHitRate(db: Database.Database, taskId: string): { hit: number; total: number; rate: number | null } | null {
  const rec = readInjectionSlotsRecord(db, taskId);
  if (!rec) return null;
  const ids = (rec.slots.memory ?? []).map((s) => String(s.id)).filter(Boolean);
  if (ids.length === 0) return { hit: 0, total: 0, rate: null };
  try {
    const placeholders = ids.map(() => '?').join(',');
    const row = db.prepare(
      `SELECT COUNT(*) AS n FROM wa_context_injections
        WHERE task_id = ? AND source = 'memory' AND outcome = 'completed' AND ref_id IN (${placeholders})`,
    ).get(taskId, ...ids) as { n?: number | null } | undefined;
    const hit = Number(row?.n) || 0;
    return { hit, total: ids.length, rate: hit / ids.length };
  } catch {
    return null;
  }
}

/**
 * 收口账的一行：**注入命中率**（与 `roiBudgetCheckLine` 同列同源，落在 `finalize_checks` 里）。
 *
 * 无分槽记录 ⇒ `null`（不出行，不编"命中率 0%"）。
 * 有记录但记忆类条目为 0 ⇒ 如实说"无记忆类条目"，不报 0%。
 */
export function injectionHitRateCheckLine(db: Database.Database, taskId: string): string | null {
  const rec = readInjectionSlotsRecord(db, taskId);
  if (!rec) return null;
  const counts = INJECTION_SLOTS.map((s) => `${s} ${rec.counts?.[s] ?? 0}`).join(' / ');
  const filteredNote = rec.filtered.length > 0
    ? `；低于阈值未注入 ${rec.filtered.length} 条（${rec.filtered.slice(0, 3).map((f) => `${f.id}:${f.reason}`).join('；')}${rec.filtered.length > 3 ? '…' : ''}）`
    : '';
  const overflowNote = rec.overflow.length > 0 ? `；槽位满额未注入 ${rec.overflow.length} 条` : '';
  const rate = injectionHitRate(db, taskId);
  if (!rate || rate.total === 0) {
    return `[INFO] 注入分槽：${counts}（共 ${rec.items} 条 / ${rec.chars} 字）${filteredNote}${overflowNote}；命中率：无记忆类条目（不报 0%）`;
  }
  const pct = rate.rate == null ? '—' : `${Math.round(rate.rate * 100)}%`;
  return `[INFO] 注入分槽：${counts}（共 ${rec.items} 条 / ${rec.chars} 字）${filteredNote}${overflowNote}；注入命中率 ${pct}（${rate.hit}/${rate.total}，口径：wa_context_injections outcome=completed）`;
}

/** 收口账的一行（无记录 ⇒ `null`；不编「未生效」）。 */
export function roiBudgetCheckLine(db: Database.Database, taskId: string): string | null {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
    const ctx = JSON.parse(String(row?.context_json ?? '{}')) as { roi_budget?: RoiBudgetRecord };
    const rec = ctx.roi_budget;
    if (!rec || typeof rec !== 'object') return null;
    // zx_20261208_5 S2-5「对账第三态」：曾经生效、现已降回，也是**要如实说出来**的一种状态。
    //   与另两态的分辨点：影子未生效（用户没开）/ 生效（这次真裁了）/ 已自动降回（护栏把开关拉回去了）。
    if (rec.guard?.degraded) {
      return `[WARN] 上下文按效预算：已自动降回影子（第 ${rec.guard.hits} 次命中：${rec.guard.reason}；样本 ${rec.guard.samples}）——本轮未改裁剪`;
    }
    // `off` 档：不是"样本不足"，是"这档根本不读账"——两者分开说，免得把配置当数据。
    if (rec.mode === 'off') {
      return '[INFO] 上下文按效预算：开关为 off（不算不裁，本轮未读取 ROI 账）';
    }
    const p = rec.proposal;
    if (!p || p.unchanged) {
      return `[INFO] 上下文按效预算（影子）：${p?.reason ?? '样本不足'}——本轮未改裁剪`;
    }
    const parts = (Object.entries(p.caps) as Array<[RoiCapSource, number]>).map(([src, cap]) => `${src} → ${cap} token`);
    return rec.applied
      ? `[INFO] 上下文按效预算：${parts.join(' / ')}；依据：样本 ${p.samples}（相关，非因果）`
      : `[INFO] 上下文按效预算（影子）：建议 ${parts.join(' / ')}；本轮未生效（开关关闭；相关，非因果）`;
  } catch {
    return null;
  }
}
