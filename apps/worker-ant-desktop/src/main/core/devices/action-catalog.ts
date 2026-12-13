/**
 * zx_20261208_1 S2「能力驱动」：**设备动作目录**（零依赖纯模块，renderer 与 main 同引一份）。
 *
 * 为什么要单独成文件（承 `device-transport.ts` 的同一理由）：
 *   面板的列表行按钮与抽屉里的动作下拉，过去各自写死/各自取 `capabilities` 原文——
 *   于是"列表行有两个写死的开/关、抽屉里却是另一套词"这类**两份真源**就长出来了。
 *   动作的**人话标签 / 图标 / 是否需参数 / 高频排序**只在这里定义一次；谁要显示动作，
 *   就调 `deviceActionOptions()`，不在渲染层另抄一份映射（抄一份就会漂一份）。
 *
 * 口径（P1 如实不猜 / P8 单一真源）：
 *   · 能力词一律**设备自述**（`wa_devices.capabilities_json`，见 `device-registry.ts`）；
 *     本模块只做"自述词 → 人话按钮"的**翻译**，不改写设备自己说的词——下发时用的仍是
 *     `option.action`（= 自述原文），因为适配层（mqtt/miio/cloud）认的就是那台设备自述的词。
 *   · **不裁决**能不能控：授权/高危（门锁/安防）/离线仍由 `deviceControlVerdict` 一处裁定
 *     （见 `core/tools/device.ts` 与 `ipc/devices.ipc.ts` 的同一编排）。本表与授权判定**无关**。
 *   · 表外词**不猜**成开/关：`known=false` 原样透出，由调用方如实标注「能力未识别」。
 */

/** 图标名（零依赖：本模块不 import lucide；renderer 负责把名字映射到具体图标组件）。 */
export type DeviceActionIcon =
  | 'power'
  | 'power-off'
  | 'toggle'
  | 'open'
  | 'close'
  | 'thermometer'
  | 'sun'
  | 'wind'
  | 'mode'
  | 'scene'
  | 'set'
  | 'unknown';

/** 目录里的一条动作（**唯一真源**：标签/图标/参数/排序都只在这里写一次）。 */
export interface DeviceActionSpec {
  /** 规范动作词（自述词的规范写法；下发仍用设备自述原文，见 `DeviceActionOption.action`） */
  action: string;
  /** 人话标签（按钮文案 / 下拉选项文案） */
  label: string;
  /** 图标名（renderer 映射） */
  icon: DeviceActionIcon;
  /** 是否需参数（true ⇒ 一键下发没有意义，界面应引导填参数） */
  needsArg: boolean;
  /** 参数名（`needsArg=true` 时有意义；与适配层 `args.<key>` 对齐） */
  argKey?: string;
  /** 高频排序：数字小者靠前（列表行取前若干，其余折叠进「更多」） */
  rank: number;
  /** 同义自述词（设备/适配层可能用的另一写法；命中后仍按**设备原文**下发） */
  aliases?: string[];
}

/**
 * 动作目录（11 条）。排序即"高频优先"：开/关打头（几乎每台可控设备都有），
 * 需参数的动作（调温/亮度/风速/模式）排其后——它们不适合做列表行的一键按钮。
 */
export const DEVICE_ACTION_CATALOG: readonly DeviceActionSpec[] = [
  { action: 'turn_on', label: '开', icon: 'power', needsArg: false, rank: 10, aliases: ['on'] },
  { action: 'turn_off', label: '关', icon: 'power-off', needsArg: false, rank: 11, aliases: ['off'] },
  { action: 'open', label: '打开', icon: 'open', needsArg: false, rank: 12 },
  { action: 'close', label: '关闭', icon: 'close', needsArg: false, rank: 13 },
  { action: 'toggle', label: '切换', icon: 'toggle', needsArg: false, rank: 14 },
  { action: 'set_temperature', label: '调温', icon: 'thermometer', needsArg: true, argKey: 'temperature', rank: 20 },
  { action: 'set_brightness', label: '调亮度', icon: 'sun', needsArg: true, argKey: 'brightness', rank: 21 },
  { action: 'set_speed', label: '风速', icon: 'wind', needsArg: true, argKey: 'speed', rank: 22 },
  { action: 'activate_scene', label: '执行场景', icon: 'scene', needsArg: false, rank: 23 },
  { action: 'set_mode', label: '设模式', icon: 'mode', needsArg: true, argKey: 'mode', rank: 24 },
  { action: 'set', label: '设值', icon: 'set', needsArg: true, argKey: 'value', rank: 25 },
];

/** 列表行默认露出的高频动作数（其余进「更多」）。 */
export const DEVICE_ROW_PRIMARY_ACTIONS = 3;

/** 一条派生动作用于 UI：`action` 是**设备自述原文**（下发用它，绝不改写设备认的词）。 */
export interface DeviceActionOption {
  /** 下发用词 = 设备自述原文（trim 后原样保留） */
  action: string;
  /** 人话标签（命中目录用目录标签；表外词 = 词本身） */
  label: string;
  icon: DeviceActionIcon;
  needsArg: boolean;
  argKey?: string;
  rank: number;
  /** 是否命中目录（false ⇒ 表外词，调用方应如实标「能力未识别」，不得回落成开/关） */
  known: boolean;
}

/** 规范词与小写别名 → 目录条目（只建一次；查表 O(1)）。 */
const SPEC_INDEX: Map<string, DeviceActionSpec> = (() => {
  const m = new Map<string, DeviceActionSpec>();
  for (const spec of DEVICE_ACTION_CATALOG) {
    m.set(spec.action.toLowerCase(), spec);
    for (const a of spec.aliases ?? []) m.set(a.toLowerCase(), spec);
  }
  return m;
})();

/** 查一条自述词对应的目录条目；表外词返回 `null`（**不猜**）。 */
export function actionSpecOf(word: string): DeviceActionSpec | null {
  return SPEC_INDEX.get(String(word ?? '').trim().toLowerCase()) ?? null;
}

/**
 * 把设备自述能力派生成 UI 动作选项（去重；命中目录者按 rank 靠前，表外词随后按字母序）。
 *
 * ⚠ 表外词**原样保留**为 `known=false` 的选项：不静默丢弃、也不回落成开/关——
 *   丢弃会让"设备说它能开合"变成"面板上什么都没有"，回落则是替设备编了它没说过的能力。
 */
export function deviceActionOptions(capabilities: readonly string[] | null | undefined): DeviceActionOption[] {
  const seen = new Set<string>();
  const out: DeviceActionOption[] = [];
  for (const raw of capabilities ?? []) {
    const word = String(raw ?? '').trim();
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const spec = actionSpecOf(word);
    out.push(spec
      ? { action: word, label: spec.label, icon: spec.icon, needsArg: spec.needsArg, argKey: spec.argKey, rank: spec.rank, known: true }
      : { action: word, label: word, icon: 'unknown', needsArg: false, rank: 100, known: false });
  }
  out.sort((a, b) => (a.rank - b.rank) || a.label.localeCompare(b.label));
  return out;
}

/**
 * 列表行要用的三段：`primary`（前 N 个高频）/ `more`（其余命中目录者）/ `unknown`（表外词）。
 * 调用方按此渲染：按钮 + 「更多」折叠 + 「能力未识别」提示。
 */
export function splitRowActions(
  capabilities: readonly string[] | null | undefined,
  primaryCount: number = DEVICE_ROW_PRIMARY_ACTIONS,
): { primary: DeviceActionOption[]; more: DeviceActionOption[]; unknown: DeviceActionOption[] } {
  const opts = deviceActionOptions(capabilities);
  const known = opts.filter(o => o.known);
  const unknown = opts.filter(o => !o.known);
  const n = Math.max(0, Math.floor(primaryCount));
  return { primary: known.slice(0, n), more: known.slice(n), unknown };
}
