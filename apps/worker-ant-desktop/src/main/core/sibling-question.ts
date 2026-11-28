/**
 * zx_20261127_4 B2-c「闸」：同批兄弟的"同一个问题"，答复一次就够。
 *
 * 病根（真标本 `06f9ecf0` / `079b84af`）：拆解期给两个子任务分配的产出路径都与历史文档撞名，
 * 两个任务在 15:43 先后 `ask_user` 了**几乎逐字相同**的问题；用户 15:46 只答了其中一个，
 * 另一个至今挂在 `awaiting_input`——整棵任务树因此停摆，而用户以为"已经处理过了"。
 *
 * 判据（三条全中才算"同一个问题"，**不猜相邻**）：
 *   ① 同一 `parent_task_id`（非空）；
 *   ② `awaiting_input.question` **原文逐字相等**（问得不一样就不代答）；
 *   ③ `pause_reason='awaiting_input'` 且 `asked_at` 与本任务的相差 ≤ 10 分钟。
 *
 * 幂等：恢复后 `settlePause` 清掉 `awaiting_input`，再调不会重复命中。
 * 失败一律吞掉——这是"顺手帮一把"，绝不能让它把领答者的恢复弄失败。
 *
 * 本模块**零 Electron 依赖**：入队经 `opts.enqueue` 注入（生产传 `enqueueResumeJob`），
 * 受控回归可传假实现、直跑真判据。
 */
import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { createLogger } from './logger.js';
import { settlePause, grantGoalDeviationQuota } from './pause-settlement.js';
import { supersedeExecutionJobs } from './task-jobs.js';

const logger = createLogger('sibling-question');

/**
 * 领答者（已答复的那一个）的最小行形。
 * ⚠ 问题与时刻必须在 `settlePause` **之前**取出传进来——它会就地把 `awaiting_input` 从 ctx 删掉。
 */
export interface SiblingLeaderRow { id: string; project_id: string; question: string; askedAt: string; }

export interface SiblingFanoutOpts {
  /** 恢复作业入队（生产 = `project.ipc` 的 `enqueueResumeJob`）。 */
  enqueue: (taskId: string, projectId: string, message: string) => void;
  /** 状态变更广播（生产 = `eventBus.emit('task.status_changed', …)`）。 */
  emit?: (taskId: string, projectId: string) => void;
  /** 同一问题的时刻窗口（毫秒）。缺省 10 分钟。 */
  windowMs?: number;
}

/** 把一句答复送到**同父、同题、同窗口**的兄弟任务上（各恢复一次）。返回被恢复的兄弟 id。 */
export function fanoutSameQuestionReply(
  db: Database.Database,
  leader: SiblingLeaderRow,
  reply: string,
  opts: SiblingFanoutOpts,
): string[] {
  const done: string[] = [];
  try {
    const lid = String(leader.id ?? '');
    const question = String(leader.question ?? '');
    if (!lid || !question || !reply) return done;
    const parent = (db.prepare('SELECT parent_task_id FROM wa_tasks WHERE id = ?').get(lid) as { parent_task_id?: string | null } | undefined)?.parent_task_id;
    if (!parent) return done;
    const leadMs = Date.parse(String(leader.askedAt ?? ''));
    const windowMs = Number.isFinite(opts.windowMs) && (opts.windowMs as number) > 0 ? (opts.windowMs as number) : 10 * 60_000;
    const followers = db.prepare(
      `SELECT id, context_json FROM wa_tasks
        WHERE parent_task_id = ? AND id <> ? AND status = 'paused'
          AND json_extract(context_json, '$.pause_reason') = 'awaiting_input'
          AND json_extract(context_json, '$.awaiting_input.question') = ?`,
    ).all(parent, lid, question) as Array<{ id: string; context_json?: string | null }>;
    for (const f of followers) {
      try {
        const fctx = JSON.parse(String(f.context_json ?? '{}')) as Record<string, unknown> & { awaiting_input?: { asked_at?: unknown } };
        const fMs = Date.parse(String(fctx.awaiting_input?.asked_at ?? ''));
        if (Number.isFinite(leadMs) && Number.isFinite(fMs) && Math.abs(fMs - leadMs) > windowMs) continue;
        supersedeExecutionJobs(db, f.id, 'superseded_by_sibling_answer');
        db.prepare("UPDATE wa_tasks SET status = 'pending', updated_at = datetime('now') WHERE id = ?").run(f.id);
        grantGoalDeviationQuota(fctx);
        settlePause(db, f.id, fctx, 'resume', reply, true, 'gui');
        db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
          .run(crypto.randomUUID(), f.id, `[同批复用] 同批任务「${lid.slice(0, 8)}」问的是同一个问题，已按那边的答复一并恢复：${reply}`);
        opts.enqueue(f.id, leader.project_id, reply);
        try { opts.emit?.(f.id, leader.project_id); } catch { /* 广播失败不影响恢复 */ }
        done.push(f.id);
      } catch { /* 单个兄弟恢复失败不影响其它 */ }
    }
    if (done.length > 0) logger.info({ leader: lid.slice(0, 8), followers: done.length }, '同批同题的兄弟任务已按同一答复一并恢复');
  } catch { /* 整段 best-effort */ }
  return done;
}
