/**
 * 「置暂停」的**唯一写入口**——状态 / 因 / 事件 / 告知，一次写全。
 *
 * 为什么需要它：zx_20260917 M0 实测，全量 `src/main` 下 24 处 `UPDATE wa_tasks SET status = 'paused'`
 * 直写点里 **20 处不写因**（另 2 处经变量写状态、字面扫描看不见），于是：
 *   - `wa_event_log` 里 97 条暂停事件 **89 条 `reason` 为空** —— 人或调度器都不知道该等、还是该救；
 *   - `pause-reason.ts` 开篇自称「一处真源」成了一句空话：写点根本不从它取。
 *
 * 本函数把这些写点收成一个语义化入口，`reason` **必填**（取值域 `PauseReason`）——
 * 「无因暂停」在类型层**不可表达**。此后凡绕过本函数直写 `status='paused'` 的即算回归
 * （判据见 `scripts/rr_zx_20260917.ts`）。
 *
 * 为什么**不**落在 `pause-reason.ts`：那里是"因"的**词表**，且已被 `task-notice.ts` 静态引用；
 * 而本模块必须静态引用 `im/im-notify.ts`（→ `task-notice.ts`），放一起即形成
 * `pause-reason → task-notice → pause-reason` 静态环（本仓既有纪律：能避的静态环一律避）。
 * 词表仍只此一份（`pause-reason.ts`），本模块只做"写"。
 *
 * 为什么**不**收 `projectId` 形参：本函数本就要读该任务行取 `context_json`，`project_id` 从**同一行**取即可；
 * 调用方转述与账各说各话正是本仓反复治过的病（同 `buildTaskNotice` 的"**不信任调用方的转述**"）。
 */
import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { DEFAULT_WATCHDOG } from './exec-watchdog.js';
import { eventBus } from './event-bus.js';
import { markPauseNeeded } from './im/im-notify.js';
import type { PauseReason } from './pause-reason.js';
import { PAUSE_REASON_CHILDREN_INCOMPLETE, PAUSE_REASON_POLICY_PAUSED, PAUSE_REASON_AI_SDK_UNAVAILABLE, PAUSE_REASON_RUN_TIMEOUT, pauseReasonLabel, pauseSettlesParent } from './pause-reason.js';
import { isTerminalStatus } from './task-jobs.js';
import { markGoalNotAchieved } from './task-outcome.js';

/**
 * zx_20260910_1 M2: 持久化「当前悬置的等待输入」到 ctxJson.awaiting_input —— 桌面任务详情页横幅的唯一真源。
 * ask_user 与门禁两条暂停路径共用（两条路径的真源必须同形，此前门禁只写会话标记、不写此字段，刷新后即丢）。
 * 每次**整体覆盖**不做字段合并，故 asked_at 恒为该次暂停的时间戳（M4 重复提交判据依赖此语义）；
 * 恢复时由 task:resume / task:respond 清除。
 *
 * zx_20260915 P0-5(d): 返回值 = 它写下的 `asked_at`（异常时 `null`）。姊妹事件 `task.awaiting_input`
 * 的 payload 从此**不自造时间戳**——自造就与库里的值分家，而 P0-5 的溯源判据正是
 * "事件的 asked_at **等于** ctx.awaiting_input.asked_at（同源，不重算）"。
 * 返回值是**纯增量**：既有调用方此前全部忽略返回值，零破坏。
 *
 * zx_20261209_1 S4 收口：从 `agent-executor.ts` 抽出（执行体有 R-75a 行数棘轮；
 * 本函数同属暂停域，与 `pauseTask` 同居一模块，语义上更近）。
 */
export function persistAwaitingInput(
  db: Database.Database,
  taskId: string,
  /*
   * zx_20261216_4 S6（修 M-05）：`multiSelect?: boolean` —— 多选 ask_user 的标记随载荷一起落库
   *   （`context_json.awaiting_input.multiSelect`），渲染层据此渲染复选而非单选按钮。
   *   统一规范成布尔：未传 ⇒ false（单选默认 false，与 `control.ts` 的 `args.multiSelect ?? false` 同口径）。
   */
  input: { question: string; options: string[]; decision_type: string; recommendation?: string; multiSelect?: boolean },
): string | null {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string } | undefined;
    const actx = JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
    const askedAt = new Date().toISOString();
    // zx_20261216_4 S6（修 M-05）：多选标记先归一成布尔（未传 ⇒ false = 单选），再随载荷整体覆盖落库。
    const payload = { ...input, multiSelect: input.multiSelect === true };
    actx.awaiting_input = { ...payload, asked_at: askedAt };
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(actx), taskId);
    return askedAt;
  } catch { /* 持久化失败不阻断暂停 */ return null; }
}

/**
 * zx_20261210_1 S4（I12）：watchdog 判“中止未被观测（孤儿）”时按超时**落暂停**。
 *
 * 旧实现只注销 run 句柄、不改状态 ⇒ 任务卡在 `executing`，10 分钟后才被自愈以 `exec_timeout`
 * 收掉；用户看到的“执行超时无心跳”并非真实原因。本函数只在该任务仍处于执行态时落暂停，
 * 真实因由 `ai_sdk_unavailable` + 如实附注；重复调用无副作用（终态/已暂停不再写）。
 */
/**
 * zx_20261210_2 S1：SDK 连续失败暂停的**诊断附注**——疑似配额/端点无响应 + 上次成功模型与用量。
 * 只做只读派生；任何异常回空串（不阻断暂停）。
 */
export function buildSdkFailureHint(db: Database.Database, taskId: string, errMsg: string): string {
  try {
    const diag = db.prepare("SELECT json_extract(context_json, '$.last_model') AS m, json_extract(context_json, '$.tokens_used') AS t FROM wa_tasks WHERE id = ?").get(taskId) as { m?: string | null; t?: number | null } | undefined;
    const parts: string[] = [];
    if (/statusCode\s*[=:]\s*0|no response|无响应|timed out|fetch failed/i.test(errMsg)) parts.push('端点无响应或疑似上游配额耗尽');
    if (diag?.m) parts.push(`上次成功模型 ${diag.m}${typeof diag.t === 'number' ? ` / ${diag.t} tokens` : ''}`);
    return parts.length > 0 ? `（${parts.join('；')}）` : '';
  } catch { return ''; }
}

export function pauseForWatchdogOrphan(db: Database.Database, taskId: string, idleMs: unknown): void {
  try {
    const st = db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(taskId) as { status?: string } | undefined;
    if (st?.status && ['executing', 'running', 'preparing'].includes(String(st.status))) {
      // zx_20261214_3 B2（M17）：秒数派生自 DEFAULT_WATCHDOG.orphanMs（60s），不再硬编码 30s。
      pauseTask(db, {
        taskId,
        reason: PAUSE_REASON_AI_SDK_UNAVAILABLE,
        note: `AI 引擎无响应：看门狗中止发出后 ${Math.round(DEFAULT_WATCHDOG.orphanMs / 1000)}s 未被观测（idle ${Math.round(Number(idleMs) || 0) / 1000}s）；已按超时暂停，可恢复续跑。`,
      });
    }
  } catch { /* 落暂停失败不阻断调用方 */ }
}

/**
 * zx_20261214_3 B2（M17）：看门狗空闲超时 abort 的**显式受控暂停**。
 *
 * 病根：watchdog 发出 `controller.abort(new Error('watchdog_idle_timeout'))` 后，执行体 catch 没有专门分支，
 *   落进 SDK 失败路径 → 记 `sdk_failed` 并按「AI SDK 失败」自动重试（实际 SDK 没失败，是长时间无进展）。
 * 处置：不再记 SDK 失败/不自动重试；落 `run_timeout` 暂停（引擎自置、保留进度、恢复即继续）并写系统说明。
 * 选因理由：`run_timeout` 的词表语义就是「本地单轮执行超时（引擎自置，不是 AI SDK 故障）」，
 *   与 `ai_sdk_unavailable`（模型端点连续失败）分家；`no_progress` 有「连续 N 步」的步级含义，此处是墙钟空闲判据。
 */
export function finishWatchdogIdleAbort(
  db: Database.Database,
  taskId: string,
  stepCount: number,
  logger?: { warn(obj: Record<string, unknown>, msg: string): void },
): { content: ''; steps: number; runTimedOut: true } {
  const note = '看门狗判定长时间无进展（watchdog_idle_timeout），已中止本轮并暂停（不是 AI SDK 报错、不消耗 SDK 重试）；进度与已记步数已保留，恢复后接着执行。';
  try {
    pauseTask(db, { taskId, reason: PAUSE_REASON_RUN_TIMEOUT, note });
    db.prepare(
      "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))",
    ).run(crypto.randomUUID(), taskId, `[看门狗中止] ${note}`);
    logger?.warn({ taskId: taskId.slice(0, 8), steps: stepCount }, note);
  } catch { /* 落暂停/会话失败不阻断执行体收尾 */ }
  return { content: '', steps: stepCount, runTimedOut: true };
}

export interface PauseTaskOptions {
  taskId: string;
  /** 因由码（**必填**）——写进 `context_json.pause_reason` 与 `task.status_changed` 的 `reason` */
  reason: PauseReason;
  /**
   * 人话因由。**传即告知创建人**（`markPauseNeeded`，与既有 13 个暂停点同形）；不传则**除下面这一例外**不告知。
   *
   * ⚠ 这个"传即告知"的语义是为了**逐字保持既有行为**：哪些暂停该告知属"告"面（M2）的裁定范围，
   *   本批只治"录"面，不擅自增删通知（否则会与 M2 判据 C-2「一次停只发一条」打架）。
   *
   * ⚠ **例外（zx_20261012_2 批五 M5）**：`reason === PAUSE_REASON_POLICY_PAUSED` 时，`note` 缺省
   *   **自带一句因由**（文案由 `pause-reason.ts` 单一真源派生），使下面 `if (note)` 那一跳**真触发**。
   *   病根：熔断器喊停是本系统**自己**做的决定，最该让人知道，而它此前恰恰是唯一从不传 `note` 的调用点
   *   （`exec-model-select.ts` 那处 `pauseTask(...)`）⇒ 策略暂停静默无通知，用户实机"很多暂停、IM 一条没有"
   *   的一支。这不是"增删通知面"（其余 13 个暂停点逐字不变），而是**把漏传的那一个补上**。
   */
  note?: string;
  /** 额外要一并落进 `context_json` 的键（如 `run_mutations`、`pause_note`） */
  extraContext?: Record<string, unknown>;
}

export interface PauseTaskResult {
  /** 状态行是否真被这次调用写成 `paused` */
  changed: boolean;
  /** 未写的原因（仅 `terminal`：目标已是 completed/failed/archived，拒绝覆写） */
  skipped?: 'terminal';
}

/**
 * 置任务为 `paused`，并**同时**落因、发事件、（按需）告知创建人。
 *
 * 顺序（不可换）：**先改库、后发事件**——事件订阅者（GUI/通知）收到事件即回查库，
 * 库未落笔则读到旧态（本仓既有纪律："先落库、后发事件"）。
 */
export function pauseTask(db: Database.Database, opts: PauseTaskOptions): PauseTaskResult {
  const { taskId, reason, note, extraContext } = opts;
  const row = db.prepare('SELECT project_id, context_json, status FROM wa_tasks WHERE id = ?').get(taskId) as
    | { project_id?: string | null; context_json?: string | null; status?: string }
    | undefined;

  // zx_20261021_2 D2（知止）：**终态不可覆写**。此前本函数无条件 `UPDATE … status='paused'`，
  //   真库事故：`9cc5bb81` 已于 03:46:19 归档，收尾段仍把它改成 `paused`；`58c60680` 同理被改成
  //   `completed`（另一处写口）。`archived` 的用法是"这件事了结了"，不是"再挂起等恢复"。
  //   ⚠ 只挡**写入**，不挡 abort：调用方（如 `interruptTask`）若拿到的任务已终态，仍应中止在途 run。
  if (isTerminalStatus(row?.status)) {
    return { changed: false, skipped: 'terminal' };
  }

  // 批五 M5: `policy_paused`（熔断器喊停）**自带一句因由**——它是本系统自己做的决定，最该让人知道，
  //   却恰恰是唯一从不传 `note` 的调用点 ⇒ 那一跳恒不触发、策略暂停静默无通知（见 `PauseTaskOptions.note`）。
  //   其余因由维持"传即告知"（逐字不变）。
  const explicitCtxNote = typeof (extraContext as { pause_note?: unknown } | undefined)?.pause_note === 'string'
    ? String((extraContext as { pause_note?: string }).pause_note)
    : undefined;
  const notifNote = note ?? (reason === PAUSE_REASON_POLICY_PAUSED ? pauseReasonLabel(reason) : undefined);
  const effectiveNote = note ?? explicitCtxNote ?? (reason === PAUSE_REASON_POLICY_PAUSED ? pauseReasonLabel(reason) : undefined);
  let ctxJson: string;
  try {
    const ctx = JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
    ctx.pause_reason = reason;
    if (extraContext) Object.assign(ctx, extraContext);
    // A_20261205_6：`note` 落 `$.pause_note`——渲染层 `recordedPauseNote` 的唯一读点；
    //   否则暂停横幅只能显示通用句（S5 实测「只显示暂停了」）。显式 extraContext.pause_note 优先。
    const hasExplicitNote = !!(extraContext && Object.prototype.hasOwnProperty.call(extraContext, 'pause_note'));
    if (!hasExplicitNote) {
      if (effectiveNote) ctx.pause_note = effectiveNote;
      else delete ctx.pause_note;
    }
    // zx_20261023_2 批三（「知止」）：**暂停即目标未达成**，两处账同置 false。
    //   病根：收尾段先按分数写 `goal_achieved=true`，之后才因「子未完成 / 验收未判」暂停——
    //   暂停不回改账，于是同一行里「已达成」与「paused」并存。收在这里（唯一暂停写入口）一次盖住
    //   所有暂停因（含以后新增的），不必在每个暂停点各补一刀。
    markGoalNotAchieved(ctx);
    ctxJson = JSON.stringify(ctx);
  } catch {
    // 账不是合法 JSON：**不因"写不进账"而放弃"落停"**——状态留在 executing 比丢一份坏账严重得多。
    // 退化为最小账（坏账本就解析不出来，保不住）；下一位写者会把它覆盖回正常形态。
    ctxJson = JSON.stringify({ pause_reason: reason, ...(effectiveNote ? { pause_note: effectiveNote } : {}) });
  }
  db.prepare("UPDATE wa_tasks SET status = 'paused', updated_at = datetime('now'), context_json = ? WHERE id = ?")
    .run(ctxJson, taskId);

  // A_20261205_6：`note` 一并进事件载荷——暂停横幅要在**不刷新**的情况下显示真实原因/作业摘要；
  //   此前只发 `reason`，横幅只能等下一次 loadProject 才能读到 ctx（用户实测「只显示暂停了」）。
  eventBus
    .emit('task.status_changed', {
      taskId,
      task_id: taskId,
      projectId: row?.project_id ?? null,
      newStatus: 'paused',
      new_status: 'paused',
      reason,
      ...(effectiveNote ? { note: effectiveNote } : {}),
    })
    .catch(() => {});

  // 通知仍只认 `note`/策略自带因由——`control.ts` 的 `extraContext.pause_note` 按既有口径**不发通知**，
  //   只进事件/$.pause_note（本轮的“可见”不动“告”的裁定）。
  if (notifNote) markPauseNeeded(db, taskId, notifNote);

  // zx_20261022_3 批十二（信·名实）：**暂停 = 已停**，编排层必须知情。
  //   · 引擎判定的定局暂停（验收未过/低于标准/工具循环…）⇒ 唤醒父任务复核子结局；
  //   · 因等子而暂停 ⇒ 若未完成子**已全部暂停**，立即复核自身（否则父停在等子态、子已停、
  //     再无人唤醒——真标本 M2 两个任务从未被拉起）。
  //   ⚠ 动态 import：`jobs/ai-task.ts` 静态引用本模块，静态反向引用即成环；本调用只在落库之后、
  //     失败也只影响"放行父"这一跳，不推翻本次暂停（与 `task-terminal-release` 的失败纪律同尺）。
  if (pauseSettlesParent(reason) || reason === PAUSE_REASON_CHILDREN_INCOMPLETE) {
    void import('./task-terminal-release.js')
      .then((m) => {
        if (pauseSettlesParent(reason)) {
          try { m.afterTaskSettled(db, taskId); } catch { /* 放行父失败不推翻暂停 */ }
        }
        if (reason === PAUSE_REASON_CHILDREN_INCOMPLETE) {
          try { m.reevaluateSelfWhenWaitingOnChildren(db, taskId); } catch { /* 复核失败同上 */ }
        }
      })
      .catch(() => { /* 模块加载失败：本次暂停照旧成立，只是少一次自动放行 */ });
  }
  return { changed: true };
}
