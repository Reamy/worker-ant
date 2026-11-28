/**
 * zx_20261127_4 B1-a/B1-c「属」：**"这份文件是谁的"** 的两件小事，从执行体里抽出。
 *
 * 抽出理由（R-75a 执行体行数闸）：`agent-executor.ts` 原本已贴着 4000 行上限，本轮再加两段
 * 必然会顶破。两者都不依赖执行体的闭包状态（只要 `db`/`taskId`/`projectId`/暂停咽喉），
 * 故搬到本模块——判据可直跑，执行体只留一行装配。
 */
import type Database from 'better-sqlite3';
import fs from 'node:fs';

/**
 * 这个文件是不是**早于本任务开工**就已在盘上（即不是本任务造的）。
 *
 * 只认两件事实：文件 mtime、任务 `created_at`。**不看内容、不看 git**——内容相似度会误伤
 * "本任务改了一份旧文档"（那确实是本任务动过它），而 mtime 与开工时刻的先后是硬事实。
 *
 * 用途仅限于**如实标注**（成果描述前缀「（既有文件）」），不改变登记、不改变归属、不改变验收。
 * 纯函数、可直跑：`fileMtimeMs` 取不到（文件已不在）⇒ `false`（不标）。
 * 容差 2s：`datetime('now')` 是秒级 UTC，mtime 是毫秒级，留一点时钟抖动余量。
 */
export function preexistingFileMarker(fileMtimeMs: number | null, taskCreatedAt: string | null): boolean {
  if (fileMtimeMs == null || !Number.isFinite(fileMtimeMs)) return false;
  const raw = String(taskCreatedAt ?? '').trim();
  if (!raw) return false;
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const startMs = Date.parse(iso);
  if (!Number.isFinite(startMs)) return false;
  return fileMtimeMs < startMs - 2_000;
}

/**
 * 便捷封装：一次问完「这个文件早于本任务开工吗」——取 mtime 与任务 `created_at` 都在这条缝里，
 * 任一侧读不到 ⇒ `false`（不标）。
 */
export function isPreexistingFileForTask(db: Database.Database, taskId: string, absPath: string): boolean {
  try {
    const mt = fs.statSync(absPath).mtimeMs;
    const createdAt = (db.prepare('SELECT created_at FROM wa_tasks WHERE id = ?').get(taskId) as { created_at?: string } | undefined)?.created_at ?? null;
    return preexistingFileMarker(mt, createdAt);
  } catch { return false; }
}

export interface ForeignOverwriteApproverDeps {
  db: Database.Database;
  taskId: string;
  projectId: string;
  /** 唯一的"置停等人工"咽喉（生产 = `agent-executor` 的 `pauseForDecision`）。 */
  pauseForDecision: (
    decisionType: string,
    question: string,
    options: string[] | null,
    context: Record<string, unknown>,
  ) => string;
}

export interface ForeignOverwriteDetail {
  displayPath: string;
  oldHeading: string;
  oldSize: number;
  newSize: number;
}

/**
 * **整篇覆盖一份不在本任务产出账内的既有文档**之前的确认闸。
 *
 * 与路径审批同一咽喉（`pauseForDecision`）、同一持久化表（`wa_approvals`，`kind='overwrite'`，
 * 指纹 = 目标文件绝对路径），但语义不同：前者问"能不能往这个目录写"，后者问"能不能把别人的文档换掉"。
 *
 * 不可交互任务（`no_interaction`）由 `pauseForDecision` 回 `cannot_pause`——此时**不放行**：
 * 请求方无从应答，而"换掉别人的文档"是不可逆动作，取保守做法（如实回给模型，让它换路）。
 */
export function makeForeignOverwriteApprover(
  deps: ForeignOverwriteApproverDeps,
): (absPath: string, detail: ForeignOverwriteDetail) => Promise<{ allowed: boolean; response?: string }> {
  const { db, taskId, projectId, pauseForDecision } = deps;
  return async (absPath, detail) => {
    try {
      const hit = db.prepare("SELECT 1 FROM wa_approvals WHERE project_id = ? AND kind = 'overwrite' AND command_fingerprint = ?").get(projectId, absPath);
      if (hit) return { allowed: true };
    } catch { /* 老库无该列取值 ⇒ 照常询问 */ }
    try {
      const taskCtx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string } | undefined)?.context_json || '{}') as Record<string, unknown>;
      taskCtx.pending_approval = { type: 'overwrite', path: absPath, fingerprint: absPath };
      db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(taskCtx), taskId);
    } catch { /* 记录待审批失败不阻断暂停 */ }
    const oldDesc = detail.oldHeading ? `原标题「${detail.oldHeading}」` : '原文档无标题';
    const question =
      `即将用新内容整篇覆盖既有文档「${detail.displayPath}」（${oldDesc}；${detail.oldSize} 字节 → ${detail.newSize} 字节）。`
      + `该文件不在本任务产出账内，覆盖后原内容只能从版本快照/版本库找回。`
      + `点「允许」= 照此覆盖；点「拒绝」= 不改该文件；想改名另存请点「回复并恢复」并填写新文件名。`;
    const response = pauseForDecision('overwrite_approval', question, null, { filePath: absPath });
    return { allowed: false, response };
  };
}
