/**
 * zx_20261128_1 片 13：任务详情「对话历史」卡。**整块原样搬出**（JSX 与注释逐字未改）。
 * 两个纯判据 `isToolCallRow` / `reusedSubagentOf` 随之搬来（页面内仅此一处使用，已一并迁走）。
 */
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { ChevronRight, MessageSquare } from 'lucide-react';
import { formatTimeOrRaw, formatTokens } from '../../lib/format';
import { isEngineDraftedTurn } from '../../../../src/main/core/turn-authorship.js';

const isToolCallRow = (c: { role: string; content?: string }): boolean =>
  c.role === 'system' && (c.content || '').startsWith('[工具调用]');

// zx_20261105_1 M8（维特根斯坦·意义即用法）：工具行是 `[工具名]\n{json}`；spawn_subagent 回
//   `reused:true` 表示**没有**新派发——在父任务会话里如实说出来，别让一行 JSON 冒充"已派出"。
function reusedSubagentOf(c: { role: string; content?: string }): { taskId: string; status?: string } | null {
  if (c.role !== 'tool') return null;
  const text = (c.content || '').trim();
  const head = '[spawn_subagent]';
  if (!text.startsWith(head)) return null;
  try {
    const parsed = JSON.parse(text.slice(head.length).trim()) as Record<string, unknown>;
    if (parsed?.reused !== true) return null;
    return { taskId: String(parsed.taskId ?? ''), status: parsed.status ? String(parsed.status) : undefined };
  } catch { return null; }
}

export interface TaskConversationCardProps {
  list: { convs: any[]; convTotal: number; convExhausted: boolean; convMoreBusy: boolean };
  fold: { showConvs: boolean; setShowConvs: Dispatch<SetStateAction<boolean>> };
  actions: { loadMoreConvs: () => void };
}

export function TaskConversationCard(props: TaskConversationCardProps): ReactNode {
  const { convs, convTotal, convExhausted, convMoreBusy } = props.list;
  const { showConvs, setShowConvs } = props.fold;
  const { loadMoreConvs } = props.actions;
  return (
    <>
              <div className="bg-surface rounded-control border p-4">
                <button type="button" onClick={() => setShowConvs((v) => !v)} className="w-full text-left font-medium text-sm text-ink-mute flex items-center gap-1">
                  <ChevronRight className={`w-4 h-4 text-ink-mute shrink-0 transition-transform ${showConvs ? 'rotate-90' : ''}`} />
                  <MessageSquare className="w-4 h-4 shrink-0" />对话历史 ({convTotal})
                </button>
                {showConvs && <div className="space-y-2 max-h-[60vh] overflow-y-auto mt-3">
                  {convs.map(c => {
                    const reused = reusedSubagentOf(c);
                    return (
                    // zx_20260916_3 M5（O-F）：引擎代拟的 `user` 行**不再冒充用户**——标签印「引擎」。
                    // 判据取真函数（不是"内容里有没有某个词"的就地正则），故 M5 之后新增的代拟首标自动跟上。
                    <div key={c.id} className={`p-3 rounded-control text-sm ${isEngineDraftedTurn(c.content)?'bg-paper ml-4 border border-dashed border-line':c.role==='user'?'bg-accent-soft ml-4':c.role==='assistant'?'bg-paper mr-4':c.role==='system'?'bg-warn-soft mx-4 text-xs':''}`}>
                      <div className="flex items-center gap-2 mb-1"><span className="text-xs font-medium text-ink-mute">{isEngineDraftedTurn(c.content) ? '引擎' : c.role}</span>{c.token_count?<span className="text-xs text-ink-mute">{formatTokens(c.token_count)} tokens</span>:null}<span className="text-xs text-ink-mute">{formatTimeOrRaw(c.created_at)}</span></div>
                      {isToolCallRow(c) ? (
                        // zx_20261030_2 M7: `[工具调用] …` 系统行默认折叠为一行摘要，展开看全文（只动展示，不动数据）
                        <details className="mt-0.5">
                          <summary className="cursor-pointer text-xs text-ink-mute truncate" title="点击展开工具调用全文">{(c.content || '').split('\n')[0]!.slice(0, 200)}</summary>
                          <pre className="whitespace-pre-wrap text-ink-soft mt-1 max-h-60 overflow-y-auto">{c.content}</pre>
                        </details>
                      ) : reused ? (
                        <div className="mt-0.5">
                          <p className="text-xs text-accent bg-accent-soft border border-accent/30 rounded px-2 py-1">
                            已存在同名在途子任务，已复用（未重复派发）
                            {reused.taskId ? ` · 任务 ${reused.taskId.slice(0, 8)}` : ''}
                            {reused.status ? ` · ${reused.status}` : ''}
                          </p>
                          <details className="mt-1">
                            <summary className="cursor-pointer text-xs text-ink-mute">工具结果原文</summary>
                            <pre className="whitespace-pre-wrap text-ink-soft mt-1 max-h-60 overflow-y-auto">{c.content}</pre>
                          </details>
                        </div>
                      ) : c.content && c.content.length > 3000 ? (
                        // zx_20261220_1 S6：超长消息改为默认收起的「展开全文」（不截断丢字、不改数据）
                        <details className="mt-0.5" data-conv-expand>
                          <summary className="cursor-pointer text-xs text-accent select-none">展开全文（共 {c.content.length} 字）</summary>
                          <p className="whitespace-pre-wrap text-ink-soft mt-1">{c.content}</p>
                        </details>
                      ) : (
                        <p className="whitespace-pre-wrap text-ink-soft">{c.content}</p>
                      )}
                      {c.tool_calls && <details className="mt-1"><summary className="text-xs text-accent cursor-pointer font-mono">🔧 工具调用</summary><pre className="text-xs text-accent mt-1 bg-accent-soft p-2 rounded overflow-x-auto">{c.tool_calls.slice(0,500)}</pre></details>}
                    </div>
                    );
                  })}
                  {convs.length===0 && <p className="text-sm text-ink-mute text-center py-4">暂无对话记录</p>}
                  {/* zx_20260930 M4-2: 一批之后还有 ⇒ 给「加载更多」。判据与计数都取服务端全量口径，
                      不印 `convs.length`（那是"这一批"，不是"一共"）。 */}
                  {!convExhausted && (
                    <div className="flex items-center justify-between gap-3 border-t pt-2 text-mini text-ink-mute">
                      <span>已加载 {convs.length} / 共 {convTotal} 轮</span>
                      <button onClick={loadMoreConvs} disabled={convMoreBusy}
                        className="px-2 py-1 border rounded hover:bg-paper disabled:opacity-50">{convMoreBusy ? '加载中…' : '加载更多'}</button>
                    </div>
                  )}
                </div>}
              </div>
    </>
  );
}
