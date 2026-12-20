/**
 * zx_20261107_1 B9（庄子·庖丁解牛）：执行期日志块（实时执行流 + 工具时间线）。
 *
 * 从 TaskDetailPage 抽出——数据仍由页面从 `task:step_finished` 事件累积后传入；
 * 本组件持有自己的滚动容器 ref，新步骤到达时滚到底（原 effect 随块一并搬来）。
 */
import { useEffect, useRef } from 'react';
import { Activity, Clock } from 'lucide-react';
import { formatDuration, formatTokens } from '../../lib/format';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from './FoldHead';

export default function TaskLogs({ stepStream, executingNow = false }: { stepStream: Array<Record<string, unknown>>; executingNow?: boolean }) {
  const streamRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (streamRef.current) streamRef.current.scrollTop = streamRef.current.scrollHeight;
  }, [stepStream]);

  if (stepStream.length === 0) return null;
  const recent = executingNow ? stepStream.slice(-3) : [];

  return (
    <>
    {recent.length > 0 && (
      <div className="mb-2 bg-paper rounded-control border border-line px-3 py-2 text-xs" data-recent-steps>
        <span className="font-display text-mini text-ink-mute mr-2">最近步骤</span>
        {recent.map((s, i) => (
          <span key={i} className="mr-3 text-ink-soft">
            第 {String(s.step)} 步
            {s.toolCalls ? <span className="text-ink-mute"> · {String(s.toolCalls).slice(0, 32)}</span> : null}
          </span>
        ))}
      </div>
    )}
    <details className={FOLD_DETAILS_CLASS}>
      <summary className={FOLD_SUMMARY_CLASS}>
        <FoldHead><Activity className="w-4 h-4 text-accent" />执行流与工具时间线<span className="text-xs text-ink-mute font-normal">（{stepStream.length} 步）</span></FoldHead>
      </summary>
      <div className="px-4 pb-4 space-y-2">
      {/* Phase A: 实时执行流（D2: 逐步展示耗时/token增量/工具成败） */}
      <div className="bg-paper rounded-control p-3">
        <h4 className="font-medium mb-2 text-sm flex items-center gap-1"><Activity className="w-4 h-4 text-accent" />实时执行流 ({stepStream.length})</h4>
        <div ref={streamRef} className="space-y-2 max-h-80 overflow-y-auto">
          {stepStream.map((s, i) => (
            <div key={i} className="border-l-2 border-accent/25 pl-3 py-1">
              <div className="flex items-center gap-2 text-xs text-ink-mute mb-1 flex-wrap">
                <span className="font-medium text-accent">第 {String(s.step)} 步</span>
                {s.duration_ms != null && <span className="shrink-0" title="本步骤耗时">⏱ {formatDuration(Number(s.duration_ms))}</span>}
                {s.toolCalls ? <span className="truncate flex-1 min-w-0" title={String(s.toolCalls)}>{String(s.toolCalls).slice(0, 80)}</span> : null}
                {s.toolCalls ? <span className={`shrink-0 text-micro px-1.5 py-0.5 rounded-full font-medium ${s.toolOk ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad'}`} title={s.toolOk ? '工具调用成功' : '工具调用出现错误'}>{s.toolOk ? '✓ 工具成功' : '✗ 工具出错'}</span> : null}
                {s.token_delta != null ? <span className="shrink-0" title="本步骤 token 增量">+{formatTokens(s.token_delta as number)} tokens</span> : (s.tokens != null && <span className="shrink-0">{formatTokens(s.tokens as number)} tokens</span>)}
              </div>
              {s.text ? <p className="text-xs text-ink-soft whitespace-pre-wrap" style={{ display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{String(s.text).slice(0, 500)}</p> : null}
            </div>
          ))}
        </div>
      </div>

      {/* C1 (2026-08-31): 工具调用时间线（人类记忆情节记忆——执行过程的时间序列，独立展示工具调用） */}
      <div className="bg-paper rounded-control p-3">
        <h4 className="font-medium mb-2 text-sm flex items-center gap-1"><Clock className="w-4 h-4 text-accent" />工具时间线</h4>
        <div className="space-y-1 max-h-60 overflow-y-auto">
          {stepStream.filter(s => s.toolCalls).map((s, i) => (
            <div key={i} className="flex items-start gap-2 text-xs py-1 border-b border-line last:border-0">
              <span className="shrink-0 text-accent font-mono">第{String(s.step)}步</span>
              <span className="text-ink-soft truncate" title={String(s.toolCalls)}>{String(s.toolCalls)}</span>
            </div>
          ))}
        </div>
      </div>
      </div>
    </details>
    </>
  );
}
