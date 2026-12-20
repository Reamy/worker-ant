import { app, BrowserWindow, shell, dialog, powerSaveBlocker, Notification } from 'electron';
import path from 'path';
import fs from 'node:fs';
import { fileURLToPath } from 'url';
import { randomUUID } from 'node:crypto';
import { createTray, destroyTray, updateTrayStatus, updateTrayPresence, setTrayRunningMenu, updateTrayImUnread, updateTrayOutboxDead, updateTrayOutboxWaiting } from './tray.js';
import { setImUnreadSink, refreshImUnread } from './core/im/im-unread.js';
import { imChannelEnabledSql } from './core/im/im-channel-status.js';
import { getAnsClient, registerIpcHandlers, setAnsDb } from './ipc-handlers.js';
import { initAuthIpc } from './ipc/auth.ipc.js';
import { initProjectIpc, stopAllRuntimeProcesses } from './ipc/project.ipc.js';
// zx_20261112_1 B1「岗」: 岗位管理出口（判据全在 core/positions.ts）。
import { initPositionsIpc } from './ipc/positions.ipc.js';
// zx_20261128_3 P1-c（RSI-6）：建议卡 → 立项。
import { initImprovementIpc } from './ipc/improvement.ipc.js';
// zx_20261215_2 S2（主线一·定时任务）：计划管理面 IPC（schedule:list/create/toggle/delete）
//   + 到点促发扫描器（扫 wa_schedules → 落 source='cron' 任务行，执行复用既有 task-scheduler）。
import { initScheduleIpc } from './ipc/schedule.ipc.js';
import { SCHEDULE_SCAN_INTERVAL_MS, createScheduleTrigger, reconcileInterruptedCommandRuns } from './core/schedule-trigger.js';
import type { ScheduleDb } from './core/schedule-store.js';
import { initOpsIpc } from './ipc/ops.ipc.js';
import { initImIpc, stopAllImAdapters } from './ipc/im.ipc.js';
import { initAdminIpc, initSkillIpc, initMemoryIpc } from './ipc/admin.ipc.js';
import { initLicenseIpc } from './ipc/license.ipc.js';
import { initAnsIpc } from './ipc/ans.ipc.js';
// zx_20261005 M14: 首启引导 IPC（`setup:state`）——判"要不要弹安装向导"从 localStorage 标志改为**按状态**。
import { initSetupIpc } from './ipc/setup.ipc.js';
import { initNodesIpc } from './ipc/nodes.ipc.js';
import { initAdsIpc } from './ipc/ads.ipc.js';
// zx_20261219_1 S2：桌面端基本信息匿名上报 IPC（usage:getState / usage:setEnabled）。
import { initUsageReportIpc } from './ipc/usage-report.ipc.js';
import { startDesktopUsageReporting } from './core/desktop-usage-report.js';
import { initDevicesIpc } from './ipc/devices.ipc.js';
// zx_20261104_3 M3「联」: 授权台一屏（待接入终端 / 待授权设备 / 待答跨机问题；只读）。
import { initApprovalIpc } from './ipc/approval.ipc.js';
// zx_20261209_1 S5「反馈回流管道」：反馈摄取的**事件发射器**（feedback.ingested 落 wa_event_log 的跳 1）。
import { setFeedbackEventEmitter } from './core/feedback-ingest.js';
// zx_20261209_1 S6「评估维度与判据」：评估域事件发射器 + 维度基线事件（写侧真源 self-evolve-eval.ts）。
import { ensureDimensionsBaseline, setEvalEventEmitter } from './core/self-evolve-eval.js';
// S2（zx_20261208_4 §5）「可计数即计数，不造数」：导航徽标四数的**唯一计数真源**。
//   ⚠ 本文件只用「算一次 / 注入显示端 / 合并刷新」三个口；不要在别处再算一份（第二落点即第二把尺）。
import { setNavBadgesSink, scheduleNavBadgesRefresh } from './core/nav-badges.js';
// S2：徽标的初值自取出口（`nav:badges`）——启动首推可能早于 renderer 订阅。
import { initNavBadgesIpc } from './ipc/nav.ipc.js';
// zx_20261023_5 批三: 设备凭据加密后端（safeStorage 薄壳）与迁移/解密真源（零 electron）。
import { initDeviceSecrets } from './core/device-secrets.js';
import { electronSecretCipher } from './core/device-secrets-electron.js';
// zx_20261017_1 批二: 审计视图读口（`audit:list`，Team 闸；三本账合成读模型）。
import { initAuditIpc } from './ipc/audit.ipc.js';
// zx_20261017_1 批六: 团队共享库（Team 闸；本机候选 + ANS 远端列表；分享/导入/删除均显式动作）。
import { initTeamIpc } from './ipc/team.ipc.js';
import { initKnowledgeIpc } from './ipc/knowledge.ipc.js';
import { initPacksIpc } from './ipc/packs.ipc.js';
// zx_20261204_8 S6「简·留」：按句柄取回被压缩/被裁掉的原文副本（`context:retrieve`）+ 容量口径（`context:payloadUsage`）。
import { initContextPayloadsIpc } from './ipc/context-payloads.ipc.js';
import { initExternalIpc, type InboundControl, type InboundStatusPayload, type TerminalBrowseLifecycle } from './ipc/external.ipc.js';
// zx_20261014_4 批三（管子·度量衡 / 道德经·善闭无关楗而不可开）: 「门」的**能力面 + 起停控制面**。
//   ⚠ 一律**静态**引入：`device-registry` / `tools/device` / `external-terminals` 本已在模块图内
//     （经 `devices.ipc.ts` / `external.ipc.ts` 静态引），`inbound-gate` 只多一个 `node:http`。
//     起停那一跳在此（装配层），不在 IPC 层——IPC 只做"翻译 + 软闸"（见 `external.ipc.ts` 头注释）。
import {
  startInboundGate, stopInboundGate, isInboundRunning, inboundRunningPort, inboundLastError,
  inboundMdnsHostName,
} from './core/inbound-gate.js';
import { createPairingPort, buildPairNotice, type PairingPort } from './core/external-terminals.js';
// zx_20261106_1 M1: 通知/发送/补发账三处**静态**引入（全在 core、不依赖 electron）。
//   此前这里动态 import `./core/im/im-notify.js` / `./ipc/im.ipc.js` + 裸 catch——tsup `clean`
//   重建后旧 chunk 名失效，通知整段静默（2026-11-05 三本账同时为零的机理）。
import { pushImOwnerNotice, pushImNotify, pushPrimaryDeliverables, resolveImNotifyTargets } from './core/im/im-notify.js';
import { sendImText } from './core/im/im-send.js';
import { recordNotifyIntent } from './core/im/im-notify-log.js';
import { enqueueImOutbox, outboxStats, retryImOutbox, reviveQuotaBlockedOutboxAll } from './core/im/im-outbox.js';
import { createLogger } from './core/logger.js';
import { createExternalCapabilityPort, recordExternalCall } from './core/external-calls.js';
// zx_20261201_1 S2（F3 感官上行）：装配感知端口——落盘在 `data/sense/`，审计走同一本外部调用账。
import { createSensePort } from './core/sense-ingest.js';
import { adoptSenseFiles } from './services/sense-adopt.js';
import { appendThreadEvent } from './core/thread-events.js';
import { appendEndReceipt, createEndReceiptPort } from './core/end-receipts.js';
import { createEndActionPort, dispatchEndAction } from './core/end-dispatch.js';
// zx_20261201_3 C1：语音转写后的短意图门（可逆直接交任务；不可逆落草稿+批准码）。
import { classifyVoiceUtterance, isCapturePrompt } from './core/voice-intake.js';
// zx_20261201_1 S4（F8 异步任务）：端交完就走——落真任务库（source='terminal'），由既有调度器拾起。
import { createAsyncTaskPort } from './core/async-tasks.js';
import { createAsyncTaskStore, type AsyncTaskStoreDb } from './core/async-task-store.js';
import { ensureRelayProject } from './core/node-request-runner.js';
// zx_20261201_1 §19 B 批（S2 转写链）：复用既有 `makeAudioTranscriber`（ffmpeg 归一 + ANS `audio` 模型）。
import { makeAudioTranscriber, transcribeTmpDirFor } from './core/audio-transcribe.js';
// zx_20261201_1 §19 F 批（S5）：手机端只读面（审批列表 / 成果列表）。
import { createMobileDataPort } from './core/mobile-data.js';
// zx_20261201_3 C4-b：任务完成回执的在场投递——设置 `presence.route` 缺省**开**（只写回执/走路由），
//   桌面口播由 `presence.speak_desktop` 显式开；env `WA_PRESENCE_ROUTE=0` 仅作强制关（rr/运维）。
import { deliverReceipt, endsFromTerminalRows } from './core/presence-deliver.js';
import { createSystemSynth } from './core/tts-synth.js';
import { terminalKindOf } from './core/external-terminals.js';
// zx_20261018_2 批六「见新」：门态/门内调用**发生即上屏**（瞬态事件；面板轮询降为兜底）。
import { emitExternalCallRecorded, emitExternalStatusChanged } from './core/refresh-events.js';
import { getDevice, listDevices, listRooms, resolveDeviceByName, type AnsDevice, type DeviceControlOutcome } from './core/device-registry.js';
// zx_20261121_2 M2：门内授权边界（范围/频率/联动）的唯一读口与缺省。
import { readTerminalGrant } from './core/external-terminals.js';
import { defaultGrant } from './core/external-grant.js';
// zx_20261101_1 M2「授」: 发现即问——新设备的 IM 询问由小模块去抖聚合，判据（Team 闸）仍取一处真源。
import { createDeviceAuthPusher } from './core/im/device-auth-push.js';
// zx_20261101_1 M3「授」: 跨机问答的 IM 文案与 M1 的受理端同源（`approval-inbox.ts` 一处出）。
import { buildRemoteQuestionNotice } from './core/im/approval-inbox.js';
// zx_20261104_3 M2「联」: 跨机任务收口后 IM 通知（5 秒窗口聚合成一条；文案由 `approval-inbox.ts` 一处出）。
import { createRemoteResultPusher } from './core/im/remote-result-push.js';
import { teamFeatureRefusal } from './core/team-gate.js';
import { deviceCallName } from './core/device-name.js';
import { runDeviceControl, defaultDeviceControl } from './core/tools/device.js';
// zx_20261018_1 批五 / zx_20261029_2 M2: 意图解析链——规则优先，规则排不出且开关允许时才请模型补。
//   门外 `/intent/resolve`、设备面板预览、任务工具 `device_intent` 三处**共用** `resolveHomeIntent`
//   （zx_20261104_3 M4：舒适可走模型；离家只走规则）。
import { resolveHomeIntent } from './core/home-intent.js';
import { runAskModelPlan, runComfortModelPlan, type IntentModelClient } from './core/intent-model-plan.js';
import { INTENT_APPROVAL_TTL_SEC } from './core/intent-plans.js';
import { buildIntentApprovalNotice } from './core/im/intent-approval.js';
import { ensureNodeIdentity } from './core/node-identity.js';
// zx_20261010_1 M3: 起心跳/中转的可注入 starter（注册成功后可再调 ⇒ 免重启即时生效）。
import { setNodeRuntimeStarter } from './core/node-runtime.js';
// zx_20261005 M22: Team 档软闸（仅类型；运行时判据在启动块内动态 import，见下）。
import type { TeamGate } from './core/team-gate.js';
// zx_20261012：仅类型引用「为何未入网」枚举（真源在 `node-heartbeat.ts`），打包期擦除。
import type { NodeEnrollmentReason } from './core/node-heartbeat.js';
import { eventBus } from './core/event-bus.js';
// S6（方案 §4.3.4）：main → preload 的**唯一一条**事件通道（白名单归类 + 单一 sink）。
//   通道名与白名单都只在 `app-event-channel.ts` 一处定义，本文件只负责"把事件喂给它"。
import { APP_EVENT_CHANNEL, createAppEventForwarder } from './core/app-event-channel.js';
import { recordNotification } from './core/notification-core.js';
// zx_20261121_2 M5：联动规则运行留痕（失败不影响执行；`recordAudit` 永不抛）。
import { recordAudit } from './core/audit-log.js';
import { boolSetting, readBoolSetting, readBoolSettingDefaultOff, normalizeBooleanSettingValues } from './core/settings-bool.js';
import { EventStore } from './core/event-store.js';
import { registerProjectors } from './core/event-projectors.js';
import { TaskScheduler } from './core/task-scheduler.js';
import { setJobEnqueuer, enqueueJob } from './core/job-enqueuer.js';
// zx_20261120_1 M2: 岗位例行触发与终态回填（零 electron；此处只做启动接线与事件旁路）。
import { backfillRoutineRunForTask } from './core/routine-runner.js';
// zx_20261120_3 M1「职·全」：项目级 cron 建单也走同一派生（项目默认岗位）。
import { resolveDispatchPosition, positionContextFields } from './core/positions.js';
import { registerAiTaskHandlers } from './core/jobs/ai-task.js';
import { registerAllJobs } from './core/jobs/index.js';
import { MemoryManager } from './core/memory-manager.js';
import { registerOAuthProtocol, onOAuthCallback, openOAuthInBrowser } from './auth-oauth.js';
import { initAutoUpdater, startPeriodicUpdateCheck } from './auto-updater.js';
import { initResilience, markShuttingDown } from './resilience.js';
import { flushLoggersSync } from './core/logger.js';
import { initDatabase } from './database.js';
import { setAnsRuntimeMode } from './core/ans-signed-request.js';
import { initFounderMode } from './core/founder-mode.js';
import { startupSelfCheck } from './core/architectural-invariants.js';
import { rebuildPendingApprovalsOnStartup, registerPendingApproval } from './services/im-router.js';
import { formatOptions } from './core/im/options.js';
import type Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDev = process.env.NODE_ENV === 'development' || process.argv.includes('--dev');
// zx_20261106_1 M5: 通知/推件/问询三处的异常与跳过改走按天日志（dev 下关掉窗口后 console 无迹）。
const log = createLogger('main');
// zx_20261005 M16: 把"构建形态"灌进 ANS 身份解析（生产不得内置 dev-key/dev-secret）。
//   在**任何** `resolveAnsCreds` 之前设一次——此处是 main 模块顶层，早于下文所有调用点。
setAnsRuntimeMode(isDev);
// 数据目录：开发阶段复用现有 data/ 目录，发布后使用 userData。
// zx_20261108_1 B0：**仅 dev** 允许 `WA_DATA_DIR` 指向另一份数据目录（GUI 目视用副本 / 本机双实例验证）。
//   生产分支不读该变量——防止环境变量把用户真实数据带偏。
const devDataDirOverride = isDev ? (process.env.WA_DATA_DIR || '').trim() : '';
const dataDir = isDev
  ? (devDataDirOverride
      ? path.resolve(devDataDirOverride)
      : path.resolve(__dirname, '..', '..', '..', '..', 'data'))
  : app.getPath('userData');
if (devDataDirOverride) log.warn({ dataDir }, 'dev 数据目录被 WA_DATA_DIR 覆盖（仅开发态生效）');
// zx_20261005 M21: 仓库根（dev 下 ANS 源码与 tsx 的落点基准）。
// zx_20261006 M3: 改由 `findRepoRoot`（按 `pnpm-workspace.yaml` 上溯）**一处真源**派生——
//   原先此处手写四级、而 `ipc/ans.ipc.ts` 因层级不同干脆没传（用户手点「一键拉起」恒 `no-entry`）。

// 通知目录契约：所有子进程（cron 脚本 / 守护进程 / IM 命令）通过该环境变量
// 将推送 .txt 写入 F3 监听目录，否则 Python 脚本会落到错误的默认路径导致推送丢失
process.env.NOTIFICATION_PAYLOAD_DIR = path.join(dataDir, 'notification_payloads');

// cron 心跳文件：位于 NOTIFICATION_PAYLOAD_DIR 的上级 data 目录，
// 供 A股项目的 alert_dashboard 守护进程判断 cron 是否存活（心跳 30 分钟内=存活）。
// 每次 cron_run_command 执行后更新 last_fire，否则守护进程会误判 cron 不存活而反复兜底。
const CRON_HEARTBEAT_FILE = path.join(dataDir, 'cron_heartbeat.json');

function writeCronHeartbeat(projectId: string, cronExpression: string, success: boolean): void {
  try {
    fs.writeFileSync(CRON_HEARTBEAT_FILE, JSON.stringify({
      project_id: projectId,
      cron_expression: cronExpression,
      last_fire: new Date().toISOString(),
      success,
    }));
  } catch (e) {
    console.error('[Cron] 心跳写入失败:', (e as Error).message);
  }
}

let db: Database.Database | null = null;
let mainWindow: BrowserWindow | null = null;
/**
 * S6（方案 §4.3.4「main: event-bus → 白名单事件 → preload 单一 onAppEvent」）：
 * 渲染进程推送的**唯一出口**。全文件只有这一个 `webContents.send(APP_EVENT_CHANNEL, …)` 调用，
 * 谁要推事件都必须经 `appEventForwarder.forward(...)`（白名单之外一律不转发）。
 */
const appEventForwarder = createAppEventForwarder((env) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(APP_EVENT_CHANNEL, env);
});
let isQuitting = false;
/** zx_20261129_2：更新安装前的收尾只做一次，避免 before-quit 与 Squirrel 互相等。 */
let updateInstallPrepared = false;
let _scheduler: TaskScheduler | null = null;
// zx_20261004 M2: 节点心跳句柄（停止时清定时器；失败态由 `getState()` 供面板/诊断取用）。
let _nodeHeartbeat: { stop(): void } | null = null;
// zx_20261106_1 M6: dev 重构建护栏句柄（仅 dev 起；退出时停）。
let _devRebuildWatch: { stop(): void } | null = null;
// zx_20261121_2 M5：设备联动运行时的停止句柄（未起为 null）。
let _stopDeviceAutomation: (() => void) | null = null;
// zx_20261004 M12: 中转队列消费者（**不自起时钟**——由心跳 `onTick` 每跳驱动一轮，见下面的接线）。
let _nodeRequestWorker: { poll(): Promise<number> } | null = null;
// zx_20261219_1 S2：匿名使用上报调度句柄（仅打包版启动；退出时停）。
let _usageReporter: { stop(): void } | null = null;

// zx_20261011 M7: 集中登记本进程创建的周期/延迟定时器，退出时一并清除。
// 起因：`stopCore()` 是 async，其间事件循环仍在跑；未清的定时器到点触发并写日志，撞上随退出
// 收摊的 pino transport worker ⇒ `ThreadStream.write` 同步抛"未捕获异常"噪音（且末几行日志会丢）。
const shutdownTimers: NodeJS.Timeout[] = [];
function trackShutdownTimer<T extends NodeJS.Timeout>(t: T): T {
  shutdownTimers.push(t);
  return t;
}

/**
 * 收尾之后的最后一步：真正结束进程。
 *
 * 2026-10-24 实测（v0.2.1 打包版）：`app.exit(0)` 与 `app.quit()` 都会卡在 Electron 的
 * 原生退出序列里——`stopCore()` 已跑完（DB 关、ANS 收、日志冲），主线程也回到事件循环，
 * 进程却一直活着；用户只能再从外部发一次 Quit（或强制退出）。既然该做的都做完了，
 * 就不该把"能不能退出"押在 Electron 的关闭握手上。
 */
function hardExit(code: number): never {
  const p = process as unknown as { reallyExit?: (c: number) => never };
  if (typeof p.reallyExit === 'function') return p.reallyExit(code);
  return process.exit(code);
}

async function startCore(): Promise<void> {
  console.log('[工蚁] 核心引擎已就绪（单进程 IPC 模式）');
  updateTrayStatus('running');
}

async function stopCore(): Promise<void> {
  updateTrayStatus('stopped');
  // zx_20261219_1 S2：先停匿名使用上报调度（未起即空操作）。
  try { _usageReporter?.stop(); } catch { /* 已停/无效 */ }
  _usageReporter = null;
  // zx_20261106_1 M6: 先停 dev 护栏（自带定时器，不在 shutdownTimers 名单里）。
  try { _devRebuildWatch?.stop(); } catch { /* 未起/已停，忽略 */ }
  _devRebuildWatch = null;
  // zx_20261011 M7: **先清定时器**——再往下任何 await 都会让事件循环跑到到点的回调，
  //   而此刻 logger 的 worker 可能已收摊（写日志即抛）。清在最前，把"到点触发"的可能掐断。
  for (const t of shutdownTimers) { try { clearInterval(t); } catch { /* 已清/无效句柄，忽略 */ } }
  shutdownTimers.length = 0;
  // zx_20261005 M21: 回收**本进程拉起的** ANS（用户自配的服务不动）。
  try { const { stopManagedAnsAndWait } = await import('./core/ans-supervisor.js'); if (await stopManagedAnsAndWait()) console.log('[工蚁] 已回收本机托管的 ANS'); } catch { /* 未托管/已退出 */ }
  // zx_20261014_4 批一: 关**入站门**（有界关闭；未起/已关为幂等空操作）。
  try { stopInboundGate(); } catch { /* 未起/已关 */ }
  // zx_20261016_1 批一: 关**控制路径**的 MQTT 连接（修复前恒不关停 ⇒ broker 侧连接数不回落）。
  try { const { closeMqttClients } = await import('./core/device-mqtt.js'); closeMqttClients(); } catch { /* 未装/已关 */ }
  // zx_20261018_1 批四: 退出口上收**设备实时状态订阅**与**发现**（此前发现 socket 未在退出时停）——
  //   两条都挂在这里，与门牌/适配层同一生命周期；未起/已停均为幂等空操作。
  try { const { stopDeviceLiveSubscriptions } = await import('./ipc/devices.ipc.js'); stopDeviceLiveSubscriptions(); } catch { /* 未起/已停 */ }
  try { const { stopDeviceDiscovery } = await import('./core/device-discovery.js'); stopDeviceDiscovery(); } catch { /* 未起/已停 */ }
  // zx_20261121_2 M5：退出口上收**设备联动**（事件订阅 + 时间轮；未起即空操作）。
  try { _stopDeviceAutomation?.(); } catch { /* 已停/无效 */ }
  _stopDeviceAutomation = null;
  // zx_20261023_5 批四：退出口上收**局域网 AI 终端浏览**（与设备发现同一生命周期；未起即空操作）。
  try { const { stopTerminalBrowse } = await import('./core/lan-terminals.js'); stopTerminalBrowse(); } catch { /* 未起/已停 */ }
  await stopAllImAdapters();
  stopAllRuntimeProcesses();
  try { const { stopSelfHealingMonitor } = await import('./core/self-healing-monitor.js'); stopSelfHealingMonitor(); } catch {}
  if (_nodeHeartbeat) { _nodeHeartbeat.stop(); _nodeHeartbeat = null; }
  if (_scheduler) { _scheduler.stop(); _scheduler = null; }
  // zx_20261029_3 M3: 退出带走**本进程登记过**的后台进程组（shell 秒退、进程组仍在的那类）。
  //   有界（SIGTERM → 2s 宽限 → SIGKILL）、失败不阻断退出；未登记/已退出一律空操作。
  //   开关 `engine.kill_background_on_exit`（缺省开）——关 ⇒ 一个进程都不碰，让常驻服务活着。
  if (db && readBoolSetting(db, 'engine.kill_background_on_exit')) {
    try {
      const { stopTrackedBackgroundJobs } = await import('./core/background-jobs.js');
      const n = await stopTrackedBackgroundJobs(db);
      if (n > 0) console.log(`[工蚁] 已带走 ${n} 个后台进程组`);
    } catch (e) { console.error('[工蚁] 带走后台进程失败（不影响退出）:', (e as Error).message); }
  }
  if (db) {
    db.close();
    db = null;
    console.log('[工蚁] 数据库已关闭');
  }
}


/**
 * zx_20261129_2「重启」：更新安装前的收尾。
 *
 * 病根：`autoUpdater.quitAndInstall()` 需要应用**正常退出**，ShipIt 才会替换并重启；
 *   而本应用的 `before-quit` 习惯性 `preventDefault()` + 异步 `stopCore()` + `hardExit()`，
 *   与 Squirrel 的退出握手互相等 ⇒ 用户点「立即重启」后应用不退出、ShipIt 一直等。
 *
 * 修法：安装前先把收尾做完（5s 有界），置 `updateInstallPrepared`；随后
 *   `auto-updater` 调 `quitAndInstall()` 时，`before-quit` 不再 preventDefault，
 *   把退出交给 Squirrel。若 8s 仍未退，由 auto-updater 强制 `app.exit(0)` 让 ShipIt 继续。
 */
export async function prepareUpdateInstall(): Promise<void> {
  if (updateInstallPrepared) return;
  updateInstallPrepared = true;
  isQuitting = true;
  markShuttingDown();
  destroyTray();
  try {
    await Promise.race([
      stopCore(),
      new Promise<void>((resolve) => {
        trackShutdownTimer(setTimeout(resolve, 5000));
      }),
    ]);
  } catch (e) {
    console.error('[更新] 安装前收尾失败（继续退出）:', (e as Error).message);
  }
  flushLoggersSync();
  console.log('[更新] 安装前收尾完成，交由 ShipIt 安装');
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: '工蚁',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.on("console-message", (_e, level, msg) => console.log("[renderer:" + level + "]", msg));
  mainWindow.webContents.on("did-fail-load", (_e, code, desc, url) => { console.error("[工蚁] 页面加载失败:", desc, url); });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:') || url.startsWith('http:')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (isDev) {
    mainWindow.loadURL(`file://${path.join(__dirname, '..', '..', 'renderer', 'dist', 'index.html')}`);
  } else {
    mainWindow.loadURL(`file://${path.join(__dirname, '..', '..', 'renderer', 'dist', 'index.html')}`);
  }

  // 关闭窗口时隐藏到托盘，而不是退出
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// 单实例锁（Windows/Linux OAuth 协议处理需要）
// zx_20261108_1 B0：**仅 dev** 允许 `WA_ALLOW_MULTI_INSTANCE=1` 跳过锁，用于本机双实例派发验证。
//   生产分支恒走单实例锁——不提供任何环境变量旁路。
const devMultiInstance = isDev && process.env.WA_ALLOW_MULTI_INSTANCE === '1';
const gotLock = devMultiInstance ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else if (devMultiInstance) {
  log.warn('dev 单实例锁被 WA_ALLOW_MULTI_INSTANCE=1 跳过（仅开发态生效）');
} else {
  app.on('second-instance', (_event, _argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

app.whenReady().then(async () => {
  // macOS「关于 工蚁」面板：版本取 `app.getVersion()`（同 package.json，不另写），许可写 AGPL 与源码地址。
  // 承 zx_20261023 创始人动作 #4：「在 About/安装包写清版本与许可」。Windows/Linux 无此面板，
  // 对应信息见「设置 → 系统信息」。
  app.setAboutPanelOptions({
    applicationName: '工蚁',
    applicationVersion: app.getVersion(),
    version: app.getVersion(),
    copyright: 'Copyright © 2026 Reamy',
    credits: 'AGPL-3.0-only · 源码 https://github.com/Reamy/worker-ant',
  });
  // dev 下 Dock 默认显示 Electron 图标；打包版用 bundle 的 icon.icns。这里统一成本项目的应用图标。
  try { app.dock?.setIcon(path.join(__dirname, '..', '..', 'assets', 'icon.png')); } catch { /* 图标缺失不影响启动 */ }

  // 阻止 macOS App Nap 节流：Electron GUI 应用窗口不可见时，App Nap 会节流 main 进程的
  // 长 setTimeout，导致 node-cron（基于 setTimeout 调度）的 cron 定时任务不触发，
  // 盘前/午间/盘后推送随之失效。powerSaveBlocker 阻止应用挂起，保证定时器持续运行。
  powerSaveBlocker.start('prevent-app-suspension');

  // 初始化数据库（单进程架构核心）
  try {
    db = initDatabase(dataDir);
  } catch (err) {
    console.error('[工蚁] 数据库初始化失败:', err);
    dialog.showErrorBox('启动失败', `数据库初始化失败:\n${(err as Error).message}`);
    app.quit();
    return;
  }

  setAnsDb(db);
  // zx_20261123_1「创·限」：创始人模式只属于开发版——`isDev` 之外再加 `!app.isPackaged` 一道闸，
  //   打包版即使库里有 `dev.founder_unlimited=true` 也不生效、且不读库（判据在 core/founder-mode.ts）。
  initFounderMode(db, isDev && !app.isPackaged);
  registerIpcHandlers();
  initAuthIpc(db);
  // A1 (2026-08-31): memory 声明提前，供 initProjectIpc 语义模板匹配懒加载
  let memory: MemoryManager | undefined;
  // A_20261205_5 B：人工「标记完成」补跑验收需要与执行体同一个 ANS 客户端（懒建缓存同源）。
  initProjectIpc(db, dataDir, () => memory, () => getAnsClient());
  // zx_20261112_1 B1「岗」: 岗位列表/详情/增改启停删/项目绑定/经验确认。
  initPositionsIpc(db);
  initImprovementIpc(db);
  // zx_20261120_1 M9：运维概览（只读；八块读数 + 原因，不编 0）。
  initOpsIpc(db, { dataDir });
  // zx_20260930 M5: 传 `memory` 的惰性取用（与上一行 `initProjectIpc` 同形）——本行执行时它尚未构造。
  // zx_20261201_3 C7：IM 语音件先转写再判短意图（复用既有 `makeAudioTranscriber` + ANS audio 模型）。
  //   缺 ffmpeg/模型 ⇒ `{ok:false}`，IM 回“没听清（转写失败）”，不假装语音没内容。
  initImIpc(db, dataDir, () => memory, {
    transcribeAudio: async (filePath) => {
      try {
        const dir = transcribeTmpDirFor('im-voice');
        const transcribe = makeAudioTranscriber(
          (await getAnsClient()) as unknown as Parameters<typeof makeAudioTranscriber>[0],
          dir,
        );
        const r = await transcribe(filePath);
        return r.ok ? { ok: true as const, text: r.text } : { ok: false as const, error: r.reason };
      } catch (e) {
        return { ok: false as const, error: (e as Error).message };
      }
    },
  });
  // zx_20260930 M14-3: 真健康自检的三个外部世界——心跳文件路径、调度器活体（**惰性取用**：
  //   本行执行时 `_scheduler` 尚未构造，与上一行 `initImIpc` 传 `() => memory` 同形）、磁盘量取卷。
  initAdminIpc(db, {
    heartbeatFile: CRON_HEARTBEAT_FILE,
    getScheduler: () => _scheduler,
    dataDir,
    // zx_20261124_1「准·常」：模型配置建议落地复用统一的惰性 ANS 客户端（与设备侧同一缓存）。
    getAnsClient: async () => (await getAnsClient()) as unknown as import('./core/model-advisor.js').AdviceClient,
  });
  // zx_20261005 M8: 许可 IPC（license:status / license:activate / app:version）——激活走验签落库，
  //   不经通用 settings:set（那条路能塞坏 key 绕过校验）。
  initLicenseIpc(db);
  // zx_20261005 M21（K-11）：ANS 端口/托管 IPC（缺省地址真源 + 状态 + 显式拉起/停止）。
  initAnsIpc(db);
  // zx_20261005 M14: 首启引导状态（`setup:state`）——渲染层据此判是否拦到安装向导。
  // zx_20261012_1 批四: 增传 `dataDir`——示例项目载入要落盘（工作目录 + `task_outputs/`）。
  initSetupIpc(db, dataDir);
  // A3 (2026-09-03): 通知中心 IPC（list/unread/markRead/markAllRead + 角标刷新）
  const { initNotificationsIpc } = await import('./ipc/notifications.ipc.js');
  initNotificationsIpc(db);
  // zx_20261029_3 M3: 后台进程面板（list/stop/stopOrphan）——只报孤儿不自动杀，停前一律复核。
  const { initBackgroundIpc } = await import('./ipc/background.ipc.js');
  initBackgroundIpc(db);
  // zx_20261215_2 S2: 定时计划管理面（schedule:list/create/toggle/delete）——只写 `wa_schedules`；
  //   到点促发与落任务行在 core/schedule-trigger（下方主进程挂载），执行链路复用 task-scheduler。
  initScheduleIpc(db, { ensureProject: () => ensureRelayProject(db!) });
  // zx_20261004 M4/M5/M6: 协同面板 IPC（nodes:list / nodes:update / nodes:card）。
  initNodesIpc(db);
  // zx_20261218_14 S2：社区版广告位 IPC（ads:tick / ads:open / ads:dismiss / ads:getState / ads:setEnabled）。
  initAdsIpc(db);
  // zx_20261219_1 S2：桌面端基本信息匿名上报（仅打包版上报；dev 不报；设置页可关）。
  initUsageReportIpc(db);
  if (app.isPackaged && process.env.WA_USAGE_REPORT !== '0') {
    _usageReporter = startDesktopUsageReporting({
      db,
      appVersion: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      log: (event, detail) => console.log(`[工蚁] ${event}`, detail ? JSON.stringify(detail) : ''),
    });
  }
  // zx_20261017_1 批二: 审计视图（只读；Team 闸在 core 一处判，锁定不查库）。
  // zx_20261018_3 批七: 新增 `audit:export`（Team `audit_export`），落 `<dataDir>/exports/`。
  initAuditIpc(db, dataDir);
  // zx_20261017_1 批六: 团队共享库（Team 闸先于网络；候选纯本地读）。
  initTeamIpc(db);
  // zx_20261017_1 批七: 项目知识包（预览=注入同一把尺；导出落 data/knowledge_exports）。
  initKnowledgeIpc(db, dataDir);
  // zx_20261021_3 批五: 领域包（生成/启用挂 Pro 闸，撤销不挂；导入≠启用）。
  initPacksIpc(db);
  // zx_20261204_8 S6「简·留」：原文副本取回口（只读；建表已在 database.ts 的 CREATE TABLE 段完成）。
  initContextPayloadsIpc(db);
  // zx_20261023_5 批三: 设备凭据**盘上加密**（MQTT 密码 / 涂鸦 Secret / miIO token）。
  //   装配须先于设备 IPC——它的 settings 读口要在首次读凭据前就能解密/迁移旧明文。
  //   ⚠ safeStorage 不可用（Linux 无 keyring）⇒ 写口如实拒，不悄悄退回明文。
  initDeviceSecrets(electronSecretCipher());
  // zx_20261029_2 M2: 模型兜底的取模型口——设备面板预览与门外 `/intent/resolve` **共用这一处**。
  //   复用 `ipc-handlers.getAnsClient` 的懒建缓存（其 `_dbForAns` 已由上面 `setAnsDb(db)` 注入），
  //   不在此另造一份取凭据的闭包——否则"取身份三元组"又多一个落点（承 M2-E 的自助注册先于取身份）。
  const getAnsClientForSide = async (): Promise<IntentModelClient> =>
    (await getAnsClient()) as unknown as IntentModelClient;
  // zx_20261004 M9/M10: 设备面板 IPC（devices:list / discover / stop / authorize / control）。
  //   ⚠ 只注册**出口**，不起发现——起发现是用户显式动作（面板按钮），见 devices.ipc.ts 头注释。
  initDevicesIpc(db, getAnsClientForSide);
  // zx_20261121_2 M5：设备联动运行时——Team `device_control` + 开关 `device.automation_on`（缺省开）。
  //   设备事件由 `device.status_changed` 驱动；时间规则由 60s 时间轮；不补跑错过的时刻。
  try {
    const locked = teamFeatureRefusal(db, 'device_control');
    if (locked) {
      console.log('[工蚁] 设备联动未启动：', locked);
    } else if (!readBoolSetting(db, 'device.automation_on')) {
      console.log('[工蚁] 设备联动已由设置关闭');
    } else {
      const { startDeviceAutomation } = await import('./core/device-automation.js');
      const h = startDeviceAutomation({
        db: db as never,
        control: async ({ deviceId, action, args, ruleId }) => {
          const outcome = await runDeviceControl(db!, {
            deviceId, action, args,
            actor: { kind: 'rule', ref: ruleId },
          }, defaultDeviceControl);
          return {
            ok: outcome.ok,
            denied: 'denied' in outcome,
            ...('reason' in outcome ? { reason: String(outcome.reason) } : {}),
            ...('result' in outcome ? { result: String(outcome.result) } : {}),
            // zx_20261217_4 S3：失败收口的三件（是否重试过 / 下一步 / 第几次尝试）原样透传进规则运行账。
            ...('retried' in outcome && outcome.retried !== undefined ? { retried: outcome.retried } : {}),
            ...('next' in outcome && outcome.next !== undefined ? { next: String(outcome.next) } : {}),
            ...('attempts' in outcome && outcome.attempts !== undefined ? { attempts: Number(outcome.attempts) } : {}),
          };
        },
        onRun: (r) => {
          try {
            recordAudit(db!, {
              actorKind: 'system',
              action: 'device.rule_run',
              targetType: 'device_rule',
              targetId: r.ruleId,
              detail: { name: r.name, result: r.result, reason: r.reason ?? '', deviceId: r.deviceId ?? '', action: r.action ?? '' },
            });
          } catch { /* 审计写失败不改变运行结局 */ }
        },
      });
      _stopDeviceAutomation = h.stop;
      console.log('[工蚁] 设备联动规则运行时已启动');
    }
  } catch (e) { console.warn('[工蚁] 设备联动启动失败:', (e as Error).message); }
  // zx_20261104_3 M3: 授权台只读出口（`approval:inbox`）——与 IM「授权待办」同一份 `buildApprovalInbox`。
  initApprovalIpc(db);
  // S2（zx_20261208_4 §5）：导航徽标初值自取（`nav:badges`）——只回 `core/nav-badges.ts` 算出的四数。
  initNavBadgesIpc(db);
  // zx_20261014_4 批三（管子·度量衡 / 道德经·善闭无关楗而不可开 / 罗尔斯·无知之幕）: 「门」的
  //   **起停控制面**——启动那一跳（`teamGate.unlocked` 之后）与用户开关那一跳（`external:setInbound`）
  //   **共用这一条路**（`applyInboundDoor`），不各写一份起停次序。
  //   ⚠ "真起、真停"= 既写库（`node.external_inbound`）又真开/关 socket——只写库=重启才生效（名实不符）。
  //   ⚠ 能力面的**设备传动**在此装配（`createExternalCapabilityPort` 的 `controlDevice`）——"按名解析成
  //     哪台设备"由装配层决定（复用 `resolveDeviceByName`），`core/external-calls.ts` 不掺和台账语义。
  // zx_20261029_2 M4：局域网 AI 终端的**常驻发现**——与入站门**同一起停**（开则起、关则停），
  //   不再等用户打开「协同面板」。控制器在 `initExternalIpc` 里铸出（它才知道库与门态注入面），
  //   此处先声明，起停发生在下面的 `applyInboundDoor`（启动那一跳与用户开关那一跳共用）。
  let terminalBrowseLifecycle: TerminalBrowseLifecycle | null = null;
  // zx_20261201_3 C3：感知端口的 onUtterance 需要 capability 端口，而后者在 applyInboundDoor 内创建。
  //   用一次性引用把两者接起来（未开门 ⇒ 不判意图），端口本身仍只造一份、gate 与清理 job 共用。
  let capabilityRef: ReturnType<typeof createExternalCapabilityPort> | undefined;
  /** zx_20261201_3 C5：端动作超时回落到桌面时用的任务端口（在 applyInboundDoor 内创建）。 */
  let asyncTasksRef: ReturnType<typeof createAsyncTaskPort> | undefined;
  const sensePort = createSensePort({
        root: path.join(dataDir, 'sense'),
        fs: {
          mkdir: (dir) => { fs.mkdirSync(dir, { recursive: true }); },
          writeFile: (file, data) => { fs.writeFileSync(file, data); },
          list: (dir) => { try { return fs.readdirSync(dir); } catch { return []; } },
          stat: (file) => { try { const s = fs.statSync(file); return { size: s.size, mtimeMs: s.mtimeMs }; } catch { return null; } },
          remove: (file) => { try { fs.unlinkSync(file); } catch { /* 已不在 */ } },
        },
        audit: (e) => {
          try {
            recordExternalCall(db!, {
              terminalId: e.terminalId,
              capability: 'sense_uplink',
              result: e.result,
              ...(e.reason ? { reason: e.reason } : {}),
              ...(e.file ? { args: { file: e.file, bytes: e.bytes ?? 0, channel: e.channel } } : {}),
            });
          } catch { /* 留痕失败不打断上行本身（但不静默吞掉它：下面一行如实打日志） */ console.warn('[工蚁] 感知上行留痕失败'); }
        },
        kindOf: (terminalId) => terminalKindOf(db!, terminalId),
        // zx_20261201_3 C4-a：感知结论写进 thread 事实线（只写一句，不存原文/路径）。
        onThreadEvent: ({ terminalId, threadId, summary, attachmentCount }) => {
          if (!threadId) return;
          try {
            appendThreadEvent(db as unknown as Parameters<typeof appendThreadEvent>[0], {
              threadId, endId: terminalId, kind: 'sense', summary, attachmentCount,
            });
          } catch { /* 事实线写失败不影响上行 */ }
        },
        // zx_20261201_1 S2（F3）转写链：音频字节（base64）→ 临时件 → 既有 `makeAudioTranscriber`
        //   （ffmpeg 归一 + ANS `audio` 能力模型）。**缺农具/无模型/失败一律 null**，由端口如实转 502。
        //   非音频 mime：端已给的是转写文本，原样回传（不把一段文字再送去转写）。
        transcribe: async ({ mime, data }) => {
          const isAudio = typeof mime === 'string' && /^audio\//i.test(mime);
          if (!isAudio) return typeof data === 'string' && data.trim() ? data : null;
          try {
            const buf = Buffer.from(data, 'base64');
            if (buf.length === 0) return null;
            const dir = transcribeTmpDirFor('sense-upload');
            fs.mkdirSync(dir, { recursive: true });
            const ext = /mpeg|mp3/i.test(mime || '') ? 'mp3' : 'wav';
            const tmp = path.join(dir, `sense-${randomUUID()}.${ext}`);
            fs.writeFileSync(tmp, buf);
            try {
              const transcribe = makeAudioTranscriber(
                (await getAnsClient()) as unknown as Parameters<typeof makeAudioTranscriber>[0],
                dir,
              );
              const r = await transcribe(tmp);
              return r.ok ? r.text : null;
            } finally {
              try { fs.unlinkSync(tmp); } catch { /* 已不在 */ }
            }
          } catch {
            return null;
          }
        },
        // zx_20261201_3 C1：转写后的下一跳——判短意图；可逆直接交任务，不可逆落草稿 + 批准码。
        //   复用 `capability.resolveIntent`（与 /api/v1/intent/resolve 同一份判据/同一本计划账），
        //   不在这里写第二套“要不要建任务”的逻辑。
        onUtterance: async ({ terminalId, capabilities, threadId, text, file }) => {
          const route = classifyVoiceUtterance(text);
          if (route.kind === 'none') return null;
          if (route.kind !== 'task') return { reason: 'needs_task_id' };
          // zx_20261201_3 C5：轻活（“记一下/记录/备忘”）且开了 end.dispatch ⇒ 派给最近的端；
          //   无端/关闸/派活失败 ⇒ 走既有任务路（不静默丢）。
          // ⚠ **必须可逆才派端**：不可逆话语（“记一下，把邮件发给客户”）要先走草稿 + 确认，
          //   不能因为带“记一下”就被当轻活派出去（超时回落会绕过确认闸直接建桌面任务）。
          if (route.reversible && isCapturePrompt(route.prompt) && readBoolSettingDefaultOff(db!, 'end.dispatch')) {
            try {
              const rows = db!.prepare(
                "SELECT id, last_seen_at, channels_json, capabilities_json FROM wa_external_terminals WHERE status = 'approved' AND revoked_at IS NULL",
              ).all() as Array<Record<string, unknown>>;
              const arr = (raw: unknown): string[] => {
                try { const a = JSON.parse(String(raw ?? '[]')); return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
              };
              const seenAt = (raw: unknown): number => {
                const s = String(raw ?? '').trim();
                if (!s) return Number.NaN;
                return Date.parse(s.includes('T') ? s : `${s.replace(' ', 'T')}Z`);
              };
              const ends = rows.map((r) => ({
                terminalId: String(r.id ?? ''),
                channels: arr(r.channels_json),
                lastSeenAt: seenAt(r.last_seen_at),
                approved: true,
                capabilities: arr(r.capabilities_json),
              }));
              const d = dispatchEndAction(db as unknown as Parameters<typeof dispatchEndAction>[0], {
                ends, nowMs: Date.now(),
                action: { kind: 'capture', payload: { prompt: route.prompt, ...(threadId ? { threadId } : {}) } },
              });
              if (d.ok) return { reason: 'dispatched_to_end', dispatchedTo: d.terminalId };
            } catch { /* 派活失败 ⇒ 回落既有任务路 */ }
          }
          const params: Record<string, unknown> = {
            prompt: route.prompt,
            ...(route.acceptance ? { acceptance: route.acceptance } : {}),
            ...(route.reversible
              ? { reversibility: 'reversible' }
              : { reversibility: 'irreversible', carrier: 'desk' }),
            request_id: path.basename(file),
          };
          // `thread_id` 走**顶层**（`resolveIntent` 从 `body.thread_id` 读；放进 `params` 会被
          //   `validateTaskIntent` 当未知参数 400 拒掉——语音带线程时整条建单链会断）。
          const r = capabilityRef
            ? await capabilityRef.resolveIntent(terminalId, [...capabilities], {
              intent: route.intent, params, ...(threadId ? { thread_id: threadId } : {}),
            })
            : null;
          if (!r) return { reason: 'gate_closed' };
          const body = (r.body ?? {}) as Record<string, unknown>;
          // 可逆任务已真提交 ⇒ 把这次语音的原始件复制进 attachments/ 并挂到任务（幂等重放不重复挂）。
          if (route.reversible && typeof body.task_id === 'string' && body.idempotent !== true) {
            try {
              adoptSenseFiles({
                db: db as unknown as Parameters<typeof adoptSenseFiles>[0]['db'],
                dataDir, terminalId, taskId: body.task_id, files: [file],
              });
            } catch { /* 挂件失败不影响已提交的任务 */ }
          }
          return {
            ...(typeof body.task_id === 'string' ? { taskId: body.task_id } : {}),
            ...(body.approvalRequired === true ? { approvalRequired: true } : {}),
            ...(typeof body.planId === 'string' ? { planId: body.planId } : {}),
            ...(typeof body.approvalCode === 'string' ? { approvalCode: body.approvalCode } : {}),
            ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
            ...(r.status >= 400 && typeof body.error === 'string' ? { reason: body.error } : {}),
          };
        },
  });

  const applyInboundDoor = async (enabled: boolean): Promise<{ started: boolean; reason: string; port: number }> => {
    if (!enabled) {
      stopInboundGate();
      terminalBrowseLifecycle?.stop();
      return { started: false, reason: 'disabled', port: 0 };
    }
    const identity = ensureNodeIdentity(db!);
    // zx_20261201_1 §19 A/D 批（S4/S7）：异步任务端口**只造一次**——`/api/v1/tasks` 与 `task.*`
    //   意图走同一个 store（一份幂等表、一份配额账）。落真任务库（source='terminal'），既有调度器拾起。
    const asyncTasks = createAsyncTaskPort({
      store: createAsyncTaskStore({
        db: db as unknown as AsyncTaskStoreDb,
        ensureProject: () => ensureRelayProject(db!),
      }),
      audit: (e) => {
        try {
          recordExternalCall(db!, {
            terminalId: e.terminalId,
            capability: 'task_request',
            result: e.result,
            ...(e.reason ? { reason: e.reason } : {}),
            ...(e.taskId ? { args: { taskId: e.taskId } } : {}),
          });
        } catch { /* 留痕失败不打断受理 */ }
      },
      kindOf: (terminalId) => terminalKindOf(db!, terminalId),
      // zx_20261201_3 C4-a：端交的任务写进 thread 事实线（幂等重放不写，端口内已判）。
      onThreadEvent: ({ terminalId, threadId, summary }) => {
        if (!threadId) return;
        try {
          appendThreadEvent(db as unknown as Parameters<typeof appendThreadEvent>[0], {
            threadId, endId: terminalId, kind: 'task', summary,
          });
        } catch { /* 事实线写失败不影响受理 */ }
      },
    });
    // zx_20261201_3 C5：端动作超时回落桌面时复用**同一个**任务端口（一份幂等表/配额账）。
    asyncTasksRef = asyncTasks;
    const capability = createExternalCapabilityPort(db!, {
      // zx_20261201_1 §19 D 批（S7）：`task.*` 短意图走同一任务端口。
      tasks: asyncTasks,
      listDevices: () => listDevices(db!),
      // zx_20261121_2 M2：门内三把尺——终端 grant 读口 + 按 id/名解析设备（与 controlDevice 同一解析尺）。
      getGrant: (terminalId) => readTerminalGrant(db!, terminalId) ?? defaultGrant(),
      resolveDevice: ({ deviceId, name }) => {
        const id = String(deviceId ?? '').trim();
        if (id) return getDevice(db!, id);
        const key = String(name ?? '').trim();
        if (!key) return null;
        const r = resolveDeviceByName(db!, key);
        return r.ok ? r.device : null;
      },
      // zx_20261018_1 批三: `/capabilities.rooms` 的唯一真源——台账里非空房间的去重集合（不另数一遍）。
      listRooms: () => listRooms(db!),
      // zx_20261018_1 批五: 意图 → 计划（**零设备动作**，只读台账；规则表在 `core/home-intent.ts`）。
      // zx_20261029_2 M2：与面板/工具同一条解析链——规则 → 失败且开关开 ⇒ 模型 → 再校验。
      resolveIntentSteps: async (input) => {
        const modelFallback = readBoolSetting(db!, 'device.intent_model_fallback');
        return resolveHomeIntent(input, {
          listDevices: () => listDevices(db!),
          ...(modelFallback
            ? {
                modelPlan: (m) => runComfortModelPlan(m, { getAnsClient: getAnsClientForSide }),
                // zx_20261129_4 甲：自由文本的模型兜底与舒适同一开关、同一套严格校验。
                askModelPlan: (m) => runAskModelPlan(m, { getAnsClient: getAnsClientForSide }),
              }
            : {}),
        });
      },
      // zx_20261027_3 M5b：外部终端的「任务请求」——**复用中转执行器**（建任务 → 入队 → 等终态 → 回摘要），
      //   落在同名中转项目里（与 ANS 派来的活同一处，不借用户项目）；`requester_node_id: null` ⇒
      //   走 `no_interaction`（外部终端无处作答）。动态 import：门未开时零加载成本。
      runTask: async (input) => {
        const { makeRelayRunner } = await import('./core/node-request-runner.js');
        const { categoryToolFace } = await import('./core/node-request-worker.js');
        const face = categoryToolFace('project_task');
        const req = {
          id: randomUUID(),
          category: 'project_task',
          payload: {
            title: input.prompt.slice(0, 40),
            description: input.prompt,
            acceptance_criteria: input.acceptanceCriteria,
          },
          requester_node_id: null,
          answer: null,
        } as unknown as import('@worker-ant/shared-types').AnsNodeRequest;
        const res = await makeRelayRunner({ db: db!, dataDir })(req, face.tools, face.archetype ?? 'conversation');
        const r = res.result;
        const taskId = typeof r.taskId === 'string' ? r.taskId : '';
        const taskStatus = typeof r.taskStatus === 'string' ? r.taskStatus : '';
        const summary = typeof r.summary === 'string' ? r.summary : '';
        if (res.status === 'done') return { ok: true, taskId, taskStatus, summary };
        return { ok: false, taskId, taskStatus, summary, error: typeof r.error === 'string' ? r.error : 'task failed' };
      },
      // zx_20261018_2 批六: 每次调用落账后**旁挂**一声（含被拒）——`external-calls` 保持零 eventBus 依赖。
      onCallRecorded: (entry) => emitExternalCallRecorded(entry),
      // zx_20261201_3 C3：任务提交成功后，把被采用的 sense 件复制进 attachments/ 并挂到该任务。
      //   `senseFile` 取计划里的 `request_id`（语音路＝原始 sense 文件名）；非语音/不存在 ⇒ 助手自行拒，不抛。
      onTaskSubmitted: ({ terminalId, taskId, senseFile }) => {
        if (!senseFile) return;
        try { adoptSenseFiles({ db: db as unknown as Parameters<typeof adoptSenseFiles>[0]['db'], dataDir, terminalId, taskId, files: [senseFile] }); } catch { /* 挂件失败不影响任务 */ }
      },
      // zx_20261129_4 甲：高风险计划落 awaiting_approval 后**问一声**（IM 推送 + 瞬态事件）。
      //   旁挂：推送失败不影响已落库的计划（面板仍可批、终端仍可轮询）。
      onApprovalRequired: ({ plan, risk }) => {
        // 只推 IM；**不新增 `eventBus.EventType`**（闭合联合，新增须穷举读取谓词）。
        //   面板沿用已有的 5s 轮询（同终端配对审批的取舍），终端的 execute 会如实回 409 —— 不多等。
        try {
          void pushImOwnerNotice(db!, buildIntentApprovalNotice(plan, risk, INTENT_APPROVAL_TTL_SEC), 'intent_approval');
        } catch { /* 旁挂不阻断 */ }
      },
      controlDevice: async (inner): Promise<DeviceControlOutcome> => {
        // 「按名使唤」的解析移交装配层（工具/面板/门**同一把尺**：`resolveDeviceByName`）。
        //   解析失败**如实回**（含歧义时并列候选），**不猜**、**不落设备审计**（没有可挂靠的设备 id）——
        //   与 `tools/device.ts` 的 `resolveOrError` 同纪律；门的留痕仍由 `external-calls` 记下这一笔。
        let deviceId = (inner.deviceId ?? '').trim();
        if (!deviceId) {
          const key = (inner.name ?? '').trim();
          if (!key) {
            return { ok: false, denied: true, reason: 'unknown_device', deviceId: '', action: inner.action,
              error: '须提供 deviceId 或 name', how_to_authorize: '先用 capabilities 取设备清单，再按 call_name 指定一台。' };
          }
          const r = resolveDeviceByName(db!, key);
          if (!r.ok) {
            const how = r.reason === 'ambiguous'
              ? `「${key}」匹配到多台设备，无法确定是哪一台——请改用 deviceId：${r.candidates.map((c) => `${deviceCallName(c)}（${c.id}）`).join('、')}`
              : `设备不存在：${key}（先用 capabilities 取设备清单核对名/id）`;
            return { ok: false, denied: true, reason: r.reason === 'ambiguous' ? 'ambiguous_device' : 'unknown_device',
              deviceId: '', action: inner.action, error: `控制被拒（${r.reason}）`, how_to_authorize: how };
          }
          deviceId = r.device.id;
        }
        // 编排（闸 K-6 → 传动 → 审计 → 状态 → 事件）**只此一份**（`runDeviceControl`）——门不另写次序。
        // zx_20261016_2: 把**发起者**如实带下去（`external:<terminal_id>`）——留痕才答得出"这台终端按的"。
        return runDeviceControl(db!, {
          deviceId, action: inner.action, args: inner.args,
          actor: { kind: 'external', ref: inner.terminalId ?? '' },
          // 意图执行那一路把计划 id 带下来 ⇒ 审计行与计划对得上；直调 `/invoke` 不传（空串）。
          planId: inner.planId,
        }, defaultDeviceControl);
      },
    });
    // zx_20261201_3 C3：把 capability 端口交给已上提的感知端口（语音 → 任务/草稿走同一判据）。
    capabilityRef = capability;
    // zx_20261016_1 批二（王阳明·知行合一 / 维特根斯坦·意义即用法）: 配对申请**推得到人**——
    //   门开了就得**有人应声**（用户不在电脑前，也能在 IM 里把机器人放进来，kickoff §四 场景第③步）。
    //   病根：`createPairRequest` 是唯一新申请入口却**零通知**（面板只能靠 5 秒轮询，离开电脑就批不了）。
    //   治法：`requestPair` 之外**旁挂**一跳推送——**非阻塞、不阻断配对**（机器人照常轮询 `pair/status`），
    //   失败**不静默**（`pushImOwnerNotice` 自带日志 + 失败落 `wa_im_outbox` 补发账）。
    const basePairing = createPairingPort(db!);
    const pairing: PairingPort = {
      ...basePairing,
      requestPair: (name, remoteAddr, opts) => {
        // zx_20261201_1 S1：端的**形制/通道声明**必须原样透传（否则"它是什么"在装配层就丢了，
        //   默认能力与通知文案都回落到 other——那是"看起来支持形制、实际不生效"的假接线）。
        const r = basePairing.requestPair(name, remoteAddr, opts);
        // zx_20261018_3 批三：被上限拒下的申请**没建行**——不上屏、不推 IM（否则推送与账目对不上）。
        if (!r.ok) return r;
        // zx_20261018_2 批六: 门外来人**发生即上屏**——面板不再等 5s 轮询才见「待审批」。
        emitExternalStatusChanged('inbound:pair_request', { pairingId: r.pairingId, name });
        // zx_20261201_1 S1：通知里带上形制（"它是什么"是核对的一部分）。
        void pushImOwnerNotice(db!, buildPairNotice({ name, pairCode: r.pairCode, kind: r.kind }), 'external_pairing')
          .catch((e: unknown) => console.error('[工蚁] 配对申请推送失败：', (e as Error).message));
        return r;
      },
    };
    const res = startInboundGate({
      enabled: true,
      nodeName: () => identity.name,
      // zx_20261112_3：广播主机名按**节点 id** 派生（稳定且每台唯一），绝不借用系统的
      //   LocalHostName——否则 macOS 会判定「本地主机名已被使用」并强制改名（真机 6/6 复现）。
      mdnsHost: inboundMdnsHostName(identity.id),
      agentVersion: app.getVersion(),
      pairing,
      capability,
      // zx_20261029_2 M3：门牌自报设备**类目**（只读品类，实例仍不出门）。
      listDevices: () => listDevices(db as unknown as Parameters<typeof listDevices>[0]),
      // zx_20261201_1 S2（F3）：感知上行端口——原始件只落 `data/sense/`（**不**写 attachments），
      //   审计走同一本外部调用账（`capability='sense_uplink'`，被拒也留痕）。
      //   zx_20261201_1 §19 B 批：转写链**已装配**（音频字节 → 临时件 → `makeAudioTranscriber`）；
      //   缺 ffmpeg / 无 `audio` 能力模型 / 转写失败一律回 null ⇒ 端口如实 502 `transcribe_failed`。
      sense: sensePort,
      // zx_20261201_1 S4（F8）：异步任务面——复用**同一个** `asyncTasks` 端口
      //   （`/api/v1/tasks` 与 `task.*` 意图一份幂等表、一份配额账）。
      tasks: asyncTasks,
      // zx_20261201_1 S5：手机端两个只读面（审批/成果，按终端归属过滤）。
      mobile: createMobileDataPort({ db: db! }),
      // zx_20261201_3 C4-b：端回执拉取（GET /api/v1/receipts + ack）。
      receipts: createEndReceiptPort(db as unknown as Parameters<typeof createEndReceiptPort>[0]),
      // zx_20261201_3 C5：端接轻活（拉取/回报）。
      endActions: createEndActionPort(db as unknown as Parameters<typeof createEndActionPort>[0]),
      // zx_20261201_1 S5：手机壳默认开（只读静态件，免凭据；数据接口仍要凭据）。
      pwa: true,
    });
    // 门真在监听 ⇒ 常驻发现随之而起（门没起来则不空转；状态 IPC 会如实说"门未开"）。
    if (res.started) terminalBrowseLifecycle?.start();
    return res;
  };

  /** 门的实况——`enabled` 是**用户意图**（库值），`running` 是**真在监听**；二者皆如实，不互相推断。 */
  const inboundStatus = (): InboundStatusPayload => {
    const running = isInboundRunning();
    const lastErr = inboundLastError();
    return {
      enabled: readBoolSetting(db!, 'node.external_inbound'),
      running,
      port: running ? inboundRunningPort() : null,
      detail: running
        ? `入站门已开（监听 :${inboundRunningPort()}）——局域网内可被 AI 终端发现与配对。`
        : lastErr
          ? `入站门未开：${lastErr}`
          : '入站门已关（node.external_inbound=false）。',
    };
  };

  // zx_20261014_4 批二/批三: 外部终端 IPC——配对人侧（listPending/list/approve/reject/revoke）+ 门态/开关/留痕。
  //   ⚠ 只注册出口，**不**把凭据回给渲染层——凭据只从门端点直发终端（见 external.ipc.ts 头注释）。
  terminalBrowseLifecycle = initExternalIpc(db, {
    status: inboundStatus,
    setEnabled: async (on: boolean) => {
      // 真起/真停 + 写库（**同一事务语义**：先落库再起停 ⇒ 起不来时库值仍如实反映用户意图）。
      db!.prepare('INSERT OR REPLACE INTO wa_settings (key,value,updated_at) VALUES (?,?,datetime(\'now\'))')
        .run('node.external_inbound', on ? 'true' : 'false');
      const res = await applyInboundDoor(on);
      console.log(res.started
        ? `[工蚁] 入站门已开（监听 :${res.port}）——局域网内可被 AI 终端发现与配对`
        : `[工蚁] 入站门${on ? `未开（${res.reason}）` : '已关'}`);
      return inboundStatus();
    },
  } satisfies InboundControl, { isDoorRunning: isInboundRunning });

  // A1 事件溯源：持久化事件到 wa_event_log + 状态投影
  eventBus.setEventStore(new EventStore(db));
  registerProjectors(db, eventBus);
  // zx_20261209_1 S5：反馈摄取留痕——发射器与 EventStore 同点装配（EventStore 未挂时 emit 照常
  //   走内存通知但不落库；挂了才真落）。未注入 ⇒ 摄取照写记忆但 emitterMissing=true（如实上告）。
  setFeedbackEventEmitter((type, data) => eventBus.emit(type, data));
  // zx_20261209_1 S6「评估维度与判据」：评估域事件发射器（维度变更 / 双栏偏差候选 / 反馈触发
  //   降权与退役候选）与 EventStore 同点装配；并落一次维度基线事件（幂等——同版本只落一条，
  //   评估体系演进史可回放）。失败不阻断启动（评估域是旁路账，不是启动前置）。
  setEvalEventEmitter((type, data) => eventBus.emit(type, data));
  try { ensureDimensionsBaseline(db); } catch { /* 基线事件失败不阻断启动 */ }

  // 任务调度器：启动 Job 消费 + Cron + 超时检测
  const scheduler = new TaskScheduler(db);
  _scheduler = scheduler;

  // zx_20261004 M2(K-9 令牌自助注册 / K-5 一节点一 key): 本机若配了 `node.enrollment_token` 且尚未注册
  //   ⇒ 令牌换 key 并**写回 `ans_api_key`/`ans_secret_key`**。必须排在下面读取身份三元组之前——
  //   下面 `resolveAnsCreds(db)` 的落点就是这两键，晚一步则本 session 仍以缺省身份出场（K-5 名存实亡）。
  //   超时有界(5s)：未配令牌时此调用不触网、立即返回；配了令牌而 ANS 不可达时最多拖 5s 启动，不阻断。
  // zx_20261005 M22（Team 档软闸 / 管子·度量衡）: **多机协同**（注册 / 心跳 / 中转消费）仅 **Team 档或试用期**启用。
  //   判据**只此一处**（`core/team-gate.ts`）——锁定即本机**不注册为节点、不心跳、不消费中转**（＝「停用」）；
  //   面板仍可见并提示升级（见 PeersPage）。此处算一次，下面心跳块复用同一结果。
  let teamGate: TeamGate | null = null;
  let nodeKeyUpgraded = false;
  // zx_20261010 M7（维特根斯坦·意义即使用）: 「档位解锁」≠「已是这个协作网络的一员」——本机**已注册**
  //   是起心跳/中转的**第二道闸**（判据 `isNodeEnrolled`，与 `ensureNodeEnrolled` 同源）。二者各管一件事。
  let nodeEnrolled = false;
  // zx_20261012: 未入网的**首因**（`nodeEnrollmentReason`）——供下面如实说清"为什么没起心跳/中转"。
  let nodeEnrollReason: NodeEnrollmentReason | null = null;
  try {
    const { resolveTeamGate } = await import('./core/team-gate.js');
    teamGate = resolveTeamGate(db);
    if (teamGate.unlocked) {
      const { ensureNodeEnrolled, isNodeEnrolled, nodeEnrollmentReason } = await import('./core/node-heartbeat.js');
      const enrollRes = await ensureNodeEnrolled(db, { timeoutMs: 5000 });
      // zx_20261004 §4 #7：注册成功即"共享默认 key 已换成节点专属 key"。此刻通知服务尚未装配
      //   （`setupTaskNativeNotifications` 在其后），故只记下事实，待装配完成后补发一次提示（见下）。
      if (enrollRes.keyUpgraded) nodeKeyUpgraded = true;
      // 注册成败/早已注册**一律以此判据为准**（`enrollRes.enrolled` 区分不出"本次注册成功"与"早注册过"，
      //   两者都该放行；未注册才拦）。
      nodeEnrolled = isNodeEnrolled(db);
      nodeEnrollReason = nodeEnrollmentReason(db);
    } else {
      console.log(`[工蚁] 多机协同未启用（${teamGate.tierLabel}）——跳过节点注册`);
    }
  } catch (e) { console.warn('[工蚁] 节点自助注册跳过:', (e as Error).message); }

  // zx_20261014_4 批一/批三（道德经·善闭无关楗而不可开 / 罗尔斯·无知之幕 / 管子·度量衡）: **入站门**——
  //   让局域网里别的 AI 终端**找得到**本机、**认得清**它是什么、**进得来**（而**默认关**）。开关
  //   `node.external_inbound` 在 `database.ts` **显式** seed `'false'`（`boolSetting` 缺省即开 ⇒ 不 seed
  //   即等于敞着门）。三道闸**皆过**才起：① 用户开关（默认关）；② **Team 档位**（`external_terminal`
  //   属 Team 档，批三新增——未解锁即不起，与心跳/中转同一把尺）；③ 端口监听本身。
  //   起不来**如实记因**（照 ANS 代起 M2 纪律），不假装在跑；关停挂在 `stopCore`（before-quit 路径）。
  //   ⚠ 排在档位解析**之后**（复用同一结果 `teamGate`，不重算第二遍——一处真源）。
  //     此处**不**复写那个调用形状：`rr_zx_20261005_team` 的 M22-11 按**原文**数它在 `index.ts` 的出现次数，
  //     注释里再写一遍会把它数成"算了两次"（承 G-5：静态判据读原文，去注释在本仓是静默毁伤）。
  try {
    if (!readBoolSetting(db!, 'node.external_inbound')) {
      console.log('[工蚁] 入站门默认关闭（node.external_inbound=false）');
    } else if (!teamGate?.unlocked) {
      console.log(`[工蚁] 入站门未开（「外部终端接入」属团队版能力，当前为${teamGate?.tierLabel ?? '未知档位'}）`);
    } else {
      const res = await applyInboundDoor(true);
      console.log(res.started
        ? `[工蚁] 入站门已开（监听 :${res.port}）——局域网内可被 AI 终端发现与配对`
        : `[工蚁] 入站门未开（${res.reason}）`);
    }
  } catch (e) { console.warn('[工蚁] 入站门跳过:', (e as Error).message); }

  // zx_20261011_1 M1（承 C2/M6 许可闸）: **启动期参与对账一次**——许可若在离线期间过期，
  //   本机可能仍挂着 `participate=1` 被 ANS 继续派单（闸虚）。此处按**生效参与**（许可 ∧ 用户设置）
  //   核一次：不一致则 PATCH ANS 报 `participate:false` 并镜像本地。best-effort、**不阻断启动**（不 await）。
  //   ⚠ 无条件跑（不受上面 `teamGate.unlocked` 分支所限）——"许可已锁但此前注册过"正是要治的形态。
  try {
    const { reconcileNodeParticipation } = await import('./core/node-heartbeat.js');
    void reconcileNodeParticipation(db);
  } catch (e) { console.warn('[工蚁] 参与对账跳过:', (e as Error).message); }

  // zx_20261009 M1（道德经·善闭无关楗而不可开 / 维特根斯坦·意义即使用）: 打包版首启时本机无任何可用凭据
  //   ⇒ 桌面到 ANS 的签名请求**必 401**（用户所见 `Invalid API key`）。此处**在构建任何 ANS 客户端之前**
  //   为本机铸一对"自己人"凭据并落库——此后 `resolveAnsCreds` 一处真源**同时**喂客户端与代起子进程（M2 下发）。
  //   两道闸：① dev 吃 dev-key（非空 ⇒ 不铸，dev 的通道仍是 `.env`）；② 用户把 ANS 配到**远端**时绝不铸
  //   （随机 key 远端不认，且会顶掉"未配置⇒安装向导"语义）。**先于客户端构造**，故不留"先建的客户端拿空凭据"窗口。
  try {
    const { resolveAnsCreds, ansCredentialsConfigured } = await import('./core/ans-signed-request.js');
    const { isLocalUrl } = await import('./core/ans-supervisor.js');
    const { mintLocalAnsCreds } = await import('./core/ans-local-creds.js');
    const curCreds = resolveAnsCreds(db);
    if (!ansCredentialsConfigured(curCreds) && isLocalUrl(curCreds.baseUrl)) {
      const pair = mintLocalAnsCreds(db, { apiKey: curCreds.apiKey, secretKey: curCreds.secretKey });
      if (pair.minted) {
        console.log(pair.persisted
          ? '[工蚁] 已为本机 ANS 铸一对专属凭据（首启自举：客户端与代起子进程自此同源）'
          : '[工蚁] 已为本机 ANS 铸凭据但**落库失败**——本次代起子进程拿得到，客户端下轮仍读不到（查 wa_settings 写权限）');
      }
    }
  } catch (e) { console.warn('[工蚁] 本机 ANS 凭据自举跳过:', (e as Error).message); }

  // Phase 1: 初始化 ANS 客户端 + 记忆管理器（ai-task 强化反馈 + 后台作业共用）
  let ansClientForJobs: import('@worker-ant/ans-client').AnsClient | undefined;
  try {
    const { AnsClient } = await import('@worker-ant/ans-client');
    // zx_20260930 M9: 身份三元组取 `resolveAnsCreds` **一处真源**（DB `wa_settings` → env → 缺省）。
    //   此前本处手抄了一遍（缺省又是三个字面量），`registerToAns` / `ipc-handlers.getAnsClient` 各再抄一遍。
    const { resolveAnsCreds } = await import('./core/ans-signed-request.js');
    const jobsCreds = resolveAnsCreds(db);
    const ac = new AnsClient({ serverUrl: jobsCreds.baseUrl, apiKey: jobsCreds.apiKey, secretKey: jobsCreds.secretKey });
    ansClientForJobs = ac as unknown as import('@worker-ant/ans-client').AnsClient;
    memory = new MemoryManager(db, ansClientForJobs);
    // Phase A (2026-08-26): 加载已批准的记忆衍生技能到 skill-registry + 注册技能审批 IPC
    if (memory) {
      initSkillIpc(db, memory);
      initMemoryIpc(db, memory);
      try { await memory.loadSkillsFromDb(); } catch (e) { console.warn('[工蚁] 已批准技能加载跳过:', (e as Error).message); }
      // zx_20261120_3 M4：已批准的**岗位技能**按岗位注册（未批准不注册、不注入）。
      try {
        const { loadApprovedPositionSkills, ensurePositionSkillDraftsFromLessons } = await import('./core/position-skills.js');
        const n = loadApprovedPositionSkills(db);
        if (n > 0) console.log(`[工蚁] 已加载 ${n} 条岗位技能（按岗位可见/可调用）`);
        // zx_20261204_2 S5-A：存量「已采纳 + 已晋升 skills」经验补成岗位技能**草案**（幂等；永不自动批准）。
        const drafts = ensurePositionSkillDraftsFromLessons(db);
        if (drafts.created > 0) console.log(`[工蚁] 岗位技能草案回填 ${drafts.created} 条（待人工批准）`);
      } catch (e) { console.warn('[工蚁] 岗位技能加载跳过:', (e as Error).message); }
    }
  } catch (e) { console.warn('[工蚁] ANS/Memory初始化跳过:', (e as Error).message); }

  // zx_20261005 M21（K-11 / ③）：ANS 托管——本地且不可达且开关开 ⇒ 代起（**不阻塞启动**）。
  //   ① 用户在设置里把 ANS 配到远端时**绝不代起**（`isLocalUrl` 把关）；
  //   ② 打包版未随包提供 ANS 入口 ⇒ 如实回 `no-entry`，不假装托管；
  //   ③ `WA_ANS_AUTOSTART=0` 全局急停（rr/CI 用，防回归期误拉）。
  // zx_20261009 M3：打包版**随包带了 ANS 依赖闭包**（`Resources/ans-server/`，见 `scripts/stage-ans-runtime.mjs`）
  //   ⇒ 走 `ELECTRON_RUN_AS_NODE=1 process.execPath` 那条路（原生模块即 Electron ABI，与包内自洽）。
  //   cwd 按 ANS 既有约定摆位：`<userData>/ans/apps` ⇒ 其数据/日志/插件安装目录落在 `<userData>/data/` 下各子目录。
  void (async () => {
    try {
      const { resolveAnsCreds } = await import('./core/ans-signed-request.js');
      const { ensureAnsStarted, findRepoRoot } = await import('./core/ans-supervisor.js');
      const packagedEntry = path.join(process.resourcesPath, 'ans-server', 'dist', 'index.js');
      const res = await ensureAnsStarted(resolveAnsCreds(db!), {
        isDev,
        repoRoot: findRepoRoot(__dirname) ?? undefined,
        packaged: app.isPackaged && fs.existsSync(packagedEntry)
          ? {
            entry: packagedEntry,
            cwd: path.join(app.getPath('userData'), 'ans', 'apps'),
            workerDataDir: path.join(app.getPath('userData'), 'worker-ant-data'),
          }
          : undefined,
        autoStart: readBoolSetting(db!, 'ans_auto_start'),
      });
      if (res.started && res.reachable) console.log('[工蚁] ANS 已由本机托管拉起');
      // zx_20261006 M2：把"启动即死"如实说清并给出**出路**——原实现只留一句 20s 后的
      //   `start-timeout`（听着像"慢"，实为"已死"），用户无从知道该做什么。
      // zx_20261009 M5：加"秒退且无遗言"这一形态后，此因属**疑似**（非 ABI 的秒退也可能落入）⇒ 如实标注形态，不把话说死。
      else if (res.reason === 'native-abi-mismatch')
        console.warn('[工蚁] ANS 未能由本机托管：**疑似 ABI 不符**（better-sqlite3 若为 Electron ABI，系统 node 加载不了）。\n'
          + (res.stderrTail?.trim()
            ? `        进程遗言：${res.stderrTail.trim().split('\n')[0]}\n`
            : '        进程秒退且无输出（原生模块加载即被信号终止的典型形态）。\n')
          + '        ⇒ 另开一个终端先跑 `pnpm dev:ans`（会把它重建回 Node.js ABI 并起 ANS），再启动桌面端。');
      else if (res.reason === 'child-exited')
        console.warn(`[工蚁] ANS 托管进程启动即退出：${res.stderrTail?.trim().split('\n')[0] || '(无输出)'}`);
      else if (!res.reachable && res.reason !== 'remote') console.log(`[工蚁] ANS 未就绪（${res.reason}）`);
    } catch (e) { console.warn('[工蚁] ANS 托管跳过:', (e as Error).message); }
  })();

  // zx_20260909 Y1/Y2b(空性·如实): IM 回话统一推送——供任务完成/失败通知与"超长运行一次在场回话"共用(同一会话路由)。
  // zx_20260909_1 M1(A2 空性·假名/毛选·群众路线): 目标解析抽到 core/im/im-notify.ts(通知目标=任务创建人,
  //  不再向任务无关渠道"最近发言路人"广播); im.notify_to_creator=false 回落旧全渠道行为。
  const pushImCompletion = async (taskId: string, _projectId: string, message: string): Promise<void> => {
    if (!db) { log.warn({ taskId: taskId.slice(0, 8) }, '完成/进度 IM 通知跳过：数据库未就绪'); return; }
    try {
      // zx_20261120_1 M3：例行任务完成默认不推 IM（只失败推）；跳过也留一行 `skipped` 意图账，不静默。
      //   失败走 `task-terminal` 的带因 IM，不经过本函数，故不受此开关影响。
      const row = db.prepare("SELECT project_id, json_extract(context_json, '$.source') AS src FROM wa_tasks WHERE id = ?")
        .get(taskId) as { project_id?: string; src?: string } | undefined;
      if (row?.src === 'routine' && !readBoolSettingDefaultOff(db, 'routine.notify_on_success')) {
        recordNotifyIntent(db, { projectId: String(row.project_id ?? _projectId ?? ''), taskId, kind: 'notification', outcome: 'skipped', detail: 'routine_no_success_push' });
        return;
      }
      // zx_20261210_1 S1：完成/进度共用的本函数，完成路统一落 kind=`task_completed`（可归因/可查漏）。
      //   进度提示（超长在场）仍用默认 `notification`，避免把两种事实混成一类。
      const kind = /已完成|完成（自评/.test(message) ? 'task_completed' : 'notification';
      await pushImNotify(db, taskId, message, kind);
    } catch (err) {
      // zx_20261106_1 M1: 不阻断，但不静默——按天日志留一行（正文不入日志）。
      log.error({ taskId: taskId.slice(0, 8), error: (err as Error).message || String(err) }, '完成/进度 IM 通知异常');
    }
  };

  registerAiTaskHandlers({
    db,
    dataDir,
    memory,
    getAnsClient: async () => {
      if (!db) throw new Error('DB not initialized');
      const { AnsClient } = await import('@worker-ant/ans-client');
      // zx_20260930 M9: 身份三元组取 `resolveAnsCreds` **一处真源**（DB `wa_settings` → env → 缺省）。
      //   此前本处手抄了一遍同样的顺序，`registerToAns` 又抄一遍（且 secret 缺省写成 `''`）——
      //   同一件事三处各写，任一处漏读 `ans_secret_key` 就那一路恒 401 且看不出为什么。
      const { resolveAnsCreds } = await import('./core/ans-signed-request.js');
      const { baseUrl: url, apiKey: key, secretKey: secret } = resolveAnsCreds(db);
      const client = new AnsClient({ serverUrl: url, apiKey: key, secretKey: secret });
      return client as unknown as { getOptimalModel: (params: Record<string, unknown>) => Promise<Record<string, unknown>> };
    },
    sendImNotification: (taskId: string, projectId: string, message: string) => pushImCompletion(taskId, projectId, message),
    // zx_20260924 M5: 完成时推主成果文件（只推来源会话；无来源会话不推，由 pushPrimaryDeliverables 内部如实记因）。
    sendImPrimaryDeliverables: (taskId: string) => {
      if (!db) { log.warn({ taskId: taskId.slice(0, 8) }, '主成果推送跳过：数据库未就绪'); return; }
      // zx_20261106_1 M1: **静态**调用；失败不阻断，但按天日志留一行。
      void pushPrimaryDeliverables(db, taskId).catch((err) => {
        log.error({ taskId: taskId.slice(0, 8), error: (err as Error).message || String(err) }, '主成果推送异常');
      });
    },
    sendImAskUser: async ({ channel, toUser, question, taskId, options }: { channel: string; toUser: string; question: string; taskId: string; options?: string[] }) => {
      if (!db) return;
      try {
        // zx_20261210_1 S1「通知可达」：GUI/自动拆解任务没有 ctx.channel/externalUser——
        //   旧实现在这里**直接不发**（I7）。现统一走 `resolveImNotifyTargets`（GUI 任务回落
        //   「最近一条 1:1 私聊」），且无论成功/跳过/失败都落一行意图账，不静默。
        let channelType = String(channel ?? '').trim();
        let to = String(toUser ?? '').trim();
        let chId = '';
        if (channelType && to) {
          const ch = (db.prepare(
            `SELECT c.id FROM wa_im_channels c WHERE c.channel_type = ? AND ${imChannelEnabledSql('c')} AND EXISTS (SELECT 1 FROM wa_im_conversations v WHERE v.channel_id = c.id AND v.external_user_id = ?) LIMIT 1`
          ).get(channelType, to) ?? db.prepare(`SELECT id FROM wa_im_channels WHERE channel_type = ? AND ${imChannelEnabledSql()} LIMIT 1`).get(channelType)) as { id: string } | undefined;
          chId = ch?.id || '';
        }
        if (!chId) {
          const t = resolveImNotifyTargets(db, taskId, true)[0];
          if (t) { channelType = t.channelType; to = t.externalUserId; chId = t.channelId; }
        }
        if (!chId || !to) {
          recordNotifyIntent(db, { taskId, kind: 'ask_user', outcome: 'skipped', detail: 'no_target' });
          log.warn({ taskId: taskId.slice(0, 8), kind: 'ask_user', outcome: 'skipped' }, 'IM 问询无目标可投');
          return;
        }
        // zx_20260911_2 M1(维特根斯坦·语言游戏 / 王阳明·知行合一): 登记审批队列——此前只发消息不登记，
        // 运行中队列恒空 ⇒ 用户回「是」/选项时无审批可命中(病根①)。登记在前、发送在后，避免快回复先到。
        const pid = (db.prepare('SELECT project_id FROM wa_tasks WHERE id = ?').get(taskId) as { project_id: string } | undefined)?.project_id || '';
        registerPendingApproval(channelType, to, {
          taskId, projectId: pid, question,
          options: options && options.length ? formatOptions(options) : undefined,
          createdAt: Date.now(),
        });
        const r = await sendImText(chId, to, taskId, question);
        if (!r.ok) {
          enqueueImOutbox(db, { channelId: chId, externalUserId: to, taskId, kind: 'ask_user', message: question }, r.error);
          recordNotifyIntent(db, { taskId, kind: 'ask_user', outcome: 'error', detail: `targets=0/1; ${r.error || '未送达'}` });
        } else {
          recordNotifyIntent(db, { taskId, kind: 'ask_user', outcome: 'sent', detail: 'targets=1' });
        }
      } catch (err) {
        const why = (err as Error).message || String(err);
        recordNotifyIntent(db, { taskId, kind: 'ask_user', outcome: 'error', detail: why });
        log.error({ taskId: taskId.slice(0, 8), kind: 'ask_user', error: why }, 'IM 问询发送异常');
      }
    },
  }, scheduler);
  scheduler.start();

  // zx_20260909_1 M3(C1 一次性回填): 存量已验收任务的真实 doc 回填 per-doc 验收位(wa_settings 迁移标记守护, 仅首启一次)
  try {
    const { backfillDocAcceptanceVerified } = await import('./core/deliverable-lifecycle.js');
    backfillDocAcceptanceVerified(db);
  } catch { /* 回填失败不阻断启动 */ }

  // zx_20260911_4 D5④(实践论·如实归位): 存量"已 completed 但带陈旧标记而永停 draft"的 doc 一次性归位
  // (migration.doc_promote_stale_marker 守护, 仅首启一次; 复用既有判据, 不写第二套 SQL)
  try {
    const { backfillStaleMarkerDocPromotion } = await import('./core/deliverable-lifecycle.js');
    backfillStaleMarkerDocPromotion(db);
  } catch { /* 回填失败不阻断启动 */ }

  // zx_20260920_1 M3(面三·判据 C8): 存量"父任务已 completed 而自身仍 draft"的 doc 一次性归位
  // (migration.doc_promote_human_completed 守护, 仅首启一次; 复用同一判据 promoteTaskFileDeliverables)
  try {
    const { backfillHumanCompletedDocPromotion } = await import('./core/deliverable-lifecycle.js');
    backfillHumanCompletedDocPromotion(db);
    // zx_20261217_1 B4（修 M-34，用户裁定「只标记」）：历史 /tmp 探针/根外临时交付物只标 retired（不删行不删文件）。
    try {
      const { retireOutOfRootTempDeliverables } = await import('./core/task-artifacts.js');
      const rr = retireOutOfRootTempDeliverables(db);
      if (rr.retired > 0) console.log(`[task-artifacts] 已标记历史根外/探针交付物 retired ${rr.retired} 件`);
    } catch { /* 清理失败不阻断启动 */ }
  } catch { /* 回填失败不阻断启动 */ }

  // zx_20261028_2 M1（为学日益，为道日损）: 存量终态任务里的**内联**世界快照一次性回收
  //   （新快照已走侧表；旧的内联块只写不读——收口路不经过审计，after 恒缺）。
  //   migration.ws_inline_pruned 守护，仅首启跑一次；只摘快照两键，finalize_checks 等原样保留；失败不阻断启动。
  try {
    const done = db.prepare("SELECT 1 FROM wa_settings WHERE key = 'migration.ws_inline_pruned'").get();
    if (!done) {
      const { pruneTerminalInlineSnapshots } = await import('./core/world-snapshot.js');
      const r = pruneTerminalInlineSnapshots(db);
      db.prepare("INSERT OR IGNORE INTO wa_settings (key, value) VALUES ('migration.ws_inline_pruned', 'done')").run();
      console.log(`[维护] 终态任务内联世界快照已回收：${r.tasks} 个任务，${Math.round(r.bytes / 1024)} KB`);
    }
  } catch { /* 回收失败不阻断启动，下次启动重试 */ }

  // zx_20260910_3 M3(G3 名实相符): 布尔 setting 库值规范化——'0'→'false' / '1'→'true' 同义改写，
  // 使"关"在库里只有一种写法(与 boolSetting 口径一致)。迁移标记守护，仅首启一次；失败不阻断启动。
  try {
    normalizeBooleanSettingValues(db as unknown as Parameters<typeof normalizeBooleanSettingValues>[0]);
  } catch { /* 规范化失败不阻断启动 */ }

  // zx_20260907 M5 修(2026-09-08): 注入 GUI「执行」即时派发回调——task:updateStatus('running') 经此入内存队列
  // 立即执行(此前裸插 DB 作业只能等重启恢复,且 executeTask CAS 不认 running → 任务假"运行中"不执行)
  try {
    const { setTaskRunEnqueuer, setResumeEnqueuer, setTaskRunReleaser } = await import('./ipc/project.ipc.js');
    // zx_20261023_3 批四：来源透传（缺省由调度器记 `unspecified` 并告警，不在此处编一个默认值冒充有据）。
    setTaskRunEnqueuer((taskId, projectId, source) => scheduler.enqueue('ai-task', { taskId, projectId, ...(source ? { source } : {}) }));
    // zx_20260908 实机复核修: resume/respond/inject 恢复作业同样入内存队列即时执行(此前裸插 DB 无人消费)
    // zx_20260915 P0-5(c): 载荷（含 `initiator:'user'`）由 project.ipc 构造，此处只负责"投递"——
    //   非用户路（调度器/D1/cron/重试六条）不传 `initiator`，由处理器取缺省 `'system'`，守卫据此区分两种恢复。
    setResumeEnqueuer((payload) => scheduler.enqueue('resume-ai-task', payload));
    // zx_20261110_2 B3「恒」: 幽灵执行态的「释放」出口——内存在途表在调度器里，只能由它来清。
    //   GUI 的「执行」/「恢复」判出 ghost 后经此把残留作业与在途键一并作废，否则 `hasPendingExecutionJob`
    //   会继续挡住新作业，用户点了还是没有反应（正是事故 339ef167 的第二次假动作）。
    setTaskRunReleaser((taskId, reason) => scheduler.releaseTaskRun(taskId, reason));
  } catch {}

  // zx_20260915 P0-5(a): 答复记账的事件出口注入（pause-settlement 保持零 electron 依赖，由装配处接线）
  try {
    const { setAnswerEmitter, setStatusEmitter } = await import('./core/pause-settlement.js');
    setAnswerEmitter((type, data) => eventBus.emit(type, data));
    setStatusEmitter((type, data) => eventBus.emit(type, data));
  } catch {}

  // zx_20260914 M0.5-1: 作业入队的**一处真源**——抽 core/job-enqueuer.ts，全仓调用点一律改调它。
  // 此前 17 处绕过 enqueue 直接裸插 wa_jobs：内存队列只由 enqueue/启动恢复填充，故裸插作业在运行期
  // 一律不被消费（"IM 回了『已启动』、作业却躺着不动"、"自恢复一轮其实跑不起来"），只能等下次重启。
  // 该缺陷已被修过三次(zx_20260907 M5 / zx_20260908 实机复核 / zx_20260909 Z1)，每次只修一处、余者仍在。
  setJobEnqueuer((type, payload) => scheduler.enqueue(type, payload));

  // L2: 注册后台作业（embed-memory + background-review + consolidate-memories）
  if (memory && ansClientForJobs) {
    registerAllJobs({
      db, ansClient: ansClientForJobs, scheduler, memory, dataDir,
      senseCleanup: () => sensePort.cleanup(),
      // zx_20261201_3 C5：端动作超时 ⇒ 用同一个任务端口建一条**桌面任务**（不建“端上的子任务”）。
      endActionFallback: async (a) => {
        const prompt = String(a.payload?.prompt ?? '').trim();
        if (!prompt || !asyncTasksRef) return null;
        const r = asyncTasksRef.submit('desktop', ['task_request'], {
          prompt,
          ...(typeof a.payload?.threadId === 'string' ? { thread_id: a.payload.threadId } : {}),
        });
        const taskId = (r.body as { task_id?: string } | undefined)?.task_id;
        return r.status < 400 && taskId ? taskId : null;
      },
    });
    console.log('[工蚁] 后台作业已注册 (embed-memory + background-review + consolidate)');
  }

  // zx_20261004 M2/M3(管子·势 / 老子·如实): 节点心跳——周期性把本机环境/忙闲如实上报 ANS。
  //   发送函数取 `makeAnsHeartbeatSend(db)`（签名请求唯一出路）；身份三元组**每跳重解析**，
  //   故上面自助注册写回的 key 自然被下一跳采纳（无需重启）。失败不静默：`ansFailureNote` 形状留痕。
  //
  // zx_20261004 M12（孙子·以逸待劳）: 中转队列消费者**与心跳同拍**——本机无监听端口，"被推"不可能，
  //   只能每跳顺手去 **拉**（`node-request-worker` 头注释）。`io`/`runner` 皆注入：真机 = `makeAnsRequestIo`
  //   （`ansSignedRequest` 唯一出路）+ `makeRelayRunner`（落本机内建任务）；回归喂假 ⇒ 不出网跑真逻辑。
  if (!teamGate?.unlocked) {
    // zx_20261005 M22（Team 档软闸）：锁定即**不心跳、不消费中转**（＝「停用」，见方案批六 M22）。
    console.log('[工蚁] 多机协同未启用——节点心跳/中转未启动');
  } else if (!nodeEnrolled) {
    // zx_20261010 M7：档位已解锁（试用/Team）但本机**未注册**（注册令牌无任何入口 ⇒ 干净 clone 恒如此）
    //   ⇒ 心跳必 404、中转必 403（每拍刷屏）。此处如实说清、**不起**这两条循环（不"参与一个自己没加入的网络"）。
    // zx_20261012：带上**首因**——`placeholder-credential` 即"本机 ANS 凭据仍是内置占位（非注册所得）"，
    //   正是"只闻 ANS 侧 403 告警、不见桌面侧原因"的那一类；此处给出一句可行动的诊断。
    console.log(`[工蚁] 多机协同已解锁，但本机尚未在 ANS 注册（原因：${nodeEnrollReason ?? '未知'}）——节点心跳/中转未启动`);
  } else {
    // zx_20261010_1 M3（维特根斯坦·意义即使用）: 起心跳/中转的那段收进下面具名 `startNodeRuntime()`，
    //   装配期注册为可注入 starter ⇒ `nodes:enroll` 注册成功后可**再调**它（免重启即时生效）。
    void startNodeRuntime();
  }

  // zx_20261010_1 M3: 注册 starter——`nodes:enroll` 注册成功后调 `startNodeRuntime()` 即起心跳/中转。
  //   幂等由 `startNodeRuntime` 自负（已在跑 ⇒ 直接 `true`，不起第二条循环）。函数声明提升，故此处先注册后定义无碍。
  setNodeRuntimeStarter(startNodeRuntime);

  /**
   * 起节点心跳 + 中转消费（zx_20261010_1 M3 从启动块内联段抽出，供启动期与注册成功期共用）。
   *   - **幂等**：已在跑（`_nodeHeartbeat`/`_nodeRequestWorker` 任一非空）⇒ 直接 `true`（不起第二条循环）。
   *   - **如实**：起不来 ⇒ `false`（不假装起了——"不知道"≠"起来了"）。
   * 具名函数声明**置于本闸块之后**：rr 受控回归对 `main/index.ts` 的文本序断言因此不受影响
   *   （档位闸 → 已注册闸 → 起心跳的先后次序仍成立）。
   */
  async function startNodeRuntime(): Promise<boolean> {
    if (!db) return false; // 无库 ⇒ 如实 false（兼收窄 `db`——`let` 的控制流收窄不进嵌套函数体）
    if (_nodeHeartbeat || _nodeRequestWorker) return true;
    try {
      const { startNodeHeartbeat, makeAnsHeartbeatSend } = await import('./core/node-heartbeat.js');
      const { ensureNodeIdentity } = await import('./core/node-identity.js');
      const { startNodeRequestWorker, nodeRequestEventToLog } = await import('./core/node-request-worker.js');
      const { makeAnsRequestIo } = await import('./core/node-request-io.js');
      const { makeRelayRunner } = await import('./core/node-request-runner.js');
      // zx_20261011_1 M4（双向澄清）: 同一份真 IO（拉待办/回传 + 提问/读答）**一份两用**——
      //   既喂 worker，又绑成 asker 供 `ask_user` 向上游提问（有界等待）。绑一次即够（io 无状态）。
      const requestIo = makeAnsRequestIo(db);
      // zx_20261011_4 M2: 跨机编排的右半场——读回"已外派他机"的本地子任务并收口（远端 done/error ⇒
      //   本地真变、父任务真恢复）。跑在**心跳同拍**（`onTick`）。`driverDb` 在闭包外先取：`db` 是模块级
      //   `let`，其非 null 收窄不进箭头函数体（承 `node-clarify` 那处的同一约束）。
      const { makeAnsDispatchIo } = await import('./core/node-dispatch-io.js');
      const { driveRemoteSubtasks } = await import('./core/node-remote-driver.js');
      // zx_20261106_3 B6：父任务失败后，仍在跑的本机子任务归档、远端子任务叫停（未确认不谎称已停）。
      const { driveFailureCascades } = await import('./core/task-failure-cascade.js');
      // zx_20261101_2 M4：确认失败后的有界改派要读台账选人（本机真实装配点；rr 不注入即不改派）。
      const { fetchNodes } = await import('./core/node-list.js');
      // zx_20261011_4 M3: 跨机编排的**左半场**——本机并发占满时把溢出子任务**真派出去**（同拍）。
      const { driveOrchestration } = await import('./core/orchestrator.js');
      const dispatchIo = makeAnsDispatchIo(db);
      const driverDb = db;
      const { setRequestAsker, askRequester, resolveClarifyWaitMs } = await import('./core/node-clarify.js');
      // zx_20261011_2 M3: 等作答上限改由设置 `node.clarify_wait_sec` 解析（缺省 180s）——读口**一处真源**。
      //   ⚠ 在闭包**外**先求值：`db` 是模块级 `let`，其非 null 收窄不进箭头函数体（tsc 红）。
      const clarifyWaitMs = resolveClarifyWaitMs(db);
      // zx_20261218_14 S4：接收端管理员确认门（缺省 off 行为逐字不变）；gate 读库与合并都在闭包外先取值。
      const gateDb = db;
      const gateNodeId = ensureNodeIdentity(db).id;
      const { readRelayConfirmMode, gateBeforeRun, gateAfterRun, askLocallyThenUpstream } = await import('./core/node-relay-approval.js');
      const { createRelayAuthPusher } = await import('./core/im/relay-auth-push.js');
      const relayAuthPusher = createRelayAuthPusher({ push: (message, kind) => pushImOwnerNotice(gateDb, message, kind) });
      setRequestAsker((id, question) =>
        askLocallyThenUpstream({
          db: gateDb,
          requestId: id,
          question: question.question,
          timeoutMs: clarifyWaitMs,
          nodeId: gateNodeId,
          onPending: () => {
            void eventBus.emit('node.request_pending_admin', {
              requestId: id, category: '', requesterKeyPrefix: '', stage: 'clarify', question: question.question,
            });
            relayAuthPusher.onPending({ requestId: id, stage: 'clarify', question: question.question });
          },
          askUpstream: () => askRequester(id, question, { io: requestIo, timeoutMs: clarifyWaitMs }),
        }),
      );
      // 到场/收口（M13）：入**不可变事件日志**（两件合看即这次调用的一生），面板据此刻画调用记录。
      _nodeRequestWorker = startNodeRequestWorker({
        nodeId: gateNodeId,
        io: requestIo,
        runner: makeRelayRunner({ db, dataDir }),
        gate: {
          beforeRun: (req) => gateBeforeRun(gateDb, req, readRelayConfirmMode(gateDb), { nodeId: gateNodeId }),
          afterRun: (req, outcome) => gateAfterRun(gateDb, req, outcome, readRelayConfirmMode(gateDb), { nodeId: gateNodeId }),
        },
        onEvent: (e) => {
          // ⚠ **不再手抄白名单**（M10 修）：整对象透传（唯剔 `type` 作落库键）——见 `nodeRequestEventToLog`。
          //   白名单会漏新增字段（M9 的 `requestPayload` 就漏了⇒B 端台账缺"派来的是什么"）。
          const { type, data } = nodeRequestEventToLog(e);
          void eventBus.emit(type, data);
          if (e.type === 'node.request_pending_admin') {
            const requesterPrefix = e.requesterKeyPrefix;
            relayAuthPusher.onPending({
              requestId: e.requestId, stage: e.stage ?? 'accept', title: e.title, summary: e.summary,
              question: e.question, category: e.category, requesterKeyPrefix: requesterPrefix,
            });
          }
        },
      });
      let latestHeartbeatEnv: Record<string, unknown> | null = null;
      _nodeHeartbeat = startNodeHeartbeat(db, {
        send: makeAnsHeartbeatSend(db),
        dataDir,
        // M4：每跳结束发**瞬态** `node.heartbeat`（仅内存，不落事件表——高频噪声）——协同面板据此
        //   在本机负载/成败变化的当口即时刷新，不必等下一拍 ANS 台账（`node.presence_changed` 只管档位）。
        onTick: (info) => {
          latestHeartbeatEnv = info.env as unknown as Record<string, unknown>;
          // zx_20261022_3 M1: 面板的"槽位"须与执行闸**同一把尺**——随拍捎上 `slotFillRatio/runningTasks/
          //   machineLimit`（快照里已算好，此处不重算；`dispatchFillRatio` 仍是"派单作业填充"，两件事）。
          void eventBus.emitTransient('node.heartbeat', { nodeId: info.nodeId, ok: info.ok, dispatchFillRatio: info.env.dispatch_fill_ratio, cpuUsagePercent: info.env.cpu_usage_percent, jobsRunning: info.env.jobs_running, slotFillRatio: info.env.slot_fill_ratio, runningTasks: info.env.running_tasks, machineLimit: info.env.machine_limit, lastError: info.state.lastError });
          // M12: 与心跳同拍拉一轮（worker 自带 `busy` 闸——慢执行时下一跳直接返回，不重入；**不 await**，
          //   免得一件长活把心跳本身的节拍也拖住）。
          void _nodeRequestWorker?.poll();
          // zx_20261011_4 M2: 同拍读回"已外派他机"的子任务并收口（同一纪律：**不 await**，一件慢读不拖心跳）。
          void driveRemoteSubtasks(driverDb, {
            io: dispatchIo,
            listLedger: () => fetchNodes(driverDb, ensureNodeIdentity(driverDb).id),
            // zx_20261204_2 S2：随单成果物落 `<dataDir>/remote-artifacts/<taskId>/`。
            dataDir,
          });
          // zx_20261106_3 B6（知止）：父任务已失败 ⇒ 收口仍在跑的子任务（本机归档 / 远端叫停）。
          //   排在读回之后、外派之前：先按远端真实回传收口，再把没人认领的活停下来，最后才考虑新派发。
          void driveFailureCascades(driverDb, { io: dispatchIo });
          // zx_20261011_4 M3: 同拍把"本机跑不过来"的溢出子任务派给对端（知止：本机有空位/未开开关 ⇒ 不派）。
          //   `readyTasks` 真源＝调度器的 `getReadyTasks`（就绪判据/排序与本地拉起**同一份**，不自写第二套）；
          //   `_scheduler` 是模块级 `let`，用 `?.` 取（未构造 ⇒ 空表 ⇒ 本拍不外派，不报错）。
          void driveOrchestration(driverDb, {
            io: dispatchIo,
            // zx_20261108_1 B1：本机资源画像取盘按**真实数据目录**算（与心跳同一块盘）。
            dataDir,
            localEnvOf: () => latestHeartbeatEnv,
            readyTasks: (projectId) => _scheduler?.getReadyTasks(projectId) ?? [],
          });
        },
      });
      console.log('[工蚁] 节点心跳已启动');
      return true;
    } catch (e) {
      console.warn('[工蚁] 节点心跳启动跳过:', (e as Error).message);
      return false;
    }
  }

  // Phase 3.1: 前瞻记忆时间型空闲周期扫描（每 60s，due_at 到期弹原生通知）
  if (memory) {
    const memoryRef = memory;
    trackShutdownTimer(setInterval(() => {
      try {
        const due = memoryRef.scanDueProspective(Date.now());
        for (const m of due) {
          // S6：不再各写一处 `webContents.send`——前瞻到期属「要你管」类，走统一转发器。
          appEventForwarder.forward('prospective.due', { type: 'prospective.due', projectId: m.projectId, content: m.content });
          if (Notification.isSupported()) {
            const n = new Notification({ title: '工蚁·前瞻记忆到期', body: m.content.slice(0, 100) });
            n.show();
          }
        }
      } catch (e) { /* 扫描失败不影响主流程 */ }
    }, 60_000));
  }

  // D1 (2026-09-04_2): 长任务心跳扫描——对 running 的 ai-task/resume 每 ~20s 发一次 task.heartbeat 瞬态
  // （离开任务详情也"知天下"：仍在推进·tokens·已运行时长；不入 wa_event_log，防日志洪泛）
  // zx_20260908 D1/D4: 同一扫描聚合「执行在场快照」广播 presence.update（running 数/最长/最近心跳/无推进 staleSec），
  // 供 AppLayout 全局在场条与 D4 僵尸"运行中"无推进反色（如实不假名：状态以 wa_tasks.updated_at 为心跳锚，reaper >10min 兜底失败）。
  let presenceHadTasks = false; // 场条清场：上次有在场任务、本次空 → 发空列表让 UI 收起（防残留已结束任务）
  // zx_20260909 Y2b(少则得·如实): 超长运行一次在场回话去重账——key=`${taskId}::${started_at}`, 每 run 至多一次; 有界防胀
  const longRunNotified = new Map<string, number>();
  trackShutdownTimer(setInterval(() => {
    if (!db) return;
    // S2（zx_20261208_4 §5）：搭这一跳既有 20s 扫描对账一次导航徽标——
    //   漏事件（设备待授权、终端待接入等不经过 renderer 转发的事件）最多 20s 后自愈，
    //   **不新开定时器**（守住「不新增轮询」这条非目标）；值没变则不推（见 nav-badges 的「跃迁才说」）。
    scheduleNavBadgesRefresh(db);
    try {
      const running = db.prepare("SELECT payload, started_at FROM wa_jobs WHERE status = 'running' AND type IN ('ai-task','resume-ai-task')").all() as Array<{ payload: string; started_at: string | null }>;
      const now = Date.now();
      const presenceTasks: Array<{ taskId: string; projectId?: string; title: string; tokens: number; elapsedSec: number; staleSec: number; updatedAt: string | null }> = [];
      const presenceRunKeys: string[] = []; // 与 presenceTasks 对齐: 每项 job started_at, 供超长回话"每 run 一次"判重
      for (const j of running) {
        const payload = (() => { try { return JSON.parse(j.payload) as { taskId?: string; projectId?: string }; } catch { return {} as { taskId?: string; projectId?: string }; } })();
        const tid = payload.taskId;
        if (!tid) continue;
        const st = j.started_at ? new Date(j.started_at.replace(' ', 'T') + 'Z').getTime() : 0;
        if (!st || now - st < 20_000) continue;
        const elapsedSec = Math.floor((now - st) / 1000);
        const tok = db.prepare('SELECT COALESCE(SUM(token_count), 0) AS t FROM wa_task_conversations WHERE task_id = ?').get(tid) as { t: number };
        const tRow = db.prepare('SELECT title, updated_at FROM wa_tasks WHERE id = ?').get(tid) as { title: string; updated_at: string | null } | undefined;
        const title = tRow?.title || '';
        eventBus.emitTransient('task.heartbeat', { taskId: tid, task_id: tid, projectId: payload.projectId, title, tokens: tok.t, heartbeatElapsedSec: elapsedSec }).catch(() => {});
        const upMs = tRow?.updated_at ? new Date(tRow.updated_at.replace(' ', 'T') + 'Z').getTime() : 0;
        presenceTasks.push({ taskId: tid, projectId: payload.projectId, title, tokens: tok.t, elapsedSec, staleSec: upMs ? Math.max(0, Math.floor((now - upMs) / 1000)) : 0, updatedAt: tRow?.updated_at ?? null });
        presenceRunKeys.push(j.started_at || '');
      }
      // D1/D2 (2026-09-08_1 空性·如实呈现实时 / 事上磨练): 最小化/离页在场可见(窗口标题+托盘 tooltip 带运行数)
      // + 托盘运行任务菜单(直达/暂停, ⚠无推进红标)——收口上轮 D1 缺口, 不展开窗口亦可处置僵尸。
      try {
        const cfgMin = db.prepare("SELECT value FROM wa_settings WHERE key = 'ui.presence_minimize'").get() as { value?: string } | undefined;
        const cfgTray = db.prepare("SELECT value FROM wa_settings WHERE key = 'ui.tray_presence_menu'").get() as { value?: string } | undefined;
        const minimizeOn = boolSetting(cfgMin?.value);
        const trayMenuOn = boolSetting(cfgTray?.value);
        if (presenceTasks.length > 0) {
          if (minimizeOn && mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(`工蚁 · 执行中 ${presenceTasks.length}`);
          updateTrayPresence(minimizeOn ? presenceTasks.length : 0);
          if (trayMenuOn) {
            setTrayRunningMenu(presenceTasks.map((t) => ({ taskId: t.taskId, title: t.title || t.taskId.slice(0, 8), elapsedSec: t.elapsedSec, stale: t.staleSec > 120 })), {
              onNavigate: (taskId) => { if (mainWindow && !mainWindow.isDestroyed()) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); mainWindow.webContents.send('notif:focus-task', { type: 'presence.navigate', taskId }); } },
              // zx_20260917 M1: 广播由 `interruptTask` 内的 `pauseTask` 发出（因由 `user_interrupt`）——
              //   此处原先"调用方自取 project_id 再补发 emit"（同 zx_20260910_1 M3 那类分家），现不再补。
              onPause: (taskId) => { try { if (!db) return; void (async () => { const { interruptTask } = await import('./core/agent-executor.js'); interruptTask(db, taskId); })(); } catch { /* 托盘暂停失败忽略 */ } },
            });
          }
        } else {
          if (mainWindow && !mainWindow.isDestroyed() && mainWindow.getTitle() !== '工蚁') mainWindow.setTitle('工蚁');
          updateTrayPresence(0);
          if (trayMenuOn) setTrayRunningMenu([]);
        }
      } catch { /* 标题/托盘在场更新失败不影响主流程 */ }
      // zx_20260909 Y2b(少则得·克制 / 空性·如实): 超长运行一次在场回话——仍在 wa_jobs running 的 ai-task/resume 运行 ≥
      // 阈值分钟且本 run 未回过 → 回一条"仍在执行"进度(每 run 至多一次); im.long_running_progress_min=0 关闭。
      try {
        const lpCfg = db.prepare("SELECT value FROM wa_settings WHERE key = 'im.long_running_progress_min'").get() as { value?: string } | undefined;
        const lpMin = Math.max(0, Number(lpCfg?.value ?? '15') || 0);
        if (lpMin > 0 && presenceTasks.length > 0) {
          for (let i = 0; i < presenceTasks.length; i++) {
            const p = presenceTasks[i];
            const key = `${p.taskId}::${presenceRunKeys[i] || ''}`;
            if (p.elapsedSec >= lpMin * 60 && !longRunNotified.has(key)) {
              longRunNotified.set(key, now);
              const mins = Math.floor(p.elapsedSec / 60);
              const ttl = p.title || p.taskId.slice(0, 8);
              void pushImCompletion(p.taskId, p.projectId || '', `⏳ 任务「${ttl}」仍在执行（已 ${mins} 分钟），完成或需你回复时会再通知。`);
            }
          }
          if (longRunNotified.size > 400) { const it = longRunNotified.keys(); while (longRunNotified.size > 200) longRunNotified.delete(it.next().value as string); }
        }
      } catch { /* 超长进度回话失败不影响主流程 */ }
      if (presenceTasks.length > 0) {
        eventBus.emitTransient('presence.update', { tasks: presenceTasks }).catch(() => {});
        presenceHadTasks = true;
      } else if (presenceHadTasks) {
        eventBus.emitTransient('presence.update', { tasks: [] }).catch(() => {});
        presenceHadTasks = false;
      }
    } catch { /* 扫描失败不影响主流程 */ }
  }, 20_000));

  // zx_20261215_2 S2（主线一·定时任务）：到点促发扫描器——每 20s 扫 `wa_schedules` 里
  //   `enabled=1 AND next_run_at <= now` 的计划，以 `source='cron'` 落一条 `wa_tasks` pending 行并推进
  //   `next_run_at/last_run_at`（同计划至多促发一次；失败退重试窗口）。执行链路全复用 `task-scheduler`。
  //   首次扫描延后 5s（避开启动争用）；过期积压只补一次、不雪崩回放（见 schedule-trigger 头注释）。
  if (db) {
    const scheduleTrigger = createScheduleTrigger({
      db: db as unknown as ScheduleDb,
      ensureProject: () => ensureRelayProject(db!),
      // zx_20261215_4 S2（M-06）：三类定时计划统一动作依赖（注入到 core；核心零 electron）
      enqueueJob: (type, payload) => {
        try { enqueueJob(db!, type, payload); } catch (e) { log.warn({ type, err: (e as Error).message }, '定时任务入队失败'); }
      },
      resolveProjectPosition: (projectId) => {
        const derived = resolveDispatchPosition(db!, {
          projectId,
          allowProjectDefault: readBoolSetting(db!, 'position.default_from_project'),
        });
        return { positionId: derived.positionId, context: positionContextFields(derived) };
      },
      runProjectCommand: async ({ projectId, command }) => {
        // 原 runCronHandler 的 cron_run_command 分支：异步 exec（不阻塞主进程）+ 写 cron 心跳契约。
        const proj = db!.prepare("SELECT status, working_dir, cron_schedule FROM wa_projects WHERE id = ?").get(projectId) as
          | { status?: string; working_dir?: string; cron_schedule?: string }
          | undefined;
        if (!proj || proj.status !== 'active') return { ok: false, error: 'project_inactive' };
        try {
          writeCronHeartbeat(projectId, proj.cron_schedule || '', true);
          const { exec } = await import('node:child_process');
          await new Promise<void>((resolve, reject) => {
            exec(command, {
              cwd: proj.working_dir || undefined,
              timeout: 30 * 60 * 1000,
              maxBuffer: 10 * 1024 * 1024,
              encoding: 'utf-8',
            }, (err) => { if (err) reject(err); else resolve(); });
          });
          writeCronHeartbeat(projectId, proj.cron_schedule || '', true);
          return { ok: true };
        } catch (e) {
          const msg = (e as Error).message || String(e);
          console.error(`[Cron] cron_run_command 执行失败:`, msg.slice(0, 500));
          writeCronHeartbeat(projectId, proj.cron_schedule || '', false);
          return { ok: false, error: msg };
        }
      },
      emitTaskStatusChanged: (payload) => {
        void eventBus.emit('task.status_changed', payload).catch(() => {});
      },
      onEvent: (e) => {
        if (e.type === 'failed') log.error({ scheduleId: e.scheduleId, detail: e.detail }, '定时计划促发失败');
        else if (e.type === 'fired') log.info({ scheduleId: e.scheduleId, detail: e.detail }, '定时计划到点促发');
        else if (e.type === 'skipped') log.info({ scheduleId: e.scheduleId, detail: e.detail }, '定时计划跳过');
      },
    });
    // zx_20261220_4 S2：启动对账——上一个进程遗留的 command_dispatched 运行行收口为
    // failed/interrupted_on_restart（在首轮扫描之前执行；本进程此时尚未派发任何命令）。
    try {
      const reconciled = reconcileInterruptedCommandRuns(db as unknown as ScheduleDb);
      if (reconciled > 0) log.info({ reconciled }, '定时运行账启动对账：中断的命令运行已收口');
    } catch (e) {
      log.warn({ error: (e as Error).message }, '定时运行账启动对账跳过');
    }
    const runScheduleScan = () => {
      try {
        const r = scheduleTrigger.scanOnce();
        if (r.fired > 0 || r.failed > 0) {
          log.info({ fired: r.fired, failed: r.failed, skipped: r.skipped, taskIds: r.taskIds }, '定时计划扫描完成');
        }
      } catch (e) {
        log.error({ error: (e as Error).message }, '定时计划扫描失败');
      }
    };
    trackShutdownTimer(setTimeout(runScheduleScan, 5_000));
    trackShutdownTimer(setInterval(runScheduleScan, SCHEDULE_SCAN_INTERVAL_MS));
  }

  // zx_20260904_7 优化① (2026-09-04): 张力自动调节周期扫描——对 active 项目的 autoAdjust 张力按规则移滑块（每 5 分钟）
  trackShutdownTimer(setInterval(() => {
    if (!db) return;
    try {
      const active = db.prepare("SELECT id FROM wa_projects WHERE status='active'").all() as Array<{ id: string }>;
      if (active.length === 0) return;
      void (async () => {
        const { evaluateAutoTensions } = await import('./core/tension-engine.js');
        for (const p of active) {
          try {
            const changes = evaluateAutoTensions(db, p.id);
            if (changes.length > 0) {
              console.log('[张力自动调节]', p.id.slice(0, 8), JSON.stringify(changes));
              // zx_20260905 批6 (2026-09-05): 张力自调结果实时回推 UI——此前仅 console.log，项目页策略/瓶颈为"死区"
              // S6：走统一转发器（归 task.updated 类），不再自开一条 `webContents.send`。
              appEventForwarder.forward('tension.auto_adjusted', { type: 'tension.auto_adjusted', projectId: p.id, changes });
            }
          } catch { /* 单项目自动调节失败跳过 */ }
        }
      })();
    } catch { /* 张力自动调节失败不影响主流程 */ }
  }, 5 * 60 * 1000));

  // zx_20260912 M3(管子·度量衡 / 海德格尔·在场): 出站**最终未送达**(dead)——账不只躺在 IM 页里，
  //  不在 IM 页也要看得见(托盘 tooltip + 菜单项「出站未送达 N 条 →」，点击走既有 notif:focus-task 通道)。
  const onOpenOutbox = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show(); mainWindow.focus();
    mainWindow.webContents.send('notif:focus-task', { type: 'im.outbox' });
  };
  // 与补发扫描**同源同尺**(同一 outboxStats)：菜单/tooltip 的数字不是另算的一份。
  const reconcileOutboxDead = () => {
    if (!db) return;
    try {
      const stats = outboxStats(db);
      updateTrayOutboxDead(stats.dead, onOpenOutbox);
      // zx_20261220_5 S1：待送达（pending + blocked_quota）同源上屏——等待配额恢复也要看得见。
      updateTrayOutboxWaiting(stats.pending + stats.blocked_quota, onOpenOutbox);
    } catch (err) {
      log.error({ error: (err as Error).message || String(err) }, '出站未送达对账失败');
    }
  };

  // zx_20261220_5 S1：启动时把上次进程遗留的 blocked_quota 行复活一次（本地配额 Map 已随重启清零）。
  //   仍受阻会在首轮补发落回 blocked_quota（不烧 attempts）；不循环探活。
  if (db) {
    try {
      const revived = reviveQuotaBlockedOutboxAll(db);
      if (revived > 0) log.info({ revived }, 'IM 配额受阻出站行启动复活');
    } catch (err) {
      log.warn({ error: (err as Error).message || String(err) }, 'IM 配额受阻行启动复活失败');
    }
  }

  // zx_20260909_1 M2(A3 空性·无常 / 道德经·知止): IM 出站失败补发——每 20s 扫 wa_im_outbox 到期 pending 短窗退避重发
  // (im.outbox_retry_min 分钟窗口, 0=关; 次数有界默认 3、退避 1/2/4 min; 成功 sent/超窗超次 dead)。不碰 F3 文件目录契约。
  // zx_20260912 M3: 同一次 tick 顺带对账 dead 数；`min<=0` 关的是**补发**，不是**看得见**——仍对账。
  trackShutdownTimer(setInterval(() => {
    if (!db) return;
    try {
      const cfg = db.prepare("SELECT value FROM wa_settings WHERE key = 'im.outbox_retry_min'").get() as { value?: string } | undefined;
      const min = Math.max(0, Number(cfg?.value ?? '10') || 0);
      if (min > 0) {
        // zx_20261106_1 M1: 静态引用（此前动态 import + 裸 catch，重建后补发整段静默）。
        retryImOutbox(db, min).catch((err) => {
          log.error({ error: (err as Error).message || String(err) }, 'IM 出站补发失败');
        });
      }
      reconcileOutboxDead();
    } catch { /* outbox 补发扫描失败不影响主流程 */ }
  }, 20_000));

  // 启动恢复：重建待审批队列（扫描 paused/failed + [等待用户输入]，1h内）
  try {
    rebuildPendingApprovalsOnStartup(db);
  } catch (e) { console.warn('[工蚁] 审批队列恢复跳过:', (e as Error).message); }

  // 架构不变量8项自检 + 简化审计 + 自愈监控（5s后，避免与启动竞争）
  trackShutdownTimer(setTimeout(() => {
    try { startupSelfCheck(db!); } catch (e) { console.warn('[工蚁] 架构自检失败:', (e as Error).message); }
    import('./core/simplification-audit.js').then(({ runSimplificationAudit }) => { try { runSimplificationAudit(db!); } catch (e) { console.warn('[工蚁] 简化审计失败:', (e as Error).message); } }).catch(() => {});
    import('./core/self-healing-monitor.js').then(({ startSelfHealingMonitor }) => { try { startSelfHealingMonitor(db!); } catch (e) { console.warn('[工蚁] 自愈监控启动失败:', (e as Error).message); } }).catch(() => {});
    import('./core/system-bootstrap.js').then(({ startPeriodicInvariantCheck }) => { try { trackShutdownTimer(startPeriodicInvariantCheck(db!)); } catch (e) { console.warn('[工蚁] 定期架构抽查启动失败:', (e as Error).message); } }).catch(() => {});
  }, 5000));

  // zx_20261215_4 S2（M-06）：项目级 cron / 岗位例行已统一由 wa_schedules + 上方 20s 扫描器驱动；
  //   原 node-cron 双注册（runCronHandler/registerProjectCron/registerRoutineJob）已撤除，旧表由启动迁移迁入。

  // 任务完成 IM 通知已移至 ai-task.ts 的 F2 逻辑（智能内容 + 遍历所有渠道），此处不再重复推送

  // Phase 2.1: 事件总线 → 渲染进程实时推送（任务状态变更）
  // 事件载荷只有 taskId ⇒ 渲染层只能印前 8 位（完成提示曾显示"任务完成 · 9cc5bb81"）。
  // 在此统一补 `taskTitle`；token 级流式事件不查库（高频且不入活动栏）。
  const STREAMING_CHANNELS = new Set(['task.step_streaming', 'task.heartbeat']);
  const taskTitleOf = (taskId: unknown): string | undefined => {
    if (!db || typeof taskId !== 'string' || !taskId) return undefined;
    try {
      return (db.prepare('SELECT title FROM wa_tasks WHERE id = ?').get(taskId) as { title?: string } | undefined)?.title || undefined;
    } catch { return undefined; }
  };
  /**
   * S6（方案 §4.3.4）：**唯一的转发函数**——补齐 taskTitle 后交给 `appEventForwarder`。
   *
   * 与既有行为的差别只有一处：此前直接 `webContents.send('task:event', …)`（另一种细粒度通道），
   * 现在统一走 `app:event` 信封 `{ type(白名单类别), key, payload, at }`。
   * `payload` 里仍带原始 `type` 与 `taskTitle`，故 renderer 侧既有 `onTaskEvent` 消费点语义不变
   * （preload 已把 `onTaskEvent` 实现成 `onAppEvent` 的派生视图，见 `preload/index.ts`）。
   */
  const forwardToRenderer = (channel: string, data: Record<string, unknown>) => {
    const taskTitle = data.taskTitle ?? (STREAMING_CHANNELS.has(channel) ? undefined : taskTitleOf(data.taskId ?? data.task_id));
    appEventForwarder.forward(channel, { type: channel, ...data, ...(taskTitle ? { taskTitle } : {}) });
    // S2（zx_20261208_4 §5）：任务/项目/知识一有变化，导航徽标的四数就可能变——按同一批事件合并重算一次。
    //   流式/心跳不算（高频且不改变「有几件等你管」）；合并窗口在 `core/nav-badges.ts` 内，**不新增轮询**。
    if (db && !STREAMING_CHANNELS.has(channel)) scheduleNavBadgesRefresh(db);
  };
  eventBus.on('task.completed', async (e) => { forwardToRenderer('task.completed', e.data as Record<string, unknown>); });
  eventBus.on('task.failed', async (e) => { forwardToRenderer('task.failed', e.data as Record<string, unknown>); });
  eventBus.on('task.status_changed', async (e) => { forwardToRenderer('task.status_changed', e.data as Record<string, unknown>); });
  // zx_20261220_3 S5：IM 答复事件转发桌面（任务详情/待办即时刷新）。
  eventBus.on('task.answer_recorded', async (e) => { forwardToRenderer('task.answer_recorded', e.data as Record<string, unknown>); });
  // zx_20261120_1 M2: 例行运行账随任务终态回填（一处旁路，覆盖完成/失败/归档三条出口）。
  const backfillRoutineByTask = (data: Record<string, unknown>) => {
    if (!db) return;
    const taskId = String(data.taskId ?? data.task_id ?? '');
    if (!taskId) return;
    try {
      const st = (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(taskId) as { status?: string } | undefined)?.status ?? '';
      if (st === 'completed' || st === 'failed' || st === 'archived') backfillRoutineRunForTask(db, taskId, st);
    } catch { /* 回填失败不阻断事件转发 */ }
  };
  eventBus.on('task.completed', async (e) => backfillRoutineByTask(e.data as Record<string, unknown>));
  eventBus.on('task.failed', async (e) => backfillRoutineByTask(e.data as Record<string, unknown>));
  eventBus.on('task.status_changed', async (e) => backfillRoutineByTask(e.data as Record<string, unknown>));
  eventBus.on('task.awaiting_input', async (e) => { forwardToRenderer('task.awaiting_input', e.data as Record<string, unknown>); });
  // zx_20261118_2 M5：逐条豁免也要实时可见（活动时间线/详情页同源）。
  eventBus.on('task.acceptance_waived', async (e) => { forwardToRenderer('task.acceptance_waived', e.data as Record<string, unknown>); });
  // Phase A (2026-08-28): 逐步执行流 + 记忆注入可视化实时推送
  eventBus.on('task.step_finished', async (e) => { forwardToRenderer('task.step_finished', e.data as Record<string, unknown>); });
  // D1 (2026-09-02): token 级流式——瞬态事件转发（不持久化，见 emitTransient）
  eventBus.on('task.step_streaming', async (e) => { forwardToRenderer('task.step_streaming', e.data as Record<string, unknown>); });
  // D1 (2026-09-04_2): 长任务心跳简报——瞬态转发（不入 wa_event_log）
  eventBus.on('task.heartbeat', async (e) => { forwardToRenderer('task.heartbeat', e.data as Record<string, unknown>); });
  // zx_20260908 D1: 全局「执行在场」快照转发（AppLayout 在场条）
  eventBus.on('presence.update', async (e) => { forwardToRenderer('presence.update', e.data as Record<string, unknown>); });
  eventBus.on('task.memory_injected', async (e) => { forwardToRenderer('task.memory_injected', e.data as Record<string, unknown>); });
  // Phase A/B (2026-08-28 zx_1): 任务目标显性化 + 目标达成监控信号实时推送
  eventBus.on('task.goal_identified', async (e) => { forwardToRenderer('task.goal_identified', e.data as Record<string, unknown>); });
  eventBus.on('task.goal_deviation', async (e) => { forwardToRenderer('task.goal_deviation', e.data as Record<string, unknown>); });
  eventBus.on('task.execution_signal', async (e) => { forwardToRenderer('task.execution_signal', e.data as Record<string, unknown>); });
  eventBus.on('task.estimated', async (e) => { forwardToRenderer('task.estimated', e.data as Record<string, unknown>); });
  // Phase 1: 实时文件变更事件转发
  eventBus.on('file.created', async (e) => { forwardToRenderer('file.created', e.data as Record<string, unknown>); });
  eventBus.on('file.updated', async (e) => { forwardToRenderer('file.updated', e.data as Record<string, unknown>); });
  eventBus.on('file.edited', async (e) => { forwardToRenderer('file.edited', e.data as Record<string, unknown>); });
  // 终核整改 (2026-09-03): 补齐 project/deliverable 事件转发——A1 Dashboard 事件刷新与 Deliverables 列表订阅了这两类，
  // 不转发则"新交付物注册/项目状态变化"不会触发实时刷新（此前仅 task.*/file.* 被转发）
  eventBus.on('project.status_changed', async (e) => { forwardToRenderer('project.status_changed', e.data as Record<string, unknown>); });
  // zx_20260909 X2①(知行合一): 方案里程碑变更转发——前端 DeliveryDigestCard 订阅即刷(终结虚构 'milestone.done' 死监听)
  eventBus.on('project.milestone_changed', async (e) => { forwardToRenderer('project.milestone_changed', e.data as Record<string, unknown>); });
  eventBus.on('deliverable.registered', async (e) => { forwardToRenderer('deliverable.registered', e.data as Record<string, unknown>); });
  eventBus.on('deliverable.status_changed', async (e) => { forwardToRenderer('deliverable.status_changed', e.data as Record<string, unknown>); });
  // A2 (2026-09-04_2): 渠道启停事件转发 —— Dashboard 已启用渠道数/IM 页实时（此前 channel.* 空转不转发）
  eventBus.on('channel.started', async (e) => { forwardToRenderer('channel.started', e.data as Record<string, unknown>); });
  eventBus.on('channel.stopped', async (e) => { forwardToRenderer('channel.stopped', e.data as Record<string, unknown>); });
  // zx_20260912 M1(海德格尔·在场): 运行期状态跃迁转发——此前适配器内部跃迁(重连/降级/放弃)永不为人知,
  // 界面只能显示启动那一刻的假「运行中」。瞬态事件，仅内存通知（真相已落 wa_im_channels.status）。
  eventBus.on('channel.status_changed', async (e) => { forwardToRenderer('channel.status_changed', e.data as Record<string, unknown>); });
  // zx_20260906 批4 (4a/4d): IM 入站消息 + 记忆沉淀 实时转发——瞬态事件，仅内存通知（不落事件日志/Webhook）
  eventBus.on('im.message_inbound', async (e) => { forwardToRenderer('im.message_inbound', e.data as Record<string, unknown>); });
  // zx_20260911_2 M3: 出站对称转发——此前只有入站可见，工蚁回了什么/补发是否成功在界面上不可见
  eventBus.on('im.message_outbound', async (e) => { forwardToRenderer('im.message_outbound', e.data as Record<string, unknown>); });
  eventBus.on('memory.changed', async (e) => { forwardToRenderer('memory.changed', e.data as Record<string, unknown>); });
  // zx_20261121_3 M4「见·首」：知识待办变化（低频；只发瞬态，不入事件日志）。
  eventBus.on('knowledge.changed', async (e) => { forwardToRenderer('knowledge.changed', e.data as Record<string, unknown>); });
  // zx_20261004 M4: 协同面板实时——档位变更（持久化事件）与心跳（瞬态）各走一条转发。
  //   面板订阅 `node.presence_changed`（useLiveQuery），心跳那条供"本机忙闲即时刷"。
  eventBus.on('node.presence_changed', async (e) => { forwardToRenderer('node.presence_changed', e.data as Record<string, unknown>); });
  eventBus.on('node.heartbeat', async (e) => { forwardToRenderer('node.heartbeat', e.data as Record<string, unknown>); });
  // zx_20261004 M10: 设备面板实时——发现（持久化）与状态流转（持久化）各走一条转发。
  // zx_20261101_1 M2「授」: 发现即问——新设备一进门，在 IM 私聊里问一声「允不允许用」。
  //   双闸：`device_control`（能不能动）+ `approval_inbox`（能不能远程授）；任一锁档都不推。
  //   1.5 秒窗口聚合（一次发现多台只发一条；文案由 `buildDeviceAuthNotice` 一处出）。
  const deviceAuthPusher = createDeviceAuthPusher({
    push: (message, kind) => pushImOwnerNotice(db!, message, kind),
  });
  eventBus.on('device.discovered', async (e) => {
    forwardToRenderer('device.discovered', e.data as Record<string, unknown>);
    const data = e.data as { device?: AnsDevice; isNew?: boolean };
    if (!data.device || data.isNew !== true) return;
    if (teamFeatureRefusal(db!, 'device_control') !== null) return;
    if (teamFeatureRefusal(db!, 'approval_inbox') !== null) return;
    deviceAuthPusher.onDiscovered(data.device, true);
  });
  eventBus.on('device.status_changed', async (e) => { forwardToRenderer('device.status_changed', e.data as Record<string, unknown>); });
  // zx_20261004 M13: 调用记录实时——到场/收口各一条（持久化，面板 `nodes:requests` 订阅即刷）。
  eventBus.on('node.request_received', async (e) => { forwardToRenderer('node.request_received', e.data as Record<string, unknown>); });
  eventBus.on('node.request_completed', async (e) => { forwardToRenderer('node.request_completed', e.data as Record<string, unknown>); });
  // zx_20261011 M3/M4: 出站（本机派出去）实时——派出/读回收口各一条（持久化，面板 `nodes:dispatches` 订阅即刷）。
  eventBus.on('node.request_dispatched', async (e) => { forwardToRenderer('node.request_dispatched', e.data as Record<string, unknown>); });
  // zx_20261104_3 M2「联」: 收口既送渲染层，也在 IM 私聊里说一声（人不在电脑前也收得到）。
  //   闸：`approval_inbox`（远程协作面）；锁档时仍照常送渲染层，只是私聊里不报。
  //   只报 done/error/cancelled；同单去重在发端幂等之外再加一层（见 `remote-result-push.ts`）。
  //   5 秒窗口聚合（一次批量收口只发一条），文案由 `buildRemoteResultNotice` 一处出。
  const remoteResultPusher = createRemoteResultPusher({
    push: (message, kind) => pushImOwnerNotice(db!, message, kind),
  });
  // zx_20261106_3 B5「见」：改派事件送渲染层——任务行/详情据此即时刷新"这单换了台机器"。
  //   发出端 `node-remote-driver.ts` 的 `tryRedispatch` 已带 taskId/projectId/fromNode/toNode/attempt。
  eventBus.on('task.remote_redispatched', async (e) => { forwardToRenderer('task.remote_redispatched', e.data as Record<string, unknown>); });
  eventBus.on('node.request_result', async (e) => {
    const data = e.data as Record<string, unknown>;
    forwardToRenderer('node.request_result', data);
    if (teamFeatureRefusal(db!, 'approval_inbox') !== null) return;
    if (typeof data.requestId !== 'string' || data.requestId.length === 0) return;
    remoteResultPusher.onResult({
      requestId: data.requestId,
      category: typeof data.category === 'string' ? data.category : '',
      targetNodeId: typeof data.targetNodeId === 'string' ? data.targetNodeId : '',
      status: typeof data.status === 'string' ? data.status : '',
      selection: data.selection && typeof data.selection === 'object' && !Array.isArray(data.selection)
        ? (data.selection as Record<string, unknown>)
        : null,
    });
  });
  // zx_20261011_2 D8（维特根斯坦·一个规则一处 / 插头要插上）: 双向澄清的两跳同样要送渲染层——
  //   `PeersPage` 的 `DispatchLedger` 已把 `node.request_question`/`node.request_answered` 列进 `liveTypes`，
  //   但此前**主进程没转发这两类**（清单里只有上四条）⇒ 台账两个孔有插头、墙上没线：
  //   B 发问 / 本机作答**落了库却到不了面板** ⇒ 「待作答」块不即时上屏，只能手动刷新才见（实机照出）。
  //   ⇒ 四类事件**一律**转发（枚举同 `liveTypes`，一一对应）。
  // zx_20261101_1 M3「授」: 跨机问答闭环——B 端一发问，**同时在 IM 私聊里问本机主人**，
  //   人不在电脑前也能把「回答 <码> <答案>」回掉（受理端见 `im-router.ts` 步骤-0.5）。
  //   去抖 0：问题低频（一单至多一两轮），逐条发才不会把两个不同问题压成一条。
  //   幂等由**发端**保证（`node-dispatcher.ts` 的 `eventAlreadyRecorded` 只 emit 一次），此处不另设去重。
  //   闸：`approval_inbox`（远程放权属团队协作面）；锁档时仍照常送渲染层，只是私聊里不问。
  eventBus.on('node.request_question', async (e) => {
    forwardToRenderer('node.request_question', e.data as Record<string, unknown>);
    const d = e.data as { requestId?: unknown; category?: unknown; targetNodeId?: unknown; question?: unknown; options?: unknown };
    if (typeof d.requestId !== 'string' || d.requestId.length === 0) return;
    if (typeof d.question !== 'string' || d.question.length === 0) return;
    if (teamFeatureRefusal(db!, 'approval_inbox') !== null) return;
    const options = Array.isArray(d.options)
      ? d.options.filter((o): o is string => typeof o === 'string')
      : [];
    void pushImOwnerNotice(db!, buildRemoteQuestionNotice({
      requestId: d.requestId,
      category: typeof d.category === 'string' ? d.category : '',
      targetNodeId: typeof d.targetNodeId === 'string' ? d.targetNodeId : '',
      question: { question: d.question, ...(options.length > 0 ? { options } : {}) },
    }), 'remote_question');
  });
  eventBus.on('node.request_answered', async (e) => { forwardToRenderer('node.request_answered', e.data as Record<string, unknown>); });
  // zx_20261220_3 S4：跨机派单待本机管理员确认 → 渲染层即时（approval.needed）+ 通知中心落行 + 系统通知（失败不阻断）。
  eventBus.on('node.request_pending_admin', async (e) => {
    const d = e.data as Record<string, unknown>;
    forwardToRenderer('node.request_pending_admin', d);
    try {
      if (!db) return;
      const sc = String(d.requestId ?? '').slice(0, 8);
      const stage = String(d.stage ?? 'accept');
      const title = stage === 'clarify' ? `跨机派单执行中提问（码 ${sc}）` : `跨机派单待你确认（码 ${sc}）`;
      const summary = String(d.title || d.summary || d.question || '').trim().slice(0, 120);
      const body = `${stage === 'accept' ? '待接单' : stage === 'clarify' ? '执行中提问' : '待交单'}${summary ? `：${summary}` : ''} —— 在待办或 IM 回复处理`;
      recordNotification(db, { type: 'node.relay_pending', title, body });
      const { showSystemNotification } = await import('./core/notification-service.js');
      showSystemNotification(title, body, 'node.relay_pending');
    } catch { /* 通知失败不影响审批与派单流程 */ }
  });
  // zx_20261018_2 批六「见新」：三类**瞬态**事件（不进 `EVENT_AGGREGATE_MAP`）——交付物运行态、
  //   门态、门内一次调用。交付物页/协同页据此即时刷新；轮询只作崩溃兜底（`lib/refresh.ts`）。
  eventBus.on('deliverable.runtime_changed', async (e) => { forwardToRenderer('deliverable.runtime_changed', e.data as Record<string, unknown>); });
  eventBus.on('external.status_changed', async (e) => { forwardToRenderer('external.status_changed', e.data as Record<string, unknown>); });
  eventBus.on('external.call_recorded', async (e) => { forwardToRenderer('external.call_recorded', e.data as Record<string, unknown>); });
  // zx_20261220_3 S5：IM 审批设备计划决定 → 桌面待办/终端页即时刷新。
  eventBus.on('external.intent_decided', async (e) => { forwardToRenderer('external.intent_decided', e.data as Record<string, unknown>); });

  // A2 (2026-09-03): 原生系统通知（关键事态 + 聚焦/当前页判定 + 点击跳转任务详情）
  const { setupTaskNativeNotifications, showSystemNotification } = await import('./core/notification-service.js');
  // zx_20261201_1 S6（用户裁定：可选层、缺省关）：完成回执走「在场路由 → 桌面口播」。
  //   env 开关不开 ⇒ 一行都不跑（既有行为零变化）；端目标目前只如实标 `end_delivery_pending`
  //   （本机没有向端推送的口，端靠自己的轮询取；不谎称已送达）。
  setupTaskNativeNotifications({
    db,
    eventBus,
    onCompleted: (info) => {
      // zx_20261201_3 C4-a：任务完成写 thread 事实线（无论是否开在场投递）。
      try {
        const row = db!.prepare('SELECT thread_id FROM wa_tasks WHERE id = ?').get(info.taskId) as { thread_id?: string } | undefined;
        if (row?.thread_id) {
          appendThreadEvent(db as unknown as Parameters<typeof appendThreadEvent>[0], {
            threadId: row.thread_id, endId: 'desktop', kind: 'done', summary: info.summary ?? info.title,
          });
        }
      } catch { /* 事实线写失败不影响通知 */ }
      // zx_20261201_3 C4-b：设置优先；env `WA_PRESENCE_ROUTE=0` 可强制关（rr/运维）。
      const routeOn = process.env.WA_PRESENCE_ROUTE === '0' ? false : readBoolSetting(db!, 'presence.route');
      if (!routeOn) return;
      try {
        const nowMs = Date.now();
        // 通道也要取（上一轮漏了 `channels_json` ⇒ 所有端都被当 voice，通道过滤形同虚设）。
        const rows = db!
          .prepare("SELECT id, last_seen_at, channels_json FROM wa_external_terminals WHERE status = 'approved' AND revoked_at IS NULL")
          .all() as Array<{ id?: unknown; last_seen_at?: unknown; channels_json?: unknown }>;
        const ends = endsFromTerminalRows(rows, nowMs);
        void deliverReceipt({
          ends, nowMs, taskId: info.taskId, title: info.title, status: info.status, summary: info.summary,
          synth: createSystemSynth(),
          appendReceipt: (r) => appendEndReceipt(db as unknown as Parameters<typeof appendEndReceipt>[0], r),
          speakDesktop: readBoolSettingDefaultOff(db!, 'presence.speak_desktop'),
        }).catch(() => { /* 回执失败不打断通知 */ });
      } catch { /* 读端台账失败不影响通知落账 */ }
    },
  });
  // zx_20261004 §4 #7：自助注册换掉共享默认 key 后**一次性**提示（放在通知服务装配之后，
  //   故上面只记事实）。`showSystemNotification` 自身守开关/免打扰（早于本行调用会因 db 未注入而静默）。
  if (nodeKeyUpgraded) {
    showSystemNotification('本机已启用独立节点 key', '自助注册成功：已用本节点专属 key 替换共享默认 key（识别为独立工蚁）。');
  }

  registerOAuthProtocol();

  // OAuth 回调
  onOAuthCallback(async (token, refreshToken) => {
    if (mainWindow) {
      mainWindow.webContents.send('oauth:callback', { token, refreshToken });
    }
  });

  // 1. 关键路径：数据库 → 窗口（用户感知启动完成）
  try {
    await startCore();
  } catch (err) {
    console.error('[工蚁] 服务启动失败:', err);
    dialog.showErrorBox('启动失败', `后端服务启动失败:\n${(err as Error).message}`);
    app.quit();
    return;
  }

  createWindow();

  // zx_20261106_1 M6: dev 护栏——tsup 重写 dist 后，本进程仍跑启动时加载的旧模块图。
  //   每 60s 比对一次入口 mtime，变了就**提示一次**"请重启"。**这只是护栏，不是根因修复**
  //   （根因见 M1：通知路径静态接线）。仅 dev；打包版不重构建，也不该起这个定时器。
  if (isDev) {
    try {
      const { startDevRebuildWatch, DEV_REBUILD_NOTICE } = await import('./core/dev-rebuild-watch.js');
      _devRebuildWatch = startDevRebuildWatch({
        entryPath: path.join(__dirname, 'index.js'),
        statMtime: (p) => { try { return fs.statSync(p).mtimeMs; } catch { return null; } },
        onStale: (prevMs, curMs) => {
          log.warn({ kind: 'dev_rebuild', outcome: 'stale', prevMs, curMs }, '运行中重构建：磁盘入口已更新，请重启桌面端');
          try {
            if (Notification.isSupported()) {
              new Notification({ title: DEV_REBUILD_NOTICE.title, body: DEV_REBUILD_NOTICE.body }).show();
            }
          } catch { /* 通知不可用只留日志 */ }
        },
      });
    } catch (e) {
      log.warn({ kind: 'dev_rebuild', outcome: 'error', error: (e as Error)?.message || String(e) }, 'dev 重构建护栏未起（不影响运行）');
    }
  }

  // 2. 窗口后再初始化非关键功能（延迟加载，不影响首屏）
  if (mainWindow) {
    createTray(mainWindow);
    initResilience(mainWindow);
    // zx_20260912 M2-3(海德格尔·在场): 托盘 IM 未读账——把记账模块的显示端接到托盘，并注入
    // 「点未读 → 开主窗并跳 IM 页」的既有跳转通道（与 setTrayRunningMenu 的 onNavigate 同一路径：
    // restore/show/focus + notif:focus-task）；随后按库里 im_last_read_at 对现存未读一次性对账
    // （应用重启后未读不丢）。
    const onOpenIm = () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show(); mainWindow.focus();
      mainWindow.webContents.send('notif:focus-task', { type: 'im.navigate' });
    };
    // zx_20260914 M1-3(维特根斯坦·同一把尺): 未读只在 main 算一次（`computeImUnread`），托盘与导航
    //   **同源同尺**——显示端一律不自己记账，否则必然对不上（方案①"本地自增"已证有竞态，见方案 §批 M1-B.1）。
    //   走既有 `task:event` 通道（preload/事件表零改动，与本文件另几处直接 send 同法）；
    //   「已读归零」那一刻也由此抵达：markImRead → refreshImUnread → 此处。
    setImUnreadSink((n) => {
      updateTrayImUnread(n, onOpenIm);
      // S6：走统一转发器（白名单里 `im.*` 归 `node.presence` 在场类），不再直接 send 旧通道。
      appEventForwarder.forward('im.unread', { type: 'im.unread', unread: n });
      // S2（zx_20261208_4 §5）：未读变了 ⇒ 导航徽标里的 `im` 数也变了（四数一次算、一次推，不各算一遍）。
      if (db) scheduleNavBadgesRefresh(db);
    });
    if (db) refreshImUnread(db);
    // S2（zx_20261208_4 §5）「可计数即计数，不造数」：四个口径（`/tasks` 需你管 · `/inbox` 待审 ·
    //   `/` 自进化待批 · `/im` 未读）只在 main 算（`core/nav-badges.ts`），经**同一条出口**推给 renderer；
    //   renderer 只 `setState`，绝不自算（P1/P2）。启动首推用 0ms 合并窗口：不阻塞启动路径。
    setNavBadgesSink((b) => {
      appEventForwarder.forward('nav.badges', { type: 'nav.badges', badges: b });
    });
    if (db) scheduleNavBadgesRefresh(db, 0);
    // zx_20260912 M3: 启动先对一次出站 dead 账(与 20s tick 同源同尺)——
    //  应用重启后「未送达」不丢，用户开屏即见。
    reconcileOutboxDead();
  }

  // 3. 延迟启动：自动更新检查 + ANS 预热（5s 后，避免抢占启动资源）
  trackShutdownTimer(setTimeout(async () => {
    initAutoUpdater({ beforeInstall: prepareUpdateInstall });
    if (!isDev) startPeriodicUpdateCheck();
    // K2: 预连接 ANS 减少首次 API 调用延迟
    // zx_20260930 M9: 改走 `ansSignedRequest`（与其余各处**同一条出路**）。此前这行只读
    //   `process.env.ANS_SERVER_URL`——**不看 DB**，用户把 ANS 配到别处时，预热探的是另一台机器。
    try {
      const { resolveAnsCreds, ansSignedRequest } = await import('./core/ans-signed-request.js');
      const resp = await ansSignedRequest(resolveAnsCreds(db), '/api/v1/health', { timeoutMs: 5000, retries: 0 });
      if (resp.ok) console.log('[工蚁] ANS 预热连接成功');
    } catch { console.log('[工蚁] ANS 预热连接跳过（服务不可达）'); }
    // zx_20261023_5 批五：云端权益 5 秒有界拉取。**不阻塞启动**；失败 fail-open（按本地许可运行），
    //   原因进缓存，设置页如实上屏。放在预热之后：先确认 ANS 通不通，再取其权益，免得两条探测叠在一起。
    try {
      const { pullCloudEntitlement } = await import('./core/entitlement-client.js');
      const r = await pullCloudEntitlement(db);
      if (r.ok) console.log(`[工蚁] 云端权益已同步（档位 ${r.cache?.entitlement?.tier ?? '无'}）`);
      else console.log(`[工蚁] 云端权益未同步：${r.reason}`);
    } catch (err) { console.log('[工蚁] 云端权益同步异常', err); }
  }, 5000));

  app.on('activate', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });
});

// macOS: 所有窗口关闭后不退出（符合 macOS 惯例）
app.on('window-all-closed', () => {
  // 不退出，用户通过托盘菜单退出
});

app.on('before-quit', async (event) => {
  // zx_20261129_2：更新安装的收尾已在 prepareUpdateInstall() 做过。
  // 这里**不能** preventDefault，否则 Squirrel 的 ShipIt 永远等不到应用退出。
  if (updateInstallPrepared) return;
  if (!isQuitting) {
    event.preventDefault();
    isQuitting = true;
    // zx_20261011 M7: 先立"关机中"旗——此后 `uncaughtException` 静默（收尾期写日志撞已退 worker 属预期）。
    markShuttingDown();
    destroyTray();
    await stopCore();
    // 收尾已毕：把各 transport worker 的缓冲冲出，再硬退（否则末几行日志随进程消失而丢）。
    flushLoggersSync();
    hardExit(0);
  }
});
