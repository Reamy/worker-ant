/**
 * zx_20261215_4 S2 受控回归：M-06 统一调度（wa_schedules 单真源 + wa_schedule_runs 单运行账 + 单扫描引擎）。
 *
 * 覆盖（全部直跑真实现；DB 用真 `initDatabase`，夹具按生产初始化顺序）：
 *   A timezone 纯函数：Asia/Shanghai 的 `0 9 * * *` 与 UTC 换算正确；不传 timezone 走旧本地路径。
 *   B schema/迁移：ensure 增量列 + `wa_schedule_runs`；旧 `wa_position_routines`（多表达式拆行）与
 *     `wa_position_routine_runs`、项目 `cron_schedule` 幂等迁入统一表（第二次迁移不增行）。
 *   C 项目 cron 同步：`cron_schedule/cron_timezone/context_json/status` → 统一行 upsert/删旧/停用/清空。
 *   D 统一动作分派（scanOnce）：project_task / project_command / project_resume / routine / prompt 各落
 *     合法任务行或回调，并写统一运行账；失败退重试窗口；routine 上一单在跑跳过留痕。
 *   E 例行适配层：`createRoutine/getRoutine/listRoutines/updateRoutine/deleteRoutine/routineBoard/
 *     updateRoutineRunForTask` 全读写统一表（旧表零写入）；一条多表达式例行 = 1 个例行数。
 *   F 静态：主进程无 node-cron 双注册、单 `createScheduleTrigger` 注入动作依赖；project.ipc 调同步；
 *     positions.ipc 用 parseCron；database.ts 调迁移；schedule-store 拒绝非 generic 行启停/删除。
 */
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import {
  advance,
  nextRunAfter,
  parseCron,
  WA_SCHEDULES_DDL,
  WA_SCHEDULE_RUNS_DDL,
} from '../apps/worker-ant-desktop/src/main/core/schedule-engine.js';
import { createScheduleTrigger } from '../apps/worker-ant-desktop/src/main/core/schedule-trigger.js';
import {
  migrateLegacySchedules,
  syncProjectCronSchedules,
  ensureScheduleSchema,
} from '../apps/worker-ant-desktop/src/main/core/schedule-sync.js';
import {
  createRoutine,
  deleteRoutine,
  getRoutine,
  listRoutines,
  updateRoutine,
  routineBoard,
  updateRoutineRunForTask,
} from '../apps/worker-ant-desktop/src/main/core/position-routines.js';
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  toggleSchedule,
  ScheduleInputError,
} from '../apps/worker-ant-desktop/src/main/core/schedule-store.js';
import { countPositionRoutines } from '../apps/worker-ant-desktop/src/main/core/tier-capacity.js';
import { stripKeepingLines } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const readCode = (rel: string): string => stripKeepingLines(read(rel)).join('\n');

let seq = 0;
function mkdb(): { db: ReturnType<typeof initDatabase>; dir: string; close: () => void } {
  const dir = fs.mkdtempSync(path.join(ROOT, 'data', `tmp_s4s2_${++seq}_`));
  const db = initDatabase(dir);
  return {
    db,
    dir,
    close: () => {
      try { db.prepare('PRAGMA foreign_keys = OFF').run(); } catch { /* ignore */ }
      try { db.close(); } catch { /* ignore */ }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

/** 种一个岗位 + 项目 + 绑定，返回常用 id。 */
function seedPositionProject(db: ReturnType<typeof initDatabase>, pid = 'p1'): { posId: string; pid: string } {
  db.prepare("INSERT OR IGNORE INTO wa_projects (id, name, status, working_dir) VALUES (?, '统一调度项目', 'active', ?)").run(pid, ROOT);
  const posId = (db.prepare('SELECT id FROM wa_positions ORDER BY id LIMIT 1').get() as { id: string }).id;
  db.prepare('INSERT OR IGNORE INTO wa_project_positions (project_id, position_id, enabled) VALUES (?, ?, 1)').run(pid, posId);
  return { posId, pid };
}

function sectionA(): void {
  console.log('\n【A】timezone 纯函数');
  const from = new Date('2026-12-15T00:00:00.000Z'); // 上海 08:00
  const next = nextRunAfter('0 9 * * *', from, 'Asia/Shanghai');
  eq(next.toISOString(), '2026-12-15T01:00:00.000Z', 'A1 上海 0 9 * * *：UTC 00:00(08:00 CST) ⇒ 当日 01:00Z(09:00 CST)');
  const next2 = nextRunAfter('0 9 * * *', next, 'Asia/Shanghai');
  eq(next2.toISOString(), '2026-12-16T01:00:00.000Z', 'A2 恰在触发点 ⇒ 严格下一日 09:00 CST');
  eq(advance('0 9 * * *', new Date('2026-12-15T01:30:00.000Z'), 'Asia/Shanghai').toISOString(),
    '2026-12-16T01:00:00.000Z', 'A3 advance 用同一时区网格');
  const localExpected = nextRunAfter('0 9 * * *', from);
  eq(advance('0 9 * * *', from), localExpected, 'A4 不传 timezone 与旧本地路径逐毫秒同');
  ok(parseCron('0 9 * * *').ok, 'A5 前置：cron 合法');
  const badTz = nextRunAfter('0 9 * * *', from, 'Not/AZone');
  eq(badTz.toISOString(), localExpected.toISOString(), 'A6 非法时区回落本地（不抛）');
}

function sectionB(): void {
  console.log('\n【B】schema 增量列 + 旧表幂等迁移');
  const { db, close } = mkdb();
  try {
    const cols = (db.prepare('PRAGMA table_info(wa_schedules)').all() as Array<{ name?: string }>).map((c) => String(c.name));
    for (const c of ['owner_kind', 'owner_id', 'routine_id', 'action_kind', 'timezone', 'dedupe_key', 'title', 'command', 'position_id', 'priority']) {
      ok(cols.includes(c), `B1 增量列在库：${c}`);
    }
    const runsTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='wa_schedule_runs'").get() as { name?: string } | undefined;
    ok(runsTable?.name === 'wa_schedule_runs', 'B2 统一运行账表 wa_schedule_runs 在库');
    ok(WA_SCHEDULES_DDL.includes('owner_kind') && WA_SCHEDULE_RUNS_DDL.includes('wa_schedule_runs'), 'B3 DDL 真源含统一列与运行账');

    // 旧表数据（模拟升级前库）
    const { posId, pid } = seedPositionProject(db, 'proj-legacy');
    db.prepare(
      `INSERT INTO wa_position_routines
         (id, position_id, project_id, name, cron, timezone, title, description, acceptance_criteria, priority, enabled, created_by)
       VALUES ('legacy-rt', ?, ?, '旧例行', ?, 'Asia/Shanghai', '旧例行标题', '旧描述', '旧验收', 2, 1, 'u1')`,
    ).run(posId, pid, '0 9 * * *\n30 10 * * *');
    db.prepare(
      `INSERT INTO wa_position_routine_runs (id, routine_id, task_id, period_key, status, reason)
       VALUES ('legacy-run', 'legacy-rt', 't-old', '2026-12-01', 'completed', '')`,
    ).run();
    db.prepare(
      "INSERT INTO wa_projects (id, name, status, cron_schedule, cron_timezone, working_dir, context_json) VALUES ('proj-cron', '项目Cron', 'active', '*/5 * * * *\n0 9 * * 1', 'Asia/Shanghai', ?, ?)",
    ).run(ROOT, JSON.stringify({ cron_create_task: { title: '项目模板题', description: '模板描述', priority: 3 } }));

    const m1 = migrateLegacySchedules(db as never);
    ok(m1.routines === 2, 'B4 旧例行多表达式拆成 2 行', String(m1.routines));
    const rtRows = db.prepare("SELECT id, cron, owner_kind, owner_id, routine_id, action_kind, timezone, dedupe_key, title, description, acceptance, priority FROM wa_schedules WHERE routine_id = 'legacy-rt' ORDER BY dedupe_key").all() as Array<Record<string, unknown>>;
    eq(rtRows.length, 2, 'B5 统一表例行 2 行');
    ok(rtRows[0]?.id === 'legacy-rt' && rtRows[0]?.owner_kind === 'routine' && rtRows[0]?.owner_id === posId,
      'B6 首行 id=旧 routine id 且 owner_kind/owner_id 正确', JSON.stringify(rtRows[0]));
    eq([rtRows[0]?.title, rtRows[0]?.description, rtRows[0]?.acceptance, rtRows[0]?.priority], ['旧例行标题', '旧描述', '旧验收', 2], 'B7 标题/描述/验收/优先级迁入');
    eq(rtRows[0]?.action_kind, 'routine', 'B8 action_kind=routine');
    eq(m1.routineRuns, 1, 'B9 旧运行账迁入 1 条');
    const runRow = db.prepare("SELECT routine_id, schedule_id, task_id, period_key, status FROM wa_schedule_runs WHERE id = 'legacy-run'").get() as Record<string, unknown>;
    eq([runRow.routine_id, runRow.schedule_id, runRow.task_id, runRow.status], ['legacy-rt', 'legacy-rt', 't-old', 'completed'], 'B10 旧运行账字段保留（schedule_id 映射首行）');
    const projRows = db.prepare("SELECT cron, action_kind, title, description, priority, owner_kind, owner_id FROM wa_schedules WHERE owner_kind='project' AND owner_id='proj-cron' ORDER BY cron").all() as Array<Record<string, unknown>>;
    eq(projRows.length, 2, 'B11 项目 cron 两行表达式各一行统一计划');
    ok(projRows.some((r) => r.cron === '*/5 * * * *' && r.action_kind === 'project_task' && r.title === '项目模板题' && r.priority === 3),
      'B12 项目 cron 动作推断 project_task + 模板字段', JSON.stringify(projRows));

    // 幂等：二次迁移不增行、不重放运行账
    const countSchedules = (): number => Number((db.prepare('SELECT COUNT(*) AS c FROM wa_schedules').get() as { c: number }).c);
    const countRuns = (): number => Number((db.prepare('SELECT COUNT(*) AS c FROM wa_schedule_runs').get() as { c: number }).c);
    const sBefore = countSchedules();
    const rBefore = countRuns();
    const m2 = migrateLegacySchedules(db as never);
    eq([m2.routines, m2.routineRuns], [0, 0], 'B13 二次迁移：例行/运行账零新增');
    eq([countSchedules(), countRuns()], [sBefore, rBefore], 'B14 二次迁移：行数不变');
  } finally { close(); }
}

function sectionC(): void {
  console.log('\n【C】项目 cron 同步（upsert / 删旧 / 停用 / 清空）');
  const { db, close } = mkdb();
  try {
    db.prepare("INSERT INTO wa_projects (id, name, status, cron_schedule, cron_timezone, working_dir, context_json) VALUES ('p-sync', '同步项目', 'active', '*/5 * * * *', 'Asia/Shanghai', ?, ?)")
      .run(ROOT, JSON.stringify({ cron_create_task: { title: '题一' } }));
    let r = syncProjectCronSchedules(db as never, 'p-sync', { now: new Date('2026-12-15T00:00:00Z') });
    eq([r.upserted, r.removed], [1, 0], 'C1 首次同步 upsert 1');
    const row1 = db.prepare("SELECT id, cron, action_kind, title, next_run_at, enabled FROM wa_schedules WHERE owner_kind='project' AND owner_id='p-sync'").get() as Record<string, unknown>;
    ok(row1.action_kind === 'project_task' && row1.enabled === 1 && !!row1.next_run_at, 'C2 行形状（project_task/enabled/next_run_at）', JSON.stringify(row1));

    // 改命令：同一表达式行原地更新 action_kind=project_command + command（保留 id/next_run_at）
    db.prepare("UPDATE wa_projects SET context_json = ? WHERE id = 'p-sync'")
      .run(JSON.stringify({ cron_run_command: 'echo hi' }));
    r = syncProjectCronSchedules(db as never, 'p-sync', { now: new Date('2026-12-15T00:00:00Z') });
    const row2 = db.prepare("SELECT id, action_kind, command, title, next_run_at FROM wa_schedules WHERE owner_kind='project' AND owner_id='p-sync'").get() as Record<string, unknown>;
    ok(row2.id === row1.id && row2.action_kind === 'project_command' && row2.command === 'echo hi' && row2.next_run_at === row1.next_run_at,
      'C3 同表达式原地更新为 project_command 且保留 id/next_run_at', JSON.stringify(row2));

    // 改表达式：旧行删、新行插
    db.prepare("UPDATE wa_projects SET cron_schedule = '0 8 * * *' WHERE id = 'p-sync'").run();
    r = syncProjectCronSchedules(db as never, 'p-sync', { now: new Date('2026-12-15T00:00:00Z') });
    eq([r.upserted, r.removed], [1, 1], 'C4 表达式变更：upsert 1 + removed 1');
    eq((db.prepare("SELECT COUNT(*) AS c FROM wa_schedules WHERE owner_kind='project' AND owner_id='p-sync'").get() as { c: number }).c, 1, 'C5 仍 1 行');
    eq((db.prepare("SELECT cron FROM wa_schedules WHERE owner_kind='project' AND owner_id='p-sync'").get() as { cron: string }).cron, '0 8 * * *', 'C6 新表达式在库');

    // 项目停用：enabled→0；恢复：enabled→1 且排期到未来
    db.prepare("UPDATE wa_projects SET status = 'paused' WHERE id = 'p-sync'").run();
    syncProjectCronSchedules(db as never, 'p-sync', { now: new Date('2026-12-15T00:00:00Z') });
    eq((db.prepare("SELECT enabled FROM wa_schedules WHERE owner_kind='project' AND owner_id='p-sync'").get() as { enabled: number }).enabled, 0, 'C7 项目非 active ⇒ enabled=0');
    db.prepare("UPDATE wa_projects SET status = 'active' WHERE id = 'p-sync'").run();
    syncProjectCronSchedules(db as never, 'p-sync', { now: new Date('2026-12-15T00:00:00Z') });
    const back = db.prepare("SELECT enabled, next_run_at FROM wa_schedules WHERE owner_kind='project' AND owner_id='p-sync'").get() as { enabled: number; next_run_at: string };
    eq(back.enabled, 1, 'C8 项目恢复 active ⇒ enabled=1');
    ok(back.next_run_at > '2026-12-15T00:00:00.000Z', 'C9 恢复后排期在未来', back.next_run_at);

    // 清空 cron_schedule：旧行删
    db.prepare("UPDATE wa_projects SET cron_schedule = '' WHERE id = 'p-sync'").run();
    r = syncProjectCronSchedules(db as never, 'p-sync', { now: new Date('2026-12-15T00:00:00Z') });
    eq([r.upserted, r.removed], [0, 1], 'C10 清空 cron_schedule 删旧行');

    // 删除项目后 sync 清理残留
    db.prepare("UPDATE wa_projects SET cron_schedule = '*/5 * * * *' WHERE id = 'p-sync'").run();
    syncProjectCronSchedules(db as never, 'p-sync', { now: new Date('2026-12-15T00:00:00Z') });
    db.prepare("DELETE FROM wa_projects WHERE id = 'p-sync'").run();
    const rDel = syncProjectCronSchedules(db as never, 'p-sync', { now: new Date('2026-12-15T00:00:00Z') });
    eq(rDel.removed, 1, 'C11 项目删除后 sync 清掉项目级计划行');
  } finally { close(); }
}

async function sectionD(): Promise<void> {
  console.log('\n【D】统一动作分派（scanOnce：project_task/project_command/project_resume/routine/prompt）');
  const { db, close } = mkdb();
  try {
    const { posId, pid } = seedPositionProject(db, 'p-act');
    const enqueued: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const cmdCalls: Array<Record<string, unknown>> = [];
    const emitted: Array<Record<string, unknown>> = [];
    const trigger = createScheduleTrigger({
      db: db as never,
      ensureProject: () => pid,
      enqueueJob: (type, payload) => enqueued.push({ type, payload }),
      resolveProjectPosition: () => ({ positionId: posId, context: { position_source: 'derived' } }),
      runProjectCommand: async (input) => {
        cmdCalls.push(input as unknown as Record<string, unknown>);
        return { ok: true };
      },
      emitTaskStatusChanged: (payload) => emitted.push(payload),
    });
    const now0 = new Date('2026-12-15T10:00:00.000Z');
    const due = new Date('2026-12-15T09:59:00.000Z').toISOString();
    const insertRow = (id: string, action: string, over: Record<string, unknown> = {}): void => {
      const base: Record<string, unknown> = {
        id, project_id: pid, cron: '*/1 * * * *', interval_seconds: null, kind: 'cron', prompt: 'P',
        acceptance: '', enabled: 1, last_run_at: null, next_run_at: due,
        owner_kind: action === 'routine' ? 'routine' : action === 'prompt' ? 'generic' : 'project',
        owner_id: action === 'routine' ? posId : action === 'prompt' ? '' : pid,
        routine_id: '', action_kind: action, name: '', title: '', description: '', command: '',
        position_id: '', priority: 0, timezone: 'Asia/Shanghai', created_by: '', dedupe_key: '',
        ...over,
      };
      const keys = Object.keys(base);
      db.prepare(`INSERT INTO wa_schedules (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
        .run(...keys.map((k) => base[k] as never));
    };

    // D1 project_task
    insertRow('s-ptask', 'project_task', { title: '项目题', description: '项目描述', priority: 5, dedupe_key: 'project:p-act:ptask' });
    let r = trigger.scanOnce(now0);
    ok(r.fired === 1 && r.taskIds.length === 1, 'D1 project_task 到点促发 fired=1 且回 taskId', JSON.stringify({ fired: r.fired, tasks: r.taskIds }));
    const tRow = db.prepare('SELECT * FROM wa_tasks WHERE id = ?').get(r.taskIds[0]) as Record<string, unknown>;
    eq([tRow.source, tRow.title, tRow.description, tRow.priority, tRow.position_id, tRow.status],
      ['cron', '项目题', '项目描述', 5, posId, 'pending'], 'D2 任务行形状（source=cron/模板/派生岗位）');
    const tCtx = JSON.parse(String(tRow.context_json ?? '{}')) as Record<string, unknown>;
    eq([tCtx.source, tCtx.cron_triggered, tCtx.schedule_id, tCtx.position_source], ['cron', true, 's-ptask', 'derived'], 'D3 context_json 含 source/cron_triggered/schedule_id/派生岗位');
    eq(enqueued.length, 1, 'D4 入队 ai-task 一次');
    ok(enqueued[0]?.type === 'ai-task' && enqueued[0]?.payload.source === 'cron' && enqueued[0]?.payload.taskId === r.taskIds[0], 'D5 入队载荷 source=cron + taskId', JSON.stringify(enqueued[0]));
    const run1 = db.prepare("SELECT schedule_id, routine_id, task_id, period_key, status FROM wa_schedule_runs WHERE schedule_id='s-ptask'").get() as Record<string, unknown>;
    eq([run1.task_id, run1.status], [r.taskIds[0], 'created'], 'D6 project_task 运行账 status=created 且带 task_id');
    const after1 = db.prepare("SELECT last_run_at, next_run_at FROM wa_schedules WHERE id='s-ptask'").get() as { last_run_at: string; next_run_at: string };
    ok(after1.last_run_at === now0.toISOString() && after1.next_run_at > now0.toISOString(), 'D7 写回 last_run_at 并推进 next_run_at', JSON.stringify(after1));

    // D2 project_command
    insertRow('s-pcmd', 'project_command', { command: 'echo hi', dedupe_key: 'project:p-act:pcmd' });
    const tasksBefore = (db.prepare('SELECT COUNT(*) AS c FROM wa_tasks').get() as { c: number }).c;
    r = trigger.scanOnce(now0);
    eq([r.fired, r.taskIds.length], [1, 0], 'D8 project_command 触发 fired=1 不落任务行');
    eq((db.prepare('SELECT COUNT(*) AS c FROM wa_tasks').get() as { c: number }).c, tasksBefore, 'D9 任务行数不变（命令动作不建任务）');
    ok(cmdCalls.length === 1 && cmdCalls[0]?.command === 'echo hi' && cmdCalls[0]?.projectId === pid, 'D10 命令回调收到 projectId/command', JSON.stringify(cmdCalls[0]));
    await Promise.resolve();
    await Promise.resolve();
    const run2 = db.prepare("SELECT status, reason FROM wa_schedule_runs WHERE schedule_id='s-pcmd'").get() as { status: string; reason: string };
    eq(run2.status, 'completed', 'D11 命令完成后运行账 status=completed');

    // D3 project_resume
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, source, context_json) VALUES ('paused-1', ?, '暂停的cron任务', 'paused', 'cron', '{}')").run(pid);
    insertRow('s-pres', 'project_resume', { dedupe_key: 'project:p-act:pres' });
    r = trigger.scanOnce(now0);
    ok(r.fired === 1 && r.taskIds[0] === 'paused-1', 'D12 project_resume 恢复 paused source=cron 任务并回 taskId', JSON.stringify(r.taskIds));
    eq((db.prepare("SELECT status FROM wa_tasks WHERE id='paused-1'").get() as { status: string }).status, 'pending', 'D13 暂停任务已翻 pending');
    ok(emitted.some((e) => e.taskId === 'paused-1' && e.newStatus === 'pending'), 'D14 发 task.status_changed 事件');

    // D4 routine（经统一扫描器触发）
    const created = createRoutine(db as never, {
      position_id: posId, project_id: pid, name: '扫描例行', cron: '0 9 * * *',
      timezone: 'Asia/Shanghai', title: '扫描例行任务', description: '由统一扫描器触发',
    });
    ok(created.ok, 'D15 创建例行成功', created.reason);
    const rid = created.id;
    db.prepare("UPDATE wa_schedules SET next_run_at = ? WHERE routine_id = ?").run(due, rid);
    const fireAt = new Date('2026-12-15T10:00:00.000Z');
    r = trigger.scanOnce(fireAt);
    ok(r.fired === 1 && r.taskIds.length === 1, 'D16 routine 到点经扫描器触发 fired=1', JSON.stringify({ fired: r.fired, tasks: r.taskIds }));
    const rt = db.prepare('SELECT id, source, position_id, context_json, title, description FROM wa_tasks WHERE id = ?').get(r.taskIds[0]) as Record<string, unknown>;
    eq([rt.source, rt.position_id, rt.title, rt.description], ['routine', posId, '扫描例行任务', '由统一扫描器触发'], 'D17 routine 任务行形状');
    const rtCtx = JSON.parse(String(rt.context_json ?? '{}')) as Record<string, unknown>;
    eq([rtCtx.source, rtCtx.routine_id, rtCtx.routine_name], ['routine', rid, '扫描例行'], 'D18 routine 任务上下文保留 routine 四键');
    ok(enqueued.some((e) => e.payload.source === 'routine' && e.payload.taskId === rt.id), 'D19 routine 入队 source=routine');
    const routineRun = db.prepare('SELECT routine_id, task_id, status FROM wa_schedule_runs WHERE routine_id = ?').get(rid) as Record<string, unknown>;
    eq([routineRun.task_id, routineRun.status], [rt.id, 'created'], 'D20 routine 运行账写统一表');

    // 下一期（上一单仍在跑）⇒ 跳过并留痕 skipped（先停用其它计划，隔离本轮只看到例行结果）
    db.prepare("UPDATE wa_schedules SET enabled = 0 WHERE owner_kind <> 'routine'").run();
    const nextSlot = new Date('2026-12-16T09:00:00.000Z').toISOString();
    db.prepare("UPDATE wa_schedules SET next_run_at = ? WHERE routine_id = ?").run(nextSlot, rid);
    r = trigger.scanOnce(new Date('2026-12-16T09:00:01.000Z'));
    eq([r.fired, r.skipped], [0, 1], 'D21 routine 上一单在跑 ⇒ skipped=1');
    const skippedRun = db.prepare("SELECT status, reason FROM wa_schedule_runs WHERE routine_id = ? AND status='skipped'").get(rid) as { status?: string; reason?: string } | undefined;
    ok(skippedRun?.reason === 'previous_run_open', 'D22 跳过留痕带 previous_run_open', JSON.stringify(skippedRun));
    db.prepare("UPDATE wa_tasks SET status='completed' WHERE id = ?").run(rt.id);
    eq(updateRoutineRunForTask(db as never, String(rt.id), 'completed'), 1, 'D23 终态回填 0→1');
    eq(updateRoutineRunForTask(db as never, String(rt.id), 'failed'), 0, 'D24 已结行不重复回填');

    // D5 通用 prompt 计划仍可用
    const gen = createSchedule(db as never, { prompt: '通用计划活', kind: 'interval', intervalSeconds: 60, projectId: pid }, { now: now0 });
    db.prepare("UPDATE wa_schedules SET next_run_at = ? WHERE id = ?").run(due, gen.id);
    r = trigger.scanOnce(now0);
    ok(r.fired === 1 && r.taskIds.length >= 1, 'D25 原通用 prompt 计划仍到点落行', JSON.stringify({ fired: r.fired, skipped: r.skipped }));
    const genRun = db.prepare("SELECT task_id, status FROM wa_schedule_runs WHERE schedule_id = ?").get(gen.id) as Record<string, unknown>;
    ok(!!genRun.task_id && genRun.status === 'created', 'D26 通用计划运行账也写统一表');
  } finally { close(); }
}

function sectionE(): void {
  console.log('\n【E】岗位例行适配层（全读写统一表；旧表零写入）');
  const { db, close } = mkdb();
  try {
    const { posId, pid } = seedPositionProject(db, 'p-rt');
    const created = createRoutine(db as never, {
      position_id: posId, project_id: pid, name: '多表达式例行', cron: '0 9 * * *\n30 10 * * *',
      timezone: 'Asia/Shanghai', title: '多表达式标题', description: '描述', acceptance_criteria: '验收', priority: 4,
    });
    ok(created.ok, 'E1 多表达式例行创建成功', created.reason);
    const rid = created.id;
    const rows = db.prepare("SELECT id, cron, owner_kind, routine_id, timezone, priority, enabled FROM wa_schedules WHERE routine_id = ? ORDER BY dedupe_key").all(rid) as Array<Record<string, unknown>>;
    eq(rows.length, 2, 'E2 两条表达式各落一行');
    eq([rows[0]?.owner_kind, rows[0]?.routine_id, rows[0]?.timezone, rows[0]?.priority], ['routine', rid, 'Asia/Shanghai', 4], 'E3 统一行归属/时区/优先级正确');
    ok(rows[0]?.id === rid, 'E4 首行 id = routineId（兼容旧 id 语义）');
    const got = getRoutine(db as never, rid);
    eq([got?.cron, got?.name, got?.title, got?.description, got?.acceptance_criteria], ['0 9 * * *\n30 10 * * *', '多表达式例行', '多表达式标题', '描述', '验收'], 'E5 getRoutine 聚合回原形状（cron 以换行拼接）');
    const listed = listRoutines(db as never, { positionId: posId, projectId: pid });
    eq(listed.length, 1, 'E6 listRoutines 同一例行只回一行');
    eq(countPositionRoutines(db as never), 1, 'E7 容量计数按 routine_id 去重（多表达式仍 1 条）');
    eq((db.prepare('SELECT COUNT(*) AS c FROM wa_position_routines').get() as { c: number }).c, 0, 'E8 旧表零写入（统一表为唯一真源）');

    // 同名拒
    const dup = createRoutine(db as never, { position_id: posId, project_id: pid, name: '多表达式例行', cron: '0 11 * * *', title: '重复' });
    eq([dup.ok, dup.reason], [false, 'duplicate_name'], 'E9 同岗位同项目同名 ⇒ duplicate_name');
    // 非法 cron 拒
    const bad = createRoutine(db as never, { position_id: posId, project_id: pid, name: '坏 cron', cron: '99 * * * *', title: '坏' });
    eq([bad.ok, bad.reason], [false, 'invalid_cron'], 'E10 非法 cron ⇒ invalid_cron');

    // 更新为单表达式：旧 2 行清掉、新 1 行
    const upd = updateRoutine(db as never, rid, { cron: '0 12 * * *', title: '更新后的标题', priority: 9 });
    ok(upd.ok, 'E11 updateRoutine 成功', upd.reason);
    const rows2 = db.prepare("SELECT id, cron, title, priority FROM wa_schedules WHERE routine_id = ?").all(rid) as Array<Record<string, unknown>>;
    eq(rows2.length, 1, 'E12 更新后统一行 1 条');
    eq([rows2[0]?.cron, rows2[0]?.title, rows2[0]?.priority], ['0 12 * * *', '更新后的标题', 9], 'E13 更新字段生效');

    // 看板：due_next 来自统一例例行；runs 写在统一表
    const board = routineBoard(db as never, { positionId: posId, projectId: pid });
    ok(board.due_next.some((r) => r.routine_id === rid && r.name === '多表达式例行'), 'E14 routineBoard due_next 读统一例行');
    const del = deleteRoutine(db as never, rid);
    eq(del, true, 'E15 deleteRoutine 删统一行');
    eq(countPositionRoutines(db as never), 0, 'E16 删除后容量计数归 0');
    eq(getRoutine(db as never, rid), null, 'E17 删除后 getRoutine 为 null');
  } finally { close(); }
}

function sectionF(): void {
  console.log('\n【F】静态接线（单触发引擎 + 旧双注册撤除 + 迁移/同步接线）');
  const mainSrc = readCode(`${A}/src/main/index.ts`);
  const triggerSrc = read(`${A}/src/main/core/schedule-trigger.ts`);
  const syncSrc = read(`${A}/src/main/core/schedule-sync.ts`);
  const projectIpc = readCode(`${A}/src/main/ipc/project.ipc.ts`);
  const positionsIpc = readCode(`${A}/src/main/ipc/positions.ipc.ts`);
  const dbSrc = readCode(`${A}/src/main/database.ts`);
  const storeSrc = readCode(`${A}/src/main/core/schedule-store.ts`);
  ok(!mainSrc.includes('registerCronJob(') && !mainSrc.includes('registerRoutineJob('), 'F1 主进程无 node-cron 双注册（registerCronJob/registerRoutineJob）');
  eq((mainSrc.match(/createScheduleTrigger\(/g) ?? []).length, 1, 'F2 主进程恰一处 createScheduleTrigger（单扫描器）');
  ok(mainSrc.includes('runProjectCommand') && mainSrc.includes('resolveProjectPosition') && mainSrc.includes('enqueueJob('), 'F3 主进程注入统一动作依赖（project_command/position/enqueue）');
  ok(triggerSrc.includes('统一调度') && triggerSrc.includes('唯一触发器') && triggerSrc.includes('project_task') && triggerSrc.includes('project_command') && triggerSrc.includes('project_resume') && triggerSrc.includes('routine'), 'F4 触发器分派覆盖全部 5 种 action_kind');
  ok(syncSrc.includes('syncProjectCronSchedules') && syncSrc.includes('migrateLegacySchedules') && syncSrc.includes('唯一计划真源'), 'F5 统一同步/迁移模块在位');
  ok(projectIpc.includes('syncProjectCronSchedules('), 'F6 project.ipc 直调统一同步');
  ok(!positionsIpc.includes("from 'node-cron'") && positionsIpc.includes('parseCron('), 'F7 positions.ipc 改用 parseCron（去 node-cron）');
  ok(dbSrc.includes('migrateLegacySchedules(') && dbSrc.includes('WA_SCHEDULES_DDL'), 'F8 database.ts 接入统一迁移与表 DDL');
  ok(storeSrc.includes('owner_kind') && storeSrc.includes("'routine'") && storeSrc.includes('.project'), 'F9 schedule-store 视图覆盖三类 owner_kind');
  ok(storeSrc.includes('请在项目或岗位页面管理'), 'F10 schedule-store 拒绝非 generic 行的 toggle/delete');
  // 运行账索引在迁移 ensure 中创建
  ok(syncSrc.includes('idx_wa_schedule_runs_period_unique') && syncSrc.includes('idx_wa_schedule_runs_routine_period_unique'), 'F11 运行账唯一索引在 ensure 中幂等创建');
}

async function main(): Promise<void> {
  console.log('== zx_20261215_4 S2: M-06 定时调度统一（单表/单引擎/单运行账）==');
  sectionA();
  sectionB();
  sectionC();
  await sectionD();
  sectionE();
  sectionF();
  console.log(`\n[rr_zx_20261215_4_s2] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
