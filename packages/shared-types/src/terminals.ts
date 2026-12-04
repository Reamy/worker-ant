/**
 * zx_20261201_1 S1（F1 形制词表 / O5 默认收窄 / O1 在场自述）:
 * **「端」（外部形态设备）的形制与通道词表——唯一真源**。
 *
 * 病根（方案 §4 G1）：`wa_external_terminals` 只有 `name` / `status` / `capabilities`，
 *   **没有形制**（kind）与通道声明 ⇒ 本机无从判断"这台端有没有屏、能不能说话、能不能震"，
 *   权限与文案只能一刀切，所有端一律被当"通用终端"。
 *
 * 为什么放 `shared-types`：这份词表**两侧同引**（桌面 main / 渲染层，以及将来任何端 SDK
 *   都可按同一份取值自报）。若各写一份字符串，形制取值会随两处漂移（承 K-11、
 *   `feedback_enum_value_sweep_readers` 的"第二落点"教训）。
 *
 * 三条边界（对应方案 §8.1 的"风险"）：
 *   ① **形制不是放行依据**：端自报 `kind` 只影响**默认值**与**文案**；真正的放行仍看用户在闸里
 *      勾选的 `capabilities_json`（`core/external-calls.ts` 的"双重许可"）。
 *   ② **缺省不收紧存量**：老库/老端没有 `kind` ⇒ 归一为 `other`，其默认能力与今天**逐字一致**
 *      （`['intent_control']`）。
 *   ③ **端零推理**（方案 §14 Q2 裁定）：通道里没有"推理"，只有采集（sight/voice/motion）与
 *      表达（voice/display/haptic）。
 */

/**
 * 形制取值（方案 §7 F1 的七个）。
 *
 * ⚠ 新增一格须同时改三处：本表、`TERMINAL_KIND_LABEL`（编译期强制）、
 *   `TERMINAL_KIND_DEFAULT_CAPABILITIES` / `TERMINAL_KIND_CHANNELS`（编译期强制）。
 *   门牌 `end_kinds`、配对请求、面板下拉**一律从这里取**，不手抄。
 */
export const TERMINAL_KINDS = ['glasses', 'earbuds', 'ring', 'phone', 'speaker', 'wall', 'other'] as const;
export type TerminalKind = (typeof TERMINAL_KINDS)[number];

/**
 * "认不出形制"时的兜底值。老库缺列、端未自报、自报值在表外——一律落这里。
 * 它是**事实性的"不知道"**，不是"通用设备"：据此给的默认能力＝今天的全局缺省（见下）。
 */
export const TERMINAL_KIND_OTHER: TerminalKind = 'other';

/** 形制人话名（面板/通知上屏用；键类型取 `TerminalKind` ⇒ 漏一格是编译期错）。 */
export const TERMINAL_KIND_LABEL: Record<TerminalKind, string> = {
  glasses: '眼镜',
  earbuds: '耳机',
  ring: '戒指',
  phone: '手机',
  speaker: '音箱',
  wall: '墙面屏',
  other: '其它端',
};

/** 运行期收窄：来自网络/DB 的形制串须先过这里（承 `feedback_enum_value_sweep_readers`）。 */
export function isTerminalKind(value: unknown): value is TerminalKind {
  return typeof value === 'string' && (TERMINAL_KINDS as readonly string[]).includes(value);
}

/**
 * 归一形制：**认不出就是 `other`**（不猜"大概是个手机"）。
 * `null` / `undefined` / 空串 / 表外值 / 非字符串 ⇒ `other`。
 */
export function normalizeTerminalKind(raw: unknown): TerminalKind {
  return isTerminalKind(raw) ? raw : TERMINAL_KIND_OTHER;
}

/**
 * 通道取值（方案 §7 F1）：采集两路 + 表达三路。
 *   · `sight`   看得见（相机/按需抓帧）
 *   · `voice`   说得出 / 听得见（麦克风与扬声器——端侧只有一路"声音"，不细分，免得端自报时二选一）
 *   · `display` 有屏可显示
 *   · `haptic`  会震
 *   · `motion`  有运动/手势感知（按键与手势同族）
 *
 * ⚠ **没有** `reason` / `model` 这类"端侧推理"通道——端零推理（方案 §5 原则 1 / §14 Q2）。
 */
export const END_CHANNELS = ['sight', 'voice', 'display', 'haptic', 'motion'] as const;
export type EndChannel = (typeof END_CHANNELS)[number];

/** 通道人话名（面板自述/门牌上屏用）。 */
export const END_CHANNEL_LABEL: Record<EndChannel, string> = {
  sight: '看得见',
  voice: '能说能听',
  display: '有屏',
  haptic: '会震',
  motion: '能感知动作',
};

/** 运行期收窄：通道串须先过这里（表外值丢弃，不静默首字母匹配）。 */
export function isEndChannel(value: unknown): value is EndChannel {
  return typeof value === 'string' && (END_CHANNELS as readonly string[]).includes(value);
}

/**
 * 各形制的**典型通道**——端未自报通道时按形制给一份"该有的样子"。
 *
 * ⚠ 这是**缺省声明**，不是"能力放行"：端自报了通道就以自报为准（`normalizeEndChannels`），
 *   没自报才回落这里。`other` 一律空表——对"认不出的端"不替它编通道。
 */
export const TERMINAL_KIND_CHANNELS: Record<TerminalKind, readonly EndChannel[]> = {
  glasses: ['sight', 'voice', 'display'],
  earbuds: ['voice'],
  ring: ['voice', 'haptic', 'motion'],
  phone: ['display', 'voice', 'sight'],
  speaker: ['voice'],
  wall: ['display', 'voice'],
  other: [],
};

/** 通道去重 + 过滤表外值（保序：先表内顺序，再自报顺序无关——统一按 `END_CHANNELS` 序输出）。 */
export function normalizeEndChannels(raw: unknown, kind: TerminalKind = TERMINAL_KIND_OTHER): EndChannel[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const picked = new Set(list.filter(isEndChannel));
  // 端**明确**报了通道（哪怕只报一路）⇒ 以自报为准；报了个空/全是表外值 ⇒ 回落形制缺省。
  if (picked.size === 0) return [...TERMINAL_KIND_CHANNELS[kind]];
  return END_CHANNELS.filter((c) => picked.has(c));
}

/**
 * 各形制的**默认授予能力**（方案 §8.1 O5）。
 *
 * 取值域即 `core/external-calls.ts` 的 `EXTERNAL_CAPABILITIES`（那里是**能力白名单唯一真源**）；
 * 本表只给"默认勾哪几个"，故类型退化为 `readonly string[]`——shared-types 不反向依赖桌面模块。
 * 桌面侧取用时**必须先过 `isExternalCapability` 过滤**（防本表写入白名单外的词）。
 *
 * 逐档理由（方案 §7 O5）：
 *   · `glasses`  ——**不给 `device_control`**：看得见的端不该顺手把设备开关动了；
 *   · `earbuds` / `ring` ——只有一两个键，只说一句话 ⇒ 只给意图；
 *   · `phone`    ——有屏能看进度、能确认 ⇒ 意图 + 交任务；
 *   · `speaker` / `wall` / `other` ——与今天的全局缺省一致（只给意图）。
 *
 * ⚠ 只作用于**新增**的端（批准时的缺省值）；已批准的端一条不动（不静默收紧存量）。
 */
export const TERMINAL_KIND_DEFAULT_CAPABILITIES: Record<TerminalKind, readonly string[]> = {
  glasses: ['intent_control'],
  earbuds: ['intent_control'],
  ring: ['intent_control'],
  phone: ['intent_control', 'task_request'],
  speaker: ['intent_control'],
  wall: ['intent_control'],
  other: ['intent_control'],
};

/**
 * 形制 → 默认授予能力（归一后再查表；`null`/表外 ⇒ `other` 那一行）。
 * 返回**副本**（调用方可放心 filter/sort，不会改到词表）。
 */
export function defaultCapabilitiesForKind(kind: TerminalKind | null | undefined): string[] {
  return [...TERMINAL_KIND_DEFAULT_CAPABILITIES[normalizeTerminalKind(kind)]];
}

/**
 * 某形制**是否允许**交任务（`task_request`）——用于"在途配额"与面板提示的同一把尺。
 * 判据只读上面的默认表；真正的放行仍看用户勾选。
 */
export function kindDefaultsTaskRequest(kind: TerminalKind | null | undefined): boolean {
  return TERMINAL_KIND_DEFAULT_CAPABILITIES[normalizeTerminalKind(kind)].includes('task_request');
}

/* ══════════════════════════════════════════════════════════════════════════
 * zx_20261201_1 S3（F7 三态反馈）——**「结果是什么」的三态枚举与震动编码唯一表**。
 *
 * 病根（方案 §4 G3）：戒指没有屏、耳机没有字，任务成败只能靠"震几下"传达；
 *   若每一处（任务完成推送、IM 回执、端协议）各写一套震动编码，同一件事会震出三种花样
 *   （用户学到的是"它随缘震"，于是不再相信震动）。
 *
 * 因此：**状态 → 编码只有一张表**（`END_HAPTIC_PATTERN`），全仓只从这里取；
 *   三态名同样只此一份（`END_FEEDBACK_STATES`），加一态 ⇒ 表与标签都编译期红。
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * 三态：**成 / 等你 / 没成**。
 *   · `done`    做完了（有成果或明确完成）；
 *   · `waiting` 需要你（审批、澄清、不可逆确认）——**不是失败**，端上不该震成"出错"；
 *   · `failed`  没成（失败/被拒/超时）。
 * 刻意**不**放"进行中"：进行中是"还没结果"，端不该被它吵醒。
 */
export const END_FEEDBACK_STATES = ['done', 'waiting', 'failed'] as const;
export type EndFeedbackState = (typeof END_FEEDBACK_STATES)[number];

export function isEndFeedbackState(value: unknown): value is EndFeedbackState {
  return typeof value === 'string' && (END_FEEDBACK_STATES as readonly string[]).includes(value);
}

/** 三态人话名（面板/口播同用一份）。 */
export const END_FEEDBACK_LABEL: Record<EndFeedbackState, string> = {
  done: '已完成',
  waiting: '等你确认',
  failed: '没成',
};

/** 一次震动编码：震几下、每下多长、间隔多久。 */
export interface HapticPattern {
  /** 震几下（0 = 不震）。 */
  buzzes: number;
  /** 每下时长（毫秒）。 */
  ms: number;
  /** 两下之间的间隔（毫秒）；只震一下时无意义。 */
  gapMs: number;
}

/**
 * **状态 → 震动编码：全仓唯一一张表**（判据「三态映射只有一张表」的落点）。
 *
 * 编码可区分（人凭手感能分开，不必看屏）：
 *   · `done`    一记长震（120ms）——"成了"，最省电；
 *   · `waiting` 两记中震（80+80）——"你来看看"；
 *   · `failed`  三记短震（60×3）——"出事了"。
 */
export const END_HAPTIC_PATTERN: Record<EndFeedbackState, HapticPattern> = {
  done: { buzzes: 1, ms: 120, gapMs: 0 },
  waiting: { buzzes: 2, ms: 80, gapMs: 80 },
  failed: { buzzes: 3, ms: 60, gapMs: 60 },
};

/** 取某状态的震动编码（返回副本：调用方可放心改，不会改到词表）。 */
export function hapticForState(state: EndFeedbackState | null | undefined): HapticPattern {
  const key: EndFeedbackState = isEndFeedbackState(state) ? state : 'failed';
  return { ...END_HAPTIC_PATTERN[key] };
}

/**
 * 一次震动的**总时长**（含间隔）——端侧算"该占多久"用，与编码同源，不另算一遍。
 */
export function hapticDurationMs(pattern: HapticPattern): number {
  const buzzes = Math.max(0, Math.floor(pattern.buzzes));
  if (buzzes === 0) return 0;
  return buzzes * Math.max(0, pattern.ms) + (buzzes - 1) * Math.max(0, pattern.gapMs);
}

/**
 * 任务/推送状态的**归一**：把各处叫法（`done`/`completed`/`failed`/`error`/`awaiting_approval`…）
 * 收敛到三态。**认不出的状态一律 `failed`**？不——认不出 ⇒ `waiting`：
 * 未知状态最安全的处置是"请人看一眼"，而不是谎报失败（那会让人以为活丢了）。
 */
export function feedbackStateOf(raw: unknown): EndFeedbackState {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (['done', 'completed', 'complete', 'ok', 'success', 'succeeded'].includes(s)) return 'done';
  if (['failed', 'error', 'cancelled', 'canceled', 'rejected', 'denied', 'timeout', 'expired'].includes(s))
    return 'failed';
  return 'waiting';
}
