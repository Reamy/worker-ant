/**
 * zx_20261213_2 B3（F9）：**模型端点避让**（有时效的冷却，不是永久拉黑）。
 *
 * 病根：provider 计划配额耗尽时端点会挂住（看门狗 abort），恢复后选型仍选同一端点，循环。
 * 修法：abort 时把 `{url, until}` 记入 `context_json.model_avoid_urls`；下次选型随请求带
 *   `excludeUrls`；ANS matcher 过滤。**恢复**有三条：
 *   ① 默认冷却 10 分钟（`engine.model_avoid_cooldown_sec` 可配，0 = 关闭避让）；
 *   ② 该端点有一次成功调用 ⇒ `clearModelAvoidForTask` 立即清除；
 *   ③ 全部端点都在避让 ⇒ matcher 忽略避让保可用（`urlFallback`）。
 * 纯函数 + 两个 best-effort 落库助手；DB 用结构型，rr 可喂 node:sqlite。
 */

export const MODEL_AVOID_CTX_KEY = 'model_avoid_urls';
export const MODEL_AVOID_DEFAULT_MS = 10 * 60_000;
export const MODEL_AVOID_MAX = 5;

export interface ModelAvoidEntry {
  url: string;
  until: number;
}

interface AvoidDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    run(...args: unknown[]): unknown;
  };
}

function entriesOf(ctx: Record<string, unknown> | null | undefined): ModelAvoidEntry[] {
  const raw = ctx?.[MODEL_AVOID_CTX_KEY];
  if (!Array.isArray(raw)) return [];
  const out: ModelAvoidEntry[] = [];
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue;
    const url = String((x as { url?: unknown }).url ?? '').trim();
    const until = Number((x as { until?: unknown }).until);
    if (url && Number.isFinite(until)) out.push({ url, until });
  }
  return out;
}

/** 当前仍在冷却内的端点 URL。 */
export function readModelAvoid(ctx: Record<string, unknown> | null | undefined, nowMs: number): string[] {
  return entriesOf(ctx).filter((e) => e.until > nowMs).map((e) => e.url);
}

/** 记一次避让：同 URL 覆盖、过期条目清掉、最多 5 条；cooldownMs<=0 ⇒ 不避让。 */
export function noteModelAvoid(
  ctx: Record<string, unknown> | null | undefined,
  url: string,
  nowMs: number,
  cooldownMs: number = MODEL_AVOID_DEFAULT_MS,
): ModelAvoidEntry[] {
  const u = String(url ?? '').trim();
  if (!u || cooldownMs <= 0) return entriesOf(ctx).filter((e) => e.until > nowMs);
  const next = entriesOf(ctx).filter((e) => e.until > nowMs && e.url !== u);
  next.unshift({ url: u, until: nowMs + cooldownMs });
  return next.slice(0, MODEL_AVOID_MAX);
}

/** 该端点成功一次 ⇒ 立即解除避让（并顺手清过期条目）。 */
export function clearModelAvoid(
  ctx: Record<string, unknown> | null | undefined,
  url: string,
  nowMs: number,
): ModelAvoidEntry[] {
  const u = String(url ?? '').trim();
  return entriesOf(ctx).filter((e) => e.until > nowMs && e.url !== u);
}

/** 读设置：冷却秒（缺省 600；0 = 关闭；非法回落缺省）。 */
function cooldownMsOf(db: AvoidDb): number {
  try {
    const r = db.prepare("SELECT value FROM wa_settings WHERE key = 'engine.model_avoid_cooldown_sec'").get() as { value?: string } | undefined;
    const n = Number(r?.value);
    return Number.isFinite(n) && n >= 0 ? n * 1000 : MODEL_AVOID_DEFAULT_MS;
  } catch { return MODEL_AVOID_DEFAULT_MS; }
}

function readCtx(db: AvoidDb, taskId: string): Record<string, unknown> | null {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
    return JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
  } catch { return null; }
}

function writeCtx(db: AvoidDb, taskId: string, ctx: Record<string, unknown>, entries: ModelAvoidEntry[]): void {
  try {
    if (entries.length > 0) ctx[MODEL_AVOID_CTX_KEY] = entries;
    else delete ctx[MODEL_AVOID_CTX_KEY];
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
  } catch { /* 避让写失败不阻断执行 */ }
}

/** watchdog abort 时调用：记当前端点避让（读冷却设置；0=关闭）。 */
export function noteModelAvoidForTask(db: AvoidDb, taskId: string, url: string, nowMs = Date.now()): void {
  const cooldownMs = cooldownMsOf(db);
  if (!String(url ?? '').trim() || cooldownMs <= 0) return;
  const ctx = readCtx(db, taskId);
  if (!ctx) return;
  writeCtx(db, taskId, ctx, noteModelAvoid(ctx, url, nowMs, cooldownMs));
}

/** 成功一步/成功收口时调用：立即解除该端点避让。 */
export function clearModelAvoidForTask(db: AvoidDb, taskId: string, url: string, nowMs = Date.now()): void {
  if (!String(url ?? '').trim()) return;
  const ctx = readCtx(db, taskId);
  if (!ctx) return;
  const before = entriesOf(ctx);
  if (!before.some((e) => e.url === String(url).trim())) return;
  writeCtx(db, taskId, ctx, clearModelAvoid(ctx, url, nowMs));
}
