/**
 * zx_20261218_1 S3「估算-预算-步数同尺」：开工估算 vs 当前生效上限的**唯一一把尺**。
 *
 * 病根（17_4 台账 M-21）：任务 S4 开工估算 `task_estimate.tokens=40,076,316` / `steps=287`，
 *   而预算 `budget_max_tokens=20,000,000`、`max_steps=451`（估算为预算的 2 倍）——
 *   估算与预算/步数上限各说各话，没有任何一面告诉用户「估算已超预算」。
 *
 * 本模块是**纯函数·零依赖·零 IO**（无 import、不读库、不读环境、不取当前时间），
 * 可被 main 进程（`exec-budget.ts` 的预算解析旁注）与 renderer（`TaskBudgetSeat.tsx` 的一行）
 * 像 `exec-metrics.js` / `effective-budget.js` 一样直接引入 —— 同一输入必得同一输出，
 * **不允许**调用方再自己算一份 ratio。
 *
 * 铁律（方案 §6）：
 *   - **不擅自加预算**：本函数只「量」与「说」，绝不修改 `budgetMaxTokens` / `maxSteps`；
 *   - **缺估算 ⇒ unknown 且不编数**：估算缺失（null/undefined/非正数）时不显示 0、不编倍数；
 *   - **如实说**：`over_budget` 的 `line` 同时含估算数、预算数与「超预算」三样证据；
 *   - 步数与 Token **同尺**：两者任一超上限即 `over_budget`，`ratio` 取两者中较大的一把。
 */

/** 估算与上限的同尺判定档位。 */
export type EstimateBudgetLevel =
  /** 有估算，且（有上限可比时）估算未超上限。 */
  | 'ok'
  /** 估算已超当前生效上限（Token 或步数任一超）。 */
  | 'over_budget'
  /** 缺估算（或两把上限都无从而比）⇒ 如实说「未采集/无法比对」，不编数。 */
  | 'unknown';

/** 同尺输入：估算与上限各两把（Token / 步数），缺哪个都可传 null。 */
export interface EstimateBudgetInput {
  /** 开工预估 Token（`context_json.task_estimate.tokens`）；缺 ⇒ null。 */
  estimateTokens?: number | null;
  /** 开工预估步数（`context_json.task_estimate.steps`）；缺 ⇒ null。 */
  estimateSteps?: number | null;
  /** 当前生效 Token 上限（`effectiveBudgetOf(...).effectiveTokenLimit` 或 `resolveTaskBudget().maxTokens`）。 */
  budgetMaxTokens?: number | null;
  /** 步数上限（`context_json.max_steps`）；未设 ⇒ null。 */
  maxSteps?: number | null;
}

/** 同尺输出：`line` 可直接上屏 / 旁注，`ratio` 供调用方着色（**不**在调用方重算）。 */
export interface EstimateBudgetView {
  level: EstimateBudgetLevel;
  /** 估算 / 上限（Token 与步数两把中较大者）；无从可比或估算缺失 ⇒ null（不编数）。 */
  ratio: number | null;
  /** 一行可读文案：估算数、预算数、档位（超预算 / 在预算内 / 未采集）。 */
  line: string;
}

/** 正整数化：null / undefined / '' / NaN / ≤0 一律视作「缺」（不编 0）。 */
function positiveOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 千分位整数（与全仓 `toLocaleString()` 文案同款，固定 en-US 保证确定性）。 */
function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

/** 倍数/占比的确定性写法：≥1 倍写「约 x.xx 倍」，<1 写「约 xx%」。 */
function ratioText(r: number): string {
  return r >= 1 ? `约 ${r.toFixed(2)} 倍` : `约 ${Math.round(r * 100)}%`;
}

/**
 * 估算 vs 上限的同尺判定。
 *
 * - 缺估算（Token 与步数都为 null/非正数）⇒ `level='unknown'`、`ratio=null`，`line` **不含任何数字**；
 * - 有估算但两把上限都无从比 ⇒ `level='unknown'`、`ratio=null`，`line` 如实说「未设上限」；
 * - 有上限可比 ⇒ `ratio = max(estimatedTokens/budgetMaxTokens, estimateSteps/maxSteps)`，
 *   `ratio > 1` ⇒ `over_budget`，否则 `ok`。
 */
export function estimateBudgetView(input?: EstimateBudgetInput | null): EstimateBudgetView {
  const estT = positiveOrNull(input?.estimateTokens);
  const estS = positiveOrNull(input?.estimateSteps);
  const budT = positiveOrNull(input?.budgetMaxTokens);
  const budS = positiveOrNull(input?.maxSteps);

  // 缺估算：如实说「未采集」，不编数（文案里一个数字都不放）。
  if (estT == null && estS == null) {
    return { level: 'unknown', ratio: null, line: '开工估算未采集：暂无估算，无法与预算比对' };
  }

  const tRatio = estT != null && budT != null ? estT / budT : null;
  const sRatio = estS != null && budS != null ? estS / budS : null;
  const ratios = [tRatio, sRatio].filter((r): r is number => r != null);

  /** 拼接 Token / 步数两段证据（有估算是前提，上限缺的那段只写真数不编倍）。 */
  const segT = estT == null
    ? ''
    : budT == null
      ? `估算 ${fmtInt(estT)} token（未设 Token 预算上限）`
      : `估算 ${fmtInt(estT)} token / 预算 ${fmtInt(budT)} token（${ratioText(tRatio as number)}）`;
  const segS = estS == null
    ? ''
    : budS == null
      ? `估算 ${fmtInt(estS)} 步（未设步数上限）`
      : `估算 ${fmtInt(estS)} 步 / 步数上限 ${fmtInt(budS)} 步（${ratioText(sRatio as number)}）`;
  const segs = [segT, segS].filter(Boolean).join('；');

  // 有估算但两把上限都没法比 ⇒ 无法判定（不编倍数）。
  if (ratios.length === 0) {
    return { level: 'unknown', ratio: null, line: `开工估算：${segs}` };
  }

  const ratio = Math.max(...ratios);
  if (ratio > 1) {
    return { level: 'over_budget', ratio, line: `开工估算已超预算：${segs}` };
  }
  return { level: 'ok', ratio, line: `开工估算在预算内：${segs}` };
}
