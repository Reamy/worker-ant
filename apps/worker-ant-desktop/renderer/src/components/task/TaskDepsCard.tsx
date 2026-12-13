/**
 * zx_20261128_1 片 10：任务依赖关系面板（依赖清单 / 前置候选 / 岗位 / 恢复入口）。
 * **整块原样搬出**（JSX 与注释逐字未改）。
 */
import type { ReactNode } from 'react';
import { GitBranch } from 'lucide-react';
import { formatTimeOrRaw } from '../../lib/format';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from './FoldHead';

export interface TaskDepsCardProps {
  TASK_POSITION_SOURCE_LABEL: any;
  depCandidates: any;
  depIds: any;
  depInfo: any;
  /** zx_20261202_5 S2：failed/archived 前置的 id（不可恢复）——给“一键移除”用。 */
  deadDepIds: string[];
  depPickId: any;
  depPickerOpen: any;
  depSaving: any;
  dispatchKnowledge: any;
  dispatchKnowledgeFrom: any;
  handleResume: any;
  navigate: any;
  pausedDep: any;
  posOptions: any;
  posSaving: any;
  positionSource: any;
  /** zx_20261203_3：团队工作流角色位（命中/回落）；无键 = 旧任务。 */
  positionStep?: { role: string; missing?: boolean } | null;
  positionView: any;
  saveDeps: any;
  savePosition: any;
  setDepPickId: any;
  setDepPickerOpen: any;
  task: any;
  taskNameOf: any;
  /** zx_20261128_2 B2：建议面（position_suggested 或 position_match.suggested）/ 因由 / 与父不同。 */
  positionSuggestionView?: {
    suggestion: { positionId: string; name: string; score?: number; matched: string[]; canAdopt: boolean; suggestedIsCurrent: boolean } | null;
    reason: string;
    parentDiff: boolean;
    parentDiffApplied: boolean;
    remotePositionMissing?: boolean;
  };
  onAdoptSuggestion: (taskId: string, positionId: string) => Promise<void>;
  adoptingSuggestion: boolean;
  /** 匹配来源人话名（manual_adopt ⇒ 自动匹配（人工采纳））；空串/缺省 ⇒ 用 position_source 词表。 */
  matchSourceLabel?: string;
}

export function TaskDepsCard(props: TaskDepsCardProps): ReactNode {
  const { TASK_POSITION_SOURCE_LABEL, depCandidates, depIds, depInfo, deadDepIds, depPickId, depPickerOpen, depSaving, dispatchKnowledge, dispatchKnowledgeFrom, handleResume, navigate, pausedDep, posOptions, posSaving, positionSource, positionStep, positionView, saveDeps, savePosition, setDepPickId, setDepPickerOpen, task, taskNameOf, positionSuggestionView, onAdoptSuggestion, adoptingSuggestion, matchSourceLabel } = props;
  return (
                  <details className={FOLD_DETAILS_CLASS}>
                    <summary className={FOLD_SUMMARY_CLASS}>
                      <FoldHead><GitBranch className="w-4 h-4 text-accent"/>任务依赖关系</FoldHead>
                    </summary>
                    <div className="px-4 pb-4 space-y-1 text-sm">
                      {task.depends_on && (
                        <div className={`flex items-center gap-2 flex-wrap p-2 rounded ${depInfo.state === 'met' ? 'bg-ok-soft' : depInfo.state === 'dead' ? 'bg-bad-soft' : depInfo.state === 'unresolved' ? 'bg-paper' : 'bg-warn-soft'}`}>
                          <span className={`text-xs font-medium ${depInfo.state === 'met' ? 'text-ok' : depInfo.state === 'dead' ? 'text-bad' : depInfo.state === 'unresolved' ? 'text-ink-mute' : 'text-warn'}`}>
                            {depInfo.state === 'met' ? '前置已满足' : depInfo.state === 'dead' ? '前置永不可满足' : depInfo.state === 'unresolved' ? '前置不存在' : `等待前置（还差 ${depInfo.remaining} 个）`}
                          </span>
                          {depIds.map((did: any) => (
                            <button key={did} type="button" onClick={() => navigate(`/tasks/${did}`)} title={`跳转前置任务：${taskNameOf(did)}`} className="text-xs text-accent hover:text-accent hover:underline">{taskNameOf(did)}</button>
                          ))}
                          {pausedDep && (
                            <button type="button" onClick={() => void handleResume(pausedDep)} title="恢复暂停的前置任务，使其继续推进" className="text-micro px-1.5 py-0.5 rounded border border-accent/30 text-accent hover:bg-accent-soft">恢复前置</button>
                          )}
                          {/* zx_20261202_5 S2：failed/archived 前置永不可恢复——给一键移除（复用 task:update，不新造写口）。 */}
                          {deadDepIds.length > 0 && (
                            <button
                              type="button"
                              disabled={depSaving}
                              onClick={() => void saveDeps(depIds.filter((id: any) => !deadDepIds.includes(id)))}
                              title="移除已失败/已归档的前置——它们永远不会完成，留着会把本任务永久锁在 pending"
                              className="text-micro px-1.5 py-0.5 rounded border border-bad/30 text-bad hover:bg-bad-soft disabled:opacity-50"
                            >
                              移除不可满足的前置（{deadDepIds.length}）
                            </button>
                          )}
                          <button type="button" disabled={depSaving} onClick={() => saveDeps(depIds.filter((x: any) => x !== depIds[0]))} title="移除第一个前置（逐条移除）" className="text-micro text-ink-mute hover:text-bad disabled:opacity-50">移除首个</button>
                          <span className="text-xs text-ink-soft basis-full">{depInfo.text}</span>
                        </div>
                      )}
                      {task.parent_task_id && (
                        <div className="flex items-center gap-2 p-2 bg-accent-soft rounded">
                          <span className="text-xs text-accent font-medium">父任务</span>
                          <button type="button" onClick={() => navigate(`/tasks/${task.parent_task_id}`)} title="跳转父任务" className="text-xs text-accent hover:text-accent hover:underline">{taskNameOf(task.parent_task_id)}</button>
                        </div>
                      )}
                      {/* M3-4: 前置可编辑（此前只能创建时带一次） */}
                      <div className="flex items-center gap-2 pt-1 flex-wrap">
                        {task.status !== 'completed' && task.status !== 'archived' && (
                          <button type="button" onClick={() => { setDepPickerOpen((v: any) => !v); setDepPickId(''); }} className="text-xs text-accent hover:text-accent">＋ 添加前置</button>
                        )}
                        {depPickerOpen && (
                          <>
                            <select value={depPickId} onChange={(e) => setDepPickId(e.target.value)} className="text-xs border rounded px-1 py-0.5 max-w-[220px]">
                              <option value="">选择同项目任务…</option>
                              {depCandidates.map((t: any) => <option key={t.id} value={t.id}>{t.title}</option>)}
                            </select>
                            <button type="button" disabled={!depPickId || depSaving} onClick={() => saveDeps([...depIds, depPickId])} className="text-xs px-2 py-0.5 bg-accent text-paper rounded hover:bg-accent disabled:opacity-50">确定</button>
                            <button type="button" onClick={() => { setDepPickerOpen(false); setDepPickId(''); }} className="text-xs text-ink-mute hover:text-ink-soft">取消</button>
                            {depCandidates.length === 0 && <span className="text-xs text-ink-mute">（暂无可加的同项目任务）</span>}
                          </>
                        )}
                        {!task.depends_on && !depPickerOpen && <span className="text-xs text-ink-mute">当前无前置依赖</span>}
                      </div>
                      {/* zx_20261115_4 M1「岗」：补派 / 改派 / 解绑。终态任务不给入口——
                          改历史归属会让已沉淀的岗位经验来路失真（main 侧同一判据，界面只是不摆假路）。 */}
                      <div className="flex items-center gap-2 pt-1 flex-wrap">
                        <span className="text-xs text-ink-mute">岗位</span>
                        {task.status === 'completed' || task.status === 'archived' ? (
                          <span className="text-xs text-ink-mute">{positionView ? positionView.name : '未指派（任务已结束，不可改派）'}</span>
                        ) : (
                          <>
                            <select
                              value={positionView?.id ?? ''}
                              disabled={posSaving}
                              onChange={(e) => void savePosition(e.target.value)}
                              className="text-xs border rounded px-1 py-0.5 max-w-[240px] disabled:opacity-50"
                            >
                              <option value="">不指派岗位</option>
                              {posOptions.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
                              {positionView?.missing && <option value={positionView.id}>{positionView.name}（已删除）</option>}
                            </select>
                            {posSaving && <span className="text-xs text-accent">保存中…</span>}
                            {posOptions.length === 0 && <span className="text-xs text-ink-mute">（本项目没有已启用的岗位——可到「岗位」页启用并绑定本项目）</span>}
                            {!positionView && posOptions.length > 0 && !posSaving && <span className="text-xs text-ink-mute">不指派也能干活，但这单不会沉淀岗位经验</span>}
                          </>
                        )}
                        {/* zx_20261120_3 M2：来源如实上屏（旧任务=未记录，不回溯猜；跨机=对端岗位）。 */}
                        {positionSource && (
                          <span className="text-mini text-ink-mute" title="岗位来源：显式/继承父任务/项目默认/例行/跨机/未记录">
                            来源：{TASK_POSITION_SOURCE_LABEL[positionSource.source as keyof typeof TASK_POSITION_SOURCE_LABEL] ?? positionSource.source}
                            {positionSource.source === 'parent' && positionSource.parentTaskId ? `（${positionSource.parentTaskId.slice(0, 8)}）` : ''}
                            {matchSourceLabel ? ` · 匹配：${matchSourceLabel}` : ''}
                          </span>
                        )}
                        {positionStep && (
                          <span className="text-mini text-ink-mute" title="团队工作流给这一步声明的岗位角色">
                            工作流角色：{positionStep.role}
                            {positionStep.missing ? '（未在本项目启用，已回落）' : ''}
                          </span>
                        )}
                        {/* zx_20261128_2 B2：建议面**上屏**——此前 `position_suggested` / `position_match.suggested`
                            只写库、零读取；用户既看不到建议，也没有采纳入口（Q2 缺省关的闭环断头）。 */}
                        {positionSuggestionView?.suggestion && (
                          <div className="basis-full rounded-control border border-accent/30 bg-accent-soft/60 px-2 py-1.5 text-xs">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-accent">
                                建议岗位：{positionSuggestionView.suggestion.name}
                                {positionSuggestionView.suggestion.score != null ? `（置信 ${positionSuggestionView.suggestion.score.toFixed(2)}）` : ''}
                                {positionSuggestionView.suggestion.matched.length > 0 ? ` · 命中 ${positionSuggestionView.suggestion.matched.join('、')}` : ''}
                              </span>
                              {positionSuggestionView.suggestion.canAdopt ? (
                                <button
                                  type="button"
                                  disabled={adoptingSuggestion}
                                  onClick={() => void onAdoptSuggestion(task.id, positionSuggestionView.suggestion!.positionId)}
                                  className="shrink-0 px-2 py-0.5 rounded border border-accent/30 text-accent hover:bg-accent-soft disabled:opacity-50"
                                >
                                  {adoptingSuggestion ? '采纳中…' : '采纳'}
                                </button>
                              ) : positionSuggestionView.suggestion.suggestedIsCurrent ? (
                                <span className="shrink-0 text-accent">已采纳</span>
                              ) : (
                                <span className="shrink-0 text-ink-mute">任务已结束，不可改派</span>
                              )}
                            </div>
                            {positionSuggestionView.reason && (
                              <p className="mt-1 text-mini text-warn">未采纳原因：{positionSuggestionView.reason}</p>
                            )}
                            {positionSuggestionView.parentDiff && (
                              <p className="mt-0.5 text-mini text-accent">
                                与父任务不同{positionSuggestionView.parentDiffApplied ? '（已自动匹配）' : '（待采纳）'}
                              </p>
                            )}
                          </div>
                        )}
                        {/* zx_20261128_3 P1-b：对端缺该岗位 → 只提示（不否决派发）。 */}
                        {positionSuggestionView?.remotePositionMissing && (
                          <span className="basis-full text-mini text-warn" title="对端节点明确上报了岗位列表，但不含本任务岗位——仍可派，只是岗位经验注入可能不完整">
                            对端缺该岗位，经验注入可能不完整
                          </span>
                        )}
                        {/* DSP-3 因由：没有建议时也要说清「为什么没配」——不把空白当默认。 */}
                        {!positionSuggestionView?.suggestion && positionSuggestionView?.reason && (
                          <span className="basis-full text-mini text-ink-mute">岗位匹配：{positionSuggestionView.reason}</span>
                        )}
                        {/* zx_20261208_4 S6「层级上限 ≤2」：这里原是一层**折叠里再折叠**（外层「任务依赖关系」
                            details 内又套一个 details），全页算下来就是第 3 层。改为**同级静态分区**：
                            标题行常显（条数照旧），内容直接摊开——只改呈现方式，卡里的内容一条没少。 */}
                        {dispatchKnowledge.length > 0 && (
                          <div className="text-mini text-ink-mute">
                            <p className="select-none">
                              随单知识 {dispatchKnowledge.length} 张
                              {dispatchKnowledgeFrom ? `（来自 ${dispatchKnowledgeFrom.slice(0, 8)}）` : '（来自对端）'}
                            </p>
                            <ul className="mt-1 space-y-0.5 pl-4">
                              {dispatchKnowledge.map((c: any, i: any) => (
                                <li key={`${c.kind}-${i}`} className="list-disc">
                                  <span className="text-ink-mute">【{c.kindLabel}】</span>{c.text}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    </div>
                  </details>
  );
}
