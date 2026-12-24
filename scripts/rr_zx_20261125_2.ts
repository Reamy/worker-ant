/**
 * zx_20261125_2「时·等·验·界·根·度」受控复跑。
 *
 * 分组（按方案 §5；本文件先落批0骨架，其余组随批次追加）：
 *   A「时」单轮超时与 AI SDK 故障归因
 *   B「等」长命令后台作业与让出/恢复
 *   C「验」.sql / 动态 DDL 充分性判据
 *   D「界」自动拆解验收可满足性提示
 *   E「根」create_deliverable 根围栏
 *   F「度」估算/复杂度/质量分口径
 *   G「钉」build 轮次由 checkBuildPins 派生核对（P1–P6）
 *
 * 纪律：直引生产函数；两侧标本同试；断言文案不含失败字形；不写「只为下一轮」的字面量。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { BACKGROUND_JOBS_DDL, startBackgroundCommand, waitBackgroundJob, getBackgroundJob, readBackgroundLogTail } from '../apps/worker-ant-desktop/src/main/core/background-jobs.js';
import { TaskScheduler } from '../apps/worker-ant-desktop/src/main/core/task-scheduler.js';
import { POSITIONS_DDL } from '../apps/worker-ant-desktop/src/main/core/positions.js';
import { planSubtasksFromTemplate } from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';
import { acceptancePreflight, classifyAcceptanceRigidity, readAcceptanceFacts } from '../apps/worker-ant-desktop/src/main/core/acceptance-preflight.js';
import { buildEstimateDelta } from '../apps/worker-ant-desktop/src/main/core/estimate-delta.js';
import { classifyExecutionFailure, resolveRunTimeoutMs } from '../apps/worker-ant-desktop/src/main/core/exec-error.js';
import { PAUSE_REASON_LABEL, PAUSE_REASON_RUN_TIMEOUT } from '../apps/worker-ant-desktop/src/main/core/pause-reason.js';
import { readNumberSetting } from '../apps/worker-ant-desktop/src/main/core/settings-number.js';
import { validateOutput } from '../apps/worker-ant-desktop/src/main/core/output-validator.js';
import { deliverablePathVerdict } from '../apps/worker-ant-desktop/src/main/core/tools/write.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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

const root = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');

/* ── A「时」 ─────────────────────────────────────────────────────────────── */

function sectionA(): void {
  console.log('\n【A】单轮超时与 AI SDK 故障归因');

  // 三标本：本地时限 / 限流 / 传输失败，各归各。
  eq(classifyExecutionFailure(new Error('任务执行超时')), 'run_timeout', 'A1 本地时限 => run_timeout');
  eq(classifyExecutionFailure(new Error('429 rate limit: too many requests')), 'rate_limited', 'A2 429 => rate_limited');
  eq(classifyExecutionFailure(new Error('fetch failed')), 'transport', 'A3 传输失败 => transport');
  eq(classifyExecutionFailure(new Error('some business error')), 'unknown', 'A4 普通错误 => unknown');
  eq(classifyExecutionFailure(new Error('aborted'), { aborted: true, reason: new Error('任务执行超时') }), 'run_timeout', 'A5 abort reason 是本地时限 => run_timeout');
  eq(classifyExecutionFailure(new Error('aborted'), { aborted: true, reason: new Error('user_interrupt') }), 'unknown', 'A6 用户中断不得误判为单轮超时');

  // 时限解析：缺省 600s；code ×3；非法值回落。
  eq(resolveRunTimeoutMs('code', 600_000), 1_800_000, 'A7 code 形态 600s => 1800s');
  eq(resolveRunTimeoutMs('document', 600_000), 600_000, 'A8 document 形态不变');
  eq(resolveRunTimeoutMs('code', 0), 1_800_000, 'A9 配置 0 => 缺省 600s 再 ×3');
  eq(resolveRunTimeoutMs('code', 24 * 60 * 60 * 1000), 24 * 60 * 60 * 1000, 'A10 时限上限 24h');

  // 数值设置读口：空/0 回落；合法值原样。
  const fakeDb = (value: string | undefined) => ({ prepare: () => ({ get: () => (value === undefined ? undefined : { value }) }) });
  eq(readNumberSetting(fakeDb(undefined), 'engine.run_timeout_ms', 600_000), 600_000, 'A11 未设置 => 缺省');
  eq(readNumberSetting(fakeDb(''), 'engine.run_timeout_ms', 600_000), 600_000, 'A12 空串 => 缺省');
  eq(readNumberSetting(fakeDb('0'), 'engine.run_timeout_ms', 600_000), 600_000, 'A13 0 => 缺省（时限 0 非法）');
  eq(readNumberSetting(fakeDb('1800000'), 'engine.run_timeout_ms', 600_000), 1_800_000, 'A14 合法值原样');
  eq(readNumberSetting(fakeDb('1000'), 'engine.run_timeout_ms', 600_000, { min: 60_000 }), 600_000, 'A15 低于 min => 缺省');

  ok((PAUSE_REASON_LABEL[PAUSE_REASON_RUN_TIMEOUT] ?? '').includes('单轮执行超时'), 'A16 暂停因中文名明确说是单轮超时');

  const read = (rel: string) => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');
  const ae = read('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  ok(ae.includes('classifyExecutionFailure(aiErr, controller.signal)'), 'A17 内层 catch 调归因纯函数');
  const stopSrc = read('apps/worker-ant-desktop/src/main/core/exec-stop-branches.ts');
  ok(ae.includes('finishRunTimeout(') && stopSrc.includes('PAUSE_REASON_RUN_TIMEOUT') && stopSrc.includes('runTimedOut: true'),
    'A18 本地时限落 run_timeout + runTimedOut（执行体接线 + helper 真源）');
  ok(!/runTimedOut:\s*true[^\n]*sdkFailed/.test(ae), 'A19 runTimedOut 返回不夹带 sdkFailed');
  const aiTask = read('apps/worker-ant-desktop/src/main/core/jobs/ai-task.ts');
  ok((aiTask.match(/result\.runTimedOut\)\s*return/g) ?? []).length === 2, 'A20 ai-task 与 resume 两路都见 runTimedOut 直接收尾');
  const banner = read('apps/worker-ant-desktop/renderer/src/lib/pause-banner.ts');
  ok(banner.includes('PAUSE_REASON_RUN_TIMEOUT') && banner.includes('单轮执行超时'), 'A21 暂停横幅说单轮超时');
  const settings = read('apps/worker-ant-desktop/renderer/src/pages/SettingsPage.tsx');
  // zx_20261204_11 A：设置页不再手抄键名，改从 `settings-keys.ts` 引 `RUN_TIMEOUT_SETTING_KEY`
  //   ——把「同一把尺」钉到更深的真源（同时保留「有执行时限读写口」本意）。
  ok(settings.includes('RUN_TIMEOUT_SETTING_KEY') && settings.includes('执行时限'), 'A22 设置页有单轮时限读写口（键取 settings-keys 真源）');
}

/* ── B「等」 ─────────────────────────────────────────────────────────────── */

async function sectionB(): Promise<void> {
  console.log('\n【B】长命令后台作业与让出/恢复');

  // 真起一个短命令，验证 start / settle / wait / log tail 的端到端。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr2-b-'));
  const db = new DatabaseSync(':memory:');
  db.exec(BACKGROUND_JOBS_DDL);
  try {
    const okJob = startBackgroundCommand(db as never, {
      projectId: 'p', taskId: 't1', tool: 'execute_command', command: "printf 'bg-ok\\n'", cwd: dir, logDir: dir,
    });
    ok(okJob.ok, 'B1 后台作业可启动', okJob.ok ? okJob.jobId : okJob.error);
    if (okJob.ok) {
      const row = await waitBackgroundJob(db as never, okJob.jobId, 5000);
      eq(row?.status, 'exited', 'B2 短命令到 exited');
      eq(row?.exit_code, 0, 'B3 退出码 0');
      const tail = readBackgroundLogTail(okJob.logPath);
      ok(tail.includes('bg-ok'), 'B4 日志尾部可读', tail.slice(0, 80));
    }

    const failJob = startBackgroundCommand(db as never, {
      projectId: 'p', taskId: 't1', tool: 'execute_command', command: 'exit 3', cwd: dir, logDir: dir,
    });
    ok(failJob.ok, 'B5 失败命令也可启动');
    if (failJob.ok) {
      const row = await waitBackgroundJob(db as never, failJob.jobId, 5000);
      eq(row?.status, 'exited', 'B6 失败命令到 exited');
      eq(row?.exit_code, 3, 'B7 退出码如实为 3');
    }

    // 调度器 watcher：exited + paused(waiting_background_job) ⇒ 清等待 + 入队 resume（恰一次）。
    const schedDb = new DatabaseSync(':memory:');
    schedDb.exec(`
      CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, status TEXT, context_json TEXT, updated_at TEXT);
      CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT, payload TEXT, status TEXT, created_at TEXT DEFAULT (datetime('now')), completed_at TEXT, error TEXT);
    `);
    schedDb.exec(BACKGROUND_JOBS_DDL);
    schedDb.prepare("INSERT INTO wa_tasks (id,project_id,status,context_json) VALUES ('t1','p','paused',?)")
      .run(JSON.stringify({ pause_reason: 'waiting_background_job', background_wait: { jobId: 'j1', label: 'mvn' } }));
    schedDb.prepare("INSERT INTO wa_background_jobs (id,project_id,task_id,tool,command,status,exit_code) VALUES ('j1','p','t1','execute_command','mvn test','exited',0)").run();
    const scheduler = new TaskScheduler(schedDb as never);
    const watch = (scheduler as unknown as { watchBackgroundJobs(): void }).watchBackgroundJobs.bind(scheduler);
    eq((schedDb.prepare('SELECT COUNT(*) c FROM wa_jobs').get() as { c: number }).c, 0, 'B8 恢复前作业数 0');
    watch();
    eq((schedDb.prepare('SELECT COUNT(*) c FROM wa_jobs').get() as { c: number }).c, 1, 'B9 作业退出后入队恰一条 resume');
    const jobRow = schedDb.prepare('SELECT type,payload FROM wa_jobs').get() as { type: string; payload: string };
    eq(jobRow.type, 'resume-ai-task', 'B10 入队类型为 resume-ai-task');
    ok(jobRow.payload.includes('t1') && jobRow.payload.includes('后台作业完成'), 'B11 恢复消息带 taskId 与完成事实');
    const afterCtx = JSON.parse((schedDb.prepare("SELECT context_json FROM wa_tasks WHERE id='t1'").get() as { context_json: string }).context_json) as Record<string, unknown>;
    eq(afterCtx.background_wait, undefined, 'B12 恢复前清掉 background_wait（防重复恢复）');
    eq((afterCtx.background_wait_done as { status?: unknown } | undefined)?.status, 'exited', 'B13 留下 background_wait_done 事实');
    watch();
    eq((schedDb.prepare('SELECT COUNT(*) c FROM wa_jobs').get() as { c: number }).c, 1, 'B14 第二次扫描不重复入队');
    schedDb.close();

    const shell = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/shell.ts'), 'utf-8')).join('\n');
    ok(shell.includes('engine.background_wait_on') && shell.includes('startBackgroundCommand'), 'B15 execute_command 后台分支复用同一守卫入口');
    ok(shell.includes('wait_background_job') && shell.includes('yield_to_background') && shell.includes('requestBackgroundYield'), 'B16 等待/让出工具在册');
    const ae = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/agent-executor.ts'), 'utf-8')).join('\n');
    const stopSrc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/exec-stop-branches.ts'), 'utf-8')).join('\n');
    ok(ae.includes("reasonMsg === 'background_yield'") && ae.includes('finishBackgroundYield(') && stopSrc.includes('PAUSE_REASON_WAITING_BACKGROUND_JOB') && stopSrc.includes('backgroundYield: true'),
      'B17 让出后落 waiting_background_job（执行体接线 + helper 真源）');
    const aiTask = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/jobs/ai-task.ts'), 'utf-8')).join('\n');
    eq((aiTask.match(/result\.backgroundYield\)\s*return/g) ?? []).length, 2, 'B18 ai-task/resume 两路都见 backgroundYield 直接收尾');
    const sched = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-scheduler.ts'), 'utf-8')).join('\n');
    ok(sched.includes('watchBackgroundJobs') && sched.includes('background_job_done'), 'B19 调度器 watcher 在册并留信号');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ── C「验」 ─────────────────────────────────────────────────────────────── */

async function sectionC(): Promise<void> {
  console.log('\n【C】.sql / 动态 DDL 充分性判据');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr2-c-'));
  try {
    const dynamicSql = [
      '-- 20261125 migration probe',
      "SET @ddl_last_skip_at := (SELECT IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_name='t_job_config' AND column_name='last_skip_at')=0, 'ALTER TABLE t_job_config ADD COLUMN last_skip_at DATETIME NULL', 'SELECT 1'));",
      'PREPARE stmt_last_skip_at FROM @ddl_last_skip_at;',
      'EXECUTE stmt_last_skip_at;',
      'DEALLOCATE PREPARE stmt_last_skip_at;',
      '-- 说明：ALTER 在字符串里，行首不是 ALTER；旧判据因此误判。',
    ].join('\n');
    const sqlPath = path.join(dir, 'dynamic-ddl.sql');
    fs.writeFileSync(sqlPath, dynamicSql, 'utf-8');
    const pos = await validateOutput(null as never, sqlPath, 'code');
    eq([pos.status, pos.sufficient], ['ok', true], 'C1 动态 DDL .sql 判 ok');

    const todoPath = path.join(dir, 'todo.sql');
    fs.writeFileSync(todoPath, `${'-- TODO: 待补真实迁移\n'.repeat(12)}`, 'utf-8');
    const neg = await validateOutput(null as never, todoPath, 'code');
    eq([neg.status, neg.sufficient], ['insufficient', false], 'C2 TODO-only .sql 仍判不足（反向标本）');

    const javaPath = path.join(dir, 'Sample.java');
    fs.writeFileSync(javaPath, 'public class Sample {\n  public void run() { }\n  // filler filler filler filler filler filler filler filler filler filler filler\n}\n', 'utf-8');
    const java = await validateOutput(null as never, javaPath, 'code');
    eq([java.status, java.sufficient], ['ok', true], 'C3 既有 .java 判据不回归');

    const src = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/output-validator.ts'), 'utf-8')).join('\n');
    ok(src.includes('set\\s+@') && src.includes('prepare') && src.includes('deallocate'), 'C4 code 判据显式列出 SQL 动态 DDL 构造');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ── D「界」 ─────────────────────────────────────────────────────────────── */

function sectionD(): void {
  console.log('\n【D】自动拆解验收可满足性提示');

  const rigid = classifyAcceptanceRigidity('全量测试全绿，rc=0，无 Failures；交付说明可检索');
  ok(rigid.absolute && rigid.phrases.length >= 3, 'D1 绝对口径词面命中（全绿/rc=0/无 Failures）');
  eq(classifyAcceptanceRigidity('H2 95 类全绿；全量红项与基线一致并登记 D1-D3').absolute, false, 'D2 已带限定（与基线一致/D1-D3）的 C 口径不算绝对口径');
  eq(classifyAcceptanceRigidity('编译通过，产出文件落在 plans/ 下').absolute, false, 'D3 非绝对口径不命中');

  const factsRed = { baselineRed: true, blockers: ['D1: 缺 schema-local.sql + 无 MySQL'], testEnv: 'application-test.yml / H2' };
  const warn = acceptancePreflight({ acceptance: '全量测试全绿，rc=0', facts: factsRed });
  eq(warn.level, 'warn', 'D4 绝对口径 + 已知红项 => warn');
  ok(warn.reason.includes('D1'), 'D5 提示带具体阻塞项');
  const noFacts = acceptancePreflight({ acceptance: '全量测试全绿，rc=0', facts: null });
  eq(noFacts.level, 'info', 'D6 事实为空 => info（GUI 不出声）');
  const factsGreen = acceptancePreflight({ acceptance: '全量测试全绿，rc=0', facts: { baselineRed: false, blockers: [] } });
  eq(factsGreen.level, 'none', 'D7 无红项 => none');
  const nonAbs = acceptancePreflight({ acceptance: '编译通过', facts: factsRed });
  eq(nonAbs.level, 'none', 'D8 非绝对口径 => none');
  const acceptance = '全量测试全绿，rc=0';
  acceptancePreflight({ acceptance, facts: factsRed });
  eq(acceptance, '全量测试全绿，rc=0', 'D9 预检不改验收原文');

  // 项目事实读取 + 拆解落行写入 acceptance_preflight（真库夹具，不改验收原文）。
  const db = new DatabaseSync(':memory:');
  db.exec(POSITIONS_DDL);
  db.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}');
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '');
    CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', priority INTEGER NOT NULL DEFAULT 0,
      context_json TEXT NOT NULL DEFAULT '{}', parent_task_id TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'user',
      acceptance_criteria TEXT NOT NULL DEFAULT '', depends_on TEXT NOT NULL DEFAULT '', position_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  db.prepare("INSERT INTO wa_projects (id,context_json) VALUES ('p',?)").run(JSON.stringify({ acceptance_facts: factsRed }));
  eq(readAcceptanceFacts(db as never, 'p')?.baselineRed, true, 'D10 项目事实可读（baselineRed）');
  db.prepare("INSERT INTO wa_tasks (id,project_id,title,status,context_json) VALUES ('parent','p','父任务','executing','{}')").run();
  const r = planSubtasksFromTemplate(db as never, {
    parentTaskId: 'parent', projectId: 'p', depth: 0, source: 'test',
    template: [{ title: '全量验证', description: '跑全量测试并记录结果', acceptance_criteria: acceptance }],
  });
  eq(r.created, 1, 'D11 子任务落行');
  const child = db.prepare("SELECT acceptance_criteria, context_json FROM wa_tasks WHERE parent_task_id='parent'").get() as { acceptance_criteria: string; context_json: string };
  eq(child.acceptance_criteria, acceptance, 'D12 验收原文逐字未改');
  const childCtx = JSON.parse(child.context_json) as { acceptance_preflight?: { level?: string; reason?: string } };
  eq(childCtx.acceptance_preflight?.level, 'warn', 'D13 子任务 context 写 warn');
  ok((childCtx.acceptance_preflight?.reason ?? '').includes('D1'), 'D14 提示带具体阻塞项');
  eq((db.prepare("SELECT COUNT(*) c FROM wa_task_conversations WHERE task_id != 'parent'").get() as { c: number }).c, 1, 'D15 建行时留一条 system 预检会话');

  // 事实为空 => 不写提示键（不出声）。
  db.prepare("UPDATE wa_projects SET context_json='{}' WHERE id='p'").run();
  db.prepare("INSERT INTO wa_tasks (id,project_id,title,status,context_json) VALUES ('parent2','p','父任务2','executing','{}')").run();
  const r2 = planSubtasksFromTemplate(db as never, {
    parentTaskId: 'parent2', projectId: 'p', depth: 0, source: 'test',
    template: [{ title: '全量验证2', description: '跑全量测试并记录结果', acceptance_criteria: acceptance }],
  });
  eq(r2.created, 1, 'D16 无事实时子任务仍落行');
  const child2Ctx = JSON.parse((db.prepare("SELECT context_json FROM wa_tasks WHERE parent_task_id='parent2'").get() as { context_json: string }).context_json) as Record<string, unknown>;
  eq(child2Ctx.acceptance_preflight, undefined, 'D17 事实为空不写提示键（不出声）');
  db.close();

  const projSrc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/ProjectDetailPage.tsx'), 'utf-8')).join('\n');
  ok(projSrc.includes('验收基线事实') && projSrc.includes('acceptance_facts'), 'D18 项目详情有事实编辑卡');
  const taskSrc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'), 'utf-8')).join('\n');
  ok(taskSrc.includes('acceptance_preflight') && taskSrc.includes('验收口径可能不可满足'), 'D19 任务详情有预检 chip');
  const ipcSrc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/ipc/project.ipc.ts'), 'utf-8')).join('\n');
  ok(ipcSrc.includes('acceptance_facts'), 'D20 project:update 写口在册');
  const decSrc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-decompose.ts'), 'utf-8')).join('\n');
  ok(decSrc.includes('acceptanceFactsText') && decSrc.includes('acceptancePreflight('), 'D21 拆解提示词/落行预检在册');
  const claimSrc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/exec-claim.ts'), 'utf-8')).join('\n');
  ok(claimSrc.includes('applyAcceptancePreflight'), 'D22 开工前预检在册（认领成功即调用）');
}

/* ── E「根」 ─────────────────────────────────────────────────────────────── */

function sectionE(): void {
  console.log('\n【E】create_deliverable 根围栏');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rr2-e-work-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rr2-e-data-'));
  try {
    const outside1 = deliverablePathVerdict(work, data, '/tmp/rr2-e-outside.md');
    ok(!outside1.ok, 'E1 /tmp 路径被拒', outside1.ok ? '' : outside1.error.slice(0, 80));
    const outside2 = deliverablePathVerdict(work, data, '/private/tmp/rr2-e-outside.md');
    ok(!outside2.ok, 'E2 /private/tmp 同样被拒（符号链接真实路径）');
    const insideWork = deliverablePathVerdict(work, data, path.join(work, 'out.md'));
    ok(insideWork.ok, 'E3 项目工作目录内通过');
    const insideData = deliverablePathVerdict(work, data, path.join(data, 'attachments', 'a.md'));
    ok(insideData.ok, 'E4 数据目录（附件根）内通过');

    const src = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/write.ts'), 'utf-8')).join('\n');
    eq((src.match(/deliverablePathVerdict\(/g) ?? []).length >= 3, true, 'E5 围栏函数定义 + 两个 agent 写口共用');
    ok(src.includes('isInsideAnyRoot(realOrResolved(fp), deliverableRoots('), 'E6 write_file 自动登记仍走同一根集合');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
}

/* ── F「度」 ─────────────────────────────────────────────────────────────── */

function sectionF(): void {
  console.log('\n【F】估算/复杂度/质量分口径');

  eq(buildEstimateDelta({}, 100, 5), null, 'F1 无 task_estimate => null（不编）');
  eq(buildEstimateDelta({ task_estimate: { tokens: 0, steps: 0 } }, 100, 5), null, 'F2 估值为 0 => null');
  const d = buildEstimateDelta({ task_estimate: { tokens: 122867, steps: 28 } }, 390605, 253, new Date('2026-11-25T06:00:00.000Z'));
  eq([d?.estTokens, d?.actualTokens, d?.estSteps, d?.actualSteps], [122867, 390605, 28, 253], 'F3 估时/实际原样落账');
  eq(d?.at, '2026-11-25T06:00:00.000Z', 'F4 带注入时刻（不依赖真实墙钟）');
  const neg = buildEstimateDelta({ task_estimate: { tokens: -1, steps: -2 } }, -5, -6);
  eq(neg, null, 'F5 负值按无估处理');

  const stepSrc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/exec-step.ts'), 'utf-8')).join('\n');
  ok(stepSrc.includes('当前已 ${d.stepCount} 步') && stepSrc.includes('这不是步数上限'), 'F6 复杂度消息不再把“建议25步”当上限');
  ok(!stepSrc.includes('建议${upgrade.suggestedMaxSteps}步'), 'F7 旧“建议N步”文案已移除');
  const closeSrc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/exec-close.ts'), 'utf-8')).join('\n');
  ok(closeSrc.includes('buildEstimateDelta') && closeSrc.includes('estimate_delta'), 'F8 收口段写 estimate_delta');
  const taskSrc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'), 'utf-8')).join('\n');
  ok(taskSrc.includes('completionNotAchieved') && taskSrc.includes('目标未达成'), 'F9 质量分旁有“目标未达成”chip');
}

/* ── G「钉」 ─────────────────────────────────────────────────────────────── */

function sectionG(): void {
  console.log('\n【G】build 轮次与方案/脚本在册');
  // B1 起已 tsup；P6 核对产物内 build 值。若尚未构建，传 {} 只跑 P1–P5。
  const distDir = path.join(root, 'apps/worker-ant-desktop/dist');
  checkBuildPins(ok, fs.existsSync(distDir) ? { distDir } : {});
}

function sectionBaseline(): void {
  console.log('\n【基】批0 基线 JSON 可复核');
  const baselinePath = path.join(root, 'data/baseline_zx_20261125_2.json');
  ok(fs.existsSync(baselinePath), '基线 JSON 在册', baselinePath);
  if (!fs.existsSync(baselinePath)) return;
  const b = JSON.parse(fs.readFileSync(baselinePath, 'utf-8')) as Record<string, unknown>;
  const tasks = b.tasks as Record<string, Record<string, unknown>> | undefined;
  const t = tasks?.['6ed1e6f5-a226-4ea6-aae4-7b94b5ea676a'];
  eq(t?.pause_reason, 'ai_sdk_unavailable', '基线任务暂停因由为 ai_sdk_unavailable');
  eq((t?.runs as unknown[] | undefined)?.length, 3, '基线任务共 3 轮');
  eq((t?.step_cap_hit as { steps?: unknown } | undefined)?.steps, 90, '基线任务撞 90 步上限');
  eq((t?.runtime_evidence as { deny_kinds?: { exploration_limit?: unknown } } | undefined)?.deny_kinds?.exploration_limit, 7, '基线任务探索配额拒绝 7 次');
  eq((b.deliverablesTmp as unknown[] | undefined)?.length, 3, '基线 /tmp 交付物 3 条');
  eq((b.sqlValidation as { status?: unknown } | undefined)?.status, 'insufficient', '基线 .sql 被判 insufficient');
  eq((b.fullTest as { failures?: unknown } | undefined)?.failures, 4, '基线全量 Failures=4');
  eq((b.fullTest as { errors?: unknown } | undefined)?.errors, 1106, '基线全量 Errors=1106');
}

async function main(): Promise<void> {
  console.log(`\n=== ${SELF} 受控复跑开始 ===`);
  sectionBaseline();
  sectionA();
  await sectionB();
  await sectionC();
  sectionD();
  sectionE();
  sectionF();
  sectionG();
  console.log(`\n=== ${SELF} 受控复跑结束 ===`);
  console.log(`通过: ${pass}  失败: ${fail}${fail + pass === 0 ? '  （0 断言）' : ''}`);
  console.log(`结果: pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
