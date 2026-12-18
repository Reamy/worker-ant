/**
 * zx_20261213_3 S2「任务详情各状态核心信息一屏直达」——六态「最关键几项」唯一真源。
 *
 * 病根（方案 §1.2 T4）：上轮已定「首屏四块 + 默认展开段 ≤2」，但「各状态下最关键的那几项」
 * 尚未按状态分桶——运行中看什么、暂停看什么、已完成看什么各不同，核心信息仍散在结论/过程/证据三段。
 *
 * 治法（方案 §2 P2「一屏直达·各态有别」，老子「少则得」、米勒 7±2）：把「状态 → 该态最关键的几项」
 * 收成**一张常量表** `STATE_CORE_INFO`（六键 = pending/running/paused/failed/completed/archived），
 * 首屏只渲染该态清单，其余归段。值由页面既有真源填充，本模块只做「列哪几项」与「值是否已知」，
 * 不另算第二份口径（P6 一处真源）。
 *
 * 纪律：零 React、零 IPC、零副作用——纯常量 + 纯函数，可在单测与 rr 脚本里直接 import。
 * 三深操作（调预算 / 看里程碑并执行 / 看产出物）全态一次直达的守序线不落在此文件，落在受控回归
 * `scripts/rr_zx_20261213_3_s2.ts`（每态展开次数 ≤1 的静态判据）。
 */

/** 六态键（与 `wa_tasks.status` 的收束口径一致；其余 11 个状态取值归一入这六键）。 */
export type CoreStateKey = 'pending' | 'running' | 'paused' | 'failed' | 'completed' | 'archived';

/** 各「关键项」的稳定取值键（标签人话名在 `STATE_CORE_INFO` 里，键只作程序用与受控回归锚点）。 */
export type CoreInfoKey =
  | 'nextStep'
  | 'model'
  | 'steps'
  | 'budgetWater'
  | 'pauseReason'
  | 'needYou'
  | 'failureReason'
  | 'conclusion'
  | 'deliverables'
  | 'quality'
  | 'goal'
  | 'archiveReason';

/** 一条核心信息：`key` 稳定锚点、`label` 首屏人话词。 */
export interface CoreInfoItem {
  readonly key: CoreInfoKey;
  readonly label: string;
}

/**
 * 六态核心信息清单（**同一张常量表，名字即契约**——受控回归逐态断言六键非空，不接受等价常量名）。
 * 每态只列「最关键几项」：running 看模型/步数/预算水位/下一步；paused 看暂停原因/要你做什么/下一步；
 * completed 看结论/产出物；failed 看失败原因/下一步；pending 看下一步/预算；archived 看归档原因/产出物。
 */
export const STATE_CORE_INFO: Record<CoreStateKey, readonly CoreInfoItem[]> = {
  pending: [
    { key: 'nextStep', label: '下一步' },
    { key: 'budgetWater', label: '预算水位' },
  ],
  running: [
    { key: 'model', label: '模型' },
    { key: 'steps', label: '步数' },
    { key: 'budgetWater', label: '预算水位' },
    { key: 'nextStep', label: '下一步' },
  ],
  paused: [
    { key: 'pauseReason', label: '暂停原因' },
    { key: 'needYou', label: '要你做什么' },
    { key: 'nextStep', label: '下一步' },
  ],
  failed: [
    { key: 'failureReason', label: '失败原因' },
    { key: 'nextStep', label: '下一步' },
  ],
  // zx_20261214_1 B0（M25）：completed 一屏只留一块——结论 / 产出物 / 完成质量 / 目标达成
  //   各一份；完成质量的「重复格」与目标达成行从 TaskCompletionReport 移除，不在这里删字段。
  completed: [
    { key: 'conclusion', label: '结论' },
    { key: 'deliverables', label: '产出物' },
    { key: 'quality', label: '完成质量' },
    { key: 'goal', label: '目标达成' },
  ],
  archived: [
    { key: 'archiveReason', label: '归档原因' },
    { key: 'deliverables', label: '产出物' },
  ],
};

/**
 * 把任意状态原值（`wa_tasks.status` 的 11 个取值之一）归一为六态键；
 * 非六态 / 未知 ⇒ `null`（整卡不渲染，不猜）。归一规则与 `task-status-presentation.ts` 的阶段归并同源：
 *   pending→pending；planning/preparing/investigating/executing/running→running；
 *   paused/stabilizing→paused；failed→failed；completed→completed；archived→archived。
 */
export function resolveCoreStateKey(status: unknown): CoreStateKey | null {
  switch (typeof status === 'string' ? status : '') {
    case 'pending':
      return 'pending';
    case 'planning':
    case 'preparing':
    case 'investigating':
    case 'executing':
    case 'running':
      return 'running';
    case 'paused':
    case 'stabilizing':
      return 'paused';
    case 'failed':
      return 'failed';
    case 'completed':
      return 'completed';
    case 'archived':
      return 'archived';
    default:
      return null;
  }
}

/** 页面喂来的既成事实（值已是**可读文本**；缺值 / 空串由 `buildStateCoreInfo` 判「未采集」）。 */
export interface CoreInfoFacts {
  nextStep?: string | null;
  model?: string | null;
  steps?: string | null;
  budgetWater?: string | null;
  pauseReason?: string | null;
  needYou?: string | null;
  failureReason?: string | null;
  conclusion?: string | null;
  deliverables?: string | null;
  quality?: string | null;
  goal?: string | null;
  archiveReason?: string | null;
}

/**
 * zx_20261214_2 S2：核心信息项可挂的**动作标识**（只有这四种，全部指向页面**既有**动作：
 *   调预算 → 既有「预算账位」锚点 `#stage-budget`；看里程碑 → 既有 `#stage-milestones`；
 *   看产出物 → 既有 `#stage-artifacts`；恢复 → 既有 `handleResume`）。
 * 本类型只是「点哪个」的**名字**，不含任何动作实现——渲染层把名字交回页面，页面转调既有函数，
 * 故不新造第二套动作逻辑（P1 一处真源）。
 */
export type CoreAction = 'adjustBudget' | 'openMilestones' | 'openDeliverables' | 'resume';

/** 动作标识 + 首屏人话词（按钮文案由这里出，页面不另写一套字面量）。 */
export interface CoreActionHint {
  readonly id: CoreAction;
  readonly label: string;
}

/**
 * 「下一步」项在各态该给哪个直达入口（S2 治「关键几项只是文字不能点」）。
 *
 * 取舍（按态给对应动作，不硬凑）：running 最常动的是预算水位→调预算；paused/failed 的下一步就是恢复
 *   （点击转调页面既有 `handleResume`，不新写恢复流程）；pending 尚未开跑，先看里程碑/依赖就绪情况；
 *   completed/archived 的核心清单里本就没有「下一步」项，故为 `null`（不凭空造入口）。
 *
 * 纪律：本表**不写进** `STATE_CORE_INFO`（那张表的「列哪几项」是 zx_20261213_3 S2 的契约，不动它）——
 *   「项 → 动作」只是渲染层附加的元数据，由 `buildStateCoreInfo` 派生时挂到 `nextStep` 项上。
 */
const NEXT_STEP_ACTION: Record<CoreStateKey, CoreActionHint | null> = {
  pending: { id: 'openMilestones', label: '看里程碑' },
  running: { id: 'adjustBudget', label: '调预算' },
  paused: { id: 'resume', label: '恢复' },
  failed: { id: 'resume', label: '恢复' },
  completed: null,
  archived: null,
};

/** 某态「下一步」项的动作提示；未知态或无该动作 ⇒ `null`（调用方据此退为纯文字，与改造前一致）。 */
export function nextStepActionFor(stateKey: CoreStateKey | null): CoreActionHint | null {
  if (!stateKey) return null;
  return NEXT_STEP_ACTION[stateKey] ?? null;
}

/** 渲染就绪的核心信息行：`known=false` 时 `text` 为「未采集」（不可知须显式标注，不编数）。 */
export interface CoreInfoField {
  readonly key: CoreInfoKey;
  readonly label: string;
  readonly text: string;
  readonly known: boolean;
  /**
   * zx_20261214_2 S2：该项可直达的动作（仅「下一步」项可能有）；缺省 = 纯文字、不可点
   * ——与改造前逐字一致，不为凑「可点」给不可操作的项硬塞入口。
   */
  readonly action?: CoreActionHint;
}

/**
 * 由 `STATE_CORE_INFO` 派生某态的渲染清单：只渲染该态列出的几项，其余不在清单内（其余归段）。
 * `stateKey` 为 `null`（状态不认识）⇒ 返回空清单，调用方整卡不渲染。
 */
export function buildStateCoreInfo(stateKey: CoreStateKey | null, facts: CoreInfoFacts): CoreInfoField[] {
  if (!stateKey) return [];
  return STATE_CORE_INFO[stateKey].map((item) => {
    const raw = facts[item.key];
    const known = typeof raw === 'string' && raw.trim() !== '';
    const base: CoreInfoField = { key: item.key, label: item.label, text: known ? (raw as string) : '未采集', known };
    // S2（zx_20261214_2）：**派生口径不变**——列哪几项、文本、是否已知三条仍与改造前逐字一致；
    //   只给「下一步」项额外挂一个动作名（页面据此渲染可点入口），其余项没有任何改动。
    if (item.key !== 'nextStep') return base;
    const action = nextStepActionFor(stateKey);
    return action ? { ...base, action } : base;
  });
}