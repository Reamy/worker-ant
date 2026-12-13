/**
 * zx_20261130_5 S3：任务详情「后台作业」卡。
 *
 * 病根（真标本 2026-11-30 端到端任务）：后台 `pnpm rr:all` / `sleep 240` 仍在跑，任务详情只显示
 * 「等待后台作业退出」，看不到 jobId、命令、状态与日志，用户不知道在等什么；任务甚至带着 leftover
 * 作业完成。本卡把 `background:list({taskId})` 的**本任务**作业摆上屏，并给「停止」出口。
 *
 * 数据只读 main 真源；停止走 `background:stop(id)`（只认登记 id，不碰外部进程）。
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { background } from '../../lib/ipc';
// S6（方案 §4.3.4 迁移顺序 1/7）：本卡原 5s 轮询改由 `task.updated` 类事件驱动。
import { useAppEvent } from '../../lib/useAppEvents';
import { confirmDialog } from '../../lib/dialog';
import type { BackgroundJobView } from '../../../../src/main/core/background-jobs.js';
import { PAUSE_REASON_WAITING_BACKGROUND_JOB } from '../../../../src/main/core/pause-reason.js';
import { BACKGROUND_JOB_STATUS_LABEL, BACKGROUND_JOB_STATUS_TONE, statusText } from '../../lib/status-view';
// zx_20261202_5 S4：库内 `started_at` 是不带 Z 的 UTC 串，必须经唯一格式化出口转本地时区。
import { formatTimeOrRaw } from '../../lib/format';

export default function TaskBackgroundJobs(props: {
  taskId: string;
  status: string;
  pauseReason: string;
}): ReactElement | null {
  const { taskId, status, pauseReason } = props;
  const [items, setItems] = useState<BackgroundJobView[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  // zx_20261212_1 P1-a（A-F12）：手动刷新要有可见反馈——刷新中禁用+文案，完成后给一次时间戳回执。
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await background.list({ taskId, limit: 20 });
      setItems(Array.isArray(r.items) ? r.items : []);
      setError('');
    } catch (e) {
      setError((e as Error)?.message || String(e));
    }
  }, [taskId]);

  const doRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await load();
      setRefreshNote(`已刷新 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`);
    } finally {
      setRefreshing(false);
    }
  }, [load, refreshing]);

  useEffect(() => {
    void load();
  }, [load]);

  // A_20261205_6：暂停原因/状态翻牌时**立即重取**一次——旧逻辑只在挂载时取，且
  //   `useAppEvent` 的订阅要等 pauseReason 变为 waiting_background_job 之后才启用；
  //   那一次 `task.status_changed` 已经过去 ⇒ 新起的作业要重进页面才出现（S5 实测）。
  useEffect(() => {
    // zx_20261212_1 P1-a（A-F11）：任意状态/暂停原因变化都重取（含 paused→executing 的恢复那一跳）——
    //   旧逻辑只在 status==='paused' 时取，任务自动恢复后卡片停在暂停时的旧快照、作业仍显活跃。
    void load();
  }, [status, pauseReason, load]);

  /**
   * S6（方案 §4.3.4「迁移顺序：TaskBackgroundJobs（5s）→ …」+「每迁一处，删一处 setInterval，不并存」）：
   * 原 `status === 'paused' && pauseReason === 等待后台作业` 时每 5s 拉一次 `background:list`。
   * 现在改订阅 `tasks` 键——作业退出/任务推进都会发 `task.*` 事件（心跳亦属 task.* ⇒ 兜底也顺带有了），
   * 事件到达即重取一次本任务作业账；全局 60s 兜底在 `lib/appEvents.ts`（唯一一处）。
   */
  useAppEvent(
    'tasks',
    () => { void load(); },
    // zx_20261212_1 P1-a（A-F11）：挂载即订阅（不再只在 waiting_background_job 时）——
    //   否则作业退出、任务恢复 executing 后订阅已关，卡片不刷新。事件稀疏，多一次只读列表 IPC 可接受。
    true,
  );

  const activeCount = items.filter((j) => j.status === 'running' || j.status === 'leftover').length;
  const [open, setOpen] = useState(activeCount > 0);
  const prevActive = useRef(activeCount);
  useEffect(() => {
    const was = prevActive.current;
    prevActive.current = activeCount;
    // 活跃作业数变化时按用户要求自动切默认态：有活跃 ⇒ 展开；无活跃 ⇒ 收起。
    if (activeCount !== was) setOpen(activeCount > 0);
  }, [activeCount]);

  if (items.length === 0 && !error && pauseReason !== PAUSE_REASON_WAITING_BACKGROUND_JOB) return null;

  async function stopOne(j: BackgroundJobView) {
    if (!(await confirmDialog({ title: '停止后台进程组', danger: true, confirmText: '停止', body: `${j.command.slice(0, 200)}\n\n先发 SIGTERM，2 秒内未退出再发 SIGKILL。` }))) return;
    setBusy(j.id);
    try {
      const r = await background.stop(j.id);
      if (!r.ok) setError(r.message || '停止失败');
      await load();
    } catch (e) {
      setError((e as Error)?.message || String(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <details
      className="border border-line rounded-control bg-surface"
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary className="flex items-center gap-2 px-3 py-2 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <span className="text-sm font-medium text-ink">后台作业</span>
        <span className={`px-1.5 py-0.5 rounded border text-micro ${activeCount > 0 ? 'bg-warn-soft text-warn border-warn/30' : 'bg-line text-ink-mute border-line-strong'}`}>
          {activeCount > 0 ? `${activeCount} 个活跃` : '无活跃作业'}
        </span>
        <span className="text-micro text-ink-mute truncate">leftover = 命令已返回但进程组仍在</span>
        <button type="button" disabled={refreshing} onClick={(e) => { e.preventDefault(); e.stopPropagation(); void doRefresh(); }} className="ml-auto text-micro px-2 py-0.5 border border-line-strong rounded hover:bg-paper disabled:opacity-60">{refreshing ? '刷新中…' : '刷新'}</button>
        {refreshNote && <span className="text-micro text-ink-mute shrink-0">{refreshNote}</span>}
      </summary>
      <div className="border-t border-line">
        {error && <p className="px-3 py-2 text-xs text-bad">读不到后台作业：{error}</p>}
        {items.length === 0 ? (
          <p className="px-3 py-3 text-xs text-ink-mute">任务在等后台作业，但登记表里没有本任务的作业（可能是旧账/已清理）。</p>
        ) : (
          <div className="divide-y divide-line">
            {items.map((j) => (
              <div key={j.id} className="px-3 py-2 text-xs space-y-1">
                <div className="flex items-center gap-2">
                  <span className={`px-1.5 py-0.5 rounded border ${BACKGROUND_JOB_STATUS_TONE[j.status] || 'bg-line text-ink-mute border-line-strong'}`}>{statusText(BACKGROUND_JOB_STATUS_LABEL, j.status)}</span>
                  <span className="font-mono text-ink-mute">{j.id.slice(0, 8)}</span>
                  <span className="text-ink-mute">开始 {formatTimeOrRaw(j.started_at)}</span>
                  {j.exit_code != null && <span className="text-ink-mute">exit {j.exit_code}</span>}
                  {(j.status === 'running' || j.status === 'leftover') && (
                    <button type="button" onClick={() => void stopOne(j)} disabled={busy === j.id} className="ml-auto text-micro px-2 py-0.5 border border-bad/30 text-bad rounded hover:bg-bad-soft disabled:opacity-50">
                      {busy === j.id ? '停止中…' : '停止'}
                    </button>
                  )}
                </div>
                <p className="font-mono text-mini text-ink break-all">{j.command}</p>
                {j.log_path && <p className="text-micro text-ink-mute break-all">日志：{j.log_path}</p>}
              </div>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}
