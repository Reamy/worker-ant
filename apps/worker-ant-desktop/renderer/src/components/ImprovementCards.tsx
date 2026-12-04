/**
 * zx_20261128_3 P1-c（RSI-6）：改进建议卡 → 一次显式立项。
 *
 * 只读派生（简化审查 finding / pending 提案 / 项目主要矛盾），不新增卡片表；
 * 立项写口只传 cardId，服务端重算后建**根任务**（parent_task_id=NULL、depends_on 前置、不并发）。
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lightbulb, RefreshCw } from 'lucide-react';
import { improvement, IpcError, type ImprovementCard } from '../lib/ipc';
import { Section } from './ui/Card';

const SEVERITY_META: Record<string, { label: string; cls: string }> = {
  high: { label: '高', cls: 'bg-bad-soft text-bad border-bad/30' },
  medium: { label: '中', cls: 'bg-warn-soft text-warn border-warn/30' },
  low: { label: '低', cls: 'bg-paper text-ink-mute border-line' },
};

export default function ImprovementCards({ projectId, dependsOnTaskId }: { projectId: string; dependsOnTaskId?: string }) {
  const navigate = useNavigate();
  const [cards, setCards] = useState<ImprovementCard[]>([]);
  const [errors, setErrors] = useState<Array<{ source: string; message: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    if (!projectId) { setCards([]); setLoading(false); return; }
    setLoading(true);
    try {
      const r = await improvement.cards(projectId);
      setCards(Array.isArray(r.cards) ? r.cards : []);
      setErrors(Array.isArray(r.errors) ? r.errors : []);
    } catch (err) {
      setCards([]);
      setErrors([{ source: 'cards', message: err instanceof IpcError ? err.message : String(err) }]);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  async function createTask(card: ImprovementCard): Promise<void> {
    if (!projectId || busy) return;
    setBusy(card.id);
    setNotice('');
    try {
      const r = await improvement.createTask({ projectId, cardId: card.id, ...(dependsOnTaskId ? { dependsOnTaskId } : {}) });
      setCards((prev) => prev.map((c) => (c.id === card.id ? { ...c, existingTaskId: r.id } : c)));
      setNotice(r.merged ? '该建议已立项，未重复创建。' : '已立项：根任务已创建，前置完成后自动起跑。');
    } catch (err) {
      setNotice(`立项失败：${err instanceof IpcError ? err.message : String(err)}`);
    } finally {
      setBusy('');
    }
  }

  return (
    <Section
      title={<span className="flex items-center gap-2"><Lightbulb className="w-4 h-4 text-accent" />改进建议</span>}
      description="只列与本项目相关的简化发现与主要矛盾；全局自省提案在待办/自省页，不混入项目页。点「立项」会创建一条根任务（不并发、前置完成后再跑）。"
      actions={
        <button type="button" aria-label="刷新改进建议" onClick={() => void load()} disabled={loading}
          className="p-1.5 rounded-control border border-line text-ink-mute hover:text-ink hover:bg-paper disabled:opacity-50">
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      }
    >
      {notice && <p className="mb-2 text-mini text-accent">{notice}</p>}
      {errors.length > 0 && (
        <div className="mb-2 rounded-control border border-warn/30 bg-warn-soft px-2 py-1.5 text-mini text-warn">
          部分来源读取失败（读不到 ≠ 没有）：{errors.map((e) => `${e.source}: ${e.message}`).join('；')}
        </div>
      )}
      {loading ? (
        <p className="text-mini text-ink-mute">读取中…</p>
      ) : cards.length === 0 ? (
        <p className="text-mini text-ink-mute">{errors.length > 0 ? '可读来源里暂无本项目相关建议。' : '本项目暂无相关改进建议；全局系统改进见待办/自省。'}</p>
      ) : (
        <ul className="space-y-2">
          {cards.map((c) => {
            const sev = SEVERITY_META[c.severity] ?? SEVERITY_META.low!;
            return (
              <li key={c.id} className="rounded-control border border-line bg-paper px-3 py-2">
                <div className="flex items-start gap-2">
                  <span className={`shrink-0 mt-0.5 text-micro px-1.5 py-0.5 rounded-full border ${sev.cls}`}>{sev.label}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink break-words">{c.title}</p>
                    <p className="mt-0.5 text-mini text-ink-soft whitespace-pre-wrap break-words">{c.detail}</p>
                    {/* S8（方案 §3.1 C6）：反例只在**台账真有**时多显示一段；缺省不显示「无」——
                        不假装有反例，也不把「没写」演成一条记录。 */}
                    {c.counterEvidence && (
                      <p className="mt-1 text-mini text-warn whitespace-pre-wrap break-words">
                        反例（出现即说明这条改进是错的）
                        {c.counterKind ? <span className="font-mono text-ink-mute"> · {c.counterKind}</span> : null}
                        ：{c.counterEvidence}
                      </p>
                    )}
                    {c.suggestion && <p className="mt-1 text-mini text-ink-mute">建议：{c.suggestion}</p>}
                  </div>
                  <div className="shrink-0">
                    {c.existingTaskId ? (
                      <button type="button" onClick={() => navigate(`/tasks/${c.existingTaskId}`)}
                        className="text-mini px-2 py-1 rounded-control border border-ok/30 bg-ok-soft text-ok hover:border-ok/60">
                        已立项 · 查看
                      </button>
                    ) : (
                      <button type="button" disabled={busy === c.id} onClick={() => void createTask(c)}
                        className="text-mini px-2 py-1 rounded-control bg-accent text-paper hover:bg-accent/90 disabled:opacity-50">
                        {busy === c.id ? '立项中…' : '立项'}
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
