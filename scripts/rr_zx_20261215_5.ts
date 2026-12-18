/**
 * zx_20261215_5 受控回归：新建任务弹窗接入「定时 / 延时执行」（一次性 once + 周期 cron/interval）。
 *
 * 覆盖（全部直跑真实现）：
 *   A once 校验：缺/坏 runAt 拒；合法归一 ISO；无 kind 但给 runAt 推 once。
 *   B store 一次性计划：过期拒建；建后 kind=once、next_run_at=runAt，携带 title/description/priority/position_id；toggle 一次性的启用护栏。
 *   C 统一触发：once 到点只落一次普通任务（title/description/priority/acceptance/position 与计划一致）、
 *     触发后 enabled=0/next_run_at=NULL、第二轮不重复；失败退 60s 重试窗口，恢复后成功并停用；
 *     旧「仅 prompt」通用计划行为不变（description=prompt、priority=0、position 空）。
 *   D 静态接线：TasksPage 有「定时执行」勾选 + once/interval/cron 三形态 + 走 schedulesApi.create（非 task:create）；
 *     schedule-store/trigger/SchedulesPage 含 once 语义。
 */
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import {
  ScheduleInputError,
  createSchedule,
  listSchedules,
  toggleSchedule,
  updateSchedule,
  validateScheduleDraft,
} from '../apps/worker-ant-desktop/src/main/core/schedule-store.js';
import { createScheduleTrigger } from '../apps/worker-ant-desktop/src/main/core/schedule-trigger.js';
import { SCHEDULE_RETRY_WINDOW_MS } from '../apps/worker-ant-desktop/src/main/core/schedule-trigger.js';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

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
  const dir = fs.mkdtempSync(path.join(ROOT, 'data', `tmp_s15_5_${++seq}_`));
  const db = initDatabase(dir);
  db.prepare("INSERT INTO wa_projects (id, name, status, working_dir) VALUES ('p1', '任务表单定时项目', 'active', ?)").run(ROOT);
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

function sectionA(): void {
  console.log('\n【A】once 校验（validateScheduleDraft）');
  const miss = validateScheduleDraft({ prompt: '干活', kind: 'once' });
  eq(miss.ok, false, 'A1 kind=once 缺 runAt ⇒ 非法');
  const bad = validateScheduleDraft({ prompt: '干活', kind: 'once', runAt: '不是时间' });
  eq(bad.ok, false, 'A2 kind=once 坏时间 ⇒ 非法');
  const inferred = validateScheduleDraft({ prompt: '干活', runAt: '2026-12-16T01:00:00.000Z' } as never);
  ok(inferred.ok && inferred.kind === 'once' && inferred.runAt === '2026-12-16T01:00:00.000Z', 'A3 无 kind 但给 runAt ⇒ 推 once 且归一 ISO', JSON.stringify(inferred));
  const cronOk = validateScheduleDraft({ prompt: '干活', kind: 'cron', cron: '0 9 * * *' });
  ok(cronOk.ok && cronOk.kind === 'cron', 'A4 cron 形态不受影响');
  const intOk = validateScheduleDraft({ prompt: '干活', kind: 'interval', intervalSeconds: 60 });
  ok(intOk.ok && intOk.kind === 'interval', 'A5 interval 形态不受影响');
}

function sectionB(): void {
  console.log('\n【B】createSchedule once（过期拒建 / 字段携带 / toggle 护栏）');
  const { db, close } = mkdb();
  try {
    const posId = (db.prepare('SELECT id FROM wa_positions ORDER BY id LIMIT 1').get() as { id: string }).id;
    const t0 = new Date('2026-12-15T10:00:00.000Z');
    let threw: unknown = null;
    try {
      createSchedule(db as never, {
        prompt: '过去的时间', title: '过去时间', kind: 'once', runAt: '2026-12-15T09:59:00.000Z',
      }, { now: t0 });
    } catch (e) { threw = e; }
    ok(threw instanceof ScheduleInputError, 'B1 一次性执行时间早于/等于 now ⇒ 抛 ScheduleInputError', String((threw as Error)?.message ?? threw));
    eq((db.prepare("SELECT COUNT(*) AS c FROM wa_schedules WHERE kind='once'").get() as { c: number }).c, 0, 'B2 过期请求不落行');

    const runAt = '2026-12-15T10:05:00.000Z';
    const view = createSchedule(db as never, {
      prompt: '表单标题', title: '表单标题', description: '表单描述详细内容', acceptance: '验收点一',
      priority: 2, positionId: posId, kind: 'once', runAt,
    }, { now: t0 });
    ok(view.kind === 'once' && view.cron === '' && view.interval_seconds === null, 'B3 视图 kind=once（cron 空/interval null）', JSON.stringify({ kind: view.kind, cron: view.cron, int: view.interval_seconds }));
    eq([view.title, view.description, view.acceptance, view.priority, view.position_id, view.prompt],
      ['表单标题', '表单描述详细内容', '验收点一', 2, posId, '表单标题'], 'B4 计划携带 title/description/acceptance/priority/position_id/prompt');
    eq(view.next_run_at, runAt, 'B5 next_run_at = runAt');
    eq(view.enabled, 1, 'B6 默认启用');

    // toggle：停用保留 next_run_at；未来时刻可再启用；已过期/已执行拒启用
    const off = toggleSchedule(db as never, view.id, false, { now: t0 })!;
    eq([off.enabled, off.next_run_at], [0, runAt], 'B7 停用保留 next_run_at');
    const on = toggleSchedule(db as never, view.id, true, { now: t0 })!;
    eq([on.enabled, on.next_run_at], [1, runAt], 'B8 未来时刻可再启用');
    toggleSchedule(db as never, view.id, false, { now: t0 });
    // 把 next_run_at 改成过去，再启用应拒
    db.prepare('UPDATE wa_schedules SET next_run_at = ? WHERE id = ?').run('2026-12-15T09:59:00.000Z', view.id);
    let pastErr = '';
    try { toggleSchedule(db as never, view.id, true, { now: t0 }); } catch (e) { pastErr = (e as Error).message; }
    ok(/一次性定时时间已过/.test(pastErr), 'B9 过期的一次性计划再次启用被拒', pastErr);
    // 已执行（enabled=0, next_run_at=NULL）不可再启用
    db.prepare('UPDATE wa_schedules SET next_run_at = NULL, enabled = 0 WHERE id = ?').run(view.id);
    let doneErr = '';
    try { toggleSchedule(db as never, view.id, true, { now: t0 }); } catch (e) { doneErr = (e as Error).message; }
    ok(/已执行/.test(doneErr), 'B10 已执行的一次性计划不可再启用', doneErr);
    const listed = listSchedules(db as never).find((s) => s.id === view.id)!;
    eq(listed.kind, 'once', 'B11 listSchedules 回 once');

    // 已执行的一次性计划重排：updateSchedule 给未来 runAt + now ⇒ 默认重新启用
    db.prepare('UPDATE wa_schedules SET next_run_at = NULL, enabled = 0 WHERE id = ?').run(view.id);
    const newAt = '2026-12-15T10:30:00.000Z';
    const re = updateSchedule(db as never, view.id, { kind: 'once', runAt: newAt }, { now: t0 })!;
    eq([re.kind, re.enabled, re.next_run_at], ['once', 1, newAt], 'B12 一次性已执行后可重排（默认重新启用）');
    // 更新为周期 cron + 任务字段
    const updCron = updateSchedule(db as never, view.id, {
      kind: 'cron', cron: '0 8 * * *', title: '新标题', description: '新描述', acceptance: '新验收', priority: 3, positionId: posId,
    }, { now: t0 })!;
    eq([updCron.kind, updCron.cron, updCron.title, updCron.description, updCron.acceptance, updCron.priority, updCron.position_id],
      ['cron', '0 8 * * *', '新标题', '新描述', '新验收', 3, posId], 'B13 updateSchedule 改周期与任务字段');
    eq(updCron.next_run_at, '2026-12-16T00:00:00.000Z', 'B14 改 cron 后重算 next_run_at');
    // 非法输入与过期 once
    let updErr = '';
    try { updateSchedule(db as never, view.id, { kind: 'once', runAt: '2026-12-15T09:00:00.000Z' }, { now: t0 }); } catch (e) { updErr = (e as Error).message; }
    ok(/晚于当前时间/.test(updErr), 'B15 updateSchedule 过期 once 被拒', updErr);
    // 非 generic 行拒改
    db.prepare(`INSERT INTO wa_schedules (id, project_id, cron, interval_seconds, kind, prompt, acceptance, enabled, next_run_at,
      owner_kind, owner_id, routine_id, action_kind, timezone) VALUES ('proj-plan','p1','*/5 * * * *',NULL,'cron','项目计划','',1,?, 'project','p1','','project_task','Asia/Shanghai')`).run('2026-12-15T10:05:00.000Z');
    let projErr = '';
    try { updateSchedule(db as never, 'proj-plan', { prompt: '改' }, { now: t0 }); } catch (e) { projErr = (e as Error).message; }
    ok(/请在项目或岗位页面管理/.test(projErr), 'B16 非 generic 计划 updateSchedule 被拒', projErr);
    eq(updateSchedule(db as never, 'not-exist', { prompt: 'x' }), null, 'B17 不存在的 id 回 null');
    // 重新启用已执行/过期 once 的护栏不因 update 而放松
    db.prepare("UPDATE wa_schedules SET kind = 'once', cron = '', next_run_at = NULL, enabled = 0 WHERE id = ?").run(view.id);
    let past2 = '';
    try { toggleSchedule(db as never, view.id, true, { now: t0 }); } catch (e) { past2 = (e as Error).message; }
    ok(/一次性定时计划已执行/.test(past2), 'B18 toggle 护栏仍在（已执行 once 不可直接启）');
  } finally { close(); }
}

function sectionC(): void {
  console.log('\n【C】统一触发：once 到点只落一次任务 + 字段一致 + 失败重试 + 旧 prompt 不回归');
  const { db, close } = mkdb();
  try {
    const posId = (db.prepare('SELECT id FROM wa_positions ORDER BY id LIMIT 1').get() as { id: string }).id;
    const t0 = new Date('2026-12-15T10:00:00.000Z');
    const runAt = new Date('2026-12-15T10:05:00.000Z');
    const plan = createSchedule(db as never, {
      prompt: '表单标题', title: '表单标题', description: '表单描述详细内容', acceptance: '验收点一',
      priority: 2, positionId: posId, kind: 'once', runAt: runAt.toISOString(),
    }, { now: t0 });
    const trigger = createScheduleTrigger({ db: db as never });
    eq(trigger.scanOnce(t0).fired, 0, 'C1 未到点不触发');
    const r1 = trigger.scanOnce(new Date(runAt.getTime() + 1000));
    ok(r1.fired === 1 && r1.taskIds.length === 1, 'C2 到点 once 触发一次并落任务', JSON.stringify({ fired: r1.fired, tasks: r1.taskIds }));
    const task = db.prepare('SELECT * FROM wa_tasks WHERE id = ?').get(r1.taskIds[0]) as Record<string, unknown>;
    eq([task.title, task.description, task.acceptance_criteria, task.priority, task.position_id, task.source, task.status],
      ['表单标题', '表单描述详细内容', '验收点一', 2, posId, 'cron', 'pending'], 'C3 任务字段与计划一致（title/description/acceptance/priority/position/source）');
    const ctx = JSON.parse(String(task.context_json ?? '{}')) as Record<string, unknown>;
    eq([ctx.cron, ctx.schedule_id], [true, plan.id], 'C4 context_json 记 cron:true + schedule_id');
    const after = db.prepare('SELECT enabled, next_run_at, last_run_at FROM wa_schedules WHERE id = ?').get(plan.id) as Record<string, unknown>;
    eq([after.enabled, after.next_run_at], [0, null], 'C5 一次性触发后停用且 next_run_at 置 NULL');
    ok(typeof after.last_run_at === 'string' && String(after.last_run_at).startsWith('2026-12-15T10:05:01'), 'C6 last_run_at 写回促发时刻', String(after.last_run_at));
    const runRow = db.prepare('SELECT task_id, status FROM wa_schedule_runs WHERE schedule_id = ?').get(plan.id) as { task_id?: string; status?: string } | undefined;
    ok(runRow?.task_id === r1.taskIds[0] && runRow?.status === 'created', 'C7 统一运行账记 created + task_id', JSON.stringify(runRow));
    const r2 = trigger.scanOnce(new Date('2026-12-15T11:00:00.000Z'));
    eq([r2.due, r2.fired], [0, 0], 'C8 一次性计划之后不再触发（停用+next_run_at NULL）');
    eq((db.prepare("SELECT COUNT(*) AS c FROM wa_tasks WHERE source='cron'").get() as { c: number }).c, 1, 'C9 仅 1 条 cron 任务行（无重复）');

    // 失败重试：落行失败退 60s 重试窗口；恢复后成功并停用
    const plan2 = createSchedule(db as never, {
      prompt: '重试标题', title: '重试标题', description: '重试描述', priority: 1, kind: 'once',
      runAt: new Date('2026-12-15T10:10:00.000Z').toISOString(),
    }, { now: t0 });
    db.prepare('ALTER TABLE wa_tasks RENAME TO wa_tasks_offline').run();
    const rf = trigger.scanOnce(new Date('2026-12-15T10:10:01.000Z'));
    eq([rf.fired, rf.failed], [0, 1], 'C10 落行失败：fired=0 failed=1');
    const mid = db.prepare('SELECT enabled, next_run_at FROM wa_schedules WHERE id = ?').get(plan2.id) as { enabled: number; next_run_at: string | null };
    // 精确值：now=10:10:01Z + 60s 重试窗口
    eq(mid.next_run_at, new Date(new Date('2026-12-15T10:10:01.000Z').getTime() + SCHEDULE_RETRY_WINDOW_MS).toISOString(),
      'C11 失败保留 enabled=1 且 next_run_at 退 60s 重试窗口');
    ok(mid.enabled === 1 && !!mid.next_run_at && new Date(String(mid.next_run_at)).getTime() > new Date('2026-12-15T10:10:01.000Z').getTime(),
      'C11b 失败后仍在启用态且排到未来重试窗口', JSON.stringify(mid));
    db.prepare('ALTER TABLE wa_tasks_offline RENAME TO wa_tasks').run();
    const retryAt = new Date(String(mid.next_run_at));
    const rr = trigger.scanOnce(new Date(retryAt.getTime() + 1000));
    ok(rr.fired === 1 && rr.taskIds.length === 1, 'C12 重试窗口到点后成功落行一次', JSON.stringify({ fired: rr.fired, failed: rr.failed }));
    const after2 = db.prepare('SELECT enabled, next_run_at FROM wa_schedules WHERE id = ?').get(plan2.id) as Record<string, unknown>;
    eq([after2.enabled, after2.next_run_at], [0, null], 'C13 重试成功后停用并清 next_run_at');

    // 旧「仅 prompt」通用计划：任务 description=prompt、priority=0、position_id 空（零回归）
    const oldPlan = createSchedule(db as never, {
      prompt: '旧提示词行为', kind: 'interval', intervalSeconds: 60,
    }, { now: t0 });
    db.prepare('UPDATE wa_schedules SET next_run_at = ? WHERE id = ?').run(t0.toISOString(), oldPlan.id);
    const ro = trigger.scanOnce(new Date(t0.getTime() + 1000));
    ok(ro.fired === 1 && ro.taskIds.length === 1, 'C14 旧 prompt 计划仍正常触发');
    const oldTask = db.prepare('SELECT title, description, priority, position_id FROM wa_tasks WHERE id = ?').get(ro.taskIds[0]) as Record<string, unknown>;
    eq([oldTask.description, oldTask.priority, oldTask.position_id], ['旧提示词行为', 0, ''], 'C15 旧 prompt 任务形状不变（description=prompt / priority=0 / position 空）');
    ok(typeof oldTask.title === 'string' && String(oldTask.title).length > 0, 'C16 旧 prompt 标题仍由 prompt 派生', String(oldTask.title));
  } finally { close(); }
}

function sectionD(): void {
  console.log('\n【D】静态接线（TasksPage 定时选项 + 统一引擎 once）');
  const tasksSrc = readCode(`${A}/renderer/src/pages/TasksPage.tsx`);
  const storeSrc = readCode(`${A}/src/main/core/schedule-store.ts`);
  const triggerSrc = readCode(`${A}/src/main/core/schedule-trigger.ts`);
  const pageSrc = readCode(`${A}/renderer/src/pages/SchedulesPage.tsx`);
  ok(tasksSrc.includes('定时执行（到点自动创建任务，不立即执行）'), 'D1 TasksPage 有「定时执行」勾选入口');
  const fieldsSrc = readCode(`${A}/renderer/src/components/schedule/ScheduleFields.tsx`);
  ok(tasksSrc.includes('ScheduleKindFields') && pageSrc.includes('ScheduleKindFields') &&
    tasksSrc.includes('TaskPrioritySelect') && pageSrc.includes('TaskPrioritySelect') &&
    fieldsSrc.includes('一次性定时') && fieldsSrc.includes('每隔几分钟') && fieldsSrc.includes('按周期重复'),
    'D2 三形态选项在位且三处表单共用 ScheduleKindFields/TaskPrioritySelect（zx_20261216_3 中文同步控件）');
  ok(!tasksSrc.includes('datetime-local') && !pageSrc.includes('datetime-local') &&
    fieldsSrc.includes('OnceDateTimePicker') && fieldsSrc.includes('MultiSelectDropdown') && fieldsSrc.includes('CronBuilder'),
    'D2b 不再使用 datetime-local/裸 cron 输入：改中文年月日时分下拉 + 多选周期构建器');
  ok(tasksSrc.includes('schedules as schedulesApi') && /schedulesApi\.create\(/.test(tasksSrc), 'D3 定时模式走 schedulesApi.create（schedule:create 统一写计划）');
  ok(tasksSrc.includes("kind: 'once'") && tasksSrc.includes('runAt:') && tasksSrc.includes('保存定时计划'), 'D4 一次性走 kind=once + runAt，按钮文案切换「保存定时计划」');
  ok(tasksSrc.includes('tasksApi.create('), 'D5 立即创建路径仍保留（不勾定时行为不变）');
  ok(tasksSrc.includes('父任务 / 关联方案 / 附件 / 契约三项不随计划保存'), 'D6 定时模式显式告知不支持字段（不静默丢失）');
  ok(tasksSrc.includes('disabled={schedEnabled}'), 'D7 定时模式下父任务/关联方案/契约/附件控件被禁用');
  ok(storeSrc.includes("'once'") && storeSrc.includes('runAt') && storeSrc.includes('一次性定时执行时间需晚于当前时间'), 'D8 schedule-store 支持 once + 过期拒建');
  ok(triggerSrc.includes("row.kind === 'once'") && triggerSrc.includes('enabled = 0') && triggerSrc.includes('next_run_at = NULL'), 'D9 schedule-trigger 有 once 一次触发分支（触发后停用并清 next_run_at）');
  ok(pageSrc.includes("s.kind === 'once'"), 'D10 SchedulesPage 展示一次性计划');
  ok(tasksSrc.includes('openEditTask') && tasksSrc.includes('定时计划（调整触发设置）') && tasksSrc.includes('定时执行（到点按本任务内容再创建一条新任务）'),
    'D11 编辑任务弹窗可调整/新增定时计划（关联会话/无关联都说明）');
  ok(tasksSrc.includes('schedulesApi.update(') && tasksSrc.includes('schedulesApi.remove('), 'D12 编辑任务可更新或取消关联定时计划');
  ok(tasksSrc.includes('该任务由「') && tasksSrc.includes('定时计划产生'), 'D13 项目/岗位例行产生的任务只读提示不越权改');
  ok(tasksSrc.includes('schedule_id'), 'D14 Task 类型取 task:list.schedule_id');
  // SchedulesPage 可编辑（含 once）
  ok(pageSrc.includes('编辑定时计划') && pageSrc.includes('ScheduleKindFields') && pageSrc.includes('scheduleIpc.update('), 'D15 SchedulesPage 可编辑通用计划（共享触发组件支持一次性/周期）');
  // IPC/preload/lib/store 更新通道
  const ipcSrc = readCode(`${A}/src/main/ipc/schedule.ipc.ts`);
  const preloadSrc = readCode(`${A}/src/preload/index.ts`);
  const libSrc = readCode(`${A}/renderer/src/lib/ipc.ts`);
  const listIpcSrc = readCode(`${A}/src/main/ipc/project.ipc.ts`);
  ok(ipcSrc.includes("'schedule:update'") && preloadSrc.includes("'schedule:update'") && libSrc.includes("'schedule:update'"), 'D16 schedule:update 四层接线齐全（main IPC / preload / renderer lib）');
  ok(storeSrc.includes('export function updateSchedule'), 'D17 schedule-store 导出 updateSchedule');
  ok(listIpcSrc.includes('AS schedule_id') && listIpcSrc.includes("$.schedule_id"), 'D18 task:list 回 schedule_id 供编辑关联');
}

function main(): void {
  checkBuildPins(ok);
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  console.log(`\n[rr_zx_20261215_5] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
