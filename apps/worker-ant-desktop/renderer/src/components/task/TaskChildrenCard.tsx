/**
 * zx_20261128_1 片 8：子任务卡 —— 子任务推进中实时带 + 子任务族（含远端回执/结论/选型理由）。
 * **整块原样搬出**（JSX 与注释逐字未改）；依赖面实测 29 个，按语义分四组。
 */
import { Fragment, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, ClipboardList } from 'lucide-react';
import { TASK_STATUS_LABEL, statusText } from '../../lib/status-view';
import { formatTimeOrRaw, formatTokens } from '../../lib/format';
// zx_20261205_3 B2：族同步的名实判据（有验收才叫通过；无验收先确认）。
import { familyMilestoneSyncPlan } from '../../lib/family-milestone-sync';

export interface TaskChildrenCardProps {
  children: { familyChildren: any[]; familyRows: any[]; familyDigest: any; famProgress: any };
  live: { childProg: any; stepStream: any[]; childStatus: any; childResume: any; childArchive: any };
  remote: {
    openRemote: any; setOpenRemote: (v: any) => void;
    remoteNameOf: (id: string) => string; remoteReceiptOf: any; remoteResultNote: any;
    remoteAttemptsLabel: any; orchestrationLabel: any;
  };
  actions: {
    navigate: (to: string) => void; toggleChildCollapse: (id: string) => void;
    syncFamilyMilestones: () => void; selectionReasonOf: any; digestLineText: any;
    ACCEPTANCE_SOURCE_LABEL: Record<string, string>;
  };
}

export function TaskChildrenCard(props: TaskChildrenCardProps): ReactNode {
  const { familyChildren, familyRows, familyDigest, famProgress } = props.children;
  const { childProg, stepStream, childStatus, childResume, childArchive } = props.live;
  const { openRemote, setOpenRemote, remoteNameOf, remoteReceiptOf, remoteResultNote, remoteAttemptsLabel, orchestrationLabel } = props.remote;
  const { navigate, toggleChildCollapse, syncFamilyMilestones, selectionReasonOf, digestLineText, ACCEPTANCE_SOURCE_LABEL } = props.actions;
  const syncPlan = familyMilestoneSyncPlan(familyChildren as Parameters<typeof familyMilestoneSyncPlan>[0]);
  return (
                  <div className="bg-surface rounded-control border p-4">
                    {/* B2 (2026-09-04_2): 子任务推进中实时带（父页不静默） */}
                    {childProg && (
                      <div className="mb-2 flex items-center gap-2 text-xs bg-accent-soft border border-accent/25 rounded px-2 py-1.5 text-accent">
                        <span className="relative flex h-2 w-2 shrink-0"><span className="absolute opacity-60 ring-2 ring-current/25 inline-flex h-full w-full rounded-full bg-accent opacity-75" /><span className="relative inline-flex rounded-full h-2 w-2 bg-accent" /></span>
                        <span className="truncate min-w-0">子任务推进中：{childProg.title}{childProg.step ? ` · 第 ${childProg.step} 步` : ''}{childProg.text ? ` · ${childProg.text}` : ''}</span>
                      </div>
                    )}
                    {/* zx_20261112_1 B4「诊」: 族进度——完成/总数（终态口径同 `isTerminalStatus`）+ 运行中 + 等你处理。
                        本块只在 `familyChildren.length>0` 时渲染，故不会出现"0/0"。 */}
                    <div className="flex items-center gap-2 mb-2 flex-wrap">
                      <h4 className="font-medium text-sm flex items-center gap-1"><ClipboardList className="w-4 h-4 text-accent"/>子任务族验收（{famProgress.total}）</h4>
                      <span className="text-mini text-ink-mute">完成 {famProgress.done} / {famProgress.total}</span>
                      {famProgress.running > 0 && <span className="text-mini text-accent">运行中 {famProgress.running}</span>}
                      {famProgress.waiting > 0 && <span className="text-mini text-warn">等你处理 {famProgress.waiting}</span>}
                    </div>
                    <div className="space-y-1">
                      {familyRows.map(({ task: c, depth, hasChildren, collapsed })=>{
                        const pend = c.status==='paused'||c.status==='failed';
                        const score = typeof c.score==='number'?c.score:null;
                        const low = c.status==='completed' && score!=null && score<60;
                        // zx_20261124_3 批4：已完成但验收未达且未豁免——父任务会因此暂停，不能只看分数。
                        const unmet = c.status==='completed' && c.goalAchieved===0 && c.goalEvidence!=='acceptance_passed_with_waivers';
                        return (
                          <Fragment key={c.id}>
                          <div style={{ marginLeft: depth * 14 }} className={`flex items-center gap-2 text-xs py-1 px-2 rounded ${pend?'bg-warn-soft':low?'bg-bad-soft':'bg-paper'}`}>
                            {hasChildren ? (
                              <button aria-label="展开" type="button" onClick={() => toggleChildCollapse(c.id)} title={collapsed ? '展开子任务' : '收起子任务'} className="shrink-0 text-ink-mute hover:text-ink-soft">
                                {collapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                              </button>
                            ) : <span className="shrink-0 w-3" />}
                            <span className="flex-1 min-w-0 truncate text-ink-soft" title={c.title}>{c.title}</span>
                            {/* zx_20261011_4 M4: 已外派子任务的外派徽标（人话取 node-view 一处真源；点开下钻远端摘要） */}
                            {c.remote && (
                              <button type="button" onClick={()=>setOpenRemote(openRemote===c.id?null:c.id)}
                                title={c.remote.summary || '查看远端回传'}
                                className="shrink-0 text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent hover:bg-accent/15">
                                {orchestrationLabel(c.remote, c.status, remoteNameOf)}
                              </button>
                            )}
                            {/* Q1 修(zx_20260909): 子任务族验收卡状态须如实映射(TASK_STATUS_LABEL)，不得把 pending/executing 兜底成"已完成" */}
                            {/* zx_20261012_2 批二: 状态**如实映射**——`failed` 与 `archived` 不再混成"已失败/放弃"
                                （弃 ≠ 败；`TASK_STATUS_LABEL` 已各自有词：失败 / 已归档） */}
                            <span className="text-ink-mute shrink-0">{statusText(TASK_STATUS_LABEL, c.status)}</span>
                            {/* zx_20261128_2 B4：父任务视图一眼看出「这个孩子走的是另一条岗位线」。 */}
                            {c.positionDiff && (
                              <span
                                title={c.positionDiff.applied ? '实际岗位与父任务不同（自动匹配）' : '建议岗位与父任务不同（待采纳）'}
                                className="shrink-0 text-micro px-1.5 py-0.5 rounded-full border border-accent/30 bg-accent-soft text-accent"
                              >
                                岗≠父{c.positionDiff.applied ? '' : '（待采纳）'}
                              </span>
                            )}
                            {unmet && <span title="该子任务已完成，但验收未达且未豁免——父任务不会收口；请打开子任务逐条豁免或补做" className="shrink-0 text-micro px-1.5 py-0.5 rounded-full border border-bad/30 bg-bad-soft text-bad font-medium">验收未达</span>}
                            {/* zx_20261106_1 M7: 判据**来源**上屏——派生不是模型给的、更不是人工许诺的；
                                无该键（老数据）时如实不显示，不补一个"缺失"。 */}
                            {(() => {
                              const src = c.acceptanceSource;
                              if (!src) return null;
                              const derived = src === 'derived_parent' || src === 'derived_generic';
                              const cls = src === 'missing' ? 'bg-bad-soft text-bad'
                                : derived ? 'bg-warn-soft text-warn'
                                : 'bg-accent-soft text-accent';
                              const tip = derived ? '自动派生，未经人工确认'
                                : src === 'missing' ? '该子任务没有可核对的验收判据'
                                : src === 'intentional_empty' ? '拆解时明确记为"有意留空"'
                                : '判据由模型给出';
                              return <span title={tip} className={`shrink-0 text-micro px-1.5 py-0.5 rounded-full ${cls}`}>{ACCEPTANCE_SOURCE_LABEL[src]}</span>;
                            })()}
                            {score!=null && <span className={`shrink-0 font-medium ${score>=60?'text-ok':'text-bad'}`}>{score}分</span>}
                            {typeof c.tokens==='number' && c.tokens>0 && <span className="shrink-0 text-ink-mute">{formatTokens(c.tokens)}t</span>}
                            {/* zx_20261210_1 S3（I14）：pending 子任务也给人工资格——标记完成/放弃（此前只能先“执行”）。 */}
                            {c.status === 'pending' && <>
                              <button type="button" onClick={()=>childStatus(c.id,'completed')} className="text-micro px-1.5 py-0.5 bg-ok-soft text-ok rounded hover:bg-ok-soft shrink-0">标记完成</button>
                              <button type="button" onClick={()=>void childArchive(c.id)} className="text-micro px-1.5 py-0.5 bg-paper text-ink-soft rounded hover:bg-line shrink-0">放弃</button>
                            </>}
                            {pend && <>
                              <button type="button" onClick={()=>childResume(c.id)} className="text-micro px-1.5 py-0.5 bg-accent-soft text-accent rounded hover:bg-accent-soft shrink-0">恢复</button>
                              <button type="button" onClick={()=>childStatus(c.id,'completed')} className="text-micro px-1.5 py-0.5 bg-ok-soft text-ok rounded hover:bg-ok-soft shrink-0">标记完成</button>
                              {/* zx_20261012_2 批二: 子任务族卡的「放弃」改走**归档**态（此前标成 `failed` ⇒
                                  被 `failedChildren` 当成失败子挡住父收口——用户明明已处置过它） */}
                              <button type="button" onClick={()=>void childArchive(c.id)} className="text-micro px-1.5 py-0.5 bg-paper text-ink-soft rounded hover:bg-line shrink-0">放弃</button>
                            </>}
                            <button type="button" title="打开子任务" onClick={()=>navigate(`/tasks/${c.id}`)} className="shrink-0 text-ink-mute hover:text-accent">↗</button>
                          </div>
                          {/* zx_20261105_1 M9: 归档子的因由与时刻——同一读点回传；无理由如实写「未填写理由」。 */}
                          {c.status === 'archived' && (
                            <div className="text-mini text-ink-mute ml-2 mb-1">
                              归档理由：{c.archiveReason ? c.archiveReason : <span className="text-ink-mute">未填写理由</span>}
                              {c.archivedAt ? <span className="text-ink-mute"> · {formatTimeOrRaw(c.archivedAt)}</span> : null}
                            </div>
                          )}
                          {/* zx_20261105_1 M4: 子代理结构化结论（结论 / 摘要 / 台账限定）——unknown 走中性灰，
                              不与 fail 混同；缺失时如实说「未提供结构化结论」，不补 pass。 */}
                          {c.isSubagent && (() => {
                            const r = c.subagentResult ?? null;
                            const verdict = r?.verdict ?? null;
                            const cls = verdict === 'pass'
                              ? 'text-ok bg-ok-soft border-ok/30'
                              : verdict === 'fail'
                                ? 'text-bad bg-bad-soft border-bad/30'
                                : 'text-ink-soft bg-paper border-line';
                            const label = verdict === 'pass' ? '通过'
                              : verdict === 'fail' ? '未通过'
                              : verdict === 'unknown' ? '未判明'
                              : '未提供结构化结论';
                            return (
                              <div className={`text-mini border rounded px-2 py-1 ml-2 mb-1 ${cls}`}>
                                <span className="font-medium">子代理结论：{label}</span>
                                {r?.summary ? <span> · {r.summary}</span> : null}
                                {r && r.limitations.length > 0 && (
                                  <div className="mt-0.5 text-ink-mute">限定：{r.limitations.join('；')}</div>
                                )}
                              </div>
                            );
                          })()}
                          {/* zx_20261011_4 M4: 远端回传摘要下钻——如实标注 N5 边界（远端自报 ≠ 本机复核） */}
                          {/* zx_20261030_1 M4：回执核对三态（核对通过/自报不全/核对失败）；旧行无回执 ⇒ 回落旧边界话 */}
                          {c.remote && openRemote===c.id && (() => {
                            const receipt = remoteReceiptOf(c.remote.result);
                            const noteCls = receipt?.verdict === 'verified' ? 'text-ok'
                              : receipt?.verdict === 'failed' ? 'text-bad' : 'text-accent';
                            return (
                              <div className="text-mini text-ink-mute bg-accent-soft/60 border border-accent/25 rounded px-2 py-1 ml-2 mb-1">
                                {/* zx_20261101_2 M4：改派史（首派 + 换过谁）——只在外派记录 >1 时出现 */}
                                {c.remote.attempts && c.remote.attempts.length > 1 && (
                                  <div className="mb-0.5">外派记录：{remoteAttemptsLabel(c.remote.attempts, remoteNameOf)}</div>
                                )}
                                <span className={noteCls}>{remoteResultNote(c.remote.result)}</span>
                                {/* zx_20261104_3 M2：派单理由（ANS 选型快照随回传带回，缺则如实说未提供） */}
                                <div className="text-ink-mute">派单理由：{selectionReasonOf(c.remote.selection)}</div>
                                {c.remote.summary
                                  ? <span> · 远端摘要：{c.remote.summary}</span>
                                  : <span> · 远端尚未回传摘要</span>}
                                {c.remote.resultAt && <span className="ml-1 text-ink-mute">（回传于 {c.remote.resultAt}）</span>}
                              </div>
                            );
                          })()}
                          </Fragment>
                        );
                      })}
                    </div>
                    {familyDigest && (
                      <p className="text-mini text-accent mt-2">族扬弃小结：{digestLineText({ status: familyDigest.failed > 0 ? 'failed' : 'completed', steps: familyDigest.steps, deviations: familyDigest.deviations, signals: familyDigest.signals, memoryInjections: familyDigest.memoryInjections, failed: familyDigest.failed })}{familyDigest.lowQuality > 0 ? `（含低质 <60 子项 ${familyDigest.lowQuality}）` : ''}</p>
                    )}
                    {familyChildren.every(c=>['completed','failed'].includes(c.status)) ? (
                      <p className={`text-xs mt-2 ${familyChildren.some(c=>c.status==='failed'||(c.status==='completed'&&typeof c.score==='number'&&c.score<60))?'text-warn':'text-ok'}`}>
                        {familyChildren.some(c=>c.status==='failed')||familyChildren.some(c=>c.status==='completed'&&typeof c.score==='number'&&c.score<60)?'族验收：存在失败或低质(<60)子项，建议处理后再收口':'族验收：全部子项已终态（待人工/回归确认达标）'}
                      </p>
                    ) : (
                      <p className="text-xs text-warn mt-2">仍有子任务未完成，父任务不应 finalize（B2 门已拦截）。</p>
                    )}
                    {syncPlan.skip.length === 0 && syncPlan.direct.length + syncPlan.needsConfirm.length > 0 && (
                      <>
                        {syncPlan.needsConfirm.length > 0 && (
                          <p className="text-mini text-warn mt-2">{syncPlan.needsConfirm.length} 个子任务未验收（无验收账）；同步前会二次确认，并写入「未验收手动同步」留痕。</p>
                        )}
                        <button type="button" onClick={syncFamilyMilestones} className="mt-2 text-mini px-2 py-1 bg-ok text-paper rounded hover:bg-ok">
                          {syncPlan.needsConfirm.length === 0
                            ? '族验收通过 → 同步方案里程碑(done)'
                            : `同步方案里程碑（${syncPlan.needsConfirm.length} 个未验收，按完成状态）`}
                        </button>
                      </>
                    )}
                  </div>
  );
}
