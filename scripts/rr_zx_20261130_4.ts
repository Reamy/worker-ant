/**
 * zx_20261130_4 受控复跑（node:sqlite 内存库行为 + 源码静态防回归；绝不触碰开发库）。
 *
 * 分组：
 *   A 号段：声明式 S 前缀在 collectMilestones / milestoneTitledRefsIn / 提示词 / 关联 / 回写生效
 *   B 容量：里程碑数 >5 时拆解列全、分批建、余量滚动
 *   C 账洁：引擎数据与构建缓存不进成果账/充分性门禁
 *   D 故障：transport 不误杀、自愈真因进通知、父 children_failed 通知
 *   E 步数：上限文案用进度、收口提醒
 *   F 验：renderer typecheck、rr --skip-env
 *   Z build pins
 *
 * 运行：./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261130_4.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  collectMilestones,
  milestoneTitledRefsIn,
  milestonePrefixOf,
  resolveTaskMilestoneLink,
  writeMilestoneDone,
  backfillBoardRemainderToSelf,
  MAX_CHILD_BREADTH,
} from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import * as decomp from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';
import { isEngineDataArtifact } from '../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js';
import * as dl from '../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js';
import { docValidationTargets } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import * as ee from '../apps/worker-ant-desktop/src/main/core/exec-error.js';
import { buildTaskNotice } from '../apps/worker-ant-desktop/src/main/core/task-notice.js';
import { reconcileStalledSubtasks } from '../apps/worker-ant-desktop/src/main/core/self-healing-monitor.js';
import { checkParentTaskAfterChildDone } from '../apps/worker-ant-desktop/src/main/core/jobs/ai-task.js';
import * as sb from '../apps/worker-ant-desktop/src/main/core/step-budget.js';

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

function makeDb(): SQLite {
  const db = new DatabaseSync(':memory:') as unknown as SQLite;
  db.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, title TEXT, description TEXT, project_id TEXT, parent_task_id TEXT, context_json TEXT);
CREATE TABLE wa_plan_milestones (id TEXT PRIMARY KEY, project_id TEXT, plan_task_id TEXT NOT NULL, milestone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', implemented_by_task_id TEXT, updated_at TEXT);
CREATE TABLE wa_projects (id TEXT PRIMARY KEY, working_dir TEXT);
CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT, type TEXT NOT NULL, name TEXT DEFAULT '', file_path TEXT);`);
  return db;
}

/** 与生产同形的拆解夹具（`planSubtasksFromTemplate` / `autoDecomposeForTask` 的 INSERT 逐列对齐）。 */
function makeDecomposeDb(): SQLite {
  const db = new DatabaseSync(':memory:') as unknown as SQLite;
  db.exec(`CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '', working_dir TEXT DEFAULT '', context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, description TEXT DEFAULT '', status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', priority INTEGER DEFAULT 0, depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '', source TEXT DEFAULT 'user', acceptance_criteria TEXT DEFAULT '', position_id TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL, content TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));`);
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('proj', '试作项目', '')").run();
  return db;
}

/** 通知/自愈/父因由共用的操作面夹具（列与生产同形）。 */
function makeOpsDb(): SQLite {
  const db = new DatabaseSync(':memory:') as unknown as SQLite;
  db.exec(`CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, description TEXT DEFAULT '', status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', workflow_config TEXT DEFAULT '{}', priority INTEGER DEFAULT 0, depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '', source TEXT DEFAULT 'user', acceptance_criteria TEXT DEFAULT '', aggregate_version INTEGER DEFAULT 0, position_id TEXT NOT NULL DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL, content TEXT DEFAULT '', tool_calls TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT, payload TEXT, status TEXT DEFAULT 'pending', error TEXT, created_at TEXT DEFAULT (datetime('now')), started_at TEXT, completed_at TEXT, updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT, name TEXT, type TEXT DEFAULT 'doc', status TEXT DEFAULT 'active', is_primary INTEGER DEFAULT 0, file_path TEXT, description TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_notifications (id TEXT PRIMARY KEY, event_id TEXT, type TEXT NOT NULL, task_id TEXT, project_id TEXT, title TEXT NOT NULL, body TEXT, read_at TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_self_healing_logs (id TEXT PRIMARY KEY, anomaly TEXT NOT NULL, action TEXT NOT NULL, success INTEGER DEFAULT 0, detail TEXT, created_at TEXT DEFAULT (datetime('now')), outcome TEXT);
CREATE TABLE wa_im_notify_log (id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', task_id TEXT DEFAULT '', kind TEXT NOT NULL, suppressed INTEGER DEFAULT 0, outcome TEXT DEFAULT '', detail TEXT DEFAULT '', at INTEGER NOT NULL);`);
  return db;
}

/* ── A 号段 ───────────────────────────────────────────────────────────── */

function sectionA(): void {
  console.log('\n【A】声明式里程碑号段贯通');

  const decl = [
    '> 里程碑编号：S1–S4',
    '',
    '### S1 记忆强度与衰减可见',
    '### S2 · 再巩固留痕',
    '### S3: 三中心迁移全景',
    '| **S4** | 三类提案同尺 | 一 |',
  ].join('\n');
  eq([...collectMilestones(decl)].sort(), ['S1', 'S2', 'S3', 'S4'], 'A1 带声明 ⇒ collectMilestones 取 S1–S4');
  const titled = Object.fromEntries(milestoneTitledRefsIn(decl));
  eq(titled['S1'], '记忆强度与衰减可见', 'A2 标题行 S1 取到名字');
  eq(titled['S2'], '再巩固留痕', 'A3 标题行 `S2 ·` 剥分隔符');
  eq(titled['S3'], '三中心迁移全景', 'A4 标题行 `S3:` 剥分隔符');
  eq(titled['S4'], '三类提案同尺', 'A5 加粗表格单元格 `| **S4** | 名字 |` 取到名字');

  const plainM = '### M1 甲\n### M2 乙\n';
  eq([...collectMilestones(plainM)].sort(), ['M1', 'M2'], 'A6 无声明仍只认 M（反证不猜 S）');
  eq(Object.fromEntries(milestoneTitledRefsIn(plainM))['M1'], '甲', 'A7 无声明 M 标题仍可读');

  const range = (decomp as unknown as { decomposeSubtaskRange?: (xs: string[]) => { min: number; max: number } }).decomposeSubtaskRange;
  eq(typeof range, 'function', 'A8 decomposeSubtaskRange 已导出');
  if (typeof range === 'function') {
    eq(range(['S1', 'S2']), { min: 2, max: 5 }, 'A9 少于 5 个 ⇒ max 仍为广度闸');
    eq(range(['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8']), { min: 2, max: 8 }, 'A10 8 个 ⇒ max 由标签数派生');
  }

  const prompt = decomp.buildDecomposePrompt('做一件事', undefined, 'S1 甲、S2 乙');
  ok(prompt.includes('S1 甲') && prompt.includes('S2 乙'), 'A11 提示词带上 S 标签与名字');
  ok(!prompt.includes('M<i>'), 'A12 提示词不再硬编码 M<i> 占位符（fail 说明仍写死 M）');

  const hintFromDocs = (decomp as unknown as { milestoneHintFromDocs?: (texts: string[]) => string }).milestoneHintFromDocs;
  eq(typeof hintFromDocs, 'function', 'A13 milestoneHintFromDocs 已导出');
  if (typeof hintFromDocs === 'function') {
    eq(hintFromDocs([decl]), 'S1 记忆强度与衰减可见、S2 再巩固留痕、S3 三中心迁移全景、S4 三类提案同尺', 'A14 文档提示含 S 号与名字');
    eq(hintFromDocs(['### S1 甲\n']), '', 'A15 不足 2 个 ⇒ 空串（不拿 1 个冒充切片）');
  }

  // 目录路径（无 .md）也要能读到同名 .md
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-20261130_4-a-'));
  try {
    fs.mkdirSync(path.join(tmp, 'plans/improve'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'plans/improve/zx_demo.md'), decl);
    const db = makeDb();
    db.prepare('INSERT INTO wa_projects (id, working_dir) VALUES (?, ?)').run('proj', tmp);
    const h1 = decomp.milestoneHintOf(db as unknown as Parameters<typeof decomp.milestoneHintOf>[0], '按 plans/improve/zx_demo.md 实施', 'proj');
    const h2 = decomp.milestoneHintOf(db as unknown as Parameters<typeof decomp.milestoneHintOf>[0], '按 plans/improve/zx_demo 实施', 'proj');
    eq(h1, 'S1 记忆强度与衰减可见、S2 再巩固留痕、S3 三中心迁移全景、S4 三类提案同尺', 'A16 带 .md 路径读到声明与名字');
    eq(h2, h1, 'A17 目录路径（无 .md）自动补 .md 后同值');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 清理失败不阻断 */ }
  }

  // 关联与回写：板上有 S，子任务标题 S1 ⇒ 绑定；标题 M1 ⇒ 不串号
  const db = makeDb();
  db.prepare('INSERT INTO wa_tasks (id, title, project_id, parent_task_id) VALUES (?, ?, ?, ?)').run('P', '规划', 'proj', '');
  db.prepare('INSERT INTO wa_tasks (id, title, project_id, parent_task_id) VALUES (?, ?, ?, ?)').run('C', 'S1 记忆强度', 'proj', 'P');
  db.prepare('INSERT INTO wa_tasks (id, title, project_id, parent_task_id) VALUES (?, ?, ?, ?)').run('D', 'M1 甲', 'proj', 'P');
  db.prepare("INSERT INTO wa_plan_milestones (id, project_id, plan_task_id, milestone, status) VALUES ('m1', 'proj', 'P', 'S1', 'pending')").run();
  const link = resolveTaskMilestoneLink(db as unknown as Parameters<typeof resolveTaskMilestoneLink>[0], 'C', { scheme_ref: { plan_task_id: 'P' } });
  eq(link, { plan_task_id: 'P', milestone: 'S1' }, 'A18 板 S1 + 标题 S1 ⇒ 关联到 S1');
  const linkM = resolveTaskMilestoneLink(db as unknown as Parameters<typeof resolveTaskMilestoneLink>[0], 'D', { scheme_ref: { plan_task_id: 'P' } });
  eq(linkM, null, 'A19 同板 + 标题 M1 ⇒ 不串号（反证）');
  const done = writeMilestoneDone(db as unknown as Parameters<typeof writeMilestoneDone>[0], 'C', { scheme_ref: { plan_task_id: 'P' } });
  eq(done, { plan_task_id: 'P', milestone: 'S1' }, 'A20 writeMilestoneDone 返回 S1');
  eq(db.prepare("SELECT status, implemented_by_task_id FROM wa_plan_milestones WHERE milestone = 'S1'").get(), { status: 'done', implemented_by_task_id: 'C' }, 'A21 板上 S1 置 done 并绑定 C');

  // 编排父补归口：父自述 S1、板上 S1 未落地、无卡 ⇒ 以父为实施者落地
  const db2 = makeDb();
  db2.prepare('INSERT INTO wa_tasks (id, title, description, project_id, parent_task_id) VALUES (?, ?, ?, ?, ?)').run('P2', 'S1 编排', 'S1 全量回归', 'proj', '');
  db2.prepare('INSERT INTO wa_tasks (id, title, project_id, parent_task_id) VALUES (?, ?, ?, ?)').run('K', '别的卡', 'proj', 'P2');
  db2.prepare("INSERT INTO wa_plan_milestones (id, project_id, plan_task_id, milestone, status) VALUES ('m2', 'proj', 'P3', 'S1', 'pending')").run();
  const claim = backfillBoardRemainderToSelf(db2 as unknown as Parameters<typeof backfillBoardRemainderToSelf>[0], 'P2', { scheme_ref: { plan_task_id: 'P3' } });
  eq(claim, { planTaskId: 'P3', milestones: ['S1'] }, 'A22 父自述 S1 + 无卡 ⇒ 补归口到父');
}

/* ── B 容量 ───────────────────────────────────────────────────────────── */

async function sectionB(): Promise<void> {
  console.log('\n【B】里程碑数 >5：拆解列全、分批建、余量滚动');

  const labels = ['S1 甲', 'S2 乙', 'S3 丙', 'S4 丁', 'S5 戊', 'S6 己', 'S7 庚', 'S8 辛'];
  const prompt = decomp.buildDecomposePrompt('按八阶段推进', undefined, labels.join('、'));
  ok(prompt.includes('2-8'), 'B1 提示词条数上界由 8 个标签派生（2-8）');
  ok(prompt.includes('列全'), 'B2 超过广度闸时明说“列全”，不要求合并');

  const db = makeDecomposeDb();
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('p1', 'proj', '阶段实施', '按八阶段推进', 'paused', ?)")
    .run(JSON.stringify({ depth: 0, goal_summary: '兄弟键' }));
  const items = Array.from({ length: 8 }, (_, i) => ({
    title: `阶段${i + 1}`,
    description: `第 ${i + 1} 阶段的实施步骤`,
    acceptance_criteria: `第 ${i + 1} 阶段可核对`,
    purpose: '服务于父目标',
    ...(i === 7 ? { dependsOn: [1] } : {}),
  }));
  const deps = {
    async resolveModel() { return { url: 'http://stub', api_key: 'k', model_name: 'stub' }; },
    async chat() { return { ok: true as const, text: JSON.stringify(items) }; },
  };
  const r = await decomp.autoDecomposeForTask({
    db: db as unknown as Parameters<typeof decomp.autoDecomposeForTask>[0]['db'],
    taskId: 'p1', projectId: 'proj', goal: '按方案推进八阶段实施', depth: 0,
    getDeps: async () => deps as unknown as Awaited<ReturnType<Parameters<typeof decomp.autoDecomposeForTask>[0]['getDeps']>>,
    label: '任务启动', noDepWhen: '立即启动',
  });
  eq(r?.created, MAX_CHILD_BREADTH, 'B3 实建数仍等于广度闸（不全局放宽）');
  eq(r?.planned, 8, 'B4 规划数如实为 8');
  const st = decomp.deferredStateOf(db as unknown as Parameters<typeof decomp.deferredStateOf>[0], 'p1');
  eq(st?.remaining.length, 3, 'B5 未建 3 项登记为余量');
  eq(st?.remaining.map((x) => x.index), [6, 7, 8], 'B6 余量保留原模板序号');
  db.prepare("UPDATE wa_tasks SET status = 'completed' WHERE parent_task_id = 'p1'").run();
  const roll = decomp.createDeferredSubtasks(db as unknown as Parameters<typeof decomp.createDeferredSubtasks>[0], { parentTaskId: 'p1', projectId: 'proj' });
  eq(roll.created, 3, 'B7 槽位释放后滚动续建 3 项');
  eq(roll.remaining, 0, 'B8 余量清空');
}

/* ── C 账洁 ───────────────────────────────────────────────────────────── */

function sectionC(): void {
  console.log('\n【C】引擎数据与构建缓存不进成果账');

  const data = '/repo/data';
  ok(isEngineDataArtifact(`${data}/task_outputs/t/read_file_1.json`, data), 'C1 task_outputs 下的工具输出 ⇒ 引擎数据');
  ok(isEngineDataArtifact(`${data}/rr-timings.json`, data), 'C2 rr-timings.json ⇒ 引擎数据');
  ok(isEngineDataArtifact(`${data}/cron_heartbeat.json`, data), 'C3 cron_heartbeat.json ⇒ 引擎数据');
  ok(isEngineDataArtifact(`${data}/locks/x`, data), 'C4 locks 目录 ⇒ 引擎数据');
  ok(!isEngineDataArtifact(`${data}/projects/p/report.md`, data), 'C4b data/projects 的业务报告 ⇒ 不误伤（既有口径）');
  ok(!isEngineDataArtifact(`${data}/reports/real.md`, data), 'C5 data/reports 表外目录 ⇒ 不误伤（反证）');

  const buildCache = (dl as unknown as { isBuildCachePath?: (p: string) => boolean }).isBuildCachePath;
  eq(typeof buildCache, 'function', 'C6 isBuildCachePath 已导出');
  if (typeof buildCache === 'function') {
    ok(buildCache('/repo/.turbo/cache/x.json'), 'C7 .turbo 缓存 ⇒ 构建缓存');
    ok(buildCache('/repo/node_modules/pkg/x.js'), 'C8 node_modules ⇒ 构建缓存');
    ok(!buildCache('/repo/src/x.ts'), 'C9 源码 ⇒ 不是构建缓存（反证）');
    ok(!buildCache('/repo/plans/x.md'), 'C10 方案文档 ⇒ 不是构建缓存（反证）');
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-20261130_4-c-'));
  try {
    const w = (rel: string, body: string): string => {
      const abs = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, body);
      return abs;
    };
    const real = w('reports/real.md', '# 真交付\n');
    const noise1 = w('data/task_outputs/t/read_file_1.json', '{}');
    const noise2 = w('data/rr-timings.json', '{}');
    const noise3 = w('.turbo/cache/0-manifest.json', '{}');
    const db = makeDb();
    db.prepare('INSERT INTO wa_tasks (id, title, description, project_id, parent_task_id) VALUES (?, ?, ?, ?, ?)').run('T1', '做交付', '产出 reports/real.md', 'proj', '');
    const ins = db.prepare('INSERT INTO wa_deliverables (id, task_id, type, name, file_path) VALUES (?, ?, ?, ?, ?)');
    ins.run('d1', 'T1', 'doc', 'real', real);
    ins.run('d2', 'T1', 'code', 'noise1', noise1);
    ins.run('d3', 'T1', 'code', 'noise2', noise2);
    ins.run('d4', 'T1', 'code', 'noise3', noise3);
    const targets = docValidationTargets(db as never, 'T1', tmp, path.join(tmp, 'data')).map((p) => path.relative(tmp, p).split(path.sep).join('/'));
    eq(targets, ['reports/real.md'], 'C11 充分性门禁只留真交付，engine data/build cache 行被排除');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 清理失败不阻断 */ }
  }

  const exec = readSrc('core/agent-executor.ts');
  ok(exec.includes('isNonDeliverableNoisePath'), 'C12 命令写文件登记路接上统一噪声判据');
  ok(/docValidationTargets\([^)]*dataDir/.test(exec), 'C13 docValidationTargets 接收 dataDir 并用于过滤');
}

/* ── D 故障 ───────────────────────────────────────────────────────────── */

function sectionD(): void {
  console.log('\n【D】传输故障不误杀 / 自愈真因 / 父通知');

  const tfa = (ee as unknown as { transportFailureAction?: (e: unknown, s?: { retried?: boolean }) => string | null }).transportFailureAction;
  eq(typeof tfa, 'function', 'D1 transportFailureAction 已导出');
  if (typeof tfa === 'function') {
    eq(ee.classifyExecutionFailure(new Error('fetch failed')), 'transport', 'D2 fetch failed 归 transport');
    eq(tfa(new Error('fetch failed'), { retried: false }), 'retry', 'D3 首次 transport ⇒ 自动重试一次');
    eq(tfa(new Error('fetch failed'), { retried: true }), 'pause', 'D4 二次 transport ⇒ 暂停（不 markTaskFailed）');
    eq(tfa(new Error('429 too many requests'), { retried: false }), null, 'D5 429 不归 transport（走既有分支，反证）');
  }

  // 失败通知：detail 为空时回退账上的 failure_reason
  const dbN = makeOpsDb();
  dbN.prepare('INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES (?, ?, ?, ?, ?)')
    .run('T', 'proj', '里程碑M2实施', 'failed', JSON.stringify({ failure_reason: '前置已失败：里程碑M1实施 —— 须先处置它' }));
  const n1 = buildTaskNotice(dbN as never, 'T', 'failed');
  ok(n1.body.includes('前置已失败'), 'D6 无 detail 时失败通知从 context_json.failure_reason 取真因');
  ok(!n1.body.includes('未提供失败原因'), 'D7 有真因时不再写「未提供失败原因」');
  const n2 = buildTaskNotice(dbN as never, 'T', 'failed', { detail: '显式原因优先' });
  ok(n2.body.includes('显式原因优先'), 'D8 调用方 detail 仍优先');

  // 父任务 children_failed：一条通知 + 去重
  const dbP = makeOpsDb();
  dbP.prepare('INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES (?, ?, ?, ?, ?)')
    .run('P', 'proj', '规划实施', 'paused', JSON.stringify({ pause_reason: 'children_incomplete' }));
  dbP.prepare('INSERT INTO wa_tasks (id, project_id, title, status, parent_task_id) VALUES (?, ?, ?, ?, ?)')
    .run('C', 'proj', 'M1 实施', 'failed', 'P');
  checkParentTaskAfterChildDone(dbP as never, 'C');
  const pctx = JSON.parse((dbP.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('P') as { context_json: string }).context_json) as { pause_reason?: string; children_failed_notified?: string };
  eq(pctx.pause_reason, 'children_failed', 'D9 父因由升为 children_failed');
  const nP1 = dbP.prepare("SELECT COUNT(*) AS c FROM wa_notifications WHERE task_id = 'P'").get() as { c: number };
  eq(nP1.c, 1, 'D10 父任务升级时发 1 条通知');
  const pBody = String((dbP.prepare("SELECT body FROM wa_notifications WHERE task_id = 'P'").get() as { body?: string } | undefined)?.body ?? '');
  ok(pBody.includes('M1 实施') && pBody.includes('重试') && pBody.includes('归档'), 'D11 通知点名失败子与「重试/归档」出口');
  ok(!!pctx.children_failed_notified, 'D12 通知签名已落 context_json');
  checkParentTaskAfterChildDone(dbP as never, 'C');
  eq((dbP.prepare("SELECT COUNT(*) AS c FROM wa_notifications WHERE task_id = 'P'").get() as { c: number }).c, 1, 'D13 同一签名不重复通知');

  // 自愈：把真因写进子任务 context_json；事件带 error（源码形状）
  const dbS = makeOpsDb();
  dbS.prepare('INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES (?, ?, ?, ?, ?)')
    .run('P9', 'proj', '父', 'paused', JSON.stringify({ pause_reason: 'children_incomplete' }));
  dbS.prepare('INSERT INTO wa_tasks (id, project_id, title, status) VALUES (?, ?, ?, ?)').run('DEAD', 'proj', '前置', 'failed');
  dbS.prepare('INSERT INTO wa_tasks (id, project_id, title, status, parent_task_id, depends_on) VALUES (?, ?, ?, ?, ?, ?)')
    .run('C1', 'proj', '悬挂子', 'pending', 'P9', 'DEAD');
  const res = reconcileStalledSubtasks(dbS as never);
  eq(res.reconciled, ['C1'], 'D14 无出路子任务被收敛为 failed');
  const c1ctx = JSON.parse((dbS.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('C1') as { context_json: string }).context_json) as { failure_reason?: string };
  ok(String(c1ctx.failure_reason || '').includes('前置已失败'), 'D15 子任务 context_json.failure_reason 写入真因');
  const sh = readSrc('core/self-healing-monitor.ts');
  ok(/newStatus: 'failed', new_status: 'failed', error: reason/.test(sh), 'D16 自愈 failed 事件带 error（通知路可读到真因）');
}

/* ── E 步数 ───────────────────────────────────────────────────────────── */

function sectionE(): void {
  console.log('\n【E】步数上限文案用进度，不把整个 goal 当剩余');

  const remaining = (sb as unknown as { stepCapRemainingText?: (p: Record<string, string>) => string }).stepCapRemainingText;
  eq(typeof remaining, 'function', 'E1 stepCapRemainingText 已导出');
  if (typeof remaining === 'function') {
    const r1 = remaining({ goal: '把 M0–M6 全部落地', workingMemory: 'M0–M4 已完成；M5–M6 待验证' });
    ok(r1.includes('M0–M4 已完成'), 'E2 优先用 working_memory 的进度');
    ok(!r1.includes('把 M0–M6 全部落地'), 'E3 不把整段 goal 当剩余工作（反证）');
    const r2 = remaining({ goal: '把 M0–M6 全部落地' });
    eq(r2, '', 'E4 只有 goal、无进度 ⇒ 空串（不编剩余）');
    const r3 = remaining({ goal: 'x', lastStep: '刚写完 3 个文件，还剩测试' });
    ok(r3.includes('还剩测试'), 'E5 无 workingMemory/history 时回退 lastStep');
  }

  const note = sb.buildStepCapNote(90, 'M0–M4 已完成；M5–M6 待验证');
  ok(note.includes('M0–M4 已完成'), 'E6 撞顶文案带上进度');
  ok(!sb.buildStepCapNote(90, '').includes('剩余工作'), 'E7 无进度时不编「剩余工作」');

  const ae = readSrc('core/agent-executor.ts');
  ok(/stepCapRemaining(Text|FromCtx)\(/.test(ae), 'E8 执行体接线：用 stepCapRemaining* 派生剩余');
  ok(!/buildStepCapNote\(maxSteps, String\(\(ctxJson\.task_goal as \{ goal\?: string \} \| undefined\)\?\.goal \|\| ''\)\)/.test(ae),
    'E9 执行体不再把 ctxJson.task_goal.goal 直接当剩余（反证旧接线已退场）');
  const es = readSrc('core/exec-step.ts');
  ok(es.includes('stepCapRemainingText('), 'E10 末步强制产出文案也用进度');
  ok(!es.includes('剩余工作：${d.taskGoal'), 'E11 末步文案不再把整段 taskGoal 当剩余（反证）');
}

/* ── F 验 ───────────────────────────────────────────────────────────── */

function sectionF(): void {
  console.log('\n【F】renderer typecheck 与 rr --skip-env');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/renderer/package.json'), 'utf-8')) as { scripts?: Record<string, string> };
  ok(typeof pkg.scripts?.typecheck === 'string' && pkg.scripts.typecheck.includes('tsc -b'), 'F1 renderer 有 typecheck 脚本（tsc -b）');

  const runner = stripKeepingLines(fs.readFileSync(path.join(ROOT, 'scripts/run-rr-all.mjs'), 'utf-8')).join('\n');
  ok(runner.includes("'--skip-env'"), 'F2 run-rr-all 解析 --skip-env');
  ok(/ENV_DEPENDENT_SUITES/.test(runner), 'F3 环境依赖套件表在册');
  ok(/rr_zx_20261022_3_two_node/.test(runner), 'F4 two_node 在环境依赖表内');
  ok(/skippedEnv|skipped\(env\)|skipEnv/.test(runner), 'F5 跳过项有独立计数/文案');
}

async function main(): Promise<void> {
  sectionA();
  await sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionF();

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
