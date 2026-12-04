/**
 * zx_20261201_3 C4-a（F10 跨端会话接力）：`thread_id` 的**事实线**——写、读、有界回放。
 *
 * 病根：`zx_20261201_1` 只在 `wa_tasks` 加了 `thread_id` 列，`replayThread` 是纯函数、**没有生产调用方**；
 *   同一个 thread 从眼镜走到耳机再走到手机，执行器看不到前面发生过什么。
 *
 * 本模块只做三件事（一处真源）：
 *   ① `appendThreadEvent`——把“谁、在哪一端、做了什么结论”落一行；
 *   ② `loadThreadEvents`——按 thread 取回（有界）；
 *   ③ `renderThreadReplay`——复用 `presence-router.replayThread` 的**有界**判据，产出可注入执行上下文的块。
 *
 * 边界：
 *   · **只存结论**（summary 一句），不存附件原文/路径；`attachmentCount` 只留个数；
 *   · 回放 **≤3 条 / ≤400 字**（预算真源在 `presence-router`，本模块只收紧不重写）；
 *   · 零 electron / 零网络，rr 直跑。
 */
import { randomUUID } from 'node:crypto';
import { replayThread, type ThreadEvent } from './presence-router.js';

export interface ThreadDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): { changes?: number };
  };
}

export interface ThreadEventInput {
  threadId: string;
  endId: string;
  kind: string;
  summary: string;
  attachmentCount?: number;
}

/** 写一行“结论性事实”。空 thread / 空摘要 ⇒ 不写（没有线就没有线，不编）。 */
export function appendThreadEvent(db: ThreadDb, e: ThreadEventInput): void {
  const threadId = String(e.threadId ?? '').trim();
  const summary = String(e.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!threadId || !summary) return;
  try {
    db.prepare(
      'INSERT INTO wa_thread_events (id, thread_id, end_id, kind, summary, attachment_count) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(randomUUID(), threadId, String(e.endId ?? 'unknown'), String(e.kind ?? 'event'), summary, Math.max(0, Math.floor(e.attachmentCount ?? 0)));
  } catch { /* 事件写失败不打断主流程（任务/感知都已成立；缺一条回放不是致命） */ }
}

/** 按 thread 取回事件（旧→新；有界）。坏行如实跳过，不补假。 */
export function loadThreadEvents(db: ThreadDb, threadId: string, limit = 20): ThreadEvent[] {
  const id = String(threadId ?? '').trim();
  if (!id) return [];
  let rows: Array<Record<string, unknown>> = [];
  try {
    // 取**最近** limit 条（DESC），再翻回旧→新。若按 ASC 取前 limit 条，事件一多就永远回放最旧区间，
    //   `replayThread` 的 `.slice(-3)` 也救不回来（它只在取到的这 20 条里取最后 3 条）。
    rows = db.prepare(
      'SELECT thread_id, end_id, kind, summary, attachment_count, created_at FROM wa_thread_events WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
    ).all(id, Math.max(1, Math.floor(limit))) as Array<Record<string, unknown>>;
    rows.reverse();
  } catch {
    return [];
  }
  return rows.map((r) => ({
    threadId: String(r.thread_id ?? id),
    endId: String(r.end_id ?? 'unknown'),
    at: String(r.created_at ?? ''),
    summary: String(r.summary ?? ''),
    attachmentCount: Math.max(0, Math.floor(Number(r.attachment_count ?? 0))),
  }));
}

/**
 * 生成可注入执行上下文的 `<thread-replay>` 块；没有事件 ⇒ `null`（不注入空块）。
 *
 * 预算：条目与字符都由 `replayThread` 一处收紧（≤3 条；summary 总量 ≤320 字，给块头留余量），
 *   本函数**不另算一份**上限。
 */
export function renderThreadReplay(db: ThreadDb, threadId: string): string | null {
  const id = String(threadId ?? '').trim();
  if (!id) return null;
  const events = loadThreadEvents(db, id);
  const replay = replayThread(events, id, { maxItems: 3, maxChars: 320 });
  if (replay.length === 0) return null;
  return [
    '<thread-replay>',
    '同一 thread 的最近结论（只含结论，不含附件原文）：',
    ...replay.map((r) => `- [${r.endId}] ${r.summary}`),
    '</thread-replay>',
  ].join('\n');
}
