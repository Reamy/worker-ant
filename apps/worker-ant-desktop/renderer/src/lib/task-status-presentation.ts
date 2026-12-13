/**
 * 任务状态**呈现**的唯一真源（zx_20261208_4 S1「一处真源」，P1）。
 *
 * 病根（方案 §5 S1 的实测基线）：`pages/TaskDetailPage.tsx` 里散着 **30+ 处** `status === 'xxx'`
 * 形态判断——「已暂停要不要显示横幅」「已完成要不要开证据段」「哪些算在跑」「哪些算终态」
 * 各写一遍。于是同一件事（这个状态该长什么样、下一步该谁做什么）在同一页面里有 N 份实现，
 * 新增/改名一个状态时**没有任何判据**能说清"还有哪几处漏了"（zx_20261208_4 §5.2 的基线复核命令）。
 *
 * 治法（庄子·庖丁解牛：依乎天理）：把「状态 → {阶段 stage / 色调 tone / 词 label / 下一步 nextAction}」
 * 收成**一处纯映射**，页面只负责画。**不新增状态、不改状态机**（全局边界 2），
 * 只把既有 11 个取值如实分到 5 个阶段里。
 *
 * 口径（与既有真源的关系，刻意不另立第二份）：
 *   · `label` / `tone` **不在此处重抄**——直接引 `lib/status-view.ts` 的 `TASK_STATUS_LABEL` /
 *     `TASK_STATUS_TONE`（那是词表与色板的真源，此处只做"取值域穷举 + 阶段归并"）。
 *   · 未知取值：`label` **如实回显原值**（维特根斯坦·意义即用法：不认识的词不能伪装成某个已知态），
 *     `stage='unknown'`、`tone` 取中性灰；空值（`''`/`undefined`/`null`）回显为「未提供状态」——
 *     "没给状态"与"是某个状态"不是一回事（P6 诚实）。
 *   · 阶段数 = **5**（米勒 7±2 / P3 减法）：排队 / 准备 / 在跑 / 等你 / 已了结。
 *     `unknown` **不是第 6 个阶段**，它是"没有阶段"的诚实兜底。
 *
 * 纪律：**零 React、零 IPC、零副作用**——纯函数，可在单测与 rr 脚本里直接 import。
 */
import { TASK_STATUS_LABEL, TASK_STATUS_TONE, statusText } from './status-view';

/**
 * 任务状态的**全部**取值，顺序与权威定义 `packages/shared-types/src/project.ts` 的
 * `TaskStatus` 一致（取值域 = `wa_tasks.status`）。
 *
 * 为什么这里要再列一遍：`TaskStatus` 是**类型**，运行时不可枚举；而"覆盖全部状态"必须是
 * **可机检**的事实（单测用例数的分母、词表键集对齐的比对对象）。这份常量就是那个分母。
 * ⚠ 它与 `TASK_STATUS_LABEL` 的键集**必须一致**——单测里直接断言，不一致就红。
 */
export const ALL_TASK_STATUS = [
  'pending',
  'planning',
  'preparing',
  'executing',
  'running',
  'paused',
  'investigating',
  'stabilizing',
  'completed',
  'failed',
  'archived',
] as const;

/** 任务状态取值（运行时字符串联合）。 */
export type TaskStatusKey = (typeof ALL_TASK_STATUS)[number];

/**
 * 任务**阶段**：用户在界面上只需要认这五段（P3 减法，段 ≤5）。
 *
 * - `queued` 排队中：还没轮到它跑
 * - `preparing` 准备中：机器在拆题 / 备料 / 调查，人不用插手
 * - `running` 在跑：有执行体在动
 * - `waiting_you` 等你：暂停 / 冷却观察——**这一步的球在用户这边**
 * - `closed` 已了结：已完成 / 失败 / 已归档，进入"回看与复盘"
 * - `unknown` **没有阶段**（状态取值不认识，如实兜底，不算第六段）
 */
export type TaskStage = 'queued' | 'preparing' | 'running' | 'waiting_you' | 'closed' | 'unknown';

/** 阶段的短词（页面若要显示"到哪了"，引这一份，不再各写一遍）。 */
export const TASK_STAGE_LABEL: Record<TaskStage, string> = {
  queued: '排队中',
  preparing: '准备中',
  running: '执行中',
  waiting_you: '等你处理',
  closed: '已了结',
  unknown: '状态未识别',
};

/**
 * 状态归属的阶段。**按既有取值域穷举**（新增状态必须在这里落一格，否则类型检查会红）。
 */
const STAGE_OF: Record<TaskStatusKey, Exclude<TaskStage, 'unknown'>> = {
  pending: 'queued',
  planning: 'preparing',
  preparing: 'preparing',
  investigating: 'preparing',
  executing: 'running',
  running: 'running',
  paused: 'waiting_you',
  stabilizing: 'waiting_you',
  completed: 'closed',
  failed: 'closed',
  archived: 'closed',
};

/**
 * 「下一步该谁做什么」——一句话，且**每个状态只允许一句**（P1：一个状态一种说法）。
 *
 * 判据：机器自己在动的态（planning/preparing/investigating/executing/running）不给"该你点"的指令
 * （与 `lib/task-actions.ts` 的 `primary: null` 同口径）；只有 paused/stabilizing 才把球交回用户。
 */
const NEXT_ACTION_OF: Record<TaskStatusKey, string> = {
  pending: '等机器取件；要它立刻跑就点「执行」',
  planning: '机器在拆任务——不用你操作，等它进执行',
  preparing: '机器在备料（上下文/工具）——不用你操作',
  investigating: '机器在调查——不用你操作',
  executing: '机器在跑——读进度即可；要改方向就「追加输入」',
  running: '机器在跑——读进度即可；要改方向就「追加输入」',
  paused: '在等你：回一句 / 批一下 / 点「恢复」',
  stabilizing: '状态抖动已进冷却——需要你确认后放回队列',
  completed: '已收口——看交付与验收；不合格可「重新执行」',
  failed: '失败了——「恢复（保留对话）」继续，或「重试」清空重跑',
  archived: '已归档（放弃）——不再参与完成/失败，可「以原题面新建」',
};

/** 空值（没给状态）的诚实回显：不冒充任何已知态。 */
const EMPTY_STATUS_LABEL = '未提供状态';

/**
 * 逐状态的布尔派生。
 *
 * 为什么给 flags 而不是让页面继续写 `status === 'x'`：页面里那些判断真正想问的往往是
 * "算不算在跑 / 算不算终态 / 要不要开证据段"，把它们**命名**出来，页面就不再各写一遍比较式
 * （S1 的验收口径即"页面里 `status ===` ≤5 处"）。
 */
export interface TaskStatusFlags {
  /** 逐状态精确判别（11 个，与 `ALL_TASK_STATUS` 一一对应）。 */
  readonly isPending: boolean;
  readonly isPlanning: boolean;
  readonly isPreparing: boolean;
  readonly isExecuting: boolean;
  readonly isRunning: boolean;
  readonly isPaused: boolean;
  readonly isInvestigating: boolean;
  readonly isStabilizing: boolean;
  readonly isCompleted: boolean;
  readonly isFailed: boolean;
  readonly isArchived: boolean;
  /** `executing | running`——"有执行体在跑"（时钟要跳、过程段要开的就是这两个）。 */
  readonly isRunningNow: boolean;
  /** `executing | running | investigating`——机器正在动（人不必插手）。 */
  readonly isActive: boolean;
  /** `completed | failed`——子项**收口闸**口径（弃 ≠ 败，故不含 `archived`）。 */
  readonly isSettledOutcome: boolean;
  /** `completed | failed | archived`——已了结（可复盘、可归档）。 */
  readonly isTerminal: boolean;
  /** `paused | stabilizing`——球在用户这边。 */
  readonly isWaitingHuman: boolean;
}

/** `presentTaskStatus` 的返回值（页面只消费这一个形状）。 */
export interface TaskStatusPresentation {
  /** 原值（未知时如实回显；空值 → 空串）。 */
  readonly status: string;
  /** 是不是 `ALL_TASK_STATUS` 里的已知取值（`false` 时其余字段都是诚实兜底，不是猜的）。 */
  readonly known: boolean;
  readonly stage: TaskStage;
  readonly stageLabel: string;
  /** 色调类名（真源：`lib/status-view.ts` 的 `TASK_STATUS_TONE`；未知取中性灰）。 */
  readonly tone: string;
  /** 人话词（真源：`TASK_STATUS_LABEL`；未知如实回显原值；空值「未提供状态」）。 */
  readonly label: string;
  /** 下一步该谁做什么（一句话；未知/空值给"别按已知态处理"的诚实说明）。 */
  readonly nextAction: string;
  readonly flags: TaskStatusFlags;
}

/** 判定某原值是否为已知状态；是则返回它的 key（类型收窄）。 */
function knownStatusOf(raw: string): TaskStatusKey | null {
  return (ALL_TASK_STATUS as readonly string[]).includes(raw) ? (raw as TaskStatusKey) : null;
}

/** 构造逐状态布尔（未知取值全 false——"不是任何已知态"是事实，不是缺失）。 */
function buildFlags(key: TaskStatusKey | null): TaskStatusFlags {
  const at = (k: TaskStatusKey): boolean => key === k;
  const isExecuting = at('executing');
  const isRunning = at('running');
  const isCompleted = at('completed');
  const isFailed = at('failed');
  return {
    isPending: at('pending'),
    isPlanning: at('planning'),
    isPreparing: at('preparing'),
    isExecuting,
    isRunning,
    isPaused: at('paused'),
    isInvestigating: at('investigating'),
    isStabilizing: at('stabilizing'),
    isCompleted,
    isFailed,
    isArchived: at('archived'),
    isRunningNow: isExecuting || isRunning,
    isActive: isExecuting || isRunning || at('investigating'),
    isSettledOutcome: isCompleted || isFailed,
    isTerminal: isCompleted || isFailed || at('archived'),
    isWaitingHuman: at('paused') || at('stabilizing'),
  };
}

/**
 * 把一个任务状态（可能是任意载荷）翻成**唯一的呈现结论**。
 *
 * 纯函数：同输入同输出，不读时间、不读全局、不抛错（`undefined`/`null`/脏值都有诚实出口）。
 *
 * @param status 任务的 `status` 原值（`wa_tasks.status`），允许 `unknown`/脏值
 */
export function presentTaskStatus(status: unknown): TaskStatusPresentation {
  const raw = typeof status === 'string' ? status : '';
  const key = knownStatusOf(raw);

  // 未知取值：不伪造成某个已知态——阶段"没有"，词"原值原样"，方向"以事件时间线为准"。
  if (!key) {
    const label = raw === '' ? EMPTY_STATUS_LABEL : statusText(TASK_STATUS_LABEL, raw);
    return {
      status: raw,
      known: false,
      stage: 'unknown',
      stageLabel: TASK_STAGE_LABEL.unknown,
      tone: raw === '' ? 'bg-paper' : TASK_STATUS_TONE[raw] || 'bg-paper',
      label,
      nextAction: raw === ''
        ? '状态缺失——按事件时间线判断，别当作任何已知态'
        : '状态取值不认识——以事件时间线为准，别按某个已知态处理',
      flags: buildFlags(null),
    };
  }

  const stage = STAGE_OF[key];
  return {
    status: raw,
    known: true,
    stage,
    stageLabel: TASK_STAGE_LABEL[stage],
    tone: TASK_STATUS_TONE[key] || 'bg-paper',
    label: statusText(TASK_STATUS_LABEL, key),
    nextAction: NEXT_ACTION_OF[key],
    flags: buildFlags(key),
  };
}
