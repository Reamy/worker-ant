/**
 * zx_20261201_1 S6（F10 在场路由 / F11 会话接力 / O3 投递分层）——**"该去哪"的唯一判据**。
 *
 * 病根（方案 §4 G5/G6）：四个端各发各的通知，谁该被叫醒没有一处说了算；同一个 `thread_id`
 *   走到第三个端时，第四个人（用户）已经不知道"这说的是不是同一件事"。
 *
 * 本模块只做两件事，都在一处：
 *   ① `routePresence()`——给定「端在线集合 + 需要的通道 + 最近交互」，把投递目标**排成一列**；
 *      端动作超时 ⇒ **回落桌面**并把"端未应答"记下来（判据 4：不许静默丢弃）。
 *   ② `replayThread()`——把一条 thread 的事件压成**有界回放**：条数 ≤3、总长 ≤上限、
 *      **不含附件原文**（判据 2：回放只含结论）。
 *
 * 两条"反证"纪律（判据 3/5）：
 *   · 判据 3：**唯一的判据**——不在别处再写一份"该投给谁"（本仓老病：两处各判一次，日后只改一处）。
 *   · 判据 5：**端不是节点**——本模块的输出里只有 `terminalId` / `desktop`，**没有** `nodeId`；
 *     端不进 ANS 台账这件事在这里是**结构性事实**（没有那个字段）。
 *
 * 零 electron / 零网络 / 零 DB：全部纯函数，rr 直跑。
 */

import { END_CHANNELS, isEndChannel, normalizeTerminalKind, type EndChannel, type TerminalKind } from '@worker-ant/shared-types';
import {
  END_FEEDBACK_STATES,
  feedbackStateOf,
  hapticForState,
  type EndFeedbackState,
} from '@worker-ant/shared-types';

/** 端"还算在线"的窗口（秒）。超过即视为离线——路由不该投给一个刚掉线的端。 */
export const PRESENCE_ONLINE_SEC = 90;

/** 端动作的**短 TTL**（毫秒）：超时即回落桌面（判据 4）。 */
export const END_ACTION_TIMEOUT_MS = 8_000;

/** 一个端此刻的事实（装配层从库+心跳取；本模块不自己查）。 */
export interface EndPresence {
  terminalId: string;
  kind?: TerminalKind | string | null;
  channels?: readonly string[];
  /** 最近一次被本机用到（毫秒时间戳）；`null` = 从没交互过。 */
  lastInteractedAt?: number | null;
  /** 最近一次心跳/交互（毫秒时间戳）；判"在线"用它。 */
  lastSeenAt?: number | null;
  /** 该端是否被用户批准且未吊销（未批准的端不该被派活）。 */
  approved?: boolean;
}

/** 投递目标：端，或**回落桌面**。 */
export type RouteTarget =
  | { to: 'terminal'; terminalId: string; channel: EndChannel }
  | { to: 'desktop'; channel: 'desktop' };

export interface RouteDecision {
  target: RouteTarget;
  /** 为什么是它（人话；写进审计与面板，便于解释"为什么刚才没在耳机里响"）。 */
  reason: string;
  /** 排序位次（0 = 首选；**唯一且可枚举**）。 */
  rank: number;
}

export interface RouteInput {
  ends: readonly EndPresence[];
  /** 这次需要什么通道（口播 `voice` / 上屏 `display` / 震动 `haptic` / 看图 `sight`）。 */
  need: EndChannel;
  /** 交付时刻（毫秒；注入，rr 不依赖墙钟）。 */
  nowMs: number;
  /** 桌面是否可用（在跑、且门/引擎活着）。被叫的端没应答时落到它。 */
  desktopAvailable?: boolean;
  /** 端动作超时了？——true ⇒ 本轮**只**回落桌面，并如实记"端未应答"。 */
  endTimedOut?: boolean;
  /** 刚刚超时的那台端（用于写清"谁没应答"）。 */
  timedOutEnd?: string | null;
}

/**
 * 排一次投递顺序（**唯一判据**）。
 *
 * 规则（确定性、可枚举）：
 *   1. 端须：已批准 ∧ 在线（`nowMs - lastSeenAt ≤ PRESENCE_ONLINE_SEC`）∧ 有该通道；
 *   2. 排序：**最近交互优先**（人对刚用过的端有预期），同分按 `terminalId` 字典序
 *      （**必须有确定性 tiebreaker**，否则同一输入两次跑出两种顺序，机检不了）；
 *   3. `endTimedOut` ⇒ 端一律不进（它们刚证明了自己不可达），只给桌面；
 *   4. 永远以桌面兜底（桌面可用时）；桌面不可用且没有端 ⇒ 空列（调用方据此如实回"无处可投"）。
 *
 * ⚠ 输出里**没有** `nodeId`：端不是节点（判据 5）。
 */
export function routePresence(input: RouteInput): RouteDecision[] {
  const now = Number(input.nowMs);
  const need = input.need;
  if (!isEndChannel(need)) return desktopOnly(input, '需要未知通道，只能回桌面');
  if (input.endTimedOut) {
    const who = input.timedOutEnd ? `端 ${input.timedOutEnd} 未应答` : '端未应答';
    return desktopOnly(input, `${who}，回落桌面`);
  }
  const windowMs = PRESENCE_ONLINE_SEC * 1000;
  const eligible = (input.ends ?? [])
    .filter((e) => e && typeof e.terminalId === 'string' && e.terminalId.length > 0)
    .filter((e) => e.approved !== false)
    .filter((e) => {
      const seen = Number(e.lastSeenAt);
      return Number.isFinite(seen) && now - seen <= windowMs;
    })
    .filter((e) => {
      const ch = Array.isArray(e.channels) ? e.channels.filter(isEndChannel) : [];
      return ch.includes(need);
    })
    .sort((a, b) => {
      const la = Number.isFinite(Number(a.lastInteractedAt)) ? Number(a.lastInteractedAt) : -1;
      const lb = Number.isFinite(Number(b.lastInteractedAt)) ? Number(b.lastInteractedAt) : -1;
      if (lb !== la) return lb - la; // 最近用过的排前面
      return a.terminalId < b.terminalId ? -1 : a.terminalId > b.terminalId ? 1 : 0;
    });

  const out: RouteDecision[] = eligible.map((e, i) => ({
    target: { to: 'terminal', terminalId: e.terminalId, channel: need },
    reason: i === 0
      ? `最近的${need}端在线（${normalizeTerminalKind(e.kind)}）`
      : `备选${need}端在线（${normalizeTerminalKind(e.kind)}）`,
    rank: i,
  }));
  if (input.desktopAvailable !== false) {
    out.push({
      target: { to: 'desktop', channel: 'desktop' },
      reason: out.length === 0 ? '没有可用的端，投桌面' : '端都试过再落桌面（账本在桌面）',
      rank: out.length,
    });
  }
  return out;
}

function desktopOnly(input: RouteInput, reason: string): RouteDecision[] {
  if (input.desktopAvailable === false) return [];
  return [{ target: { to: 'desktop', channel: 'desktop' }, reason, rank: 0 }];
}

/** 一条 thread 上的事件（装配层从事件溯源/任务库映射过来）。 */
export interface ThreadEvent {
  threadId: string;
  /** 这条事件发生在哪个端（`desktop` = 桌面）。 */
  endId: string;
  at: string | number;
  /** 结论（**人话一句**）。 */
  summary: string;
  /** 附件**元信息**（不是原文）：只留名字与字节数，回放时最多说"1 个附件"。 */
  attachments?: ReadonlyArray<{ name: string; bytes: number }>;
}

/** 回放上限（判据 2 的三个界）。 */
export const THREAD_REPLAY_MAX_ITEMS = 3;
export const THREAD_REPLAY_MAX_CHARS = 600;

export interface ThreadReplayItem {
  endId: string;
  at: string;
  summary: string;
  /** 附件只说个数，**不带原文/路径**。 */
  attachmentCount: number;
}

/**
 * 有界回放：**只含结论**。
 *
 * 三条界同时生效：① 最多 `THREAD_REPLAY_MAX_ITEMS` 条（取**最近的**，因为"刚说过什么"才是接话所需）；
 *   ② 总字符 ≤ `THREAD_REPLAY_MAX_CHARS`（超了就从**最早**那条开始丢，直到不超）；
 *   ③ 附件只留个数——原文/路径一律不进回放（判据 2 的"不含附件原文"）。
 */
export function replayThread(
  events: readonly ThreadEvent[],
  threadId: string,
  opts: { maxItems?: number; maxChars?: number } = {},
): ThreadReplayItem[] {
  const maxItems = Math.max(0, Math.floor(opts.maxItems ?? THREAD_REPLAY_MAX_ITEMS));
  const maxChars = Math.max(0, Math.floor(opts.maxChars ?? THREAD_REPLAY_MAX_CHARS));
  const mine = (events ?? [])
    .filter((e) => e && e.threadId === threadId)
    .map((e) => ({
      endId: e.endId,
      at: String(e.at),
      summary: String(e.summary ?? '').replace(/\s+/g, ' ').trim(),
      attachmentCount: Array.isArray(e.attachments) ? e.attachments.length : 0,
    }))
    // 时间序（字符串时间戳按字典序即 ISO 序；数字统一成字符串后仍可比 —— 由装配层保证同形）
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  let picked = mine.slice(-maxItems || undefined);
  if (!maxItems) picked = [];
  const size = (list: ThreadReplayItem[]): number => list.reduce((n, i) => n + i.summary.length + i.endId.length + i.at.length, 0);
  while (picked.length > 1 && size(picked) > maxChars) picked = picked.slice(1);
  if (picked.length === 1 && size(picked) > maxChars) {
    // 单条就超：截断到上限（不整条丢——"说过什么"仍要留个开头）。
    const one = picked[0]!;
    picked = [{ ...one, summary: one.summary.slice(0, Math.max(0, maxChars - one.endId.length - one.at.length)) }];
  }
  return picked;
}

/**
 * 一个 thread 是否"跨了 ≥3 端"（判据 1 的人话判据：从眼镜走到耳机再走到手机）。
 * 只数**不同端**；桌面**算一端**（`desktop` 是"我"本人所在处）。
 */
export function threadSpansEnds(events: readonly ThreadEvent[], threadId: string, min = 3): { ends: string[]; ok: boolean } {
  const ends: string[] = [];
  for (const e of events ?? []) {
    if (!e || e.threadId !== threadId) continue;
    if (!ends.includes(e.endId)) ends.push(e.endId);
  }
  return { ends, ok: ends.length >= Math.max(1, Math.floor(min)) };
}

/** 三态反馈的**唯一出口**（震动编码只在 `shared-types` 那张表里；这里只做转发，不另算）。 */
export function feedbackFor(status: unknown, state: EndFeedbackState | null = null): {
  state: EndFeedbackState;
  haptic: { buzzes: number; ms: number; gapMs: number };
} {
  // 状态归一与编码都在 `shared-types`（`feedbackStateOf` / `hapticForState`）——
  //   本函数**不重写**任何一张映射表，只把两件事串起来（重写一份就是"两处各判"的老病）。
  const s: EndFeedbackState = state && (END_FEEDBACK_STATES as readonly string[]).includes(state)
    ? state
    : feedbackStateOf(status);
  return { state: s, haptic: hapticForState(s) };
}

/** 通道全集（面板/文档自述用；派生自词表，不手抄）。 */
export function allEndChannels(): EndChannel[] {
  return [...END_CHANNELS];
}
