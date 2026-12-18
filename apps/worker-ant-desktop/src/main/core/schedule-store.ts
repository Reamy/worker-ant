/**
 * zx_20261215_2 S2（主线一·定时任务）：**定时计划的管理存储（CRUD + 输入校验）**。
 *
 * 定性（方案 §S2）：S1 只落了「表 + 到点判定纯函数」，本模块把管理面接上——renderer 管理页
 *   经 IPC 调到这里：新建 / 列表 / 启停 / 删除。**只读写 `wa_schedules`**（触发/落任务行在
 *   `schedule-trigger.ts`），不碰执行器。
 *
 * 三条纪律：
 *   ① **输入校验唯一真源**：`prompt` 非空、cron 合法（复用 S1 `parseCron`，不自己写第二套解析）、
 *      interval 为正整数秒；非法 ⇒ 抛 `ScheduleInputError`（IPC 转 `{ error }`，**不落坏行**）。
 *   ② **cron / interval 互斥**：同表两列二选一（DDL 的 CHECK 兜底）；interval 只写 `interval_seconds`、
 *      `cron` 留空；cron 只写 `cron`、`interval_seconds` 留 NULL。
 *   ③ **next_run_at 的初始口径（用户裁定 2026-12-15，优先于原题面）**：
 *      - interval 类（界面「每 N 分钟」）：**新建即到点**（`next_run_at = now`）→ 下一扫描跳（≤20s）落行，
 *        随后每次触发按等价 cron 网格推进（`advance(intervalSecondsToCron(sec), now)`）；
 *      - cron 类：取**下一格**（`nextRunAfter(cron, now)`）——每天 9:00 的计划不会被「新建即跑」。
 *      重新启用（toggle on）沿用同一口径：cron 对齐到「未来下一次」（错过不补农、避免开机雪崩），
 *      interval 启用即到点。
 *
 * 零 electron：只认一个窄 DB 面（`prepare().get/all/run`），rr 用 `node:sqlite` 内存库直跑真实现。
 * 时间列统一 **ISO 8601 UTC**（`Date.toISOString()`）——`next_run_at <= now` 的字符串比较才同尺；
 *   建表默认的 `created_at/updated_at` 走 SQLite `datetime('now')`（仅展示用，不参与比较）。
 */
import { createHash, randomUUID } from 'node:crypto';
import { parseCron, nextRunAfter, type WaSchedule } from './schedule-engine.js';

/** 本模块用到的最小 DB 面（`node:sqlite` 与 `better-sqlite3` 同形，与 async-task-store.ts 同口径）。 */
export interface ScheduleDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): { changes?: number };
  };
}

/** 输入非法（用户可读的理由）。IPC 层据此回 `{ error: { code: 'SCHEDULE_INVALID_INPUT', message } }`。 */
export class ScheduleInputError extends Error {
  readonly code = 'SCHEDULE_INVALID_INPUT';
  constructor(message: string) {
    super(message);
    this.name = 'ScheduleInputError';
  }
}

/** 新建计划的入参（IPC 边界只传纯数据；字段名与 `wa_schedules` 列对齐）。 */
export interface ScheduleCreateInput {
  /** 到点要干的活（必填、非空）。 */
  prompt: string;
  /** 可选验收标准（到点任务带上）。 */
  acceptance?: string;
  /** zx_20261215_5：任务表单定时计划携带的标题/描述/优先级/岗位（generic 计划建任务时优先采用）。 */
  title?: string;
  description?: string;
  priority?: number;
  positionId?: string;
  /** 归属项目；缺省时由 `resolveScheduleProject` 兜底（有项目才能被 task-scheduler 拾起）。 */
  projectId?: string;
  /** `'cron'` | `'interval'` | `'once'`；缺省时按「给了 intervalSeconds 且没给 cron」推 interval，
   *  给了 runAt 而无 cron/interval 时推 once。 */
  kind?: 'cron' | 'interval' | 'once' | string;
  /** cron 五段表达式（`kind='cron'` 必填）。 */
  cron?: string;
  /** 每 N 秒（`kind='interval'` 必填，正整数）。 */
  intervalSeconds?: number;
  /** zx_20261215_5：一次性执行时刻（ISO / 可被 Date 解析；`kind='once'` 必填）。 */
  runAt?: string;
  /** 缺省启用（1）；传 false ⇒ 建出来就是停用。 */
  enabled?: boolean;
  /** IANA 时区（可选；缺省空串 = 系统本地，与 S1 旧行为一致）。 */
  timezone?: string;
  /**
   * zx_20261217_2 S1：**幂等键**（可选）。给了就落 `wa_schedules.dedupe_key`（列与部分唯一索引
   * `idx_wa_schedules_dedupe` 早已存在，本字段只是补上写口）；不给 ⇒ 空串（renderer/IPC 旧行为逐字不变）。
   * Agent 工具面用 `scheduleDedupeKey()` 算好再传入；同键已有行时由调用方先查后建（唯一索引兜底）。
   */
  dedupeKey?: string;
}

/**
 * zx_20261217_2 S1：通用计划的**幂等键**——`sha1(prompt|kind|cron|intervalSeconds|timezone|projectId)`。
 *
 * 入参须是 `validateScheduleDraft` 归一后的值（prompt 已 trim、cron 已归一），否则「同一个计划」会因
 * 空格/写法差异算出两个键。与 `schedule-sync.ts` 的 `project:<id>:<expr>` / `routine:<id>:<idx>` 同列不同前缀，
 * 互不相撞（sha1 hex 40 位，无冒号）。
 */
export function scheduleDedupeKey(parts: {
  prompt: string;
  kind: string;
  cron: string;
  intervalSeconds: number | null;
  timezone: string;
  projectId: string;
}): string {
  return createHash('sha1')
    .update(
      [
        String(parts.prompt ?? ''),
        String(parts.kind ?? ''),
        String(parts.cron ?? ''),
        parts.intervalSeconds == null ? '' : String(parts.intervalSeconds),
        String(parts.timezone ?? ''),
        String(parts.projectId ?? ''),
      ].join('|'),
    )
    .digest('hex');
}

/** 校验通过的草稿（归一后的写库形态）。 */
export type ScheduleDraft =
  | { ok: true; kind: 'cron'; cron: string; intervalSeconds: null; prompt: string; acceptance: string }
  | { ok: true; kind: 'interval'; cron: ''; intervalSeconds: number; prompt: string; acceptance: string }
  | { ok: true; kind: 'once'; cron: ''; intervalSeconds: null; prompt: string; acceptance: string; runAt: string };

/** 校验失败的返回形状（与 `ParseCronResult` 同形：非法回错而非 throw —— 纯函数可直跑）。 */
export type ScheduleDraftResult = ScheduleDraft | { ok: false; error: string };

/**
 * 校验「下次触发时刻」的纯函数。
 *   · interval：**新建即到点**（next_run_at = now，下一扫描跳落行）；随后触发时 `advance` 按等价 cron 网格推进。
 *   · cron：取下一格（`nextRunAfter(cron, now)`），每天 9:00 的计划不会被新建即跑。
 */
export function computeInitialNextRunAt(
  draft: { kind: 'cron' | 'interval' | 'once'; cron: string; intervalSeconds: number | null; runAt?: string | null },
  now: Date,
  timezone?: string | null,
): string {
  if (draft.kind === 'once') {
    const t = new Date(String(draft.runAt ?? ''));
    if (!Number.isFinite(t.getTime())) throw new ScheduleInputError('一次性定时执行时刻无效');
    return t.toISOString();
  }
  if (draft.kind === 'interval') return now.toISOString();
  return nextRunAfter(draft.cron, now, timezone).toISOString();
}

/**
 * 计划输入校验（**唯一真源**）：`prompt` 非空、cron 合法（复用 S1 `parseCron`）、interval 为正整数秒。
 *
 * 非法回 `{ ok:false, error }`（不 throw）——rr 可直跑负标本；写库入口（`createSchedule`）再把它转成
 *   `ScheduleInputError`。
 */
export function validateScheduleDraft(input: ScheduleCreateInput): ScheduleDraftResult {
  const prompt = String(input?.prompt ?? '').trim();
  if (!prompt) return { ok: false, error: 'prompt 不能为空：到点要干的活得写清楚' };
  const acceptance = String(input?.acceptance ?? '').trim();
  const kindRaw = String(input?.kind ?? '').trim();
  const cronRaw = String(input?.cron ?? '').trim();
  const hasInterval =
    input?.intervalSeconds !== undefined && input?.intervalSeconds !== null && String(input.intervalSeconds) !== '';
  // kind 判定：显式 kind 优先；否则「给了 intervalSeconds 且没给 cron」按 interval（界面只传一种）。
  const hasRunAt = typeof input?.runAt === 'string' && input.runAt.trim().length > 0;
  const kind: 'cron' | 'interval' | 'once' =
    kindRaw === 'once' || (kindRaw === '' && !cronRaw && !hasInterval && hasRunAt)
      ? 'once'
      : kindRaw === 'interval' || (kindRaw === '' && hasInterval && !cronRaw)
        ? 'interval'
        : 'cron';

  if (kind === 'once') {
    const rawRunAt = String(input?.runAt ?? '').trim();
    const dt = new Date(rawRunAt);
    if (!rawRunAt || !Number.isFinite(dt.getTime())) {
      return { ok: false, error: '一次性定时执行时刻无效（需可解析的时间）' };
    }
    return { ok: true, kind, cron: '', intervalSeconds: null, prompt, acceptance, runAt: dt.toISOString() };
  }

  if (kind === 'interval') {
    const n = Number(input?.intervalSeconds);
    if (!Number.isInteger(n) || n <= 0) {
      return { ok: false, error: `intervalSeconds 需为正整数（秒），实得 ${JSON.stringify(input?.intervalSeconds)}` };
    }
    return { ok: true, kind, cron: '', intervalSeconds: n, prompt, acceptance };
  }

  if (!cronRaw) return { ok: false, error: 'cron 表达式不能为空（或改用 interval 形态）' };
  const parsed = parseCron(cronRaw);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  return { ok: true, kind, cron: parsed.field.source, intervalSeconds: null, prompt, acceptance };
}

/** 列表/回执用的行视图（含「最近一次促发的 cron 任务」链接所需的三个字段）。 */
export interface ScheduleView extends Omit<WaSchedule, 'enabled'> {
  enabled: 0 | 1;
  /** zx_20261216_2 B2（M-30）：列表/编辑面直接展示的只读派生名（不落库；项目/岗位删改后读时取现名）。 */
  project_name?: string;
  position_name?: string;
  /** 最近一次由本计划促发的任务行（`source='cron'` 且 `context_json.schedule_id` 命中）；无则 null。 */
  last_task: { id: string; status: string; created_at: string } | null;
}

/** 原始行（`SELECT *` 出来的形状，列可空）。 */
interface ScheduleRowRaw {
  id?: string;
  project_id?: string | null;
  cron?: string | null;
  interval_seconds?: number | null;
  kind?: string | null;
  prompt?: string | null;
  acceptance?: string | null;
  enabled?: number | null;
  last_run_at?: string | null;
  next_run_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  owner_kind?: string | null;
  owner_id?: string | null;
  routine_id?: string | null;
  action_kind?: string | null;
  name?: string | null;
  title?: string | null;
  description?: string | null;
  command?: string | null;
  position_id?: string | null;
  priority?: number | null;
  timezone?: string | null;
  created_by?: string | null;
  dedupe_key?: string | null;
  last_task_id?: string | null;
  last_task_status?: string | null;
  last_task_created_at?: string | null;
}

/**
 * 「最近一次促发的 cron 任务」查询——**`source='cron'` 的直写落点**。
 *
 * 只认 `source='cron'`（不是 'terminal'、也不是 'user'）且 `context_json.schedule_id` 命中本计划的行，
 * 取最新一条供管理页挂「最近一次任务」链接。
 */
const LAST_TASK_SQL = `SELECT id, status, created_at
  FROM wa_tasks
 WHERE (source='cron' AND json_extract(context_json, '$.schedule_id') = ?)
    OR (? <> '' AND source='routine' AND json_extract(context_json, '$.routine_id') = ?)
 ORDER BY created_at DESC, rowid DESC
 LIMIT 1`;

/** 行 → 视图（把「最近一次促发的任务」拼进 `last_task`；三类计划同一形状）。 */
function toView(db: ScheduleDb, raw: ScheduleRowRaw): ScheduleView {
  const kind: 'cron' | 'interval' | 'once' = raw.kind === 'interval' ? 'interval' : raw.kind === 'once' ? 'once' : 'cron';
  const rid = String(raw.routine_id ?? '');
  const last = db.prepare(LAST_TASK_SQL).get(raw.id, rid, rid) as
    | { id?: string; status?: string; created_at?: string }
    | undefined;
  const ownerKind = raw.owner_kind === 'project' || raw.owner_kind === 'routine' ? raw.owner_kind : 'generic';
  const prompt = String(raw.prompt ?? '') || String(raw.title ?? '') || String(raw.name ?? '') || String(raw.command ?? '');
  let projectName = '';
  let positionName = '';
  try {
    const pj = db.prepare('SELECT name FROM wa_projects WHERE id = ?').get(raw.project_id) as { name?: string } | undefined;
    projectName = String(pj?.name ?? '');
  } catch { /* 旧夹具可能无 wa_projects：展示名留空，不阻断列表 */ }
  try {
    const ps = db.prepare('SELECT name FROM wa_positions WHERE id = ?').get(raw.position_id) as { name?: string } | undefined;
    positionName = String(ps?.name ?? '');
  } catch { /* 旧夹具可能无 wa_positions：展示名留空，不阻断列表 */ }
  return {
    id: String(raw.id ?? ''),
    project_id: String(raw.project_id ?? ''),
    cron: String(raw.cron ?? ''),
    interval_seconds: raw.interval_seconds == null ? null : Number(raw.interval_seconds),
    kind,
    prompt,
    acceptance: String(raw.acceptance ?? ''),
    enabled: Number(raw.enabled ?? 0) ? 1 : 0,
    last_run_at: raw.last_run_at ?? null,
    next_run_at: raw.next_run_at ?? null,
    created_at: String(raw.created_at ?? ''),
    updated_at: String(raw.updated_at ?? ''),
    owner_kind: ownerKind,
    owner_id: String(raw.owner_id ?? ''),
    routine_id: rid,
    action_kind: String(raw.action_kind ?? 'prompt'),
    name: String(raw.name ?? ''),
    title: String(raw.title ?? ''),
    description: String(raw.description ?? ''),
    command: String(raw.command ?? ''),
    position_id: String(raw.position_id ?? ''),
    priority: Number(raw.priority ?? 0),
    timezone: String(raw.timezone ?? ''),
    created_by: String(raw.created_by ?? ''),
    dedupe_key: String(raw.dedupe_key ?? ''),
    project_name: projectName,
    position_name: positionName,
    last_task: last?.id
      ? { id: String(last.id), status: String(last.status ?? ''), created_at: String(last.created_at ?? '') }
      : null,
  };
}

/**
 * 选一个承接到点任务的**项目**（`wa_tasks.project_id` 非空才会被 `task-scheduler` 扫到）。
 *
 * 次序：显式 projectId（须真在 `wa_projects` 里）→ 第一个 active 项目 → 任意最早的既有项目 →
 *   兜底 `ensureProject()`（生产＝`ensureRelayProject`，会建中继项目）。都取不到返回空串（建计划时拒）。
 */
export function resolveScheduleProject(
  db: ScheduleDb,
  explicit?: string,
  ensureProject?: () => string,
): string {
  const ex = String(explicit ?? '').trim();
  if (ex) {
    const hit = db.prepare('SELECT id FROM wa_projects WHERE id = ?').get(ex) as { id?: string } | undefined;
    if (hit?.id) return String(hit.id);
  }
  const first = db
    .prepare(
      "SELECT id FROM wa_projects ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, created_at ASC LIMIT 1",
    )
    .get() as { id?: string } | undefined;
  if (first?.id) return String(first.id);
  try {
    return String(ensureProject?.() ?? '').trim();
  } catch {
    return '';
  }
}

/** 列表（按创建时间倒序）。管理页用。 */
export function listSchedules(db: ScheduleDb): ScheduleView[] {
  const rows = db
    .prepare(
      `SELECT id, project_id, cron, interval_seconds, kind, prompt, acceptance, enabled,
              last_run_at, next_run_at, created_at, updated_at,
              owner_kind, owner_id, routine_id, action_kind, name, title, description, command,
              position_id, priority, timezone, created_by, dedupe_key
         FROM wa_schedules
        ORDER BY created_at DESC, rowid DESC`,
    )
    .all() as ScheduleRowRaw[];
  return rows.map((r) => toView(db, r));
}

/** 取单条视图；不存在返回 null。 */
export function getSchedule(db: ScheduleDb, id: string): ScheduleView | null {
  const row = db
    .prepare(
      `SELECT id, project_id, cron, interval_seconds, kind, prompt, acceptance, enabled,
              last_run_at, next_run_at, created_at, updated_at,
              owner_kind, owner_id, routine_id, action_kind, name, title, description, command,
              position_id, priority, timezone, created_by, dedupe_key
         FROM wa_schedules WHERE id = ?`,
    )
    .get(id) as ScheduleRowRaw | undefined;
  return row?.id ? toView(db, row) : null;
}

/** 新建计划：校验 → 定项目 → 按裁定算初始 `next_run_at` → 落一行。非法抛 `ScheduleInputError`。 */
export function createSchedule(
  db: ScheduleDb,
  input: ScheduleCreateInput,
  opts: { now?: Date; ensureProject?: () => string } = {},
): ScheduleView {
  const verdict = validateScheduleDraft(input);
  if (!verdict.ok) throw new ScheduleInputError(verdict.error);
  const now = opts.now ?? new Date();
  const projectId = resolveScheduleProject(db, input.projectId, opts.ensureProject);
  if (!projectId) {
    throw new ScheduleInputError('没有可用项目：请先创建项目，到点计划才有处落任务');
  }
  const id = randomUUID();
  const timezone = String(input.timezone ?? '').trim();
  if (verdict.kind === 'once') {
    const when = new Date(verdict.runAt);
    if (when.getTime() <= now.getTime()) {
      throw new ScheduleInputError('一次性定时执行时间需晚于当前时间');
    }
  }
  const nextRunAt = computeInitialNextRunAt(verdict, now, timezone || undefined);
  const enabled = input.enabled === false ? 0 : 1;
  const title = String(input.title ?? '').trim();
  const description = String(input.description ?? '').trim();
  const priority = Math.trunc(Number(input.priority) || 0);
  const positionId = String(input.positionId ?? '').trim();
  // zx_20261217_2 S1：幂等键只在调用方显式给出时落列（Agent 工具面）；renderer/IPC 不传 ⇒ 空串，旧行为不变。
  const dedupeKey = String(input.dedupeKey ?? '').trim();
  db.prepare(
    `INSERT INTO wa_schedules
       (id, project_id, cron, interval_seconds, kind, prompt, acceptance, enabled, next_run_at,
        owner_kind, owner_id, routine_id, action_kind, title, description, priority, position_id,
        timezone, created_at, updated_at, dedupe_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'generic', '', '', 'prompt', ?, ?, ?, ?, ?, datetime('now'), datetime('now'), ?)`,
  ).run(
    id,
    projectId,
    verdict.cron,
    verdict.intervalSeconds,
    verdict.kind,
    verdict.prompt,
    verdict.acceptance,
    enabled,
    nextRunAt,
    title,
    description,
    priority,
    positionId,
    timezone,
    dedupeKey,
  );
  const view = getSchedule(db, id);
  if (!view) throw new Error('新建计划后读不回（落库未生效）');
  return view;
}

/**
 * 启停计划。`enabled` 不传 ⇒ 取反。
 *
 * 重新启用时按裁定对齐排期：cron 取「未来下一次」（`nextRunAfter(cron, now)`，错过不补农）；
 *   interval 取 `now`（与新建一致：启用即到点，下一扫描落行）。停用只翻 `enabled`，不动 `next_run_at`。
 */
export function toggleSchedule(
  db: ScheduleDb,
  id: string,
  enabled?: boolean,
  opts: { now?: Date } = {},
): ScheduleView | null {
  const row = db
    .prepare('SELECT id, kind, cron, interval_seconds, enabled, next_run_at, owner_kind, timezone FROM wa_schedules WHERE id = ?')
    .get(id) as
    | {
        id?: string;
        kind?: string | null;
        cron?: string | null;
        interval_seconds?: number | null;
        enabled?: number | null;
        next_run_at?: string | null;
        owner_kind?: string | null;
        timezone?: string | null;
      }
    | undefined;
  if (!row?.id) return null;
  if ((row.owner_kind ?? 'generic') !== 'generic') {
    throw new ScheduleInputError('项目 cron / 岗位例行请在项目或岗位页面管理（统一调度表中只读）');
  }
  const nextEnabled = typeof enabled === 'boolean' ? (enabled ? 1 : 0) : Number(row.enabled ?? 0) ? 0 : 1;
  let nextRunAt = row.next_run_at ?? null;
  if (nextEnabled === 1) {
    const now = opts.now ?? new Date();
    const kind: 'cron' | 'interval' | 'once' =
      row.kind === 'interval' ? 'interval' : row.kind === 'once' ? 'once' : 'cron';
    if (kind === 'once') {
      const raw = row.next_run_at ? new Date(String(row.next_run_at)) : null;
      if (!raw || !Number.isFinite(raw.getTime())) {
        throw new ScheduleInputError('一次性定时计划已执行，请重新创建');
      }
      if (raw.getTime() <= now.getTime()) {
        throw new ScheduleInputError('一次性定时时间已过，请重新创建');
      }
      nextRunAt = raw.toISOString();
    } else try {
      nextRunAt = computeInitialNextRunAt(
        { kind, cron: String(row.cron ?? ''), intervalSeconds: row.interval_seconds ?? null },
        now,
        String(row.timezone ?? '') || undefined,
      );
    } catch {
      // cron 非法（坏数据）：不猜排期，保留原 next_run_at（扫描器遇坏表达式会跳过并留痕）
    }
  }
  db.prepare("UPDATE wa_schedules SET enabled = ?, next_run_at = ?, updated_at = datetime('now') WHERE id = ?").run(
    nextEnabled,
    nextRunAt,
    id,
  );
  return getSchedule(db, id);
}

/** zx_20261215_5：更新通用计划的入参（任务表单/编辑任务/定时任务页「编辑」用；非 generic 行拒改）。 */
export type ScheduleUpdatePatch = Partial<ScheduleCreateInput> & { enabled?: boolean };

/**
 * 更新一条通用定时计划：字段合并 → 与新建同一把尺校验（cron/interval/once）→ 重算 next_run_at。
 * 非 generic（项目 cron / 岗位例行）抛 `ScheduleInputError`（在各自页面管理）；不存在回 null。
 */
export function updateSchedule(
  db: ScheduleDb,
  id: string,
  patch: ScheduleUpdatePatch,
  opts: { now?: Date } = {},
): ScheduleView | null {
  const row = db.prepare('SELECT * FROM wa_schedules WHERE id = ?').get(id) as ScheduleRowRaw | undefined;
  if (!row?.id) return null;
  if ((row.owner_kind ?? 'generic') !== 'generic') {
    throw new ScheduleInputError('项目 cron / 岗位例行请在项目或岗位页面管理（统一调度表中只读）');
  }
  const now = opts.now ?? new Date();
  const rowKindRaw = String(row.kind ?? 'cron');
  const kindIn: 'cron' | 'interval' | 'once' =
    patch.kind === 'once' || patch.kind === 'interval' || patch.kind === 'cron'
      ? patch.kind
      : rowKindRaw === 'once'
        ? 'once'
        : rowKindRaw === 'interval'
          ? 'interval'
          : 'cron';
  const merged: ScheduleCreateInput = {
    prompt: patch.prompt !== undefined ? String(patch.prompt) : String(row.prompt ?? row.title ?? ''),
    acceptance: patch.acceptance !== undefined ? String(patch.acceptance) : String(row.acceptance ?? ''),
    kind: kindIn,
    cron: patch.cron !== undefined ? String(patch.cron) : String(row.cron ?? ''),
    intervalSeconds:
      patch.intervalSeconds !== undefined
        ? patch.intervalSeconds
        : row.interval_seconds == null
          ? undefined
          : Number(row.interval_seconds),
    runAt:
      patch.runAt !== undefined
        ? String(patch.runAt)
        : kindIn === 'once'
          ? String(row.next_run_at ?? '')
          : undefined,
    timezone: patch.timezone !== undefined ? String(patch.timezone) : String(row.timezone ?? ''),
  };
  const verdict = validateScheduleDraft(merged);
  if (!verdict.ok) throw new ScheduleInputError(verdict.error);
  if (verdict.kind === 'once') {
    const when = new Date(verdict.runAt);
    if (when.getTime() <= now.getTime()) {
      throw new ScheduleInputError('一次性定时执行时间需晚于当前时间');
    }
  }
  const timezone = String(merged.timezone ?? '').trim();
  const nextRunAt = computeInitialNextRunAt(verdict, now, timezone || undefined);
  // 一次性计划重新指定执行时刻（含已执行后重排）默认启用；其它情况保留原启停态（显式 enabled 优先）。
  const enabled =
    patch.enabled !== undefined
      ? patch.enabled ? 1 : 0
      : verdict.kind === 'once' && patch.runAt !== undefined
        ? 1
        : Number(row.enabled ?? 1) ? 1 : 0;
  const title = patch.title !== undefined ? String(patch.title).trim() : String(row.title ?? '');
  const description = patch.description !== undefined ? String(patch.description).trim() : String(row.description ?? '');
  const priority = patch.priority !== undefined ? Math.trunc(Number(patch.priority) || 0) : Number(row.priority ?? 0);
  const positionId = patch.positionId !== undefined ? String(patch.positionId).trim() : String(row.position_id ?? '');
  // zx_20261216_2 B2（M-30）：支持调整所属项目；显式给 projectId 时须真在 wa_projects（不静默回落到别的项目）。
  let projectId = String(row.project_id ?? '').trim();
  if (patch.projectId !== undefined) {
    const want = String(patch.projectId ?? '').trim();
    if (!want) throw new ScheduleInputError('所属项目不能为空');
    const hit = db.prepare('SELECT id FROM wa_projects WHERE id = ?').get(want) as { id?: string } | undefined;
    if (!hit?.id) throw new ScheduleInputError(`所属项目不存在：${want}`);
    projectId = want;
  }
  // zx_20261217_2 S1：行上已有幂等键（Agent 工具面建的）⇒ 编辑后按新内容**重算**，不留陈旧键
  //   （否则改过 prompt 的旧行会被当成「同键既有计划」误命中）。renderer 建的行键为空 ⇒ 保持为空。
  let dedupeKey = String(row.dedupe_key ?? '');
  if (dedupeKey) {
    dedupeKey = scheduleDedupeKey({
      prompt: verdict.prompt,
      kind: verdict.kind,
      cron: verdict.cron,
      intervalSeconds: verdict.intervalSeconds,
      timezone,
      projectId,
    });
    const clash = db
      .prepare('SELECT id FROM wa_schedules WHERE dedupe_key = ? AND id <> ?')
      .get(dedupeKey, id) as { id?: string } | undefined;
    if (clash?.id) throw new ScheduleInputError(`已有相同计划（${clash.id}），请直接启用它而不是改出第二条`);
  }
  db.prepare(
    `UPDATE wa_schedules
        SET project_id = ?, kind = ?, cron = ?, interval_seconds = ?, prompt = ?, acceptance = ?, title = ?, description = ?,
            priority = ?, position_id = ?, timezone = ?, enabled = ?, next_run_at = ?, updated_at = datetime('now'), dedupe_key = ?
      WHERE id = ?`,
  ).run(
    projectId,
    verdict.kind,
    verdict.cron,
    verdict.intervalSeconds,
    verdict.prompt,
    verdict.acceptance,
    title,
    description,
    priority,
    positionId,
    timezone,
    enabled,
    nextRunAt,
    dedupeKey,
    id,
  );
  return getSchedule(db, id);
}

/** 删除计划（只删计划行；已促发的任务行保留作历史）。返回是否真删到。 */
export function deleteSchedule(db: ScheduleDb, id: string): boolean {
  const row = db.prepare('SELECT owner_kind FROM wa_schedules WHERE id = ?').get(id) as { owner_kind?: string | null } | undefined;
  if (!row) return false;
  if ((row.owner_kind ?? 'generic') !== 'generic') {
    throw new ScheduleInputError('项目 cron / 岗位例行请在项目或岗位页面管理（统一调度表中只读）');
  }
  const r = db.prepare('DELETE FROM wa_schedules WHERE id = ?').run(id);
  return Number(r?.changes ?? 0) > 0;
}
