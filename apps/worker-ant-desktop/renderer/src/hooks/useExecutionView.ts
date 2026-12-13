/**
 * zx_20261128_1 §14：执行态派生视图 `useExecutionView`。
 *
 * **为什么要有它**：`TaskDetailPage.tsx` 里每张卡都直接读页面作用域的二三十个派生值，
 * 于是"把卡搬出去"要拖走 20–84 个 props（实测），退化成接线板。先把派生值收进 hook，
 * 卡就能只接一个 `view`。
 *
 * **纪律**：
 *   · **不改逻辑**——这里的表达式是从页面**原样抄**过来的，含原有注释；改行为另开一轮；
 *   · **不读 state**——输入全部由调用方传入（hook 内不 `useState`/不订阅）；
 *   · 返回的名字与页面原本的局部名**逐个相同**，调用方解构后下游 JSX 一个字都不用改。
 */
import { execBadge, execStateLine } from '../lib/exec-view';

/** 从工具调用串里取前 4 个工具名（原为页面内 `toolNamesFromStr`，纯函数，随 hook 一并搬入）。 */
export function toolNamesFromStr(s: string): string[] {
  const names: string[] = [];
  const re = /([a-z][a-z0-9_]*)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null && names.length < 4) {
    const n = m[1]!;
    if (!names.includes(n)) names.push(n);
  }
  return names;
}

export interface ExecutionViewInputs {
  task: { status?: string } | null;
  execState: { state: string; reason: string } | null;
  liveStatus: Record<string, unknown> | null;
  nowTick: number;
  thinkingSince?: number | null;
  lastProgressAt?: string | null;
  stuckMs?: number | null;
  pendingJobAgeMs?: number | null;
  heartbeat?: { ts: number } | null;
  streamingText?: string;
  tokensUsed?: number;
  effectiveBudget?: number;
  ctxForm: { max_tokens_per_task?: string | number };
}

export interface ExecutionView {
  thinkingSec: number;
  execBadgeView: ReturnType<typeof execBadge>;
  execLine: ReturnType<typeof execStateLine>;
  liveToolNames: string[];
  executingNow: boolean;
  displayTokens: number;
  hbFresh: boolean;
  liveBudgetRatio: number | null;
  liveBudgetMax: number;
  effBudgetTok: number;
}

export function useExecutionView(i: ExecutionViewInputs): ExecutionView {
  const { task, execState, liveStatus, nowTick, thinkingSince, lastProgressAt, stuckMs, pendingJobAgeMs, heartbeat, streamingText, tokensUsed, effectiveBudget, ctxForm } = i;
  // D1: 「AI 思考中」指示——基于最近步骤事件时间 + 每秒时钟
  const thinkingSec = thinkingSince ? Math.max(0, Math.round((nowTick - thinkingSince) / 1000)) : 0;
  // zx_20261110_2 B7「见」: 徽标与「最后进展/已卡多久」一次算出（`nowTick` 每秒走，卡住时长跟着走）。
  const execBadgeView = execBadge(execState?.state);
  const execLine = execStateLine({ state: execState?.state, lastProgressAt, stuckMs, pendingJobAgeMs, nowMs: nowTick });
  const liveToolNames = liveStatus?.toolCalls ? toolNamesFromStr(String(liveStatus.toolCalls)) : [];
  // D5: 预算/token 实时显示——执行中优先用实时 totalTokens。
  // A_20261205_6：暂停/非执行**不得丢弃**最后一次 live 累计（S5 实测：step_finished 已 7,963,822，
  //   暂停后旧逻辑回落到页面里 stale 的 ctx.tokens_used=0 ⇒ 显示 0）。取 max(live, ctx)：
  //   live 有值就优先且不丢 ctx 累计；live 缺席（新开页面/未跑过步）才回落 ctx。
  const executingNow = task?.status === 'executing' || task?.status === 'running';
  const liveTok = liveStatus?.totalTokens != null ? Number(liveStatus.totalTokens) : NaN;
  const ctxTok = tokensUsed || 0;
  const displayTokens = Number.isFinite(liveTok) && liveTok > 0 ? Math.max(liveTok, ctxTok) : ctxTok;
  // zx_20260906 批4 (4b): 长任务心跳可见——无 step_finished / 无流式文本（长工具步）时仍显示"推进中"活跃脉冲
  const hbFresh = !!heartbeat && executingNow && !liveStatus && !streamingText && (nowTick - heartbeat.ts) < 30_000;
  // E1 (2026-09-04_2): 预算带质变点——累计口径 ratio/band（step_finished 实时 / context 兜底），band 越界脉冲
  const liveBudgetRatio = executingNow && liveStatus && typeof liveStatus.budgetRatio === 'number' ? Number(liveStatus.budgetRatio) : null;
  const liveBudgetMax = liveStatus && typeof liveStatus.budgetMaxTokens === 'number' ? Number(liveStatus.budgetMaxTokens) : 0;
  const effBudgetTok = effectiveBudget || liveBudgetMax || (ctxForm.max_tokens_per_task ? Number(ctxForm.max_tokens_per_task) : 0);
  return { thinkingSec, execBadgeView, execLine, liveToolNames, executingNow, displayTokens, hbFresh, liveBudgetRatio, liveBudgetMax, effBudgetTok };
}
