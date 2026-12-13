/**
 * zx_20261210_1 S3（I8）：验收豁免弹窗（从 TaskDetailPage 抽出——详情页有行数棘轮）。
 *
 * 行为修正：
 *   · 「全部豁免并收口」：当弹窗只带了一条、而账上还有其它未豁免项时，一键把**全部**未豁免项
 *     一起豁免再收口——治“豁免一条→被其余条挡住→弹窗不关”的死循环（I8）；
 *   · 失败关闭由调用方（`onWaive` 的 catch）负责；本组件只负责呈现与三选一动作。
 */
import type { ReactNode } from 'react';

export interface AcceptanceWaiveDialogProps {
  /** 本次弹窗要豁免的判据（通常是一条）。 */
  criteria: readonly string[];
  /** 账上**全部**未豁免的失败判据（用于「全部豁免并收口」；不传/空则不出该按钮）。 */
  allUnwaived?: readonly string[];
  reason: string;
  onReason: (v: string) => void;
  onCancel: () => void;
  onWaive: (criteria: string[], andComplete: boolean) => void;
  disabled: boolean;
}

export function AcceptanceWaiveDialog(props: AcceptanceWaiveDialogProps): ReactNode {
  const { criteria, allUnwaived = [], reason, onReason, onCancel, onWaive, disabled } = props;
  if (criteria.length === 0) return null;
  const canSubmit = reason.trim().length > 0 && !disabled;
  return (
    <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={onCancel}>
      <div className="bg-surface rounded-card shadow-raise p-6 w-full max-w-lg" onClick={e => e.stopPropagation()}>
        <h3 className="font-display text-lead font-semibold mb-gap">豁免验收项</h3>
        <p className="text-xs text-ink-mute mb-3">将逐条豁免以下未达项。豁免不改「模型是否判过」，只记「用户裁定接受」；理由必填。</p>
        <ul className="space-y-1 mb-3">
          {criteria.map((c, i) => (
            <li key={i} className="text-xs bg-warn-soft border border-warn/30 rounded px-2 py-1 text-warn break-words">{c}</li>
          ))}
        </ul>
        <label className="block text-lead font-medium mb-1">豁免理由 *</label>
        <textarea value={reason} onChange={e => onReason(e.target.value)} rows={3} placeholder="为什么这条判据在当前环境下不可能满足 / 为什么可以接受（会写入任务账与活动时间线）" className="w-full px-3 py-2 border rounded-control text-lead focus:outline-none focus:ring-2 focus:ring-warn/40" />
        <div className="flex justify-end gap-2 mt-5">
          <button onClick={onCancel} className="px-4 py-2 border rounded-control text-lead hover:bg-paper">取消</button>
          {allUnwaived.length > criteria.length && (
            <button onClick={() => onWaive([...allUnwaived], true)} disabled={!canSubmit} className="px-4 py-2 bg-warn text-paper rounded-control text-lead hover:bg-warn disabled:opacity-50 disabled:cursor-not-allowed">全部豁免并收口（{allUnwaived.length} 条）</button>
          )}
          <button onClick={() => onWaive([...criteria], false)} disabled={!canSubmit} className="px-4 py-2 border border-warn/30 text-warn rounded-control text-lead hover:bg-warn-soft disabled:opacity-50 disabled:cursor-not-allowed">仅豁免</button>
          <button onClick={() => onWaive([...criteria], true)} disabled={!canSubmit} className="px-4 py-2 bg-warn text-paper rounded-control text-lead hover:bg-warn disabled:opacity-50 disabled:cursor-not-allowed">豁免并收口</button>
        </div>
      </div>
    </div>
  );
}
