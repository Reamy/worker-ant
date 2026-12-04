/**
 * zx_20261201_1 S6 生产接线（F11 在场路由 / O3 投递分层）——**任务完成回执的一次投递**。
 *
 * §18.9 第 3 项的收口：`presence-router` 此前只有纯判据，没有生产消费方。本模块把
 *   「该投给谁」判据 + 「念一句」口播串成**一跳**：
 *   · 有可用的端（已批准/在线/有 voice 通道）⇒ 判据给端，但本机**没有向端推送口** ⇒ 如实标
 *     `end_delivery_pending`（不谎称已送达；端靠自己的轮询取）；
 *   · 没有可用端（或端超时）⇒ **回落桌面**，用系统 TTS 念 `receiptLine` 的一句话。
 *
 * 两条纪律：
 *   ① **不谎称**：`spoken` 只由"真的出声"决定；端目标永远 `spoken:false` + `end_delivery_pending`。
 *   ② **不动落账**：本模块不写 `wa_notifications`（承 O3「只改投递」）；通知账仍归 `notification-core`。
 *
 * 零 electron：判据与口播都是既有纯模块，本文件只做**组合**；rr 直跑真实现。
 */

import { feedbackStateOf, hapticForState, type HapticPattern } from '@worker-ant/shared-types';
import { routePresence, type EndPresence, type RouteDecision } from './presence-router.js';
import { shapeFor } from './deliverable-shape.js';
import { receiptLine, speak, type SpeechSynth } from './tts-out.js';

export interface ReceiptDeliveryDeps {
  /** 端在线集合（装配层从 `wa_external_terminals` 取；本模块不查库）。 */
  ends: readonly EndPresence[];
  desktopAvailable?: boolean;
  /** 投递时刻（毫秒；注入，rr 不依赖墙钟）。 */
  nowMs: number;
  /** 任务 id（端回执归属用；缺省 ⇒ 端回执只用空串，不编）。 */
  taskId?: string;
  title: string;
  status: string;
  summary?: string;
  /** 合成器（生产＝`createSystemSynth()`；缺省 ⇒ 桌面回落也只会 `tts_unavailable`）。 */
  synth?: SpeechSynth;
  /**
   * zx_20261201_3 C4-b：端目标的回执**入队**（生产＝`appendEndReceipt`）。
   * 未注入 ⇒ 只返回 `end_delivery_pending`（与上一轮逐字一致，不假装已入队）。
   */
  appendReceipt?(r: { terminalId: string; taskId: string; state: 'done' | 'waiting' | 'failed'; text: string; haptic: HapticPattern }): void;
  /** zx_20261201_3 C4-b：桌面目标是否真口播（缺省 **false**——不改变既有“任务完成不自动念”）。 */
  speakDesktop?: boolean;
}

export interface ReceiptDelivery {
  /** 判据输出（可枚举、唯一；便于面板/审计解释"刚才为什么没在耳机里响"）。 */
  decisions: RouteDecision[];
  target: 'terminal' | 'desktop' | 'none';
  /** 是否**真的**出声（只有桌面目标才可能为 true）。 */
  spoken: boolean;
  /** 实际投递的文本（已按口播上限截断）。 */
  text: string;
  /** 人话原因。 */
  reason: string;
}

/**
 * 投递一次任务完成回执。**永远不抛**（回执失败不该把一个已完成的任务再判坏）。
 */
export async function deliverReceipt(deps: ReceiptDeliveryDeps): Promise<ReceiptDelivery> {
  const decisions = routePresence({
    ends: deps.ends,
    need: 'voice',
    nowMs: deps.nowMs,
    desktopAvailable: deps.desktopAvailable !== false,
  });
  const line = receiptLine({ taskTitle: deps.title, status: deps.status, summary: deps.summary });
  const top = decisions[0];
  if (!top) return { decisions, target: 'none', spoken: false, text: line, reason: 'no_target' };
  if (top.target.to === 'desktop') {
    // 缺省**不**自动口播（不改变既有行为）；显式开 `speakDesktop` 才真出声。
    if (deps.speakDesktop !== true) {
      return { decisions, target: 'desktop', spoken: false, text: line, reason: 'desktop_speak_disabled' };
    }
    const out = await speak(shapeFor('ear', line), deps.synth);
    const spoken = out.ok && out.spoken;
    return {
      decisions,
      target: 'desktop',
      spoken,
      text: out.text,
      reason: spoken ? top.reason : 'tts_unavailable',
    };
  }
  // 端目标：本机没有向端推送的口 ⇒ 给**每个可投的端**各写一条可拉取回执（手机/耳机各拉各的），
  //   再如实说“待端拉取”，绝不 `spoken:true`。
  const state = feedbackStateOf(deps.status);
  const haptic = hapticForState(state);
  const earText = shapeFor('ear', line);
  for (const d of decisions) {
    if (d.target.to !== 'terminal') continue;
    try {
      deps.appendReceipt?.({ terminalId: d.target.terminalId, taskId: deps.taskId ?? '', state, text: earText, haptic });
    } catch { /* 入队失败不影响其它端/调用方（端可下次再拉） */ }
  }
  return { decisions, target: 'terminal', spoken: false, text: line, reason: 'end_delivery_pending' };
}

/**
 * 把 `wa_external_terminals` 的行映射成端在线集合的**最小字段**（装配层用；纯函数可 rr 直跑）。
 *
 * 线上库若还没跑 S1 的 `kind/channels` 迁移，`channels` 退 `['voice']`（口播回执用），
 *   不因缺列把端一律判为"没有通道"。
 */
export function endsFromTerminalRows(
  rows: ReadonlyArray<{ id?: unknown; last_seen_at?: unknown; channels_json?: unknown }>,
  nowMs: number,
  opts: { channels?: readonly string[]; approved?: boolean } = {},
): EndPresence[] {
  const channels = opts.channels ?? ['voice'];
  return rows
    .filter((r) => typeof r.id === 'string' && r.id.trim() !== '')
    .map((r) => {
      let ch: string[] = [...channels];
      if (typeof r.channels_json === 'string' && r.channels_json.trim()) {
        try {
          const parsed = JSON.parse(r.channels_json);
          if (Array.isArray(parsed) && parsed.length > 0) ch = parsed.filter((c): c is string => typeof c === 'string');
        } catch { /* 坏 JSON 用缺省通道 */ }
      }
      const seen = r.last_seen_at ? Date.parse(String(r.last_seen_at).replace(' ', 'T') + (String(r.last_seen_at).includes('T') ? '' : 'Z')) : NaN;
      return {
        terminalId: String(r.id),
        channels: ch,
        approved: opts.approved !== false,
        lastSeenAt: Number.isFinite(seen) ? seen : nowMs - 10 * 60_000,
      };
    });
}
