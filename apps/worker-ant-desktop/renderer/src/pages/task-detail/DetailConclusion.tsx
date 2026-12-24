import type { TaskDetailState } from '../../hooks/useTaskDetailState';
import { TaskStageSection } from '../../components/task/TaskStageSection';
import TaskCompletionDigest, { completionDigestProps } from '../../components/task/TaskCompletionDigest';
import { TaskGoalCard } from '../../components/task/TaskGoalCard';
import { TaskArchiveFold } from '../../components/task/TaskArchiveFold';
import { stageOpenFor } from '../../lib/collapse-mode';
import DetailBadges from './DetailBadges';
import { Target, ClipboardList } from 'lucide-react';

/**
 * 结论段（`stage-conclusion`）——「这是什么任务」（zx_20261221_1 S1 拆块）。
 *
 * 段内并列判断块：完成摘要（TaskCompletionDigest，仅完成态）/ 任务目标（TaskGoalCard）/
 * 段尾档案折叠组（TaskArchiveFold：需求理解卡 · 建议下一步 · 子任务目的）。徽标区下沉到 `DetailBadges`。
 * 锚点/段头/折叠形状一律沿用既有 `TaskStageSection` + `stageOpenFor` 状态机，不新造折叠头。
 */
export default function DetailConclusion({ p }: { p: TaskDetailState }) {
  const task = p.task!;
  const {
    collapseMode, statusView, delivs, delivTotal, acceptanceCheck, acceptanceWaivedCount,
    convTotal, stepsLedger, displayTokens, ctx, completionQuality, coreInfoFacts, costEstimate,
    navigate, goalInfo, showGoalEdit, setShowGoalEdit, goalEditText, setGoalEditText, handleSaveGoal,
    requirementCard, showSuggest, suggestText, actionLocked, handleResume, setShowRunEvidence, handleRetry,
    childPurpose, childFourCauses,
  } = p;
  // 结论段段尾的档案组（回看用底账，与判断块分层）。
  const conclusionArchive = (
    <>
      {requirementCard && (
        <div>
          <div className="flex items-center gap-1 text-mini font-medium text-ink-soft"><ClipboardList className="w-3.5 h-3.5 shrink-0" />需求理解卡</div>
          <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-mini leading-relaxed text-ink-soft">{requirementCard}</pre>
        </div>
      )}
      {showSuggest && (
        <div>
          <div className="text-mini text-ink-soft">{suggestText}</div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {statusView.flags.isFailed && <button type="button" onClick={() => handleResume(task.id)} disabled={actionLocked} className="text-micro px-2 py-1 bg-accent text-paper rounded hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed">恢复（保留对话）</button>}
            {statusView.flags.isFailed && <button type="button" onClick={() => { setShowRunEvidence(true); document.getElementById('run-evidence')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} className="text-micro px-2 py-1 bg-sidebar text-sidebar-ink rounded hover:bg-sidebar">查看运行证据</button>}
            <button type="button" onClick={() => handleRetry(task.id)} disabled={actionLocked} className="text-micro px-2 py-1 bg-accent text-paper rounded hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed">重试（清空重跑）</button>
          </div>
        </div>
      )}
      {childPurpose && (
        <div>
          <div className="flex items-center gap-1 text-mini font-medium text-ink-soft"><Target className="w-3.5 h-3.5 shrink-0" />子任务目的<span className="text-micro font-normal text-ink-mute">（四因·目的因）</span></div>
          <p className="text-mini text-ink-soft">{childPurpose}</p>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-inline">
            {childFourCauses.map((c) => (
              <span key={c.cause} title={c.basis} className={`text-micro ${c.state === 'missing' ? 'text-warn' : 'text-ink-mute'}`}>
                {c.label.split('（')[0]}：{c.state === 'carried' ? '已在条目' : c.state === 'runtime' ? '运行期承担' : '缺'}
              </span>
            ))}
          </div>
        </div>
      )}
    </>
  );

  return (
    <TaskStageSection id="stage-conclusion" title="结论" icon={<Target className="w-4 h-4" />} summary="这是什么任务" defaultOpen={stageOpenFor(collapseMode, 'stage-conclusion', true)} openKey={collapseMode ?? 'auto'}>
      <DetailBadges p={p} />
      {statusView.flags.isCompleted && (
        <TaskCompletionDigest {...completionDigestProps({ deliverables: delivs, deliverablesTotal: delivTotal, acceptanceCheck: acceptanceCheck, acceptanceWaivedCount: acceptanceWaivedCount, conversationCount: convTotal, stepCount: stepsLedger?.used ?? 0, tokens: displayTokens ?? 0, completionEfficiency: (ctx as { completion_efficiency?: unknown }).completion_efficiency, qualityScore: completionQuality?.score ?? null, qualityVia: completionQuality?.via ?? null, conclusion: coreInfoFacts.conclusion ?? null, goal: coreInfoFacts.goal ?? null, cost: costEstimate?.cost ?? null, onOpenDeliverables: () => navigate('/deliverables'), onOpenFirstDeliverable: delivs[0] ? () => navigate(`/deliverables?open=${delivs[0]!.id}`) : undefined, onOpenProcess: () => document.getElementById('completion-process-fold')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) })} />
      )}
      {/* Phase A (2026-08-28 zx_1): 任务目标显性化（核心目标/成功标准/待调查项/主要矛盾透出） */}
      {goalInfo && (goalInfo.goal || goalInfo.principalContradiction) && (
        <TaskGoalCard
          goal={{ goalInfo: goalInfo, task: task }}
          edit={{ showGoalEdit: showGoalEdit, setShowGoalEdit: setShowGoalEdit, goalEditText: goalEditText, setGoalEditText: setGoalEditText, handleSaveGoal: handleSaveGoal }}
        />
      )}
      <TaskArchiveFold summary="（需求理解卡 / 建议下一步 / 子任务目的）">{conclusionArchive}</TaskArchiveFold>
    </TaskStageSection>
  );
}