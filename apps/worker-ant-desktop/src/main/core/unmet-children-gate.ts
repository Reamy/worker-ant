/**
 * zx_20261124_3 批4「收」：父任务收口时**已完成但验收未达**的子任务闸。
 *
 * 病根（真标本 `9abf3fc8`）：子任务 `status='completed'`，但 `goal_achieved=0` /
 * `completion_quality.goal_evidence='acceptance_failed'`；主任务收口时
 * `blockFailedChildrenCompletion` 只查 `failed`，父任务照常 completed。
 *
 * 判据（`unmetCompletedChildren`）在 `children-gate.ts`；本模块只做动作（暂停 + 留痕），
 * 与 `blockFailedChildrenCompletion` 同形。放在独立模块是为了守住
 * `agent-executor.ts` 的「执行体只保留编排（<4000 行）」门禁。
 */
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { pauseTask } from './pause-task.js';
import { createLogger } from './logger.js';
import { PAUSE_REASON_CHILDREN_UNMET } from './pause-reason.js';
import { childNames, unmetCompletedChildren } from './children-gate.js';

const logger = createLogger('unmet-children-gate');

/**
 * 有「已完成但验收未达且未豁免」的子任务 ⇒ 置 paused 并如实点名，返回 true。
 * 无则返回 false（调用方继续走既有未完成/无产出闸）。
 *
 * 与 `failed` 子的区别：失败子可重试/归档；未达子只能**逐条豁免或补做**，
 * 故原因单独记 `children_unmet`，不自动放行（`isChildrenIncompletePause` 对它返回 false）。
 */
export function blockUnmetChildrenCompletion(db: Database.Database, taskId: string): boolean {
  const unmet = unmetCompletedChildren(db, taskId);
  if (unmet.length === 0) return false;
  const names = childNames(unmet);
  pauseTask(db, {
    taskId,
    reason: PAUSE_REASON_CHILDREN_UNMET,
    note: `有 ${unmet.length} 个子任务已完成但验收未达（${names}）——请在子任务详情逐条豁免或补做后手动恢复`,
  });
  db.prepare(
    "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))",
  ).run(
    crypto.randomUUID(),
    taskId,
    `[未收口] 有 ${unmet.length} 个子任务已完成但验收未达（${names}）——已暂停而非标完成；请在子任务详情逐条豁免或补做后手动恢复。`,
  );
  logger.warn({ taskId: taskId.slice(0, 8), unmet: unmet.length }, '收口前有已完成但验收未达的子任务，改置 paused 不标完成');
  return true;
}
