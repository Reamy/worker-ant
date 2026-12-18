/**
 * zx_20261128_1 片 1：任务详情「验收标准核对」块（`id="acceptance-check"`）。
 *
 * 从 `TaskDetailPage.tsx` **整块搬出，JSX 逐字未改**——只把它引用的页面作用域名字按语义分成四组 props。
 * 依赖面由 `scripts/tool-taskdetail-deps.mjs` 扫出（17 个，含肉眼容易漏的局部派生值）。
 */
import type { ReactNode } from 'react';
import { Target } from 'lucide-react';
import { UNVERIFIED_REASON_LABEL as ACCEPTANCE_REASON_LABEL, isUnjudgedReason } from '../../../../src/main/core/acceptance-check.js';
import { isTerminalStatus } from '../../../../src/main/core/status-terms.js';
import { formatTimeOrRaw } from '../../lib/format';

export interface TaskAcceptanceProps {
  check: { acceptanceCheck: any; acceptanceVisible: boolean; acceptanceFromSnapshot: boolean };
  waiver: { acceptanceWaivedCount: number; waiverByCriterion: any; setWaiveTarget: (v: any) => void; setWaiveReason: (v: any) => void };
  draft: { criteriaDraft: string; setCriteriaDraft: (v: any) => void; suggestedCriteria: any; handleSaveCriteria: (...a: any[]) => any };
  flags: { task: { id: string; status?: string }; actionLocked: boolean };
  /** zx_20261208_6 S1-4：未判成项的「重新判卷」（completed/paused/failed 可用）。 */
  rejudge: { onRejudge: () => void; busy: boolean };
}

export function TaskAcceptance(props: TaskAcceptanceProps): ReactNode {
  const { acceptanceCheck, acceptanceVisible, acceptanceFromSnapshot } = props.check;
  const { acceptanceWaivedCount, waiverByCriterion, setWaiveTarget, setWaiveReason } = props.waiver;
  const { onRejudge, busy } = props.rejudge;
  const { criteriaDraft, setCriteriaDraft, suggestedCriteria, handleSaveCriteria } = props.draft;
  const { task, actionLocked } = props.flags;
  // zx_20261218_13 B5（M-19）：未判成分支里的明确未达项（未豁免）——有则逐条渲染并给「豁免此条」。
  const unjudgedFailed = (acceptanceCheck.failed ?? []) as Array<{ criterion?: string; reason?: string; waived?: boolean; evidence_refs?: string[]; command?: string; exit_code?: number; output_tail?: string }>;
  const unjudgedUnwaived = unjudgedFailed.filter((f) => f.waived !== true);
  return (
                  <div id="acceptance-check" className="bg-surface rounded-control border p-4">
                    <h4 className="font-medium mb-2 text-sm flex items-center gap-1"><Target className="w-4 h-4 text-accent"/>验收标准核对 {acceptanceFromSnapshot && <span className="text-ink-mute font-normal">· 归档时快照</span>} {acceptanceCheck.verified === false
                      ? <span className="text-xs text-warn font-normal">{acceptanceCheck.reason === 'no_criteria' ? '(未设验收标准 · 未验收)'
                        : acceptanceCheck.reason === 'no_user_criteria' ? `(引擎代拟 ${(acceptanceCheck.proposed ?? []).length} 条 · 未验收)`
                        // zx_20260920_1 M3（面二）: 此前这里是一句**不查词表的硬话术**（"未核验 · 尝试于 X"）——
                        //   新增成因码（`output_insufficient`：产出内容不充分、本 run **从未进入验收判定**）在任务
                        //   详情页就看不见，只见到一句含糊的"未核验"。本仓既有纪律：**renderer 是词表的第二个落点**。
                        //   成因**点名**（查同一份 `ACCEPTANCE_REASON_LABEL`），落款仍带"尝试于"（它是尝试时刻，不是结论时刻）。
                        : `(${ACCEPTANCE_REASON_LABEL[(acceptanceCheck.reason ?? '') as keyof typeof ACCEPTANCE_REASON_LABEL] ?? '未核验'}${acceptanceCheck.checked_at ? ` · 尝试于 ${formatTimeOrRaw(acceptanceCheck.checked_at)}` : ''})`}</span>
                      : <span className="text-xs text-ink-mute font-normal">({(acceptanceCheck.passed ?? []).length} 通过 · {(acceptanceCheck.failed ?? []).filter((f: any) => (f as { waived?: boolean }).waived !== true).length} 未达{acceptanceWaivedCount > 0 ? ` · ${acceptanceWaivedCount} 已豁免` : ''}{acceptanceCheck.checked_at ? ` · ${formatTimeOrRaw(acceptanceCheck.checked_at)}` : ''})</span>}</h4>
                    {acceptanceCheck.verified === false ? (
                      // zx_20260915 P0-2(d): 三态之一「无标准」单列——它不是"核对失败"（重跑也不会变），
                      // 给出的话术也必须不同：该补的是标准，不是重跑。另三种成因仍走下面那句。
                      acceptanceCheck.reason === 'no_criteria' ? (
                        <div className="border-l-2 border-warn/30 bg-warn-soft/50 pl-3 py-2 text-xs text-warn">
                          <p className="font-medium">未设验收标准（未验收）</p>
                          <p className="mt-0.5 text-warn">该任务创建时未填验收标准，无从核对——「已完成」不等于「已验收」。如需可核对的结论，请补填验收标准后重跑该任务。</p>
                          {isTerminalStatus(task.status) ? (
                            <p className="mt-1.5 text-warn">补填不会回溯本次执行：本次结论仍按「未设验收」记账。</p>
                          ) : (
                            <div className="mt-2 flex items-center gap-2">
                              <input value={criteriaDraft} onChange={e=>setCriteriaDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')handleSaveCriteria(task.id);}} placeholder="补写可核对的验收标准" className="flex-1 px-2 py-1 border border-warn/30 rounded text-xs bg-surface text-warn"/>
                              <button type="button" onClick={()=>handleSaveCriteria(task.id)} disabled={!criteriaDraft.trim()||actionLocked} className="shrink-0 px-2 py-1 bg-warn text-paper rounded text-xs hover:bg-warn disabled:opacity-50 disabled:cursor-not-allowed">补填验收标准</button>
                            </div>
                          )}
                          {/* zx_20261105_1 M7：候选只提示——点「采用」才写入判据列；采用不改变本次「未验收」的记账。 */}
                          {suggestedCriteria.length > 0 && (
                            <div className="mt-2 border-t border-warn/30 pt-2">
                              <p className="text-warn">以下候选由任务文本推导（引擎登记或文本依据；<b>未采用前不算用户判据</b>）：</p>
                              <ul className="mt-1 space-y-1">
                                {suggestedCriteria.map((c: any) => (
                                  <li key={c} className="flex items-center gap-2">
                                    <span className="flex-1 break-all">{c}</span>
                                    <button type="button" onClick={()=>handleSaveCriteria(task.id, c)} disabled={actionLocked} className="shrink-0 px-2 py-0.5 rounded border border-warn/30 text-warn hover:bg-warn-soft disabled:opacity-50">采用</button>
                                  </li>
                                ))}
                              </ul>
                              <button type="button" onClick={()=>handleSaveCriteria(task.id, suggestedCriteria.join('\n'))} disabled={actionLocked} className="mt-1 px-2 py-0.5 rounded bg-warn text-paper hover:bg-warn disabled:opacity-50 disabled:cursor-not-allowed">全部采用</button>
                            </div>
                          )}
                        </div>
                      ) : acceptanceCheck.reason === 'no_user_criteria' ? (
                        // zx_20260916 M1（维特根斯坦·家族相似 / 道德经·七十一章「知不知，上」）:
                        // 「无人许诺」分两种——上面那支是"也没人代拟"，本支是"引擎代拟并逐条自核"。
                        // **代拟 ≠ 许诺**：故不打 ✓、不计入"已验收"，只把代拟项与自核结论**摊开给人看**。
                        <div className="border-l-2 border-accent/30 bg-accent-soft/50 pl-3 py-2 text-xs text-accent">
                          <p className="font-medium">引擎代拟 {(acceptanceCheck.proposed ?? []).length} 条判据（未验收）</p>
                          <p className="mt-0.5 text-accent">该任务无人许诺验收判据，引擎按任务自身内容代拟了以下可核对项并逐条自核。<b>代拟不等同于验收</b>——「已完成」仍不等于「已验收」。</p>
                          <ul className="mt-1.5 space-y-1">
                            {(acceptanceCheck.proposed_checked ?? []).map((c: any, i: any) => (
                              <li key={i} className="flex items-start gap-1.5">
                                <span className={c.passed ? 'text-ok' : 'text-warn'}>{c.passed ? '✓' : '✗'}</span>
                                <span>
                                  <span>{c.criterion}</span>
                                  <span className="text-accent">（依据：{c.basis}）</span>
                                  {c.note && <span className="text-warn"> {c.note}</span>}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : isUnjudgedReason(acceptanceCheck.reason) ? (
                        // zx_20260923_1 M2（渲染层是词表的第二个落点）：**「有题未判成」**——
                        //   题目在（任务上写了验收标准），本轮却没取得核对结论。判据在 `UNJUDGED_REASONS`
                        //   一处真源（不在此手抄三码清单）。此前这句写死"不阻断收口"——M2 之后它**会**阻断，
                        //   原话即名实不符（真库标本 `a290ae2b` 走的正是这一支）。
                        <div className="border-l-2 border-warn/30 bg-warn-soft/50 pl-3 py-2 text-xs text-warn">
                          <p className="font-medium">本次未取得核对结论（{ACCEPTANCE_REASON_LABEL[(acceptanceCheck.reason ?? '') as keyof typeof ACCEPTANCE_REASON_LABEL] ?? acceptanceCheck.reason ?? '原因未知'}）</p>
                          <p className="mt-0.5 text-warn"><b>未核验不等于通过</b>——本任务有验收判据却没判成，故<b>未标完成</b>，已暂停待人工。请核验产出后点「重新判卷」（恢复本身不会重判）{unjudgedUnwaived.length > 0 ? `，或对下列 ${unjudgedUnwaived.length} 条未达项逐条「豁免此条」（只记用户接受、不改判卷结论）后按「标记完成」` : ''}。</p>
                          {/* zx_20261109_1 B5：判据回显缺失的可统计事实——计数与明细对不上，不许按"全过"记账。 */}
                          {acceptanceCheck.reason === 'criteria_echo_missing' && (acceptanceCheck.criteria_echo_missing ?? 0) > 0 && (
                            <p className="mt-0.5 text-warn">有 {acceptanceCheck.criteria_echo_missing} 条判据无法与模型回话一一对应（判据回显缺失）。</p>
                          )}
                          {/* zx_20261218_13 B5（M-19）：未判成分支也要把明确未达项摊开（旧实现只给重新判卷，文案却提逐条豁免）。 */}
                          {unjudgedFailed.length > 0 && (
                            <div className="mt-2 space-y-1.5">
                              {unjudgedFailed.map((f, i) => {
                                const waiveOn = f.waived === true;
                                const wv = waiverByCriterion.get(String(f.criterion ?? '').trim());
                                return (
                                  <div key={`uf${i}`} className={waiveOn ? 'border-l-2 border-warn/30 bg-warn-soft/50 pl-3 py-1' : 'border-l-2 border-bad/30 bg-bad-soft/50 pl-3 py-1'}>
                                    <div className="flex items-start gap-2">
                                      <p className={`text-xs ${waiveOn ? 'text-warn' : 'text-bad'}`}><span className="font-medium">{waiveOn ? '⚑ 已豁免' : '✗'} {f.criterion || '（未命名判据）'}</span></p>
                                      {!waiveOn && (
                                        <button type="button" onClick={() => { setWaiveTarget({ criteria: [String(f.criterion ?? '')] }); setWaiveReason(''); }} disabled={actionLocked} className="ml-auto shrink-0 text-micro px-1.5 py-0.5 rounded border border-warn/30 bg-surface text-warn hover:bg-warn-soft disabled:opacity-50 disabled:cursor-not-allowed">豁免此条</button>
                                      )}
                                    </div>
                                    {f.reason && <p className="text-xs text-ink-mute mt-0.5">原因：{f.reason}</p>}
                                    {waiveOn && <p className="text-xs text-warn mt-0.5">豁免理由：{wv?.reason || '（理由未随归档快照保留）'}</p>}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          {/* zx_20261208_6 S1-4：把"恢复继续/标记完成"之外的第三条路摆出来——用当前判据重判。 */}
                          <div className="mt-2 flex items-center gap-2">
                            <button type="button" onClick={onRejudge} disabled={busy} className="px-2 py-1 bg-accent text-paper rounded text-xs hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed">重新判卷</button>
                            <span className="text-warn/80">会调用模型并可能产生费用</span>
                          </div>
                        </div>
                      ) : (
                      <div className="border-l-2 border-warn/30 bg-warn-soft/50 pl-3 py-2 text-xs text-warn">
                        <p className="font-medium">本次未取得核对结论（{ACCEPTANCE_REASON_LABEL[(acceptanceCheck.reason ?? '') as keyof typeof ACCEPTANCE_REASON_LABEL] ?? acceptanceCheck.reason ?? '原因未知'}）</p>
                        <p className="mt-0.5 text-warn">已如实记账，不阻断收口——如需逐条核对结论请重跑该任务（或检查模型可用性）。</p>
                      </div>
                      )
                    ) : (
                      <div className="space-y-1.5">
                        {/* zx_20261109_1 B5：逐条显示证据引用（仅展示，不重排）；旧账无引用 ⇒ 如实说"无引用记录"，不补造。 */}
                        {/* zx_20261208_3「映」：通过项优先显示**所执行命令 + 退出码**（收口当屏即时复现，不留待翻找）；
                            无绑定命令的纯文档判据（如"报告含三节"）才回落显示引用清单。 */}
                        {(acceptanceCheck.passed ?? []).map((c: any, i: any) => {
                          const it = acceptanceCheck.items?.find((x: any) => x.criterion === c);
                          const refs = it?.evidence_refs ?? [];
                          const cmd = typeof it?.command === 'string' && it.command.trim() ? it.command : '';
                          const exitTxt = it?.exit_code == null ? '-' : String(it.exit_code);
                          return (
                            <div key={`ap${i}`} className="border-l-2 border-ok/30 bg-ok-soft/50 pl-3 py-1 text-xs text-ink-soft">
                              <span className="text-ok mr-1.5">✓ 已达成</span>{c}
                              {cmd
                                ? <p className="text-xs text-ink-mute mt-0.5">命令：<span className="font-mono break-all">{cmd}</span> · 退出码：<span className="font-mono">{exitTxt}</span></p>
                                : refs.length > 0
                                  ? <p className="text-xs text-ink-mute mt-0.5">引用：{refs.join('、')}</p>
                                  : Array.isArray(acceptanceCheck.items) ? <p className="text-xs text-ink-mute mt-0.5">引用：无引用记录</p> : null}
                            </div>
                          );
                        })}
                        {(acceptanceCheck.failed ?? []).map((f: any, i: any) => {
                          const waiveOn = (f as { waived?: boolean }).waived === true;
                          const wv = waiverByCriterion.get(String(f.criterion ?? '').trim());
                          return (
                            <div key={`af${i}`} className={waiveOn ? 'border-l-2 border-warn/30 bg-warn-soft/50 pl-3 py-1' : 'border-l-2 border-bad/30 bg-bad-soft/50 pl-3 py-1'}>
                              <div className="flex items-start gap-2">
                                <p className={`text-xs ${waiveOn ? 'text-warn' : 'text-bad'}`}><span className="font-medium">{waiveOn ? '⚑ 已豁免' : '✗'} {f.criterion}</span></p>
                                {!waiveOn && (
                                  <button type="button" onClick={() => { setWaiveTarget({ criteria: [String(f.criterion ?? '')] }); setWaiveReason(''); }} disabled={actionLocked} className="ml-auto shrink-0 text-micro px-1.5 py-0.5 rounded border border-warn/30 bg-surface text-warn hover:bg-warn-soft disabled:opacity-50 disabled:cursor-not-allowed">豁免此条</button>
                                )}
                              </div>
                              {f.reason && <p className="text-xs text-ink-mute mt-0.5">原因：{f.reason}</p>}
                              {/* zx_20261208_3「映」：未通过项 → 绑定命令的命令与退出码 + 该命令**失败原文逐字保留**（不截断、不改写）。 */}
                              {f.command && <p className="text-xs text-ink-mute mt-0.5">命令：<span className="font-mono break-all">{f.command}</span> · 退出码：<span className="font-mono">{f.exit_code == null ? '-' : String(f.exit_code)}</span></p>}
                              {f.output_tail && <p className="text-xs text-ink-mute mt-0.5 whitespace-pre-wrap break-words">输出（原文）：{f.output_tail}</p>}
                              {waiveOn && <p className="text-xs text-warn mt-0.5">豁免理由：{wv?.reason || '（理由未随归档快照保留）'}</p>}
                              {(f.evidence_refs?.length ?? 0) > 0
                                ? <p className="text-xs text-ink-mute mt-0.5">引用：{(f.evidence_refs ?? []).join('、')}</p>
                                : Array.isArray(acceptanceCheck.items) ? <p className="text-xs text-ink-mute mt-0.5">引用：无引用记录</p> : null}
                            </div>
                          );
                        })}
                        {/* zx_20261212_2 B3（F17）：失败项也要有「重新判卷」入口——旧实现只在“未判成”分支渲染，
                            判了但未达时用户只能豁免或人工完成。 */}
                        {(acceptanceCheck.failed ?? []).some((f: any) => (f as { waived?: boolean }).waived !== true) && (
                          <div className="mt-1 flex items-center gap-2">
                            <button type="button" onClick={onRejudge} disabled={busy} className="px-2 py-0.5 bg-accent text-paper rounded text-xs hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed">重新判卷</button>
                            <span className="text-micro text-ink-mute">会调用模型并可能产生费用</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
  );
}
