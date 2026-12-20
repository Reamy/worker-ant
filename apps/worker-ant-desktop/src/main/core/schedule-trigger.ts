/**
 * zx_20261215_2 S2（主线一·定时任务）：**到点促发扫描器（触发器）**。
 *
 * 定性（方案 §S2）：把 S1 的「计划 + 到点判定」接进真运行。扫描器**只做三件事**：
 *   ① 取 `enabled=1 AND next_run_at <= now` 的计划；
 *   ② 逐条「先占位推进 `next_run_at` → 以 `source='cron'` 落一条 `wa_tasks`（`status='pending'`）→ 写回 `last_run_at`」；
 *   ③ 失败时把 `next_run_at` 退到重试窗口（连续失败达上限则对齐下一格），**不丢计划、不无限重试**。
 *
 * 三条纪律：
 *   ① **不另造执行器**：落出来的 `pending` 行由既有 `task-scheduler` 按 `pending` 拾起（零改动）。
 *      所有列（title/description/status/priority/acceptance_criteria/context_json）与 `async-task-store.create`
 *      **同一张表、同一套形状**——差异只在 `source='cron'` 与 `context_json`（`{ cron: true, schedule_id }`）。
 *   ② **幂等（同计划至多促发一次）**：占位用 **CAS**——`UPDATE wa_schedules SET next_run_at=? WHERE id=? AND next_run_at=?`
 *      （比较并交换「本轮到点值」）。changes=0 ⇒ 别人已占过，跳过；两轮扫描落在同一 `next_run_at` 窗口
 *      也只会有一条任务行。
 *   ③ **推进基准是 `now`（不是旧的 next_run_at）**：`advance(expr, now)` 严格大于 now ⇒ 一次触发后必跳到
 *      未来下一格；**过期积压的计划只补一次、不雪崩回放**（错过即推进到未来下一次）。
 *      对 interval 计划：表达式走 `intervalSecondsToCron`（S1 同一份「到点即动」逻辑），
 *      新建时 `next_run_at = now`（用户裁定）⇒ 下一扫描跳落行，随后 `advance` 按等价 cron 网格推进。
 *
 * 归属/配额（与 async-task-store 同尺）：
 *   - `source='cron'` 的任务**不属于任何端**：`ownerOf(cronTaskId)` 返回 null（端口查它回 403）；
 *   - `inFlight(terminalId)` 只数 `source='terminal'` 的行 ⇒ cron 行天然不占端配额，**不新增配额代码**。
 *
 * **统一调度（zx_20261215_4 S2 / M-06）**：本模块是**三类定时计划共用的唯一触发器**，按
 * `enabled=1 AND next_run_at <= now` 的 20s 扫描跳驱动 `wa_schedules` 里的全部计划：
 *   ① 通用计划（`owner_kind='generic'`, `action_kind='prompt'`）：到点以 `source='cron'` 落 `wa_tasks` 行；
 *   ② 项目级 cron（`owner_kind='project'`，由 `wa_projects.cron_schedule`/`cron_timezone`/context_json
 *      经 `core/schedule-sync.ts` 同步进来）：`action_kind='project_task'`（模板建 `source='cron'` 任务 +
 *      入队）、`'project_command'`（直接跑 shell + 写 `cron_heartbeat.json`，不落任务行）、
 *      `'project_resume'`（无命令无模板时恢复 paused 的 `source='cron'` 任务）；
 *   ③ 岗位例行（`owner_kind='routine'`，由旧 `wa_position_routines` 迁入）：`action_kind='routine'`，
 *      复用 `routine-runner.runRoutine` 的五态判据/期次幂等/上一单在跑闸，落 `source='routine'` 任务。
 * 旧的 node-cron 双注册（项目 `registerCronJob` / 例行 `registerRoutineJob`）已撤出主进程；`wa_jobs.scheduled_at`
 *   是一次性作业账（仍属任务调度器，不在此表；与周期计划是两类语义）。
 * `wa_schedules` 落行 `source_ref` 留空（避免 `idx_wa_tasks_source_ref` 唯一索引在第二次触发时冲突，M-03）。
 *
 * 零 electron：只认一个窄 DB 面（`prepare().get/all/run`），rr 用 `node:sqlite` 内存库直跑真实现。
 */
import { randomUUID } from 'node:crypto';
import { advance, intervalSecondsToCron, isDue, parseCron } from './schedule-engine.js';
import { asyncTaskTitle } from './async-task-store.js';
import type { ScheduleDb } from './schedule-store.js';
import { routineFromScheduleRow } from './position-routines.js';
import { runRoutine } from './routine-runner.js';

/** 扫描跳间隔（方案 §S2：建议 20–30s 一跳，够用且不空转）。主进程按这个数挂 `setInterval`。 */
export const SCHEDULE_SCAN_INTERVAL_MS = 20_000;
/** 落任务失败后的重试窗口：推迟到「now + 60s」再试（不当场空转重试）。 */
export const SCHEDULE_RETRY_WINDOW_MS = 60_000;
/** 连续失败上限：达到即跳过本次、对齐到下一格（**不无限重试**）。 */
export const SCHEDULE_MAX_FAILURES = 3;

/** 触发器依赖（窄口径——rr 可注入假时钟/假事件回调）。 */
export interface ScheduleTriggerDeps {
  db: ScheduleDb;
  /** 时钟（缺省 `new Date()`）；rr 注入可控时钟验幂等/重试窗口。 */
  now?: () => Date;
  /** 计划 `project_id` 为空时的项目兜底（生产＝`ensureRelayProject`）。 */
  ensureProject?: () => string;
  /** 可观测回调：触发/失败/跳过（主进程接 logger，rr 接数组断言）。 */
  onEvent?: (e: { type: 'fired' | 'failed' | 'skipped'; scheduleId: string; detail?: string }) => void;
  /** zx_20261215_4 S2：入队回调（项目模板/岗位例行建任务后入 ai-task 队列；主进程传真 enqueueJob）。 */
  enqueueJob?: (type: string, payload: Record<string, unknown>) => void;
  /** 项目模板建单时派生岗位（主进程传 resolveDispatchPosition/positionContextFields；rr 可注入固定值）。 */
  resolveProjectPosition?: (projectId: string) => { positionId: string; context: Record<string, unknown> };
  /** 项目级 cron_run_command 执行器（主进程执行异步 shell + 写 cron_heartbeat.json；rr 注入桩）。 */
  runProjectCommand?: (input: {
    scheduleId: string;
    projectId: string;
    command: string;
    cron: string;
  }) => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
  /** 恢复 paused 任务时发 task.status_changed（主进程传 eventBus.emit；rr 注入数组）。 */
  emitTaskStatusChanged?: (payload: Record<string, unknown>) => void;
}

export interface ScheduleTriggerResult {
  /** 本轮扫描时刻（ISO UTC）。 */
  scannedAt: string;
  /** 命中到点候选（`next_run_at <= now`）的条数。 */
  due: number;
  /** 真落了任务行的条数。 */
  fired: number;
  /** 未触发（已被占位 / 到点复核不过 / 坏数据）的条数。 */
  skipped: number;
  /** 落任务失败（已退重试窗口）的条数。 */
  failed: number;
  /** 本轮新落出的任务行 id。 */
  taskIds: string[];
  errors: Array<{ scheduleId: string; error: string }>;
}

/** 到期计划行的最小列集。 */
interface DueRow {
  id?: string;
  project_id?: string | null;
  cron?: string | null;
  interval_seconds?: number | null;
  kind?: string | null;
  prompt?: string | null;
  acceptance?: string | null;
  next_run_at?: string | null;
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
}

/** 触发器实例：`scanOnce()` 可被定时器/rr 反复调用（失败计数跨轮留在实例里）。 */
export interface ScheduleTrigger {
  /** 跑一轮扫描（`nowArg` 可显式指定时刻；缺省取注入时钟）。 */
  scanOnce(nowArg?: Date): ScheduleTriggerResult;
}

/** 计划行 → 对应 cron 表达式（interval 走 S1 的等价换算；非法抛错由调用侧记录跳过）。 */
function expressionOf(row: DueRow): string {
  if (row.kind === 'interval') {
    const sec = Number(row.interval_seconds ?? 0);
    if (!Number.isInteger(sec) || sec <= 0) {
      throw new Error('interval 计划缺 interval_seconds（kind=interval 需为正整数秒）');
    }
    return intervalSecondsToCron(sec);
  }
  const raw = String(row.cron ?? '').trim();
  const parsed = parseCron(raw);
  if (!parsed.ok) throw new Error(`cron 非法：${parsed.error}`);
  return parsed.field.source;
}

/**
 * 落一条 `source='cron'` 的 `wa_tasks` pending 行（与 `async-task-store.create` 同一套列形状）。
 *
 * - `title` 复用 `asyncTaskTitle`（与 terminal 任务同一取舍：取那句话前 40 字）；
 * - `context_json` 记 `{ cron: true, schedule_id }`——账本/通知据此溯源「这件活是哪个定时计划农的」；
 * - 落库后**回读 `source='cron'` 校验**：没落成带 `source='cron'` 的行就算失败（走重试窗口）。
 */
function insertCronTask(db: ScheduleDb, row: DueRow, ensureProject?: () => string): string {
  const projectId = String(row.project_id ?? '').trim() || String(ensureProject?.() ?? '').trim();
  if (!projectId) throw new Error('计划没有可用项目（project_id 为空且兜底取不到）');
  const prompt = String(row.prompt ?? '');
  const acceptance = String(row.acceptance ?? '');
  // zx_20261215_5：任务表单保存的定时计划可携带 title/description/priority/position_id；
  //   旧通用计划（这些列为空）保持原语义：title=asyncTaskTitle(prompt)、description=prompt、priority=0。
  const title = String(row.title ?? '').trim() || asyncTaskTitle(prompt);
  const description = String(row.description ?? '').trim() || prompt;
  const priority = Math.trunc(Number(row.priority) || 0);
  const positionId = String(row.position_id ?? '').trim();
  const ctx = JSON.stringify({ cron: true, schedule_id: String(row.id ?? '') });
  const id = randomUUID();
  // zx_20261215_3 B5（M-03）：`source_ref` 故意不写（默认 `''`）——`wa_tasks` 有唯一索引
  //   `idx_wa_tasks_source_ref (project_id, source, source_ref) WHERE source_ref <> ''`，
  //   若填 `schedule_id` 则同一计划第二次到点会撞唯一键、落行失败并退重试窗口。
  db.prepare(
    `INSERT INTO wa_tasks
       (id, project_id, title, description, status, source, position_id, acceptance_criteria, priority, context_json, thread_id)
     VALUES (?, ?, ?, ?, 'pending', 'cron', ?, ?, ?, ?, '')`,
  ).run(id, projectId, title, description, positionId, acceptance, priority, ctx);
  // 落行口径硬校验：只有真的以 `source='cron'` 落进去才算数（防列顺序/占位符错位静默写歪）。
  const wrote = db.prepare("SELECT id FROM wa_tasks WHERE id = ? AND source='cron'").get(id) as
    | { id?: string }
    | undefined;
  if (!wrote?.id) throw new Error("cron 任务行未落库或 source 不是 'cron'");
  return id;
}

type ActionOutcome =
  | { status: 'fired'; taskId?: string; detail?: string }
  | { status: 'skipped'; detail?: string }
  | { status: 'failed'; error: string };

function recordScheduleRun(
  db: ScheduleDb,
  input: {
    scheduleId: string;
    routineId?: string;
    taskId?: string;
    periodKey: string;
    status: string;
    reason?: string;
    runId?: string;
  },
): string {
  const id = input.runId || randomUUID();
  try {
    db.prepare(
      `INSERT OR IGNORE INTO wa_schedule_runs
         (id, schedule_id, routine_id, task_id, period_key, status, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    ).run(
      id,
      input.scheduleId,
      input.routineId ?? '',
      input.taskId ?? '',
      input.periodKey,
      input.status,
      input.reason ?? '',
    );
  } catch {
    /* 运行账表缺失/旧夹具：不阻断触发 */
  }
  return id;
}

function updateScheduleRunStatus(db: ScheduleDb, runId: string, status: string, reason = ''): void {
  try {
    db.prepare('UPDATE wa_schedule_runs SET status = ?, reason = ? WHERE id = ?').run(status, reason, runId);
  } catch {
    /* 忽略 */
  }
}

/**
 * zx_20261220_4 S2：启动对账——把上一个进程遗留的 `created + command_dispatched` 运行行收口。
 *
 * 病根：`project_command` 先落 `created` 行，再靠 `runProjectCommand` 的 Promise `.then/.catch`
 * 回写终态（`dispatchAction`）。主进程退出/崩溃时 exec 子进程随主进程结束、Promise 永不 settle ⇒
 * 行永久停在 `created`（真库已有 2 行）。启动瞬间本进程尚未派发任何命令，故遗留行对应的执行体
 * 必已不在；如实记 `failed` + `reason='interrupted_on_restart'`（复用既有状态词表，不新增枚举）。
 * `olderThanMs` 仅用于回归/受限场景；缺省 0 = 清理全部遗留行。表缺失/异常返回 0（不阻断启动）。
 */
export function reconcileInterruptedCommandRuns(
  db: ScheduleDb,
  opts?: { olderThanMs?: number },
): number {
  const olderThanMs = Math.max(0, Number(opts?.olderThanMs ?? 0) || 0);
  try {
    if (olderThanMs > 0) {
      const minutes = Math.max(1, Math.ceil(olderThanMs / 60_000));
      const r = db.prepare(
        "UPDATE wa_schedule_runs SET status = 'failed', reason = 'interrupted_on_restart' WHERE status = 'created' AND reason = 'command_dispatched' AND created_at <= datetime('now', ?)",
      ).run(`-${minutes} minutes`);
      return Number(r.changes) || 0;
    }
    const r = db.prepare(
      "UPDATE wa_schedule_runs SET status = 'failed', reason = 'interrupted_on_restart' WHERE status = 'created' AND reason = 'command_dispatched'",
    ).run();
    return Number(r.changes) || 0;
  } catch {
    return 0;
  }
}

/** 项目模板建单（原 main/index.ts runCronHandler 的 cron_create_task 分支，M-06 迁入统一动作）。 */
function insertProjectCronTask(db: ScheduleDb, row: DueRow, deps: ScheduleTriggerDeps): string {
  const projectId = String(row.project_id ?? '').trim();
  if (!projectId) throw new Error('项目 cron 计划缺 project_id');
  const title = String(row.title ?? '').trim();
  if (!title) throw new Error('项目 cron_create_task 模板缺 title');
  const taskId = randomUUID();
  const derived = deps.resolveProjectPosition?.(projectId) ?? { positionId: '', context: {} };
  const ctx: Record<string, unknown> = {
    source: 'cron',
    cron_triggered: true,
    schedule_id: String(row.id ?? ''),
    ...(derived.context ?? {}),
  };
  db.prepare(
    "INSERT INTO wa_tasks (id, project_id, title, description, priority, status, source, context_json, position_id) VALUES (?, ?, ?, ?, ?, 'pending', 'cron', ?, ?)",
  ).run(
    taskId,
    projectId,
    title,
    String(row.description ?? ''),
    Math.trunc(Number(row.priority) || 0),
    JSON.stringify(ctx),
    derived.positionId || '',
  );
  try {
    deps.enqueueJob?.('ai-task', { taskId, projectId, source: 'cron' });
  } catch {
    /* 任务已落 pending，调度器按 pending 仍会拾起；入队失败不重复建单 */
  }
  return taskId;
}

/** 项目无命令无模板时的兜底：恢复 paused 的 source='cron' 任务（原 runCronHandler 尾段）。 */
function resumePausedProjectCronTasks(db: ScheduleDb, row: DueRow, deps: ScheduleTriggerDeps): string | undefined {
  const projectId = String(row.project_id ?? '').trim();
  if (!projectId) return undefined;
  const paused = db
    .prepare("SELECT id FROM wa_tasks WHERE project_id = ? AND status = 'paused' AND source = 'cron' ORDER BY updated_at DESC")
    .all(projectId) as Array<{ id?: string }>;
  let first: string | undefined;
  for (const t of paused) {
    const id = String(t.id ?? '');
    if (!id) continue;
    db.prepare("UPDATE wa_tasks SET status = 'pending' WHERE id = ?").run(id);
    try {
      deps.emitTaskStatusChanged?.({
        taskId: id,
        task_id: id,
        projectId,
        newStatus: 'pending',
        new_status: 'pending',
      });
    } catch {
      /* 事件失败不阻断 */
    }
    if (!first) first = id;
  }
  return first;
}

function dispatchAction(
  db: ScheduleDb,
  row: DueRow,
  ctx: { now: Date; oldNextIso: string; nowIso: string },
  deps: ScheduleTriggerDeps,
): ActionOutcome {
  const actionKind = String(row.action_kind ?? 'prompt').trim() || 'prompt';
  const scheduleId = String(row.id ?? '');
  const projectId = String(row.project_id ?? row.owner_id ?? '').trim();

  if (actionKind === 'routine') {
    const routineId = String(row.routine_id ?? '') || scheduleId;
    const routine = routineFromScheduleRow(row as unknown as Record<string, unknown>);
    const r = runRoutine(db as unknown as Parameters<typeof runRoutine>[0], routineId, {
      trigger: 'schedule',
      fireAt: String(row.next_run_at ?? ctx.oldNextIso),
      nowIso: ctx.nowIso,
      cronOverride: String(row.cron ?? ''),
      routineOverride: routine,
      enqueue: (taskId, pid) => {
        try {
          deps.enqueueJob?.('ai-task', { taskId, projectId: pid, source: 'routine' });
        } catch {
          /* 入队失败由 runRoutine 外层的 try? 此处抛出让其记 enqueue_failed */
          throw new Error('enqueue_failed');
        }
      },
    });
    if (r.ok) return { status: 'fired', taskId: r.taskId };
    if (r.skipped) return { status: 'skipped', detail: r.skipped };
    return { status: 'failed', error: r.reason || 'routine_failed' };
  }

  if (actionKind === 'project_task') {
    const taskId = insertProjectCronTask(db, row, deps);
    recordScheduleRun(db, {
      scheduleId,
      routineId: '',
      taskId,
      periodKey: ctx.oldNextIso,
      status: 'created',
    });
    return { status: 'fired', taskId };
  }

  if (actionKind === 'project_resume') {
    const taskId = resumePausedProjectCronTasks(db, row, deps);
    recordScheduleRun(db, {
      scheduleId,
      routineId: '',
      taskId: taskId ?? '',
      periodKey: ctx.oldNextIso,
      status: 'created',
    });
    return { status: 'fired', taskId, detail: taskId ? 'resumed_paused_task' : 'no_paused_task' };
  }

  if (actionKind === 'project_command') {
    const command = String(row.command ?? '').trim();
    if (!command) return { status: 'failed', error: 'project_command 缺命令原文' };
    if (!deps.runProjectCommand) return { status: 'failed', error: 'project_command runner 未注入' };
    const runId = recordScheduleRun(db, {
      scheduleId,
      routineId: '',
      taskId: '',
      periodKey: ctx.oldNextIso,
      status: 'created',
      reason: 'command_dispatched',
    });
    let pending: Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
    try {
      pending = deps.runProjectCommand({
        scheduleId,
        projectId,
        command,
        cron: String(row.cron ?? ''),
      });
    } catch (e) {
      updateScheduleRunStatus(db, runId, 'failed', (e as Error).message || String(e));
      return { status: 'failed', error: (e as Error).message || String(e) };
    }
    void Promise.resolve(pending)
      .then((res) => {
        const ok = res?.ok !== false;
        updateScheduleRunStatus(db, runId, ok ? 'completed' : 'failed', ok ? '' : String(res?.error ?? 'command_failed'));
      })
      .catch((e) => {
        updateScheduleRunStatus(db, runId, 'failed', (e as Error)?.message || String(e));
      });
    return { status: 'fired', detail: 'command_dispatched' };
  }

  // 通用计划（action_kind='prompt' 或旧行缺省）
  const taskId = insertCronTask(db, row, deps.ensureProject);
  recordScheduleRun(db, {
    scheduleId,
    routineId: '',
    taskId,
    periodKey: ctx.oldNextIso,
    status: 'created',
  });
  return { status: 'fired', taskId };
}

/**
 * 造一个触发扫描器。
 *
 * 失败计数按 `scheduleId` 留在实例里（跨轮累积，成功后清零）：
 *   - 第 1/2 次失败 ⇒ `next_run_at = now + 60s`（重试窗口，下轮再试）；
 *   - 第 3 次（`SCHEDULE_MAX_FAILURES`）⇒ 放弃本次、`next_run_at` 对齐到正常下一格，计数清零
 *     （**不无限重试**，也不丢计划）。
 */
export function createScheduleTrigger(deps: ScheduleTriggerDeps): ScheduleTrigger {
  const { db } = deps;
  /** 连续失败计数（跨轮；成功后 delete）。 */
  const failures = new Map<string, number>();

  const scanOnce = (nowArg?: Date): ScheduleTriggerResult => {
    const now = nowArg ?? deps.now?.() ?? new Date();
    const nowIso = now.toISOString();
    const result: ScheduleTriggerResult = {
      scannedAt: nowIso,
      due: 0,
      fired: 0,
      skipped: 0,
      failed: 0,
      taskIds: [],
      errors: [],
    };
    const emit = (type: 'fired' | 'failed' | 'skipped', scheduleId: string, detail?: string): void => {
      try {
        deps.onEvent?.({ type, scheduleId, ...(detail ? { detail } : {}) });
      } catch {
        /* 观测回调失败不影响扫描 */
      }
    };

    const rows = db
      .prepare(
        `SELECT *
           FROM wa_schedules
          WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
          ORDER BY next_run_at ASC`,
      )
      .all(nowIso) as DueRow[];
    result.due = rows.length;

    const seen = new Set<string>();
    for (const row of rows) {
      const id = String(row.id ?? '');
      if (!id || seen.has(id)) continue;
      seen.add(id);

      const oldIso = String(row.next_run_at ?? '');
      const oldNext = new Date(oldIso);
      // 坏数据（next_run_at 解析不出日期）：不猜排期，直接推进到未来下一格并留痕（不立刻跑）。
      if (Number.isNaN(oldNext.getTime())) {
        try {
          const expr = expressionOf(row);
          const fixed = advance(expr, now, row.timezone || undefined).toISOString();
          db.prepare("UPDATE wa_schedules SET next_run_at = ?, updated_at = datetime('now') WHERE id = ?").run(
            fixed,
            id,
          );
        } catch {
          /* 表达式也坏：留原样（管理页可见），不阻断其它计划 */
        }
        result.skipped += 1;
        emit('skipped', id, 'next_run_at 非法，已推进到下一格');
        continue;
      }

      // 双保险复核：SQL 已按 next_run_at <= now 取，仍用 S1 `isDue` 再判一次（边界不翻车）。
      if (!isDue(oldNext, now)) {
        result.skipped += 1;
        continue;
      }

      // zx_20261215_5：一次性计划（kind='once'）——到点消费 next_run_at（CAS 置 NULL），
      //   触发一次后停用（enabled=0）；不按 cron 网格推进、不重复触发；失败退 60s 重试窗口。
      if (row.kind === 'once') {
        const claimOnce = db
          .prepare('UPDATE wa_schedules SET next_run_at = NULL WHERE id = ? AND next_run_at = ?')
          .run(id, oldIso);
        if (Number(claimOnce?.changes ?? 0) === 0) {
          result.skipped += 1;
          emit('skipped', id, 'next_run_at 已被占位（本轮/他处已促发）');
          continue;
        }
        let onceOutcome: ActionOutcome;
        try {
          onceOutcome = dispatchAction(db, row, { now, oldNextIso: oldIso, nowIso }, deps);
        } catch (e) {
          onceOutcome = { status: 'failed', error: (e as Error).message || String(e) };
        }
        if (onceOutcome.status === 'skipped') {
          db.prepare("UPDATE wa_schedules SET enabled = 0, updated_at = datetime('now') WHERE id = ?").run(id);
          result.skipped += 1;
          emit('skipped', id, onceOutcome.detail);
          continue;
        }
        if (onceOutcome.status === 'failed') {
          const msg = onceOutcome.error;
          if (!String(row.routine_id ?? '').trim()) {
            try {
              recordScheduleRun(db, { scheduleId: id, periodKey: oldIso, status: 'failed', reason: msg });
            } catch { /* 运行账写失败不阻断回退 */ }
          }
          const nextFail = (failures.get(id) ?? 0) + 1;
          const giveUp = nextFail >= SCHEDULE_MAX_FAILURES;
          failures.set(id, giveUp ? 0 : nextFail);
          const retryAt = new Date(now.getTime() + SCHEDULE_RETRY_WINDOW_MS).toISOString();
          try {
            if (giveUp) {
              db.prepare("UPDATE wa_schedules SET enabled = 0, next_run_at = NULL, updated_at = datetime('now') WHERE id = ?").run(id);
            } else {
              db.prepare("UPDATE wa_schedules SET next_run_at = ?, updated_at = datetime('now') WHERE id = ?").run(retryAt, id);
            }
          } catch { /* 回退失败也保留停用（不重复触发） */ }
          result.failed += 1;
          result.errors.push({ scheduleId: id, error: msg });
          emit('failed', id, msg);
          continue;
        }
        failures.delete(id);
        db.prepare(
          "UPDATE wa_schedules SET enabled = 0, next_run_at = NULL, last_run_at = ?, updated_at = datetime('now') WHERE id = ?",
        ).run(nowIso, id);
        result.fired += 1;
        if (onceOutcome.taskId) result.taskIds.push(onceOutcome.taskId);
        emit('fired', id, onceOutcome.taskId ?? onceOutcome.detail);
        continue;
      }

      let expr: string;
      let nextAt: Date;
      try {
        expr = expressionOf(row);
        // 推进基准 = now（严格大于 now 的下一格）：过期积压只补一次、不雪崩回放。
        nextAt = advance(expr, now, row.timezone || undefined);
      } catch (e) {
        result.skipped += 1;
        result.errors.push({ scheduleId: id, error: (e as Error).message });
        emit('skipped', id, (e as Error).message);
        continue;
      }

      // ① 占位推进（CAS）：把 next_run_at 从「本轮到点值」换到下一格；换不到 ⇒ 已被占过（同计划至多促发一次）。
      const claim = db
        .prepare('UPDATE wa_schedules SET next_run_at = ? WHERE id = ? AND next_run_at = ?')
        .run(nextAt.toISOString(), id, oldIso);
      if (Number(claim?.changes ?? 0) === 0) {
        result.skipped += 1;
        emit('skipped', id, 'next_run_at 已被占位（本轮/他处已促发）');
        continue;
      }

      // ② 按统一 action_kind 分派（prompt / project_task / project_command / project_resume / routine）。
      let outcome: ActionOutcome;
      try {
        outcome = dispatchAction(db, row, { now, oldNextIso: oldIso, nowIso }, deps);
      } catch (e) {
        outcome = { status: 'failed', error: (e as Error).message || String(e) };
      }
      if (outcome.status === 'skipped') {
        result.skipped += 1;
        emit('skipped', id, outcome.detail);
        continue;
      }
      if (outcome.status === 'failed') {
        const msg = outcome.error;
        // ③ 失败回退：不丢计划；退到重试窗口（连续失败达上限则对齐下一格，不无限重试）。
        //    routine 的失败/跳过运行账已由 runRoutine 自己写 unified 表，这里只给非例行动作记失败账。
        if (!String(row.routine_id ?? '').trim()) {
          try {
            recordScheduleRun(db, {
              scheduleId: id,
              periodKey: oldIso,
              status: 'failed',
              reason: msg,
            });
          } catch { /* 运行账写失败不阻断回退 */ }
        }
        const nextFail = (failures.get(id) ?? 0) + 1;
        const giveUp = nextFail >= SCHEDULE_MAX_FAILURES;
        const retryAt = giveUp ? nextAt : new Date(now.getTime() + SCHEDULE_RETRY_WINDOW_MS);
        failures.set(id, giveUp ? 0 : nextFail);
        try {
          db.prepare("UPDATE wa_schedules SET next_run_at = ?, updated_at = datetime('now') WHERE id = ?").run(
            retryAt.toISOString(),
            id,
          );
        } catch {
          /* 回退失败也保留 CAS 后的未来排期（不丢计划） */
        }
        result.failed += 1;
        result.errors.push({ scheduleId: id, error: msg });
        emit('failed', id, msg);
        continue;
      }

      // ④ 写回 last_run_at（成功才写）。
      failures.delete(id);
      db.prepare("UPDATE wa_schedules SET last_run_at = ?, updated_at = datetime('now') WHERE id = ?").run(
        nowIso,
        id,
      );
      result.fired += 1;
      if (outcome.taskId) result.taskIds.push(outcome.taskId);
      emit('fired', id, outcome.taskId ?? outcome.detail);
    }
    return result;
  };

  return { scanOnce };
}
