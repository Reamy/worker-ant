import type { TaskDetailState } from '../../hooks/useTaskDetailState';
import type { ReactElement } from 'react';
import { TaskStageSection } from '../../components/task/TaskStageSection';
import { TaskMemoryInjectCard } from '../../components/task/TaskMemoryInjectCard';
import { TaskCompletionReport } from '../../components/task/TaskCompletionReport';
import { TaskValidationCard } from '../../components/task/TaskValidationCard';
import { TaskAcceptance } from '../../components/task/TaskAcceptance';
import { TaskReviewCards } from '../../components/task/TaskReviewCards';
import { TaskRubricCard } from '../../components/task/TaskRubricCard';
import TaskArtifacts from '../../components/task/TaskArtifacts';
import { Section } from '../../components/ui';
import { stageOpenFor } from '../../lib/collapse-mode';
import { Check, Target } from 'lucide-react';

/**
 * 验收回显条（zx_20261208_1 S4）：挂在「验收标准核对」卡之上，让每一个「通过」当屏就能回答「凭什么」。
 * 从原 `TaskDetailPage.tsx` 末尾原样迁入本区块（S1 只挪文件，逻辑逐字不动）。
 */
function AcceptanceEcho({ check }: { check: any }): ReactElement | null {
  const items: any[] = Array.isArray(check?.items) ? check.items : [];
  const failed: any[] = Array.isArray(check?.failed) ? check.failed : [];
  const hasCmd = (x: any): boolean => String(x?.command ?? '').trim().length > 0;
  const passedEv = items.filter((x) => x?.passed === true && hasCmd(x));
  const failedEv = failed.filter(hasCmd);
  if (passedEv.length === 0 && failedEv.length === 0) return null;
  const exitTxt = (x: any): string => (x?.exit_code === null || x?.exit_code === undefined ? '-' : String(x.exit_code));
  return (
    <div className="mb-3 rounded border bg-paper px-3 py-2 text-xs text-ink-soft">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">验收回显</span>
        <span className="text-ink-mute">
          通过 {passedEv.length} 条带命令与退出码 · 未通过 {failedEv.length} 条带失败原文
        </span>
      </div>
      <ul className="mt-1 space-y-0.5">
        {passedEv.slice(0, 3).map((x, i) => (
          <li key={`p${i}`} className="truncate">
            <span className="text-ok">✓</span>{' '}
            <span className="font-mono break-all">{String(x.command)}</span>{' '}
            <span className="text-ink-mute">退出码 {exitTxt(x)}</span>
          </li>
        ))}
        {failedEv.slice(0, 3).map((x, i) => (
          <li key={`f${i}`} className="truncate text-bad">
            <span>✗</span>{' '}
            <span className="font-mono break-all">{String(x.command)}</span>{' '}
            <span className="text-ink-mute">退出码 {exitTxt(x)}</span>
            {x.output_tail ? <span className="text-ink-mute"> · {String(x.output_tail).split('\n')[0]?.slice(0, 120)}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * 证据段（`stage-accept`）——「凭什么算完成」（zx_20261221_1 S1 拆块）。
 *
 * 记忆注入块（`#stage-memory`）置段顶、产出物（`#stage-artifacts`）置段内，锚点不变；
 * 交付报告 / 产出物验证 / 验收标准核对（AcceptanceEcho + TaskAcceptance）/ 标准卡五维小表 /
 * 运行证据与扬弃小结（TaskReviewCards）/ 产出物（TaskArtifacts）逐一复用既有组件，不改实现。
 */
export default function DetailEvidence({ p }: { p: TaskDetailState }) {
  const task = p.task!;
  const {
    collapseMode, stageEvidenceOpen, memoryInjection, handleDownweightMemory, handleDeleteMemory,
    statusView, completionNotAchieved, completionQuality, goalInfo, delivTotal, outputValidations,
    retrospective, finalizeChecks, acceptanceVisible, acceptanceCheck, acceptanceFromSnapshot,
    acceptanceWaivedCount, waiverByCriterion, setWaiveTarget, setWaiveReason, criteriaDraft,
    setCriteriaDraft, suggestedCriteria, handleSaveCriteria, actionLocked, handleRejudge, ctx,
    runtimeEvidence, showRunEvidence, setShowRunEvidence, digest, digestLineText, delivs,
    delivExhausted, delivMoreBusy, showAccD, drawerOn, claimedArtifacts, artifactsNote,
    handleBackfillArtifacts, backfillBusy, loadMoreDelivs, handlePreviewDeliv, openDeliv, navigate,
  } = p;
  const memBlock = memoryInjection.length > 0 && (
    <div id="stage-memory">
      <TaskMemoryInjectCard
        items={memoryInjection}
        onDownweight={(id) => void handleDownweightMemory(id)}
        onDelete={(id) => void handleDeleteMemory(id)}
      />
    </div>
  );
  return (
    <TaskStageSection id="stage-accept" title="证据" icon={<Check className="w-4 h-4" />} summary="凭什么算完成" defaultOpen={stageOpenFor(collapseMode, 'stage-accept', stageEvidenceOpen)} openKey={collapseMode ?? 'auto'}>
      {memBlock}
      {statusView.flags.isCompleted && (
        <TaskCompletionReport
          report={{ completionNotAchieved: completionNotAchieved, completionQuality: completionQuality, goalInfo: goalInfo, delivTotal: delivTotal, outputValidations: outputValidations, retrospective: retrospective, finalizeChecks: finalizeChecks }}
        />
      )}
      {outputValidations && outputValidations.length > 0 && (
        <TaskValidationCard outputValidations={outputValidations} />
      )}
      {acceptanceVisible && acceptanceCheck && (
        <div>
          <AcceptanceEcho check={acceptanceCheck} />
          <TaskAcceptance
            check={{ acceptanceCheck: acceptanceCheck, acceptanceVisible: acceptanceVisible, acceptanceFromSnapshot: acceptanceFromSnapshot }}
            waiver={{ acceptanceWaivedCount: acceptanceWaivedCount, waiverByCriterion: waiverByCriterion, setWaiveTarget: setWaiveTarget, setWaiveReason: setWaiveReason }}
            draft={{ criteriaDraft: criteriaDraft, setCriteriaDraft: setCriteriaDraft, suggestedCriteria: suggestedCriteria, handleSaveCriteria: handleSaveCriteria }}
            flags={{ task: task, actionLocked: actionLocked }}
            rejudge={{ onRejudge: () => void handleRejudge(task.id), busy: actionLocked }}
          />
        </div>
      )}
      {statusView.flags.isArchived && !acceptanceVisible && (
        <Section padded={false} className="p-4">
          <h4 className="font-medium mb-inline text-lead flex items-center gap-1"><Target className="w-4 h-4 text-ink-mute" />验收标准核对 <span className="text-ink-mute font-normal">· 归档时快照</span></h4>
          <p className="text-xs text-ink-mute">归档时无验收账（该任务被归档前没有落过验收结论）。</p>
        </Section>
      )}
      <div>
        <TaskRubricCard ctx={ctx} />
        {/* zx_20261128_1 片 11：运行证据 / 本次扬弃小结 / 任务复盘 三卡 → `components/task/TaskReviewCards.tsx` */}
        <TaskReviewCards
          evidence={{ runtimeEvidence: runtimeEvidence, showRunEvidence: showRunEvidence, setShowRunEvidence: setShowRunEvidence }}
          digest={{ digest: digest, digestLineText: digestLineText }}
          retro={{ retrospective: retrospective }}
          flags={{ taskStatus: task.status }}
        />
      </div>
      <div id="stage-artifacts" tabIndex={-1}>
        <TaskArtifacts
          currentTaskId={task.id}
          items={delivs}
          total={delivTotal}
          exhausted={delivExhausted}
          moreBusy={delivMoreBusy}
          showAcceptance={showAccD}
          drawerEnabled={drawerOn}
          claimed={claimedArtifacts}
          note={artifactsNote}
          onBackfill={() => void handleBackfillArtifacts()}
          backfillBusy={backfillBusy}
          onLoadMore={loadMoreDelivs}
          onPreview={handlePreviewDeliv}
          onOpenDrawer={(did) => openDeliv(did)}
          onNavigateTask={(tid) => navigate(`/tasks/${tid}`)}
        />
      </div>
    </TaskStageSection>
  );
}