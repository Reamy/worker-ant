/**
 * zx_20261128_1 片 11：收口复盘三卡（运行证据 / 本次扬弃小结 / 任务复盘）。
 * **整块原样搬出**——JSX 与注释逐字未改，唯一的改动是 `task.status` → `taskStatus`（入参只带值，不带整个 task）。
 */
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { Terminal, History, FileText } from 'lucide-react';
import { formatTimeOrRaw } from '../../lib/format';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from './FoldHead';

/** 与页面同形（原 `TaskDetailPage.tsx` 的本地 interface，随之搬来，页面改为从这里导入）。 */
export interface RuntimeEvidenceView {
  id: string; tool: string; command: string | null; ok: number; exit_code: number | null; timed_out: number;
  deny_reason: string | null; output_tail: string | null; created_at: string;
}

interface DigestKind { status: string; steps: number; deviations: number; signals: number; memoryInjections: number; quality: number | null }
interface DigestLineInput { status: string; steps: number; deviations: number; signals: number; memoryInjections: number; quality?: number | null; failed?: number }
interface RetroItem { content: string; created_at: string; structured?: { plan?: string; delta?: string; lesson?: string; action?: string; reusable?: boolean } }

export interface TaskReviewCardsProps {
  evidence: {
    runtimeEvidence: RuntimeEvidenceView[];
    showRunEvidence: boolean;
    setShowRunEvidence: Dispatch<SetStateAction<boolean>>;
  };
  digest: {
    digest: DigestKind | null;
    digestLineText: (d: DigestLineInput) => string;
  };
  retro: { retrospective: RetroItem[] };
  flags: { taskStatus: string };
}

export function TaskReviewCards(props: TaskReviewCardsProps): ReactNode {
  const { runtimeEvidence, showRunEvidence, setShowRunEvidence } = props.evidence;
  const { digest, digestLineText } = props.digest;
  const { retrospective } = props.retro;
  const { taskStatus } = props.flags;
  return (
    <div className="space-y-3">
              {/* zx_20261105_1 M6: 运行证据——被守卫拒绝/失败的命令逐条可查（工具、deny_kind、时间、命令）。
                  与判卷引用的是同一本账（`wa_task_runtime_evidence`），此页只读不回写。 */}
              {runtimeEvidence.length > 0 && (
                <div id="run-evidence" className="bg-surface rounded-control border p-4">
                  <button type="button" onClick={() => setShowRunEvidence(v => !v)} className="w-full flex items-center gap-1 text-left">
                    <h4 className="font-medium text-sm flex items-center gap-1"><Terminal className="w-4 h-4 text-ink-mute"/>运行证据
                      <span className="text-xs text-ink-mute font-normal">（共 {runtimeEvidence.length} 条 · 被拒 {runtimeEvidence.filter(r => !r.ok).length} 条）</span>
                    </h4>
                  </button>
                  {showRunEvidence && (
                    <ul className="mt-2 space-y-1.5">
                      {runtimeEvidence.map(r => (
                        <li key={r.id} className="border-l-2 border-line pl-3 py-1 text-xs">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className={r.ok ? 'text-ok' : 'text-bad'}>{r.ok ? '成功' : '未成功'}</span>
                            <span className="font-mono text-ink-soft">{r.tool}</span>
                            <span className="font-mono text-ink-mute">run:{r.id.slice(0, 8)}</span>
                            {r.ok ? <span className="text-ink-mute">exit {r.exit_code ?? '-'}{r.timed_out ? ' · 超时' : ''}</span> : null}
                            <span className="text-ink-mute ml-auto">{formatTimeOrRaw(r.created_at)}</span>
                          </div>
                          {r.command && <div className="font-mono text-ink-soft mt-0.5 break-all">$ {r.command}</div>}
                          {r.deny_reason && <div className="text-bad mt-0.5 break-all">拒绝：{r.deny_reason}</div>}
                          {!r.ok && !r.deny_reason && r.output_tail && <div className="text-ink-mute mt-0.5 whitespace-pre-wrap break-all">{r.output_tail.slice(-400)}</div>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {/* zx_20261112_1 B4「诊」: 失败任务无证据行 ⇒ 明写「本次运行未留证据」（不隐藏、不假装有）。 */}
              {taskStatus === 'failed' && runtimeEvidence.length === 0 && (
                <div id="run-evidence" className="bg-surface rounded-control border p-4">
                  <h4 className="font-medium mb-1 text-sm flex items-center gap-1"><Terminal className="w-4 h-4 text-ink-mute"/>运行证据</h4>
                  <p className="text-xs text-ink-mute">本次运行未留证据（没有可核对的命令记录）。</p>
                </div>
              )}

              {/* E2 (2026-09-04_2): 扬弃小结——完成/失败任务的执行总判断（复盘顶部）。
                  zx_20261107_1 B7: 默认折叠（低频回顾信息）。 */}
              {digest && (
                <details className={FOLD_DETAILS_CLASS}>
                  <summary className={FOLD_SUMMARY_CLASS}>
                    <FoldHead><FileText className="w-4 h-4 text-accent"/>本次扬弃小结</FoldHead>
                  </summary>
                  <div className="px-4 pb-4">
                    <p className="text-xs text-ink-soft">{digestLineText({ status: digest.status, steps: digest.steps, deviations: digest.deviations, signals: digest.signals, memoryInjections: digest.memoryInjections, quality: digest.quality })}</p>
                    <p className="text-micro text-ink-mute mt-1">事实来源：wa_event_log 事件聚合（偏离/信号/记忆注入/步数），非展示臆造</p>
                  </div>
                </details>
              )}

              {/* Phase B (2026-08-28 zx_2): 任务复盘透出（实践论再认识——教训可行动） */}
              {/* B1 (2026-09-03): 结构化复盘分节渲染（delta/lesson/action），旧数据回退 content */}
              {retrospective.length>0 && (
                <details className={FOLD_DETAILS_CLASS}>
                  <summary className={FOLD_SUMMARY_CLASS}>
                    <FoldHead><History className="w-4 h-4 text-accent"/>任务复盘</FoldHead>
                  </summary>
                  <div className="px-4 pb-4 space-y-1.5">
                    {retrospective.map((r,i) => {
                      const st = r.structured;
                      const items: Array<{ label: string; value: string }> = st
                        ? [
                            { label: '计划/目标', value: st.plan || '' },
                            { label: '偏差', value: st.delta || '' },
                            { label: '教训', value: st.lesson || '' },
                            { label: '后续行动', value: st.action || '' },
                          ].filter(x => x.value)
                        : String(r.content || '').split(' | ').map((s) => {
                            const idx = s.indexOf('：');
                            return idx > 0 ? { label: s.slice(0, idx).replace(/^\[复盘\]\s*/, ''), value: s.slice(idx + 1) } : null;
                          }).filter((x): x is { label: string; value: string } => !!x);
                      return (
                        <div key={i} className="border-l-2 border-accent/25 pl-3 py-1 space-y-1">
                          {items.map((it, j) => (
                            <p key={j} className="text-xs text-ink-soft">
                              <span className="text-accent font-medium mr-1.5">{it.label}</span>{it.value}
                            </p>
                          ))}
                          <p className="text-micro text-ink-mute">{formatTimeOrRaw(r.created_at)}</p>
                        </div>
                      );
                    })}
                  </div>
                </details>
              )}
    </div>
  );
}
