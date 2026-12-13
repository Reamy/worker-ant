/**
 * zx_20261213_2 B2（F34）：预算硬闸暂停后的**一步恢复**横幅。
 *
 * 病根：200% 暂停后，用户须自己到首屏「调整」里改预算、再点恢复；项目默认 6M 与任务实际
 *   3–80M 严重不匹配时反复来回。引擎在暂停时写 `context_json.budget_pause={used,max,suggested}`；
 *   本组件只把它摆出来，按钮沿用既有产品闸：`tasks.context(max_tokens_per_task)` → `tasks.resume`。
 * 边界：只建议、不自动改；只改本任务预算；后端失败如实显示。
 */
import { useState, type ReactNode } from 'react';
import { tasks } from '../../lib/ipc';
import { formatTokens } from '../../lib/format';

function parseCtx(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  try { return JSON.parse(String(raw ?? '{}')) as Record<string, unknown>; } catch { return {}; }
}

export default function TaskBudgetPauseBanner(props: {
  task: { id: string; status: string; context_json?: unknown };
  onDone?: () => void;
}): ReactNode {
  const ctx = parseCtx(props.task.context_json);
  const bp = ctx.budget_pause as { used?: number; max?: number; suggested?: number } | undefined;
  const used = Number(bp?.used) || 0;
  const max = Number(bp?.max) || 0;
  const suggested = Number(bp?.suggested) || 0;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!bp || suggested <= 0 || props.task.status !== 'paused') return null;
  const pct = max > 0 ? Math.round((used / max) * 100) : 0;
  const raise = async (): Promise<void> => {
    setBusy(true); setErr('');
    try {
      await tasks.context(props.task.id, { max_tokens_per_task: suggested });
      await tasks.resume(props.task.id);
      props.onDone?.();
    } catch (e) {
      setErr((e as Error)?.message || String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="alert" className="mb-3 px-3 py-2 rounded-control border border-warn/40 bg-warn-soft text-xs text-warn">
      <p>
        预算硬闸已暂停：已用 <span className="font-mono">{formatTokens(used)}</span> / 上限 <span className="font-mono">{formatTokens(max)}</span>（{pct}%）。
        建议把本任务预算抬到 <span className="font-mono font-semibold">{formatTokens(suggested)}</span> 后恢复；只改本任务，不动全局策略。
      </p>
      <div className="mt-1.5 flex items-center gap-2">
        <button type="button" onClick={() => void raise()} disabled={busy}
          className="px-2 py-0.5 rounded bg-warn text-paper hover:bg-warn/90 disabled:opacity-50">
          {busy ? '处理中…' : `抬到 ${formatTokens(suggested)} 并恢复`}
        </button>
        {err && <span className="text-bad">未生效：{err}</span>}
      </div>
    </div>
  );
}
