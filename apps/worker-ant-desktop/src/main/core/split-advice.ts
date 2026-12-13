/**
 * zx_20261205_4 B1「段」：**任务拆分建议**的纯判据（只读，不建单、不改状态）。
 *
 * 依据（S1/S2 实测）：4M 预算只够 ~45–50 个重工具步，而项目给 75/80/88 步；
 *   一次 run 跑满 → 累计 token 二次增长。这里只回答"要不要建议拆"，真实建单仍走
 *   既有 `create_task` / 方案里程碑板（绝不自动替用户建）。
 */
export interface SplitAdviceInput {
  /** 估时步数（task_estimate.steps；0/缺省 = 未知）。 */
  estimatedSteps?: number | null;
  /** 估时 token（task_estimate.tokens；0/缺省 = 未知）。 */
  estimatedTokens?: number | null;
  /** 本任务已发生的真实 token（tokens_used；0/缺省 = 未跑）。 */
  actualTokens?: number | null;
  /** 题面独立要求条数（`- ` 条目）。 */
  requirementCount?: number | null;
  /** 方案里程碑数（实施任务的所属方案板）。 */
  milestoneCount?: number | null;
  /** 本任务步数上限（max_steps）。 */
  maxSteps?: number | null;
}

export interface SplitAdvice {
  suggest: boolean;
  /** 建议段数（1–9；只做提示，不是硬拆数）。 */
  segments: number;
  reasons: string[];
}

const fmtM = (n: number): string => `${Math.round(n / 100_000) / 10}M`;

export function splitAdviceOf(input: SplitAdviceInput): SplitAdvice {
  const estSteps = Math.max(0, Number(input.estimatedSteps) || 0);
  const estTokens = Math.max(0, Number(input.estimatedTokens) || 0);
  const actual = Math.max(0, Number(input.actualTokens) || 0);
  const req = Math.max(0, Number(input.requirementCount) || 0);
  const ms = Math.max(0, Number(input.milestoneCount) || 0);
  const maxSteps = Math.max(0, Number(input.maxSteps) || 0);
  const reasons: string[] = [];
  if (actual > 2_000_000) reasons.push(`已用 ${fmtM(actual)} token（>2M）`);
  if (estTokens > 2_000_000) reasons.push(`预估 ${fmtM(estTokens)} token（>2M）`);
  if (estSteps > 30) reasons.push(`预估 ${estSteps} 步（>30）`);
  if (maxSteps > 60) reasons.push(`步数上限 ${maxSteps}（>60，易跑满）`);
  if (req >= 3) reasons.push(`题面 ${req} 个独立要求`);
  if (ms >= 3) reasons.push(`${ms} 个方案里程碑`);
  const rawSegments = Math.max(
    estSteps / 30,
    estTokens / 2_000_000,
    actual / 2_000_000,
    maxSteps / 30,
    ms,
    req / 2,
    1,
  );
  const segments = Math.max(1, Math.min(9, Math.ceil(rawSegments)));
  return { suggest: reasons.length > 0, segments, reasons };
}
