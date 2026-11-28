/**
 * zx_20261127_2 B3「等」：`execute_command` 的单次时限。
 *
 * 病根（真标本 `39827145`）：Spring/Maven 测试单轮 >30s，前台硬超时连杀三次；
 * 模型只能改后台，但后台证据又不入账（B1）。本模块只负责"这个调用最多跑多久"，
 * 不负责把命令转后台——那是显式 `background=true` 的事（见方案 §1 非目标）。
 *
 * 零依赖纯函数，rr 可直跑。
 */
export const COMMAND_TIMEOUT_DEFAULT_MS = 30_000;
export const COMMAND_TIMEOUT_MIN_MS = 5_000;
export const COMMAND_TIMEOUT_MAX_MS = 300_000;

/**
 * 入参是**秒**：`undefined/空/非有限` ⇒ 默认 30s；有限数越界 ⇒ 钳到 [5s, 300s]。
 * 返回毫秒（`runShellCommand` 的单位）。
 */
export function resolveCommandTimeoutMs(raw: unknown): number {
  if (raw == null) return COMMAND_TIMEOUT_DEFAULT_MS;
  if (typeof raw === 'string' && raw.trim() === '') return COMMAND_TIMEOUT_DEFAULT_MS;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return COMMAND_TIMEOUT_DEFAULT_MS;
  const ms = Math.round(n * 1000);
  return Math.min(COMMAND_TIMEOUT_MAX_MS, Math.max(COMMAND_TIMEOUT_MIN_MS, ms));
}
