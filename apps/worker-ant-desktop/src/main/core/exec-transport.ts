/**
 * zx_20261130_4 S4「不误杀」：`transport` 故障的处置体（从 `agent-executor.ts` 外移）。
 *
 * 病根（真标本 M1 `89e0ccd5`）：ANS 瞬时 `fetch failed` 被外层 catch 直接 `markTaskFailed`，
 *   子任务 failed → 父 `children_failed` → M2/M3/端到端连坐。传输失败是外部时序故障，不是任务内容失败。
 *
 * 处置：
 *   · 首次（账上无未结的 `sdk_failed` 事故）⇒ 开事故 + 置 pending，自动重试一次；
 *   · 二次（事故仍在）⇒ `pauseTask(ai_provider_failed)`，**不** `markTaskFailed`、**不**发 `task.failed`；
 *     用户手动恢复时既有 `closeSdkIncident` 清旗 ⇒ 重新获得一次重试额度。
 *
 * 为什么复用 `sdk_failed` 而不新开 `transport_retry`：两者同属「AI 服务不可用」一族，
 *   且用户恢复清旗的逻辑已经存在；新键会多一套生命周期，反而容易漏清。
 */
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { hasOpenSdkIncident, openSdkIncident } from './sdk-incident.js';
import { pauseTask } from './pause-task.js';
import { PAUSE_REASON_AI_PROVIDER_FAILED } from './pause-reason.js';
import { transportFailureAction } from './exec-error.js';
import { createLogger } from './logger.js';

const logger = createLogger('exec-transport');

export type TransportFailureResult = 'retry' | 'pause' | null;

/**
 * 处置一次 `transport` 故障；**非 transport 返回 `null`**（调用方继续走既有失败路）。
 * 返回 `'retry'|'pause'` 表示本函数已把状态/会话/账写全，调用方只需按结果返回。
 */
export function handleTransportFailure(o: {
  db: Database.Database;
  taskId: string;
  err: unknown;
  errorMsg: string;
  title: string;
}): TransportFailureResult {
  const { db, taskId, err, errorMsg, title } = o;
  if (transportFailureAction(err) === null) return null;

  let tctx: Record<string, unknown> = {};
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
    tctx = JSON.parse(String(row?.context_json ?? '{}')) as Record<string, unknown>;
  } catch { /* 坏账 ⇒ 按无事故处理（重试一次） */ }
  const action = transportFailureAction(err, { retried: hasOpenSdkIncident(tctx) });

  if (action === 'retry') {
    openSdkIncident(tctx, new Date().toISOString());
    db.prepare("UPDATE wa_tasks SET context_json = ?, status = 'pending', updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(tctx), taskId);
    db.prepare(
      "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
    ).run(crypto.randomUUID(), taskId, `[传输故障] ${errorMsg}。已自动重试一次；若再次失败将暂停任务，等待人工恢复。`);
    logger.warn({ taskId: taskId.slice(0, 8) }, `任务因 AI 服务不可达自动重试一次: ${title.slice(0, 50)}`);
    return 'retry';
  }

  pauseTask(db, { taskId, reason: PAUSE_REASON_AI_PROVIDER_FAILED, note: `AI 服务不可达：${errorMsg}` });
  db.prepare(
    "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
  ).run(crypto.randomUUID(), taskId, `[传输故障] ${errorMsg}。任务已暂停；请检查 ANS（终端运行 pnpm dev:ans）后点「恢复」。`);
  logger.warn({ taskId: taskId.slice(0, 8) }, `任务因 AI 服务不可达暂停: ${title.slice(0, 50)}`);
  return 'pause';
}
