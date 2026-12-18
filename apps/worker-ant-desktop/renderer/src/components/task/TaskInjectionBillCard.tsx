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
  groupBudgetOf,
  groupDisplayRows,
  groupInjectionSlots,
} from '../../lib/injection-bill-groups';
import {
  contextHandleOf,
  describeHandleRetrieval,
  inferredSavings,
  type HandleRetrievalView,
} from '../../../../src/main/core/context-handle-view.js';
// S14：新鲜度/冲突文案的真源（纯函数）+ 记忆句柄前缀的真源（不在此手抄 `memory:` 字面量）。
import { freshnessText, mergeConflictNotes, type ConflictNote } from '../../lib/memory-freshness';
import { memoryIdOfHint } from '../../../../src/main/core/injection-vocab.js';
// zx_20261218_12 S1「任务记忆回执：收口那一刻问一句」：回执姿态的**唯一**纯判据与返回形状
//   （零依赖模块，main 侧 `listTaskInjectedMemories` 与 task-notice 共用同一份判据/截断尺）。
import {
  isTaskMemoryReceiptStatus,
  type TaskInjectedMemories,
} from '../../../../src/main/core/memory-receipt.js';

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

/**
 * zx_20261206_1 S15「回执（shadow）」→ zx_20261206_2 §9 S4「回执转正」。
 * 两枚小按钮：写入一条回执；成功后如实说明**它现在会改什么**（缺省 `on`：净负降权 + 连续 3 次
 * 误导 7 天不注入；`memory_feedback_mode='shadow'` 时可一键回到"只观察"）。失败如实说，不假装记下了。
 */
export function MemoryFeedbackCell({ memoryId, taskId, onRecorded }: { memoryId: string; taskId: string; onRecorded?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  const send = (verdict: 'helped' | 'misled'): void => {
    if (busy || done) return;
    setBusy(true);
    setError('');
    invoke<{ ok?: boolean; id?: string }>('memory:feedback', { memoryId, taskId, verdict })
      .then(() => { setDone(true); onRecorded?.(); })
      .catch((e) => setError((e as Error)?.message || String(e)))
      .finally(() => setBusy(false));
  };

  return (
    <span className="flex items-center gap-1 shrink-0">
      {done ? (
        <span className="text-micro text-ink-mute">已记录（已生效：影响下次注入；shadow 模式下只观察）</span>
      ) : (
        <>
          <button
            type="button"
            onClick={() => send('helped')}
            disabled={busy}
            className="text-micro text-ink-mute hover:text-ink-soft hover:underline disabled:opacity-50"
            title="本条记忆帮上了（已转正：净负降权，影响下次注入）"
          >
            帮上了
          </button>
          <button
            type="button"
            onClick={() => send('misled')}
            disabled={busy}
            className="text-micro text-ink-mute hover:text-ink-soft hover:underline disabled:opacity-50"
            title="本条记忆误导了（连续 3 次将 7 天不注入）"
          >
            误导了
          </button>
        </>
      )}
      {error && <span className="text-micro text-bad" title={error}>记录失败</span>}
    </span>
  );
}

/**
 * zx_20261218_12 S1：本任务注入过的记忆 Top 5（只读；`memory:taskInjectedMemories`）。
 * `enabled=false` ⇒ 不请求（非终态不打扰：判据只有 `isTaskMemoryReceiptStatus` 一处）。
 */
export function useTaskInjectedMemories(
  taskId: string,
  enabled: boolean,
): { data: TaskInjectedMemories | null; error: string } {
  const [data, setData] = useState<TaskInjectedMemories | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    if (!enabled || !taskId) { setData(null); setError(''); return; }
    invoke<TaskInjectedMemories>('memory:taskInjectedMemories', { taskId })
      .then((r) => { if (alive) { setData(r ?? null); setError(''); } })
      .catch((e) => { if (alive) { setData(null); setError((e as Error)?.message || String(e)); } });
    return () => { alive = false; };
  }, [taskId, enabled]);
  return { data, error };
}

/**
 * zx_20261218_12 S1「任务记忆回执：收口那一刻问一句」的卡片回执区。
 *
 * 只有任务 `status ∈ {completed, failed}` 才呈回执姿态（纯判据 `isTaskMemoryReceiptStatus`；
 * `run_in_progress` / `paused` 等态返回 null，不打扰）。内容：
 *   · 本任务注入过的记忆 Top 5（按 `est_tokens` 降序，正文截 60 字）—— 读口 `memory:taskInjectedMemories`；
 *   · 每条给**既有两键**「帮上了 / 误导了」（复用 `MemoryFeedbackCell`，走既有 `memory:feedback`，
 *     不另写一套按钮/词表；不新增第三键）；
 *   · 成功后就地置「已回执」（计数读 `memory:feedbackStats` 同源，不另算 map）；
 *   · 无注入记录 ⇒ 显示「本任务未注入记忆」（不编数）；`readable:false` ⇒ 显示「读不到」，**不当作 0 条**。
 */
export function MemoryReceiptSection({ taskId, status }: { taskId: string; status?: string | null }) {
  const active = isTaskMemoryReceiptStatus(status);
  const { data, error } = useTaskInjectedMemories(taskId, active);
  const [feedbackTick, setFeedbackTick] = useState(0);
  const [feedbackCount, setFeedbackCount] = useState<number | null>(null);
  // 成功回执后刷新计数：与既有 `memory:feedbackStats` 同源（不另算一份 map）。
  useEffect(() => {
    if (!active || !taskId) { setFeedbackCount(null); return; }
    let alive = true;
    invoke<{ total?: number }>('memory:feedbackStats', { taskId })
      .then((r) => { if (alive) setFeedbackCount(Number(r?.total) || 0); })
      .catch(() => { if (alive) setFeedbackCount(null); });
    return () => { alive = false; };
  }, [taskId, active, feedbackTick]);
  if (!active) return null;
  return (
    <div className="rounded border border-line bg-paper px-2 py-1.5 space-y-1" data-memory-receipt="open">
      <p className="text-micro text-ink-mute">
        <span className="font-medium text-ink-soft">已注入记忆 · 回执</span>
        <span className="ml-1">（任务已收口：哪条帮上了、哪条误导了，说一句就行）</span>
        {feedbackCount != null && feedbackCount > 0 && (
          <span className="ml-1">已回执 {feedbackCount} 条</span>
        )}
      </p>
      {error && <p className="text-micro text-bad">读取失败：{error}（不把“读不到”当成 0 条）</p>}
      {!error && !data && <p className="text-micro text-ink-mute">读取中…</p>}
      {!error && data && !data.readable && (
        <p className="text-micro text-ink-mute">注入记忆读不到（旧库缺表或查询失败）——不当作 0 条。</p>
      )}
      {!error && data && data.readable && data.items.length === 0 && (
        <p className="text-micro text-ink-mute">本任务未注入记忆</p>
      )}
      {!error && data && data.readable && data.items.length > 0 && (
        <ul className="space-y-1">
          {data.items.map((m) => (
            <li key={m.memoryId} className="flex items-start gap-2 text-mini">
              <span className="flex-1 min-w-0 text-ink-soft" title={m.excerpt}>{m.excerpt || '（正文空）'}</span>
              <span className="tnum text-micro text-ink-mute shrink-0">{formatTokens(m.estTokens)} token</span>
              <MemoryFeedbackCell
                memoryId={m.memoryId}
                taskId={taskId}
                onRecorded={() => setFeedbackTick((v) => v + 1)}
              />
            </li>
          ))}
        </ul>
      )}
      {!error && data && data.readable && data.total > data.items.length && (
        <p className="text-micro text-ink-mute">
          共 {data.total} 条，仅列 est_tokens 最高的 {data.items.length} 条。
        </p>
      )}
    </div>
  );
}

/**
 * zx_20261206_2 §5 S5：账单读取的**唯一出口**（`tasks:injectionBill`）。
 * 抬成 hook 后，「总账合计」可在 `TaskContextLedger` 里与七源分账合算，而明细仍由本文件渲染——
 * 一次请求、一处口径，不再两卡各取一次、各说各话。
 */
export function useInjectionBill(taskId: string): { bill: Record<string, unknown> | null; error: string } {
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
  return { bill, error };
}

/**
 * 明细体（无外框）：四组 + 丢弃区。S5 起由总账卡内嵌（同一张卡上下两段）；
 * `TaskInjectionBillCard` 仍保留导出（行为与旧版一致），供其它入口单独挂载。
 */
export function InjectionBillBody({ taskId, bill, error, taskStatus }: { taskId: string; bill: Record<string, unknown> | null; error: string; taskStatus?: string | null }) {
  const navigate = useNavigate();

  const slots = Array.isArray(bill?.slots) ? bill!.slots as Array<Record<string, unknown>> : [];
  const dropped = Array.isArray(bill?.dropped) ? bill!.dropped as Array<Record<string, unknown>> : [];
  // zx_20261206_1 S13：四组恒在（空组也显示 `0 条`），组头 `n 条 · 占预算 x / y`。
  const groups = groupInjectionSlots(slots);
  // S14：冲突备注一次算好（仅当对端也在本账单时才并列，不拿看不见的对方编一段"冲突"）。
  const conflictNotes = mergeConflictNotes([...slots, ...dropped]);
  // 分槽预算字段是 `InjectionBill.slot_budgets`；兼容驼峰调用，取不到时组头只写 x（不编 y）。
  const slotBudgets = (bill?.slot_budgets ?? bill?.slotBudgets) as unknown;

  /** 单条入选行（组内与折叠区复用同一实现）。 */
  const renderItem = (s: Record<string, unknown>, i: number) => {
    const hint = String(s.source_hint ?? '');
    const ctxHandle = contextHandleOf(hint);
    const memoryId = memoryIdOfHint(hint);
    const note: ConflictNote | undefined = memoryId ? conflictNotes.get(memoryId) : undefined;
    const why = typeof s.why === 'string' ? s.why : '';
    // S14：`why` 从悬浮升级为副标一行（超 60 字截断，完整理由仍在 title）。
    const whyText = why.length > 60 ? `${why.slice(0, 60)}…` : why;
    const onClick = hint.startsWith('memory:')
      ? () => navigate('/memories')
      : hint.startsWith('file:')
        ? () => { void window.electronAPI?.showItemInFolder?.(hint.slice(5)); }
        : undefined;
    return (
      <li key={`${String(s.source_id)}:${i}`} className="py-1 border-b border-line last:border-0">
        <div className="flex items-start gap-2">
          <span className="text-micro px-1 py-0.5 rounded bg-paper text-ink-mute shrink-0">{String(s.slot)}</span>
          <span className="text-ink-soft shrink-0">{String(s.source_kind)}</span>
          <span className="flex-1 min-w-0 truncate" title={why}>{String(s.source_id)}</span>
          <span className="tnum text-ink-mute shrink-0">{formatTokens(Number(s.tokens) || 0)}</span>
          {ctxHandle ? (
            <CtxHandleCell hint={hint} chars={typeof s.chars === 'number' ? s.chars : undefined} />
          ) : (
            <span className="flex items-center gap-2 shrink-0">
              {onClick && <button type="button" onClick={onClick} className="text-accent hover:underline" title={hint}>定位</button>}
              {memoryId && <MemoryFeedbackCell memoryId={memoryId} taskId={taskId} />}
              {!onClick && !memoryId && <span className="text-ink-mute" title={hint}>—</span>}
            </span>
          )}
        </div>
        {/* S14：新鲜度（艾宾浩斯）+ 理由 + 冲突合题——一行可读的信息不藏在悬浮里。 */}
        <div className="mt-0.5 pl-1 space-y-0.5 text-mini text-ink-mute">
          <p>{freshnessText(s)}</p>
          {whyText && <p title={why}>{whyText}</p>}
          {note && <p className="text-warn">{note.conflict}</p>}
          {note && <p>{note.adopt}</p>}
        </div>
      </li>
    );
  };

  return (
    <div className="space-y-2 text-xs">
      {/* zx_20261218_12 S1：收口那一刻问一句——终态才呈回执姿态（默认展开，无折叠门）；非终态返回 null 不打扰。 */}
      <MemoryReceiptSection taskId={taskId} status={taskStatus} />
      <p className="text-micro text-ink-mute">
        本次注入账单（明细 · 本任务最近一次执行）
        <span className="ml-1">
          {error ? '读取失败（详见下）' : bill ? `（入选 ${slots.length} 条 · 丢弃 ${dropped.length} 条 · 预算 ${formatTokens(Number(bill.budget) || 0)}）` : '（本次未生成）'}
        </span>
      </p>
        {error && <p className="text-bad">读取失败：{error}（不把“读不到”当成“没有账单”）</p>}
        {!error && !bill && <p className="text-ink-mute">本次执行没有生成注入账单（旧任务或未走预算器）；不补 0。</p>}
        {bill && (
          <div className="space-y-2">
            {groups.map((g) => {
              const budget = groupBudgetOf(slotBudgets, g.key);
              return (
                <div key={g.key}>
                  <p className="text-ink-mute mb-1">
                    {g.label} {g.items.length} 条 · 占预算 {formatTokens(g.tokens)}
                    {budget != null ? ` / ${formatTokens(budget)}` : ''}
                  </p>
                  {(() => {
                    // S5：折叠行自己占 1 行 ⇒ 可见条目 + 折叠行 ≤ MAX_GROUP_ROWS（7）。
                    const rows = groupDisplayRows(g.items);
                    if (rows.shown.length === 0 && rows.folded.length === 0) {
                      return <p className="text-micro text-ink-mute">0 条（本组无注入）</p>;
                    }
                    return (
                      <>
                        <ul className="space-y-1">
                          {rows.shown.map((s, i) => renderItem(s, i))}
                        </ul>
                        {rows.folded.length > 0 && (
                          <details className="mt-1 text-mini text-ink-mute">
                            <summary className="cursor-pointer">其余 {rows.folded.length} 条（展开）</summary>
                            <ul className="mt-1 space-y-1">
                              {rows.folded.map((s, i) => renderItem(s, rows.shown.length + i))}
                            </ul>
                          </details>
                        )}
                      </>
                    );
                  })()}
                </div>
              );
            })}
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
  );
}

/** 独立卡形态（保留导出；详情页 S5 起改为由总账卡内嵌，避免两卡分居）。 */
export function TaskInjectionBillCard({ taskId, taskStatus }: { taskId: string; taskStatus?: string | null }) {
  const { bill, error } = useInjectionBill(taskId);
  return (
    <div className="rounded-control border border-line bg-surface px-3 py-2">
      <InjectionBillBody taskId={taskId} bill={bill} error={error} taskStatus={taskStatus} />
    </div>
  );
}
