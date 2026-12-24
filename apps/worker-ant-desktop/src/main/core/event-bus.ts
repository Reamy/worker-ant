/**
 * A1增强：轻量事件总线 + Webhook通知 + EventStore持久化。
 * 每个emit()自动写入wa_event_log（不可变事件日志），然后通知内存订阅者和Webhook。
 */

/**
 * @layer domain — 领域层（内因）— 决定系统"是什么"的核心：Agent引擎、任务管理、记忆系统、事件溯源
 */
import { createLogger } from './logger.js';
import type { EventStore } from './event-store.js';

const logger = createLogger('event-bus');

export type EventType = 'task.completed' | 'task.failed' | 'task.remote_redispatched' | 'task.status_changed' | 'task.updated' | 'task.awaiting_input' | 'task.answer_recorded' | 'task.acceptance_waived' | 'task.step_finished' | 'task.step_streaming' | 'task.memory_injected' | 'task.goal_identified' | 'task.goal_reused' | 'task.goal_deviation' | 'task.execution_signal' | 'task.estimated' | 'task.heartbeat'
  // zx_20261209_1 S4「步级模型路由」：每步的模型选择与成本逐笔入不可变事件日志（低频——步粒度，
  //   非 token 级，不属瞬态洪泛）。⚠ 只加 union 不加下方聚合映射 ⇒ 事件一行都不落库（静默），两处必须同步。
  | 'task.step_model'
  // zx_20261110_2 B1/B2/B7：**中止四笔账**与"用户释放"——发（sent）与观测（observed）**分开记**，
  //   并与调度侧的键释放/重排同表可查。设计见 `core/exec-watchdog.ts`。
  | 'run.abort_sent' | 'run.abort_observed' | 'run.orphaned' | 'run.watchdog_fired'
  | 'job.inflight_released' | 'job.inflight_requeued' | 'job.requeue_exhausted'
  | 'task.released_by_user'
  | 'presence.update' | 'project.status_changed' | 'project.milestone_changed' | 'channel.started' | 'channel.stopped' | 'channel.status_changed' | 'deliverable.registered' | 'deliverable.status_changed' | 'file.created' | 'file.updated' | 'file.edited' | 'im.message_inbound' | 'im.message_outbound' | 'memory.changed' | 'node.presence_changed' | 'node.heartbeat' | 'device.discovered' | 'device.status_changed' | 'node.request_received' | 'node.request_completed' | 'node.request_dispatched' | 'node.request_result' | 'node.request_question' | 'node.request_answered'
  // zx_20261218_14 S4：接收端管理员确认——待确认（接单/完成/澄清）事件。
  //   ⚠ 只加 union 不加下方聚合映射 ⇒ 事件一行都不落库（静默），两处必须同步。
  | 'node.request_pending_admin'
  // zx_20261018_2 批六「见新」：GUI 事件驱动刷新的三个**瞬态**类型。
  //   刻意**不进**下方那张聚合映射表：运行态/门态/一次门内调用是"此刻的投影"，
  //   真相已在 `wa_deliverables.status` / `wa_external_terminals` / `wa_external_calls`，
  //   进不可变事件日志只会洪泛（同 `channel.status_changed` 的取舍）。
  | 'deliverable.runtime_changed' | 'external.status_changed' | 'external.call_recorded' | 'external.intent_decided'
  // zx_20261023_5 批四：局域网里**看见**一台 AI 终端（内存待接入列表变了）——同样是瞬态投影，不进事件日志。
  | 'external.lan_changed'
  // zx_20261121_3 M4「见·首」：知识待办的决定（经验/技能/领域包/提案）——瞬态，真相在四张真源表。
  | 'knowledge.changed'
  // zx_20261124_1「准·常」：模型配置建议变了（扫码/接受/忽略）——瞬态，真相在 `wa_model_advisories`。
  | 'model.advisor.changed'
  // zx_20261209_1 S5「反馈回流管道」：每条用户反馈（打回/认可）摄取入反省记忆时留一行
  //   （`feedback-ingest.ts` 的跳 1；低频——每次摄取批量才几条，不属瞬态洪泛）。
  //   ⚠ 只加 union 不加下方聚合映射 ⇒ emit() 走「无聚合映射，跳过持久化」，事件一行都不落库（静默），两处必须同步。
  | 'feedback.ingested'
  // zx_20261217_4 S3「设备控制失败收口」：一次控制**重试/降级之后仍失败** ⇒ 落一行事件（通知由此起，
  //   溯源由此查）。低频（每条命令至多一条）且是失败事实的唯一物证。
  //   ⚠ 只加 union 不加下方聚合映射 ⇒ emit() 走「无聚合映射，跳过持久化」，事件一行都不落库（静默），两处必须同步。
  | 'device.control_failed'
  // zx_20261209_1 S6「评估维度与判据」：评估域四笔账（低频——维度变更一版本一条、双栏偏差
  //   超阈值一轮一条、反馈触发的降权/退役候选一规则一条，均不属瞬态洪泛）。
  //   ⚠ 只加 union 不加下方映射 ⇒ emit() 走「无聚合映射，跳过持久化」，事件一行都不落库（静默），两处必须同步。
  | 'self_evolve.dimensions_changed' | 'self_evolve.candidate' | 'self_evolve.feedback_demoted' | 'self_evolve.feedback_retire_candidate'
  // zx_20261222_2 S2「生效后到期复盘」：复盘判负向（同类拒绝频率未降或回升）⇒ 只陈述事实的降权候选。
  //   ⚠ 只加 union 不加下方聚合映射 ⇒ emit() 走「无聚合映射，跳过持久化」，事件一行都不落库（静默），两处必须同步。
  | 'self_evolve.impact_demote_candidate';

export interface AppEvent {
  type: EventType;
  timestamp: string;
  data: Record<string, unknown>;
}

type EventHandler = (event: AppEvent) => void | Promise<void>;

interface WebhookConfig {
  url: string;
  events: EventType[];
}

// 事件类型 → 聚合类型映射
const EVENT_AGGREGATE_MAP: Record<string, { aggregate_type: string; idField: string }> = {
  'task.completed': { aggregate_type: 'task', idField: 'taskId' },
  'task.failed': { aggregate_type: 'task', idField: 'taskId' },
  // zx_20261209_1 S5：反馈摄取留痕（feedback-ingest.ts 跳 1）。聚合根 = 反馈条目自身（`feedbackId`，
  // 非任务/项目）——`event-store.ts` 的 `AGGREGATE_TABLES` 无 'feedback' 表 ⇒ 只跳过版本管理、
  // INSERT 照常落 `wa_event_log`：反馈是**不可变事实**，没有「版本」可言。
  'feedback.ingested': { aggregate_type: 'feedback', idField: 'feedbackId' },
  // zx_20261209_1 S6「评估维度与判据」：评估域四笔账。聚合根 = 评估域自身（`self_evolve`，
  // `event-store.ts` 的 `AGGREGATE_TABLES` 无该表 ⇒ 只跳过版本管理、INSERT 照常落 `wa_event_log`
  // ——评估域账是事实陈述，无「聚合版本」可言，同 feedback.ingested 的处置）。
  'self_evolve.dimensions_changed': { aggregate_type: 'self_evolve', idField: 'dimensionsKey' },
  'self_evolve.candidate': { aggregate_type: 'self_evolve', idField: 'candidateKey' },
  'self_evolve.feedback_demoted': { aggregate_type: 'self_evolve', idField: 'proposalId' },
  'self_evolve.feedback_retire_candidate': { aggregate_type: 'self_evolve', idField: 'proposalId' },
  // zx_20261222_2 S2：到期复盘判负向 ⇒ 降权候选（聚合根 = 提案 `proposalId`；只陈述事实，降权仍由人拍板）。
  'self_evolve.impact_demote_candidate': { aggregate_type: 'self_evolve', idField: 'proposalId' },
  // zx_20261101_2 M4：确认失败后被改派给另一台——任务史实的一环（谁替谁、第几次）。
  //   ⚠ 只加 union 不加本映射 ⇒ 事件一行都不落库（静默）。
  'task.remote_redispatched': { aggregate_type: 'task', idField: 'taskId' },
  'task.status_changed': { aggregate_type: 'task', idField: 'taskId' },
  // zx_20261213_2 B1（F33）：基字段变更事件（只带字段名）——审计可查。
  'task.updated': { aggregate_type: 'task', idField: 'taskId' },
  'task.awaiting_input': { aggregate_type: 'task', idField: 'taskId' },
  // zx_20260915 P0-5(a): 答有痕——提问有事件（上方）、答复此前无事件，故"用户已确认"无法从事件溯源自证。
  //   两张表都要有：只加 union 不加本映射 ⇒ emit() 走 `无聚合映射，跳过持久化`，事件**一行都不落库**（静默）。
  'task.answer_recorded': { aggregate_type: 'task', idField: 'taskId' },
  // zx_20261118_2 M5：用户逐条豁免验收——与提问/答复同属"用户裁定"史实，必须落库可溯。
  //   ⚠ 只加 union 不加本映射 ⇒ emit() 走「无聚合映射，跳过持久化」，事件一行都不落库（静默）。
  'task.acceptance_waived': { aggregate_type: 'task', idField: 'taskId' },
  'task.step_finished': { aggregate_type: 'task', idField: 'taskId' },
  // zx_20261209_1 S4：步级模型路由的逐笔账（与 context_json.step_models 同源同构）——聚合映射缺了就不落库。
  'task.step_model': { aggregate_type: 'task', idField: 'taskId' },
  'task.memory_injected': { aggregate_type: 'task', idField: 'taskId' },
  'task.goal_identified': { aggregate_type: 'task', idField: 'taskId' },
  // zx_20261113_2 M11：复用缓存目标（不是每轮重识别）——与 identified 分开落账，复盘不误判成本。
  'task.goal_reused': { aggregate_type: 'task', idField: 'taskId' },
  'task.goal_deviation': { aggregate_type: 'task', idField: 'taskId' },
  'task.execution_signal': { aggregate_type: 'task', idField: 'taskId' },
  'task.estimated': { aggregate_type: 'task', idField: 'taskId' },
  // zx_20261110_2（王阳明·知行合一 / 事故 339ef167）：**"发了 abort" 与 "abort 真被看到" 是两件事**，
  //   故两笔账分开落；`run.orphaned` 记"喊了没人应"，`run.watchdog_fired` 记影子模式下的判定。
  //   ⚠ 与 `channel.status_changed` 相反：这几笔低频且是事故的唯一物证 ⇒ 必须进不可变事件日志。
  //   ⚠ 只加 union 不加本映射 ⇒ emit() 走「无聚合映射，跳过持久化」，事件一行都不落库（静默）。
  'run.abort_sent': { aggregate_type: 'task', idField: 'taskId' },
  'run.abort_observed': { aggregate_type: 'task', idField: 'taskId' },
  'run.orphaned': { aggregate_type: 'task', idField: 'taskId' },
  'run.watchdog_fired': { aggregate_type: 'task', idField: 'taskId' },
  // 调度侧：键被释放 / 被重排 / 重排到顶——与上面两笔账同表可查（"谁把钥匙交出来了"）。
  'job.inflight_released': { aggregate_type: 'task', idField: 'taskId' },
  'job.inflight_requeued': { aggregate_type: 'task', idField: 'taskId' },
  'job.requeue_exhausted': { aggregate_type: 'task', idField: 'taskId' },
  // 用户在界面上点「释放并重排」（zx_20261110_2 B7）——人的意志要留痕。
  'task.released_by_user': { aggregate_type: 'task', idField: 'taskId' },
  'project.status_changed': { aggregate_type: 'project', idField: 'projectId' },
  // zx_20260909 X2①(维特根斯坦·可判定): 方案里程碑状态变更事件——前端交付单/里程碑卡订阅即刷(终结前端虚构 'milestone.done' 死监听)
  'project.milestone_changed': { aggregate_type: 'project', idField: 'projectId' },
  'channel.started': { aggregate_type: 'im_channel', idField: 'channelId' },
  'channel.stopped': { aggregate_type: 'im_channel', idField: 'channelId' },
  // channel.status_changed 故意不在此表：运行期状态跃迁高频，走 emitTransient 只到内存订阅者，
  // 不进不可变事件日志、不触发 webhook（真相在 wa_im_channels.status）。
  'deliverable.registered': { aggregate_type: 'deliverable', idField: 'deliverableId' },
  'deliverable.status_changed': { aggregate_type: 'deliverable', idField: 'deliverableId' },
  'file.created': { aggregate_type: 'task', idField: 'taskId' },
  'file.updated': { aggregate_type: 'task', idField: 'taskId' },
  'file.edited': { aggregate_type: 'task', idField: 'taskId' },
  // zx_20261004 M4: 节点档位/在场变更——**持久化**（协同面板的历史可溯：谁何时改了档）。
  //   ⚠ 与 `node.heartbeat`（瞬态）**刻意分开**：心跳是高频运行期噪声，进日志即洪泛不可变事件表；
  //     档位变更低頻且是"人对群蚁的意志"，值得留痕（同 channel.status_changed 的取舍，方向相反）。
  'node.presence_changed': { aggregate_type: 'node', idField: 'nodeId' },
  // zx_20261004 M10: 设备发现与状态变更——**两者皆持久化**（首见是史实；状态流转是"这台设备经历过什么"，
  //   面板的"实时状态"由此可溯）。二者皆**低頻且由人/代理由发**（非心跳那类自动高频），进日志不构成洪泛
  //   ——与 `node.presence_changed`（持久化）/`node.heartbeat`（瞬态）同一取舍方向。
  'device.discovered': { aggregate_type: 'device', idField: 'deviceId' },
  'device.status_changed': { aggregate_type: 'device', idField: 'deviceId' },
  // zx_20261217_4 S3：控制失败收口（有界重试 / 降级口径之后仍失败）——与上面两条同聚合（`device`、`deviceId`）。
  //   ⚠ 只加 union 不加本映射 ⇒ 事件一行都不落库（静默），两处必须同步。
  'device.control_failed': { aggregate_type: 'device', idField: 'deviceId' },
  // zx_20261004 M13: AI 终端经 ANS 派来的请求——**到场/收口皆持久化**。
  //   低频（一次派单 = 两条事件）、人可追溯（"谁派的、什么时候、办成没办成"）⇒ 进不可变事件日志，
  //   与 `node.heartbeat`（瞬态）方向相反；两件合看即是这次调用的**完整一生**（M13 面板据此刻画调用记录）。
  'node.request_received': { aggregate_type: 'node_request', idField: 'requestId' },
  'node.request_completed': { aggregate_type: 'node_request', idField: 'requestId' },
  // zx_20261218_14 S4：接收端管理员确认——待确认与收到/回传同属入站聚合 `node_request`。
  'node.request_pending_admin': { aggregate_type: 'node_request', idField: 'requestId' },
  // zx_20261011 M3: **出站**（本机派出去）——与入站（node_request）**刻意分两个聚合**：
  //   同一个 requestId 在两侧语义相反（一是我派的、一是派给我的），合成一个聚合会分不清方向。
  //   两类事件合看即是这次派发的**完整一生**（`node-dispatch-log.ts` 据此刻画出站台账）。
  'node.request_dispatched': { aggregate_type: 'node_dispatch', idField: 'requestId' },
  'node.request_result': { aggregate_type: 'node_dispatch', idField: 'requestId' },
  // zx_20261011_1 M4（双向澄清）: 澄清一问一答——**同属出站聚合 `node_dispatch`**（都是"我派的这一单"的一生）。
  //   低频（一单至多一两轮问答）、人可追溯（"我被问了什么、我答了什么"）⇒ 进不可变日志（同 dispatched/result 的取舍）。
  'node.request_question': { aggregate_type: 'node_dispatch', idField: 'requestId' },
  'node.request_answered': { aggregate_type: 'node_dispatch', idField: 'requestId' },
};

export class EventBus {
  private handlers = new Map<EventType, EventHandler[]>();
  private webhooks: WebhookConfig[] = [];
  private eventStore: EventStore | null = null;

  /** 注入EventStore以启用事件持久化 */
  setEventStore(store: EventStore): void {
    this.eventStore = store;
  }

  /** 订阅事件 */
  on(type: EventType, handler: EventHandler): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler);
    this.handlers.set(type, list);
  }

  /** 取消订阅事件 */
  off(type: EventType, handler: EventHandler): void {
    const list = this.handlers.get(type);
    if (!list) return;
    const idx = list.indexOf(handler);
    if (idx >= 0) list.splice(idx, 1);
  }

  /** 注册Webhook */
  registerWebhook(config: WebhookConfig): void {
    this.webhooks.push(config);
  }

  /** 注销Webhook */
  unregisterWebhook(url: string): void {
    this.webhooks = this.webhooks.filter(w => w.url !== url);
  }

  /**
   * 发布事件。
   * 1. 持久化到wa_event_log（不可变）
   * 2. 通知内存订阅者
   * 3. 触发Webhook（异步，不阻塞）
   */
  async emit(type: EventType, data: Record<string, unknown>): Promise<string | null> {
    const timestamp = new Date().toISOString();
    const event: AppEvent = { type, timestamp, data };

    let persistedEventId: string | null = null;

    // 1. 持久化事件到EventStore
    if (this.eventStore) {
      try {
        const aggMap = EVENT_AGGREGATE_MAP[type];
        if (aggMap) {
          const aggregateId = data[aggMap.idField] as string | undefined;
          if (aggregateId) {
            const stored = this.eventStore.append({
              event_type: type,
              aggregate_type: aggMap.aggregate_type,
              aggregate_id: aggregateId,
              payload: data,
              metadata: { source: 'event-bus' },
              occurred_at: timestamp,
            });
            persistedEventId = stored.event_id;
            logger.debug({ type, aggregate_id: aggregateId, event_id: persistedEventId }, '事件已持久化');
          } else {
            logger.warn({ type, data: JSON.stringify(data).slice(0, 200) }, '事件缺少聚合根ID，跳过持久化');
          }
        } else {
          logger.debug({ type }, '事件类型无聚合映射，跳过持久化');
        }
      } catch (err) {
        logger.error({ err, type }, '事件持久化失败，继续内存通知');
      }
    }

    // 2. 内存处理器（同步+异步混合）
    const handlers = this.handlers.get(type) ?? [];
    for (const handler of handlers) {
      try { await handler(event); } catch (err) { logger.error({ err, type }, '事件处理器失败'); }
    }

    // 3. Webhook通知（异步，不阻塞）
    const matching = this.webhooks.filter(w => w.events.includes(type));
    for (const wh of matching) {
      fetch(wh.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => { /* Webhook不可达属正常，静默忽略 */ });
    }

    return persistedEventId;
  }

  /**
   * D1 (2026-09-02): 瞬态事件——token 级高频流式专用。
   * 与 emit 不同：**不持久化到 wa_event_log、不触发 Webhook**，仅通知内存订阅者。
   * 背景：token 级 thinking 逐字推送频率极高，若经 emit 会洪泛不可变事件日志与 Webhook。
   */
  async emitTransient(type: EventType, data: Record<string, unknown>): Promise<void> {
    const timestamp = new Date().toISOString();
    const event: AppEvent = { type, timestamp, data };
    const handlers = this.handlers.get(type) ?? [];
    for (const handler of handlers) {
      try { await handler(event); } catch (err) { logger.error({ err, type }, '瞬态事件处理器失败'); }
    }
  }
}

export const eventBus = new EventBus();
