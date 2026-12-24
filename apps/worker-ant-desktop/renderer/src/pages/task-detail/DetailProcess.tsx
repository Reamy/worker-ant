import type { TaskDetailState } from '../../hooks/useTaskDetailState';
import { TaskStageSection } from '../../components/task/TaskStageSection';
import { TaskSubFold } from '../../components/task/TaskSubFold';
import TaskProgress from '../../components/task/TaskProgress';
import { TaskDispatchMeta } from '../../components/task/TaskDispatchMeta';
import { TaskDispatchPreviewCard } from '../../components/task/TaskDispatchPreviewCard';
import { TaskChildrenCard } from '../../components/task/TaskChildrenCard';
import { TaskMilestones } from '../../components/task/TaskMilestones';
import TaskLogs from '../../components/task/TaskLogs';
import TaskBackgroundJobs from '../../components/task/TaskBackgroundJobs';
import { TaskFileStream } from '../../components/task/TaskFileStream';
import { TaskEventTimeline } from '../../components/task/TaskEventTimeline';
import { TaskConversationCard } from '../../components/task/TaskConversationCard';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from '../../components/task/FoldHead';
import { orchestrationLabel, remoteProgressView, remoteReceiptOf, remoteResultNote, remoteAttemptsLabel, selectionReasonOf } from '../../lib/node-view';
import { stageOpenFor } from '../../lib/collapse-mode';
import { History, AlertTriangle } from 'lucide-react';

/**
 * 过程段（`stage-exec`）——「怎么来的」（zx_20261221_1 S1 拆块）。
 *
 * 复用既有 `components/task/*`（TaskProgress / TaskDispatchMeta / TaskChildrenCard / TaskMilestones /
 * TaskLogs / TaskBackgroundJobs / TaskFileStream / TaskEventTimeline / TaskConversationCard），**只迁移引用不改实现**。
 * `stage-milestones` 锚点仍在段内（TaskMilestones 外层 div）。
 */
export default function DetailProcess({ p }: { p: TaskDetailState }) {
  const task = p.task!;
  const {
    collapseMode, stageProcessOpen, streamingReasoning, showThinking, setShowThinking, thinkingSince,
    thinkingSec, streamingText, streamingTool, liveStatus, liveToolNames, liveWaterPct, liveBias,
    taskEstimate, hbFresh, heartbeat, dispatchDecision, dispatchView, dispatchPreview, remoteNameOf,
    ctx, loadProject, selfRemote, selfRemotePulled, selfRemoteProgress, signalStream, statusView,
    goalInfo, handleInjectDirect, familyChildren, familyRows, familyDigest, famProgress, childProg,
    stepStream, childStatus, childResume, childArchive, openRemote, setOpenRemote, navigate,
    toggleChildCollapse, syncFamilyMilestones, digestLineText, ACCEPTANCE_SOURCE_LABEL,
    planMilestones, projPlans, setMilestone, bindLanding, createImplTask, startAllImplTasks,
    batchBusy, batchProgress, createMsg, createMsgTone, linkPlan, rescanBusy, rescanMsg,
    rescanPlanMilestones, schemeDocStale, executingNow, pauseReasonCode, fileStream, fileTotal,
    events, showEvents, setShowEvents, convs, convTotal, convExhausted, convMoreBusy, showConvs,
    setShowConvs, loadMoreConvs,
  } = p;
  return (
    <TaskStageSection id="stage-exec" title="过程" icon={<History className="w-4 h-4" />} summary="怎么来的" defaultOpen={stageOpenFor(collapseMode, 'stage-exec', stageProcessOpen)} openKey={collapseMode ?? 'auto'}>
      <TaskProgress
        status={task.status}
        streamingReasoning={streamingReasoning}
        showThinking={showThinking}
        onToggleThinking={() => setShowThinking(!showThinking)}
        thinkingSince={thinkingSince}
        thinkingSec={thinkingSec}
        streamingText={streamingText} streamingTool={streamingTool}
        liveStatus={liveStatus}
        liveToolNames={liveToolNames}
        liveWaterPct={liveWaterPct}
        liveBias={liveBias}
        estimate={taskEstimate ? { tokens: taskEstimate.tokens, steps: taskEstimate.steps } : null}
        heartbeatFresh={hbFresh}
        heartbeat={heartbeat}
      />
      <TaskSubFold title="执行明细" hint="派发/子任务/里程碑/日志/文件/事件/对话" summary="每类块仍可单独折叠">
        <TaskDispatchMeta dispatch={{ dispatchDecision: dispatchDecision, dispatchView: dispatchView, dispatchPreview: dispatchPreview }} remoteNameOf={remoteNameOf} remoteArtifacts={(ctx as { remote_artifacts?: unknown }).remote_artifacts} />
        <TaskDispatchPreviewCard taskId={task.id} remoteNameOf={remoteNameOf} onReload={loadProject} />
        {/* 本任务自身的外派状态 + 远端进度（与子任务徽标同一套措辞）。 */}
        {selfRemote.nodeId && (
          <div className="mt-2 flex flex-wrap items-center gap-inline text-mini" title="远端进度只在读回时抄；超 120s 未更新即标「可能失联」">
            <span className="font-medium text-ink-soft">协同运行</span>
            <span className="px-inline py-hair rounded-full font-medium bg-accent-soft text-accent">
              {orchestrationLabel({ nodeId: selfRemote.nodeId }, task.status, remoteNameOf)}
            </span>
            {selfRemote.requestId && !selfRemote.resultAt && (() => {
              if (!selfRemotePulled) return <span className="px-inline py-hair rounded bg-paper text-ink-mute">远端进度：尚未读回</span>;
              const pv = remoteProgressView(selfRemoteProgress, Date.now());
              if (!pv) return <span className="px-inline py-hair rounded bg-paper text-ink-mute">对方尚未上报进度</span>;
              return (
                <>
                  <span className={`px-inline py-hair rounded ${pv.stale ? 'bg-warn-soft text-warn' : 'bg-accent-soft text-accent'}`}>
                    {pv.stepText} · {pv.ago}{pv.stale ? ' · 可能失联' : ''}
                  </span>
                  {pv.note && <span className="px-inline py-hair rounded bg-paper text-ink-mute truncate max-w-[24rem]" title={pv.note}>{pv.note}</span>}
                </>
              );
            })()}
          </div>
        )}
        {/* 执行健康度（目标偏离/失败风险/复杂度升级/早停实时信号）。 */}
        {signalStream.length > 0 && (
          <details className={FOLD_DETAILS_CLASS}>
            <summary className={FOLD_SUMMARY_CLASS}>
              <FoldHead><AlertTriangle className="w-4 h-4 text-warn" />执行健康度 ({signalStream.length})</FoldHead>
            </summary>
            <div className="px-4 pb-4 space-y-inline max-h-60 overflow-y-auto">
              {signalStream.map((s, i) => {
                const isDeviation = s.type === 'task.goal_deviation';
                const sigType = String(s.signalType || '');
                const level = String(s.level || '');
                const label = isDeviation ? '目标偏离' : sigType === 'risk' ? (level === 'high' ? '失败风险' : '风险提示') : sigType === 'complexity' ? '复杂度升级' : sigType === 'sufficiency' ? '早停提示' : sigType;
                const colorCls = isDeviation || level === 'high' ? 'border-bad/30 bg-bad-soft text-bad' : level === 'medium' ? 'border-warn/30 bg-warn-soft text-warn' : 'border-line bg-paper text-ink-soft';
                const msg = String(s.message || s.reason || '');
                return (
                  <div key={i} className={`border-l-2 pl-3 py-1 ${colorCls}`}>
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-medium shrink-0">{label}</span>
                      {msg && <span className="truncate flex-1" title={msg}>{msg.slice(0, 160)}</span>}
                      {isDeviation && statusView.flags.isRunningNow && <button onClick={() => handleInjectDirect(task.id, `请回正聚焦核心目标：${goalInfo?.goal || ''}。偏离原因：${msg}，请立即纠正方向。`)} className="shrink-0 px-2 py-hair bg-bad text-paper rounded text-micro hover:bg-bad" title="软中断当前执行并注入回正指令">一键回正</button>}
                    </div>
                  </div>
                );
              })}
            </div>
          </details>
        )}
        {/* C2 (2026-09-04): 子任务族验收（全子状态/质量/token/结论） */}
        {familyChildren.length>0 && (
          <TaskChildrenCard
            children={{ familyChildren: familyChildren, familyRows: familyRows, familyDigest: familyDigest, famProgress: famProgress }}
            live={{ childProg: childProg, stepStream: stepStream, childStatus: childStatus, childResume: childResume, childArchive: childArchive }}
            remote={{ openRemote: openRemote, setOpenRemote: setOpenRemote, remoteNameOf: remoteNameOf, remoteReceiptOf, remoteResultNote, remoteAttemptsLabel, orchestrationLabel }}
            actions={{ navigate: navigate, toggleChildCollapse: toggleChildCollapse, syncFamilyMilestones: syncFamilyMilestones, selectionReasonOf, digestLineText: digestLineText, ACCEPTANCE_SOURCE_LABEL: ACCEPTANCE_SOURCE_LABEL }}
          />
        )}
        <div id="stage-milestones" tabIndex={-1}>
          <TaskMilestones
            board={{ planMilestones: planMilestones, projPlans: projPlans }}
            actions={{ setMilestone, bindLanding, createImplTask, startAllImplTasks, batchBusy, batchProgress, createMsg, createMsgTone }}
            link={{ task, linkPlan: linkPlan, rescanBusy: rescanBusy, rescanMsg: rescanMsg, rescanPlanMilestones: rescanPlanMilestones, schemeDocStale: schemeDocStale }}
          />
        </div>
        <TaskLogs stepStream={stepStream} executingNow={executingNow} />
        <TaskBackgroundJobs taskId={task.id} status={task.status} pauseReason={pauseReasonCode} />
        <TaskFileStream fileStream={fileStream} fileTotal={fileTotal} executingNow={executingNow} />
        <TaskEventTimeline events={events} show={showEvents} onToggle={() => setShowEvents((v) => !v)} />
        <TaskConversationCard
          list={{ convs, convTotal, convExhausted, convMoreBusy }}
          fold={{ showConvs, setShowConvs }}
          actions={{ loadMoreConvs }}
        />
      </TaskSubFold>
    </TaskStageSection>
  );
}