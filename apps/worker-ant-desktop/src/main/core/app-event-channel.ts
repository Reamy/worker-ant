/**
 * S6 · 实时事件通道（方案 `plans/improve/zx_20261202_1.md` §4.3.4）
 *
 * 方案原句：「main: event-bus（已有）→ 白名单事件 → preload 单一 onAppEvent → renderer 一个 store（按 key 订阅）
 *   事件：task.updated / node.presence / deliverable.created / approval.needed / device.state
 *   节流：100ms 合并；断线兜底：60s 全量刷新（只保留 1 处）」
 *
 * 本文件是这条链路的**main 侧第一段**，只做两件事：
 *   ① 把 `core/event-bus.ts` 里真实存在的几十种细粒度事件**归一到方案点名的 5 类**（白名单）；
 *   ② 提供一个**单一 sink** 的转发器——未登记的类型（如 `foo.bar`）一律返回 `null`/不调用 sink，
 *      这正是「白名单之外一律不转发」的可机检形态（rr 用假 sink 断言 0 次）。
 *
 * 为什么是「归类」而不是「挑 5 个原样放行」：
 *   方案要的是"一条通道"，而既有事件面有几十种（任务/文件/项目/节点/渠道/终端/设备/交付物…）。
 *   若只放行 5 种字面类型，其余二十几种（IM 消息、渠道启停、记忆沉淀…）会在界面上**静默失联**。
 *   因此这里给出**全量归类表**：每一个真实事件都必须落到 5 类之一（`event-bus.ts` 的 EventType
 *   联合由 rr 逐条核验覆盖），载荷原样保留（含原始 `type`），既有 `onTaskEvent` 消费点语义不变。
 *
 * 边界（方案 §5 S6「不做」）：**不引入 WebSocket 服务端**——本文件只复用既有 IPC 与事件总线。
 */

/**
 * 白名单：方案 §4.3.4 逐字列出的 5 个事件名（顺序也与方案一致）。
 *
 * rr 断言「恰为 5 个且逐一与方案一致」——所以这里必须是**单一真源**，
 * 不允许在别处（如 renderer store 里）再手抄一份同名清单。
 */
export const APP_EVENT_WHITELIST = [
  'task.updated',
  'node.presence',
  'deliverable.created',
  'approval.needed',
  'device.state',
] as const;

/** 白名单事件类型（从常量派生，避免第二份字面量） */
export type AppEventType = (typeof APP_EVENT_WHITELIST)[number];

/**
 * 渲染进程订阅的 IPC 通道名（**唯一一处常量定义**）。
 *
 * 方案 §4.3.4「preload 单一 onAppEvent」——通道名只在这里出现一次，
 * `main/index.ts` 的 `webContents.send` 与 `preload/index.ts` 的 `ipcRenderer.on` 都引它。
 */
export const APP_EVENT_CHANNEL = 'app:event';

/** 转发到渲染进程的信封形状（preload 原样透传给 renderer store）。 */
export interface AppEventEnvelope {
  /** 白名单类别（5 类之一） */
  type: AppEventType;
  /** 订阅键：renderer 侧 `subscribe(key, cb)` 用它分域 */
  key: string;
  /** 原始事件体（含原始 `type`/`taskId`/`taskTitle`…，旧消费点语义不变） */
  payload: Record<string, unknown>;
  /** 事件时刻（ISO 字符串；由调用方给则用之，否则取当前时刻） */
  at: string;
}

/** 类别 → 订阅键（renderer store 的 key 只有这 5 个，方案 §4.3.4「按 key 订阅」）。 */
const KEY_OF: Record<AppEventType, string> = {
  'task.updated': 'tasks',
  'node.presence': 'nodes',
  'deliverable.created': 'deliverables',
  'approval.needed': 'approvals',
  'device.state': 'devices',
};

/**
 * 精确归类表：优先于前缀规则（例如 `task.awaiting_input` 属「要你管」⇒ approval.needed，
 * 而不是落到 `task.` 前缀的 task.updated）。
 */
const EXACT_CLASS: Record<string, AppEventType> = {
  // 「要你管」域：任务在等输入 / 知识待办 / 模型建议 / IM 未读 / 前瞻到期
  'task.awaiting_input': 'approval.needed',
  // zx_20261220_3 S5：IM 答复落账 / 设备计划审批决定——同属「要你管」域（待办即时刷新）。
  'task.answer_recorded': 'approval.needed',
  'external.intent_decided': 'approval.needed',
  // zx_20261218_14 S4：跨机派单待接收端管理员确认——属「要你管」域（授权台/徽标/面板即时刷新）。
  'node.request_pending_admin': 'approval.needed',
  'knowledge.changed': 'approval.needed',
  'model.advisor.changed': 'approval.needed',
  'im.unread': 'approval.needed',
  'prospective.due': 'approval.needed',
  // S2（zx_20261208_4 §5）：导航徽标四数（`/tasks` 需你管 · `/inbox` 待审 · `/` 自进化待批 · `/im` 未读）
  //   ——**都属「要你管」域**（每一个数就是一句「有这几件等你」），故归 approval.needed。
  //   由 `core/nav-badges.ts` 一处算好、只在**值跃迁**时推；renderer 只 setState，绝不自算。
  'nav.badges': 'approval.needed',
  // 在场域：主进程每 20s 聚合的执行在场快照
  'presence.update': 'node.presence',
  // 任务域：记忆沉淀会改变任务详情的"已注入记忆"面（同屏同源）
  'memory.changed': 'task.updated',
  // 任务域：张力自动调整（main 内部推送类型，非 EventBus EventType）
  'tension.auto_adjusted': 'task.updated',
};

/**
 * 前缀归类表（顺序即优先级，逐条首个命中即用）。
 *
 * 说明每一行为什么归到这一类（方案 §4.3.4 只给了 5 个名字，归类理由必须写清，不许"随便塞"）：
 *   · device.*      → device.state     设备发现/状态流转，设备面板唯一消费面
 *   · deliverable.* → deliverable.created 交付物注册/状态/运行态，成果页唯一消费面
 *   · node.*        → node.presence    节点在场/心跳/派单收口，协同面板消费面
 *   · channel.*     → node.presence    渠道在线与否是"那一端还在不在"的在场语义
 *   · external.*    → node.presence    外部 AI 终端/门态/调用，协同与待办同源
 *   · im.*          → node.presence    消息到达 = 另一端在场且说了话（IM 页据此自愈）
 *   · task.*        → task.updated     任务一切变化
 *   · file.*        → task.updated     文件产物变化挂在任务上（任务详情实时累积）
 *   · project.*     → task.updated     项目状态/里程碑变化，总览与项目详情消费面
 */
const PREFIX_CLASS: ReadonlyArray<readonly [string, AppEventType]> = [
  ['device.', 'device.state'],
  ['deliverable.', 'deliverable.created'],
  ['node.', 'node.presence'],
  ['channel.', 'node.presence'],
  ['external.', 'node.presence'],
  ['im.', 'node.presence'],
  ['task.', 'task.updated'],
  ['file.', 'task.updated'],
  ['project.', 'task.updated'],
];

/**
 * 把一个原始事件类型归一到白名单类别。
 *
 * @returns 5 类之一；**未登记的类型返回 `null`**（＝不转发，方案「白名单之外一律不转发」）。
 */
export function classifyAppEvent(rawType: string): AppEventType | null {
  if (typeof rawType !== 'string' || rawType === '') return null;
  const exact = EXACT_CLASS[rawType];
  if (exact) return exact;
  for (const [prefix, cls] of PREFIX_CLASS) {
    if (rawType.startsWith(prefix)) return cls;
  }
  return null;
}

/** 类别对应的订阅键（renderer store 分域用）。 */
export function appEventKeyOf(type: AppEventType): string {
  return KEY_OF[type];
}

/**
 * 原始事件 → 信封。未登记类型返回 `null`（**这一个返回值就是"不转发"的判据**）。
 *
 * @param rawType 原始事件类型（如 `task.completed` / `device.discovered`）
 * @param data    原始事件体（原样进 `payload`，旧消费点靠里面的 `type` 认原事件）
 * @param at      事件时刻（可选；默认当前时刻，测试可注入固定值）
 */
export function toAppEvent(
  rawType: string,
  data: Record<string, unknown>,
  at?: string,
): AppEventEnvelope | null {
  const type = classifyAppEvent(rawType);
  if (!type) return null;
  return {
    type,
    key: appEventKeyOf(type),
    payload: data ?? {},
    at: at ?? new Date().toISOString(),
  };
}

/** 转发器：单一 sink + 计数（计数供 rr / 诊断看"转了几条、丢了几条"）。 */
export interface AppEventForwarder {
  /** 转发一条；返回是否真的送进了 sink（未登记类型 ⇒ false，sink 不调用） */
  forward(rawType: string, data: Record<string, unknown>, at?: string): boolean;
  /** 累计计数 */
  stats(): { forwarded: number; dropped: number };
}

/**
 * 构造转发器。
 *
 * @param sink 唯一出口——main 侧只有一处会调 `webContents.send(APP_EVENT_CHANNEL, env)`。
 *             做成参数是为了 rr 能用**假 sink** 断言「非白名单 0 次」。
 */
export function createAppEventForwarder(sink: (env: AppEventEnvelope) => void): AppEventForwarder {
  let forwarded = 0;
  let dropped = 0;
  return {
    forward(rawType, data, at) {
      const env = toAppEvent(rawType, data, at);
      if (!env) {
        dropped += 1;
        return false;
      }
      forwarded += 1;
      sink(env);
      return true;
    },
    stats() {
      return { forwarded, dropped };
    },
  };
}
