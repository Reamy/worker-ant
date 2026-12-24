/**
 * zx_20261018_1 批七「账」（王阳明·知行合一 / 道德经·少则得）：`execution_metrics` 的**唯一写口**。
 *
 * 病根（zx_20260928 D4 的老账）：`execution_metrics` 有**四个收口出口**（finalize_completed /
 *   finalize_paused / run_close / 旁路 token 并账 reconcile）。此前每个出口各写一段 JSON——
 *   形状靠"逐字同构"的口头约定维持：谁多写一个键、谁漏写一个键，读方（产出率 / 步数估计 /
 *   archetype 统计）都读不出来，且**没有一处能保证它们写的是同一件事**。
 *
 * 本模块把"写"收成一处：
 *   · `writeExecutionMetrics` —— 合并进 `context_json.execution_metrics`（**保留未知兄弟键**，
 *     不做裸对象整体覆写——`feedback_json_column_overwrite_wipes_siblings`），并附带
 *     `token_breakdown`（七源分账，批七新增）。
 *   · `reconcileExecutionTokens` —— 旁路子 LLM 的 token 并账（收口内容门在首次落账后才发生的花费），
 *     同一处改 `cost_estimate.tokens` 与 `execution_metrics.totalTokens`，不再两段各改一半。
 *
 * 纪律：本模块只认 `taskId` 与既有 `context_json`；不读任务行以外的东西、不触别表。
 */
import type Database from 'better-sqlite3';
import { withSourceChars, type TokenChars, type TokenLedger } from './token-ledger.js';
import { TOKEN_CHARS_PER_UNIT } from './token-estimate.js';
// zx_20261216_4 S3「步级上下文瘦身」：收口把步级归因行汇总挂进 `token_breakdown.step_attribution`。
import { stepAttributionRowsOf, summarizeStepAttribution, type StepAttributionSummary } from './injection-bill.js';

/** 落进 `execution_metrics.token_breakdown` 的形状（七源齐备 + 裁剪账）。 */
export interface TokenBreakdownRecord extends TokenLedger {
  /** 每源被预算裁掉的字符数（七源齐备，未裁者 0）。 */
  trimmedChars: TokenChars;
  /** 本次上下文预算（token）。0 ⇒ 未启用预算。 */
  budgetTokens: number;
  /** 裁完仍超预算（不可裁的源本身即超）——如实落账，不谎报达标。 */
  overBudget: boolean;
  /**
   * zx_20261216_4 S3「步级上下文瘦身」：步级归因汇总（首/末/峰值 promptTokens + 末行五源占比 + 折叠总账）。
   * 账上没有归因行（老任务/无账单）⇒ **不出现这个键**（形状逐字不变，不编 0）。
   */
  step_attribution?: StepAttributionSummary;
}

/**
 * zx_20261216_4 S3「步级上下文瘦身」：`token_breakdown` 的**唯一构造点**。
 *
 * 原在 agent-executor 的 `ctxTokenBreakdown` 闭包里，逐字搬到本文件（为守住 R-75a 执行体行数额度）；
 * 语义一字未改：`output` 源按本次 provider 实报的输出 token 换算字符（`totalCompletionTokens × 4`）。
 */
export function buildTokenBreakdown(
  ledger: TokenLedger | null,
  trim: { trimmedChars: TokenChars; budgetTokens: number; overBudget: boolean } | null,
  completionTokens: number,
): TokenBreakdownRecord | undefined {
  if (!ledger || !trim) return undefined;
  const outputChars = Math.max(0, Math.round(completionTokens)) * TOKEN_CHARS_PER_UNIT;
  return {
    ...withSourceChars(ledger, 'output', outputChars),
    trimmedChars: trim.trimmedChars,
    budgetTokens: trim.budgetTokens,
    overBudget: trim.overBudget,
  };
}

/**
 * zx_20261204_3 S3「省」：工具输出折叠的**同一把尺**——原始/折叠后字符、折叠次数、仓占用。
 * `mode` 必须一起落账：`shadow` 的 `foldedChars` 是"若开启"的假定值，不写 mode 就会被读成实测。
 */
export interface ToolFoldMetrics {
  mode: string;
  calls: number;
  foldedCalls: number;
  rawChars: number;
  foldedChars: number;
  storeEntries?: number;
  storeBytes?: number;
  evicted?: number;
}

export interface ExecutionMetricsInput {
  archetype: string;
  stepsUsed: number;
  totalTokens: number;
  hasDeliverable: boolean;
  tokenBreakdown?: TokenBreakdownRecord;
  /** 缺省不写（老调用点/人工收口不编造）。有值时合并进 `execution_metrics.tool_fold`。 */
  toolFold?: ToolFoldMetrics;
  /** zx_20261213_1 F10：跨 run 的模型调用/重跑总数（stepsUsed 只记最后一次 run）。 */
  callsTotal?: number;
  runsTotal?: number;
  /** zx_20261214_1 B9（M6）：实际用量 vs 开工预估的偏差%（>0 超预估；缺省不写，不编 0）。 */
  estBiasPct?: number;
}

/**
 * zx_20261213_1 F10/F11：从事件流数「累计调用次数 / 重跑次数」。
 * `stepsUsed` 是最后一次 run 的步数，而 `tokens_used` 跨 run 累计——两者口径不同域；
 * 界面需要 callsTotal/runsTotal 才能把「累计」说清。读不到返回 0（不补假数）。
 */
export function countModelUsage(db: Database.Database, taskId: string): { callsTotal: number; runsTotal: number } {
  try {
    const r = db.prepare(
      "SELECT COUNT(*) AS c, COUNT(DISTINCT json_extract(payload, '$.runId')) AS r FROM wa_event_log WHERE aggregate_id = ? AND event_type = 'task.step_model'",
    ).get(taskId) as { c?: number; r?: number } | undefined;
    return { callsTotal: Number(r?.c) || 0, runsTotal: Number(r?.r) || 0 };
  } catch { return { callsTotal: 0, runsTotal: 0 }; }
}

function readContextJson(db: Database.Database, taskId: string): Record<string, unknown> {
  const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string } | undefined;
  return JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
}

function writeContextJson(db: Database.Database, taskId: string, ctx: Record<string, unknown>): void {
  db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
}

/**
 * 合并写 `execution_metrics`。四个出口都调它——同一形状、同一处、同一把尺。
 * 失败向上抛（调用方各自的 try/catch 保留既有 best-effort 语义，不在此吞掉）。
 */
export function writeExecutionMetrics(db: Database.Database, taskId: string, input: ExecutionMetricsInput): void {
  const ctx = readContextJson(db, taskId);
  const prev = ctx.execution_metrics && typeof ctx.execution_metrics === 'object'
    ? (ctx.execution_metrics as Record<string, unknown>)
    : {};
  ctx.execution_metrics = {
    ...prev,
    archetype: input.archetype,
    stepsUsed: input.stepsUsed,
    totalTokens: input.totalTokens,
    hasDeliverable: input.hasDeliverable,
    // zx_20261216_4 S3：收口把步级归因行汇总挂进既有 `token_breakdown.step_attribution`
    //   （无归因行 ⇒ 原样返回，形状逐字不变；有行才出现这个键）。
    ...(input.tokenBreakdown
      ? {
          token_breakdown: (() => {
            const step_attribution = summarizeStepAttribution(stepAttributionRowsOf(ctx));
            return step_attribution ? { ...input.tokenBreakdown, step_attribution } : input.tokenBreakdown;
          })(),
        }
      : {}),
    ...(input.toolFold ? { tool_fold: input.toolFold } : {}),
    ...(input.callsTotal !== undefined ? { callsTotal: input.callsTotal } : {}),
    ...(input.runsTotal !== undefined ? { runsTotal: input.runsTotal } : {}),
    ...(input.estBiasPct !== undefined ? { estBiasPct: input.estBiasPct } : {}),
  };
  writeContextJson(db, taskId, ctx);
}

/**
 * zx_20261204_10 S3：`run_close` settle 后的**再合并**写口。
 *
 * 病根：`runCloseSection` 用收口前那份内存 `ctxJson` 整份回写，会把先前的 `execution_metrics` 抹掉
 * （真标本 S4/S7/S8/S9 全无账）。收口 settle 后经本函数再合并一次——仍是 `writeExecutionMetrics`
 * 这一个实现，幂等；单独命名是为了让“这条收口路真的写了账”可被 rr 按语句形状钉住。
 */
export function writeRunCloseMetrics(db: Database.Database, taskId: string, input: ExecutionMetricsInput): void {
  writeExecutionMetrics(db, taskId, input);
}

/**
 * zx_20261213_3 S5「做准」：首屏 / 账本**同一份**读数视图。
 *
 * 病根（治 T5）：步数与 Token 原先在界面侧各读各的——首屏「预算账位」自己数
 *   `Number(ctx.tokens_used)` / `execution_metrics.callsTotal`，「步数」徽标另走
 *   `stepsLedgerOf`，两处各抄一遍字段名与回退顺序；谁先改一处就悄悄漂开。
 *
 * 本函数是**唯一派生点**：`stepsUsed` / `callsTotal` / `runsTotal` / `tokensUsed` 的
 *   取值与回退顺序只在这里写一次，首屏与账本都调它（renderer 直接跨 root 引本模块，
 *   与 `effective-budget.ts` 同形；本模块对 renderer 只有纯函数 + 类型，无 DB 副作用）。
 *
 * 回退顺序（运行中优先实时，收口后读落账）：
 *   1. `live`（引擎心跳推进的实时值）——仅有值时覆盖；
 *   2. `context_json.execution_metrics`（唯一写口 `writeExecutionMetrics` 落的账）；
 *   3. `context_json.tokens_used` / `steps_ledger.used`（老任务没有 execution_metrics）。
 * 读不到一律 0（**不补假数**：没记过 ≠ 是 0，调用方自行决定怎么显示）。
 */
export interface ExecMetricsLiveInput {
  /** 运行中实时已用 Token（引擎心跳）。 */
  tokensUsed?: number | null;
  /** 运行中实时步数（本次 run）。 */
  stepsUsed?: number | null;
  /**
   * zx_20261214_2 S5「首屏预估/效率/偏差同源上屏」：运行中实时偏差%
   * （引擎 `exec-step.ts` 已在心跳里算好 `estBiasPct`，此处只做归一化转递）。
   * 缺省 / 非有限数 ⇒ 不覆盖落账值（不编 0）。
   */
  estBiasPct?: number | null;
}

/**
 * 步数 / Token 的唯一读数视图。`source` 恒为 `'exec-metrics'`——rr 可据此断言
 * 「首屏显示的这组数就是本模块算出来的那一份」，而不是页面上另算的第二份。
 */
export interface ExecMetricsView {
  source: 'exec-metrics';
  stepsUsed: number;
  callsTotal: number;
  runsTotal: number;
  tokensUsed: number;
  /** 是否含运行中实时值（true = 至少一项取自 `live`）。 */
  live: boolean;

  // ── zx_20261214_2 S5「预估 / 效率 / 偏差」三项：**同一份真源的三项读数** ──
  //   首屏把「预估—实际—偏差」并列上屏，三项都必须出自本函数（与上面 stepsUsed/tokensUsed
  //   同一份派生），页面/组件不得再去 `context_json` 里各读一遍字段另算第二份。
  /** 开工预估步数（`context_json.task_estimate.steps`）；未预估 ⇒ null（**不编 0**）。 */
  estimateSteps: number | null;
  /** 开工预估 Token（`context_json.task_estimate.tokens`）；未预估 ⇒ null（**不编 0**）。 */
  estimateTokens: number | null;
  /**
   * 实际 vs 开工预估的偏差%（>0 超预估）：运行中取心跳 `live.estBiasPct`，
   * 收口后读 `execution_metrics.estBiasPct`（唯一写口落的账）；都没有 ⇒ null。
   */
  estBiasPct: number | null;
  /** 偏差是否取自运行中实时值（true = 心跳命中，**不是**落账值）。 */
  estBiasLive: boolean;
  /**
   * 是否**真记过**步数（心跳有值，或落账里出现过步数字段）。
   * 用来区分「0 步」与「没采集到」——后者要如实写「未采集」，不是 0。
   */
  stepsRecorded: boolean;
  /**
   * 步数上限（`context_json.max_steps`）；未设 / 0 / 负 / 非数 ⇒ null（**不编 0**）。
   * zx_20261218_2 B3（M-14）：步数上限与预估/实际读数同出本模块（唯一读点），
   * 预算账位只吃 `execView.maxSteps`，不再直读 `ctx.max_steps`。
   */
  maxSteps: number | null;
}

function finiteOr(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** 取有限数，取不到 ⇒ null（S5：**不拿 0 冒充「没采集到」**）。 */
function finiteOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 取正有限数（预估类字段：0 / 负数 / 缺省都算「未预估」）⇒ 否则 null。 */
function positiveOrNull(v: unknown): number | null {
  const n = finiteOrNull(v);
  return n != null && n > 0 ? n : null;
}

export function deriveExecMetricsView(ctxJson: unknown, live?: ExecMetricsLiveInput | null): ExecMetricsView {
  const ctx = (() => {
    if (ctxJson && typeof ctxJson === 'object') return ctxJson as Record<string, unknown>;
    try { return JSON.parse(String(ctxJson ?? '{}')) as Record<string, unknown>; } catch { return {} as Record<string, unknown>; }
  })();
  const em = (ctx.execution_metrics && typeof ctx.execution_metrics === 'object'
    ? ctx.execution_metrics
    : {}) as { stepsUsed?: unknown; callsTotal?: unknown; runsTotal?: unknown; totalTokens?: unknown; estBiasPct?: unknown };
  const ledger = (ctx.steps_ledger && typeof ctx.steps_ledger === 'object' ? ctx.steps_ledger : {}) as { used?: unknown };

  const persistedTokens = finiteOr(em.totalTokens, finiteOr(ctx.tokens_used, 0));
  const persistedSteps = finiteOr(em.stepsUsed, finiteOr(ledger.used, 0));

  const liveTokens = typeof live?.tokensUsed === 'number' && Number.isFinite(live.tokensUsed) ? live.tokensUsed : null;
  const liveSteps = typeof live?.stepsUsed === 'number' && Number.isFinite(live.stepsUsed) ? live.stepsUsed : null;

  // ── zx_20261214_2 S5：预估 / 偏差也在这里取（同一份 ctx、同一次调用），不另算第二份 ──
  const te = (ctx.task_estimate && typeof ctx.task_estimate === 'object' ? ctx.task_estimate : {}) as { steps?: unknown; tokens?: unknown };
  const liveBias = typeof live?.estBiasPct === 'number' && Number.isFinite(live.estBiasPct) ? live.estBiasPct : null;
  const persistedBias = finiteOrNull(em.estBiasPct);

  return {
    source: 'exec-metrics',
    stepsUsed: liveSteps != null ? Math.max(0, liveSteps) : persistedSteps,
    callsTotal: finiteOr(em.callsTotal, 0),
    runsTotal: finiteOr(em.runsTotal, 0),
    tokensUsed: liveTokens != null ? Math.max(0, liveTokens) : persistedTokens,
    live: liveTokens != null || liveSteps != null,
    estimateSteps: positiveOrNull(te.steps),
    estimateTokens: positiveOrNull(te.tokens),
    estBiasPct: liveBias != null ? liveBias : persistedBias,
    estBiasLive: liveBias != null,
    // 心跳有步数、或落账里**出现过**步数字段（含 0）都算「记过」；两处都没有 ⇒ 未采集。
    stepsRecorded: liveSteps != null || finiteOrNull(em.stepsUsed) != null || finiteOrNull(ledger.used) != null,
    // zx_20261218_2 B3（M-14）：步数上限也在这同一份 ctx 读取里派生（positiveOrNull：0/负/缺 ⇒ null）。
    maxSteps: positiveOrNull(ctx.max_steps),
  };
}

export interface BudgetWaterView {
  /** 水位 0..1（上限未设 ⇒ null：没有分母就不编百分比）。 */
  waterPct: number | null;
  /** 剩余 token（上限未设 ⇒ null）。超支时为负——如实显示「已超」。 */
  remainingTokens: number | null;
}

/**
 * zx_20261213_3 S5「预算水位」：已用 / 上限 → 水位 + 剩余，**一处算**。
 * 上限口径由 `effective-budget.ts` 给（本函数不判断上限从哪来，只做换算）。
 */
export function budgetWaterOf(tokensUsed: number, effectiveTokenLimit: number): BudgetWaterView {
  const limit = Number(effectiveTokenLimit);
  const used = Number(tokensUsed);
  if (!Number.isFinite(limit) || limit <= 0) return { waterPct: null, remainingTokens: null };
  const u = Number.isFinite(used) && used > 0 ? used : 0;
  return { waterPct: u / limit, remainingTokens: limit - u };
}

/**
 * zx_20261213_3 S5「口径唯一」：心跳 → 实时读数入参的**归一化只此一处**。
 * 字段名（`totalTokens` / `step`）与类型兜底（数字 / 数字串 / 空串）都在本模块写一次，
 * 页面侧只把 `liveStatus` 原样递进来——否则「首屏」又会自己抄一遍回退顺序，漂开复发。
 * 两个字段都读不出 ⇒ null（如实表示「没有实时值」，不编 0）。
 */
export function liveMetricsOf(raw: unknown): ExecMetricsLiveInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { totalTokens?: unknown; step?: unknown; estBiasPct?: unknown };
  const num = (v: unknown): number | null => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  };
  const tokensUsed = num(o.totalTokens);
  const stepsUsed = num(o.step);
  // zx_20261214_2 S5：心跳里的偏差%同样只在此处归一化（`exec-step.ts` 逐 step 算好）。
  const estBiasPct = num(o.estBiasPct);
  return tokensUsed == null && stepsUsed == null && estBiasPct == null ? null : { tokensUsed, stepsUsed, estBiasPct };
}

export interface ReconcileResult {
  changed: boolean;
  totalTokens: number;
}

/**
 * 旁路 token 并账：`sideNow > sideAtFirstPersist` 时把增量并回
 * `cost_estimate.tokens` / `cost_estimate.sideTokens` / `execution_metrics.totalTokens`。
 * 首次落账时已并入的部分**不重复加**（差值口径），与旧实现逐字同义。
 */
export function reconcileExecutionTokens(
  db: Database.Database,
  taskId: string,
  o: { fallbackTotal: number; sideNow: number; sideAtFirstPersist: number },
): ReconcileResult {
  if (!(o.sideNow > o.sideAtFirstPersist)) return { changed: false, totalTokens: o.fallbackTotal };
  const ctx = readContextJson(db, taskId);
  const cePrev = (ctx.cost_estimate as { tokens?: number } | undefined)?.tokens;
  const baseTotal = Number(cePrev) || o.fallbackTotal;
  const realNow = baseTotal + (o.sideNow - o.sideAtFirstPersist);
  if (ctx.cost_estimate && typeof ctx.cost_estimate === 'object') {
    (ctx.cost_estimate as Record<string, unknown>).tokens = realNow;
    (ctx.cost_estimate as Record<string, unknown>).sideTokens = o.sideNow;
  }
  if (ctx.execution_metrics && typeof ctx.execution_metrics === 'object') {
    (ctx.execution_metrics as Record<string, unknown>).totalTokens = realNow;
  }
  writeContextJson(db, taskId, ctx);
  return { changed: true, totalTokens: realNow };
}

/**
 * zx_20261217_1 B4（修 M-36）：人工 `task:updateStatus('completed')` 收口后的**账目补齐**。
 *
 * 病根（真标本 S_final）：走人工收口（`via=task:updateStatus`）后 `context_json.cost_estimate` 缺失，
 *   而 `cost_used`=19.40、`tokens_used`=9.44M 与 `execution_metrics.totalTokens`=10.17M 两口径并存却无说明。
 * 处置（保守、不编数）：
 *   · `cost_estimate` 缺且确有 cost_used/tokens_used ⇒ 以已落账真值补出（标 `source: manual_updateStatus_backfill`，
 *     不冒充引擎估值；已有 `cost_estimate` 一律不动）；
 *   · zx_20261221_1 S3（修 M-03）：`cost_estimate` **在场但 `cost` 非有限数**且 `cost_used>0`
 *     （18_12 S6/S7 真标本：人工完成的任务只有 `inputTokens/outputTokens`）⇒ **只补** `cost/currency/model/source`，
 *     既有 `inputTokens`/`outputTokens` 等字段一字不动；已有有限 `cost` ⇒ 不覆盖（幂等）；
 *   · 两口径不等且 >0 ⇒ 落 `token_accounting` 说明（tokens_used=主账；execution_metrics.totalTokens 含附属调用），不悄悄改数。
 * 幂等：第二次调用无变化返回 filledCost=false。
 */
export function backfillManualCompletionAccounting(
  db: Database.Database,
  taskId: string,
): { filledCost: boolean; tokenViewsDiffer: boolean } {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
    if (!row) return { filledCost: false, tokenViewsDiffer: false };
    const ctx = JSON.parse(row.context_json || '{}') as Record<string, unknown>;
    const tokensUsed = Number(ctx.tokens_used) || 0;
    const costUsed = Number(ctx.cost_used) || 0;
    let filledCost = false;
    let tokenViewsDiffer = false;
    const ms = ctx.model_selection as { model?: unknown } | undefined;
    /** 非有限数（null/undefined/空串/NaN/'abc'）⇒ null；0 是合法有限数（不覆盖）。 */
    const finiteCost = (v: unknown): number | null => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    /** 只补缺键：已有非空串就不覆盖（不悄悄改别人写的账）。 */
    const missingStr = (v: unknown): boolean => !(typeof v === 'string' && v.trim() !== '');
    if (!ctx.cost_estimate && (costUsed > 0 || tokensUsed > 0)) {
      ctx.cost_estimate = {
        cost: costUsed,
        currency: 'CNY',
        tokens: tokensUsed,
        model: typeof ms?.model === 'string' ? ms.model : null,
        source: 'manual_updateStatus_backfill',
      };
      filledCost = true;
    } else if (ctx.cost_estimate && typeof ctx.cost_estimate === 'object' && !Array.isArray(ctx.cost_estimate)) {
      // zx_20261221_1 S3（M-03）：cost_estimate 在场但 cost 非有限数 + cost_used>0 ⇒ 只补 cost 及缺失的身份键。
      const ce = ctx.cost_estimate as Record<string, unknown>;
      if (finiteCost(ce.cost) === null && costUsed > 0) {
        ce.cost = costUsed;
        if (missingStr(ce.currency)) ce.currency = 'CNY';
        if (missingStr(ce.model)) ce.model = typeof ms?.model === 'string' ? ms.model : null;
        if (missingStr(ce.source)) ce.source = 'manual_updateStatus_backfill_cost';
        filledCost = true;
      }
    }
    const em = ctx.execution_metrics as { totalTokens?: unknown } | undefined;
    const emTotal = Number(em?.totalTokens);
    if (Number.isFinite(emTotal) && emTotal > 0 && tokensUsed > 0 && emTotal !== tokensUsed) {
      const prev = ctx.token_accounting as { tokens_used?: unknown; execution_metrics_total?: unknown } | undefined;
      if (!prev || Number(prev.tokens_used) !== tokensUsed || Number(prev.execution_metrics_total) !== emTotal) {
        ctx.token_accounting = {
          tokens_used: tokensUsed,
          execution_metrics_total: emTotal,
          note: '两口径并存：tokens_used=主账（步进累计）；execution_metrics.totalTokens 含附属调用',
        };
        tokenViewsDiffer = true;
      }
    }
    if (filledCost || tokenViewsDiffer) {
      db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
    }
    return { filledCost, tokenViewsDiffer };
  } catch {
    return { filledCost: false, tokenViewsDiffer: false };
  }
}
