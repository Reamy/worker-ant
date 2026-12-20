/**
 * zx_20261201_2 B5：完成账的**效率参考**（只加账、不改分）。
 *
 * 病根：`finalize_task` 自评分 95 与 50/23 步、4 次工具拒绝并列，用户容易把"自评优秀"读成
 * "效率也优秀"。本模块只回答"这轮用了多少步/拒绝/探索"，**不修改** `completion_quality.score`
 * ——长方案被判低质是另一种失实（承 `feedback_criteria_must_be_satisfiable` 的同向纪律）。
 *
 * zx_20261219_4 S4：增 `waste` 子账（`core/step-waste.ts` 派生：拒绝/工具错误/构建测试失败/重复结果）；
 *   旧五字段逐字保留；`recordCompletionEfficiency` 与 run_close 的 `applyCompletionEfficiency` 都写入。
 */
import type { StepWasteSummary } from './step-waste.js';
import { wasteForTask } from './step-waste.js';

export interface CompletionEfficiency {
  stepsUsed: number;
  estimateSteps: number;
  /** 步数 / 估算步数；无估算 ⇒ null（不编 0）。 */
  ratio: number | null;
  toolDenials: number;
  shellExplore: number;
  /** zx_20261219_4 S4：浪费步分类账（缺省/旧账无此键 ⇒ 不编 0）。 */
  waste?: StepWasteSummary;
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
  db: { prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): unknown; all?(...args: unknown[]): unknown[] } },
  taskId: string,
  input: { stepsUsed: number; estimateSteps?: number; waste?: StepWasteSummary },
): void {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
    const ctx = JSON.parse(row?.context_json || '{}') as Parameters<typeof applyCompletionEfficiency>[0];
    // zx_20261219_4 S4：同一份 ctx 算出浪费账（不另建写口；读不到 ⇒ 0 不抛）。
    const waste = input.waste ?? wasteForTask(db as never, taskId, ctx);
    applyCompletionEfficiency(ctx, { ...input, waste });
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
  } catch { /* 效率账 best-effort */ }
}

/** 写账 + 把参考行追加到 feedback（不新建 completion_quality 对象，承 C-3 结构闸）。 */
export function applyCompletionEfficiency(
  ctx: {
    completion_quality?: { feedback?: string; tool_denials?: { total?: number } };
    /** zx_20261219_4 S3：真源在顶层 `$.tool_denials`（`tool-denials.ts` 唯一写口）；旧账才回落 completion_quality。 */
    tool_denials?: { total?: number };
    shell_explore?: { counts?: { shell_explore?: number } };
    completion_efficiency?: unknown;
  },
  input: { stepsUsed: number; estimateSteps?: number; toolDenials?: number; shellExplore?: number; waste?: StepWasteSummary },
): CompletionEfficiency {
  const eff = buildCompletionEfficiency({
    stepsUsed: input.stepsUsed,
    estimateSteps: input.estimateSteps,
    // zx_20261219_4 S3：此前读 `completion_quality.tool_denials`（从不写入）⇒ 恒 0；改为顶层真源，旧账仅作回落。
    toolDenials: input.toolDenials ?? ctx.tool_denials?.total ?? ctx.completion_quality?.tool_denials?.total ?? 0,
    shellExplore: input.shellExplore ?? ctx.shell_explore?.counts?.shell_explore ?? 0,
  });
  // zx_20261219_4 S4：waste 子账（有则写；无则缺键=旧账，不编 0）。
  if (input.waste) eff.waste = input.waste;
  ctx.completion_efficiency = eff;
  const adv = efficiencyAdvisory(eff);
  if (adv && ctx.completion_quality) {
    ctx.completion_quality.feedback = `${ctx.completion_quality.feedback ?? ''}\n${adv}`;
  }
  return eff;
}

/** zx_20261219_4 S4：供执行体 run_close 路径传入 `applyCompletionEfficiency`（一行接线，守 R-75a）。 */
export { wasteForTask };
