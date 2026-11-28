/**
 * zx_20261128_1 片 2：方案里程碑卡 + 关联方案卡（两态：有板 / 无板）。
 *
 * **JSX 逐字搬出**；依赖面由扫描器扫出 14 个，4 个可自行 import，实际 props 10 个分三组。
 * 块本身是两个 `{cond && ( … )}` 兄弟，故用 Fragment 包一层。
 */
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { TASK_STATUS_LABEL, statusText } from '../../lib/status-view';
import { Flag, Link2 } from 'lucide-react';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from './FoldHead';

export interface TaskMilestonesProps {
  board: { planMilestones: any[]; projTasks: any[]; projPlans: any[] };
  actions: { setMilestone: (m: string, s: 'pending' | 'doing' | 'done') => void; bindLanding: (m: string, id: string) => void };
  link: { task: any; linkPlan: (id: string | null) => void; rescanBusy: boolean; rescanMsg: string; rescanPlanMilestones: () => void };
}

export function TaskMilestones(props: TaskMilestonesProps): ReactNode {
  const { planMilestones, projTasks, projPlans } = props.board;
  const { setMilestone, bindLanding } = props.actions;
  const { task, linkPlan, rescanBusy, rescanMsg, rescanPlanMilestones } = props.link;
  const navigate = useNavigate();
  return (
    <>
                {planMilestones.length>0 && (
                  <details className={FOLD_DETAILS_CLASS}>
                    <summary className={FOLD_SUMMARY_CLASS}>
                      <span className="flex items-center gap-2">
                      <FoldHead><Flag className="w-4 h-4 text-accent"/>方案里程碑</FoldHead>
                      <button type="button" onClick={(e) => { e.preventDefault(); e.stopPropagation(); void rescanPlanMilestones(); }} disabled={rescanBusy}
                        title="重新读取本任务的方案文档，补登新出现的里程碑（文档里加了一行「> 里程碑编号：S0–S4」后点这里）"
                        className="ml-auto text-micro px-1.5 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50">
                        {rescanBusy ? '扫描中…' : '重新扫描方案'}
                      </button>
                      </span>
                    </summary>
                    <div className="px-4 pb-4 space-y-1">
                      {planMilestones.map((x,i)=>(
                        <div key={i} className="flex items-center gap-2 text-xs py-1 px-2 rounded bg-paper">
                          <span className="font-mono font-semibold text-ink-soft w-10">{x.milestone}</span>
                          <span className={`px-1.5 py-0.5 rounded-full shrink-0 ${x.status==='done'?'bg-ok-soft text-ok':x.status==='doing'?'bg-accent-soft text-accent':'bg-line text-ink-mute'}`}>{x.status==='done'?'已落地':x.status==='doing'?'进行中':'待实施'}</span>
                          {x.implemented_by_task_id ? (
                            <button type="button" onClick={()=>navigate(`/tasks/${String(x.implemented_by_task_id)}`)} className="shrink-0 text-accent hover:underline truncate max-w-[40%]" title={x.implemented_title||''}>落地: {x.implemented_title || String(x.implemented_by_task_id).slice(0,8)}</button>
                          ) : x.status!=='done' ? (
                            <span className="flex gap-1 ml-auto shrink-0">
                              {x.status!=='doing' && <button type="button" onClick={()=>setMilestone(x.milestone,'doing')} className="text-micro px-1.5 py-0.5 bg-accent-soft text-accent rounded hover:bg-accent-soft">开始</button>}
                              <button type="button" onClick={()=>setMilestone(x.milestone,'done')} className="text-micro px-1.5 py-0.5 bg-ok-soft text-ok rounded hover:bg-ok-soft">完成</button>
                            </span>
                          ) : <button type="button" onClick={()=>setMilestone(x.milestone,'pending')} className="text-micro px-1.5 py-0.5 bg-paper text-ink-mute rounded hover:bg-line ml-auto shrink-0">重开</button>}
                          {/* zx_20260909 续跑: 手动"选落地任务"(同项目任意任务, 不限于子任务) → 置 done+绑定 → 交付单如实出现"已落地里程碑" */}
                          <select value={x.implemented_by_task_id || ''} onChange={(e) => { if (e.target.value) bindLanding(x.milestone, e.target.value); }}
                            className="text-micro border rounded px-1 py-0.5 bg-surface text-ink-mute max-w-[150px] shrink-0"
                            title="落地任务(同项目任意任务; 选择即把该里程碑置为已完成并绑定到此任务)">
                            <option value="">落地任务…</option>
                            {projTasks.map((lt) => <option key={lt.id} value={lt.id}>{lt.title}（{lt.status === 'completed' ? '✓' : statusText(TASK_STATUS_LABEL, lt.status)}）</option>)}
                          </select>
                        </div>
                      ))}
                    </div>
                  </details>
                )}

                {/* zx_20260909 续跑(规划→独立实施): 实施任务「关联方案」——收口/动工按 scheme_ref.plan_task_id+标题 M 自动落地对应方案里程碑 */}
                {task && planMilestones.length === 0 && (
                  <details className={FOLD_DETAILS_CLASS}>
                    <summary className={FOLD_SUMMARY_CLASS}>
                      <FoldHead><Link2 className="w-4 h-4 text-accent"/>关联方案(规划)</FoldHead>
                    </summary>
                    <div className="px-4 pb-4">
                    <p className="text-mini text-ink-mute mb-2">用于「先规划成案、再独立实施落地」：关联后，本任务或其 M 子任务收口会自动把对应方案里程碑置 done 并落地到该子任务；也可到该方案(规划任务)的方案里程碑面板手动选落地任务。</p>
                    <div className="flex items-center gap-2 mb-2">
                      <button type="button" onClick={() => void rescanPlanMilestones()} disabled={rescanBusy}
                        title="重新读取本任务的方案文档补登里程碑（文档里写了 M0–Mn，或加了一行「> 里程碑编号：S0–S4」）"
                        className="text-mini px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50">
                        {rescanBusy ? '扫描中…' : '重新扫描方案'}
                      </button>
                      {rescanMsg && <span className="text-mini text-ink-mute break-all">{rescanMsg}</span>}
                    </div>
                    <div className="flex items-center gap-2 text-xs flex-wrap">
                      <span className="text-ink-soft shrink-0">当前：{(() => { try { const c = JSON.parse(task.context_json || '{}'); const sid = c.scheme_ref?.plan_task_id; return sid ? (projPlans.find((p) => p.id === sid)?.title || String(sid).slice(0, 8)) : '未关联'; } catch { return '未关联'; } })()}</span>
                      <select value="" onChange={(e) => { if (e.target.value) linkPlan(e.target.value); }} className="text-xs border rounded px-1 py-0.5">
                        <option value="">选择方案任务…</option>
                        {projPlans.map((pl) => <option key={pl.id} value={pl.id}>{pl.title}（{statusText(TASK_STATUS_LABEL, pl.status)}）</option>)}
                      </select>
                      {(() => { try { const c = JSON.parse(task.context_json || '{}'); return !!c.scheme_ref?.plan_task_id; } catch { return false; } })() && (
                        <button type="button" onClick={() => linkPlan(null)} className="text-micro px-1.5 py-0.5 bg-paper text-ink-mute rounded hover:bg-line">解除关联</button>
                      )}
                    </div>
                    </div>
                  </details>
                )}
    </>
  );
}
