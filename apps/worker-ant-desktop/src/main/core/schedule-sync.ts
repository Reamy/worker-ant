/**
 * zx_20261215_4 S2（M-06 统一调度）：**旧表/旧配置 → 统一 `wa_schedules` 的幂等同步与迁移**。
 *
 * 三条纪律：
 *   ① `wa_schedules` 是**唯一计划真源**：项目级 cron（`wa_projects.cron_schedule`）与岗位例行
 *      （`wa_position_routines`）在启动/保存时同步进本表；旧表只留作迁移源/只读历史。
 *   ② 幂等：迁移/同步可反复跑——按 `dedupe_key` upsert、`INSERT OR IGNORE` 迁运行账，行数不增。
 *   ③ 零 electron：只认窄 DB 面（prepare().get/all/run），rr 可直跑真实现。
 */
import { randomUUID } from 'node:crypto';
import {
  WA_SCHEDULE_RUNS_DDL,
  nextRunAfter,
  parseCron,
} from './schedule-engine.js';

export interface SyncDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): { changes?: number };
  };
}

/** 旧库缺的 `wa_schedules` 增量列（与 `WA_SCHEDULES_DDL` 的新库定义保持逐项一致）。 */
const SCHEDULE_ADDED_COLUMNS: Array<[name: string, def: string]> = [
  ['owner_kind', "TEXT NOT NULL DEFAULT 'generic'"],
  ['owner_id', "TEXT NOT NULL DEFAULT ''"],
  ['routine_id', "TEXT NOT NULL DEFAULT ''"],
  ['action_kind', "TEXT NOT NULL DEFAULT 'prompt'"],
  ['name', "TEXT NOT NULL DEFAULT ''"],
  ['title', "TEXT NOT NULL DEFAULT ''"],
  ['description', "TEXT NOT NULL DEFAULT ''"],
  ['command', "TEXT NOT NULL DEFAULT ''"],
  ['position_id', "TEXT NOT NULL DEFAULT ''"],
  ['priority', 'INTEGER NOT NULL DEFAULT 0'],
  ['timezone', "TEXT NOT NULL DEFAULT ''"],
  ['created_by', "TEXT NOT NULL DEFAULT ''"],
  ['dedupe_key', "TEXT NOT NULL DEFAULT ''"],
];

function execStatements(db: SyncDb, sql: string): void {
  for (const part of sql.split(';').map((s) => s.trim()).filter(Boolean)) {
    try {
      db.prepare(part).run();
    } catch {
      /* 已存在/老库差异：单句失败不阻断其它句（后续索引/迁移各自有存在性守卫） */
    }
  }
}

/** 建 `wa_schedule_runs`、补齐 `wa_schedules` 增量列与新索引（幂等）。 */
export function ensureScheduleSchema(db: SyncDb): void {
  execStatements(db, WA_SCHEDULE_RUNS_DDL);
  let cols: Array<{ name?: string }> = [];
  try {
    cols = db.prepare('PRAGMA table_info(wa_schedules)').all() as Array<{ name?: string }>;
  } catch {
    cols = [];
  }
  const have = new Set(cols.map((c) => String(c.name ?? '')));
  for (const [name, def] of SCHEDULE_ADDED_COLUMNS) {
    if (have.has(name)) continue;
    try {
      db.prepare(`ALTER TABLE wa_schedules ADD COLUMN ${name} ${def}`).run();
    } catch {
      /* 并发/只读等：留给后续查询如实报错 */
    }
  }
  for (const sql of [
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_schedules_dedupe ON wa_schedules(dedupe_key) WHERE dedupe_key <> ''",
    'CREATE INDEX IF NOT EXISTS idx_wa_schedules_owner ON wa_schedules(owner_kind, owner_id)',
    'CREATE INDEX IF NOT EXISTS idx_wa_schedules_routine ON wa_schedules(routine_id)',
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_schedule_runs_period_unique ON wa_schedule_runs(schedule_id, period_key)',
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_schedule_runs_routine_period_unique ON wa_schedule_runs(routine_id, period_key) WHERE routine_id <> ''",
  ]) {
    try {
      db.prepare(sql).run();
    } catch {
      /* 旧库有冲突数据时保留非唯一索引语义：不阻断启动 */
    }
  }
}

function splitExpressions(raw: unknown): string[] {
  return String(raw ?? '')
    .split(/[\n;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

interface ProjectCronRow {
  id?: string;
  name?: string | null;
  status?: string | null;
  cron_schedule?: string | null;
  cron_timezone?: string | null;
  working_dir?: string | null;
  context_json?: string | null;
}

interface ScheduleLite {
  id?: string;
  dedupe_key?: string | null;
  cron?: string | null;
  interval_seconds?: number | null;
  enabled?: number | null;
  timezone?: string | null;
  next_run_at?: string | null;
}

export interface ProjectSyncResult {
  upserted: number;
  removed: number;
}

/**
 * 按项目当前 `cron_schedule` / `cron_timezone` / `context_json`（`cron_run_command` / `cron_create_task`）
 * 与 `status` 同步统一计划行。表达式/时区未变的行保留 `last_run_at`/`next_run_at`；删掉已过期表达式的行。
 */
export function syncProjectCronSchedules(
  db: SyncDb,
  projectId: string,
  opts: { now?: Date } = {},
): ProjectSyncResult {
  const pid = String(projectId ?? '').trim();
  if (!pid) return { upserted: 0, removed: 0 };
  const now = opts.now ?? new Date();
  let proj: ProjectCronRow | undefined;
  try {
    proj = db
      .prepare('SELECT id, name, status, cron_schedule, cron_timezone, working_dir, context_json FROM wa_projects WHERE id = ?')
      .get(pid) as ProjectCronRow | undefined;
  } catch {
    return { upserted: 0, removed: 0 };
  }
  if (!proj?.id) {
    // 项目已删：清掉它名下的项目级统一计划行（运行账历史保留）
    try {
      const r = db.prepare("DELETE FROM wa_schedules WHERE owner_kind = 'project' AND owner_id = ?").run(pid);
      return { upserted: 0, removed: Number(r.changes ?? 0) };
    } catch {
      return { upserted: 0, removed: 0 };
    }
  }

  let ctx: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(proj.context_json ?? '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ctx = parsed as Record<string, unknown>;
  } catch {
    ctx = {};
  }
  const runCmd = typeof ctx.cron_run_command === 'string' ? ctx.cron_run_command.trim() : '';
  const rawTmpl = ctx.cron_create_task as { title?: unknown; description?: unknown; priority?: unknown } | undefined;
  const tmplTitle = rawTmpl && typeof rawTmpl.title === 'string' ? rawTmpl.title.trim() : '';
  const actionKind = runCmd ? 'project_command' : tmplTitle ? 'project_task' : 'project_resume';
  const title = actionKind === 'project_task' ? tmplTitle : '';
  const description = actionKind === 'project_task' && typeof rawTmpl?.description === 'string' ? rawTmpl.description : '';
  const priority = actionKind === 'project_task' ? Math.trunc(Number(rawTmpl?.priority) || 0) : 0;
  const prompt = title || runCmd || String(proj.name ?? '') || '项目定时任务';
  const timezone = String(proj.cron_timezone ?? '').trim() || 'Asia/Shanghai';
  const enabled = proj.status === 'active' ? 1 : 0;

  const exprs: string[] = [];
  for (const e of splitExpressions(proj.cron_schedule)) {
    const parsed = parseCron(e);
    if (!parsed.ok) continue; // 非法表达式跳过（旧 node-cron 同样跳过并 warn）
    if (!exprs.includes(parsed.field.source)) exprs.push(parsed.field.source);
  }

  const existing = db
    .prepare('SELECT id, dedupe_key, cron, interval_seconds, enabled, timezone, next_run_at FROM wa_schedules WHERE owner_kind = ? AND owner_id = ?')
    .all('project', pid) as ScheduleLite[];
  const byKey = new Map<string, ScheduleLite>();
  for (const r of existing) if (r.dedupe_key) byKey.set(String(r.dedupe_key), r);

  const desiredKeys = new Set<string>();
  for (const expr of exprs) {
    const key = `project:${pid}:${expr}`;
    desiredKeys.add(key);
    const cur = byKey.get(key);
    const exprChanged = !cur || String(cur.cron ?? '') !== expr || String(cur.timezone ?? '') !== timezone;
    const wasEnabled = cur ? Number(cur.enabled ?? 0) : 0;
    let nextRunAt: string | null = cur?.next_run_at ?? null;
    if (enabled === 1) {
      if (exprChanged || wasEnabled !== 1 || !nextRunAt) {
        try {
          nextRunAt = nextRunAfter(expr, now, timezone).toISOString();
        } catch {
          nextRunAt = null;
        }
      }
    }
    if (cur?.id) {
      db.prepare(
        `UPDATE wa_schedules
            SET cron = ?, interval_seconds = NULL, kind = 'cron', timezone = ?, prompt = ?, title = ?, description = ?,
                command = ?, acceptance = '', priority = ?, position_id = '', action_kind = ?, enabled = ?,
                next_run_at = ?, updated_at = datetime('now')
          WHERE id = ?`,
      ).run(expr, timezone, prompt, title, description, runCmd, priority, actionKind, enabled, nextRunAt, cur.id);
    } else {
      db.prepare(
        `INSERT INTO wa_schedules
           (id, project_id, cron, interval_seconds, kind, prompt, acceptance, enabled, next_run_at,
            owner_kind, owner_id, routine_id, action_kind, name, title, description, command, position_id,
            priority, timezone, created_by, dedupe_key, created_at, updated_at)
         VALUES (?, ?, ?, NULL, 'cron', ?, '', ?, ?,
                'project', ?, '', ?, ?, ?, ?, ?, '', ?, ?, '', ?, datetime('now'), datetime('now'))`,
      ).run(
        randomUUID(),
        pid,
        expr,
        prompt,
        enabled,
        nextRunAt,
        pid,
        actionKind,
        title,
        title,
        description,
        runCmd,
        priority,
        timezone,
        key,
      );
    }
  }

  let removed = 0;
  for (const r of existing) {
    if (!r.id) continue;
    if (desiredKeys.has(String(r.dedupe_key ?? ''))) continue;
    db.prepare('DELETE FROM wa_schedules WHERE id = ?').run(r.id);
    removed += 1;
  }
  return { upserted: exprs.length, removed };
}

export function syncAllProjectCronSchedules(
  db: SyncDb,
  opts: { now?: Date } = {},
): { projects: number; upserted: number; removed: number } {
  const ids = new Set<string>();
  try {
    const rows = db
      .prepare("SELECT id FROM wa_projects WHERE cron_schedule IS NOT NULL AND cron_schedule != ''")
      .all() as Array<{ id?: string }>;
    for (const r of rows) if (r.id) ids.add(String(r.id));
  } catch { /* wa_projects 缺失（极简夹具） */ }
  try {
    const rows = db.prepare("SELECT DISTINCT owner_id FROM wa_schedules WHERE owner_kind = 'project'").all() as Array<{ owner_id?: string }>;
    for (const r of rows) if (r.owner_id) ids.add(String(r.owner_id));
  } catch { /* 老库无 owner_kind 列时由 ensureScheduleSchema 先补 */ }
  let upserted = 0;
  let removed = 0;
  for (const id of ids) {
    const r = syncProjectCronSchedules(db, id, opts);
    upserted += r.upserted;
    removed += r.removed;
  }
  return { projects: ids.size, upserted, removed };
}

interface LegacyRoutineRow {
  id?: string;
  position_id?: string | null;
  project_id?: string | null;
  name?: string | null;
  cron?: string | null;
  timezone?: string | null;
  title?: string | null;
  description?: string | null;
  acceptance_criteria?: string | null;
  priority?: number | null;
  enabled?: number | null;
  created_by?: string | null;
  last_run_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

interface LegacyRunRow {
  id?: string;
  routine_id?: string | null;
  task_id?: string | null;
  period_key?: string | null;
  status?: string | null;
  reason?: string | null;
  created_at?: string | null;
}

export interface MigrationResult {
  routines: number;
  routineRuns: number;
  projects: number;
  projectSchedules: number;
}

/**
 * 幂等迁移：旧 `wa_position_routines` → `wa_schedules`（按表达式拆行）、旧
 * `wa_position_routine_runs` → `wa_schedule_runs`、全部项目级 cron → syncProjectCronSchedules。
 */
export function migrateLegacySchedules(db: SyncDb, opts: { now?: Date } = {}): MigrationResult {
  const now = opts.now ?? new Date();
  ensureScheduleSchema(db);
  let routines = 0;
  let routineRuns = 0;

  // ① 岗位例行定义 → wa_schedules（owner_kind='routine'，routine_id=旧 id）
  try {
    const rows = db.prepare('SELECT * FROM wa_position_routines').all() as LegacyRoutineRow[];
    for (const r of rows) {
      const rid = String(r.id ?? '');
      if (!rid) continue;
      const exprs = splitExpressions(r.cron);
      const timezone = String(r.timezone ?? '').trim() || 'Asia/Shanghai';
      const enabled = Number(r.enabled ?? 1) ? 1 : 0;
      const existingRows = db
        .prepare("SELECT id, dedupe_key FROM wa_schedules WHERE owner_kind = 'routine' AND routine_id = ?")
        .all(rid) as Array<{ id?: string; dedupe_key?: string | null }>;
      if (existingRows.length > 0) continue; // 已迁过：不覆盖统一后的人工/触发结果
      exprs.forEach((expr, idx) => {
        const parsed = parseCron(expr);
        if (!parsed.ok) return;
        const key = `routine:${rid}:${idx}`;
        const id = idx === 0 ? rid : randomUUID();
        let nextRunAt: string | null = null;
        if (enabled === 1) {
          try {
            nextRunAt = nextRunAfter(expr, now, timezone).toISOString();
          } catch {
            nextRunAt = null;
          }
        }
        db.prepare(
          `INSERT OR IGNORE INTO wa_schedules
             (id, project_id, cron, interval_seconds, kind, prompt, acceptance, enabled, last_run_at, next_run_at,
              owner_kind, owner_id, routine_id, action_kind, name, title, description, command, position_id,
              priority, timezone, created_by, dedupe_key, created_at, updated_at)
           VALUES (?, ?, ?, NULL, 'cron', ?, ?, ?, ?, ?,
                   'routine', ?, ?, 'routine', ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          String(r.project_id ?? ''),
          expr,
          String(r.title ?? ''),
          String(r.acceptance_criteria ?? ''),
          enabled,
          r.last_run_at ?? null,
          nextRunAt,
          String(r.position_id ?? ''),
          rid,
          String(r.name ?? ''),
          String(r.title ?? ''),
          String(r.description ?? ''),
          String(r.position_id ?? ''),
          Math.trunc(Number(r.priority) || 0),
          timezone,
          String(r.created_by ?? ''),
          key,
          r.created_at ?? now.toISOString(),
          r.updated_at ?? now.toISOString(),
        );
        routines += 1;
      });
    }
  } catch {
    /* 旧表不存在（新库/极简夹具）：跳过迁移 */
  }

  // ② 旧运行账 → wa_schedule_runs（保留 id/routine_id/period_key/status/reason/created_at）
  try {
    const runRows = db.prepare('SELECT * FROM wa_position_routine_runs').all() as LegacyRunRow[];
    for (const rr of runRows) {
      const rid = String(rr.routine_id ?? '');
      if (!rid) continue;
      let schedId = '';
      try {
        const first = db
          .prepare("SELECT id FROM wa_schedules WHERE owner_kind = 'routine' AND routine_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 1")
          .get(rid) as { id?: string } | undefined;
        schedId = String(first?.id ?? rid);
      } catch {
        schedId = rid;
      }
      const res = db
        .prepare(
          `INSERT OR IGNORE INTO wa_schedule_runs
             (id, schedule_id, routine_id, task_id, period_key, status, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          String(rr.id ?? randomUUID()),
          schedId,
          rid,
          String(rr.task_id ?? ''),
          String(rr.period_key ?? ''),
          String(rr.status ?? 'created'),
          String(rr.reason ?? ''),
          String(rr.created_at ?? now.toISOString()),
        );
      if (Number(res.changes ?? 0) > 0) routineRuns += 1;
    }
  } catch {
    /* 旧运行账表不存在：跳过 */
  }

  // ③ 项目级 cron → 统一计划（所有有配置/既有统一行的项目）
  let projects = 0;
  let projectSchedules = 0;
  try {
    const r = syncAllProjectCronSchedules(db, { now });
    projects = r.projects;
    projectSchedules = r.upserted;
  } catch {
    /* 极简夹具无 wa_projects：跳过 */
  }

  return { routines, routineRuns, projects, projectSchedules };
}
