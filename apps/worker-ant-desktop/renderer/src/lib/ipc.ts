/**
 * IPC 调用封装 — 替代 HTTP fetch，通过 Electron IPC 直接调用 Main Process 服务。
 * 浏览器环境下回退到 HTTP fetch。
 */

// 自省两本账的返回形状取自 main 侧真源，不在此手抄镜像（手抄的形状会随真源漂移而悄悄变错）：
//   core/simplification-audit.ts · SimplificationReport / core/self-healing-monitor.ts · HealingRecord。
//   仅类型引用（`import type` ⇒ 打包期整条擦除），不引入 main 侧运行时依赖。
import type { SimplificationReport } from '../../../src/main/core/simplification-audit.js';
import type { HealingRecord } from '../../../src/main/core/self-healing-monitor.js';
// zx_20261002 M11: 调用账聚合的返回形状同法取 main 侧真源（`service-call-ledger.ts`），不手抄。
import type { ServiceCallReport } from '../../../src/main/core/service-call-ledger.js';
// zx_20261121_1 M5：项目经验账返回形状取 main 侧真源（`project-experience.ts`），仅类型引用。
import type { ProjectExperience } from '../../../src/main/core/project-experience.js';
// zx_20261128_3 P1-c：建议卡形状取 main 真源（仅类型引用）。
import type { ImprovementCard } from '../../../src/main/core/improvement-cards.js';
// zx_20261130_5 S3：后台作业形状取 main 侧真源（仅类型引用）。
import type { BackgroundJobView } from '../../../src/main/core/background-jobs.js';
// zx_20261220_5 S2：产出物版本目录/单版正文形状取 main 侧真源（仅类型，打包期擦除）。
import type { DeliverableVersionMeta, DeliverableVersionContent } from '../../../src/main/core/deliverable-version-view.js';
export type { DeliverableVersionMeta, DeliverableVersionContent };
export type { ProjectExperience };
// zx_20261016_3 批四（M34）：自产提案的形状与**决策词表**同取自 main 侧真源（`core/self-evolve.ts`，
//   该模块刻意做成零运行期 import 正是为了 renderer 能引它的值——见其头注释）。手抄一份会漂的镜像不行。
import { PROPOSAL_DECISIONS, type SelfEvolveProposal, type ProposalDecision } from '../../../src/main/core/self-evolve.js';
// zx_20261004 M4/M5: 节点台账的返回形状取**共享真源**（ANS 与桌面同引那一份），不手抄镜像。
import type { AnsNode, NodePatch } from '../../../../../packages/shared-types/src/nodes.js';
// zx_20261004 M9/M10: 设备台账与控制结果的返回形状取 main 侧**零依赖语义模块**真源（`device-registry.ts`），
//   不手抄镜像（手抄的形状会随真源漂移而悄悄变错）。仅类型引用，打包期整条擦除。
import type { AnsDevice, DeviceActionRow, DeviceControlOutcome, DeviceShadow, TaskRef } from '../../../src/main/core/device-registry.js';
// zx_20261121_2 M6：联动规则/运行账/试运行形状取 main 零 LLM 真源（仅类型引用）。
import type { DeviceRule, RulePreview, RuleRunRow } from '../../../src/main/core/device-automation.js';
export type { DeviceRule, RulePreview, RuleRunRow };
// zx_20261018_1 批五: 意图演练的计划形状同取 main 侧真源（步骤/略过件——不另写一份）。
import type { IntentSkip, IntentStep } from '../../../src/main/core/intent-plans.js';
// S2（zx_20261208_4 §5）：导航徽标四数的形状取 main 侧真源（仅类型，打包期擦除）。
import type { NavBadges } from '../../../src/main/core/nav-badges.js';
// zx_20261013_1 批五: MQTT 配置上屏形状取自 main 侧零依赖适配层真源 `device-mqtt.ts`（仅类型，打包期擦除）。
import type { MqttStatusPayload } from '../../../src/main/core/device-mqtt.js';
// zx_20261023_5 批三: 设备渠道目录的形状取 main 侧零依赖真源 `device-channel.ts`（仅类型，打包期擦除）。
import type { ChannelAuthorize, DeviceChannel } from '../../../src/main/core/device-channel.js';
// zx_20261022_3 批三: 测试连接的**结果形状**取 main 侧零依赖真源 `device-diagnostics.ts`（仅类型，打包期擦除）。
import type { DeviceTestResult, DeviceTestTarget } from '../../../src/main/core/device-diagnostics.js';
// zx_20261204_3 S4「器」：厂商词表/凭据字段取 main 侧描述符（仅类型，打包期擦除），不在渲染层手抄。
import type { ProviderDescriptor, ProviderId } from '../../../src/main/core/providers/provider-descriptors.js';
// zx_20261208_1 S6「口径上屏」：厂商**目录条目**形状取 main 侧唯一真源（仅类型，打包期擦除）。
import type { ProviderCatalogEntry } from '../../../src/main/core/providers/provider-catalog.js';
// zx_20261004 M13: 调用记录的返回形状取 main 侧真源（`node-call-log.ts`），不手抄镜像。仅类型引用。
import type { NodeCallRecord } from '../../../src/main/core/node-call-log.js';
// zx_20261011 M4 出站台账/派发结局的形状取自 main 侧真源（`node-dispatch-log.ts` / `node-dispatcher.ts`），不手抄镜像。
import type { NodeDispatchRecord } from '../../../src/main/core/node-dispatch-log.js';
import type { DispatchResult, DispatchReadResult } from '../../../src/main/core/node-dispatcher.js';
// zx_20261012: 「未入网首因」的词表取自 main 侧真源（`node-heartbeat.ts`），不在此手抄镜像（词表的第二落点会漂）。
import type { NodeEnrollmentReason } from '../../../src/main/core/node-heartbeat.js';
// zx_20261005 M8: 许可状态形状取 main 侧**零依赖真源**（`core/license.ts`），不手抄镜像。仅类型引用。
import type { LicenseState } from '../../../src/main/core/license.js';
// zx_20261218_14 S3：广告卡形状取 main 侧零依赖真源 `core/ads/ad-policy.ts`（仅类型，打包期擦除）。
import type { AdCampaign } from '../../../src/main/core/ads/ad-policy.js';
export type { AdCampaign };
// zx_20261113_4 B2「荐」：首屏业务知识状态的返回形状取 main IPC 真源（仅类型，打包期擦除）。
import type { KnowledgeBusinessStatus } from '../../../src/main/ipc/knowledge.ipc.js';
export type { KnowledgeBusinessStatus };
import type { SeatUsage } from '../../../src/main/core/seat-quota.js';
// zx_20261005 M22（Team 档软闸）: 面板据 `gate` 显示升级提示/禁用动作。仅类型引用 main 真源，打包期擦除。
import type { TeamGate } from '../../../src/main/core/team-gate.js';
// zx_20261107_1 B4: 注入 ROI 的形状取 main 侧真源（`memory-injection-stats.ts`），不手抄镜像。
import type { InjectionRoiView } from '../../../src/main/core/memory-injection-stats.js';
// zx_20261125_1 批5「知·我」：知识总账/习惯建议的形状取自 main 侧零依赖真源（仅类型，打包期擦除）。
import type { LedgerItem, ScopeLedger, LedgerScope } from '../../../src/main/core/knowledge-ledger.js';
// zx_20261130_2 S3（M3）：三中心迁移候选的返回形状取 main 侧真源（仅类型引用，打包期擦除）。
import type { MigrationResult } from '../../../src/main/core/knowledge-migration.js';
import type { HabitSuggestion } from '../../../src/main/core/user-habits.js';
export type { LedgerItem, ScopeLedger, LedgerScope, HabitSuggestion };
// zx_20261108_1 B4「忆」: 记忆列表/详情/容量/写口的形状同取 main 侧零依赖真源 `core/memory-admin.ts`
//   （仅类型，打包期擦除）。筛选参数与服务端实现共用同一份定义 ⇒ 参数名不会两边各写一套。
import type {
  MemoryCapacity,
  MemoryDetail,
  MemoryListFilter,
  MemoryListResult,
  MemoryMutateResult,
  MemoryMutation,
} from '../../../src/main/core/memory-admin.js';
// zx_20261108_1 B3: IM 理解审计行的形状取 main 侧真源（仅类型，打包期擦除）。
import type { IntentAuditRow } from '../../../src/main/core/im/im-intent-audit.js';
import type { ProGate } from '../../../src/main/core/pro-gate.js';
// zx_20261005 M11: 定价形状同引 main 侧真源（`core/pricing.ts`），不手抄镜像。
import type { PricingPayload } from '../../../src/main/core/pricing.js';
// zx_20261018_2 批五: 档位对照形状同引 main 侧真源（`core/tier-catalog.ts`），不手抄镜像。
import type { TierCatalogPayload } from '../../../src/main/core/tier-catalog.js';
// zx_20261022_3 批九: 档位用量形状同引 main 真源（`core/tier-usage.ts`），不手抄镜像。
import type { TierUsagePayload } from '../../../src/main/core/tier-usage.js';
// zx_20261023_5 批五: 云端权益上屏形状同引 main IPC 真源（仅类型，打包期擦除——该文件运行期 import electron）。
import type { CloudEntitlementPayload, LicenseClaimResponse, LicensePricingPayload, ProFeatureGatePayload } from '../../../src/main/ipc/license.ipc.js';
export type { LicenseClaimResponse, LicensePricingPayload } from '../../../src/main/ipc/license.ipc.js';
// zx_20261029_2 M6: 单项 Pro 能力的键（词表只在 main 落一处；渲染层只传键名，不手抄档位判断）。
import type { ProFeature } from '../../../src/main/core/pro-gate.js';
// zx_20261108_1 B6: 产出物筛选/排序参数与 main 侧**共用同一份定义**（仅类型，打包期擦除）——
//   参数名不会两边各写一套，服务端新增筛选条件时这里跟着编译期报错。
import type { DeliverableListParams } from '../../../src/main/core/deliverable-query.js';
// zx_20261017_1 批七: 知识包预览/导出的返回形状同引 main 真源（仅类型，打包期擦除）。
import type { KnowledgeInjectionStats, ProjectKnowledgePreview } from '../../../src/main/core/project-knowledge.js';
import type { KnowledgeExportResult } from '../../../src/main/core/knowledge-export.js';
// zx_20261022_3 批七: 导入模式/结果/导入账形状同引 main 真源（仅类型，打包期擦除）。
import type {
  KnowledgeImportMode,
  KnowledgeImportRecord,
  KnowledgeImportResult,
} from '../../../src/main/core/knowledge-import.js';
// zx_20261022_3 批八: 画像视图形状同引 main IPC 真源（仅类型，打包期擦除）。
import type { KnowledgeProfileView } from '../../../src/main/ipc/knowledge.ipc.js';
// zx_20261027_3 M6a: 知识卡成效形状同引 main core 真源（仅类型，打包期擦除）。
import type { KnowledgeCardUsage } from '../../../src/main/core/knowledge-cards.js';
import type { KnowledgeTravelView } from '../../../src/main/core/knowledge-travel.js';
// zx_20261121_3 M1「用·账」：知识待办读模型（仅类型；打包期擦除）。
import type { InboxGroup, LessonItem, KnowledgeInbox } from '../../../src/main/core/knowledge-inbox.js';
// zx_20261021_3 批五: 领域包的资产/注入成效形状同引 main 真源（仅类型，打包期擦除）。
import type { DomainPackDetail, DomainPackListRow, DomainPackPayload, DomainPackStats } from '../../../src/main/core/domain-pack.js';
// zx_20261030_1 M6「荐」: 相似项目条目与 main 侧同形（IPC 只传纯数据）。
import type { SimilarProject } from '../../../src/main/core/project-similarity.js';
// zx_20261014_4 批三: 「门」（外部 AI 终端接入）的返回形状取 main 侧真源——仅类型引用，打包期擦除。
//   ⚠ 只 **type** 引 `core/external-*` 与 `ipc/external.ipc`（后者运行期 import electron ⇒ 只能类型引）。
//   能力词表**不在渲染层手抄**（第二落点会漂）：随 `external:list` 的载荷由 main 送来。
import type { PendingTerminalPublic, TerminalPublic } from '../../../src/main/core/external-terminals.js';
import type { ExternalCallRow } from '../../../src/main/core/external-calls.js';
// zx_20261106_3 B7：A2A 地址发现的待接入项形状取 main 侧真源（`agent-discovery.ts`），仅类型引用。
import type { DiscoveredAgent } from '../../../src/main/core/agent-discovery.js';
// zx_20261130_2 S7（M3）：按需拉卡的返回形状取 main 侧真源（仅类型引用，打包期擦除）。
import type { NodeProbeResult } from '../../../src/main/core/node-probe.js';
import type { DiscoveryPairResult, DiscoveryPendingPayload, ExternalListPayload, InboundStatusPayload, LanPendingPayload, TerminalBrowseStatusPayload } from '../../../src/main/ipc/external.ipc.js';
// zx_20261121_2 M3：授权边界形状取 main 纯模块真源（仅类型引用）。
import type { TerminalGrant } from '../../../src/main/core/external-grant.js';
export type { TerminalGrant };
// zx_20261017_1 批二: 审计行的形状取 main 侧词表真源（仅类型，打包期擦除）。
import type { AuditEventRow, AuditSource } from '../../../src/main/core/audit-labels.js';
// zx_20261017_1 批六: 团队共享库的条目形状与候选形状取共享真源/main core（仅类型，打包期擦除）。
import type { TeamItem, TeamItemKind } from '../../../../../packages/shared-types/src/team.js';
import type { LocalCandidates, LocalTeamItem, TeamPreview } from '../../../src/main/core/team-library.js';
// zx_20261101_2 M3: 项目节点分工的视图/写入形状取 main 侧真源（仅类型，打包期擦除）。
import type {
  ProjectNodePolicyView,
  ProjectNodeSettingInput,
} from '../../../src/main/core/project-node-policy.js';
// zx_20261106_3 B3: 项目派发模式的取值域与解析形状取 main 侧真源（仅类型，打包期擦除）。
import type {
  ProjectDispatchMode,
  ResolvedProjectDispatch,
} from '../../../src/main/core/project-dispatch-mode.js';
// zx_20261107_1 B6: 选型记录与三处落点的形状同取 main 真源（仅类型，打包期擦除）。
import type { ModelSelection } from '../../../src/main/core/model-selection.js';
import type { PinnedModel } from '../../../src/main/core/model-preference.js';

/** `project:node_policy_get` 载荷——视图 + Team 闸（与 `nodes:list` 同形同源）。 */
export interface ProjectNodePolicyPayload extends ProjectNodePolicyView {
  gate: TeamGate;
}

export type { ProjectDispatchMode, ResolvedProjectDispatch };

/** `project:dispatch_mode_get` 载荷——项目显式值 + 解析后的生效模式与人话理由。 */
export interface ProjectDispatchModePayload {
  project_mode: ProjectDispatchMode | null;
  global_mode: string;
  options: Array<{ value: ProjectDispatchMode; label: string }>;
  resolved: ResolvedProjectDispatch;
  tier: string;
  enrolled: boolean;
  online_peers: number;
  ledger_error?: string;
}

type IpcResult<T> = { data: T } | { error: { code: string; message: string } };

/** zx_20260910_1 M4: 带错误码的 IPC 错误——此前只抛 message，调用方无法区分业务码
 *  （如 ALREADY_RESPONDED 属幂等重复提交，应视同成功静默处理，而非报错提示）。 */
export class IpcError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message || code);
    this.name = 'IpcError';
    this.code = code;
  }
}

async function ipcCall<T>(channel: string, ...args: unknown[]): Promise<T> {
  if (window.electronAPI?.isElectron) {
    const result = await window.electronAPI.invoke(channel, ...args) as IpcResult<T>;
    if ('error' in result) {
      throw new IpcError(result.error.code, result.error.message);
    }
    return (result as { data: T }).data;
  }
  // 浏览器回退：HTTP fetch（开发阶段兼容）
  throw new Error('IPC not available in browser mode');
}

/**
 * zx_20260914 M0.6: 「一次用户意图」的名字——**一次表单会话生成一个**，同一会话内的重复提交共用它。
 *
 * 为何不能每次点击现生成：主进程的去重判据就是"同键即同一次意图"，键每次变则判据永不相遇；
 * 而 React 的 state 在两次同 tick 点击间来不及更新（`creating` 标志挡不住同一 tick 的第二次），
 * 故真正的兜底是"两次调用带同一个键" ⇒ 主进程查到既有行并返回它。
 */
export function newClientRequestId(): string {
  const c = globalThis.crypto as { randomUUID?: () => string } | undefined;
  return c?.randomUUID?.() ?? `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// ===== Auth =====
export const auth = {
  login: (email: string, password: string) =>
    ipcCall<{ user: Record<string, unknown>; accessToken: string; refreshToken: string }>('auth:login', { email, password }),

  register: (email: string, password: string, name: string) =>
    ipcCall<{ user: Record<string, unknown>; accessToken: string; refreshToken: string }>('auth:register', { email, password, name }),

  refresh: (refreshToken: string) =>
    ipcCall<{ accessToken: string; refreshToken: string }>('auth:refresh', { refreshToken }),
};

// ===== Project =====
/** zx_20261029_1「知」: 项目须知（IPC 边界只传纯数据，字段名与 main 侧 `ProjectBrief` 一致）。 */
export interface ProjectBriefCommand { name: string; cmd: string }
export interface ProjectBriefLayout { path: string; purpose: string }
export interface ProjectBriefData {
  summary: string;
  stack: string[];
  commands: ProjectBriefCommand[];
  entry_points: string[];
  layout: ProjectBriefLayout[];
  conventions: string[];
  gotchas: string[];
}
export interface ProjectBriefRecord {
  projectId: string;
  status: 'pending' | 'running' | 'ready' | 'failed';
  brief: ProjectBriefData | null;
  sourceHash: string;
  error: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  trigger: string;
  /** 最近一次尝试的落账时刻（成功与失败都写）。 */
  updatedAt: string;
  /** 最近一次成功生成时刻；失败重跑不改写（老库无此列时为空串）。 */
  generatedAt: string;
  /** 最近一次尝试所用的模型；选型前失败为空串。 */
  attemptModel: string;
}

export const projects = {
  list: () => ipcCall<Array<Record<string, unknown>>>('project:list'),

  get: (id: string) => ipcCall<Record<string, unknown>>('project:get', { id }),

  create: (body: {
    name: string; description?: string; cron_schedule?: string; cron_timezone?: string; working_dir?: string;
    cron_create_task?: { title?: string; description?: string }; cron_run_command?: string;
    autonomous_mode?: string; sandbox_mode?: string;
    budget?: { max_tokens_per_task?: number; max_cost_usd_per_task?: number };
    rhythm?: { activeHourStart?: number; activeHourEnd?: number; maxConcurrency?: number };
    backlog?: string[];
  }) => ipcCall<Record<string, unknown>>('project:create', body),

  update: (id: string, body: Record<string, unknown>) =>
    ipcCall<Record<string, unknown>>('project:update', { id, body }),

  // zx_20261012_3 批一: `removeDataDir` 由删除弹窗的复选框给（默认勾选 ⇒ 不传也清）；
  //   显式 `false` 才保留盘上数据目录。清的那一路只由 main 拼 `data/projects/<id>`，绝不碰 `working_dir`。
  delete: (id: string, opts?: { removeDataDir?: boolean }) =>
    ipcCall<{ id: string; deleted: boolean; dataDirRemoved?: boolean }>('project:delete', { id, removeDataDir: opts?.removeDataDir }),

  /** 删项目弹窗要如实显示"将清哪个盘" ⇒ 真实路径由 main 给（渲染层拼不出 dev/prod 两种根）。 */
  projectsDir: () => ipcCall<{ projectsDir: string }>('project:projectsDir'),

  updateStatus: (id: string, status: string) =>
    ipcCall<Record<string, unknown>>('project:updateStatus', { id, status }),

  clone: (id: string, name?: string) =>
    ipcCall<Record<string, unknown>>('project:clone', { id, name }),

  /** zx_20261029_1「知」: 读项目须知（含"仓库是否已变化"的真值，渲染层不自算指纹）。 */
  brief: (id: string) =>
    ipcCall<{ brief: ProjectBriefRecord | null; stale: boolean | null; workingDir: string }>('project:brief', { id }),

  /** 手动重跑须知（入队即返，后台作业执行；结果轮询 `brief`）。 */
  initBrief: (id: string) => ipcCall<{ accepted: boolean }>('project:initBrief', { id }),

  memories: (id: string, type?: string) =>
    ipcCall<{ list: Array<Record<string, unknown>>; counts: Array<Record<string, unknown>> }>('project:memories', { id, type }),

  milestones: (id: string) =>
    ipcCall<{ blockers: Array<Record<string, unknown>>; milestones: Array<Record<string, unknown>>; planMilestones: Array<Record<string, unknown>> }>('project:milestones', { id }),

  // zx_20260905 批5: 项目质量聚合（均质/趋势）
  qualityStats: (id: string) =>
    ipcCall<{ count: number; avg: number | null; low: number; recent: Array<Record<string, unknown>> }>('project:qualityStats', { id }),

  tensions: (id: string) =>
    ipcCall<{ tensions: Record<string, Record<string, unknown>>; configs: Record<string, Record<string, unknown>> }>('project:tensions', { id }),

  updateTension: (id: string, tensionId: string, position?: number, autoAdjust?: boolean) =>
    ipcCall<Record<string, unknown>>('project:updateTension', { id, tensionId, position, autoAdjust }),

  members: (id: string) => ipcCall<Array<Record<string, unknown>>>('project:members', { id }),

  addMember: (id: string, userId: string, role?: string) =>
    ipcCall<Array<Record<string, unknown>>>('project:addMember', { id, userId, role }),

  healthViews: (id: string) => ipcCall<Record<string, Record<string, unknown>>>('project:healthViews', { id }),

  knowledgePanorama: (id: string) => ipcCall<Record<string, unknown>>('project:knowledgePanorama', { id }),

  // zx_20261121_1 M5：项目经验账（只读；每次现算，UI 刷新即重算）
  experience: (id: string) => ipcCall<{ experience: ProjectExperience }>('project:experience', { id }),

  // zx_20261121_1 M7：采纳预算——只写项目 context_json.budget.max_tokens_per_task 一个键。
  experienceAdoptBudget: (id: string, maxTokens: number) =>
    ipcCall<{ previous: number | null; next: number }>('project:experienceAdoptBudget', { id, maxTokens }),

  // zx_20260908 M2(B1): 项目「成果交付单」凝练聚合（done里程碑→落地任务 / 已验收doc·主要成果 / 高质任务）
  // zx_20260908_1 B1: 可选 window('30'/'7'=近N天/'all') 按窗口归口(primary 为累计位)
  deliveryDigest: (id: string, window?: string) =>
    ipcCall<{
      milestonesDone: Array<Record<string, unknown>>;
      primaryDeliverables: Array<Record<string, unknown>>;
      verifiedDocs: Array<Record<string, unknown>>;
      highQualityTasks: Array<Record<string, unknown>>;
    }>('project:deliveryDigest', { id, window: window ?? 'all' }),

  // zx_20261002 M11: 项目调用记账（只读聚合）——MCP 调用 / A2A 启动 / 守护进程启动 的成败与耗时。
  //   形状取自 main 侧真源 `core/service-call-ledger.ts` 的 `ServiceCallReport`，不在此手抄镜像。
  serviceCalls: (id: string) => ipcCall<ServiceCallReport>('service-calls:project', id),

  // zx_20261101_2 M3: 项目级节点分工（谁参与/项目角色/项目权重）。
  //   视图与写入形状**取自 main 真源**（仅类型，打包期擦除）；角色下拉词表随载荷下发（渲染层不手抄第二份）。
  nodePolicy: {
    get: (projectId: string) => ipcCall<ProjectNodePolicyPayload>('project:node_policy_get', { projectId }),
    set: (projectId: string, settings: ProjectNodeSettingInput[]) =>
      ipcCall<{ ok: boolean; count: number; configured: boolean }>('project:node_policy_set', { projectId, settings }),
  },

  // zx_20261106_3 B3: 项目级派发模式（项目显式 > 全局缺省 > 有分工登记时的能力优先）。
  //   生效模式与理由由 main 解析；渲染层只显示，不自己算第二份。
  dispatchMode: {
    get: (projectId: string) => ipcCall<ProjectDispatchModePayload>('project:dispatch_mode_get', { projectId }),
    set: (projectId: string, mode: ProjectDispatchMode | null) =>
      ipcCall<{ ok: boolean; project_mode: ProjectDispatchMode | null }>('project:dispatch_mode_set', { projectId, mode }),
  },

  // zx_20261107_1 B6: 项目级模型覆盖（`context_json.model_override` 单键）。
  //   `effective` 是优先级 resume > project > default 的**裁定结果**（渲染层只显示，不自己算第二份）。
  modelOverride: {
    get: (projectId: string) => ipcCall<ProjectModelOverridePayload>('project:model_override_get', { projectId }),
    set: (projectId: string, model: string | null) =>
      ipcCall<{ ok: boolean; project_override: string | null }>('project:model_override_set', { projectId, model }),
  },
};

/** `project:model_override_get` 载荷。 */
export interface ProjectModelOverridePayload {
  project_override: string | null;
  default_model: string | null;
  effective: PinnedModel | null;
}

/** `task:model_override_get` 载荷（zx_20261217_2 S5：任务级覆盖 + 继承链现状 + 裁定生效项）。 */
export interface TaskModelOverridePayload {
  task_override: string | null;
  project_override: string | null;
  default_model: string | null;
  effective: PinnedModel | null;
}

// ===== Knowledge pack（zx_20261017_1 批七）=====
// 预览与注入同一把尺（main 侧 `previewProjectKnowledge` / `selectKnowledgeForInject`）；
// 导出仅落 JSONL，文件内 `training:false`。
export const knowledge = {
  preview: (projectId: string, archetype?: string) =>
    ipcCall<ProjectKnowledgePreview>('knowledge:preview', { projectId, archetype }),
  export: (projectId: string) =>
    ipcCall<KnowledgeExportResult>('knowledge:export', { projectId }),
  // zx_20261018_1 批七 R-66: 注入成效（真实注入行 → 归来结局），面板据此显示“注入 N 次 / 成功 M / 失败 K”。
  stats: (projectId: string) =>
    ipcCall<KnowledgeInjectionStats>('knowledge:stats', { projectId }),
  // zx_20261027_3 M6a: 知识卡 + 每张卡的结局账（注入 N / 成 M / 败 K）。
  cards: (projectId: string) =>
    ipcCall<KnowledgeCardUsage[]>('knowledge:cards', { projectId }),
  // zx_20261022_3 批七: 导入（挂 Pro 闸；拒因以 `FEATURE_REQUIRED` 原样上屏，解析错以解析码上屏）。
  import: (projectId: string, filePath: string, mode: KnowledgeImportMode) =>
    ipcCall<KnowledgeImportResult>('knowledge:import', { projectId, filePath, mode }),
  // 导入账（最近在前）——界面据此显示“上次从哪个包导了多少节”。
  imports: (projectId: string) =>
    ipcCall<KnowledgeImportRecord[]>('knowledge:imports', { projectId }),
  // zx_20261022_3 批八: 项目画像——读/手动生成刷新/启停。**不挂档位闸**（社区档照常自用）。
  profile: (projectId: string) =>
    ipcCall<KnowledgeProfileView>('knowledge:profile', { projectId }),
  profileGenerate: (projectId: string) =>
    ipcCall<KnowledgeProfileView>('knowledge:profileGenerate', { projectId }),
  profileEnabled: (projectId: string, enabled: boolean) =>
    ipcCall<KnowledgeProfileView>('knowledge:profileEnabled', { projectId, enabled }),
  // zx_20261030_1 M6「荐」: 增量水位——未吸收事件数（只读）/ 手动吸收（水位成功才前移）/ 相似项目（只展示）。
  unabsorbed: (projectId: string) =>
    ipcCall<{ count: number; lastEventId: number; lastRunAt: string; lastEventAt: string }>('knowledge:unabsorbed', { projectId }),
  absorbNow: (projectId: string) =>
    ipcCall<KnowledgeAbsorbReceipt>('knowledge:absorb-now', { projectId }),
  similarProjects: (projectId: string) =>
    ipcCall<{ projects: SimilarProject[] }>('knowledge:similar-projects', { projectId }),
  // zx_20261113_4 B2「荐」：首屏业务知识状态（画像 / 已启用包 / 待采纳建议）一次回齐。
  businessStatus: (projectId: string) =>
    ipcCall<KnowledgeBusinessStatus>('knowledge:business-status', { projectId }),
  // zx_20261122_3 M5「账·见」：知识旅行账 + 待派任务将带出什么 + 项目开关（开要 Team 闸，关永远允许）。
  travel: (projectId: string) =>
    ipcCall<KnowledgeTravelView>('knowledge:travel', { projectId }),
  dispatchPreview: (taskId: string) =>
    ipcCall<{ gate: KnowledgeTravelView['toggle']; cards: Array<{ kind: string; kindLabel: string; text: string }> }>(
      'knowledge:dispatchPreview',
      { taskId },
    ),
  setTravel: (projectId: string, enabled: boolean) =>
    ipcCall<{ enabled: boolean; readable: boolean }>('project:setKnowledgeTravel', { id: projectId, enabled }),
  // zx_20261121_3 M1「用·账」：四组知识待办（只读；每组各自可失败，读不到 ≠ 0）。
  inbox: (limit?: number) =>
    ipcCall<KnowledgeInbox>('knowledge:inbox', { limit }),
  // 某任务自己的待审经验（任务详情就地决定用）。
  forTask: (taskId: string, limit?: number) =>
    ipcCall<InboxGroup<LessonItem>>('knowledge:forTask', { taskId, limit }),
  // zx_20261125_1 批5「知·我」：项目/岗位/用户三视角只读总账（读不到 available=false，不补 0）。
  ledger: (scope: LedgerScope, id: string) =>
    ipcCall<ScopeLedger>('knowledge:ledger', { scope, id }),
  // zx_20261130_2 S3（M3）「迁」：三中心迁移候选（只读；可用性/原因原样回，不补 0）。
  migrations: (opts?: { userId?: string }) =>
    ipcCall<MigrationResult>('knowledge:migrations', opts ?? {}),
};

// ===== 用户习惯 / 旧版偏好归属（zx_20261125_1 批5）=====
// 形状取自 main 侧零依赖真源（仅类型引用，打包期擦除）；习惯只建议，不写库。

/** 只读：用户习惯建议（样本不足 ⇒ 该组缺席）。 */
export const habitSuggestions = (userId: string) =>
  ipcCall<HabitSuggestion[]>('preferences:habits', { userId });

/** 只读：旧版占位用户留下的"未归属偏好"条数。 */
export const legacyPreferenceCount = () =>
  ipcCall<{ count: number }>('preferences:legacyCount');

/** 用户确认后把旧版未归属偏好迁到当前用户（只改 `semantic ∧ project NULL` 的那一类行）。 */
export const claimLegacyPreferences = (userId: string) =>
  ipcCall<{ claimed: number }>('preferences:claimLegacyDefault', { userId });

/** 手动吸收回执（与 main 侧 `knowledge:absorb-now` 返回同形；数如实上屏）。 */
export interface KnowledgeAbsorbReceipt {
  absorbedEvents: number;
  sections: number;
  cards: number;
  candidatePackId: string | null;
  remaining: number;
}

// ===== Domain pack（zx_20261021_3 批五）=====
// 生成/启用挂 Pro 闸（拒因原样以 `FEATURE_REQUIRED` 上屏）；撤销不挂闸；导入≠启用。
export const packs = {
  list: (projectId?: string) =>
    ipcCall<{ packs: DomainPackListRow[] }>('packs:list', { projectId }),
  derive: (projectId: string, opts: { name?: string; description?: string } = {}) =>
    ipcCall<{ id: string; pack: DomainPackPayload }>('packs:derive', { projectId, ...opts }),
  apply: (projectId: string, packId: string) =>
    ipcCall<{ applied: boolean; already: boolean }>('packs:apply', { projectId, packId }),
  // 撤销**永不挂闸**——`FEATURE_REQUIRED` 只可能来自 apply/derive。
  unapply: (projectId: string, packId: string) =>
    ipcCall<{ removed: boolean }>('packs:unapply', { projectId, packId }),
  stats: (projectId: string) => ipcCall<DomainPackStats>('packs:stats', { projectId }),
  // zx_20261113_5 M3「口」：单包详情（只读；看不是启用，不挂 Pro 闸）。
  detail: (packId: string) => ipcCall<DomainPackDetail>('packs:detail', { packId }),
  // zx_20261030_1 M6「荐」: 系统建议的候选包（未启用、可拒绝）与「忽略」。
  suggested: (projectId: string) =>
    ipcCall<{ packs: DomainPackListRow[] }>('packs:suggested', { projectId }),
  dismiss: (packId: string) =>
    ipcCall<{ dismissed: boolean }>('packs:dismiss', { packId }),
  // zx_20261115_3 M5：按任务题面命中的候选包建议（只读；≤2 条；0 命中为空数组）。
  suggestForTask: (projectId: string, taskText: string, limit?: number) =>
    ipcCall<{ packs: Array<{ id: string; name: string; hits: string[] }> }>('packs:suggestForTask', { projectId, taskText, limit }),
};

// ===== 岗位（zx_20261112_1 B1）=====
// 形状取 main 侧真源 `core/positions.ts`（仅类型，打包期擦除）；渲染层不手抄第二份。
export type { Position, PositionListRow, PositionDetail, PositionLesson, PositionProfile, PositionProjectBinding, PositionSuggestion } from '../../../src/main/core/positions.js';
export type { PositionSkill, PositionSkillStatus } from '../../../src/main/core/position-skill-meta.js';
import type {
  Position,
  PositionDetail,
  PositionListRow,
  PositionLesson,
  PositionLessonPromoteTarget,
  PositionProfile,
  PositionProjectBinding,
  PositionSuggestion,
  ProjectPositionBoardRow,
} from '../../../src/main/core/positions.js';
import type { PositionSkill } from '../../../src/main/core/position-skill-meta.js';

export interface PositionWriteBody {
  name: string;
  category?: string;
  description?: string;
  skills?: string[];
  rules?: string[];
  knowledge?: string[];
  /** zx_20261115_1 M1：岗位执行的硬件约束（空数组＝沿用默认面）。 */
  tools?: string[];
  mcp?: string[];
  /** 空串＝继承项目沙箱档；只能调严（strict > workspace > off）。 */
  sandboxScope?: '' | 'strict' | 'workspace' | 'off';
  /** false ⇒ 该岗位的任务不出本机。 */
  participate?: boolean;
  enabled?: boolean;
}

// zx_20261120_1 M9：运维概览——形状取 main 侧真源（仅类型，打包期擦除）。
export type { OpsOverview } from '../../../src/main/core/ops-overview.js';
import type { OpsOverview } from '../../../src/main/core/ops-overview.js';

export const ops = {
  overview: () => ipcCall<OpsOverview>('ops:overview'),
};

// zx_20261215_2 S2（主线一·定时任务）：定时计划管理面——形状取 main 侧真源（仅类型，打包期擦除）。
export type { ScheduleView, ScheduleCreateInput, ScheduleUpdatePatch } from '../../../src/main/core/schedule-store.js';
import type { ScheduleView, ScheduleCreateInput, ScheduleUpdatePatch } from '../../../src/main/core/schedule-store.js';

/** 定时计划管理面（四个 IPC：`schedule:list/create/toggle/delete`，与 main 侧 schedule.ipc.ts 一一对应）。 */
export const schedules = {
  list: () => ipcCall<{ items: ScheduleView[] }>('schedule:list'),
  create: (input: ScheduleCreateInput) => ipcCall<{ item: ScheduleView }>('schedule:create', input),
  toggle: (id: string, enabled?: boolean) => ipcCall<{ item: ScheduleView }>('schedule:toggle', id, enabled),
  update: (id: string, patch: ScheduleUpdatePatch) => ipcCall<{ item: ScheduleView }>('schedule:update', id, patch),
  remove: (id: string) => ipcCall<{ ok: boolean; id: string }>('schedule:delete', id),
};

// zx_20261204_11 A「放」：首屏三行预检的**本机生效口径**（只读）。
//   形状取 main 侧真源（仅类型引用，打包期擦除）；两键未落库时主进程用引擎缺省补足并标 source。
export type { PrecheckLimits } from '../../../src/main/core/precheck-limits.js';
import type { PrecheckLimits } from '../../../src/main/core/precheck-limits.js';

// zx_20261120_1 M3：岗位例行——形状取 main 侧真源（仅类型，打包期擦除）。
export type { RoutineListRow, RoutineSuggestion, RoutineBoard } from '../../../src/main/core/position-routines.js';
import type { RoutineListRow, RoutineSuggestion, RoutineBoard } from '../../../src/main/core/position-routines.js';

export interface RoutineWriteBody {
  position_id?: string;
  project_id?: string;
  name?: string;
  cron?: string;
  timezone?: string;
  title?: string;
  description?: string;
  acceptance_criteria?: string;
  priority?: number;
  enabled?: boolean;
}

export const positionRoutines = {
  list: (filter?: { positionId?: string; projectId?: string; enabledOnly?: boolean }) =>
    ipcCall<{ routines: RoutineListRow[] }>('positionRoutine:list', filter ?? {}),
  create: (body: RoutineWriteBody) => ipcCall<{ id: string }>('positionRoutine:create', body),
  update: (id: string, body: RoutineWriteBody) => ipcCall<{ id: string }>('positionRoutine:update', { id, ...body }),
  remove: (id: string) => ipcCall<{ deleted: boolean }>('positionRoutine:delete', { id }),
  runNow: (id: string) =>
    ipcCall<{ ok: boolean; taskId: string; runId: string; skipped: string | null; reason: string }>('positionRoutine:runNow', { id }),
  suggestions: (positionId: string, projectId: string, days?: number) =>
    ipcCall<{ suggestions: RoutineSuggestion[] }>('positionRoutine:suggestions', { positionId, projectId, days }),
  board: (positionId: string, projectId?: string, days?: number) =>
    ipcCall<RoutineBoard>('positionRoutine:board', { positionId, projectId, days }),
};

/** zx_20261129_4 乙：岗位覆盖读模型（读不到 ≠ 0：该格为 null，界面写「未采集」）。 */
export interface PositionCoverageView {
  tasks: { total: number | null; withPosition: number | null; completedWithPosition: number | null };
  bySource: Record<string, number> | null;
  suggestions: { pendingAdopt: number | null };
  lessons: { accepted: number | null; pending: number | null; freshness: Record<string, number> | null };
  skills: { draft: number | null; approved: number | null };
  positions: { total: number | null; enabled: number | null };
}

export const positions = {
  list: () => ipcCall<{ positions: PositionListRow[] }>('positions:list'),
  coverage: () => ipcCall<PositionCoverageView>('positions:coverage'),
  get: (id: string) => ipcCall<PositionDetail>('positions:get', { id }),
  // zx_20261202_5 S5：岗位能力卡 v2（只读）。
  card: (id: string) => ipcCall<{ card: unknown; validation: { ok: boolean; missing: string[]; errors: string[]; unverifiable: string[] } }>('positions:card', { id }),
  create: (body: PositionWriteBody) => ipcCall<{ position: Position }>('positions:create', body),
  update: (id: string, body: PositionWriteBody) =>
    ipcCall<{ position: Position }>('positions:update', { ...body, id }),
  // zx_20261202_5 S5：能力卡 v2 最小写口（duties / approvalChain；其余字段只读）。
  updateCard: (id: string, body: { duties?: string[] | string; approvalChain?: unknown[] | string }) =>
    ipcCall<{ position: Position }>('positions:updateCard', { id, ...body }),
  toggle: (id: string, enabled: boolean) =>
    ipcCall<{ position: Position }>('positions:toggle', { id, enabled }),
  remove: (id: string) =>
    ipcCall<{ deleted: boolean; unboundProjects: number; keptLessons: number }>('positions:delete', { id }),
  projectToggle: (positionId: string, projectId: string, enabled: boolean) =>
    ipcCall<{ projects: PositionProjectBinding[] }>('positions:projectToggle', { positionId, projectId, enabled }),
  // zx_20261112_1 B2「任」: 本项目可指派岗位（岗位启用 ∧ 项目绑定启用）——建单下拉 / 派活共用。
  forProject: (projectId: string) => ipcCall<{ positions: Position[]; defaultId?: string | null }>('positions:forProject', { projectId }),
  // zx_20261113_1 B1「联」: 项目详情岗位卡——含未启用项 × 绑定态 × 本项目任务数 × 待审候选，计数由 main 一次取齐。
  projectBoard: (projectId: string) =>
    ipcCall<{ positions: ProjectPositionBoardRow[] }>('positions:projectBoard', { projectId }),
  // zx_20261113_1 B5「像」: 岗位画像——任务/验收/经验/注入账，一处派生。
  profile: (id: string) => ipcCall<PositionProfile>('positions:profile', { id }),
  // zx_20261124_2「岗·单」：任务文本 → 岗位候选（只读；不写库、不自动派岗）。
  suggest: (projectId: string, title: string, description?: string) =>
    ipcCall<{ suggestions: PositionSuggestion[] }>('positions:suggest', { projectId, title, description }),
  // zx_20261128_2 B2：DSP-6 建议采纳闭环的**界面入口**——只动指定任务（写 position_id + manual_adopt）。
  adoptSuggestion: (taskId: string, positionId: string) =>
    ipcCall<{ ok: boolean }>('positions:adoptSuggestion', { taskId, positionId }),
  // zx_20261113_1 B6「商」: 岗位知识包导出/导入（Pro 闸在 main；文件对话框也在 main）。
  exportPackage: (id: string) =>
    ipcCall<{ cancelled: boolean; path?: string; lessons?: number }>('positions:export', { id }),
  importPackage: (mode: 'merge' | 'replace' = 'merge') =>
    ipcCall<{ cancelled: boolean; position?: Position; created?: boolean; mode?: string; addedSections?: number; addedLessons?: number; skippedLessons?: number }>('positions:import', { mode }),
  lessons: (positionId: string) => ipcCall<{ lessons: PositionLesson[] }>('positions:lessons', { positionId }),
  decideLesson: (id: string, decision: 'accepted' | 'rejected', by?: string) =>
    ipcCall<{ lesson: PositionLesson }>('positions:decideLesson', { id, decision, by }),
  // zx_20261113_2 M17：编辑经验（缩短后再晋升）。
  updateLesson: (id: string, content: string) =>
    ipcCall<{ lesson: PositionLesson }>('positions:updateLesson', { id, content }),
  // zx_20261120_3 M3：经验生命周期（适用条件/复验/退役/替代）。
  lessonLifecycle: (input: { id: string; action: 'applies' | 'verify' | 'retire' | 'unretire' | 'supersede' | 'unsupersede'; appliesTo?: string; reason?: string; byId?: string }) =>
    ipcCall<{ ok: boolean }>('positions:lessonLifecycle', input),
  // zx_20261120_3 M5：项目知识 → 岗位候选（只落 pending）。
  captureProjectKnowledge: (input: { projectId: string; positionId: string; section: string; content: string; sourceRef?: string }) =>
    ipcCall<{ ok: boolean; created: boolean; lessonId: string }>('positions:captureProjectKnowledge', input),
  // zx_20261120_3 M4/M6：可调用岗位技能。
  // zx_20261210_1 S2：技能执行侧反馈统计与技能账**同管道**返回（此前只返回 skills，UI 未收）。
  skills: (positionId: string, status?: 'draft' | 'approved' | 'rejected') =>
    ipcCall<{
      skills: PositionSkill[];
      feedbackStats?: Array<{
        name: string; scope: 'position' | 'project'; status: string;
        useCount: number; lastUsedAt: string; feedbackCount: number; lastFeedbackAt: string;
      }>;
    }>('positions:skills', { positionId, status }),
  skillCreate: (input: { positionId: string; name: string; description?: string; steps: string[]; sourceLessonId?: string }) =>
    ipcCall<{ skill: PositionSkill }>('positions:skillCreate', input),
  skillDecide: (id: string, decision: 'approved' | 'rejected') =>
    ipcCall<{ skill: PositionSkill }>('positions:skillDecide', { id, decision }),
  // zx_20261120_3 M8：岗位注入预演（只读，与执行期同一构造）。
  injectPreview: (positionId: string, query: string) =>
    ipcCall<{ text: string; items: Array<{ kind: string; refId: string; chars: number; preview: string }>; chars: number }>('positions:injectPreview', { positionId, query }),
  // zx_20261113_1 B4「晋」: 已采纳的可迁移经验晋升到岗位四段之一 / 撤回。
  promoteLesson: (id: string, target: PositionLessonPromoteTarget) =>
    ipcCall<{ position: Position; lesson: PositionLesson }>('positions:promoteLesson', { id, target }),
  // zx_20261126_2 B1：批量晋升（逐条独立、部分成功如实汇总；`ids` 上限 50）。
  promoteLessons: (ids: string[], target: PositionLessonPromoteTarget) =>
    ipcCall<{
      results: Array<{ id: string; ok: boolean; code?: string; message?: string }>;
      promoted: number;
      skipped: number;
      position: Position | null;
    }>('positions:promoteLessons', { ids, target }),
  unpromoteLesson: (id: string) =>
    ipcCall<{ position: Position; lesson: PositionLesson }>('positions:unpromoteLesson', { id }),
};

// ===== Task =====
/** zx_20261203_4 S4：统一任务选择器读口（落地任务 / 关联方案共用）。 */
export interface TaskPickerRow {
  id: string;
  title: string;
  status: string;
  parent_task_id: string | null;
  updated_at: string;
  source: string;
  milestone_count: number;
}
export const taskPicker = {
  list: (projectId: string, mode: 'landing' | 'plan', q?: string) =>
    ipcCall<{ rows: TaskPickerRow[]; total: number; truncated: boolean }>('plan:taskPicker', { projectId, mode, q }),
};

export const tasks = {
  // zx_20261018_3 批五「显」: 真分页——返回 `{ rows, total, limit, offset }`（缺省页大小由 main 侧
  //   `resolvePage` 夹取：100/硬上限 500）。`total` 是全量口径，界面据此写"已加载 K / 共 M"。
  list: (projectId: string, page?: { limit?: number; offset?: number }) =>
    ipcCall<{ rows: Array<Record<string, unknown>>; total: number; limit: number; offset: number }>('task:list', { projectId, ...page }),

  // 确需"本项目全部任务"的调用点（详情页的父/前置标题、建单的父任务候选）按页取完——
  //   每次 IPC 都受硬上限约束，不在**一次**调用里把整表拉满。
  listAll: async (projectId: string): Promise<Array<Record<string, unknown>>> => {
    const all: Array<Record<string, unknown>> = [];
    for (;;) {
      const r = await tasks.list(projectId, { limit: 500, offset: all.length });
      const rows = Array.isArray(r.rows) ? r.rows : [];
      all.push(...rows);
      if (rows.length === 0 || all.length >= (Number(r.total) || 0)) break;
    }
    return all;
  },

  // zx_20261213_4 B2（F1）：只读选型记录（执行期首屏 chip 实时刷新口；不整页重拉）。
  modelSelection: (id: string) =>
    ipcCall<{ modelSelection: ModelSelection | null }>('task:modelSelection', { id }),

  // zx_20261217_2 S5：任务级模型覆盖（`wa_tasks.context_json.model_override` 单键，第三级覆盖）。
  //   `effective` 是优先级 resume > task > project > default 的**裁定结果**（渲染层只显示，不自己算第二份）。
  modelOverride: {
    get: (taskId: string) => ipcCall<TaskModelOverridePayload>('task:model_override_get', { taskId }),
    set: (taskId: string, model: string | null) =>
      ipcCall<{ ok: boolean; task_override: string | null }>('task:model_override_set', { taskId, model }),
  },

  // zx_20260930 M4-2: 对话与成果各自分页。`*Total` 是**服务端全量口径**（与当页明细同集合、同范围真源），
  //   页面据此写"已加载 K / 共 M"并决定是否出「加载更多」——不得用当页长度冒充总数。
  get: (id: string, page?: { convLimit?: number; convOffset?: number; delivLimit?: number; delivOffset?: number }) =>
    ipcCall<{
      task: Record<string, unknown>;
      conversations: Array<Record<string, unknown>>;
      conversationsTotal?: number;
      deliverables: Array<Record<string, unknown>>;
      deliverablesTotal?: number;
      /** zx_20261115_3 M2「归」：本任务树写过、但登记不在本树内的文件（归属/贡献两栏的另一栏）。 */
      claimedArtifacts?: Array<{
        path: string | null;
        name: string;
        ownerTaskId: string | null;
        claimedByTaskId: string | null;
        deliverableId: string | null;
        exists: boolean;
      }>;
      /** zx_20261115_3 M2：0 产出时的人话解释（不是"没有产出" / 不是"读不到"）。 */
      artifactsNote?: string;
      /** zx_20261107_1 B6：本次执行的选型记录（旧任务无此键 ⇒ `null`）。 */
      modelSelection?: ModelSelection | null;
      /**
       * zx_20261110_2 B3/B7：执行态派生量（`live/queued/ghost/idle/terminal`）与最后进展。
       * 派生量不入库——一秒就变，落库即陈旧；读不到时 main 如实给 `null`（页面按"未知"画）。
       */
      execState?: { state: string; reason: string } | null;
      lastProgressAt?: string | null;
      stuckMs?: number | null;
      pendingJobAgeMs?: number | null;
      /** zx_20261112_1 B2「任」：指派岗位（id/name/enabled）；未指派或岗位已删 ⇒ `null`。 */
      position?: { id: string; name: string; enabled: boolean } | null;
      /** zx_20261112_2 B1：「这次建单到底派没派、为什么」——旧任务无此键 ⇒ `null`。 */
      dispatchDecision?: { attempted: boolean; ok: boolean; reason: string; label: string; nodeId?: string; at: string } | null;
    }>('task:get', { id, ...page }),

  /**
   * zx_20261110_2 B7：幽灵态的**唯一出口**——释放该任务的全部在途键与残留执行作业，退回队列并重新派发。
   * 服务端二次校验：只有 `execState === 'ghost'` 才放行（其余回 `INVALID_STATE` 并附当前态）。
   */
  releaseAndRequeue: (id: string) =>
    ipcCall<{ id: string; status: string; released: number; aborted: boolean; execState: { state: string; reason: string } | null }>(
      'task:releaseAndRequeue', { id },
    ),

  /** zx_20261023_5 批一：任务详情「派单理由」三行（与真派同一把尺）。 */
  dispatchReason: (id: string) => ipcCall<DispatchReasonView>('task:dispatchReason', { id }),

  // zx_20260907 M3(D2 复核补): parentTaskId 可选——同项目指定父任务，打通 GUI 手工构造父子链
  // zx_20260909_1 M4(Z1): planTaskId 可选——新建即关联"方案(规划)"(创建即落 ctx.scheme_ref, 先于动工)
  // zx_20260914 M0.6: clientRequestId 可选——**一次表单提交 = 一个键**，main 侧据此幂等去重（双击不再建两份）。
  // zx_20261013_1 批二(K7): attachmentPaths 可选——建任务时就把本地件挂上（main 侧落盘并写 `context_json.attachments`）。
  // zx_20261112_1 B2「任」: positionId 可选——建单即指派岗位（main 侧先验「岗位启用 ∧ 项目绑定启用」）。
  // zx_20261217_2 S6: contract 增 `model_override` —— 建单即写任务级模型覆盖（`context_json.model_override` 单键，
  //   与 INSERT 同一段同步代码；选「自动」则不传该键 ⇒ 不写覆盖）。
  create: (projectId: string, title: string, description?: string, priority?: number, acceptance_criteria?: string, parentTaskId?: string, planTaskId?: string, clientRequestId?: string, attachmentPaths?: string[], positionId?: string, positionExplicit?: boolean, contract?: { deadline_at?: string; permission_scope?: string; deliverable_format?: string; depends_on?: string; model_override?: string }) =>
    ipcCall<Record<string, unknown>>('task:create', { projectId, title, description, priority, acceptance_criteria, parent_task_id: parentTaskId, plan_task_id: planTaskId, client_request_id: clientRequestId, attachment_paths: attachmentPaths, positionId, position_explicit: positionExplicit, ...(contract ?? {}) }),

  // zx_20261105_1 M7: 判据候选（只读）——建单弹窗实时预览，人点「采用」后才经 `update` 入列。
  suggestCriteria: (title: string, description?: string) =>
    ipcCall<string[]>('task:suggestCriteria', { title, description }),

  // zx_20261105_1 M9: 已归档任务的「以原题面新建」草稿——服务端读原行生成（只读，不改原任务）。
  archiveDraft: (id: string) =>
    ipcCall<{ sourceTaskId: string; projectId: string; title: string; description: string; acceptance_criteria: string; parent_task_id: string | null }>('task:archiveDraft', { id }),

  // zx_20261013_1 批二(K7): 给已存在的任务挂本地件（详情页「挂附件」）。逐件独立成败，如实回执。
  attachFiles: (id: string, filePaths: string[]) =>
    ipcCall<{ imported: number; failures: Array<{ filePath: string; error: string }> }>('task:attachFiles', { id, filePaths }),

  // zx_20261127_2 B4：completed 若遇未豁免验收，main 回 ACCEPTANCE_UNMET；确认后带 confirmUnmet 重试。
  updateStatus: (id: string, status: string, opts?: { confirmUnmet?: boolean }) =>
    ipcCall<{ id: string; status: string }>('task:updateStatus', { id, status, ...(opts?.confirmUnmet ? { confirmUnmet: true } : {}) }),

  // zx_20261118_2 M5「豁」：用户逐条豁免验收（GUI 用户裁定；agent 工具无此路）。
  //   只写豁免账与完成凭据，不自动改状态——是否收口仍由用户点「标记完成」。
  waiveAcceptance: (id: string, criteria: string[], reason: string) =>
    ipcCall<{ id: string; waived: string[]; waivedTotal: number; at: string }>('task:waiveAcceptance', { id, criteria, reason }),

  // zx_20261208_6 S1-3：对 completed/paused/failed 任务重新判卷（用当前判据重跑同一判卷器）。
  rejudge: (id: string) =>
    ipcCall<{ id: string; verified: boolean; criteria_total: number; passed_total: number; reason: string | null }>('task:rejudge', { id }),

  // zx_20261012_2 批二: 归档（放弃）——独立动作（弃 ≠ 败）。main 侧走唯一写手 `archiveTask`。
  archive: (id: string, reason?: string) =>
    ipcCall<{ id: string; status: string }>('task:archive', { id, reason }),

  retry: (id: string) => ipcCall<{ id: string; status: string }>('task:retry', { id }),

  resume: (id: string, reply?: string) => ipcCall<{ id: string; status: string }>('task:resume', { id, reply }),

  respond: (id: string, decision: 'allow' | 'deny' | 'option', value?: string) =>
    ipcCall<{ id: string; status: string; resumed?: boolean; rejected?: boolean }>('task:respond', { id, decision, value }),

  interrupt: (id: string) => ipcCall<Record<string, unknown>>('task:interrupt', { id }),

  inject: (id: string, text: string) => ipcCall<{ id: string; status: string; injected?: boolean }>('task:inject', { id, text }),

  // zx_20261027_2: 删除返回的是整棵子树（含根），`deletedIds` 为实际删净的任务 id。
  delete: (id: string) => ipcCall<{ id: string; deleted: boolean; deletedIds?: string[] }>('task:delete', { id }),

  update: (id: string, body: { title?: string; description?: string; priority?: number; acceptance_criteria?: string; depends_on?: string; positionId?: string; permission_scope?: string }) =>
    ipcCall<Record<string, unknown>>('task:update', { id, ...body }),

  context: (id: string, context?: Record<string, unknown>) =>
    ipcCall<Record<string, unknown>>('task:context', context ? { id, context } : { id }),

  events: (id: string) => ipcCall<Array<Record<string, unknown>>>('task:events', { id }),

  similar: (id: string, projectId: string) =>
    ipcCall<Array<Record<string, unknown>>>('task:similar', { id, projectId }),

  templates: () => ipcCall<Array<Record<string, unknown>>>('task:templates'),
};

// ===== IM =====
export const im = {
  channels: () => ipcCall<Array<Record<string, unknown>>>('im:channels'),

  createChannel: (channel_type: string, name?: string, config?: Record<string, string>) =>
    ipcCall<Record<string, unknown>>('im:createChannel', { channel_type, name, config }),

  updateChannel: (id: string, body: Record<string, unknown>) =>
    ipcCall<Record<string, unknown>>('im:updateChannel', { id, body }),

  startChannel: (id: string) => ipcCall<{ id: string; status: string }>('im:startChannel', { id }),

  stopChannel: (id: string) => ipcCall<{ id: string; status: string }>('im:stopChannel', { id }),

  // zx_20260911_5 M2-3: offset 用于「加载更多」(main 侧 LIMIT 50 OFFSET n)
  // zx_20260912 M2-4: 改 rowid 游标 `beforeSeq`(已加载最旧行的 seq)——OFFSET 会随实时插入整体位移而重/漏。
  // zx_20260913 M1-5: 补 q(搜索 message_json)/direction(方向筛选)——服务端过滤, 与游标/offset 同一 WHERE。
  conversations: (channelId: string, opts?: { offset?: number; beforeSeq?: number; q?: string; direction?: string }) =>
    ipcCall<Array<Record<string, unknown>>>('im:conversations', { channelId, ...opts }),

  // zx_20261108_1 B3: 入站「理解结果」的审计只读口——每条消息的 intent/route/理由与关联任务。
  //   锁定档位 ⇒ `TEAM_REQUIRED`（main 侧先判闸、不查库），界面据此如实提示升级，不显示空表。
  intentAudit: (opts?: { channelId?: string; limit?: number; offset?: number }) =>
    ipcCall<{ rows: IntentAuditRow[]; total: number }>('im:intentAudit', opts),
  // 导出（Team `audit_export` 闸）：main 写 `<dataDir>/exports/im-intent-*.csv`，回落盘路径与行数。
  intentAuditExport: (opts?: { channelId?: string }) =>
    ipcCall<{ savedTo: string; rows: number }>('im:intentAuditExport', opts),

  // zx_20260914 M1-1: **手工回话**——界面第一次能自己说一句。此前只能「看」(`conversations`)，
  //   或「重发别人的话」(`im:resend` 认 convId)，"回得了话"缺最后一环。
  //   失败按错误码抛出（`IpcError.code`）：NO_CONTENT/BAD_REQUEST/NOT_FOUND/TOO_LONG/NO_ADAPTER/SEND_FAILED，
  //   `SEND_FAILED` 的真因原文即 message，界面直接上屏（不吞成"发送失败"三个字）。
  send: (channelId: string, externalUserId: string, text: string) =>
    ipcCall<{ sent: true; note?: string }>('im:send', { channelId, externalUserId, text }),

  // zx_20260930 M1: **手工发件**——与 `send` 同形。失败按错误码抛出（`IpcError.code`）：
  //   NO_CONTENT/BAD_REQUEST/FILE_NOT_FOUND/NOT_FOUND/NO_ADAPTER/**UNSUPPORTED_MEDIA**/SEND_FAILED，
  //   真因原文即 message，界面直接上屏（不吞成"发送失败"四个字）。
  sendMedia: (channelId: string, externalUserId: string, filePath: string, name?: string) =>
    ipcCall<{ sent: true }>('im:sendMedia', { channelId, externalUserId, filePath, name }),

  // zx_20260930 M1: **只读**取件——「显形」的取字节那一步。
  //   失败按错误码抛出：NO_PATH/URL/NOT_ABSOLUTE/OUT_OF_ROOT/MISSING/OVERSIZE/UNSUPPORTED。
  //   界面据此**退回"件名+大小+打开"**（不认识就如实说不认识，不给一个加载不出来的控件）。
  mediaRead: (filePath: string) =>
    ipcCall<{ kind: 'image' | 'audio' | 'video'; mime: string; size: number; dataUrl: string }>('im:mediaRead', { filePath }),

  // 「打开」「另存」——同为只读出口，越界一律如实拒（理由码同上 + OPEN_FAILED/COPY_FAILED）。
  mediaOpen: (filePath: string) => ipcCall<{ ok: true }>('im:mediaOpen', { filePath }),

  // 「用户取消」不抛错（main 走 `data`）——取消是一次取舍结果，不是失败。
  mediaSave: (filePath: string, name?: string) =>
    ipcCall<{ saved: boolean; cancelled?: true; savedTo?: string }>('im:mediaSave', { filePath, name }),

  // zx_20260914 M1-3: **只读**未读（导航红点取初值）——与 `markRead` 同源同形、恒等，
  //   但**不写库**。未读只在 main 算一次，界面不自己记账（方案①"本地自增"已证有竞态）。
  unread: () => ipcCall<{ unread: number }>('im:unread'),

  // zx_20261003 M12: **逐渠道**未读（渠道行红点）——同为只读；未读账 main 一处算，界面不自算。
  unreadByChannel: () => ipcCall<{ byChannel: Record<string, number> }>('im:unreadByChannel'),

  // zx_20260912 M2-3: 「确实在看 IM」→ 未读归零（托盘角标唯一真源）
  // zx_20261002 M2: 传 `channelId` 只清**该渠道**；不传 = 全部已读。界面不自算未读，只报"在看哪条"。
  markRead: (channelId?: string) => ipcCall<{ unread: number }>('im:markRead', channelId),

  deleteChannel: (id: string) => ipcCall<{ id: string; deleted: boolean }>('im:deleteChannel', { id }),
};

// ===== 导航徽标（S2 / zx_20261208_4 §5）=====
/**
 * 导航徽标四数——**只取不自算**：真值只在 main 的 `core/nav-badges.ts`（唯一计数真源）；
 * 本处是「初值自取」那一眼（启动首推可能早于本进程订阅，那时窗口还没建好）。
 * 之后的变化一律经 `nav.badges` 事件推来，`AppLayout` 只 `setState`。
 */
export const nav = {
  badges: () => ipcCall<NavBadges>('nav:badges'),
};

// ===== Admin =====
export const admin = {
  health: () => ipcCall<Record<string, unknown>>('admin:health'),

  stats: () => ipcCall<Record<string, unknown>>('admin:stats'),

  users: () => ipcCall<Array<Record<string, unknown>>>('admin:users'),

  // zx_20261108_1 B4: 服务端筛选（关键词 FTS/LIKE、来源、时刻、项目、类型）+ 分页。
  //   入参即 main 侧 `MemoryListFilter` 本身——参数名与服务端实现同源，不在渲染层另起一套。
  memories: (filters: MemoryListFilter = {}) =>
    ipcCall<MemoryListResult>('admin:memories', filters),

  /** 单条详情：来源 / 项目 / 注入历史与 ROI / 人工改账历史。 */
  memoryDetail: (id: string) => ipcCall<MemoryDetail>('admin:memoryDetail', id),

  /** 人工写口：新增 / 修订 / 遗忘（成功一律落审计）。 */
  memoryMutate: (input: MemoryMutation) => ipcCall<MemoryMutateResult>('admin:memoryMutate', input),

  /** 容量与索引健康（只读）。 */
  memoryCapacity: () => ipcCall<MemoryCapacity>('admin:memoryCapacity'),

  deleteMemory: (id: string) => ipcCall<{ id: string; deleted: boolean }>('admin:deleteMemory', id),

  downweightMemory: (id: string) => ipcCall<{ id: string; downweighted: boolean }>('admin:downweightMemory', id),

  memoryHealth: (projectId?: string) =>
    ipcCall<{ total: number; typeCounts: Record<string, number>; avgConfidence: number; conflictCount: number; exemplarCount: number; prospectCount: number; draftCount: number; tripleCount: number }>('admin:memoryHealth', { projectId }),

  // zx_20261018_3 批一: 注入账的读者（注入 ≠ 主动引用，两本账各自可见）。
  memoryInjectionStats: (projectId?: string) =>
    ipcCall<{ injected: number; distinctMemories: number; usedTimes: number; completed: number; failed: number; pending: number; charsInjected: number; hitRate: number; failedShare: number; wasteChars: number }>('memory:injectionStats', { projectId }),

  // zx_20261107_1 B4: 注入 ROI——来源合计全档可看；每任务明细由 Team「审计视图」闸决定是否解锁。
  injectionRoi: (projectId?: string, limit?: number) =>
    ipcCall<InjectionRoiView>('memory:injectionRoi', { projectId, limit }),

  markExemplar: (id: string) => ipcCall<{ id: string; marked: boolean }>('admin:markExemplar', id),

  // zx_20261012_1 批一（M29）: 记忆子系统失败计数快照（如实的排障口径）。**无 GUI 卡片**——供排障/诊断直取。
  memoryFailures: () => ipcCall<{ failures: Record<string, number> }>('memory:failures'),

  // zx_20260924_1 M6（F7）: 自省两本账（架构简化审查报表 / 自愈日志）由 admin:diagnostics 一并带出。
  //   此前这里的泛型没列这两字段，渲染层只能用 `as unknown as` 绕开——类型陈旧被强转掩盖住了。
  diagnostics: () =>
    ipcCall<{
      invariants: Array<Record<string, unknown>>;
      toolStats: Array<Record<string, unknown>>;
      failureClusters: Array<Record<string, unknown>>;
      simplification: SimplificationReport | null;
      selfHealing: HealingRecord[];
      // zx_20261016_3 批四（M34）：自产提案台账并进本唯一诊断出口（与上两本账同源）。
      proposals: SelfEvolveProposal[];
    }>('admin:diagnostics'),

  repairInvariant: (name: string, ids?: string[]) =>
    ipcCall<{ name: string; repaired: number; detail: string }>('admin:repairInvariant', { name, ids }),

  // zx_20261016_3 批四（M34）：自产提案的**人工闸**（approve / reject / rollback）。
  //   ⚠ 只此一途——引擎侧**没有**任何定时/自动应用路径（红线：绝不自动改源码）。
  // S8（方案 §3.2）：approve 可带 `counterEvidence`（当场补写反例）；不带且该提案须带反例时，
  //   主进程会**拒批并回「缺反例：…」**——界面如实显示这条原因，不假装已办。
  selfEvolveDecide: (id: string, decision: ProposalDecision, by?: string, counterEvidence?: string) =>
    ipcCall<{ id: string; status: string; detail: string }>('selfEvolve:decide', { id, decision, by, counterEvidence }),

  // 决策动作词表**取自 main 侧真源**（不在此手抄一份会漂的镜像；`self-evolve.ts` 为零运行期 import 模块）。
  selfEvolveDecisions: PROPOSAL_DECISIONS,

  /**
   * zx_20261208_4 S4「效能上屏」：自进化台账 + 效能判定 + 退役建议（**只读**，一次取全）。
   *
   * 口径：`impact` 原样是 `proposalImpact()` 的结果（不改判定、不重算）；`insufficient` 带 `reason`，
   * 界面必须显示「证据不足」而不是 0 / "—"。`retire` 仅「已隔离 / 已退役」行有值，是**建议**
   * （`eligible` 为真才可在界面点确认；点了之后走 `selfEvolveRetire` 这道人闸）。
   */
  selfEvolveImpact: (limit?: number) =>
    ipcCall<{
      items: SelfEvolveImpactRow[];
      summary: SelfEvolveImpactSummary | null;
      summaryError: string;
      retireScan: { scanned: number; candidates: number; error: string };
    }>('selfEvolve:impact', { limit }),

  /**
   * zx_20261208_4 S4「退役终态」的**人闸**：`confirm` 必须显式为 `true`（界面先弹一次确认）。
   * 不带确认 ⇒ 主进程拒（`needs_human_confirm` / `not_eligible:<因由>`），状态原样不动。
   */
  selfEvolveRetire: (id: string, confirm: boolean, reason?: string, by?: string) =>
    ipcCall<{ id: string; status: string; detail: string }>('selfEvolve:retire', { id, confirm, reason, by }),

  /** 撤回退役：`retired` → `quarantined`（仍停效；要重新生效走 release）。同样须人工确认。 */
  selfEvolveUnretire: (id: string, confirm: boolean, by?: string) =>
    ipcCall<{ id: string; status: string; detail: string }>('selfEvolve:unretire', { id, confirm, by }),
};

/**
 * 自进化台账的一行（`selfEvolve:impact` 的返回项）。
 *
 * `impact === null` = 这一行**没有前后可言**（未生效 / 不是三类之一）——不是"0 次"；
 * `impact.verdict === 'insufficient'` = 算过了但**证据不足**（`impact.reason` 说明因由）。
 * 两者在界面上的说法必须不同（方案 P5/P6）。
 */
export interface SelfEvolveImpactRow {
  id: string;
  kind: string;
  target: string;
  status: string;
  note: string;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  quarantineAt: string | null;
  quarantineReason: string | null;
  retireAt: string | null;
  retireBy: string | null;
  retireReason: string | null;
  retireEvidence: string | null;
  retired: boolean;
  impact: SelfEvolveImpactReport | null;
  retire: SelfEvolveRetireVerdict | null;
  /**
   * zx_20261222_2 S2：待决提案的最近一次预验证（`apply_result` 最新 `[预验证 …]` 段）。
   * `null` ⇒ 未跑（界面说「预验证未跑」，不冒充通过）。
   */
  preverify?: { at: string; verdict: 'ok' | 'failed' | 'skipped' } | null;
}

/** `proposalImpact()` 的报告（渲染层只读它的字段，不重算任何阈值）。 */
export interface SelfEvolveImpactReport {
  kind: string;
  target: string;
  signalKey: string;
  metricLabel: string;
  windowDays: number;
  before: number | null;
  beforePerDay: number | null;
  after: number | null;
  afterPerDay: number | null;
  daysSince: number;
  verdict: 'better' | 'worse' | 'flat' | 'insufficient';
  reason?: 'no_signal_source' | 'bad_payload' | 'too_early' | 'no_before_sample';
}

/** 退役判定的结论（`scanRetireCandidates()` 的逐条结果）。 */
export interface SelfEvolveRetireVerdict {
  id: string;
  eligible: boolean;
  reason:
    | 'eligible'
    | 'already_retired'
    | 'not_quarantined'
    | 'no_quarantine_time'
    | 'quarantine_too_early'
    | 'insufficient_evidence'
    | 'streak_broken'
    | 'no_impact';
  detail: string;
  quarantineDays: number | null;
  streak: number;
  thresholds: { worseWindows: number; windowDays: number; quarantineDays: number };
  evaluatedAt: string;
  windows: Array<{
    windowEnd: string;
    verdict: 'better' | 'worse' | 'flat' | 'insufficient';
    daysSince: number;
    after: number | null;
    afterPerDay: number | null;
    reason?: string;
  }>;
}

/** 可靠性维度（与能力维度同表；字段口径由 main 的 `self-evolve-impact.ts` 一处给出）。 */
export interface SelfEvolveReliabilityDim {
  failureTrend: {
    windowDays: number;
    before: { failed: number; finished: number; rate: number | null };
    after: { failed: number; finished: number; rate: number | null };
    deltaPct: number | null;
    verdict: 'down' | 'up' | 'flat' | 'insufficient';
  };
  retryCost: {
    windowDays: number;
    retrySteps: number;
    costTotal: number | null;
    costUnknownSteps: number;
    beforeRetrySteps: number;
    verdict: 'up' | 'down' | 'flat' | 'insufficient';
  };
  reworkRate: {
    windowDays: number;
    total: number;
    rework: number;
    rate: number | null;
    beforeTotal: number;
    beforeRework: number;
    beforeRate: number | null;
    verdict: 'up' | 'down' | 'flat' | 'insufficient';
  };
  version: number;
}

/** 改进账（三类提案的四态分布 + 可靠性维度）。 */
export interface SelfEvolveImpactSummary {
  better: number;
  flat: number;
  worse: number;
  insufficient: number;
  total: number;
  byKind: Record<string, { better: number; flat: number; worse: number; insufficient: number; total: number }>;
  reliability?: SelfEvolveReliabilityDim;
}

// ===== Skill (记忆衍生技能草稿审批 + 项目归属) =====
export interface SkillDraftRow {
  id: string;
  name: string;
  description: string;
  steps: string[];
  projectId?: string;
  projectName?: string;
}

export interface LocalSkillRow {
  id: string;
  name: string;
  description?: string;
  category?: string;
  status?: string;
  created_at?: string;
  project_id?: string;
  project_name?: string;
  scope?: 'global' | 'project';
}

export const skills = {
  /** zx_20261220_2 S2：技能「注入→调用→成败」只读漏斗（main 侧 `querySkillFunnel` 同源结果）。 */
  funnel: (input?: { projectId?: string; days?: number }) =>
    ipcCall<import('../../../src/main/core/skill-usage-stats.js').SkillFunnelResult>('skills:funnel', input),

  listDrafts: (projectId?: string) =>
    ipcCall<{ drafts: SkillDraftRow[] }>('skills:listDrafts', { projectId }),

  approve: (draftId: string) =>
    ipcCall<{ name: string; scope?: 'project'; projectId?: string }>('skills:approve', { draftId }),

  reject: (draftId: string) =>
    ipcCall<{ rejected: boolean }>('skills:reject', { draftId }),

  list: (input?: { limit?: number; offset?: number }) =>
    ipcCall<{ skills: LocalSkillRow[]; total?: number; limit?: number | null; offset?: number; has_more?: boolean }>('skills:list', input),

  /** zx_20261121_1 M3：显式把已批准的项目技能提升为全局（冲突即拒）。 */
  promote: (id: string) =>
    ipcCall<{ skill: LocalSkillRow }>('skills:promote', { id }),
};

// ===== Task Template (B1: 任务模板管理) =====
export interface TemplateSubtask {
  title: string;
  description: string;
  acceptance_criteria: string;
  /** zx_20261203_3：团队工作流角色位（岗位名）；空/缺省 = 继承或自动。 */
  position?: string;
}

/** M10 (zx_20261002): 自动模板质量门台账（主进程 `describeAutoTemplateGates` 的只读投影）。 */
export interface AutoTemplateGateReport {
  funnel: { parentTasks: number; autoDecomposed: number; terminal: number; candidates: number; groups: number };
  blockedAt: 'parent-tasks' | 'auto-decomposed' | 'terminal' | 'candidates' | 'groups' | null;
  gates: Array<{ archetype: string | null; total: number; success: number; rate: number; verdict: string }>;
  created: number;
}

export const templates = {
  list: () =>
    ipcCall<Array<Record<string, unknown>>>('template:list'),

  autoGate: () =>
    ipcCall<AutoTemplateGateReport>('template:auto-gate'),

  create: (body: { name: string; category?: string; description?: string; subtasks?: TemplateSubtask[]; keywords?: string[]; priority?: number }) =>
    ipcCall<{ id: string; name: string }>('template:create', body),

  update: (id: string, body: Partial<{ name: string; category: string; description: string; subtasks: TemplateSubtask[]; keywords: string[]; priority: number; status: string }>) =>
    ipcCall<{ id: string }>('template:update', { id, ...body }),

  delete: (id: string) =>
    ipcCall<{ id: string; status: string }>('template:delete', { id }),

  // zx_20260924: 与 task:create 同一份判据（`decideTemplateMatch`）——故须**分别**给标题与描述
  //   （创建时两者参与的门槛不同：标题 ≥2、描述 ≥3），并回传 skip（真创建时会不会拆）。
  test: (title: string, description?: string) =>
    ipcCall<{
      matched: { id: string; name: string; category: string; priority: number; success_rate: number | null; hitKeywords: string[]; method?: string; similarity?: number | null; field?: 'title' | 'description' | ''; subtaskCount: number } | null;
      skip: 'explicit_subtasks' | 'planning_intent' | 'repair_intent' | null;
      /** 语义兜底门槛（主进程 `TEMPLATE_SEMANTIC_MIN_SIMILARITY` 的投影——界面文案不得手抄数字） */
      semanticMinSimilarity: number;
    }>('template:test', { title, description }),
};

// ===== Deliverable =====
export const deliverables = {
  // zx_20260930 M4-2: 真分页——`limit`/`offset` 显式传（缺省由 main 侧 `resolvePage` 兜到 PAGE_DEFAULT）。
  //   返回体 `{ rows, total, retiredCount, limit, offset }`：`total`/`retiredCount` 均为
  //   **服务端按同一组筛选条件**算出的全量条数（`retiredCount` 供"已退休 N 项"提示，不得由当页长度冒充）。
  // zx_20261108_1 B6: 由"位置参数（项目/类型/关键词）"改为**参数对象**——任务/时间/主件/排序/是否含已退休
  //   一并下沉服务端；`DeliverableListParams` 直接取 main 侧真源，渲染层不再手抄第二套参数名。
  list: (params: DeliverableListParams = {}) =>
    ipcCall<{ rows: Array<Record<string, unknown>>; total: number; retiredCount: number; limit: number; offset: number }>('deliverable:list', params),

  // zx_20261108_1 B6: 打开 / 在文件夹中显示——**只递成果 id**，路径由 main 从库里取并过工作目录围栏。
  //   失败如实带 `reason`（no_path/url/not_absolute/traversal/out_of_root/missing），不笼统说"打不开"。
  open: (id: string, mode: 'open' | 'reveal' = 'open') =>
    ipcCall<{ path: string; opened?: true; revealed?: true }>('deliverable:open', { id, mode }),

  // zx_20261108_1 B6: 按当前筛选导出 CSV（Pro 能力 `deliverable_export`；落点走系统保存对话框）。
  //   取消不是错误（`cancelled:true`）；被拒时 ipcCall 抛出带 PRO_REQUIRED 的 IpcError，调用方直显 message。
  exportCsv: (params: DeliverableListParams = {}) =>
    ipcCall<{ path: string; count: number; cancelled: boolean }>('deliverable:exportCsv', params),

  // zx_20260930 M4-2: 下拉名录（项目/任务/无任务计数）——由服务端一次算清，**不是**"把列表整份读回来再筛"。
  //   分页后名录必须与页无关（否则选定项目后下拉自坍缩 = E15 复发），故与 `list` 分成两个出口。
  facets: () => ipcCall<{ projects: Array<{ id: string; name: string }>; tasks: Array<{ id: string; title: string | null }>; noTaskCount: number }>('deliverable:facets'),

  // zx_20260924_1 M5-c: 手工新建可选带 `taskId`（认领所属任务，可回溯）；不传仍为项目级（NULL）。
  //   端口名必须与 main 侧 `deliverable:create` 解构的键**逐字同形**（`{ projectId, name, type, description, filePath, taskId }`）。
  create: (projectId: string, name: string, type: string, description?: string, filePath?: string, taskId?: string) =>
    ipcCall<Record<string, unknown>>('deliverable:create', { projectId, name, type, description, filePath, taskId }),

  update: (id: string, name?: string, description?: string) =>
    ipcCall<Record<string, unknown>>('deliverable:update', { id, name, description }),

  // zx_20261119_1 M5「名」：退休（一次性的探针/临时件不再冒充成果）。理由必填；已退休再点是幂等。
  retire: (id: string, reason: string) =>
    ipcCall<{ id: string; status: string; changed: boolean }>('deliverable:retire', { id, reason }),

  runtime: (id: string) => ipcCall<Record<string, unknown>>('deliverable:runtime', id),

  register: (id: string) => ipcCall<{ id: string; registered: boolean }>('deliverable:register', id),

  // zx_20260908 M2(B2b): 主要成果标记切换
  setPrimary: (id: string, primary: boolean) =>
    ipcCall<{ id: string; is_primary: number; updated: boolean }>('deliverable:setPrimary', { id, primary }),

  // zx_20260914 M2-4(王阳明·知行合一): 验收有入口——把已有验收结论落到这一条成果上。
  //   `ok:false` 是**合法业务结果**(如 ctx 未核验)，故走返回值而非抛错；调用方据 reason 说清原因。
  accept: (id: string) =>
    ipcCall<{ ok: boolean; changed: number; reason?: string }>('deliverable:accept', { id }),

  // zx_20260914 M2-2: 图片成果就地预览（主进程读盘转 data URL；三种失败各自有 reason）
  previewImage: (id: string) =>
    ipcCall<{ dataUrl?: string; size?: number; mime?: string; unsupported?: boolean; reason?: string; limit?: number }>('deliverable:previewImage', { id }),

  // zx_20261220_5 S2：按需取单版正文（版本目录元数据随 `deliverable:preview` 下发，点哪版取哪版）
  versionContent: (id: string, version: number) =>
    ipcCall<DeliverableVersionContent | null>('deliverable:versionContent', { id, version }),
};

/** `deliverable:accept` 的 `reason` → 用户看得懂的说明（**一处映射**，列表行与抽屉共用）。 */
export const ACCEPT_REASON_TEXT: Record<string, string> = {
  disabled: '验收功能未启用（可在设置里打开「成果验收」）',
  not_found: '该成果不存在或已删除',
  not_acceptance_type: '该类型成果不参与验收（仅 doc / code 可标）',
  no_owning_task: '手工创建的成果没有产出任务，无从取得验收结论',
  ctx_not_verified: '该成果所属任务的验收尚未核验——验收标只能落"已有的验收结论"，不能凭空盖章',
  not_in_register: '该成果已退休或属临时探针，不在册',
  // zx_20260930 M3-c: `createDeliverable` 的**新建校验**新增两枚拒绝原因（文档不许标服务型、
  //   tools/modules/lib/plugins 下的模块不是服务入口）。main 另带更具体的 `message`，此处是**兜底标签**——
  //   缺这两行则 GUI 命中校验时落回裸代码（rr_zx_20260914 §③ 钉的正是"main 产出的原因必须都有话可说"）。
  doc_as_service: '文档（.md/.txt）不能标为服务型成果——请改用「文档」类型',
  module_as_service: '位于 tools/modules/lib/plugins 的是工具模块、不是服务入口——请改用「文档」类型',
  error: '打标时出错，请重试',
};

/** 通用 IPC 调用（未封装的通道使用）。
 *  zx_20260909 M5 实机复核修(A1): 此前多参被折叠成单一数组作为载荷——main 侧按位置参数接收的 handler(如 settings:set(_e,key,value))
 *  收到的 key=数组 → 静默写库失败 → Settings 各开关(成果组/免打扰/声音等)点了不持久、重进即复原。改为直接透传展开(单对象/多参均正确)。 */
export async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return ipcCall<T>(channel, ...args);
}

/** ANS 列表的分页信封（zx_20260930 M15-⑤）。`rows` 是**本页**的条数，`total` 是**条件命中的全量**。 */
export interface AnsPage<T> { rows: T[]; total: number; limit: number | null; offset: number; has_more: boolean; }

// ===== Nodes（协同面板，zx_20261004 M4/M5/M6）=====
// 形状取自共享真源 `packages/shared-types/src/nodes.ts`（`AnsNode`/`NodePatch`），不在此手抄镜像。
/** `nodes:list`：群蚁一屏。`error` 非空 = 读不到 ANS，界面如实说原因而非报空。`gate` 见 M22 软闸。 */
export interface NodesListPayload { nodes: AnsNode[]; localNodeId: string; gate: TeamGate; error?: string; /** zx_20261011_3: 读台账失败的 HTTP 状态码（传输层失败为 0）——与 main 侧 `NodesListPayload` 同形。 */ errorStatus?: number; }
/**
 * zx_20261030_1 M4「认」: 集群一屏（本机 + 对端汇总）。形状取 main 纯函数真源
 *   （`core/node-cluster.ts`，零 IO ⇒ 渲染层可运行期引它的判据/词表，不手抄镜像）。
 */
export type { ClusterNode, ClusterTotals, ClusterView } from '../../../src/main/core/node-cluster.js';
import type { ClusterView } from '../../../src/main/core/node-cluster.js';
export interface NodesClusterPayload extends ClusterView { gate: TeamGate; }
/**
 * zx_20261204_3 S7–S9「队」：项目级组队计划（形状取 main 纯函数真源，不手抄镜像）。
 * `nodes` 是展示用的轻量行（名字/角色/在线/本机），计划本身只引用 nodeId。
 */
export type { TeamPlan, TeamAssignment, TeamRoleChange, TeamWeightChange } from '../../../src/main/core/team-plan.js';
import type { TeamPlan } from '../../../src/main/core/team-plan.js';
export type { TeamPlanImpact, TeamPlanImpactBucket } from '../../../src/main/core/team-plan-impact.js';
import type { TeamPlanImpact } from '../../../src/main/core/team-plan-impact.js';
export interface TeamPlanNode { id: string; name: string; role: string; online: boolean; local: boolean; }
export interface TeamPlanPayload { plan: TeamPlan; nodes: TeamPlanNode[]; error?: string; }
export interface TeamPlanApplyResult {
  applied: Array<{ nodeId: string; patch: NodePatch }>;
  failed: Array<{ nodeId: string; code: string; message: string }>;
}
/** `nodes:card`：本机台账行（M6「自知者明」）。`node=null` 且无 `error` = 本机尚未注册。 */
export interface NodeCardPayload { localNodeId: string; node: AnsNode | null; gate: TeamGate; error?: string; }
/** `nodes:requests`：AI 终端调用记录（M13）。纯本地读（`wa_event_log` 聚合），不触网。 */
export interface NodeRequestsPayload { records: NodeCallRecord[]; }
/** zx_20261010_1 M2: `nodes:enroll` 返回——`enrolled` 入网态、`started`=心跳/中转是否已起（免重启生效的凭据）。 */
export interface NodeEnrollPayload { enrolled: boolean; nodeId: string; resourceGroup: string | null; started: boolean; note: string; }
/** `nodes:request-token`：只回成功与否 + 原因（**不回传全令牌**——面板无需展示，注册随即用它）。 */
export interface NodeRequestTokenPayload { ok: boolean; note: string; }
/**
 * `nodes:enroll-state`：本机入网态（纯本地读，不触 ANS）。`name` 供入职卡预填（zx_20261011 M8）。
 * zx_20261012: 增 `reason`——未入网的**首因**（`NodeEnrollmentReason` 一处真源）；入职卡据此说人话，
 *   而非把"凭据仍是内置占位"这类真相**静默**（用户只见 ANS 侧 403 刷屏、桌面侧无一言）。
 */
export interface NodeEnrollStatePayload { enrolled: boolean; hasToken: boolean; nodeId: string; name: string; reason: NodeEnrollmentReason; }
/** zx_20261011 M4: `nodes:dispatches`：本机**派出去**的活（出站台账）。纯本地读（`wa_event_log` 聚合），不触网。 */
export interface NodeDispatchesPayload { records: NodeDispatchRecord[]; }
/**
 * zx_20261011_4 M4: `nodes:orchestrate-mode`：本机编排模式 + **词表**（`modes` 由 main 一处真源给，
 *   渲染层不手抄 `off`/`auto`——后者是词表的第二个落点）。写口见 `nodes.setOrchestrateMode`。
 */
export interface OrchestrateModePayload { mode: string; modes: string[]; }
/**
 * zx_20261017_1 批三: `nodes:auto-dispatch`：**建单即派**开关 + 最近一次自动外派（审计账投影）。
 * zx_20261029_2 M7：开关变**三态策略**——`policy.source='default'` 即"Team 已解锁且已入网，替你默认开"，
 *   此时只在满负荷时溢出；`'explicit'` 是用户自己设的。`policy.reason` 是给界面直接上屏的一句话。
 *   `last` 为 `null` 即还没有过自动外派（不是"派失败"）。
 */
export interface LastAutoDispatchPayload { at: string; nodeId: string; requestId: string; category: string; }
export interface AutoDispatchPolicyPayload { source: 'explicit' | 'default'; reason: string; }
export interface AutoDispatchPayload {
  enabled: boolean;
  policy: AutoDispatchPolicyPayload;
  /** 一次性告知是否已说过（zx_20261018_1 批一；M7 起语义为"告知"而非"询问"）。 */
  prompted: boolean;
  last: LastAutoDispatchPayload | null;
}
// ===== Audit（团队审计视图，zx_20261017_1 批二）=====
// 行形状取 main 侧词表真源（`core/audit-labels.ts`，零 import ⇒ 渲染层也能运行期引它的词表）。
/** `audit:list`：三本账合成时间线（新审计账 / 设备控制 / 外部终端调用）。**过 Team 软闸**。 */
export interface AuditListFilter { limit?: number; offset?: number; action?: string; source?: AuditSource; }
export interface AuditListPayload { events: AuditEventRow[]; }
/** zx_20261018_3 批七：导出只吃筛选（limit/offset 不接）；`savedTo` 是真实落盘路径。 */
export interface AuditExportPayload { savedTo: string; rows: number; }
export const audit = {
  list: (filter?: AuditListFilter) => ipcCall<AuditListPayload>('audit:list', filter),
  exportCsv: (filter?: AuditListFilter) => ipcCall<AuditExportPayload>('audit:export', filter),
};

// ===== Team library（团队共享库，zx_20261017_1 批六）=====
// 形状同引 main core / shared-types 真源；页面不手抄第二份。
export type { TeamItem, TeamItemKind, LocalCandidates, LocalTeamItem, TeamPreview };
export interface TeamItemsPayload {
  local: LocalCandidates;
  remote: TeamItem[];
  total: number;
  hasMore: boolean;
  localNodeId: string;
  /** 非空 = 读不到 ANS 的如实原因（列表为空不是"库里没有"）。 */
  error?: string;
}
export interface TeamImportResult { id: string; kind: TeamItemKind; target: string; }
// zx_20261202_8：团队包（声明式资产包）——只引用 main 的形状，运行期不引入 main 模块。
import type {
  InstallBundleResult,
  InstalledBundleRow,
  UninstallBundleResult,
} from '../../../src/main/core/team-bundle.js';
export type { InstallBundleResult, InstalledBundleRow, UninstallBundleResult };

/** 新建团队包的入参（岗位/模板都取本机 id；依赖默认由 `bundleDefaults` 预填）。 */
export interface ShareBundleInput {
  name: string;
  version?: string;
  description?: string;
  minAppVersion?: string;
  requiresMcpServers?: string[];
  positionIds: string[];
  templateIds: string[];
  /** zx_20261218_10：本机技能 id（项目/全局已批准技能）随团队包一起走。 */
  skillIds?: string[];
  /** zx_20261203_3：模板 id → 每步角色名（岗位名）；`null` = 显式继承/自动；省略 = 不改。 */
  templateRoles?: Record<string, Array<string | null | undefined>>;
}

/** 模板步骤投影（新建弹层逐步骤选角色用）。 */
export interface BundleTemplateStep {
  title: string;
  position?: string;
  dependsOn?: unknown;
}
export interface BundleTemplateSteps {
  id: string;
  name: string;
  steps: BundleTemplateStep[];
}

/** 四个出口均过 Team `team_library` 闸；分享/导入/删除是**显式动作**（列表加载不写）。 */
export const team = {
  items: (filter?: { kind?: TeamItemKind; offset?: number }) =>
    ipcCall<TeamItemsPayload>('team:items', filter),
  share: (kind: TeamItemKind, localId: string) => ipcCall<TeamItem>('team:share', { kind, localId }),
  // zx_20261113_5 M2「见」：两条只读预览——本机传 localId，远端传 body（与分享同一次映射）。
  localPreview: (kind: TeamItemKind, localId: string) =>
    ipcCall<TeamPreview>('team:localPreview', { kind, localId }),
  preview: (kind: TeamItemKind, title: string, body: Record<string, unknown>) =>
    ipcCall<TeamPreview>('team:preview', { kind, title, body }),
  importItem: (item: TeamItem, projectId?: string | null) =>
    ipcCall<TeamImportResult>('team:import', { item, ...(projectId ? { projectId } : {}) }),
  remove: (id: string) => ipcCall<{ id: string; deleted: boolean }>('team:delete', { id }),
  // zx_20261202_8：团队包——新建 / 安装 / 卸载 / 已装登记 / 依赖默认。
  installedBundles: () => ipcCall<InstalledBundleRow[]>('team:installedBundles'),
  bundleDefaults: (positionIds: string[]) =>
    ipcCall<{ mcpServers: string[] }>('team:bundleDefaults', { positionIds }),
  bundleTemplateSteps: (templateIds: string[]) =>
    ipcCall<{ templates: BundleTemplateSteps[] }>('team:bundleTemplateSteps', { templateIds }),
  shareBundle: (input: ShareBundleInput) => ipcCall<TeamItem>('team:shareBundle', input),
  // 失败分支由 main 转成 `{ error }` ⇒ `ipcCall` 抛出；成功时只会是 `ok:true` 这一支。
  installBundle: (item: TeamItem, projectId?: string | null) =>
    ipcCall<Extract<InstallBundleResult, { ok: true }>>('team:installBundle', { item, ...(projectId ? { projectId } : {}) }),
  uninstallBundle: (installedId: string) =>
    ipcCall<Extract<UninstallBundleResult, { ok: true }>>('team:uninstallBundle', { installedId }),
};

/** zx_20261023_5 批一：协同面板三分组 + 任务详情派单理由（形状取 main 真源，不手抄镜像）。 */
export type { DispatchBoardItem, DispatchBoardPayload, DispatchReasonLine, DispatchReasonView } from '../../../src/main/core/collab-dispatch.js';
import type { DispatchBoardPayload, DispatchReasonView } from '../../../src/main/core/collab-dispatch.js';

export const nodes = {
  list: () => ipcCall<NodesListPayload>('nodes:list'),
  /** zx_20261030_1 M4: 集群一屏（在线/运行中/排队/满载 + 逐节点详情）。 */
  cluster: () => ipcCall<NodesClusterPayload>('nodes:cluster'),
  /** zx_20261204_3 S8：项目级组队计划（只读；`projectId`/`taskIds` 二选一）。 */
  teamPlan: (input: { projectId?: string; taskIds?: string[] } = {}) => ipcCall<TeamPlanPayload>('nodes:teamPlan', input),
  /** zx_20261204_3 S8：确认后采纳——只改角色/权重，不自动派发。 */
  teamApply: (input: { roleChanges?: unknown[]; weightChanges?: unknown[] }) => ipcCall<TeamPlanApplyResult>('nodes:teamApply', input),
  /** zx_20261204_3 S9：组队实绩（只读聚合）。 */
  teamImpact: () => ipcCall<TeamPlanImpact>('nodes:teamImpact'),
  /** 协同面板三分组：可派 / 等待依赖 / 上游已死（与真派同一把尺）。 */
  dispatchBoard: () => ipcCall<DispatchBoardPayload>('nodes:dispatch-board'),
  update: (nodeId: string, patch: NodePatch) => ipcCall<AnsNode>('nodes:update', { nodeId, patch }),
  /** zx_20261115_1 M4：本机「允许把活派给别人」——纯本地设置，不入 ANS 台账。 */
  getParticipateOut: () => ipcCall<{ enabled: boolean }>('nodes:participateOut'),
  setParticipateOut: (value: boolean) => ipcCall<{ enabled: boolean }>('nodes:participateOut', { value }),
  // zx_20261011_3: 删除离线节点（写口，过 Team 软闸；ANS 侧硬删 + 吊销该节点 key）。
  remove: (nodeId: string) => ipcCall<{ node_id: string; removed: boolean }>('nodes:delete', { nodeId }),
  card: () => ipcCall<NodeCardPayload>('nodes:card'),
  // zx_20261130_2 S7（M3）「问」：按需拉卡——单次点击单次请求（main 侧 5 分钟缓存），只读、不当成授权。
  probeCapability: (address: string, nodeId?: string) =>
    ipcCall<NodeProbeResult & { nodeId: string | null }>('nodes:probeCapability', { address, nodeId }),
  requests: () => ipcCall<NodeRequestsPayload>('nodes:requests'),
  // zx_20261010_1 M2/M4: 「加入协同网络」三出口——就地注册 / 一键申请令牌 / 读入网态。
  // zx_20261011 M8（追加批）: 注册可带 `name`（首注册即取的名；不带则用本地已存名）。
  enroll: (token?: string, name?: string) => ipcCall<NodeEnrollPayload>('nodes:enroll', { ...(token ? { token } : {}), ...(name ? { name } : {}) }),
  requestToken: () => ipcCall<NodeRequestTokenPayload>('nodes:request-token'),
  enrollState: () => ipcCall<NodeEnrollStatePayload>('nodes:enroll-state'),
  // zx_20261011 M4: 「派活」三出口——派发（写口，过 Team 软闸）/ 出站台账（本地读）/ 读回终态（读口不过闸）。
  dispatch: (input: { category: string; payload?: Record<string, unknown>; targetNodeId?: string }) =>
    ipcCall<DispatchResult>('nodes:dispatch', input),
  dispatches: () => ipcCall<NodeDispatchesPayload>('nodes:dispatches'),
  dispatchResult: (id: string) => ipcCall<DispatchReadResult>('nodes:dispatch-result', { id }),
  // zx_20261011_1 M4（双向澄清）: 作答被派方的一问（**写口**，过 Team 软闸）。
  answerQuestion: (id: string, answer: string) => ipcCall<DispatchReadResult>('nodes:answer-question', { id, answer }),
  // zx_20261030_1 M3「止」: 派活方叫停一单（**写口**，过 Team 软闸）。
  //   回来的 `request.status` 是真实处置：`cancelled`=已停；仍在跑=`已请求，待对端在检查点真停`。
  cancelDispatch: (id: string) => ipcCall<DispatchReadResult>('nodes:request-cancel', { id }),
  // zx_20261011_4 M4: 编排模式读/写（本机设置 `node.orchestrate_mode`；读口随带词表，写口非法值如实拒）。
  orchestrateMode: () => ipcCall<OrchestrateModePayload>('nodes:orchestrate-mode'),
  setOrchestrateMode: (mode: string) => ipcCall<{ mode: string }>('nodes:set-orchestrate-mode', { mode }),
  // zx_20261017_1 批三: 建单即派读/写（本机设置 `node.auto_dispatch_on_create`；M7 起三态：显式/缺省）。
  autoDispatch: () => ipcCall<AutoDispatchPayload>('nodes:auto-dispatch'),
  setAutoDispatch: (enabled: boolean) => ipcCall<{ enabled: boolean; source?: 'explicit' | 'default'; reason?: string }>('nodes:set-auto-dispatch', { enabled }),
  /** zx_20261112_2 B1：三态切换（`off` / `default` 满负荷才溢出 / `always` 总是外派）。 */
  setAutoDispatchMode: (mode: 'off' | 'default' | 'always') =>
    ipcCall<{ enabled: boolean; source?: 'explicit' | 'default'; reason?: string }>('nodes:set-auto-dispatch', { mode }),
  /** 首次满足条件时的**一次性告知**应答（`true`=知道了保持开启、`false`=一键关闭；Team 已解锁才可达）。 */
  confirmAutoDispatch: (accept: boolean) => ipcCall<{ enabled: boolean; prompted: boolean }>('nodes:confirm-auto-dispatch', { accept }),
  // zx_20261218_14 S5：跨机派单接收端管理员确认——判定写口与本机三态模式设置。
  relayDecide: (input: { requestId: string; stage: 'accept' | 'clarify' | 'complete'; decision: 'approved' | 'rejected'; text?: string }) =>
    ipcCall<{ ok: boolean }>('nodes:relayDecide', input),
  getRelayConfirm: () => ipcCall<{ mode: RelayConfirmMode; modes: string[]; views: RelayConfirmModeView[] }>('nodes:getRelayConfirm'),
  setRelayConfirm: (mode: RelayConfirmMode) => ipcCall<{ ok: boolean; mode: string }>('nodes:setRelayConfirm', { mode }),
};

/** zx_20261219_1 S3：值守方式（本机设置；视图词表由 main `node-relay-approval.ts` 经 IPC 下发）。 */
export type RelayConfirmMode = 'off' | 'accept' | 'full';
export interface RelayConfirmModeView {
  value: RelayConfirmMode;
  label: string;
  summary: string;
  description: string;
}

// ===== External（「门」·外部 AI 终端接入，zx_20261014_4 批二/批三）=====
// 形状取 main 侧真源（`core/external-terminals.ts` / `core/external-calls.ts` / `ipc/external.ipc.ts`），
// 仅类型引用（打包期擦除）。**凭据不经用户手**：`approve` 只回成功与否，明文只从门端点直发终端。
/** zx_20261129_4 甲：待确认的设备计划（main 侧 `external:intentPending` 的投影）。 */
export interface IntentPendingPlan {
  id: string;
  terminalId: string;
  approvalCode: string;
  text: string;
  steps: string;
  risk: { level: string; reasons: string[]; message: string };
  createdAt: string;
  approvalExpiresAt: string | null;
}

// zx_20261130_5 S3：后台作业读口/停止口（任务详情「后台作业」卡与活动页共用）。
export const background = {
  list: (opts?: { limit?: number; projectId?: string; taskId?: string }) =>
    ipcCall<{ items: BackgroundJobView[]; orphans: unknown[] }>('background:list', opts ?? {}),
  stop: (id: string) => ipcCall<{ ok: boolean; status: string; message: string; signal?: string }>('background:stop', id),
};

export const external = {
  /** 待审批申请——**带短码**（给人核对"来的真是这个东西"）。 */
  listPending: () => ipcCall<{ pending: PendingTerminalPublic[] }>('external:listPending'),
  /**
   * 全部终端（各态）+ **可授予能力词表**（`capabilities`，main 一处真源给；renderer 不手抄）。
   * zx_20261014_4 批三：词表**随此载荷**下发（`external-calls.js` 运行期拉 `node:crypto`/`child_process`
   *   ⇒ renderer 不能运行期引它，只能拿 main 算好的那份）。
   */
  list: () => ipcCall<ExternalListPayload>('external:list'),
  /** 点同意：铸发凭据（库只存 hash）+ 记被允许的能力。**不回**明文（罗尔斯·无知之幕）。 */
  approve: (pairingId: string, capabilities?: string[], grant?: TerminalGrant) => ipcCall<{ ok: true }>('external:approve', { pairingId, capabilities, grant }),
  /** zx_20261201_3 C2：批量签发——一次给多端各建 pending（各拿各的核对码/凭据，不共享 secret）。 */
  batchRequest: (ends: Array<{ name: string; kind?: string; channels?: string[] }>) =>
    ipcCall<{ ends: Array<{ name: string; pairingId: string; pairCode: string; kind: string }> }>('external:batchRequest', { ends }),
  reject: (pairingId: string) => ipcCall<{ ok: true }>('external:reject', { pairingId }),
  /** zx_20261121_2 M3：改已授权终端的设备范围/频率/联动许可。 */
  grantUpdate: (terminalId: string, grant: TerminalGrant) => ipcCall<{ ok: true }>('external:grantUpdate', { terminalId, grant }),
  /** 吊销一台已批准终端（其凭据**立即**失效）。 */
  revoke: (terminalId: string) => ipcCall<{ ok: true }>('external:revoke', { terminalId }),
  /**
   * zx_20261022_3 批五：**重新签发**「已批准、未送达」终端的凭据——旧钥匙立即作废，新钥匙只回终端一次。
   * ⚠ 已送达的终端不适用（会把它踢出门）；要换须先吊销再重新配对。回 `message` 是给用户看的下一步。
   */
  reissue: (terminalId: string) => ipcCall<{ ok: true; message?: string }>('external:reissue', { terminalId }),
  /** 门的实况：`enabled`=用户意图（库里的开关），`running`=真在监听——二者皆如实，不互相推断。 */
  status: () => ipcCall<InboundStatusPayload>('external:status'),
  /** 用户显式开/关（**真起、真停**监听 + 写 `node.external_inbound`）；锁定档下"开"被拒、"关"恒放行。 */
  setInbound: (enabled: boolean) => ipcCall<InboundStatusPayload>('external:setInbound', { enabled }),
  /** 外部终端**经门做过的事**留痕（`result` 记 `ok`/`denied`/`error`；**被拒也留痕**）。 */
  listCalls: (limit?: number) => ipcCall<{ calls: ExternalCallRow[] }>('external:listCalls', { limit }),
  // zx_20261023_5 批四：局域网发现（Team）。发现 ≠ 授权——列表只来自内存、30 秒无广播即散。
  /** 待接入列表；`running`/`error` 分开如实说"空"是没人还是看不见。 */
  lanList: () => ipcCall<LanPendingPayload>('external:lanList'),
  /** 点「接入」：把发现到的终端转成待批申请（之后走核对码 → 批准 → 钥匙只回一次）。 */
  lanRequest: (lanId: string) => ipcCall<{ pairingId: string; pairCode: string }>('external:lanRequest', { lanId }),
  /** 「忽略」：24 小时静默（不落终端台账——拒绝的是"出现"，不是"进门申请"）。 */
  lanIgnore: (lanId: string) => ipcCall<{ ok: true; silencedForMs: number }>('external:lanIgnore', { lanId }),
  /**
   * zx_20261029_2 M4：常驻发现的实况（只读）——不再由本页首调 `lanList` 兼任"开关"。
   * `running` 真在跑；未跑的原因分开如实说（`locked` / `door_open=false` / `error`）。
   */
  lanStatus: () => ipcCall<TerminalBrowseStatusPayload>('external:lanStatus'),
  // ── zx_20261106_3 B7：通用 AI 终端发现（A2A 门牌，Team）────────────────────
  /** 待接入列表（手工地址探测 + `_a2a._tcp` 有界扫描）；10 分钟未再见即消失。 */
  agentList: () => ipcCall<DiscoveryPendingPayload>('external:agentList'),
  /** 探测一个地址（两跳门牌：agent-card.json → agent.json）。成功只进待接入列表，**不自动配对**。 */
  agentProbe: (address: string) => ipcCall<{ agent: DiscoveredAgent }>('external:agentProbe', { address }),
  /** 局域网 `_a2a._tcp` 有界扫描（默认 4 秒、最多 8 台）；返回听到/探到的台数与否。 */
  agentScan: () => ipcCall<{ found: number; targets: number; error: string | null }>('external:agentScan'),
  /** 点「接入」：转成待批申请（走既有核对码 → 批准 → 钥匙只回一次），并回双模协商结论。 */
  agentRequest: (discoveryId: string) => ipcCall<DiscoveryPairResult>('external:agentRequest', { discoveryId }),
  /** 「忽略」：24 小时静默（不落终端台账）。 */
  agentIgnore: (discoveryId: string) => ipcCall<{ ok: true; silencedForMs: number }>('external:agentIgnore', { discoveryId }),
  // ── zx_20261129_4 甲：高风险设备计划的二次确认（与 IM「同意执行 <码>」同一份账）──────────
  intentPending: () => ipcCall<{ plans: IntentPendingPlan[] }>('external:intentPending'),
  intentApprove: (planId: string, code: string) => ipcCall<{ ok: true; planId: string }>('external:intentApprove', { planId, code }),
  intentReject: (planId: string, code: string) => ipcCall<{ ok: true; planId: string }>('external:intentReject', { planId, code }),
};

// ===== Approval Inbox（授权台一屏，zx_20261104_3 M3）=====
// 形状取 main 侧真源（`ipc/approval.ipc.ts` + `core/im/approval-inbox.ts`），仅类型引用。
/** 一段待办的动作可否执行（锁定态只影响动作，不影响可见）。 */
export interface ApprovalActionGate { unlocked: boolean; detail: string }
// zx_20261218_14 S5：授权台形状取 main 真源（含第五段 relays）——不再手抄镜像（手抄会漂）。
import type { ApprovalInboxPayload as MainApprovalInboxPayload } from '../../../src/main/ipc/approval.ipc.js';
export type ApprovalInboxPayload = MainApprovalInboxPayload;
export const approvalApi = {
  /** 三本账一次读齐（只读；与 IM「授权待办」同一份派生）。 */
  inbox: () => ipcCall<ApprovalInboxPayload>('approval:inbox'),
};

// ===== Devices（设备面板，zx_20261004 M9/M10）=====
// 形状取自 main 侧零依赖语义模块 `device-registry.ts`（`AnsDevice`/`DeviceActionRow`/`DeviceControlOutcome`）。
/** `devices:list`：台账 + 最近审计 + 发现是否在跑 + 两档软闸（M22 Team 控制 / M6 Pro 发现）。 */
export interface DevicesListPayload {
  /** zx_20261101_2 M2: 台账行带**影子**（期望态 vs 实况，`devices:list` 现算）。 */
  devices: Array<AnsDevice & { shadow: DeviceShadow }>;
  actions: DeviceActionRow[];
  /** zx_20261014_3 批一: `task_id` ⇒ 标题 + 所属项目名（**读时现查**；查无的 id 不在表里 ⇒ 面板回退 id 前缀）。 */
  taskRefs: Record<string, TaskRef>;
  /** zx_20261016_2 批三: `actor_ref` ⇒ 终端名（外部终端路来的留痕；**读时现查**，查无不进表）。 */
  terminalRefs: Record<string, string>;
  discoveryRunning: boolean;
  /** Team 闸（控制）：授权/控制/意图执行。 */
  gate: TeamGate;
  /** zx_20261029_2 M6: Pro 闸（发现/渠道接入）。 */
  discoveryGate: ProGate;
  /** zx_20261030_1 M5「限」：设备登记容量（`limit === 0` ⇒ 不限）；只拦新登记。 */
  capacity?: { used: number; limit: number };
  /** 本进程内因容量上限被挡下的首次发现数（非史实，重启归零）。 */
  capacityRefusals?: { count: number; lastAt: string | null };
}
/**
 * zx_20261017_1 批八: 三方云（涂鸦）配置态。
 * ⚠ **没有 Secret 字段**——只说"已配/未配"；Secret 从不回渲染层。
 */
export interface CloudStatusPayload {
  configured: boolean;
  region: string;
  regionLabel: string;
  accessId: string;
  accessIdSet: boolean;
  secretSet: boolean;
  providerRegistered: boolean;
  /** 台账里 `protocol='cloud'` 的设备数（如实计数，非"厂商全部设备"）。 */
  deviceCount: number;
  /** zx_20261101_2 M1: 一组云账号（旧字段保留兼容）。 */
  accounts?: CloudAccountView[];
  capacity?: { used: number; limit: number };
}

/** zx_20261101_2 M1 / zx_20261204_3 S4：设备云账号（**凭据不回渲染层**，只回"配没配"）。 */
export type CloudAccountProviderId = ProviderId;

export interface CloudAccountView {
  id: string;
  provider: CloudAccountProviderId;
  /** 注册表 id：`tuya`（旧账号）/ `tuya@<id>` / `homeassistant@<id>`。 */
  providerId: string;
  label: string;
  /** 非密配置：涂鸦 `region/access_id`，HA `base_url`。 */
  config: Record<string, unknown>;
  enabled: boolean;
  lastSyncAt: string | null;
  lastSyncError: string;
  secretSet: boolean;
  /** 已配的凭据**字段名**（不含值）；多字段厂商据此显示「还差哪个」。 */
  credentialsSet?: string[];
  /** 缺少的必填凭据字段人话名；`[]` = 齐了。 */
  credentialsMissing?: string[];
  /** 该账号名下已入台账的设备数（按地址前缀计数）。 */
  deviceCount: number;
  /** Provider 是否已注册（停用账号为 false）。 */
  registered: boolean;
  /** 配置缺口（如 HA 缺 base_url）；`null` = 配置齐全。 */
  configProblem: string | null;
}

export interface CloudAccountsPayload {
  accounts: CloudAccountView[];
  capacity: { used: number; limit: number };
  gate: ProGate;
  /** 已适配厂商的公开描述（无凭据）——按钮/表单由它派生。 */
  providers?: ProviderDescriptor[];
  /**
   * zx_20261208_1 S6「口径上屏」：**全量厂商目录**（已适配在前、未适配登记在后；
   * `status` + `note` 里的 `[需真账号验证]` 是界面三态的**唯一判据**——渲染层不另抄名单）。
   */
  catalog?: ProviderCatalogEntry[];
}

/**
 * zx_20261208_1 S6：一条「申请适配」待办（形状取 main 侧 `core/provider-requests.ts`）。
 * `note` 是厂商目录原文或 `unsupportedProviderResult().result`——界面**原样上屏，不重写**。
 */
export interface ProviderRequestView {
  id: string;
  providerId: string;
  providerLabel: string;
  note: string;
  /** 机器可读错误码：恒为 `E_PROVIDER_UNSUPPORTED`（与 main 同一常量）。 */
  code: string;
  createdAt: string;
}

/** 待办读口回包（与 main 的 `ProviderRequestGroup` 同形；读不到如实 `error`，不回落成 0）。 */
export type ProviderRequestsPayload =
  | { status: 'ok'; count: number; items: ProviderRequestView[] }
  | { status: 'error'; error: string };

export interface CloudAccountSaveInput {
  id?: string;
  provider?: string;
  label?: string;
  config?: Record<string, unknown>;
  /** 多字段明文凭据（键由描述符声明）；空串/缺省 = 保持原值。 */
  credentials?: Record<string, string>;
  /** 旧单值密钥（兼容）；新界面用 `credentials`。 */
  secret?: string;
  enabled?: boolean;
}
/** zx_20261018_1 批五：意图预览的回包（**零设备动作**，只落计划）。 */
export interface IntentPreviewPayload {
  planId: string;
  expiresIn: number;
  steps: IntentStep[];
  skipped: IntentSkip[];
  /** zx_20261029_2 M2: 计划由谁排出（`rule` 规则表 / `model` 模型兜底）。 */
  source?: 'rule' | 'model';
  /** 与 `source` 同源的人话标签（`规则解析` / `模型辅助解析`）。 */
  sourceLabel?: string;
}

/** zx_20261023_5 批三：渠道目录回包（**锁定的渠道不在 `channels` 里**——列表即权限）。 */
export interface DeviceChannelsPayload {
  channels: DeviceChannel[];
  gate: TeamGate;
  /** zx_20261029_2 M6: 渠道接入归 Pro——向导据此显示"需要专业版"而不是"团队版"。 */
  discoveryGate: ProGate;
}
/** zx_20261023_5 批三：渠道预检回包（`verdict.ok:false` 的 `reason` 直接上屏）。 */
export interface DeviceChannelAuthPayload {
  channelId: string;
  verdict: ChannelAuthorize;
  hasCredentials: boolean;
  gate: TeamGate;
  discoveryGate: ProGate;
}
/** zx_20261023_5 批三：miIO token 状态——**只有"有没有/是否密文"**，token 永不回渲染层。 */
export interface MiioTokenState {
  hasValue: boolean;
  encrypted: boolean;
  cipherAvailable: boolean;
}
/**
 * zx_20261027_3 M1b：状态直查回包——只覆盖 `cloud`/`miio`（MQTT/HA 有实时订阅，不重复轮询）。
 * `ok:false` 逐条带 `error`；`written:false` 表示**没有写回**（旧快照保持原样，不冒充此刻）。
 */
export interface DeviceStateRefreshPayload {
  refreshed: Array<{
    deviceId: string;
    name: string;
    protocol: string;
    ok: boolean;
    unsupported?: boolean;
    error?: string;
    state: Record<string, unknown> | null;
    source: string;
    written?: boolean;
  }>;
  skipped: Array<{ id: string; name: string; protocol: string; reason: string }>;
}
/** 意图执行的逐步结果（`ok`=全成；任一步失败如实列在 `steps` 里，不回滚）。 */
export interface IntentExecutePayload {
  planId: string;
  status: 'executed' | 'failed';
  steps: Array<{ call_name: string; action: string; ok: boolean; result?: string; error?: string }>;
}
export const devices = {
  list: (auditLimit?: number) => ipcCall<DevicesListPayload>('devices:list', { auditLimit }),
  // zx_20261013_1 批五: MQTT 配置态（装了没/配了没，**不触网**）+ 并联发现（配了 broker 才连）。
  mqttStatus: () => ipcCall<MqttStatusPayload>('devices:mqtt_status'),
  discover: () => ipcCall<{ discoveryRunning: boolean; mqttEnabled?: boolean; haEnabled?: boolean; mqttErrors?: string[] }>('devices:discover'),
  stop: () => ipcCall<{ discoveryRunning: boolean }>('devices:stop'),
  authorize: (deviceId: string, authorized: boolean) => ipcCall<AnsDevice>('devices:authorize', { deviceId, authorized }),
  // zx_20261027_3 M1b: 状态直查（只 cloud/miIO；页面可见时 30s 一次 + 手动刷新同一入口）。
  refreshStates: () => ipcCall<DeviceStateRefreshPayload>('devices:refresh_states'),
  // zx_20261014_1 批二: 改名——写 `wa_devices.alias`（"我叫它什么"）；空串=清除别名（回到自述名）。
  rename: (deviceId: string, alias: string) => ipcCall<AnsDevice>('devices:rename', { deviceId, alias }),
  // zx_20261018_1 批三: 指派房间——写 `wa_devices.room`（显式数据）；空串=清除（回到未分配）。
  setRoom: (deviceId: string, room: string) => ipcCall<AnsDevice>('devices:set_room', { deviceId, room }),
  control: (deviceId: string, action: string, args?: Record<string, unknown>) =>
    ipcCall<DeviceControlOutcome>('devices:control', { deviceId, action, args }),
  // zx_20261018_1 批五: 意图演练两跳——预览只落计划（不碰设备）；执行认领那份固定计划（只执行一次）。
  // zx_20261104_3 M4: 新形状 `{intent, params}`（支持 home.comfort / home.away）；
  //   旧签名 `(room, feeling)` 保留薄壳，按 home.comfort 兼容（未改页面照常可用）。
  intentPreview: (input: { intent: string; params: Record<string, unknown> } | string, feeling?: string) =>
    typeof input === 'string'
      ? ipcCall<IntentPreviewPayload>('devices:intent_preview', { room: input, feeling })
      : ipcCall<IntentPreviewPayload>('devices:intent_preview', input),
  intentExecute: (planId: string) => ipcCall<IntentExecutePayload>('devices:intent_execute', { planId }),
  // zx_20261017_1 批八: 三方云（涂鸦试点）——配置态只读不触网；Secret 只写不读。
  cloudStatus: () => ipcCall<CloudStatusPayload>('devices:cloud_status'),
  tuyaConfig: (cfg: { region?: string; accessId?: string; accessSecret?: string }) =>
    ipcCall<CloudStatusPayload>('devices:tuya_config', cfg),
  cloudSync: () => ipcCall<{ added: number; updated: number; total: number; skipped?: number }>('devices:cloud_sync'),
  // zx_20261101_2 M1: 设备云账号——列表 / 新建或修改 / 删除 / 测试 / 单账号同步。
  cloudAccounts: () => ipcCall<CloudAccountsPayload>('devices:cloud_accounts'),
  cloudAccountSave: (input: CloudAccountSaveInput) =>
    ipcCall<{ account: CloudAccountView }>('devices:cloud_account_save', input),
  cloudAccountDelete: (id: string) =>
    ipcCall<{ id: string; removedDevices: number; removedActions: number }>('devices:cloud_account_delete', { id }),
  cloudAccountTest: (id: string) => ipcCall<DeviceTestResult>('devices:cloud_account_test', { id }),
  cloudAccountSync: (id: string) =>
    ipcCall<{ added: number; updated: number; skipped: number; total: number }>('devices:cloud_account_sync', { id }),
  // zx_20261208_1 S6「口径上屏」：申请适配——**落成待办**（不是 toast）。
  //   `providerId` 可以是登记表里的 id，也可以是用户自由输入的厂商名（main 端走 unsupportedProviderResult）。
  providerRequests: (limit?: number) => ipcCall<ProviderRequestsPayload>('devices:provider_requests', { limit }),
  providerRequest: (providerId: string, note?: string) =>
    ipcCall<{ request: ProviderRequestView; created: boolean }>('devices:provider_request', { providerId, note }),
  providerRequestDelete: (id: string) => ipcCall<{ id: string }>('devices:provider_request_delete', { id }),
  // zx_20261022_3 批三: 测试连接——用户显式动作；`ok:false` 也是结果（带 `detail` 说清答了什么）。
  test: (target: DeviceTestTarget, deviceId?: string) =>
    ipcCall<DeviceTestResult>('devices:test', { target, deviceId }),
  // zx_20261023_5 批三: 渠道目录 / 渠道预检 / 米家 token（读写都不回 token）。
  channels: () => ipcCall<DeviceChannelsPayload>('devices:channels'),
  channelAuth: (channelId: string) => ipcCall<DeviceChannelAuthPayload>('devices:channel_auth', { channelId }),
  miioToken: (address: string, token?: string) =>
    ipcCall<MiioTokenState>('devices:miio_token', token === undefined ? { address } : { address, token }),
  // zx_20261121_2 M6：设备联动规则（Team `device_control` 闸；试运行零写入）。
  rulesList: () => ipcCall<{ rules: DeviceRule[]; runs: RuleRunRow[] }>('devices:rulesList'),
  ruleCreate: (input: unknown) => ipcCall<{ rule: DeviceRule }>('devices:ruleCreate', { input }),
  ruleUpdate: (id: string, input: unknown) => ipcCall<{ rule: DeviceRule }>('devices:ruleUpdate', { id, input }),
  ruleDelete: (id: string) => ipcCall<{ deleted: boolean }>('devices:ruleDelete', { id }),
  ruleToggle: (id: string, enabled: boolean) => ipcCall<{ enabled: boolean }>('devices:ruleToggle', { id, enabled }),
  rulePreview: (input: { id?: string; input?: unknown }) => ipcCall<{ preview: RulePreview }>('devices:rulePreview', input),
  ruleRuns: (ruleId?: string, limit?: number) => ipcCall<{ runs: RuleRunRow[] }>('devices:ruleRuns', { ruleId, limit }),
};

// ===== License（许可与激活，zx_20261005 M8）=====
// 返回形状取 main 侧**零依赖真源** `core/license.ts`（`LicenseState`），仅类型引用，打包期擦除。
// zx_20261017_1 批五: `license:status` 在许可本体旁**并列**席位用量（`seatUsage` 一处算），
//   界面按此组合类型接收，不在前端另数一边。
export interface LicenseStatus extends LicenseState {
  seats: SeatUsage;
  /** 本档设备绑定上限（main 由 `licenseDeviceCap` 派生；界面只透传，不写死 3/20）。 */
  deviceCap: number;
}
/**
 * zx_20261123_1「创·限」：创始人模式状态（形状同 main `core/founder-mode.ts`）。
 * `available=false`（打包版）⇒ 设置页**不渲染**该栏——不是隐藏，是这一版没有这项能力。
 */
export interface FounderModeState { available: boolean; enabled: boolean }
export const license = {
  status: () => ipcCall<LicenseStatus>('license:status'),
  /** 激活：main 侧**验签通过才落库**；坏件抛 `IpcError('LICENSE_INVALID')`，`message` 即如实原因。 */
  activate: (licenseText: string) => ipcCall<LicenseStatus>('license:activate', licenseText),
  /** 定价与权益（zx_20261005 M11）——真源 `core/pricing.ts`（与 `feature-limits.ts` 同一把尺）；渲染层不自带价格。 */
  pricing: () => ipcCall<LicensePricingPayload>('license:pricing'),
  /** zx_20261220_1 S2：提交云许可取件（含 sku）；待签/拒绝/已激活均回 status + message（不抛假成功）。 */
  claimSubmit: (orderNo: string, sku: string) =>
    ipcCall<LicenseClaimResponse>('license:claim_submit', { orderNo, sku }),
  /** 轮询同一订单取件（幂等；已签发时自动本地验签激活并带 license 状态）。 */
  claimPoll: (orderNo: string) =>
    ipcCall<LicenseClaimResponse>('license:claim_poll', { orderNo }),
  /** 桌面内受控收银台窗口（仅 https://*.mbd.pub；main 校验）。 */
  openCheckout: (sku: string) => ipcCall<{ ok: boolean; sku: string }>('license:open_checkout', { sku }),
  /** 系统浏览器兜底打开同一商品页。 */
  checkoutFallback: (sku: string) => ipcCall<{ ok: boolean; sku: string }>('license:checkout_fallback', { sku }),
  /** 档位能力对照（zx_20261018_2 批五）——真源 `core/tier-catalog.ts`；`included` 与真实软闸同一判据。 */
  catalog: () => ipcCall<TierCatalogPayload>('license:catalog'),
  /** 档位用量（zx_20261022_3 批九）——真源 `core/tier-usage.ts`；项目/席位/并发复用既有计数。 */
  usage: () => ipcCall<TierUsagePayload>('license:usage'),
  /** zx_20261023_5 批五: 云端权益**只读缓存**（不发请求）——设置页据此显示同步结果/不可达原因。 */
  cloud: () => ipcCall<CloudEntitlementPayload>('license:cloud'),
  /** 手动重拉一次（main 侧 5 秒有界、失败 fail-open）；`reason` 为本次如实原因。 */
  cloudRefresh: () => ipcCall<CloudEntitlementPayload & { reason: string | null }>('license:cloud_refresh'),
  /** zx_20261029_2 M6: 单项 Pro 能力只读裁定（面板先禁用，不让用户点了才看报错）。 */
  proFeature: (feature: ProFeature) => ipcCall<ProFeatureGatePayload>('license:pro_feature', feature),
  /** 应用版本（唯一真源 `app.getVersion()`）。 */
  appVersion: () => ipcCall<string>('app:version'),
  /** zx_20261123_1「创·限」：创始人模式只读状态（仅开发版 available=true）。 */
  founder: () => ipcCall<FounderModeState>('license:founder'),
  /** 创始人模式开关（仅开发版）；写库 + 即时生效，返回最新状态。 */
  founderSet: (on: boolean) => ipcCall<FounderModeState>('license:founderSet', on),
};

// ===== 社区版广告位（zx_20261218_14 S2/S3）=====
export interface AdsStatePayload {
  tier: string;
  adsRelevant: boolean;
  enabled: boolean;
  feed: { available: boolean; stale: boolean; campaignCount: number; fetchedAt: number | null };
}
export interface AdTickPayload {
  show: boolean;
  trigger?: 'idle' | 'long_task';
  surface?: string;
  campaign?: AdCampaign;
  reason?: string;
}
export const ads = {
  tick: (input: { visible: boolean; lastActivityAtMs: number }) => ipcCall<AdTickPayload>('ads:tick', input),
  open: (campaignId: string) => ipcCall<{ ok: boolean; reason?: string }>('ads:open', { campaignId }),
  dismiss: (campaignId: string, mode: 'close' | 'mute' = 'close') =>
    ipcCall<{ ok: boolean; reason?: string }>('ads:dismiss', { campaignId, mode }),
  getState: () => ipcCall<AdsStatePayload>('ads:getState'),
  setEnabled: (enabled: boolean) => ipcCall<{ ok: boolean; enabled: boolean }>('ads:setEnabled', { enabled }),
};

// zx_20261219_1 S2：桌面端基本信息匿名上报（设置页开关 + 状态）。
export interface UsageReportStatePayload {
  enabled: boolean;
  lastReportedAt: string | null;
  endpoint: string;
}
export const usageReport = {
  getState: () => ipcCall<UsageReportStatePayload>('usage:getState'),
  setEnabled: (enabled: boolean) => ipcCall<{ ok: boolean; enabled: boolean }>('usage:setEnabled', { enabled }),
};

// ===== ANS 端口/托管（zx_20261005 M21 / K-11）=====
// 缺省地址**单一真源**在 `@worker-ant/shared-types`（renderer 不直引，经 main 过桥——见 `ipc/ans.ipc.ts`）。
export interface EngineBuildInfo {
  sourceAvailable: boolean;
  sourceBuild: string | null;
  sourceMtimeMs: number | null;
  distMtimeMs: number | null;
  processStartedAtMs: number;
  stale: boolean;
  reason: string;
}

export const engine = {
  buildInfo: () => ipcCall<EngineBuildInfo>('engine:buildInfo'),
  /** zx_20261204_11 A：首屏成本行的本机生效口径（显式设置或引擎缺省，带 source）。 */
  precheckLimits: () => ipcCall<PrecheckLimits>('engine:precheckLimits'),
};

export const ans = {
  /** ANS 地址缺省真源（仅显示用 fallback / placeholder / 示例；含用户配置值请走 `settings:getAll`）。 */
  defaults: () => ipcCall<{ baseUrl: string }>('ans:defaults'),
  /** 当前生效地址 + 托管状态（`managed`/`pid`/`reason`）+ 凭据三态（`configured`/`isDev`，zx_20261005 M16）。 */
  status: () => ipcCall<{ baseUrl: string; managed: boolean; pid: number | null; reason: string; configured: boolean; isDev: boolean }>('ans:status'),
  /** 显式拉起本地 ANS（不可达且本地且有入口才起）；返回如实结果。 */
  start: () => ipcCall<{ started: boolean; reachable: boolean; reason: string }>('ans:start'),
  /** 停止**本进程拉起的** ANS。 */
  stop: () => ipcCall<{ stopped: boolean }>('ans:stop'),
};

// ===== 示例项目（zx_20261012_1 批四）=====
// 一键载入/删除示例内容，与真实数据隔离（`wa_projects.is_sample`）。真逻辑在 main 侧 `core/sample-project.ts`。
export const sample = {
  install: () => ipcCall<{ projectId: string; created: boolean }>('sample:install'),
  remove: () => ipcCall<{ removed: boolean }>('sample:remove'),
};

// ===== ANS Proxy（带 HMAC 签名）=====
export const ansProxy = {
  get: <T>(path: string) => ipcCall<T>('ans-proxy:get', path),
  /**
   * zx_20260930 M15-⑤: 带分页元数据的列表读取。
   * 与 `get` 的差别**只在能不能看见 `total`/`has_more`**：`ipcCall` 会把返回值剥一层 `.data`，
   * 而元数据是 `data` 的兄弟键，经 `get` 会一并被丢掉（界面于是分不清"就这么多"与"只给了前 100"）。
   */
  getPaged: <T>(path: string) => ipcCall<AnsPage<T>>('ans-proxy:getPaged', path),
  /**
   * zx_20261107_1 B6: **完整信封**读取——`get` 剥一层 `.data` 后只剩数组，列表旁的兄弟键
   *   （`/models/recommended` 的 `use_cases`/`provider_currency`）会被静默丢掉。
   *   本通道剥一层后拿到的就是 ANS 原始回包 `{ data, use_cases, provider_currency }`。
   */
  getRaw: <T>(path: string) => ipcCall<T>('ans-proxy:getRaw', path),
  post: <T>(path: string, body?: unknown) => ipcCall<T>('ans-proxy:post', path, body),
  put: <T>(path: string, body?: unknown) => ipcCall<T>('ans-proxy:put', path, body),
  delete: <T>(path: string) => ipcCall<T>('ans-proxy:delete', path),
};

// zx_20261128_3 P1-c（RSI-6）：建议卡读/写。写口只传 cardId，服务端重算卡片后建任务。
export type { ImprovementCard };
export const improvement = {
  cards: (projectId?: string, limit?: number) =>
    ipcCall<{ cards: ImprovementCard[]; errors: Array<{ source: string; message: string }> }>('improvement:cards', { projectId, limit }),
  createTask: (input: { projectId: string; cardId: string; dependsOnTaskId?: string; extraDependsOn?: string[] }) =>
    ipcCall<{ id: string; title: string; dependsOn: string; created: boolean; merged: boolean }>('improvement:createTask', input),
};
