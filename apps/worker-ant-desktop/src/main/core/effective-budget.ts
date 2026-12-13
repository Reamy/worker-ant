/**
 * zx_20261205_4 D2「闸」：**生效预算**的纯读数（只读，不改设置）。
 *
 * 病根：项目任务预算 4M，全局策略 3M；`engine.token_gate_on_real_usage=false` 时
 *   band/策略按 legacy 判，界面上的 4M 只是展示数字；一旦切真实闸，3M 策略会先于
 *   4M 任务预算硬停。用户需要一眼看到"当前谁在生效"。
 */
export interface EffectiveBudgetInput {
  /** 本任务真实已用（展示用）。 */
  taskTokensUsed: number;
  taskCostUsed: number;
  /** 任务级 Token 上限（0/缺省 = 未设）。 */
  taskMaxTokens?: number;
  /** 项目级 Token 上限（0 = 未设）。 */
  projectMaxTokens: number;
  /** 任务级费用上限（0/缺省 = 未设）。 */
  taskMaxCost?: number;
  projectMaxCost: number;
  /** 全局策略 Token 上限（0 = 未设/不评）。 */
  policyTokens: number;
  /** 当前闸口径：`real` / `legacy`。 */
  gateMode: string;
}

export type BudgetTokenSource = 'task' | 'project' | 'policy' | 'none';

export interface EffectiveBudgetView {
  /** 真实闸开启时最先触发的 Token 上限。 */
  effectiveTokenLimit: number;
  tokenSource: BudgetTokenSource;
  costLimit: number;
  policyPreemptsTask: boolean;
  gateMode: string;
  warning: string | null;
}

const fmt = (n: number): string => `${(n / 1_000_000).toFixed(1)}M`;

/**
 * zx_20261213_2 B2（F34）：预算硬闸暂停时的**建议新上限**（只做建议，不自动改）。
 *   取 max(2×当前上限, 1.2×已用) 并向上取整到 1M；有界 1M–200M。
 */
export function suggestBudgetRaise(used: number, max: number): number {
  const u = Math.max(0, Number(used) || 0);
  const m = Math.max(0, Number(max) || 0);
  const target = Math.max(m * 2, Math.ceil((u * 1.2) / 1_000_000) * 1_000_000);
  return Math.min(200_000_000, Math.max(1_000_000, target));
}

export function effectiveBudgetOf(input: EffectiveBudgetInput): EffectiveBudgetView {
  const policy = Math.max(0, Number(input.policyTokens) || 0);
  // zx_20261212_2 B7（F27）：三级真源——任务级 > 项目级 > 全局策略。此前只比较 policy 与一个
  //   被误当作「项目预算」的任务级值，任务未设时会直接显示全局策略（漏掉项目预算）。
  const task = Math.max(0, Number(input.taskMaxTokens) || 0);
  const project = Math.max(0, Number(input.projectMaxTokens) || 0);
  const base = task > 0 ? task : project;
  const baseSource: BudgetTokenSource = task > 0 ? 'task' : project > 0 ? 'project' : 'none';
  const cost = Math.max(0, Number(input.taskMaxCost) || 0) || Math.max(0, Number(input.projectMaxCost) || 0);
  let effectiveTokenLimit = base;
  let tokenSource: BudgetTokenSource = baseSource;
  if (policy > 0) {
    if (base > 0 && policy < base) { effectiveTokenLimit = policy; tokenSource = 'policy'; }
    else if (base === 0) { effectiveTokenLimit = policy; tokenSource = 'policy'; }
  }
  const policyPreemptsTask = policy > 0 && base > 0 && policy < base;
  let warning: string | null = null;
  if (policyPreemptsTask) {
    const baseLabel = baseSource === 'task' ? '任务预算' : '项目预算';
    warning = `全局策略 ${fmt(policy)} < ${baseLabel} ${fmt(base)}：切真实闸后会在 ${fmt(policy)} 先停；建议把策略调到略高于${baseLabel}（如 8.5M），或把${baseLabel}降到策略以下。`;
  } else if (String(input.gateMode) === 'legacy') {
    warning = '当前闸按旧口径（迁移宽限），真实用量不会硬停；切真实闸前先校准预算（建议任务 8M / 策略 8.5M / 费用 ¥20）。';
  }
  return { effectiveTokenLimit, tokenSource, costLimit: cost, policyPreemptsTask, gateMode: String(input.gateMode || ''), warning };
}
