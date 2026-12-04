/**
 * zx_20261203_5 S1「显」：执行中“最后进展”的实时推进——从 `TaskDetailPage` 抽出的唯一订阅口。
 *
 * 病根：`lastProgressAt` 只在整页 `loadProject()` 时由 `applyExecState` 写入；`task.step_finished` /
 * `task.heartbeat` / `status_changed → executing` 都不更新它，于是 `progressAgeMs` 变成“页面打开时长”，
 * 10 分钟后必报“没有新进展”。
 *
 * 约定：
 *   · 只推进时刻（`advanceProgressAt`，只前进不倒退），不碰步骤流/流式缓冲；
 *   · 父任务执行中，子任务写步骤/进入执行态也算父的“最后进展”（只推进时刻，不把子事件塞进父执行流）；
 *   · 订阅与页面既有 `onTaskEvent` 并存但互不影响（各管各的状态）。
 */
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { advanceProgressAt } from '../lib/exec-view';

export function useLiveProgress(
  activeTaskId: string | undefined,
  taskStatus: string | undefined,
  setLastProgressAt: Dispatch<SetStateAction<string | null>>,
): void {
  const statusRef = useRef<string | null>(taskStatus ?? null);
  useEffect(() => { statusRef.current = taskStatus ?? null; }, [taskStatus]);

  useEffect(() => {
    if (!window.electronAPI?.onTaskEvent || !activeTaskId) return;
    const bump = (): void => setLastProgressAt((prev) => advanceProgressAt(prev, new Date().toISOString()));
    const unsubscribe = window.electronAPI.onTaskEvent((event) => {
      const id = event.taskId ?? event.task_id;
      const type = event.type;
      const ns = String(event.newStatus || event.new_status || '');
      const advanced = type === 'task.step_finished'
        || type === 'task.heartbeat'
        || (type === 'task.status_changed' && (ns === 'executing' || ns === 'running'));
      if (!id || !advanced) return;
      if (id === activeTaskId) { bump(); return; }
      if (statusRef.current === 'executing' || statusRef.current === 'running') bump();
    });
    return unsubscribe;
  }, [activeTaskId, setLastProgressAt]);
}
