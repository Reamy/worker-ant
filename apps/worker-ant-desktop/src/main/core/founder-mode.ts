/**
 * zx_20261123_1 「创·限」：**创始人/内部专用开关**的单一判据（仅开发版，十维容量放开）。
 *
 * 病根：许可文本只带 `tier`（community/pro/team），上限是编译进主程序的 `TIER_LIMITS`
 *   （每项目知识卡 8/24/60）。创始人狗粮想把「每项目知识卡（单项目最多）」等容量行变成
 *   「不限」，但把 team 的 60 改成 0 会改**对外商业口径**（价目表/档位表/所有团队客户）。
 *
 * 处置：另立一个**只属于开发版**的开关。库里一行 `dev.founder_unlimited`，但它的作用被
 *   `available` 闸死——`available = isDev && !app.isPackaged`（main 启动时传一次）。
 *   打包版即使库里写着 true，`initFounderMode` 也把它压回 false，**且不读库**。
 *
 * 判据的消费面只允许一处：`core/tier-capacity.ts` 的 `capacityLimit()`——它已是十维容量
 *   动作口与用量显示的共同收口（`capacityRefusal` 也转调它）。本模块**不**去 22 个动作口
 *   各写一遍「创始人模式」，那是同一规则的第二、第三落点。
 *
 * ⚠ 非目标（诚实边界）：不放开 Pro/Team **能力闸**；不放开项目数/本机账号/协同节点/并发；
 *   不改 `TIER_LIMITS`、`tier-catalog`、`pricing`——对外档位表一个字不动。
 * ⚠ 零 electron、零 better-sqlite3（同 `settings-bool.ts` 的零依赖纪律），rr 可直跑真实现。
 */
import { readBoolSettingDefaultOff, type BoolSettingDb } from './settings-bool.js';

/** 库键——**只此一处**（读、写、settings:set 刷新判据、界面文案都引它）。 */
export const FOUNDER_MODE_SETTING_KEY = 'dev.founder_unlimited';

export interface FounderModeState {
  /** 本进程是否允许该开关（仅开发版且未打包）。 */
  available: boolean;
  /** 开关是否**实际生效**（`available && 库值为开`）。 */
  enabled: boolean;
}

/** 模块级标志：启动时 `initFounderMode` 设定一次；库值变更由 `refreshFounderMode` 重读。 */
let available = false;
let enabled = false;

/** 本进程是否允许创始人模式（打包版恒 false）。 */
export function founderModeAvailable(): boolean {
  return available;
}

/** 开关是否**实际生效**——容量判据只读它。打包版/未开启恒 false。 */
export function founderModeActive(): boolean {
  return available && enabled;
}

/** 只读快照（IPC 上屏用；`enabled` 已含 `available` 闸）。 */
export function founderModeState(): FounderModeState {
  return { available, enabled: founderModeActive() };
}

function readSetting(db: BoolSettingDb | null | undefined): boolean {
  // `available=false` 时**不读库**：打包版连"库里有这个键"都不该知道。
  if (!available || !db) return false;
  return readBoolSettingDefaultOff(db, FOUNDER_MODE_SETTING_KEY);
}

/** 启动时设定一次：`isDevAvailable` 由 main 传入（`isDev && !app.isPackaged`）。 */
export function initFounderMode(
  db: BoolSettingDb | null | undefined,
  isDevAvailable: boolean,
): FounderModeState {
  available = isDevAvailable === true;
  enabled = readSetting(db);
  return { available, enabled: founderModeActive() };
}

/** 重读库值（`settings:set` 写同键后调用；`available=false` 恒关）。 */
export function refreshFounderMode(db: BoolSettingDb | null | undefined): FounderModeState {
  enabled = readSetting(db);
  return { available, enabled: founderModeActive() };
}

/**
 * 写开关并即时生效。
 * ⚠ `available=false`（打包版）⇒ **不写库**、如实回 `enabled:false`——不把内部档带出开发态。
 * 写失败 ⇒ 不谎报开（refresh 会读回真实值）。
 */
export function setFounderModeEnabled(
  db: BoolSettingDb | null | undefined,
  on: boolean,
): FounderModeState {
  if (!available || !db) return { available, enabled: founderModeActive() };
  try {
    db.prepare(
      "INSERT OR REPLACE INTO wa_settings (key,value,updated_at) VALUES (?,?,datetime('now'))",
    ).run(FOUNDER_MODE_SETTING_KEY, on ? 'true' : 'false');
  } catch { /* 写失败：下面 refresh 读回真实值，不谎报 */ }
  return refreshFounderMode(db);
}
