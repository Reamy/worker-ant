/**
 * zx_20261128_1 片 6：收口元信息段 —— 记账明细（预读/旁路/复盘）、为什么选它、完成来源、估时留痕、
 * 收口 checks 逐条着色、里程碑缺口升格。**整块原样搬出**（JSX 与注释逐字未改）。
 * 依赖面实测 14 个，按语义分三组（`ledger` / `model` / `close`）。
 */
import type { ReactNode } from 'react';
import { formatMoney, formatTokens } from '../../lib/format';
// zx_20261205_2 C1：收口 checks 按 run 分组——零依赖纯模块，渲染层可直接引。
import { groupChecksByRun } from '../../../../src/main/core/run-checks-view.js';

export interface TaskCloseMetaProps {
  ledger: { preludeTokens: any; sideTokensCe: any; bgReviewTokens: any };
  model: { modelSelection: any; PIN_SOURCE_LABEL: Record<string, string> };
  close: { completionVia: any; completionViaNote: any; estimateMissingNote: any; finalizeChecks: any; milestonesWithoutChildTasks: any[] };
}

export function TaskCloseMeta(props: TaskCloseMetaProps): ReactNode {
  const { preludeTokens, sideTokensCe, bgReviewTokens } = props.ledger;
  const { modelSelection, PIN_SOURCE_LABEL } = props.model;
  const { completionVia, completionViaNote, estimateMissingNote, finalizeChecks, milestonesWithoutChildTasks } = props.close;
  // zx_20261203_4 S5：收口 checks 里已有「未提交/未跟踪条目」的 [INFO]；升格为一行 warn，避免被当普通信息划走。
  const uncommittedCheck = Array.isArray(finalizeChecks)
    ? finalizeChecks.find((c: unknown) => typeof c === 'string' && c.startsWith('[INFO]') && /未提交\/未跟踪条目/.test(c))
    : null;
  // zx_20261205_2 C1：当前 run 默认展开；历史 run 折叠（旧任务无 run 前缀 ⇒ 全在 current，渲染不变）。
  const groupedChecks = groupChecksByRun(finalizeChecks);
  const checkLine = (c: string, i: number): ReactNode => (
    <p key={i} className={`text-xs ${c.startsWith('[PASS]')?'text-ok':c.startsWith('[WARN]')?'text-warn':c.startsWith('[FAIL]')?'text-bad':c.startsWith('[INFO]')?'text-accent':'text-ink-mute'}`}>{c}</p>
  );
  return (
    <>
                      {/* zx_20261107_1 B7: 三笔执行外记账（预读/旁路/复盘）从头部徽标行移到「记账明细」——
                          与上方上下文分账同一族（都是 token 账），头部只留 TaskHeader 那一处执行总数。 */}
                      {(preludeTokens!=null || (sideTokensCe!=null && sideTokensCe>0) || (bgReviewTokens!=null && bgReviewTokens>0)) && (
                        <p className="text-mini text-ink-mute mt-0.5 flex items-center gap-1.5 flex-wrap" title="执行外 token 记账明细（与上方上下文分账口径不同，各记账于其侧）">
                          <span className="font-medium text-ink-soft">记账明细</span>
                          {preludeTokens!=null&&<span className="text-accent" title="任务开始前的需求理解预读消耗（主要矛盾+立志+需求卡「三调合一」单次预读），不计入步进 token"> · 预读~{formatTokens(preludeTokens)}</span>}
                          {sideTokensCe!=null&&sideTokensCe>0&&<span className="text-warn" title="本次执行内旁路子 LLM（验收/内容校验/目标偏离核对）的估算 token，已并入上方总 token（账实相符）"> · 旁路~{formatTokens(sideTokensCe)}</span>}
                          {bgReviewTokens!=null&&bgReviewTokens>0&&<span className="text-accent" title="任务完成后后台复盘（background-review：三元组+记忆提取+复盘+行动转化）的估算 token，独立于执行预算"> · 复盘~{formatTokens(bgReviewTokens)}</span>}
                        </p>
                      )}
                      {/* zx_20261107_1 B6「信」: **为什么选它**——结构化选型记录（main 洗形后回传），
                          理由行与落账的 `[选型]` 逐字同源；旧任务无记录即不渲染（不拿空白冒充"已记录"）。 */}
                      {modelSelection && (
                        <details className="mt-1 text-mini text-ink-mute">
                          <summary className="cursor-pointer select-none">
                            为什么选它：<span className="font-medium text-ink-soft">{modelSelection.model}</span>
                            {modelSelection.pinned && <span className="ml-1 text-ink-mute">（{PIN_SOURCE_LABEL[modelSelection.pinned.source] ?? modelSelection.pinned.source}）</span>}
                          </summary>
                          <div className="mt-1 pl-2 border-l-2 border-line space-y-0.5">
                            <p className="break-words">{modelSelection.reason}</p>
                            <p>
                              单价 {formatMoney(modelSelection.inputPricePer1k, { digits: 4, currency: modelSelection.currency })}
                              {' / '}{formatMoney(modelSelection.outputPricePer1k, { digits: 4, currency: modelSelection.currency })}
                              <span className="text-ink-mute"> 每 1k tokens（输入 / 输出{modelSelection.currency ? `，${modelSelection.currency}` : '，币种未知'}）</span>
                            </p>
                            {modelSelection.pinned && (
                              <p>
                                用户指定：{PIN_SOURCE_LABEL[modelSelection.pinned.source] ?? modelSelection.pinned.source}
                                {' · '}{modelSelection.pinned.requested}
                                {modelSelection.pinned.applied
                                  ? <span className="text-ok">（本次已采用）</span>
                                  : <span className="text-warn">（不在本次可用池，已回落自动选型）</span>}
                              </p>
                            )}
                          </div>
                        </details>
                      )}
                      {/* zx_20260924_1 M9-c: 完成来源——「这个分是谁给的」。**只显示，不改判定**（V-8 已裁定）。 */}
                      {completionVia && <p className="text-mini text-ink-mute mt-1">完成来源：<span className="font-medium text-ink-mute">{completionVia}</span>{completionViaNote ? ` —— ${completionViaNote}` : ''}</p>}
                      {/* zx_20260924_1 M9-b: 无相似样本时的估时留痕——「没估时」不是"还没跑"，是"没有样本可依" */}
                      {estimateMissingNote && <p className="text-mini text-ink-mute mt-1">未估时：{estimateMissingNote}（本任务的步数预算按基础值计）</p>}
                      {/* B2 收口 checks 逐条着色——**renderer 是这份前缀词表的第二个落点**：main 侧新增一个前缀值
                          （zx_20260922_1 M5 加 `[INFO]`：世界模型审计的"未做判定"如实说明），此处必须**显式**列一档，
                          否则它会落进末尾的兜底灰、与"不认识的前缀"混同（`zx_20260912` G9 的老病）。 */}
                      {groupedChecks.current.length > 0 && <div className="mt-2 space-y-0.5">{groupedChecks.current.map(checkLine)}</div>}
                      {groupedChecks.history.length > 0 && (
                        <details className="mt-1 text-mini text-ink-mute">
                          <summary className="cursor-pointer select-none">查看历史轮次 checks（{groupedChecks.history.length} 条，非当前 run）</summary>
                          <div className="mt-1 space-y-0.5">{groupedChecks.history.map(checkLine)}</div>
                        </details>
                      )}
                      {uncommittedCheck && <p className="mt-2 px-2 py-1 rounded bg-warn-soft border border-warn/30 text-xs text-warn">未提交改动：本任务仍有未提交/未跟踪条目（项目约定要求提交；引擎不自动提交）。</p>}
                      {/* zx_20260924_1 M9-c: 里程碑缺口**升格**（原来是 finalize_checks 里的一句 [WARN]，条数不明、易被当过场）
                          ——「登记在板」≠「已执行」。⚠ **只显示，不拦截完成**（V-8 已裁定：本轮不动完成决定）。 */}
                      {milestonesWithoutChildTasks.length > 0 && <p className="mt-2 px-2 py-1 rounded bg-warn-soft border border-warn/30 text-xs text-warn">⚠️ {milestonesWithoutChildTasks.length} 个里程碑尚无对应子任务：{milestonesWithoutChildTasks.join('、')}（"登记在板上" ≠ "已执行"；本提示只报不拦，不影响完成判定）</p>}
    </>
  );
}
