/**
 * zx_20261205_3「度」：用户**附言恢复**时的探索配额补额（唯一判据/写入形状）。
 *
 * 病根（规划任务 `d592b71b` 追加轮）：探索配额跨 run 保留，第一轮撞满 36 次后，
 *   第二轮只剩 0 次；用户明确追加了"补读配置文件"的要求，却无法再读。
 *
 * 边界：
 *   · 只对「用户主动 resume + 附言」补，自动续跑/定时恢复不补；
 *   · 每次 +12、单任务累计上限 +24（有界，不是无限配额）；
 *   · 写进 `context_json.exploration_grant`，带 at/by，可审计。
 *
 * 纯函数、零依赖，供 IPC 写口与 exec-step 读口共用。
 */
export const EXPLORATION_GRANT_PER_RESUME = 12;
export const EXPLORATION_GRANT_MAX = 24;
export const EXPLORATION_GRANT_CTX_KEY = 'exploration_grant';

export interface ExplorationGrant {
  amount: number;
  at: string;
  by: 'user_resume';
}

function clampAmount(v: unknown): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(EXPLORATION_GRANT_MAX, n);
}

export function readExplorationGrant(ctx: unknown): number {
  if (!ctx || typeof ctx !== 'object' || Array.isArray(ctx)) return 0;
  const g = (ctx as Record<string, unknown>)[EXPLORATION_GRANT_CTX_KEY];
  if (!g || typeof g !== 'object' || Array.isArray(g)) return 0;
  return clampAmount((g as Record<string, unknown>).amount);
}

/** 用户附言恢复时调用：每次 +12，累计封顶 24；返回新的累计补额。 */
export function grantExplorationOnUserResume(
  ctx: Record<string, unknown>,
  now: string = new Date().toISOString(),
): number {
  const prev = readExplorationGrant(ctx);
  const total = Math.min(EXPLORATION_GRANT_MAX, prev + EXPLORATION_GRANT_PER_RESUME);
  const grant: ExplorationGrant = { amount: total, at: now, by: 'user_resume' };
  ctx[EXPLORATION_GRANT_CTX_KEY] = grant;
  return total;
}
