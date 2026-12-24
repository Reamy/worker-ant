/**
 * zx_20261130_5 受控复跑（node:sqlite 内存库行为 + 源码静态防回归；绝不触碰开发库）。
 *
 * 分组：
 *   A 关联继承：自动拆解子任务继承父任务方案关联（scheme_ref）
 *   B 判型与板主：.tsx 判 code / 只扫真方案文档 / 实施子任务不自建板
 *   C 后台作业：leftover 不自动 resume / 任务详情可读 / finalize 闸
 *   D 完成账：0 步 0 成果人工收口须 override
 *   E 测试口径：*.tsbuildinfo 判噪声 / ABI 预检
 *   F 通知与步数：父通知含 paused 待处置 / 里程碑数派生步数
 *   Z build pins
 *
 * 运行：apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261130_5.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import * as ta from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import * as dl from '../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js';
import * as dtypes from '../apps/worker-ant-desktop/src/main/core/deliverable-types.js';
import * as decomp from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';
import * as bg from '../apps/worker-ant-desktop/src/main/core/background-jobs.js';
import * as sb from '../apps/worker-ant-desktop/src/main/core/step-budget.js';
import * as ic from '../apps/worker-ant-desktop/src/main/core/improvement-cards.js';
import { checkParentTaskAfterChildDone } from '../apps/worker-ant-desktop/src/main/core/jobs/ai-task.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire('node:sqlite') as { DatabaseSync: new (p?: string) => { exec: (s: string) => void } };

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
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const DESKTOP_SRC = path.join(ROOT, 'apps/worker-ant-desktop/src/main');
const readSrc = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(DESKTOP_SRC, rel), 'utf-8')).join('\n');

type SQLite = { prepare: (s: string) => { all: (...a: unknown[]) => unknown[]; get: (...a: unknown[]) => unknown; run: (...a: unknown[]) => { changes: number } } };
function makeDecomposeDb(): SQLite {
  const db = new DatabaseSync(':memory:') as unknown as SQLite;
  db.exec(`CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '', working_dir TEXT DEFAULT '', context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, description TEXT DEFAULT '', status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', priority INTEGER DEFAULT 0, depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '', source TEXT DEFAULT 'user', acceptance_criteria TEXT DEFAULT '', position_id TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL, content TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT, type TEXT DEFAULT 'doc', name TEXT DEFAULT '', file_path TEXT, status TEXT DEFAULT 'draft');`);
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('proj', '试作项目', '')").run();
  db.prepare("INSERT INTO wa_settings (key, value) VALUES ('engine.plan_auto_decompose', 'true')").run();
  return db;
}

function makeOpsDb(): SQLite {
  const db = new DatabaseSync(':memory:') as unknown as SQLite;
  db.exec(`CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, description TEXT DEFAULT '', status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', priority INTEGER DEFAULT 0, depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '', source TEXT DEFAULT 'user', acceptance_criteria TEXT DEFAULT '', position_id TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL, content TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT, type TEXT DEFAULT 'doc', name TEXT DEFAULT '', file_path TEXT, status TEXT DEFAULT 'draft');
CREATE TABLE wa_notifications (id TEXT PRIMARY KEY, event_id TEXT, type TEXT NOT NULL, task_id TEXT, project_id TEXT, title TEXT NOT NULL, body TEXT, read_at TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT, payload TEXT, status TEXT DEFAULT 'pending', error TEXT, created_at TEXT DEFAULT (datetime('now')), started_at TEXT, completed_at TEXT, updated_at TEXT DEFAULT (datetime('now')));`);
  return db;
}

function makeImprovementDb(): SQLite {
  const db = new DatabaseSync(':memory:') as unknown as SQLite;
  db.exec(`CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT, working_dir TEXT);
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, source TEXT, source_ref TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_simplification_reports (id TEXT PRIMARY KEY, findings TEXT, severity_counts TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_self_evolve_proposals (id TEXT PRIMARY KEY, kind TEXT, target TEXT, payload_json TEXT, status TEXT, source TEXT, note TEXT, created_at TEXT DEFAULT (datetime('now')), decided_at TEXT, decided_by TEXT, rollback_point TEXT, apply_result TEXT);`);
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('P', '工蚁', '/repo/worker-ant')").run();
  const findings = [
    { type: 'dead_config', location: '项目工蚁工作目录', severity: 'low', description: '26 个文件未关联', suggestion: '清理' },
    { type: 'dead_config', location: 'wa_jobs', severity: 'medium', description: '7745 条旧作业', suggestion: '清理作业' },
  ];
  db.prepare("INSERT INTO wa_simplification_reports (id, findings, severity_counts) VALUES ('r1', ?, '{}')").run(JSON.stringify(findings));
  db.prepare("INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, source, note) VALUES ('p1','rule','self_rules.x','{}','pending','test','全局规则提案')").run();
  return db;
}

/* ── A 关联继承 ───────────────────────────────────────────────────────── */

async function sectionA(): Promise<void> {
  console.log('\n【A】自动拆解继承 scheme_ref');
  const items = [
    { title: '甲任务', description: '做甲', acceptance_criteria: '甲可核', purpose: '服务父目标' },
    { title: '乙任务', description: '做乙', acceptance_criteria: '乙可核', purpose: '服务父目标' },
  ];
  const deps = {
    async resolveModel() { return { url: 'http://stub', api_key: 'k', model_name: 'stub' }; },
    async chat() { return { ok: true as const, text: JSON.stringify(items) }; },
  };
  const run = async (ctx: Record<string, unknown>) => {
    const db = makeDecomposeDb();
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('p1','proj','父','x','paused',?)").run(JSON.stringify(ctx));
    await decomp.autoDecomposeForTask({
      db: db as never, taskId: 'p1', projectId: 'proj', goal: '拆两件', depth: 0,
      getDeps: async () => deps as never, label: '任务启动', noDepWhen: '立即启动',
    });
    return db.prepare("SELECT context_json FROM wa_tasks WHERE parent_task_id='p1' ORDER BY rowid").all() as Array<{ context_json: string }>;
  };

  const withRef = await run({ scheme_ref: { plan_task_id: 'P' } });
  eq(withRef.length, 2, 'A1 实建 2 条');
  eq(withRef.map((r) => JSON.parse(r.context_json).scheme_ref?.plan_task_id), ['P', 'P'], 'A2 父有 scheme_ref ⇒ 两条子任务都继承');

  const noRef = await run({});
  eq(noRef.map((r) => JSON.parse(r.context_json).scheme_ref), [undefined, undefined], 'A3 父无 scheme_ref ⇒ 子任务不凭空造');

  // contextExtra 显式覆盖优先
  const db2 = makeDecomposeDb();
  db2.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('p2','proj','父','x','paused',?)").run(JSON.stringify({ scheme_ref: { plan_task_id: 'P' } }));
  decomp.planSubtasksFromTemplate(db2 as never, {
    parentTaskId: 'p2', projectId: 'proj', depth: 0, source: 'auto-decompose',
    template: items.map((t) => ({ ...t, acceptance_source: 'model' as const })),
    contextExtra: { scheme_ref: { plan_task_id: 'X' } },
  });
  const rows2 = db2.prepare("SELECT context_json FROM wa_tasks WHERE parent_task_id='p2'").all() as Array<{ context_json: string }>;
  eq(rows2.map((r) => JSON.parse(r.context_json).scheme_ref?.plan_task_id), ['X', 'X'], 'A4 contextExtra 显式方案覆盖父继承');
}

/* ── B 判型与板主 ─────────────────────────────────────────────────────── */

function sectionB(): void {
  console.log('\n【B】.tsx 判 code / 只扫方案文档 / 实施子任务不自建板');

  eq(dtypes.deliverableTypeForPath('/repo/apps/worker-ant-desktop/renderer/src/pages/PeersPage.tsx'), 'code', 'B1 .tsx ⇒ code');
  eq(dtypes.deliverableTypeForPath('/repo/apps/worker-ant-desktop/renderer/src/pages/PeersPage.jsx'), 'code', 'B2 .jsx ⇒ code');
  eq(dtypes.deliverableTypeForPath('plans/improve/x.md'), 'doc', 'B3 .md 仍 doc');
  eq(dtypes.deliverableTypeForPath('src/a.ts'), 'code', 'B4 .ts 仍 code（反证不误伤）');

  const isPlan = (dl as unknown as { isPlanDocPath?: (p: string) => boolean }).isPlanDocPath;
  eq(typeof isPlan, 'function', 'B5 isPlanDocPath 已导出');
  if (typeof isPlan === 'function') {
    ok(isPlan('plans/improve/x.md'), 'B6 .md 是方案文档');
    ok(isPlan('plans/x.txt'), 'B7 .txt 是方案文档');
    ok(!isPlan('apps/worker-ant-desktop/renderer/src/pages/PeersPage.tsx'), 'B8 .tsx 不是方案文档（反证）');
  }

  const owner = (ta as unknown as { milestoneBoardOwnerForTask?: (o: Record<string, unknown>) => string | null }).milestoneBoardOwnerForTask;
  eq(typeof owner, 'function', 'B9 milestoneBoardOwnerForTask 已导出');
  if (typeof owner === 'function') {
    eq(owner({ explicitPlanTaskId: null, ancestorPlanTaskId: 'PLAN', taskId: 'M1', hasParent: true }), 'PLAN', 'B10 有祖先板 ⇒ 落祖先板');
    eq(owner({ explicitPlanTaskId: 'EX', ancestorPlanTaskId: 'PLAN', taskId: 'M1', hasParent: true }), 'EX', 'B11 显式关联优先');
    eq(owner({ explicitPlanTaskId: null, ancestorPlanTaskId: null, taskId: 'M1', hasParent: true }), null, 'B12 有父无板 ⇒ 不自建');
    eq(owner({ explicitPlanTaskId: null, ancestorPlanTaskId: null, taskId: 'P', hasParent: false }), 'P', 'B13 无父方案根任务 ⇒ 可自建');
  }

  const cf = readSrc('core/tools/control-finalize.ts');
  ok(cf.includes('isPlanDocPath'), 'B14 收口登记只扫方案文档');
  ok(cf.includes('milestoneBoardOwnerForTask') || cf.includes('resolveAncestorSchemeRef'), 'B15 板主走显式/祖先解析');
  ok(fs.existsSync(path.join(ROOT, 'scripts/repair_zx_20261130_5_milestones.ts')), 'B16 假板清理脚本在册');
}

/* ── C 后台作业 ───────────────────────────────────────────────────────── */

function sectionC(): void {
  console.log('\n【C】后台作业：leftover 不当作终态 / 任务详情可见 / finalize 闸');

  const verdict = (bg as unknown as { backgroundWaitVerdict?: (s: string) => string }).backgroundWaitVerdict;
  eq(typeof verdict, 'function', 'C1 backgroundWaitVerdict 已导出');
  if (typeof verdict === 'function') {
    eq(verdict('exited'), 'resume', 'C2 exited ⇒ 恢复');
    eq(verdict('stopped'), 'resume', 'C3 用户停止 ⇒ 恢复（如实报告）');
    eq(verdict('leftover'), 'wait-leftover', 'C4 leftover ⇒ 继续等/通知（不恢复）');
    eq(verdict('unsupported'), 'wait-unsupported', 'C5 unsupported ⇒ 继续等/通知');
    eq(verdict('running'), 'wait', 'C6 running ⇒ 等');
  }
  const blocking = (bg as unknown as { isBlockingBackgroundStatus?: (s: string) => boolean }).isBlockingBackgroundStatus;
  eq(typeof blocking, 'function', 'C7 isBlockingBackgroundStatus 已导出');
  if (typeof blocking === 'function') {
    ok(blocking('running') && blocking('leftover'), 'C8 running/leftover 阻塞收口');
    ok(!blocking('exited') && !blocking('stopped'), 'C9 exited/stopped 不阻塞（反证）');
  }

  const sched = readSrc('core/task-scheduler.ts');
  ok(sched.includes('backgroundWaitVerdict'), 'C10 调度器用统一 verdict，不再把 leftover 当终态');
  const cf = readSrc('core/tools/control-finalize.ts');
  const ctl = readSrc('core/tools/control.ts');
  ok(cf.includes('blockingBackgroundJobs') && ctl.includes('blockingBackgroundJobs'), 'C11 finalize/update_task_status 均接后台作业闸');
  const ipc = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/lib/ipc.ts'), 'utf-8');
  ok(ipc.includes("'background:list'") || ipc.includes('background:'), 'C12 renderer IPC 暴露后台作业读口');
  const tdp = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'), 'utf-8');
  ok(tdp.includes('TaskBackgroundJobs'), 'C13 任务详情挂后台作业卡');
  ok(fs.existsSync(path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/components/task/TaskBackgroundJobs.tsx')), 'C14 后台作业卡组件在册');
}

/* ── D 完成账 ─────────────────────────────────────────────────────────── */

function sectionD(): void {
  console.log('\n【D】0 步 0 成果人工收口须 override');

  const need = (ta as unknown as { manualCompletionNeedsOverride?: (ctx: Record<string, unknown>, n: number) => boolean }).manualCompletionNeedsOverride;
  eq(typeof need, 'function', 'D1 manualCompletionNeedsOverride 已导出');
  if (typeof need === 'function') {
    eq(need({}, 0), true, 'D2 无摘要/无验收/0 成果 ⇒ 需要 override');
    eq(need({ completion_summary: '做了事' }, 0), false, 'D3 有摘要 ⇒ 不需要（反证）');
    eq(need({ acceptance_check: { verified: true } }, 0), false, 'D4 有验收 ⇒ 不需要（反证）');
    eq(need({}, 1), false, 'D5 有成果 ⇒ 不需要（反证）');
    eq(need({ completion_override: { reason: 'x' } }, 0), false, 'D6 已有 override ⇒ 不重复要求');
  }
  const ctl = readSrc('core/tools/control.ts');
  ok(ctl.includes('manualCompletionNeedsOverride'), 'D7 update_task_status 完成路径接统一判据');
  ok(ctl.includes('[人工收口]'), 'D8 人工收口落系统行');
  const cf = readSrc('core/tools/control-finalize.ts');
  ok(cf.includes('completion_override') || cf.includes('人工收口'), 'D9 父 finalize 点名人工收口子任务');
}

/* ── E 测试口径 ───────────────────────────────────────────────────────── */

async function sectionE(): Promise<void> {
  console.log('\n【E】*.tsbuildinfo 判噪声 / ABI 预检');

  const isBuild = (dl as unknown as { isBuildCachePath?: (p: string) => boolean }).isBuildCachePath;
  eq(typeof isBuild, 'function', 'E1 isBuildCachePath 已导出');
  if (typeof isBuild === 'function') {
    ok(isBuild('/repo/apps/worker-ant-desktop/renderer/tsconfig.tsbuildinfo'), 'E2 *.tsbuildinfo ⇒ 构建缓存');
    ok(!isBuild('/repo/src/x.ts'), 'E3 源码 ⇒ 不是构建缓存（反证）');
  }

  const abi = await import('./lib/rr-abi.mjs') as unknown as { readNodeModuleVersion?: (p: string) => number | null };
  eq(typeof abi.readNodeModuleVersion, 'function', 'E4 rr-abi.readNodeModuleVersion 已导出');
  if (typeof abi.readNodeModuleVersion === 'function') {
    const tmp = path.join(ROOT, 'data', `tmp-abi-${process.pid}.node`);
    try {
      fs.writeFileSync(tmp, Buffer.from('\x00node_register_module_v133\x00'));
      eq(abi.readNodeModuleVersion(tmp), 133, 'E5 从二进制读 NODE_MODULE_VERSION');
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch { /* 清理失败不阻断 */ }
    }
  }
  const runner = fs.readFileSync(path.join(ROOT, 'scripts/run-rr-all.mjs'), 'utf-8');
  ok(runner.includes('readNodeModuleVersion') || runner.includes('abiPreflight'), 'E6 run-rr-all 接 ABI 预检');
}

/* ── F 通知与步数 ─────────────────────────────────────────────────────── */

function sectionF(): void {
  console.log('\n【F】父通知含 paused 待处置 / 里程碑数派生步数');

  const db = makeOpsDb();
  db.prepare('INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES (?, ?, ?, ?, ?)')
    .run('P', 'proj', '父', 'paused', JSON.stringify({ pause_reason: 'children_incomplete' }));
  db.prepare('INSERT INTO wa_tasks (id, project_id, title, status, parent_task_id) VALUES (?, ?, ?, ?, ?)').run('C-F', 'proj', '失败子', 'failed', 'P');
  db.prepare('INSERT INTO wa_tasks (id, project_id, title, status, parent_task_id, context_json) VALUES (?, ?, ?, ?, ?, ?)')
    .run('C-P', 'proj', '暂停子', 'paused', 'P', JSON.stringify({ pause_reason: 'acceptance_failed' }));
  checkParentTaskAfterChildDone(db as never, 'C-F');
  const n = db.prepare("SELECT body FROM wa_notifications WHERE task_id='P' ORDER BY rowid DESC LIMIT 1").get() as { body?: string } | undefined;
  const body = String(n?.body ?? '');
  ok(body.includes('失败子') && body.includes('暂停子'), 'F1 父通知同时点名 failed 与 paused 待处置子任务');
  ok(body.includes('暂停待处置'), 'F2 父通知文案含「暂停待处置」');

  const base = sb.resolveMaxSteps(20, 1, 0, 0, 0);
  const multi = sb.resolveMaxSteps(20, 1, 0, 0, 3);
  ok(multi > base, 'F3 3 个里程碑 ⇒ 步数预算方向性增加', `${base} -> ${multi}`);
  eq(sb.resolveMaxSteps(20, 1, 0, 0, 1), base, 'F4 单里程碑/旧调用逐字不变（反证）');

  const ait = readSrc('core/jobs/ai-task.ts');
  ok(ait.includes('pausedNeedingAction'), 'F5 父通知实现含 pausedNeedingAction');
}

/* ── G 项目改进建议 ───────────────────────────────────────────────────── */

function sectionG(): void {
  console.log('\n【G】项目详情的改进建议只含本项目相关');
  const db = makeImprovementDb();
  const scoped = ic.buildImprovementCards(db as never, { projectId: 'P' });
  eq(scoped.cards.map((c) => c.location), ['项目工蚁工作目录'], 'G1 项目页只留本项目 location 的简化发现');
  ok(!scoped.cards.some((c) => c.kind === 'evolve_proposal'), 'G2 全局自省提案不进项目页');
  ok(!scoped.cards.some((c) => c.location === 'wa_jobs'), 'G3 全局 wa_jobs 发现不进项目页（反证）');
  const all = ic.buildImprovementCards(db as never, {});
  ok(all.cards.length >= 3 && all.cards.some((c) => c.kind === 'evolve_proposal'), 'G4 全局调用仍能看到全部（反证不误伤）');
}

/* ── H 方案板即时刷新 ─────────────────────────────────────────────────── */

function sectionH(): void {
  console.log('\n【H】落地任务选择后即时刷新');
  const hook = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts'), 'utf-8');
  ok(/await invoke\('plan:milestoneSet'[\s\S]{0,500}?setPlanMilestones\(/.test(hook),
    'H1 bindLanding 成功后先更新本地 planMilestones（不退出重进即可见）');
  ok(/await invoke\('plan:milestoneSet'[\s\S]{0,700}?setPlanTick\(/.test(hook),
    'H2 随后 planTick 触发服务端真值刷新');
  ok(/implemented_title/.test(hook) && /implemented_by_task_id: landingId/.test(hook),
    'H3 本地行同时落 implemented_by_task_id 与落地任务标题');
  const ms = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/components/task/TaskMilestones.tsx'), 'utf-8');
  const picker = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/components/task/TaskPickerDialog.tsx'), 'utf-8');
  ok(/landingFor/.test(ms) && /<TaskPickerDialog/.test(ms) && /fixed inset-0 z-50/.test(picker),
    'H4 落地任务改用统一选择器 + 固定浮层（不再依赖原生 select 弹层）');
  ok(/bindLanding\(landingFor, id, title\)/.test(ms) && /onClose=\{\(\) => setLandingFor\(null\)\}/.test(ms),
    'H5 选中即绑定并关闭浮层（不退出重进）');
}

async function main(): Promise<void> {
  await sectionA();
  sectionB();
  sectionC();
  sectionD();
  await sectionE();
  sectionF();
  sectionG();
  sectionH();

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
