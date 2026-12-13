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
import type { TokenChars, TokenLedger } from './token-ledger.js';

/** 落进 `execution_metrics.token_breakdown` 的形状（七源齐备 + 裁剪账）。 */
export interface TokenBreakdownRecord extends TokenLedger {
  /** 每源被预算裁掉的字符数（七源齐备，未裁者 0）。 */
  trimmedChars: TokenChars;
  /** 本次上下文预算（token）。0 ⇒ 未启用预算。 */
  budgetTokens: number;
  /** 裁完仍超预算（不可裁的源本身即超）——如实落账，不谎报达标。 */
  overBudget: boolean;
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
    ...(input.tokenBreakdown ? { token_breakdown: input.tokenBreakdown } : {}),
    ...(input.toolFold ? { tool_fold: input.toolFold } : {}),
    ...(input.callsTotal !== undefined ? { callsTotal: input.callsTotal } : {}),
    ...(input.runsTotal !== undefined ? { runsTotal: input.runsTotal } : {}),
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
