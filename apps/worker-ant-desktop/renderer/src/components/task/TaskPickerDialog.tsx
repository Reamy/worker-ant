/**
 * zx_20261203_4 S4：统一任务选择器（落地任务 / 关联方案共用）。
 *
 * 病根：项目任务变多、标题重名时，扁平列表/原生 select 无法分辨。
 * 本组件：根任务树 + 搜索（标题/短 ID）+ 短 ID + 路径 + 状态 + 里程碑数；
 * 选中后的写动作仍由调用方走既有 `bindLanding` / `linkPlan`。
 */
import { useCallback, useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Search, X } from 'lucide-react';
import { taskPicker, type TaskPickerRow } from '../../lib/ipc';
import { TASK_STATUS_LABEL, statusText } from '../../lib/status-view';
import { confirmDialog } from '../../lib/dialog';
import { buildTaskTree, duplicateTitleIds, searchTasks, taskPathOf, type TreeRow } from '../../../../src/main/core/task-picker.js';

export interface TaskPickerDialogProps {
  open: boolean;
  mode: 'landing' | 'plan';
  projectId: string;
  /** 正在编辑的任务（plan 模式排除自己）。 */
  currentTaskId?: string;
  /** 方案板主（landing 模式标记「方案任务自身」）。 */
  planTaskId?: string;
  selectedId?: string | null;
  /** 行上方标题里的里程碑号（如 S2）。 */
  milestone?: string;
  onClose: () => void;
  onSelect: (id: string, title: string) => void;
}

function id8(id: string): string {
  return String(id).slice(0, 8);
}

export function TaskPickerDialog(props: TaskPickerDialogProps): ReactNode {
  const { open, mode, projectId, currentTaskId, planTaskId, selectedId, milestone, onClose, onSelect } = props;
  const [rows, setRows] = useState<TaskPickerRow[]>([]);
  const [total, setTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (!open) return;
    setQ('');
    setDebouncedQ('');
    setActiveIndex(0);
  }, [open]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q), 250);
    return () => window.clearTimeout(t);
  }, [q]);

  useEffect(() => {
    if (!open || !projectId) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    taskPicker.list(projectId, mode, debouncedQ.trim() || undefined)
      .then((r) => {
        if (cancelled) return;
        setRows(r.rows);
        setTotal(Number(r.total) || 0);
        setTruncated(!!r.truncated);
        // 默认展开所有有孩子的父节点（项目 230 条量级可直接看全树）；用户仍可逐级收起。
        const parents = new Set<string>();
        for (const row of r.rows) {
          const pid = String(row.parent_task_id ?? '').trim();
          if (pid) parents.add(pid);
        }
        setExpanded(parents);
      })
      .catch((e) => { if (!cancelled) setError(String((e as Error)?.message ?? e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, projectId, mode, debouncedQ]);

  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const duplicateIds = useMemo(() => duplicateTitleIds(rows), [rows]);
  const tree: TreeRow[] = useMemo(
    () => (debouncedQ.trim() ? searchTasks(rows, debouncedQ) : buildTaskTree(rows, expanded)),
    [rows, debouncedQ, expanded],
  );
  const currentRow = selectedId ? byId.get(selectedId) : undefined;
  const currentPath = selectedId ? taskPathOf(byId, selectedId) : [];

  const toggle = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const allParentIds = useMemo(() => {
    const ids = new Set<string>();
    for (const r of rows) {
      const pid = String(r.parent_task_id ?? '').trim();
      if (pid) ids.add(pid);
    }
    return ids;
  }, [rows]);

  const pick = useCallback(async (row: TaskPickerRow) => {
    if (mode === 'plan' && row.id === currentTaskId) return;
    // plan 模式的祖先只是路径上下文；没有里程碑数的行不是方案任务，不可选。
    if (mode === 'plan' && row.milestone_count <= 0) return;
    if (mode === 'landing' && row.id === planTaskId) {
      const ok = await confirmDialog({
        title: '该任务是方案任务自身，通常应选它的子任务；仍要把它设为落地任务吗？',
        confirmText: '仍要绑定',
        cancelText: '取消',
        danger: true,
      });
      if (!ok) return;
    }
    onSelect(row.id, row.title);
    onClose();
  }, [mode, currentTaskId, planTaskId, onSelect, onClose]);

  const onKeyDown = (e: ReactKeyboardEvent): void => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIndex((i) => Math.min(i + 1, Math.max(0, tree.length - 1))); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIndex((i) => Math.max(0, i - 1)); return; }
    if (e.key === 'Enter') {
      // 行是 <button>：焦点在按钮上时回车会触发它自己的 click；父层再处理会双触发（双写/双确认）。
      // 只有焦点在搜索框时，父层才负责「回车选当前高亮行」。
      if ((e.target as HTMLElement | null)?.tagName !== 'INPUT') return;
      const row = tree[activeIndex]?.row;
      if (row) { e.preventDefault(); void pick(row); }
    }
  };

  if (!open) return null;

  const title = mode === 'landing' ? `选择落地任务${milestone ? ` · ${milestone}` : ''}` : '关联方案（规划）';

  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-start justify-center pt-20 px-4" onClick={onClose} onKeyDown={onKeyDown}>
      <div
        className="w-full max-w-2xl max-h-[78vh] overflow-hidden bg-surface rounded-card border border-line shadow-card flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-line">
          <span className="text-sm font-medium text-ink">{title}</span>
          {currentRow || selectedId ? (
            <span className="text-micro text-ink-mute truncate" title={currentPath.join(' › ')}>
              当前：{currentRow?.title || `#${id8(String(selectedId))}`}
              {selectedId ? ` · #${id8(String(selectedId))}` : ''}
            </span>
          ) : <span className="text-micro text-ink-mute">未选择</span>}
          <button type="button" onClick={onClose} className="ml-auto p-1 rounded hover:bg-paper" aria-label="关闭"><X className="w-4 h-4 text-ink-mute" /></button>
        </div>

        <div className="px-4 py-2 border-b border-line space-y-1">
          <div className="flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-ink-mute shrink-0" />
            <input
              autoFocus
              value={q}
              onChange={(e) => { setQ(e.target.value); setActiveIndex(0); }}
              placeholder="搜索标题或短 ID（如 修复核实 / b427448e）"
              className="flex-1 text-xs px-1.5 py-1 border rounded bg-surface focus:outline-none focus:ring-2 focus:ring-accent"
            />
            <span className="text-micro text-ink-mute shrink-0 tnum">
              {loading ? '读取中…' : debouncedQ.trim() ? `${tree.length} 个匹配` : `${tree.length} 条`}
            </span>
          </div>
          <div className="flex items-center gap-2 text-micro text-ink-mute">
            {!debouncedQ.trim() && (
              <>
                <button type="button" onClick={() => setExpanded(new Set(allParentIds))} className="hover:text-ink-soft">展开全部</button>
                <button type="button" onClick={() => setExpanded(new Set())} className="hover:text-ink-soft">收起全部</button>
              </>
            )}
            {truncated && <span className="text-warn">已载入 {rows.length} / 共 {total} 条，请用搜索缩小范围</span>}
            {debouncedQ.trim() && <span>搜索命中含祖先路径；同名任务以 #短ID + 路径区分</span>}
          </div>
        </div>

        <div className="overflow-auto p-2">
          {error ? (
            <p className="px-2 py-3 text-xs text-bad">读取失败：{error}</p>
          ) : loading && rows.length === 0 ? (
            <p className="px-2 py-3 text-xs text-ink-mute">读取中…</p>
          ) : tree.length === 0 ? (
            <p className="px-2 py-3 text-xs text-ink-mute">{debouncedQ.trim() ? '没有匹配的任务' : '本项目暂无可选任务'}</p>
          ) : (
            <ul className="space-y-0.5">
              {tree.map(({ row, depth, hasChildren, path }, idx) => {
                const isCurrent = !!selectedId && row.id === selectedId;
                const isPathOnly = mode === 'plan' && row.milestone_count <= 0;
                const isEditing = (mode === 'plan' && row.id === currentTaskId) || isPathOnly;
                const isPlanSelf = mode === 'landing' && row.id === planTaskId;
                const showPath = !!debouncedQ.trim() || duplicateIds.has(row.id);
                return (
                  <li key={row.id} data-picker-idx={idx}>
                    <div
                      className={`rounded px-2 py-1.5 flex items-start gap-1.5 ${idx === activeIndex ? 'bg-accent-soft/60' : 'hover:bg-paper'} ${isEditing ? 'opacity-50' : ''}`}
                      style={{ paddingLeft: 8 + depth * 16 }}
                      onMouseEnter={() => setActiveIndex(idx)}
                    >
                      {hasChildren ? (
                        <button
                          type="button"
                          onClick={() => toggle(row.id)}
                          className="mt-0.5 shrink-0 text-ink-mute hover:text-ink-soft"
                          aria-label={expanded.has(row.id) ? '收起' : '展开'}
                        >
                          {expanded.has(row.id) ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        </button>
                      ) : <span className="w-3.5 shrink-0" />}
                      <button
                        type="button"
                        disabled={isEditing}
                        onClick={() => { if (!isEditing) void pick(row); }}
                        className="flex-1 min-w-0 text-left disabled:cursor-not-allowed"
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className={`text-xs truncate ${isCurrent ? 'font-medium text-accent' : 'text-ink'}`}>{row.title}</span>
                          <span className="text-micro font-mono text-ink-mute shrink-0">#{id8(row.id)}</span>
                          <span className={`text-micro px-1 py-0 rounded-full shrink-0 ${row.status === 'completed' ? 'bg-ok-soft text-ok' : row.status === 'failed' ? 'bg-bad-soft text-bad' : row.status === 'archived' ? 'bg-line text-ink-mute' : 'bg-accent-soft text-accent'}`}>
                            {statusText(TASK_STATUS_LABEL, row.status)}
                          </span>
                          {row.milestone_count > 0 && <span className="text-micro px-1 py-0 rounded bg-accent-soft text-accent shrink-0">{row.milestone_count} 个里程碑</span>}
                          {isCurrent && <span className="text-micro px-1 py-0 rounded bg-accent text-paper shrink-0">当前</span>}
                          {isEditing && <span className="text-micro px-1 py-0 rounded bg-line text-ink-mute shrink-0">{isPathOnly ? '路径节点' : '当前任务'}</span>}
                          {isPlanSelf && <span className="text-micro px-1 py-0 rounded bg-warn-soft text-warn shrink-0">方案任务自身</span>}
                        </div>
                        {showPath && path.length > 1 && (
                          <div className="mt-0.5 text-micro text-ink-mute truncate" title={path.join(' › ')}>{path.join(' › ')}</div>
                        )}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
