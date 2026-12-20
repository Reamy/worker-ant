/**
 * zx_20261220_1 S6：任务详情首屏**唯一**状态卡（取代 FirstScreenBar / StateCoreInfo / StateMatrixCard 三卡叠放）。
 *
 * 只摆 `main/core/task-headline.ts::buildTaskHeadline` 的答案：字段/词表/行序全部来自单一投影；
 * 本组件不重算状态、不拼第二套词、不新增颜色（沿用 @theme 墨/纸 token）。
 */
import type { ReactNode } from 'react';
import type { HeadlineActionId, HeadlineFieldKey, TaskHeadlineView } from '../../../../src/main/core/task-headline.js';

export interface TaskHeadlineCardProps {
  view: TaskHeadlineView;
  /** 状态徽标词/色调（页面从 statusView 取，与状态呈现唯一真源同源） */
  badgeLabel: string;
  badgeToneClass: string;
  execChip: string;
  ledgerChip: string;
  /** 只渲染指定字段（缺省全渲染）；completed 由 TaskCompletionDigest 承担摘要时只留 what/where */
  onlyKeys?: readonly HeadlineFieldKey[];
  onAction: (action: HeadlineActionId) => void;
}

export function TaskHeadlineCard({ view, badgeLabel, badgeToneClass, execChip, ledgerChip, onlyKeys, onAction }: TaskHeadlineCardProps): ReactNode {
  const fields = onlyKeys ? view.fields.filter((f) => onlyKeys.includes(f.key)) : view.fields;
  return (
    <div className="mb-3 bg-surface border border-line rounded-control px-4 py-2" data-task-headline={view.bucket}>
      <div className="flex items-start justify-between gap-4">
        <div className="flex-1 min-w-0 space-y-0.5">
          <div className="flex items-center gap-2">
            <span data-task-headline-badge className={`text-xs px-2 py-hair rounded-full font-medium ${badgeToneClass}`}>{badgeLabel}</span>
          </div>
          {fields.map((f) => {
            const toneClass = f.key === 'needYou'
              ? f.tone === 'act' ? 'text-accent' : f.tone === 'warn' ? 'text-warn' : 'text-ink'
              : f.known ? 'text-ink' : 'text-ink-mute';
            return (
              <div key={f.key} data-task-headline-field={f.key} className="grid grid-cols-[96px_1fr] gap-x-3 items-baseline">
                <span className="font-display text-mini leading-tight text-ink-mute whitespace-nowrap">{f.label}</span>
                <span className={`min-w-0 text-sub leading-tight line-clamp-2 break-words ${toneClass}`}>
                  {f.text}
                  {f.evidence ? <span className="ml-1 text-micro font-normal text-ink-mute">· {f.evidence}</span> : null}
                  {f.action ? (
                    <button
                      type="button"
                      data-task-headline-action={f.action.id}
                      onClick={() => onAction(f.action!.id)}
                      title={`直达：${f.action.label}（复用本页既有动作）`}
                      className="ml-1 underline decoration-dotted text-micro text-ink-soft hover:text-accent align-baseline"
                    >
                      {f.action.label} →
                    </button>
                  ) : null}
                </span>
              </div>
            );
          })}
        </div>
        <div className="shrink-0 flex flex-col items-end gap-1 pt-0.5">
          <span data-task-headline-chip="exec" className="text-micro px-inline py-hair rounded-full border border-line bg-paper text-ink-soft whitespace-nowrap">{execChip}</span>
          <span data-task-headline-chip="ledger" className="text-micro px-inline py-hair rounded-full border border-line bg-paper text-ink-soft whitespace-nowrap tnum">{ledgerChip}</span>
        </div>
      </div>
    </div>
  );
}

export default TaskHeadlineCard;
