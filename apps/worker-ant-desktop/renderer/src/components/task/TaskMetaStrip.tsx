/**
 * zx_20261128_1 片 5（§14 第 4 步）：头部元信息段——归档理由/时刻、模板匹配依据、引擎拆解溯源、七源分账。
 * **整块原样搬出**（JSX 与注释逐字未改）；依赖面实测 11 个，分两组（`meta` / `ledger`）。
 */
import type { ReactNode } from 'react';
import { formatTimeOrRaw, formatTokens } from '../../lib/format';

export interface TaskMetaStripProps {
  meta: {
    task: any; archiveReason: any; archivedAt: any;
    matchedInfo: any; engineDecomposed: any;
    runBuild: any; staleRunBuild: any; completionQuality: any;
  };
  ledger: { tokenBreakdown: any };
}

export function TaskMetaStrip(props: TaskMetaStripProps): ReactNode {
  const { task, archiveReason, archivedAt, matchedInfo, engineDecomposed, runBuild, staleRunBuild, completionQuality } = props.meta;
  const { tokenBreakdown } = props.ledger;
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
                      {task.description && <p className="text-sm text-ink-mute">{task.description}</p>}
  {completionQuality?.feedback && <p className="text-xs text-ink-mute mt-1">{completionQuality.feedback}</p>}
                      {/* zx_20261018_1 批七「账」: 七源分账与裁剪数上屏（中文标签，renderer 是词表第二落点） */}
                      {tokenBreakdown && <p className="text-mini text-ink-mute mt-1 flex items-center gap-1.5 flex-wrap" title="本次执行上下文按来源拆分（字符÷4 估算 token）；超预算时按 知识→记忆→历史 顺序裁剪，用户请求/验收标准/系统骨架不裁">
                        <span className="font-medium text-ink-soft">Token 分账</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-paper">系统 {formatTokens(tokenBreakdown.system)}</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-warn-soft text-warn">记忆 {formatTokens(tokenBreakdown.memory)}</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-accent-soft text-accent">知识 {formatTokens(tokenBreakdown.knowledge)}</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-accent-soft text-accent">历史 {formatTokens(tokenBreakdown.history)}</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-paper">工具 {formatTokens(tokenBreakdown.tools)}</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-ok-soft text-ok">用户 {formatTokens(tokenBreakdown.user)}</span>
                        <span className="px-1.5 py-0.5 rounded-full bg-accent-soft text-accent">产出 {formatTokens(tokenBreakdown.output)}</span>
                        <span className="font-medium text-ink-soft">合计 {formatTokens(tokenBreakdown.total)}</span>
                        {tokenBreakdown.budget > 0 && <span>预算 {formatTokens(tokenBreakdown.budget)}</span>}
                        <span>{tokenBreakdown.trimmedTotal > 0 ? `已裁剪 ${tokenBreakdown.trimmedTotal} 字符` : '未裁剪'}</span>
                        {tokenBreakdown.overBudget && <span className="text-bad font-medium">裁剪后仍超预算</span>}
                      </p>}
    </>
  );
}
