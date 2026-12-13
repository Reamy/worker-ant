/**
 * zx_20261208_2 S2「口」：任务权限边界的**可改口**。
 *
 * 病根：`wa_tasks.permission_scope` 建单后既不可见也不可改；任务卡在「仅读」时，
 *   `ask_user` 回复再多也不写这一列，写 `plans/` 永远被拒。
 *
 * 词表真源仍只在 `core/task-scope.ts`（`parseTaskScope`）——本组件不另抄「仅读/仅方案」的正则。
 * 三选只发规范值：`仅读` / `仅方案` / 空串（可写，不受任务级限制）。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { parseTaskScope } from '../../../../src/main/core/task-scope.js';
import { tasks as tasksApi } from '../../lib/ipc';

const OPTIONS: Array<{ value: string; label: string }> = [
  { value: '仅读', label: '仅读（不写任何文件）' },
  { value: '仅方案', label: '仅方案（只写 plans/）' },
  { value: '', label: '可写（不受任务级限制）' },
];

function canonical(raw: string | null | undefined): string {
  const mode = parseTaskScope(raw).mode;
  return mode === 'read-only' ? '仅读' : mode === 'plans-only' ? '仅方案' : '';
}

export interface TaskScopeEditorProps {
  taskId: string;
  value?: string | null;
  /** 终态任务只展示，不给保存按钮（改写历史来路会让沉淀失真）。 */
  terminal?: boolean;
  /** 保存成功后由页面重载任务行。 */
  onSaved?: () => void | Promise<void>;
}

export function TaskScopeEditor({ taskId, value, terminal, onSaved }: TaskScopeEditorProps): ReactNode {
  const [next, setNext] = useState(() => canonical(value));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => { setNext(canonical(value)); }, [value]);

  async function save(): Promise<void> {
    if (busy) return;
    setBusy(true); setMsg(null);
    try {
      await tasksApi.update(taskId, { permission_scope: next });
      setMsg('已保存');
      await onSaved?.();
    } catch (e) {
      setMsg(`保存失败：${(e as Error)?.message || String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-control border border-warn/30 bg-surface px-2 py-1.5">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-ink-soft shrink-0">权限边界</span>
        <select
          value={next}
          onChange={(e) => { setNext(e.target.value); setMsg(null); }}
          disabled={busy || terminal}
          title={terminal ? '任务已结束（完成/归档）——不能改权限边界：那会改写历史来路' : '任务级写作用域；对话回复不会改变它'}
          className="text-xs px-1.5 py-hair border rounded-control bg-surface"
        >
          {OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {!terminal && (
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy || next === canonical(value)}
            className="text-xs px-2 py-hair bg-accent text-paper rounded-control hover:bg-accent/90 disabled:opacity-50"
          >
            {busy ? '保存中…' : '保存'}
          </button>
        )}
        {msg && <span className={`text-mini ${msg === '已保存' ? 'text-ok' : 'text-bad'}`}>{msg}</span>}
      </div>
    </div>
  );
}
