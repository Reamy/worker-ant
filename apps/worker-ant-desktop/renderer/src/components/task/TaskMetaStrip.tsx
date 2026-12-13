/**
 * zx_20261128_1 片 5（§14 第 4 步）：头部元信息段——归档理由/时刻、模板匹配依据、引擎拆解溯源、七源分账。
 * **整块原样搬出**（JSX 与注释逐字未改）；依赖面实测 11 个，分两组（`meta` / `ledger`）。
 */
import type { ReactNode } from 'react';
import { formatTimeOrRaw, formatTokens } from '../../lib/format';
// zx_20261205_4 B1：拆分建议（只读提示，不自动建单）。
import TaskSplitHint from './TaskSplitHint';
// zx_20261205_4 D2：生效预算读数（策略 vs 任务预算，real/legacy）。
import TaskBudgetHint from './TaskBudgetHint';

export interface TaskMetaStripProps {
  meta: {
    task: any; archiveReason: any; archivedAt: any;
    matchedInfo: any; engineDecomposed: any;
    runBuild: any; staleRunBuild: any; completionQuality: any;
    /** zx_20261204_10 S2：验收三态（reason==='no_user_criteria' 时任务头显式提示不可验收）。 */
    acceptance?: { verified?: boolean; reason?: string; criteria_total?: number } | null;
  };
  ledger: { tokenBreakdown: any; executionMetrics?: unknown };
}

export function TaskMetaStrip(props: TaskMetaStripProps): ReactNode {
  const { task, archiveReason, archivedAt, matchedInfo, engineDecomposed, runBuild, staleRunBuild, completionQuality, acceptance } = props.meta;
  const { tokenBreakdown, executionMetrics } = props.ledger;
  // zx_20261204_3 S3「省」：折叠账的读法收在组件里（页面行数有棘轮；`shadow` 的省比是假定值）。
  const toolFold = (() => {
    const raw = (executionMetrics as { tool_fold?: unknown } | undefined)?.tool_fold;
    if (!raw || typeof raw !== 'object') return null;
    const o = raw as Record<string, unknown>;
    const rawChars = Number(o.rawChars) || 0;
    const foldedChars = Number(o.foldedChars) || 0;
    if (rawChars <= 0) return null;
    return {
      mode: String(o.mode ?? ''),
      calls: Number(o.calls) || 0,
      foldedCalls: Number(o.foldedCalls) || 0,
      rawChars,
      foldedChars,
      savedPct: Math.max(0, Math.round((1 - foldedChars / rawChars) * 100)),
    };
  })();
  return (
    <>
                      {/* zx_20261105_1 M9: 归档不是黑洞——理由与时刻在头部副标题如实可见；
                          没有理由就写「未填写理由」，不编造一句看起来像理由的话。 */}
                      {task.status === 'archived' && (
                        <p className="text-xs mt-1 flex items-center gap-1.5 flex-wrap">
                          <span className="text-ink-mute">归档理由：</span>
                          {archiveReason
                            ? <span className="text-ink-soft break-words">{archiveReason}</span>
                            : <span className="text-ink-mute">未填写理由</span>}
                          {archivedAt && <span className="text-ink-mute">· {formatTimeOrRaw(archivedAt)}</span>}
                        </p>
                      )}
                      {/* B2: 模板匹配依据——为什么套用了这个模板拆解 */}
                      {matchedInfo && <p className="text-mini text-accent mb-1 flex items-center gap-1.5 flex-wrap"><span className="font-medium">🧩 模板拆解</span><span className="text-ink-mute">模板 {matchedInfo.tpl}</span>{matchedInfo.method === 'semantic' ? <span className="px-1.5 py-0.5 rounded-full bg-accent-soft text-accent">语义匹配{matchedInfo.sim != null ? ` 相似度 ${matchedInfo.sim}` : ''}</span> : <span className="px-1.5 py-0.5 rounded-full bg-accent-soft text-accent">关键词匹配</span>}{matchedInfo.field ? <span className="px-1.5 py-0.5 rounded-full bg-paper text-ink-soft">命中{matchedInfo.field === 'title' ? '标题' : '描述'}</span> : null}{matchedInfo.kw.length > 0 && <span className="text-ink-mute">命中: {matchedInfo.kw.join('、')}</span>}</p>}
                      {/* zx_20261002 M7: 引擎路拆解溯源——无模板者由"引擎自动拆解"补上，不再恒隐藏（依据见会话流 [智能拆解]） */}
                      {engineDecomposed && <p className="text-mini text-accent mb-1 flex items-center gap-1.5 flex-wrap"><span className="font-medium">🧩 引擎自动拆解</span><span className="px-1.5 py-0.5 rounded-full bg-accent-soft text-accent">无匹配模板 · 按任务复杂度自动拆分</span><span className="text-ink-mute">共 {engineDecomposed.count} 个子任务，拆解依据见会话流 [智能拆解] 记录</span></p>}
                      {task.description && <details className="mt-1"><summary className="cursor-pointer text-mini text-ink-mute">任务描述（{task.description.length} 字，点击展开）</summary><p className="text-sm text-ink-mute whitespace-pre-wrap max-h-64 overflow-auto mt-1">{task.description}</p></details>}
                      <TaskSplitHint task={task} />
                      <TaskBudgetHint task={task} />
                      {/* A_20261205_5 G：真实口径已超预算但门值仍 legacy（闸未开）——头部可见，不只在 checks 里。 */}
                      {(() => {
                        let realOver: any = null;
                        try { realOver = JSON.parse(String(task?.context_json || '{}')).budget_real_over; } catch { realOver = null; }
                        if (!realOver) return null;
                        const pct = Math.round(Number(realOver.tokenRatio || realOver.costRatio || 0) * 100);
                        const tok = realOver.maxTokens ? `Token ${formatTokens(realOver.tokens)}/${formatTokens(realOver.maxTokens)}` : '';
                        const cost = realOver.maxCost ? `费用 ¥${Number(realOver.cost || 0).toFixed(2)}/¥${Number(realOver.maxCost).toFixed(2)}` : '';
                        return (
                          <p className="text-mini text-warn mt-1" title="context_json.budget_real_over：真实累计已超项目预算，但 engine.token_gate_on_real_usage=false，当前按 legacy 口径放行。">
                            真实预算 {pct}%（闸未开）：{[tok, cost].filter(Boolean).join(' · ')}；请在「设置 → 高级 → 引擎行为」复核预算后开启真实闸。
                          </p>
                        );
                      })()}
  {completionQuality?.feedback && <p className="text-xs text-ink-mute mt-1">{completionQuality.feedback}</p>}
                      {/* zx_20261204_10 S2：没写验收标准 ⇒ 完成也判不了对错，任务头必须如实说，不留给用户猜。 */}
                      {acceptance?.reason === 'no_user_criteria' && (
                        <p className="text-mini text-warn mt-1" title="本任务没有用户验收标准（acceptance_check.reason=no_user_criteria）——「已完成」不等于「已验收」。">
                          未设判据（不可验收）：本任务完成后引擎判不了对错；请在任务「编辑」里补验收标准后重试，或人工复核产出。
                        </p>
                      )}
                      {/* zx_20261204_10 S4：把「被上限截断」与「已完成」分开说——不把被迫收尾演成达成。 */}
                      {completionQuality?.close_reason === 'step_cap' && (
                        <p className="text-mini text-warn mt-1" title="completion_quality.close_reason=step_cap；goal_achieved 未达成。">
                          步数截断收口（未达成）：本轮被步数上限截断后按完成收口，目标未全部达成；可「重试（清空重跑）」或补任务继续。
                        </p>
                      )}
                      {completionQuality?.close_reason === 'budget_cap' && (
                        <p className="text-mini text-warn mt-1" title="completion_quality.close_reason=budget_cap；goal_achieved 未达成。">
                          预算截断收口（未达成）：本轮被 token 预算上限截断后按完成收口，目标未全部达成；可「重试（清空重跑）」或补任务继续。
                        </p>
                      )}
                      {/* zx_20261018_1 批七「账」: 七源分账与裁剪数上屏（中文标签，renderer 是词表第二落点） */}
                      {tokenBreakdown && <p className="text-mini text-ink-mute mt-1 flex items-center gap-1.5 flex-wrap" title="开局上下文快照按来源拆分（字符÷4 估算 token）；超裁剪线时按 知识→记忆→历史 顺序裁剪，用户请求/验收标准/系统骨架不裁。这是快照，不是累计消耗">
                        <span className="font-medium text-ink-soft">Token 分账</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-paper">系统 {formatTokens(tokenBreakdown.system)}</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-warn-soft text-warn">记忆 {formatTokens(tokenBreakdown.memory)}</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-accent-soft text-accent">知识 {formatTokens(tokenBreakdown.knowledge)}</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-accent-soft text-accent">历史 {formatTokens(tokenBreakdown.history)}</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-paper">工具 {formatTokens(tokenBreakdown.tools)}</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-ok-soft text-ok">用户 {formatTokens(tokenBreakdown.user)}</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-accent-soft text-accent">产出 {formatTokens(tokenBreakdown.output)}</span>
                        <span className="font-medium text-ink-soft">初始上下文+产出 {formatTokens(tokenBreakdown.total)}（快照）</span>
                        {tokenBreakdown.budget > 0 && <span>裁剪线 {formatTokens(tokenBreakdown.budget)}</span>}
                        <span>{tokenBreakdown.trimmedTotal > 0 ? `已裁剪 ${tokenBreakdown.trimmedTotal} 字符` : '未裁剪'}</span>
                        {tokenBreakdown.overBudget && <span className="text-bad font-medium">裁剪后仍超预算</span>}
                      </p>}
                      {/* zx_20261204_3 S3「省」：工具输出折叠账——mode 必须一起说，shadow 不得当成已省。 */}
                      {toolFold && (() => {
                        const label = toolFold.mode === 'on' ? '已开启' : toolFold.mode === 'shadow' ? '只记账（未生效）' : toolFold.mode === 'off' ? '已关闭' : toolFold.mode || '未知';
                        return (
                          <p className="text-mini text-ink-mute mt-1 flex items-center gap-1.5 flex-wrap" title="工具输出在进模型前折成头/关键行/尾；原文可在本轮用 retrieve_tool_output 回取。只记账模式不改变模型输入。">
                            <span className="font-medium text-ink-soft">工具输出折叠</span>
                            <span className="px-1.5 py-0.5 rounded-full bg-paper">{label}</span>
                            <span>{Number(toolFold.rawChars).toLocaleString()} 字符 → {Number(toolFold.foldedChars).toLocaleString()} 字符</span>
                            <span>{Number(toolFold.foldedCalls)}/{Number(toolFold.calls)} 次折叠</span>
                            {toolFold.mode === 'on' && <span className="text-ok">省 {Number(toolFold.savedPct)}%</span>}
                            {toolFold.mode === 'shadow' && <span className="text-warn">若开启可省 {Number(toolFold.savedPct)}%（未生效）</span>}
                          </p>
                        );
                      })()}
    </>
  );
}
