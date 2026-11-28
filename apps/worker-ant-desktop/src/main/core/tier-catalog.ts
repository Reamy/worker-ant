/**
 * zx_20261018_2 批五「见清」（管子·度量衡 / 维特根斯坦·意义即用法）: **档位能力对照的唯一真源**。
 *
 * 病根：同一句"这一档到底能干什么"此前分散在四处各说各话——
 *   `PRICING[t].benefits`（卖点人话）、`pro-gate.ts` / `team-gate.ts`（真实软闸）、
 *   `feature-limits.ts`（执行上限）、`business-plan/license-tiers.md`（对外文档）。
 *   任何一处新增或改口，其余几处**没有任何东西强制它跟上**：价目表写"Pro 含 X"而代码里没有闸，
 *   或闸随新能力放开而后台仍写旧话，都只在用户当场撞见时暴露。
 *
 * 本模块把"对照表"接到**执行面的同一把尺**上：
 *   ① `included` **不重写判据**——逐档调用 `proUnlocked` / `teamUnlocked` 的纯函数形态
 *      （`{ tier, kind: 'licensed' }` 合成态），与真实软闸共享同一份 `||`；
 *   ② 能力词表不另立——逐项取 `PRO_FEATURES` / `TEAM_FEATURES`，人话名取两侧 `*_LABEL`；
 *   ③ 上限与价格不另抄——`TIER_LIMITS` / `PRICING` / `capabilityLine` 原地派生。
 *
 * ⚠ `BENEFIT_COVERAGE` 是**卖点的兑现登记**：`PRICING[t].benefits` 的每一项都必须指回
 *   一项本档 indeed 包含的 catalog 能力、一条派生上限（quota），或明示的"服务项"（无闸，写清理由）。
 *   新增一句无闸卖点而未登记 ⇒ rr 红（名实相符由判据兜底，不靠自觉）。
 *
 * ⚠ 零 electron 依赖（纯常量 + 纯函数）：rr 直跑本模块，IPC 只作壳。
 */
import {
  LICENSE_TIERS,
  TIER_LABEL,
  TIER_LIMITS,
  type LicenseTier,
  type TierLimits,
} from './feature-limits.js';
import { PRICING, EARLY_BIRD, PURCHASE_URL, capabilityLine, capacityBenefit, capacityLine, type EarlyBird } from './pricing.js';
import { PRO_FEATURES, PRO_FEATURE_LABEL, proUnlocked } from './pro-gate.js';
import { TEAM_FEATURES, TEAM_FEATURE_LABEL, teamUnlocked } from './team-gate.js';
import { TRIAL_DAYS, type LicenseKind } from './license.js';

/** 一条能力在某档的状态。`key` 的词表来自 `PRO_FEATURES` / `TEAM_FEATURES`（不另立第二份）。 */
export interface TierCapability {
  key: string;
  /** 能力归属哪一道闸（排障/分组用）。 */
  gate: 'pro' | 'team';
  label: string;
  included: boolean;
  /** 未包含时＝最低可达档位的人话名；已包含时＝null。 */
  upgradeLabel: string | null;
}

/** 一档的对照行：价、卖点、派生上限、逐项能力。 */
export interface TierCatalogRow {
  tier: LicenseTier;
  label: string;
  priceMonthlyCny: number;
  priceYearlyCny: number;
  tagline: string;
  /** 卖点原文（取自 `PRICING[tier].benefits`——与价目表同一份）。 */
  benefits: string[];
  /** 由 `TIER_LIMITS` 派生的上限行（不另抄字面量）。 */
  capability: string;
  /** zx_20261030_1 M5「限」：由 `TIER_LIMITS` 派生的容量行（八维，`0 = 不限`；设备云账号另有「需专业版」态）。 */
  capacity: string;
  maxProjectConcurrency: number;
  maxProjects: number;
  /** 本机账号（席位）上限；只数本机 `wa_users`。 */
  maxMembers: number;
  /** 协同节点数上限（含本机）；`0 = 不限`。 */
  maxNodes: number;
  /** 容量维度（`0 = 不限`）——与 `tier-capacity.ts` / `tier-usage.ts` 同一把尺。 */
  maxDevices: number;
  maxExternalTerminals: number;
  maxA2AServers: number;
  maxKnowledgeCardsPerProject: number;
  maxTeamLibraryMemories: number;
  /** zx_20261101_1 M4「授」：IM 渠道 / 用户自建任务模板上限（`0 = 不限`）。 */
  maxIMChannels: number;
  maxTaskTemplates: number;
  /** zx_20261101_2 M6「衡」：设备云账号数上限（`0 = 不限`；社区档由 Pro 闸先拦）。 */
  maxCloudAccounts: number;
  /** 逐项能力：`PRO_FEATURES` + `TEAM_FEATURES` 全量，**每档都全列**（一处对照，锁项不藏）。 */
  capabilities: TierCapability[];
}

/**
 * 试用档授予的档位——由同一对纯函数在试用态上派生，**不写死**。
 * ⚠ 如实注：当前 `team-gate.ts` 对 `kind === 'trial'` 明令放行 ⇒ 派生结果为**团队版**能力面
 *   （这不是本模块的选择，是两道闸的现行语义；将来试用范围收窄，这里自动跟着变）。
 */
export interface TierCatalogTrial {
  days: number;
  grantsTier: LicenseTier;
  /** 授予档位的人话名（由 `TIER_LABEL` 派生）。 */
  grantsLabel: string;
}

/** `license:catalog` 的返回形状——**生产者与渲染层同引此类型**（不各写镜像）。 */
export interface TierCatalogPayload {
  tiers: TierCatalogRow[];
  earlyBird: EarlyBird;
  trial: TierCatalogTrial;
  purchaseUrl: string;
}

/** 某项能力在"已激活的该档"下是否包含（与真实软闸同一把尺）。 */
function includes(tier: LicenseTier, gate: 'pro' | 'team'): boolean {
  const state = { tier, kind: 'licensed' as const };
  return gate === 'pro' ? proUnlocked(state) : teamUnlocked(state);
}

/** 一项能力最低在哪一档被包含（按 `LICENSE_TIERS` 由低到高；理论上不会为 null）。 */
function unlockTierOf(gate: 'pro' | 'team'): LicenseTier {
  return LICENSE_TIERS.find((t) => includes(t, gate)) ?? (gate === 'pro' ? 'pro' : 'team');
}

const UNLOCK_TIER: Record<'pro' | 'team', LicenseTier> = {
  pro: unlockTierOf('pro'),
  team: unlockTierOf('team'),
};

function capabilitiesFor(tier: LicenseTier): TierCapability[] {
  const row = (gate: 'pro' | 'team', key: string, label: string): TierCapability => {
    const included = includes(tier, gate);
    return { key, gate, label, included, upgradeLabel: included ? null : TIER_LABEL[UNLOCK_TIER[gate]] };
  };
  return [
    ...PRO_FEATURES.map((f) => row('pro', f, PRO_FEATURE_LABEL[f])),
    ...TEAM_FEATURES.map((f) => row('team', f, TEAM_FEATURE_LABEL[f])),
  ];
}

function trialGrantsTier(): LicenseTier {
  const state = (tier: LicenseTier) => ({ tier, kind: 'trial' as LicenseKind });
  const all = (tier: LicenseTier): boolean =>
    proUnlocked(state(tier)) && teamUnlocked(state(tier));
  return [...LICENSE_TIERS].reverse().find(all) ?? 'community';
}

/* ── 卖点兑现登记 ───────────────────────────────────────────────────────── */

/**
 * 卖点的指向：
 *   · `capability` —— 有闸能力（`keys` 须同时在本档 `included`）；
 *   · `quota`      —— 由 `TIER_LIMITS` 派生的上限（`unlimited` ⇔ 0，`positive` ⇔ > 0）；
 *   · `service`    —— 明示"无闸服务项"（理由必填：不是"忘了登记"的逃生口）。
 */
export type BenefitTarget =
  | { kind: 'capability'; keys: string[] }
  | { kind: 'quota'; field: keyof TierLimits; rule: 'unlimited' | 'positive' }
  | { kind: 'service'; reason: string };

export interface BenefitCoverageEntry {
  /** 卖点原文（须与 `PRICING[tier].benefits` 逐字相同——rr 断言两边同集同序）。 */
  benefit: string;
  target: BenefitTarget;
}

export const BENEFIT_COVERAGE: Record<LicenseTier, BenefitCoverageEntry[]> = {
  community: [
    { benefit: '开源核心引擎全功能', target: { kind: 'service', reason: '核心引擎随源码发布，不设档位闸' } },
    { benefit: 'BYO Key（自备模型密钥）', target: { kind: 'service', reason: '模型密钥由用户自备，任何档位都可用' } },
  ],
  pro: [
    { benefit: '不限项目', target: { kind: 'quota', field: 'maxProjects', rule: 'unlimited' } },
    // zx_20261029_2 M6「阶梯」：发现/只读台账有真闸（`device_discovery`）；控制不在这一句里。
    { benefit: '设备发现（只读台账）', target: { kind: 'capability', keys: ['device_discovery'] } },
    // zx_20261030_1 M5「限」：设备登记上限（`device-registry.ts` 只拦新登记）。
    { benefit: `设备登记（最多 ${TIER_LIMITS.pro.maxDevices} 台）`, target: { kind: 'quota', field: 'maxDevices', rule: 'positive' } },
    // zx_20261101_2 M6「衡」：设备云账号（第八维容量；动作口 `cloudAccountCapacityVerdict`）。
    { benefit: capacityBenefit('设备云账号', TIER_LIMITS.pro.maxCloudAccounts, '个'), target: { kind: 'quota', field: 'maxCloudAccounts', rule: 'positive' } },
    // zx_20261022_3 批七：一句卖点兑现**两跳**（导出 + 导入），两键同列——任一跳缺闸即 rr 红。
    { benefit: '项目知识包（预览注入常开 + JSONL 导出/导入）', target: { kind: 'capability', keys: ['knowledge_export', 'knowledge_import'] } },
    { benefit: '图片内容理解（视觉子调用）', target: { kind: 'capability', keys: ['image_vision'] } },
    { benefit: '视频全片覆盖（8 帧摊到全片）', target: { kind: 'capability', keys: ['long_video'] } },
    { benefit: '长文档分段阅读（PDF 页窗口）', target: { kind: 'capability', keys: ['long_document'] } },
    { benefit: '领域包（跨项目携带项目经验）', target: { kind: 'capability', keys: ['domain_pack'] } },
    // zx_20261023_5 批五：批二落地的 `knowledge_cards` 已在 `PRO_FEATURES` 并有真闸（生成/落候选卡两跳 + 注入按档判），
    //   本轮把它写进价目表——卖点与兑现逐字对齐，`T-3a/T-3b` 双向兜底。
    { benefit: '项目知识卡（开工前注入最用得上的几张蒸馏卡）', target: { kind: 'capability', keys: ['knowledge_cards'] } },
    // zx_20261030_1 M5「限」：每项目知识卡张数上限（`knowledge-cards.ts` 蒸馏落卡）。
    { benefit: `每项目知识卡（最多 ${TIER_LIMITS.pro.maxKnowledgeCardsPerProject} 张）`, target: { kind: 'quota', field: 'maxKnowledgeCardsPerProject', rule: 'positive' } },
    // zx_20261101_1 M4「授」：两维有真闸（`im:createChannel` / `template:create` / 团队库导入），
    //   句式与 `PRICING` 同引 `capacityBenefit`（改文案只改一处，登记不会腐化）。
    { benefit: capacityBenefit('IM 渠道', TIER_LIMITS.pro.maxIMChannels, '个'), target: { kind: 'quota', field: 'maxIMChannels', rule: 'positive' } },
    { benefit: capacityBenefit('任务模板', TIER_LIMITS.pro.maxTaskTemplates, '套'), target: { kind: 'quota', field: 'maxTaskTemplates', rule: 'positive' } },
    // zx_20261120_3 M7：岗位容量两维（自建岗位 / 岗位例行）。
    { benefit: capacityBenefit('自建岗位', TIER_LIMITS.pro.maxCustomPositions, '个'), target: { kind: 'quota', field: 'maxCustomPositions', rule: 'positive' } },
    { benefit: capacityBenefit('岗位例行', TIER_LIMITS.pro.maxPositionRoutines, '套'), target: { kind: 'quota', field: 'maxPositionRoutines', rule: 'positive' } },
    // zx_20261029_2 M6：安装动作口有真闸；「浏览不限」是同一句里的边界说明，不另登记一条。
    { benefit: '市场插件安装（浏览不限）', target: { kind: 'capability', keys: ['plugin_install'] } },
    // zx_20261108_1 B6：真闸在 `deliverable:exportCsv`；单件打开/定位不挂闸（同一句边界说明）。
    { benefit: '产出物批量导出（CSV；单件打开不限档）', target: { kind: 'capability', keys: ['deliverable_export'] } },
    // zx_20261113_1 B6「商」：真闸在 `positions:export` / `positions:import`；本机生成/注入/晋升不挂闸。
    { benefit: '岗位知识包导出/导入（跨机带走经验）', target: { kind: 'capability', keys: ['position_transfer'] } },
    { benefit: '优先支持', target: { kind: 'service', reason: '支持优先级是交付承诺，不在代码中设闸' } },
  ],
  team: [
    { benefit: '多机协同（自动外派）', target: { kind: 'capability', keys: ['multi_node'] } },
    // zx_20261104_3 M6「联」：子任务外派/恢复父任务同属 `multi_node`——卖点两句指回同一真闸。
    { benefit: '跨机子任务（完成后自动恢复父任务）', target: { kind: 'capability', keys: ['multi_node'] } },
    // zx_20261115_2 M7「收」：中继任务树有界执行（相对深度/总任务数/总时窗 + 超时真停整树）同属
    //   `multi_node`——卖点指回既有 Team 闸，**不新增闸、不改价格/上限**。
    { benefit: '跨机任务树有界执行（派得出去，收得回来）', target: { kind: 'capability', keys: ['multi_node'] } },
    // zx_20261115_3 M8「归」：回执核对从"远端说完成"变成"产出清单对得上"（归属 ∪ 贡献两本账），
    //   同属 `multi_node`——**不新增闸、不改价格/上限**。
    { benefit: '跨机成果回执核对（产出清单对得上）', target: { kind: 'capability', keys: ['multi_node'] } },
    // zx_20261115_4 M7「墙」：岗位知识成为**团队资产**（四段 + 已采纳经验；导入一律落待审候选）。
    //   与 Pro 的 `position_transfer`（文件带走）形成阶梯：Pro = 你能带走自己的；Team = 全队自动汇齐。
    { benefit: '岗位知识团队共享（四段 + 已采纳经验 + 可调用技能；导入落待审）', target: { kind: 'capability', keys: ['team_library'] } },
    // zx_20261120_3 M7：团队档自建岗位/岗位例行不限（与 `PRICING.team.benefits` 同序）。
    { benefit: capacityBenefit('自建岗位', TIER_LIMITS.team.maxCustomPositions, '个'), target: { kind: 'quota', field: 'maxCustomPositions', rule: 'unlimited' } },
    { benefit: capacityBenefit('岗位例行', TIER_LIMITS.team.maxPositionRoutines, '套'), target: { kind: 'quota', field: 'maxPositionRoutines', rule: 'unlimited' } },
    // zx_20261029_2 M6：发现已归 Pro；本档只兑现「控制（含意图执行）」。
    { benefit: '设备控制（含意图执行）', target: { kind: 'capability', keys: ['device_control'] } },
    // zx_20261104_3 M4「联」：离家场景执行同样过 `device_control`（K-6 逐设备闸仍在动作出口）。
    { benefit: '设备场景（离家：关灯 / 关空调 / 合帘）', target: { kind: 'capability', keys: ['device_control'] } },
    // zx_20261101_2 M6「衡」：IM 授权台（`approval_inbox` 真闸）抬为价目表一等卖点；
    //   原文取 `TEAM_FEATURE_LABEL`（与能力表同一词），本档能力逐项校验见 `targetHolds`。
    { benefit: TEAM_FEATURE_LABEL.approval_inbox, target: { kind: 'capability', keys: ['approval_inbox'] } },
    // zx_20261030_1 M5「限」：团队档登记上限更高（派生自 `TIER_LIMITS`）。
    { benefit: `设备登记（最多 ${TIER_LIMITS.team.maxDevices} 台）`, target: { kind: 'quota', field: 'maxDevices', rule: 'positive' } },
    // zx_20261101_2 M6「衡」：团队档设备云账号不限（`0` 与 `TIER_LIMITS` 双向校验）。
    { benefit: capacityBenefit('设备云账号', TIER_LIMITS.team.maxCloudAccounts, '个'), target: { kind: 'quota', field: 'maxCloudAccounts', rule: 'unlimited' } },
    { benefit: 'AI 终端意图接入', target: { kind: 'capability', keys: ['external_terminal'] } },
    { benefit: '审计视图', target: { kind: 'capability', keys: ['audit_view'] } },
    { benefit: '审计导出（CSV）', target: { kind: 'capability', keys: ['audit_export'] } },
    { benefit: '团队共享库（模板 / 记忆 / 成果 / 领域包 / 项目画像）', target: { kind: 'capability', keys: ['team_library'] } },
    // zx_20261022_3 批八：画像**搬运**另立一项能力（本机生成/注入常开，不在此闸）。
    { benefit: '项目画像共享（跨节点带项目画像）', target: { kind: 'capability', keys: ['project_profile_share'] } },
    // zx_20261122_3 M6「档」：项目知识随任务跨机（真闸 `cross_node_knowledge`；默认关、回流待批）。
    { benefit: TEAM_FEATURE_LABEL.cross_node_knowledge, target: { kind: 'capability', keys: ['cross_node_knowledge'] } },
    // zx_20261030_1 M5「限」：容量维度有真闸（`tier-capacity.ts` + 动作点），卖点指回派生上限。
    { benefit: `每项目知识卡（最多 ${TIER_LIMITS.team.maxKnowledgeCardsPerProject} 张）`, target: { kind: 'quota', field: 'maxKnowledgeCardsPerProject', rule: 'positive' } },
    // zx_20261101_1 M4「授」：团队档两维为 0（不限）——`rule: 'unlimited'` 与 `TIER_LIMITS` 双向校验。
    { benefit: capacityBenefit('IM 渠道', TIER_LIMITS.team.maxIMChannels, '个'), target: { kind: 'quota', field: 'maxIMChannels', rule: 'unlimited' } },
    { benefit: capacityBenefit('任务模板', TIER_LIMITS.team.maxTaskTemplates, '套'), target: { kind: 'quota', field: 'maxTaskTemplates', rule: 'unlimited' } },
  ],
};

/** 一条卖点指向是否在本档成立（能力须 `included`、quota 须与派生上限一致、服务项须有理由）。 */
function targetHolds(tier: LicenseTier, target: BenefitTarget, caps: TierCapability[]): boolean {
  if (target.kind === 'capability') {
    return target.keys.length > 0
      && target.keys.every((k) => caps.some((c) => c.key === k && c.included));
  }
  if (target.kind === 'quota') {
    const v = TIER_LIMITS[tier][target.field];
    return target.rule === 'unlimited' ? v === 0 : v > 0;
  }
  return target.reason.trim() !== '';
}

/**
 * 校验一档的卖点清单是否**逐条兑现**（返回问题描述；空数组＝全兑现）。
 *   双向：① 清单里每一句都要有登记且指向成立；② 登记里的每一句都要还在清单里（防登记腐化）。
 * rr 用**两只标本**验它：真实清单应为空；塞一句无闸卖点/改一句原文应被点名。
 */
export function benefitCoverageProblems(tier: LicenseTier, benefits: readonly string[]): string[] {
  const caps = capabilitiesFor(tier);
  const entries = BENEFIT_COVERAGE[tier];
  const problems: string[] = [];
  for (const b of benefits) {
    const e = entries.find((x) => x.benefit === b);
    if (!e) { problems.push(`${b}：未登记兑现方式`); continue; }
    if (!targetHolds(tier, e.target, caps)) problems.push(`${b}：指向不成立（本档不包含该能力/上限不符/理由为空）`);
  }
  for (const e of entries) {
    if (!benefits.includes(e.benefit)) problems.push(`${e.benefit}：已登记但价目表没有这句`);
  }
  return problems;
}

/** 对照表全量（每档：价、派生上限、Pro/Team 能力逐项）。 */
export function tierCatalog(): TierCatalogPayload {
  const tiers = LICENSE_TIERS.map((tier): TierCatalogRow => {
    const p = PRICING[tier];
    const l = TIER_LIMITS[tier];
    return {
      tier,
      label: TIER_LABEL[tier],
      priceMonthlyCny: p.priceMonthlyCny,
      priceYearlyCny: p.priceYearlyCny,
      tagline: p.tagline,
      benefits: [...p.benefits],
      capability: capabilityLine(tier),
      capacity: capacityLine(tier),
      maxProjectConcurrency: l.maxProjectConcurrency,
      maxProjects: l.maxProjects,
      maxMembers: l.maxMembers,
      maxNodes: l.maxNodes,
      maxDevices: l.maxDevices,
      maxExternalTerminals: l.maxExternalTerminals,
      maxA2AServers: l.maxA2AServers,
      maxKnowledgeCardsPerProject: l.maxKnowledgeCardsPerProject,
      maxTeamLibraryMemories: l.maxTeamLibraryMemories,
      maxIMChannels: l.maxIMChannels,
      maxTaskTemplates: l.maxTaskTemplates,
      maxCloudAccounts: l.maxCloudAccounts,
      capabilities: capabilitiesFor(tier),
    };
  });
  const grantsTier = trialGrantsTier();
  return {
    tiers,
    earlyBird: EARLY_BIRD,
    trial: { days: TRIAL_DAYS, grantsTier, grantsLabel: TIER_LABEL[grantsTier] },
    purchaseUrl: PURCHASE_URL,
  };
}
