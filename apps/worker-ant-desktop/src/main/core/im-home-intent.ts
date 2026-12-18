/**
 * zx_20261217_4 S4「意」: IM 家居意图入口的**薄胶水**——一句话「客厅有点热」认出「房间 + 感受」。
 *
 * 边界（维特根斯坦·意义即用法 / 道德经·名可名非常名）：
 *   · **不另写规则表、不另起识别词表**：房间只认 `home-intent.inferRoomFromText`（只用台账里
 *     已登记的房间名，归一后最长匹配）；感受只认 `home-intent.detectAskFeeling`（与
 *     `intent-protocol.COMFORT_FEELINGS` 同一套词）。
 *   · **两要素缺一 ⇒ `null`**：认不出房间或认不出感受就不抢这条路（交回既有 `decideImIntent`
 *     原路，不猜）。
 *   · **否定句不入本路**：沿用 `im-intent-rules.classifyImText(...).negated`（同一份 `NEGATION_RE`），
 *     「客厅不用开空调」不会被当成"要开空调"。
 *   · 纯查询由 `decideImIntent` 第 2 步（显式查询）先行认领——本模块不重复判定。
 *
 * 本模块只出「认出了什么」：不触库、不落计划、不执行（解析在执行链 `resolveHomeIntent` 一处）。
 * ⚠ 纯函数、零 IO、零时钟；受控回归可直引跑真实现。
 */
import type { AnsDevice } from './device-registry.js';
import { detectAskFeeling, inferRoomFromText } from './home-intent.js';
import { classifyImText } from './im-intent-rules.js';
import type { ComfortFeeling } from './intent-protocol.js';

/** 认出的家居意图两要素（缺一不返回）。 */
export interface MatchedHomeIntent {
  /** 台账里登记的房间名原样（`inferRoomFromText` 的产出）。 */
  room: string;
  feeling: ComfortFeeling;
}

/**
 * 一句话 → 家居意图两要素（`room` + `feeling`）；认不出返回 `null`。
 *
 * 判定次序（否定优先、两要素缺一不抢话）：
 *   1) 空文本 ⇒ null；
 *   2) 否定修饰（`classifyImText().negated`）⇒ null；
 *   3) 房间（台账房间名，认不出 ⇒ null）；
 *   4) 感受（既有词表，认不出 ⇒ null）。
 */
export function matchHomeIntent(text: string, devices: AnsDevice[]): MatchedHomeIntent | null {
  const t = String(text ?? '').trim();
  if (!t) return null;
  if (classifyImText(t).negated) return null;
  const room = inferRoomFromText(devices, t);
  if (!room) return null;
  const feeling = detectAskFeeling(t);
  if (!feeling) return null;
  return { room, feeling };
}
