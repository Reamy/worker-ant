/**
 * zx_20261125_2 B6「度」：估时偏差**只读落账**——把 `task_estimate` 与本次实际 tokens/步数写进
 * `context_json.estimate_delta`，供后续估算器校准；不改历史、不改估算算法、不参与任何闸门。
 *
 * 真标本 `6ed1e6f5`：预估 122,867 tokens / 28 步，实际 390,605 / 253 步——偏差 3.2× / 9×。
 * 零依赖纯函数，rr 可直跑。
 */
export interface EstimateDelta {
  estTokens: number;
  actualTokens: number;
  estSteps: number;
  actualSteps: number;
  at: string;
}

export function buildEstimateDelta(
  ctxJson: Record<string, unknown> | null | undefined,
  actualTokens: number,
  actualSteps: number,
  now: Date = new Date(),
): EstimateDelta | null {
  const te = (ctxJson as { task_estimate?: { tokens?: unknown; steps?: unknown } } | null | undefined)?.task_estimate;
  const estTokens = Math.max(0, Math.floor(Number(te?.tokens) || 0));
  const estSteps = Math.max(0, Math.floor(Number(te?.steps) || 0));
  if (estTokens <= 0 && estSteps <= 0) return null;
  return {
    estTokens,
    actualTokens: Math.max(0, Math.floor(Number(actualTokens) || 0)),
    estSteps,
    actualSteps: Math.max(0, Math.floor(Number(actualSteps) || 0)),
    at: now.toISOString(),
  };
}
