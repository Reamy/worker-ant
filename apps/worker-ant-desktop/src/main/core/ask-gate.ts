/**
 * zx_20261223_1 S3「追问质量门」（维特根斯坦·意义即用法 / 老子·知止 / 孙子·先为不可胜）。
 *
 * 病根（方案 §S3 G7–G9，实读 + 真库读数）：
 *   · G7 建议是可选项：`tools/control.ts` 的 `ask_user` 里 `recommendation` 只是 schema 描述「强烈建议填写」，
 *     `required: ['question']` 不含它；近 30 天 186 次 `task.awaiting_input` 只有 86 条带非空 recommendation（46%）
 *     ⇒ **54% 的追问没给建议**，用户面对「A/B/C」无从判断该选哪个。
 *   · G8 无同问去重（**防御性兜底**）：同一 run 里问题没答又重问同一句，只会把用户拖在原地；
 *     据实说明：近 30 天按问题文本归一化后完全重复的只有 1 / 127 任务——去重门是兜底，不夸大其现实发生率。
 *   · G9 选项无上限：`options` 是 `string | array`，长度无上限，长列表把人淹没。
 *
 * 本模块是**零 IO、零时钟**的纯模块（不接 db / electron / node:*，不读时钟不写库）：
 *   ① `askFingerprint(question)`——去空白 / 去标点 / 小写归一后取短哈希（djb2，稳定无依赖）；
 *   ② `askGateVerdict(...)`——纯判定：给出「放行 / 哪一种拒绝 + 自带出路的文案」；
 *   ③ `mergeAskGateFingerprint(context, fp)`——算出要写进 `context_json.ask_gate` 的那一格值（不落库）；
 *   ④ `askGateRefusalJson(verdict)`——不通过时回给模型的工具结果 JSON（与 `noInteractionAskRefusal` 同形：
 *      `{ status, message }` + 可机读 `code`）。
 * 落库（`json_set` 单格）与开关（`engine.ask_gate`）在 `tools/control.ts`；指纹复位在 `pause-settlement.ts`
 * （`settlePause(clear=true)` / `clearTerminalPauseKeys` 与 `awaiting_input` **同点**清 `ask_gate`）。
 *
 * 边界（方案 §S3 设计 5）：不改 `ask_user` 的 JSON Schema `required`（避免模型被 schema 判错）；
 *   不改 `pauseForDecision` / `pause-task.ts` 落库形状；不调 LLM；不新增表；
 *   开关关 ⇒ 全部放行，逐字回现状（一键回退，非删代码）。
 */
import { parseToolOptionsInput } from './im/options.js';

/** 开关键（**缺省开**，读口 `readBoolSetting`；显式 `false` 可关 ⇒ 全部放行、同现状）。 */
export const ASK_GATE_SETTING_KEY = 'engine.ask_gate';

/** `context_json` 下本门独占的键——指纹只落这一格（与兄弟键互不侵犯）。 */
export const ASK_GATE_CONTEXT_KEY = 'ask_gate';

/** 建议（recommendation）trim 后的最少字数：< 4 字视为「没给建议」。 */
export const ASK_MIN_RECOMMENDATION_CHARS = 4;

/** 选项上限（归一化后按条数计）：> 4 视为把人淹没。 */
export const ASK_MAX_OPTIONS = 4;

/** 拒绝码（稳定机读串；文案改动不影响码）。 */
export type AskGateCode = 'need_recommendation' | 'too_many_options' | 'repeat_question';

/**
 * 三种拒绝的标准文案——**每条自带出路**（补建议 / 把推荐项放第一并合并到正文 / 换问法或自取默认），
 * 免得模型被拒后只会原样重试。
 */
export const ASK_GATE_MESSAGES: Record<AskGateCode, string> = {
  need_recommendation:
    '追问必须带建议：写清推荐哪一项 + 一句理由（如「选 A：改动面最小、可回滚」），再调用 ask_user。',
  too_many_options:
    '选项最多 4 个（先把推荐项放第一个，其余并入问题正文）。',
  repeat_question:
    '同一个问题本次运行已问过且尚未答复：请换问法，或按现有信息自行取默认并在结论里写明假设。',
};

/** `askGateVerdict` 的入参。`options` 可为数组或原样字符串（与 `control.ts` 同用 `parseToolOptionsInput` 归一化）。 */
export interface AskGateInput {
  question: string;
  options?: string | string[] | null;
  recommendation?: string | null;
  priorFingerprints?: readonly string[] | null;
}

/** 判定结果：放行时带上本次问题指纹（调用方据此落盘）；拒绝时带 `code` + 自带出路的 `message`。 */
export type AskGateVerdict =
  | { ok: true; fingerprint: string }
  | { ok: false; code: AskGateCode; message: string; fingerprint: string };

/** 提问文本的归一化：去全部空白与标点符号（Unicode 标点/符号），小写。问法不同但字面同 ⇒ 同指纹。 */
export function normalizeAskQuestion(question: string): string {
  return String(question ?? '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

/**
 * 问题指纹：归一化后取短哈希（djb2 → 8 位 hex，前缀带归一化长度以压低碰撞）。
 * 纯函数、稳定、无依赖（同一问题跨进程同值，故可落盘跨步比较）。
 */
export function askFingerprint(question: string): string {
  const norm = normalizeAskQuestion(question);
  let h = 5381;
  for (let i = 0; i < norm.length; i++) {
    h = ((((h << 5) + h) >>> 0) ^ norm.charCodeAt(i)) >>> 0;
  }
  return `q${norm.length.toString(36)}-${h.toString(16).padStart(8, '0')}`;
}

/** 从 `context_json` 对象里取已落盘的指纹（读不到/形状不对 ⇒ 空数组；不猜、不抛）。 */
export function askGateFingerprintsOf(context: unknown): string[] {
  const ctx = context && typeof context === 'object' && !Array.isArray(context)
    ? (context as Record<string, unknown>)
    : null;
  const gate = ctx?.[ASK_GATE_CONTEXT_KEY];
  if (!gate || typeof gate !== 'object' || Array.isArray(gate)) return [];
  const fps = (gate as Record<string, unknown>).fingerprints;
  if (!Array.isArray(fps)) return [];
  return fps.filter((x): x is string => typeof x === 'string');
}

/**
 * 纯判定：按「必带建议 → 选项上限 → 同问去重」的次序给结论。
 *
 * 次序即判据：先纠正最根本的缺失（没建议，用户无从选），再纠形式（选项太多），最后才是去重——
 * 一条问题同时犯多条时，先让人**能判断**，再谈重复。
 * `priorFingerprints` 是「本次运行已问过且尚未答复」的指纹集（由调用方从 `context_json.ask_gate.fingerprints` 读）。
 */
export function askGateVerdict(input: AskGateInput): AskGateVerdict {
  const question = typeof input?.question === 'string' ? input.question : '';
  const fingerprint = askFingerprint(question);

  // ① 必带建议：trim 后 < 4 字（含缺失 / 空串 / 纯空白）⇒ 拒绝
  const rec = typeof input?.recommendation === 'string' ? input.recommendation.trim() : '';
  if ([...rec].length < ASK_MIN_RECOMMENDATION_CHARS) {
    return { ok: false, code: 'need_recommendation', message: ASK_GATE_MESSAGES.need_recommendation, fingerprint };
  }

  // ② 选项上限：归一化后（与 control 的 parseToolOptionsInput 同一把尺）> 4 条 ⇒ 拒绝
  const opts = parseToolOptionsInput(input?.options ?? null) ?? [];
  if (opts.length > ASK_MAX_OPTIONS) {
    return { ok: false, code: 'too_many_options', message: ASK_GATE_MESSAGES.too_many_options, fingerprint };
  }

  // ③ 同问去重（防御性兜底）：指纹已在「尚未答复」集里 ⇒ 拒绝
  const prior = Array.isArray(input?.priorFingerprints)
    ? input.priorFingerprints.filter((x): x is string => typeof x === 'string')
    : [];
  if (prior.includes(fingerprint)) {
    return { ok: false, code: 'repeat_question', message: ASK_GATE_MESSAGES.repeat_question, fingerprint };
  }

  return { ok: true, fingerprint };
}

/**
 * 把本次指纹并进 `context_json.ask_gate`（纯函数：只算新值，不落库）。
 * 保留 `ask_gate` 下既有其它键（若有），`fingerprints` 去重追加——顺序稳定、不重写旧值。
 */
export function mergeAskGateFingerprint(context: unknown, fingerprint: string): Record<string, unknown> {
  const ctx = context && typeof context === 'object' && !Array.isArray(context)
    ? (context as Record<string, unknown>)
    : {};
  const prevGate = ctx[ASK_GATE_CONTEXT_KEY] && typeof ctx[ASK_GATE_CONTEXT_KEY] === 'object' && !Array.isArray(ctx[ASK_GATE_CONTEXT_KEY])
    ? (ctx[ASK_GATE_CONTEXT_KEY] as Record<string, unknown>)
    : {};
  const prevFps = Array.isArray(prevGate.fingerprints)
    ? prevGate.fingerprints.filter((x): x is string => typeof x === 'string')
    : [];
  const fingerprints = prevFps.includes(fingerprint) ? prevFps : [...prevFps, fingerprint];
  return { ...prevGate, fingerprints };
}

/**
 * 不通过时回给模型的工具结果 JSON——与 `noInteractionAskRefusal` **同形**（`{ status, message }`），
 * 另附机读 `code`（供日志/回归断言）；**不暂停、不写 `awaiting_input`**（由调用方直接 return）。
 */
export function askGateRefusalJson(verdict: Extract<AskGateVerdict, { ok: false }>): string {
  return JSON.stringify({ status: 'ask_gate_refused', code: verdict.code, message: verdict.message });
}
