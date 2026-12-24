/**
 * IM 消息路由器 — 从原工蚁服务端 index.ts 移植。
 * 包含：IM命令分发(通道A) + F3通知推送(通道B) + 意图分类/任务创建/启动/查询。
 *
 * ⚠ **时刻列纪律（zx_20260920_1 M6-b，本文件 9 处读点）**：`wa_tasks.updated_at`
 *   **两种格式混存**（真库实测 ISO **101** / SQL **91**），来源有两条写入路径——
 *   事件溯源侧 `event-store.ts` 用 `new Date().toISOString()`、经 `event-projectors.ts`
 *   落进该列；直改侧（40+ 处 `UPDATE … updated_at = datetime('now')`）落 SQL 格式。
 *   **两条路都还在跑，故混存不是旧数据残留**（`wa_memories.updated_at` / `wa_task_conversations.created_at`
 *   实测各自 **774** / **24220** 行全 SQL——混的只有这一列）。
 *
 *   裸比较的坏法（SQL 字符串比较，实测）：`'2026-09-20T02:00:00.000Z' > '2026-09-20 03:00:00'` ⇒ **1**
 *   ——**同一 UTC 日内，ISO 串恒大于任何 SQL 串**，与真实先后无关（跨日方向正确）。
 *   于是：**排序**在"同一 UTC 日内"失真；**窗口比较**（`-30 seconds` / `-1 hour`）对该日内所有 ISO 行**恒成立**。
 *   本文件一律写 `datetime(updated_at)`（已实测能把两种都归一成 `YYYY-MM-DD HH:MM:SS`）。
 *
 *   ⚠ 窗口比较里 `-30 seconds` 那两处是**防微信重投闸**，窗口须归一，不许回退成裸比较
 *   （判假 ⇒ 吞掉用户的启动指令）。
 *
 *   zx_20260929 M8-d（维特根斯坦·意义即使用）：命中该闸时**不再静默 `return`**——
 *   原来一行 `console.log` 就完事，用户侧看到的是"发了没反应"（与它要防的重投一样不可辨）。
 *   现改：`imLogger.info` 留痕 + 回一句「30 秒内已受理」。重投是**平台的**行为，不该由用户承担沉默。
 */
import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseBlockedReason } from './im-blocked.js';
// zx_20260921 M6: 拆解器从 `task-archetype.ts` 抽到 `task-decompose.ts`（依赖可注入）。本处**只换调用形状**：
//   仍用同一条"直连 ANS"的取模型路（`makeEnvDecomposeDeps`），超时/请求体/默认模型一字未改。
import { resolveChatCompletionsUrl } from '@worker-ant/ans-client';
import { reportAuxChatCompletion, auxPricingFromOptimal, type BillingPostClient } from '../core/aux-llm-usage.js';
import { decomposeTask, makeEnvDecomposeDeps, planSubtasksFromTemplate, loadDecompositionPatterns, shortfallNotice, droppedDepsNotice, recordInferredDeps, acceptanceSourcesNotice } from '../core/task-decompose.js';
// zx_20261107_1 B5：拆解预检（与引擎路同取数、同判据）。
import { collectPreflightContext } from '../core/task-preflight.js';
// zx_20260930 M9: 到 ANS 的请求收成一条出路（`ans-signed-request`）——本文件此前有两处裸 `fetch`：
//   意图分类那处**零认证头**、拆解取模型那处只发 `x-api-key`，两条都恒 401 且静默。
import { ansSignedRequest, ansFailureNote, resolveAnsCreds } from '../core/ans-signed-request.js';
// zx_20261112_2 B2：辅助路选型只走这一档（排除 reasoning / 远端优先一处定义）。
import { auxModelRequest } from '../core/model-request.js';
import { alreadyDecomposed } from '../core/task-accounting.js';
// zx_20261005 M7（管子·度量衡）: IM 侧两条建项目路（`@不存在项目名` / 无归属「IM对话项目」）与 GUI 两条
//   共用**同一把尺**——达档位上限则不再新建，改落到最近的项目并如实回话（软闸：任务不丢、IM 不断）。
import { projectQuotaRefusal } from '../core/project-quota.js';
// zx_20261022_3 批九: IM 侧撞配额也在回话里附上当前用量与升级差异（判据仍只在 `project-quota.ts`）。
import { refusalWithContext, PROJECT_QUOTA_UNLOCK_TIER } from '../core/tier-usage.js';
// zx_20261012_1 缺陷修: IM 两条「自动建项目」原写死 `owner_id='default'` ⇒ `wa_projects.owner_id`
//   外键（`database.ts` `foreign_keys = ON`）当场报错；改取一处真源（与 `project:create`/示例项目同尺）。
import { resolveProjectOwnerId } from '../core/project-engine.js';
import { resumeWithQuota } from '../core/pause-settlement.js';
import { createLogger } from '../core/logger.js';
import { boolSetting, readBoolSetting } from '../core/settings-bool.js';
// 状态词的**唯一一份**在 `task-notice.ts`（M6 起 IM 的「查看系统状态」也从它取）——
//   不在此另抄一份 `{ pending: '待执行', … }`：同一件事两处各写一遍正是本轮在治的形状。
import { taskStatusWord } from '../core/task-notice.js';
import { eventBus } from '../core/event-bus.js';
import { formatOptions, matchApprovalReply, parseOptions } from '../core/im/options.js';
import type { ApprovalReply } from '../core/im/options.js';
// zx_20260924_1 M1: 内置指令的**唯一真源**——四条路由谓词 + 偏好谓词 + 帮助文案，都从这一处来。
// zx_20261112_1 B3「答」: 暂停/继续谓词、任务名解析与首聊欢迎文案也从同一张表派生。
import { BUILTIN_IM_COMMANDS, START_REGEX, HELP_REGEX, matchRememberPreference, parseTaskPauseResume, buildWelcomeText, parseViewTaskQuery, isPendingApprovalListCommand, parseReplayTaskQuery, parseTaskApprovalCommand, matchProjectImCommandKeyword } from './im-commands.js';
// zx_20261112_1 B3「答」: 暂停/继续的目标解析与状态合法性在 core 一处判（路由不写第二套）。
import {
  buildDisambiguation, isDisambiguationExpired, pickDisambiguation, expiredDisambiguationText,
  findActiveTasks, getTaskRow, pauseRefusal, resumeRefusal, disambiguationPrompt, noMatchText,
  pausedText, resumedText, type PendingTaskDisambiguation, type TaskAction,
} from '../core/im-task-target.js';
import { pauseTask } from '../core/pause-task.js';
import { PAUSE_REASON_USER_INTERRUPT } from '../core/pause-reason.js';
import { abortTaskRun } from '../core/task-run-registry.js';
// zx_20261108_1 B3（维特根斯坦·意义即使用）: 「这句话为什么被当成任务/查询/闲聊」的判定**只在一处**——
//   纯函数、可直引受控回归；路由只执行判定结果，不再在分支里各写一条同义正则/字数判据。
import {
  decideImIntent, stripBotMention, withDecisionSource,
  AMBIGUOUS_TEXT, GENERAL_CHAT_TEXT, GROUP_REFUSAL_TEXT,
  type ImIntentDecision, type ImRoute,
} from '../core/im-intent.js';
// zx_20261110_1 B2: 模型输出**单 token 严格解析**（禁用 includes 子串猜意图）。
import { classifyImText, parseIntentToken } from '../core/im-intent-rules.js';
// zx_20261112_2 B2「识」: `@岗位` 解析与三种失败话术只在一处（纯读）。
import { positionMentionRefusalText, resolvePositionMention } from '../core/position-mention.js';
// zx_20261115_4 M2「岗」：缺岗位时"问一次、之后记住"的唯一判据（纯读、零 LLM）。
import { positionPromptDecision, positionPromptText, positionReuseNote } from '../core/im/position-prompt.js';
// zx_20261115_3 M4「传」：未 @岗位 时的项目默认岗位（恰好一个启用岗位才成立）。
import { defaultPositionForProject } from '../core/positions.js';
// zx_20261110_1 B2: 中置信建单/启动先请用户确认——确认词表/摘要/文案的纯判定在 core，路由只持有状态。
import {
  buildPendingIntent, confirmationKey, intentConfirmationPrompt,
  parseConfirmationReply, scheduleConfirmationCard, summarizeIntentText,
  type PendingIntentConfirmation, type PendingIntentKind,
} from '../core/im-intent-confirmation.js';
// zx_20261217_2 S2: IM 一句话建定时任务——解析/回执文案的唯一真源在 `core/im-schedule-intent.ts`（纯函数）；
//   存储/启停/删除/幂等键复用 S1（`schedule-store.ts`），高危判据复用 S1（`schedule-risk.ts`），不另造第二套。
import {
  parseScheduleIntent, scheduleCardMeta, scheduleHighRiskText, scheduleDuplicateText,
  scheduleEnabledText, scheduleCancelledText, scheduleExpiredText, scheduleEmptyPromptText,
  scheduleInvalidClockText, schedulePastTimeText,
} from '../core/im-schedule-intent.js';
import {
  createSchedule, deleteSchedule, getSchedule, resolveScheduleProject,
  scheduleDedupeKey, toggleSchedule, type ScheduleDb,
} from '../core/schedule-store.js';
import { assessScheduleRisk } from '../core/schedule-risk.js';
import { ensureRelayProject } from '../core/node-request-runner.js';
import { parsePairReply, resolvePairTarget, approveTerminal, rejectTerminal } from '../core/external-terminals.js';
// zx_20261111_3「证」：IM 回执自证（「我理解成…」）与 10 分钟撤销——判定纯函数在 core，路由只持有状态。
import { intentEcho, decideUndo, undoRefusalText, UNDO_COMMAND_RE, type UndoEntry } from '../core/im-echo.js';
import { cleanupTaskExecutionJobs, supersedeExecutionJobs } from '../core/task-jobs.js';
import { archiveTask } from '../core/task-archive.js';
// zx_20261101_1 M1「授」: IM 授权台——命令解析/短码/待办组装/文案的**唯一一份**纯逻辑在 `core/im/approval-inbox.ts`。
//   本文件只做"认领 + 真落库 + 回话"；不在这里另写一套正则（承"一处真源"纪律）。
import {
  parseApprovalCommand, resolveDeviceByCode, resolveQuestionByCode,
  buildApprovalInbox, formatApprovalInbox, formatDeviceList, formatQuestionList,
  formatDeviceCandidates, formatQuestionCandidates, deviceActionRefusal,
  pendingDevices, pendingQuestions, shortCode, deviceDisplayName,
  formatRelayList, formatRelayCandidates,
} from '../core/im/approval-inbox.js';
// zx_20261218_14 S5：跨机派单接收端管理员确认——落库/读口/短码解析复用 core 唯一真源。
import {
  listPendingRelayApprovals, resolveRelayByCode, decideRelayAccept, decideRelayComplete, answerRelayClarify,
} from '../core/node-relay-approval.js';
import { scheduleNavBadgesRefresh } from '../core/nav-badges.js';
// zx_20261129_4 甲：高风险设备计划的 IM 二次确认（命令/文案一处；与设备授权台分命名空间）。
import {
  parseIntentApprovalCommand, formatIntentApprovalList,
} from '../core/im/intent-approval.js';
import {
  approveIntentPlan, listAwaitingApprovals, reclaimExpiredApprovals,
  rejectIntentPlan, resolveAwaitingApprovalByCode, INTENT_PLAN_TTL_SEC,
} from '../core/intent-plans.js';
import { setDeviceAuthorized, listDevices, type DeviceDb } from '../core/device-registry.js';
// zx_20261217_4 S4：IM 家居意图入口——识别薄胶水（`core/im-home-intent`）只出「房间+感受」，
//   解析/落计划/执行复用 `device_intent` 工具同一条链（resolveHomeIntent → createIntentPlan → executeDeviceIntentPlan）。
import { matchHomeIntent, type MatchedHomeIntent } from '../core/im-home-intent.js';
import { comfortFailureMessage, resolveHomeIntent } from '../core/home-intent.js';
import { HOME_COMFORT_INTENT, INTENT_CAPABILITY } from '../core/intent-protocol.js';
import { classifyIntentRisk, describeIntentRisk } from '../core/intent-risk.js';
import {
  createIntentPlan, getIntentPlan, generateApprovalCode, parsePlanJson, dbNowUtc,
  INTENT_APPROVAL_TTL_SEC, type IntentPlanDb, type IntentSkip, type IntentStepResult,
} from '../core/intent-plans.js';
import { buildIntentApprovalNotice } from '../core/im/intent-approval.js';
import { executeDeviceIntentPlan, type DeviceControlTransport } from '../core/tools/device.js';
import { runComfortModelPlan, type IntentModelClient } from '../core/intent-model-plan.js';
import { recordAudit } from '../core/audit-log.js';
import { answerQuestion } from '../core/node-dispatcher.js';
import { teamFeatureRefusal } from '../core/team-gate.js';
// zx_20261018_1 批一（维特根斯坦·意义即用法 / 罗尔斯·同一把尺）: IM 审批只回一句话，看不到勾选框 ⇒
//   默认授予**意图控制**（本机解析、受安全闸约束），原始动作 `device_control` 仍须桌面**显式勾选**。
import { DEFAULT_TERMINAL_CAPABILITIES } from '../core/external-calls.js';
import { refreshImUnread, hasPriorInbound } from '../core/im/im-unread.js';
import { enqueueJob } from '../core/job-enqueuer.js';
import { nonTextPlaceholder, type ImMessageMeta } from './im-adapter.js';
// zx_20261201_3 C7：语音转写后先判短意图（可逆直接办、不可逆先确认）。
import { classifyVoiceUtterance } from '../core/voice-intake.js';
import { mediaReceiptText } from './im-media.js';
// zx_20260921 M1: 「最近一件」暂存 + 一次性消费（"先发图、再说话"那截线）。
import { attachPendingMediaToTask } from './pending-media.js';
// zx_20260929 M8-a: 出站文本的**长度尺**（上限 + 「超了怎么截」）**只这一处**——
//   本文件两处 `slice(0, 4000)` 静默截断（命令输出 / F3 通知正文）改走 `clipWithNotice`：
//   截断不是错，**不说**才是错（用户拿到的是一份"看起来完整"的内容，末尾少了多少全无线索）。
import { clipWithNotice, IM_ROUTER_OUTPUT_LIMIT } from '../core/im/im-text.js';
// zx_20261031_1 M1: 标题/描述的切分**只这一处**（中文里的空格是排版，不是句界）。
import { parseImTargets, splitTaskInput } from '../core/im/task-input.js';
// zx_20260930 M5: 用户答复＝对 agent 正在做的事的**纠正**——内容装配在 `memory-write.ts` 一处，
//   名字（`user_correction`）在 `memory-constants.ts` 一处。本文件不另拼一份、也不写字符串字面量。
import { buildImUserCorrection } from '../core/memory-write.js';
import { MEM_SOURCE_USER_CORRECTION } from '../core/memory-constants.js';
import type { MemoryManager } from '../core/memory-manager.js';
// zx_20261003 M9（纯搬移·零语义变更）: 通知目录、风暴判定、F3 通知推送各自搬入新模块
//   （`core/notify-dir.ts` / `core/im-storm-guard.ts` / `services/f3-notification-push.ts`），
//   本文件**保留同名再导出**——既有 import（`ipc/im.ipc.ts`、`core/jobs/ai-task.ts`、rr）一字不改仍解析到同一符号。
import { resolveNotificationDir, setNotificationDir } from '../core/notify-dir.js';
import { stormVerdict, STORM_NOTICE, STORM_COOLDOWN_MS, STORM_WINDOW_MS, STORM_THRESHOLD } from '../core/im-storm-guard.js';
import type { StormState } from '../core/im-storm-guard.js';
import { isProbeNotifyFile, triggerF3Notification, startF3NotificationPush, stopF3NotificationPush, PROBE_NOTIFY_PREFIXES } from './f3-notification-push.js';
export { resolveNotificationDir, setNotificationDir, stormVerdict, STORM_NOTICE, STORM_COOLDOWN_MS, STORM_WINDOW_MS, STORM_THRESHOLD, isProbeNotifyFile, triggerF3Notification, startF3NotificationPush, stopF3NotificationPush, PROBE_NOTIFY_PREFIXES };
export type { StormState };

const imLogger = createLogger('im-router');

interface ImContext {
  db: Database.Database;
  channelId: string;
  channelType: string;
  /**
   * **契约：永不 reject**（zx_20260920 M2 明确）。
   *
   * 实现处（`ipc/im.ipc.ts` 的两处 `ImContext` 构造）内部 catch 住一切，落账
   * （`accountOutboundFailure`：一行 failed + 真因，不入 outbox —— D4 人机回话不自动补发）
   * 后正常返回。**这就是下面各调用点不需要各自 `.catch(() => {})` 的依据**：
   * 失败有唯一归属（构造处），调用点只负责"说了什么"。
   * 若哪天把构造处改成会抛，那 32 个裸调用点会集体变成未处理 rejection —— 改之前先看这条注释。
   */
  sendReply: (toUser: string, text: string) => Promise<void>;
  /**
   * zx_20260930 M5: 记忆管理器的**惰性取用**（可缺）。取惰性而非直接持有，是照 `initProjectIpc` 的既有形——
   *   `initImIpc` 在 `MemoryManager` 构造**之前**被调用（见 `main/index.ts`），构造期无从传入实例。
   *   取不到（旧调用/夹具）⇒ 只是少记一条纠正，**绝不影响**这句话被投给哪个 run。
   */
  getMemory?: () => MemoryManager | undefined;
  /**
   * zx_20261201_3 C7：把语音件转成文本（生产＝ANS `audio` 模型 + ffmpeg；缺省 ⇒ 如实说转写不可用）。
   * 只在 IM 语音件（voice/audio/'3'）分支调用；图片/文件/其它媒体行为逐字不变。
   */
  transcribeAudio?: (filePath: string) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
  /**
   * zx_20261217_4 S4：设备意图的执行传动（**仅夹具注入假执行器用**；生产不传 ⇒ 走真传动）。
   * 与 `toolDeps.controlDevice` 同一形——「零执行」与「真执行了几步」由同一个假执行器计数证明。
   */
  deviceTransport?: DeviceControlTransport;
}

// ====== 去重 / 风暴检测 ======

const dedupCache = new Map<string, number>();
function isDuplicate(key: string): boolean {
  const now = Date.now();
  const last = dedupCache.get(key);
  if (last && now - last < 30_000) return true;
  dedupCache.set(key, now);
  if (dedupCache.size > 500) {
    for (const [k, v] of dedupCache) { if (now - v > 60_000) dedupCache.delete(k); }
  }
  return false;
}

/**
 * zx_20261108_1 B3: 平台消息 id 的**持久**去重账（`wa_im_seen`）。
 *
 * 内存 Map 仍是快路径（重启后丢、30 秒窗），但它挡不住"平台在重启后重投"——重投会再落一行、
 * 群里再答一次。本函数用主键 `(channel_id, external_user_id, platform_message_id)` 做**跨进程**判重：
 * `INSERT OR IGNORE` 的 `changes === 0` 即"这条平台 id 以前见过"。
 * ⚠ 表缺失（老库/自带 DDL 的夹具）⇒ `false`（不挡），绝不因去重账缺表把用户消息丢掉。
 */
function isSeenPlatformId(db: Database.Database, channelId: string, fromUser: string, platformId: string): boolean {
  try {
    const info = db.prepare(
      'INSERT OR IGNORE INTO wa_im_seen (channel_id, external_user_id, platform_message_id, seen_at) VALUES (?, ?, ?, datetime(\'now\'))',
    ).run(channelId, fromUser, platformId);
    return info.changes === 0;
  } catch {
    return false;
  }
}

/**
 * zx_20261108_1 B3: 把这次理解（意图/路由/理由）写回**入站那一行**——界面与审计都读它。缺列不阻断路由。
 * zx_20261110_1 B2: 增写 `intent_confidence`，理由尾缀**来源**（规则/模型）。老库缺新列时
 *   **降级回三列写入**——不能因为一个可选列把意图/路由/理由整行丢掉。
 */
function markInboundDecision(db: Database.Database, inboundId: string, decision: ImIntentDecision): void {
  const reason = withDecisionSource(decision);
  try {
    db.prepare(
      "UPDATE wa_im_conversations SET intent = ?, route = ?, route_reason = ?, intent_confidence = ? WHERE id = ? AND direction = 'inbound'",
    ).run(decision.intent, decision.route, reason, decision.confidence, inboundId);
  } catch {
    try {
      db.prepare(
        "UPDATE wa_im_conversations SET intent = ?, route = ?, route_reason = ? WHERE id = ? AND direction = 'inbound'",
      ).run(decision.intent, decision.route, reason, inboundId);
    } catch { /* 老库缺列：理解结果仍已用于路由，只是这一行记不下 */ }
  }
}

/** zx_20261108_1 B3: 命中了上下文分支（偏好/编号/审批/命令）时也留一条路由，理由说清是谁认领的。 */
function markInboundRoute(db: Database.Database, inboundId: string, route: ImRoute, reason: string): void {
  try {
    db.prepare(
      "UPDATE wa_im_conversations SET route = ?, route_reason = ? WHERE id = ? AND direction = 'inbound'",
    ).run(route, reason, inboundId);
  } catch { /* 同上：缺列不阻断 */ }
}

/** zx_20261108_1 B3: 建单/启动成功后把任务回写到入站行（"这句话最后落到了哪张任务上"）。 */
function linkInboundTask(db: Database.Database, inboundId: string | undefined, taskId: string | undefined): void {
  if (!inboundId || !taskId) return;
  try {
    db.prepare("UPDATE wa_im_conversations SET task_id = ? WHERE id = ? AND direction = 'inbound'").run(taskId, inboundId);
  } catch { /* 缺列/缺行不阻断主流程 */ }
}

// 风暴判定（阈值/`StormState`/`stormVerdict`/`STORM_NOTICE`）已搬入 `core/im-storm-guard.ts`（zx_20261003 M9）。
// 本文件只留**按用户记状态**的 `stormTracker`——那是调用方职责，不是纯判定的一部分。

const stormTracker = new Map<string, StormState>();

// ====== 审批队列（ask_user） ======

interface PendingApproval {
  taskId: string;
  projectId: string;
  question: string;
  options?: string;
  createdAt: number;
}

// key = "channelType:fromUser"
const pendingApprovals = new Map<string, PendingApproval[]>();

// A4: 已消费审批缓存（防微信重投重复恢复任务），key = "consumed:channel:from:taskId" → timestamp
const consumedApprovalCache = new Map<string, number>();
const MAX_CONSUMED_CACHE_SIZE = 200;
function addConsumedApproval(key: string): void {
  if (consumedApprovalCache.size >= MAX_CONSUMED_CACHE_SIZE) {
    const entries = [...consumedApprovalCache.entries()].sort((a, b) => a[1] - b[1]);
    for (let i = 0; i < 50 && i < entries.length; i++) consumedApprovalCache.delete(entries[i]![0]);
  }
  consumedApprovalCache.set(key, Date.now());
}
function isConsumedApproval(key: string): boolean {
  const ts = consumedApprovalCache.get(key);
  if (!ts) return false;
  if (Date.now() - ts > 120_000) { consumedApprovalCache.delete(key); return false; }
  return true;
}
// 定期清理过期缓存
setInterval(() => {
  const cutoff = Date.now() - 120_000;
  for (const [k, ts] of consumedApprovalCache) { if (ts < cutoff) consumedApprovalCache.delete(k); }
  // A7: 清理过期的项目选择候选
  const now = Date.now();
  for (const [k, sel] of pendingProjectSelections) { if (sel.expiresAt < now) pendingProjectSelections.delete(k); }
  // zx_20261110_1 B2: 过期未确认的意图按**放弃**处理并留痕（问题在，但没人答）。
  // zx_20261217_2 S2: 定时草稿（kind='schedule'）**不在这里直接丢**——清理草稿行需要 ctx.db，
  //   由 `sweepExpiredScheduleDrafts`（每条入站消息前）与 `handleIntentConfirmation`（本会话下一句话）负责；
  //   若在这里只删内存不删库，`wa_schedules` 会留行孤儿草稿。
  for (const [k, p] of pendingIntentConfirmations) {
    if (p.expiresAt < now && p.kind !== 'schedule') {
      pendingIntentConfirmations.delete(k);
      imLogger.info({ key: k, kind: p.kind, summary: p.summary }, '[IMRouter] 待确认意图超时未答复——按放弃处理');
    }
  }
  // zx_20261112_1 B3「答」: 任务候选澄清同族清理（过期即作废，用户下一条按新消息处理）。
  for (const [k, p] of pendingTaskDisambiguations) {
    if (p.expiresAt < now) pendingTaskDisambiguations.delete(k);
  }
}, 60_000).unref?.();

// zx_20261110_1 B2: 中置信模型判定（建单/启动）的待确认项，key = "channelType:fromUser"。
//   与项目编号候选同样的"按键+过期"，但 TTL 30 分钟（见 core/im-intent-confirmation.ts）。
const pendingIntentConfirmations = new Map<string, PendingIntentConfirmation>();

// zx_20261112_1 B3「答」: 暂停/继续的**任务候选澄清**，key = "channelType:fromUser"，TTL 5 分钟。
//   与项目候选/意图确认各自独立：那是"选项目"，这是"选任务"，过期时间与失败回执都不同。
const pendingTaskDisambiguations = new Map<string, PendingTaskDisambiguation>();

// zx_20261111_3「证」: 最近一次**通过 IM 创建**的任务（撤销窗 10 分钟），key = "channelType:fromUser"。
//   只记一条：撤销的语义是"刚才那条错了"，不是"回滚这个人的全部历史"。
const lastCreatedImTask = new Map<string, UndoEntry>();

/**
 * 「撤销 / 撤回」——命中即认领，返回 `true`（调用方不再往下走）。
 *
 * 只撤**还没开跑**的（`pending` / `paused`）：先清掉排队作业再归档（`archived` 是终态，
 *  引擎不会再拉起它；`pending` 的任务若只清作业不归档，下一拍调度还会重派）。
 * 已在跑的**如实拒绝**并指路（不在这里做强杀——那是任务详情的"停止"职责）。
 */
async function handleUndo(ctx: ImContext, toUser: string, text: string): Promise<boolean> {
  if (!UNDO_COMMAND_RE.test(text)) return false;
  const key = `${ctx.channelType}:${toUser}`;
  const verdict = decideUndo(lastCreatedImTask.get(key), Date.now());
  if (!verdict.ok) {
    if (verdict.reason === 'expired') lastCreatedImTask.delete(key);
    await ctx.sendReply(toUser, undoRefusalText(verdict.reason));
    return true;
  }
  const row = ctx.db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(verdict.taskId) as { status?: string } | undefined;
  if (!row) {
    lastCreatedImTask.delete(key);
    await ctx.sendReply(toUser, undoRefusalText('gone'));
    return true;
  }
  const st = String(row.status ?? '');
  if (st !== 'pending' && st !== 'paused') {
    await ctx.sendReply(toUser, undoRefusalText('running'));
    return true;
  }
  try {
    cleanupTaskExecutionJobs(ctx.db, verdict.taskId);
    const r = archiveTask(ctx.db, { taskId: verdict.taskId, reason: 'IM 撤销（创建后 10 分钟内）', expectStatus: st });
    lastCreatedImTask.delete(key);
    if (r.rejected) {
      imLogger.warn({ taskId: verdict.taskId, code: r.rejected.code }, '[IMRouter] 撤销被归档闸拒绝');
      await ctx.sendReply(toUser, `没有撤销：${r.rejected.message}`);
      return true;
    }
    await ctx.sendReply(toUser, '已撤销刚才创建的任务（已归档，不再执行）。');
  } catch (err) {
    imLogger.error({ error: (err as Error).message, taskId: verdict.taskId }, '[IMRouter] 撤销失败');
    await ctx.sendReply(toUser, '撤销失败，请稍后重试。');
  }
  return true;
}

// ====== zx_20261112_1 B3「答」: 暂停 / 继续 ======

/** 对**已判定合法**的任务执行暂停/继续——状态合法性已由 core 判过，这里只落动作与回执。 */
async function executeTaskAction(
  ctx: ImContext, toUser: string, action: TaskAction, taskId: string, inboundId?: string,
): Promise<void> {
  const row = getTaskRow(ctx.db, taskId);
  if (!row) { await ctx.sendReply(toUser, '这条任务已经不在了。'); return; }
  const refusal = action === 'pause' ? pauseRefusal(row.status) : resumeRefusal(row.status);
  if (refusal) { await ctx.sendReply(toUser, `「${row.title.slice(0, 40)}」${refusal}`); return; }

  if (action === 'pause') {
    // 与 GUI「暂停」同一序列（`task:updateStatus`）：先作废残留作业 → 唯一写入口 `pauseTask` → 在途则断。
    //   顺序不可换：先置 paused 再 abort，执行体的 catch 才认得出这是"中断"而非"失败"。
    supersedeExecutionJobs(ctx.db, taskId, 'superseded_by_pause');
    const inFlight = ['running', 'executing', 'preparing', 'planning'].includes(row.status);
    pauseTask(ctx.db, { taskId, reason: PAUSE_REASON_USER_INTERRUPT });
    const aborted = inFlight ? abortTaskRun(taskId, '被 IM 暂停中断') : false;
    linkInboundTask(ctx.db, inboundId, taskId);
    await ctx.sendReply(toUser, pausedText(row.title, aborted));
    return;
  }

  resumeWithQuota(ctx.db, taskId);
  enqueueJob(ctx.db, 'resume-ai-task', { taskId, source: 'im', channel: ctx.channelType, externalUser: toUser, initiator: 'user' });
  linkInboundTask(ctx.db, inboundId, taskId);
  await ctx.sendReply(toUser, resumedText(row.title));
}

/**
 * 「暂停/继续 + 任务名」：0 命中列最近活跃任务，1 命中直接执行，多命中列编号并暂存 5 分钟。
 * ⚠ 0 命中**不暂存编号选择**——用户没指名，不能把"随便挑一个"变成默认动作。
 */
async function handleTaskPauseResume(ctx: ImContext, fromUser: string, msgText: string, inboundId?: string): Promise<boolean> {
  const parsed = parseTaskPauseResume(msgText);
  if (!parsed) return false;
  const { action, query } = parsed;
  const claim = resolveProjectForUser(ctx.db, { externalUser: fromUser, channelType: ctx.channelType });
  const projectId = claim?.id ?? null;
  const rows = findActiveTasks(ctx.db, { projectId, query });
  if (rows.length === 0) {
    const recent = query ? findActiveTasks(ctx.db, { projectId, query: '' }) : [];
    await ctx.sendReply(fromUser, noMatchText(action, query, recent));
    return true;
  }
  if (rows.length === 1) {
    await executeTaskAction(ctx, fromUser, action, rows[0]!.id, inboundId);
    return true;
  }
  pendingTaskDisambiguations.set(`${ctx.channelType}:${fromUser}`, buildDisambiguation(action, rows.map((r) => r.id)));
  await ctx.sendReply(fromUser, disambiguationPrompt(action, rows));
  return true;
}

/** 候选澄清的编号答复：纯数字且在范围内才执行；其他文本作废并按新消息处理（不静默吞指令）。 */
async function handleTaskDisambiguation(ctx: ImContext, fromUser: string, msgText: string, inboundId?: string): Promise<boolean> {
  const key = `${ctx.channelType}:${fromUser}`;
  const pending = pendingTaskDisambiguations.get(key);
  if (!pending) return false;
  if (isDisambiguationExpired(pending)) {
    pendingTaskDisambiguations.delete(key);
    if (/^\d{1,2}$/.test(msgText.trim())) {
      await ctx.sendReply(fromUser, expiredDisambiguationText(pending.action));
      return true;
    }
    return false;
  }
  const taskId = pickDisambiguation(pending, msgText);
  pendingTaskDisambiguations.delete(key);
  if (!taskId) return false;
  await executeTaskAction(ctx, fromUser, pending.action, taskId, inboundId);
  return true;
}

// A7: 待选项目列表（@项目名歧义后暂存，供编号回复选择），key = "channelType:fromUser"
interface PendingProjectSelection {
  projects: Array<{ id: string; name: string }>;
  taskText: string;
  expiresAt: number;
  /** zx_20261115_2 M2：追问项目编号前已解析到的 `@岗位`——回编号时不得丢（旧行为落成空串）。 */
  positionId?: string;
}
const pendingProjectSelections = new Map<string, PendingProjectSelection>();

/**
 * zx_20261115_4 M2「岗」：待选岗位（项目里绑了 ≥2 个启用岗位、消息又没 @岗位 时追问一次）。
 * key 与项目选择同形（"channelType:fromUser"）——**同一用户同一时刻只会有一个待答问题**，
 * 所以设项目选择时清岗位选择（同理反之），不做两套并存的歧义裁决。
 */
interface PendingPositionSelection {
  projectId: string;
  projectName: string;
  taskText: string;
  /** 编号 1..N 对应 `options[i-1]`；`0` = 直接派（不指派岗位）。 */
  options: Array<{ id: string; name: string }>;
  expiresAt: number;
  /** 追问前已解析到的 `@岗位`（为空——本支只在没有岗位时才问）。 */
  positionId?: string;
}
const pendingPositionSelections = new Map<string, PendingPositionSelection>();

export function registerPendingApproval(channel: string, fromUser: string, approval: PendingApproval): void {
  const key = `${channel}:${fromUser}`;
  const list = pendingApprovals.get(key) || [];
  // 同任务去重
  if (!list.some(a => a.taskId === approval.taskId)) {
    list.push(approval);
  }
  pendingApprovals.set(key, list);
  // 5 分钟超时自动清理
  setTimeout(() => {
    const current = pendingApprovals.get(key);
    if (current) {
      const filtered = current.filter(a => a.taskId !== approval.taskId);
      if (filtered.length === 0) pendingApprovals.delete(key);
      else pendingApprovals.set(key, filtered);
    }
  }, 5 * 60 * 1000);
}

/** 启动恢复：重建 pendingImApprovals（扫描 paused/failed + [等待用户输入]，1h内） */
export function rebuildPendingApprovalsOnStartup(db: Database.Database): void {
  try {
    const tasks = db.prepare(
      "SELECT DISTINCT t.id, t.project_id, t.context_json FROM wa_tasks t JOIN wa_task_conversations c ON c.task_id = t.id WHERE t.status IN ('paused','failed') AND c.content LIKE '%等待用户输入%' AND datetime(t.updated_at) > datetime('now', '-1 hour')"
    ).all() as Array<{ id: string; project_id: string; context_json: string }>;
    for (const t of tasks) {
      try {
        const ctxJson = JSON.parse(t.context_json || '{}');
        const channel = (ctxJson.channel as string) || '';
        const externalUser = (ctxJson.externalUser as string) || '';
        if (!channel || !externalUser) continue;
        const lastAsk = db.prepare("SELECT content FROM wa_task_conversations WHERE task_id = ? AND content LIKE '%等待用户输入%' ORDER BY created_at DESC LIMIT 1").get(t.id) as { content: string } | undefined;
        if (!lastAsk) continue;
        const question = lastAsk.content.replace('[等待用户输入] ', '').split(' [选项:')[0] || '请回复确认';
        const opts = parseOptions(lastAsk.content);
        registerPendingApproval(channel, externalUser, { taskId: t.id, projectId: t.project_id, question, options: opts.length ? formatOptions(opts) : undefined, createdAt: Date.now() });
        console.log(`[IMRouter] 启动恢复审批: task=${t.id.slice(0, 8)} channel=${channel}`);
      } catch {}
    }
    console.log(`[IMRouter] 启动恢复审批队列完成 (恢复 ${tasks.length} 个待审批任务)`);
  } catch {}
}

// ====== 审批回退：DB 扫描（内存队列失效/丢失时）======

/**
 * 审批回退时间窗。内存队列无 TTL，启动恢复的视界是 1h；取 2h 覆盖之并留余量。
 * 此前回退无维度亦无时间下界 ⇒ 数周前的暂停任务仍会被一句裸「是」复活。
 */
const APPROVAL_FALLBACK_WINDOW = '-2 hours';

/**
 * 本渠道+本用户、时间窗内的待审批候选（确有 `[等待用户输入]` 者）。
 * 候选集是「这条回复指向谁」的唯一范围——范围外一律不认。
 */
function listApprovalCandidates(db: Database.Database, channelType: string, fromUser: string): Array<{ id: string; project_id: string }> {
  return db.prepare(
    `SELECT DISTINCT t.id, t.project_id FROM wa_tasks t
       JOIN wa_task_conversations c ON c.task_id = t.id
      WHERE t.status IN ('paused','failed')
        AND c.content LIKE '%等待用户输入%'
        AND json_extract(t.context_json,'$.channel') = ?
        AND json_extract(t.context_json,'$.externalUser') = ?
        AND datetime(t.updated_at) > datetime('now', ?)
      ORDER BY datetime(t.updated_at) DESC LIMIT 10`
  ).all(channelType, fromUser, APPROVAL_FALLBACK_WINDOW) as Array<{ id: string; project_id: string }>;
}

/** 该任务最近一条「等待用户输入」所带的选项（无则空数组） */
function optionsOfLastAsk(db: Database.Database, taskId: string): string[] {
  const lastAsk = db.prepare(
    "SELECT content FROM wa_task_conversations WHERE task_id = ? AND content LIKE '%等待用户输入%' ORDER BY created_at DESC LIMIT 1"
  ).get(taskId) as { content: string } | undefined;
  return lastAsk ? parseOptions(lastAsk.content) : [];
}

type DbApprovalResolution =
  | { kind: 'hit'; taskId: string; projectId: string; reply: ApprovalReply }
  | { kind: 'ambiguous'; count: number }
  | { kind: 'none' };

/**
 * 把一条回复解析到候选集内的某个待审批任务。队列路径与回退路径同用 matchApprovalReply：
 * 选项文本/编号能唯一定位则用之；否则「是/否」须候选唯一才生效。歧义不猜。
 */
function resolveDbApproval(db: Database.Database, msgText: string, channelType: string, fromUser: string): DbApprovalResolution {
  try {
    const cands = listApprovalCandidates(db, channelType, fromUser);
    if (cands.length === 0) return { kind: 'none' };

    const hits: Array<{ id: string; project_id: string; reply: ApprovalReply }> = [];
    for (const t of cands) {
      const reply = matchApprovalReply(optionsOfLastAsk(db, t.id), msgText, { multiSelect: taskAwaitingMultiSelect(db, t.id) });
      if (reply && (reply.kind === 'option' || reply.kind === 'multi')) hits.push({ id: t.id, project_id: t.project_id, reply });
    }
    if (hits.length === 1) { const h = hits[0]!; return { kind: 'hit', taskId: h.id, projectId: h.project_id, reply: h.reply }; }
    if (hits.length > 1) return { kind: 'ambiguous', count: hits.length };

    const reply = matchApprovalReply([], msgText);
    if (!reply) return { kind: 'none' };              // 自由回复，不属审批，交给下游
    if (cands.length !== 1) return { kind: 'ambiguous', count: cands.length };
    const t = cands[0]!;
    return { kind: 'hit', taskId: t.id, projectId: t.project_id, reply };
  } catch { return { kind: 'none' }; }
}

// ====== zx_20261220_3 S6：任务级审批候选视图 / 多选支持 ======

/** 读取任务 awaiting_input.multiSelect（缺省 false；坏 JSON 不抛）。 */
function taskAwaitingMultiSelect(db: Database.Database, taskId: string): boolean {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
    const c = JSON.parse(row?.context_json || '{}') as { awaiting_input?: { multiSelect?: unknown } };
    return c.awaiting_input?.multiSelect === true;
  } catch { return false; }
}

interface PendingApprovalView {
  id: string; projectId: string; title: string; question: string; options: string[];
}

/** 本渠道+本用户待审批候选视图（标题/问题/选项——与 listApprovalCandidates 同一窗口同一排序）。 */
function listPendingApprovalViews(db: Database.Database, channelType: string, fromUser: string): PendingApprovalView[] {
  return listApprovalCandidates(db, channelType, fromUser).map((t) => {
    const title = (db.prepare('SELECT title FROM wa_tasks WHERE id = ?').get(t.id) as { title?: string } | undefined)?.title || t.id.slice(0, 8);
    const lastAsk = db.prepare(
      "SELECT content FROM wa_task_conversations WHERE task_id = ? AND content LIKE '%等待用户输入%' ORDER BY created_at DESC, rowid DESC LIMIT 1",
    ).get(t.id) as { content?: string } | undefined;
    const raw = String(lastAsk?.content ?? '').trim();
    const question = raw.replace(/^\[等待用户输入\]\s*/, '').replace(/\s*\[选项:[^\]]*\]$/, '').replace(/\n建议：[\s\S]*$/, '').trim() || '（待回复）';
    return { id: t.id, projectId: t.project_id, title, question, options: optionsOfLastAsk(db, t.id) };
  });
}

function formatPendingApprovalViews(items: readonly PendingApprovalView[]): string {
  return items.map((v, i) => {
    const opt = v.options.length ? ` [选项: ${formatOptions(v.options)}]` : '';
    return `${i + 1}. [${v.id.slice(0, 8)}] 「${clipText(v.title, 32)}」 [${taskStatusWord('paused')}]：${clipText(v.question, 60)}${opt}`;
  }).join('\n');
}

/** 选项文本（多选 → 以 " + " 连接；单选/确认沿用原文本）。 */
function approvalReplyValue(reply: ApprovalReply, msgText: string): string {
  return reply.kind === 'multi' ? reply.selections.map((s) => s.text).join(' + ') : msgText;
}

/** 把一条已判定的审批回复落到指定任务（恢复/入队/回执）——待审批列表与 审批 命令共用。 */
function applyDbApprovalReply(
  ctx: ImContext, fromUser: string, taskId: string, projectId: string, reply: ApprovalReply, msgText: string,
): boolean {
  try {
    const s = (ctx.db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(taskId) as { status: string } | undefined)?.status;
    if (s !== 'paused' && s !== 'failed') { void ctx.sendReply(fromUser, '任务状态已变更，无需确认。'); return true; }
    if (reply.kind === 'reject') { void ctx.sendReply(fromUser, '已取消，任务将继续等待。'); return true; }
    const isOption = reply.kind === 'option' || reply.kind === 'multi';
    const value = approvalReplyValue(reply, msgText);
    const marker = isOption ? `[用户选择: ${value}]` : '[用户确认执行]';
    ctx.db.prepare("DELETE FROM wa_task_conversations WHERE task_id = ? AND role = 'system' AND content LIKE '[等待用户输入]%'").run(taskId);
    ctx.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'user', ?, 0, datetime('now'))").run(crypto.randomUUID(), taskId, marker);
    resumeWithQuota(ctx.db, taskId, { answer: { source: 'im', decision: isOption ? 'option' : 'confirm', ...(isOption ? { value } : {}) } });
    enqueueJob(ctx.db, 'resume-ai-task', { taskId, projectId, message: marker, initiator: 'user' });
    void ctx.sendReply(fromUser, '收到回复，正在恢复任务...');
    return true;
  } catch { return false; }
}

function checkPendingApproval(ctx: ImContext, fromUser: string, msgText: string): boolean {
  const key = `${ctx.channelType}:${fromUser}`;
  const list = pendingApprovals.get(key);
  if (!list || list.length === 0) return false;

  // LIFO: 取最后一个
  const approval = list[list.length - 1]!;
  const reply = matchApprovalReply(approval.options ? parseOptions(approval.options) : [], msgText, {
    multiSelect: taskAwaitingMultiSelect(ctx.db, approval.taskId),
  });
  if (!reply) return false;
  const isConfirm = reply.kind === 'confirm';
  const isReject = reply.kind === 'reject';
  const isOptionMatch = reply.kind === 'option' || reply.kind === 'multi';
  const accepts = isConfirm || isOptionMatch;

  // A4: 已消费缓存检查（防微信重投"是"重复恢复）
  const consumedKey = `consumed:${key}:${approval.taskId}`;
  if (isConfirm && isConsumedApproval(consumedKey)) { console.log('[IMRouter] 审批已消费，跳过重投'); return true; }

  // A3: isTaskApprovable 校验——最新审批不可用则弹出失效项并尝试下一项
  // 编号/选项匹配同样要校验：失效项若照吃不误，用户对「真正还在暂停的那个任务」的回复
  // 会被静默吞掉，回退路径（M1-1/M1-2 的全部意义）再无机会认领它。
  if (accepts) {
    const s = (ctx.db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(approval.taskId) as { status: string } | undefined)?.status;
    if (s !== 'paused' && s !== 'failed') {
      list.splice(list.length - 1, 1);
      if (list.length === 0) pendingApprovals.delete(key);
      if (list.length > 0) {
        void ctx.sendReply(fromUser, '该审批已失效，还有待审批项，请重新确认。');
        return checkPendingApproval(ctx, fromUser, msgText);
      }
      // 队列已空 ⇒ 本条回复不属于内存队列（它指向别处的任务）：交回退路径按真库裁定，
      // 不当「已消费」吞下，也不虚报「审批已失效」——谁认领得起、由真库说了算。
      return false;
    }
  }

  // 清理
  const idx = list.indexOf(approval);
  if (idx >= 0) list.splice(idx, 1);
  if (list.length === 0) pendingApprovals.delete(key);

  if (accepts) {
    // A4: 记录已消费缓存
    if (isConfirm) addConsumedApproval(consumedKey);
    // 用户确认 → 恢复任务
    const { db } = ctx;
    const task = db.prepare('SELECT id, title, status FROM wa_tasks WHERE id = ?').get(approval.taskId) as { id: string; title: string; status: string } | undefined;
    if (task && (task.status === 'paused' || task.status === 'failed')) {
      // 记录用户确认消息
      const replyValue = approvalReplyValue(reply, msgText);
      const confirmMsg = isOptionMatch ? `[用户选择: ${replyValue}]` : '[用户确认执行]';
      db.prepare(
        "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'user', ?, 0, datetime('now'))"
      ).run(crypto.randomUUID(), task.id, confirmMsg);
      // zx_20260910_3 M2d-a: IM 确认＝人工介入 → 恢复并返还目标偏离额度（此前只置 pending，额度不返还）
      // zx_20260915 P0-5(b): 审批确认＝对「待审批提问」的**答复** → 落 answer 账（source='im'）。
      //   IM 通路刻意不调 settlePause（其判重/waiting 标记语义是为 GUI 定的，见 pause-settlement.ts:113），
      //   故答复账在此另挂一次——这是"两条用户提交真源各挂一次"的第二个落点，不是把 7 个调用点各抄一遍。
      resumeWithQuota(db, task.id, { answer: { source: 'im', decision: isOptionMatch ? 'option' : 'confirm', ...(isOptionMatch ? { value: replyValue } : {}) } });
      // 入队恢复执行（P0-5(c): 人发起 ⇒ 显式 'user'，否则会被缺省 'system' 当成系统自恢复）
      enqueueJob(db, 'resume-ai-task', { taskId: task.id, projectId: approval.projectId, message: confirmMsg, initiator: 'user' });
      void ctx.sendReply(fromUser, `✅ 已确认，任务「${task.title}」继续执行。`);
    } else {
      void ctx.sendReply(fromUser, `任务状态已变更，无需确认。`);
    }
    return true;
  }

  if (isReject) {
    void ctx.sendReply(fromUser, '已取消，任务将继续等待。');
    return true;
  }

  return false;
}

/**
 * A5: 审批回退（内存队列失效/丢失时）。判定与队列路径同源（matchApprovalReply），
 * 标记亦同形（`[用户确认执行]` / `[用户选择: …]`），使事件流不因「走了哪条路」而分歧。
 * 歧义（多个候选）时如实询问编号，不再静默穿到自由回复去猜。
 */
/**
 * zx_20261222_1 W2（M-19）：当前活跃项目里是否存在「整句匹配」的项目自配 IM 命令。
 * 命中 ⇒ 路由层在审批答复之前先把规范命令交给 `tryImCommand`（命令词不会因恰好是某选项子串被吞）。
 */
function hasExactProjectImCommand(db: Database.Database, msgText: string): boolean {
  try {
    const projects = db.prepare("SELECT context_json FROM wa_projects WHERE status = 'active'").all() as Array<{ context_json?: string | null }>;
    for (const p of projects) {
      let c: Record<string, unknown> = {};
      try { c = JSON.parse(p.context_json || '{}'); } catch { continue; }
      const im = c.im_commands as Record<string, { script?: string }> | undefined;
      if (matchProjectImCommandKeyword(im, msgText)) return true;
    }
  } catch { /* 读不到项目表 ⇒ 不抢先（退回原次序） */ }
  return false;
}

function checkDbApprovalFallback(ctx: ImContext, fromUser: string, msgText: string): boolean {
  const r = resolveDbApproval(ctx.db, msgText, ctx.channelType, fromUser);
  if (r.kind === 'none') return false;
  if (r.kind === 'ambiguous') {
    const views = listPendingApprovalViews(ctx.db, ctx.channelType, fromUser);
    void ctx.sendReply(fromUser, `有 ${r.count} 个待审批任务，请回复「审批 <序号或短码> <选项>」指定要处理的那一个：\n${formatPendingApprovalViews(views)}`);
    return true;
  }
  const s = (ctx.db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(r.taskId) as { status: string } | undefined)?.status;
  if (s !== 'paused' && s !== 'failed') return false;

  if (r.reply.kind === 'reject') {
    void ctx.sendReply(fromUser, '已取消，任务将继续等待。');
    return true;
  }

  const isOption = r.reply.kind === 'option' || r.reply.kind === 'multi';
  const value = approvalReplyValue(r.reply, msgText);
  const marker = isOption ? `[用户选择: ${value}]` : '[用户确认执行]';
  ctx.db.prepare("DELETE FROM wa_task_conversations WHERE task_id = ? AND role = 'system' AND content LIKE '[等待用户输入]%'").run(r.taskId);
  ctx.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'user', ?, 0, datetime('now'))").run(crypto.randomUUID(), r.taskId, marker);
  // zx_20260910_3 M2d-a: IM 选项批准＝人工介入 → 恢复并返还目标偏离额度
  // zx_20260915 P0-5(b)(c): 同上——选项批准＝答复（'im'）；本次恢复人发起（'user'）
  resumeWithQuota(ctx.db, r.taskId, { answer: { source: 'im', decision: isOption ? 'option' : 'confirm', ...(isOption ? { value } : {}) } });
  enqueueJob(ctx.db, 'resume-ai-task', { taskId: r.taskId, projectId: r.projectId, message: marker, initiator: 'user' });
  void ctx.sendReply(fromUser, `收到回复，正在恢复任务...`);
  return true;
}

// ====== 正则关键词 ======

// zx_20260924_1 M1（柏拉图·各司其职）: `START_REGEX` / `QUERY_REGEX` / `HELP_REGEX` / `CREATE_REGEX`
//   四条谓词**已迁入** `services/im-commands.ts`——那里是「名字 + 示例文案 + 匹配谓词」的**唯一真源**，
//   帮助文案（`handleHelp`）与路由判定（本文件各步）从此读**同一份**，结构上不可能再漂
//   （此前是两份手抄：帮助写「记住：…」而谓词不认，用户照帮助输入会落成建任务）。
//   迁走的是**定义**，用法一字未改（仍是 `START_REGEX.test(msgText)` 这种形状）。

// 指令类消息（不会被路由为Agent回复）
const COMMAND_LIKE_REGEX = /^(开始|启动|执行|运行|暂停|停下|继续|恢复|取消|撤销|撤回|先别|别|不要|请|创建|新建|查看|查询|进展|状态|情况|[?？]|run|start|go|status|list|help|帮助|\d+$)/i;

/**
 * zx_20261112_2 B2：**模型补漏试过但失败**时的回话——与「没听懂」分开说。
 * 两者对用户的意义不同：前者等服务恢复再发一次即可，后者要把话说清楚。
 */
export const LLM_UNAVAILABLE_TEXT =
  '理解服务暂时不可用（取不到可用模型或请求失败），这条我没动——没有建任务。请稍后重发，或直接用「创建任务+标题」。';

/**
 * 可恢复（paused/failed）任务清单的唯一真源——「列出编号」与「按编号选择」必须是同一份。
 * 此前展示侧 `LIMIT 5` 无排序、选择侧 `LIMIT 10 ORDER BY priority DESC, updated_at DESC`，
 * 两处各写各的：用户看到第 2 项、按下 2 恢复的却是另一项。
 * 维度与 handleAgentReply 同源：本渠道+本用户；无 externalUser 的（GUI 建的）保持可恢复——
 * 真库 150 条里 149 条无 externalUser，若一并排除等于 IM 侧再也恢复不了任何 GUI 任务。
 */
const RESUMABLE_LIST_LIMIT = 10;
const RESUMABLE_WINDOW = '-7 days';
function listResumableTasks(db: Database.Database, channelType: string, fromUser: string, limit = RESUMABLE_LIST_LIMIT): Array<{ id: string; title: string }> {
  return db.prepare(
    `SELECT id, title FROM wa_tasks
      WHERE status IN ('paused','failed')
        AND (json_extract(context_json,'$.externalUser') = ? OR json_extract(context_json,'$.externalUser') IS NULL)
        AND datetime(updated_at) > datetime('now', ?)
      ORDER BY priority DESC, datetime(updated_at) DESC LIMIT ?`
  ).all(fromUser, RESUMABLE_WINDOW, limit) as Array<{ id: string; title: string }>;
}

/** 编号选择：纯数字消息 → 优先项目选择(A7)，否则选择暂停任务列表中的第N个 */
function handleNumberSelection(ctx: ImContext, fromUser: string, msgText: string, inboundId?: string): boolean {
  const num = parseInt(msgText, 10);
  const { db } = ctx;

  // zx_20261115_4 M2「岗」：先处理**岗位追问**的编号（`0` = 直接派，故这一步在 1..20 的闸之前）。
  {
    const posKey = `${ctx.channelType}:${fromUser}`;
    const pendingPos = pendingPositionSelections.get(posKey);
    if (pendingPos) {
      if (pendingPos.expiresAt <= Date.now()) {
        pendingPositionSelections.delete(posKey);
      } else if (/^\d{1,2}$/.test(msgText.trim())) {
        const inRange = num === 0 || (num >= 1 && num <= pendingPos.options.length);
        if (!inRange) {
          void ctx.sendReply(fromUser, `编号超出范围：请回 1–${pendingPos.options.length}，或回 0 直接派（不指派岗位）。`);
          return true;
        }
        pendingPositionSelections.delete(posKey);
        const picked = num === 0 ? null : pendingPos.options[num - 1]!;
        // 标题切分与建单主路**同一把尺**（`splitTaskInput`），不在这里手写第二份。
        const title = splitTaskInput(pendingPos.taskText.replace(/@\S+/g, '')).title.slice(0, 50) || '来自IM渠道的任务';
        const taskId = crypto.randomUUID();
        db.prepare('INSERT INTO wa_tasks (id, project_id, title, description, priority, status, position_id, context_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(taskId, pendingPos.projectId, title, pendingPos.taskText, 1, 'pending', picked?.id ?? '', JSON.stringify({
            source: 'im', channel: ctx.channelType, externalUser: fromUser,
            position_source: picked ? 'explicit' : 'none',
          }));
        enqueueJob(db, 'ai-task', { taskId, projectId: pendingPos.projectId, source: 'im', channel: ctx.channelType, externalUser: fromUser });
        linkInboundTask(db, inboundId, taskId);
        void ctx.sendReply(fromUser, picked
          ? `已选择岗位「${picked.name}」，任务「${title.slice(0, 20)}」已创建并自动执行。`
          : `已按「直接派（不指派岗位）」创建任务「${title.slice(0, 20)}」，已自动执行。不指派也能干活，只是这单不会沉淀岗位经验。`);
        return true;
      } else {
        // 用户没说编号而是在讲别的事 ⇒ 清掉这次追问（不挂 5 分钟挡路），让后面的路由照常处理。
        pendingPositionSelections.delete(posKey);
      }
    }
  }

  if (isNaN(num) || num < 1 || num > 20) return false;
  if (!/^\d{1,2}$/.test(msgText.trim())) return false; // 纯1-2位数字


  // A7: 优先处理项目编号选择（bot询问"请回复编号选择目标项目"后的回复）
  const selKey = `${ctx.channelType}:${fromUser}`;
  const pendingSel = pendingProjectSelections.get(selKey);
  if (pendingSel && pendingSel.expiresAt > Date.now()) {
    pendingProjectSelections.delete(selKey);
    if (num <= pendingSel.projects.length) {
      const proj = pendingSel.projects[num - 1]!;
      // zx_20261112_2 B2：标题切分**不再手写第二条脚手架正则**（旧的那条同样把 `创建一个任务：…` 切错）——
      //   与建单主路共用 `splitTaskInput`。
      const title = splitTaskInput(pendingSel.taskText.replace(/@\S+/g, '')).title.slice(0, 50) || '来自IM渠道的任务';
      const taskId = crypto.randomUUID();
      // zx_20261115_3 M4「传」：原文没 @岗位 时按项目默认（恰好一个启用岗位）指派——与主路同一派生。
      let selPositionId = pendingSel.positionId || '';
      let selPositionName = '';
      let selPositionSource: 'explicit' | 'project_default' | 'none' = selPositionId ? 'explicit' : 'none';
      if (!selPositionId && readBoolSetting(db as never, 'position.default_from_project')) {
        const def = defaultPositionForProject(db as never, proj.id);
        if (def) { selPositionId = def.id; selPositionName = def.name; selPositionSource = 'project_default'; }
      }
      db.prepare('INSERT INTO wa_tasks (id, project_id, title, description, priority, status, position_id, context_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(taskId, proj.id, title, pendingSel.taskText, 1, 'pending', selPositionId, JSON.stringify({
          source: 'im', channel: ctx.channelType, externalUser: fromUser,
          position_source: selPositionSource,
        }));
      enqueueJob(db, 'ai-task', { taskId, projectId: proj.id, source: 'im', channel: ctx.channelType, externalUser: fromUser });
      // zx_20261108_1 B3: 编号→建单也属于"这句话落到了哪张任务上"，回写入站行。
      linkInboundTask(db, inboundId, taskId);
      void ctx.sendReply(fromUser, `已选择「${proj.name}」，任务「${title.slice(0, 20)}」已创建并自动执行。${selPositionName ? `（按项目默认岗位 ${selPositionName}）` : ''}`);
      console.log(`[IMRouter] 编号选择→项目已定位: ${proj.name}`);
      return true;
    }
    // 编号超出范围 → 回落到任务选择逻辑
  }

  // M1-4: 本渠道本用户尚有待审批项、且这个编号确实命中其选项时让位——
  // 否则"恢复全局暂停任务"会先把编号消费掉，审批语义(记录选择/消费额度/回执)永不生效。
  // 仅在编号落在选项范围内时让位：范围外的数字仍按任务编号处理，不被静默吞掉。
  const approvalList = pendingApprovals.get(`${ctx.channelType}:${fromUser}`);
  if (approvalList && approvalList.length > 0) {
    const top = approvalList[approvalList.length - 1]!;
    const optReply = matchApprovalReply(top.options ? parseOptions(top.options) : [], msgText);
    if (optReply?.kind === 'option') return false;
  }

  const pausedTasks = listResumableTasks(db, ctx.channelType, fromUser);
  if (pausedTasks.length === 0 || num > pausedTasks.length) return false;

  const task = pausedTasks[num - 1]!;
  // zx_20260910_3 M2d-a: IM 编号启动＝人工介入 → 恢复并返还目标偏离额度
  // zx_20260915 P0-5(b): **不传 `answer`**——"启动"是对任务的动作，不是对某个悬置提问的答复（名实相符）。
  // P0-5(c): 但本次恢复确是人发起的 ⇒ 标 `initiator:'user'`（否则会被当成系统自恢复而误挂横幅）。
  resumeWithQuota(db, task.id);
  enqueueJob(db, 'resume-ai-task', { taskId: task.id, source: 'im', channel: ctx.channelType, externalUser: fromUser, initiator: 'user' });
  // zx_20261108_1 B3: 编号启动成功 ⇒ 回写任务归属。
  linkInboundTask(db, inboundId, task.id);
  void ctx.sendReply(fromUser, `✅ 已启动任务「${task.title}」`);
  return true;
}

/**
 * zx_20261110_1 B2: **中置信意图的确认答复**。
 *
 * 只有"上一条回话确实问过确认"时才认领（按键+TTL）。三种结局：
 *   1. 回复「确认」⇒ 按**原话**执行待确认的建单/启动（不是按「确认」二字）；
 *   2. 回复「取消」⇒ 丢弃，明确回「不会执行」；
 *   3. 回复别的内容 / 已过期 ⇒ 这一问**作废**，交回主流程按新消息处理——
 *      绝不静默吞掉用户的新指令（"没答确认"不等于"没说别的"）。
 */
async function handleIntentConfirmation(ctx: ImContext, fromUser: string, msgText: string, inboundId?: string): Promise<boolean> {
  const key = confirmationKey(ctx.channelType, fromUser);
  const pending = pendingIntentConfirmations.get(key);
  if (!pending) return false;

  if (pending.expiresAt <= Date.now()) {
    pendingIntentConfirmations.delete(key);
    imLogger.info({ channel: ctx.channelType, kind: pending.kind }, '[IMRouter] 待确认意图已过期——按放弃处理');
    // zx_20261217_2 S2：定时计划草稿超时 ⇒ 删草稿 + 留一条「已过期」说明（不静默）。
    if (pending.kind === 'schedule') {
      deleteScheduleQuietly(ctx.db, pending.scheduleId);
      if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', '定时计划草稿超时（30 分钟未确认）——已清理并说明');
      await ctx.sendReply(fromUser, scheduleExpiredText());
      // 「确认/取消」已被这一问收下（返回 true）；别的新消息照常向下处理（不吞用户的新指令）。
      return parseConfirmationReply(msgText) !== null;
    }
    return false;
  }

  const verdict = parseConfirmationReply(msgText);
  if (!verdict) {
    pendingIntentConfirmations.delete(key);
    imLogger.info({ channel: ctx.channelType, kind: pending.kind }, '[IMRouter] 未回复确认词——待确认意图作废，按新消息处理');
    // zx_20261217_2 S2：定时草稿没等到确认/取消就换了话题 ⇒ 草稿作废并删行（不留孤儿 enabled=0 行）。
    //   ⚠ 若新消息**本身又是在说定时计划**（用户把那句话重说了一遍），不删——留给 `handleScheduleIntent`
    //   走 dedupe_key 命中「已有相同计划（编号 …）」，而不是删一条再造一条（那会让"编号"漂移）。
    if (pending.kind === 'schedule' && !parseScheduleIntent(msgText, Date.now()).ok) {
      deleteScheduleQuietly(ctx.db, pending.scheduleId);
    }
    return false;
  }

  pendingIntentConfirmations.delete(key);

  // zx_20261217_2 S2：定时计划确认态（启用 / 取消删草稿 / 高危也不启用）。
  if (pending.kind === 'schedule') {
    return handleScheduleConfirmation(ctx, fromUser, pending, verdict, inboundId);
  }

  const action = pending.kind === 'create' ? '建单' : '启动';
  if (verdict === 'cancel') {
    if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', `回复「取消」——放弃待确认的${action}`);
    await ctx.sendReply(fromUser, '好的，已取消，不会执行。');
    return true;
  }

  if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', `回复「确认」——执行待确认的${action}`);
  if (pending.kind === 'create') await handleCreateTask(ctx, fromUser, pending.text, inboundId);
  else await handleStartTask(ctx, fromUser, pending.text, inboundId);
  return true;
}

// ─────────────────────────────────────────────────────────────
// zx_20261217_2 S2：IM 一句话建定时任务（解析 → 确认 → 启用）
// ─────────────────────────────────────────────────────────────

/** 删掉草稿行（失败不阻断回执；草稿本就是 enabled=0，不会被执行）。 */
function deleteScheduleQuietly(db: ImContext['db'], scheduleId?: string): void {
  if (!scheduleId) return;
  try {
    deleteSchedule(db as unknown as ScheduleDb, scheduleId);
  } catch (err) {
    imLogger.warn({ scheduleId, error: (err as Error).message }, '[IMRouter] 删除定时计划草稿失败');
  }
}

/**
 * 清掉**其它会话**上过期未确认的定时草稿（当前会话的 key 不动——留给 `handleIntentConfirmation`
 *   在用户下一句话时按「已过期」口径处理并回话）。每条入站消息前调用一次（廉价，只在有待确认项时工作）。
 */
function sweepExpiredScheduleDrafts(db: ImContext['db'], currentKey: string, now = Date.now()): void {
  for (const [k, p] of pendingIntentConfirmations) {
    if (k === currentKey) continue;
    if (p.kind !== 'schedule' || !p.scheduleId) continue;
    if (p.expiresAt > now) continue;
    pendingIntentConfirmations.delete(k);
    deleteScheduleQuietly(db, p.scheduleId);
    imLogger.info({ key: k, scheduleId: p.scheduleId }, '[IMRouter] 超时定时草稿已清理');
  }
}

/**
 * 定时计划确认态的「确认 / 取消」处理。
 *
 *   · 取消 ⇒ `deleteSchedule(id)`（草稿删行）；
 *   · 确认 ⇒ 先查 S1 `assessScheduleRisk`（**单一真源**）：高危 ⇒ **不启用**，回「已转授权台」口径
 *     （计划留在 enabled=0 草稿，授权台第四本账可见）；普通 ⇒ `toggleSchedule(id, true)`（next_run_at 重算为未来）。
 */
async function handleScheduleConfirmation(
  ctx: ImContext, fromUser: string, pending: PendingIntentConfirmation,
  verdict: 'confirm' | 'cancel', inboundId?: string,
): Promise<boolean> {
  const sdb = ctx.db as unknown as ScheduleDb;
  const sid = pending.scheduleId ?? '';
  const label = pending.scheduleLabel ?? '';
  const fallbackSummary = summarizeIntentText(pending.summary);

  if (verdict === 'cancel') {
    if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', '回复「取消」——删除待确认的定时计划草稿');
    if (sid) deleteScheduleQuietly(ctx.db, sid);
    await ctx.sendReply(fromUser, scheduleCancelledText());
    return true;
  }

  const row = sid ? getSchedule(sdb, sid) : null;
  if (!row) {
    if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', '回复「确认」——定时计划草稿已不存在（过期/已取消）');
    await ctx.sendReply(fromUser, '该定时计划草稿已不存在（可能已过期或已取消），请重新说一次。');
    return true;
  }

  // 高危：即使回复「确认」也不启用（判据只认 S1 `assessScheduleRisk`，不另写第二份词表）。
  const risk = assessScheduleRisk(row.prompt || pending.summary);
  if (risk.highRisk) {
    if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', '回复「确认」——高危定时计划不启用，转授权台');
    await ctx.sendReply(fromUser, scheduleHighRiskText({
      label: label || row.kind,
      summary: summarizeIntentText(row.prompt || pending.summary),
      riskLabels: risk.hits.map((h) => h.label),
      scheduleId: row.id,
    }));
    return true;
  }

  try {
    const enabled = toggleSchedule(sdb, sid, true, { now: new Date() });
    if (!enabled) {
      await ctx.sendReply(fromUser, '该定时计划草稿已不存在（可能已过期或已取消），请重新说一次。');
      return true;
    }
    if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', '回复「确认」——启用定时计划');
    await ctx.sendReply(fromUser, scheduleEnabledText({
      scheduleId: enabled.id,
      label: label || fallbackSummary,
      summary: summarizeIntentText(enabled.prompt),
      timezone: enabled.timezone,
      nextRunAt: enabled.next_run_at,
    }));
  } catch (err) {
    // 一次性时刻已过 / 其它输入非法：如实回因，不假装启用成功。
    const why = (err as Error)?.message || '启用失败';
    if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', `回复「确认」——启用被拒：${why.slice(0, 60)}`);
    await ctx.sendReply(fromUser, `⚠️ 定时计划未能启用：${why}`);
  }
  return true;
}

/**
 * zx_20261217_2 S2：IM 一句话建定时任务的入口。
 *
 * 返回 `true` = 这句话已认领（已回话并落状态）；返回 `false` = **无定时词**（不是定时意图），
 *   交回既有 `decideImIntent` 路由，不抢建单（「今天天气不错」「帮我写个报告」照旧走原路）。
 *
 * 状态机（判定在纯模块，本函数只执行判定结果）：
 *   解析成功 ⇒ `createSchedule(enabled:false)` 落草稿 ⇒ 回确认卡（时间/时区/摘要/next_run_at）；
 *   解析出复现词但缺钟点 ⇒ 回澄清卡（两候选，不默认 9:00）；
 *   高危 ⇒ 落草稿 + 回「已转授权台」（确认也不启用）；
 *   同 dedupe_key 已有 ⇒ 回「已有相同计划（编号 …）」，不重复建。
 */
async function handleScheduleIntent(
  ctx: ImContext, fromUser: string, text: string, inboundId?: string,
): Promise<boolean> {
  const now = Date.now();
  const parsed = parseScheduleIntent(text, now);

  if (!parsed.ok) {
    if (parsed.reason === 'no_schedule_word') return false; // 无定时词 ⇒ 交回既有路由
    const replyTxt =
      parsed.reason === 'missing_clock'
        ? `${parsed.clarify?.question ?? '请补一个钟点。'}${parsed.clarify ? `\n可选：${formatOptions(parsed.clarify.options)}` : ''}` // zx_20261217_2 S7：选项渲染走唯一形态 formatOptions（rr_zx_20260911_2 钉：不得各自 join 拼接）
        : parsed.reason === 'invalid_clock'
          ? scheduleInvalidClockText()
          : parsed.reason === 'past_time'
            ? schedulePastTimeText()
            : scheduleEmptyPromptText();
    if (inboundId) {
      markInboundRoute(ctx.db, inboundId, 'ambiguous', `有定时意图但解析不全（${parsed.reason}）——如实回话，不猜钟点`);
    }
    await ctx.sendReply(fromUser, replyTxt);
    return true;
  }

  const sdb = ctx.db as unknown as ScheduleDb;
  const projectId = resolveScheduleProject(sdb, '', () => ensureRelayProject(ctx.db));
  if (!projectId) {
    if (inboundId) markInboundRoute(ctx.db, inboundId, 'ambiguous', '有定时意图但无可用项目——未建草稿');
    await ctx.sendReply(fromUser, '没有可用项目：请先在桌面端创建项目，到点计划才有处落任务。');
    return true;
  }

  const risk = assessScheduleRisk(parsed.prompt);
  const summary = summarizeIntentText(parsed.prompt);
  const label = parsed.label;
  const key = confirmationKey(ctx.channelType, fromUser);
  const dedupeKey = scheduleDedupeKey({
    prompt: parsed.prompt,
    kind: parsed.kind,
    cron: parsed.cron ?? '',
    intervalSeconds: parsed.intervalSeconds ?? null,
    timezone: parsed.timezone,
    projectId,
  });

  // 幂等：同一条消息重复发送 / 同一计划再建 ⇒ 不产生第二条计划（dedupe_key 命中）。
  const existing = ctx.db
    .prepare('SELECT id, enabled FROM wa_schedules WHERE dedupe_key = ?')
    .get(dedupeKey) as { id?: string; enabled?: number } | undefined;
  if (existing?.id) {
    const enabled = Number(existing.enabled ?? 0) === 1;
    if (enabled) {
      if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', '同 dedupe_key 已有启用计划——回「已有相同计划」，不重复建');
      await ctx.sendReply(fromUser, scheduleDuplicateText({ scheduleId: existing.id, enabled: true, label, summary }));
      return true;
    }
    // 既有的是草稿：不重复建，但重新挂起确认态（用户重复说一遍多半是想确认它）。
    pendingIntentConfirmations.set(key, buildPendingIntent('schedule', text, now, {
      scheduleId: existing.id, scheduleLabel: label, summary: `${label} · ${summary}`,
    }));
    if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', '同 dedupe_key 已有草稿——回「已有相同计划」，不重复建');
    await ctx.sendReply(fromUser, scheduleDuplicateText({ scheduleId: existing.id, enabled: false, label, summary }));
    return true;
  }

  let view;
  try {
    view = createSchedule(sdb, {
      prompt: parsed.prompt,
      title: parsed.prompt.slice(0, 60),
      kind: parsed.kind,
      cron: parsed.cron,
      intervalSeconds: parsed.intervalSeconds,
      runAt: parsed.runAt,
      timezone: parsed.timezone,
      enabled: false,
      dedupeKey,
      projectId,
    }, { now: new Date(now), ensureProject: () => ensureRelayProject(ctx.db) });
  } catch (err) {
    const why = (err as Error)?.message || '建草稿失败';
    if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', `定时计划建草稿失败：${why.slice(0, 60)}`);
    await ctx.sendReply(fromUser, `⚠️ 定时计划没能建成：${why}`);
    return true;
  }

  // 无论高危与否都挂确认态（高危时「确认」也不启用，见 `handleScheduleConfirmation`）。
  pendingIntentConfirmations.set(key, buildPendingIntent('schedule', text, now, {
    scheduleId: view.id, scheduleLabel: label, summary: `${label} · ${summary}`,
  }));

  if (risk.highRisk) {
    if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', '高危定时计划——落 enabled=0 草稿并转授权台（确认也不启用）');
    await ctx.sendReply(fromUser, scheduleHighRiskText({
      label, summary, riskLabels: risk.hits.map((h) => h.label), scheduleId: view.id,
    }));
    return true;
  }

  if (inboundId) markInboundRoute(ctx.db, inboundId, 'confirmation', `解析出定时意图（${label}）——落 enabled=0 草稿，回确认卡`);
  await ctx.sendReply(fromUser, scheduleConfirmationCard({
    label,
    summary,
    metaLine: scheduleCardMeta({ timezone: parsed.timezone, nextRunAt: view.next_run_at, scheduleId: view.id }),
  }));
  return true;
}

/**
 * 记住偏好/习惯指令。
 *
 * zx_20260924_1 M1: 谓词表**已迁出**到 `services/im-commands.ts`（`PREFERENCE_PATTERNS` /
 * `matchRememberPreference`）——帮助里写的那条例子与这里认的必须是**同一份**。
 * 本函数只剩"落库 + 回执"两个动作，判据不再自持。
 */
function handleRememberPreference(ctx: ImContext, fromUser: string, msgText: string): boolean {
  const matched = matchRememberPreference(msgText);
  if (!matched) return false;
  // 容量约定（落库/回执的长度上限）留在此处：它是**本路**的约定，不是"算不算偏好"的判据。
  const content = matched.slice(0, 200);
  const { db } = ctx;
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO wa_memories (id, user_id, project_id, task_id, memory_type, content, source, importance, reasoning, valence, updated_at) VALUES (?, ?, NULL, NULL, 'semantic', ?, 'user_instruction', 0.7, ?, 0, datetime('now'))").run(id, fromUser, content, `从IM渠道 ${ctx.channelType} 记录`);
  void ctx.sendReply(fromUser, `✅ 已记住你的偏好：${content.slice(0, 50)}`);
  console.log(`[IMRouter] 记住偏好: user=${fromUser.slice(0, 8)} content="${content.slice(0, 50)}"`);
  return true;
}

/** 该渠道+用户当前待审批项的 taskId（队尾 LIFO）；无则 null。 */
function latestPendingApprovalTaskId(channelType: string, fromUser: string): string | null {
  const list = pendingApprovals.get(`${channelType}:${fromUser}`);
  return list && list.length > 0 ? list[list.length - 1]!.taskId : null;
}

/**
 * 该会话**最近一次交互过的 run**——由 `wa_task_conversations` 的 `[IM回复]` 记录反查（本渠道+本用户）。
 *
 * `[IM回复]` 的**唯一写入点**就在本文件 `handleAgentReply` 里（`grep -rn "IM回复" src/main` 仅两处：
 * 这一处写入 + `turn-authorship.ts` 的一句注释）——故它记的正是"这句话当初被投给了哪个 run"，
 * 而不是"哪个 run 最近被谁碰过"。
 */
function lastInteractedTaskId(db: Database.Database, channelType: string, fromUser: string): string | null {
  const row = db.prepare(
    `SELECT c.task_id FROM wa_task_conversations c JOIN wa_tasks t ON t.id = c.task_id
      WHERE c.role = 'user' AND c.content LIKE '[IM回复]%'
        AND json_extract(t.context_json,'$.channel') = ?
        AND json_extract(t.context_json,'$.externalUser') = ?
      ORDER BY datetime(c.created_at) DESC, c.rowid DESC LIMIT 1`
  ).get(channelType, fromUser) as { task_id?: string } | undefined;
  return row?.task_id || null;
}

/** 归属候选的取数上限——只用于"有几个候选"这个判断，故取一个有界值即可（20 远超实际）。 */
const REPLY_CANDIDATE_LIMIT = 20;

/** Agent回复路由：非指令消息 + 有暂停任务 → 追加到对话 */
function handleAgentReply(ctx: ImContext, fromUser: string, msgText: string, inboundId?: string): boolean {
  // 指令类消息不路由
  if (COMMAND_LIKE_REGEX.test(msgText)) return false;

  const { db } = ctx;
  // zx_20260911_2 M1: 自由回复优先落到"当前待审批的那个任务"——同一 IM 用户有多个暂停任务时，
  // 原先一律按 updated_at 取最新 ⇒ 定向错。
  const preferredTaskId = latestPendingApprovalTaskId(ctx.channelType, fromUser);
  // 查找该渠道+用户的暂停/失败任务（含 "[等待用户输入]" 的优先）
  // zx_20260911_4 M1-5: 渠道/用户维度改用 json_extract 绑定参数——
  // 原先以 LIKE 拼接，用户名含 `%`/`_` 即通配，且与审批候选集不同源。
  const selectTask = (extraWhere: string, extraParams: unknown[]) => db.prepare(
    `SELECT t.id, t.title, t.project_id, t.status, t.context_json FROM wa_tasks t
     WHERE t.status IN ('paused','failed')
     AND json_extract(t.context_json,'$.channel') = ?
     AND json_extract(t.context_json,'$.externalUser') = ?
     ${extraWhere}
     ORDER BY datetime(t.updated_at) DESC LIMIT 1`
  ).get(ctx.channelType, fromUser, ...extraParams) as { id: string; title: string; project_id: string; status: string; context_json: string } | undefined;

  // zx_20260930 M2(维特根斯坦·意义即使用 / 毛选·没有调查就没有发言权): 归属由**猜**改**指认**。
  //
  // 病根：无待审批项时一律 `ORDER BY datetime(t.updated_at) DESC LIMIT 1`——而 `updated_at` 会被
  //   与这段话**毫无关系**的写点推新（补发重试、看门狗、GUI 标注、别的渠道的对账），
  //   于是"用户没说过话的那个 run"反被选中，那句话投给了错的任务。这不是排序问题，是**没有归属依据**。
  //
  // 三条按**可指认**程度从高到低，任一条成立即用；都不成立就**如实回问**（不猜）：
  //   ① 有待审批项 ⇒ 用户刚刚就在答复它（`latestPendingApprovalTaskId`，LIFO 队尾）；
  //   ② 本会话**最近一次交互过的 run**（`lastInteractedTaskId` 反查 `[IM回复]`）；
  //   ③ 候选**只有一个** ⇒ 无歧义，不需要指认（多于此数才需要）。
  // 取候选集：与 `selectTask` 同维度（渠道+用户+终态集），只用它数个数。
  const candidates = db.prepare(
    `SELECT t.id FROM wa_tasks t
      WHERE t.status IN ('paused','failed')
        AND json_extract(t.context_json,'$.channel') = ?
        AND json_extract(t.context_json,'$.externalUser') = ?
      ORDER BY datetime(t.updated_at) DESC LIMIT ${REPLY_CANDIDATE_LIMIT}`
  ).all(ctx.channelType, fromUser) as Array<{ id: string }>;

  let task = preferredTaskId ? selectTask('AND t.id = ?', [preferredTaskId]) : undefined;
  if (!task && candidates.length === 1) task = selectTask('AND t.id = ?', [candidates[0]!.id]);
  if (!task) {
    const recent = lastInteractedTaskId(db, ctx.channelType, fromUser);
    if (recent) task = selectTask('AND t.id = ?', [recent]);
  }

  // 仍歧义 ⇒ **如实回问**。编号清单必须与"列出/按编号选择"**同一份**（`listResumableTasks`）：
  //   否则用户看到第 2 项、按下 2 恢复的是另一项（M1-4 已有的那条尺）。清单不足两项则无从选，
  //   交回上层（返回 false），绝不去猜一个。
  if (!task && candidates.length > 1) {
    const list = listResumableTasks(db, ctx.channelType, fromUser);
    if (list.length > 1) {
      void ctx.sendReply(fromUser, `你有 ${list.length} 个挂起的任务，这句话该归哪一个？请回复编号：\n${list.map((t, i) => `${i + 1}. ${t.title}`).join('\n')}`);
      console.log(`[IMRouter] 归属歧义→如实回问: user=${fromUser.slice(0, 8)} 候选=${list.length}`);
      return true;
    }
  }

  if (!task) return false;

  // 追加到任务对话
  db.prepare(
    "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'user', ?, 0, datetime('now'))"
  ).run(crypto.randomUUID(), task.id, `[IM回复] ${msgText}`);

  // zx_20260930 M5: 这句话是**用户对 agent 正在做的事的纠正** ⇒ 按 `user_correction` 落一条记忆。
  //   为什么是纠正而不是普通记录：任务此刻正停在 `paused`/`failed`，停下正是因为需要人；
  //   用户此刻说的是**对这个 run 的指引**，不是闲聊，也不是"记住我的偏好"（那条另有 `handleRememberPreference`）。
  //   这一条同时第一次点亮了 `user_correction` 三条**早就在册、此前写侧为零**的保护：
  //   置信顶分 0.95（`confidenceOf` 来源分表）/ `sameSourceReplace` 永不覆盖 / 衰减豁免（`isCore` ⇒ 半衰期 ×5）。
  //   ⚠ 用户原话**逐字**（`buildImUserCorrection` 只加出处前缀，不改写）——改写用户的话即等于伪造纠正。
  //   ⚠ 记不上不阻断路由：记忆是**副产品**，投递才是这件事本身（同 `attachPendingMediaToTask` 的纪律）。
  try {
    const mem = ctx.getMemory?.();
    if (mem) {
      mem.storeText({
        project_id: task.project_id, task_id: task.id, type: 'episodic',
        content: buildImUserCorrection({ text: msgText, channel: ctx.channelType, taskTitle: task.title }),
        source: MEM_SOURCE_USER_CORRECTION,
      });
    }
  } catch { /* 记忆写失败不得影响这句话的投递 */ }

  // zx_20260930 M2-c（维特根斯坦·意义即使用 / 一实一名）: 这句话**归给了哪张任务**，就记在
  //   它**自己那一行**上（前面那 4 条早退都已过去，`task.id` 由三条指认依据定下，此即「真知道」的
  //   两处之二——另一处是 `sendImCompletionNotice` 手里那个 taskId）。
  //   ⚠ 与 `[IM回复]` 那条 run 侧记录**同刻同源**：归属不是事后猜的，是**投递那一刻的事实**。
  //   ⚠ 标不上不算错：入站行 id 缺失（旧调用）或旧库无 `task_id` 列时**跳过**——路由照走，
  //     绝不因为一行标牌而丢掉用户这句话（可读性不能反过来绑架功能）。
  if (inboundId) {
    try {
      ctx.db.prepare('UPDATE wa_im_conversations SET task_id = ? WHERE id = ?').run(task.id, inboundId);
    } catch { /* 旧库无 task_id 列：不阻断路由 */ }
  }

  // zx_20260924 §2e（用户 2026-09-24 裁定）: 这句话若带着刚发来的件，件就挂到**这张被恢复的任务**上。
  //   位置在"已经确定落哪张任务"之后、且在所有早退之后——与本文件另一条建任务路同一条纪律：
  //   **不落任务就不消费件**。必须早于下面的 `enqueueJob`，否则恢复作业可能在挂件之前就跑起来，
  //   那一次执行的 `hasMedia` 仍然是假（件要等下一次恢复才看得见，等于白挂）。
  //   什么不在此列：审批答复（「确认」/选项编号）、编号选择、`开始+任务名`——它们是**对某个悬置提问的
  //   决定**，不是"带着一句话去干活"，把件挂上去只会让"我到底在答复什么"变得说不清。
  const attachedHere = attachPendingMediaToTask(db, {
    channelId: ctx.channelId, externalUser: fromUser, channelType: ctx.channelType, taskId: task.id,
    ...(inboundId ? { beforeId: inboundId } : {}),
  });
  if (attachedHere) console.log(`[IMRouter] 附件已挂到被回复的任务: task=${task.id.slice(0, 8)} file=${attachedHere.fileName ?? attachedHere.path}`);

  // zx_20260910_3 M2d-a: IM 直接回复＝人工介入 → 恢复并返还目标偏离额度
  // zx_20260915 P0-5(b)(c): 直接回复是最典型的**答复** → 落 answer 账（'im'）；本次恢复人发起（'user'）
  resumeWithQuota(db, task.id, { answer: { source: 'im', decision: 'reply' } });

  // 入队恢复执行
  enqueueJob(db, 'resume-ai-task', { taskId: task.id, projectId: task.project_id, message: `[用户回复] ${msgText}`, initiator: 'user' });

  void ctx.sendReply(fromUser, `📨 已收到回复，任务「${task.title.slice(0, 30)}」继续执行…`);
  console.log(`[IMRouter] Agent回复路由: task=${task.id.slice(0, 8)} msg="${msgText.slice(0, 30)}"`);
  return true;
}

/**
 * zx_20261016_1 批三（周易·乾·文言「同声相应」/ 王阳明·知行合一 / 庄子·不预设）:
 * **IM 回复即审批**——外部终端申请接入时，用户回一句「同意接入 <核对码>」就能放行（不必回电脑前点面板）。
 *
 * 次序（**为何在此位**，见调用点注释）：夹在**步骤-2 编号选择之后、步骤0 审批队列之前**。
 *   - 晚于步骤-2：编号选择是「上下文相关的应答」（本项目候选 / 审批选项 / 暂停任务列表），
 *     本路的输入**必须**带「接入」二字（`parsePairReply` 锚定），两者字面**不可能**撞车，故先后无碍，
 *     但仍排在步骤-2 之后——不与"编号即选择"的既有语义抢位。
 *   - 早于步骤0：本路与任务审批**语义不同、真源不同**（配对行是**库里的持久行**，不是内存审批队列）。
 *     若排在步骤0 之后，用户的「同意接入 X」有可能先被 `handleAgentReply` 当**自由回复**吃掉
 *     （与 `zx_20260911_2 M1` 审批前移**同一教科书病例**）——故必须前置。
 *
 * 四点纪律：
 *  ① **认不出就不认领**（返回 `false`）：没有待批申请时说「同意接入」不该被本路吞成**静默无响应**，
 *     而应落回既有链路（问候/兜底）。
 *  ② **歧义列候选不猜**（庄子·不预设 / 同 `resolveDeviceByName`）：无码而多条待批 ⇒ 列候选**不批**。
 *  ③ **知而不行只是未知**（王阳明）：`approve` **真落库**（`pending→approved` + 铸凭据），
 *     只回一句"已收到"不算——凭据仍由机器人经 `pairStatus` 轮询**直取**（凭据不过用户手，罗尔斯·无知之幕）。
 *  ④ **看得见**（就地订正，见方案 §五 批三）：面板 `DoorCard` 本就在 **5s 轮询**（`PeersPage.tsx:622`），
 *     审批结果最迟 5s 内可见。原拟加一条瞬态事件**未做**——`eventBus.EventType` 是**闭合联合**，
 *     新增一个值须穷举全部读取谓词（承 `feedback_enum_value_sweep_readers`）；为"少等 ≤5s"付这个代价不划算，
 *     如实登记而非悄悄塞一个新枚举值（与 `im.message_inbound` 那条"本来就有"的性质不同）。
 */
/** 终端配对审批的尝试限流（模块内状态；不落库——它防的是短时误触/试探，不是长期账）。 */
const PAIR_ATTEMPT_WINDOW_MS = 10 * 60_000;
const PAIR_ATTEMPT_MAX = 5;
const pairAttempts = new Map<string, number[]>();
function pairAttemptRefusal(key: string, now = Date.now()): boolean {
  const arr = (pairAttempts.get(key) ?? []).filter((t) => now - t < PAIR_ATTEMPT_WINDOW_MS);
  if (arr.length >= PAIR_ATTEMPT_MAX) { pairAttempts.set(key, arr); return true; }
  arr.push(now);
  pairAttempts.set(key, arr);
  return false;
}

function handleTerminalPairReply(ctx: ImContext, fromUser: string, msgText: string, chatType: string): boolean {
  const parsed = parsePairReply(msgText);
  if (!parsed) return false;
  // zx_20261112_2 B3「安」：与设备授权台**同一把尺**——终端接入审批只在 1:1 私聊受理。
  //   群聊里即便 @ 了机器人也办不了：无法确认发言人就是本机主人（罗尔斯·无知之幕）。
  if (chatType !== 'direct') {
    void ctx.sendReply(fromUser, '⚠️ 终端接入审批只在**与工蚁的 1:1 私聊**里受理：群聊里无法确认发言人就是本机主人，一律不办。');
    return true;
  }
  // 尝试限流：同渠道同用户 10 分钟内最多 5 次（防连环试探/误触刷屏）。
  if (pairAttemptRefusal(`${ctx.channelType}:${fromUser}`)) {
    void ctx.sendReply(fromUser, '操作过于频繁（10 分钟内最多 5 次终端接入审批），请稍后再试。');
    return true;
  }
  const target = resolvePairTarget(ctx.db, parsed.code);
  if (target.kind === 'none') return false; // ① 没有待批申请 ⇒ 不认领（落回既有链路，不静默）
  if (target.kind === 'ambiguous') {
    // ② 列候选，不批——把选择权交回用户（"当前有 N 条"如实报数）。
    const lines = target.pendings.map((p) => `${p.pair_code} ${p.name}`).join('\n');
    void ctx.sendReply(fromUser, `当前有 ${target.pendings.length} 条待接入申请，请回复「同意接入 <核对码>」：\n${lines}`);
    return true;
  }
  const p = target.pending;
  if (parsed.kind === 'approve') {
    const r = approveTerminal(ctx.db, p.id, [...DEFAULT_TERMINAL_CAPABILITIES]); // ③ 真落库 + 铸凭据；默认只给意图控制
    if (!r.ok) { void ctx.sendReply(fromUser, `⚠️ 未能允许「${p.name}」接入（${r.reason}）。`); return true; }
    // zx_20261112_2 B3：放行留审计（设备授权台一直有，这里此前没有——同一件事两把尺）。
    recordAudit(ctx.db, {
      actorKind: 'local', actorRef: fromUser, action: 'terminal.approve', targetType: 'terminal', targetId: p.id,
      detail: { via: 'im', channel: ctx.channelType, pair_code: p.pair_code, name: p.name },
    });
    void ctx.sendReply(fromUser,
      `✅ 已允许「${p.name}」接入（核对码 ${p.pair_code}）。机器人会自行取回凭据。`
      + `\n本次授予「意图控制」（它说一句要做什么，由本机解析执行）；若还要它直发设备原始动作，`
      + `请到桌面「同伴」页的终端卡片里勾选「设备控制」。`);
    console.log(`[IMRouter] 配对审批（IM）：approve ${p.id.slice(0, 8)} code=${p.pair_code}`);
  } else {
    const r = rejectTerminal(ctx.db, p.id);
    if (!r.ok) { void ctx.sendReply(fromUser, `⚠️ 未能拒绝「${p.name}」接入（${r.reason}）。`); return true; }
    recordAudit(ctx.db, {
      actorKind: 'local', actorRef: fromUser, action: 'terminal.reject', targetType: 'terminal', targetId: p.id,
      detail: { via: 'im', channel: ctx.channelType, pair_code: p.pair_code, name: p.name },
    });
    void ctx.sendReply(fromUser, `🚫 已拒绝「${p.name}」接入（核对码 ${p.pair_code}）。`);
    console.log(`[IMRouter] 配对审批（IM）：reject ${p.id.slice(0, 8)} code=${p.pair_code}`);
  }
  return true;
}

/**
 * zx_20261129_4 甲：高风险设备计划的 IM 二次确认。
 *
 * 位置纪律：与 `handleTerminalPairReply` 同理，排在**步骤 -1 之后、步骤 0 之前**——
 *   否则「同意执行 <码>」可能先被 `handleAgentReply` 当自由回复吃掉。
 *
 * 四点：
 *  ① 认不出就不认领（`parseIntentApprovalCommand` 返回 `null`）；
 *  ② 只在 1:1 私聊受理；
 *  ③ 码必须对得上（`approveIntentPlan` 内含 `bad_code` 判据）；过期如实说作废，不补执行；
 *  ④ 知而不行只是未知：批准/拒绝都**真落库**并留审计。
 */
async function handleIntentApprovalReply(ctx: ImContext, fromUser: string, msgText: string, chatType: string): Promise<boolean> {
  const parsed = parseIntentApprovalCommand(msgText);
  if (!parsed) return false;
  if (chatType !== 'direct') {
    void ctx.sendReply(fromUser, '⚠️ 设备计划确认只在**与工蚁的 1:1 私聊**里受理：群聊里无法确认发言人就是本机主人。');
    return true;
  }
  reclaimExpiredApprovals(ctx.db);
  if (parsed.kind === 'list_intents') {
    void ctx.sendReply(fromUser, formatIntentApprovalList(listAwaitingApprovals(ctx.db)));
    return true;
  }
  const plan = resolveAwaitingApprovalByCode(ctx.db, parsed.code);
  if (!plan) {
    void ctx.sendReply(fromUser, `没有找到待确认的计划（码 ${parsed.code}）。回复「待确认计划」查看当前清单。`);
    return true;
  }
  const r = parsed.kind === 'allow_intent'
    ? approveIntentPlan(ctx.db, plan.id, parsed.code)
    : rejectIntentPlan(ctx.db, plan.id, parsed.code);
  if (!r.ok) {
    const why = r.reason === 'approval_expired'
      ? '已过确认时限，计划已作废（不会执行）。'
      : r.reason === 'bad_code'
        ? '确认码不对。'
        : '该计划已不在待确认状态。';
    void ctx.sendReply(fromUser, `⚠️ ${why}`);
    return true;
  }
  recordAudit(ctx.db, {
    actorKind: 'local', actorRef: fromUser,
    action: parsed.kind === 'allow_intent' ? 'intent_plan.approve' : 'intent_plan.reject',
    targetType: 'intent_plan', targetId: plan.id,
    detail: { via: 'im', channel: ctx.channelType, approval_code: plan.approval_code, risk: intentRiskOfRow(plan) },
  });
  // zx_20261220_3 S5：设备计划审批决定发事件（桌面待办/终端页即时刷新）。
  void eventBus.emitTransient('external.intent_decided', {
    planId: plan.id, decision: parsed.kind === 'allow_intent' ? 'approved' : 'rejected',
    code: plan.approval_code, via: 'im',
  });
  if (parsed.kind === 'allow_intent') {
    // zx_20261217_4 S4：IM 自己生成的高危计划（`terminal_id` 以 `im:` 开头）——批准后由本回执直接执行
    //   （不补执行就没人执行它；门外终端/面板的计划仍按原口径由各自执行方领取，语义不变）。
    if (plan.terminal_id.startsWith('im:')) {
      const skipped = parsePlanJson(r.plan).skipped;
      const receipt = await executeImIntentPlan(ctx, fromUser, r.plan.id, skipped);
      void ctx.sendReply(fromUser, `✅ 已同意执行计划 ${plan.approval_code}。\n${receipt}`);
    } else {
      void ctx.sendReply(fromUser, `✅ 已同意执行计划 ${plan.approval_code}。终端可在 ${INTENT_PLAN_TTL_SEC} 秒内执行它。`);
    }
  } else {
    void ctx.sendReply(fromUser, `🚫 已拒绝计划 ${plan.approval_code}，不会执行。`);
  }
  console.log(`[IMRouter] 设备计划审批（IM）：${parsed.kind} ${plan.id.slice(0, 8)} code=${plan.approval_code}`);
  return true;
}

/** 计划行的风险诉求（审计用；坏 JSON 如实空，不猜）。 */
function intentRiskOfRow(plan: { risk_json?: string }): unknown {
  try { return JSON.parse(String(plan.risk_json ?? '{}')); } catch { return {}; }
}

/**
 * zx_20261101_1 M1「授」（道德经·善闭无关楗而不可开 / 维特根斯坦·意义即使用）:
 * **IM 授权台**——设备授权与跨机问答的 IM 入口。纯逻辑（解析/短码/待办/文案）在
 * `core/im/approval-inbox.ts`，本函数只负责「认领 → 过闸 → 真落库 → 回话」。
 *
 * 位置纪律：与 `handleTerminalPairReply` 同理，排在**步骤 -1 之后、步骤 0 之前**——
 *   ① 「回答 <码> …」若落进自由回复，会被 `handleAgentReply` 当对话吞掉；
 *   ② 「允许设备 <码>」若落进 LLM 意图分类，可能被建成一个**任务**（"允许设备"像是要做事）。
 *
 * 四点纪律：
 *  A. **不认得就不认领**（返回 `false`）：闲聊里出现"允许"二字不该被吞成命令。
 *  B. **只在 1:1 私聊受理**：群里认得出形状也**不办**——无法确认发言人就是本机主人。
 *  C. **高危设备永不放权**：判据只走 `deviceActionRefusal`（门锁/安防一处判死）。
 *  D. **知而不行只是未知**：回「已授权」之前必须 `setDeviceAuthorized` 真落库 + 审计一行。
 */
async function handleApprovalInbox(
  ctx: ImContext, fromUser: string, msgText: string, chatType: string,
): Promise<boolean> {
  const cmd = parseApprovalCommand(msgText);
  if (!cmd) return false; // A. 不是授权台句子 ⇒ 交回原管线

  // B. 只认 1:1 私聊（`direct`）：群里/未知会话形状一律不办——无法确认发言人就是本机主人。
  //    fail-closed：`chatType` 不是明确的 `direct` 就拒绝，不把"认不出"当成"私聊"。
  if (chatType !== 'direct') {
    void ctx.sendReply(fromUser,
      '⚠️ IM 授权台只在**与工蚁的 1:1 私聊**里受理：群聊里无法确认发言人就是本机主人，授权请求一律不办。');
    return true;
  }

  const gateRefusal = teamFeatureRefusal(ctx.db, 'approval_inbox');
  if (gateRefusal) {
    void ctx.sendReply(fromUser, refusalWithContext(ctx.db, gateRefusal, { requiredTier: 'team' }));
    return true;
  }

  if (cmd.kind === 'list_all') {
    void ctx.sendReply(fromUser, formatApprovalInbox(buildApprovalInbox(ctx.db)));
    return true;
  }
  if (cmd.kind === 'list_devices') {
    void ctx.sendReply(fromUser, formatDeviceList(pendingDevices(ctx.db)));
    return true;
  }
  if (cmd.kind === 'list_questions') {
    void ctx.sendReply(fromUser, formatQuestionList(pendingQuestions(ctx.db)));
    return true;
  }

  // zx_20261218_14 S5：跨机派单接收端管理员确认（接单/拒单/回单/交单/退回/待接单）。
  if (cmd.kind === 'list_relays') {
    void ctx.sendReply(fromUser, formatRelayList(listPendingRelayApprovals(ctx.db)));
    return true;
  }
  if (cmd.kind === 'accept_relay' || cmd.kind === 'reject_relay' || cmd.kind === 'answer_relay'
    || cmd.kind === 'complete_relay' || cmd.kind === 'return_relay') {
    const stage = cmd.kind === 'answer_relay' ? 'clarify'
      : (cmd.kind === 'complete_relay' || cmd.kind === 'return_relay') ? 'complete' : 'accept';
    const res = resolveRelayByCode(ctx.db, cmd.code, stage);
    if (res.kind === 'ambiguous') {
      void ctx.sendReply(fromUser, formatRelayCandidates(res.rows));
      return true;
    }
    if (res.kind === 'not_found') {
      const what = stage === 'accept' ? '' : stage === 'clarify' ? '（执行中提问）' : '（待确认完成）';
      void ctx.sendReply(fromUser, `没有找到与码「${cmd.code}」匹配的待确认派单${what}。回复「待接单」查看清单。`);
      return true;
    }
    const rid = res.row.requestId;
    const sc = shortCode(rid);
    let result: { ok: boolean; reason?: string };
    let action = '';
    let okMsg = '';
    if (cmd.kind === 'accept_relay') {
      result = decideRelayAccept(ctx.db, rid, 'approved', cmd.supplement);
      action = 'node.relay_accept';
      okMsg = `✅ 已接受接单（码 ${sc}）${cmd.supplement ? '并附补充说明' : ''}，工蚁将开始执行。`;
    } else if (cmd.kind === 'reject_relay') {
      result = decideRelayAccept(ctx.db, rid, 'rejected', cmd.reason);
      action = 'node.relay_reject';
      okMsg = `🚫 已拒绝接单（码 ${sc}）${cmd.reason ? `：${cmd.reason}` : ''}；将向派活方回传取消。`;
    } else if (cmd.kind === 'answer_relay') {
      result = answerRelayClarify(ctx.db, rid, cmd.answer);
      action = 'node.relay_answer';
      okMsg = `✅ 已回复执行中提问（码 ${sc}）。`;
    } else if (cmd.kind === 'complete_relay') {
      result = decideRelayComplete(ctx.db, rid, 'approved');
      action = 'node.relay_complete';
      okMsg = `✅ 已确认完成（码 ${sc}），结果将回传给派活方。`;
    } else {
      result = decideRelayComplete(ctx.db, rid, 'rejected', cmd.reason);
      action = 'node.relay_return';
      okMsg = `↩️ 已退回完成确认（码 ${sc}）${cmd.reason ? `：${cmd.reason}` : ''}。`;
    }
    if (!result.ok) {
      void ctx.sendReply(fromUser, `这单已不在待确认里（${result.reason || 'not_pending'}）。回复「待接单」查看清单。`);
      return true;
    }
    recordAudit(ctx.db, {
      actorKind: 'local', actorRef: fromUser, action, targetType: 'node_request', targetId: rid,
      detail: { via: 'im', channel: ctx.channelType, fromUser, stage },
    });
    try { scheduleNavBadgesRefresh(ctx.db); } catch { /* 刷新失败不影响结果 */ }
    void ctx.sendReply(fromUser, okMsg);
    return true;
  }

  if (cmd.kind === 'allow_device' || cmd.kind === 'deny_device') {
    const action = cmd.kind === 'allow_device' ? 'allow' : 'deny';
    const res = resolveDeviceByCode(ctx.db, cmd.code);
    if (res.kind === 'ambiguous') {
      void ctx.sendReply(fromUser, formatDeviceCandidates(res.candidates));
      return true;
    }
    if (res.kind === 'not_found') {
      void ctx.sendReply(fromUser, `没有找到与码「${cmd.code}」匹配的设备。回复「待授权设备」查看清单。`);
      return true;
    }
    const refusal = deviceActionRefusal(res.device, action); // C.
    if (refusal) {
      void ctx.sendReply(fromUser, refusal);
      return true;
    }
    // D. 先真落库，再回话；设备刚被移除 ⇒ 如实说没动。
    const updated = setDeviceAuthorized(ctx.db, res.device.id, action === 'allow');
    if (!updated) {
      void ctx.sendReply(fromUser, '⚠️ 这台设备的记录已不在台账里（可能刚被移除），未做改动。');
      return true;
    }
    const audited = recordAudit(ctx.db, {
      actorKind: 'local',
      actorRef: fromUser,
      action: action === 'allow' ? 'device.authorize' : 'device.revoke',
      targetType: 'device',
      targetId: updated.id,
      detail: { via: 'im', channel: ctx.channelType, fromUser, deviceKind: updated.kind, name: deviceDisplayName(updated) },
    });
    console.log(`[IMRouter] IM 授权台：${action} device ${shortCode(updated.id)} audit=${audited}`);
    // zx_20261220_3 S5：IM 设备授权变更发事件（与桌面 devices.ipc 同形），设备页/待办即时刷新。
    void eventBus.emit('device.status_changed', { deviceId: updated.id, device: updated });
    void ctx.sendReply(fromUser, action === 'allow'
      ? `✅ 已允许「${deviceDisplayName(updated)}」（码 ${shortCode(updated.id)}）执行控制。回复「拒绝设备 ${shortCode(updated.id)}」可随时收回。`
      : `🚫 已收回「${deviceDisplayName(updated)}」（码 ${shortCode(updated.id)}）的控制权，此后它只读。`);
    return true;
  }

  // answer：作答跨机问题。
  const q = resolveQuestionByCode(ctx.db, cmd.code);
  if (q.kind === 'ambiguous') {
    void ctx.sendReply(fromUser, formatQuestionCandidates(q.candidates));
    return true;
  }
  if (q.kind === 'not_found') {
    void ctx.sendReply(fromUser, `没有找到与码「${cmd.code}」匹配的待答问题。回复「待答问题」查看清单。`);
    return true;
  }
  const answered = await answerQuestion(ctx.db, { id: q.record.requestId, answer: cmd.answer });
  if (answered.ok) {
    void ctx.sendReply(fromUser, `✅ 已答复（码 ${shortCode(q.record.requestId)}），对端将继续执行。`);
  } else {
    void ctx.sendReply(fromUser, answered.note === 'not-enrolled'
      ? '本机尚未加入节点网络，无法作答跨机问题。请先在桌面「同伴」页完成节点入网。'
      : `⚠️ 答复未能送达（${answered.note || '未知原因'}）。`);
  }
  return true;
}

/** 消息里是否仍有 `@项目名`（机器人 mention 已剥离；判据与 `extractMentions` 同形）。 */
function hasProjectMention(text: string): boolean {
  return /@[^\s@，。,\.！!？?：:；;、]/.test(text);
}

// ─────────────────────────────────────────────────────────────
// zx_20261217_4 S4：IM 家居意图入口（一句话「客厅有点热」走同一条意图链）
//   `matchHomeIntent`（薄胶水，只认房间+感受）→ `resolveHomeIntent`（与 `device_intent` 工具同一入口）
//   → `intent-risk`（与《门》同一把尺）→ `createIntentPlan` → 低危 `executeDeviceIntentPlan` / 高危进授权台。
// ─────────────────────────────────────────────────────────────

/** IM 家居意图计划的归属（`wa_intent_plans.terminal_id`；与面板/门外终端命名空间不混）。 */
function imIntentTerminalId(ctx: ImContext, fromUser: string): string {
  return `im:${ctx.channelType}:${fromUser}`;
}

/** 把 `skipped`（为什么没做它）原样接在回执后面——不改写 `home-intent` 给的判据原因。 */
function withImIntentSkippedLines(head: string, skipped: IntentSkip[]): string {
  if (skipped.length === 0) return head;
  return [head, ...skipped.map((s) => `· 未做 ${s.call_name}：${s.reason}`)].join('\n');
}

/** IM 家居意图的模型兜底取模型口（与 `device_intent` 工具同一把尺：ANS → 最优辅助模型）。 */
function imIntentGetAnsClient(db: Database.Database): () => Promise<IntentModelClient> {
  return async () => ({
    getOptimalModel: async (params: Record<string, unknown>) => {
      const r = await ansSignedRequest(resolveAnsCreds(db), '/api/v1/models/optimal', {
        method: 'POST',
        body: params,
        timeoutMs: 5000,
      });
      if (!r.ok) throw new Error(ansFailureNote(r));
      return r.response!.json();
    },
  });
}

/** 认领并执行一条 IM 生成的计划（假执行器可由 `ctx.deviceTransport` 注入；缺省走真传动）。 */
async function executeImIntentPlan(
  ctx: ImContext, fromUser: string, planId: string, skipped: IntentSkip[],
): Promise<string> {
  const ddb = ctx.db as unknown as DeviceDb;
  const exec = await executeDeviceIntentPlan(ddb, planId, {
    // 审计归属：IM 用户发起 ⇒ 既有 `external` 档（`actor_kind` 词表一处真源，不另造新档）。
    actor: { kind: 'external', ref: imIntentTerminalId(ctx, fromUser) },
    ...(ctx.deviceTransport ? { transport: ctx.deviceTransport } : {}),
  });
  if (!exec.ok) {
    return withImIntentSkippedLines(`⚠️ 计划未能执行：${exec.reason}`, skipped);
  }
  const lines: string[] = [];
  const done = exec.steps.filter((s: IntentStepResult) => s.ok);
  const bad = exec.steps.filter((s: IntentStepResult) => !s.ok);
  if (done.length > 0) lines.push(`✅ 已执行：${done.map((s) => `${s.call_name} ${s.action}`).join('；')}`);
  if (bad.length > 0) lines.push(`⚠️ 未成功：${bad.map((s) => `${s.call_name} ${s.action}（${s.error ?? '失败'}）`).join('；')}`);
  if (lines.length === 0) lines.push(exec.status === 'executed' ? '✅ 已执行。' : '⚠️ 执行完成，但步骤未成功。');
  return withImIntentSkippedLines(lines.join('\n'), skipped);
}

/**
 * IM 家居意图的结构化处理。
 *
 * 口径：
 *   · 解析与 `device_intent` 工具**同一入口**（`resolveHomeIntent`，词表/规则表都不另写）；
 *   · 高危（多设备联动 / 跨房间 / 高危品类 / 查无此设备）⇒ 落 `awaiting_approval` + 6 位码，**零执行**，
 *     回授权台文案（「同意执行 <码>」走既有 `handleIntentApprovalReply`）；
 *   · 未授权/高危设备由 K-6 在解析期滤进 `skipped`（全是这类 ⇒ 计划排不出，**零执行**并如实回因）；
 *   · Team 闸与 `device_intent` 工具同一把尺（社区档不放开设备控制）。
 */
async function handleImHomeIntent(
  ctx: ImContext, fromUser: string, text: string, matched: MatchedHomeIntent,
): Promise<void> {
  const gateRefusal = teamFeatureRefusal(ctx.db, 'device_control');
  if (gateRefusal) {
    await ctx.sendReply(fromUser, refusalWithContext(ctx.db, gateRefusal, { requiredTier: 'team' }));
    return;
  }
  const ddb = ctx.db as unknown as DeviceDb;
  const devices = listDevices(ddb);
  // 与 `device_intent` 工具同一开关：缺省即开；关掉只走规则（`modelPlan` 不注入）。
  const modelFallback = readBoolSetting(ctx.db, 'device.intent_model_fallback');
  const plan = await resolveHomeIntent(
    { intent: HOME_COMFORT_INTENT, params: { room: matched.room, feeling: matched.feeling } },
    {
      listDevices: () => listDevices(ddb),
      ...(modelFallback
        ? { modelPlan: (input) => runComfortModelPlan(input, { getAnsClient: imIntentGetAnsClient(ctx.db) }) }
        : {}),
    },
  );
  const skipped = plan.skipped ?? [];
  if (!plan.ok) {
    const head = plan.message ?? comfortFailureMessage(plan.reason, skipped);
    await ctx.sendReply(fromUser, withImIntentSkippedLines(head, skipped));
    return;
  }
  // 风险分级只问 `intent-risk` 一处（多设备 >1 / 跨房间 / 门锁安防类 / 步数超阈值 / 台账查不到）。
  const risk = classifyIntentRisk(plan.steps, devices);
  if (risk.level === 'high') {
    const now = new Date();
    const approvalCode = generateApprovalCode();
    const planDb = ctx.db as unknown as IntentPlanDb;
    const created = createIntentPlan(planDb, {
      terminalId: imIntentTerminalId(ctx, fromUser), capability: INTENT_CAPABILITY,
      // 参数与 `device_intent` 工具校验后的同形（`{ room, feeling }`，不多放键）。
      params: { room: matched.room, feeling: matched.feeling },
      steps: plan.steps, skipped: plan.skipped,
      source: plan.source ?? 'rule', now,
      status: 'awaiting_approval', approvalCode,
      approvalExpiresAt: dbNowUtc(new Date(now.getTime() + INTENT_APPROVAL_TTL_SEC * 1000)),
      risk,
    });
    const row = getIntentPlan(planDb, created.id);
    // 「原话」只进**展示用副本**（计划 params 不动）；文案走 `buildIntentApprovalNotice` 唯一真源。
    const noticeRow = row
      ? {
          ...row,
          params_json: JSON.stringify({
            ...(JSON.parse(row.params_json || '{}') as Record<string, unknown>),
            text: text.slice(0, 40),
          }),
        }
      : null;
    await ctx.sendReply(
      fromUser,
      noticeRow
        ? buildIntentApprovalNotice(noticeRow, risk, INTENT_APPROVAL_TTL_SEC)
        : `【待确认的设备计划】码 ${approvalCode}；风险：${describeIntentRisk(risk)}；回复「同意执行 ${approvalCode}」。`,
    );
    return;
  }
  const created = createIntentPlan(ctx.db as unknown as IntentPlanDb, {
    terminalId: imIntentTerminalId(ctx, fromUser), capability: INTENT_CAPABILITY,
    params: { room: matched.room, feeling: matched.feeling },
    steps: plan.steps, skipped: plan.skipped, source: plan.source ?? 'rule',
  });
  await ctx.sendReply(fromUser, await executeImIntentPlan(ctx, fromUser, created.id, skipped));
}

// ====== 主入口 ======

/** zx_20261201_3 C7：语音件的 kind 判定（voice / audio / 微信数字 3）。 */
function isVoiceKind(kind: unknown): boolean {
  const k = String(kind ?? '').toLowerCase();
  return k === 'voice' || k === 'audio' || k === '3';
}

export async function routeImMessage(
  ctx: ImContext, fromUser: string, text: string, chatType: string, contextToken: string,
  meta?: ImMessageMeta,
): Promise<void> {
  const msgText = text.trim();
  if (!msgText) return;
  // zx_20261217_2 S2：先清掉**其它会话**上过期未确认的定时草稿（当前会话的 key 留给确认分支回「已过期」）。
  try { sweepExpiredScheduleDrafts(ctx.db, confirmationKey(ctx.channelType, fromUser)); } catch { /* 清理失败不阻断入站 */ }
  // zx_20261108_1 B3: 匹配前剥离机器人 mention（平台占位符 / 开头那个 @称呼）；
  //   项目 `@项目名` 原样保留给建单路。入库与回执仍用原文，只有判定与指令解析看 `routeText`。
  const routeText = stripBotMention(msgText, meta?.mentionsBot);

  // zx_20260914 M1-2(维特根斯坦·意义即使用): 非文本消息（meta.kind 有值）**到此为止**——
  //   记录即已达成目的（用户发的图在对话里看得见），但**不进指令/建任务管道**：
  //   `[图片]` 恰 4 字会触发步骤3兜底回话、`[文件 x.pdf 1.2MB]` 长于 4 字会被当自由文本**建成任务**，
  //   两条都不是用户的本意（用户裁决 D3：默认不回，只如实记一条带类型标签的记录）。
  const isNonText = !!meta?.kind;
  // 去重键：有平台消息 id ⇒ 先查**持久**账（`wa_im_seen`，跨重启仍挡重投），内存 Map 再挡一层；
  //   没 id：文本按正文（30s 窗，防平台 webhook 重放）；非文本无正文可辨，**不猜**——
  //   宁可多记一行（可见的重复），不可静默吞掉用户第二张图（不可见的丢失）。
  const platformId = meta?.messageId ? String(meta.messageId) : '';
  if (platformId && isSeenPlatformId(ctx.db, ctx.channelId, fromUser, platformId)) {
    console.log('[IMRouter] 重复消息（平台 id 已见过），跳过');
    return;
  }
  const dedupKey = platformId
    ? `${ctx.channelType}:${fromUser}:id:${platformId}`
    : isNonText
      ? ''
      : `${ctx.channelType}:${fromUser}:${msgText.slice(0, 80)}`;
  if (dedupKey && isDuplicate(dedupKey)) { console.log('[IMRouter] 重复消息，跳过'); return; }

  // zx_20261112_1 B3「答」: 首聊判定必须在**当前行落库之前**读（当前行不能算"来过"）。
  //   读失败按"来过"处理——宁可不发欢迎，也不向老用户刷屏。
  let hadPrior = true;
  try { hadPrior = hasPriorInbound(ctx.db, ctx.channelId, fromUser); } catch { hadPrior = true; }

  // 存储入站消息（非文本附加真类型/文件名/大小，**增量**写——既有字段一字不动）
  // zx_20260920_1 M5: 行 id 提到 try **之外**——非文本分支要按 id 回填 `last_error`（落盘失败的真因）。
  const inboundId = crypto.randomUUID();
  try {
    ctx.db.prepare(
      'INSERT INTO wa_im_conversations (id, channel_id, external_user_id, message_json, direction, created_at) VALUES (?, ?, ?, ?, ?, datetime(\'now\'))'
    ).run(inboundId, ctx.channelId, fromUser, JSON.stringify({
      text,
      from_user_id: fromUser,
      chat_type: chatType,
      ...(meta?.kind ? { kind: meta.kind } : {}),
      ...(meta?.fileName ? { file_name: meta.fileName } : {}),
      ...(meta?.sizeBytes !== undefined ? { size_bytes: meta.sizeBytes } : {}),
      // zx_20260921 M1: **盘上哪一份**要留在这一行上——此前 `savedPath` 落盘成功却被丢掉，
      //   下一条消息因此无从取件（"件在盘上，路没修"）。成功写 `saved_path`、失败写 `media_error`，
      //   两者互斥、都**只在真发生时才写**（不写 null 占位，免得 `IS NOT NULL` 判空失效）。
      ...(meta?.savedPath ? { saved_path: meta.savedPath } : {}),
      ...(meta?.mediaError ? { media_error: meta.mediaError } : {}),
    }), 'inbound');
    // zx_20261002 M1: 载荷补「渠道名 / 件名 / 件大小 / 件类型」——此前只有 `preview: text.slice(0,60)`，
    //   跨页提醒于是只能显示半句话，看不出"谁、从哪个渠道、发来了什么件"。
    //   渠道名走一次 PK 查（`wa_im_channels.name`）。**取不到不阻断入站**：退回渠道类型，
    //   不因取名失败把整条入站事件丢掉（"提醒到得了"不该被一个显示名挡住）。
    let channelName = ctx.channelType;
    try {
      const row = ctx.db.prepare('SELECT name FROM wa_im_channels WHERE id = ?').get(ctx.channelId) as { name?: string } | undefined;
      if (row?.name) channelName = row.name;
    } catch { /* 取名失败退回渠道类型 */ }
    // zx_20260906 批4 (4a): IM 入站消息实时回推——落库后即发 im.message_inbound（瞬态，不落事件日志；
    // 正在查看该渠道的 IMPage 即时刷新，补上轮"入站未转发"遗留）
    void eventBus.emitTransient('im.message_inbound', {
      channelId: ctx.channelId,
      channel_id: ctx.channelId,
      channelType: ctx.channelType,
      channel_type: ctx.channelType,
      channelName,
      channel_name: channelName,
      fromUser,
      from_user_id: fromUser,
      preview: text.slice(0, 60),
      chatType,
      ...(meta?.kind ? { kind: meta.kind } : {}),
      ...(meta?.fileName ? { fileName: meta.fileName } : {}),
      ...(meta?.sizeBytes !== undefined ? { sizeBytes: meta.sizeBytes } : {}),
      createdAt: new Date().toISOString(),
    });
    // zx_20260912 M2(海德格尔·在场): 入站即刷新托盘未读账——不在 IM 页也能"知有人来过"。
    // 为 0 或不在托盘场景下代价极低（一次 COUNT + 至多一次菜单重建）；失败不影响消息处理。
    try { refreshImUnread(ctx.db); } catch { /* 未读不刷新不影响入站处理 */ }
  } catch (err) { console.error('[IMRouter] 存储消息失败:', (err as Error).message); }

  // ====== 风暴闸（zx_20260920 M1：**移到落库之后**）======
  // 病根（方案 §1.3-S1）：原先这一闸在 INSERT **之前** return ⇒ 命中即"不落库、不回话、不告警"，
  //   对话视图里查不到，用户也不知道自己那句话被吞了 —— 与"防刷屏"的本意（别把管道打爆）相比，
  //   多吞掉的是**证据**。现在：落库 + 入站事件 + 未读刷新**都已发生**，再压管道。
  // ⇒ 风暴命中 = **处理降级**，不是**证据消失**；GUI 里那几条消息立刻看得见（形状见 §2.2 洞穴喻）。
  {
    const v = stormVerdict(stormTracker.get(fromUser), Date.now());
    stormTracker.set(fromUser, v.next);
    if (v.storm) {
      imLogger.warn(`风暴闸：${fromUser.slice(0, 8)} ${v.next.count} 条/2s，已落库、暂缓处理，冷却 ${STORM_COOLDOWN_MS / 1000}s`);
      // 冷却期内**只提示一次**——提示本身不许变成刷屏（D3）。
      if (v.firstInCooldown) {
        // M2 起不再各点兜底：失败由 `ImContext.sendReply` 构造处统一落账并告警（见接口注释）。
        void ctx.sendReply(fromUser, STORM_NOTICE);
      }
      return;
    }
  }

  // zx_20260914 M1-2: 非文本消息**止步于此**——落库 + 发 inbound 事件 + 刷未读账都已完成
  //   （"消息到没到"已成立），但不进入下方任何指令/建任务/回话分支。
  //   依据：占位符长度落点恰好踩中两处误判（4 字→兜底回话；>4 字→建任务），
  //   且用户裁决 D3「默认不回」——不回话是**规定动作**，不是遗漏。
  //
  // zx_20260920_1 M5: D3 的唯一例外是**取了件的那一条**——落盘成功或失败**都必须回一句**
  //   （成功报落点、失败明说"没能落盘"+真因）。这一句是**固定文案的落地回执**，不是把媒体交给模型
  //   自由发挥：仍不进下方任何分支（R-3 反向钉锁死"非文本不进自由回复路"）。
  //   ⚠ 无取件动作的（无 mediaUrl，含其余四家）**行为一字不变**：只记一条、不回话。
  if (isNonText) {
    // zx_20261201_3 C7：语音件先转写再判短意图——可逆直接走既有建单路；不可逆先确认；
    //   转写失败如实说“没听清”，不假装“语音没内容”。图片/文件/其它媒体不进这一支。
    if (meta?.savedPath && isVoiceKind(meta.kind)) {
      const placeholder = nonTextPlaceholder(meta.kind ?? '', meta.fileName, meta.sizeBytes);
      let voiceText = text && text.trim() && text.trim() !== placeholder ? text.trim() : '';
      if (!voiceText) {
        if (!ctx.transcribeAudio) {
          void ctx.sendReply(fromUser, '收到语音，但本机没有可用的转写服务（未配置 audio 模型或 ffmpeg）。');
          return;
        }
        const tr = await ctx.transcribeAudio(meta.savedPath);
        if (!tr.ok) {
          void ctx.sendReply(fromUser, `收到语音，但没听清（转写失败：${tr.error || 'transcribe_failed'}）。`);
          return;
        }
        voiceText = tr.text.trim();
      }
      const route = classifyVoiceUtterance(voiceText);
      if (route.kind === 'task') {
        if (route.reversible) {
          await handleCreateTask(ctx, fromUser, route.prompt, inboundId, `收到语音：${route.prompt}`);
          return;
        }
        const pending = buildPendingIntent('create', route.prompt, Date.now());
        pendingIntentConfirmations.set(confirmationKey(ctx.channelType, fromUser), pending);
        void ctx.sendReply(fromUser, intentConfirmationPrompt('create', route.prompt));
        return;
      }
      // 非任务短意图：按媒体落点回执（不假装办了）。
      void ctx.sendReply(fromUser, mediaReceiptText({
        kind: meta.kind ?? '', fileName: meta.fileName, sizeBytes: meta.sizeBytes, savedPath: meta.savedPath,
      }));
      return;
    }
    if (meta?.savedPath || meta?.mediaError) {
      if (meta.mediaError) {
        // 行照落、账照记，但真因要留在**这一条**上（不新造列：`last_error` 既有）。
        // ⚠ 同一列在**入站行**上的语义是「本行媒体**落盘**失败的真因」——与出站行的「**送达**失败真因」
        //   是两回事（`direction = 'inbound'` 显式限定，免得日后一句全局 `last_error != ''` 被两种语义喂饱）。
        try {
          ctx.db.prepare("UPDATE wa_im_conversations SET last_error = ? WHERE id = ? AND direction = 'inbound'").run(meta.mediaError, inboundId);
        } catch (err) { console.error('[IMRouter] 回填入站媒体失败原因出错:', (err as Error).message); }
      }
      void ctx.sendReply(fromUser, mediaReceiptText({
        kind: meta?.kind ?? '',
        fileName: meta?.fileName,
        sizeBytes: meta?.sizeBytes,
        savedPath: meta?.savedPath,
        error: meta?.mediaError,
      }));
      console.log(`[IMRouter] 非文本消息已到场（kind=${meta?.kind}）${meta.savedPath ? '已落盘' : `落盘失败：${meta.mediaError}`}`);
      return;
    }
    console.log(`[IMRouter] 非文本消息已到场（kind=${meta?.kind}），不进入指令管道`);
    return;
  }

  // zx_20261112_1 B3「答」: 首条私聊的欢迎——**每渠道每用户终身一次**（会话行即标记，不新增列）。
  //   媒体消息与风暴冷却在上面已 return（不欢迎）；群聊、首条就是「帮助」也不发（帮助本身即全表）。
  //   欢迎先发、随后照常处理本条消息——用户既知道能说什么，也不丢这次的指令。
  let welcomeSent = false;
  if (!hadPrior && chatType !== 'group' && !HELP_REGEX.test(routeText)) {
    welcomeSent = true;
    await ctx.sendReply(fromUser, buildWelcomeText());
  }

  // zx_20261108_1 B3: 群聊里平台**未证实** @ 了机器人时，上下文分支（偏好/编号/终端配对/审批/回复/项目命令）
  //   一律不认领——否则一句「2」会把暂停任务在群里启动、"记住：…"会写进记忆、审批答复会被群里旁人消费。
  //   查询/帮助/问候仍可在下方判定里受理（它们不改世界）。
  const inGroupNoMention = chatType === 'group' && meta?.mentionsBot !== true;

  if (!inGroupNoMention) {
    // ====== 步骤-4: 任务候选澄清答复（zx_20261112_1 B3）======
    //   排在最前：上一条刚问过"回复编号暂停哪一个"，这个数字必须归那一问；
    //   若晚于项目选择/暂停任务列表，编号会被别路吃掉（与意图确认同一种次序病）。
    if (await handleTaskDisambiguation(ctx, fromUser, routeText, inboundId)) {
      markInboundRoute(ctx.db, inboundId, 'command', '回复候选编号——按前一条澄清问句处理');
      return;
    }

    // ====== 步骤-3.9: 暂停 / 继续任务（zx_20261112_1 B3）======
    if (await handleTaskPauseResume(ctx, fromUser, routeText, inboundId)) {
      markInboundRoute(ctx.db, inboundId, 'command', '命中「暂停/继续+任务名」——按任务控制处理');
      return;
    }

    // ====== 步骤-3.9.5: 任务查看 / 待审批 / 审批 / 重放（zx_20261220_3 S6）======
    if (await handleTaskOpsCommands(ctx, fromUser, routeText, inboundId)) {
      markInboundRoute(ctx.db, inboundId, 'command', '命中任务查看/待审批/审批/重放指令');
      return;
    }

    // ====== 步骤-3.5: 中置信意图的确认答复（zx_20261110_1 B2）======
    //   排在最前：上一条回话刚问过「确认/取消」，这两个词该被那一问认领；
    //   若排到审批之后，恰有任务审批时「是」会被审批吃掉，确认链就永远走不完。
    if (await handleIntentConfirmation(ctx, fromUser, routeText, inboundId)) {
      return;
    }

    // ====== 步骤-3: 记住偏好/习惯指令 ======
    if (handleRememberPreference(ctx, fromUser, routeText)) {
      markInboundRoute(ctx.db, inboundId, 'preference', '命中偏好句式——记入记忆，不建任务');
      return;
    }

    // ====== 步骤-2: 编号选择 ======
    if (handleNumberSelection(ctx, fromUser, routeText, inboundId)) {
      markInboundRoute(ctx.db, inboundId, 'selection', '纯编号——按项目/任务/审批候选处理');
      return;
    }

    // ====== 步骤-1: 外部终端**配对审批**（步骤-2 之后、步骤0 之前——见 `handleTerminalPairReply` 头注）======
    // zx_20261016_1 批三: 「同意接入 <核对码>」/「拒绝接入 <核对码>」走此路。
    //   ⚠ 与任务审批**两把尺**：本路只认「(同意|拒绝)接入」句式（`parsePairReply` 锚定）；裸「同意」/「是」
    //     仍归步骤0 的任务审批——两路语义不混（反证标本见 rr P-2）。
    if (handleTerminalPairReply(ctx, fromUser, routeText, chatType)) {
      markInboundRoute(ctx.db, inboundId, 'terminal_pair', '命中「同意/拒绝接入」——按终端配对审批处理');
      return;
    }
    // zx_20261129_4 甲：高风险设备计划的二次确认（「同意执行 <码>」/「拒绝执行 <码>」/「待确认计划」）。
    if (await handleIntentApprovalReply(ctx, fromUser, routeText, chatType)) {
      markInboundRoute(ctx.db, inboundId, 'intent_approval', '命中「同意/拒绝执行」——按设备计划二次确认处理');
      return;
    }

    // ====== 步骤-1.4: IM 撤销（zx_20261111_3「证」）======
    // 只认「撤销 / 撤回」两个词（**不含「取消」**——那是对审批/确认问句的答复，抢了会改既有语义）。
    // 排在这里：它是对"刚才那条指令"的回应，必须先于编号选择/审批/意图判定，否则会被别路吃掉。
    if (await handleUndo(ctx, fromUser, routeText)) {
      markInboundRoute(ctx.db, inboundId, 'command', '命中「撤销/撤回」——按 IM 建单撤销处理');
      return;
    }

    // ====== 步骤-0.5: IM 授权台（设备授权 / 跨机问答 / 终端接入）======
    // 语义与真源都不同于上面两路：配对读 `wa_external_terminals`，审批读暂停任务的回复队列；
    //   本台读 `wa_devices`（设备授权）与 `wa_event_log` 的 `node_dispatch`（跨机问答）。
    // 排在步骤0 之前：`回答 <码> …` 被当任务回复吃掉、`允许设备 <码>` 被建成任务，都是**同一种**次序病。
    if (await handleApprovalInbox(ctx, fromUser, routeText, chatType)) {
      markInboundRoute(ctx.db, inboundId, 'approval', '命中 IM 授权台指令——按设备/问答审批处理');
      return;
    }

    // ====== zx_20261222_1 W2：规范项目 IM 命令**先于**审批答复匹配 ======
    //   病根（M-19）：暂停任务的 ask_user 选项文案里含「A股今日计划」时，用户手动发的同一句
    //   项目命令会被 matchApprovalReply 的子串匹配吃成「用户选择」；规范命令不得被审批选项吞掉。
    if (hasExactProjectImCommand(ctx.db, routeText)) {
      if (await tryImCommand(ctx, fromUser, routeText)) {
        markInboundRoute(ctx.db, inboundId, 'command', '命中项目自配 IM 命令（先于审批答复）——直接执行');
        return;
      }
    }

    // ====== 步骤0: 审批队列检查（须先于自由回复路由）======
    // zx_20260911_2 M1(罗尔斯·同一规则 / 维特根斯坦·语言游戏): 次序倒置时，「是」/选项先被
    // handleAgentReply 当普通回复吃掉——审批语义(记录"用户确认执行"、消费额度、"已确认"/"已取消"回执)永不生效，
    // 多暂停任务时还按 updated_at 定向到错任务。checkPendingApproval 不匹配即 return false，故前移不牺牲自由回复。
    if (checkPendingApproval(ctx, fromUser, routeText)) {
      markInboundRoute(ctx.db, inboundId, 'approval', '命中待审批答复——按审批处理');
      return;
    }
    // A5: 审批回退DB扫描（队列失效/丢失时，DB扫描paused+[等待用户输入]选项匹配）
    if (checkDbApprovalFallback(ctx, fromUser, routeText)) {
      markInboundRoute(ctx.db, inboundId, 'approval', '命中暂停任务的 DB 审批回退——按审批处理');
      return;
    }

    // ====== 步骤1: Agent回复路由 ======
    if (handleAgentReply(ctx, fromUser, routeText, inboundId)) {
      markInboundRoute(ctx.db, inboundId, 'agent_reply', '命中在途任务的用户答复——投给该 run，不建新任务');
      return;
    }

    // ====== 步骤1: IM命令分发 ======
    if (await tryImCommand(ctx, fromUser, routeText)) {
      markInboundRoute(ctx.db, inboundId, 'command', '命中项目自配 IM 命令——直接执行');
      return;
    }
  }

  // ====== zx_20261217_2 S2: IM 一句话建定时任务（解析 → 确认 → 启用）======
  //   无定时词 ⇒ 返回 false 交回下方既有决定（不抢建单）；有定时词 ⇒ 认领（落草稿/澄清/高危转授权台）。
  if (!inGroupNoMention && (await handleScheduleIntent(ctx, fromUser, routeText, inboundId))) {
    return;
  }

  // ====== zx_20261108_1 B3: 意图判定（规则优先，LLM 只补规则未命中）======
  // zx_20261217_4 S4：家居意图提示——用**同一份设备台账**认出「房间 + 感受」两要素（缺一即 null，不抢话）。
  //   纯提示交给 `decideImIntent`：序次（查询之后、建单之前）与群聊门禁仍由它一处判。
  let homeIntentHint: MatchedHomeIntent | null = null;
  try {
    homeIntentHint = matchHomeIntent(routeText, listDevices(ctx.db as unknown as DeviceDb));
  } catch { /* 台账读失败 ⇒ 无提示（走原路），不阻断入站 */ }
  const decide = (llmIntent: ImIntentDecision['intent'] | null = null): ImIntentDecision => decideImIntent({
    text: routeText,
    chatType,
    ...(meta?.mentionsBot !== undefined ? { mentionsBot: meta.mentionsBot } : {}),
    hasProjectMention: hasProjectMention(routeText),
    ...(homeIntentHint ? { homeIntent: homeIntentHint } : {}),
    ...(llmIntent ? { llmIntent } : {}),
  });

  let decision = decide();
  /** zx_20261112_2 B2：模型补漏**试过但失败**要如实说，不能与「没听懂」共用一句话。 */
  let llmFailed = false;

  // LLM 只补「规则全不命中」的私聊/已 @ 消息。**长度是成本闸，不是建单依据**——
  //   不再有 `msgText.length > 4 ⇒ 建任务` 那条路（那是本轮要治的病根）。
  const LLM_INTENT_MIN_CHARS = 5;
  if (decision.route === 'ambiguous' && routeText.length >= LLM_INTENT_MIN_CHARS) {
    // zx_20260909 Y2a(少则得·断点回执): 落入耗时分类前先回一次性 busy ack，防"发消息后长时间无响应"的静默走廊。
    try {
      const busyRow = ctx.db.prepare("SELECT value FROM wa_settings WHERE key = 'im.busy_ack'").get() as { value?: string } | undefined;
      if (boolSetting(busyRow?.value)) await ctx.sendReply(fromUser, '⏳ 收到，正在理解你的消息…');
    } catch { /* busy ack 失败不阻断后续分类 */ }
    const llmResult = await classifyIntentWithLLM(ctx, routeText, fromUser);
    llmFailed = llmResult.failed;
    if (llmResult.intent) decision = decide(llmResult.intent);
  }

  markInboundDecision(ctx.db, inboundId, decision);

  // zx_20261217_4 S4：家居意图（「客厅有点热」）——与 `device_intent` 工具同一条意图链。
  if (decision.route === 'home_intent' && homeIntentHint) {
    await handleImHomeIntent(ctx, fromUser, routeText, homeIntentHint);
    return;
  }
  if (decision.route === 'help') { await handleHelp(ctx, fromUser); return; }
  if (decision.route === 'query') { await handleSystemQuery(ctx, fromUser); return; }
  if (decision.route === 'start') { await handleStartTask(ctx, fromUser, routeText, inboundId); return; }
  if (decision.route === 'create') { await handleCreateTask(ctx, fromUser, routeText, inboundId, intentEcho(decision, routeText)); return; }
  if (decision.route === 'greeting') {
    // zx_20261112_1 B3「答」: 首条已发过欢迎就不再重复问候（同一句话两遍＝刷屏）。
    if (!welcomeSent) {
      await ctx.sendReply(fromUser, '你好！我是工蚁 AI 助手。你可以：\n• 输入项目命令关键词（如「持仓」「信号」等）\n• 输入「创建任务+标题」新建任务\n• 输入「开始+任务名」启动暂停的任务\n• 输入「查看系统状态」了解运行情况');
    }
    return;
  }
  if (decision.route === 'group_gate') { await ctx.sendReply(fromUser, GROUP_REFUSAL_TEXT); return; }
  if (decision.route === 'group_silent') {
    console.log(`[IMRouter] 群聊未 @ 机器人，静默不处理: ${routeText.slice(0, 40)}`);
    return;
  }
  if (decision.route === 'llm') {
    // zx_20261110_1 B2: 模型判定是**中置信**——建单/启动有副作用，不直接执行，先请用户确认。
    //   查询/闲聊无副作用，照旧执行。
    if (decision.confidence === 'medium' && (decision.intent === 'create_task' || decision.intent === 'start_task')) {
      const kind: PendingIntentKind = decision.intent === 'create_task' ? 'create' : 'start';
      const pending = buildPendingIntent(kind, routeText, Date.now());
      pendingIntentConfirmations.set(confirmationKey(ctx.channelType, fromUser), pending);
      // 这一行的"理解"改记为确认分支（意图/置信仍留着），审计看得出"模型判了但没动手"。
      markInboundDecision(ctx.db, inboundId, {
        ...decision,
        route: 'confirmation',
        reason: `模型判定为中置信${kind === 'create' ? '建单' : '启动'}——先请用户确认，不直接执行`,
      });
      await ctx.sendReply(fromUser, intentConfirmationPrompt(kind, pending.summary));
      return;
    }
    if (decision.intent === 'start_task') { await handleStartTask(ctx, fromUser, routeText, inboundId); return; }
    if (decision.intent === 'query_status') { await handleSystemQuery(ctx, fromUser); return; }
    if (decision.intent === 'create_task') { await handleCreateTask(ctx, fromUser, routeText, inboundId, intentEcho(decision, routeText)); return; }
    await ctx.sendReply(fromUser, GENERAL_CHAT_TEXT);
    return;
  }

  // ====== 兜底：规则与模型都没给出可靠结论——**不建任务**，反问一句并给例子 ======
  // zx_20261112_2 B2：模型补漏**试过但失败**与「没听懂」分开说——前者是服务不可用，后者是话没说明白。
  await ctx.sendReply(fromUser, llmFailed ? LLM_UNAVAILABLE_TEXT : AMBIGUOUS_TEXT);
}

// ====== IM 命令分发（通道A） ======

async function tryImCommand(ctx: ImContext, toUser: string, msgText: string): Promise<boolean> {
  try {
    const projects = ctx.db.prepare("SELECT id, name, context_json, working_dir FROM wa_projects WHERE status = 'active'").all() as Array<{
      id: string; name: string; context_json: string; working_dir: string;
    }>;

    for (const proj of projects) {
      let ctxJson: Record<string, unknown> = {};
      try { ctxJson = JSON.parse(proj.context_json || '{}'); } catch {}
      const imCommands = ctxJson.im_commands as Record<string, { script: string; label: string; timeout_seconds?: number; hidden?: boolean }> | undefined;
      if (!imCommands) continue;

      // 关键词按**长度降序**匹配：`投顾回测` 是 `投顾回测报告` 的子串，按插入序匹配会让
      //   短名抢走长名的消息（命令表由项目自己维护，插入序不可依赖）。
      for (const [keyword, cmd] of Object.entries(imCommands).sort((a, b) => b[0].length - a[0].length)) {
        if (!msgText.includes(keyword)) continue;
        if (!cmd.script) continue;

        const workingDir = proj.working_dir || '';
        const label = cmd.label || keyword;
        console.log(`[IMRouter] IM命令匹配: 项目="${proj.name}" 关键词="${keyword}" 脚本="${cmd.script}"`);
        let stdoutBuf = '';
        let stderrBuf = '';

        try {
          const notifyDir = resolveNotificationDir();
          if (!fs.existsSync(notifyDir)) fs.mkdirSync(notifyDir, { recursive: true });

          const execDir = workingDir && fs.existsSync(workingDir) ? workingDir : process.cwd();

          // zx_20260911_4 M3-2(夏克特·错误归属 / 奥卡姆): 记下 spawn 时刻——命令侧只认
          // 「本次 spawn 之后生成」的产物。此前取目录里**最新**的非 P0_ 文件，会把 spawn 前
          // 就躺在目录里的旧播报当成本次命令的输出，还顺手 unlink 掉 F3 待发的那一条。
          const spawnTime = Date.now();

          // 异步执行脚本，不阻塞主线程（收集 stderr 用于失败时定位根因）
          await new Promise<void>((resolve, reject) => {
            // 超时可按命令配置（im_commands[].timeout_seconds），默认 10 分钟
            const timeout = (Number(cmd.timeout_seconds) || 10 * 60) * 1000;
            const proc = spawn(cmd.script, [], {
              cwd: execDir,
              // WA_IM_COMMAND=1: 标记「用户手动提问」通道——a-stock 投顾 push_gate 据此旁路告警去重
              //（A_20260914），使「投顾建议」这类手动命令当日第二次起不再被静默吞成"未生成输出文件"。
              // WA_IM_TEXT: 本轮 IM 原文透传（A_20261101_1 M10）——`/体检 300394`、`/费率 3050`
              //   这类带参命令此前拿不到用户输入（spawn 从不传 argv），只能回固定全文。接线方按
              //   `WA_IM_TEXT` 优先、argv 兜底解析；不读该变量的旧命令行为逐字节不变。
              env: { ...process.env, NOTIFICATION_PAYLOAD_DIR: notifyDir, WA_IM_COMMAND: '1', WA_IM_TEXT: msgText || '' },
              shell: true,
              stdio: 'pipe',
              timeout,
            });
            proc.stdout?.on('data', (d: Buffer) => { stdoutBuf += d.toString(); });
            proc.stderr?.on('data', (d: Buffer) => { stderrBuf += d.toString(); });
            const timer = setTimeout(() => {
              proc.kill('SIGTERM');
              imLogger.warn({ label, stderrTail: stderrBuf.slice(-2000) }, '[IMRouter] 命令超时，已 SIGTERM');
              reject(new Error(`命令超时(${timeout/1000}s): ${label}`));
            }, timeout);
            proc.on('close', (code) => {
              clearTimeout(timer);
              code === 0 ? resolve() : reject(new Error(`命令退出码=${code}`));
            });
            proc.on('error', (err) => { clearTimeout(timer); reject(err); });
          });

          // 读取通知目录下**本次 spawn 之后生成**的最新 .txt
          // 口径: `P0_` 归 F3（命令侧排除）; F3 侧拥有全部 .txt（含 P0_），两侧互不偷吃。
          let outputText = '';
          try {
            const files = fs.readdirSync(notifyDir)
              // zx_20260916 M3: 两路滤器的**差异**（`P0_`）如实保留，**共同项**（探针豁免）走同一份表。
              .filter(f => f.endsWith('.txt') && !f.startsWith('P0_') && !isProbeNotifyFile(f))
              .filter(f => { try { return fs.statSync(path.join(notifyDir, f)).mtimeMs >= spawnTime; } catch { return false; } })
              .sort().reverse();
            if (files.length > 0) {
              const latestPath = path.join(notifyDir, files[0]!);
              outputText = clipWithNotice(fs.readFileSync(latestPath, 'utf-8'), IM_ROUTER_OUTPUT_LIMIT);
              try { fs.unlinkSync(latestPath); } catch {}
            }
          } catch {}

          if (outputText) {
            await ctx.sendReply(toUser, outputText);
          } else {
            imLogger.warn({ label, stdoutTail: stdoutBuf.slice(-500), stderrTail: stderrBuf.slice(-2000) }, '[IMRouter] 命令成功但未生成输出文件');
            await ctx.sendReply(toUser, `${label}：命令已执行，但未生成输出文件。`);
          }
        } catch (execErr) {
          const errMsg = (execErr as Error).message;
          imLogger.error({ label, error: errMsg, stdoutTail: stdoutBuf.slice(-500), stderrTail: stderrBuf.slice(-2000) }, '[IMRouter] IM命令执行失败');
          console.error(`[IMRouter] IM命令执行失败: ${label}`, errMsg);
          // zx_20261208_1 D-A3：命令"被出口闸挡下"不等于"生成失败"——如实报"被挡"（先核对冲突、重试无用），
          //   别把"被挡"误导成"稍后重试可解"。a-stock 被挡时往 stdout 落 {"status":"blocked","reason":"…"}。
          const blockedReason = parseBlockedReason(stdoutBuf);
          if (blockedReason) {
            await ctx.sendReply(toUser, `❌ ${label}被出口闸挡下：${blockedReason}（先核对冲突，重试无用；拦截明细见出口拦截账）`);
          } else {
            await ctx.sendReply(toUser, `❌ ${label}生成失败，请稍后重试。`);
          }
        }
        return true; // 短路：第一个匹配即返回
      }
    }
  } catch (err) {
    console.error('[IMRouter] IM命令分发异常:', (err as Error).message);
  }
  return false; // 无匹配，继续后续路由
}

// ====== 「帮助」(M3-1) ======

/**
 * 「帮助」的唯一实现（维特根斯坦·语言游戏 / 米勒 7±2 / 奥卡姆）：
 * 只出**框架内置动词** + **各 active 项目自配的关键词**（`context_json.im_commands`，
 * object: keyword → {script,label}），按项目分组，一式「关键词 — label」。
 * **零新增命令词**（复用已被承诺的「帮助」/`help`）；**不出脚本路径**——细节不铺开。
 */
async function handleHelp(ctx: ImContext, fromUser: string): Promise<void> {
  // zx_20260924_1 M1: 内置动词那一栏**从指令表派生**（`services/im-commands.ts` 的 `BUILTIN_IM_COMMANDS`）
  //   ——名字与示例文案都取自那里，而**同一张表的 `match` 就是路由器真正用的谓词**。
  //   此处不再手写文案：改了例子，帮助与判定一起变；不改例子，机器不会偷偷不认。
  const lines: string[] = ['📖 可用指令'];
  for (const cmd of BUILTIN_IM_COMMANDS) lines.push(`· ${cmd.name} — ${cmd.example}`);

  const groups: string[] = [];
  try {
    const projects = ctx.db.prepare("SELECT name, context_json FROM wa_projects WHERE status = 'active' ORDER BY name").all() as Array<{ name: string; context_json: string }>;
    for (const proj of projects) {
      let ctxJson: Record<string, unknown> = {};
      try { ctxJson = JSON.parse(proj.context_json || '{}'); } catch { continue; }
      const cmds = ctxJson.im_commands;
      if (!cmds || typeof cmds !== 'object') continue;
      // 只列真的能跑起来的（有 script）；label 缺省回落关键词本身。
      // `hidden: true` = 旧名仍可发但不再占帮助列表（A_20261101_1：规范入口一律 A股 前缀，
      //   历史关键词保留路由零下线，新用户看到的只有项目化名称）。
      const rows = Object.entries(cmds as Record<string, { script?: string; label?: string; hidden?: boolean }>)
        .filter(([, c]) => c && typeof c === 'object' && !!c.script && c.hidden !== true);
      if (rows.length === 0) continue;
      groups.push(`【${proj.name}】`);
      for (const [keyword, c] of rows) groups.push(`· ${keyword} — ${c.label || keyword}`);
    }
  } catch { /* 项目命令读取失败不阻断内置动词 */ }

  if (groups.length > 0) lines.push('', ...groups);
  else lines.push('', '（暂无项目配置命令关键词）');
  await ctx.sendReply(fromUser, lines.join('\n'));
}

// ====== zx_20261220_3 S6：查看任务 / 待审批 / 重放 / 审批 ======

/** 按任务名/短码找任务（全状态；短码优先，标题包含匹配）。 */
function findTasksByQuery(db: Database.Database, query: string, statuses?: readonly string[]): Array<{ id: string; title: string; status: string; project_id: string }> {
  const q = String(query ?? '').trim();
  if (!q) return [];
  const statusClause = statuses && statuses.length ? `AND status IN (${statuses.map(() => '?').join(',')})` : '';
  const rows = db.prepare(
    `SELECT id, title, status, project_id FROM wa_tasks
      WHERE (id LIKE ? OR lower(title) LIKE lower(?)) ${statusClause}
      ORDER BY CASE WHEN id = ? THEN 0 WHEN id LIKE ? THEN 1 ELSE 2 END, datetime(updated_at) DESC, rowid DESC LIMIT 5`,
  ).all(`${q}%`, `%${q}%`, ...(statuses ?? []), q, `${q}%`) as Array<{ id: string; title?: string; status?: string; project_id?: string }>;
  return rows.map((r) => ({ id: String(r.id ?? ''), title: String(r.title ?? ''), status: String(r.status ?? ''), project_id: String(r.project_id ?? '') }));
}

function formatTaskCandidates(rows: ReadonlyArray<{ id: string; title: string; status: string }>): string {
  return rows.map((r, i) => `${i + 1}. [${r.id.slice(0, 8)}] 「${clipText(r.title, 36)}」 [${taskStatusWord(r.status)}]`).join('\n');
}

/** 查看任务：状态 + 等待问题/选项 + 最近一步/最近回复（不知道的不编）。 */
async function handleViewTask(ctx: ImContext, fromUser: string, query: string): Promise<void> {
  try {
    const rows = findTasksByQuery(ctx.db, query);
    if (rows.length === 0) {
      await ctx.sendReply(fromUser, `没找到匹配「${clipText(query, 30)}」的任务。可回复「查看系统状态」看近期任务。`);
      return;
    }
    const exact = rows.find((r) => r.id === query || r.id.startsWith(query) && query.length >= 6);
    if (!exact && rows.length > 1) {
      await ctx.sendReply(fromUser, `找到 ${rows.length} 个匹配任务，请回复「查看任务 <短码>」：\n${formatTaskCandidates(rows)}`);
      return;
    }
    const t = exact ?? rows[0]!;
    const lines = [`📋 「${clipText(t.title, 40)}」 [${taskStatusWord(t.status)}] 短码 ${t.id.slice(0, 8)}`];
    if (t.status === 'paused' || t.status === 'failed') {
      const ask = ctx.db.prepare(
        "SELECT content FROM wa_task_conversations WHERE task_id = ? AND content LIKE '%等待用户输入%' ORDER BY created_at DESC, rowid DESC LIMIT 1",
      ).get(t.id) as { content?: string } | undefined;
      if (ask?.content) {
        const raw = ask.content.replace(/^\[等待用户输入\]\s*/, '');
        const q = raw.replace(/\s*\[选项:[^\]]*\]$/, '').replace(/\n建议：[\s\S]*$/, '').trim();
        const opts = parseOptions(ask.content);
        if (q) lines.push(`等待回复：${clipText(q, 80)}${taskAwaitingMultiSelect(ctx.db, t.id) ? '（可多选）' : ''}`);
        if (opts.length) lines.push(`选项：${formatOptions(opts)}`);
      }
    }
    const step = lastStepOf(ctx, t.id);
    if (step) lines.push(`最近一条：${step}`);
    await ctx.sendReply(fromUser, lines.join('\n'));
  } catch (err) {
    imLogger.error({ error: (err as Error).message }, '[IMRouter] 查看任务失败');
    await ctx.sendReply(fromUser, '查看任务失败，请稍后重试。');
  }
}

/** 待审批清单（本渠道+本用户，2h 窗，与审批回退同一候选集）。 */
async function handlePendingApprovalList(ctx: ImContext, fromUser: string): Promise<void> {
  try {
    const views = listPendingApprovalViews(ctx.db, ctx.channelType, fromUser);
    if (views.length === 0) { await ctx.sendReply(fromUser, '当前没有待审批任务。'); return; }
    await ctx.sendReply(fromUser, `你有 ${views.length} 个待审批任务（回复「审批 <序号或短码> <选项>」处理）：\n${formatPendingApprovalViews(views)}`);
  } catch (err) {
    imLogger.error({ error: (err as Error).message }, '[IMRouter] 待审批清单失败');
    await ctx.sendReply(fromUser, '读取待审批任务失败，请稍后重试。');
  }
}

/** 审批 <序号或短码> <选项>：显式指定任务处理审批（歧义时最直接的出路）。 */
async function handleTaskApprovalCommand(ctx: ImContext, fromUser: string, target: string, replyText: string): Promise<void> {
  try {
    const views = listPendingApprovalViews(ctx.db, ctx.channelType, fromUser);
    if (views.length === 0) { await ctx.sendReply(fromUser, '当前没有待审批任务。'); return; }
    let picked: PendingApprovalView | undefined;
    if (/^\d{1,2}$/.test(target)) {
      const n = parseInt(target, 10);
      picked = views[n - 1];
    } else {
      const hits = views.filter((v) => v.id === target || v.id.startsWith(target));
      if (hits.length === 1) picked = hits[0];
      else if (hits.length > 1) { await ctx.sendReply(fromUser, `短码「${target}」匹配多个待审批任务，请用更长前缀。`); return; }
    }
    if (!picked) {
      await ctx.sendReply(fromUser, `没找到对应的待审批任务。回复「待审批」查看清单：\n${formatPendingApprovalViews(views)}`);
      return;
    }
    const reply = matchApprovalReply(picked.options, replyText, { multiSelect: taskAwaitingMultiSelect(ctx.db, picked.id) });
    if (!reply) {
      const opt = picked.options.length ? `可选：${formatOptions(picked.options)}（编号/文字均可）` : '回复「是」或「否」';
      await ctx.sendReply(fromUser, `这个回复对不上「${clipText(picked.title, 30)}」的选项：${opt}。`);
      return;
    }
    applyDbApprovalReply(ctx, fromUser, picked.id, picked.projectId, reply, replyText);
  } catch (err) {
    imLogger.error({ error: (err as Error).message }, '[IMRouter] 审批任务命令失败');
    await ctx.sendReply(fromUser, '处理审批失败，请稍后重试。');
  }
}

/** 重放失败任务：重启（保留对话）= resumeWithQuota + resume-ai-task；不新建任务、不收完成态任务。 */
async function handleReplayTask(ctx: ImContext, fromUser: string, query: string, inboundId?: string): Promise<void> {
  try {
    const rows = findTasksByQuery(ctx.db, query);
    if (rows.length === 0) {
      await ctx.sendReply(fromUser, `没找到匹配「${clipText(query, 30)}」的任务。「重放」只用于失败任务。`);
      return;
    }
    const exact = rows.find((r) => r.id === query || (r.id.startsWith(query) && query.length >= 6));
    const failed = rows.filter((r) => r.status === 'failed');
    if (!exact && rows.length > 1 && failed.length !== 1) {
      const replayable = rows.filter((r) => r.status === 'failed' || r.status === 'paused');
      if (replayable.length > 1) {
        await ctx.sendReply(fromUser, `找到 ${replayable.length} 个可重放/可继续任务，请回复「重放 <短码>」：\n${formatTaskCandidates(replayable)}`);
        return;
      }
    }
    const t = exact ?? failed[0] ?? rows[0]!;
    if (t.status === 'paused') {
      await ctx.sendReply(fromUser, `「${clipText(t.title, 30)}」目前是暂停状态——回复「继续+任务名」即可恢复；「重放」仅用于失败任务。`);
      return;
    }
    if (t.status !== 'failed') {
      await ctx.sendReply(fromUser, `「${clipText(t.title, 30)}」当前状态 [${taskStatusWord(t.status)}]，无需重放（重放只用于失败任务）。`);
      return;
    }
    resumeWithQuota(ctx.db, t.id);
    enqueueJob(ctx.db, 'resume-ai-task', {
      taskId: t.id, projectId: t.project_id, source: 'im', channel: ctx.channelType, externalUser: fromUser,
      message: '[IM重放] 重启失败任务（保留对话）', initiator: 'user',
    });
    linkInboundTask(ctx.db, inboundId, t.id);
    await ctx.sendReply(fromUser, `♻ 已重放（重启）任务「${clipText(t.title, 36)}」（保留原对话）。`);
  } catch (err) {
    imLogger.error({ error: (err as Error).message }, '[IMRouter] 重放任务失败');
    await ctx.sendReply(fromUser, '重放任务失败，请稍后重试。');
  }
}

/** 路由入口：四条新命令（查看任务/待审批/审批/重放），命中返回 true。 */
async function handleTaskOpsCommands(ctx: ImContext, fromUser: string, msgText: string, inboundId?: string): Promise<boolean> {
  const approvalCmd = parseTaskApprovalCommand(msgText);
  if (approvalCmd) {
    await handleTaskApprovalCommand(ctx, fromUser, approvalCmd.target, approvalCmd.reply);
    return true;
  }
  if (isPendingApprovalListCommand(msgText)) {
    await handlePendingApprovalList(ctx, fromUser);
    return true;
  }
  const viewQuery = parseViewTaskQuery(msgText);
  if (viewQuery) {
    await handleViewTask(ctx, fromUser, viewQuery);
    return true;
  }
  const replayQuery = parseReplayTaskQuery(msgText);
  if (replayQuery) {
    await handleReplayTask(ctx, fromUser, replayQuery, inboundId);
    return true;
  }
  return false;
}

// ====== 系统状态查询 ======

/** 下钻列几条（米勒 7±2：五条以内不必再数，超了就先看最上面那几条）。 */
const SYSTEM_QUERY_TASK_LIMIT = 5;

/** 按**码点**截断——`str.slice` 会把代理对（emoji）劈成两半变成乱码。 */
function clipText(s: string, max: number): string {
  const cps = [...s];
  return cps.length <= max ? s : cps.slice(0, max).join('') + '…';
}

/**
 * 时刻**标 UTC**：本仓 DB 时刻是 UTC（`datetime('now')`），`git`/`ps` 才是本地 +0800——
 * 两者不可混说（曾把 08:18–09:44(UTC) 与本地 17:28 并排比而得出错位先后）。
 * 读不出就如实说"时刻未记录"，不拿当前时间顶上。
 */
function stampUtc(t: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(t ?? ''));
  return m ? `${m[2]}-${m[3]} ${m[4]}:${m[5]} UTC` : '时刻未记录';
}

/**
 * 该任务的「最近一步」= 最后一条执行记录的**原文**（去 `[标签] ` 前缀 → 收空白 → 前 30 字）。
 * 读不到就**返回空串**（调用方只给标题与状态）——不编一句像样的"最近一步"。
 */
function lastStepOf(ctx: ImContext, taskId: string): string {
  try {
    const r = ctx.db.prepare(
      "SELECT content FROM wa_task_conversations WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1"
    ).get(taskId) as { content?: string } | undefined;
    const s = (r?.content ?? '').replace(/^\s*\[[^\]]{1,12}\]\s*/, '').replace(/\s+/g, ' ').trim();
    return s ? clipText(s, 30) : '';
  } catch {
    return '';
  }
}

/**
 * 任务级问答（zx_20260920_1 M6）。
 *
 * 病根（方案 §1 D5）：全函数只有六条 `COUNT(*)`——用户问「查看系统状态」只拿得到"运行中 2"，
 * **答不到"是哪两个"**。这与本轮其余病根同一形状：数**在册**了，事**答不出**。
 *
 * 治法：计数之上**下钻一层**——最近 5 条未终态任务的真标题 + 状态 + 最近一步，以及最近一条终态任务。
 * 三条纪律：
 *  ① **不新造命令词**（用户裁定 §五-8）：并入既有「查看」词，`QUERY_REGEX` 一字未改；
 *  ② **不吞「帮助」**（R-4）：`HELP_REGEX` 的认领点在 `routeImMessage` 里**先于**本函数，未动；
 *  ③ **不知道的不编**：状态词走 `taskStatusWord`（全仓唯一一份词表，未知状态**原文回显**）；
 *     时刻标 UTC；「最近一步」取不到就只给标题与状态。
 *
 * ⚠ 「未终态」取 `NOT IN ('completed','failed','archived')`——与 `task-accounting.ts` /
 *   `bottleneck-analyzer.ts` / `tools/control.ts` 等处**同一把尺**（`archived` 也是终态：
 *   否则已归档任务会常年挂在"进行中"里）。
 * ⚠ 排序用 `datetime(updated_at)` 而非裸 `updated_at` —— 见文件头「时刻列纪律」。
 */
async function handleSystemQuery(ctx: ImContext, toUser: string): Promise<void> {
  try {
    const projects = ctx.db.prepare('SELECT COUNT(*) as c FROM wa_projects').get() as { c: number };
    const tasks = ctx.db.prepare('SELECT COUNT(*) as c FROM wa_tasks').get() as { c: number };
    const running = ctx.db.prepare("SELECT COUNT(*) as c FROM wa_tasks WHERE status IN ('executing','running')").get() as { c: number };
    const paused = ctx.db.prepare("SELECT COUNT(*) as c FROM wa_tasks WHERE status = 'paused'").get() as { c: number };
    const completed = ctx.db.prepare("SELECT COUNT(*) as c FROM wa_tasks WHERE status = 'completed'").get() as { c: number };
    const failed = ctx.db.prepare("SELECT COUNT(*) as c FROM wa_tasks WHERE status = 'failed'").get() as { c: number };
    const activeProj = ctx.db.prepare("SELECT name FROM wa_projects WHERE status = 'active' LIMIT 5").all() as Array<{ name: string }>;
    // 下钻一层：**未终态**（进行中/暂停/待执行…）最近几条
    const activeTasks = ctx.db.prepare(
      `SELECT id, title, status FROM wa_tasks
       WHERE status NOT IN ('completed','failed','archived')
       ORDER BY datetime(updated_at) DESC LIMIT ?`
    ).all(SYSTEM_QUERY_TASK_LIMIT) as Array<{ id: string; title: string; status: string }>;
    // 终态里**最近一条**的结果（`datetime(...) AS t` 归一两种格式；读不出则 null，文案如实说"时刻未记录"）
    const lastTerminal = ctx.db.prepare(
      `SELECT title, status, datetime(updated_at) AS t FROM wa_tasks
       WHERE status IN ('completed','failed','archived')
       ORDER BY datetime(updated_at) DESC LIMIT 1`
    ).get() as { title: string; status: string; t: string | null } | undefined;

    const lines = [
      '📊 工蚁系统状态',
      `项目: ${projects.c} 个（活跃: ${activeProj.map(p => p.name).join('、') || '无'}）`,
      `任务: ${tasks.c} 个 | 运行中 ${running.c} | 暂停 ${paused.c} | 已完成 ${completed.c} | 失败 ${failed.c}`,
    ];
    if (activeTasks.length > 0) {
      lines.push('进行中:');
      for (const t of activeTasks) {
        const step = lastStepOf(ctx, t.id);
        lines.push(`· 「${clipText(t.title, 40)}」 [${taskStatusWord(t.status)}]${step ? ` ${step}` : ''}`);
      }
    } else {
      lines.push('进行中: （暂无进行中的任务）');
    }
    if (lastTerminal) {
      lines.push(`最近一条终态: 「${clipText(lastTerminal.title, 40)}」 [${taskStatusWord(lastTerminal.status)}] ${stampUtc(lastTerminal.t)}`);
    }
    await ctx.sendReply(toUser, lines.join('\n'));
  } catch (err) {
    // zx_20260929 M8-b（维特根斯坦·意义即使用 / 毛选·有据的话不许不说）：**用户话术与诊断详情分家**。
    //   原样把 `err.message` 拼进回执，用户读到的是 `SQLITE_ERROR: no such table: wa_tasks` 这类
    //   内部话——既解释不了"我该做什么"，又把栈上细节撒到一个不可控的对话框里。回执照旧**只说明
    //   「这件事没成、可稍后重试」**，真因入 `imLogger`（有据的话不许不说：**说给能看懂的人**）。
    imLogger.error({ error: (err as Error).message, channel: ctx.channelType }, '[IMRouter] 获取系统状态失败');
    await ctx.sendReply(toUser, '获取系统状态失败，请稍后重试。');
  }
}

// ====== 启动任务 ======

async function handleStartTask(ctx: ImContext, toUser: string, msgText: string, inboundId?: string): Promise<void> {
  let taskName = msgText.replace(START_REGEX, '').replace(/@\S+/g, '').trim();
  const quotedMatch = msgText.match(/[""「」]([^""「」]+)[""「」]/);
  if (quotedMatch) taskName = quotedMatch[1]!;

  try {
    if (taskName) {
      // zx_20261112_2 B2：**多命中不再闷头挑一条**——此前全库 `LIKE + LIMIT 1` 无排序、跨项目跨用户，
      //   同名的两张任务会随机选一张去启动。现在按最近更新排序取 5 条：1 条直接启动；多条列编号
      //   （复用暂停/继续的 5 分钟澄清机制，回复编号即启动）；0 条再走"列出可启动任务"。
      // 作用域与本渠道可恢复清单同源：只认**本用户**的任务或无 externalUser 的（GUI 建的），
      //   不跨用户命中（旧查询是全库 LIKE）。
      const candidates = ctx.db.prepare(
        `SELECT id, title, status FROM wa_tasks
          WHERE title LIKE ? AND status IN ('paused','failed')
            AND (json_extract(context_json,'$.externalUser') = ? OR json_extract(context_json,'$.externalUser') IS NULL)
          ORDER BY datetime(updated_at) DESC, rowid DESC LIMIT 5`,
      ).all(`%${taskName}%`, toUser) as Array<{ id: string; title: string; status: string }>;
      if (candidates.length === 1) {
        const task = candidates[0]!;
        // A9: 防WeChat重投——30s内已启动过的任务跳过（**不再静默**，见文件头 M8-d）
        // ⚠ 窗口须 `datetime(updated_at)` 归一（见文件头「时刻列纪律」）：裸比较下**同 UTC 日的 ISO 行恒为真**
        //   ⇒ 一条今晨暂停的任务会被当成「刚启动过」而吞掉用户的启动指令。
        const recent = ctx.db.prepare("SELECT id FROM wa_tasks WHERE id = ? AND datetime(updated_at) > datetime('now', '-30 seconds')").get(task.id) as { id: string } | undefined;
        if (recent) {
          // zx_20260929 M8-d: 命中重投闸 ⇒ **留痕 + 回执**。重投是平台/客户端的行为，用户不该替它承受沉默
          //   ——"发了没反应"与"真的没收到"在用户眼里是同一件事，故这里必须说一句。
          imLogger.info({ taskId: task.id, title: task.title, channel: ctx.channelType }, '[IMRouter] 启动指令→任务30s内已启动，按重投跳过');
          await ctx.sendReply(toUser, `⏳ 「${task.title}」30 秒内已受理，本次未重复启动（若已在执行中请稍候）。`);
          return;
        }
        // zx_20260910_3 M2d-a: IM 启动指令＝人工介入 → 恢复并返还目标偏离额度
        resumeWithQuota(ctx.db, task.id);
        enqueueJob(ctx.db, 'ai-task', { taskId: task.id, source: 'im', channel: ctx.channelType, externalUser: toUser });
        // zx_20261108_1 B3: 启动成功 ⇒ 入站行记下它启动的是哪张任务。
        linkInboundTask(ctx.db, inboundId, task.id);
        await ctx.sendReply(toUser, `✅ 已启动任务「${task.title}」`);
        return;
      }
      if (candidates.length > 1) {
        pendingTaskDisambiguations.set(
          `${ctx.channelType}:${toUser}`,
          buildDisambiguation('resume', candidates.map((r) => r.id)),
        );
        await ctx.sendReply(toUser, disambiguationPrompt('resume', candidates));
        return;
      }
    }
    // zx_20260911_4 M1-5: 与 handleNumberSelection 同一份查询——展示的编号就是可选择的编号
    const pausedTasks = listResumableTasks(ctx.db, ctx.channelType, toUser);
    if (pausedTasks.length === 0) { await ctx.sendReply(toUser, '当前没有可启动的任务。请先创建任务。'); return; }
    if (pausedTasks.length === 1) {
      const t = pausedTasks[0]!;
      // A9: 防WeChat重投——30s内已启动过的任务跳过（**不再静默**，同上一处 M8-d）
      // ⚠ 同上一处：窗口须 `datetime(updated_at)` 归一，否则 ISO 行会把用户的启动指令吞掉。
      const recent = ctx.db.prepare("SELECT id FROM wa_tasks WHERE id = ? AND datetime(updated_at) > datetime('now', '-30 seconds')").get(t.id) as { id: string } | undefined;
      if (recent) {
        imLogger.info({ taskId: t.id, title: t.title, channel: ctx.channelType }, '[IMRouter] 启动指令→任务30s内已启动，按重投跳过');
        await ctx.sendReply(toUser, `⏳ 「${t.title}」30 秒内已受理，本次未重复启动（若已在执行中请稍候）。`);
        return;
      }
      // zx_20260910_3 M2d-a: IM 启动指令（唯一任务自动启动）＝人工介入 → 恢复并返还目标偏离额度
      resumeWithQuota(ctx.db, t.id);
      enqueueJob(ctx.db, 'ai-task', { taskId: t.id, source: 'im', channel: ctx.channelType, externalUser: toUser });
      linkInboundTask(ctx.db, inboundId, t.id);
      await ctx.sendReply(toUser, `✅ 已自动启动「${t.title}」`);
      return;
    }
    const list = pausedTasks.map((t, i) => `${i + 1}. ${t.title}`).join('\n');
    await ctx.sendReply(toUser, `找到 ${pausedTasks.length} 个可启动的任务，请回复编号：\n${list}`);
  } catch (err) {
    // zx_20260929 M8-b: 同「获取系统状态」——回执只用用户话术，真因入日志（理由见该处注释）。
    imLogger.error({ error: (err as Error).message, channel: ctx.channelType }, '[IMRouter] 启动任务失败');
    await ctx.sendReply(toUser, '启动任务失败，请稍后重试。');
  }
}

// ====== LLM 意图分类 ======

/** 模型补漏的结局。`attempted`/`failed` 让路由能区分「没听懂」与「理解服务不可用」。 */
interface LlmIntentResult {
  intent: 'start_task' | 'query_status' | 'create_task' | 'general_chat' | null;
  attempted: boolean;
  failed: boolean;
  note: string;
}

/** 模型提示里的**有界上下文**（≤600 字）：项目名 / 可启动任务 / 上一条原话。 */
function buildLlmContext(ctx: ImContext, toUser: string): string {
  const lines: string[] = [];
  try {
    const projects = ctx.db.prepare(
      "SELECT name FROM wa_projects WHERE status = 'active' ORDER BY COALESCE(datetime(updated_at), datetime(created_at)) DESC LIMIT 5",
    ).all() as Array<{ name?: string }>;
    const names = projects.map((p) => String(p.name ?? '')).filter(Boolean);
    if (names.length) lines.push(`当前项目：${names.join('、')}`);
  } catch { /* 读不到项目就不带 */ }
  try {
    const resumable = listResumableTasks(ctx.db, ctx.channelType, toUser).slice(0, 5);
    if (resumable.length) lines.push(`可启动任务：${resumable.map((t) => t.title).join('、')}`);
  } catch { /* 读不到任务就不带 */ }
  try {
    const rows = ctx.db.prepare(
      "SELECT message_json FROM wa_im_conversations WHERE direction = 'inbound' AND external_user_id = ? ORDER BY rowid DESC LIMIT 2",
    ).all(toUser) as Array<{ message_json?: string }>;
    const prev = rows[1]?.message_json;
    if (prev) {
      const parsed = JSON.parse(prev) as { text?: unknown };
      const t = typeof parsed.text === 'string' ? parsed.text.trim() : '';
      if (t) lines.push(`上一条消息：${t.slice(0, 120)}`);
    }
  } catch { /* 读不到上文就不带 */ }
  return lines.join('\n').slice(0, 600);
}

async function classifyIntentWithLLM(ctx: ImContext, msgText: string, toUser: string): Promise<LlmIntentResult> {
  const fail = (note: string): LlmIntentResult => ({ intent: null, attempted: true, failed: true, note });
  try {
    // zx_20260930 M9: 此前**零认证头** + 只读 env（桌面不加载 `.env`）⇒ 恒 401；且 401 不抛、
    //   `if (!resp.ok) return null` 又把它咽掉 ⇒ 用户侧只是"不分类"，日志里连一行都没有。
    //   现走签名出路：身份 DB→env→缺省（`resolveAnsCreds` 一处真源），失败带 status 留痕。
    // zx_20261112_2 B2：排除 reasoning——思考模型会把 10 个输出 token 全用在思考上，回包为空。
    const r = await ansSignedRequest(resolveAnsCreds(ctx.db), '/api/v1/models/optimal', {
      method: 'POST',
      // 辅助路选型**只走这一档**（`auxModelRequest`）——排除 reasoning / 远端优先都由它一处定义，
      //   不在调用点手写 `excludeCapabilities`（否则同一件事两处各记一份）。
      body: auxModelRequest(),
      timeoutMs: 5000,
    });
    if (!r.ok) {
      const note = ansFailureNote(r);
      imLogger.warn({ detail: note }, '[IMRouter] 取模型失败（ANS）— 意图分类放弃');
      return fail(`取模型失败：${note}`);
    }
    const modelData = await r.response!.json() as { url?: string; api_key?: string; model_name?: string };
    // zx_20261110_1 B2: 缺 `model_name` 不再回落 `'gpt-3.5-turbo'`——那是**猜一个模型名**去请求：
    //   模型池里没有它就 404，而用户侧只看到"没理解"，真因（缺字段/回落名不可用）被同一个 null 盖住。
    if (!modelData.url || !modelData.api_key || !modelData.model_name) {
      imLogger.warn(
        { hasUrl: !!modelData.url, hasKey: !!modelData.api_key, hasModel: !!modelData.model_name },
        '[IMRouter] 模型条目缺 url/api_key/model_name——意图分类放弃（不回落默认模型名）',
      );
      return fail('模型条目缺字段');
    }

    const ctxText = buildLlmContext(ctx, toUser);
    const systemPrompt = '只输出一个词，不要解释、不要标点、不要引号：start_task(启动/恢复已有任务)、query_status(查询状态/进展)、create_task(明确要求新建任务/产出东西)、general_chat(闲聊/问候/天气/情绪/随口一说)。规则：只是随口聊聊或评论现状→general_chat，不要判成 create_task；只在用户明确要求开始做某件新事→create_task；只问进度状态→query_status'
      + (ctxText ? `\n已知上下文（只用于消歧，不要复述）：\n${ctxText}` : '');
    const classifyResp = await fetch(resolveChatCompletionsUrl(modelData.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modelData.api_key}` },
      body: JSON.stringify({
        model: modelData.model_name,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: msgText },
        ],
        max_tokens: 10,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!classifyResp.ok) {
      imLogger.warn({ status: classifyResp.status }, '[IMRouter] 意图分类请求失败——按无结论处理');
      return fail(`分类请求失败（HTTP ${classifyResp.status}）`);
    }
    const classifyData = await classifyResp.json() as { choices?: Array<{ message?: { content?: string } }>; usage?: unknown };
    // zx_20261220_3 S1：IM 意图分类补记辅助用量（走签名出路，函数体内仍恰 1 处 fetch——模型 chat 本身）。
    try {
      const billingClient: BillingPostClient = {
        post: (path, body) => ansSignedRequest(resolveAnsCreds(ctx.db), path, { method: 'POST', body, timeoutMs: 5000 }).then((rr) => {
          if (!rr.ok) return Promise.reject(new Error(ansFailureNote(rr)));
          return {};
        }),
      };
      reportAuxChatCompletion(billingClient, modelData.model_name, classifyData, undefined, auxPricingFromOptimal(modelData));
    } catch { /* 记账失败不阻断意图分类 */ }
    // zx_20261110_1 B2: **严格单 token**——`create_task, but maybe query_status` 这类回包一律不认。
    const raw = classifyData.choices?.[0]?.message?.content ?? '';
    const intent = parseIntentToken(raw);
    if (!intent) {
      imLogger.warn({ raw: raw.trim().slice(0, 80) }, '[IMRouter] 模型输出不是单一意图词——按无结论处理（不猜）');
      return fail('模型回包不是单一意图词');
    }
    return { intent, attempted: true, failed: false, note: '' };
  } catch (e) {
    imLogger.warn({ error: (e as Error)?.message }, '[IMRouter] 意图分类异常');
    return fail((e as Error)?.message || String(e));
  }
}

// ====== 创建任务 ======

/** A8: 根据名称解析项目（精确匹配优先，模糊匹配多结果时返回null） */
function resolveProject(db: Database.Database, name: string): { id: string; name: string } | null | undefined {
  const exact = db.prepare("SELECT id, name FROM wa_projects WHERE status = 'active' AND name = ? LIMIT 1").get(name) as { id: string; name: string } | undefined;
  if (exact) return exact;
  const fuzzy = db.prepare("SELECT id, name FROM wa_projects WHERE status = 'active' AND name LIKE ? ORDER BY created_at DESC").all(`%${name}%`) as Array<{ id: string; name: string }>;
  if (fuzzy.length === 1) return fuzzy[0]!;
  if (fuzzy.length > 1) return null;
  return undefined;
}

// ====== 无 @ 时的项目认领（zx_20260924_1 M2 / 挂账 H-1）======

/** 认领依据的两种形态（第三态是"没有依据"——@项目名 / 新建项目，回执不附依据）。 */
export type ProjectClaimBasis = 'recent' | 'most-active';

export interface ProjectClaim {
  id: string;
  name: string;
  basis: ProjectClaimBasis;
}

/**
 * 无 `@项目名` 时，"这句话落在哪个项目"的判据（**导出供受控回归直跑真实现**）。
 *
 * 病根（方案 §1.2 F2 / 挂账 H-1）：原兜底只有一条 `ORDER BY COUNT(t.id) DESC LIMIT 1`
 * ——**谁任务多就归谁**，与发消息的人、与这句话的内容**都无关**。在任务最多的项目上
 * （真库实测 A股智能投资顾问 150 / 次高 32），几乎每条无 @ 的 IM 消息都被它吸走。
 * 而"这句话跟谁有关"的判别信号**本来就在场**：该用户上一笔 IM 任务写在哪个项目
 * （`wa_tasks.context_json` 的 `{source:'im', channel, externalUser}`，见本文件三处同族写点）。
 *
 * 判据次序（《孙子兵法》知彼知己：先认得出对象，再谈落点）：
 *  ① `basis:'recent'` —— 该用户在本渠道**最近一笔 IM 任务**所属的**活跃**项目；
 *  ② 退 `basis:'most-active'` —— 现状的那条"最大活跃项目"（无历史时的退路）；
 *  ③ 无任何活跃项目 → `null`（调用方沿用既有"新建『IM对话项目』"）。
 *
 * ⚠ **JSON 形状的手抄两遍**：谓词走 SQL 的 `json_extract`（与 `listResumableTasks` /
 *   `listApprovalCandidates` 同一把尺），并加 `json_valid` 守卫——脏 `context_json`
 *   只会让**本行**落选，不会让整条查询抛错（抛错会把所有行一起退到②，那是"静默降级"）。
 *   读取侧的 `JSON.parse`（本文件他处）仍各自兜底，两者不互为前提。
 *
 * ⚠ **性能**（方案 §M2 第 4 条要求实测）：`json_extract` 走不了索引，本查询是**全表扫**。
 *   实测真库（`data/worker-ant-server.db`，127MB / 195 任务 / 4 活跃项目）**10ms**——
 *   量级上可接受，故**不新增列/生成列/索引**（不新造数据模型）；若日后任务量级涨到十万，
 *   再按方案的"LIMIT + 现有索引扫最近 N 条再筛"退化。
 *
 * ⚠ **`wa_im_conversations.project_id` 不在此路**（用户裁定 J-2，挂账 H-2）：该列在
 *   schema 里存在（`database.ts` 建表语句），但 `src/main` **全仓零写点**（所有 INSERT 显式列名
 *   且不含它）⇒ **恒 NULL**。本函数**既不读也不写**它——**不要**把"最近一笔"改从这个列取
 *   （它永远是空的，改了等于把认领判据换成"恒无依据"）。
 */
export function resolveProjectForUser(
  db: Database.Database,
  opts: { externalUser: string; channelType: string },
): ProjectClaim | null {
  const { externalUser, channelType } = opts;
  // ① 该用户在本渠道最近一笔 IM 任务所属的活跃项目
  try {
    const recent = db.prepare(
      `SELECT p.id AS id, p.name AS name FROM wa_tasks t
         JOIN wa_projects p ON p.id = t.project_id
        WHERE p.status = 'active'
          AND json_valid(t.context_json)
          AND json_extract(t.context_json,'$.source') = 'im'
          AND json_extract(t.context_json,'$.externalUser') = ?
          AND json_extract(t.context_json,'$.channel') = ?
        ORDER BY datetime(t.created_at) DESC, t.rowid DESC LIMIT 1`
    ).get(externalUser, channelType) as { id: string; name: string } | undefined;
    if (recent) return { id: recent.id, name: recent.name, basis: 'recent' };
  } catch { /* 查询本身出错（如库被换过）⇒ 如实现状退到②，不冒充"无历史" */ }

  // ② 现状退路：最大活跃项目（SQL 一字未改，只搬了家）
  try {
    const activeProj = db.prepare(
      "SELECT p.id, p.name FROM wa_projects p LEFT JOIN wa_tasks t ON t.project_id = p.id WHERE p.status = 'active' GROUP BY p.id ORDER BY COUNT(t.id) DESC LIMIT 1"
    ).get() as { id: string; name: string } | undefined;
    if (activeProj) return { id: activeProj.id, name: activeProj.name, basis: 'most-active' };
  } catch { /* 同①：读不到就是③ */ }

  return null;
}

/** 回执里那句"凭什么" —— **只在这两条依据上出现**（`null` = 无依据可言，不硬凑）。 */
export function projectBasisNote(basis: ProjectClaimBasis | null | undefined): string {
  if (basis === 'recent') return '（依据：你最近一笔 IM 任务所属项目）';
  if (basis === 'most-active') return '（依据：当前最活跃项目）';
  return '';
}

/** 提取落点标记——**唯一实现在 `core/im/task-input.ts`**（`parseImTargets`），路由只转调。 */
function extractMentions(msgText: string): { mentions: string[]; hashProjects: string[]; quoted: string[] } {
  return parseImTargets(msgText);
}

/**
 * zx_20260924_1 M3-b（J-7）：IM 建任务路「该不该自动拆解」的入口判据——**唯一实现**，供受控回归直跑。
 *
 * 两道闸缺一不可：
 *   ① 消息本身够大或命中关键词（V3 原有的入口条件，逐字照搬，未改口径）；
 *   ② 这个父任务**还没有在途子任务**（`alreadyDecomposed`，与引擎/计划路同一把尺）。
 *      改前只有 ① ⇒ 同一个父任务重入本路会二次建子（"防重复拆解"三路各写各的，IM 路干脆没有）。
 *
 * ⚠ ②数的是**在途**：子任务都做完之后再拆仍合法（那时确实还有活要干），不是"拆过一次就永久禁止"。
 */
export function shouldAutoDecomposeIm(db: Database.Database, parentTaskId: string, msgText: string): boolean {
  const bigEnough = msgText.length >= 100 || /(搭建|构建|创建系统|迁移|重构|开发一个|实现一个|做一个完整的)/.test(msgText);
  return bigEnough && !alreadyDecomposed(db as never, parentTaskId);
}

async function handleCreateTask(ctx: ImContext, toUser: string, msgText: string, inboundId?: string, echo?: string | null): Promise<void> {
  try {
    // zx_20261031_1 M1（名亦既有，夫亦将知止）: 标题/描述的清洗与切分**只此一处**（`core/im/task-input.ts`）——
    // 旧内联正则把任何空白当句界，中文夹英文时标题被切在半句（真标本：`把这周本仓库的 git 提交…`
    // 落库成了 `把这周本仓库的`）。中文句读仍为界，空格只在两侧都不是汉字时才为界。
    const { title, description: desc } = splitTaskInput(msgText);
    if (!title) { await ctx.sendReply(toUser, '请输入任务内容。'); return; }

    // A8/A10: @项目名解析 + isCreateProject（@不存在的项目名则创建新项目）
    // zx_20261112_2 B2「识」：提及先分三类——项目（优先）/ 岗位 / 未归位；不再只看 mentions[0]。
    const { mentions, hashProjects } = extractMentions(msgText);
    let projectId: string | undefined;
    let projectName = '';
    let positionId = '';
    let positionName = '';
    const unresolvedMentions: string[] = [];
    // zx_20261115_4 M4「识」：`项目#名称` 是**显式声明项目**，优先级最高——
    //   先解析它；解析不到时进同一条"列候选 + 追问"的路（用户以为存在，不能静默新建）。
    for (const hp of hashProjects) {
      const matched = resolveProject(ctx.db, hp);
      if (matched) {
        if (!projectId) { projectId = matched.id; projectName = matched.name; }
        continue;
      }
      if (!unresolvedMentions.includes(hp)) unresolvedMentions.push(hp);
    }
    /** zx_20261005 M7: 「为什么没按你的 @ 建新项目」的如实说明（并入最终回话，不静默改落点）。 */
    let quotaNote = '';
    for (const m of mentions) {
      const matched = resolveProject(ctx.db, m);
      if (matched) {
        if (!projectId) { projectId = matched.id; projectName = matched.name; }
        continue;
      }
      if (matched === null) {
        // 模糊匹配有多个结果 → 让用户选择（A7: 暂存候选列表供编号回复）
        const fuzzy = ctx.db.prepare("SELECT id, name FROM wa_projects WHERE status = 'active' AND name LIKE ? ORDER BY created_at DESC").all(`%${m}%`) as Array<{ id: string; name: string }>;
        // 同一用户同一时刻只留一个待答问题：追问项目时清掉岗位追问（zx_20261115_4 M2）。
        pendingPositionSelections.delete(`${ctx.channelType}:${toUser}`);
        pendingProjectSelections.set(`${ctx.channelType}:${toUser}`, { projects: fuzzy, taskText: msgText, expiresAt: Date.now() + 5 * 60_000, ...(positionId ? { positionId } : {}) });
        const list = fuzzy.map((p, i) => `${i + 1}. ${p.name}`).join('\n');
        await ctx.sendReply(toUser, `"@${m}" 匹配到多个项目：\n${list}\n\n请回复编号选择目标项目。`);
        return;
      }
      // 不是项目 ⇒ 看是不是岗位（岗位只认精确名；项目优先，同名不抢）。
      const pos = resolvePositionMention(ctx.db, m, '');
      if (pos.kind !== 'none') {
        if (!positionId) { positionId = pos.id; positionName = pos.name; }
        continue;
      }
      unresolvedMentions.push(m);
    }

    // zx_20261112_2 B2：**@ 打错不再静默建项目**。
    //   ① 句子里有强建单动词（「创建/新建/做一个…」）⇒ 用户就是要一个以它为名的新项目，照建（回执说清）；
    //   ② 否则列最近 3 个 active 项目让用户选；要新建就再发一句带强建单动词的（不新增命令词）。
    if (!projectId && unresolvedMentions.length > 0) {
      const missName = unresolvedMentions[0]!;
      // `项目#名称` 是**断言"它存在"**的写法 ⇒ 即使句子里有强建单动词也**不**静默新建，
      //   一律走"列最近项目 + 追问"（要新建请改用 `@` 或显式建项目）。
      const strongCreate = classifyImText(msgText).kind === 'create' && !hashProjects.includes(missName);
      if (!strongCreate) {
        const recent = ctx.db.prepare(
          "SELECT id, name FROM wa_projects WHERE status = 'active' ORDER BY COALESCE(datetime(updated_at), datetime(created_at)) DESC LIMIT 3",
        ).all() as Array<{ id: string; name: string }>;
        if (recent.length > 0) {
          pendingPositionSelections.delete(`${ctx.channelType}:${toUser}`);
          pendingProjectSelections.set(`${ctx.channelType}:${toUser}`, { projects: recent, taskText: msgText, expiresAt: Date.now() + 5 * 60_000, ...(positionId ? { positionId } : {}) });
          const list = recent.map((p, i) => `${i + 1}. ${p.name}`).join('\n');
          await ctx.sendReply(toUser,
            `没找到项目「${missName}」。最近的项目：\n${list}\n\n请回复编号选择；若要新建，请用「创建任务 … @${missName}」再发一次。`);
          return;
        }
        // 一个项目都没有 ⇒ 仍按建新处理（否则用户无路可走）。
      }
      // 强建单（或压根没有项目可落）⇒ 建新项目，但**回执明说新建了什么**。
      const refusal = projectQuotaRefusal(ctx.db);
      const fallback = refusal
        ? (ctx.db.prepare("SELECT id, name FROM wa_projects WHERE status = 'active' ORDER BY created_at DESC LIMIT 1").get() as { id: string; name: string } | undefined)
        : undefined;
      if (refusal && fallback) {
        projectId = fallback.id; projectName = fallback.name;
        quotaNote = `（未新建「${missName}」：${refusalWithContext(ctx.db, refusal, { requiredTier: PROJECT_QUOTA_UNLOCK_TIER }).replace(/\n/g, '')}本条落在项目「${fallback.name}」）`;
      } else {
        projectId = crypto.randomUUID();
        ctx.db.prepare("INSERT INTO wa_projects (id, name, description, status, owner_id) VALUES (?, ?, ?, 'active', ?)").run(projectId, missName, `通过IM创建的项目（@${missName}）`, resolveProjectOwnerId(ctx.db));
        projectName = missName;
        quotaNote = `（已新建项目「${missName}」）`;
      }
    }

    // zx_20260924_1 M2（《孙子兵法》知彼知己 / 《周易》言行枢机）: 无 @ 时的认领改由
    //   `resolveProjectForUser` 定，并**把依据带回给用户**（"说了落在哪，也要说凭什么"）。
    //   本项目来自 @项目名 时 `basis` 为 null（依据就是那句话里的 @，不必再附一句）。
    let basis: ProjectClaimBasis | null = null;
    if (!projectId) {
      const claim = resolveProjectForUser(ctx.db, { externalUser: toUser, channelType: ctx.channelType });
      if (claim) { projectId = claim.id; projectName = claim.name; basis = claim.basis; }
      else {
        // zx_20261005 M7: 同上一处——达档位上限则不建「IM对话项目」，落到最近的项目并如实说明。
        const refusal = projectQuotaRefusal(ctx.db);
        const fallback = refusal
          ? (ctx.db.prepare("SELECT id, name FROM wa_projects WHERE status = 'active' ORDER BY created_at DESC LIMIT 1").get() as { id: string; name: string } | undefined)
          : undefined;
        if (refusal && fallback) {
          projectId = fallback.id; projectName = fallback.name;
          quotaNote = `（未新建「IM对话项目」：${refusalWithContext(ctx.db, refusal, { requiredTier: PROJECT_QUOTA_UNLOCK_TIER }).replace(/\n/g, '')}本条落在项目「${fallback.name}」）`;
        } else {
          projectId = crypto.randomUUID();
          ctx.db.prepare("INSERT INTO wa_projects (id, name, description, status, owner_id) VALUES (?, ?, ?, 'active', ?)").run(projectId, 'IM对话项目', '通过IM自动创建的项目', resolveProjectOwnerId(ctx.db));
          projectName = 'IM对话项目';
        }
      }
    }
    // zx_20261112_2 B2：项目定下来后再问一次岗位（是否在本项目启用）——三种失败各自说清，不静默丢。
    if (positionId) {
      const check = resolvePositionMention(ctx.db, positionName, projectId ?? '');
      if (check.kind !== 'ok') {
        await ctx.sendReply(toUser, positionMentionRefusalText(check));
        return;
      }
      positionId = check.id;
    }
    // zx_20261115_3 M4「传」：未 @岗位 且项目恰好一个启用岗位 ⇒ 默认指派（回执明示"按项目默认"）。
    let positionDefaulted = false;
    if (!positionId && projectId && readBoolSetting(ctx.db as never, 'position.default_from_project')) {
      const def = defaultPositionForProject(ctx.db as never, projectId);
      if (def) { positionId = def.id; positionName = def.name; positionDefaulted = true; }
    }
    // zx_20261115_4 M2「岗」：项目绑了 ≥2 个启用岗位、消息又没 @岗位 ⇒ **问一次**（有历史则沿用）。
    //   判据全在 `core/im/position-prompt.ts`；这里只做三件事：沿用 / 追问 / 什么都不做。
    //   0 个岗位与恰好 1 个岗位**不走本支**——不替没打算用岗位的人制造审讯。
    let positionReused = false;
    if (!positionId && projectId) {
      const decision = positionPromptDecision(ctx.db as never, {
        projectId,
        externalUser: toUser,
        channelType: ctx.channelType,
        mentionedPosition: false,
        enabled: readBoolSetting(ctx.db as never, 'position.ask_when_multiple'),
        nowMs: Date.now(),
      });
      if (decision.kind === 'reuse') {
        positionId = decision.positionId;
        positionName = decision.positionName;
        positionReused = true;
      } else if (decision.kind === 'ask') {
        pendingPositionSelections.set(`${ctx.channelType}:${toUser}`, {
          projectId,
          projectName,
          taskText: msgText,
          options: decision.options,
          expiresAt: Date.now() + 5 * 60_000,
        });
        // 同一个 key 上只能有一个待答问题——项目选择先清掉（本支项目已定，留着只会抢编号）。
        pendingProjectSelections.delete(`${ctx.channelType}:${toUser}`);
        await ctx.sendReply(toUser, positionPromptText(decision));
        return;
      }
    }
    const basisNote = projectBasisNote(basis);
    // zx_20261112_2 B2：指了岗位就在回执里点名（用户能核对「派给谁」）。
    // zx_20261115_4 M2：沿用上次时另给一句，让人知道这是"记住的"而不是"猜的"。
    const positionNote = positionId
      ? ` · 岗位: ${positionName}${positionDefaulted ? '（按项目默认）' : ''}${positionReused ? positionReuseNote({ kind: 'reuse', positionId, positionName, lastUsedAtMs: null }) : ''}`
      : '';
    // zx_20261111_3「证」：回执自证那一行（「我理解成…」+ 撤销指引）。空则不占行。
    const echoLine = echo ? `\n${echo}` : '';

    const taskId = crypto.randomUUID();
    const isShortMessage = msgText.length <= 10;
    const status = isShortMessage ? 'paused' : 'pending';

    const taskCtx: Record<string, unknown> = {
      source: 'im', channel: ctx.channelType, externalUser: toUser,
      // zx_20261120_3 M1：IM 建单来源——@岗位/沿用记“显式”，项目默认记“项目默认”，无岗位记“无”。
      position_source: positionId ? (positionDefaulted ? 'project_default' : 'explicit') : 'none',
    };
    ctx.db.prepare(
      'INSERT INTO wa_tasks (id, project_id, title, description, priority, status, position_id, context_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(taskId, projectId, title, desc, 1, status, positionId, JSON.stringify(taskCtx));
    // zx_20261108_1 B3: 建单成功 ⇒ 入站行记下它落到了哪张任务（界面据此可跳任务）。
    linkInboundTask(ctx.db, inboundId, taskId);
    // zx_20261111_3「证」：记下"刚才这条"——撤销窗 10 分钟（窗口与判定在 `core/im-echo.ts`）。
    lastCreatedImTask.set(`${ctx.channelType}:${toUser}`, { taskId, at: Date.now() });

    // zx_20260921 M1 / zx_20260924 §2e: **把刚收到的那一件挂上来**（"先发图、再说话"）。
    //   位置刻意压到 INSERT **之后**：取件是**取即消费**的，放在任何一条早退（@项目名对不上、编号选择）之前，
    //   一次追问就会把用户的件吃掉；INSERT 之后是第一条"这件事已经决定了"的位置。
    //   两条路（建任务 / 回复既有任务）共用同一个出口 `attachPendingMediaToTask`——用户 2026-09-24 裁定
    //   「件挂到本条文字最终落到的那张任务上」，故取件不该只认得建任务这一条路。
    const pendingMedia = attachPendingMediaToTask(ctx.db, {
      channelId: ctx.channelId, externalUser: toUser, channelType: ctx.channelType, taskId,
      ...(inboundId ? { beforeId: inboundId } : {}),
    });
    if (pendingMedia) console.log(`[IMRouter] 附件已挂到新任务: task=${taskId.slice(0, 8)} file=${pendingMedia.fileName ?? pendingMedia.path}`);

    // zx_20261107_1 B5：拆解未成（预检/闸）时的如实说明——挂到下面那条单任务回执上，不另发一条。
    let decomposeNote = '';
    // V3: 天下大事必作于细——大任务自动拆解（长消息或含搭建/构建/迁移等关键词）
    // zx_20260924_1 M3-b（J-7）：入口判据收成 `shouldAutoDecomposeIm` 一处——**补上了此前缺的那一层**
    //   「这个父任务是不是已经有在途子任务」（`alreadyDecomposed`，全仓唯一实现，判据 = 在途子数 > 0）。
    //   旧写法只有消息尺寸/关键词一道闸 ⇒ 重入本路即会二次建子；引擎路当时另有一句同样意思的判据
    //   （"防重复拆解"曾分家两处各说各话），现两路同问一处实现。
    if (status === 'pending' && shouldAutoDecomposeIm(ctx.db, taskId, msgText)) {
      try {
        // A2 (2026-08-31): 读历史拆解模式（王阳明事上磨练——参考历史成功拆解），传入 decomposeTask
        // zx_20261002 M6（「同一件事，才叫重复」）：取法/拼串改取**一处真源** `loadDecompositionPatterns`
        //   ——此前只有本路会读它，引擎路每次冷启动、同一项目里两路拆出来的粒度不一致。
        const decompositionPatterns = loadDecompositionPatterns(ctx.db, projectId);
        // zx_20260930 M9: 身份**现取**（DB `wa_settings` → env → 缺省，一处真源 `resolveAnsCreds`）——
        //   此前本路只读 `process.env`，而桌面 main **不加载 `.env`** ⇒ 拿不到 secret、请求恒 401。
        const template = await decomposeTask(msgText, {
          deps: makeEnvDecomposeDeps(resolveAnsCreds(ctx.db)),
          patterns: decompositionPatterns,
          // zx_20261018_3 批二: 真失败留痕（与引擎/启动路同一口径）。父任务随后仍按单任务入队
          //   ——"拆不成"不等于"做不成"，不阻断（本分支之外的既有路照走）。
          onFailure: (reason) => {
            ctx.db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, ?, ?, ?)').run(
              crypto.randomUUID(), taskId, 'system',
              `[智能拆解] 未能拆解（${reason}），本任务按单任务执行。`,
            );
          },
        });
        if (template.length >= 2) {
          // zx_20260929 M5-c（维特根斯坦·意义即用法）：「模板 → `wa_tasks` 行」**归一处**。
          //   此前本文件自带**第二份**落行实现（广度闸 / 序号→id 映射 / priority 换算 / `depth: 1` 硬编码，
          //   逐行抄自 `task-decompose.ts`）——同一件事两处各说各话，唯一实现里改了这里不跟就是"名实不符"
          //   的温床（本仓 G-1：不新造第二份实现）。
          //   落行三件守卫（深度闸 `MAX_TASK_DEPTH` / 广度闸 `childBreadthRefusal` / 自环过滤
          //   `resolveIndexDeps(..., selfId)`）现全部由那**一份**承担；`depth: 0` ⇒ 子任务深度 = 1（旧硬编码值）。
          //   ⚠ 父任务的状态与拆解标记仍由本路自己写（见下），「不重写状态」这一既有约束不变。
          // zx_20261107_1 B5：与引擎路同取数、同判据；取不到预检环境 ⇒ 不预检（旧行为）。
          const preflight = await collectPreflightContext(ctx.db, { projectId });
          const r = planSubtasksFromTemplate(ctx.db, {
            parentTaskId: taskId, projectId, template, depth: 0, source: 'auto-decompose',
            contextExtra: { source: 'im', channel: ctx.channelType, externalUser: toUser },
            ...(preflight ? { preflight } : {}),
          });
          if (r.created === 0) {
            // zx_20261107_1 B5：预检/闸未通过 ⇒ **不落子任务、不写拆解标记**，如实说因并按单任务执行。
            //   此前此处对 `created===0` 毫无分支 ⇒ 会回"已拆分为 0 个子任务"并 `return`，
            //   父任务留在 pending 却**从未入队**（死单）。预检抬高了这条路的可见度，必须一并堵上。
            const why = r.preflight?.reason ?? r.refusal ?? '未能建出子任务';
            ctx.db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, ?, ?, ?)').run(
              crypto.randomUUID(), taskId, 'system',
              `[智能拆解] 未能拆分（${why}），本任务按单任务执行。`,
            );
            decomposeNote = `（未能拆分：${why}；已按单任务执行）`;
          } else {
            const { created, planned, noDepCount, droppedDepNotes, inferredDeps } = r;
            // zx_20260913 M3-1: 父**留在** `pending`——原写 `planning`，而 planning 只由 30 分钟超时收割转 paused
            // ⇒ 父永不动工。父由上面的 INSERT 已落 `pending`（本分支仅 `status === 'pending'` 时进入），故此处
            // 只补拆解标记，**不重写状态**：同值写无意义，且 IM 侧「恢复必返还额度」的既有约束要求
            // 一切 `status = 'pending'` 写点都走 resumeWithQuota（本处非恢复，亦不该冒充）。
            ctx.db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json,'{}'), '$.auto_decomposed', json('true')), updated_at = datetime('now') WHERE id = ?").run(taskId);
            recordInferredDeps(ctx.db, taskId, inferredDeps);
            const childList = template.slice(0, created).map((t, i) => `${i + 1}. ${t.title}`).join('\n');
            // zx_20261013_2 批三: 没拆满时**明说**——那句话由 `shortfallNotice` 一处产出（与引擎路同源，
            //   不在此另写一份）；此前这里只落"其余未建"= **死路**，没说还能怎么补。
            const shortfall = shortfallNotice(planned, created);
            // zx_20261106_1 M3：判据有派生/缺失时如实报数（IM 路父任务通常无判据 ⇒ 多为自动派生）。
            const builtTemplate = template.slice(0, created);
            const derivedAcceptance = builtTemplate.filter((t) => t.acceptance_source === 'derived_parent' || t.acceptance_source === 'derived_generic').length;
            const missingAcceptance = builtTemplate.filter((t) => t.acceptance_source === 'missing').length;
            ctx.db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, ?, ?, ?)').run(
              crypto.randomUUID(), taskId, 'system',
              `[智能拆解] 任务较大，已自动拆分为${created}个子任务（状态 pending；无前置者可立即执行，有前置者待前置完成后自动启动）：\n${childList}`
              + (shortfall ? `\n（未建满：${shortfall}）` : '')
              // zx_20261018_3 批二: 被丢的成环边**点名**（同一句由 `droppedDepsNotice` 一处产出）。
              + droppedDepsNotice(droppedDepNotes)
              + acceptanceSourcesNotice(derivedAcceptance, missingAcceptance),
            );
            // zx_20260916_3 M1: 报数取**真实建出数**（created），截断时如实说明。
            const truncated = shortfall ? `（未建满：${shortfall}）` : '';
            await ctx.sendReply(toUser, `✅ 已创建任务「${title}」并自动拆解为${created}个子任务（项目: ${projectName}${positionNote}）${basisNote}${quotaNote}${truncated}。子任务已置为待执行：其中 ${noDepCount} 个无前置可立即动工，其余待前置完成后自动启动。${echoLine}`);
            return;
          }
        }
      } catch { /* 拆解失败则按普通任务执行 */ }
    }

    if (status === 'pending') {
      enqueueJob(ctx.db, 'ai-task', { taskId, projectId, source: 'im', channel: ctx.channelType, externalUser: toUser });
      await ctx.sendReply(toUser, `✅ 已创建任务「${title}」并自动执行（项目: ${projectName}${positionNote}）${basisNote}${quotaNote}${decomposeNote}${echoLine}`);
    } else {
      await ctx.sendReply(toUser, `📝 已创建任务「${title}」（项目: ${projectName}${positionNote}）${basisNote}${quotaNote}${decomposeNote}。输入「开始」启动执行。${echoLine}`);
    }
  } catch (err) {
    // zx_20260929 M8-b: 同「获取系统状态」——回执只用用户话术，真因入日志（理由见该处注释）。
    imLogger.error({ error: (err as Error).message, channel: ctx.channelType }, '[IMRouter] 创建任务失败');
    await ctx.sendReply(toUser, '创建任务失败，请稍后重试。');
  }
}
