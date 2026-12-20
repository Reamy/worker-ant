/**
 * zx_20261219_4 S1「引擎复算进 finalize 主路径」（管子·度量衡 / 康德·可公开检验 / 维特根斯坦·意义即用法）。
 *
 * 病根（方案 §2.1）：`finalize_task` 占 84.5% 的完成出口只写「收口方自评」分（`completion_quality.via='finalize_task'`），
 *   `assessCompletionQuality` 六维 + 五维标准卡只在 `run_close` 路径跑 —— 12-01 以来 226 个完成任务的
 *   `quality_rubric` 只有 7 条（3.1%），`TaskDetailPage` 的双栏对主路径恒显示「复算未采集」，
 *   `engine.quality_rubric` 开关文案承诺「开 ⇒ 以标准卡总分替换基础分」也在主路径名实不符。
 *
 * 本模块只做**桥接**（不新造第二把尺、不改既有分数公式）：
 *   ① 从 `context_json` 取引擎复算需要的既有输入（步数/用量/预算/上限/形态——与 `assessCompletionQuality` 同源口径）；
 *   ② 调**注入的**既有 `assessCompletionQuality`（agent-executor 导出，经 ToolDeps 注入，避免与执行体成环）；
 *   ③ 收口后读回 `quality_rubric`（`applyQualityRubric` 影子/硬闸都落），给出：
 *        · `engine`：独立引擎读数 `{ score, via: 'engine_recompute', feedback, at }`（不改 `completion_quality`）；
 *        · `rubric`：五维标准卡记录（缺形态/不可算 ⇒ null，不编分）；
 *        · `replacedBaseScore`：`engine.quality_rubric` 开启且 rubric 总分可得 ⇒ `min(95, total)`（与 `assessCompletionQuality`
 *          的 `Math.min(95, applyQualityRubric(...).score)` 同一上限）；关或不可得 ⇒ null（调用方回退自评基线分）。
 *
 * 边界：零 electron / 零网络 / 零 LLM；只读 DB + 写（由 `assessCompletionQuality` 内部）`quality_rubric`。
 */

import type Database from 'better-sqlite3';
import {
  qualityRubricEnabled,
  readQualityRubricRecord,
  type QualityRubricRecord,
} from './quality-rubric-chain.js';

/** 既有引擎六维评估函数的窄面（生产＝agent-executor 的 `assessCompletionQuality`，经 ToolDeps 注入）。 */
export type EngineAssessFn = (
  db: Database.Database,
  taskId: string,
  stepCount: number,
  tokensUsed: number,
  budgetTokens: number,
  maxSteps: number,
  workingDir: string,
  archetype?: string,
  runArtifacts?: { mutations: number; newDeliverables: number },
) => { score: number; feedback: string };

/** `context_json.engine_quality` 的唯一落账形状（独立于 `completion_quality`；缺键=旧账）。 */
export interface EngineQualityRecord {
  score: number;
  via: 'engine_recompute';
  feedback: string;
  at: string;
}

/** 引擎复算输入（全部来自既有 ctxJson 字段；取不到按 0/缺省，与既有 `assessCompletionQuality` 同口径）。 */
export interface EngineQualityInputs {
  stepCount: number;
  tokensUsed: number;
  budgetTokens: number;
  maxSteps: number;
  archetype?: string;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * 纯函数：从 `context_json` 取引擎复算输入——**同一口径**优先级：
 *   · stepCount：`execution_metrics.stepsUsed` → `steps_total`（前者与执行体同源，后者是旧账兜底）；
 *   · tokensUsed：`tokens_used` → `execution_metrics.totalTokens` → `cost_estimate.tokens`；
 *   · budgetTokens：`budget_max_tokens`；maxSteps：`max_steps`；archetype：`archetype`（非空串才算）。
 * 取不到 ⇒ 0 / undefined（不编数，不抛）。
 */
export function engineQualityInputsFromContext(ctx: unknown): EngineQualityInputs {
  const c = (ctx && typeof ctx === 'object' ? ctx : {}) as Record<string, unknown>;
  const em = (c.execution_metrics && typeof c.execution_metrics === 'object' ? c.execution_metrics : {}) as Record<string, unknown>;
  const ce = (c.cost_estimate && typeof c.cost_estimate === 'object' ? c.cost_estimate : {}) as Record<string, unknown>;
  const stepCount = num(em.stepsUsed) || num(c.steps_total);
  const tokensUsed = num(c.tokens_used) || num(em.totalTokens) || num(ce.tokens);
  const budgetTokens = num(c.budget_max_tokens);
  const maxSteps = num(c.max_steps);
  const archetype = typeof c.archetype === 'string' && c.archetype.trim() ? c.archetype.trim() : undefined;
  return { stepCount, tokensUsed, budgetTokens, maxSteps, archetype };
}

export interface RecomputeEngineQualityOptions {
  workingDir: string;
  assess: EngineAssessFn;
  /** 注入时钟（受控回归用；缺省 Date.now）。 */
  now?: () => number;
}

export interface RecomputeEngineQualityResult {
  engine: EngineQualityRecord;
  /** `context_json.quality_rubric` 新写入的记录（形态未知/不可算 ⇒ null，不编分）。 */
  rubric: QualityRubricRecord | null;
  /** 开关 `engine.quality_rubric` 开启且 rubric 总分可得 ⇒ 用于替换基础分的值（`min(95, total)`）；否则 null。 */
  replacedBaseScore: number | null;
}

/**
 * 在 `finalize_task` 收口那一刻（验收已落账、最终写库之前）跑一次确定性引擎复算：
 * 调注入的 `assess`（既有六维 + 标准卡旁挂）→ 从刚写入的 DB `context_json` 读回 `quality_rubric`。
 * 返回 null 仅当读不到/坏上下文（不编分）；`assess` 自身失败时它按既有行为返回兜底分。
 */
export function recomputeEngineQuality(
  db: Database.Database,
  taskId: string,
  opts: RecomputeEngineQualityOptions,
): RecomputeEngineQualityResult | null {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
    let ctx: unknown = {};
    try {
      ctx = JSON.parse(String(row?.context_json ?? '{}'));
    } catch {
      ctx = {};
    }
    const inputs = engineQualityInputsFromContext(ctx);
    const q = opts.assess(
      db, taskId, inputs.stepCount, inputs.tokensUsed, inputs.budgetTokens, inputs.maxSteps,
      opts.workingDir, inputs.archetype,
    );
    if (!q || typeof q.score !== 'number' || !Number.isFinite(q.score)) return null;
    const nowMs = (opts.now ?? (() => Date.now()))();
    const at = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
    // assess 内部的 applyQualityRubric 已把 rubric 写到 DB（影子模式也落）——读回同一份，不另算第二遍。
    let rubric: QualityRubricRecord | null = null;
    try {
      const after = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
      let afterCtx: unknown = null;
      try { afterCtx = JSON.parse(String(after?.context_json ?? 'null')); } catch { afterCtx = null; }
      rubric = readQualityRubricRecord(afterCtx);
    } catch { rubric = null; }
    const replacedBaseScore = qualityRubricEnabled(db) && rubric && typeof rubric.total === 'number' && Number.isFinite(rubric.total)
      ? Math.min(95, rubric.total)
      : null;
    return {
      engine: {
        score: q.score,
        via: 'engine_recompute',
        feedback: typeof q.feedback === 'string' ? q.feedback : '',
        at,
      },
      rubric,
      replacedBaseScore,
    };
  } catch {
    return null;
  }
}
