/**
 * zx_20261217_1 B4 受控回归：数据与审计真实性（修 M-34 / M-17 / M-36 / M-06）。
 * 全部直跑生产真实现；每项正例+反证。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  planClaimRegistrations,
  registerClaimedArtifacts,
  retireOutOfRootTempDeliverables,
} from '../apps/worker-ant-desktop/src/main/core/task-artifacts.js';
import { backfillManualCompletionAccounting } from '../apps/worker-ant-desktop/src/main/core/exec-metrics.js';
import {
  buildTaskInvariantBlock,
  readLatestAskRound,
  readTaskInvariantBlock,
} from '../apps/worker-ant-desktop/src/main/core/context-compaction-run.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (a: unknown, e: unknown, label: string): void =>
  ok(JSON.stringify(a) === JSON.stringify(e), label, `${JSON.stringify(a)} vs ${JSON.stringify(e)}`);
const ROOT = path.join(__dirname, '..');
const readCode = (rel: string) => stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
type AnyDb = import('better-sqlite3').Database;

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-b4-'));
const workDir = path.join(tmpRoot, 'project');
fs.mkdirSync(workDir, { recursive: true });

function mkArtifactDb(): AnyDb {
  const d = new DatabaseSync(':memory:') as unknown as AnyDb;
  d.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT DEFAULT '', working_dir TEXT DEFAULT '');
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT DEFAULT '', status TEXT DEFAULT 'completed');
    CREATE TABLE wa_task_files (task_id TEXT NOT NULL, path TEXT NOT NULL, via TEXT DEFAULT '', first_at TEXT DEFAULT (datetime('now')), last_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (task_id, path));
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, type TEXT DEFAULT 'doc', name TEXT DEFAULT '', description TEXT DEFAULT '', file_path TEXT, status TEXT DEFAULT 'draft', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), is_primary INTEGER DEFAULT 0, acceptance_verified INTEGER DEFAULT 0, verified_via TEXT);
    CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, aggregate_type TEXT, aggregate_id TEXT, event_type TEXT, payload TEXT, occurred_at TEXT DEFAULT (datetime('now')));
  `);
  d.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p1', '项目', ?)").run(workDir);
  d.prepare("INSERT INTO wa_tasks (id, project_id) VALUES ('t1', 'p1')").run();
  return d;
}
function touch(p: string): string { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, '# x\n'); return p; }

function groupG1(): void {
  console.log('\n【G1】M-34 补登记根围栏/噪声过滤 + 历史只标记');
  const db = mkArtifactDb();
  const inside = touch(path.join(workDir, 'docs/real.md'));
  const probeInside = touch(path.join(workDir, 'scripts/_probe_x.py'));
  const outsideTmp = touch(path.join(tmpRoot, 'probe_evt.ts')); // 工作目录之外（临时根内）
  for (const fp of [inside, probeInside, outsideTmp]) {
    db.prepare('INSERT INTO wa_task_files (task_id, path) VALUES (?, ?)').run('t1', fp);
  }
  const plan = planClaimRegistrations(db, { taskId: 't1', projectId: 'p1', dataDir: path.join(workDir, 'data') });
  eq(plan.candidates, [inside], 'G1-1 只把工作目录内真实文件列为候选');
  const reasons = Object.fromEntries(plan.entries.map((e) => [path.basename(e.path), e.reason]));
  eq([reasons['probe_evt.ts'], reasons['_probe_x.py']], ['out_of_root', 'probe'], 'G1-2 根外临时件=out_of_root / 探针=probe');
  const r = registerClaimedArtifacts(db, { taskId: 't1', projectId: 'p1', via: 'rr', dataDir: path.join(workDir, 'data') });
  eq(r.created, 1, 'G1-3 补登记只建工作目录内 1 行（根外不建）');
  const paths = (db.prepare('SELECT file_path FROM wa_deliverables').all() as Array<{ file_path: string }>).map((x) => x.file_path);
  eq(paths, [inside], 'G1-4 库内恰 1 条且=工作目录内文件');

  // 历史标记：/tmp 探针 + 工作目录内 _probe_s1_db（已删悬空）标 retired；真实成果不动
  const db2 = mkArtifactDb();
  const real = touch(path.join(workDir, 'docs/keep.md'));
  for (const [id, fp, st] of [['d1', outsideTmp, 'completed'], ['d2', path.join(workDir, 'scripts/_probe_s1_db.py'), 'completed'], ['d3', real, 'completed']] as const) {
    db2.prepare('INSERT INTO wa_deliverables (id, project_id, task_id, type, file_path, status) VALUES (?, ?, ?, ?, ?, ?)').run(id, 'p1', 't1', 'doc', fp, st);
  }
  const rr1 = retireOutOfRootTempDeliverables(db2);
  eq(rr1.retired, 2, 'G1-5 历史探针/根外临时件标记 retired 2 件');
  const st = (id: string) => (db2.prepare('SELECT status, verified_via FROM wa_deliverables WHERE id = ?').get(id) as { status: string; verified_via?: string });
  eq([st('d1').status, st('d2').status, st('d3').status], ['retired', 'retired', 'completed'], 'G1-6 反证：真实成果 still completed');
  ok(st('d1').verified_via === 'out_of_root_cleanup', 'G1-7 留痕 verified_via=out_of_root_cleanup');
  eq(retireOutOfRootTempDeliverables(db2).retired, 0, 'G1-8 幂等：再次调用 retired 0');
}

function groupG2(): void {
  console.log('\n【G2】M-17 IM 选项作答事件带 value');
  const src = readCode('apps/worker-ant-desktop/src/main/services/im-router.ts');
  // zx_20261220_3 S6：选项与多选统一走 approvalReplyValue（单选仍=msgText，多选=X + Z）。
  ok(src.includes('const replyValue = approvalReplyValue(reply, msgText);') && src.includes('...(isOptionMatch ? { value: replyValue } : {})'), 'G2-1 内存审批路：选项匹配时 value=replyValue（单选即 msgText）');
  ok(src.includes('const value = approvalReplyValue(r.reply, msgText);') && src.includes('...(isOption ? { value } : {})'), 'G2-2 DB 回退路：选项匹配时 value=msgText（多选=拼接）');
  ok(!/source: 'im', decision: 'confirm' \}\)/.test(src), 'G2-3 反证：不再有无 value 的裸 confirm 作答（选项分支已补）');
}

function groupG3(): void {
  console.log('\n【G3】M-36 人工收口账目补齐（cost_estimate / 两口径 tokens 说明）');
  const d = new DatabaseSync(':memory:');
  d.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT \'{}\')');
  const baseCtx = {
    tokens_used: 9435024, cost_used: 19.403922,
    execution_metrics: { totalTokens: 10167504 },
    model_selection: { model: 'deepseek-v4-flash' },
  };
  d.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t-man', JSON.stringify(baseCtx));
  const r1 = backfillManualCompletionAccounting(d as never, 't-man');
  eq(r1, { filledCost: true, tokenViewsDiffer: true }, 'G3-1 首次补齐：filledCost + tokenViewsDiffer 均 true');
  const ctx1 = JSON.parse((d.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t-man') as { context_json: string }).context_json);
  eq([ctx1.cost_estimate.cost, ctx1.cost_estimate.currency, ctx1.cost_estimate.source], [19.403922, 'CNY', 'manual_updateStatus_backfill'], 'G3-2 cost_estimate 按已落账真值补出（不编数）');
  ok(ctx1.token_accounting && ctx1.token_accounting.tokens_used === 9435024 && ctx1.token_accounting.execution_metrics_total === 10167504,
    'G3-3 token_accounting 记两口径差异（tokens_used=主账 / execution_metrics=含附属）');
  const r2 = backfillManualCompletionAccounting(d as never, 't-man');
  eq(r2, { filledCost: false, tokenViewsDiffer: false }, 'G3-4 幂等：二次调用无变化');
  // 反证：已有 cost_estimate 不被改写
  d.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t-keep', JSON.stringify({ ...baseCtx, cost_estimate: { cost: 1.23, currency: 'CNY', source: 'engine' } }));
  backfillManualCompletionAccounting(d as never, 't-keep');
  const ctxKeep = JSON.parse((d.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t-keep') as { context_json: string }).context_json);
  eq([ctxKeep.cost_estimate.cost, ctxKeep.cost_estimate.source], [1.23, 'engine'], 'G3-5 反证：既有 cost_estimate 原样保留');
  const ipc = readCode('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
  ok(ipc.includes('backfillManualCompletionAccounting(db, id)'), 'G3-6 接线：task:updateStatus completed 分支调用补齐');
}

function groupG4(): void {
  console.log('\n【G4】M-06 压缩摘要保留最近 ask_user 题干+选项+裁定');
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, acceptance_criteria TEXT DEFAULT '', status TEXT DEFAULT 'executing', context_json TEXT DEFAULT '{}');
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT, type TEXT DEFAULT 'doc', file_path TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, aggregate_type TEXT, aggregate_id TEXT, event_type TEXT, payload TEXT, occurred_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
  `);
  d.prepare('INSERT INTO wa_tasks (id, acceptance_criteria, status, context_json) VALUES (?, ?, ?, ?)').run('t1', '只出方案', 'executing', JSON.stringify({ task_goal: { goal: '出方案' } }));
  d.prepare("INSERT INTO wa_event_log (aggregate_type, aggregate_id, event_type, payload) VALUES ('task','t1','task.awaiting_input',?)").run(JSON.stringify({
    question: '本轮聚焦哪 2~3 个域？', options: ['A：Token 效率', 'B：任务启动/调度效率', 'E：精选 3~5 条理论映射'],
  }));
  d.prepare("INSERT INTO wa_event_log (aggregate_type, aggregate_id, event_type, payload) VALUES ('task','t1','task.answer_recorded',?)").run(JSON.stringify({ value: 'A + B + E', source: 'gui' }));
  const round = readLatestAskRound(d as never, 't1');
  ok(round.includes('本轮聚焦哪 2~3 个域') && round.includes('A：Token 效率') && round.includes('E：精选 3~5 条理论映射') && round.includes('A + B + E'),
    'G4-1 最近一轮 ask_user 题干+选项原文+裁定均保留', round.slice(0, 120));
  const block = readTaskInvariantBlock(d as never, 't1');
  ok(block.includes('最近一轮 ask_user 问答') && block.includes('E：精选 3~5 条理论映射'), 'G4-2 不变量块含选项语义（压缩不再丢 A/B/E 含义）');
  // 回退：answer_recorded value 为空（历史 IM 作答）→ 取 user 会话行
  d.prepare("INSERT INTO wa_event_log (aggregate_type, aggregate_id, event_type, payload) VALUES ('task','t1','task.answer_recorded',?)").run(JSON.stringify({ value: null, source: 'im' }));
  d.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES ('c1','t1','user','[用户选择: A]')").run();
  ok(readLatestAskRound(d as never, 't1').includes('[用户选择: A]'), 'G4-3 反证回退：event value 空时取 user 会话行');
  // 反证：无 ask 事件 ⇒ 无该段
  const d2 = new DatabaseSync(':memory:');
  d2.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, acceptance_criteria TEXT, status TEXT, context_json TEXT); CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT, type TEXT, file_path TEXT, created_at TEXT); CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY, aggregate_id TEXT, event_type TEXT, payload TEXT); CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT);`);
  d2.prepare("INSERT INTO wa_tasks VALUES ('t2','', 'executing', '{\"task_goal\":{\"goal\":\"x\"}}')").run();
  ok(!readTaskInvariantBlock(d2 as never, 't2').includes('最近一轮 ask_user 问答'), 'G4-4 反证：无 ask_user 问答 ⇒ 无该段');
  ok(buildTaskInvariantBlock({ goal: 'x', latestAskRound: round }).includes('选项：') && buildTaskInvariantBlock({ goal: 'x' }).length <= 1000, 'G4-5 块有界且含选项');
}

function main(): void {
  checkBuildPins(ok);
  groupG1();
  groupG2();
  groupG3();
  groupG4();
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
