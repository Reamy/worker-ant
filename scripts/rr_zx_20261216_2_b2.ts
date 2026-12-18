/**
 * zx_20261216_2 B2 受控回归：M-29/M-30/M-31 定时任务全链路可见/可编辑/可回链。
 *
 * 覆盖（直跑真实现 + 真 initDatabase 建表）：
 *   A store：ScheduleView 派生 project_name/position_name；updateSchedule 可改 title/description/priority/positionId/projectId；
 *     不存在的 projectId 拒改；非 generic 拒改。
 *   B trigger/link：更新后的计划到点落任务，逐字段继承 project_id/title/description/priority/position_id/acceptance，
 *     context_json 记 {cron:true,schedule_id}；listSchedules().last_task 指回该任务。
 *   C 静态接线：SchedulesPage 全字段显示/编辑 + 项目/岗位下拉；TasksPage 列定时计划区块 + 调整/启停 + 任务行定时计划回链。
 */
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import {
  ScheduleInputError,
  createSchedule,
  listSchedules,
  updateSchedule,
  getSchedule,
} from '../apps/worker-ant-desktop/src/main/core/schedule-store.js';
import { createScheduleTrigger } from '../apps/worker-ant-desktop/src/main/core/schedule-trigger.js';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const readCode = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

let seq = 0;
function mkdb(): { db: ReturnType<typeof initDatabase>; close: () => void } {
  const dir = fs.mkdtempSync(path.join(ROOT, 'data', `tmp_s16_2_b2_${++seq}_`));
  const db = initDatabase(dir);
  db.prepare("INSERT INTO wa_projects (id, name, status, working_dir) VALUES ('p1', 'A股智能投资顾问', 'active', ?)").run(ROOT);
  db.prepare("INSERT INTO wa_projects (id, name, status, working_dir) VALUES ('p2', '怡寿里', 'active', ?)").run(ROOT);
  // wa_positions 由 initDatabase 种子化（pos_finance='财务' / pos_analyst='分析师'），这里不再重复插入。
  return {
    db,
    close: () => {
      try { db.prepare('PRAGMA foreign_keys = OFF').run(); } catch { /* ignore */ }
      try { db.close(); } catch { /* ignore */ }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

function sectionA(): void {
  console.log('\n【A】ScheduleView 派生名 + updateSchedule 全字段（含 projectId）');
  const { db, close } = mkdb();
  try {
    const t0 = new Date('2026-12-16T07:00:00.000Z');
    const plan = createSchedule(db as never, {
      prompt: 'AI领域震荡环境下的投资分析',
      title: 'AI领域震荡环境下的投资分析',
      description: '基于 tickflow 数据与 DSA 持仓生成买卖建议',
      acceptance: '1、过滤科创板；2、给买入价与数量',
      priority: 3,
      positionId: 'pos_finance',
      projectId: 'p1',
      kind: 'cron',
      cron: '40 9 * * 1-5',
    }, { now: t0 });
    eq([plan.project_id, plan.project_name, plan.position_id, plan.position_name],
      ['p1', 'A股智能投资顾问', 'pos_finance', '财务'], 'A1 ScheduleView 带回项目名/岗位名（M-30 列表可见）');
    eq([plan.title, plan.description, plan.priority], ['AI领域震荡环境下的投资分析', '基于 tickflow 数据与 DSA 持仓生成买卖建议', 3], 'A2 创建时任务字段落库并回读');

    const upd = updateSchedule(db as never, plan.id, {
      title: '新标题（中午）',
      description: '新描述：补充做T方案',
      acceptance: '新验收',
      priority: 5,
      positionId: 'pos_analyst',
      projectId: 'p2',
    }, { now: t0 })!;
    eq([upd.title, upd.description, upd.acceptance, upd.priority, upd.position_id], ['新标题（中午）', '新描述：补充做T方案', '新验收', 5, 'pos_analyst'], 'A3 updateSchedule 改标题/描述/验收/优先级/岗位全部生效');
    eq([upd.project_id, upd.project_name, upd.position_name], ['p2', '怡寿里', '分析师'], 'A4 updateSchedule 改所属项目并派生新项目名（M-30 核心）');
    const row = db.prepare('SELECT project_id, title, description, priority, position_id FROM wa_schedules WHERE id = ?').get(plan.id) as Record<string, unknown>;
    eq([row.project_id, row.title, row.description, row.priority, row.position_id], ['p2', '新标题（中午）', '新描述：补充做T方案', 5, 'pos_analyst'], 'A5 库里 project_id 真被更新（不是只回显）');

    let badProj = '';
    try { updateSchedule(db as never, plan.id, { projectId: 'no-such-project' }, { now: t0 }); } catch (e) { badProj = e instanceof ScheduleInputError ? (e as Error).message : `NOT_INPUT_ERR:${String(e)}`; }
    ok(/所属项目不存在/.test(badProj), 'A6 不存在的 projectId 拒改（ScheduleInputError）', badProj);
    eq(getSchedule(db as never, plan.id)!.project_id, 'p2', 'A7 拒改后项目未被静默改走');

    let emptyProj = '';
    try { updateSchedule(db as never, plan.id, { projectId: '' }, { now: t0 }); } catch (e) { emptyProj = (e as Error).message; }
    ok(/所属项目不能为空/.test(emptyProj), 'A8 空 projectId 拒改', emptyProj);

    // 非 generic 仍拒改（含 projectId）
    db.prepare(`INSERT INTO wa_schedules (id, project_id, cron, interval_seconds, kind, prompt, acceptance, enabled, next_run_at,
      owner_kind, owner_id, routine_id, action_kind, timezone) VALUES ('proj-plan','p1','*/5 * * * *',NULL,'cron','项目计划','',1,?,'project','p1','','project_task','')`).run(t0.toISOString());
    let projErr = '';
    try { updateSchedule(db as never, 'proj-plan', { projectId: 'p2' }, { now: t0 }); } catch (e) { projErr = (e as Error).message; }
    ok(/请在项目或岗位页面管理/.test(projErr), 'A9 非 generic 计划 updateSchedule(projectId) 仍被拒', projErr);

    // 无 title/description 的旧 prompt-only 计划保持原语义（派生名空串不编造）
    const legacy = createSchedule(db as never, { prompt: '旧定时活', kind: 'interval', intervalSeconds: 60, projectId: 'p1' }, { now: t0 });
    eq([legacy.title, legacy.description, legacy.position_id, legacy.project_name], ['', '', '', 'A股智能投资顾问'], 'A10 旧 prompt-only 计划不补假 title/description');
  } finally { close(); }
}

function sectionB(): void {
  console.log('\n【B】更新后到点促发：字段继承 + schedule_id 关联 + last_task 回链');
  const { db, close } = mkdb();
  try {
    const t0 = new Date('2026-12-16T07:00:00.000Z');
    const plan = createSchedule(db as never, {
      prompt: '到点干活', title: '原题', description: '原描述', acceptance: '原验收', priority: 1,
      positionId: 'pos_finance', projectId: 'p1', kind: 'once', runAt: '2026-12-16T07:10:00.000Z',
    }, { now: t0 });
    updateSchedule(db as never, plan.id, {
      title: '改后的标题', description: '改后的完整描述', acceptance: '改后的验收', priority: 4,
      positionId: 'pos_analyst', projectId: 'p2', runAt: '2026-12-16T07:10:00.000Z',
    }, { now: t0 });
    const trigger = createScheduleTrigger({ db: db as never });
    const r = trigger.scanOnce(new Date('2026-12-16T07:10:01.000Z'));
    ok(r.fired === 1 && r.taskIds.length === 1, 'B1 更新后的计划到点触发一次');
    const task = db.prepare('SELECT * FROM wa_tasks WHERE id = ?').get(r.taskIds[0]) as Record<string, unknown>;
    eq([task.project_id, task.title, task.description, task.acceptance_criteria, task.priority, task.position_id, task.source],
      ['p2', '改后的标题', '改后的完整描述', '改后的验收', 4, 'pos_analyst', 'cron'],
      'B2 到点任务继承更新后的所有字段（项目/标题/描述/验收/优先级/岗位）');
    const ctx = JSON.parse(String(task.context_json ?? '{}')) as Record<string, unknown>;
    eq([ctx.cron, ctx.schedule_id], [true, plan.id], 'B3 任务 context_json 带 schedule_id 关联');
    const view = listSchedules(db as never).find((s) => s.id === plan.id)!;
    ok(view.last_task?.id === r.taskIds[0], 'B4 listSchedules.last_task 指回最近促发任务（管理页/任务管理可回链）');
    ok(view.enabled === 0 && view.next_run_at === null, 'B5 一次性触发后仍按原语义停用');
    // 再次确认关联查询口径：last_task 由 context_json.schedule_id 命中
    const hit = db.prepare("SELECT id FROM wa_tasks WHERE source='cron' AND json_extract(context_json, '$.schedule_id') = ?").get(plan.id) as { id?: string } | undefined;
    eq(hit?.id, r.taskIds[0], 'B6 json_extract(context_json,$.schedule_id) 可查回任务');
  } finally { close(); }
}

function sectionC(): void {
  console.log('\n【C】静态接线：SchedulesPage 全字段 + TasksPage 可见区块/回链');
  const page = readCode(`${A}/renderer/src/pages/SchedulesPage.tsx`);
  const tasks = readCode(`${A}/renderer/src/pages/TasksPage.tsx`);
  const store = readCode(`${A}/src/main/core/schedule-store.ts`);
  ok(page.includes('任务描述') && page.includes('所属项目') && page.includes('分配岗位') && page.includes('优先级'), 'C1 SchedulesPage 表单有标题/描述/所属项目/分配岗位/优先级');
  ok(page.includes("projectsApi.list()") && page.includes('positionsApi.forProject(projectId)'), 'C2 SchedulesPage 加载真实项目与该项目岗位');
  ok(page.includes('setDescription(s.description ||') && page.includes('setProjectId(s.project_id ||') && page.includes('setPositionId(s.position_id ||') && page.includes('setPriority(Math.trunc(Number(s.priority) || 0))') && page.includes('<TaskPrioritySelect'), 'C3 openEdit 回填 description/project/position/priority（优先级中文下拉，不再看不到）');
  ok(page.includes('projectId,') && page.includes('positionId: positionId.trim()') && page.includes('description: description.trim()') && page.includes('title: title.trim()'), 'C4 handleSubmit 提交全部可编辑字段');
  ok(page.includes('s.project_name') && page.includes('s.position_name') && page.includes('s.description') && page.includes('shownTitle'), 'C5 列表行展示标题/描述/项目名/岗位名');
  ok(page.includes('setProjectId') && page.includes('setPositionId'), 'C6 所属项目/岗位可调整');
  ok(store.includes('project_name: projectName') && store.includes('position_name: positionName'), 'C7 store 视图派生项目名/岗位名');
  ok(store.includes('SET project_id = ?') && store.includes('所属项目不存在'), 'C8 store update 真写 project_id 并校验存在');
  ok(tasks.includes('定时计划（待触发，共') && tasks.includes('projectSchedules.map'), 'C9 TasksPage 列出本项目通用定时计划（M-29）');
  ok(tasks.includes('async function loadSchedules()') && tasks.includes('schedulesApi.list()') && tasks.includes('void loadSchedules()'), 'C10 TasksPage 读 schedulesApi.list 并在刷新/创建后重拉（含定时计划创建成功路径）');
  ok(tasks.includes('管理全部定时任务') && tasks.includes("navigate('/schedules')") && tasks.includes('>调整</button>'), 'C11 任务管理有计划区块与「管理全部/调整」入口');
  ok(tasks.includes('handleToggleSchedule') && tasks.includes('schedulesApi.toggle('), 'C12 任务管理可直接启停定时计划');
  ok(tasks.includes("来自定时计划") && tasks.includes('t.schedule_id'), 'C13 cron 任务行显示来自哪个定时计划并可回链（M-31）');
}

async function main(): Promise<void> {
  console.log('== zx_20261216_2 B2: 定时任务可见/可编辑/可回链 ==');
  checkBuildPins(ok);
  sectionA();
  sectionB();
  sectionC();
  console.log(`\n[rr_zx_20261216_2_b2] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}
void main();
