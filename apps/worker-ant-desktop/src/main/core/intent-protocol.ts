/**
 * 意图协议（zx_20261018_1 批二「意」）——**唯一的意图词表与参数校验处**。
 *
 * 口径（维特根斯坦·意义即用法 ／ 道德经·名可名非常名）：外部终端说一句"人话意图"，
 *   本机把它落成**计划**（`intent-plans`）。协议面只认这里列出的 intent 名与参数，
 *   门外报来的任何多余键都**不进入**计划（`utterance` 只落账，不参与解析）。
 *
 * ⚠ 这里**只做词表与形状校验**，不做设备匹配（设备/房间解析在 `home-intent.ts`，
 *   批五接上；本模块不依赖台账，判据可直跑）。
 */
export const INTENT_CAPABILITY = 'intent_control' as const;

/**
 * 本轮开放的意图**恰三条**（R-37 逐项枚举，不放宽成 `>=`）：
 *   · `home.comfort` —— 舒适（规则 + 模型兜底）；
 *   · `home.away` —— 离家（**只走规则**：安全动作不交给模型自由发挥，zx_20261104_3 M4）；
 *   · `home.ask` —— 自由文本意图（zx_20261129_4 甲）：把一句话托付给本机解析（规则优先、模型兜底）。
 */
export const HOME_COMFORT_INTENT = 'home.comfort';
export const HOME_AWAY_INTENT = 'home.away';
export const HOME_ASK_INTENT = 'home.ask';

export type ComfortFeeling = 'hot' | 'cold' | 'dark' | 'bright';

export interface IntentParamSpec {
  key: string;
  label: string;
  required: boolean;
  /** 枚举取值；缺省＝自由字符串。 */
  values?: readonly string[];
  /** 自由字符串的长度上限（`undefined` = 不限）。超限按 `invalid_params` 拒。 */
  maxLen?: number;
}

export interface IntentDescriptor {
  id: string;
  label: string;
  params: IntentParamSpec[];
}

export const COMFORT_FEELINGS: readonly ComfortFeeling[] = ['hot', 'cold', 'dark', 'bright'];

export const INTENTS: readonly IntentDescriptor[] = [
  {
    id: HOME_COMFORT_INTENT,
    label: '居家舒适',
    params: [
      { key: 'room', label: '房间', required: true },
      { key: 'feeling', label: '感受', required: true, values: COMFORT_FEELINGS },
    ],
  },
  {
    // zx_20261104_3 M4「离家」：参数只有可选的 `room`（省略＝全屋）。
    id: HOME_AWAY_INTENT,
    label: '离家',
    params: [
      { key: 'room', label: '房间', required: false },
    ],
  },
  {
    // zx_20261129_4「意」：自由文本意图——终端把一句人话托付给本机解析。
    //   `text` 是**参数载荷**（会进解析器）；顶层 `utterance` 仍只落审计（R-20 不破）。
    id: HOME_ASK_INTENT,
    label: '说一句',
    params: [
      { key: 'text', label: '说的话', required: true, maxLen: 500 },
      { key: 'room', label: '房间', required: false },
      { key: 'context', label: '上下文', required: false, maxLen: 200 },
      { key: 'request_id', label: '请求编号', required: false, maxLen: 64 },
    ],
  },
];

export function intentNames(): string[] {
  return INTENTS.map((i) => i.id);
}

export function findIntent(id: string): IntentDescriptor | null {
  return INTENTS.find((i) => i.id === id) ?? null;
}

export type IntentValidation =
  | { ok: true; intent: string; params: Record<string, unknown> }
  | { ok: false; status: 400; body: { error: 'unknown_intent' | 'invalid_params'; allowed: string[]; errors?: string[] } };

/**
 * 校验门外报来的 `{intent, params}`。
 *   · 未知意图 ⇒ `unknown_intent` + **允许的意图名**（R-13）；
 *   · 未知参数/缺必填/取值不在枚举 ⇒ `invalid_params` + 逐条原因 + 允许的意图名；
 *   · 只回**词表内**的参数（多余键被丢弃，绝不进入计划——R-20 的根）。
 */
export function validateIntent(raw: { intent?: unknown; params?: unknown }): IntentValidation {
  return validateAgainst(INTENTS, raw);
}

/**
 * **同一套校验逻辑**对任意词表生效——`validateIntent`（设备意图）与 `validateTaskIntent`（任务意图）
 * 只差"拿哪张表"。抽出来是为了让 R-13/R-20 那两条纪律（未知意图回允许名 / 多余键丢弃）
 * **不会因为新增一张表**就各写一遍（本仓吃过"两处各写一份、日后只改一处"的亏）。
 */
function validateAgainst(
  table: readonly IntentDescriptor[],
  raw: { intent?: unknown; params?: unknown },
): IntentValidation {
  const allowed = table.map((i) => i.id);
  if (typeof raw.intent !== 'string' || raw.intent.trim() === '') {
    return { ok: false, status: 400, body: { error: 'unknown_intent', allowed } };
  }
  const intent = raw.intent.trim();
  const spec = table.find((i) => i.id === intent) ?? null;
  if (!spec) return { ok: false, status: 400, body: { error: 'unknown_intent', allowed } };

  const params = raw.params;
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    return { ok: false, status: 400, body: { error: 'invalid_params', allowed, errors: ['params 须为对象'] } };
  }
  const src = params as Record<string, unknown>;
  const errors: string[] = [];
  const out: Record<string, unknown> = {};
  const known = new Set(spec.params.map((p) => p.key));
  for (const key of Object.keys(src)) {
    if (!known.has(key)) errors.push(`不认识的参数：${key}`);
  }
  for (const p of spec.params) {
    const v = src[p.key];
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
      if (p.required) errors.push(`缺少参数：${p.label}（${p.key}）`);
      continue;
    }
    if (typeof v !== 'string') {
      errors.push(`参数 ${p.key} 须为字符串`);
      continue;
    }
    const trimmed = v.trim();
    if (p.values && !p.values.includes(trimmed)) {
      errors.push(`参数 ${p.key} 取值须为 ${p.values.join('/')} 之一`);
      continue;
    }
    if (p.maxLen !== undefined && trimmed.length > p.maxLen) {
      errors.push(`参数 ${p.key} 超长（上限 ${p.maxLen} 字符）`);
      continue;
    }
    out[p.key] = trimmed;
  }
  if (errors.length > 0) return { ok: false, status: 400, body: { error: 'invalid_params', allowed, errors } };
  return { ok: true, intent, params: out };
}

/* ══════════════════════════════════════════════════════════════════════════
 * zx_20261201_1 S3（F6 一句话派活）——**任务类短意图** `task.*`。
 *
 * 为什么另立一张表而不是往 `INTENTS` 里塞：`INTENTS` 是**设备意图**（`home.*`，
 *   口径是"这间屋子里发生什么"，门牌/`/capabilities` 都按它公开）；`task.*` 是
 *   "替我办一件事"，走的是**任务引擎**（在途配额、归属校验、异步面），两条路的前置条件不同。
 *   ⚠ 两张表**同引** `validateAgainst`，校验纪律只有一份。
 *
 * 不可逆判据（方案 §10 S3 判据 3）：`TASK_IRREVERSIBLE` 里的意图**必生成计划 + 批准码**，
 *   未经确认**不执行**——所以它们只可能返回"计划已生成/等你确认"，不可能直接落下效果。
 * ══════════════════════════════════════════════════════════════════════════ */

/** zx_20261201_3 C1：`task.start` 的 prompt 上限（与语音分类器同一把尺，避免“分类通过、校验 400”）。 */
export const TASK_INTENT_MAX_PROMPT = 500;

/** "交一件事"（最常用的一句）：`prompt` 必填，`acceptance` 选填（不编验收标准）。 */
export const TASK_START_INTENT = 'task.start';
/** "这件事怎么样了"（只读）。 */
export const TASK_STATUS_INTENT = 'task.status';
/** "停了吧"（不可逆：会真叫停在途执行）。 */
export const TASK_CANCEL_INTENT = 'task.cancel';

export const TASK_INTENTS: readonly IntentDescriptor[] = [
  {
    id: TASK_START_INTENT,
    label: '交一件事',
    params: [
      { key: 'prompt', label: '要做的事', required: true, maxLen: TASK_INTENT_MAX_PROMPT },
      // 验收标准**只收用户给的**：没给就不填（不许替他编）。
      { key: 'acceptance', label: '怎样算成', required: false, maxLen: 300 },
      { key: 'request_id', label: '请求编号', required: false, maxLen: 64 },
      // zx_20261201_1 §19 D 批（用户裁定 A）：一句话编译的**可选**两要素。
      //   给了才判"交付到哪一端 / 可不可逆"；不给就按普通交办直接提交（不阻断"帮我整理周报"）。
      { key: 'carrier', label: '交付到哪一端', required: false, values: ['ear', 'screen', 'desk'] },
      { key: 'reversibility', label: '可不可逆', required: false, values: ['reversible', 'irreversible'] },
    ],
  },
  {
    id: TASK_STATUS_INTENT,
    label: '问进度',
    params: [
      { key: 'task_id', label: '任务编号', required: true, maxLen: 64 },
    ],
  },
  {
    id: TASK_CANCEL_INTENT,
    label: '停了吧',
    params: [
      { key: 'task_id', label: '任务编号', required: true, maxLen: 64 },
      { key: 'request_id', label: '请求编号', required: false, maxLen: 64 },
    ],
  },
];

/** 不可逆意图（必先出计划 + 批准码）。`task.start` 也算：一句"帮我发出去"落下去就有外部效果。 */
export const TASK_IRREVERSIBLE: readonly string[] = [TASK_START_INTENT, TASK_CANCEL_INTENT];

export function taskIntentNames(): string[] {
  return TASK_INTENTS.map((i) => i.id);
}

export function isTaskIntent(id: unknown): boolean {
  return typeof id === 'string' && TASK_INTENTS.some((i) => i.id === id);
}

export function findTaskIntent(id: string): IntentDescriptor | null {
  return TASK_INTENTS.find((i) => i.id === id) ?? null;
}

/** 该任务意图是否**须先确认**（未在表内 ⇒ 不认识 ⇒ 当作须确认，宁严不松）。 */
export function taskIntentRequiresApproval(id: string): boolean {
  const known = isTaskIntent(id);
  if (!known) return true;
  return TASK_IRREVERSIBLE.includes(id);
}

/** 校验门外报来的 `task.*`（与设备意图**同一套**纪律：未知名回允许名、多余键丢弃）。 */
export function validateTaskIntent(raw: { intent?: unknown; params?: unknown }): IntentValidation {
  return validateAgainst(TASK_INTENTS, raw);
}

/** 门外 `/capabilities` 里能看的意图清单——**只有 id/label/参数名**，不含任何设备相关信息。 */
export interface PublicIntentDescriptor {
  id: string;
  label: string;
  params: Array<{ key: string; label: string; required: boolean; values?: string[] }>;
}

export function publicIntents(): PublicIntentDescriptor[] {
  return INTENTS.map((i) => ({
    id: i.id,
    label: i.label,
    params: i.params.map((p) => (p.values ? { key: p.key, label: p.label, required: p.required, values: [...p.values] } : { key: p.key, label: p.label, required: p.required })),
  }));
}
