/**
 * zx_20261028_1 M4（王阳明·知行合一）：**失败要说清怎么办**。
 *
 * 真实标本：ANS 没起 ⇒ 执行器原样透出 `fetch failed`，用户在界面上只看到
 * 「执行失败: fetch failed」——知道"失败了"，不知道"去启动 ANS"。
 *
 * 本模块零 import（rr 与渲染层都能直引）。`describeExecutionError` 只做一件事：
 * 把已知的几类基础设施故障翻成**可执行的一句话**；**原文以子串形式保留在句末**
 * （既有断言与日志检索不丢），非已知故障则逐字返回。
 */

const ANS_HINT = 'AI 服务（ANS）未连接或不可达——请先启动 ANS（终端运行 pnpm dev:ans），再重试本任务。';

function rawMessageOf(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) {
    const m = (err as { message?: unknown }).message;
    if (m !== undefined && m !== null && String(m).trim()) return String(m).trim();
  }
  const s = String(err ?? '').trim();
  return s || '未知错误';
}

/**
 * zx_20261217_3 B1（M-01/M-22）：是不是**用量/额度耗尽**（周额/月额/配额用完，重试无意义）？
 *
 * 真标本（2026-12-17 S2 第 19 步，glm-5.4 火山方舟）：
 *   `You have exceeded the weekly usage quota. It will reset at 2026-12-21 00:00:00 +0800 CST.`
 * 旧口径只认 `quota exceeded` / `insufficient_quota`，语序相反 ⇒ 判成 unknown；
 * 且 AI SDK 对可重试错误连试 4 次后才抛，期间任务静默 executing 10 分钟被超时回收。
 * 判据只认**明确的额度/配额耗尽信号**（两侧标本：周额文案命中；普通连接超时/限流不命中）。
 */
export function isQuotaExhaustedError(err: unknown): boolean {
  const raw = rawMessageOf(err);
  return /exceeded\s+(?:the\s+)?(?:weekly|monthly|daily|usage|rate)?\s*quota|usage\s+quota|quota[^\n]{0,40}(?:exceeded|limit|reset|exhausted)|insufficient[_ ]quota|usage\s+limit|\bquota\b[^\n]{0,20}\bexceeded|余额不足|额度(?:已)?用尽|配额(?:已)?用尽/i.test(raw);
}

/**
 * zx_20261116_1 M5「溯」：这次失败是不是**瞬时限流**（ANS 429）？
 *
 * 病根（真事故 2026-11-16）：`executeTask` 外层 catch 把任何异常一律 `markTaskFailed` + `task.failed`——
 * 包括一个瞬时 ANS 429。于是子任务 failed → 父任务 `children_failed`（M1 已切断后半段）。
 * 限流是外部时序故障、不是任务内容失败；调用方应落 `paused(ai_sdk_unavailable)` 而非 `failed`。
 *
 * 只认明确的限流信号；`ECONNREFUSED`/普通业务错误返回 false（两侧标本，承
 * `feedback_predicate_needs_both_sides_specimen`）。零 import，rr 可直引。
 */
export function isRateLimitedError(err: unknown): boolean {
  const raw = rawMessageOf(err);
  return /\b429\b|rate[\s_-]?limit|too many requests|RATE_LIMITED|retry[\s-]?after/i.test(raw);
}

/**
 * zx_20261125_2 B1「时」：一次执行失败的**归因类别**——零依赖纯函数，rr 可直跑真实现。
 *
 * 病根（真标本 `6ed1e6f5`，2026-11-25）：`agent-executor.ts` 的 600s 本地时限用
 * `controller.abort(new Error('任务执行超时'))` 中止，catch 侧只看 `isAccountFatalError` /
 * `hasOpenSdkIncident`，于是**本地时限**被记成 `ai_sdk_unavailable`，消耗了唯一的 SDK 重试额度，
 * 用户看到的是「AI 引擎连续失败」。归因必须先分家，再决定暂停因与是否重试。
 *
 * 判据只认**明确的本地时限信号**（错误原文或 abort reason 恰为「任务执行超时」）；
 * 429/限流、传输失败、账户级故障各归各，互不冒充。
 */
export type ExecutionFailureKind = 'run_timeout' | 'rate_limited' | 'account_fatal' | 'transport' | 'unknown';

export function classifyExecutionFailure(
  err: unknown,
  signal?: { aborted?: boolean; reason?: unknown } | null,
): ExecutionFailureKind {
  const raw = rawMessageOf(err);
  const reasonRaw = signal?.reason === undefined ? '' : rawMessageOf(signal.reason);
  if (raw === '任务执行超时' || reasonRaw === '任务执行超时') return 'run_timeout';
  if (isQuotaExhaustedError(err)) return 'account_fatal';
  if (isRateLimitedError(err)) return 'rate_limited';
  const lower = raw.toLowerCase();
  if (/econnrefused|fetch failed|socket hang up|enotfound|econnreset|eai_again/.test(lower)) return 'transport';
  if (/\b401\b|\b402\b|\b403\b|insufficient balance|insufficient_quota|invalid api key|invalid_api_key|authentication|unauthorized|forbidden|access denied|quota exceeded|credit balance|余额不足|账户余额|鉴权失败/i.test(raw)) {
    return 'account_fatal';
  }
  return 'unknown';
}

/**
 * zx_20261130_4 S4「不误杀」：`transport` 故障的处置动作——首次自动重试一次，二次暂停。
 *
 * 病根（真标本 M1 `89e0ccd5`）：ANS 瞬时 `fetch failed` 被外层 catch 直接 `markTaskFailed`，
 *   子任务 failed → 父 `children_failed` → M2/M3/端到端连坐。传输失败是外部时序故障，不是任务内容失败。
 *
 * 非 transport（429/账户级/未知）返回 `null`，由既有分支各管各的；本函数不抢它们的处置。
 */
export function transportFailureAction(
  err: unknown,
  retryState?: { retried?: boolean },
): 'retry' | 'pause' | null {
  if (classifyExecutionFailure(err) !== 'transport') return null;
  return retryState?.retried === true ? 'pause' : 'retry';
}

/**
 * zx_20261125_2 B1「时」：单轮执行时限（毫秒）的唯一解析处。
 *
 * `code` 形态 ×3：代码任务常含全量构建/测试（怡寿里标本 `mvn test` 实测 10:29），
 * 比默认 600s 还长；但简单任务仍由调用方保留 120s 分支，本函数只管「非简单」这一档。
 * 配置非法/≤0 一律回落 600_000；上限 24h，防手滑把单轮挂成一天。
 */
export function resolveRunTimeoutMs(archetype: string | null | undefined, configuredMs: number): number {
  const base = Number.isFinite(configuredMs) && configuredMs > 0 ? Math.floor(configuredMs) : 600_000;
  const multiplied = archetype === 'code' ? base * 3 : base;
  return Math.min(multiplied, 24 * 60 * 60 * 1000);
}

export function describeExecutionError(err: unknown): string {
  const raw = rawMessageOf(err);
  const lower = raw.toLowerCase();
  // zx_20261217_3 B1（M-22）：额度/配额耗尽——说清下一步（换模型/端点或等额度重置），不让人只看到英文原文。
  if (isQuotaExhaustedError(err)) {
    return `模型用量额度已用尽——请更换模型/端点或等待额度重置后再恢复。原始错误：${raw}`;
  }
  if (/econnrefused|fetch failed|socket hang up|enotfound|econnreset|eai_again/.test(lower)) {
    return `${ANS_HINT}原始错误：${raw}`;
  }
  if (/\b401\b|unauthorized/.test(lower)) {
    return `模型端点鉴权失败（API Key 无效或已过期）——请在「模型」页检查该端点的密钥后重试。原始错误：${raw}`;
  }
  if (/\b429\b|rate limit|too many requests/.test(lower)) {
    return `模型端点限流（请求过于频繁）——请稍后重试，或在「模型」页调整并发。原始错误：${raw}`;
  }
  return raw;
}
