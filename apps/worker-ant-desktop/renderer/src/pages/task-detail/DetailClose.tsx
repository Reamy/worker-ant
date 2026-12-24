import type { TaskDetailState } from '../../hooks/useTaskDetailState';
import { TaskStageSection } from '../../components/task/TaskStageSection';
import { TaskSubFold } from '../../components/task/TaskSubFold';
import { TaskMetaStrip } from '../../components/task/TaskMetaStrip';
import { TaskCloseMeta } from '../../components/task/TaskCloseMeta';
import TaskHeader from '../../components/task/TaskHeader';
import { TaskDepsCard } from '../../components/task/TaskDepsCard';
import TaskContextLedger from '../../components/task/TaskContextLedger';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from '../../components/task/FoldHead';
import { taskSourceLabel } from '../../lib/task-source';
import { buildCostCacheViewFromTaskContext } from '../../../../src/main/core/cost-cache-view.js';
import { ATTACHMENT_STATUS_LABEL } from '../../../../src/main/core/attachment-outcome.js';
import { stageOpenFor } from '../../lib/collapse-mode';
import TaskCostSection from './TaskCostSection';
import { Archive, TrendingUp, Users, Paperclip } from 'lucide-react';

/**
 * 收尾段（`stage-close`）——「为什么关、归到哪」（zx_20261221_1 S1 拆块）。
 *
 * 收尾底账（TaskMetaStrip / TaskCloseMeta / 完成质量双栏 / TaskHeader / TaskDepsCard）/
 * 上下文与成本总账（TaskContextLedger·含 `data-cost-cache-line` 汇总行）/ 每步成本明细（TaskCostSection 占位，S3 填充）/
 * 相似任务 / 岗位注入 / 本次附件。锚点与既有组件引用逐字沿用。
 */
export default function DetailClose({ p }: { p: TaskDetailState }) {
  const task = p.task!;
  const {
    collapseMode, posInjected, POSITION_INJECT_KIND_LABEL, atts, ATT_TONE, archiveReason, archivedAt,
    matchedInfo, engineDecomposed, runBuild, staleRunBuild, completionQuality, acceptanceCheck,
    tokenBreakdown, ctx, preludeTokens, sideTokensCe, bgReviewTokens, modelSelection, PIN_SOURCE_LABEL,
    completionVia, completionViaNote, estimateMissingNote, finalizeChecks, milestonesWithoutChildTasks,
    qualityPairText, displayTokens, executingNow, convTotal, delivTotal, retiredCount, taskNameOf,
    stepInfo, navigate, TASK_POSITION_SOURCE_LABEL, depCandidates, depIds, depInfo, deadDepIds,
    depPickId, depPickerOpen, depSaving, dispatchKnowledge, dispatchKnowledgeFrom, handleResume,
    pausedDep, posOptions, posSaving, positionSource, positionStep, positionView, saveDeps,
    savePosition, setDepPickId, setDepPickerOpen, positionSuggestionApi, contextLedger,
    contextLedgerError, injectionSummary, roiBudget, contextCompress, similarTasks,
  } = p;
  const posInjectBlock = posInjected.length > 0 && (
    <details className={FOLD_DETAILS_CLASS}>
      <summary className={FOLD_SUMMARY_CLASS}>
        <FoldHead>
          <Users className="w-4 h-4 text-ok shrink-0" />岗位注入
          <span className="text-micro font-normal text-ink-mute">（{posInjected.length} 条 · 本次上下文真带了哪几条岗位知识）</span>
        </FoldHead>
      </summary>
      <div className="px-4 pb-4 space-y-1">
        {posInjected.map((x, i) => (
          <div key={`${x.refId}:${i}`} className="flex items-start gap-2 text-lead py-1 px-2 hover:bg-paper rounded">
            <span className="text-micro px-inline py-hair rounded bg-ok-soft text-ok shrink-0">{POSITION_INJECT_KIND_LABEL[x.kind] ?? x.kind}</span>
            <span className="text-xs text-ink-soft flex-1 min-w-0 truncate" title={x.preview}>{x.preview}</span>
            <span className="text-micro text-ink-mute shrink-0">{x.chars} 字</span>
          </div>
        ))}
      </div>
    </details>
  );
  const attsBlock = atts.length > 0 && (
    <details className={FOLD_DETAILS_CLASS}>
      <summary className={FOLD_SUMMARY_CLASS}>
        <FoldHead>
          <Paperclip className="w-4 h-4 text-accent shrink-0" />本次附件
          <span className="text-micro font-normal text-ink-mute">（{atts.length} 件）</span>
        </FoldHead>
      </summary>
      <div className="px-4 pb-4 space-y-1">
        {atts.map((a, i) => (
          <div key={i} className="text-lead py-1 px-2 hover:bg-paper rounded">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-mono text-ink-mute shrink-0">{a.family}</span>
              <span className="truncate" title={a.fileName}>{a.fileName}</span>
              {typeof a.bytes === 'number' && <span className="text-micro text-ink-mute shrink-0">{a.bytes} B</span>}
              <span className={`ml-auto shrink-0 text-micro px-inline py-hair rounded-full ${ATT_TONE[a.status]}`}>{ATTACHMENT_STATUS_LABEL[a.status]}</span>
            </div>
            {a.reason && <p className="text-xs text-ink-mute mt-hair break-words">原因：{a.reason}</p>}
            <p className="text-mini text-ink-mute font-mono truncate" title={a.path}>盘上：{a.path}</p>
          </div>
        ))}
      </div>
    </details>
  );
  return (
    <TaskStageSection id="stage-close" title="收尾" icon={<Archive className="w-4 h-4 text-ink-mute" />} summary="为什么关、归到哪" defaultOpen={stageOpenFor(collapseMode, 'stage-close', false)} openKey={collapseMode ?? 'auto'}>
      <TaskSubFold title="收尾底账" hint="元信息/依赖/预算" summary="元信息 · 关单 · 依赖 · 花费">
        <TaskMetaStrip
          meta={{ task: task, archiveReason: archiveReason, archivedAt: archivedAt, matchedInfo: matchedInfo, engineDecomposed: engineDecomposed, runBuild: runBuild, staleRunBuild: staleRunBuild, completionQuality: completionQuality, acceptance: acceptanceCheck }}
          ledger={{ tokenBreakdown: tokenBreakdown, executionMetrics: (ctx as { execution_metrics?: unknown }).execution_metrics }}
        />
        <TaskCloseMeta
          ledger={{ preludeTokens: preludeTokens, sideTokensCe: sideTokensCe, bgReviewTokens: bgReviewTokens }}
          model={{ modelSelection: modelSelection, PIN_SOURCE_LABEL: PIN_SOURCE_LABEL }}
          close={{ completionVia: completionVia, completionViaNote: completionViaNote, estimateMissingNote: estimateMissingNote, finalizeChecks: finalizeChecks, milestonesWithoutChildTasks: milestonesWithoutChildTasks }}
        />
        {qualityPairText && (
          <div
            className="text-meta text-ink-mute px-1"
            title="自评＝finalize_task 收口方给的分；复算＝引擎 assessCompletionQuality 落地的分（取自持久化完成事件）。缺一侧即「未采集」——不补 0、不借 band 反推。"
          >
            完成质量：{qualityPairText}
          </div>
        )}
        <TaskHeader
          stats={{ tokens: displayTokens, executing: executingNow, conversations: convTotal, deliverables: delivTotal, version: task.aggregate_version || 0 }}
          retiredCount={retiredCount}
          meta={{
            createdAt: task.created_at,
            updatedAt: task.updated_at,
            sourceLabel: taskSourceLabel(task.source),
            dependsOn: depIds.map((did) => ({ id: did, label: taskNameOf(did) })),
            parent: task.parent_task_id ? { id: task.parent_task_id, label: taskNameOf(task.parent_task_id) } : null,
            stepInfo: stepInfo || null,
          }}
          onNavigateTask={(tid) => navigate(`/tasks/${tid}`)}
          onOpenDeliverables={() => navigate('/deliverables')}
        />
        <TaskDepsCard
          TASK_POSITION_SOURCE_LABEL={TASK_POSITION_SOURCE_LABEL}
          depCandidates={depCandidates}
          depIds={depIds}
          depInfo={depInfo}
          deadDepIds={deadDepIds}
          depPickId={depPickId}
          depPickerOpen={depPickerOpen}
          depSaving={depSaving}
          dispatchKnowledge={dispatchKnowledge}
          dispatchKnowledgeFrom={dispatchKnowledgeFrom}
          handleResume={handleResume}
          navigate={navigate}
          pausedDep={pausedDep}
          posOptions={posOptions}
          posSaving={posSaving}
          positionSource={positionSource}
          positionStep={positionStep}
          positionView={positionView}
          saveDeps={saveDeps}
          savePosition={savePosition}
          setDepPickId={setDepPickId}
          setDepPickerOpen={setDepPickerOpen}
          task={task}
          taskNameOf={taskNameOf}
          positionSuggestionView={positionSuggestionApi.view}
          onAdoptSuggestion={positionSuggestionApi.adopt}
          adoptingSuggestion={positionSuggestionApi.adopting}
          matchSourceLabel={positionSuggestionApi.matchSourceLabel}
        />
      </TaskSubFold>
      <TaskContextLedger ledger={contextLedger} taskId={task.id} error={contextLedgerError} injections={injectionSummary} roiBudget={roiBudget} compress={contextCompress} entryFold={(ctx as { entry_fold?: { mode?: string; folded?: number; foldedChars?: number } }).entry_fold} taskStatus={task.status} costCache={buildCostCacheViewFromTaskContext(ctx)} />
      <TaskCostSection p={p} />
      {similarTasks.length > 0 && (
        <details className={FOLD_DETAILS_CLASS}>
          <summary className={FOLD_SUMMARY_CLASS}>
            <FoldHead><TrendingUp className="w-4 h-4 text-accent" />相似任务 ({similarTasks.length})</FoldHead>
          </summary>
          <div className="px-4 pb-4 space-y-1">
            {similarTasks.map((s: Record<string, unknown>, i: number) => (
              <div key={i} className="flex items-center justify-between text-lead py-inline border-b last:border-0">
                <span className="text-xs truncate flex-1">{s.title as string}</span>
                <span className="text-xs text-ink-mute mx-2">{s.status as string}</span>
                <span className="text-xs text-accent font-medium">{(Number(s.similarity) * 100).toFixed(0)}%</span>
              </div>
            ))}
          </div>
        </details>
      )}
      {posInjectBlock}
      {attsBlock}
    </TaskStageSection>
  );
}