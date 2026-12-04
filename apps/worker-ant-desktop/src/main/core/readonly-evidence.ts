/**
 * zx_20261124_3 批3「证」：只读核验任务的**产出判据**（从 `agent-executor.ts` 抽出，零 electron）。
 *
 * 病根（真标本 `923ad22a`）：`realOutputEvidence` 只认"独占交付物"或"写类工具调用"，
 * 一个实跑了 16 条只读命令、交回完整报告的核验任务因此被判「无产出」暂停。
 * 「产出」对只读任务的实际用法就是**报告 + 工具证据**，不是"有没有落盘文件"。
 *
 * 抽出理由：`agent-executor.ts` 有“执行体只保留编排（行数 < 4000）”的套件门禁（rr_zx_20261018_1 R-75a）；
 * 判据放这里，执行体只留调用，既守住行数也守住"一处真源"。
 */
import type Database from 'better-sqlite3';
import { mergeFinalizeChecks } from './run-trace.js';

/** 产出性写入的工具名（唯一一份；`write_file`/`edit_file`/`register_deliverable` 并列）。 */
export const ARTIFACT_WRITE_TOOLS: readonly string[] = ['write_file', 'edit_file', 'register_deliverable'];
/** 由上式拼出的 LIKE 链——`realOutputEvidence` 与同源判定共用，不手抄第二份。 */
export const ARTIFACT_WRITE_LIKES = ARTIFACT_WRITE_TOOLS.map((t) => `content LIKE '%${t}%'`).join(' OR ');

/** 最近 N 次工具调用名（按 `rowid` 逆序＝真实插入序；`created_at` 只到秒）。 */
export function readRecentToolNames(db: Database.Database, taskId: string, limit = 5): string[] {
  try {
    const rows = db.prepare(
      "SELECT content FROM wa_task_conversations WHERE task_id = ? AND role = 'tool' ORDER BY rowid DESC LIMIT ?",
    ).all(taskId, limit) as Array<{ content?: string | null }>;
    const out: string[] = [];
    for (const r of rows) {
      const m = /^\[([a-z_][a-z0-9_]*)\]/.exec((r.content || '').trim());
      if (m) out.push(m[1]!);
    }
    return out;
  } catch { return []; }
}

/** 窗口内是否有产出性写入（写豁免判据，读同一份 `ARTIFACT_WRITE_TOOLS`）。 */
export function hasArtifactWrite(toolNames: readonly string[]): boolean {
  return toolNames.some((n) => ARTIFACT_WRITE_TOOLS.includes(n));
}

/**
 * 这次"目标偏离"是否**免于上报**（zx_20260917 M5b·病根⑤）——纯函数，供 rr 直跑真实现。
 *
 * 两条豁免，各有其理：
 *  - **窗口**（`hasArtifactWrite`，近 5 次工具调用内有产出性写入）：时刻性豁免；
 *  - **终身**（`hasRealDeliverable`，交出过真产出物）：已经交出过东西的任务，不应被判为"什么都没干"。
 *
 * ⚠ `fullDeviationInput`（回退开关 `engine.deviation_full_input`）为假时一律**不豁免**。
 */
export function goalDeviationExempt(input: {
  fullDeviationInput: boolean;
  recentToolNames: readonly string[];
  hasRealDeliverable: boolean;
}): boolean {
  if (!input.fullDeviationInput) return false;
  return hasArtifactWrite(input.recentToolNames) || input.hasRealDeliverable;
}

/**
 * 只读核验任务的产出判据（纯函数，rr 可直引）。
 *
 * 四条同时成立才算：
 *   · `fileMutationCount === 0`（本 run 未改文件——写类任务一律不适用，退回 `realOutputEvidence`）
 *   · `writeToolCalls === 0`（任务史上也没有 write_file/edit_file/register_deliverable 记录）
 *   · `evidenceCount >= 1`（`wa_task_runtime_evidence` 里至少 1 条 `ok=1` 的真跑证据）
 *   · `finalContentChars >= 200`（有实质报告，不是一句空话）
 *
 * ⚠ 这是**放宽无产出闸的判据**，不是放宽验收：完成凭据仍按验收结果记，不伪造分数。
 */
export function readonlyEvidence(input: {
  fileMutationCount: number;
  writeToolCalls: number;
  evidenceCount: number;
  finalContentChars: number;
}): boolean {
  return input.fileMutationCount === 0
    && input.writeToolCalls === 0
    && input.evidenceCount >= 1
    && input.finalContentChars >= 200;
}

/**
 * 只读查本任务 `wa_task_runtime_evidence` 中 `ok=1` 的**去重**证据数。读不到 ⇒ 0（读不到 ≠ 有证据）。
 *
 * zx_20261204_9 S2：与展示折叠同键（`task_id|tool|command|created_at`，分隔符用 `char(0)` 防命令内 `|` 撞键）
 * 计数。本判据只用 `>= 1`，去重不改变真假；不删行、不改判卷索引，只是让"同一命令被记两次"不再被数成两条独立证据。
 */
export function countSuccessfulRuntimeEvidence(db: Database.Database, taskId: string): number {
  try {
    const r = db.prepare(
      `SELECT COUNT(DISTINCT task_id || char(0) || tool || char(0) || COALESCE(command, '') || char(0) || created_at) c
         FROM wa_task_runtime_evidence WHERE task_id = ? AND ok = 1`,
    ).get(taskId) as { c?: number } | undefined;
    return Math.max(0, Number(r?.c) || 0);
  } catch { return 0; }
}

/** 任务史上调用**写类工具**的次数（与 `realOutputEvidence` 第二子判据同源，不另抄名单）。 */
export function countArtifactWriteToolCalls(db: Database.Database, taskId: string): number {
  try {
    const r = db.prepare(`SELECT COUNT(*) c FROM wa_task_conversations WHERE task_id = ? AND role = 'tool' AND (${ARTIFACT_WRITE_LIKES})`).get(taskId) as { c?: number } | undefined;
    return Math.max(0, Number(r?.c) || 0);
  } catch { return 0; }
}

/**
 * 无产出闸的只读分支：满足则**放行**（返回 true），并在 `finalize_checks` 留一行 INFO。
 * 不满足返回 false（调用方继续走原暂停逻辑）。
 */
export function shouldAllowReadonlyCompletion(
  db: Database.Database,
  taskId: string,
  input: { runMutations?: number; writeToolCalls?: number; finalContentChars?: number },
): boolean {
  const allowed = readonlyEvidence({
    fileMutationCount: Math.max(0, Math.trunc(input.runMutations ?? 0)),
    writeToolCalls: input.writeToolCalls ?? countArtifactWriteToolCalls(db, taskId),
    evidenceCount: countSuccessfulRuntimeEvidence(db, taskId),
    finalContentChars: Math.max(0, Math.trunc(input.finalContentChars ?? 0)),
  });
  if (!allowed) return false;
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
    const c = JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
    c.finalize_checks = mergeFinalizeChecks(c.finalize_checks, ['[INFO] 只读核验任务：以报告 + 工具证据计产出']);
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(c), taskId);
  } catch { /* 自检留痕失败不阻断收口 */ }
  return true;
}
