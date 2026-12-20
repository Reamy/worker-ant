/**
 * zx_20261220_1 S6：运行参数与模型折叠区（把常驻首屏的模型指定卡 / 预算席位 / 降档徽标收进一次点击之后）。
 * 写口、IPC、字段真源全部沿用既有 TaskModelOverrideCard / TaskBudgetSeat（由页面作为 children 传入）。
 */
import type { ReactNode } from 'react';

export interface TaskToolsFoldProps {
  tools: { modelText: string | null; modelTitle?: string | null; budgetText: string | null; waterText: string | null };
  /** 降档徽标（有才渲染；仍用同一 modelDowngrade 视图） */
  downgradeBadge?: ReactNode;
  children: ReactNode;
}

export function TaskToolsFold({ tools, downgradeBadge, children }: TaskToolsFoldProps): ReactNode {
  return (
    <details className="mb-3 bg-surface border border-line rounded-control" data-task-tools>
      <summary className="cursor-pointer px-4 py-2 text-sub text-ink-soft select-none flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-display text-mini text-ink-mute">运行参数与模型</span>
        <span data-task-tools-model className="text-xs" title={tools.modelTitle || tools.modelText || undefined}>{tools.modelText ?? '模型未采集'}</span>
        {tools.budgetText ? <span data-task-tools-budget className="text-xs text-ink-mute">{tools.budgetText}</span> : null}
        {tools.waterText ? <span data-task-tools-water className="text-xs text-ink-mute">{tools.waterText}</span> : null}
      </summary>
      <div className="px-4 pb-2 pt-2 border-t border-line space-y-2 [&>div]:mb-0">
        {downgradeBadge}
        {children}
      </div>
    </details>
  );
}

export default TaskToolsFold;
