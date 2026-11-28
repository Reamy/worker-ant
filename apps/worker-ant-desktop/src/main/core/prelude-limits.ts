/**
 * zx_20261127_2 B6「名」：任务预读摘要（goal / success_criteria）的长度上限。
 *
 * 病根（真标本 `39827145`）：`runTaskPrelude` 对两项一律 `slice(0, 120)`，目标被截成
 * 「…三端（mini-mp、mp、org」半句，第三端丢失。摘要上限是一处产品口径，不该散在四处 slice。
 *
 * 边界：纯函数、零依赖；非字符串/空串 ⇒ ''；只 trim 后截断，不补省略号（与既有 slice 语义同形）。
 */
export const GOAL_TEXT_MAX_CHARS = 300;
export const SUCCESS_CRITERIA_MAX_CHARS = 300;

export function clipPreludeText(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  return s.slice(0, Math.max(1, Math.floor(max)));
}
