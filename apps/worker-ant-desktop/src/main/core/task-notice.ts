/**
 * 通知文案的一处真源（zx_20260915 P0-4：**IM 通知与任务状态同源**）。
 *
 * 病根：同一件事（任务到头了）全仓**十处**各写一版文案——`jobs/ai-task.ts` 六处、
 * `core/im/im-notify.ts` 一处、`core/notification-service.ts` 三处——**没有一处从
 * `wa_tasks.status` 取真值**。于是"通知说失败、DB 里从头到尾没有 failed"成为可能：
 * 实测 `f07ad74a` 08:19:00 IM 报「执行失败: FOREIGN KEY constraint failed」，
 * 而该任务的 `status_changed` 序列为
 * `executing → paused → pending → executing`——**从头到尾没有 failed**（§3.1 病根 C）。
 *
 * 治法不是"把十处文案改成同一句"，而是**结构上让调用方无法谎报**：
 * 状态词（"已完成"/"失败"/"已暂停"…）一律由本函数**现查 DB**得出，
 * **函数签名里不提供"状态"参数**，`kind` 只决定句子的**框架**与附带什么（详情/暂停因）。
 * 于是"调用方说 completed、账上是 failed"时，输出**仍说失败**——这正是 §4.3 的可判定证据。
 *
 * 回退开关 `im.notice_single_source`（关 ⇒ 状态词改由 `kind` 出，即旧的"调用方自述"语义；
 * **不复活任何手写字面量**，调用点计数恒为 10）。
 *
 * zx_20260915 M4 增第 5 个 kind `'goal_deviation'`：它是**唯一**绕过状态词的 kind
 * （偏离不是状态事态——事件发生在任务仍在 executing 之时，说"待复核/可恢复"即是谎报），
 * 故其句子只陈述"偏离了什么"与"去哪看"，不给恢复引导、不出现任何状态词。
 */

import { boolSetting, readBoolSetting } from './settings-bool.js';
// zx_20261223_1 S2「用户情绪 → 回执语气」：项目级最近反馈（7 天 TTL）→ 回执开场一句（纯判据模块）。
//   `neutral` 或开关 `im.notice_affect` 关 ⇒ 输出逐字等于现状；**状态词仍只由本文件现查 DB 得出**
//   （情绪只影响开场句，不改状态词、不改变任何调用点签名）。
import { affectLeadOf, latestFeedbackAffect, type Affect } from './affect-tone.js';
import { buildPauseNotice, recordedPauseReason } from './pause-reason.js';
import { parseDepIds } from './dep-graph.js';
import { MAX_CHILD_BREADTH, countActiveChildren } from './task-accounting.js';
import type { GoalEvidence } from './acceptance-check.js';
// zx_20261118_2 M7「标」：质量分来路（收口自评 vs 引擎）的唯一真源，通知与 renderer 同引。
// zx_20261208_5 S1「双栏」：旧单栏 `qualityLabel` 由 `qualityPairLabel` 内部复用（本文件不再直调，
//   左侧"自评 / 质量"措辞仍只来自那一处真源）。
import { qualityPairLabel, isSelfAssessedQualityVia } from './quality-label.js';
// zx_20261208_5 S1「双栏」：自评 / 引擎复算的**差值+判读**口径（只取不写，不在这里再算一遍）。
import { deriveQualityPair, engineReadingFromContext } from './quality-recompute.js';
// zx_20261110_1 B6: 推送正文净化与"做了什么"要点抽取（与完成摘要同一份纯函数）。
import { plainTextSnippet, extractKeyPoints } from './im-reply.js';
// 产出物计数的**同一把尺**：范围谓词仍从成果生命周期模块取，不在这里另写一份"非退休/非探针"。
import { deliverableScopeSql } from './deliverable-lifecycle.js';
// zx_20261211_5 S5「一屏可答」: IM 单串的三件套（任务名/阶段/可回复项）唯一拼装处——本处只传事实。
import { buildOutboundEnvelope } from './im/outbound-envelope.js';
// zx_20261218_12 S5「IM 通知少而准」: completed/failed 单串的文案形态约束（一行结论 + ≤3 要点 +
//   一句下一步 + 结尾账；超长按 im-text.ts 同源截断）——纯函数，零 DB、零 electron。
import { compactTaskNoticeText } from './im/task-notice-format.js';
// zx_20261217_2 S2：定时任务完成回执的来源行（「来自定时计划《标题》· 下次 HH:mm」）——时间格式化一处真源。
import { formatWallTime } from './im-schedule-intent.js';
// zx_20261218_12 S1「任务记忆回执：收口那一刻问一句」：完成通知附一行「本次注入记忆 N 条」——
//   读口是 `memory-injection-stats.ts` 的 `listTaskInjectedMemories`（只读；readable:false 不写这句）。
import { listTaskInjectedMemories } from './memory-injection-stats.js';

/**
 * 最小库接口（同 settings-bool 范式：可脱 better-sqlite3 跑真实现）。
 *
 * zx_20260917 M2：从「只需 get」放宽为与 `task-accounting.AccountingStmt` **同形**——
 * 本模块要用 `countActiveChildren`（槽位尺）与 `.all()`（下游扫描）算暂停拦住谁。
 * 同形而非另写一套签名：`AccountingDb` 能**直接**传进来，不必 `as` 断言
 * （断言一写，"接口对不对"就没人审了）。
 */
export interface TaskNoticeDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): { changes?: number };
  };
}

export type TaskNoticeKind = 'completed' | 'failed' | 'paused' | 'awaiting_input' | 'goal_deviation';
export type TaskNoticeLevel = 'ok' | 'fail' | 'warn';

export interface TaskNotice {
  /** 语气档位——**由 DB 状态派生**（开关关时由 `kind` 派生） */
  level: TaskNoticeLevel;
  /** 原生通知标题 */
  title: string;
  /** 原生通知正文 */
  body: string;
  /** IM 推送单串（`sendImNotification` 收一个 message，三处调用方各拼一次即又一处分家） */
  message: string;
  /** 本函数实际据以出词的状态词来源，供 rr 断言"词确由 DB 出"（不在契约面上） */
  status: string | null;
  /** zx_20261211_5 S5：本通知的阶段词（= 状态词；`goal_deviation` 为「偏离目标」），供信封头行与 rr 断言。 */
  stage: string;
}

/** `wa_tasks.status` → 人话状态词。**词表只此一份**（GUI/IM/会话行皆从此取） */
const STATUS_WORD: Record<string, string> = {
  completed: '已完成',
  failed: '失败',
  paused: '已暂停',
  archived: '已归档',
  pending: '待执行',
  preparing: '准备中',
  executing: '执行中',
  running: '执行中',
};

/**
 * `wa_tasks.status` → 人话（未登记取值如实回显原值）。
 * `zx_20261104_3` M1：派单理由的「父任务」行要显示父任务状态——同一份词表，不另抄一张。
 */
export function statusWord(status: unknown): string {
  const s = String(status ?? '');
  return STATUS_WORD[s] ?? s;
}

/** 状态 → 语气档。失败显式归 `fail`，其余未完成态归 `warn`（"需要人看一眼"） */
const STATUS_LEVEL: Record<string, TaskNoticeLevel> = {
  completed: 'ok',
  failed: 'fail',
};

/** 开关关时的旧语义：档位/词取自调用方自述的 `kind` */
const KIND_WORD: Record<TaskNoticeKind, string> = {
  completed: '已完成',
  failed: '失败',
  paused: '已暂停',
  awaiting_input: '已暂停',
  // zx_20260915 M4：`goal_deviation` **走不到这里**（见 buildTaskNotice 的提前返回——它不声明状态）。
  // 补位只为让 Record 完备；若哪天真被取到，'warn' + 「偏离目标」也是不计入状态词的口径。
  goal_deviation: '偏离目标',
};

const KIND_LEVEL: Record<TaskNoticeKind, TaskNoticeLevel> = {
  completed: 'ok',
  failed: 'fail',
  paused: 'warn',
  awaiting_input: 'warn',
  goal_deviation: 'warn',
};

const ICON: Record<TaskNoticeLevel, string> = { ok: '✅', fail: '❌', warn: '⚠️' };

/**
 * 本次暂停**拦住了几个下游**——非终态、且 `depends_on` 指向本任务者（zx_20260917 M2 ②）。
 *
 * 「不讲这一句，读者无从判断值不值得现在管」：暂停告知只说自己停了，用户就不知道这条要不要紧。
 *
 * `depends_on` 是逗号连接的 id 串，SQL 侧只能做**超集**粗筛（`LIKE '%'||?||'%'` 会把子串也捞进来，
 * 如 `abc` 命中 `abcd`），真判据在 JS 侧用 `dep-graph` 的 `parseDepIds` 精确切分——与调度器
 * （`classifyDep`）**同一把尺**，不在此另写一套分隔/去重规则。非终态的定义也与槽位尺一致
 * （`completed`/`failed`/`archived` 不算数），两个"还有几个活着的"不是两把尺。
 *
 * 读不到（老库无 `depends_on` 列等）按 0——**少说**胜过编一句"拦住了 N 个"。
 */
function countBlockedDownstream(db: TaskNoticeDb, taskId: string): number {
  if (!taskId) return 0;
  try {
    const rows = db.prepare(
      "SELECT depends_on FROM wa_tasks WHERE depends_on LIKE '%' || ? || '%' AND status NOT IN ('completed','failed','archived')",
    ).all(taskId) as Array<{ depends_on?: string | null }>;
    return rows.filter((r) => parseDepIds(r?.depends_on).includes(taskId)).length;
  } catch {
    return 0;
  }
}

/**
 * 本任务是否**占着父任务的槽位且父已满**——父因此建不出后续子任务（zx_20260917 M2 ②）。
 *
 * 用 `task-accounting` 的在途槽位尺（`countActiveChildren` + `MAX_CHILD_BREADTH`），
 * 与 `create_task` 那道闸**同一个数**：那边拒建的条件正是 `active >= MAX_CHILD_BREADTH`，
 * 故此处同式判"满"——两处各写一遍就该漂了。
 *
 * 本任务此刻是 `paused`（非终态）⇒ 必然计入 `active`，即"父满"里确实有它一份。
 * 未满/无父/读不到一律 null（整句不出现，不写"槽位 1/5"这种没人要的信息）。
 */
function parentSlotSaturation(db: TaskNoticeDb, parentId: string | null): { active: number; max: number } | null {
  if (!parentId) return null;
  try {
    const active = countActiveChildren(db, parentId);
    return active >= MAX_CHILD_BREADTH ? { active, max: MAX_CHILD_BREADTH } : null;
  } catch {
    return null;
  }
}

/** 完成账里的质量分（`completion_quality.score`）；无账/坏 JSON/非数 ⇒ null（不猜）。 */
function qualityScoreOf(ctxJson: string | null): number | null {
  try {
    const cq = (JSON.parse(ctxJson || '{}') as { completion_quality?: { score?: unknown } }).completion_quality;
    const sc = cq?.score;
    return typeof sc === 'number' && Number.isFinite(sc) ? sc : null;
  } catch {
    return null;
  }
}

/** 完成账里的分数来路（`completion_quality.via`）；无账/坏 JSON/非串 ⇒ null（不猜）。 */
function qualityViaOf(ctxJson: string | null): string | null {
  try {
    const via = (JSON.parse(ctxJson || '{}') as { completion_quality?: { via?: unknown } }).completion_quality?.via;
    return typeof via === 'string' ? via : null;
  } catch {
    return null;
  }
}

/**
 * 引擎复算分的**持久化载体读取**（zx_20261208_5 S1-1 走查结论，逐条见
 * `plans/improve/zx_20261208_5_s1_anchor.md`）：
 *
 * `completion_quality` 是**单槽**（`buildCompletionAccount` 一处构造，后被写者覆盖）——
 * `run_close`（引擎 `assessCompletionQuality` 产分）之后若又来一次 `finalize_task`（收口方自评），
 * 引擎那个读数就从账上消失。但 `wa_event_log` 里每次 `task.completed` 的 `payload.quality`
 * 是**发射那一刻的快照**（`buildTaskOutcome` 写），可按 SQL 读回 ⇒ 这就是复算侧的载体。
 *
 * 来路判据仍取 `isSelfAssessedQualityVia` **一处**：只有"明确非自评"（如 `run_close` /
 * `update_task_status`）的那笔才算引擎读数；来路缺失的老事件**不认**（缺就是缺，不猜）。
 * 无记录 / 坏 JSON / 非数 ⇒ `null`：**不补 0、不借 band 反推**。
 */
function readEngineQualityFromEvents(db: TaskNoticeDb, taskId: string): { score: number; via: string } | null {
  try {
    const rows = db
      .prepare(
        "SELECT payload FROM wa_event_log WHERE aggregate_id = ? AND event_type = 'task.completed' ORDER BY rowid DESC LIMIT 8",
      )
      .all(taskId) as Array<{ payload?: unknown }>;
    for (const row of rows) {
      let q: { score?: unknown; via?: unknown } | null | undefined;
      try {
        q = (JSON.parse(String(row.payload || '{}')) as { quality?: { score?: unknown; via?: unknown } | null }).quality;
      } catch {
        continue; // 坏载荷不阻断：跳过这一笔，继续往前找
      }
      const sc = q?.score;
      const via = typeof q?.via === 'string' && q.via !== '' ? q.via : null;
      if (via !== null && !isSelfAssessedQualityVia(via) && typeof sc === 'number' && Number.isFinite(sc)) {
        return { score: sc, via };
      }
    }
    return null;
  } catch {
    return null; // 老库无事件表 / 查询失败 ⇒ 如实"未采集"
  }
}

/**
 * 本任务产出物件数；读不到（老库无表/列）返回 null——**少说**胜过编一个 0。
 * 范围与列表/交付单同源（`deliverableScopeSql`），不在这里另写"非退休/非探针"。
 */
function countTaskDeliverables(db: TaskNoticeDb, taskId: string): number | null {
  try {
    const scope = deliverableScopeSql({ taskIds: [String(taskId)] });
    const row = db.prepare(`SELECT COUNT(*) AS c FROM wa_deliverables WHERE ${scope.sql}`).get(...scope.params) as
      | { c?: number }
      | undefined;
    return Number(row?.c) || 0;
  } catch {
    return null;
  }
}

/** 完成推送尾行：任务短 ID（8 位）+ 产出物件数（件数未知则只报 ID）。 */
function completionFooter(db: TaskNoticeDb, taskId: string): string {
  const count = countTaskDeliverables(db, taskId);
  const id = taskId.slice(0, 8);
  return count === null ? `任务 ID：${id}` : `任务 ID：${id} · 产出物 ${count} 件`;
}

/** 完成账的「真值」——通知措辞据此决定是否给产出背书（zx_20261106_1 M2）。 */
export interface CompletionTruth {
  /** 步数/预算触顶被迫收尾（账上 `premature: true`）。 */
  premature: boolean;
  /** 目标是否达成；`null` = 没有这笔账/坏 JSON（不猜）。 */
  goalAchieved: boolean | null;
  /** 达成判据的凭据来源；`null` = 未知。 */
  evidence: GoalEvidence | null;
  /** 收口经手路（`finalize`/`run_close`/`human`…）；`null` = 未知。 */
  via: string | null;
}

const GOAL_EVIDENCES: readonly GoalEvidence[] = ['acceptance_passed', 'acceptance_passed_with_waivers', 'acceptance_failed', 'score_only', 'none', 'unjudged'];

/**
 * 从 `context_json` 读完成账的真值（**不重算、不猜**）。
 *
 * - `goal_achieved`：账内优先、缺则顶层（与 `finalize-by-human` 同一取法）；
 * - `premature`：只认账上 `=== true`；
 * - 坏 JSON / 无账 ⇒ 全 unknown（`goalAchieved:null`）——调用方据此走**正常**分支，不误报"未达目标"。
 */
export function completionTruthOf(ctxJson: string | null | undefined): CompletionTruth {
  const unknown: CompletionTruth = { premature: false, goalAchieved: null, evidence: null, via: null };
  if (!ctxJson) return unknown;
  let parsed: unknown;
  try { parsed = JSON.parse(ctxJson); } catch { return unknown; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return unknown;
  const ctx = parsed as Record<string, unknown>;
  const cqRaw = ctx.completion_quality;
  const cq = cqRaw && typeof cqRaw === 'object' && !Array.isArray(cqRaw)
    ? (cqRaw as Record<string, unknown>)
    : null;
  const acctGoal = typeof cq?.goal_achieved === 'boolean' ? cq.goal_achieved : null;
  const topGoal = typeof ctx.goal_achieved === 'boolean' ? ctx.goal_achieved : null;
  const evRaw = cq?.goal_evidence;
  const evidence = GOAL_EVIDENCES.includes(evRaw as GoalEvidence) ? (evRaw as GoalEvidence) : null;
  return {
    premature: cq?.premature === true,
    goalAchieved: acctGoal ?? topGoal,
    evidence,
    via: typeof cq?.via === 'string' ? cq.via : null,
  };
}

/** zx_20261130_4 S4：账上的失败真因（自愈/执行体写入 `context_json.failure_reason`）；坏 JSON ⇒ 空串。 */
function failureReasonOf(ctxJson: string | null | undefined): string {
  if (!ctxJson) return '';
  try {
    const ctx = JSON.parse(ctxJson) as { failure_reason?: unknown };
    return typeof ctx.failure_reason === 'string' ? ctx.failure_reason : '';
  } catch {
    return '';
  }
}

/** 状态词：未知状态**原文回显**（不吞、不编；`status` 读不出时退回 `kind` 自述） */
function statusWordOf(status: string | null, kind: TaskNoticeKind, singleSource: boolean): string {
  if (!singleSource) return KIND_WORD[kind];
  if (!status) return KIND_WORD[kind];
  return STATUS_WORD[status] || status;
}

/**
 * `wa_tasks.status` → 人话状态词的**唯一读口**（zx_20260920_1 M6 开：IM 的「查看系统状态」
 * 要报任务状态，**不许在 `im-router.ts` 再抄一份词表**——那正是"同一件事两处各写一遍"的病）。
 *
 * 与 `statusWordOf` 的分工：那一个还带"回退开关关时按 `kind` 自述"的旧语义（通知专用），
 * 这一个只问词表本身。未知状态**原文回显**（不回退、不编造）。
 *
 * ⚠ 上面 `STATUS_WORD` 的注释声称「GUI/IM/会话行皆从此取」，**该半句今日不成立**：
 *   renderer 侧另有 `TasksPage.tsx` / `TaskDetailPage.tsx` / `CommandPalette.tsx` 三份手抄
 *   （renderer 不在 `src/main` 扫描面内，也用不了 main 的真源）。已登记方案 §五挂账，本轮不动。
 */
export function taskStatusWord(status: string): string {
  return STATUS_WORD[status] || status;
}

/**
 * 通知文案的**唯一**构造处。
 *
 * - `db` 现查 `wa_tasks`（状态 + 标题）与 `context_json.pause_reason`，**不信任调用方的转述**；
 * - `kind` 只决定句子框架与该带什么附带信息；
 * - `extra.detail`：完成时是成果摘要、失败时是错误原因、暂停时是补充说明（可选）。
 */
/**
 * zx_20261126_3「承」：收口摘要（`context_json.completion_summary`）——完成通知「做了什么」的**账上回退源**。
 *
 * 病根（真标本 2026-11-26）：6/6 完成通知都写「本轮未附摘要」，而 6 个任务的
 * `completion_summary` 均在账上（`control-finalize.ts` 写入）。根因是 `completed` 订阅不传 detail，
 * 本函数此前也不回退读账 ⇒ 摘要只写进了任务详情，没进通知。
 * 优先级：调用方 detail > 账上 completion_summary；两者都空才如实说「未附摘要」。
 */
function completionSummaryOf(ctxJson: string | null): string {
  if (!ctxJson) return '';
  try {
    const o = JSON.parse(ctxJson) as { completion_summary?: unknown };
    return typeof o.completion_summary === 'string' ? o.completion_summary.trim() : '';
  } catch {
    return '';
  }
}

/**
 * zx_20261217_2 S2：定时任务（`context_json.schedule_id`）的完成回执来源行——
 *   「来自定时计划《标题》· 下次 HH:mm」。
 *
 * 只对**来自定时计划**的任务返回一行（普通任务 ⇒ 空串，旧文案逐字不变）；
 * 计划行已删/读不到/旧库无 `wa_schedules` 表 ⇒ 空串（不编标题、不阻断通知）。
 */
function scheduleSourceLine(db: TaskNoticeDb, ctxJson: string | null): string {
  try {
    if (!ctxJson) return '';
    const ctx = JSON.parse(ctxJson) as { schedule_id?: unknown };
    const sid = typeof ctx.schedule_id === 'string' ? ctx.schedule_id : '';
    if (!sid) return '';
    const row = db.prepare('SELECT title, prompt, timezone, next_run_at FROM wa_schedules WHERE id = ?').get(sid) as
      | { title?: string | null; prompt?: string | null; timezone?: string | null; next_run_at?: string | null }
      | undefined;
    if (!row) return '';
    const name = String(row.title || row.prompt || '').slice(0, 30) || sid.slice(0, 8);
    const next = row.next_run_at ? ` · 下次 ${formatWallTime(String(row.next_run_at), row.timezone ?? undefined)}` : '';
    return `来自定时计划《${name}》${next}`;
  } catch {
    return '';
  }
}

/**
 * zx_20261218_12 S1：完成通知正文的一行「本次注入记忆 N 条」。
 *
 * N 取 `listTaskInjectedMemories` 的 `total`（全量注入条数，**不是**只 Top 5）；
 * `readable:false`（旧库缺表 / 查询失败）⇒ 空串（**不写这句、不编 0**）。
 * 只给一句事实，不加按钮（按钮只在桌面任务详情的回执区，走既有 `memory:feedback`）。
 */
function injectedMemoryCountLine(db: TaskNoticeDb, taskId: string): string {
  try {
    const r = listTaskInjectedMemories(db as never, taskId);
    if (!r.readable) return '';
    return `本次注入记忆 ${r.total} 条`;
  } catch {
    return '';
  }
}

/**
 * zx_20261223_1 S2：任务的 `project_id`（**项目级**情绪作用域的取项目口）。
 * 老库无该列 / 读不到 ⇒ `''`（不猜项目；`latestFeedbackAffect` 拿到空 projectId 直接 `neutral`）。
 */
function taskProjectIdOf(db: TaskNoticeDb, taskId: string): string {
  try {
    const row = db.prepare('SELECT project_id FROM wa_tasks WHERE id = ?').get(taskId) as
      | { project_id?: unknown }
      | undefined;
    return typeof row?.project_id === 'string' ? row.project_id : '';
  } catch {
    return '';
  }
}

/**
 * zx_20261223_1 S2「用户情绪 → 回执语气」：本次通知的情绪档（**默认接线**，不留悬空入参）。
 *
 *   - `extra.affect` 显式覆盖优先（测试 / 调用方覆盖用）；
 *   - 开关 `im.notice_affect`（`readBoolSetting`，缺省开）关 ⇒ `neutral`（逐字回现状）；
 *   - 开 ⇒ 按任务所属项目取**同项目**最近一条反馈（7 天 TTL）；无项目 / 无记录 / 缺表 / 坏 JSON ⇒ `neutral`。
 *
 * ⚠ 情绪**不改状态词**：`level` / 状态词仍由本函数开头现查 DB 得出（同一把尺，不谎报）。
 */
function resolveAffect(db: TaskNoticeDb, taskId: string, override?: Affect): Affect {
  if (override !== undefined) return override;
  if (!readBoolSetting(db, 'im.notice_affect')) return 'neutral';
  const projectId = taskProjectIdOf(db, taskId);
  if (!projectId) return 'neutral';
  return latestFeedbackAffect(db, { projectId, nowMs: Date.now() });
}

export function buildTaskNotice(
  db: TaskNoticeDb,
  taskId: string,
  kind: TaskNoticeKind,
  extra?: { detail?: string; options?: readonly string[]; replyMoreHint?: string; affect?: Affect },
): TaskNotice {
  const singleSource = boolSetting(
    (() => {
      try {
        const r = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get('im.notice_single_source') as { value?: string } | undefined;
        return r?.value;
      } catch {
        return undefined; // 读不到按"缺省即开"，与 boolSetting 语义同向
      }
    })(),
  );

  let status: string | null = null;
  let name = `任务 ${taskId.slice(0, 8)}`;
  let pauseReason = '';
  let parentId: string | null = null;
  let ctxJson: string | null = null;
  try {
    const row = db.prepare('SELECT title, status, context_json, parent_task_id FROM wa_tasks WHERE id = ?').get(taskId) as
      | { title?: string | null; status?: string | null; context_json?: string | null; parent_task_id?: string | null }
      | undefined;
    if (row?.title) name = row.title;
    status = row?.status ?? null;
    parentId = row?.parent_task_id || null;
    ctxJson = row?.context_json ?? null;
    // 暂停因只在**账上确是 paused** 时取——否则是拿一条不相干的缘由给别的状态作注。
    // 解析走 `pause-reason` 的共用读点（M3 已把"读出因由原文"收成一处），不在此另写一遍 JSON.parse。
    if (status === 'paused') pauseReason = recordedPauseReason(row?.context_json);
  } catch {
    /* 读不出则如实退回占位名 + `kind` 自述（不编状态） */
  }

  // zx_20260915 M4：`goal_deviation` **绕过状态词**——偏离不是状态事态。
  // 该事件发生在任务**仍在 executing** 之时（abort 之后才转 paused/failed），若走上面的状态词，
  // 会得到「任务执行中，待复核：可在桌面处理/恢复」——给一个没停的任务发恢复指引。
  // 故此处不声明状态、不给恢复引导，只说"偏离了什么"与"下一步去哪看"。
  if (kind === 'goal_deviation') {
    const why = (extra?.detail || '').trim();
    const body = `任务「${name}」偏离核心目标${why ? `：${why}` : ''}。请在详情页查看并回正。`;
    const message = `${ICON.warn} ${buildOutboundEnvelope({ taskName: name, stage: '偏离目标', body })}`;
    return { level: 'warn', title: `任务偏离目标：${name}`, body, message, status, stage: '偏离目标' };
  }

  let level: TaskNoticeLevel = singleSource ? STATUS_LEVEL[status || ''] || 'warn' : KIND_LEVEL[kind];
  const word = statusWordOf(status, kind, singleSource);
  const detail = (extra?.detail || '').trim();

  let body: string;
  let message: string;
  /** 完成账显示"未达目标"时改标题——不给产出背书时也不能在标题说"已完成"。 */
  let titleOverride: string | null = null;
  switch (kind) {
    case 'completed': {
      // zx_20261106_1 M2（维特根斯坦·意义即使用 / 毛选·实事求是）: 完成通知与完成账同口径——
      //   账上是 `goal_achieved=false` 或被迫收尾（`premature`）时，**不得**说"已完成/主要成果"。
      //   没有完成账（旧库/坏 JSON）⇒ 走原句，不误报。
      // zx_20261110_1 B6（维特根斯坦·意义即使用）: 固定四段——结论 / 做了什么 / 下一步 / 任务 ID+产出物数。
      //   收件人只看一条推送就能判断"发生了什么、我该不该动手、去哪看"。
      const truth = completionTruthOf(ctxJson);
      const done = status === 'completed';
      // zx_20261218_12 S1：收口通知附「本次注入记忆 N 条」（全量 N；readable:false ⇒ 空串不写）。
      const injectedLine = injectedMemoryCountLine(db, taskId);
      if (truth.goalAchieved === false || truth.premature) {
        level = 'warn';
        titleOverride = `任务未达目标：${name}`;
        const why = [
          truth.premature ? '（步数/预算触顶，被迫结束）' : '',
          truth.evidence === 'acceptance_failed' ? '；验收未通过' : '',
          truth.evidence === 'unjudged' ? '；验收未判成（待重判）' : '',
        ].join('');
        const produced = detail ? plainTextSnippet(detail, 220) : '';
        body = [
          `任务「${name}」已收口，但未达成目标${why}。`,
          produced ? `本轮产出（未达目标）：${produced}` : '本轮产出（未达目标）：详见任务详情收口报告。',
          '下一步：到桌面任务详情查看收口报告，补足后可点「继续」追加要求。',
          ...(injectedLine ? [injectedLine] : []),
          completionFooter(db, taskId),
        ].join('\n');
      } else {
        const score = done ? qualityScoreOf(ctxJson) : null;
        const via = done ? qualityViaOf(ctxJson) : null;
        // zx_20261126_3「承」：detail（调用方转述）优先；没有则回退账上的 completion_summary。
        const points = extractKeyPoints(detail || completionSummaryOf(ctxJson), 3);
        // zx_20261118_2 M7：`finalize_task` 的分是收口方自评——通知里必须写「自评」，
        // 不能与引擎六维分同形（旧文案恒为「质量 N/100」）。
        // zx_20261208_5 S1「双栏」：不只说"这分谁给的"，还把**引擎复算分并排摆出来**（差值+判读）——
        //   口径在 `core/quality-recompute.ts`、措辞在 `core/quality-label.ts`，
        //   本处**只取不写**（不自己判 `via`、不自己算差值）。两侧都没有读数时照旧不写括号。
        const engineReading = done ? (engineReadingFromContext(ctxJson) ?? readEngineQualityFromEvents(db, taskId)) : null;
        const pair = deriveQualityPair({ score, via }, engineReading);
        const pairText = score !== null || pair.engine.score !== null ? `（${qualityPairLabel(pair)}）` : '';
        const lines = [`任务「${name}」${word}${pairText}。`];
        if (points.length) {
          lines.push('做了什么：');
          for (const p of points) lines.push(`- ${p}`);
        } else {
          lines.push('做了什么：本轮未附摘要，明细见任务详情。');
        }
        lines.push(done ? '下一步：无需操作，详情见桌面。' : '下一步：到桌面任务详情查看当前情况。');
        // zx_20261218_12 S1：收口那一刻问一句——正文附「本次注入记忆 N 条」（不加按钮；readable:false 不写）。
        if (injectedLine) lines.push(injectedLine);
        // zx_20261217_2 S2：来自定时计划的任务——在回执里加一行来源（普通任务不出现，旧文案不变）。
        const sourceLine = done ? scheduleSourceLine(db, ctxJson) : '';
        if (sourceLine) lines.push(sourceLine);
        lines.push(completionFooter(db, taskId));
        body = lines.join('\n');
      }
      message = `${ICON[level]} ${body}`;
      break;
    }
    case 'failed': {
      // 账上（或回退开关关时的 kind）确为失败，才用失败框架；否则沿用状态词原句——
      //   "账上 completed + 谎报 failed"时正文不得出现「失败」（S6 反证）。
      const isFailure = status === 'failed' || (!singleSource && kind === 'failed');
      if (isFailure) {
        // zx_20261130_4 S4：detail（事件/调用方）优先；没有时回退账上的 `failure_reason`
        //   （自愈把真因写在这一格）——不再把明明记着的真因说成「未提供失败原因」。
        const reason = plainTextSnippet(detail, 200) || plainTextSnippet(failureReasonOf(ctxJson), 200);
        body = [
          `任务「${name}」${word}。`,
          `失败原因：${reason || '未提供失败原因'}`,
          '建议动作：到桌面任务详情查看日志；修复后可点「恢复」重试。',
        ].join('\n');
      } else {
        body = `任务「${name}」${word}${detail ? `：${detail}` : '，请查看详情处理。'}`;
      }
      message = `${ICON[level]} ${body}`;
      break;
    }
    case 'paused': {
      // 正文构造**抽出**到 `pause-reason.buildPauseNotice`（词表所在、零 import，故受控回归能直调真实现）。
      // 因由与补充说明**并列**而非二选一；拦住了谁、占没占满父的槽位一并说——三件事缺一件这通知就白发了。
      const waitingChildren = (() => {
        try { return countActiveChildren(db, taskId); } catch { return undefined; }
      })();
      body = buildPauseNotice({
        name,
        word,
        pauseReason,
        note: detail,
        blockedDownstream: countBlockedDownstream(db, taskId),
        parentSlots: parentSlotSaturation(db, parentId),
        waitingChildren,
      });
      message = `${ICON[level]} ${body}`;
      break;
    }
    case 'awaiting_input':
      body = `任务「${name}」${word}，等待你回复/决策。${detail ? `\n${detail}` : ''}`;
      message = `${ICON[level]} ${body}`;
      break;
  }

  // zx_20261223_1 S2「用户情绪 → 回执语气」：默认接线——按**项目级**最近反馈派生情绪档，
  //   非 neutral 时在结论行之后补一句开场（不改状态词：上面现查 DB 的状态词一个字不动）。
  //   neutral / 开关关 ⇒ 这里是空操作，body 一个字都不碰（输出逐字等于现状）。
  //   `goal_deviation` 走上面的提前返回（偏离不是状态事态、不声明状态），不插情绪开场。
  const affectLead = affectLeadOf(resolveAffect(db, taskId, extra?.affect));
  if (affectLead) {
    const bodyLines = body.split('\n');
    body = bodyLines.length > 1
      ? `${bodyLines[0]}\n${affectLead}\n${bodyLines.slice(1).join('\n')}`
      : `${bodyLines[0]}\n${affectLead}`;
  }

  // zx_20261211_5 S5「一屏可答」: IM 单串经唯一 `buildOutboundEnvelope` 拼装三件套。
  //   正文已自带「任务「…」」头（含状态词），信封不重复补头，只补齐第三件「可回复项」
  //   （选项 ≤4 逐字列 / >4 合并汇总 + 「回复编号查看更多」开口）。
  message = `${ICON[level]} ${buildOutboundEnvelope({
    taskName: name,
    stage: word,
    body,
    options: extra?.options,
    replyMoreHint: extra?.replyMoreHint,
  })}`;
  // zx_20261218_12 S5「少而准」：只对 completed/failed 的最终单串收形（结论/状态词/信封三件套语义不变；
  //   paused/awaiting_input 逐字保持）。正常形态（≤3 要点、未超长）逐字等于原串，旧文案断言零漂移。
  if (kind === 'completed' || kind === 'failed') {
    message = compactTaskNoticeText(message).text;
  }
  return { level, title: titleOverride ?? `任务${word}：${name}`, body, message, status, stage: word };
}
