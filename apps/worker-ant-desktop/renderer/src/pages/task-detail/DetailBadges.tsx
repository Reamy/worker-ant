import type { TaskDetailState } from '../../hooks/useTaskDetailState';
import { formatTokens, budgetToneOf } from '../../lib/format';
import { History, AlertTriangle } from 'lucide-react';

/**
 * 结论段段头的徽标区（zx_20261221_1 S1：从 2765 行单体里拆出，原 2221 行单行 10883 字符 → 多行）。
 *
 * 不变量：本块只**摆徽标**，不新立判据——每个徽标的取值/词表/锚点（首屏徽标锚点 /
 * 水位徽标锚点 / `title` 文案）都逐字沿用既有真源，仅为拆散超长行而改写布局。
 * 标题行默认徽标清单（TITLE_ROW_BADGES）的上界纪律仍由 `useTaskDetailState` 的常量承担。
 */
export default function DetailBadges({ p }: { p: TaskDetailState }) {
  const task = p.task!;
  const {
    statusView, archivedSnap, copyTaskId, showEvidence, ctx, positionView, positionSuggestionApi,
    ownMs, modelDowngrade, modelSelection, execBadgeView, execLine, execState, submitting,
    actionCooldown, handleReleaseAndRequeue, acceptanceFailed, acceptanceCheck, acceptanceWaivedCount,
    archetypeLabel, archetypeSourceLabel, archetypeReason, archetypeSource, deferredItems,
    childrenAfterCompletion, setShowContext, setShowEvidence, taskEstimate, PRIORITY_LABEL,
    completionQuality, completionVia, completionNotAchieved, denialSummary, estBiasPct,
    stepsLedger, autoCompletedNoOutput, delivTotal, retiredCount, budgetWater, execView, liveWaste,
    effBudgetTok, acceptancePreflightWarn, runBuild, staleRunBuild, engineBuildInfo, navigate,
  } = p;
  const snapshotActive = statusView.flags.isArchived && !!archivedSnap;
  return (
    <div className="flex items-start justify-between mb-3">
      <div>
        <div className="flex items-center gap-2 mb-1 flex-wrap">
          <button type="button" onClick={(e) => { e.stopPropagation(); void copyTaskId(task.id); }} title={`任务 ID：${task.id}（点击复制完整 ID）`} className="font-mono text-micro text-ink-mute hover:text-accent shrink-0">{task.id.slice(0, 8)}</button>
          <button aria-label="该任务活动时间线" type="button" onClick={(e) => { e.stopPropagation(); navigate(`/activity?obj=${task.id}`); }} title="该任务活动时间线" className="shrink-0 p-0.5 text-ink-mute hover:text-accent"><History className="w-4 h-4" /></button>
          {showEvidence && ctx.verification_fix ? (
            <button type="button" onClick={(e) => { e.stopPropagation(); const src = String(ctx.verification_fix_of || ''); if (src) navigate(`/tasks/${src}`); }} title={ctx.verification_fix_of_title ? `引擎验收发现问题后自动立项的修复任务——修复自：${String(ctx.verification_fix_of_title)}（点击跳到来源任务）` : '引擎验收发现问题后自动立项的修复任务（来源任务标题未记录）'} className="shrink-0 text-micro px-inline py-hair rounded-full border border-accent/30 bg-accent-soft text-accent hover:bg-accent-soft">修复自：{ctx.verification_fix_of_title ? `${String(ctx.verification_fix_of_title).slice(0, 18)}${String(ctx.verification_fix_of_title).length > 18 ? '…' : ''}` : String(ctx.verification_fix_of || '').slice(0, 8)}</button>
          ) : null}
          {showEvidence && (positionView ? (positionView.missing ? <span title={`原指派岗位 ${positionView.id} 已被删除——执行时不注入岗位知识与经验`} className="shrink-0 text-micro px-inline py-hair rounded-full border border-bad/30 bg-bad-soft text-bad">岗位：已删除</span> : <span title={positionView.enabled ? `指派岗位：${positionView.name}${positionSuggestionApi.matchSourceLabel ? ` · ${positionSuggestionApi.matchSourceLabel}` : ''}` : '岗位已停用——执行时不注入岗位知识与经验，重新启用后恢复'} className={`shrink-0 text-micro px-inline py-hair rounded-full border ${positionView.enabled ? 'border-ok/30 bg-ok-soft text-ok' : 'border-line-strong bg-paper text-ink-mute'}`}>岗位：{positionView.name}{positionView.enabled ? '' : '（已停用）'}</span>) : <span title="该任务未指派岗位——执行时不注入岗位知识与经验" className="shrink-0 text-micro px-inline py-hair rounded-full border border-dashed border-line-strong bg-surface text-ink-mute">未指派岗位</span>)}
          {showEvidence && ownMs[0] ? <button type="button" onClick={(e) => { e.stopPropagation(); navigate(`/tasks/${String(ownMs[0].plan_task_id)}`); }} className="text-micro px-inline py-hair rounded bg-ok-soft text-ok hover:bg-ok-soft shrink-0" title={`所属方案里程碑 ${ownMs[0].milestone}：${ownMs[0].status}`}>方案 {ownMs[0].milestone}: {ownMs[0].status === 'done' ? '已落地' : ownMs[0].status === 'doing' ? '进行中' : '待实施'}</button> : null}
          {showEvidence && modelDowngrade && (<span data-first-screen-badge="model-downgraded" title={modelDowngrade.title} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn font-medium">⚠ {modelDowngrade.label}：{modelDowngrade.requested} → {modelDowngrade.actual}</span>)}
          {execBadgeView && !statusView.flags.isPaused && <span data-first-screen-badge="exec" title={`执行态由引擎按「状态词 + 是否有真执行体 + 排队作业」派生${execState?.reason ? `：${execState.reason}` : ''}`} className={`cursor-help text-micro px-inline py-hair rounded-full border font-medium ${execBadgeView.tone}`}>{execBadgeView.label}</span>}
          {showEvidence && execLine && !statusView.flags.isPaused && <span className="text-mini text-ink-mute">{execLine}</span>}
          {execState?.state === 'ghost' && <button type="button" disabled={submitting || actionCooldown} onClick={() => void handleReleaseAndRequeue(task.id)} title="状态写着在跑、实则无执行体——先真断再放回待执行队列" className="text-micro px-inline py-hair rounded border border-bad/30 bg-surface text-bad hover:bg-bad-soft disabled:opacity-50">释放并重排</button>}
          {acceptanceFailed && <span data-first-screen-badge="acceptance-failed" title={`账上验收有 ${(acceptanceCheck!.failed ?? []).filter(f => (f as { waived?: boolean }).waived !== true).length} 条判据未达成（共 ${acceptanceCheck!.criteria_total ?? 0} 条）——「已完成」不等于「已验收」，详见下方验收块`} className="cursor-help text-micro px-inline py-hair rounded-full border border-bad/30 bg-bad-soft text-bad font-medium">✗ 验收 {(acceptanceCheck!.failed ?? []).filter(f => (f as { waived?: boolean }).waived !== true).length} 条未达</span>}
          {acceptanceWaivedCount > 0 && <span data-first-screen-badge="acceptance-waived" title={`用户已逐条豁免 ${acceptanceWaivedCount} 条未达验收（理由见下方验收块）`} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn font-medium">⚑ 豁免 {acceptanceWaivedCount} 条</span>}
          {showEvidence && archetypeLabel && <span className="text-xs px-inline py-hair rounded bg-accent-soft text-accent cursor-help" title={[`形态：${archetypeLabel}`, archetypeSourceLabel && `来源：${archetypeSourceLabel}`, archetypeReason && `依据：${archetypeReason}`].filter(Boolean).join('\n')}>形态：{archetypeLabel}{archetypeSourceLabel ? ` · ${archetypeSourceLabel}` : ''}</span>}
          {showEvidence && deferredItems.length > 0 && <span title={deferredItems.map((s, i) => `${i + 1}. ${s}`).join('\n')} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn font-medium">未落地 {deferredItems.length} 条</span>}
          {showEvidence && childrenAfterCompletion > 0 && <span title={`父任务已完成；这 ${childrenAfterCompletion} 个子任务在父任务完成之后才创建——父的验收结论不会因此重算`} className="cursor-help text-micro px-inline py-hair rounded-full border border-line-strong bg-paper text-ink-soft font-medium">后补子任务 {childrenAfterCompletion} 个 · 父结论未重算</span>}
          {showEvidence && archetypeSource === 'fallback' && (statusView.flags.isPaused || statusView.flags.isFailed) && <span className="text-mini px-inline py-hair rounded bg-warn-soft text-warn">形态由长度兜底判定，可能偏窄<button type="button" onClick={() => setShowContext(true)} className="ml-1 underline text-accent">切换任务形态</button><span className="text-warn/80">（仅影响后续运行，不改历史账）</span></span>}
          <button type="button" onClick={() => setShowEvidence(v => !v)} className="text-micro px-inline py-hair rounded-full border border-line bg-paper text-ink-soft hover:text-accent" title="证据类徽标：预估/优先级/质量/目标/拒绝/步数/预算/成本">{showEvidence ? '证据收起' : '证据展开'}</button>
          {showEvidence && (<>
            {taskEstimate?.basedOn ? <span title={taskEstimate.basedOn < 3 ? `样本不足（${taskEstimate.basedOn}），预估仅供参考` : `基于 ${taskEstimate.basedOn} 个相似历史任务预估`} className="text-xs px-inline py-hair rounded-full bg-accent-soft text-accent">预估 {formatTokens(taskEstimate.tokens)} / {taskEstimate.steps}步{taskEstimate.basedOn < 3 ? '（样本不足）' : ''}</span> : null}
            {PRIORITY_LABEL[task.priority] && <span className="text-xs text-warn font-medium">{PRIORITY_LABEL[task.priority]}</span>}
            {completionQuality && <span title={(snapshotActive ? '归档时快照 · ' : '') + (completionQuality.feedback || '') + (completionVia === 'finalize_task' ? ' · 自评（引擎六维复算另记 engine_quality）' : '')} className={`cursor-help text-xs px-inline py-hair rounded-full font-medium ${(completionQuality.score || 0) >= 80 ? 'bg-ok-soft text-ok' : (completionQuality.score || 0) >= 60 ? 'bg-warn-soft text-warn' : (completionQuality.score || 0) >= 40 ? 'bg-warn-soft text-warn' : 'bg-bad-soft text-bad'}`}>★{completionQuality.score}分{completionVia === 'finalize_task' ? '（自评）' : ''}</span>}
            {completionNotAchieved && <span title="分数是收口质量分，不等于目标达成（goal_achieved=false 或 [过早结束]）" className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn font-medium">{((completionQuality?.goal_evidence === 'acceptance_passed' || completionQuality?.goal_evidence === 'acceptance_passed_with_waivers') && completionQuality?.premature === true) ? '验收已过·被迫收尾' : '目标未达成'}</span>}
            {denialSummary && Number(denialSummary.total) > 0 && <span title={`本轮工具被拒 ${denialSummary.total} 次：${Object.entries(denialSummary.byKind || {}).map(([k, n]) => `${k} ${n}`).join(' / ')}`} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn">工具拒绝 {denialSummary.total} 次</span>}
            {liveWaste && liveWaste.wastedSteps > 0 && !statusView.flags.isCompleted && <span title={`执行期实时浪费：拒绝 ${liveWaste.denied} 次、合计浪费 ${liveWaste.wastedSteps} 步（${liveWaste.wastedRate != null ? `${Math.round(liveWaste.wastedRate * 100)}%` : '比例未知'}）。收口后以完成效率账为准`} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn">浪费 {liveWaste.wastedSteps} 步（{liveWaste.wastedRate != null ? `${Math.round(liveWaste.wastedRate * 100)}%` : '?'}）· 进行中</span>}
            {estBiasPct != null && estBiasPct >= 100 && <span title={`实际用量 vs 开工预估（自评）：偏差 +${Math.round(estBiasPct)}%——预估仅供参考`} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn">预估偏差 +{Math.round(estBiasPct)}%</span>}
            {stepsLedger && <span title={`本轮步数 ${stepsLedger.used}${stepsLedger.estimate ? `（估算 ${stepsLedger.estimate}）` : ''}${stepsLedger.grants ? `，续额 ${stepsLedger.grants} 次` : ''}`} className="cursor-help text-micro px-inline py-hair rounded-full border border-line bg-paper text-ink-soft">步数 {stepsLedger.used}{stepsLedger.estimate ? `/${stepsLedger.estimate}` : ''}</span>}
            {autoCompletedNoOutput && <span title="该任务被直接标记完成但未产出真实成果（update_task_status 工具），未经 finalize 成果门禁——请人工复核" className="cursor-help text-micro px-inline py-hair rounded-full border border-bad/30 bg-bad-soft text-bad font-medium">⚠ 未达成果门禁</span>}
            {statusView.flags.isCompleted && delivTotal === 0 && retiredCount > 0 && <span title={`当前没有在册成果；旧成果可能在重试时被软退休（文件保留）。已退休 ${retiredCount} 个。`} className="cursor-help text-micro px-inline py-hair rounded-full border border-warn/30 bg-warn-soft text-warn font-medium">⚠ 当前无成果（退休 {retiredCount}）</span>}
            {budgetWater.waterPct != null && <span data-budget-water="1" title={`预算水位：已用 ${formatTokens(execView.tokensUsed)} / 上限 ${formatTokens(effBudgetTok)}${execView.live ? '（运行中实时）' : ''} · 本次 ${execView.stepsUsed} 步 · 累计调用 ${execView.callsTotal} 次${execView.runsTotal > 1 ? ` / 重跑 ${execView.runsTotal} 次` : ''}`} className={`text-xs px-inline py-hair rounded-full ${budgetToneOf(budgetWater.waterPct)}`}>水位 {Math.round(budgetWater.waterPct * 100)}% · {execView.stepsUsed} 步{execView.live ? ' · 运行中' : ''}</span>}
          </>)}
        </div>
        {acceptancePreflightWarn && (
          <div className="mt-1 flex items-start gap-inline rounded border border-warn/30 bg-warn-soft px-2 py-1 text-mini text-warn">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-hair" />
            <span>
              验收口径可能不可满足：{acceptancePreflightWarn.reason}
              可在「任务管理」行尾铅笔修改验收标准；验收基线事实在「项目详情 → 验收基线事实」维护。
            </span>
          </div>
        )}
        {runBuild && (
          <p className={`mt-1 text-mini ${staleRunBuild ? 'text-warn' : 'text-ink-mute'}`}>
            引擎 {runBuild}
            {staleRunBuild ? `（旧引擎；当前源码 ${engineBuildInfo?.sourceBuild ?? '未知'}，重启桌面后新任务生效）` : ''}
          </p>
        )}
      </div>
    </div>
  );
}