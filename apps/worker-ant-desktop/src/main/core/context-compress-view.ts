/**
 * zx_20261204_11 B「见」：压缩层账的**零依赖读侧**（main 的 `task:get` 与 renderer 的账组件同引一份）。
 *
 * 病根：`shadow` 只把账写进 `context_json.context_compress`，全仓没有读模型/界面消费——
 *   「只记账」在用户侧等于没记。本模块只做三件事：
 *   ① 形状校验（坏账 ⇒ null，不把坏形状画成 0）；
 *   ② 人话摘要（shadow/on/off/无命中四态；**字符口径**，不换算 token、不报百分比）；
 *   ③ 省下的字符数（只在真的更小时为正）。
 *
 * 本文件**零 import**——renderer 可直接引，不拖 `node:crypto` / better-sqlite3。
 */

export const CONTEXT_COMPRESS_MODES = ['off', 'shadow', 'on'] as const;
export type ContextCompressModeView = (typeof CONTEXT_COMPRESS_MODES)[number];

/** 为什么这一轮没跑确定性压缩（zx_20261205_3 C1：不让 0/0/0 冒充「已压但没省」）。 */
export const CONTEXT_COMPRESS_SKIP_REASONS = ['empty_history', 'summary_only', 'below_min_chars', 'store_disabled'] as const;
export type ContextCompressSkipReason = (typeof CONTEXT_COMPRESS_SKIP_REASONS)[number];

/** 压缩账的形状（与 `context-compress-wire.ts` 写入的形状同源；本文件是唯一类型落点）。 */
export interface ContextCompressStatsView {
  mode: ContextCompressModeView;
  /** 历史尾部消息数 */
  messages: number;
  /** 超阈值、送进压缩器的消息数 */
  attempted: number;
  /** 压缩器判定「可折」的消息数 */
  compressed: number;
  /** 真正替换了模型输入的消息数（仅 `on` 且落盘成功） */
  applied: number;
  /** 可折消息的原始字符合计 */
  rawChars: number;
  /** 可折消息的折叠后字符合计（`shadow` 下是「若开启」的假定值） */
  foldedChars: number;
  /** zx_20261205_3 C1：本轮由 LLM 摘要接管（确定性压缩被跳过）。 */
  summaryOnly?: boolean;
  /** zx_20261205_3 C1：本轮没跑确定性压缩的原因。 */
  skippedReason?: ContextCompressSkipReason;
}

function nonNegInt(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/**
 * 校验一条压缩账。任一字段缺失/非法 ⇒ `null`（界面按「未记录」处置——不补 0、不画半份账）。
 */
export function sanitizeContextCompressStats(raw: unknown): ContextCompressStatsView | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const mode = String(o.mode ?? '') as ContextCompressModeView;
  if (!(CONTEXT_COMPRESS_MODES as readonly string[]).includes(mode)) return null;
  const messages = nonNegInt(o.messages);
  const attempted = nonNegInt(o.attempted);
  const compressed = nonNegInt(o.compressed);
  const applied = nonNegInt(o.applied);
  const rawChars = nonNegInt(o.rawChars);
  const foldedChars = nonNegInt(o.foldedChars);
  if (messages === null || attempted === null || compressed === null || applied === null || rawChars === null || foldedChars === null) {
    return null;
  }
  const out: ContextCompressStatsView = { mode, messages, attempted, compressed, applied, rawChars, foldedChars };
  if (o.summaryOnly === true) out.summaryOnly = true;
  const skip = typeof o.skippedReason === 'string' ? o.skippedReason : '';
  if ((CONTEXT_COMPRESS_SKIP_REASONS as readonly string[]).includes(skip)) out.skippedReason = skip as ContextCompressSkipReason;
  return out;
}

/** 真的更小时才返回正数；否则 0（不把「折完更大」说成省了）。 */
export function contextCompressSavedChars(s: ContextCompressStatsView): number {
  if (s.compressed <= 0) return 0;
  return s.rawChars > s.foldedChars ? s.rawChars - s.foldedChars : 0;
}

export interface ContextCompressSummary {
  text: string;
  tone: 'muted' | 'ok';
}

/**
 * 人话摘要。**字符口径**：只说「多少字」，不说 token/百分比——估算口径统一在 else 处（`chars÷4`），
 * 这里不重复造一把尺，也不把 shadow 的假定值说成「已省」。
 */
export function contextCompressSummary(s: ContextCompressStatsView): ContextCompressSummary {
  const modeLabel = s.mode === 'on' ? '已生效' : s.mode === 'shadow' ? '只记账' : '关闭';
  const tone: ContextCompressSummary['tone'] = s.mode === 'on' ? 'ok' : 'muted';
  if (s.mode === 'off') return { text: '压缩层（关闭）：本轮未处理历史尾部。', tone };
  // zx_20261205_3 C1：把「为什么没跑」说清——首跑无历史 / 摘要接管 / 没有超阈值文本 / 原文副本停用。
  if (s.skippedReason === 'empty_history') {
    return { text: `压缩层（${modeLabel}）：首跑没有历史尾部，确定性压缩不会生效（只作用于续跑的历史回放）。`, tone };
  }
  if (s.summaryOnly || s.skippedReason === 'summary_only') {
    return { text: `压缩层（${modeLabel}）：本轮历史较长，由 LLM 摘要接管；确定性压缩未跑。`, tone };
  }
  if (s.skippedReason === 'store_disabled') {
    return { text: `压缩层（${modeLabel}）：原文副本存储已停用，按原文照旧（不替换）。`, tone };
  }
  if (s.skippedReason === 'below_min_chars') {
    return { text: `压缩层（${modeLabel}）：历史尾部没有超过 2000 字的大段终端 / diff / 日志。`, tone };
  }
  if (s.attempted === 0) {
    return { text: `压缩层（${modeLabel}）：历史尾部没有可压缩的大段终端 / diff / 日志。`, tone };
  }
  if (s.compressed === 0) {
    return {
      text: `压缩层（${modeLabel}）：扫描 ${s.attempted} 条，未命中可折类型${s.mode === 'shadow' ? '（模型输入未改动）' : ''}。`,
      tone,
    };
  }
  const saved = contextCompressSavedChars(s);
  // `on` 下 `foldedChars` 只累计**实际替换**的消息，而 `rawChars` 是可折消息的总量；
  //   部分失败时两者不可相减（会把「没替换的」算成省下的）。诚实口径：不全替换就不报数字。
  const partiallyApplied = s.mode === 'on' && s.applied < s.compressed;
  const savedText = partiallyApplied
    ? s.applied === 0
      ? '0 条实际替换（落盘失败 / 压不小，原文照旧，不报省账）'
      : `仅 ${s.applied} / ${s.compressed} 条实际替换（其余原文照旧，不报省账）`
    : saved > 0
      ? s.mode === 'shadow'
        ? `若开启少 ${saved} 字（模型输入未改动）`
        : `少 ${saved} 字（原文可按句柄取回）`
      : '折叠后并不更短（原文照旧）';
  return {
    text: `压缩层（${modeLabel}）：扫描 ${s.attempted} 条 · 可折 ${s.compressed} 条 · ${savedText}。`,
    tone,
  };
}
