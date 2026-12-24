import type { TaskDetailState } from '../../hooks/useTaskDetailState';
import NextActionBar from '../../components/NextActionBar';
import { TaskScopeEditor } from '../../components/task/TaskScopeEditor';
import { Button } from '../../components/ui';
import { ACTION_ICON, PRIMARY_TONE } from '../../components/task/task-action-visuals';
import { ACTION_LABEL, actionTitle } from '../../lib/task-actions';
// zx_20261223_1 S1：等待时长取唯一格式化真源 `awaitingWaitingText`（列表徽标同引）；60 秒刷新走共用秒针 `useNowTick`。
import { awaitingWaitingText } from '../../../../src/main/core/awaiting-clock.js';
import { useNowTick } from '../../lib/useNowTick';
import { Play, ChevronDown } from 'lucide-react';

/**
 * 首屏动作区（zx_20261221_1 S1 拆块）—— 结论段**之后**、过程段之前：
 * 「动手」条（`stage-wait` 锚点 NextActionBar）/ 岗位经验卡 / 覆盖完成横幅 / 等待回复横幅
 * （含逐条豁免 / 权限编辑）/ 稳定观察横幅 / 主次危三层动作条（`data-task-action-bar`）/ 追加输入内联框。
 */
export default function DetailAction({ p }: { p: TaskDetailState }) {
  const task = p.task!;
  const {
    taskNextAction, statusView, awaitingInput, handleTaskNextAction, pendingLessons, lessonsErr,
    lessonsOk, lessonBusy, decideTaskLesson, navigate, lessonNotice, completionOverride,
    awaitType, AWAIT_TYPE_LABEL, awaitDisplayQ, awaitRecommend, awaitIsApproval, awaitDisplayOpts,
    awaitMulti, awaitPicked, setAwaitPicked, setReplyText, setShowReply, actionLocked, handleDecision,
    loadProject, stabilizingChanges, handleStatus, actionLayout, runTaskAction, showActionMenu,
    setShowActionMenu, showInject, injectText, setInjectText, handleInject,
  } = p;
  // zx_20261223_1 S1：等待区块同一行追加「· 已等 N 分钟」（不新增区块/背景色/选项结构）；asked_at 取 context_json.awaiting_input.asked_at。
  const awaitTick = useNowTick(60_000, awaitingInput);
  const awaitAskedAt = (() => { try { const c = JSON.parse(task.context_json || '{}') as { awaiting_input?: { asked_at?: unknown } }; return String(c.awaiting_input?.asked_at ?? '').trim(); } catch { return ''; } })();
  const awaitAgeText = awaitingInput && awaitAskedAt ? awaitingWaitingText(awaitAskedAt, awaitTick) : '';
  return (
    <>
      <div id="stage-wait" className="mb-3" tabIndex={-1}><NextActionBar action={taskNextAction} onAction={statusView.flags.isPaused && !awaitingInput ? undefined : handleTaskNextAction} /></div>
      {pendingLessons && (lessonsErr !== null || (lessonsOk ? lessonsOk.count > 0 : false)) && (
        <div id="task-lesson-card" className="mb-3 rounded-card border border-accent/25 bg-accent-soft p-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-display text-lead font-semibold text-ink">这次任务沉淀的岗位经验</h4>
            <span className="text-xs text-ink-soft tnum">{lessonsOk ? `${lessonsOk.count} 条待确认` : '读取失败'}</span>
          </div>
          {lessonsErr ? (
            <p className="mt-1 text-xs text-bad">读取失败：{lessonsErr.error}（不当作「没有经验」，可稍后重试）</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {(lessonsOk?.items ?? []).map((l) => (
                <li key={l.id} className="rounded-control border border-line bg-surface p-2">
                  <p className="text-lead leading-relaxed text-ink whitespace-pre-wrap break-words">{l.content}</p>
                  <div className="mt-inline flex flex-wrap items-center gap-2 text-mini text-ink-soft">
                    <span>{l.positionName}</span>
                    {l.reusable
                      ? <span className="rounded-full bg-accent-soft px-inline py-hair text-accent">可迁移</span>
                      : <span className="rounded-full bg-paper px-inline py-hair text-ink-mute">仅本单</span>}
                    <span className="font-mono text-mini">{l.id}</span>
                    <span className="ml-auto flex gap-inline">
                      <Button size="sm" variant="primary" loading={lessonBusy === l.id} onClick={() => void decideTaskLesson(l.id, 'accepted')}>采纳</Button>
                      <Button size="sm" variant="secondary" disabled={lessonBusy === l.id} onClick={() => void decideTaskLesson(l.id, 'rejected')}>忽略</Button>
                      <Button size="sm" variant="ghost" onClick={() => navigate('/positions')}>编辑后再采纳</Button>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {lessonNotice && <p className="mt-inline text-xs text-ink-soft">{lessonNotice}</p>}
        </div>
      )}
      {completionOverride && (
        <div className="mb-3 p-2 bg-accent-soft border border-accent/25 rounded-control text-xs text-accent">
          <span className="font-medium">覆盖完成</span>
          {completionOverride.reason ? `：${completionOverride.reason}` : '：未填覆盖原因'}
          <span className="text-accent">（原验收 {completionOverride.previous_acceptance?.passed_total ?? 0}/{completionOverride.previous_acceptance?.criteria_total ?? 0}，未重判）</span>
        </div>
      )}
      {awaitingInput && <div className="p-3 mb-3 bg-warn-soft border border-warn/30 rounded-control">
        <div className="flex items-start gap-2 flex-wrap"><span className="mt-inline w-2 h-2 rounded-full bg-warn animate-pulse shrink-0" /><span className="text-lead font-medium text-warn shrink-0">等待你的回复</span>{awaitAgeText && <span className="text-mini text-warn/80 shrink-0" data-await-waiting-age>· {awaitAgeText}</span>}{awaitType !== 'ask_user' && <span className="text-micro px-inline py-hair rounded-full bg-warn-soft/70 text-warn">{AWAIT_TYPE_LABEL[awaitType] || awaitType}</span>}</div>
        {awaitDisplayQ && <p className="mt-inline text-lead leading-relaxed text-warn whitespace-pre-wrap break-words">{awaitDisplayQ}</p>}
        {awaitRecommend && <p data-await-recommendation className="mt-inline px-2 py-1 rounded bg-warn-soft/70 text-xs text-warn whitespace-pre-wrap break-words"><span className="font-medium">建议：</span>{awaitRecommend}</p>}
        {!awaitIsApproval && awaitDisplayOpts.length > 0 && (awaitMulti ? (
          <div className="mt-2">
            <ul className="space-y-inline">
              {awaitDisplayOpts.map((o, idx) => (
                <li key={idx}>
                  <label className="flex items-start gap-2 text-xs px-2.5 py-inline rounded-control bg-warn-soft/60 text-warn hover:bg-warn-soft cursor-pointer">
                    <input type="checkbox" data-await-multi-option={idx} checked={awaitPicked.includes(o)} onChange={(e) => setAwaitPicked((prev) => (e.target.checked ? [...prev.filter((x) => x !== o), o] : prev.filter((x) => x !== o)))} className="mt-0.5" />
                    <span className="whitespace-pre-wrap break-words">{o}</span>
                  </label>
                </li>
              ))}
            </ul>
            <button type="button" data-await-multi-confirm onClick={() => { setReplyText(awaitDisplayOpts.filter((o) => awaitPicked.includes(o)).join(' + ')); setShowReply(true); }} disabled={awaitPicked.length === 0 || actionLocked} className="mt-2 text-xs px-2 py-1 bg-warn text-paper rounded hover:bg-warn disabled:opacity-50 disabled:cursor-not-allowed">确认所选（{awaitPicked.length} 项）</button>
          </div>
        ) : (
          <ul className="mt-2 space-y-inline">
            {awaitDisplayOpts.map((o, i) => (<li key={i}><button type="button" onClick={() => { setReplyText(o); setShowReply(true); }} className="w-full text-left text-xs px-2.5 py-inline rounded-control bg-warn-soft/60 text-warn hover:bg-warn hover:text-paper transition-colors whitespace-pre-wrap break-words">{o}</button></li>))}
          </ul>
        ))}
        {awaitIsApproval && <div className="mt-2 flex gap-inline">
          <button type="button" onClick={() => handleDecision(task.id, 'allow')} disabled={actionLocked} className="text-xs px-2 py-1 bg-ok text-paper rounded hover:bg-ok disabled:opacity-50 disabled:cursor-not-allowed">允许</button>
          <button type="button" onClick={() => handleDecision(task.id, 'deny')} disabled={actionLocked} className="text-xs px-2 py-1 bg-surface border border-bad/30 text-bad rounded hover:bg-bad-soft disabled:opacity-50 disabled:cursor-not-allowed">拒绝</button>
        </div>}
        <div className="mt-2"><TaskScopeEditor taskId={task.id} value={task.permission_scope} onSaved={() => loadProject()} /></div>
        <button type="button" onClick={() => { setReplyText(awaitMulti && awaitPicked.length > 0 ? awaitDisplayOpts.filter((o) => awaitPicked.includes(o)).join(' + ') : ''); setShowReply(true); }} disabled={actionLocked} className="mt-2 text-xs px-2 py-1 bg-ok text-paper rounded hover:bg-ok disabled:opacity-50 disabled:cursor-not-allowed">回复并恢复</button>
      </div>}
      {statusView.flags.isStabilizing && <div className="p-2 mb-3 bg-warn-soft border border-warn/30 rounded-control"><div className="flex items-center gap-2"><span className="w-2 h-2 rounded-full bg-warn animate-pulse" /><span className="text-lead text-warn font-medium">稳定观察中（自动操作已停止）</span><span className="text-xs text-warn">{stabilizingChanges > 0 ? `近期状态变更 ${stabilizingChanges} 次，超过冷却阈值——` : ''}任务在短时间内反复改状态，引擎已按「烹小鲜」原则停下手，等人工确认后再继续。它不会自己超时恢复，需要一个明确出口。</span><button onClick={() => handleStatus(task.id, 'pending')} disabled={actionLocked} title="确认无异常，放回队列等下一轮调度自动拉起" className="ml-auto flex items-center gap-1 px-2 py-1 bg-warn text-paper rounded text-xs hover:bg-warn disabled:opacity-50 disabled:cursor-not-allowed"><Play className="w-3 h-3" />确认并放回队列</button></div></div>}
      <div data-task-action-bar className="flex flex-wrap items-center gap-2 mt-3 pt-3 border-t">
        {actionLayout?.primary && (() => {
          const k = actionLayout.primary;
          return (
            <button type="button" data-task-action="primary" onClick={() => runTaskAction(k)} disabled={actionLocked} title={actionTitle(k, task.status)} className={`flex items-center gap-1 px-3 py-1 text-paper rounded text-xs disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap ${PRIMARY_TONE[k] ?? 'bg-accent hover:bg-accent/90'}`}>
              {ACTION_ICON[k]}{ACTION_LABEL[k]}
            </button>
          );
        })()}
        {actionLayout && actionLayout.secondary.length > 0 && (
          <button type="button" onClick={() => setShowActionMenu((v) => !v)} className="flex items-center gap-1 px-3 py-1 bg-paper text-ink-soft rounded text-xs hover:bg-line" title="更多操作：次要动作在折叠内，仍可执行">
            <ChevronDown className={`w-3 h-3 transition-transform ${showActionMenu ? 'rotate-180' : ''}`} />更多操作
          </button>
        )}
        {showActionMenu && actionLayout && (
          <div className="flex flex-wrap items-center gap-2 basis-full pl-1" data-task-action-secondary>
            {actionLayout.secondary.map((k) => (
              <button key={k} type="button" onClick={() => runTaskAction(k)} disabled={actionLocked} title={actionTitle(k, task.status)} className="flex items-center gap-1 px-3 py-1 bg-paper border text-ink-soft rounded text-xs hover:bg-paper disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap">
                {ACTION_ICON[k]}{ACTION_LABEL[k]}
              </button>
            ))}
          </div>
        )}
        {actionLayout && actionLayout.danger.length > 0 && (
          <div className="ml-auto flex items-center gap-2" data-task-action-danger>
            {actionLayout.danger.map((k) => (
              <button key={k} type="button" onClick={() => runTaskAction(k)} disabled={actionLocked} title={actionTitle(k, task.status)} className="flex items-center gap-1 px-3 py-1 bg-bad-soft border border-bad/30 text-bad rounded text-xs hover:bg-bad-soft disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap">
                {ACTION_ICON[k]}{ACTION_LABEL[k]}
              </button>
            ))}
          </div>
        )}
      </div>
      {showInject && (statusView.flags.isRunningNow||statusView.flags.isCompleted) && <div className="flex items-center gap-2 mt-2"><input value={injectText} onChange={(e) => setInjectText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { handleInject(task.id, task.status); } }} className="flex-1 px-2 py-1 border rounded text-xs" placeholder={statusView.flags.isCompleted ? '输入要追加的内容，回车提交（任务重新打开并带此输入继续）' : '输入要注入的提示，回车提交（任务将软中断并带此输入继续）'} /><button onClick={() => handleInject(task.id, task.status)} disabled={!injectText.trim()} className="px-2 py-1 bg-accent text-paper rounded text-xs hover:bg-accent disabled:opacity-50">{statusView.flags.isCompleted ? '继续' : '注入'}</button></div>}
    </>
  );
}