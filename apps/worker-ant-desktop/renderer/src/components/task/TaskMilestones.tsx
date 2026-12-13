/**
 * zx_20261128_1 片 2：方案里程碑卡 + 关联方案卡（两态：有板 / 无板）。
 *
 * **JSX 逐字搬出**；依赖面由扫描器扫出 14 个，4 个可自行 import，实际 props 10 个分三组。
 * 块本身是两个 `{cond && ( … )}` 兄弟，故用 Fragment 包一层。
 */
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Flag, Link2 } from 'lucide-react';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from './FoldHead';
import { TaskPickerDialog } from './TaskPickerDialog';

export interface TaskMilestonesProps {
  board: { planMilestones: any[]; projPlans: any[] };
  actions: {
    setMilestone: (m: string, s: 'pending' | 'doing' | 'done') => void;
    bindLanding: (m: string, id: string, title?: string) => void;
    /** zx_20261202_7 S2：按方案文档建实施任务并绑定本里程碑。 */
    createImplTask: (m: string) => Promise<boolean>;
    /** zx_20261206_1 S18：一次性为所有待实施里程碑建实施任务。 */
    startAllImplTasks: () => Promise<void>;
    batchBusy: boolean;
    batchProgress: string;
    /** zx_20261203_4 S1：新建实施任务回执（后补子任务/未指派岗位/建议岗位）。 */
    createMsg: string;
    /** zx_20261208_1 D6：回执语气；`warn` = 空目标/全拒（建出 0 条），须显著呈现未建原因。 */
    createMsgTone?: 'info' | 'warn';
  };
  link: {
    task: any;
    linkPlan: (id: string | null) => void;
    rescanBusy: boolean;
    rescanMsg: string;
    rescanPlanMilestones: () => void;
    /** zx_20261203_4 S5：题面快照 vs 当前方案文档（main 只读派生）。 */
    schemeDocStale?: { stale: boolean; docPath: string; docMtime: string; taskCreatedAt: string } | null;
  };
}

function id8(id: string): string {
  return String(id).slice(0, 8);
}

/** zx_20261204_10 S2：里程碑「已落地」与「验收已核验」分开显示（只读派生，不改状态）。 */
interface MilestoneAcceptanceView {
  status: string;
  implemented_by_task_id?: string | null;
  acceptance_verified?: number | boolean | null;
  acceptance_reason?: string | null;
  acceptance_criteria?: string | null;
  close_reason?: string | null;
  goal_achieved?: number | boolean | null;
}
function prematureCloseBadgeOf(x: MilestoneAcceptanceView): { label: string; cls: string; title: string } | null {
  if (x.status !== 'done' || !x.implemented_by_task_id) return null;
  const notAchieved = x.goal_achieved === 0 || x.goal_achieved === false;
  const capped = x.close_reason === 'step_cap' || x.close_reason === 'budget_cap';
  if (!notAchieved && !capped) return null;
  // A_20261205_6：验收全过但被上限截断 ⇒ 「验收已过·被迫收尾」，不再只写「未达成收口」
  //   （S4 真标本：验收 4/4，UI 同屏「目标未达成」）。goal_achieved 的值不动，只改显示口径。
  if (x.acceptance_verified === 1 && capped) {
    return {
      label: '验收已过·被迫收尾',
      cls: 'bg-warn-soft text-warn border-warn/30',
      title: '落地任务验收全过；本轮被步数/预算上限截断，按「被迫收尾不宣告达成」规则不计达成。',
    };
  }
  return {
    label: capped ? '未达成收口' : '目标未达成',
    cls: 'bg-warn-soft text-warn border-warn/30',
    title: capped
      ? `落地任务被${x.close_reason === 'budget_cap' ? '预算' : '步数'}上限截断后按完成收口——里程碑已落地，但目标未达成。`
      : '落地任务 goal_achieved=false——里程碑已落地，但目标未达成。',
  };
}
function acceptanceBadgeOf(x: MilestoneAcceptanceView): { label: string; cls: string; title: string } | null {
  if (x.status !== 'done' || !x.implemented_by_task_id) return null;
  if (x.acceptance_verified === 1) return null;
  const unverified = x.acceptance_verified !== 1;
  if (!unverified) return null;
  const noCriteria = !String(x.acceptance_criteria ?? '').trim() || x.acceptance_reason === 'no_user_criteria';
  return noCriteria
    ? {
        label: '未设判据',
        cls: 'bg-bad-soft text-bad border-bad/30',
        title: '落地任务没有验收标准：完成后引擎判不了对错，只能人工复核。',
      }
    : {
        label: '验收未核验',
        cls: 'bg-warn-soft text-warn border-warn/30',
        title: '里程碑已落地，但落地任务的验收未核验（acceptance_check.verified 不为真）。',
      };
}

export function TaskMilestones(props: TaskMilestonesProps): ReactNode {
  const { planMilestones, projPlans } = props.board;
  const { setMilestone, bindLanding, createImplTask, startAllImplTasks, batchBusy, batchProgress, createMsg, createMsgTone } = props.actions;
  // zx_20261212_1 P1-e（A-F19）：已有本板同名实施子任务的 pending 行不算待建（防重复建单）。
  const pendingCount = planMilestones.filter((x) => x.status === 'pending' && !x.implemented_by_task_id && !x.existing_impl_id).length;
  const { task, linkPlan, rescanBusy, rescanMsg, rescanPlanMilestones, schemeDocStale } = props.link;
  const navigate = useNavigate();
  // zx_20261202_7 S2：防连点——同一时刻只允许一个里程碑在建单。
  const [creatingFor, setCreatingFor] = useState<string | null>(null);
  // zx_20261203_4 S4：落地/关联方案共用一个选择器；原生 select 与扁平列表均退役。
  const [landingFor, setLandingFor] = useState<string | null>(null);
  const [planPickerOpen, setPlanPickerOpen] = useState(false);
  // zx_20261211_5 S3（治 T8）：每行只留一个主行动，其余动作收进行尾「更多」；moreFor 记当前展开「更多」的那一行。
  const [moreFor, setMoreFor] = useState<string | null>(null);
  const currentPlanId = (() => { try { const c = JSON.parse(task?.context_json || '{}'); return String(c.scheme_ref?.plan_task_id || ''); } catch { return ''; } })();
  const currentPlanTitle = currentPlanId ? (projPlans.find((p) => p.id === currentPlanId)?.title || `#${id8(currentPlanId)}`) : '未关联';
  const landingSelectedId = landingFor ? (planMilestones.find((x) => x.milestone === landingFor)?.implemented_by_task_id || null) : null;
  return (
    <>
                {schemeDocStale?.stale && (
                  <p className="mb-2 px-2 py-1 rounded bg-warn-soft border border-warn/30 text-mini text-warn" title={`方案文档：${schemeDocStale.docPath}\n任务创建：${schemeDocStale.taskCreatedAt}\n文档变更：${schemeDocStale.docMtime}`}>
                    题面快照：本任务描述按创建时方案文档生成；方案文档已变更，请以当前文档为准（描述不会自动回写）。
                  </p>
                )}
                {planMilestones.length>0 && (
                  <div className={FOLD_DETAILS_CLASS}>
                    <div className="px-4 py-3">
                      <span className="flex items-center gap-2">
                      <FoldHead arrow={false}><Flag className="w-4 h-4 text-accent"/>方案里程碑</FoldHead>
                      <button type="button" onClick={(e) => { e.preventDefault(); e.stopPropagation(); void rescanPlanMilestones(); }} disabled={rescanBusy}
                        title="重新读取本任务的方案文档，补登新出现的里程碑（文档里加了一行「> 里程碑编号：S0–S4」后点这里）"
                        className="ml-auto text-micro px-1.5 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50">
                        {rescanBusy ? '扫描中…' : '重新扫描方案'}
                      </button>
                      <button type="button"
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); void startAllImplTasks(); }}
                        disabled={batchBusy || pendingCount === 0}
                        title={pendingCount === 0
                          ? '没有待实施的里程碑（全部已完成/进行中，或已有落地任务）'
                          : '按方案文档一次性为所有待实施里程碑建实施任务（逐条校验验收判据与前置依赖）'}
                        className="text-micro px-1.5 py-0.5 rounded bg-accent text-paper hover:bg-accent/90 disabled:opacity-50">
                        {batchBusy ? (batchProgress || '建单中…') : `开始实施${pendingCount > 0 ? `（${pendingCount}）` : ''}`}
                      </button>
                      </span>
                    </div>
                    <div className="px-4 pb-4 space-y-1">
                      {planMilestones.map((x,i)=>(
                        <div key={i} className="py-1 px-2 rounded bg-paper">
                          <div className="flex items-center gap-2 text-xs">
                          <span className="font-mono font-semibold text-ink-soft w-10">{x.milestone}</span>
                          {/* A_20261205_5：里程碑 doing ≠ 任务在跑——落地任务 paused 时如实标出来。 */}
                          <span title={x.status==='doing' && x.implementation_status ? `落地任务状态：${x.implementation_status}` : undefined} className={`px-1.5 py-0.5 rounded-full shrink-0 ${x.status==='done'?'bg-ok-soft text-ok':x.status==='doing'?(x.implementation_status==='paused'?'bg-warn-soft text-warn':'bg-accent-soft text-accent'):'bg-line text-ink-mute'}`}>{x.status==='done'?'已落地':x.status==='doing'?(x.implementation_status==='paused'?'进行中·任务暂停':'进行中'):'待实施'}</span>
                          {(() => { const b = acceptanceBadgeOf(x); return b ? <span className={`shrink-0 px-1.5 py-0.5 rounded-full border ${b.cls}`} title={b.title}>{b.label}</span> : null; })()}
                          {(() => { const b = prematureCloseBadgeOf(x); return b ? <span className={`shrink-0 px-1.5 py-0.5 rounded-full border ${b.cls}`} title={b.title}>{b.label}</span> : null; })()}
                          {/* 落地链接＝进行中的主行动（打开落地任务）；done 行仍作信息导航保留。 */}
                          {x.implemented_by_task_id ? (
                            <>
                              <button type="button" onClick={()=>navigate(`/tasks/${String(x.implemented_by_task_id)}`)} className="shrink-0 text-accent hover:underline truncate max-w-[40%]" title={`${x.implemented_title || ''} · #${id8(String(x.implemented_by_task_id))}`}>
                                落地: {x.implemented_title || '任务'} · #{id8(String(x.implemented_by_task_id))}
                              </button>
                              {x.implemented_is_plan ? <span className="shrink-0 text-micro px-1 py-0 rounded bg-warn-soft text-warn" title="该里程碑的落地任务就是方案任务自身；通常应改由子任务落地。可用「更多 → 更换落地」改绑。">方案任务自身</span> : null}
                            </>
                          ) : null}
                          {/* zx_20261212_1 P1-e（A-F19）：未登记落地、但本板已有同名实施子任务（任意状态）⇒ 标「已建」，不给「新建实施任务」。 */}
                          {!x.implemented_by_task_id && x.existing_impl_id ? (
                            <button type="button" onClick={() => navigate(`/tasks/${String(x.existing_impl_id)}`)}
                              className="shrink-0 text-micro px-1.5 py-0.5 rounded-full border border-accent/30 bg-accent-soft text-accent truncate max-w-[40%]"
                              title={`已有本板同名实施子任务（${x.existing_impl_status || '—'}）——不再重复建单；点此打开该任务`}>
                              已建: {x.existing_impl_title || '实施任务'} · #{id8(String(x.existing_impl_id))}
                            </button>
                          ) : null}
                          {/* zx_20261211_5 S3（治 T8）：每行只留一个主行动——待实施(无落地/已建) →「新建实施任务」；开始/完成/重开/更换落地收进「更多」。 */}
                          {x.status==='pending' && !x.implemented_by_task_id && !x.existing_impl_id && (
                            <button
                              type="button"
                              disabled={creatingFor !== null}
                              onClick={async () => { setCreatingFor(x.milestone); try { await createImplTask(x.milestone); } finally { setCreatingFor(null); } }}
                              title="按方案文档自动建实施任务（标题以 S 号开头、自动关联本方案并绑定本里程碑）"
                              className="text-micro px-1.5 py-0.5 bg-accent text-paper rounded hover:bg-accent/90 disabled:opacity-50 shrink-0"
                            >
                              {creatingFor === x.milestone ? '建单中…' : '新建实施任务'}
                            </button>
                          )}
                          {/* 行尾「更多」：开始 / 完成 / 重开 / 更换落地 收在这里，不在行内堆按钮。 */}
                          <button
                            type="button"
                            onClick={() => setMoreFor(moreFor === x.milestone ? null : x.milestone)}
                            aria-expanded={moreFor === x.milestone}
                            className="ml-auto shrink-0 text-micro px-1.5 py-0.5 border rounded bg-surface text-ink-mute hover:bg-paper"
                            title="更多动作（开始 / 完成 / 重开 / 更换落地）"
                          >
                            {moreFor === x.milestone ? '收起' : '更多'}
                          </button>
                          </div>
                          {moreFor === x.milestone && (
                            <div className="mt-1 flex flex-wrap items-center gap-1 pl-10">
                              {x.status==='pending' && <button type="button" onClick={()=>setMilestone(x.milestone,'doing')} className="text-micro px-1.5 py-0.5 bg-accent-soft text-accent rounded hover:bg-accent-soft">开始</button>}
                              {x.status!=='done' && <button type="button" onClick={()=>setMilestone(x.milestone,'done')} className="text-micro px-1.5 py-0.5 bg-ok-soft text-ok rounded hover:bg-ok-soft">完成</button>}
                              {x.status==='done' && <button type="button" onClick={()=>setMilestone(x.milestone,'pending')} className="text-micro px-1.5 py-0.5 bg-paper text-ink-mute rounded hover:bg-line">重开</button>}
                              {/* zx_20260909 续跑: 手动"选落地任务"(同项目任意任务, 不限于子任务) → 置 done+绑定 → 交付单如实出现"已落地里程碑"。zx_20261130_5 S6-c：用按钮 + 固定浮层(非原生 select)，选择状态在组件内。 */}
                              <button
                                type="button"
                                onClick={() => setLandingFor(x.milestone)}
                                className="text-micro border rounded px-1 py-0.5 bg-surface text-ink-mute max-w-[150px] truncate hover:bg-paper"
                                title="落地任务(同项目任意任务; 选择即把该里程碑置为已完成并绑定到此任务)"
                              >
                                {x.implemented_by_task_id ? '更换落地…' : '落地任务…'}
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                      {/* zx_20261208_1 D6：空目标/全拒（已建 0 条）时回执不能再是小灰字——用 warn 横幅把
                          「未建的原因」显性说出来；正常建单回执仍保持紧凑小字。 */}
                      {createMsg && (createMsgTone === 'warn'
                        ? <div role="alert" className="mt-2 px-2 py-1.5 rounded border border-warn/40 bg-warn-soft text-xs text-warn" title={createMsg}>{createMsg}</div>
                        : <p className="mt-1 text-mini text-ink-mute" title={createMsg}>{createMsg}</p>)}
                    </div>
                  </div>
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
                      <span className="text-ink-soft shrink-0">当前：{currentPlanTitle}{currentPlanId ? ` · #${id8(currentPlanId)}` : ''}</span>
                      <button type="button" onClick={() => setPlanPickerOpen(true)} className="text-xs border rounded px-2 py-0.5 bg-surface text-ink-soft hover:bg-paper">选择方案任务…</button>
                      {currentPlanId && (
                        <button type="button" onClick={() => linkPlan(null)} className="text-micro px-1.5 py-0.5 bg-paper text-ink-mute rounded hover:bg-line">解除关联</button>
                      )}
                    </div>
                    </div>
                  </details>
                )}

                <TaskPickerDialog
                  open={!!landingFor}
                  mode="landing"
                  projectId={String(task?.project_id || '')}
                  currentTaskId={String(task?.id || '')}
                  planTaskId={String(task?.id || '')}
                  selectedId={landingSelectedId}
                  milestone={landingFor || undefined}
                  onClose={() => setLandingFor(null)}
                  onSelect={(id, title) => { if (landingFor) void bindLanding(landingFor, id, title); }}
                />

                <TaskPickerDialog
                  open={planPickerOpen}
                  mode="plan"
                  projectId={String(task?.project_id || '')}
                  currentTaskId={String(task?.id || '')}
                  selectedId={currentPlanId || null}
                  onClose={() => setPlanPickerOpen(false)}
                  onSelect={(id) => { void linkPlan(id); }}
                />
    </>
  );
}
