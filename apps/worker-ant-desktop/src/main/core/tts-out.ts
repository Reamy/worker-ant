/**
 * zx_20261201_1 S3（F5 口播回执 / O4 IM 语音条）——**表达回路**里"说得出"的那一半。
 *
 * 病根（方案 §4 G3）：任务跑完了，端只会收到一段 JSON。耳机/戒指**没有屏**，那段 JSON 等于没回。
 *
 * 三条纪律（方案 §10 S3 判据 1/2/6 逐条对应）：
 *   ① **先截断再合成**：送进合成器的字符数 ≤ `maxChars`（默认 120），估算时长 ≤ `maxSeconds`（默认 30）。
 *      "先算钱再说话"——长文本直接喂 TTS 是按字符计费的，一句摘要能烧掉一顿饭。
 *   ② **不可用就回落文本**：合成器缺席或抛错 ⇒ 回 `tts_unavailable` 且**带回文本**，
 *      **绝不**回一句 `spoken:true`（那就是"假装已播报"）。
 *   ③ **不撒谎的字段**：结果里 `spoken` 只由**真的合成出声**这件事决定；截断与否单独用 `truncated` 说，
 *      不把"截断过"混进"说过没有"。
 *
 * 本模块零 electron / 零网络：合成器是注入的（生产接系统 TTS / 模型 TTS；回归喂假）。
 */

/** 口播上限（真源；方案 §10 S3 判据 6 点名的两个键）。 */
export interface TtsLimits {
  /** 送进合成器的**字符数**上限（默认 120）。 */
  readonly maxChars: number;
  /** 估算**时长**上限（默认 30 秒）；按 `charsPerSecond` 折算，不真等。 */
  readonly maxSeconds: number;
  /** 语速估计（字符/秒）——只用于"会不会超时长"，不是精确 TTS 参数。 */
  readonly charsPerSecond: number;
}

export const TTS_DEFAULT_LIMITS: TtsLimits = { maxChars: 120, maxSeconds: 30, charsPerSecond: 6 };

/** 截断标记（人耳能听出来的"还有下文"，也让人知道这不是全文）。 */
export const TTS_ELLIPSIS = '……';

export interface SpeechPlan {
  /** 真正送进合成器的文本（已截断）。 */
  text: string;
  /** 原文是否被截断。 */
  truncated: boolean;
  /** 原文全长（字符数）。 */
  originalChars: number;
  /** 送进合成器的字符数（判据 1 的断言对象）。 */
  chars: number;
  /** 估算时长（秒，按 `charsPerSecond` 折算）。 */
  estSeconds: number;
}

/** 行内空白折成单空格并去首尾——口播不该把换行念成"换行"。 */
function flatten(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * 排一次口播：**先截断再合成**的唯一实现。
 *
 * 两种上限**同时**生效：字符先截（`maxChars`），若折算时长仍超 `maxSeconds`，再按
 *   `maxSeconds * charsPerSecond` 二次截断。取更紧的那一个 ⇒ 送进合成器的既不会超字数也不会超时长。
 */
export function planSpeech(text: string, limits: Partial<TtsLimits> = {}): SpeechPlan {
  const lim: TtsLimits = { ...TTS_DEFAULT_LIMITS, ...limits };
  const raw = flatten(String(text ?? ''));
  const byChars = Math.max(1, Math.floor(lim.maxChars));
  const bySeconds = Math.max(1, Math.floor(lim.maxSeconds * lim.charsPerSecond));
  const cap = Math.min(byChars, bySeconds);
  if (raw.length <= cap) {
    return {
      text: raw,
      truncated: false,
      originalChars: raw.length,
      chars: raw.length,
      estSeconds: Math.round((raw.length / lim.charsPerSecond) * 10) / 10,
    };
  }
  // 截断时给省略号**留位置**（否则"上限 120"会被 …… 撑破到 122）——上限是硬上限，不是约数。
  const keep = Math.max(0, cap - TTS_ELLIPSIS.length);
  const clipped = raw.slice(0, keep) + TTS_ELLIPSIS;
  return {
    text: clipped,
    truncated: true,
    originalChars: raw.length,
    chars: clipped.length,
    estSeconds: Math.round((clipped.length / lim.charsPerSecond) * 10) / 10,
  };
}

/** 合成器（注入）：返回是否**真的**出声；抛错/返回 false 都按"不可用"处理。 */
export type SpeechSynth = (text: string) => Promise<boolean> | boolean;

export type SpeechOutcome =
  | { ok: true; spoken: true; text: string; truncated: boolean; chars: number; estSeconds: number }
  | { ok: true; spoken: false; reason: 'tts_unavailable'; text: string; truncated: boolean; chars: number; estSeconds: number };

/**
 * 说一句（回执/告警/结果摘要）。
 *
 * 关键：**回落的是"同一份已截断文本"**——屏幕上看到的与本该念出来的必须一致，
 *   否则出现"屏上写 A、嘴里说 B"两套真相。
 */
export async function speak(text: string, synth?: SpeechSynth, limits: Partial<TtsLimits> = {}): Promise<SpeechOutcome> {
  const plan = planSpeech(text, limits);
  const base = { text: plan.text, truncated: plan.truncated, chars: plan.chars, estSeconds: plan.estSeconds };
  if (!synth) return { ok: true, spoken: false, reason: 'tts_unavailable', ...base };
  try {
    const spoken = await synth(plan.text);
    // 合成器说"没成"⇒ 如实回落；只有真正出声才写 `spoken:true`。
    if (!spoken) return { ok: true, spoken: false, reason: 'tts_unavailable', ...base };
    return { ok: true, spoken: true, ...base };
  } catch {
    return { ok: true, spoken: false, reason: 'tts_unavailable', ...base };
  }
}

/**
 * 回执的一句话（成果/进度/失败三条路的**同一处**措辞）。
 * 为什么在代码里生成而不是各处拼：端只播一句，措辞漂移会让用户以为"这不是同一件事"。
 */
export function receiptLine(o: { taskTitle?: string; status?: string; summary?: string }): string {
  const title = flatten(o.taskTitle ?? '') || '这件事';
  const status = flatten(o.status ?? '');
  const summary = flatten(o.summary ?? '');
  if (status === 'done' || status === 'completed') return summary ? `${title}：${summary}` : `${title}已完成。`;
  if (status === 'failed' || status === 'error') return summary ? `${title}没成：${summary}` : `${title}没成。`;
  if (status === 'cancelled') return `${title}已停止。`;
  return summary ? `${title}：${summary}` : `${title}还在跑。`;
}
