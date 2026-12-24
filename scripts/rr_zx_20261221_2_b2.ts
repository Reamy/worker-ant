/**
 * rr_zx_20261221_2_b2 —— 修复轮 B2「planning 状态死锁：计划类工具闸放行 + 里程碑任务免拆退出」（M-13）受控回归。
 *
 * 分组：
 *   A  `mutationGateVerdict`（真实现）：status=planning 下 exit_plan_mode / create_task / send_message_to_task 放行；
 *      write_file / bash 仍拒（status_planning）；executing 放行；paused/completed 对计划类工具仍拒（安全边界不破）。
 *   B  `controlTools`（真实现 + 真 initDatabase 临时库）：
 *      · 子任务（parent_task_id 非空）调 enter_plan_mode ⇒ 拒绝且状态不变；
 *      · 子任务 status=planning 无子任务调 exit_plan_mode ⇒ 退回 executing（继续当前 run，不卡 pending）；
 *      · 根任务 status=planning 无子任务调 exit_plan_mode ⇒ 仍报「请先用create_task创建至少一个子任务」；
 *      · 有子任务的 planning 任务 exit_plan_mode ⇒ 既有行为 pending + startedCount。
 *   C  静态接线：mutation-gate 含 PLAN_MODE_TOOLS 与 planning 分支；control.ts enter 拒子任务 / exit 子任务零子任务回 executing。
 */
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { mutationGateVerdict, PLAN_MODE_TOOLS, isPlanModeTool } from '../apps/worker-ant-desktop/src/main/core/tools/mutation-gate.js';
import { controlTools } from '../apps/worker-ant-desktop/src/main/core/tools/control.js';
import { mergePlanModeContext } from '../apps/worker-ant-desktop/src/main/core/exec-prelude.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (a: unknown, b: unknown, label: string): void =>
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
const ROOT = path.join(__dirname, '..');
const rd = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const parse = (s: string): Record<string, unknown> => JSON.parse(s) as Record<string, unknown>;

function groupA(): void {
  console.log('\n【A】mutationGateVerdict 计划模式白名单');
  ok(Array.isArray(PLAN_MODE_TOOLS) && PLAN_MODE_TOOLS.includes('exit_plan_mode') && PLAN_MODE_TOOLS.includes('create_task'), 'A-0 PLAN_MODE_TOOLS 含 exit_plan_mode/create_task');
  ok(isPlanModeTool('exit_plan_mode') && isPlanModeTool('create_task') && isPlanModeTool('send_message_to_task') && !isPlanModeTool('write_file'), 'A-1 isPlanModeTool 判定');
  for (const t of ['exit_plan_mode', 'create_task', 'send_message_to_task']) {
    const v = mutationGateVerdict('planning', t);
    ok(v.ok === true, `A-2 planning + ${t} 放行`, JSON.stringify(v));
  }
  for (const t of ['write_file', 'edit_file', 'bash', 'execute_command']) {
    const v = mutationGateVerdict('planning', t);
    ok(v.ok === false && v.reason === 'status_planning', `A-3 planning + ${t} 仍拒`, JSON.stringify(v));
  }
  ok(mutationGateVerdict('executing', 'write_file').ok === true, 'A-4 executing + write_file 放行');
  ok(mutationGateVerdict('paused', 'exit_plan_mode').ok === false, 'A-5 paused + exit_plan_mode 仍拒（边界不破）');
  ok(mutationGateVerdict('completed', 'create_task').reason === 'status_terminal:completed', 'A-6 completed + create_task 仍拒');
  ok(mutationGateVerdict('planning', 'read_file').ok === true, 'A-7 只读工具不受影响');
}

async function groupB(): Promise<void> {
  console.log('\n【B】controlTools 真库：enter/exit plan_mode');
  const dir = fs.mkdtempSync(path.join(ROOT, 'data', 'tmp_b2_rr_'));
  const db = initDatabase(dir) as unknown as {
    prepare: (sql: string) => { get: (...a: unknown[]) => unknown; run: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[] };
    exec: (sql: string) => unknown;
  };
  try {
    db.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p-b2', 'B2 回归项目', 'active')").run();
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json, parent_task_id, depends_on, priority) VALUES (?,?,?,?,?,?,?,?)")
      .run('T-ROOT', 'p-b2', '根规划任务', 'executing', '{}', '', '', 0);
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json, parent_task_id, depends_on, priority) VALUES (?,?,?,?,?,?,?,?)")
      .run('T-CHILD', 'p-b2', '子任务', 'executing', '{}', 'T-ROOT', '', 0);
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json, parent_task_id, depends_on, priority) VALUES (?,?,?,?,?,?,?,?)")
      .run('T-PLAN', 'p-b2', '已入 planning 的根任务', 'planning', JSON.stringify({ mode: 'planning' }), '', '', 0);
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json, parent_task_id, depends_on, priority) VALUES (?,?,?,?,?,?,?,?)")
      .run('T-PCHILD', 'p-b2', '有子任务的 planning 任务', 'planning', JSON.stringify({ mode: 'planning' }), '', '', 0);
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json, parent_task_id, depends_on, priority) VALUES (?,?,?,?,?,?,?,?)")
      .run('T-GRAND', 'p-b2', '子子任务', 'pending', '{}', 'T-PCHILD', '', 0);

    const toolsFor = (taskId: string) => controlTools({
      ctx: {}, db, taskId, projectId: 'p-b2', workingDir: dir, mergePlanModeContext,
    } as never) as unknown as Record<string, { execute: (a: Record<string, unknown>) => Promise<string> }>;

    // 1) 子任务 enter_plan_mode 拒绝
    const rEnter = parse(await toolsFor('T-CHILD').enter_plan_mode.execute({ goal_summary: 'x' }));
    ok(typeof rEnter.error === 'string' && String(rEnter.error).includes('不支持计划模式'), 'B-1 子任务 enter_plan_mode 被拒', JSON.stringify(rEnter));
    const stChild = (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get('T-CHILD') as { status: string }).status;
    eq(stChild, 'executing', 'B-2 子任务状态保持 executing');

    // 2) 子任务 planning 无子任务 exit ⇒ 回到 executing
    db.prepare("UPDATE wa_tasks SET status = 'planning', context_json = ? WHERE id = ?").run(JSON.stringify({ mode: 'planning' }), 'T-CHILD');
    const rExitChild = parse(await toolsFor('T-CHILD').exit_plan_mode.execute({ plan_summary: '不拆，直接执行' }));
    eq(rExitChild.status, 'executing', 'B-3 子任务零子任务 exit 返回 executing', JSON.stringify(rExitChild));
    eq(rExitChild.subtaskCount, 0, 'B-4 subtaskCount=0');
    eq(rExitChild.startedCount, 0, 'B-5 startedCount=0');
    const stChild2 = (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get('T-CHILD') as { status: string }).status;
    eq(stChild2, 'executing', 'B-6 DB 状态回 executing（当前 run 续跑不被闸挡）');
    const ctxChild = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('T-CHILD') as { context_json: string }).context_json);
    eq(ctxChild.mode, 'execution', 'B-7 context mode 置 execution');

    // 3) 根任务 planning 无子任务仍拒
    const rExitRoot = parse(await toolsFor('T-PLAN').exit_plan_mode.execute({ plan_summary: 'x' }));
    ok(typeof rExitRoot.error === 'string' && String(rExitRoot.error).includes('请先用create_task'), 'B-8 根任务零子任务 exit 仍拒（原语义保留）', JSON.stringify(rExitRoot));
    const stPlan = (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get('T-PLAN') as { status: string }).status;
    eq(stPlan, 'planning', 'B-9 根任务状态仍 planning');

    // 4) 有子任务的 planning 任务 exit 既有行为 pending + 启动无依赖子任务
    const rExitWithChild = parse(await toolsFor('T-PCHILD').exit_plan_mode.execute({ plan_summary: '已拆 1 个' }));
    eq(rExitWithChild.status, 'pending', 'B-10 有子任务 exit 仍返回 pending', JSON.stringify(rExitWithChild));
    eq(rExitWithChild.subtaskCount, 1, 'B-11 subtaskCount=1');
    eq(rExitWithChild.startedCount, 1, 'B-12 startedCount=1（无依赖子任务入队）');
    const stPchild = (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get('T-PCHILD') as { status: string }).status;
    eq(stPchild, 'pending', 'B-13 DB 状态 pending（旧行为不变）');
  } finally {
    try { db.exec('PRAGMA foreign_keys = OFF'); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function groupC(): void {
  console.log('\n【C】静态接线');
  const mg = rd('apps/worker-ant-desktop/src/main/core/tools/mutation-gate.ts');
  ok(/export const PLAN_MODE_TOOLS\s*=\s*\[[^\]]*'exit_plan_mode'[^\]]*'create_task'/.test(mg), 'C-1 mutation-gate 声明 PLAN_MODE_TOOLS');
  ok(/status === 'planning'[^\n]*\n?[^\n]*isPlanModeTool\(toolName\)/.test(mg), 'C-2 mutation-gate planning 分支放行计划类工具');
  const ct = rd('apps/worker-ant-desktop/src/main/core/tools/control.ts');
  ok(/parent_task_id/.test(ct.slice(ct.indexOf('enter_plan_mode:'), ct.indexOf('exit_plan_mode:'))), 'C-3 enter_plan_mode 读 parent_task_id 拒子任务');
  ok(/parent_task_id/.test(ct.slice(ct.indexOf('exit_plan_mode:'), ct.indexOf('interrupt:'))), 'C-4 exit_plan_mode 读 parent_task_id 处理零子任务');
}

async function main(): Promise<void> {
  console.log('\n########## zx_20261221_2 B2 · planning 状态死锁修复 ##########');
  groupA();
  await groupB();
  groupC();
}
main().then(() => {
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261221_2_b2: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}).catch((e) => { console.error('rr_zx_20261221_2_b2 异常：', e); process.exit(1); });
