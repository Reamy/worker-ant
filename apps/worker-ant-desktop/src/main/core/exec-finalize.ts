/**
 * run_close 收口段 —— 从 `agent-executor.ts` 的 `executeTask` 拆出（zx_20260921 M8，**只动形不动义**）。
 *
 * 是什么：任务跑完主循环、两道产出闸（产出未落盘 / 内容不充分）都过了之后，**决定终态**的那一段——
 *   ① 收口三闸（有失败子未处置 / 仍有未完成子 / 无真实产出证据 / 验收已核验未通过 ⇒ 不标完成，置 paused 并如实告知）；
 *   ② 达标收尾（标 completed → 探针处置 → 完成事件 → 成果提升 → 策略闭环记账）。
 *
 * 为什么单独成模块：整段只**读**外层局部量、只**写**库，无一处就地改写跨段累加量；
 *   入参 = 收口时刻的那批账目量，出参 = `executeTask` 的最终返回 `{ content, steps }`。边界干净。
 *
 * ⚠ 运行时 import 回 `agent-executor.js`（`blockFailedChildrenCompletion` / `blockNoOutputCompletion` /
 *   `realOutputEvidence` / `logger`）——真源**仍在执行体一处**，未复制第二份；这些绑定只在函数体内读，
 *   不在模块顶层求值 ⇒ ESM 循环引用不触发 TDZ（与 `exec-claim` / `exec-budget` / `exec-context` 同形）。
 *
 * ⚠ 与 finalize 路（`finalize_task` 工具内那段）**同判据、同处置**，但**不能合并**：本路执行体不在场，
 *   没有 `probe_disposition:'keep'` 那个逐次逃生口——开关是唯一杠杆（下方注释里有如实登记）。
 */
import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { eventBus } from './event-bus.js';
import { pauseTask } from './pause-task.js';
import { clearTerminalPauseKeysInDb } from './pause-settlement.js';
import { PAUSE_REASON_ACCEPTANCE_FAILED, PAUSE_REASON_ACCEPTANCE_UNJUDGED, PAUSE_REASON_AWAITING_INPUT, PAUSE_REASON_CHILDREN_INCOMPLETE, PAUSE_REASON_QUALITY_BELOW_BAR } from './pause-reason.js';
import { documentDeliverableGate } from './document-deliverable-gate.js';
import { isTerminalStatus } from './task-jobs.js';
import { readBoolSetting } from './settings-bool.js';
import { promoteTaskFileDeliverables, selectProbeDeliverables, disposeProbeDeliverables } from './deliverable-lifecycle.js';
// zx_20261115_3 M1「归」：按写作账有界补登记（归属不夺、非探针、盘上仍在），先于成果提升。
import { registerClaimedArtifacts, claimedArtifactReceipt } from './task-artifacts.js';
import { unfinishedChildren } from './children-gate.js';
// zx_20261124_3 批4「收」：已完成但验收未达的子任务闸（判据在 children-gate，动作在独立模块）。
import { blockUnmetChildrenCompletion } from './unmet-children-gate.js';
import { buildTaskOutcome, markGoalNotAchieved } from './task-outcome.js';
import { emitCompletionEvent, verifyCompletionEvent } from './completion-emit.js';
import { adjustProjectStrategy, recordStrategyOutcome, type ExecutionMetrics } from './feedback-engine.js';
import { createLogger } from './logger.js';
import type { AdaptiveStrategy, TaskArchetype } from './task-archetype.js';
import { unverifiedReasonText } from './acceptance-check.js';
import { mergeFinalizeChecks } from './run-trace.js';
// zx_20261113_2 M15：收口时只提示 Git 未提交，不自动提交。
import { gitWorkingTreeAdvice } from './git-advisory.js';
import { ownedDirtyCheckLine } from './task-file-ledger.js';
import { baselineReconcileChecks } from './start-baseline-reconcile.js';
import { recordToolDenialLedger, summarizeCommandFailures, commandFailureCheckLine } from './tool-denials.js';
import { wasteForTask, wasteCheckLine } from './step-waste.js';
import { roiBudgetCheckLine, injectionHitRateCheckLine } from './context-roi.js';
// zx_20261110_2 B5：后置账的身份与去重口（零依赖模块，与 `task-jobs` 同形）。
import { markCompletedRun } from './postlude.js';
import type { AcceptanceSummary, AcceptanceVerdict } from './acceptance-check.js';
import {
  blockFailedChildrenCompletion, blockNoOutputCompletion, persistAwaitingInput, realOutputEvidence,
} from './agent-executor.js';
// zx_20261113_2 M4「通」：用户侧动作请求的识别（零依赖纯模块）。
import { looksLikeUserSideRequest } from './user-side-request.js';
import type { AgentContext } from './agent-executor.js';
import { resolvePlanDocRows, writeMilestoneDone, backfillBoardRemainderToSelf, type MilestoneChangedEvent } from './task-accounting.js';
// zx_20261218_12 S7（M-04）：run_close 收口路也自动登板方案里程碑——与 finalize_task 路同一实现（不另写第二份）。
import { autoBoardPlanMilestones } from './plan-milestone-backfill.js';
import { isPlanDocFilename, isPlanDocTaskText } from './plan-doc-lint.js';
import { writeSubagentResult } from './subagent-result.js';

const logger = createLogger('exec-finalize');

/** `executeTask` 的最终返回（本段是它的最后一段 ⇒ 直接产出它，不再回传中间量）。 */
export interface RunCloseFinalizeResult {
  content: string;
  steps: number;
}

/**
 * 收口：决定这个任务**标 completed 还是停**，并在标完成的同时走完达标收尾的全部动作。
 *
 * 三个早退口都返回 `executeTask` 该给调用方的 `{ content, steps }`——形状与搬迁前逐字一致
 * （搬迁前它们就是 `executeTask` 里的 `return { content: '…', steps: stepCount }`）。
 */
export async function finalizeRunClose(o: {
  db: Database.Database;
  ctx: AgentContext;
  taskId: string;
  projectId: string;
  /** zx_20261113_2 M15：收口时只读一次 `git status` 作未提交提示（非 git 目录返回 null）。 */
  workingDir: string;
  archetype: TaskArchetype;
  adaptiveStrategy: AdaptiveStrategy;
  /** 本 run 的写类工具命中次数——「无产出证据」闸的豁免判据之一（`runMutations`）。 */
  fileMutationCount: number;
  finalContent: string;
  stepCount: number;
  qualityScore: { score: number; feedback: string };
  closeVerdict: AcceptanceVerdict;
  closeTotal: number;
  closeFailedN: number;
  closeAcceptance: AcceptanceSummary | undefined;
  title: string;
  modelName: string;
  maxSteps: number;
  totalTokensUsed: number;
  toolCallCount: number;
  rawCost: number;
  /** zx_20261104_1 M1：被迫收尾但**已有本轮产出**时的会话注记——只在真的标完成后写（早退口各有自己的告知）。 */
  prematureNote?: string;
}): Promise<RunCloseFinalizeResult> {
  const {
    db, ctx, taskId, projectId, workingDir, archetype, adaptiveStrategy, fileMutationCount, finalContent,
    stepCount, qualityScore, closeVerdict, closeTotal, closeFailedN, closeAcceptance,
    title, modelName, maxSteps, totalTokensUsed, toolCallCount, rawCost, prematureNote,
  } = o;
  // zx_20261021_2 D1（知止）: 收尾段**不得**把已到终态的任务改写。
  //   实测：`archived` 的 58c60680 被本函数下方 `UPDATE … status='completed'` 覆写。
  //   归档路现在会 abort 在途 run，但收尾段可能在 abort 生效前就已进入——两道网都要。
  const statusAtClose = (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(taskId) as { status?: string } | undefined)?.status;
  if (isTerminalStatus(statusAtClose)) {
    // zx_20261110_2 B8「恒」（维特根斯坦·意义即用法 / 毛选「抓而不紧，等于不抓」）:
    //   本早退口此前把**成果归位**一并跳过，于是留下一条只在这里才成立的漏洞——
    //   `finalize_task` 会先把任务标 completed 并把成果推进 completed；同一 run 若在**那之后**再写几个文件，
    //   `ensureDocDeliverable` 会把这几个已归位的行**回调成 `draft`**（“又写了一版，待重新核定”是它的本意）。
    //   随后 run_close 走到本口，见“已终态”直接 return ⇒ 再没有第二处归位 ⇒ 这几件永久草稿。
    //   真库实证（2026-11-10，四个 ERP 任务、8 件 doc）：行上 `acceptance_verified=1`（说明确曾被提升）、
    //   `status='draft'`、`updated_at` 恰晚于任务完成 3–8s（即“收口后又写了一遍”），C8 只读自证因此转红。
    //
    //   治法是**补上那一笔归位**，不是放宽判据：归位是幂等的「成果随任务交付」，与“不改写状态”不冲突
    //   （它只把 doc/code 草稿推进 completed，不动任务终态）。**只有 `completed` 才归位**：
    //   archived/failed 等终态不是“交付”，不得凭“终态”二字提升成果。
    //   via 用 `run_close_terminal` 与正常收口的 `run_close` 分开，账上可倒查这一笔是谁补的。
    if (statusAtClose === 'completed') {
      try { promoteTaskFileDeliverables(db, taskId, 'run_close_terminal'); } catch { /* 归位 best-effort，不阻断早退 */ }
    }
    return { content: `任务已处于终态（${statusAtClose}），收口段不改写状态`, steps: stepCount };
  }
  // zx_20261113_2 M15：收口时只**提示** Git 未提交（项目约定要求提交），不自动 add/commit。
  //   放在终态早退之后、各暂停/完成分支之前 ⇒ 无论本次是 completed 还是 paused，账上都留这一行。
  try {
    const advice = gitWorkingTreeAdvice(workingDir);
    // zx_20261119_2 M2「账」：开局既有 / 本轮新增 / 开局已消失 三组对账（run_close 出口同尺）。
    let reconcile: string[] = [];
    try { reconcile = baselineReconcileChecks(db, taskId, workingDir); } catch { /* best-effort */ }
    // zx_20261119_2 M7「度」：工具拒绝 + 步数账（run_close 出口同尺；premature 在收口后才有，这里只记 INFO）。
    try { const denialLine = recordToolDenialLedger(db, taskId); if (denialLine) reconcile.push(denialLine); } catch { /* best-effort */ }
    // zx_20261120_2 M5「实」：真实命令失败（测试/构建）只记 INFO，不改分——与 finalize 出口同一行函数。
    try { const cmdLine = commandFailureCheckLine(summarizeCommandFailures(db, taskId)); if (cmdLine) reconcile.push(cmdLine); } catch { /* best-effort */ }
    // zx_20261219_4 S4：浪费步分类账（与 finalize 出口同尺，只记 INFO 不改评分）。
    try { const wasteLine = wasteCheckLine(wasteForTask(db, taskId)); if (wasteLine) reconcile.push(wasteLine); } catch { /* best-effort */ }
    // zx_20261120_1 M8「省·见」：按效预算一行（无记录不出行；影子/生效两态同尺）。
    try { const roiLine = roiBudgetCheckLine(db, taskId); if (roiLine) reconcile.push(roiLine); } catch { /* best-effort */ }
    // zx_20261209_1 S3「注入分槽与分型配额」：注入命中率一行（与按效预算同列同源；无分槽记录不出行）。
    try { const slotLine = injectionHitRateCheckLine(db, taskId); if (slotLine) reconcile.push(slotLine); } catch { /* best-effort */ }
    // zx_20261123_2「见」：本任务自有未提交文件（WARN）——与 finalize 出口同尺。
    try { const ownedLine = ownedDirtyCheckLine(db, taskId, workingDir); if (ownedLine) reconcile.push(ownedLine); } catch { /* best-effort */ }
    const lines = [advice, ...reconcile].filter((s): s is string => !!s);
    if (lines.length > 0) {
      const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
      const c = JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
      c.finalize_checks = mergeFinalizeChecks(c.finalize_checks, lines, ctx.runId);
      db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(c), taskId);
    }
  } catch { /* 提示失败不阻断收口 */ }
  // zx_20260913 M3-6(名实相符 / 同一把尺): run_close 达标收尾此前**直标 completed**——哪怕子任务还在跑/未跑，
  // 父任务也会"先完成"，里程碑达成与成果汇总随之失真。现与 finalize_task 同尺查未完成子任务；
  // 有则置 paused 并如实记账，等既有 checkParentTaskAfterChildDone 在子任务完成后自动恢复（不新增机制）。
  // zx_20260915 P0-3(c): 同 finalize 收口闸——失败子先判（判据在 children-gate.ts，动作在 blockFailedChildrenCompletion）
  if (blockFailedChildrenCompletion(db, taskId)) return { content: '任务暂停：有失败子任务未处置', steps: stepCount };
  // zx_20261124_3 批4「收」：已完成但验收未达的子任务同样不该被父任务静默吸收（真标本 `9abf3fc8`）。
  if (blockUnmetChildrenCompletion(db, taskId)) return { content: '任务暂停：有子任务已完成但验收未达', steps: stepCount };
  // zx_20261013_2 批二: 谓词收归 `children-gate.ts` 一处真源（`unfinishedChildren`）——与 `exec-close.ts` 的
  //   `prematureEnd` 闸同尺。此前此处内联 SQL、彼处各判一遍，"闸说没 pending、判卷说有过早"即从缝里来。
  const unfinishedAtClose = unfinishedChildren(db, taskId);
  if (unfinishedAtClose.length > 0) {
    const pendingNames = unfinishedAtClose.map(c => c.title).join('; ');
    // zx_20260914 M0.5-3: 同 finalize 收口闸——该暂停此前静默，与其余 6 个暂停点不同尺（见上）。
    pauseTask(db, { taskId, reason: PAUSE_REASON_CHILDREN_INCOMPLETE, note: `仍有 ${unfinishedAtClose.length} 个子任务未完成（${pendingNames}）——非故障，待其完成后自动恢复` });
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
      .run(crypto.randomUUID(), taskId, `[未收口] 仍有 ${unfinishedAtClose.length} 个子任务未完成（${pendingNames}）——已暂停而非标完成；待子任务完成后自动恢复，或人工处置。`);
    logger.warn({ taskId: taskId.slice(0, 8), unfinished: unfinishedAtClose.length }, 'run_close 前有未完成子任务，改置 paused 不标完成');
    return { content: '任务暂停：仍有未完成子任务', steps: stepCount };
  }
  // zx_20260915 P0-1（完成闸·无产出不冒充完成）：质量自评早已把"无产出"压到 45 分（<60），
  // 此处此前却径直标 completed——真库 43 条 completed 任务 realOutputEvidence=false。
  // 判据（豁免/开关/副作用）全在 blockNoOutputCompletion 内，与 finalize 收口同尺。
  // zx_20261124_3 批3「证」：把本 run 终稿字数一并传入——只读核验任务的产出判据要读它
  //   （`readonlyEvidence` 要求 ≥200 字）；不传则只读任务仍会被误判无产出（真标本 `923ad22a`）。
  if (blockNoOutputCompletion(db, taskId, { archetype, runMutations: fileMutationCount, finalContentChars: finalContent.length })) {
    return { content: '任务暂停：未发现真实产出证据', steps: stepCount };
  }
  // zx_20261113_2 M4「通」：收尾话术若在**请用户在本机执行并回报结果**，语义是"等用户"而非"验收未通过"。
  //   此前这类收尾没有调 ask_user，run 收口后验收门禁判未达 ⇒ 用户看到「验收未通过」，方向反了。
  //   本口只改**暂停因由**（awaiting_input），不伪造验收结论、不跳过既有产出闸；恢复后用户附言即可续跑。
  if (looksLikeUserSideRequest(finalContent)) {
    const question = '任务需要你在本机执行并回报结果（详见最后一条回复）。执行后点「恢复」，可附上结果，或让它直接读日志复核。';
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
      .run(crypto.randomUUID(), taskId, `[等待用户输入] ${question}`);
    const askedAt = persistAwaitingInput(db, taskId, { question, options: [], decision_type: 'user_side_action' });
    pauseTask(db, { taskId, reason: PAUSE_REASON_AWAITING_INPUT, note: '等用户在本机执行并回报结果' });
    eventBus.emit('task.awaiting_input', {
      taskId, task_id: taskId, projectId, question, decision_type: 'user_side_action', options: [], context: {}, asked_at: askedAt,
    }).catch(() => {});
    logger.info({ taskId: taskId.slice(0, 8) }, 'run_close 检测到用户侧动作请求，置 awaiting_input 而非 acceptance_failed');
    return { content: finalContent, steps: stepCount };
  }
  // zx_20260915 P0-2(b)（同一把尺·两个出口同一笔账）: run_close 此前**从不跑验收**——只有 finalize 路跑，
  //   于是"走 finalize 收口的任务"与"走 run_close 收口的任务"在验收账上不同尺：真库 66 个已完成 doc 仅 7 个已验收。
  //   （补跑那一段已由 zx_20260916_3 M4 **前移**到上面"验收前移 + 完成分重算"处——位置理由见该段注释。）
  // zx_20260916 M1（A1 ①②③ / 维特根斯坦「意义即用法」）: 验收**已核验且未通过** ⇒ 终态不得取 `completed`。
  //   本路此前"只记账不阻断"（P0-2(b) 的显式设计），于是**把关最弱的恰恰是最需要把关的收口方式**
  //   （步数/预算撞顶后的常规出口）——真库标本即走此路：账上 8 条未达、终态 completed（§1.1）。
  //   改动不是新增拦点，而是把 D1「未达交付·过早结束」那道闸**多接一条入口**（同一形态：
  //   压分 + paused + markPauseNeeded + 一条如实话术）。`not_checked` 一律放行（A4）。
  //   ⚠ 位置受既定约束：验收必须在 `promoteTaskFileDeliverables` **之前**跑（promote 读的正是这份账）；
  //     本分支置于其后、标完成之前，故该约束不变。
  // zx_20260916_3 M4: 本分支**不再压分、不再写第二版账**——压降已在上面"重算"那一步由
  //   `assessCompletionQuality` 的第 4 条压降**读新鲜账**时落下，账与顶层也已同值落笔。此处只负责
  //   "置暂停 + 如实告知"。同一约束写两处＝两本账（本轮 O-H 的同形），且重复压分会掩盖"账是新鲜的"这一事实。
  if (closeVerdict === 'failed') {
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
      .run(crypto.randomUUID(), taskId, `[未达交付·验收未通过] 验收 ${closeTotal} 条判据中 ${closeFailedN} 条未达成，完成分 ${qualityScore.score} 分(<60)（读的是刚落账的新鲜验收账），任务未标完成，已暂停待人工：请核验产出（测试/提交/内容）后"恢复继续"或"标记完成"。`);
    // zx_20260917 M1（**本轮主要目标**之一）: 此处此前复用"未达交付"语义却**不写因**——账上
    //   `pause_reason` 为空，人与调度器都读不出"是判卷没过"还是"等子任务"。现落 `acceptance_failed`：
    //   与 `no_output`（根本没东西可交）的区别正在此——它是"交了但判卷说不达标"，
    //   故 `isChildrenIncompletePause` 对它返回 false（后继继续被拦，不当作可自愈的时序暂停）。
    pauseTask(db, { taskId, reason: PAUSE_REASON_ACCEPTANCE_FAILED, note: `验收 ${closeFailedN} 条未达成（共 ${closeTotal} 条判据），未达交付标准，已置暂停待人工` });
    logger.warn({ taskId: taskId.slice(0, 8), failed: closeFailedN, total: closeTotal, score: qualityScore.score }, 'run_close 验收未通过，任务暂停而非标完成');
    return { content: finalContent, steps: stepCount };
  }
  // zx_20260923_1 M2（维特根斯坦「意义即用法」/ 道德经·七十一章「知不知，上」）:
  //   **有判据、本轮却没判成**（无可用模型 / 模型没吐可解析结论 / 核对异常）⇒ **同样不得标完成**。
  //   与上面 `failed` 的区别：那边是"判了，判卷说不达标"；这边是"**题在，没判成**"。
  //   与 `not_checked` 的区别：那是"没有题目"（无人许诺判据）——A4 明文规定不阻断，**故不落此分支**。
  //   不压分是刻意的（`capScoreByAcceptanceVerdict` 只对 `failed` 动作，逐字未动）：
  //   「没判成」不是「没达成」；但「没判成」同样不是「判过了」，故终态必须停——
  //   真库标本 `a290ae2b` 正是在此处被放行标 completed（§1.1：题在 348 字、账上 `error`、90 分完成）。
  //   ⚠ 位置受同一条既定约束：本分支不写第二笔账、不再压分（同 zx_20260916_3 M4 对本函数的约束）。
  //   ⚠ 也不得排在 `promoteTaskFileDeliverables` 之后——停在 paused 就不该提升成果（本 return 天然早于它）。
  if (closeVerdict === 'unjudged') {
    const unjudgedWhy = unverifiedReasonText(closeAcceptance as Parameters<typeof unverifiedReasonText>[0]);
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
      .run(crypto.randomUUID(), taskId, `[未达交付·验收未判成] 本任务有验收判据，但本轮未取得核对结论（${unjudgedWhy}），完成分 ${qualityScore.score} 分（**未压分**——「没判成」不是「没达成」）。任务未标完成，已暂停待人工：请核验产出后"恢复继续"（模型恢复即会重新判卷）或"标记完成"。`);
    pauseTask(db, { taskId, reason: PAUSE_REASON_ACCEPTANCE_UNJUDGED, note: `有验收判据但本轮未取得核对结论（${unjudgedWhy}），未标完成` });
    logger.warn({ taskId: taskId.slice(0, 8), reason: closeAcceptance?.reason, score: qualityScore.score }, 'run_close 验收未判成，任务暂停而非标完成');
    return { content: finalContent, steps: stepCount };
  }
  // zx_20261221_2 B1（M-20）：文档类任务完成门——题面要求的报告未落成在册 doc 交付物（仅有沙箱 .py 等 code 件）时
  //   不得只凭验收判卷/中间 JSON 标 completed（A股投顾午盘任务 5d62f204 即由此「无报告却 completed」）。
  const docGate = documentDeliverableGate(db, taskId, archetype);
  if (!docGate.ok) {
    try {
      const gRow = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
      const gCtx = JSON.parse(gRow?.context_json || '{}') as Record<string, unknown>;
      markGoalNotAchieved(gCtx);
      db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(gCtx), taskId);
    } catch { /* 账更新 best-effort */ }
    try {
      db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
        .run(crypto.randomUUID(), taskId, `[未达交付·缺少文档交付物] ${docGate.reason}，任务未标完成，已暂停待人工：请核验产出（补写报告并登记 doc 交付物）后"恢复继续"或"标记完成"。`);
    } catch { /* ignore */ }
    pauseTask(db, { taskId, reason: PAUSE_REASON_QUALITY_BELOW_BAR, note: `文档类任务未登记 doc 型交付物：${docGate.reason}，未标完成` });
    logger.warn({ taskId: taskId.slice(0, 8) }, 'run_close 文档类任务缺 doc 交付物，任务暂停而非标完成');
    return { content: finalContent, steps: stepCount };
  }
  db.prepare("UPDATE wa_tasks SET status = 'completed', updated_at = datetime('now') WHERE id = ?").run(taskId);
  // zx_20261203_5 S5「净」：终态清掉残留的等待键（只清 awaiting_input/pending_approval，不动 pause_note）。
  try { clearTerminalPauseKeysInDb(db, taskId); } catch { /* 清理失败不阻断收口 */ }
  // zx_20261110_2 B5「损」：记下"这一 run 完成了"——后置账（通知/记忆强化）凭它去重、凭它重放；
  //   与 `finalize_task` 出口（`agent-executor.ts` 同一写点）**同一函数**，不在两处各拼一个键名。
  markCompletedRun(db, taskId, ctx.runId);
  // zx_20261105_1 M4（知行合一）：子代理的结论、证据、限定条件分开落——终态收口处一次性成文。
  //   只对 `context_json.type === 'subagent'` 生效（内部判据），best-effort，不阻断收口。
  //   ⚠ 必须排在标 completed **之后**：结论描述的是"这次收口"，不是"跑完了还没定终态"。
  writeSubagentResult(db, taskId, { finalText: finalContent });
  // zx_20261104_1 M1：被迫收尾但已有本轮产出的如实注记——只在本函数**真的走到这里**之后写
  //   （上面的早退口各自已有告知，不重复、不把"暂停"说成"完成"）。
  if (prematureNote) {
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
      .run(crypto.randomUUID(), taskId, prematureNote);
  }
  // zx_20261027_1 M2（毛选「抓而不紧，等于不抓」）: 里程碑落地此前**只在 finalize_task 与
  //   update_task_status 两个出口**发生，走 run_close 收口的任务从不写板——而 run_close 恰是
  //   撞步数/预算顶后的常规出口。同一件事、三个出口、两笔账。
  //   此处与另两处**同一个函数、同一个 emit 形状**（不另写判据）；best-effort 不阻断收口。
  //   ⚠ 位置：标 completed **之后**（只有真完成才落 done）、完成事件**之前**（库与事件同刻）。
  try {
    const msCtx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined)?.context_json || '{}');
    const emitMs = (e: MilestoneChangedEvent): void => { eventBus.emit('project.milestone_changed', e).catch(() => {}); };
    writeMilestoneDone(db, taskId, msCtx, emitMs);
    backfillBoardRemainderToSelf(db, taskId, msCtx, emitMs);
  } catch { /* 里程碑回写 best-effort（与 finalize/update_task_status 同口径） */ }
  // zx_20261218_12 S7（M-04）：run_close 收口路也**自动登板**方案里程碑 —— 与 finalize_task 路同一实现
  //   （`autoBoardPlanMilestones` 一处承载 gate + 回填 + 文案；两路都只调它，不各自拼判据）。
  //   病根：自动登板此前只在 finalize_task 路；撞步数/预算上限按完成收口（run_close）从不登板
  //   ⇒ 本轮规划任务 wa_plan_milestones 0 行。
  //   条件与 finalize_task 段同尺：方案任务（题面点名 plans/improve 等）且名下有可读的方案正稿；
  //   非根 / reference 不登并如实给原因；重复调用靠 INSERT OR IGNORE 幂等；失败不阻断收口。
  try {
    const planRow = db.prepare('SELECT description FROM wa_tasks WHERE id = ?').get(taskId) as { description?: string | null } | undefined;
    if (isPlanDocTaskText(String(planRow?.description ?? ''))) {
      const hasPlanDoc = resolvePlanDocRows(
        db as unknown as Parameters<typeof resolvePlanDocRows>[0], taskId, { topLevelOnly: true },
      ).some((r) => {
        if (!r.file_path || !isPlanDocFilename(r.file_path)) return false;
        try { const st = fs.statSync(r.file_path); return st.isFile() && st.size <= 2 * 1024 * 1024; } catch { return false; }
      });
      if (hasPlanDoc) {
        const ab = autoBoardPlanMilestones(db as unknown as Parameters<typeof autoBoardPlanMilestones>[0], taskId);
        const cRow = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
        const c = JSON.parse(cRow?.context_json || '{}') as Record<string, unknown>;
        c.finalize_checks = mergeFinalizeChecks(c.finalize_checks, [ab.infoLine], ctx.runId);
        db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(c), taskId);
      }
    }
  } catch { /* 自动登板 best-effort，不阻断收口 */ }
  // zx_20260916_3 M2（O-E · 同一把尺·两个出口同一处置 / 毛选「抓而不紧等于不抓」）: 探针处置此前**只在 finalize 工具内**
  //   （见 `finalize_task` 内 :1466 那段），走 run_close 收口的任务**完全没有**处置——同一批产出物因"走哪条收口路"
  //   而命运不同：finalize 收口的会把文件移走，run_close 收口的原样留在用户工作树里。这正是 zx_20260915 P0-2(b)
  //   「两个出口同一笔账」修过的那类病，**在探针处置上原样复发**。
  //   此处与 finalize **同判据**（`selectProbeDeliverables` = `docNotProbe` 一把尺，不在本路复刻第二份正则）、
  //   **同处置**（移入 `quarantine/<taskId>/` 并回写 `file_path`，**绝不删**）。开关同 finalize：`deliverable.probe_disposition`。
  // ⚠ 必须排在 `promoteTaskFileDeliverables` **之前**：否则探针 doc 先被提升 `completed`、再被退休（顺序是前提，非天然咬合）。
  // ⚠ 与 finalize 的**唯一**差异（如实登记）：本路执行体不在场，故没有 `probe_disposition:'keep'` 这个逐次逃生口，
  //   开关是唯一杠杆；`keep` 只可能来自 finalize 路。
  try {
    if (readBoolSetting(db, 'deliverable.probe_disposition')) {
      const closeProbes = selectProbeDeliverables(db, taskId);
      if (closeProbes.length > 0) {
        const closeProbeNames = closeProbes.map((r) => (r.file_path || '').split(/[\\/]/).pop() || '').filter(Boolean);
        const closeProbeShown = closeProbeNames.slice(0, 5).join('、');
        const closeMore = closeProbeNames.length > 5 ? `等 ${closeProbeNames.length} 个` : '';
        const closeQuarantineDir = path.join(ctx.dataDir, 'quarantine', taskId);
        const { retired: closeRetired, moved: closeMoved, alreadyGone: closeGone, failed: closeFailed } = disposeProbeDeliverables(db, closeProbes, 'retire', closeQuarantineDir);
        // 告知走**会话记录**：finalize 的 `checks.push` 落 `ctxJson.finalize_checks`（详情页可见），
        //   本路没有自检字符串；而**移走的是用户工作树里的文件**，更不能静默（B5：须含"移去哪"）。
        const closeGoneLine = closeGone > 0 ? `（另 ${closeGone} 个源文件已不在，未动，亦不谎报已隔离）` : '';
        const closeFailedLine = closeFailed.length > 0 ? `隔离失败 ${closeFailed.length} 个（${closeFailed.map((f) => `${f.name}: ${f.reason}`).join('；')}）——文件仍在原处，登记已退休。` : '';
        db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
          .run(crypto.randomUUID(), taskId, `[临时产出物处置] 已退休 ${closeRetired} 个临时产出物（${closeProbeShown}${closeMore}），其中 ${closeMoved} 个文件已移入隔离目录 ${closeQuarantineDir}${closeGoneLine}。${closeFailedLine}判据为显式前缀 _tmp/_probe/_verify（含 0_probe.md 这类 1–2 位数字前缀）——未按此命名的文件一律视为真实产出、不动。`);
      }
    }
  } catch { /* 处置 best-effort，不阻断收口 */ }
  // zx_20260915 P0-2(d): 完成事件带上验收三态之一（无标准/未通过/已验证）——此前事件里**完全没有**验收，
  //   下游只能各自去猜（或干脆不猜）。`criteria_total/passed_total` 取自落库载荷，不另算一份。
  // zx_20261109_1 B5：同一 run 只发一次（本路与 finalize_task 路共用 `ctx.completedRuns`）；载荷带 `run_id`。
  // zx_20261119_1 M1「迹」：与 finalize 出口同一实现（判已发过/发射失败都不再静默）。
  await emitCompletionEvent({ db, ctx, taskId, projectId, fileMutationCount, acceptance: closeAcceptance ?? undefined, tag: 'run_close' });
  // zx_20261115_3 M1「归」：产出对账——写作账里有、工程内尚无登记行的文件，先补登记再提升。
  //   （有界 20、非探针、盘上仍在；**不夺归属**：已有登记行的文件一律跳过。）
  //   ⚠ 必须排在 `promoteTaskFileDeliverables` 之前：新建行此刻是 draft，紧接着被提升为 completed，
  //     否则"补登记的成果"会永久停在草稿（与 zx_20261110_2 B8 的归位纪律同形）。
  try {
    const bf = registerClaimedArtifacts(db, { taskId, projectId, via: 'run_close', dataDir: ctx.dataDir });
    const rcpt = claimedArtifactReceipt(bf);
    if (rcpt) {
      db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
        .run(crypto.randomUUID(), taskId, rcpt);
    }
    if (bf.skipped.length > 0) logger.info({ taskId: taskId.slice(0, 8), skipped: bf.skipped.length }, '产出对账：部分写作账文件未补登记（探针/已删/已有归属/超上限）');
  } catch { /* 补登记 best-effort，不阻断收口 */ }
  // zx_20260906 批1: 成果随任务交付——达标收尾把本任务 doc 草稿产出物推进 completed（未达标 forced 场景内部跳过）
  promoteTaskFileDeliverables(db, taskId, 'run_close');
  // zx_20261119_1 M1「迹」：收口自检（与 finalize 出口同一实现）。
  verifyCompletionEvent({ db, ctx, taskId, tag: 'run_close' });
  console.log(`[Agent] 任务完成: ${title.slice(0, 50)} steps=${stepCount} quality=${qualityScore.score}分`);

  // 道法自然：记录策略表现 + 调整项目策略（闭环反馈）
  try {
    const hasDeliverable = realOutputEvidence(db, taskId);
    const metrics: ExecutionMetrics = {
      taskId, projectId, archetype,
      stepsUsed: stepCount, maxSteps,
      toolCalls: toolCallCount,
      totalTokens: totalTokensUsed,
      estimatedCost: Math.round(rawCost * 1_000_000) / 1_000_000,
      hasDeliverable,
      // zx_20261016_3 M32: 质量分入闸——本 run 已算好的完成分（`assessCompletionQuality`）。缺它则
      //   "刚过线完成"与"高分完成"在闭环里无从分辨（`adjustProjectStrategy` 与 `naturalStrategySelection` 都读它）。
      qualityScore: qualityScore.score,
      status: 'completed',
      modelName,
      strategy: { modelStrategy: adaptiveStrategy.modelStrategy, temperature: adaptiveStrategy.temperature, maxSteps },
    };
    recordStrategyOutcome(db, projectId, metrics);
    adjustProjectStrategy(db, projectId, metrics);
    // zx_20260906_1 2d: 下线 observeBehavior/learnWorkflowPatterns 死写（behavior_pattern/workflow_pattern 无任何读；observed 阈值层本应由此产出却断链）——
    // 阈值自校准由 calibrateProjectThresholds(learned_thresholds) 真实生效覆盖
  } catch {}

  return { content: finalContent, steps: stepCount };
}
