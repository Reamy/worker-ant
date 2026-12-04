/**
 * zx_20261018_1 批五「落」（王阳明·知行合一 / 庄子·不预设）: `home.comfort` 的**确定性规则表**。
 * zx_20261029_2 M2「通」: 角色改按 `kind_class` 取（品类归一后同一套词），失败原因细分到可行动，
 *   并在规则排不出时提供**模型兜底**的装配挂点（`resolveComfortIntent`；模型实现见 `intent-model-plan.ts`）。
 * zx_20261104_3 M4「离家」: 新增 `home.away` 的规则表 `AWAY_RULES` / 规划器 `planHomeAway`，
 *   并由 `resolveHomeIntent` 统一分发（舒适可走模型；离家**只走规则**）。
 *
 * 门外说一句"客厅有点热"，本模块把它落成**可执行的步骤**——规则路径不调模型、不做模糊匹配，
 * 只看台账里**同房间**设备的 `kind_class`，按固定规则逐条排出动作并附理由。
 *
 * 口径：
 *   · **房间**匹配＝`normalizeRoomName` 归一 + 大小写不敏感**精确相等**（与 `devicesInRoom` 同一把尺）；
 *     不做子串/模糊——`客厅1` 不是 `客厅`。
 *   · **角色**只由 `kind_class` 决定（窗帘/空调/灯/风扇）；`kind_class` 缺失时用 `kindClassOf` 现算，
 *     判据仍只有那一份（`core/device-kind.ts`）。认不出类目就不猜，不进计划。
 *   · **能不能控**只问 K-6 判据 `deviceControlVerdict`（未授权/不可控/高危一律进 `skipped` 并带原因），
 *     本模块**不另写第二份判据**。
 *   · 计划里**只有**通过判据的设备；解析期**零设备动作**（真正的执行在 `intent-plans` 的共享执行器）。
 */
import type { AnsDevice } from './device-registry.js';
import { deviceControlVerdict, normalizeRoomName } from './device-registry.js';
import { deviceCallName } from './device-name.js';
import {
  deviceKindClassOf,
  kindClassOf,
  type DeviceKindClass,
  type KindClassDeviceLike,
} from './device-kind.js';
import type { IntentSkip, IntentStep } from './intent-plans.js';
import type { IntentResolveOutcome } from './external-calls.js';
import {
  COMFORT_FEELINGS,
  HOME_ASK_INTENT,
  HOME_AWAY_INTENT,
  HOME_COMFORT_INTENT,
  type ComfortFeeling,
} from './intent-protocol.js';

/** 规则表里的设备角色——只由归一后的 `kind_class` 映射，不做名字猜测。 */
export type HomeComfortRole = 'curtain' | 'aircon' | 'light' | 'fan';

/** 类目 → 角色。表外（开关/传感器/门锁/未知）一律 `null`（不预设它能做什么）。 */
const CLASS_ROLE: Partial<Record<DeviceKindClass, HomeComfortRole>> = {
  curtain: 'curtain',
  aircon: 'aircon',
  light: 'light',
  fan: 'fan',
};

/** 设备可判定品类的最小形状（`AnsDevice` 与 rr 夹具同形；真源在 `device-kind.ts`）。 */
export type ComfortDeviceLike = KindClassDeviceLike;

/** 品类：优先读台账派生列；旧行/夹具缺列时按 `kindClassOf` 现算——实现已下沉 `device-kind.ts`（一处真源）。 */
export { deviceKindClassOf } from './device-kind.js';

/**
 * 设备 → 规则角色。入参可以是设备对象，也可以是自述 `kind` 字符串（rr/调用点只看词时用）；
 * 两条路都先归一到 `kind_class`，**不维护第二份 kind 词表**。
 */
export function homeComfortRoleOf(device: ComfortDeviceLike | string): HomeComfortRole | null {
  const cls = typeof device === 'string'
    ? kindClassOf({ kind: device, protocol: '' })
    : deviceKindClassOf(device);
  return CLASS_ROLE[cls] ?? null;
}

interface RuleStep {
  role: HomeComfortRole;
  action: string;
  args?: Record<string, unknown>;
  reason: string;
}

/**
 * 规则表（**唯一真源**）：感受 → 有序步骤。
 * ⚠ 不含 `set_mode`——"冷/热"只调温，不替用户选模式（模式是另一件事，绝不顺带写）。
 * ⚠ `hot` 的「开风扇」排在空调之后：先关窗帘、再调温、最后用风扇帮助空气流通；
 *   房间里没有风扇时该步自然不落（规则表不带条件，按角色逐条匹配）。
 */
export const COMFORT_RULES: Record<ComfortFeeling, readonly RuleStep[]> = {
  hot: [
    { role: 'curtain', action: 'close', reason: '室温偏高：先关窗帘，减少阳光直射进来的热量。' },
    { role: 'aircon', action: 'set_temperature', args: { temperature: 26 }, reason: '室温偏高：空调设为 26°C。' },
    { role: 'fan', action: 'turn_on', reason: '室温偏高：开风扇帮助空气流通。' },
  ],
  cold: [
    { role: 'curtain', action: 'close', reason: '室温偏低：关窗帘，减少热量散失。' },
    { role: 'aircon', action: 'set_temperature', args: { temperature: 24 }, reason: '室温偏低：空调设为 24°C。' },
  ],
  dark: [
    { role: 'light', action: 'turn_on', reason: '光线不足：打开房间里的灯。' },
  ],
  bright: [
    { role: 'curtain', action: 'open', reason: '想要更亮：打开窗帘。' },
  ],
};

/** 同房间设备（房间归一后精确相等；空房间名不匹配任何房间）。 */
export function devicesInRoom(devices: AnsDevice[], room: string): AnsDevice[] {
  const roomKey = normalizeRoomName(room).toLowerCase();
  if (!roomKey) return [];
  return devices.filter((d) => normalizeRoomName(d.room).toLowerCase() === roomKey);
}

/**
 * 离家规则（zx_20261104_3 M4）——**只关灯、关空调、关风扇、关窗帘**。
 *
 * ⚠ **刻意不含**开关/插座：离家时把插座一律断电会误关冰箱、鱼缸等持续运行设备；
 *   表外品类（开关/传感器/门锁/未知）一律不猜，不进入计划。
 * ⚠ 顺序固定：先灯、再空调、再风扇、最后窗帘——与 `COMFORT_RULES` 同一编排形状（角色 × 规则逐条匹配）。
 */
export type HomeAwayRole = HomeComfortRole;

export const AWAY_RULES: readonly RuleStep[] = [
  { role: 'light', action: 'turn_off', reason: '离家：关灯。' },
  { role: 'aircon', action: 'turn_off', reason: '离家：关空调。' },
  { role: 'fan', action: 'turn_off', reason: '离家：关风扇。' },
  { role: 'curtain', action: 'close', reason: '离家：关窗帘。' },
];

/** 失败原因 → 一句**可行动**的下一步（门外回包、面板、工具三处同一句）。 */
export function comfortFailureMessage(reason: string, skipped: IntentSkip[] = []): string {
  switch (reason) {
    case 'room_unassigned':
      return '这个房间还没有设备。先到「设备」页把设备指派到该房间，再试一次。';
    case 'no_recognized_kind':
      return '房间里的设备都没能识别出品类。先在「设备」页完成配对或补齐令牌/型号后重试。';
    case 'no_controllable_device':
      return skipped.length > 0
        ? '房间里有相关设备，但都没有通过控制闸——先在「设备」页为它们打开「允许控制」。'
        : '该房间还没有能实现这种感受的设备（如窗帘、空调、灯、风扇）。';
    case 'invalid_params':
      return '房间与感受都必须填写（感受取值：hot / cold / dark / bright）。';
    case 'unknown_intent':
      return '只支持 home.comfort / home.away / home.ask：告诉我「哪个房间 + 什么感受」，或说「离家」（可留空房间＝全屋），或把一句话放在 home.ask 的 text 里。';
    default:
      return '这次没能生成可执行的计划，请稍后重试。';
  }
}

/**
 * 把"某个房间、某种感受"落成计划。
 *
 * 失败原因**分细**（各带可行动下一步，见 `comfortFailureMessage`）：
 *   · `room_unassigned`      —— 该房间没有设备，但台账里确有**未分房间**的设备；
 *   · `no_recognized_kind`   —— 房间里有设备，但品类全是 `unknown`（不认识就不猜）；
 *   · `no_controllable_device` —— 有相关设备，但全被 K-6 拒（或没有能实现该感受的设备）。
 * 未通过判据的**相关**设备照实进 `skipped`（带判据给的原因），不静默丢。
 */
export function planHomeComfort(
  devices: AnsDevice[],
  room: string,
  feeling: ComfortFeeling,
): IntentResolveOutcome {
  const inRoom = devicesInRoom(devices, room);
  if (inRoom.length === 0) {
    const hasUnassigned = devices.some((d) => !normalizeRoomName(d.room));
    return { ok: false, reason: hasUnassigned ? 'room_unassigned' : 'no_controllable_device' };
  }
  if (inRoom.every((d) => deviceKindClassOf(d) === 'unknown')) {
    return { ok: false, reason: 'no_recognized_kind' };
  }

  const steps: IntentStep[] = [];
  const skipped: IntentSkip[] = [];
  for (const rule of COMFORT_RULES[feeling]) {
    for (const dev of inRoom) {
      if (homeComfortRoleOf(dev) !== rule.role) continue;
      // K-6 一处真源：能不能控只问它（未授权/不可控/高危都带回可行动的下一步）。
      const verdict = deviceControlVerdict(dev);
      if (!verdict.ok) {
        skipped.push({ call_name: deviceCallName(dev), reason: verdict.how });
        continue;
      }
      steps.push({
        call_name: deviceCallName(dev),
        action: rule.action,
        ...(rule.args ? { args: { ...rule.args } } : {}),
        reason: rule.reason,
      });
    }
  }
  if (steps.length === 0) return { ok: false, reason: 'no_controllable_device', skipped };
  return { ok: true, steps, skipped };
}

/** 离家失败原因 → 可行动下一步（与 `comfortFailureMessage` 同一角色：门外/面板/工具同一句）。 */
export function awayFailureMessage(reason: string): string {
  switch (reason) {
    case 'no_devices':
      return '没有可执行离家的设备。先到「设备」页完成配对/指派房间；留空房间名＝对整个屋执行。';
    case 'no_recognized_kind':
      return '设备都没能识别出品类。先在「设备」页完成配对或补齐令牌/型号后重试。';
    case 'no_controllable_device':
      return '相关设备都没有通过控制闸——先在「设备」页为它们打开「允许控制」。';
    default:
      return '这次没能生成可执行的离家计划，请稍后重试。';
  }
}

/**
 * 把「离家」落成计划（zx_20261104_3 M4）。
 *
 * 口径：
 *   · `room` 省略/空白 ⇒ **全屋**（台账内所有设备）；非空 ⇒ 只取该房间（与 `devicesInRoom` 同一把尺）。
 *   · 只按 `AWAY_RULES` 的四个角色排步；**开关/插座/传感器/门锁一律不猜**（见 `AWAY_RULES` 注释）。
 *   · 能不能控只问 K-6 `deviceControlVerdict`（未授权/不可控/高危进 `skipped` 并带原因），不另写判据。
 *   · 失败原因分三：`no_devices` / `no_recognized_kind` / `no_controllable_device`。
 */
export function planHomeAway(devices: AnsDevice[], room?: string): IntentResolveOutcome {
  const roomKey = normalizeRoomName(room ?? '');
  const targets = roomKey ? devicesInRoom(devices, room ?? '') : devices;
  if (targets.length === 0) return { ok: false, reason: 'no_devices' };
  if (targets.every((d) => deviceKindClassOf(d) === 'unknown')) return { ok: false, reason: 'no_recognized_kind' };

  const steps: IntentStep[] = [];
  const skipped: IntentSkip[] = [];
  for (const rule of AWAY_RULES) {
    for (const dev of targets) {
      if (homeComfortRoleOf(dev) !== rule.role) continue;
      const verdict = deviceControlVerdict(dev);
      if (!verdict.ok) {
        skipped.push({ call_name: deviceCallName(dev), reason: verdict.how });
        continue;
      }
      steps.push({
        call_name: deviceCallName(dev),
        action: rule.action,
        reason: rule.reason,
      });
    }
  }
  if (steps.length === 0) return { ok: false, reason: 'no_controllable_device', skipped };
  return { ok: true, steps, skipped };
}

// ==================== zx_20261129_4 甲「意」：自由文本意图（home.ask） ====================

/** 一句话里能认出的感受（与 `COMFORT_FEELINGS` 同一套词；只认自述文本，不认设备名）。 */
const ASK_FEELING_PATTERNS: ReadonlyArray<{ feeling: ComfortFeeling; re: RegExp }> = [
  { feeling: 'hot', re: /热|闷|暖/ },
  { feeling: 'cold', re: /冷|凉|冻/ },
  { feeling: 'dark', re: /暗|黑|看不清/ },
  { feeling: 'bright', re: /亮|刺眼|光太强/ },
];

/** 一句话里提到的设备类目（只认品类词，不做设备名猜测）。 */
const ASK_CLASS_PATTERNS: ReadonlyArray<{ cls: HomeComfortRole; re: RegExp }> = [
  { cls: 'light', re: /灯|照明|台灯|吊灯/ },
  { cls: 'aircon', re: /空调|冷气|暖气/ },
  { cls: 'curtain', re: /窗帘|帘子|窗纱/ },
  { cls: 'fan', re: /风扇|电扇|换气/ },
];

/** 动作极性：先判"关"，再判"开"（「打开」含"开"，但更常见的误判是"关"被漏掉）。 */
function askActionPolarity(text: string): 'on' | 'off' | null {
  if (/关|停|关闭|关上|关掉|拉上|合上/.test(text)) return 'off';
  if (/开|启动|打开|开启|拉开/.test(text)) return 'on';
  return null;
}

/** 一句话里能识别的感受（无则 `null`）。 */
export function detectAskFeeling(text: string): ComfortFeeling | null {
  for (const p of ASK_FEELING_PATTERNS) if (p.re.test(text)) return p.feeling;
  return null;
}

/** 一句话里能识别的「类目 + 动作」（无则空数组；按固定表序，便于判据复现）。 */
export function detectAskClassActions(text: string): Array<{ role: HomeComfortRole; action: string }> {
  const polarity = askActionPolarity(text);
  if (!polarity) return [];
  const out: Array<{ role: HomeComfortRole; action: string }> = [];
  for (const p of ASK_CLASS_PATTERNS) {
    if (!p.re.test(text)) continue;
    let action: string;
    if (p.cls === 'curtain') action = polarity === 'off' ? 'close' : 'open';
    else action = polarity === 'off' ? 'turn_off' : 'turn_on';
    out.push({ role: p.cls, action });
  }
  return out;
}

/**
 * 从一句话里推断房间：只用**台账里已登记的房间名**做精确子串匹配（最长者优先），
 * 不凭空造房间、不拿设备名猜。推断不出返回空串（调用方如实回 `room_required`）。
 */
export function inferRoomFromText(devices: AnsDevice[], text: string): string {
  const hay = String(text ?? '').toLowerCase();
  if (!hay.trim()) return '';
  const seen = new Map<string, string>();
  for (const d of devices) {
    const raw = String(d.room ?? '').trim();
    const key = normalizeRoomName(raw).toLowerCase();
    if (key && !seen.has(key)) seen.set(key, raw);
  }
  let bestKey = '';
  let bestRoom = '';
  for (const [key, raw] of seen) {
    if (hay.includes(key) && key.length > bestKey.length) {
      bestKey = key;
      bestRoom = raw;
    }
  }
  return bestRoom;
}

/**
 * `home.ask` 的**确定性规则路径**（零模型）：感受 → 舒适规则；类目+动作 → 直接动作；"离家" → 离家规则。
 * 多条线索可叠加（如「客厅有点热，把灯打开」）；能不能控只问 K-6，不另写判据。
 */
export function planHomeAsk(devices: AnsDevice[], room: string, text: string): IntentResolveOutcome {
  const msg = String(text ?? '').trim();
  if (!msg) return { ok: false, reason: 'invalid_params' };
  if (/离家|出门|外出|我不在家|\baway\b/i.test(msg)) return planHomeAway(devices, room || undefined);

  const inRoom = devicesInRoom(devices, room);
  const steps: IntentStep[] = [];
  const skipped: IntentSkip[] = [];
  let comfortReason = '';

  const feeling = detectAskFeeling(msg);
  if (feeling) {
    const r = planHomeComfort(devices, room, feeling);
    if (r.ok) steps.push(...r.steps);
    else comfortReason = r.reason;
    if (r.skipped) skipped.push(...r.skipped);
  }

  for (const ca of detectAskClassActions(msg)) {
    for (const dev of inRoom) {
      if (homeComfortRoleOf(dev) !== ca.role) continue;
      const verdict = deviceControlVerdict(dev);
      if (!verdict.ok) {
        skipped.push({ call_name: deviceCallName(dev), reason: verdict.how });
        continue;
      }
      steps.push({
        call_name: deviceCallName(dev),
        action: ca.action,
        reason: `用户说「${msg.slice(0, 60)}」：对「${deviceCallName(dev)}」执行 ${ca.action}。`,
      });
    }
  }

  if (steps.length === 0) {
    return { ok: false, reason: feeling ? comfortReason : 'no_rule_match', skipped };
  }
  // 同一设备同一动作只留一条（舒适规则与类目动作可能同时命中同一目标）。
  const seen = new Set<string>();
  const deduped = steps.filter((s) => {
    const k = `${s.call_name}\u0000${s.action}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { ok: true, steps: deduped, skipped };
}

/** `home.ask` 失败原因 → 一句可行动的话（门外/面板/工具同一句）。 */
export function askFailureMessage(reason: string, skipped: IntentSkip[] = []): string {
  switch (reason) {
    case 'room_required':
      return '没听出是哪个房间。请说清房间名（如「客厅」），或在参数里带上 room。';
    case 'no_rule_match':
      return '这句话没对上可执行的设备动作。可以说「客厅有点热」「把客厅灯关了」「我出门了」；也可先在「设备」页确认品类与授权。';
    case 'invalid_params':
      return '请把要说的话放在 text 里（最多 500 字）。';
    default:
      return comfortFailureMessage(reason, skipped);
  }
}

/** 模型兜底挂点（真实现由 `intent-model-plan.runAskModelPlan` 装配；rr 可喂假规划器）。 */
export type AskModelPlanner = (input: {
  room: string;
  text: string;
  devices: AnsDevice[];
}) => Promise<{ ok: true; steps: IntentStep[] } | { ok: false; reason: string }>;

/**
 * `home.ask` 的解析链：规则优先 → 规则不成且有可用设备 ⇒ 模型 → 再校验（设备在册 + K-6）。
 * 与 `resolveComfortIntent` 同一套纪律：模型步骤按 `call_name` 映射回当前台账，任一不在册即略过并记因。
 */
export async function resolveAskIntent(
  input: { intent: string; params: Record<string, unknown> },
  deps: ComfortResolveDeps,
): Promise<IntentResolveOutcome> {
  if (input.intent !== HOME_ASK_INTENT) return { ok: false, reason: 'unknown_intent' };
  const text = typeof input.params.text === 'string' ? input.params.text : '';
  if (!text.trim()) return { ok: false, reason: 'invalid_params', message: askFailureMessage('invalid_params') };

  const devices = deps.listDevices();
  let room = typeof input.params.room === 'string' ? input.params.room.trim() : '';
  if (!room) room = inferRoomFromText(devices, text);
  if (!room) return { ok: false, reason: 'room_required', message: askFailureMessage('room_required') };

  const rule = planHomeAsk(devices, room, text);
  if (rule.ok) return { ...rule, source: 'rule' };

  const failed: IntentResolveOutcome = {
    ...rule,
    source: 'rule',
    message: askFailureMessage(rule.reason, rule.skipped ?? []),
  };
  if (!deps.askModelPlan) return failed;

  const usable = devicesInRoom(devices, room)
    .filter((d) => deviceKindClassOf(d) !== 'unknown' && deviceControlVerdict(d).ok);
  if (usable.length === 0) return failed;

  let modeled: { ok: true; steps: IntentStep[] } | { ok: false; reason: string };
  try {
    modeled = await deps.askModelPlan({ room, text, devices });
  } catch {
    return failed;
  }
  if (!modeled.ok || modeled.steps.length === 0) return failed;

  const byName = new Map(usable.map((d) => [deviceCallName(d), d]));
  const steps: IntentStep[] = [];
  const skipped = [...(rule.skipped ?? [])];
  for (const step of modeled.steps) {
    const dev = byName.get(step.call_name);
    if (!dev) {
      skipped.push({ call_name: step.call_name, reason: '模型给出的设备不在可执行清单里，已略过。' });
      continue;
    }
    const verdict = deviceControlVerdict(dev);
    if (!verdict.ok) {
      skipped.push({ call_name: step.call_name, reason: verdict.how });
      continue;
    }
    steps.push(step);
  }
  if (steps.length === 0) return { ...failed, skipped };
  return { ok: true, steps, skipped, source: 'model' };
}

/** 门外解析器的注入面：台账读取由装配层给（本模块不触库）。 */
export function createHomeIntentResolver(getDevices: () => AnsDevice[]) {
  return (input: { intent: string; params: Record<string, unknown> }): IntentResolveOutcome => {
    // zx_20261104_3 M4：离家与舒适共用这同一个**纯规则**解析器（离家永不走模型）。
    if (input.intent === HOME_AWAY_INTENT) {
      const room = typeof input.params.room === 'string' ? input.params.room : '';
      return planHomeAway(getDevices(), room);
    }
    // zx_20261129_4 甲：自由文本只走规则（需要模型兜底请用异步的 `resolveHomeIntent`）。
    if (input.intent === HOME_ASK_INTENT) {
      const devices = getDevices();
      const text = typeof input.params.text === 'string' ? input.params.text : '';
      let room = typeof input.params.room === 'string' ? input.params.room.trim() : '';
      if (!room) room = inferRoomFromText(devices, text);
      if (!room) return { ok: false, reason: 'room_required' };
      return planHomeAsk(devices, room, text);
    }
    if (input.intent !== HOME_COMFORT_INTENT) return { ok: false, reason: 'unknown_intent' };
    const room = typeof input.params.room === 'string' ? input.params.room : '';
    const feeling = typeof input.params.feeling === 'string' ? input.params.feeling : '';
    if (!room.trim()) return { ok: false, reason: 'invalid_params' };
    if (!(COMFORT_FEELINGS as readonly string[]).includes(feeling)) return { ok: false, reason: 'invalid_params' };
    return planHomeComfort(getDevices(), room, feeling as ComfortFeeling);
  };
}

/**
 * 模型兜底挂点（真实现由 `intent-model-plan.runComfortModelPlan` 装配；rr 可喂假规划器）。
 * 返回的步骤仍会被 `resolveComfortIntent` **再校验一遍**（设备在册 + K-6 通过），
 * 故模型无法绕过安全闸；本类型只约束形状，不在此处实现任何模型调用。
 */
export type ComfortModelPlanner = (input: {
  room: string;
  feeling: ComfortFeeling;
  devices: AnsDevice[];
}) => Promise<{ ok: true; steps: IntentStep[] } | { ok: false; reason: string }>;

export interface ComfortResolveDeps {
  listDevices(): AnsDevice[];
  /** 未给 ⇒ 只走规则（开关关掉 / ANS 不可用 / rr 未装配时即此形态）。 */
  modelPlan?: ComfortModelPlanner;
  /** `home.ask` 的模型兜底挂点；未给 ⇒ 只走规则（同 `modelPlan` 的开关口径）。 */
  askModelPlan?: AskModelPlanner;
}

/**
 * **门外与门内共用的一条解析链**（zx_20261029_2 M2）：规则 → 失败且房里有可执行设备 → 模型 → 再校验。
 *
 * 口径：
 *   · 规则成功 ⇒ `source:'rule'`，不调模型（零额外延迟）；
 *   · 规则失败但**没有**「品类已识别且过了 K-6」的设备 ⇒ 不调模型（调了也无从落步，且别把安全拒当模型机会）；
 *   · 模型失败/超时/整份校验不过 ⇒ **原样回规则的失败原因**（不假装执行、不落半份计划）；
 *   · 模型步骤逐一按 `call_name` 映射回**当前台账**里同房间且 K-6 通过的设备，任一不在册即略过并记原因。
 */
export async function resolveComfortIntent(
  input: { intent: string; params: Record<string, unknown> },
  deps: ComfortResolveDeps,
): Promise<IntentResolveOutcome> {
  if (input.intent !== HOME_COMFORT_INTENT) return { ok: false, reason: 'unknown_intent' };
  const room = typeof input.params.room === 'string' ? input.params.room : '';
  const feeling = typeof input.params.feeling === 'string' ? input.params.feeling : '';
  if (!room.trim()) return { ok: false, reason: 'invalid_params' };
  if (!(COMFORT_FEELINGS as readonly string[]).includes(feeling)) return { ok: false, reason: 'invalid_params' };

  const devices = deps.listDevices();
  const rule = planHomeComfort(devices, room, feeling as ComfortFeeling);
  if (rule.ok) return { ...rule, source: 'rule' };

  const failed: IntentResolveOutcome = {
    ...rule,
    source: 'rule',
    message: comfortFailureMessage(rule.reason, rule.skipped ?? []),
  };
  if (!deps.modelPlan) return failed;

  const usable = devicesInRoom(devices, room)
    .filter((d) => deviceKindClassOf(d) !== 'unknown' && deviceControlVerdict(d).ok);
  if (usable.length === 0) return failed;

  let modeled: Awaited<ReturnType<ComfortModelPlanner>>;
  try {
    modeled = await deps.modelPlan({ room, feeling: feeling as ComfortFeeling, devices });
  } catch {
    return failed;
  }
  if (!modeled.ok || modeled.steps.length === 0) return failed;

  const byName = new Map(usable.map((d) => [deviceCallName(d), d]));
  const steps: IntentStep[] = [];
  const skipped = [...(rule.skipped ?? [])];
  for (const step of modeled.steps) {
    const dev = byName.get(step.call_name);
    if (!dev) {
      skipped.push({ call_name: step.call_name, reason: '模型给出的设备不在可执行清单里，已略过。' });
      continue;
    }
    const verdict = deviceControlVerdict(dev);
    if (!verdict.ok) {
      skipped.push({ call_name: step.call_name, reason: verdict.how });
      continue;
    }
    steps.push(step);
  }
  if (steps.length === 0) return { ...failed, skipped };
  return { ok: true, steps, skipped, source: 'model' };
}

/** `resolveHomeIntent` 的依赖面与舒适解析完全相同（离家只是不用 `modelPlan`）。 */
export type HomeIntentResolveDeps = ComfortResolveDeps;

/**
 * **全部已开放意图的总解析链**（zx_20261104_3 M4）——门外 `/intent/resolve`、面板预览、任务工具三处共用。
 *
 * 口径：
 *   · `home.comfort` ⇒ `resolveComfortIntent`（规则 → 模型兜底 → 再校验）；
 *   · `home.away` ⇒ **只走规则**（`planHomeAway`）——离家是安全动作，**绝不**交给模型自由发挥；
 *     `modelPlan` 即使已注入也不会被调用；
 *   · 其他意图 ⇒ 如实 `unknown_intent`（附允许的意图名，可行动）。
 */
export async function resolveHomeIntent(
  input: { intent: string; params: Record<string, unknown> },
  deps: HomeIntentResolveDeps,
): Promise<IntentResolveOutcome> {
  if (input.intent === HOME_COMFORT_INTENT) return resolveComfortIntent(input, deps);
  // zx_20261129_4 甲：自由文本——规则优先，规则不成再请模型补一手（仍按台账 + K-6 复核）。
  if (input.intent === HOME_ASK_INTENT) return resolveAskIntent(input, deps);
  if (input.intent !== HOME_AWAY_INTENT) {
    return { ok: false, reason: 'unknown_intent', message: comfortFailureMessage('unknown_intent') };
  }
  const room = typeof input.params.room === 'string' ? input.params.room : '';
  const rule = planHomeAway(deps.listDevices(), room);
  if (rule.ok) return { ...rule, source: 'rule' };
  return { ...rule, source: 'rule', message: awayFailureMessage(rule.reason) };
}
