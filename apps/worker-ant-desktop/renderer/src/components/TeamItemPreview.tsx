/**
 * zx_20261113_5 M2「见」: 团队共享库/领域包的**只读预览**弹层。
 *
 * 判据与组装全在 main（`core/team-library.ts::previewTeamBody` / `core/domain-pack.ts::readDomainPackDetail`）；
 * 本组件只负责把 `{title, rows, sections, note}` 显示出来——**不在渲染层再解析一遍 body**。
 */
import { useEffect } from 'react';
import { X } from 'lucide-react';

export interface PreviewView {
  title: string;
  rows: Array<{ label: string; value: string }>;
  sections: Array<{ label: string; content: string }>;
  note?: string;
}

export default function TeamItemPreview({
  view,
  loading,
  error,
  onClose,
}: {
  view: PreviewView | null;
  loading?: boolean;
  error?: string | null;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div className="relative w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-control bg-surface shadow-xl border border-line">
        <div className="sticky top-0 bg-surface px-4 py-3 border-b border-line flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-ink break-words">
              {view?.title || '预览'}
            </h3>
            <p className="text-micro text-ink-mute mt-0.5">只读预览 · 内容与分享/导入使用的载荷同源</p>
          </div>
          <button aria-label="关闭" onClick={onClose} className="p-1 rounded hover:bg-paper shrink-0" title="关闭">
            <X className="w-4 h-4 text-ink-mute" />
          </button>
        </div>

        <div className="px-4 py-3 space-y-3">
          {loading && <p className="text-sm text-ink-mute">读取中…</p>}
          {error && (
            <p className="text-xs text-bad bg-bad-soft border border-bad/30 rounded px-2 py-1.5">
              读取失败：{error}
            </p>
          )}
          {view && !loading && (
            <>
              {view.rows.length > 0 && (
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-mini text-ink-soft">
                  {view.rows.map((r) => (
                    <span key={r.label} className="break-words">
                      <span className="text-ink-mute">{r.label} · </span>
                      {r.value}
                    </span>
                  ))}
                </div>
              )}
              {view.sections.length === 0 && (
                <p className="text-xs text-ink-mute">这份条目没有可显示的正文。</p>
              )}
              {view.sections.map((s) => (
                <section key={s.label} className="rounded border border-line bg-paper px-3 py-2">
                  <p className="text-xs font-medium text-ink-soft mb-1">{s.label}</p>
                  <pre className="text-mini text-ink-soft whitespace-pre-wrap break-words">{s.content}</pre>
                </section>
              ))}
              {view.note && (
                <p className="text-mini text-warn bg-warn-soft border border-warn/30 rounded px-2 py-1">
                  {view.note}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
