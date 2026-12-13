/**
 * A_20261205_6：把 `task.status_changed` 的暂停原因/附注**就地合并**进任务上下文。
 *
 * 病根（S5 实机）：暂停事件只更新状态词，页面里的 `context_json` 还是暂停前的旧值——
 *   `recordedPauseReason` / `recordedPauseNote` 读不到真值，横幅只能显示「已暂停（因未记录）」，
 *   `tokens_used` 也停在旧值（0），要手点刷新/重进页面才对。
 *
 * 纯函数（零依赖）：只改 `pause_reason`/`pause_note` 两格，保留兄弟键；坏 JSON 原样返回，
 * 交给随后的 `loadProject` 用 DB 真值覆盖。
 */
export interface StatusEventTask {
  id?: string;
  status?: string;
  context_json?: string;
}

export function mergeStatusEvent<T extends StatusEventTask>(
  prev: T | null,
  activeTaskId: string | undefined,
  ns: string,
  reason?: unknown,
  note?: unknown,
): T | null {
  if (!prev || prev.id !== activeTaskId) return prev;
  if (ns !== 'paused') return { ...prev, status: ns };
  let cj = prev.context_json;
  try {
    const c = JSON.parse(String(cj || '{}')) as Record<string, unknown>;
    c.pause_reason = String(reason || '');
    if (note) c.pause_note = String(note);
    else delete c.pause_note;
    cj = JSON.stringify(c);
  } catch { /* 坏 JSON 不在这里修，交给 loadProject */ }
  return { ...prev, status: ns, context_json: cj };
}
