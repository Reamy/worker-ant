/**
 * zx_20261202_1 S7（方案 §4.4 末段）: **AI 终端 `device_list` 的脱敏投影**——唯一投影处。
 *
 * 方案原文：新增 `device_list` 能力，「脱敏：设备名 + 房间 + 类目 + 在线态，**不含** id/凭据/IP」。
 * 本文件把这条口径**钉成一个纯函数**，避免"每个用它的地方各写一份 pick 字段"（写两份就会漏一份）。
 *
 * ## 为什么单独一个文件
 * 投影是**唯一能决定"终端能看到什么"**的地方。它必须：
 *   ① 只依赖 `AnsDevice`（不拉进 tools / ai / db）；
 *   ② 键集合**恰等于** `TERMINAL_DEVICE_FIELDS`（4 项）——rr 用它做"多一个键就是泄露"的机检；
 *   ③ 对 `online` 保持三态（`null` = 未知），**不**把未知投影成 `false`（那是把"不知道"编成"离线"）。
 *
 * ⚠ 显式剔除（任一出现在终端载荷里即算失败）：`id` / `address` / `port` / `protocol` /
 *   `authorized` / `status` / `capabilities` / `kind_class` / 凭据引用 / IP 字面量。
 *   剔除方式是**白名单挑字段**（不是黑名单删字段）——新增台账字段时默认**不外泄**。
 */
import { normalizeRoomName, type AnsDevice } from './device-registry.js';

/**
 * 终端可见字段的**唯一真源**（顺序即上屏顺序）。
 * ⚠ 改这里 = 改脱敏口径 ⇒ 必须同步改方案 §4.4 与 rr 断言；不要为了"方便"往里加 `id`。
 */
export const TERMINAL_DEVICE_FIELDS = ['name', 'room', 'kind', 'online'] as const;

/** 一条终端设备卡（**只有这四键**；键名与 `TERMINAL_DEVICE_FIELDS` 一一对应）。 */
export interface TerminalDeviceCard {
  /** 设备名：用户别名优先（与"按名使唤"同一口径 `alias || name`）。 */
  name: string;
  /** 房间；未分配 ⇒ 空串（不编"未分配"这种伪房间名）。 */
  room: string;
  /** 设备自述类目（原样，不归一、不翻译）。 */
  kind: string;
  /** 在线态**三态**：`true` 在 / `false` 不在 / `null` 未知。 */
  online: boolean | null;
}

/**
 * 把一条台账设备投影成终端可见的卡片。
 *
 * 白名单挑字段（见文件头）：**不**透传 `id` / `address` / `port` / `status` 等任何标识性字段。
 */
export function toTerminalDeviceCard(dev: AnsDevice): TerminalDeviceCard {
  const alias = String(dev?.alias ?? '').trim();
  const name = String(dev?.name ?? '').trim();
  return {
    name: alias || name,
    room: normalizeRoomName(dev?.room ?? ''),
    kind: String(dev?.kind ?? '').trim(),
    // 只有明确 `true` / `false` 才透传；`null`、`undefined` 与其它怪值一律 = 未知（不编离线）。
    online: dev?.online === true ? true : dev?.online === false ? false : null,
  };
}

/** 批量投影（保持入参顺序；不排序——排序是上屏层的事，不在脱敏层做）。 */
export function toTerminalDeviceCards(list: readonly AnsDevice[]): TerminalDeviceCard[] {
  return list.map(toTerminalDeviceCard);
}
