/**
 * zx_20261202_5 S5：「本次注入账单」折叠卡（从 TaskDetailPage 抽出，控制页面行数棘轮）。
 * 只读：无账单/坏账如实显示，不补 0。
 *
 * zx_20261204_8 S7「账·见」：新增 `ctx:` 分支——句柄对应的**原文副本**可按需取回；
 * 三条诚实纪律（与方案 §2.4 / §2.6 逐条对应）：
 *   ① 分支判断与三态只在 `contract` 那一处纯函数里（`core/context-handle-view.ts`），JSX 不另写；
 *   ② 取回结果 `evicted=true` ⇒ **不给按钮**，只显示「已驱逐，不可取回」（不假装）；
 *   ③ 省账一律标 `inferred` + 估算器名（`chars÷4`），且**只在真有 `chars` 时**显示那一行。
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { invoke } from '../../lib/ipc';
import { formatTokens } from '../../lib/format';
import {
  contextHandleOf,
  describeHandleRetrieval,
  inferredSavings,
  type HandleRetrievalView,
} from '../../../../src/main/core/context-handle-view.js';

/** 单条原文副本句柄：按钮 → 取回 → 三态文案（状态在本组件内，别的句柄不受影响）。 */
function CtxHandleCell({ hint, chars, tokens }: { hint: string; chars?: number; tokens?: number }) {
  const handle = contextHandleOf(hint);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<HandleRetrievalView | null>(null);
  const [text, setText] = useState('');
  const [sha256, setSha256] = useState('');
  if (!handle) return null;

  const retrieve = (): void => {
    setBusy(true);
    // 取回口由 preload 暴露（S6：`context:retrieve`）；没有该 API ⇒ 如实说"读不到"，不冒充已取回。
    const api = window.electronAPI;
    if (!api?.retrieveContextPayload) {
      setView(describeHandleRetrieval({ ok: false, reason: '当前客户端未暴露取回口（preload 未加载）' }));
      setBusy(false);
      return;
    }
    api.retrieveContextPayload(handle)
      .then((r) => {
        setView(describeHandleRetrieval(r));
        setText(r?.ok ? String(r.text ?? '') : '');
        setSha256(r?.ok ? String(r.sha256 ?? '') : '');
      })
      .catch((e) => setView(describeHandleRetrieval({ ok: false, reason: (e as Error)?.message || String(e) })))
      .finally(() => setBusy(false));
  };

  const savings = inferredSavings(Number(chars) || 0);
  return (
    <span className="flex items-center gap-2 shrink-0">
      {chars != null && Number(chars) > 0 && (
        <span className="text-micro text-ink-mute" title={savings.estimator}>
          原文 {Number(chars)} 字{savings.text ? ` ≈ ${savings.text}` : ''}
        </span>
      )}
      {tokens != null && <span className="text-micro text-ink-mute">≈ {formatTokens(Number(tokens) || 0)} token</span>}
      {(!view || view.retrievable) && (
        <button
          type="button"
          onClick={retrieve}
          disabled={busy}
          className="text-accent hover:underline disabled:opacity-50"
          title={`${hint}（仅本机；取回前不承诺可取回）`}
        >
          {busy ? '取回中…' : '取回原文'}
        </button>
      )}
      {view && !view.retrievable && (
        <span className={view.tone === 'bad' ? 'text-bad' : 'text-ink-mute'} title={view.label}>{view.label}</span>
      )}
      {view?.retrievable && text && (
        <details className="text-mini text-ink-soft">
          <summary className="cursor-pointer">看原文（{text.length} 字{sha256 ? ` · sha256 ${sha256.slice(0, 12)}…` : ''}）</summary>
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all bg-paper p-2 rounded text-micro">{text.slice(0, 4000)}{text.length > 4000 ? '\n…（仅显示前 4000 字；完整原文见任务详情/本机 SQLite）' : ''}</pre>
        </details>
      )}
    </span>
  );
}

export function TaskInjectionBillCard({ taskId }: { taskId: string }) {
  const navigate = useNavigate();
  const [bill, setBill] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    if (!taskId) { setBill(null); setError(''); return; }
    invoke<Record<string, unknown> | null>('tasks:injectionBill', { taskId })
      .then((r) => { if (alive) { setBill(r ?? null); setError(''); } })
      .catch((e) => { if (alive) { setBill(null); setError((e as Error)?.message || String(e)); } });
    return () => { alive = false; };
  }, [taskId]);

  const slots = Array.isArray(bill?.slots) ? bill!.slots as Array<Record<string, unknown>> : [];
  const dropped = Array.isArray(bill?.dropped) ? bill!.dropped as Array<Record<string, unknown>> : [];

  return (
    <details className="rounded-control border border-line bg-surface px-3 py-2 text-xs">
      <summary className="cursor-pointer select-none text-sm font-medium text-ink-soft">
        本次注入账单
        <span className="ml-1 text-micro text-ink-mute font-normal">
          {error ? '读取失败（详见展开）' : bill ? `（入选 ${slots.length} 条 · 丢弃 ${dropped.length} 条 · 预算 ${formatTokens(Number(bill.budget) || 0)}）` : '（本次未生成）'}
        </span>
      </summary>
      <div className="mt-2 space-y-2">
        {error && <p className="text-bad">读取失败：{error}（不把“读不到”当成“没有账单”）</p>}
        {!error && !bill && <p className="text-ink-mute">本次执行没有生成注入账单（旧任务或未走预算器）；不补 0。</p>}
        {slots.length > 0 && (
          <div>
            <p className="text-ink-mute mb-1">入选（{Math.min(8, slots.length)} / {slots.length}）</p>
            <ul className="space-y-1">
              {slots.slice(0, 8).map((s, i) => {
                const hint = String(s.source_hint ?? '');
                const ctxHandle = contextHandleOf(hint);
                const onClick = hint.startsWith('memory:')
                  ? () => navigate('/memories')
                  : hint.startsWith('file:')
                    ? () => { void window.electronAPI?.showItemInFolder?.(hint.slice(5)); }
                    : undefined;
                return (
                  <li key={`${String(s.source_id)}:${i}`} className="flex items-start gap-2 py-1 border-b border-line last:border-0">
                    <span className="text-micro px-1 py-0.5 rounded bg-paper text-ink-mute shrink-0">{String(s.slot)}</span>
                    <span className="text-ink-soft shrink-0">{String(s.source_kind)}</span>
                    <span className="flex-1 min-w-0 truncate" title={String(s.why ?? '')}>{String(s.source_id)}</span>
                    <span className="tnum text-ink-mute shrink-0">{formatTokens(Number(s.tokens) || 0)}</span>
                    {ctxHandle
                      ? <CtxHandleCell hint={hint} chars={typeof s.chars === 'number' ? s.chars : undefined} />
                      : onClick
                        ? <button type="button" onClick={onClick} className="text-accent hover:underline shrink-0" title={hint}>定位</button>
                        : <span className="text-ink-mute shrink-0" title={hint}>—</span>}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {dropped.length > 0 && (
          <details className="text-mini text-ink-mute">
            <summary className="cursor-pointer">丢弃 {dropped.length} 条（原因可复盘）</summary>
            <ul className="mt-1 space-y-0.5">
              {dropped.slice(0, 10).map((d, i) => {
                const hint = String(d.source_hint ?? '');
                const ctxHandle = contextHandleOf(hint);
                return (
                  <li key={i} className="flex items-center gap-2 min-w-0" title={JSON.stringify(d)}>
                    <span className="flex-1 min-w-0 truncate">{String(d.slot)} · {String(d.source_kind)} · {String(d.source_id)} · {String(d.reason)}</span>
                    {/* zx_20261204_8 S7：被裁掉的历史原文副本——句柄可点，`evicted` 后不给按钮（不假装）。 */}
                    {ctxHandle && (
                      <CtxHandleCell
                        hint={hint}
                        chars={typeof d.chars === 'number' ? d.chars : undefined}
                        tokens={typeof d.tokens === 'number' ? d.tokens : undefined}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </details>
        )}
      </div>
    </details>
  );
}
