/**
 * zx_20261212_2 B7（F27）：项目级预算解析——任务未设时，预算账位要先沿用它，再回落全局策略。
 *
 * 单独成模块：任务详情页行数有棘轮（≤2671），把这段解析留在页面会挤占功能增量。
 */
export function projectBudgetOf(proj: unknown): { max_tokens_per_task?: number; max_cost_usd_per_task?: number } {
  try {
    const raw = (proj as { context_json?: unknown } | null)?.context_json;
    const ctx = raw && typeof raw === 'object'
      ? raw as Record<string, unknown>
      : JSON.parse(String(raw ?? '{}')) as Record<string, unknown>;
    const b = (ctx.budget ?? {}) as Record<string, unknown>;
    return {
      max_tokens_per_task: Number(b.max_tokens_per_task) || 0,
      max_cost_usd_per_task: Number(b.max_cost_usd_per_task) || 0,
    };
  } catch { return {}; }
}
