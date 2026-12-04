/**
 * zx_20261201_1 S1（F1 形制词表 / O5 默认收窄 / O1 在场）：
 * 桌面侧的**形制桥**——把 `shared-types` 的形制/通道词表接到能力白名单上。
 *
 * 为什么需要这一层（而不是直接在 `external-terminals.ts` 里查表）：
 *   ① 词表的**取值域**在 `shared-types`（两侧同引），**能力白名单**的真源在 `core/external-calls.ts`；
 *      两层各自是唯一真源，桥接必须在一处写死"用白名单过滤形制默认值"这件事，
 *      否则每加一档能力都要在两三个文件里各改一遍（"第二落点"老病）。
 *   ② 端**自报 `kind` 只影响默认值与文案**，不得单独作为放行依据（方案 §8.1 F1 风险）——
 *      本模块导出的都是"默认值/展示值"，**没有一个函数能放行**。
 *   ③ 零 electron / 零 DB：只有纯函数 ⇒ rr 可直引跑真实现（承 `external-grant.ts` 范式）。
 */
import {
  END_CHANNEL_LABEL,
  END_CHANNELS,
  TERMINAL_KIND_CHANNELS,
  TERMINAL_KIND_DEFAULT_CAPABILITIES,
  TERMINAL_KIND_LABEL,
  TERMINAL_KIND_OTHER,
  TERMINAL_KINDS,
  defaultCapabilitiesForKind,
  isEndChannel,
  isTerminalKind,
  kindDefaultsTaskRequest,
  normalizeEndChannels,
  normalizeTerminalKind,
  type EndChannel,
  type TerminalKind,
} from '@worker-ant/shared-types';
import {
  DEFAULT_TERMINAL_CAPABILITIES,
  isExternalCapability,
  type ExternalCapability,
} from './external-calls.js';

export {
  END_CHANNELS,
  END_CHANNEL_LABEL,
  TERMINAL_KIND_CHANNELS,
  TERMINAL_KINDS,
  TERMINAL_KIND_LABEL,
  TERMINAL_KIND_OTHER,
  defaultCapabilitiesForKind,
  isEndChannel,
  isTerminalKind,
  kindDefaultsTaskRequest,
  normalizeEndChannels,
  normalizeTerminalKind,
  type EndChannel,
  type TerminalKind,
};

/**
 * 某形制的**默认授予能力**（已用白名单过滤）。
 *
 * ⚠ 过滤而非照抄：`shared-types` 不知道桌面白名单长什么样（也不该知道）。若那边写了白名单外的词
 *   （例如将来改名），这里**丢弃**并回落今天的全局缺省——宁可"多给一次显式勾选"，也不把
 *   一个白名单外的词写进 `capabilities_json`（那会让 `/invoke` 的"双重许可"出现一个永不放行的项）。
 */
export function defaultCapsForKind(kind: TerminalKind | null | undefined): ExternalCapability[] {
  const filtered = defaultCapabilitiesForKind(kind).filter(isExternalCapability);
  return filtered.length > 0 ? filtered : [...DEFAULT_TERMINAL_CAPABILITIES];
}

/** 形制的默认通道（端未自报时回落这份；`other` ⇒ 空表，不替它编）。 */
export function channelsForKind(kind: TerminalKind | null | undefined): EndChannel[] {
  return normalizeEndChannels([], normalizeTerminalKind(kind));
}

/**
 * 本机**能接纳**的形制（门牌 `end_kinds` 的自述）。
 *
 * 本轮七个形制都收（协议一套、端自报形制）——门牌只自述"类目"，不列任何实例
 * （承门牌"类目公开、清单遮蔽"的既有纪律）。
 */
export function offeredEndKinds(): TerminalKind[] {
  return [...TERMINAL_KINDS];
}

/**
 * 形制的**人话摘要**（面板/通知一行说清"它是什么、有什么通道"）。
 * 例：`手机（有屏 / 能说能听 / 看得见）`；`other` ⇒ `其它端`（不编通道）。
 */
export function describeEndKind(kind: TerminalKind | null | undefined, channels?: readonly EndChannel[]): string {
  const k = normalizeTerminalKind(kind);
  const label = TERMINAL_KIND_LABEL[k];
  const ch = channels && channels.length > 0 ? channels : TERMINAL_KIND_CHANNELS[k];
  if (!ch || ch.length === 0) return label;
  return `${label}（${ch.map((c) => END_CHANNEL_LABEL[c]).join(' / ')}）`;
}

/** 形制默认能力的人话（配对通知里说清"它**默认**会拿到什么"；真正的放行仍看用户勾选）。 */
export const TERMINAL_KIND_DEFAULT_CAPABILITY_NOTE = TERMINAL_KIND_DEFAULT_CAPABILITIES;

/** 面板用的形制词表条目（渲染层**不手抄**——随 `external:list` 载荷由 main 送来）。 */
export interface TerminalKindOption {
  id: TerminalKind;
  label: string;
  /** 该形制的典型通道（面板展示 + 批量签发时的缺省）。 */
  channels: EndChannel[];
  /** 该形制批准时的**默认能力**（勾选框初值；用户可改）。 */
  defaultCapabilities: ExternalCapability[];
}

/**
 * 面板想要的形制词表（一处派生：label / 通道 / 默认能力都从上面的表来，不在 IPC 层再拼一份）。
 * 顺序＝`TERMINAL_KINDS` 序（`other` 排在最后，不与真实形制混在中间）。
 */
export function describedKinds(): TerminalKindOption[] {
  return TERMINAL_KINDS.map((id) => ({
    id,
    label: TERMINAL_KIND_LABEL[id],
    channels: channelsForKind(id),
    defaultCapabilities: defaultCapsForKind(id),
  }));
}
