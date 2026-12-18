/**
 * zx_20261030_1 M5「限」（管子·度量衡 / 道德经·知止不殆）: **容量型档位闸的单一判据**。
 *
 * 病根：`TIER_LIMITS` 此前只有「项目 / 席位 / 节点 / 并发」四维，用户摸得到的容量维度
 *   （设备台账、外部终端、A2A 服务、知识卡、团队共享记忆）**一律不限** ⇒ 专业版与团队版在
 *   「我家能挂多少东西」这件事上毫无差别，容量卖点无物可兑（见 `feature-limits.ts` 头注）。
 *
 * 本模块只做三件薄事（仿 `seat-quota.ts` 的形态）：
 *   ① **尺**——`capacityLimit(tier, field)` 从 `TIER_LIMITS` 取上限（`0 = 不限`）；
 *   ② **话**——`capacityRefusal` 把「已用 / 上限 / 档位」拼成人话，并明说**已存在的记录不受影响**；
 *   ③ **数**——每种容量一个 COUNT（读不到按 0，不抛）。
 *
 * ⚠ 只判「能不能再新增」：本模块**没有**删除/回收动作。已有数据超限也一条不动——
 *   运行中的任务、已登记的设备、已生成的卡都不受新闸影响（§2.5）。
 * ⚠ 档位由调用方经 `resolveLicenseTier(db)` 取（`license.ts` 的薄封装），本模块不解析许可
 *   ——同一把尺不在两处解析。
 * ⚠ 零 electron 依赖（只引 `feature-limits.ts`）：rr 可直引跑真实现。
 */
import { LICENSE_TIERS, TIER_LABEL, TIER_LIMITS, type LicenseTier } from './feature-limits.js';
import { founderModeActive } from './founder-mode.js';

/**
 * 八个容量维度（键即 `TierLimits` 的字段名——改名是编译期错）。
 * zx_20261101_1 M4「授」: 增 `maxIMChannels` / `maxTaskTemplates`——0.3.0 里"能接几个机器人、
 *   能攒几套任务模板"同样被用户摸得到，此前却与档位无关。
 * zx_20261101_2 M1「接」: 增 `maxCloudAccounts`——设备云账号是"能接几家云"的容量，专业版 2 / 团队版不限。
 * zx_20261101_2 M6「衡」: 上屏口径补 `capacityDisplay` / `capacityAvailable`——设备云账号在
 *   **最低可用档之前**（社区）的 `0` 是「不可接入」，不是「不限」；该特判只此一处（见下）。
 */
export type TierCapacityField =
  | 'maxDevices'
  | 'maxExternalTerminals'
  | 'maxA2AServers'
  | 'maxKnowledgeCardsPerProject'
  | 'maxTeamLibraryMemories'
  | 'maxIMChannels'
  | 'maxTaskTemplates'
  | 'maxCloudAccounts'
  | 'maxCustomPositions'
  | 'maxPositionRoutines';

/** 各维度的人话名（拒因文案唯一词表，不散在调用点）。 */
export const CAPACITY_LABEL: Record<TierCapacityField, string> = {
  maxDevices: '设备登记',
  maxExternalTerminals: '外部终端',
  maxA2AServers: 'A2A 服务',
  maxKnowledgeCardsPerProject: '每项目知识卡',
  maxTeamLibraryMemories: '团队共享记忆',
  maxIMChannels: 'IM 渠道',
  maxTaskTemplates: '任务模板',
  maxCloudAccounts: '设备云账号',
  maxCustomPositions: '自建岗位',
  maxPositionRoutines: '岗位例行',
};

/** 读容量用的最小库接口（同 `SeatDb` 形：可脱 better-sqlite3 被 rr 直跑）。 */
export interface CapacityDb {
  prepare(sql: string): { get(...args: unknown[]): unknown };
}

/**
 * 上限（`0` = 不限）——只此一处转调 `TIER_LIMITS`。
 *
 * zx_20261123_1「创·限」：**创始人模式**（仅开发版）在这里统一回 `0`——
 *   十维容量的动作口（22 处 `capacityLimit`/`capacityRefusal` 调用点）与用量显示
 *   因此同源生效，不在各口各写一遍。对外 `TIER_LIMITS` 一个字不动。
 */
export function capacityLimit(tier: LicenseTier, field: TierCapacityField): number {
  if (founderModeActive()) return 0;
  return TIER_LIMITS[tier][field];
}

export interface CapacityVerdict {
  ok: boolean;
  /** `ok:false` 时的人话（含已用/上限/档位名与「已存在的记录不受影响」）；`ok:true` 为空串。 */
  note: string;
}

/**
 * 设备云账号的**最低可用档**——由 `TIER_LIMITS` 派生（首个上限 > 0 的档位）。
 * 社区档该字段是 `0`，但语义是「不可接入」（动作由 Pro `device_discovery` 闸先拦，
 * 见 `feature-limits.ts` 的字段注），**不是**「不限」——故上屏/用量都经下面两个函数。
 */
export const CLOUD_ACCOUNT_MIN_TIER: LicenseTier =
  LICENSE_TIERS.find((t) => TIER_LIMITS[t].maxCloudAccounts > 0) ?? 'pro';

/**
 * zx_20261115_1 M8「名实」：某些容量维度**在低档根本到不了**——功能本身归上一档的闸。
 *
 * 病根：社区档写「设备登记 5 台 / 外部终端 1 台 / 每项目知识卡 8 张 / 团队共享 200 条」，
 *   可设备接入归 Pro、外部终端归 Team、知识卡蒸馏归 Pro、团队共享归 Team ⇒ 这四个数字**不可达**，
 *   于是"5 → 30""1 → 3""8 → 24""200 → 2000"的阶梯全是**装饰**，用户买的是空气。
 *
 * 处置：把这些维度的**最低可用档**写在这里（与各闸的真源同档），低档一律显示「需专业版/需团队版」，
 *   不再显示一个摸不到的数字。上限本身不动（高档内它仍是真的第二层天花板）。
 */
export const CAPACITY_MIN_TIER: Partial<Record<TierCapacityField, LicenseTier>> = {
  maxDevices: 'pro', // 设备发现/接入归 Pro（`devices.*` 回 `PRO_REQUIRED`）
  maxKnowledgeCardsPerProject: 'pro', // 知识卡蒸馏/候选落卡两跳过 Pro 闸
  maxExternalTerminals: 'team', // 外部终端批准先过 Team `external_terminal` 闸
  maxTeamLibraryMemories: 'team', // 团队共享库本身是 Team 能力
};

/** 本维度在本档的最低可用档（无则 `undefined` = 各档都可达）。 */
export function capacityMinTier(field: TierCapacityField): LicenseTier | undefined {
  return CAPACITY_MIN_TIER[field] ?? (field === 'maxCloudAccounts' ? CLOUD_ACCOUNT_MIN_TIER : undefined);
}

/** 本档是否在该维度可用（最低可用档之前 ⇒ 不可接入/不可用）。 */
export function capacityAvailable(tier: LicenseTier, field: TierCapacityField): boolean {
  const min = capacityMinTier(field);
  if (!min) return true;
  return LICENSE_TIERS.indexOf(tier) >= LICENSE_TIERS.indexOf(min);
}

/**
 * 容量上屏（人话）：`0 = 不限`；**唯一特判**是设备云账号在最低可用档之前显示「需<档名>」——
 * 那格的 `0` 意为「不可接入」（Pro 闸先拦），写成「不限」就是假话。
 */
export function capacityDisplay(tier: LicenseTier, field: TierCapacityField, unit: string): string {
  if (!capacityAvailable(tier, field)) return `需${TIER_LABEL[capacityMinTier(field) ?? CLOUD_ACCOUNT_MIN_TIER]}`;
  const v = capacityLimit(tier, field);
  return v === 0 ? '不限' : `${v} ${unit}`;
}

/**
 * 新增前的容量判据：未到上限或 `limit === 0` ⇒ 放行；否则拒并给出人话。
 * ⚠ 等于上限即拒（`used >= limit`）——上限是**天花板**，不是「再多一张也行」。
 */
export function capacityRefusal(tier: LicenseTier, field: TierCapacityField, used: number): CapacityVerdict {
  const limit = capacityLimit(tier, field);
  if (limit === 0 || used < limit) return { ok: true, note: '' };
  return {
    ok: false,
    note: `${TIER_LABEL[tier]}${CAPACITY_LABEL[field]}已达上限（已用 ${used}/${limit}）。已存在的记录不受影响；升级档位可提高上限。`,
  };
}

/** COUNT 单值读法：行/列缺失或类型不对 ⇒ 0，**不抛**（读不到不等于「确实 0」，但绝不因读数失败拦住业务）。 */
function countOf(db: CapacityDb, sql: string, ...args: unknown[]): number {
  try {
    const row = db.prepare(sql).get(...args) as { c?: unknown } | undefined;
    const n = Number(row?.c);
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

/** 设备台账行数（`wa_devices`）。 */
export function countDevices(db: CapacityDb): number {
  return countOf(db, 'SELECT COUNT(*) AS c FROM wa_devices');
}

/** 已批准的外部终端数（只数 `status='approved'`——pending/rejected/revoked 不占额度）。 */
export function countApprovedTerminals(db: CapacityDb): number {
  return countOf(db, "SELECT COUNT(*) AS c FROM wa_external_terminals WHERE status = 'approved'");
}

/** 某项目的知识卡总行数（含 pending——它们也占库位，也占用户的容量）。 */
export function countKnowledgeCards(db: CapacityDb, projectId: string): number {
  return countOf(db, 'SELECT COUNT(*) AS c FROM wa_knowledge_cards WHERE project_id = ?', projectId);
}

/** 「所有项目中单项目最大张数」——用量面板用（容量按项目判，故合计无意义，取最高者）。 */
export function countMaxKnowledgeCardsInAnyProject(db: CapacityDb): number {
  return countOf(
    db,
    'SELECT COALESCE(MAX(c), 0) AS c FROM (SELECT COUNT(*) AS c FROM wa_knowledge_cards GROUP BY project_id)',
  );
}

/** 从团队共享库导入落地的记忆总条数（`source='team_library'`）。 */
export function countTeamLibraryMemories(db: CapacityDb): number {
  return countOf(db, "SELECT COUNT(*) AS c FROM wa_memories WHERE source = 'team_library'");
}

/**
 * zx_20261101_1 M4：IM 渠道行数（`wa_im_channels` 全量，含未启动的）。
 * 口径：渠道是"接了几个入口"的容量，启没启用都占接入口；与设备台账"登记即占额"一致。
 */
export function countIMChannels(db: CapacityDb): number {
  return countOf(db, 'SELECT COUNT(*) AS c FROM wa_im_channels');
}

/**
 * zx_20261101_2 M1「接」：设备云账号行数（`wa_device_cloud_accounts` 全量，含已停用）。
 * 口径：停用的账号仍占着凭据与设备来源，与"登记即占额"一致；删号才释放。
 */
export function countCloudAccounts(db: CapacityDb): number {
  return countOf(db, 'SELECT COUNT(*) AS c FROM wa_device_cloud_accounts');
}

/**
 * zx_20261101_1 M4：**用户自己的**任务模板数。
 * ⚠ 只数 `source ∈ {'user','team_library'}`：`system` 是随包预置、`auto` 是系统自动学习的，
 *   二者都不由用户"新增"出来，计入等于把内置资产算成用户的额度消耗。
 */
export function countTaskTemplates(db: CapacityDb): number {
  return countOf(
    db,
    "SELECT COUNT(*) AS c FROM wa_task_templates WHERE COALESCE(source, '') IN ('user', 'team_library')",
  );
}

/**
 * zx_20261120_3 M7「传·档」：**自建岗位**数（只数 `builtin=0`）。
 * ⚠ 内置岗位（V1 13 + V2 14，共 27）不占用户额度——它们随包预置，不由用户新增。
 */
export function countCustomPositions(db: CapacityDb): number {
  return countOf(db, 'SELECT COUNT(*) AS c FROM wa_positions WHERE COALESCE(builtin, 0) = 0');
}

/**
 * 岗位例行数（zx_20261215_4 S2 / M-06）：统一 `wa_schedules` 表 `owner_kind='routine'` 的**例行数**
 * （同一例行的多条 cron 表达式共享 routine_id，按 routine_id 去重；停用仍占位，删行才释放）。
 * 旧表 `wa_position_routines` 已降为迁移源/只读历史。
 */
export function countPositionRoutines(db: CapacityDb): number {
  return countOf(
    db,
    "SELECT COUNT(DISTINCT COALESCE(NULLIF(routine_id, ''), id)) AS c FROM wa_schedules WHERE owner_kind = 'routine'",
  );
}
