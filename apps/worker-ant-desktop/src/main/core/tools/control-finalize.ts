/**
 * runFinalizeTask **finalize_task 执行体** —— 从 `core/tools/control.ts` 的 `finalize_task` 工具
 * **机械搬迁**而来（zx_20261003 M8，**纯搬移·零语义变更**）。搬迁来源符号区间：`control.ts:116-744`
 * （`finalize_task` execute）。
 *
 * 是什么：完成任务并落账的整段实现——完成自检（子任务/产出物/MCP 注册/产出方案待确认/核实问题闭环）、
 *   方案里程碑登记与回写、质量与目标达成记账、四道完成封顶、产出物缺失与内容充分性门禁、验收标准核对
 *   与「已验证成果配方」沉淀、收尾探针产出物处置、低分置暂停待人工。
 *
 * 为什么单独成模块：该 execute 体是 `control.ts` 内单体量最大的工具体；其对外可变通道是 `ctxJson`
 *   （收尾上下文，按引用读改写回库），依赖面已由 `ToolDeps` 的 15 个字段给出 ⇒ **零新增参数**。
 *   搬迁纪律：工具名 / `description` / 参数 schema / execute 行为 / 返回形状一律不动——schema 与
 *   description 仍留在 `control.ts` 的 `finalize_task` 工具对象内，本文件只承载 execute 体。
 *
 * ⚠ 运行时 import 回 `./control.js`（`gitRootsOfDirs` 仓根归位——真源仍在 control.ts 一处，未复制第二份）；
 *   该绑定只在函数体内读、不在模块顶层求值 ⇒ 与 `exec-*` 同形，ESM 循环引用不触发 TDZ。
 */

import type { ToolDeps } from './deps.js';
import type Database from 'better-sqlite3';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { snapshotForVersion } from '../deliverable-types.js';
import { PAUSE_REASON_QUALITY_BELOW_BAR, PAUSE_REASON_AI_PROVIDER_FAILED } from '../pause-reason.js';
// zx_20261202_5 S3（A5）：验收不可用（AI 服务不可达/无模型）⇒ 不记完成、暂停等恢复重判。
import { acceptanceUnavailable } from '../acceptance-guard.js';
import { ACCEPTANCE_TIMEOUT_DEFAULT_MS } from '../settings-keys.js';
import { usagePairOf } from '../usage-accounting.js';
import { isIncompleteCompletion } from '../completion-truth.js';
import { boolSetting, readBoolSetting, readBoolSettingDefaultOff } from '../settings-bool.js';
// zx_20260930 M8: 归并读点须排除墓碑（`MEM_LIVE_SQL` 一处真源）。
import { MEM_LIVE_SQL } from '../memory-lifecycle.js';
import { buildCompletionAccount, goalAchievedOf, completionQualityInconsistency, finalizePrematureOf } from '../task-outcome.js';
import { readTaskAcceptanceCriteria, criteriaSourceOf, UNVERIFIED_REASON_LABEL, unverifiedReasonText, isAcceptanceVerified, needsUnjudgedConfirmation, acceptanceVerdictOf, goalEvidenceOf, confirmedUnjudgedDecisionOf, ACCEPTANCE_USER_DECISION_KEY } from '../acceptance-check.js';
import { mergeFinalizeChecks } from '../run-trace.js';
// zx_20261113_2 M15：收口时只提示 Git 未提交，不自动提交。
import { gitWorkingTreeAdvice } from '../git-advisory.js';
import { baselineReconcileChecks } from '../start-baseline-reconcile.js';
import { buildToolDenialLedger, summarizeCommandFailures, commandFailureCheckLine } from '../tool-denials.js';
// zx_20261219_4 S4：步级浪费账（拒绝/工具错误/构建测试失败/重复结果——零 LLM 派生，只记账不改评分）。
import { wasteForTask, wasteCheckLine } from '../step-waste.js';
// zx_20261219_4 S1：引擎复算进入 finalize 主路径（独立落 engine_quality + quality_rubric，不改自评分）。
import { recomputeEngineQuality } from '../quality-engine.js';
import { roiBudgetCheckLine } from '../context-roi.js';
// zx_20261126_3「承」：收尾承诺「等你 X 后我继续」时必须检查系统里有没有承接。
import { followUpCommitmentCheckLine } from '../follow-up-commitment.js';
// zx_20261124_3 批1「闸」：finalize 只告警——本任务写过的文本文件里若有疑似明文凭据，提示提交前改用环境变量。
import { scanForSecretsInTaskWrites } from '../secret-scan.js';
import { MAX_DEFERRED_ITEMS, MAX_MANUAL_ITEMS, MAX_VERIFICATION_ISSUES, createVerificationFixTask, extractDeferredItems, extractVerificationIssues, isPlanProposalText, isReportDocPath, matchesWaivedCriterion, waivedCriteriaOf, verificationFixGate } from '../verification-issues.js';
// zx_20261116_1 M2「界」：方案轮的“只形成方案/不动代码”边界沿祖先链继承（只认非终态祖先的明确边界句）。
import { planOnlyScope } from '../plan-scope.js';
import { forcedFinalizeGateCap } from '../finalize-gate.js';
// zx_20261116_1 M6「序」：派生修复任务与同父在途兄弟串行（窄版，只串在途）。
import { inFlightSiblingIds } from '../task-siblings.js';
import { eventBus } from '../event-bus.js';
import { failedChildren, childNames } from '../children-gate.js';
import { getTensions } from '../tension-engine.js';
import { pauseTask } from '../pause-task.js';
import { childCompletionCheckLabel, classifyChildCompletion, milestoneBoardOwner, milestoneBoardOwnerForTask, resolveAncestorSchemeRef, milestoneSubjectVerdictForTask, milestoneEmptyNotice, collectMilestones, isPlanOrImplTask, declaredMilestones, unclaimedMilestones, childBreadthRefusal, writeMilestoneDone, backfillBoardRemainderToSelf, milestoneTokenRegex, milestonePrefixOf, resolveTaskIntent, planDocCoverageMissing, resolvePlanDocRows, filterImplMilestones } from '../task-accounting.js';
// zx_20261204_9 S4+S6：方案文档 lint（里程碑声明 / 父题面落点 / 空性提示）——只 [WARN]，不阻断、不改分。
import { lintPlanDoc, isPlanDocTaskText, isPlanDocFilename } from '../plan-doc-lint.js';
import { autoBoardPlanMilestones } from '../plan-milestone-backfill.js';
import { runShellCommand } from '../shell-exec.js';
// zx_20261202_5 S1（A2）：提交意图唯一判据——否定句（「不得 git commit」）不再被当成“要提交”。
import { resolveCommitIntent } from '../commit-policy.js';
// zx_20260922_1 M6（F8）: 「预算到没到顶」的唯一判据（零依赖纯函数，与禁用侧同源）——不在此另算一遍。
import { budgetCapReached, resolveExplorationQuota } from '../step-budget.js';
import { selectProbeDeliverables, disposeProbeDeliverables, autoAssignPrimary, readAcceptanceCheck, isPlanDocPath, shouldWarnDraft } from '../deliverable-lifecycle.js';
// zx_20261116_2 M1「属」：产出物闸按“本任务 own ∪ 本任务写过的共享成果”计数（`wa_task_files` 一处真源）。
import { taskDeliverableCounts, taskDeliverablePaths, recordContribution, taskOwnTreeDeliverableCount } from '../deliverable-attribution.js';
import { blockingBackgroundJobs, listBackgroundJobs, probeLeftovers } from '../background-jobs.js';
import { clearTerminalPauseKeys } from '../pause-settlement.js';
import { gitRootsOfDirs } from './control.js';
import { gitGateVerdict, ownedPaths, ownedDirtyCheckLine } from '../task-file-ledger.js';
import { detectExcludedRepoWrites } from '../plan-boundaries.js';
import { resolveCommitGateHasShell } from '../task-archetype.js';
import { countModelUsage } from '../exec-metrics.js';
// zx_20261214_1 B4（M17）：里程碑改动的受影响 rr 门禁（纯判据一处真源）。
import { requiredRegressionSuites, missingRegressionSuites } from '../milestone-regression.js';
import { listRuntimeEvidence } from '../runtime-evidence.js';

/**
 * 引擎代拟验收未达成项的可读告警行（zx_20261022_1 批四）。
 * 纯函数、无副作用，供收口与受控回归直引同一份实现——文案一改，两处同变。
 * 上限 3 条：够定位，又不让收口消息被长清单淹没。无未达成项时返回 null。
 */
export function proposedMissWarning(
  checked: Array<{ criterion: string; note?: string | null; passed?: boolean }> | undefined,
  total: number,
): string | null {
  const missed = (checked ?? []).filter((c) => !c.passed);
  if (missed.length === 0) return null;
  const shown = missed.slice(0, 3).map((c) => `${c.criterion}（${c.note || '未说明'}）`).join('；');
  return `[WARN] 引擎自核未达成 ${missed.length}/${total} 条：${shown}${missed.length > 3 ? '；……' : ''}——仅记录，不阻断收口`;
}

/** 父收口账点名子任务验收豁免所需的最小子任务行（`runFinalizeTask` 与 rr 共用）。 */
export interface ChildWaiverRow {
  id?: string;
  title?: string | null;
  status?: string | null;
  context_json?: string | null;
}

/**
 * zx_20261203_5 S6「账」：把“已完成子任务里被豁免的验收项”收成父收口账的一行。
 *
 * 只认 `status === 'completed'` 且 `acceptance_check.failed[].waived === true`；
 * 解析失败/无豁免 ⇒ 返回空数组（不阻断收口）。父账不代其重算，只让用户看见。
 */
export function childWaiverCheckLines(children: readonly ChildWaiverRow[]): string[] {
  try {
    const waivedKids = children
      .filter((c) => c.status === 'completed')
      .map((c) => {
        let waived: Array<{ criterion?: unknown; reason?: unknown }> = [];
        try {
          const ac = (JSON.parse(c.context_json || '{}') as { acceptance_check?: { failed?: unknown } }).acceptance_check;
          const failed = Array.isArray(ac?.failed) ? (ac.failed as Array<Record<string, unknown>>) : [];
          waived = failed.filter((f) => f && f.waived === true) as Array<{ criterion?: unknown; reason?: unknown }>;
        } catch { waived = []; }
        return { title: String(c.title ?? c.id ?? '未命名子任务'), waived };
      })
      .filter((x) => x.waived.length > 0);
    if (waivedKids.length === 0) return [];
    const detail = waivedKids.map((x) => {
      const why = x.waived
        .map((w) => String(w.criterion ?? '').trim() || String(w.reason ?? '').trim() || '未注明')
        .slice(0, 2)
        .join('；');
      return `「${x.title}」${x.waived.length} 条${why ? `（${why}）` : ''}`;
    }).join('; ');
    return [`[INFO] 子任务验收豁免：${detail}——父收口账不代其重算，需知悉`];
  } catch {
    return [];
  }
}

/**
 * 检查 3「是否有 AI 产出内容」的唯一判据（zx_20261202_6 S2-B）。
 *
 * 病根：`finalize_task` 是在**同一个 assistant 回合**里执行的，正文落库晚于本检查 ⇒ 只数
 * `wa_task_conversations role='assistant'` 会把“当前回合有正文、只是还没落库”误报成 `[WARN] 无AI产出内容`
 * （真标本 `c5a7a591` 的 finalize_checks）。收口摘要（`args.summary`）就是本回合的正文，非空即应算有产出。
 *
 * 两向：assistant 行 > 0 ⇒ PASS；否则摘要非空 ⇒ PASS（并说明按摘要计）；两者皆空 ⇒ WARN。
 */
export function aiOutputCheckLine(assistantCount: number, summary: string): string {
  if (Number(assistantCount) > 0) return `[PASS] AI已产出 ${assistantCount} 条回复`;
  if (String(summary ?? '').trim()) return '[PASS] 收口摘要非空（当前回合正文未落库，按收口摘要计）';
  return '[WARN] 无AI产出内容';
}

/**
 * zx_20261206_1 S20：收口时把 doc 交付物的**当前磁盘内容**补一条终稿快照。
 *
 * 病根（本任务标本）：`wa_deliverable_versions` 的最新快照是“改动前”内容；最后一次
 *   `edit_file` 之后的终稿只在文件系统，随后被同名覆盖就再也取不回。
 * 语义：只在内容与最新快照不同时补一条（幂等）；读不到文件 ⇒ WARN，不补空。
 */
export async function snapshotDocDeliverablesAtFinalize(db: Database.Database, taskId: string, checks: string[]): Promise<void> {
  const rows = db.prepare("SELECT id, file_path FROM wa_deliverables WHERE task_id = ? AND type = 'doc'").all(taskId) as
    Array<{ id: string; file_path: string | null }>;
  let added = 0;
  for (const d of rows) {
    if (!d.file_path) continue;
    let content = '';
    try { content = await fsp.readFile(d.file_path, 'utf-8'); } catch {
      checks.push(`[WARN] 交付物终稿读不到：${d.file_path}（未补终稿快照，不补空）`);
      continue;
    }
    const latest = db.prepare('SELECT content_snapshot FROM wa_deliverable_versions WHERE deliverable_id = ? ORDER BY version DESC, created_at DESC LIMIT 1').get(d.id) as
      { content_snapshot?: string } | undefined;
    if (latest?.content_snapshot === content) continue;
    const vc = (db.prepare('SELECT COUNT(*) as c FROM wa_deliverable_versions WHERE deliverable_id = ?').get(d.id) as { c: number }).c;
    const snap = snapshotForVersion(content);
    db.prepare('INSERT INTO wa_deliverable_versions (id, deliverable_id, file_path, content_snapshot, size, version, changed_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), d.id, d.file_path, snap.text, content.length, vc + 1, taskId);
    added++;
  }
  if (added > 0) checks.push(`[INFO] 终稿快照已补 ${added} 件（收口前磁盘内容）`);
}

export async function runFinalizeTask(deps: ToolDeps, args: { summary: string; quality?: string; probe_disposition?: string; probe_keep_reason?: string; scheme_ref_mode?: string; confirm_unjudged?: boolean; confirm_reason?: string }): Promise<string> {
  const { ctx, db, taskId, projectId, workingDir, checkAcceptanceCriteria, syncQualityColumn, archetypeForFile, formatInsufficiencyReasons, fileSig, addSideUsage, checkMCPRegistrationIntegrity, expectedOutputMiss, docValidationTargets, assessCompletionQuality, completionCapFloors, truncatedReads, readCoverage } = deps;
  // 任务完成自检：子任务完成状态 + 产出物注册状态 + AI内容
  const checks: string[] = [];
  // zx_20261203_7 S2：本任务自有文件账只取一次——提交闸与越界核对共用同一份（同一件事一处取数）。
  const ownedForTask = ownedPaths(db, taskId);
  // zx_20261130_5 S3：本任务仍有 running/leftover 后台作业 ⇒ 不得收口（真标本：端到端任务完成时
  //   两次 pnpm rr:all 与 sleep 240 仍以 leftover 在跑）。先停止/等待，再 finalize。
  // zx_20261203_5 S3「等」：收口前先探活——`leftover` 只说明“命令落幕时进程组曾活”，进程组可能早已消失。
  //   只探活、不杀进程；探活失败退回现状（不阻断收口）。
  try { probeLeftovers(db); } catch { /* 探活失败不阻断；按库内旧状态继续守闸 */ }
  const blockingJobs = blockingBackgroundJobs(db, taskId);
  if (blockingJobs.length > 0) {
    return JSON.stringify({
      error: `本任务仍有 ${blockingJobs.length} 个后台作业未结束（${blockingJobs.map((j) => `${j.id}:${j.status}`).join('、')}）。请先到「活动 → 后台进程」停止，或等它们退出后再 finalize。`,
      backgroundJobs: blockingJobs.map((j) => ({ id: j.id, command: j.command, status: j.status })),
    });
  }
  // A_20261205_7：已结束的后台作业也要进收口账——S6 起的全量回归 job 被停止后日志里有 10 个失败套件，
  //   但 5 条验收不含全量回归，任务仍 5/5 收口。此处只做**可见**（不阻断）：停止/非零退出必须逐条说明。
  try {
    const jobs = listBackgroundJobs(db, { taskId, limit: 10 });
    if (jobs.length > 0) {
      const bad = jobs.filter((j) => j.status === 'stopped'
        || (j.status === 'exited' && j.exit_code != null && j.exit_code !== 0));
      const label = jobs.map((j) => `${j.id}:${j.status}${j.exit_code != null ? `/exit=${j.exit_code}` : ''}`).join('、');
      checks.push(`[${bad.length > 0 ? 'WARN' : 'INFO'}] 本任务后台作业 ${jobs.length} 个：${label}`
        + (bad.length > 0
          ? `——其中 ${bad.length} 个已停止/非零退出；若为全量回归，请在验收/摘要里逐条说明其失败项，不得当作通过`
          : ''));
    }
  } catch { /* 后台作业摘要失败不阻断收口 */ }
  // zx_20261116_2 M2「证」：先把“本任务写了哪些文件 + 收口摘要”落进 contribution，
  //   再跑验收取证（`collectEvidence` 会读它），避免判卷只看到共享文件、看不到本任务声明。
  recordContribution(db, taskId, args.summary, 'finalize_task');

  // 检查1：直接子任务是否完成
  const myChildren = db.prepare("SELECT id, title, status, context_json FROM wa_tasks WHERE parent_task_id = ?").all(taskId) as Array<{ id: string; title: string; status: string; context_json: string | null }>;
  // zx_20260913 M3-6(同一把尺): 判据与 :1059 收敛为三值形态——已归档子任务不该阻塞父完成
  const incompleteChildren = myChildren.filter(s => !['completed', 'failed', 'archived'].includes(s.status));
  // zx_20260915 P0-3(c)(同一把尺): 失败子**先**判——它不在"未完成"集里，先问未完成即被静默略过。
  const failedKids = failedChildren(db, taskId);
  if (failedKids.length > 0) {
    return JSON.stringify({
      error: `有${failedKids.length}个子任务失败未处置(${childNames(failedKids)}). 请先重试；确属失败的用 update_task_status 置为 archived（带 reason）＝放弃，父任务即可继续收口。`,
      failedChildren: failedKids.map(c => c.id),
    });
  }
  if (incompleteChildren.length > 0) {
    return JSON.stringify({
      error: `还有${incompleteChildren.length}个子任务未完成(${incompleteChildren.map(c => c.title).join('; ')}). 请等待子任务完成后再finalize。`,
      incompleteCount: incompleteChildren.length,
    });
  }
  // zx_20261130_5 S4：人工收口的子任务（无摘要/未验收/0 成果被 override）在父收口账里点名，不静默。
  const manualKids = myChildren.filter((c) => {
    try {
      const x = JSON.parse(c.context_json || '{}') as { completion_override?: unknown; completion_quality?: { via?: unknown } };
      return !!x.completion_override || x.completion_quality?.via === 'update_task_status';
    } catch { return false; }
  });
  if (manualKids.length > 0) checks.push(`[WARN] ${manualKids.length} 个子任务为**人工收口**（无引擎完成摘要/未验收）：${manualKids.map((c) => c.title).join('; ')}（父结论应据实说明）`);
  // zx_20261203_5 S6「账」：子任务的验收豁免必须在**父收口账**上点名——否则父账写“所有子任务已完成”，
  //   用户要自己点进子任务才知道“某条判据其实被豁免了”（真标本 6584144d / 222771ab：全量 mvn test 豁免 1 条）。
  checks.push(...childWaiverCheckLines(myChildren));
  // zx_20260911_3 M4(如實): 完成计数须分类——空壳(置完成但无产出证据)不得冒名"全部完成"（E7）
  checks.push(childCompletionCheckLabel(classifyChildCompletion(myChildren)));
  // zx_20261202_5 S3（A5）：父收口**不得把“子任务未达”写成“全部完成”**。
  //   引擎不替用户判“该不该接受未达”，但必须把名字与数量摆到收口账上；严格模式（缺省关）才硬拦。
  {
    const incompleteKids = myChildren.filter((c) => {
      try { return isIncompleteCompletion(JSON.parse(c.context_json || '{}') as Record<string, unknown>); } catch { return false; }
    });
    if (incompleteKids.length > 0) {
      const names = incompleteKids.map((c) => c.title).join('; ');
      checks.push(`[WARN] ${incompleteKids.length} 个子任务“完成但未达目标”：${names}——父结论不得写成“全部完成/全部达标”；请逐个复核或豁免。`);
      try {
        db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json, '{}'), '$.parent_completion_incomplete', json(?)) WHERE id = ?")
          .run(JSON.stringify(incompleteKids.map((c) => ({ id: c.id, title: c.title }))), taskId);
      } catch { /* 登记失败不阻断；checks 已点名 */ }
      if (readBoolSettingDefaultOff(db, 'engine.parent_completion_strict')) {
        return JSON.stringify({
          error: `父任务收口被拦（engine.parent_completion_strict 开启）：有 ${incompleteKids.length} 个子任务完成但未达目标（${names}）。`
            + '请逐个复核并决定补做/豁免，或关闭该开关后再收口。',
          incompleteChildren: incompleteKids.map((c) => ({ id: c.id, title: c.title })),
        });
      }
    }
  }
  // zx_20261028_2 M4：模板拆出的子任务**从未启动就被归档**（"没被采用"）与"做了没成"是两件事，
  //   后者已由上面那条如实计数，前者此前一个字都不说。按"归档 ∧ 无任何对话行"判定（启动过必留对话）。
  try {
    const unusedTpl = db.prepare(`
      SELECT c.title FROM wa_tasks c
      WHERE c.parent_task_id = ? AND c.source = 'template' AND c.status = 'archived'
        AND NOT EXISTS (SELECT 1 FROM wa_task_conversations v WHERE v.task_id = c.id)
    `).all(taskId) as Array<{ title: string }>;
    if (unusedTpl.length > 0) {
      checks.push(`[INFO] 模板子任务未被采用 ${unusedTpl.length} 个（均未启动）：${unusedTpl.map((u) => u.title).join('、')}——已归档，不计入交付`);
    }
  } catch { /* 未采用盘点 best-effort */ }
  // zx_20260904_6 D2 (2026-09-04): 父编排收尾前"里程碑缺口核查"——编排父(有子任务)文本声明 M 里程碑但缺对应子任务 → 阻止 finalize
  // zx_20260923 M4-a（G5）: `myChildren.length > 0` 短路**去掉**——0 子任务时整段跳过，恰是需求
  //   "逐里程碑建子任务"最没被满足的一刻（真库标本 a290ae2b：0 子任务、板上 M0–M5 齐全、一路放行）。
  //   ⚠ 但**不是**把"无子任务"直接判成缺口：`题面出现 M\d+` ≠ `承诺拆子任务`。全库回放实测，
  //   按题面字面判缺口会驳回 **62/62 条已成功完成**的任务（如「M2(F2)决策指令Schema契约化」只提到自己），
  //   排掉自指标签后仍误伤 28 条。故分两级后果（判据同源、后果按证据强度分）：
  //     · 有子任务 ⇒ 编排父的证据就在眼前，**维持原驳回**（2026-09-04 D2 行为分毫未动）；
  //     · 无子任务 ⇒ 缺口**如实报**（入 `checks`/`finalize_checks`），不驳回——报出来是职责，替用户
  //       判定"这条任务该不该拆"则越界（本任务是否确需拆，只有题面与用户知道）。
  try {
    const pRow = db.prepare('SELECT title, description FROM wa_tasks WHERE id = ?').get(taskId) as { title: string; description: string } | undefined;
    // zx_20261130_4 S1：号段前缀从本任务显式关联的方案板取（S 板就认 S 号标题）；无板/无 scheme_ref 回落默认 M。
    let allowed: string[] | undefined;
    // zx_20261218_2 B2（M-19）：显式关联方案板的**里程碑实施/收口任务**（scheme_ref.plan_task_id 在位）
    //   描述抄自方案 §依赖/§8 文本，不是"承诺拆子任务的编排父" ⇒ 不报「含 Sx 但尚无对应子任务」假缺口。
    let isMilestoneImplTask = false;
    try {
      const c = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined)?.context_json || '{}') as Record<string, unknown>;
      const planTaskId = milestoneBoardOwner(c);
      isMilestoneImplTask = !!planTaskId;
      if (planTaskId) {
        const rows = db.prepare('SELECT milestone FROM wa_plan_milestones WHERE plan_task_id = ?').all(planTaskId) as Array<{ milestone: string }>;
        const ps = [...milestonePrefixOf(rows.map((r) => r.milestone))];
        if (ps.length > 0) allowed = ps;
      }
    } catch { /* 读板失败 ⇒ 回落默认 M */ }
    const missing = unclaimedMilestones(
      declaredMilestones(pRow?.title, pRow?.description, allowed),
      myChildren.map((c) => c.title),
    );
    if (missing.length > 0 && !isMilestoneImplTask) {
      const msg = `编排父收尾前里程碑缺口核查：任务声明含 ${missing.join('、')} 但尚无对应子任务。请先用 create_task 创建这些里程碑子任务（若确为引用而非待实施，请从描述移除）后再 finalize。`;
      if (myChildren.length > 0) {
        return JSON.stringify({ error: msg, missingMilestones: missing });
      }
      checks.push(`[WARN] ${msg}`);
    }
  } catch { /* 缺口核查失败不阻断（尽力而为） */ }
  // zx_20260904_6 D5 (2026-09-04): 实施类任务声明"提交/git"且工作树仍脏 → 阻止 finalize 先提交（防"完成=工作树残留"）
  // zx_20260923 M7-a（G13）: 判据从"workingDir 下有没有 `.git`"改为**交付物锚定的仓根归位**
  //   （见 `gitRootsOfDirs` 头注释）——真库标本 31f6b443 那 28 项未提交改动因此才第一次被看见。
  //   逐仓检查、**各仓独立**：旧代码一个仓 `git status` 失败就 throw，把其余仓的检查一并带走。
  //   题面正则不动（`\bgit\b` 很宽）；找不到任何可归属的仓时仍**静默跳过**。
  try {
    const dpRow = db.prepare('SELECT title, description, context_json FROM wa_tasks WHERE id = ?').get(taskId) as { title: string; description: string; context_json?: string } | undefined;
    let persistedCtx: Record<string, unknown> = {};
    try { persistedCtx = JSON.parse(String(dpRow?.context_json || '{}')) as Record<string, unknown>; } catch { persistedCtx = {}; }
    // zx_20261202_5 S1（A2）：三态提交意图——否定句（「不得 git commit」）不再触发硬拦；
    //   `context_json.commit_policy` 可显式覆盖（parent/forbid = 由父任务统一提交）。
    const commitIntent = resolveCommitIntent(
      { title: dpRow?.title, description: dpRow?.description },
      persistedCtx.commit_policy,
    );
    if (commitIntent === 'forbidden') {
      checks.push('[INFO] 提交门禁跳过：题面/策略明确本任务不提交（由父任务统一提交或禁止提交）——本任务只留盘，不要求 git commit。');
    } else if (commitIntent === 'required') {
      // zx_20261022_3 批十二（信·名实）：提交闸**认工具面 + 认路径归属**——
      //   旧实现拿整仓 `git status` 判，多任务共写一树时他人的脏文件会把本任务拦住；
      //   本任务形态若连 shell 都没有（真标本 094a8b47/e54532f9 被判 document），硬拦即死锁。
      //   判据唯一真源在 `task-file-ledger.ts` 的 `gitGateVerdict`（纯函数，rr 直跑）。
      // zx_20261202_2 O2：形态取自**持久化** `context_json.archetype`（与里程碑登记同源）——
      //   此前读 `ctx.archetype`（AgentContext 无此字段）⇒ hasShell 恒 false，block 分支永不触发。
      const owned = ownedForTask;
      const persistedArchetype = persistedCtx.archetype;
      const hasShell = resolveCommitGateHasShell(typeof persistedArchetype === 'string' ? persistedArchetype : '');
      const roots = gitRootsOfDirs([workingDir, ...owned.map(p => path.dirname(p))]);
      const dirt: Array<{ root: string; lines: string[] }> = [];
      for (const root of roots) {
        try {
          // zx_20260916_2 M1: 30s 上限（原 execSync 无 timeout ⇒ 卡住的 git 会把界面按住不放）
          const gitRes = await runShellCommand('git status --porcelain', { cwd: root, timeoutMs: 30_000, maxBuffer: 1024 * 1024 });
          if (!gitRes.ok) continue; // 该仓查不动 ⇒ 只跳过它，不带走其余仓的检查
          const lines = gitRes.stdout.split('\n').filter(Boolean);
          if (lines.length > 0) dirt.push({ root, lines });
        } catch { /* 该仓检查失败不阻断 */ }
      }
      const verdict = gitGateVerdict({ mentionsGit: true, hasShell, owned, dirt });
      if (verdict.mode === 'block') {
        const shown = verdict.ownedDirty.slice(0, 8);
        const quoted = shown.map(p => `"${p}"`).join(' ');
        return JSON.stringify({
          error: `finalize 被拦：本任务自有 ${verdict.ownedDirty.length} 个文件未提交（${shown.join('、')}${verdict.ownedDirty.length > 8 ? ' 等' : ''}）。`
            + '请只提交本任务的文件（路径限定提交；勿用裸 git commit 或 --amend），两条命令分开执行：\n'
            + `1) git add -- ${quoted}\n`
            + `2) git commit -m "<说明>" -- ${quoted}\n`
            + '工作树中其他改动的归属不在本任务，不要求你提交。',
          uncommittedCount: verdict.ownedDirty.length,
          ownedDirty: shown,
        });
      }
      if (verdict.mode === 'warn') {
        checks.push(`[WARN] 提交门禁降级：${verdict.reason}——请人工核验本任务产出是否需要提交。`);
      }
    }
  } catch { /* 提交门禁失败不阻断（尽力而为） */ }

  // 检查2：产出物注册状态（2026-09-07 修正：register_deliverable/write_file 建行即 status='draft'，
  //        finalize 收尾 promoteTaskFileDeliverables 才置 completed——故 draft 属"已注册待收尾提升"，不再误报未注册；
  //        仅对超出 草稿/已注册/已完成/运行中 的异常状态告警）
  // zx_20261116_2 M1「属」：own = 本任务名下的行；shared = 本任务写过（wa_task_files）、owner 不是本任务的行。
  //   真事故 `18c076d9`：它登记共享方案文件被 dedup，own=0，但它在 wa_task_files 有该文件的 edit 行 ⇒
  //   旧口径报 `[WARN] 无产出物`，而它确实做了大量编辑。共享成果必须计入，但文案要说清“不是独占”。
  type DelivRow = { id: string; name: string; type: string; status: string; task_id: string | null; owner_task_title?: string | null };
  const delivSelect = `SELECT DISTINCT d.id, d.name, d.type, d.status, d.task_id, t.title AS owner_task_title
       FROM wa_deliverables d LEFT JOIN wa_tasks t ON t.id = d.task_id`;
  const ownDeliverables = db.prepare(`${delivSelect} WHERE d.task_id = ?`).all(taskId) as DelivRow[];
  // `wa_task_files` 在老夹具里可能不存在（既有 rr 的手写 DDL）——读不到就按“无共享”论，
  // 不让一条归属查询把整个 finalize 打断（生产 `initDatabase` 恒有该表）。
  let sharedRows: DelivRow[] = [];
  try {
    sharedRows = db.prepare(
      `${delivSelect} WHERE d.file_path IN (SELECT path FROM wa_task_files WHERE task_id = ?)
         AND (d.task_id IS NULL OR d.task_id != ?)`,
    ).all(taskId, taskId) as DelivRow[];
  } catch { sharedRows = []; }
  const byId = new Map<string, DelivRow>();
  for (const d of [...ownDeliverables, ...sharedRows]) byId.set(d.id, d);
  const deliverables = [...byId.values()];
  const sharedDeliverables = deliverables.filter(d => d.task_id !== taskId);
  const abnormal = deliverables.filter(d => !['draft', 'registered', 'completed', 'running'].includes(d.status));
  if (deliverables.length === 0) {
    // zx_20261116_2 M4「评」：无登记产出物 ≠ 没干活——有 `wa_task_files` 写入证据时不再报“无产出物”，
    //   改为 INFO 并如实说“没登记”；完全无产出/无写入才保留 WARN（两向标本）。
    // zx_20261202_6 S1-A：父任务只读不写，own/shared 两账皆 0，但子任务可能已交付——
    //   “本任务树（自身 ∪ 后代）登记了产出物”同样不是“无产出物”。真标本 `c5a7a591`。
    const treeCount = taskOwnTreeDeliverableCount(db, taskId);
    const written = taskDeliverablePaths(db, taskId);
    if (treeCount > 0) {
      checks.push(`[INFO] 本任务名下无独占产出物，本任务树（含子任务）登记 ${treeCount} 件产出物——不计“无产出物”`);
    } else if (written.length > 0) {
      checks.push(`[INFO] 无登记产出物，但有写入证据（${written.length} 个文件）——不计为“无产出”`);
    } else {
      checks.push('[WARN] 无产出物');
    }
  } else if (abnormal.length > 0) {
    checks.push(`[WARN] 产出物存在异常状态(${abnormal.length}): ${abnormal.map(d => `${d.name}(${d.status})`).join(', ')}`);
  } else if (ownDeliverables.length === 0 && sharedDeliverables.length > 0) {
    const owners = [...new Set(sharedDeliverables.map(d => d.owner_task_title || d.task_id || '未记属主').filter(Boolean))].slice(0, 3);
    checks.push(`[INFO] 本任务名下无独占产出物，参与 ${sharedDeliverables.length} 件共享成果（${owners.join('、')}）——不计“无产出物”`);
  } else {
    checks.push(`[PASS] 所有产出物已注册${sharedDeliverables.length > 0 ? `（另参与 ${sharedDeliverables.length} 件共享成果）` : ''}`);
  }

  // 检查3：是否有AI产出内容
  const assistantMsgs = db.prepare("SELECT COUNT(*) as count FROM wa_task_conversations WHERE task_id = ? AND role = 'assistant'").get(taskId) as { count: number };
  checks.push(aiOutputCheckLine(assistantMsgs.count, args.summary));

  // 检查3.5（zx_20261203_7 S2「约」）：方案边界越界核对。
  //   真标本 task `99699905`：方案 §2.2 写「不改造老小程序（mp/）」，agent 仍改了 mp，收口却 6/6 照过。
  //   这里把「本任务改动路径」与「方案明确排除的仓」对一遍，命中就如实点名；**不硬拦、不自动回退**。
  try {
    const ctxRow = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
    const scheme = JSON.parse(String(ctxRow?.context_json ?? '{}')) as { scheme_ref?: { plan_task_id?: unknown } };
    const planId = typeof scheme.scheme_ref?.plan_task_id === 'string' ? scheme.scheme_ref.plan_task_id.trim() : '';
    if (planId) {
      let planMd = '';
      for (const row of resolvePlanDocRows(db, planId)) {
        if (!row.file_path) continue;
        try {
          const st = await fsp.stat(row.file_path);
          if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
          planMd = await fsp.readFile(row.file_path, 'utf-8');
          break;
        } catch { continue; }
      }
      if (planMd) {
        const hits = detectExcludedRepoWrites(planMd, ownedForTask, workingDir);
        if (hits.length > 0) {
          const repos = [...new Set(hits.map((h) => h.repo))];
          const sample = hits.slice(0, 3).map((h) => h.path).join('、');
          checks.push(`[WARN] 本任务改动落在方案明确排除的仓：${repos.join('、')}（${hits.length} 个文件：${sample}${hits.length > 3 ? ' 等' : ''}）——方案写「不改造」，请确认是否应回退；引擎不自动回退。`);
        }
      }
    }
  } catch { /* 越界核对读不到方案 ⇒ 不出行（不制造噪声） */ }

  // 检查3.6（zx_20261204_9 S4+S6「案」）：方案任务收口核**方案文档本身**——
  //   ① 里程碑声明可解析（`> 里程碑编号：S1–S9`，不夹 `**`）；② 父题面 `- ` 条目逐条有落点；
  //   ③ `### S\d` 章节能写出“改前为假”（反例/改前/当前不满足/验收判据）。
  //   只对方案任务（题面点名 plans/improve / 命名规则 / 实施方案计划）且能读到 doc 产出物时跑；
  //   取文档口复用 `resolvePlanDocRows`（与里程碑回填同一份，不另写“找文档”）。一律 [WARN]：
  //   不阻断、不改分、不改 closeVerdict——非方案任务整段不进入，checks 与旧版逐字一致。
  try {
    const planRow = db.prepare('SELECT title, description, parent_task_id FROM wa_tasks WHERE id = ?').get(taskId) as
      { title?: string | null; description?: string | null; parent_task_id?: string | null } | undefined;
    const planDesc = String(planRow?.description ?? '');
    // S6 的「父题面逐条落点」只对**方案父任务**（无 parent_task_id）判；规划子任务的描述是拆解
    // 机生成的子任务说明，不是父题面，拿它当要求表会造出与父任务无关的 WARN。子任务仍跑
    // 文档自身的里程碑声明/空性 lint（parentDescription 不传）。
    const isRootPlan = !String(planRow?.parent_task_id ?? '').trim();
    if (isPlanDocTaskText(planDesc)) {
      const docTexts: string[] = [];
      // zx_20261206_3 S1：有顶层终稿就只 lint 顶层终稿；中间稿（zx_YYYYMMDD_N/ 子目录）不参与。
      for (const row of resolvePlanDocRows(db, taskId, { topLevelOnly: true })) {
        if (!row.file_path) continue;
        // zx_20261217_1 B5（修 M-30）：只 lint 方案正稿（zx_YYYYMMDD[_N].md）；回填/账本等证据文不套
        //   里程碑声明闸（真标本：S_final 回填文被误判 milestone_declaration_missing）。
        if (!isPlanDocFilename(row.file_path)) continue;
        try {
          const st = await fsp.stat(row.file_path);
          if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
          docTexts.push(await fsp.readFile(row.file_path, 'utf-8'));
        } catch { continue; }
      }
      if (docTexts.length > 0) {
        const issues = lintPlanDoc(docTexts.join('\n\n'), isRootPlan ? { parentDescription: planDesc, rootPlan: true } : {});
        for (const issue of issues) checks.push(`[WARN] ${issue.message}`);
        // zx_20261206_1 S19：声明行闸——方案文档有 S/M 号但顶部没有可解析声明行 ⇒ 看板会静默留空。
        //   迁移宽限：只阻断 2026-12-06 起新建的任务（UTC 2026-12-05 16:00 起）；存量任务只 WARN，
        //   避免历史方案任务无法收口。截止时刻是一次性迁移常量，不随墙钟漂移。
        const declIssue = issues.find((i) => i.code === 'milestone_declaration');
        if (declIssue) {
          const created = String((db.prepare('SELECT created_at FROM wa_tasks WHERE id = ?').get(taskId) as { created_at?: string } | undefined)?.created_at ?? '');
          if (created >= '2026-12-05 16:00:00') {
            return JSON.stringify({
              error: `方案收口前必须补可解析的里程碑声明行：${declIssue.message}。请在方案文档顶部写 \`> 里程碑编号：<实际号段>\`（如 \`S10–S17\`，行内不要夹 ** 等标记），然后重新 finalize_task。`,
              milestone_declaration_missing: true,
            });
          }
        }
        // zx_20261205_3 D4：规划父任务的父题面未落点不再只是 WARN——先补写/写「不做及理由」或 ask_user 确认，
        //   否则 finalize 被拒。子任务的父题面是拆解机生成的说明，不在此闸内。
        const missingParent = isRootPlan ? issues.find((i) => i.code === 'parent_requirement') : undefined;
        if (missingParent && readBoolSetting(db, 'engine.parent_prompt_gate')) {
          return JSON.stringify({
            error: `方案收口前必须先处理父题面未落点：${missingParent.message}。请在方案里逐条补落点，或写明「不做及理由」；如确需用户裁决，先 ask_user 确认后再补写，然后重新 finalize_task。`,
            parent_prompt_uncovered: true,
          });
        }
        // zx_20261206_1 S19：收口即自动登板——与 GUI「重新扫描方案」同一实现（`plan-milestone-backfill`）。
        //   zx_20261206_3 S1：加 gate——只有根方案任务、且非 reference 模式才自动登板；
        //   子任务（中间稿）不登板，避免父板把后代的不同号段并集成假号。
        //   失败不阻断收口；结果作为 [INFO] 进账，用户能看到登了几枚/关联了几条/清理了哪些假号。
        // zx_20261218_12 S7（M-04）：与 `run_close` 收口路**同一实现**（`autoBoardPlanMilestones` 一处承载
        //   gate + 回填 + 文案；两路只调它，不各自拼判据）。失败不阻断收口，原因如实进账。
        const autoBoard = autoBoardPlanMilestones(
          db as unknown as Parameters<typeof autoBoardPlanMilestones>[0], taskId, { schemeRefMode: args.scheme_ref_mode ?? null },
        );
        checks.push(autoBoard.infoLine);
      }
    }
  } catch { /* 方案 lint 只做提示；读不到/解析失败不阻断收口 */ }

  // 检查4：MCP工具注册完整性（结果验证，非评分——import 但未在 lifespan 调用则阻断 finalize，强制补齐）
  const missingRegs = checkMCPRegistrationIntegrity(workingDir);
  if (missingRegs.length > 0) {
    return JSON.stringify({
      error: `工具模块已 import 但未在 lifespan 注册调用: ${missingRegs.join(', ')}。请在主文件的 lifespan 中添加注册调用后再 finalize。`,
      missingRegistrations: missingRegs,
    });
  }
  checks.push('[PASS] 工具模块 import 与注册调用一致');

  // 检查6：产出物文档「待确认」事项（致良知——方案产出中的待确认事项须向用户确认，不自行替用户决策）
  try {
    const docRows = db.prepare("SELECT file_path FROM wa_deliverables WHERE task_id = ? AND type = 'doc'").all(taskId) as Array<{ file_path: string | null }>;
    const pendingItems: string[] = [];
    for (const d of docRows) {
      if (!d.file_path) continue;
      let content = '';
      try { content = await fsp.readFile(d.file_path, 'utf-8'); } catch { continue; }
      if (!/待确认|需用户确认|需确认|待决策|待答复|待核实/.test(content)) continue;
      const re = /\*\*【([^】]+)】\*\*/g;
      let m;
      while ((m = re.exec(content)) !== null) {
        const label = m[1]!.trim();
        if (/确认|澄清|决策|答复|核实|核对|待定/.test(label) && !pendingItems.includes(label)) pendingItems.push(label);
      }
    }
    if (pendingItems.length > 0) {
      return JSON.stringify({
        error: `产出方案中存在 ${pendingItems.length} 个待确认事项，须先向用户确认。请调用 ask_user 工具（question 列出这些事项），等待用户回复后再 finalize。待确认事项：${pendingItems.join('；')}`,
        pendingConfirmations: pendingItems,
      });
    }
  } catch { /* 待确认检测失败不阻断 finalize */ }

  // 检查7：核实问题闭环（实事求是——核实发现的未落地问题须流转到修复，不停留在报告）
  try {
    const fixCtx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string } | undefined)?.context_json || '{}');
    // 修复任务自身不再下钻：核实 → 修复 → 再核实 的递归无休（真库 `e1033ab6` 已是修复任务，
    //   若它的产出里再出现 ⚠/❌，就会再派生一个"修复修复任务"）。
    if (!fixCtx.verification_fix_created && !fixCtx.verification_fix) {
      const docRows = db.prepare("SELECT file_path FROM wa_deliverables WHERE task_id = ? AND type = 'doc'").all(taskId) as Array<{ file_path: string | null }>;
      const reportContents: string[] = [];
      const planContents: string[] = [];
      for (const d of docRows) {
        if (!d.file_path) continue;
        // 报告类文档：源码/配置注释里的 ❌/⚠ 不是核实结论（`openapi.yaml` 的变更注记曾被当成问题立项）。
        // 方案类文档：承接「留到后续批」这类**纯文本**未落地清单（zx_20261117_1 M1）。
        const isReport = isReportDocPath(d.file_path);
        const isPlan = /(^|\/)plans\//.test(d.file_path);
        if (!isReport && !isPlan) continue;
        let body = '';
        try { body = await fsp.readFile(d.file_path, 'utf-8'); } catch { continue; }
        if (isReport) reportContents.push(body);
        if (isPlan) planContents.push(body);
      }
      // zx_20261021_2 D4（批四）：抽取规则收进 `verification-issues.ts`——取**主语**而非判定列
      //   （旧实现取"第一个含 ❌/⚠️ 的单元格"，真库派生任务因此长出「1. 不通过」「8. ️」）。
      //   零依赖模块，rr 可喂真报告片段直接断言。
      const glyph = extractVerificationIssues(reportContents);
      // zx_20261117_1 M1「案」：纯文本「留到 B2 后续批」没有 ❌/⚠ 字形，旧抽取看不见（标本 02）。
      // zx_20261119_2 M1：把同父兄弟标题一并喂进去——行内点名兄弟任务 = 交接，不是缺口。
      let siblingTitles: string[] = [];
      try {
        const parentRow = db.prepare('SELECT parent_task_id FROM wa_tasks WHERE id = ?').get(taskId) as
          { parent_task_id?: string | null } | undefined;
        if (parentRow?.parent_task_id) {
          siblingTitles = (db.prepare('SELECT title FROM wa_tasks WHERE parent_task_id = ? AND id <> ?').all(parentRow.parent_task_id, taskId) as Array<{ title: string }>)
            .map((r) => String(r.title || ''));
        }
      } catch { /* 兄弟标题取不到就只按措辞判，不阻断 */ }
      const deferred = extractDeferredItems(planContents, { siblingTitles });
      const mergedIssues = [...glyph.issues];
      for (const d of deferred.items) if (!mergedIssues.includes(d)) mergedIssues.push(d);
      const issues = mergedIssues.slice(0, MAX_VERIFICATION_ISSUES);
      // zx_20261124_3 批2「界」：用户已豁免的判据不再进修复清单（豁免只来自人，引擎只读账）。
      //   否则用户点了“跳过”/“接受结构证据”后，报告里同一句问题仍会被再派一次补证任务。
      const waivedCriteria = waivedCriteriaOf(fixCtx);
      const activeIssues = waivedCriteria.length > 0
        ? issues.filter((s) => !waivedCriteria.some((w) => matchesWaivedCriterion(s, w)))
        : issues;
      const waivedCount = issues.length - activeIssues.length;
      if (waivedCount > 0) {
        checks.push(`[INFO] 已按用户豁免剔除 ${waivedCount} 条判据，不再派生补证任务`);
      }
      const overflow = glyph.overflow + deferred.overflow + Math.max(0, mergedIssues.length - MAX_VERIFICATION_ISSUES);
      const manualMerged = [...glyph.manualItems];
      for (const m of deferred.manualItems) if (!manualMerged.includes(m)) manualMerged.push(m);
      const manualItems = manualMerged.slice(0, MAX_MANUAL_ITEMS);
      const manualOverflow = glyph.manualOverflow;
      // zx_20261123_2「核」：待核实类延后项并入 advisories——只登记，不立项（与提醒/风险同桶）。
      const advisories = [...glyph.advisories, ...deferred.advisories];
      const advisoryOverflow = glyph.advisoryOverflow;
      // zx_20261029_3 M1：待人事项（GUI/真机/外部实例/凭据/部署）**不立项**——派给智能体只能空转。
      //   登记进 context_json 供界面/后续轮次查账；与下面"建修复任务"共用同一份 fixCtx，键不互相覆盖。
      if (manualItems.length > 0) {
        fixCtx.verification_manual_items = manualItems;
        db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(fixCtx), taskId);
        checks.push(
          `[INFO] 其中 ${manualItems.length} 条需人工执行（已登记，不自动立项）：${manualItems.map((s, i) => `${i + 1}. ${s}`).join(' ')}` +
            (manualOverflow > 0 ? `；另 ${manualOverflow} 条未列出（展示上限 ${MAX_MANUAL_ITEMS} 条）` : ''),
        );
      }
      // zx_20261116_1 M3（辨）：提醒/风险/待定 ⇒ 登记、告知、不立项。
      //   用 `json_set` 只写这一格，保留 `verification_manual_items` / `verification_fix_created` 等兄弟键
      //   （整体重写 `context_json` 会静默抹掉执行期写入的其它字段）。
      if (advisories.length > 0) {
        db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json, '{}'), '$.verification_advisories', json(?)) WHERE id = ?")
          .run(JSON.stringify(advisories), taskId);
        checks.push(
          `[INFO] ${advisories.length} 条属提醒/风险/待定/待核实（已登记，不自动立项）：${advisories.map((s, i) => `${i + 1}. ${s}`).join(' ')}` +
            (advisoryOverflow > 0 ? `；另 ${advisoryOverflow} 条未列出（上限 ${MAX_VERIFICATION_ISSUES} 条）` : ''),
        );
      }
      // E4 (2026-09-03): 规划/排期类任务默认不自动下钻实现子任务——
      // 其 ⚠️/❌ 是「待后续实施/待闭环」的里程碑项，而非应立即修复的未落地问题；
      // 确需实施应单独创建实施任务（三前置：方案口径已确认 + 指定 M 项 + 回归自检）。
      let planRow: { title: string; description: string } | undefined;
      try { planRow = db.prepare('SELECT title, description FROM wa_tasks WHERE id = ?').get(taskId) as { title: string; description: string } | undefined; } catch { /* ignore */ }
      const planTitle = planRow?.title || '';
      const planDescription = planRow?.description || '';
      // zx_20260915 P0-9（**刻意不并入** `task-accounting.PLAN_TASK_KEYWORDS`，原因如实登记在此）：
      // 本判据管的是「方案文档里的 ⚠/❌ 要不要自动下钻修复任务」，与「谁是里程碑主体」是两件事——
      // 正类是"本题交付物是规划/排期"，负类是 `核实报告|完成情况核实|审计|盘点`。
      // zx_20261117_1 M1「案」：旧口径 `/(规划|排期)/` 对**全题面**扫描，被模板句「实施排期计划…细化规划」
      //   误命中 ⇒ 「方案实施」任务被判规划类，未落地项不派生后续任务（标本 01 `a55f9aa6`）。
      //   现改为纯函数 `isPlanProposalText`：先剥方案样板，再按"显式文档意图 > 实施动作 > 标题含规划/排期"判定。
      const isPlanProposal = isPlanProposalText(planTitle, planDescription);
      // zx_20261116_1 M2「界」：当前报告任务自己不含“规划/排期”时，再看**非终态祖先**是否明确说了
      //   “只形成方案/不动代码”。真事故：父任务 `18c076d9` 明写此边界，报告子任务 `7e60cf1c` 却因
      //   自身题面不含“规划”而放行，派生了修复任务并改了 backend/pom.xml。
      const ancestorPlanOnly = planOnlyScope(db, taskId);
      const planOnly = isPlanProposal || !!ancestorPlanOnly;
      // zx_20261117_1 M1「案」：纯文本未落地项无论规划/实施都要先登记——让「明确未做」在账上可见（标本 02）。
      // zx_20261119_2 M1：交接项也登记（同一个键），但**不进 issues**——承接方在册，不是缺口。
      if (deferred.items.length > 0 || deferred.handoffItems.length > 0) {
        db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json, '{}'), '$.verification_deferred_items', json(?)) WHERE id = ?")
          .run(JSON.stringify([...deferred.items, ...deferred.handoffItems]), taskId);
      }
      if (deferred.items.length > 0) {
        checks.push(
          `[INFO] [未落地登记] ${deferred.items.length} 条「留到后续」项：${deferred.items.map((s, i) => `${i + 1}. ${s}`).join(' ')}` +
            (deferred.overflow > 0 ? `；另 ${deferred.overflow} 条未列出（上限 ${MAX_DEFERRED_ITEMS} 条）` : ''),
        );
      }
      if (deferred.handoffItems.length > 0) {
        checks.push(
          `[INFO] [交接登记] ${deferred.handoffItems.length} 条已交由在册子任务/后续批次（不另立修复任务）：${deferred.handoffItems.map((s, i) => `${i + 1}. ${s}`).join(' ')}`,
        );
      }
      if (issues.length > 0 || deferred.items.length > 0) {
        if (activeIssues.length === 0) {
          // 全部未落地项都已按用户豁免剔除：deferred/handoff 上面已登记，这里不再派单（也不派 0 条的修复任务）。
          checks.push('[INFO] 未落地项已全部按用户豁免剔除，不派生补证/修复任务');
        } else if (planOnly) {
          // zx_20261124_3 批2「界」：边界来自**祖先验收标准**（`8a2577f9` 的「只出方案，不动代码」）
          //   或本任务题面时，命中的未落地项一律**只登记、不派单**——包括证据缺口；用户已说过只出方案，
          //   不该再派“补证/修复”任务去动代码。用 json_set 只写这一格，保留 manual/advisories 等兄弟键；
          //   deferred/handoff 此前可能已写过同一格，合并去重后再落，避免互相覆盖。
          const registered = [...deferred.items, ...deferred.handoffItems];
          for (const s of activeIssues) if (!registered.includes(s)) registered.push(s);
          if (registered.length > 0) {
            db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json, '{}'), '$.verification_deferred_items', json(?)) WHERE id = ?")
              .run(JSON.stringify(registered), taskId);
          }
          const scopeName = ancestorPlanOnly && !isPlanProposal
            ? `上层任务「${ancestorPlanOnly.title}」为只做方案/不动代码（非终态）`
            : '本任务为规划类（方案文档）';
          checks.push(`[INFO] ${scopeName}——已登记 ${registered.length} 条未落地问题，不自动派修复任务；如需实施请在方案确认后单独建实施任务。`);
          if (overflow > 0) checks.push(`[INFO] 另有 ${overflow} 条未登记（单批上限 ${MAX_VERIFICATION_ISSUES} 条）`);
        } else {
          // zx_20260916_3 M1（D1 全覆盖 / 毛选·惩前毖后治病救人）：引擎**自发**补救同样受理于广度闸。
          // 闸满时**如实上报**"发现问题但槽位已满"，而非静默突破上限（旧行为：这条路完全不查上限）。
          const fixRefusal = childBreadthRefusal(db, taskId);
          if (fixRefusal) {
            checks.push(`[WARN] 核实发现 ${activeIssues.length} 个未落地问题，但槽位已满，**引擎未自动创建修复任务**。${fixRefusal}`);
          } else {
            // 本例的验收标准有**许诺者**（父任务的核实结论逐条点名），故落标准而非留空——
            // 留空虽也会被如实记为 no_criteria，但那是"无人许诺"的情形，不适用于此。
            // zx_20261021_2 D4：改**根任务 + depends_on=本任务**，且**不再 enqueueJob**——
            //   旧实现建子任务并立即入队，父还在收尾、子已开跑，两边改同一批文件；子任务还会
            //   顶住父的收口闸（`children-gate` 的 `children_incomplete`）。现由调度器（10s 扫描）
            //   在本任务到终态后接续：语义是"报告收口后再修"。
            // zx_20261116_1 M6「序」：同父在途兄弟一并当前置（窄版）——避免修复任务与仍在跑的子任务
            //   同时改同一份方案文档。`pending/paused/failed/archived` 不纳入（尚未动手/已在等人）。
            // zx_20261202_5 S2（A6）：**不再把在途兄弟写进修复任务前置**。
            //   病根（真标本 f3a64904）：创建时旧 S7 还在跑 ⇒ 被写成前置；S7 随后暂停/归档 ⇒
            //   修复任务永久 pending（根任务又不在自愈扫描面内）。现只依赖报告任务（已完成）；
            //   在途兄弟只登记提醒，不串成前置（路径限定提交已消除互抢 index 的根因）。
            // zx_20261208_6 S3-4：自动修复立项先过闸——缺省 proposal-only；用户裁定不改代码/收口已提交时
            //   只登记待确认，不自动建任务（上一轮 F20 即自动立项后改了产品源码）。
            let noCodeChange = false;
            let closureCommitted = false;
            try {
              const gateCtx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined)?.context_json || '{}') as Record<string, unknown>;
              noCodeChange = gateCtx.no_code_change === true;
              closureCommitted = gateCtx.closure_committed === true;
            } catch { /* 读不到按 false（fail-open 与本段 best-effort 一致） */ }
            const fixGate = verificationFixGate({
              autoFixEnabled: readBoolSettingDefaultOff(db, 'verification_fix.auto'),
              respectNoCodeChange: noCodeChange,
              closureCommitted,
            });
            if (!fixGate.allow) {
              checks.push(`[待确认] 自动修复未立项（${activeIssues.length} 个未落地问题）：${fixGate.reason}。可在 GUI 手动立项。`);
            } else {
            const inFlightSibs = inFlightSiblingIds(db, taskId);
            const fix = createVerificationFixTask({
              db, taskId, projectId, issues: activeIssues,
              reportTitle: planTitle,
            });
            if (inFlightSibs.length > 0) {
              checks.push(`[INFO] 另有 ${inFlightSibs.length} 个在途兄弟**未**作为修复任务前置（避免其暂停/归档后把修复任务永久锁死）；修复任务只依赖本任务。`);
            }
            // zx_20261116_1 M3/M6：只写 `verification_fix_created` 这一格——整体重写 `fixCtx` 会把
            //   本轮刚写入的 `verification_advisories`（以及执行期写入的其它兄弟键）**静默抹掉**。
            //   （真标本：C2 修复任务照建后 `verification_advisories` 消失。）
            db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json, '{}'), '$.verification_fix_created', ?) WHERE id = ?").run(fix.id, taskId);
            checks.push(fix.merged
              ? `[WARN] 核实发现 ${activeIssues.length} 个未落地问题，已并入既有修复任务（同父同源去重，未新建行）`
              : `[WARN] 核实发现 ${activeIssues.length} 个未落地问题，已建立修复任务（前置=本任务，将在本任务收口后由调度器接续，不与本任务并发）`);
            if (overflow > 0) checks.push(`[INFO] 另有 ${overflow} 条未立项（单批上限 ${MAX_VERIFICATION_ISSUES} 条）`);
            }
          }
        }
      }
    }
  } catch { /* 问题闭环 best-effort */ }

  // B1 (2026-09-03_1): 方案里程碑登记——doc 交付物含 M\d 且属方案类 → 登记 pending（规划↔实施追踪）
  // zx_20260915 P0-9 三处收口（开关 `engine.milestone_subject_check`，缺省开）：
  //   (a) 主体校验：核验类任务不得挂板（真库 8a6f226a 把 M0–M8 登成"待实施"，与 f07ad74a 那块板逐字相同）；
  //   (b) 板内幂等：目标板上已有同名里程碑 ⇒ 跳过，并按**真实写入行数**如实报（旧代码 INSERT OR IGNORE
  //       可能写 0 行却照报"已登记"，是"名实不符"）；跨板同名**不跳过**——「每轮一块新板」是全部 21 块板的成因；
  //   (c) scheme_ref_mode='reference' ⇒ 只引用不登记（与 :1017 缺口核查的既有正解同向）。
  try {
    const bctx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string } | undefined)?.context_json || '{}');
    // zx_20261218_2 B2（M-19）：里程碑实施/收口任务（显式 scheme_ref.plan_task_id）——板由方案父任务拥有，
    //   「板上里程碑尚无同名子任务」「方案缺少声明行」对它们都是假告警（S4/S5 实证）。
    const implLinkedPlanId = typeof (bctx.scheme_ref as { plan_task_id?: unknown } | undefined)?.plan_task_id === 'string'
      ? String((bctx.scheme_ref as { plan_task_id?: unknown }).plan_task_id).trim()
      : '';
    const isMilestoneImplCtx = implLinkedPlanId !== '';
    // zx_20261201_2 B2：规划子档撞探索硬线时，收口必须如实说"基线可能不完整"（只警告，不阻断）。
    if (bctx.plan_profile === true && typeof bctx.max_steps === 'number') {
      const explored = Number((bctx.shell_explore as { counts?: { shell_explore?: number } } | undefined)?.counts?.shell_explore ?? 0);
      const hard = resolveExplorationQuota(bctx.max_steps, 'plan_profile').hard;
      if (explored >= hard) {
        checks.push(`[WARN] 探索配额撞顶（${explored}/${hard}）：规划子档的基线覆盖可能不完整；产出中凡本轮未用命令核实过的数字，须标注「未复核」。`);
      }
    }
    if (bctx.plan_milestones_registered) {
      /* 本任务已登记过，不重复 */
    } else if (args.scheme_ref_mode === 'reference') {
      checks.push('[INFO] 方案引用模式（reference）：仅引用既有方案里程碑，不登记、不置"待实施"');
    } else {
      const brow = db.prepare('SELECT title, description, parent_task_id FROM wa_tasks WHERE id = ?').get(taskId) as { title: string; description: string; parent_task_id?: string | null } | undefined;
      const btext = `${brow?.title || ''} ${brow?.description || ''}`;
      const subjectCheck = readBoolSetting(db, 'engine.milestone_subject_check');
      // 开关关 ⇒ 逐例回到旧判据（`found.size >= 2 || isPlanish`），不做主体校验、不做幂等
      const oldPlanish = /(规划|排期|方案)/.test(btext);
      const bdocs = db.prepare("SELECT file_path FROM wa_deliverables WHERE task_id = ? AND type = 'doc'").all(taskId) as Array<{ file_path: string | null }>;
      const found = new Set<string>();
      let docsText = '';
      for (const d of bdocs) {
        // zx_20261130_5 S2：只扫**方案文档**；源码/TSX 即使历史行被判 doc 也不得进里程碑取号。
        if (!d.file_path || !isPlanDocPath(d.file_path)) continue;
        let c = '';
        try { c = await fsp.readFile(d.file_path, 'utf-8'); } catch { continue; }
        docsText += c;
        // zx_20261127_11：文档侧取号**统一走 `collectMilestones`**（收紧位数/轮次引用 + 认声明式号段）。
        for (const ms of collectMilestones(c)) found.add(ms);
      }
      // zx_20261202_2 O3：规划子档收口**软警告**（不阻断）——方案是否逐条回应了任务交付要求。
      if (bctx.plan_profile === true && planDocCoverageMissing(docsText)) {
        checks.push('[WARN] 规划子档：方案未出现"交付要求逐条覆盖 / 明确不做 / 承接"等痕迹——请核对是否逐条回应了任务交付要求。');
      }
      // archetype 取**持久化**值（:3058 `taskCtx.archetype = archetype` 落 context_json）——
      // 不引本轮 `const archetype`：登记闭包定义在其声明之前，跨声明读取脆弱。
      const verdict = subjectCheck
        ? milestoneSubjectVerdictForTask(brow?.title, brow?.description, typeof bctx.archetype === 'string' ? bctx.archetype : null)
        : ({ ok: true } as const);
      const gateOk = subjectCheck ? isPlanOrImplTask(btext) : (found.size >= 2 || oldPlanish);
      if (!verdict.ok) {
        // 不登记这件事本身也要如实说出来（否则"没登记"与"登记失败"在用户眼里一模一样）；
        // 但真无里程碑可登时不必刷——found 为空则本就没有"待实施"可言。
        if (found.size > 0) checks.push(verdict.reason);
      } else if (found.size > 0 && gateOk) {
        // zx_20260910_2 M2: 板主优先取「被显式关联的方案任务」——此前恒以 self 登记，仅凭标题含
        // 「方案/规划/排期」就让实施锚父凭空长出第二块与真实方案板并行的空板（现象3：两块各 9 行全 pending）。
        // zx_20261130_5 S2：实施子任务无显式/祖先板时**不得自建**（旧式 `?? taskId` 让 M1 长出 12 行假板）。
        const explicitOwner = milestoneBoardOwner(bctx);
        const ancestorSr = explicitOwner ? null : resolveAncestorSchemeRef(db, taskId);
        const ownerTaskId = milestoneBoardOwnerForTask({
          explicitPlanTaskId: explicitOwner,
          ancestorPlanTaskId: ancestorSr?.plan_task_id ?? null,
          taskId,
          hasParent: !!brow?.parent_task_id,
        });
        if (!ownerTaskId) {
          checks.push('[INFO] 实施子任务未关联方案（无 scheme_ref、祖先链无板）——不自建方案板；如需登记请先关联方案');
        } else {
        // 板主跨任务时取其自身 project_id（防跨项目关联时给里程碑挂错项目）
        const bp = ownerTaskId === taskId ? undefined : db.prepare('SELECT project_id FROM wa_tasks WHERE id = ?').get(ownerTaskId) as { project_id?: string } | undefined;
        const ownerProjectId = bp?.project_id || projectId;
        // zx_20261216_1 B1（M-23/M-27）：**实施任务不新登里程碑**——板主跨任务（显式 scheme_ref/祖先方案）时
        //   只认方案板上既有号：实施报告正文里的「M7 回退面测试」「S6」等引用号不再被 collectMilestones 扫成
        //   本方案的 pending 里程碑（旧真标本：S4 报告→M7、S5 报告→S6 各长出一行假 pending）。规划任务自身
        //   （ownerTaskId===taskId）登记新号不受影响。
        const boardKnown = ownerTaskId !== taskId
          ? new Set(
              (db.prepare('SELECT milestone FROM wa_plan_milestones WHERE plan_task_id = ?').all(ownerTaskId) as Array<{ milestone: string }>)
                .map((r) => String(r.milestone)),
            )
          : new Set<string>();
        const implFiltered = filterImplMilestones(found, boardKnown, ownerTaskId === taskId);
        const mss = implFiltered.kept;
        if (implFiltered.dropped.length > 0) {
          checks.push(`[INFO] 实施报告提及 ${implFiltered.dropped.join('、')} 不在方案板上（非本板里程碑）——不新登`);
        }
        // (b) 板内查重：`(plan_task_id, milestone)` 已存在 ⇒ 跳过该枚（跨板同名不在此列）
        const alreadyOn = new Map<string, string>();
        if (subjectCheck) {
          const q = db.prepare('SELECT implemented_by_task_id FROM wa_plan_milestones WHERE plan_task_id = ? AND milestone = ?');
          for (const ms of mss) {
            const r = q.get(ownerTaskId, ms) as { implemented_by_task_id?: string | null } | undefined;
            if (r) alreadyOn.set(ms, typeof r.implemented_by_task_id === 'string' && r.implemented_by_task_id ? r.implemented_by_task_id : ownerTaskId);
          }
        }
        const ins = db.prepare("INSERT OR IGNORE INTO wa_plan_milestones (id, project_id, plan_task_id, milestone, status, updated_at) VALUES (?, ?, ?, ?, 'pending', datetime('now'))");
        const created: string[] = [];
        for (const ms of mss) {
          if (alreadyOn.has(ms)) continue;
          ins.run(crypto.randomUUID(), ownerProjectId, ownerTaskId, ms);
          created.push(ms);
        }
        bctx.plan_milestones_registered = true;
        // zx_20260923 M4-c（G7）: 旗**只**承诺"板上确有行"（这句为真，故保留 `true` 不改语义）；
        //   但"登记到板"与"已有子任务承接"是两件事，此前二者的差额**全库无人记录**。
        //   真库标本 a290ae2b：板上 M0–M5 齐全、同名子任务 **0 个**，一路报"已登记…（待实施）"，
        //   崩掉时用户看到的仍是一副"里程碑都安排好了"的样子。故与 :128 缺口核查**同源**
        //   （共用 `milestoneRefsIn`）算出差额，**如实写实际值**并报出来。
        //   ⚠ 刻意**不**把"无同名子任务"当成"不该置 true"：真库回放该改法会让 62 条已完成任务的
        //   事实被写反（行确实在板上），是"用一种名实不符换另一种"；且规划任务登记板、
        //   实施由后续轮次承接本来就是合法形态——只报不改判据。
        const uncovered = unclaimedMilestones(mss, myChildren.map((c) => c.title));
        bctx.milestones_without_child_tasks = uncovered;
        db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(bctx), taskId);
        if (created.length > 0) checks.push(`[INFO] 已登记方案里程碑 ${created.join('/')}（挂${ownerTaskId === taskId ? '本任务' : '关联方案'}板，待实施，见方案里程碑卡）`);
        for (const [ms, who] of alreadyOn) checks.push(`[INFO] 里程碑 ${ms} 已存在（任务 ${who.slice(0, 8)}），未重复登记`);
        if (uncovered.length > 0 && !isMilestoneImplCtx) {
          checks.push(`[WARN] 下列里程碑**已在板上但尚无同名子任务**：${uncovered.join('/')}（"登记" ≠ "已执行"；若本任务须逐里程碑建子任务，请用 create_task 补齐，否则请忽略本条）`);
        }
        }
      }
      // zx_20261127_4 B6「名」：规划类任务交回的方案一个 M 号都没有 ⇒ 看板会**静默留空**。
      //   抽到 0 不等于"登记成功"，也不等于"没有可跟踪的东西"——如实说一句，不登记、不阻断。
      //   放在 if/else 链**之外**：`found.size === 0` 时两个分支都不进，提示才发得出来。
      const emptyNotice = milestoneEmptyNotice({ found: found.size, gateOk, hasDocDeliverable: bdocs.some((d) => !!d.file_path), docsText });
      if (emptyNotice && !isMilestoneImplCtx) checks.push(emptyNotice);
    }
  } catch { /* 里程碑登记 best-effort */ }

  // 更新质量信息 + 自检结果到 context_json
  const ctxJson = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string })?.context_json || '{}');
  ctxJson.completion_summary = args.summary;
  // B1/B2 (2026-09-04): finalize 质量门——低质(<60) 或编排父的子未全完成时拒直接 finalized（预算强制收尾可绕过）
  // zx_20260922_1 M6（F8）: 与**禁用侧同源**——经 `budgetCapReached` 读同一个 `budget_warn_band`
  //   （由 `agent-executor.ts` 预算追踪段按 `max(tokenBand, costBand)` 一处算出并写回），
  //   不再单独读 Token 尺的 `budget_usage_ratio`。
  //   病根：费用尺爆表把 bash/read_file/edit_file 全禁光时，此处只读 Token 尺（14%）判"没到顶"
  //   ⇒ 干不了活 + 不许收口 同时成立（真库标本 `a290ae2b`）。band 4 = 95% 档 = 系统首次宣告"预算超限"。
  const forcedByBudget = budgetCapReached(ctxJson);
  // zx_20260904_3 D1 (2026-09-04): finalize 产出物门禁——任务要求产出指定文件但磁盘缺失 → 拒 finalize
  //（实践检验：完成以交付文件真实存在为据，非 LLM 自报；预算强制收尾时记录待人工复核并放行）
  const missOutputs = expectedOutputMiss(db, taskId, workingDir);
  if (missOutputs.length > 0) {
    if (!forcedByBudget) {
      return JSON.stringify({ error: `finalize 产出物门禁未通过：任务要求产出文件但未检测到实际文件（${missOutputs.join('、')}）。请先使用 write_file 实际写入后再 finalize；若确需收口请在任务管理执行"标记完成"。`, missingOutputs: missOutputs });
    }
    checks.push(`[WARN] 产出物门禁：任务要求 ${missOutputs.join('、')} 但未检测到实际文件（预算强制收尾放行，标记需人工复核）`);
    ctxJson.deliverable_unfulfilled = { paths: missOutputs, forced: true };
  }
  // zx_20261216_2 B1（M-11）：预算强制收尾**不再整段跳过**内容充分性校验与子任务门——
  //   旧实现 `if (!forcedByBudget) {...} else { 仅一条 WARN }` 把 80 分任务照记 completed，
  //   出现"完成了、内容却从未校验"的假通过（真库 7d0e126a：cost 107% / 65% → completed）。
  //   现：门照常跑；强制收尾且门未过 → 记 gateFailures，后续 `forcedFinalizeGateCap` 封顶 45 → 暂停待人工；
  //   非强制路径门未过照旧拒收 finalize（逐字不变）。
  const gateFailures: string[] = [];
  {
    // zx_20260904_3 批4 (2026-09-04): finalize 内容充分性门禁——目标集(声明产出∪注册文档交付物)校验不充分 → 拒 finalize
    //（finalize 成功路径直通 completed，故须在工具内拦截；status unknown 不拦仅记录）
    // zx_20261130_2 M1（同名缺陷·一处修）：此前**漏传 `ctx.dataDir`**——`docValidationTargets` 的噪声过滤
    //   `isNonDeliverableNoisePath(fp, dataDir)` 在 dataDir 缺省时**整段失效**（`!!dataDir && …` 恒假），
    //   于是被工具顺手登记成成果的引擎数据件（`data/rr-timings.json`、`data/task_outputs/<task>/read_file_*.json`
    //   这类跑测试/读文件留下的缓存）**混进内容充分性门禁**，按 `.json` ⇒ configuration 判型要求「配置信息」，
    //   天然判不足 ⇒ 真成果齐全的任务被拒 finalize（活标本：本任务被 `rr-timings.json` +
    //   `read_file_*.json` 两件缓存挡下，收口文案称"产出文件内容校验不充分"）。
    //   同源调用 `exec-close.ts:104` 一直是 `docValidationTargets(db, taskId, workingDir, ctx.dataDir)`——
    //   两个出口同一把尺，此处补齐参数，不改任何判据、不放宽任何阈值。
    const finalizeTargets = docValidationTargets(db, taskId, workingDir, ctx.dataDir);
    if (finalizeTargets.length > 0) {
      try {
        const { validateOutputs, VALIDATION_CRITERIA_VERSION, LLM_VALIDATION_BUDGET_MS, summarizeUnverified } = await import('../output-validator.js');
        const ansClient = await ctx.getAnsClient();
        // zx_20261028_2 M3：逐文件串行（单文件 30s abort ⇒ N 个文件最坏 N×30s，收口假死的病根）
        //   改为有界并发一批问完。结论仍按输入序返回，账目顺序与拒收文案一字未改。
        // zx_20260922_1 M7（F9）：`validateOutput` 的第三参（任务题面）早已删除——量文件，就问文件。
        // zx_20261109_1 B3：本 run 共用一份**总预算**（12s）与熔断器——首条超时后其余文件即刻按
        //   `unknown` 快速返回，不再各等一次 12s（N 个文件最坏从 N×12s 收到 12s）。
        const targets = finalizeTargets.map((abs) => ({ file: abs, archetype: archetypeForFile(abs) }));
        const results = await validateOutputs(ansClient as never, targets, { breaker: deps.sufficiencyBreaker, budgetMs: LLM_VALIDATION_BUDGET_MS });
        const ov: Array<Record<string, unknown>> = [];
        const insufficient: string[] = [];
        const insuffReasons: Array<{ file: string; reasons: string[] }> = [];
        for (const r of results) {
          const abs = r.file;
          // 省耗账实(1a): 内容校验为旁路子 LLM——usage 记入执行期账本，收口并账（逐条累加）
          if ((r as { usagePair?: { input: number; output: number } }).usagePair) addSideUsage(ctx, (r as { usagePair: { input: number; output: number } }).usagePair, (r as { costCny?: number }).costCny); else addSideUsage(ctx, usagePairOf({ usage: r.usage as { promptTokens?: number; completionTokens?: number } | undefined }));
          // zx_20260911_1 M2: issues(快检诊断) 与 missingAspects/suggestion(LLM诊断) 两条来源并存，如实各归其位
          const issues = r.quickCheck?.issues ?? [];
          const missingAspects = r.llmCheck?.missingAspects ?? [];
          const suggestion = r.llmCheck?.suggestion ?? '';
          const sig = fileSig(abs);
          // zx_20260906 批2: 记录 archetype/size/mtimeMs 供 run 收口处复用（同文件内容未变不再二次校验）
          // zx_20260923 M3（G8）：落**判据版本**——否则本 run 收口复用这条结论时无从判断
          //   "它是不是按当前判据问出来的"（写点与读点必须同源，故取同一个 `VALIDATION_CRITERIA_VERSION`）
          ov.push({ file: abs, archetype: r.archetype, status: r.status, sufficient: r.sufficient, confidence: r.confidence, issues, missingAspects, suggestion, reason: r.reason, size: sig?.size ?? null, mtimeMs: sig?.mtimeMs ?? null, criteriaVersion: VALIDATION_CRITERIA_VERSION });
          if (r.status === 'insufficient') {
            insufficient.push(abs);
            insuffReasons.push({ file: abs, reasons: issues.length > 0 ? issues : (missingAspects.length > 0 ? missingAspects : [suggestion].filter(Boolean)) });
          }
        }
        ctxJson.output_validations = ov;
        // zx_20260906_1 1b: 内容门结论先落库——供后置验收消费；拒收路径(insufficient)下次 finalize 也能复用，不重付校验 LLM
        db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctxJson), taskId);
        if (insufficient.length > 0) {
          if (!forcedByBudget) {
            return JSON.stringify({ error: `finalize 内容充分性门禁未通过：产出文件 ${insufficient.join('、')} 已生成但内容校验不充分。${formatInsufficiencyReasons(insuffReasons)}请按上述原因补全后再 finalize；若确需收口请在任务管理执行"标记完成"。`, insufficientOutputs: insufficient, insufficientReasons: insuffReasons });
          }
          // 强制收尾：不拒收（不制造"预算紧 ⇒ 不许完成"死锁），但记入门失败 → 封顶 45 / paused_partial，
          //   不冒充 completed（M-11）。
          gateFailures.push(`内容充分性未通过：${insufficient.join('、')}`);
          checks.push(`[WARN] 预算强制收尾：产出文件 ${insufficient.join('、')} 内容校验不充分（${formatInsufficiencyReasons(insuffReasons)}）——不记完成，封顶 45 并暂停待人工复核`);
        }
        // zx_20261109_1 B3：`unknown` 的可见文案与 run_close 收口段**同源**（`summarizeUnverified`）——
        //   此前两处各写一句，措辞与成因分类已经各说各话。成因按 reasonCode 分四类，熔断如实点名。
        const unverifiedInfo = summarizeUnverified(results, deps.sufficiencyBreaker);
        if (unverifiedInfo) checks.push(unverifiedInfo);
      } catch { /* 校验失败不阻断 finalize（回退到存在性门禁） */ }
    }
    // zx_20260928 M2: 此处原有「自评分 <60 → **拒绝** finalize」的一道闸，**已删**。
    //   病根是"同一件事两把尺"：拒绝闸（本处）与暂停闸（本函数末尾）问的是同一个问句"分够不够 60"，
    //   却一处**拒**（把决定权交回给 agent，agent 可以反复重试、也可以改口 self-report 蒙过去）、
    //   一处**停**（把决定权交给人工）。删掉后本路只留暂停闸——与 run_close 同尺（低分即置 paused 待人工），
    //   且**更严**（停 vs 拒）。保护未减：删除前已核实全仓无任何断言钉该错误文案。
    try {
      const failedPend = failedChildren(db, taskId);
      if (failedPend.length > 0) {
        if (!forcedByBudget) {
          return JSON.stringify({ error: `finalize 被拦：有 ${failedPend.length} 个子任务失败未处置（${childNames(failedPend)}）。须先重试至完成；确属失败的用 update_task_status 置为 archived（带 reason）＝放弃，父任务即可继续收口；确需人工收口请在任务管理"标记完成"。` });
        }
        gateFailures.push(`子任务失败未处置：${childNames(failedPend)}`);
        checks.push(`[WARN] 预算强制收尾：仍有 ${failedPend.length} 个子任务失败未处置（${childNames(failedPend)}）——不记完成，封顶 45 并暂停待人工`);
      }
      const pend = db.prepare("SELECT id, title FROM wa_tasks WHERE parent_task_id = ? AND status NOT IN ('completed','failed','archived')").all(taskId) as Array<{ id: string; title: string }>;
      if (pend.length > 0) {
        const names = pend.map((p) => p.title.slice(0, 16)).join('、');
        if (!forcedByBudget) {
          return JSON.stringify({ error: `finalize 被拦：仍有 ${pend.length} 个子任务未完成（${names}）。编排父任务须等子全部完成后才可 finalize；确需收口请在任务管理"标记完成"。` });
        }
        gateFailures.push(`子任务未完成：${names}`);
        checks.push(`[WARN] 预算强制收尾：仍有 ${pend.length} 个子任务未完成（${names}）——不记完成，封顶 45 并暂停待人工`);
      }
    } catch { /* 子检查 best-effort */ }
  }
  if (forcedByBudget && gateFailures.length === 0) {
    // zx_20261216_2 B1（M-11）：取反旧 zx_20260923 M7-b 的"没做就报没做"——现在真做了，如实说明。
    checks.push('[INFO] 预算强制收尾放行：内容充分性校验与子任务门已照常执行（未跳过）');
  }
  // 检查5' 验收标准核对（慎终如始——LLM 逐条判断，未达标拦截）。zx_20260906_1 1b: 由"内容门之前"后置到内容充分性门/质量门/子任务门之后——
  // 验收消费刚写入并落库的 output_validations（内容充分才做验收；内容/质量/子任务任一不过则不再白耗一次验收 LLM）
  const acceptanceCriteria = readTaskAcceptanceCriteria(db, taskId);
  // zx_20261214_1 B4（M17）：里程碑实施任务若改了渲染层/形态词表，**必须先跑受影响的既有 rr**
  //   （或一次全量 rr）——S2/S3/S4 只跑新脚本、旧棘轮/形态断言积到 S5 全量才爆的回归不再重演。
  //   只在里程碑任务（带 scheme_ref/milestone）上生效；非里程碑/未知改动不拦（宁可漏拦，不造假红）。
  try {
    const scheme = ctxJson.scheme_ref as { plan_task_id?: unknown } | undefined;
    const isMilestoneTask = typeof scheme?.plan_task_id === 'string' || typeof ctxJson.milestone === 'string';
    if (isMilestoneTask) {
      const files = (db.prepare('SELECT path FROM wa_task_files WHERE task_id = ?').all(taskId) as Array<{ path?: string | null }>)
        .map((r) => String(r.path ?? ''));
      const required = requiredRegressionSuites(files);
      if (required.length > 0) {
        const commands = listRuntimeEvidence(db, taskId, 0).map((r) => String(r.command ?? ''));
        const missing = missingRegressionSuites(required.map((r) => r.suite), commands);
        if (missing.length > 0) {
          const detail = required.filter((r) => missing.includes(r.suite)).map((r) => `${r.suite}（${r.reason}）`).join('、');
          return JSON.stringify({
            error: `里程碑回归门禁：本改动涉及 ${detail}，须先跑这些既有 rr（或一次全量 rr）再 finalize。`,
            milestone_regression_missing: missing,
          });
        }
      }
    }
  } catch { /* 门禁判据读失败不阻断收口（与既有 fail-open 纪律一致） */ }
  // zx_20261212_2 B3（F16）：本轮是否**没判成**。旧实现只在「账上无已核验结论」时才要求确认，
  //   于是「账上旧结论=未通过 + 本轮 criteria_echo_missing」被当成可复用旧账 ⇒ 改好证据再 finalize
  //   仍按旧失败压 45 分。本轮把这一态显式拦下。
  let currentAccUnjudged = false;
  // zx_20261221_2 B5（M-22）：用户已确认接受「已判未达」（acceptance_failed_user_accepted）——
  //   外层声明，供验收块之后的 completionCapFloors 引用（跳过「验收未通过」封顶）。
  let acceptedFailedDivergence = false;
  // zx_20261218_2 B2（M-18）：本轮设下的**用户豁免** override 须保留入库（真 finalize 才清旧覆盖）。
  let keptUserOverride = false;
  // zx_20261218_13 B2（M-23）：用户此前已在 ask_user 明确裁定「确认未判完成」——
  //   续跑 finalize 不得重判后翻成 acceptance_failed 压分（S6 实证 45 分暂停）；
  //   直接沿账上未判载荷按 acceptance_unjudged 收口（等价 confirm_unjudged=true + confirm_reason）。
  const priorUnjudgedAccept = confirmedUnjudgedDecisionOf(ctxJson);
  const effectiveConfirmUnjudged = args.confirm_unjudged === true || !!priorUnjudgedAccept;
  const effectiveConfirmReason = String(args.confirm_reason ?? '').trim()
    || (priorUnjudgedAccept ? priorUnjudgedAccept.reason : '');
  if (acceptanceCriteria.trim()) {
    const accResult = priorUnjudgedAccept
      ? (() => {
          const cur = readAcceptanceCheck(db, taskId) as { reason?: unknown; verified?: unknown } | undefined;
          const reason = cur && cur.verified !== true && typeof cur.reason === 'string' ? cur.reason : 'criteria_echo_missing';
          const payload = cur ?? {
            checked_at: '', verified: false, reason: 'criteria_echo_missing',
            criteria_total: 0, passed_total: 0, passed: [], failed: [],
          };
          return { outcome: { ran: false, reason }, block: null, payload };
        })() as unknown as Awaited<ReturnType<typeof checkAcceptanceCriteria>>
      : await checkAcceptanceCriteria(ctx, db, taskId, acceptanceCriteria);
    const { outcome: accOutcome, block: acceptanceBlock, payload: accPayload } = accResult;
    currentAccUnjudged = !accOutcome.ran;
    // zx_20261202_5 S3（A5）：验收因子级故障**没跑成**（不是“没通过”）⇒ 不记完成。
    //   旧行为只 `[WARN]` 就放行 ⇒ completed/q60/goal=false，界面仍可写成“已完成”。
    //   现暂停（ai_provider_failed）；ANS 恢复后点「恢复」，重跑收口时再判验收。
    if (acceptanceUnavailable(accOutcome)) {
      // zx_20261216_1 B2（M-09）：暂停文案按真实原因分型——timeout（验收 LLM 调用超时）不是 ANS 离线，
      //   旧文案一律写「AI 服务不可达/无可用模型…请确认 ANS 在线」把用户指向错方向（真库标本 S1：
      //   acceptance_check.error.kind=timeout 而 ANS 在线、同窗其它 aux-llm 正常）。
      const accErrKind = String((accPayload as { error?: { kind?: unknown } })?.error?.kind ?? '');
      const isAccTimeout = accErrKind === 'timeout';
      const accNote = isAccTimeout
        ? `验收核对超时（验收 LLM 调用超时，已按超时重试；当前上限 ${ACCEPTANCE_TIMEOUT_DEFAULT_MS / 1000}s 为缺省）——未记完成。`
          + '可在设置页「执行时限」区调大验收核对超时，或稍后点「恢复」重跑收口/验收（非 ANS 离线）。'
        : '验收核对异常（AI 服务不可达/无可用模型）——未记完成。请检查 ANS，恢复后重跑收口/验收。';
      pauseTask(db, { taskId, reason: PAUSE_REASON_AI_PROVIDER_FAILED, note: accNote });
      return JSON.stringify({
        error: isAccTimeout
          ? `验收核对超时（LLM 调用超时，已重试）——任务已暂停，未记完成。请调大验收核对超时或稍后点「恢复」重跑收口/验收（非 ANS 离线）。`
          : '验收核对异常（AI 服务不可达/无可用模型）——任务已暂停，未记完成。请确认 ANS 在线后点「恢复」，重跑收口时重新核对验收。',
        acceptance_unavailable: true,
        ...(isAccTimeout ? { acceptance_error_kind: accErrKind } : {}),
      });
    }
    // zx_20261217_1 B5（修 M-33）：用户已明确裁定接受「已判未达」偏差时，`confirm_unjudged=true + confirm_reason`
    //   同样放行（与 unjudged 同一把尺，仍不许 agent 无理由自放）；留覆盖完成账。
    if (acceptanceBlock && effectiveConfirmUnjudged && accOutcome.ran && acceptanceVerdictOf(accPayload) === 'failed') {
      const reasonText = effectiveConfirmReason;
      if (!reasonText) {
        return JSON.stringify({ error: 'confirm_unjudged=true 接受已判未达的偏差时必须提供 confirm_reason（用户裁定理由）。', acceptance_unjudged: true });
      }
      acceptedFailedDivergence = true;
      keptUserOverride = true;
      ctxJson.completion_override = { kind: 'acceptance_failed_user_accepted', reason: reasonText, at: new Date().toISOString(), by: 'user' };
      checks.push(`[覆盖完成] 验收未达成，但用户已确认接受口径偏差：${reasonText}`);
    }
    if (acceptanceBlock && !acceptedFailedDivergence) return acceptanceBlock;
    // zx_20261212_2 B3（F16）：本轮没判成、账上旧结论是**未通过**时，不得静默复用旧账收口。
    //   老路径只在「账上无已核验结论」时才要求确认（needsUnjudgedConfirmation），旧失败账恰恰是
    //   `verified:true` ⇒ 被当成“已有结论”复用。这里先拦，让用户重新判卷或显式确认接受未判完成。
    if (!accOutcome.ran && acceptanceVerdictOf(accPayload) === 'failed' && !effectiveConfirmUnjudged) {
      const reasonLabel = unverifiedReasonText({ reason: accOutcome.reason, criteria_path_missing: accPayload.criteria_path_missing }) || UNVERIFIED_REASON_LABEL[accOutcome.reason] || '原因未记录';
      return JSON.stringify({
        error: `验收未判成（${reasonLabel}）：本轮没取得核对结论，账上旧结论是「未通过」——不能复用旧账收口。请先在任务详情点「重新判卷」，或逐条豁免未达项；确认接受未判完成请带 confirm_unjudged=true 与 confirm_reason 重试。`,
        acceptance_unjudged_stale: true,
        reason: accOutcome.reason,
      });
    }
    // zx_20261208_6 S1-2（完成门禁）：任务有判据但本轮**未取得核对结论**（unjudged）且账上没有
    //   已核验结论时，不得静默 finalize 为 completed（上一轮 S1 即 completed + verified=false）。
    //   先让 agent ask_user；用户明确接受"未判完成"后，再带 confirm_unjudged=true + confirm_reason 重试。
    if (!accOutcome.ran && needsUnjudgedConfirmation({ ran: accOutcome.ran, verified: isAcceptanceVerified(accPayload), confirmUnjudged: effectiveConfirmUnjudged })) {
      const reasonLabel = unverifiedReasonText({ reason: accOutcome.reason, criteria_path_missing: accPayload.criteria_path_missing }) || UNVERIFIED_REASON_LABEL[accOutcome.reason] || '原因未记录';
      return JSON.stringify({
        error: `验收未判成（${reasonLabel}）：任务有验收判据，但本轮未取得核对结论。请先 ask_user 让用户选择「重新判卷」或「确认未判完成」；用户确认接受未判完成后再带 confirm_unjudged=true 与 confirm_reason 重试 finalize_task。`,
        acceptance_unjudged: true,
        reason: accOutcome.reason,
        options: ['重新判卷（GUI「重新判卷」或恢复后重判）', '确认未判完成（confirm_unjudged=true + confirm_reason）'],
      });
    }
    if (!accOutcome.ran && !isAcceptanceVerified(accPayload)) {
      const reasonText = effectiveConfirmReason;
      if (!reasonText) {
        return JSON.stringify({ error: 'confirm_unjudged=true 时必须提供 confirm_reason（用户接受未判完成的理由）。', acceptance_unjudged: true });
      }
      keptUserOverride = true;
      ctxJson.completion_override = { kind: 'acceptance_unjudged', reason: reasonText, at: new Date().toISOString(), by: 'user' };
      checks.push(`[覆盖完成] 验收未判成，用户已确认接受未判完成：${reasonText}`);
    }
    // zx_20260910_3 M1: 只有"真核验通过"才记 [PASS]；没核验的如实记 [WARN]（此前一律 [PASS]＝冒名）
    if (accOutcome.ran && accOutcome.passed) {
      checks.push('[PASS] 验收标准已核对达成');
    } else if (!accOutcome.ran) {
      // zx_20261015_2 D6（罗尔斯·同一把尺）：checks 面（本轮）与账账面（保留的旧结论）须**互相交代**。
      //   本轮没判成而账上仍留着上一轮 `verified:true` 的结论时（`maySupersedeLedger`：非结论不得抹掉
      //   结论），此前两句话并列而不相认——人读详情页看到自相矛盾（真库标本 `7c39678e`：
      //   `[WARN] 验收未核验（模型未输出可解析的核对结论）` 与账上 5/10 已核验同处一页）。
      //   `accPayload` 即 `checkAcceptanceCriteria` 回传的**账上生效那一笔**（同一次读，不另查库）。
      // zx_20261109_1 G11：`criteria_path_missing` 要把缺哪几条路径写出来（判据缺陷 vs 交付缺陷要分得开）。
      const reasonLabel = unverifiedReasonText({ reason: accOutcome.reason, criteria_path_missing: accPayload.criteria_path_missing }) || UNVERIFIED_REASON_LABEL[accOutcome.reason] || '原因未记录';
      if (isAcceptanceVerified(accPayload)) {
        const passedTotal = Number(accPayload.passed_total) || 0;
        const criteriaTotal = Number(accPayload.criteria_total) || 0;
        checks.push(`[WARN] 本轮未取得核对结论（${reasonLabel}）；账上保留此前一次已核验结论（${passedTotal}/${criteriaTotal} 已达成，${acceptanceVerdictOf(accPayload)}）——两者并非同一轮，已如实并列，不阻断收口`);
      } else {
        checks.push(`[WARN] 验收未核验（${reasonLabel}）——已如实记账，不阻断收口`);
      }
    } else {
      checks.push('[WARN] 验收未核验（未通过）——已如实记账，不阻断收口');
    }
    // zx_20260907 M1(A2): 验收通过 + doc 产出 → 沉淀「可复用成功配方」(exemplar·reusable) 供相似任务最少token复用(毛选:实践→经验→再实践)
    // zx_20260910_3 M1(名实相符): 加闸——配方正文自称"已完成并通过验收"，故只有**真核验通过**才可沉淀；
    //   没核验/没通过却落"已验证配方"，是把冒名从 checks 转嫁到记忆（头重脚轻的又一形态）。
    if (accOutcome.ran && accOutcome.passed) try {
      const cfgA2 = db.prepare("SELECT value FROM wa_settings WHERE key = 'memory.outcome_exemplar'").get() as { value: string } | undefined;
      if (boolSetting(cfgA2?.value) && ctx.memory) {
        // zx_20260907 M3: A2 死路修正——promote 到 completed 在 finalize 成功后(3427)才发生，此刻同 run 的 doc 仍是 draft，
        // 故纳入 draft(该任务收尾即 promote)；否则刚写 doc 的任务永远落不成 exemplar(复核实证)
        const docs = db.prepare("SELECT file_path FROM wa_deliverables WHERE task_id = ? AND type = 'doc' AND status IN ('draft','registered','completed')").all(taskId) as Array<{ file_path: string | null }>;
        if (docs.length > 0) {
          const tA2 = db.prepare('SELECT title FROM wa_tasks WHERE id = ?').get(taskId) as { title: string } | undefined;
          const titleA2 = tA2?.title || '任务';
          const paths = docs.map(d => (d.file_path || '').split(/[\\/]/).pop() || '').slice(0, 3).join('、');
          // A1a (2026-09-08): 空泛元句 → 成果级「已验证配方」——注入真实 doc 正文摘录 + 验收逐条 + 内容校验结论。
          // (毛选:从实践中来/王阳明:知行合一收口——上轮 A2 0行且无真实产物证据=知而未行;维特根斯坦:给相似任务可判定的成功样板，省试错 token)
          let acc = { criteria_total: 0, passed_total: 0, checked_at: '', passed: [] as string[] };
          let ovSufficient = false;
          try {
            const tctxRec = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string } | undefined)?.context_json || '{}') as { acceptance_check?: typeof acc; output_validations?: Array<{ sufficient?: boolean }> };
            if (tctxRec.acceptance_check?.checked_at) acc = { criteria_total: Number(tctxRec.acceptance_check.criteria_total) || 0, passed_total: Number(tctxRec.acceptance_check.passed_total) || 0, checked_at: tctxRec.acceptance_check.checked_at, passed: Array.isArray(tctxRec.acceptance_check.passed) ? tctxRec.acceptance_check.passed : [] };
            const ovRec = Array.isArray(tctxRec.output_validations) ? tctxRec.output_validations : [];
            ovSufficient = ovRec.length > 0 && ovRec.every((v) => v.sufficient !== false);
          } catch { /* 收口数据读取失败则降级为标题+路径 */ }
          let gist = '';
          try {
            const vr = db.prepare(`SELECT content_snapshot FROM wa_deliverable_versions WHERE deliverable_id IN (SELECT id FROM wa_deliverables WHERE task_id = ? AND type = 'doc') ORDER BY created_at DESC, version DESC LIMIT 1`).get(taskId) as { content_snapshot?: string } | undefined;
            if (vr?.content_snapshot) gist = String(vr.content_snapshot).replace(/\s+/g, ' ').trim().slice(0, 160);
          } catch { /* 快照读取失败 */ }
          if (!gist) {
            for (const d of docs.slice(0, 2)) {
              // zx_20260916_2 M2: 去 `existsSync` 直读——读不到(含不存在)一律走同一 `catch`，与旧行为同尺
              try { if (d.file_path) { gist = (await fsp.readFile(d.file_path, 'utf-8')).replace(/\s+/g, ' ').trim().slice(0, 160); if (gist) break; } } catch { /* 读盘失败跳过 */ }
            }
          }
          const accN = Number(acc.criteria_total) || 0;
          const passedN = Number(acc.passed_total) || 0;
          const passedLine = accN > 0 ? `（验收 ${passedN}/${accN} 通过${acc.passed.length > 0 ? ` · ${acc.passed.slice(0, 2).map(s => s.slice(0, 30)).join('；')}` : ''}）` : '';
          // A1 (2026-09-08_1 少则得·知止): 同任务已有一条 verified receipt(同 docPaths 重叠)则归并更新而非新增——
          // 此前每次 clean 重跑都新增近似配方(实库同任务 3 条)→ §3 重复注入同款, 多则惑(道德经:损之又损;维特根斯坦:同一事态一条可判定样板)。
          const cfgDedup = db.prepare("SELECT value FROM wa_settings WHERE key = 'memory.receipt_dedup'").get() as { value?: string } | undefined;
          const dedupOn = boolSetting(cfgDedup?.value);
          let existingId: string | null = null;
          if (dedupOn) {
            try {
              const curNames = paths.split('、').filter(Boolean);
              // zx_20260930 M8: 归并目标**不得是墓碑**——墓碑保留 `is_exemplar`，不加这一句则
              //   命中墓碑后第 599 行会把新正文**写回已删的那一行**（墓碑原地复活，
              //   且因 `memory_type` 仍是 'deleted'，任何读取点的过滤都不会察觉）。
              const sameRows = db.prepare(`SELECT id, context_json FROM wa_memories WHERE task_id = ? AND source = 'outcome_exemplar' AND is_exemplar = 1 AND exemplar_type = 'good' AND ${MEM_LIVE_SQL}`).all(taskId) as Array<{ id: string; context_json?: string }>;
              for (const r of sameRows) {
                try {
                  const cj = JSON.parse(r.context_json || '{}') as { receipt?: { docPaths?: string } };
                  const oldNames = String(cj.receipt?.docPaths || '').split('、').filter(Boolean);
                  if (curNames.some((c) => oldNames.some((o) => c.includes(o) || o.includes(c)))) { existingId = r.id; break; }
                } catch { /* 单条解析失败跳过 */ }
              }
            } catch { /* 去重判定失败回退新增 */ }
          }
          const content = `[已验证成果配方]「${titleA2}」已完成并通过验收${passedLine}，产出：${paths}。\n产出摘录：${gist || '（无正文摘录）'}\n内容校验：${ovSufficient ? '充分' : '—'}。复用时照此配方与产出结构执行，减少试错省token。`;
          if (existingId) {
            // 归并更新：content 以最新 doc 摘/最新验收刷新、importance 抬、receipt 溯源刷新（保留既有 applied/encoding/reusable 键）
            try {
              const mRow0 = db.prepare('SELECT context_json FROM wa_memories WHERE id = ?').get(existingId) as { context_json?: string } | undefined;
              const mCtx0 = JSON.parse(mRow0?.context_json || '{}') as Record<string, unknown>;
              mCtx0.receipt = { taskId, docPaths: paths, acceptance: accN > 0 ? { criteria_total: accN, passed_total: passedN, checked_at: acc.checked_at || null } : null, has_gist: !!gist, sufficiency: ovSufficient };
              db.prepare("UPDATE wa_memories SET content = ?, importance = MAX(importance, 0.85), context_json = ?, updated_at = datetime('now') WHERE id = ?").run(content, JSON.stringify(mCtx0), existingId);
            } catch { /* 归并 best-effort */ }
          } else {
            const memId = ctx.memory.storeText({
              project_id: projectId, task_id: taskId, content,
              type: 'semantic', source: 'outcome_exemplar', reasoning: 'zx_20260908_1 A1a 验收通过→已验证成果配方', valence: 'positive', reusableExperience: true,
            });
            db.prepare('UPDATE wa_memories SET importance = MAX(importance, 0.85) WHERE id = ?').run(memId);
            ctx.memory.markExemplar(memId, 'good', { archetype: 'outcome_success' });
            // 溯源 receipt 元数据并入 context_json（不覆盖 reusable_experience/importance 既有字段）
            try {
              const mRow = db.prepare('SELECT context_json FROM wa_memories WHERE id = ?').get(memId) as { context_json?: string } | undefined;
              const mCtx = JSON.parse(mRow?.context_json || '{}') as Record<string, unknown>;
              mCtx.receipt = { taskId, docPaths: paths, acceptance: accN > 0 ? { criteria_total: accN, passed_total: passedN, checked_at: acc.checked_at || null } : null, has_gist: !!gist, sufficiency: ovSufficient };
              db.prepare('UPDATE wa_memories SET context_json = ? WHERE id = ?').run(JSON.stringify(mCtx), memId);
            } catch { /* 元数据 best-effort */ }
          }
        }
      }
    } catch { /* 沉淀 best-effort */ }
  } else {
    // zx_20260915 P0-2(a)（空性·如实）: 没标准也**必须落一笔账**——此前这里什么都不做，
    //   于是"从未验收"与"验收通过"在库里、在界面上长得一模一样。`verified:false` 保证
    //   下游（`isAcceptanceVerified` 唯一判据）绝不据此打 ✓。
    // zx_20260916 M1: 记的是哪一种"无人许诺"必须**如实分说**——
    //   `engine_proposed` 是"引擎代拟了 N 条并逐条自核"，报成 `no_criteria` 就等于把已有的核对工作
    //   一笔勾销、又退回 zx_20260915 之前那种"什么都看不出来"的形态（本仓 G2 病根：一处真源、多处读点）。
    const { payload: accPayload } = await checkAcceptanceCriteria(ctx, db, taskId, acceptanceCriteria);
    if (criteriaSourceOf(accPayload) === 'engine_proposed') {
      const total = accPayload.proposed?.length ?? 0;
      const hit = (accPayload.proposed_checked ?? []).filter((c) => c.passed).length;
      checks.push(`[INFO] ${UNVERIFIED_REASON_LABEL.no_user_criteria}——引擎代拟 ${total} 条、逐条自核达成 ${hit} 条，**未验收**，不阻断收口`);
      // zx_20261022_1 批四（念了必须有人应）：只报总数，未达成的那几条就没人知道**差在哪**。
      //   真库标本：收口印「代拟 3 条、达成 0 条」，而三条判据与各自原因一条也没写出。
      //   逐条列出（上限 3 条，其余以计数收口）；不阻断、不改终态，只让账可读。
      const missWarning = proposedMissWarning(accPayload.proposed_checked, total);
      if (missWarning) checks.push(missWarning);
    } else {
      checks.push(`[INFO] ${UNVERIFIED_REASON_LABEL.no_criteria}（未验收）——已如实记账，不阻断收口`);
    }
  }
  // zx_20261018_3 D10（实机 E2E 组6 照出）: 完成分**必须消费本轮验收结论**。此前这一段排在验收核对
  //   **之前**，`completionCapFloors` 读到的是账上**上一轮**的验收账 ⇒ 首次验收失败后，agent 改好产出、
  //   第二次验收已 3/3 通过，完成分仍被旧的 `failed` 压到 45，最终同屏出现「验收 3/3 通过」+
  //   「45 分、验收未通过压降、已暂停」两种互相否认的口径（标本 `660fd8e3` / `08497ee3`）。
  //   故整段后移到验收之后、收口写库之前；验收失败路径已在上方 `return`，不产生陈旧分。
  //   分**怎么来的**如实写进 `feedback`：本路按收口方自评记账，**不跑**引擎六维评估——自评分不得冒充引擎分。
  const declaredScore = args.quality === 'excellent' ? 95 : args.quality === 'good' ? 80 : args.quality === 'acceptable' ? 60 : args.quality === 'partial' ? 40 : 70;
  // zx_20261219_4 S1：主路径引擎复算（影子：独立落 engine_quality + quality_rubric，不改自评基线分；
  //   `engine.quality_rubric` 开启时以标准卡总分作基础分——与 run_close 路径同一开关语义）。
  const engineEval = recomputeEngineQuality(db, taskId, { workingDir, assess: assessCompletionQuality });
  if (engineEval) {
    ctxJson.engine_quality = engineEval.engine;
    if (engineEval.rubric) ctxJson.quality_rubric = engineEval.rubric;
  }
  const baseScore = engineEval?.replacedBaseScore ?? declaredScore;
  const caps = completionCapFloors(db, {
    taskId,
    workingDir,
    archetype: typeof ctxJson.archetype === 'string' ? ctxJson.archetype : undefined,
    acceptanceUnjudged: currentAccUnjudged,
    acceptanceFailedAccepted: acceptedFailedDivergence,
    // zx_20261116_2 M1：共享成果也算“有产出物”（否则 document 类共享贡献者会被 CAP1 误压）。
    hasDeliverables: (() => {
      const c = taskDeliverableCounts(db, taskId);
      return c.own + c.shared > 0 || taskOwnTreeDeliverableCount(db, taskId) > 0;
    })(),
  });
  const baseScoreWithCap = Math.min(baseScore, caps.cap);
  // zx_20261216_2 B1（M-11）：预算强制收尾且内容/子任务门未过 ⇒ 封顶 45 → 下方 `finScore<60` 走 paused_partial。
  const forcedGate = forcedFinalizeGateCap(forcedByBudget, gateFailures, baseScoreWithCap);
  const scoreWithCap = forcedGate.score;
  // zx_20261104_1 M1：凭据来源取**刚落账**的验收账（上方 `checkAcceptanceCriteria`），被迫收尾按步数/预算触顶事实。
  // zx_20261212_2 B3（F16）：本轮未判成且用户已确认接受时，不拿旧失败账冒充本轮结论。
  const finEvidence = currentAccUnjudged && effectiveConfirmUnjudged
    ? 'unjudged' as const
    : goalEvidenceOf(readAcceptanceCheck(db, taskId));
  // zx_20261217_5 B1（M-19）：预算触顶但验收全过（含豁免）⇒ 正常收口非 premature（唯一派生 `finalizePrematureOf`）。
  const finPremature = finalizePrematureOf(budgetCapReached(ctxJson), finEvidence);
  const finGoalAchieved = goalAchievedOf(
    !!(ctxJson.task_goal as { goal?: string } | undefined)?.goal,
    ctxJson.goal_deviation_restarts,
    scoreWithCap,
    finEvidence,
    finPremature,
  );
  ctxJson.completion_quality = buildCompletionAccount({
    score: scoreWithCap,
    goalAchieved: finGoalAchieved,
    via: 'finalize_task',
    feedback: `收口方自评 ${args.quality ?? '未附'}（本路按自评分记账；引擎六维复算另记 engine_quality，不参与本分）`
      + (baseScore !== declaredScore ? `；标准卡基础分 ${baseScore}（硬闸开启）` : '')
      + (scoreWithCap < baseScore ? `；基线分 ${baseScore} 经四道封顶记账为 ${scoreWithCap}${caps.registerNote}${caps.typeNote}` : '')
      + forcedGate.note,
    evidence: finEvidence,
    premature: finPremature,
    // zx_20261204_10 S4：收口原因四值之一（finalize / step_cap / budget_cap / run_close）。
    closeReason: 'finalize',
  });
  ctxJson.goal_achieved = finGoalAchieved;
  // zx_20261213_1 F10/F11：把「累计调用/重跑」并入 execution_metrics（stepsUsed 只记本 run）。
  try {
    const usage = countModelUsage(db, taskId);
    // 复用既有对象就地补两键——保持 `execution_metrics` 唯一写口形状（不新增 `= {` 写入点）。
    const em = ctxJson.execution_metrics && typeof ctxJson.execution_metrics === 'object'
      ? ctxJson.execution_metrics as Record<string, unknown>
      : {};
    ctxJson.execution_metrics = em;
    em.callsTotal = usage.callsTotal;
    em.runsTotal = usage.runsTotal;
  } catch { /* 计数失败不阻断收口 */ }
  // zx_20261125_4 批五「账」：凭据说“通过（含豁免）”而结论说“未达成”时，如实上账（不阻断、不改分）。
  //   真标本 `403652aa`：两块账同处一份 context_json 而互相否认，GUI/父任务各读一边。
  const accountInconsistency = completionQualityInconsistency(ctxJson.completion_quality);
  if (accountInconsistency) checks.push(`[WARN] ${accountInconsistency}`);
  // zx_20260915 P0-8(a)（毛选·抓而不紧等于不抓 / 念了必须有人应）: 收尾临时产出物**处置**。
  //   B3 自检（zx_20260904）此前只 `[WARN] 建议清理`——实测"每轮都说建议清理、每轮都没人清"
  //   （a-stock 工作树 11 个 `_*.py` 未跟踪），真库 41 个探针产出物未退休、涉 13 个任务。
  //   现改为**默认退休**（`status='retired'`，既有取值，无迁移）；`probe_disposition='keep'` + 理由则保留并如实入账。
  //   **不删任何文件**（不逆"不擅自删用户文件"这条既有边界）——zx_20260916 M2 起退休时**另把文件移入
  //   `data/quarantine/<taskId>/` 并回写 `file_path`（原注释"只改登记状态"因此已不成立，就地订正：
  //   当时实测的正是"登记说已退休、文件仍在被分析仓库根"）。边界仍是"不删"，只是退休第一次真的发生在文件上。
  // ⚠ 必须排在 autoAssignPrimary **之前**：否则被退休的探针仍在择主候选里（两处并非"天然咬合"，顺序是前提）。
  //   判据走 `selectProbeDeliverables`（= docNotProbe 一把尺）——原处自带正则副本已退役。
  try {
    if (readBoolSetting(db, 'deliverable.probe_disposition')) {
      const probes = selectProbeDeliverables(db, taskId);
      if (probes.length > 0) {
        const names = probes.map((r) => (r.file_path || '').split(/[\\/]/).pop() || '').filter(Boolean);
        const shown = names.slice(0, 5).join('、');
        if (args.probe_disposition === 'keep') {
          const reason = (args.probe_keep_reason || '').trim() || '未说明理由';
          checks.push(`[WARN] 保留 ${probes.length} 个临时产出物（${shown}）：${reason}`);
        } else {
          // zx_20260916 M2: 隔离根由**调用方**给出（deliverable-lifecycle 零 electron，不解析 dataDir）。
          const quarantineDir = path.join(ctx.dataDir, 'quarantine', taskId);
          const { retired, moved, alreadyGone, failed } = disposeProbeDeliverables(db, probes, 'retire', quarantineDir);
          checks.push(`[PASS] 已退休 ${retired} 个临时产出物（${shown}）——登记状态置 retired`);
          checks.push(`[INFO] 已隔离 ${moved} 个文件至 ${quarantineDir}${alreadyGone ? `（另 ${alreadyGone} 个源文件已不在，未动，亦不谎报已隔离）` : ''}`);
          // zx_20260916_3 M2: 与 run_close 路的告知**同形**——两条收口路对同一件事说同样的话（含"判据是什么"，
          //   否则用户看到"已退休 3 个"无从判断哪些文件被动了）。
          checks.push('[INFO] 判据为显式前缀 _tmp/_probe/_verify（含 `0_probe.md` 这类 1–2 位数字前缀）——未按此命名的文件一律视为真实产出、不动');
          if (failed.length > 0) {
            checks.push(`[WARN] 隔离失败 ${failed.length} 个（${failed.map((f) => `${f.name}: ${f.reason}`).join('；')}）——文件仍在原处，登记已退休`);
          }
        }
      }
    }
  } catch { /* 处置 best-effort */ }
  // B2 (2026-09-08_1 知行合一): finalize 收口时若该任务非 retired 产出尚无 primary, 自动把最新 doc 置 primary
  // (deliverable.primary_auto 开关; 人工可在产出物页撤换——撤后不再自动覆盖, 化解 primary 实库 0 标注/交付单★段空)
  // zx_20260911_2 M4-G2: 逻辑抽为 deliverable-lifecycle.autoAssignPrimary 单一实现——update_task_status 完成出口同一处调用。
  // zx_20260910_3 M1(名实相符·注释订正): 原注释写"finalize 验收全过 →"，但本块**从不读验收结果**——
  //   无验收标准的任务同样需要主要成果，加验收闸反而是错的。此处只订正注释，不改行为。
  autoAssignPrimary(db, taskId);
  // zx_20261027_1 M4（道德经·知不知，上）: "只读到一部分"必须在收口账上说出来。
  //   此前 `read_file` 把 `paginateReadFile` 的 `truncated` 丢弃，只记"读过"——核验类任务
  //   读了前 50k 字没看到，与"整个文件里没有"在账上长得一模一样。此处只**如实报**，不阻断收口。
  try {
    const truncated = [...(truncatedReads ?? [])];
    if (truncated.length > 0) {
      const tro = db.prepare('SELECT title, description FROM wa_tasks WHERE id = ?').get(taskId) as { title?: string; description?: string } | undefined;
      // zx_20261214_3 B4（M12）：不再只丢 3 个文件名——逐个给出已读区间/总行数/续读 offset（可行动）。
      //   无覆盖表的旧条目退回只显示文件名。
      const detailOf = (p: string): string => {
        const base = p.split(/[\\/]/).pop() || p;
        const cov = readCoverage?.get(p);
        if (!cov) return base;
        const ranges = [...cov.ranges].sort((a, b) => a[0] - b[0]);
        const rangeText = ranges.length > 0 ? ranges.map(([s, e]) => `${s}-${e}`).join('、') : '无';
        let next = 1;
        for (const [s, e] of ranges) {
          if (e < next) continue;
          if (s > next) break;
          next = Math.max(next, e + 1);
        }
        const nextOffset = next <= cov.totalLines ? next - 1 : cov.totalLines;
        return `${base}（已读 ${rangeText} / 共 ${cov.totalLines} 行；续读 offset=${nextOffset}）`;
      };
      const shown = truncated.slice(0, 3).map(detailOf).join('、');
      const more = truncated.length > 3 ? `；另有 ${truncated.length - 3} 个未列` : '';
      const tail = resolveTaskIntent(tro?.title, tro?.description).isVerification
        ? '本任务为核验类——据此判定"未发现/无问题"前须读完或明确声明核验范围。'
        : '若要据此下结论，请补读（read_file 续读 offset）。';
      checks.push(`[WARN] 本次有 ${truncated.length} 个文件只读取了部分内容（${shown}${more}）——"没读到"不等于"不存在"。${tail}`);
    }
  } catch { /* 如实性提示 best-effort，不阻断收口 */ }
  // zx_20261124_3 批1「闸」：finalize 只告警——扫本任务写过的文件（`wa_task_files`），
  //   命中疑似明文凭据时提示"提交前改用环境变量"；硬闸仍在三个 shell 出口。
  try {
    const rows = db.prepare('SELECT path FROM wa_task_files WHERE task_id = ?').all(taskId) as Array<{ path?: string }>;
    const secretHits: Array<{ file: string; line: number; kind: string; redacted: string }> = [];
    for (const row of rows.slice(0, 80)) {
      const p = String(row.path ?? '');
      if (!p) continue;
      try {
        // zx_20261218_4 B3（M-19①）：按「新增片段」口径扫（已跟踪文件走 git diff，不误报既有高熵行；
        //   非熵真凭据仍全文扫；未跟踪/非 git 回落全文扫）。实现见 secret-scan.ts 同名导出。
        for (const h of scanForSecretsInTaskWrites(p)) secretHits.push({ ...h, file: p });
      } catch { /* 单个文件读不到不阻断 */ }
    }
    if (secretHits.length > 0) {
      const shown = secretHits.slice(0, 3).map((h) => `${h.file.split(/[\\/]/).pop() || h.file}:${h.line}(${h.kind})`).join('、');
      checks.push(`[WARN] 本任务写过的文件中有 ${secretHits.length} 处疑似明文凭据（${shown}${secretHits.length > 3 ? ' 等' : ''}）——提交前须改用环境变量；密钥闸会拦截 git commit/push。`);
    }
  } catch { /* 密钥告警 best-effort，不阻断收口 */ }
  // zx_20261124_3 批6：draft 交付物只告警，不自动改状态——是否验收仍是用户决定。
  // zx_20261202_2 O4：**主 doc** 在同一次收口后即被生命周期置 completed，不报 draft 噪声；
  //   其余 stray draft 仍报（不掩盖真遗留）。
  try {
    const rows = db.prepare("SELECT name, type, is_primary FROM wa_deliverables WHERE task_id = ? AND status = 'draft'").all(taskId) as Array<{ name?: string; type?: string; is_primary?: number | null }>;
    const drafts = rows.filter((d) => shouldWarnDraft(d));
    if (drafts.length > 0) {
      const names = drafts.slice(0, 5).map((d) => d.name || '(未命名)').join('、');
      checks.push(`[WARN] 本任务名下仍有 ${drafts.length} 个 draft 交付物（${names}${drafts.length > 5 ? ' 等' : ''}）——可在成果页标为已验收或删除。`);
    }
  } catch { /* draft 告警 best-effort，不阻断收口 */ }
  // zx_20261113_2 M15：只提示 Git 未提交（项目约定要求提交），不自动 add/commit；非 git/失败则静默。
  try {
    const gitAdvice = gitWorkingTreeAdvice(workingDir);
    if (gitAdvice) checks.push(gitAdvice);
  } catch { /* 提示失败不阻断收口 */ }
  // zx_20261123_2「见」：整树 INFO 之上再点**本任务自有**未提交文件（WARN，计入交付报告「待关注项」）。
  //   病根（SMS `1effdead`）：4 仓改动一行未提交，任务仍标 completed，交付报告只显示质量分。
  try {
    const ownedLine = ownedDirtyCheckLine(db, taskId, workingDir);
    if (ownedLine) checks.push(ownedLine);
  } catch { /* 提示失败不阻断收口 */ }
  // zx_20261119_2 M2「账」：开局既有 / 本轮新增 / 开局已消失 三组对账——开局改动不是本轮产物，
  //   提交类任务还要求报告逐条说明。只提示，不阻断、不自动提交。
  try {
    for (const line of baselineReconcileChecks(db, taskId, workingDir)) checks.push(line);
  } catch { /* 对账 best-effort */ }
  // zx_20261119_2 M7「度」：工具拒绝 + 步数账（被迫收尾且拒绝多时升级为 WARN）。只记账，不改评分。
  // zx_20261219_4 S3：合入内存 ctxJson 随最终整列写回（此前 json_set 单独写 DB 后被下方整列写覆写抹掉）。
  try {
    const premature = (ctxJson.completion_quality as { premature?: boolean } | undefined)?.premature === true;
    const denialLedger = buildToolDenialLedger(db, taskId, { premature });
    if (denialLedger.line) checks.push(denialLedger.line);
    if (denialLedger.tool_denials) ctxJson.tool_denials = denialLedger.tool_denials;
    if (denialLedger.steps_ledger) ctxJson.steps_ledger = denialLedger.steps_ledger;
    const wasteLine = wasteCheckLine(wasteForTask(db, taskId, ctxJson));
    if (wasteLine) checks.push(wasteLine);
  } catch { /* 记账失败不阻断收口 */ }
  // zx_20261120_2 M5「实」：真实命令失败（测试/构建）只记 INFO，不改分——与 run_close 出口同一行函数。
  try {
    const cmdLine = commandFailureCheckLine(summarizeCommandFailures(db, taskId));
    if (cmdLine) checks.push(cmdLine);
  } catch { /* 同上 */ }
  // zx_20261120_1 M8「省·见」：按效预算一行（无记录不出行；影子/生效两态同尺）。
  try { const roiLine = roiBudgetCheckLine(db, taskId); if (roiLine) checks.push(roiLine); } catch { /* best-effort */ }
  // zx_20261126_3「承」：收尾承诺「等你 X 后我继续」而系统无承接 ⇒ 如实提示（不阻断收口、不替用户建任务）。
  try {
    const followUpLine = followUpCommitmentCheckLine(db, { taskId, projectId, summary: args.summary });
    if (followUpLine) checks.push(followUpLine);
  } catch { /* 读不到承接账时不判定，不冒充"没有承接" */ }
  // zx_20261109_1 B5（G13）：旧条目**保留**（续跑不抹历史），本轮条目带 `[run <8位>]`，相邻同文去重。
  ctxJson.finalize_checks = mergeFinalizeChecks(ctxJson.finalize_checks, checks, ctx.runId);
  // M12 (2026-09-08 实机复核): acceptance_check 由 checkAcceptanceCriteria 走 persistAcceptanceCheck
  // (core/acceptance-check.ts) 独立读改写落库，
  // 而本地 ctxJson(起始读取于验收前)不含它——直接覆盖会把验收证据清掉 → UI 无验收徽标/验收面板空(实机证实, A1a 配方却已落含"3/3")。
  // 收口前把 DB 已落的外部分支键合并回 ctxJson，防丢验收。
  // zx_20260910_3 M1: 四出口皆落账后，本合并对"未核验"载荷同样必需（否则 [WARN] 那一笔也会被覆盖掉）。
  try {
    const curCtx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined)?.context_json || '{}') as { acceptance_check?: unknown };
    if (curCtx.acceptance_check) (ctxJson as Record<string, unknown>).acceptance_check = curCtx.acceptance_check;
  } catch { /* 合并 best-effort */ }
  // zx_20261116_2 M3「覆」：一次**真 finalize**（验收通过/无判据）覆盖旧的人工覆盖——清 `completion_override`，
  //   否则父任务 D1 会把后来真正收口的任务仍当成“覆盖完成·验收未重判”。历史仍留在会话行 `[覆盖完成]`。
  // zx_20261218_2 B2（M-18）：本轮刚设的**用户豁免 override**（`keptUserOverride`）不得被清——
  //   否则 confirm_unjudged 收口后上下文无 override、goal_achieved=false，父任务/证据账看不到这次豁免。
  if (!keptUserOverride) delete (ctxJson as Record<string, unknown>).completion_override;
  // zx_20261218_13 B2（M-23）：已消费的用户裁定键随收口清理（历史仍留在 completion_override）。
  if (priorUnjudgedAccept) delete (ctxJson as Record<string, unknown>)[ACCEPTANCE_USER_DECISION_KEY];
  // zx_20261203_5 S5「净」：终态清掉残留的等待键（只清 awaiting_input/pending_approval，不动 pause_note）。
  clearTerminalPauseKeys(ctxJson as Record<string, unknown>);
  db.prepare('UPDATE wa_tasks SET context_json = ?, updated_at = datetime(\'now\') WHERE id = ?').run(JSON.stringify(ctxJson), taskId);
  syncQualityColumn(db, taskId);
  // zx_20260904_7 硬映射② (2026-09-04): 张力 speed-vs-quality ≥70 → finalize 前须有产出物或代码/测试编辑（质量优先硬门禁；预算强制收尾跳过）
  try {
    const tq = getTensions(db, projectId)['speed-vs-quality']?.position ?? 50;
    if (tq >= 70 && !forcedByBudget) {
      const dl = (db.prepare('SELECT COUNT(*) AS c FROM wa_deliverables WHERE task_id = ?').get(taskId) as { c: number }).c;
      const codeEdit = (db.prepare("SELECT COUNT(*) AS c FROM wa_task_conversations WHERE task_id = ? AND role = 'tool' AND (content LIKE '%write_file%' OR content LIKE '%edit_file%')").get(taskId) as { c: number }).c;
      if (dl === 0 && codeEdit === 0) {
        return JSON.stringify({ error: `finalize 被拦（质量优先·张力 speed-vs-quality≥70）：尚无产出物或代码/测试编辑记录。请先 write_file 落产出（代码任务含测试）后再 finalize。`, qualityGate: 'tension-speed-vs-quality' });
      }
    }
  } catch { /* 质量门失败不阻断 */ }
  // zx_20260904_6 D1 (2026-09-04): 自评 partial（预算强制收尾场景）不 finalize 为 completed → 置 paused 待人工
  // zx_20260922_1 M6（F8）: 复用本函数已算好的 `forcedByBudget`——同一问句在本文件内**只算一次**。
  const finScore = (ctxJson.completion_quality as { score?: number })?.score ?? 70;
  // zx_20260928 M2（「完成出口同一把尺」）: 条件由 `(partial || finScore<60) && forcedByBudget` 放宽为
  //   **`finScore < 60`**——低分不再区分"是不是预算逼的"，一律走**同一处**暂停口。刻意**不新增暂停调用点**
  //   （`rr_zx_20260909_1_b1` 的 `engineSrc()` 台账按「暂停入口 + 显式告知键」钉着调用点总数，扫描面含本文件：
  //   `core/tools/*.ts` 也在 `engineSrc()` 内）——故此处只**放宽既有那条的触发条件**，不改调用点个数。
  //   ⚠ 本条注释本身也不得逐字写出那对扫描模式（`engineSrc()` **不去注释**，写了即被判为第 14 处调用点）。
  //   与上一步删除的「自评分 <60 → 拒绝」是同一条病根的两半：同一个问句（分够不够 60）一处拒、一处停，
  //   就是"完成"在不同出口上不是一个判据。删拒留停后，本路的低分处置与 run_close **同尺**（置 paused 待人工）。
  //   `forcedByBudget` 从判定里**去掉**（不是加严）：故"预算紧 ⇒ 不许完成"（`a290ae2b` 那条死锁的形状）不成立。
  if (finScore < 60) {
    const capNotes = `${caps.registerNote}${caps.typeNote}`.trim();
    // 强制支的 `note` **逐字保留**原串（`rr_zx_20260909_1_b1.ts` 逐字钉着它，是"partial 悬置须告知创建人"的凭据）
    const finNote = forcedByBudget
      ? '预算强制收尾且自评未达交付（partial/低分），已置暂停待人工核验产出'
      : `完成分 ${finScore}（<60）未达交付标准——收口方自评 ${args.quality ?? '未附'}${capNotes ? `，受封顶压降：${capNotes}` : ''}，已置暂停待人工核验产出`;
    // zx_20260909_1 补③(§十三): partial 悬置属"需人工介入"暂停 → 通知创建人(§八.3 承诺"partial 悬置都推")；
    //   门控 im.notify_pause_needed + 每任务每次至多一条由 markPauseNeeded 内部承担（`note` 即该告知）；
    //   用户主动暂停不经此分支
    pauseTask(db, { taskId, reason: PAUSE_REASON_QUALITY_BELOW_BAR, note: finNote });
    try {
      db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))").run(crypto.randomUUID(), taskId, forcedByBudget
        ? `[未达交付·partial] 预算强制收尾时自评 ${args.quality}（${finScore} 分<60），任务已暂停待人工：请核验产出（测试/提交）后决定"恢复继续"或"标记完成"。`
        : `[未达交付] 完成分 ${finScore}（<60）未达交付标准${capNotes ? `（受封顶压降：${capNotes}）` : ''}，任务已暂停待人工：请核验产出后决定"恢复继续"或"标记完成"。`);
    } catch { /* ignore */ }
    return JSON.stringify({ status: 'paused_partial', summary: args.summary, quality: args.quality, checks });
  }
  // zx_20261206_1 S20：收口成功前补终稿快照（只记录，不改归属/不改状态）。
  try { await snapshotDocDeliverablesAtFinalize(db, taskId, checks); } catch { checks.push('[WARN] 终稿快照补写失败（不影响收口）'); }
  // B1 回写 (2026-09-03_1): 实施任务带 scheme_ref → 完成时回写对应方案里程碑 done + 落地任务 id
  // zx_20260907: 补自动联动——scheme_ref 无生产者时回退按标题 M 前缀(父方案优先/同项目唯一)解析，新建"方案实施任务"finalize 即自动 done
  // zx_20260909 续跑(规划→独立实施): scheme_ref 仅带 plan_task_id(实施锚父关联方案, 子任务继承)时, 里程碑按标题 M{n} 派生——
  //   显式关联优先, 不受同项目多方案"唯一 M"歧义影响(跨父/平级实施任务亦可靠); 自动置位后补发 project.milestone_changed(交付单即时刷新)
  // zx_20260910_2 M1: 逻辑迁入 core/task-accounting.ts writeMilestoneDone——与 update_task_status 共用同一份
  //   真实现（此前本处与 update_task_status 各写一份，后者干脆不做 ⇒ 子任务完成而里程碑恒 pending）。
  // zx_20261216_1 B1（M-16）：**挪到 `finScore < 60`（paused_partial）早退之后**——低分/partial 暂停不是完成，
  //   不得把方案板 milestone 置 done（旧真标本：S1 partial 40 分暂停的同时板上 S1 已标 done）。
  writeMilestoneDone(db, taskId, ctxJson, (e) => { eventBus.emit('project.milestone_changed', e).catch(() => {}); });
  // zx_20260911_3 M5(管子·度量衡): 上限截断后「剩余 M」补归口——板上无卡且父自述范围内的 M{n} 归父自身。
  //   create_task 广度上限 5（D3 不放宽）而板可能有 7 行 ⇒ M5/M6 无卡、父子双双无处归口（E6）。
  //   仅在**编排父**（有子任务）且能定板时生效；父未声明过的 M 一律保持 pending（不冒名）。
  backfillBoardRemainderToSelf(db, taskId, ctxJson, (e) => { eventBus.emit('project.milestone_changed', e).catch(() => {}); });
  return JSON.stringify({ status: 'finalized', summary: args.summary, quality: args.quality || 'good', checks });
}
