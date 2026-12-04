/**
 * zx_20261202_5 S5：派发预演 + 三路决策（从 TaskDetailPage 抽出，控制页面行数棘轮）。
 * 预演只读；改派复用既有 `task:dispatchDecide`（后端走 dispatchCreatedTask）。
 */
import { useState } from 'react';
import { invoke } from '../../lib/ipc';

export interface TaskDispatchPreviewCardProps {
  taskId: string;
  remoteNameOf: (id: string) => string;
  onReload: () => Promise<void> | void;
}

export function TaskDispatchPreviewCard({ taskId, remoteNameOf, onReload }: TaskDispatchPreviewCardProps) {
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  async function runPreview(): Promise<void> {
    if (!taskId || busy) return;
    setBusy(true); setMsg('');
    try {
      const r = await invoke<{ preview: Record<string, unknown>; ledgerError?: string | null }>('task:dispatchPreview', { taskId });
      setPreview(r.preview ?? null);
      if (r.ledgerError) setMsg(`台账读取有误：${r.ledgerError}（预演可能不含本机/对端）`);
    } catch (e) {
      setPreview(null); setMsg((e as Error)?.message || String(e));
    } finally { setBusy(false); }
  }

  async function decide(choice: { kind: 'accept' | 'lock-local' | 'reassign'; nodeId?: string }): Promise<void> {
    if (!taskId || busy) return;
    setBusy(true); setMsg('');
    try {
      const r = await invoke<{ decision?: { reason?: string }; outcome?: { ok?: boolean; reason?: string }; lockedLocal?: boolean }>('task:dispatchDecide', { taskId, choice });
      const outcome = r?.outcome;
      setMsg(outcome
        ? (outcome.ok ? '已改派成功' : `改派未成：${outcome.reason ?? '原因未记录'}`)
        : r?.lockedLocal ? (r?.decision?.reason ?? '已锁本机') : '已确认（就这样）');
      if (outcome?.ok) await onReload();
    } catch (e) {
      setMsg((e as Error)?.message || String(e));
    } finally { setBusy(false); }
  }

  const candidates = Array.isArray(preview?.candidates) ? preview!.candidates as Array<{
    nodeId: string; score: number; dims: { capability: boolean; weight: number; freeRatio: number | null; reliability: { successRate: number | null; samples: number } }; vetoes: string[];
  }> : [];

  return (
    <details className="mt-2 rounded-control border border-line bg-surface px-3 py-2 text-xs">
      <summary className="cursor-pointer select-none text-ink-soft font-medium">派发预演（候选 / 四维 / 否决 / 等待）</summary>
      <div className="mt-2 space-y-2">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void runPreview()} disabled={busy} className="px-2 py-1 rounded border border-accent/30 text-accent hover:bg-accent-soft disabled:opacity-50">{busy ? '计算中…' : '运行预演'}</button>
          {msg && <span className="text-ink-mute">{msg}</span>}
        </div>
        {preview && candidates.length > 0 && (
          <div className="space-y-1">
            {candidates.map((c) => (
              <div key={c.nodeId} className="flex items-center gap-2 flex-wrap border-b border-line last:border-0 py-1">
                <span className="font-mono text-ink-soft">{remoteNameOf(c.nodeId) || c.nodeId.slice(0, 8)}</span>
                <span className="text-ink-mute">分 {c.score.toFixed(3)}</span>
                <span className={`text-micro px-1 rounded ${c.dims.capability ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}>能力{c.dims.capability ? '齐' : '缺'}</span>
                <span className="text-ink-mute">权重 {c.dims.weight}</span>
                <span className="text-ink-mute">余力 {c.dims.freeRatio == null ? '未知' : c.dims.freeRatio.toFixed(2)}</span>
                <span className="text-ink-mute">成功率 {c.dims.reliability.successRate == null ? '未测' : c.dims.reliability.successRate.toFixed(2)}（{c.dims.reliability.samples}）</span>
                {c.vetoes.length > 0
                  ? <span className="text-warn">否决：{c.vetoes.join('、')}</span>
                  : <button type="button" onClick={() => void decide({ kind: 'reassign', nodeId: c.nodeId })} disabled={busy} className="ml-auto text-micro px-2 py-0.5 rounded border border-accent/30 text-accent hover:bg-accent-soft disabled:opacity-50">改派到这里</button>}
              </div>
            ))}
            {Boolean(preview.expectedWait) && (
              <p className="text-ink-mute">预计等待 {Math.round(Number((preview.expectedWait as { minMs?: number }).minMs ?? 0) / 1000)}–{Math.round(Number((preview.expectedWait as { maxMs?: number }).maxMs ?? 0) / 1000)}s（{(preview.expectedWait as { basis?: string }).basis ?? '依据未记录'}）</p>
            )}
            {Boolean(preview.expectedWaitNote) && <p className="text-ink-mute">{String(preview.expectedWaitNote)}</p>}
            <p className="text-ink-soft">建议：{(preview.suggestion as { reason?: string })?.reason ?? '未给建议'}</p>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => void decide({ kind: 'accept' })} disabled={busy} className="text-micro px-2 py-0.5 rounded border hover:bg-paper disabled:opacity-50">就这样</button>
              <button type="button" onClick={() => void decide({ kind: 'lock-local' })} disabled={busy} className="text-micro px-2 py-0.5 rounded border hover:bg-paper disabled:opacity-50">锁本机</button>
            </div>
          </div>
        )}
      </div>
    </details>
  );
}
