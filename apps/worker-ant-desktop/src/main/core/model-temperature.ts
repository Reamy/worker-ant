/**
 * zx_20261221_2 B3（M-18）：**模型温度约束**——零依赖纯函数（rr 可直跑）。
 *
 * 病根（S2 第 128 步实证）：`kimi-k3.1-pro` 只接受 `temperature=1`，引擎按 `adaptiveStrategy.temperature`
 *   传 0.2/0.3/0.5/0.7 → 两次 `` `temperature` only 1 is allowed for this model `` → `paused(ai_sdk_unavailable)`。
 * 治法：显式约束表（仅许 1 的模型族）+ 单一判据；调用点传入「模型名 + 期望温度」由本函数钳制；
 *   另有错误识别供流层做一次「改 1 重试」的兜底（防新模型同族约束漏表）。
 * 纪律：只对确有限制的模型生效，其余模型原样返回 desired（不改变既有调参口径）。
 */
export const TEMPERATURE_ONE_ONLY_MODELS: readonly string[] = ['kimi-k3.1-pro', 'kimi-k'];

/** 是否「仅允许 temperature=1」的模型族（大小写不敏感；前缀族 `kimi-k` 覆盖后续 K 系列同约束模型）。 */
export function isTemperatureOneOnlyModel(modelName: unknown): boolean {
  const s = String(modelName ?? '').trim().toLowerCase();
  if (!s) return false;
  return TEMPERATURE_ONE_ONLY_MODELS.some((rule) => (rule.endsWith('-') ? s.startsWith(rule) : s === rule));
}

/** 按模型约束钳制温度：仅许 1 的模型返回 1；其余原样返回 desired（含 undefined/0）。 */
export function resolveModelTemperature(modelName: unknown, desired?: number): number | undefined {
  if (isTemperatureOneOnlyModel(modelName)) return 1;
  return desired;
}

/** 识别「temperature 只许 1」类供应商报错（用于流层兜底重试一次）。 */
export function isTemperatureConstraintError(message: unknown): boolean {
  const s = String(message ?? '');
  return /temperature[^\n]{0,40}only\s+1(\s+is\s+allowed)?/i.test(s);
}
