/**
 * zx_20261204_10 S6：把 S5 的确定性压缩层（`context-compress.ts`）接进生产路径。
 *
 * 边界（方案 §7 S6）：
 *   · 只处理**历史尾部**里内容超阈值的消息；
 *   · 缺省 `on`（zx_20261206_2 §5 S5）：先落盘原文拿句柄，再把消息换成折叠文本 + `ctx:<handle>`；
 *   · `shadow`（设置脏值 / 一键回退）：只计算并记账，**消息逐字不变**；
 *   · `off`：完全不看；
 *   · fail-open：认不出 / 压完不更小 / 落盘失败 ⇒ 原文照旧（`safeCompress` 已兜底，这里再兜落盘失败）。
 *
 * 本模块只做「选哪些消息、怎么替换、账怎么写」；压缩规则与 fail-open 判据仍**只有** `context-compress.ts` 一份。
 */
import type { ContextPayloadDb } from './context-payloads.js';
import { CONTEXT_PAYLOAD_HANDLE_PREFIX, contextPayloadStoreEnabled, storeContextPayload } from './context-payloads.js';
import { safeCompress } from './context-compress.js';
import type { ContextCompressSkipReason, ContextCompressStatsView } from './context-compress-view.js';

/** 账的形状只定义一次（零依赖读侧 `context-compress-view.ts`）；此处沿用旧名并 re-export。 */
export type ContextCompressStats = ContextCompressStatsView;
export type { ContextCompressStatsView } from './context-compress-view.js';

export type ContextCompressMode = 'off' | 'shadow' | 'on';

/** 三态设置的唯一键（设置页与 main 同读这一串）。 */
export const CONTEXT_COMPRESS_WIRE_KEY = 'engine.context_compress_wire';

/** 低于此字符数的消息不送压缩器（与 `COMPRESS_LIMITS.minChars` 同向；此处是“历史消息”的入口阈值）。 */
export const CONTEXT_COMPRESS_MIN_CHARS = 2000;

export interface KeptHistoryMessage {
  role?: string;
  content?: unknown;
}

/** 与 exec-context 的 `contextHandles` 同形（句柄入注入账单用）。 */
export interface ContextHandleSeed {
  handle: string;
  chars: number;
  bytes: number;
  /**
   * 仅历史尾部截断路径使用（被裁掉的**对话条数**）。
   * 压缩路径不填：`folded` 是**行数**，与“条数”不是同一单位，不能塞进同一个字段。
   */
  dropped?: number;
}

/**
 * 读三态设置：**缺省 `on`**（真替换才兑现「界面说压了、模型就真看到折叠本」）；
 * 脏值（有行但落在词表外）与读失败仍回落到只记账态——不认识的写法不做真替换。
 */
export function readContextCompressMode(db: ContextPayloadDb): ContextCompressMode {
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(CONTEXT_COMPRESS_WIRE_KEY) as { value?: unknown } | undefined;
    const v = String(row?.value ?? '').trim();
    if (v === 'off' || v === 'on' || v === 'shadow') return v;
    // 空串 / 缺行 = 从未设置 ⇒ 缺省 on；有行但落在词表外 = 脏值 ⇒ 回落只记账态（可排查）。
    return v === '' ? 'on' : 'shadow';
  } catch {
    return 'on';
  }
}

/**
 * 处理历史尾部消息。返回新数组（不改入参），并给出账。
 * `handlesSink` 由调用方提供；只有 `on` 且落盘成功时才 push。
 */
export function compressKeptHistory(
  db: ContextPayloadDb,
  projectId: string | undefined,
  kept: readonly KeptHistoryMessage[],
  mode: ContextCompressMode,
  handlesSink: ContextHandleSeed[],
): { kept: KeptHistoryMessage[]; stats: ContextCompressStats } {
  const out = kept.map((m) => ({ ...m }));
  const stats: ContextCompressStats = { mode, messages: out.length, attempted: 0, compressed: 0, applied: 0, rawChars: 0, foldedChars: 0 };
  if (mode === 'off') return { kept: out, stats };

  for (const m of out) {
    const content = m.content;
    if (typeof content !== 'string' || content.length < CONTEXT_COMPRESS_MIN_CHARS) continue;
    stats.attempted += 1;
    const r = safeCompress(content, { minChars: CONTEXT_COMPRESS_MIN_CHARS });
    if (!r.compressed) continue;
    stats.compressed += 1;
    stats.rawChars += content.length;
    if (mode !== 'on') { stats.foldedChars += r.text.length; continue; }
    // 先落盘（落盘失败 ⇒ 不替换；宁可多花 token，也不丢原文）。
    // ⚠ `context.payload_store` 是**整体停用口**：关了就不得落盘，也不得替换（与历史尾部落盘同口径）。
    if (!contextPayloadStoreEnabled(db)) continue;
    // 句柄提示约 35 字符；先留余量，避免「折完 + 提示」反而比原文长。
    if (r.text.length + 64 >= content.length) continue;
    const stored = storeContextPayload(db, { text: content, projectId });
    if (!stored) continue;
    const next = `${r.text}\n[原文句柄 ${CONTEXT_PAYLOAD_HANDLE_PREFIX}${stored.handle}（仅本机保存，可按需取回）]`;
    // 真正的替换不变量：连同句柄提示一起算，必须更短；否则保持原文（fail-open）。
    if (next.length >= content.length) continue;
    m.content = next;
    stats.foldedChars += next.length;
    stats.applied += 1;
    // 不把 `r.folded`（行数）写进 `dropped`（历史路径的“条数”）——单位不同，宁可缺也不混。
    handlesSink.push({ handle: stored.handle, chars: content.length, bytes: stored.bytes });
  }
  // zx_20261205_3 C1：把「为什么没跑」落进账，不让 UI 把 0/0/0 读成「已压但没省」。
  if (stats.attempted === 0) {
    stats.skippedReason = out.length === 0 ? 'empty_history' : 'below_min_chars';
  } else if (mode === 'on' && stats.compressed > 0 && stats.applied === 0) {
    try { if (!contextPayloadStoreEnabled(db)) stats.skippedReason = 'store_disabled'; } catch { /* 读不到不编造 */ }
  }
  return { kept: out, stats };
}

/** zx_20261205_3 C1：没跑确定性压缩时的如实账（摘要接管 / 首跑无历史等）。 */
export function skippedCompressStats(
  mode: ContextCompressMode,
  reason: ContextCompressSkipReason,
  summaryOnly = false,
): ContextCompressStats {
  const stats: ContextCompressStats = {
    mode, messages: 0, attempted: 0, compressed: 0, applied: 0, rawChars: 0, foldedChars: 0, skippedReason: reason,
  };
  if (summaryOnly) stats.summaryOnly = true;
  return stats;
}

/** 把压缩账合并进 `context_json.context_compress`（读改写，保留兄弟键；永不抛）。 */
export function writeContextCompressStats(
  db: ContextPayloadDb,
  taskId: string,
  stats: ContextCompressStats,
): void {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: unknown } | undefined;
    if (!row) return;
    const raw = typeof row.context_json === 'string' ? row.context_json : '{}';
    let ctx: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ctx = parsed as Record<string, unknown>;
    } catch { return; }
    ctx.context_compress = stats;
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
  } catch { /* 账写失败不阻断装配 */ }
}
