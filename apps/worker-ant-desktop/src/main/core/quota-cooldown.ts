/**
 * zx_20261222_3 B5（M-18）：provider/model 配额耗尽**短期熔断**（带过期时间，进程内）。
 *
 * 病根：`deepseek-v4-pro` 5 小时账户级配额耗尽（`You have exceeded the 5-hour usage quota.
 *   It will reset at 2026-12-22 14:40:32 +0800 CST`）后，S2/S3/S_final 各自第 1 步仍先选 pro
 *   再失败降级 flash（重复 4 次配额错误 + 日志噪声）；S1 还因此中途 `paused(ai_provider_failed)`。
 * 修法：捕获到配额耗尽错误时记「该端点不可用至 reset 时刻」（解析不出 reset 时刻 ⇒ 保守 30 分钟）；
 *   选型期把这些 URL 并入 `modelReq.excludeUrls`（既有 `model-avoid` 同一机制，ANS matcher 过滤），
 *   期内新任务/新 run 直接选备用/降级，不再每任务先试错一次；到期自动失效。
 *
 * 纪律：纯函数 + 进程内 Map（零 DB/零网络/零 electron）；`nowMs` 可注入（rr 不依赖真实墙钟）；
 *   只认**明确的配额耗尽信号**（复用 `exec-error.ts` 的 `isQuotaExhaustedError` 唯一判据），
 *   非配额错误（429/传输/鉴权）不记熔断。
 */
import { isQuotaExhaustedError } from './exec-error.js';

/** 解析不出 reset 时刻时的保守冷却时长。 */
export const QUOTA_COOLDOWN_DEFAULT_MS = 30 * 60_000;
/** 冷却上限（防错误文案给出离谱的 reset 时刻）。 */
export const QUOTA_COOLDOWN_MAX_MS = 24 * 60 * 60_000;

/** 进程内熔断表：键 = 规范化端点 URL（去尾斜杠），值 = until epoch ms。 */
const cooldownUntil = new Map<string, number>();

function keyOf(raw: unknown): string {
  return String(raw ?? '').trim().replace(/\/+$/, '');
}

/**
 * 从配额错误文案解析 reset 时刻（epoch ms）。解析不出 ⇒ `null`。
 *
 * 真标本：`You have exceeded the 5-hour usage quota. It will reset at 2026-12-22 14:40:32 +0800 CST.`
 *   带 `+0800` 时区偏移时按 UTC 折算；无偏移按 UTC 解释（保守，不编本地时区）。
 */
export function parseQuotaResetAtMs(message: unknown): number | null {
  const s = String(message ?? '');
  const m = /reset\s+at\s+(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\s*([+-])(\d{2}):?(\d{2}))?/i.exec(s);
  if (!m) return null;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  const hh = Number(m[4]); const mi = Number(m[5]); const se = Number(m[6]);
  const base = Date.UTC(y, mo - 1, d, hh, mi, se);
  if (!Number.isFinite(base)) return null;
  const sign = m[7];
  const offMin = sign ? Number(m[8]) * 60 + Number(m[9]) : 0;
  if (!Number.isFinite(offMin)) return null;
  // 文案写的是 `+0800` 本地时刻 ⇒ UTC = 本地时刻 - 8h；`-0500` ⇒ UTC = 本地时刻 + 5h。
  return base - (sign === '-' ? -1 : 1) * offMin * 60_000;
}

/**
 * 给定错误文案与此刻，返回该端点应熔断到的时刻（epoch ms）；非配额错误 ⇒ `null`。
 *
 * reset 时刻在将来 ⇒ `reset + 5s`（防时钟边界早 1 秒又撞）；解析不出/已过去 ⇒ 保守 30 分钟；
 * 上限 24 小时。
 */
export function quotaCooldownUntilMs(message: unknown, nowMs: number): number | null {
  if (!isQuotaExhaustedError(message)) return null;
  const reset = parseQuotaResetAtMs(message);
  const until = reset !== null && reset > nowMs ? reset + 5_000 : nowMs + QUOTA_COOLDOWN_DEFAULT_MS;
  return Math.min(until, nowMs + QUOTA_COOLDOWN_MAX_MS);
}

/** 记一次端点熔断（非配额错误 ⇒ 不记、返回 `null`；同端点取较晚的 until）。返回生效的 until。 */
export function noteQuotaCooldown(url: unknown, message: unknown, nowMs: number = Date.now()): number | null {
  const key = keyOf(url);
  if (!key) return null;
  const until = quotaCooldownUntilMs(message, nowMs);
  if (until === null) return null;
  const prev = cooldownUntil.get(key) ?? 0;
  if (until > prev) cooldownUntil.set(key, until);
  return until;
}

/** 此刻仍在熔断的端点 URL 列表（顺手清过期条目；供选型期 `excludeUrls`）。 */
export function activeQuotaCooldownUrls(nowMs: number = Date.now()): string[] {
  const out: string[] = [];
  for (const [url, until] of cooldownUntil) {
    if (until > nowMs) out.push(url);
    else cooldownUntil.delete(url);
  }
  return out;
}

/** 某端点此刻是否仍在熔断内。 */
export function isQuotaCoolingDown(url: unknown, nowMs: number = Date.now()): boolean {
  const key = keyOf(url);
  if (!key) return false;
  const until = cooldownUntil.get(key);
  if (until === undefined) return false;
  if (until > nowMs) return true;
  cooldownUntil.delete(key);
  return false;
}

/** 清空熔断表（rr 夹具隔离用）。 */
export function clearQuotaCooldowns(): void {
  cooldownUntil.clear();
}
