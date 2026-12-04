/**
 * zx_20261201_2 B5：完成账的**效率参考**（只加账、不改分）。
 *
 * 病根：`finalize_task` 自评分 95 与 50/23 步、4 次工具拒绝并列，用户容易把"自评优秀"读成
 * "效率也优秀"。本模块只回答"这轮用了多少步/拒绝/探索"，**不修改** `completion_quality.score`
 * ——长方案被判低质是另一种失实（承 `feedback_criteria_must_be_satisfiable` 的同向纪律）。
 */
export interface CompletionEfficiency {
  stepsUsed: number;
  estimateSteps: number;
  /** 步数 / 估算步数；无估算 ⇒ null（不编 0）。 */
  ratio: number | null;
  toolDenials: number;
  shellExplore: number;
}

export function buildCompletionEfficiency(input: {
  stepsUsed: number;
  estimateSteps?: number;
  toolDenials?: number;
  shellExplore?: number;
}): CompletionEfficiency {
  const stepsUsed = Math.max(0, Math.floor(Number(input.stepsUsed) || 0));
  const estimateSteps = Math.max(0, Math.floor(Number(input.estimateSteps) || 0));
  return {
    stepsUsed,
    estimateSteps,
    ratio: estimateSteps > 0 ? Math.round((stepsUsed / estimateSteps) * 100) / 100 : null,
    toolDenials: Math.max(0, Math.floor(Number(input.toolDenials) || 0)),
    shellExplore: Math.max(0, Math.floor(Number(input.shellExplore) || 0)),
  };
}

/** 只在高耗时/多拒绝时给一行参考；正常范围返回空串（不刷提示）。 */
export function efficiencyAdvisory(e: CompletionEfficiency): string {
  const highRatio = e.ratio !== null && e.ratio >= 1.5;
  const manyDenials = e.toolDenials >= 3;
  if (!highRatio && !manyDenials) return '';
  const ratio = e.ratio === null ? '估算缺失' : `${e.stepsUsed}/${e.estimateSteps}（${e.ratio}×）`;
  return `[INFO] 效率参考：步数 ${ratio}，工具拒绝 ${e.toolDenials} 次，探索 ${e.shellExplore} 次；自评分未含效率。`;
}

/** 写账 + 把参考行追加到 feedback（不新建 completion_quality 对象，承 C-3 结构闸）。 */
export function recordCompletionEfficiency(
  db: { prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): unknown } },
  taskId: string,
  input: { stepsUsed: number; estimateSteps?: number },
): void {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
    const ctx = JSON.parse(row?.context_json || '{}') as Parameters<typeof applyCompletionEfficiency>[0];
    applyCompletionEfficiency(ctx, input);
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
  } catch { /* 效率账 best-effort */ }
}

/** 写账 + 把参考行追加到 feedback（不新建 completion_quality 对象，承 C-3 结构闸）。 */
export function applyCompletionEfficiency(
  ctx: {
    completion_quality?: { feedback?: string; tool_denials?: { total?: number } };
    shell_explore?: { counts?: { shell_explore?: number } };
    completion_efficiency?: unknown;
  },
  input: { stepsUsed: number; estimateSteps?: number; toolDenials?: number; shellExplore?: number },
): CompletionEfficiency {
  const eff = buildCompletionEfficiency({
    stepsUsed: input.stepsUsed,
    estimateSteps: input.estimateSteps,
    toolDenials: input.toolDenials ?? ctx.completion_quality?.tool_denials?.total ?? 0,
    shellExplore: input.shellExplore ?? ctx.shell_explore?.counts?.shell_explore ?? 0,
  });
  ctx.completion_efficiency = eff;
  const adv = efficiencyAdvisory(eff);
  if (adv && ctx.completion_quality) {
    ctx.completion_quality.feedback = `${ctx.completion_quality.feedback ?? ''}\n${adv}`;
  }
  return eff;
}
