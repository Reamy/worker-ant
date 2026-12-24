/**
 * 任务详情页（zx_20261221_1 S1 扁平化重构后的**壳**）。
 *
 * 原 2765 行单体 → ≤400 行壳：全部状态/事件归约/动作下沉到 `hooks/useTaskDetailState`，
 * 四段 + 首屏动作区拆到 `pages/task-detail/*.tsx`（组件名 `Detail*`，避开既有名为 TaskHeader 的组件）。
 * 本壳只做：任务加载守卫、顶栏、四段时间轴导航、区块编排与五个既有弹窗。
 *
 * 不变量：8 枚 `stage-*` 锚点分落各区块（budget/wait 在 DetailHeadline/DetailAction，
 * conclusion/exec/accept/close 分属四段，milestones/artifacts 在过程/证据段内）；`TaskStageNav` 仍在本壳；
 * `collapseMode` 两档与 `scrollTop` 恢复由 `useTaskDetailState` 承担。
 */
import { useTaskDetailState } from '../hooks/useTaskDetailState';
import TaskStageNav from '../components/task/TaskStageNav';
import { COLLAPSE_MODE_OPTIONS, isModePressed } from '../lib/collapse-mode';
import DetailHeadline from './task-detail/DetailHeadline';
import DetailAction from './task-detail/DetailAction';
import DetailConclusion from './task-detail/DetailConclusion';
import DetailProcess from './task-detail/DetailProcess';
import DetailEvidence from './task-detail/DetailEvidence';
import DetailClose from './task-detail/DetailClose';
import MarkdownSubset from '../lib/markdown-subset';
import Portal from '../components/Portal';
import { ModelRecommendField } from '../components/task/ModelRecommendField';
import { AcceptanceWaiveDialog } from '../components/task/AcceptanceWaiveDialog';
import { statusText, TASK_STATUS_LABEL } from '../lib/status-view';
import { Section, SkeletonText } from '../components/ui';
import { ArrowLeft, RefreshCw, Plus, GitBranch, AlertTriangle, X, Minimize2, Maximize2 } from 'lucide-react';

export default function TaskDetailPage() {
  const p = useTaskDetailState();
  const {
    loading, task: selectedTask, error, navigate, loadProject, archivePrompt, setArchivePrompt,
    confirmArchivePrompt, projectName, taskList, selectTask, reloadPlanMilestones, collapseMode,
    setCollapseMode, createCtx, setCreateCtx, newTask, setNewTask, showCreate, setShowCreate,
    newTaskModel, setNewTaskModel, suggestedPositions, pickedPositionId, setPickedPositionId,
    posOptions, createSuggestions, adoptCreateCriteria, linkOnZ, projPlans, creating, handleCreate,
    showReply, setShowReply, awaitMulti, replyText, setReplyText, actionLocked, handleReply,
    waiveTarget, setWaiveTarget, waiveReason, setWaiveReason, handleWaiveAcceptance,
    acceptanceCheck, delivPreview, delivPreviewFull, setDelivPreviewFull, closeDelivPreview,
    isPreviewType, actionMsg, setActionMsg,
  } = p;

  if (loading) {
    return <Section padded={false} className="p-6"><SkeletonText lines={5} /></Section>;
  }
  if (!selectedTask) {
    return (
      <Section padded={false} className="p-10 text-center">
        <p className="text-lead mb-gap">选择任务查看详情</p>
        <p className="text-ink-mute mb-3">任务不存在或已删除（可能来自过期通知）</p>
        {error && <p className="text-bad text-xs mb-3 break-words">{error}</p>}
        <div className="flex items-center justify-center gap-2">
          <button onClick={() => navigate('/tasks')} className="px-4 py-2 border border-line text-ink-soft rounded-control text-lead hover:bg-paper">返回任务列表</button>
          <button onClick={() => void loadProject()} className="px-4 py-2 bg-accent text-paper rounded-control text-lead hover:bg-accent/90">重试</button>
        </div>
      </Section>
    );
  }
  const t = selectedTask;

  return (
    <div>
      {/* 归档理由内嵌输入（替代 window.prompt）——顶层归档与子任务「放弃」共用一块 */}
      {archivePrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true">
          <div className="bg-surface rounded-card shadow-raise w-full max-w-md p-4 space-y-3">
            <p className="text-lead font-medium">归档须写明放弃理由</p>
            <p className="text-xs text-ink-mute">该子任务停在「验收未判 / 验收失败」。理由会显示在任务详情里，供之后回看。</p>
            <textarea
              autoFocus
              rows={3}
              value={archivePrompt.reason}
              onChange={(e) => setArchivePrompt((pr) => (pr ? { ...pr, reason: e.target.value } : pr))}
              placeholder="例如：判据与任务目标无关，已由人工新开任务重做"
              className="w-full border rounded-control p-2 text-lead resize-none focus:outline-none focus:ring-2 focus:ring-accent/30"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setArchivePrompt(null)} className="px-3 py-inline text-lead border rounded-control text-ink-soft hover:bg-paper">取消</button>
              <button type="button" onClick={() => void confirmArchivePrompt()} disabled={!archivePrompt.reason.trim()} className="px-3 py-inline text-lead bg-accent text-paper rounded-control hover:bg-accent/90 disabled:opacity-50">确认归档</button>
            </div>
          </div>
        </div>
      )}
      {/* 顶栏：返回 / 项目名 / 任务数 / 刷新 / 折叠档位 / 新建子任务 */}
      <div className="flex items-center gap-3 mb-6">
        <button aria-label="返回" onClick={() => navigate('/tasks')} className="p-1 hover:bg-paper rounded"><ArrowLeft className="w-5 h-5" /></button>
        <h2 className="font-display text-lead font-semibold">{projectName}</h2>
        <span className="text-lead text-ink-mute">· {taskList.length} 个任务</span>
        <div className="flex-1" />
        <button aria-label="刷新" onClick={() => { void (async () => { await loadProject(); if (t?.id) await selectTask(t.id); reloadPlanMilestones(); })(); }} title="刷新任务与方案里程碑" className="p-1.5 hover:bg-paper rounded"><RefreshCw className="w-4 h-4" /></button>
        <div role="group" aria-label="展开档：仅看结论 / 展开全部" className="flex items-center rounded-control border overflow-hidden">
          {COLLAPSE_MODE_OPTIONS.map((opt) => {
            const pressed = isModePressed(collapseMode, opt.mode);
            return (
              <button
                key={opt.mode}
                type="button"
                aria-pressed={pressed}
                title={pressed ? `${opt.hint}（再点一次恢复按状态展开）` : opt.hint}
                onClick={() => setCollapseMode(pressed ? null : opt.mode)}
                className={`px-2 py-inline text-micro whitespace-nowrap ${pressed ? 'bg-accent text-paper' : 'bg-surface text-ink-soft hover:bg-paper'}`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <button onClick={() => { setCreateCtx({ mode: 'child' }); setNewTask({ title: '', description: '', acceptance_criteria: '', planTaskId: '', deadlineAt: '', permissionScope: '', deliverableFormat: '' }); setShowCreate(true); }} title="为当前任务新建子任务" className="flex items-center gap-1 px-3 py-inline bg-accent text-paper rounded-control text-lead hover:bg-accent/90"><Plus className="w-3.5 h-3.5" />新建子任务</button>
      </div>
      {error && <p className="text-bad text-lead mb-4">{error}</p>}
      {actionMsg && (
        <div className="flex items-center gap-2 mb-4 px-3 py-2 bg-warn-soft border border-warn/30 rounded-control text-lead text-warn">
          <AlertTriangle className="w-4 h-4 shrink-0 text-warn" />
          <span className="flex-1">{actionMsg}</span>
          <button aria-label="关闭" type="button" onClick={() => setActionMsg('')} className="text-warn hover:text-warn"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* 任务详情：S11 四段时间轴导航 + 扁平化区块编排 */}
      <div className="space-y-4">
        <TaskStageNav />
        <>
          <DetailHeadline p={p} />
          <DetailConclusion p={p} />
          <DetailAction p={p} />
          <DetailProcess p={p} />
          <DetailEvidence p={p} />
          <DetailClose p={p} />
        </>
      </div>

      {/* 建单弹窗：新建子任务 / 以原题面新建 */}
      {showCreate && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setShowCreate(false)}>
          <div className="bg-surface rounded-card shadow-raise p-6 w-full max-w-3xl max-h-[88vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-display text-lead font-semibold mb-gap">{createCtx.mode === 'archive' ? '以原题面新建' : '新建子任务'}</h3>
            <ModelRecommendField title={newTask.title} description={newTask.description} value={newTaskModel} onChange={setNewTaskModel} />
            {createCtx.mode === 'archive'
              ? <div className="flex items-center gap-2 px-3 py-2 bg-accent-soft rounded"><GitBranch className="w-3.5 h-3.5 text-accent" /><span className="text-xs text-accent">原父级：{createCtx.parentTitle || '（项目根级）'} · 取自归档任务「{t?.title || ''}」，原任务仍为已归档</span></div>
              : <div className="flex items-center gap-2 px-3 py-2 bg-accent-soft rounded"><GitBranch className="w-3.5 h-3.5 text-accent" /><span className="text-xs text-accent">父任务（当前）：{t?.title || ''}</span></div>}
            <div className="space-y-3">
              <div><label className="block text-lead font-medium mb-1">标题*</label><input value={newTask.title} onChange={(e) => setNewTask({ ...newTask, title: e.target.value })} className="w-full px-3 py-2 border rounded-control text-lead focus:outline-none focus:ring-2 focus:ring-accent" placeholder="子任务标题" /></div>
              <div><label className="block text-lead font-medium mb-1">描述</label><textarea value={newTask.description} onChange={(e) => setNewTask({ ...newTask, description: e.target.value })} className="w-full px-3 py-2 border rounded-control text-lead focus:outline-none focus:ring-2 focus:ring-accent leading-relaxed resize-y" rows={7} /></div>
              {suggestedPositions.length > 0 && <div className="rounded-control border border-accent/30 bg-accent-soft/50 px-3 py-2"><p className="text-xs text-accent">建议岗位（只建议，不自动指派）</p><div className="mt-inline flex flex-wrap gap-inline">{suggestedPositions.map((s) => <button key={s.positionId} type="button" onClick={() => setPickedPositionId(s.positionId)} title={s.reason} className={`text-xs px-2 py-1 rounded border ${pickedPositionId === s.positionId ? 'border-accent/30 bg-accent text-paper' : 'border-accent/30 text-accent hover:bg-accent-soft'}`}>{s.name}{s.matched.length > 0 ? ` · ${s.matched.slice(0, 3).join('、')}` : ''}</button>)}</div></div>}
              {pickedPositionId && <div className="flex items-center gap-2 rounded-control border border-ok/30 bg-ok-soft/50 px-3 py-2 text-xs text-ok"><span>已选岗位：{suggestedPositions.find((s) => s.positionId === pickedPositionId)?.name ?? posOptions.find((x) => x.id === pickedPositionId)?.name ?? '已选'}</span><button type="button" onClick={() => setPickedPositionId('')} className="px-2 py-hair rounded border border-ok/30 text-ok hover:bg-ok-soft">取消</button></div>}
              <div><label className="block text-lead font-medium mb-1">验收标准</label><textarea value={newTask.acceptance_criteria} onChange={(e) => setNewTask({ ...newTask, acceptance_criteria: e.target.value })} className="w-full px-3 py-2 border rounded-control text-lead focus:outline-none focus:ring-2 focus:ring-accent leading-relaxed resize-y" rows={5} placeholder="完成标准（可选，finalize 前会逐条核对）" />
                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div><label className="block text-xs text-ink-mute mb-1">截止时间（契约）</label><input value={newTask.deadlineAt} onChange={(e) => setNewTask({ ...newTask, deadlineAt: e.target.value })} placeholder="如 2026-12-31 18:00" className="w-full px-2 py-inline border rounded-control text-xs" /></div>
                  <div><label className="block text-xs text-ink-mute mb-1">权限边界（契约）</label><input value={newTask.permissionScope} onChange={(e) => setNewTask({ ...newTask, permissionScope: e.target.value })} placeholder="仅读 / 仅方案 / 可写" className="w-full px-2 py-inline border rounded-control text-xs" /></div>
                  <div><label className="block text-xs text-ink-mute mb-1">产出格式（契约）</label><input value={newTask.deliverableFormat} onChange={(e) => setNewTask({ ...newTask, deliverableFormat: e.target.value })} placeholder="如 Markdown 报告 / diff" className="w-full px-2 py-inline border rounded-control text-xs" /></div>
                </div>
                {createSuggestions.length > 0 && <div className="mt-2 rounded-control border border-accent/30 bg-accent-soft/50 px-3 py-2"><div className="flex items-center justify-between gap-2"><span className="text-xs text-accent">判据候选（点击「采用」才写入；不采用则照常记为未设验收标准）</span><button type="button" onClick={() => adoptCreateCriteria(createSuggestions)} className="shrink-0 text-xs px-2 py-hair rounded bg-accent text-paper hover:bg-accent">全部采用</button></div><ul className="mt-inline space-y-1">{createSuggestions.map((c) => <li key={c} className="flex items-center gap-2 text-xs text-accent"><span className="flex-1 break-all">{c}</span><button type="button" onClick={() => adoptCreateCriteria([c])} className="shrink-0 px-2 py-hair rounded border border-accent/30 text-accent hover:bg-accent-soft">采用</button></li>)}</ul></div>}
              </div>
              {linkOnZ && projPlans.length > 0 && <div><label className="block text-lead font-medium mb-1">🔗 关联方案（规划）</label><select value={newTask.planTaskId} onChange={(e) => setNewTask({ ...newTask, planTaskId: e.target.value })} className="w-full px-3 py-2 border rounded-control text-lead bg-surface focus:outline-none focus:ring-2 focus:ring-accent"><option value="">继承父方案（默认）</option>{projPlans.map((pl) => <option key={pl.id} value={pl.id}>{pl.title}（{statusText(TASK_STATUS_LABEL, pl.status)}）</option>)}</select></div>}
            </div>
            <div className="flex justify-end gap-2 mt-6"><button onClick={() => setShowCreate(false)} className="px-4 py-2 border rounded-control text-lead hover:bg-paper">取消</button><button onClick={() => void handleCreate()} disabled={!newTask.title || creating} className="px-4 py-2 bg-accent text-paper rounded-control text-lead hover:bg-accent/90 disabled:opacity-50">{creating ? '创建中…' : createCtx.mode === 'archive' ? '创建任务' : '创建子任务'}</button></div>
          </div>
        </div>
      )}

      {/* 回复弹窗 */}
      {showReply && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setShowReply(false)}>
          <div className="bg-surface rounded-card shadow-raise p-6 w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-display text-lead font-semibold mb-gap">回复任务{awaitMulti ? '（多选：已勾选组合已预填，可手改）' : ''}</h3>
            <div className="space-y-3"><div><label className="block text-lead font-medium mb-1">回复内容</label><textarea value={replyText} onChange={(e) => setReplyText(e.target.value)} className="w-full px-3 py-2 border rounded-control text-lead focus:outline-none focus:ring-2 focus:ring-accent" rows={3} placeholder={awaitMulti ? '已按勾选组合预填（A + B），可手改后点「回复并恢复」' : '输入回复内容后点击恢复即可继续任务'} /></div></div>
            <div className="flex justify-end gap-2 mt-6"><button onClick={() => setShowReply(false)} className="px-4 py-2 border rounded-control text-lead hover:bg-paper">取消</button><button onClick={() => void handleReply(t.id)} disabled={!replyText.trim() || actionLocked} className="px-4 py-2 bg-accent text-paper rounded-control text-lead hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed">回复并恢复</button></div>
          </div>
        </div>
      )}

      {/* zx_20261118_2 M5「豁」/ zx_20261210_1 S3（I8）：逐条豁免弹窗抽成组件（含「全部豁免并收口」一键）。 */}
      {waiveTarget && (
        <AcceptanceWaiveDialog
          criteria={waiveTarget.criteria}
          allUnwaived={(acceptanceCheck?.failed ?? []).filter((f: any) => (f as { waived?: boolean }).waived !== true).map((f: any) => String(f.criterion ?? '').trim()).filter(Boolean)}
          reason={waiveReason}
          onReason={setWaiveReason}
          onCancel={() => setWaiveTarget(null)}
          onWaive={(criteria, andComplete) => void handleWaiveAcceptance(t.id, criteria, andComplete)}
          disabled={actionLocked}
        />
      )}

      {/* 产出物就地预览弹窗 */}
      {delivPreview && (
        <Portal>
          <div className={`fixed inset-0 bg-black/30 flex items-center justify-center z-[100]${delivPreviewFull ? ' p-0' : ''}`} onClick={closeDelivPreview}>
            <div className={`bg-surface shadow-raise flex flex-col ${delivPreviewFull ? 'w-screen h-screen max-w-none max-h-screen rounded-none' : 'rounded-card w-full max-w-5xl max-h-[80vh]'}`} onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between p-4 border-b">
                <h3 className="font-display font-semibold">{delivPreview.name} <span className="text-xs text-ink-mute ml-2">{delivPreview.type}</span></h3>
                <div className="flex items-center gap-2">
                  {delivPreview.filePath && <span className="text-xs text-ink-mute font-mono truncate max-w-md">{delivPreview.filePath}</span>}
                  {delivPreviewFull
                    ? <button aria-label="退出全屏" onClick={() => setDelivPreviewFull(false)} title="退出全屏" className="p-1 hover:bg-paper rounded"><Minimize2 className="w-4 h-4 text-ink-mute" /></button>
                    : <button aria-label="全屏预览" onClick={() => setDelivPreviewFull(true)} title="全屏预览" className="p-1 hover:bg-paper rounded"><Maximize2 className="w-4 h-4 text-ink-mute" /></button>}
                  <button aria-label="关闭预览" onClick={closeDelivPreview} title="关闭预览" className="p-1 hover:bg-paper rounded"><X className="w-5 h-5" /></button>
                </div>
              </div>
              <div className="flex-1 overflow-auto p-4">
                {delivPreview.fileExists === false && isPreviewType(delivPreview.type) && (
                  <div className="mb-gap px-3 py-2 rounded bg-warn-soft border border-warn/30 text-xs text-warn">
                    磁盘文件已缺失/被移动——当前展示的是{delivPreview.version && delivPreview.version > 1 ? `版本历史快照 v${delivPreview.version}` : '既有快照'}，非实时文件内容。
                  </div>
                )}
                {delivPreview.content ? <div className={`text-lead text-ink-soft${delivPreviewFull ? ' max-w-6xl mx-auto' : ''}`}><MarkdownSubset source={delivPreview.content} /></div> : <div className="text-center text-ink-mute py-8"><p className="text-lead">(无内容)</p>{delivPreview.filePath && <p className="text-xs mt-2">文件路径: {delivPreview.filePath}</p>}</div>}
              </div>
            </div>
          </div>
        </Portal>
      )}
    </div>
  );
}