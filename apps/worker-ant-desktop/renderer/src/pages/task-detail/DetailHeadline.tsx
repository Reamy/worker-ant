import type { TaskDetailState } from '../../hooks/useTaskDetailState';
import { PageHeader } from '../../components/ui/PageHeader';
import ActiveHoursNote from '../../components/task/ActiveHoursNote';
import PolicyPauseBanner from '../../components/task/PolicyPauseBanner';
import { TaskHeadlineCard } from '../../components/task/TaskHeadlineCard';
import { ModelDowngradeBadge } from '../../components/task/ModelDowngradeBadge';
import { TaskToolsFold } from '../../components/task/TaskToolsFold';
import { TaskModelOverrideCard } from '../../components/task/TaskModelOverrideCard';
import TaskBudgetSeat from '../../components/task/TaskBudgetSeat';
import TaskBudgetPauseBanner from '../../components/task/TaskBudgetPauseBanner';
import { pausedBannerHeadline, pausedBannerHint } from '../../lib/pause-banner';
import { tasks, invoke } from '../../lib/ipc';
import { RotateCcw } from 'lucide-react';

/**
 * 首屏头部（zx_20261221_1 S1 拆块）—— 结论段**之前**的「首屏动作区」：
 * 页头（PageHeader）/ 活跃时段（ActiveHoursNote）/ 暂停横幅（policy vs 普通）/ 首屏唯一状态卡
 * （TaskHeadlineCard + ModelDowngradeBadge + TaskToolsFold〔含 `stage-budget` 锚点〕+ TaskBudgetPauseBanner）。
 *
 * 第一块回答「要不要我动手」，再往下才是「这是什么任务」（结论段）。
 */
export default function DetailHeadline({ p }: { p: TaskDetailState }) {
  const task = p.task!;
  const {
    statusView, awaitingInput, policyResume, handleResume, setActionMsg, actionLocked,
    pauseReasonCode, pauseReasonText, acceptanceCheck, acceptanceFailed, pauseNote,
    bannerReply, setBannerReply, handleResumeWithNote, projectName, taskNextAction, projRhythm, nowTick,
    taskHeadline, execChipText, ledgerChipText, handleCoreAction, modelDowngrade, modelSelection,
    handleSaveContext, projBudgetRef, ctxForm, setCtxForm, liveExecMetrics, costUsed, costMax,
    costUsageRatio, costBand, costSrcLabel, costNoCapKnown, costGateReason, costEstimate,
    archetypeOverride, handleArchetypeOverride, ARCHETYPE_OVERRIDE_OPTIONS, selectTask,
  } = p;
  const pauseBanner = statusView.flags.isPaused && !awaitingInput ? (policyResume ? (
    <PolicyPauseBanner view={policyResume} onWriteLimit={async (next) => {
      await tasks.context(task!.id, { max_tokens_per_task: next });
      await invoke('settings:set', 'policy.budget_tokens', String(next));
    }} onResume={() => handleResume(task!.id)} onMessage={setActionMsg} disabled={actionLocked} />
  ) : (
    <div className="p-2 mb-3 bg-warn-soft border border-warn/30 rounded-control">
      <div className="flex items-center gap-2">
        <span className="w-2 h-2 rounded-full bg-warn animate-pulse" />
        <span className="text-lead text-warn font-medium">{pausedBannerHeadline({ reason: pauseReasonCode, reasonLabel: pauseReasonText, failed: (acceptanceCheck?.failed ?? []).length, total: acceptanceCheck?.criteria_total ?? 0, autoResume: task!.autoResume ?? null })}</span>
        <span className="text-xs text-warn">{pausedBannerHint(pauseReasonCode, task!.autoResume ?? null)}</span>
        {(acceptanceFailed || (!!acceptanceCheck && acceptanceCheck.verified === false && (acceptanceCheck.failed ?? []).some((f: any) => (f as { waived?: boolean }).waived !== true))) && <button type="button" onClick={() => document.getElementById('acceptance-check')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} className="text-xs px-2 py-1 bg-surface border border-warn/30 text-warn rounded hover:bg-warn-soft">查看验收块</button>}
        <button onClick={() => handleResume(task!.id)} disabled={actionLocked} className="ml-auto flex items-center gap-1 px-2 py-1 bg-accent text-paper rounded text-xs hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed"><RotateCcw className="w-3 h-3" />{task!.autoResume?.due ? '立即恢复（接管）' : '恢复'}</button>
      </div>
      {pauseNote && <p className="mt-2 text-xs text-warn whitespace-pre-wrap break-words bg-warn-soft/60 rounded p-2">{pauseNote}</p>}
      <div className="flex items-center gap-2 mt-2">
        <input value={bannerReply} onChange={(e) => setBannerReply(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') handleResumeWithNote(task!.id); }} className="flex-1 px-2 py-1 border border-warn/30 rounded text-xs bg-surface" placeholder="附言（可选）：告诉它恢复后要注意什么，随本次恢复注入执行" />
        <button onClick={() => handleResumeWithNote(task!.id)} disabled={!bannerReply.trim() || actionLocked} className="shrink-0 px-2 py-1 bg-ok text-paper rounded text-xs hover:bg-ok disabled:opacity-50 disabled:cursor-not-allowed">附言并恢复</button>
      </div>
    </div>
  )) : null;

  return (
    <>
      <PageHeader
        eyebrow={projectName || '任务'}
        title={task.title}
        claim={[
          taskNextAction.headline,
          taskNextAction.detail,
          taskNextAction.action ? `下一步：${taskNextAction.action.label}` : null,
        ].filter((x): x is string => typeof x === 'string' && x.length > 0).join(' · ')}
      />
      <ActiveHoursNote status={task!.status} rhythm={projRhythm} nowMs={nowTick} />
      {pauseBanner}
      {taskHeadline && (<>
        <TaskHeadlineCard view={taskHeadline} badgeLabel={statusView.label} badgeToneClass={statusView.tone} execChip={execChipText} ledgerChip={ledgerChipText} onlyKeys={statusView.flags.isCompleted ? ['what', 'where'] : undefined} onAction={handleCoreAction} />
        <ModelDowngradeBadge view={modelDowngrade} />
        <TaskToolsFold tools={taskHeadline.tools}>
          <TaskModelOverrideCard taskId={task.id} recorded={modelSelection} />
          <div id="stage-budget" tabIndex={-1}>
            <TaskBudgetSeat task={task!} projectBudget={projBudgetRef.current ?? undefined} ctxForm={ctxForm} setCtxForm={setCtxForm} onSaveContext={handleSaveContext} live={liveExecMetrics} costUsed={costUsed} costMax={costMax} costUsageRatio={costUsageRatio} costBand={costBand} costSrcLabel={costSrcLabel} costNoCapKnown={costNoCapKnown} costGateReason={costGateReason} costEstimate={costEstimate} archetypeOverride={archetypeOverride} onArchetypeOverride={handleArchetypeOverride} archetypeOptions={ARCHETYPE_OVERRIDE_OPTIONS} />
          </div>
        </TaskToolsFold>
        <TaskBudgetPauseBanner task={task!} onDone={() => void selectTask(task!.id)} />
      </>)}
    </>
  );
}