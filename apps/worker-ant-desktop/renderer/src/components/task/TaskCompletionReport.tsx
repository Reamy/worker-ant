/**
 * zx_20261128_1 片 12：完成态「交付报告」卡（目标达成 / 四宫格 / 达成凭据）。
 * **整块原样搬出**——JSX 与注释逐字未改；"何时算完成"的条件闸留在页面调用点（组件内不做状态判断）。
 */
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';

export interface TaskCompletionReportProps {
  report: {
    completionNotAchieved: boolean;
    completionQuality: any;
    goalInfo: any;
    delivTotal: number;
    outputValidations: Array<{ sufficient: boolean }> | null | undefined;
    retrospective: any[];
    finalizeChecks: string[] | null | undefined;
  };
}

export function TaskCompletionReport(props: TaskCompletionReportProps): ReactNode {
  const { completionNotAchieved, completionQuality, goalInfo, delivTotal, outputValidations, retrospective, finalizeChecks } = props.report;
  return (
    <>
                <div className={`rounded-control border p-4 ${completionNotAchieved ? 'bg-warn-soft/50 border-warn/30' : 'bg-surface border-ok/30'}`}>
                  <h4 className="font-medium mb-3 text-sm flex items-center gap-1"><Check className={`w-4 h-4 ${completionNotAchieved ? 'text-warn' : 'text-ok'}`}/>{completionNotAchieved ? '收口报告（未达目标）' : '交付报告'}</h4>
                  {goalInfo?.goal && <p className="text-sm text-ink-soft mb-2"><span className="text-xs text-ink-mute">目标达成：</span>{goalInfo.goal}</p>}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-center">
                    <div className="bg-ok-soft rounded-control p-2">
                      <p className={`text-lg font-bold ${(completionQuality?.score ?? 0)>=60?'text-ok':'text-warn'}`}>{completionQuality?.score ?? '-'}</p>
                      <p className="text-micro text-ok">完成质量分</p>
                    </div>
                    <div className="bg-accent-soft rounded-control p-2">
                      <p className="text-lg font-bold text-accent">{delivTotal}</p>
                      <p className="text-micro text-accent" title="本任务及子任务产出（task:get 子树聚合）">本任务（含子任务）{outputValidations ? ` · ${outputValidations.filter(v=>v.sufficient).length}/${outputValidations.length}通过` : ''}</p>
                    </div>
                    <div className="bg-accent-soft rounded-control p-2">
                      <p className="text-lg font-bold text-accent">{retrospective.length}</p>
                      <p className="text-micro text-accent">复盘教训</p>
                    </div>
                    <div className="bg-warn-soft rounded-control p-2">
                      <p className="text-lg font-bold text-warn">{finalizeChecks ? finalizeChecks.filter(c=>c.startsWith('[WARN]')||c.startsWith('[FAIL]')).length : 0}</p>
                      <p className="text-micro text-warn">待关注项</p>
                    </div>
                  </div>
                  {/* zx_20261104_1 M8: 达成凭据如实上屏——四态各自一句，`score_only` 不得冒充"已验收达成"。
                      只读标识，不接按钮/操作流。 */}
                  {(() => {
                    const ev = completionQuality?.goal_evidence;
                    // zx_20261106_1 M2：凭据句不得与账上结论相反。`score_only` 只说明"没有验收背书"，
                    //   达没达成以账上 `goal_achieved` 为准——否则同一张卡一边印「未达目标」一边印「达成」。
                    const label = ev === 'acceptance_passed' ? '已验收达成'
                      : ev === 'acceptance_passed_with_waivers' ? '已验收达成（含人工豁免）'
                      : ev === 'acceptance_failed' ? '验收未通过'
                      : ev === 'score_only' ? (completionQuality?.goal_achieved === false
                        ? (completionQuality?.premature === true ? '未达成（被迫收尾，仅凭分数推断，未验收）' : '未达成（仅按质量分推断，未验收）')
                        : '达成（仅按质量分推断，未验收）')
                      : ev === 'unjudged' ? '验收未判成（待重判）'
                      : ev === 'none' ? '未判定'
                      : null;
                    if (!label) return null;
                    const cls = (ev === 'acceptance_passed' || ev === 'acceptance_passed_with_waivers') ? 'bg-ok-soft text-ok border-ok/30'
                      : ev === 'acceptance_failed' ? 'bg-bad-soft text-bad border-bad/30'
                      : ev === 'unjudged' ? 'bg-warn-soft text-warn border-warn/30'
                      : ev === 'score_only' ? 'bg-warn-soft text-warn border-warn/30'
                      : 'bg-paper text-ink-soft border-line';
                    return (
                      <div className="mt-3 flex items-center gap-2 flex-wrap">
                        <span className={`text-xs px-2 py-0.5 rounded-full border ${cls}`}>达成凭据：{label}</span>
                        {completionQuality?.premature === true && (
                          <span className="text-xs px-2 py-0.5 rounded-full border bg-warn-soft text-warn border-warn/30" title="步数或预算触顶，任务被强制收尾">被迫收尾（步数/预算触顶）</span>
                        )}
                      </div>
                    );
                  })()}
                </div>
    </>
  );
}
