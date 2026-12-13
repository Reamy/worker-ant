/**
 * zx_20261205_3 A2「停」：策略暂停的专用横幅。
 *
 * 病根（S1 `661b4022`）：已用 3.06M / 上限 3M，点「恢复」会带着同一基线再跑一步、立刻再次暂停；
 * 旧横幅只说「策略触发暂停」，既不说哪个上限，也不给「先调上限」的出口。
 *
 * 本组件只接视图与回调，不直接碰 IPC/设置——写上限与恢复仍走页面既有路（同一 `settings:set` / `task:resume`）。
 * 抽出的另一目的：让 `TaskDetailPage` 的受控行数棘轮继续下降（R-75a）。
 */
import { useState, type ReactNode } from 'react';
import { formatTokens } from '../../lib/format';
import type { PolicyResumeView } from '../../lib/policy-resume';

export default function PolicyPauseBanner(props: {
  view: PolicyResumeView;
  onWriteLimit: (next: number) => Promise<void>;
  onResume: () => void | Promise<void>;
  onMessage: (msg: string) => void;
  disabled?: boolean;
}): ReactNode {
  const { view } = props;
  const [draft, setDraft] = useState('');
  const raise = async (): Promise<void> => {
    const next = Math.floor(Number(draft || view.suggestedLimit));
    if (!Number.isFinite(next) || next <= view.used) {
      props.onMessage('新上限必须大于已用值');
      return;
    }
    try {
      await props.onWriteLimit(next);
    } catch (e) {
      props.onMessage(`写上限失败：${(e as Error).message}`);
      return;
    }
    await props.onResume();
    props.onMessage(`已把 Token 上限调到 ${formatTokens(next)}，正在恢复`);
  };
  return (
    <div className="p-2 mb-3 bg-warn-soft border border-warn/30 rounded-control">
      <div className="flex items-center gap-2">
        <span className="w-2 h-2 rounded-full bg-warn animate-pulse" />
        <span className="text-sm text-warn font-medium">已暂停：Token 预算超限（已用 {formatTokens(view.used)} / 上限 {formatTokens(view.limit)}）</span>
      </div>
      <p className="text-xs text-warn mt-1">恢复会带着当前累计值再次触发同一上限、立即再次暂停。请先提高上限，或保持暂停。</p>
      <p className="text-micro text-warn/80 mt-1">此处改的是「全局策略」上限（对所有任务生效）；只想调「本任务」的预算，请用首屏「预算」账位。</p>
      <div className="flex flex-wrap items-center gap-2 mt-2">
        <input type="number" min={view.suggestedLimit} value={draft || String(view.suggestedLimit)} onChange={(e) => setDraft(e.target.value)} aria-label="新的 Token 预算上限" className="w-32 px-2 py-1 border rounded text-xs bg-surface" />
        <button type="button" onClick={() => void raise()} disabled={props.disabled} className="px-2 py-1 bg-accent text-paper rounded text-xs hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed">提高上限并恢复</button>
        <button type="button" onClick={() => void props.onResume()} disabled={props.disabled} className="px-2 py-1 bg-surface border border-warn/30 text-warn rounded text-xs hover:bg-warn-soft disabled:opacity-50">仍要恢复</button>
      </div>
    </div>
  );
}
