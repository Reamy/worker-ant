/**
 * zx_20261125_2 B1/B2：执行体的两个**停止分支**从 `agent-executor.ts` 抽出（只动形不动义）。
 *
 * 为什么抽：`rr_zx_20261018_1` 以「执行体 < 4000 行」钉住“执行体只保留编排”。
 * 本轮新增的 `run_timeout` 与 `background_yield` 两条分支各含暂停/会话/日志/返回形状，
 * 搬进本模块后执行体只留一行调用，**不靠放宽阈值**。
 */
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { pauseTask } from './pause-task.js';
import { PAUSE_REASON_RUN_TIMEOUT, PAUSE_REASON_WAITING_BACKGROUND_JOB } from './pause-reason.js';
import { resolveRunTimeoutMs } from './exec-error.js';
import { readNumberSetting } from './settings-number.js';
import {
  RUN_TIMEOUT_DEFAULT_MS,
  RUN_TIMEOUT_MAX_MS,
  RUN_TIMEOUT_MIN_MS,
  RUN_TIMEOUT_SETTING_KEY,
} from './settings-keys.js';

type Log = {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
};

export interface PendingBackgroundYield {
  jobId: string;
  label?: string;
}

/** A_20261205_6：让出/超时也是"本轮已用"——暂停前把已知累计写回，别让页面读到旧值/0。
 *  只写 `tokens_used`（必写）与 `cost_used`（有才写）；坏 JSON 退化为最小账，不抛。 */
function persistPauseUsage(
  db: Database.Database,
  taskId: string,
  usage?: { tokensUsed?: number; costUsed?: number },
): void {
  if (!usage) return;
  const tok = Number(usage.tokensUsed);
  if (!Number.isFinite(tok) || tok < 0) return;
  try {
    db.prepare(
      "UPDATE wa_tasks SET context_json = json_set(CASE WHEN json_valid(COALESCE(context_json, '{}')) THEN COALESCE(context_json, '{}') ELSE '{}' END, '$.tokens_used', ?) WHERE id = ?",
    ).run(Math.round(tok), taskId);
    const cost = Number(usage.costUsed);
    if (Number.isFinite(cost) && cost >= 0) {
      db.prepare(
        "UPDATE wa_tasks SET context_json = json_set(CASE WHEN json_valid(COALESCE(context_json, '{}')) THEN COALESCE(context_json, '{}') ELSE '{}' END, '$.cost_used', ?) WHERE id = ?",
      ).run(cost, taskId);
    }
  } catch { /* 落账失败不阻断暂停 */ }
}

/** 本 run 的单轮时限（毫秒）：简单任务仍 120s；其余可配，code 形态 ×3。 */

export function runTimeoutMsOf(
  db: { prepare(sql: string): { get(...args: unknown[]): unknown } },
  archetype: string,
  maxSteps: number,
): number {
  if (maxSteps <= 5) return 120_000;
  return resolveRunTimeoutMs(
    archetype,
    readNumberSetting(db, RUN_TIMEOUT_SETTING_KEY, RUN_TIMEOUT_DEFAULT_MS, {
      min: RUN_TIMEOUT_MIN_MS,
      max: RUN_TIMEOUT_MAX_MS,
    }),
  );
}

/** 单轮时限到点：落 `run_timeout`（不写 sdk_failed、不入队 SDK 重试），返回干净收尾形状。 */
export function finishRunTimeout(
  db: Database.Database,
  taskId: string,
  runTimeoutMs: number | null,
  stepCount: number,
  logger: Log,
  usage?: { tokensUsed?: number; costUsed?: number },
): { content: ''; steps: number; runTimedOut: true } {
  const note = runTimeoutMs != null
    ? `单轮执行时长上限 ${Math.round(runTimeoutMs / 1000)}s 已到，已保留本轮进度。恢复后按原目标继续；若反复到点，请拆成更小任务或调大 ${RUN_TIMEOUT_SETTING_KEY}（code 形态 ×3）。`
    : `单轮执行时长上限已到，已保留本轮进度。恢复后按原目标继续；若反复到点，请拆成更小任务或调大 ${RUN_TIMEOUT_SETTING_KEY}（code 形态 ×3）。`;
  persistPauseUsage(db, taskId, usage);
  pauseTask(db, { taskId, reason: PAUSE_REASON_RUN_TIMEOUT, note });
  db.prepare(
    "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))",
  ).run(crypto.randomUUID(), taskId, `[单轮执行超时] ${note}`);
  logger.warn({ taskId: taskId.slice(0, 8), runTimeoutMs, steps: stepCount }, '单轮执行超时，任务暂停等待人工恢复（不消耗 SDK 重试额度）');
  return { content: '', steps: stepCount, runTimedOut: true };
}

/** 让出本轮：工具已写 `background_wait`；这里落 `waiting_background_job` 并返回。 */
export function finishBackgroundYield(
  db: Database.Database,
  taskId: string,
  stepCount: number,
  pending: PendingBackgroundYield | null,
  logger: Log,
  usage?: { tokensUsed?: number; costUsed?: number },
): { content: ''; steps: number; backgroundYield: true } {
  const jobId = pending?.jobId ?? '';
  const label = pending?.label ?? '';
  const note = `等待后台作业${label ? `「${label}」` : ''} ${jobId} 退出；退出后自动恢复，无需手动点恢复。`;
  persistPauseUsage(db, taskId, usage);
  pauseTask(db, { taskId, reason: PAUSE_REASON_WAITING_BACKGROUND_JOB, note });
  db.prepare(
    "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))",
  ).run(crypto.randomUUID(), taskId, `[让出等待] ${note}`);
  logger.info({ taskId: taskId.slice(0, 8), jobId, steps: stepCount }, '已让出本轮，等待后台作业退出后自动恢复');
  return { content: '', steps: stepCount, backgroundYield: true };
}

/**
 * 让出请求的持有器：工具回调里写 jobId 并 abort；catch 里读回。
 * 用对象持有（而不是裸 let）：回调里赋值、catch 里读取，裸 let 会被 TS 收窄成 never。
 */
export function makeBackgroundYieldController(abort: (err: Error) => void): {
  request: (jobId: string, label?: string) => void;
  take: () => PendingBackgroundYield | null;
} {
  let pending: PendingBackgroundYield | null = null;
  return {
    request: (jobId, label) => {
      pending = { jobId, label };
      abort(new Error('background_yield'));
    },
    take: () => pending,
  };
}
