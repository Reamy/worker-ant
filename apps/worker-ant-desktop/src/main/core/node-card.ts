/**
 * zx_20261004 M11（王阳明·知行合一 / 维特根斯坦·意义即用法 / 米勒 7±2）:
 * 工蚁**能力卡**（K-10 类目级）——"他者凭什么认得我能干什么"的**唯一一处派生**。
 *
 * 三件事各自一处：
 *   ① **类目词表**在 `shared-types/nodes.ts` 的 `NODE_CARD_CATEGORIES`（两侧同引，勿在此另抄）；
 *   ② **逐类目判据** `nodeCanDo`——"本机做不做得了这一类"只在此回答；
 *   ③ **组卡** `buildNodeCard`——卡的形状只在 `shared-types` 的 `NodeCard`，此处只**填值**。
 *
 * 派生原则（承 K-10 "仅列本机实际可做者"）：
 *   - `text` / `project_task` —— **内建恒在**：本机就是一台工蚁，对话与任务引擎随构建而来；
 *   - `code` / `research` —— **由工具面派生**（`availableToolNames` 非空）⇒ 面收窄则卡跟着收窄；
 *   - `media` —— **由工具面档位派生**（`ARCHETYPE_TOOL_CATEGORIES` 并集含 `media`）；
 *   - `device` —— **唯一运行期信号**：设备台账非空（`listDevices`）。空台账的机器**不**自称能控设备。
 *   ⚠ 一律**读表/读面**，不手抄工具名单——手抄的那份会随 `TOOL_METAS` 增删而漂（"预设"之弊）。
 *
 * ⚠ 本模块**不触网**：只读本地工具注册表与设备台账。上送由 `node-heartbeat.ts` 的注入 `send` 负责，
 *   故受控回归可直引 `deriveNodeCategories` 跑真实现（承 `node-identity.ts` / `memory-lifecycle.ts` 范式）。
 */
import {
  NODE_CARD_CATEGORIES,
  type NodeCard,
  type NodeCardCategory,
} from '@worker-ant/shared-types';
import { ARCHETYPE_TOOL_CATEGORIES, availableToolNames } from './task-archetype.js';
import { listDevices, type DeviceDb } from './device-registry.js';
import type { NodeIdentity } from './node-identity.js';
// zx_20261029_2 M3：能力摘要（意图 + 设备类目）取**能力词汇唯一来源**——与门牌/A2A 卡同一份映射。
import { peerCapabilitySummary } from './capability-vocabulary.js';
// zx_20261112_1 B5「衡」：跨机公示岗位——只列已启用者，且只带 id/名称/版本。
import { listPositions, type PositionDb } from './positions.js';

/** 节点卡最多公示的岗位条数（有界：卡随心跳走，不能无限长）。 */
export const NODE_CARD_POSITIONS_MAX = 50;

/** 本机已启用岗位 → 卡上的三字段（名称升序、最多 50 条）。 */
export function deriveCardPositions(db: PositionDb): Array<{ id: string; name: string; version: number }> {
  return listPositions(db)
    .filter((p) => p.enabled)
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, NODE_CARD_POSITIONS_MAX)
    .map((p) => ({ id: p.id, name: p.name, version: p.version }));
}

/**
 * zx_20261201_1 S1（O1）：「在场」类目的判据输入。
 *
 * 为什么不让 `node-card.ts` 自己去查库/问门：
 *   `node.cpp` 的既有纪律是"只读本地工具注册表与设备台账"（零网络、可直跑）。`presence` 要两个
 *   **运行期信号**——已批准的端数（库）与入站门是否开着（服务状态）——都由装配层（心跳）给，
 *   本模块只按这两个事实判"能不能自称在场"，不自己伸手去问（否则 rr 里就得真假起一个 server）。
 */
export interface PresenceProbe {
  /** 已批准（`status='approved'`）的端数。 */
  approvedEnds: number;
  /** 入站门是否正在监听（`isInboundRunning()`）。 */
  gateOpen: boolean;
}

/**
 * 本机**做不做得了**某一类目——逐类目的**唯一判据**。
 *
 * `switch` **刻意不写 `default`**：`NodeCardCategory` 由 `NODE_CARD_CATEGORIES` 派生，词表加一格
 * ⇒ 此处缺一个 `case` ⇒ 函数可能不返回值 ⇒ **编译期**报错（不是运行期静默漏一类目）。
 *
 * `presence`（zx_20261201_1 S1）：**有已批准的端 ∧ 门开着**才算"在场"；两样缺一都不自称——
 *   门关着时端根本进不来，有端没门是"过去有过"；门开着没端是"能收但没人来"。
 *   探测输入缺省（旧调用方只传两个参数）⇒ 一律 `false`（"不知道就不说成在场"）。
 */
export function nodeCanDo(category: NodeCardCategory, db: DeviceDb, presence?: PresenceProbe): boolean {
  switch (category) {
    case 'text':
    case 'project_task':
      return true;
    case 'code':
      return availableToolNames('code').length > 0;
    case 'research':
      return availableToolNames('research').length > 0;
    case 'media':
      return Object.values(ARCHETYPE_TOOL_CATEGORIES).some((cats) => cats.includes('media'));
    case 'device':
      return listDevices(db).length > 0;
    case 'presence':
      return !!presence && presence.gateOpen && presence.approvedEnds > 0;
  }
}

/**
 * 派生本机能力类目。序＝`NODE_CARD_CATEGORIES` 序（**不另排一套**——两处各排一种序，比的就不是同一件事）。
 */
export function deriveNodeCategories(db: DeviceDb, presence?: PresenceProbe): NodeCardCategory[] {
  return NODE_CARD_CATEGORIES.filter((c) => nodeCanDo(c, db, presence));
}

/**
 * 组卡（M11）：能力卡随**既有心跳**上送。`platform` 由调用方给（心跳里的 `env.platform`），
 * 不在此另采一次——"卡上的平台"与"status 里的平台"必须是同一次采集的同值。
 *
 * zx_20261201_1 S1：`presence` 由装配层给（见 `PresenceProbe`）；缺省 ⇒ 不自称在场。
 */
export function buildNodeCard(
  identity: NodeIdentity,
  db: DeviceDb,
  platform: string,
  presence?: PresenceProbe,
): NodeCard {
  const devices = listDevices(db);
  return {
    name: identity.name,
    node_id: identity.id,
    platform,
    categories: deriveNodeCategories(db, presence),
    // zx_20261029_2 M3：远端调度据此知道"这台节点能接舒适意图、屋里有灯/窗帘/空调"，
    //   但仍看不到实例（房间/地址/授权态一律不上卡）。`unknown` 不列（不算一类能力）。
    ...peerCapabilitySummary(devices),
    // zx_20261112_1 B5「衡」：岗位只公示 id/名称/版本——说明、知识、经验不出本机。
    positions: (() => {
      try {
        return deriveCardPositions(db as unknown as PositionDb);
      } catch {
        // 读不到岗位表（旧库/异常）⇒ 不写该键（旧卡语义=未上报），不假装"没有岗位"。
        return undefined;
      }
    })(),
  };
}
