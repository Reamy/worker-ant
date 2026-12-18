/**
 * zx_20261107_1 B6「信」：**用户指定模型**的落点与优先级——恢复路 > 任务级 > 项目级 > 全局默认。
 *
 * 病根：选型链此前只有"恢复路沿用"（`preferredModel` 参数）一条被动入口，用户想把某个模型
 *   定为默认或按项目固定，**没有任何持久化入口**；界面上也就无从说起"为什么这次是它"。
 *
 * zx_20261217_2 S5「任务级模型指定（第三级覆盖）」：在「恢复路 > 项目 > 全局」之上补「任务」一级——
 *   单个任务可指定模型（`wa_tasks.context_json.model_override`，与项目级**同名**、语义一致），
 *   详情页看得到来源、清得掉；恢复路仍压过任务级（续跑沿用上次模型）。
 *
 * 四条纪律：
 *   ① 各落点读法都**不抛**（rr 内存库可能没有这些表）——取不到即 `null`，回落自动选型；
 *   ② 任务级/项目级都只写 `context_json.model_override` **一个键**（`json_set`），不整份覆写；
 *   ③ 优先级本身是**纯函数**（`resolvePinnedModel`），谁传什么一目了然；
 *   ④ 第 4 参 `taskId?` **可选**：既有调用点（3 参）语义逐字不变（无任务级）。
 */
import type Database from 'better-sqlite3';

/** 全局默认模型（`wa_settings` 键）。 */
export const DEFAULT_MODEL_SETTING_KEY = 'model.default_model';
/** 项目级覆盖（`wa_projects.context_json` 键）。 */
export const PROJECT_MODEL_OVERRIDE_KEY = 'model_override';
/** 任务级覆盖（`wa_tasks.context_json` 键）——与项目级同名，语义一致。 */
export const TASK_MODEL_OVERRIDE_KEY = 'model_override';

export type PinnedModelSource = 'resume' | 'task' | 'project' | 'default';

export interface PinnedModel {
  source: PinnedModelSource;
  /** 被指定的模型名（原样，不 trim 成空串以外的形态）。 */
  requested: string;
}

export function readDefaultModel(db: Database.Database): string | null {
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(DEFAULT_MODEL_SETTING_KEY) as
      | { value?: unknown }
      | undefined;
    const v = typeof row?.value === 'string' ? row.value.trim() : '';
    return v || null;
  } catch {
    return null;
  }
}

export function readProjectModelOverride(db: Database.Database, projectId: string | null | undefined): string | null {
  if (!projectId) return null;
  try {
    const row = db.prepare('SELECT context_json FROM wa_projects WHERE id = ?').get(projectId) as
      | { context_json?: unknown }
      | undefined;
    const raw = row?.context_json;
    const s = Buffer.isBuffer(raw) ? raw.toString('utf-8') : typeof raw === 'string' ? raw : '';
    if (!s) return null;
    const parsed: unknown = JSON.parse(s);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const v = (parsed as Record<string, unknown>)[PROJECT_MODEL_OVERRIDE_KEY];
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

/**
 * 写项目级覆盖：`model` 为空 ⇒ **删键**（回到"未覆盖"）。返回是否真的改到了行。
 * 只 `json_set`/`json_remove` 一个键，兄弟键（budget/rhythm/…）原样保留。
 */
export function writeProjectModelOverride(
  db: Database.Database,
  projectId: string,
  model: string | null,
): boolean {
  try {
    const r = model && model.trim()
      ? db
          .prepare(
            "UPDATE wa_projects SET context_json = json_set(COALESCE(context_json, '{}'), '$.model_override', ?), updated_at = datetime('now') WHERE id = ?",
          )
          .run(model.trim(), projectId)
      : db
          .prepare(
            "UPDATE wa_projects SET context_json = json_remove(COALESCE(context_json, '{}'), '$.model_override'), updated_at = datetime('now') WHERE id = ?",
          )
          .run(projectId);
    return ((r as { changes?: number } | undefined)?.changes ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * 读任务级覆盖（`wa_tasks.context_json.model_override`）；无表/坏 JSON/空白 ⇒ `null`（不抛）。
 * 口径与 `readProjectModelOverride` 同一把尺，只是落在 `wa_tasks` 行上。
 */
export function readTaskModelOverride(db: Database.Database, taskId: string | null | undefined): string | null {
  if (!taskId) return null;
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as
      | { context_json?: unknown }
      | undefined;
    const raw = row?.context_json;
    const s = Buffer.isBuffer(raw) ? raw.toString('utf-8') : typeof raw === 'string' ? raw : '';
    if (!s) return null;
    const parsed: unknown = JSON.parse(s);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const v = (parsed as Record<string, unknown>)[TASK_MODEL_OVERRIDE_KEY];
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

/**
 * 写任务级覆盖：`model` 为空 ⇒ **删键**（回到"未覆盖"）。返回是否真的改到了行。
 * 只 `json_set`/`json_remove` 一个键（`$.model_override`），兄弟键（目标/附件/选型记录…）原样保留。
 * ⚠ 刻意**不动 `updated_at`**：`wa_tasks.updated_at` 参与终态耗时展示（首屏「耗时」），
 *   本操作只改用户偏好、不是任务进展；改它会凭空把已完成任务的耗时长一截。
 */
export function writeTaskModelOverride(
  db: Database.Database,
  taskId: string,
  model: string | null,
): boolean {
  try {
    const r = model && model.trim()
      ? db
          .prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json, '{}'), '$.model_override', ?) WHERE id = ?")
          .run(model.trim(), taskId)
      : db
          .prepare("UPDATE wa_tasks SET context_json = json_remove(COALESCE(context_json, '{}'), '$.model_override') WHERE id = ?")
          .run(taskId);
    return ((r as { changes?: number } | undefined)?.changes ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * 各落点的**唯一裁定处**：恢复路（调用方传入）> 任务级（第 4 参 taskId）> 项目级 > 全局默认；
 *   都为空 ⇒ `null`（自动选型）。
 * 只决定"用户想要谁"，**不判它在不在本次池子**——那是选型段的事（池外不硬塞，如实回落）。
 * `taskId` **可选**：既有 3 参调用点（项目覆盖读取口 / 恢复路）行为逐字不变。
 */
export function resolvePinnedModel(
  db: Database.Database,
  projectId: string | null | undefined,
  resumeModel?: string | null,
  taskId?: string | null,
): PinnedModel | null {
  const resume = String(resumeModel ?? '').trim();
  if (resume) return { source: 'resume', requested: resume };
  const task = readTaskModelOverride(db, taskId);
  if (task) return { source: 'task', requested: task };
  const project = readProjectModelOverride(db, projectId);
  if (project) return { source: 'project', requested: project };
  const global = readDefaultModel(db);
  if (global) return { source: 'default', requested: global };
  return null;
}
