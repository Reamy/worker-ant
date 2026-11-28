/**
 * zx_20261128_1 片 4：文件变更条目（自 `TaskDetailPage.tsx` 整块搬出，**逐字未改**）。
 *
 * 它本来就是文件内的独立子组件（自己声明 props），搬走不需要"依赖面分组"——
 * 这正是本轮的判据：**能零依赖搬的先搬，剩下要动 hook 的留到下一轮**。
 */
import { useEffect, useState } from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { useDeliverableDrawer } from '../../lib/deliverableDrawer';
import Portal from '../Portal';

function FileChangeItem({ f }: { f: Record<string, unknown> }) {
  const { open: openDeliv } = useDeliverableDrawer();
  const action = f.action as string;
  const filePath = (f.filePath as string) || '';
  const size = f.size as number | undefined;
  const content = f.content as string | undefined;
  const hunks = f.hunks as DiffHunkItem[] | undefined;
  const additions = f.additions as number | undefined;
  const deletions = f.deletions as number | undefined;
  const truncated = f.truncated as boolean | undefined;
  const deliverableId = typeof f.deliverableId === 'string' && f.deliverableId ? f.deliverableId : '';
  const fileName = filePath.split('/').pop() || filePath;
  // zx_20261125_1 补「屏」：单条文件变更也可全屏看正文/diff（与产出物预览同一 Portal + z-[100]）。
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setFull(false); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full]);

  const ACTION_LABEL: Record<string, string> = { created: '创建', updated: '修改', edited: '编辑' };
  const ACTION_COLOR: Record<string, string> = { created: 'bg-ok-soft text-ok', updated: 'bg-accent-soft text-accent', edited: 'bg-accent-soft text-accent' };

  const body = (isFull: boolean) => (
    action === 'created' ? (
      content
        ? <pre className={`text-xs font-mono p-2 bg-ok-soft text-ok whitespace-pre-wrap overflow-y-auto ${isFull ? 'max-h-none' : 'max-h-40'}`}>{content}</pre>
        : <div className="px-2 py-2 text-mini text-ink-mute bg-paper">旧记录未保存正文；{deliverableId ? '可点「查看成果」读当前内容与版本。' : '可在产出物页按路径查看。'}</div>
    ) : (
      <div className="font-mono text-xs">
        {hunks && hunks.length > 0 ? hunks.map((h, hi) => (
          <div key={hi}>
            <div className="text-micro text-ink-mute px-2 py-0.5 bg-paper border-b">@@ -{h.oldStart},{h.oldLines} +{h.newStart},{h.newLines} @@</div>
            {h.lines.map((l, li) => (
              <div key={li} className={`px-2 whitespace-pre-wrap ${l.type === 'add' ? 'bg-ok-soft text-ok' : l.type === 'del' ? 'bg-bad-soft text-bad' : 'text-ink-soft'}`}>
                <span className="w-4 inline-block text-ink-mute select-none">{l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}</span>{l.content || ' '}
              </div>
            ))}
          </div>
        )) : (
          <div className="px-2 py-2 text-mini text-ink-mute bg-paper font-sans">
            {truncated
              ? '这条变更产生于旧版记录：文件较大，逐行 diff 被截在前 400 行，本改动在截断区外，未保存正文。'
              : '这条变更未记录逐行内容。'}
            {deliverableId ? '可点「查看成果」读当前内容与历史版本。' : '可在产出物页按路径查看。'}
          </div>
        )}
        {truncated && hunks && hunks.length > 0 && <div className="text-micro text-ink-mute px-2 py-1">（文件过大，仅显示前 400 行 diff）</div>}
      </div>
    )
  );

  return (
    <div className="border rounded-control overflow-hidden">
      <div className="flex items-center gap-2 px-2 py-1.5 bg-paper border-b">
        <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${ACTION_COLOR[action] || 'bg-paper'}`}>{ACTION_LABEL[action] || action}</span>
        <span className="text-xs font-mono text-ink-soft truncate flex-1" title={filePath}>{fileName}</span>
        {deliverableId && (
          <button type="button" onClick={() => openDeliv(deliverableId)}
            title="查看该成果的当前内容与版本流（历史逐行 diff 未记录时也能读正文）"
            className="text-micro px-1.5 py-0.5 rounded border border-accent/30 text-accent hover:bg-accent-soft shrink-0">查看成果</button>
        )}
        {size != null && <span className="text-micro text-ink-mute shrink-0">{size}B</span>}
        {additions != null && <span className="text-micro text-ok shrink-0">+{additions}</span>}
        {deletions != null && <span className="text-micro text-bad shrink-0">-{deletions}</span>}
        <button aria-label="全屏查看" type="button" onClick={() => setFull(true)} title="全屏查看"
          className="p-0.5 rounded hover:bg-paper shrink-0"><Maximize2 className="w-3.5 h-3.5 text-ink-mute" /></button>
      </div>
      {body(false)}
      {full && (
        <Portal>
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-[100]" onClick={() => setFull(false)}>
            <div className="bg-surface w-screen h-screen flex flex-col" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center gap-2 px-4 py-3 border-b bg-paper">
                <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${ACTION_COLOR[action] || 'bg-paper'}`}>{ACTION_LABEL[action] || action}</span>
                <span className="font-mono text-sm text-ink-soft truncate" title={filePath}>{fileName}</span>
                <span className="text-micro text-ink-mute font-mono truncate flex-1" title={filePath}>{filePath}</span>
                {size != null && <span className="text-micro text-ink-mute">{size}B</span>}
                {additions != null && <span className="text-micro text-ok">+{additions}</span>}
                {deletions != null && <span className="text-micro text-bad">-{deletions}</span>}
                {deliverableId && <button type="button" onClick={() => openDeliv(deliverableId)} className="text-mini px-2 py-1 rounded border border-accent/30 text-accent hover:bg-accent-soft">查看成果</button>}
                <button aria-label="退出全屏" type="button" onClick={() => setFull(false)} title="退出全屏" className="p-1 rounded hover:bg-paper"><Minimize2 className="w-4 h-4 text-ink-mute" /></button>
                <button aria-label="关闭" type="button" onClick={() => setFull(false)} title="关闭" className="p-1 rounded hover:bg-paper"><X className="w-5 h-5 text-ink-mute" /></button>
              </div>
              <div className="flex-1 overflow-auto p-4 text-sm">{body(true)}</div>
            </div>
          </div>
        </Portal>
      )}
    </div>
  );
}
interface DiffLineItem { type: string; content: string }
interface DiffHunkItem { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: DiffLineItem[] }

export { FileChangeItem };
