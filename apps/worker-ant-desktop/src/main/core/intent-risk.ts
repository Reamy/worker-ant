/**
 * zx_20261129_4 甲「意」：意图计划的**风险分级**——一处判据，供建计划与执行两处共用。
 *
 * 病根（本轮基线）：高风险/多设备联动只有预置 grant 的 allow/deny（`linkageRefusal`），
 *   没有"此刻问一声"的余地；用户要么全允许、要么全禁止。
 *
 * 口径（道德经·知止不殆 / 维特根斯坦·意义即用法）：
 *   · 只按**计划本身**判（设备台数 / 房间数 / 高危品类 / 步数），不看用户身份、不看情绪；
 *   · 判据只有这一份；`external-calls` 与面板/工具不得各写一套"算不算多设备"；
 *   · 认不出设备（计划里有台账查不到的 `call_name`）按**高风险**处理（保守，不猜）。
 *
 * ⚠ 只引零依赖模块（`device-name` / `device-kind`）与 `device-registry` 的两个纯函数；
 *   不触库、不触网、不读时钟——rr 可直跑真实现。
 */
import type { AnsDevice } from './device-registry.js';
import { isHighRiskKind, normalizeRoomName } from './device-registry.js';
import { deviceCallName } from './device-name.js';
import { deviceKindClassOf } from './device-kind.js';
import type { IntentStep } from './intent-plans.js';

export type IntentRiskLevel = 'low' | 'high';

/** 触发"问一声"的阈值——**一处真源**（改阈值只改这里）。 */
export const INTENT_RISK_MAX_DEVICES = 1;
export const INTENT_RISK_MAX_STEPS = 3;

export interface IntentRisk {
  level: IntentRiskLevel;
  /** 机器可读的原因档位（面板/回执可直接上屏，也可据它做文案）。 */
  reasons: Array<'multi_device' | 'cross_room' | 'high_risk_device' | 'too_many_steps' | 'unresolved_device'>;
}

/**
 * 判定一条计划的执行风险。
 * `devices` 用**当前台账**（`name` 取 `deviceCallName`，与解析器同一把尺）。
 */
export function classifyIntentRisk(steps: IntentStep[], devices: AnsDevice[]): IntentRisk {
  const byName = new Map<string, AnsDevice>();
  for (const d of devices) byName.set(deviceCallName(d), d);

  const names = new Set<string>();
  const rooms = new Set<string>();
  let highRisk = false;
  let unresolved = 0;

  for (const step of steps) {
    const name = String(step.call_name ?? '').trim();
    if (!name) continue;
    names.add(name);
    const dev = byName.get(name);
    if (!dev) {
      unresolved += 1;
      continue;
    }
    const room = normalizeRoomName(dev.room);
    if (room) rooms.add(room.toLowerCase());
    if (isHighRiskKind(dev.kind) || deviceKindClassOf(dev) === 'lock' || deviceKindClassOf(dev) === 'camera') {
      highRisk = true;
    }
  }

  const reasons: IntentRisk['reasons'] = [];
  if (names.size > INTENT_RISK_MAX_DEVICES) reasons.push('multi_device');
  if (rooms.size > 1) reasons.push('cross_room');
  if (highRisk) reasons.push('high_risk_device');
  if (steps.length > INTENT_RISK_MAX_STEPS) reasons.push('too_many_steps');
  if (unresolved > 0) reasons.push('unresolved_device');

  return { level: reasons.length > 0 ? 'high' : 'low', reasons };
}

/** 人话说明（面板/回执/IM 推送共用；空风险返回空串）。 */
export function describeIntentRisk(risk: IntentRisk): string {
  const parts: string[] = [];
  for (const r of risk.reasons) {
    switch (r) {
      case 'multi_device':
        parts.push('涉及多台设备');
        break;
      case 'cross_room':
        parts.push('跨房间');
        break;
      case 'high_risk_device':
        parts.push('含门锁/安防类高危设备');
        break;
      case 'too_many_steps':
        parts.push('步骤超过 3 步');
        break;
      case 'unresolved_device':
        parts.push('计划里有台账查不到的设备');
        break;
    }
  }
  return parts.join('；');
}
