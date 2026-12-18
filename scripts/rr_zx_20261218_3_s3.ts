/**
 * zx_20261218_3 S3 受控回归 —— 世界模型审计归因同源：只认本任务写入账，不把他人台账算成本任务改动。
 *
 * 触发来源：`plans/improve/zx_20261218_3.md` §6（设计要点 / 验收判据）；核实底稿
 *   `plans/improve/zx_20261218_3_S3_核实.md`。
 * 病根（真事故 `fc4e262d` 监控 M-04 / M-09 / M-10 / M-13）：
 *   · M-04：世界模型审计 `[文件新增]` 把监控会话新建的 `plans/improve/zx_20261218_3_monitor_findings.md`
 *     记成本任务改动——git 通道的 `??`（untracked）全量收进，完全不看"这本任务写过没有"；
 *   · M-10：同源误归因还在「第二通道清单」（mtime ≥ runStartedAtMs 全目录扫描，实测 26 个含监控自身
 *     `data/monitor_*`、`data/ans-server.db`、日志）与「`data/` 非沙箱 WARN」（21 个）；
 *   · M-13：`fileMutationCount=1` 来自**被拒**的 `/tmp` 写调用（按工具名计数、不判成败）⇒ 它不能当
 *     「本任务写过」的凭据；
 *   · M-09：v1 拟用 mtime 扫描名单作 `taskWrites` —— 那正是误归因本身，照 v1 实现修不掉 M-04。
 *
 * 改面：`core/task-file-ledger.ts`（新增只读口 `taskWrittenRelPaths` + 路径判据 `isPathInLedger`/`normalizeLedgerPath`）·
 *   `core/world-snapshot.ts`（`compareSnapshots` 增可选 `taskWrites`；`auditWorldConsistency` 第二通道 /
 *   `data/` WARN / 传 `taskWrites` 三处改用写入账；无表回落旧行为）·
 *   `core/output-change-evidence.ts`（`classifyChangeEvidence` 增第 4 参 `ownedRel`；
 *   `collectChangeEvidence` 增可选 `db`/`taskId`）· `core/agent-executor.ts:3178` 原行内传 `db, taskId`（不新增行）。
 *
 * 本套件守 6 件事（直引真函数，不另抄判据）：
 *   A  本任务写入账只读口：相对路径 + `/` 归一 + 去重保序；有表 0 行 ⇒ `[]`；无表/异常 ⇒ `null`（两者分得清）。
 *   B  `compareSnapshots`：传 `taskWrites` ⇒ 只认账内路径（git 通道 + 采样通道两侧）；`paths` 空且
 *      `writeCalls>0` 也不放行（M-13）；删侧语义不动；缺省不传 ⇒ 旧行为逐字一致；仍是纯同步（无 `await`）。
 *   C  `auditWorldConsistency`（建 `wa_task_files` 表的夹具）：M-04 回放不报 `[文件新增]`/无 `data/` WARN、
 *      第二通道清单只列写账路径且不含监控/引擎文件；反侧标本（写账有行）仍告警，真写 `data/sent_payloads/` 仍 WARN；
 *      有表 0 行 ⇒ 写账 0 个、不归因（`writeCalls=1` 不放行）。
 *   D  兼容面：**无 `wa_task_files` 表** ⇒ 回落现行 mtime 扫描行为（第二通道命令窗口盘点 + `[文件新增]` 仍在）。
 *   E  `output-change-evidence`：给 `ownedRel` 只认账内；`null`/缺省走旧行为；`collectChangeEvidence` 传
 *      `db,taskId` 即按写账归因；`decideNoOutputDisposition`：写账空 ⇒ `fail_no_output`（不 `pause_changed`），
 *      写账有行 ⇒ 仍 `pause_changed`。
 *   F  静态接线与守线：executor 3178 原行内传 `db, taskId`、行数 ≤3999、审计调用形未动；
 *      `scopeTaskIds: [taskId, ...childIds]` 未动；无表 fallback 的 mtime 判据仍在；**无按文件名特判**。
 *
 * 纪律：零网络 / 零 electron；夹具用 node:sqlite 内存库；不以真实墙钟为判据；`checkBuildPins(ok)`。
 *
 * 运行：./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261218_3_s3.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  auditWorldConsistency,
  compareSnapshots,
  TRUNCATION_ISSUE_PREFIX,
} from '../apps/worker-ant-desktop/src/main/core/world-snapshot.js';
import {
  CHANGE_EVIDENCE_LIST_LIMIT,
  classifyChangeEvidence,
  collectChangeEvidence,
  decideNoOutputDisposition,
} from '../apps/worker-ant-desktop/src/main/core/output-change-evidence.js';
import {
  isPathInLedger,
  normalizeLedgerPath,
  taskWrittenRelPaths,
} from '../apps/worker-ant-desktop/src/main/core/task-file-ledger.js';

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
const MAIN = 'apps/worker-ant-desktop/src/main/core';
const RAW = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const CODE = (rel: string): string => stripKeepingLines(RAW(rel)).join('\n');

/** 事故标本（监控台账）：事故当时由**监控会话**新建，本任务的 `wa_task_files` 无该行。 */
const FINDINGS_REL = 'plans/improve/zx_20261218_3_monitor_findings.md';
/** 事故标本（本任务登记过的方案文件）：`wa_task_files` 里真有一行。 */
const PLAN_REL = 'plans/improve/zx_20261218_3.md';
/** 反侧标本（真写进项目 data/ 的非沙箱文件）。 */
const DATA_REL = 'data/sent_payloads/x.txt';

/** 最小夹具库：`withLedger=false` 即「老库/旧夹具无 wa_task_files 表」（兼容落面）。 */
function mkDb(withLedger: boolean): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT, working_dir TEXT);
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, parent_task_id TEXT DEFAULT '', title TEXT, status TEXT, context_json TEXT);
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, name TEXT, status TEXT, file_path TEXT);
    CREATE TABLE wa_world_snapshots (id TEXT PRIMARY KEY, task_id TEXT, kind TEXT, captured_at TEXT, file_count INTEGER, truncated INTEGER, payload_json TEXT);
  `);
  if (withLedger) {
    db.exec(`CREATE TABLE wa_task_files (
      task_id TEXT NOT NULL, path TEXT NOT NULL, via TEXT DEFAULT '',
      first_at TEXT DEFAULT (datetime('now')), last_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (task_id, path)
    )`);
  }
  return db;
}

/** 写一个文件（自动建父目录），返回绝对路径。 */
function mkfile(root: string, rel: string, body: string): string {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
  return abs;
}

/** 与 `snapshotFromScan` 同形的采样快照（`fileHashes` 形如 `/<rel>:<size>`）。 */
function inlineSnap(entries: Array<{ rel: string; size: number }>): Record<string, unknown> {
  return {
    timestamp: new Date().toISOString(),
    fileCount: entries.length,
    truncated: false,
    fileHashes: entries.map((e) => `/${e.rel}:${e.size}`).sort(),
    taskStates: [],
  };
}

/** git 通道快照（`gitStatus` 行形如 `"XY <path>"`）。 */
function gitSnap(lines: string[]): Record<string, unknown> {
  return { fileCount: 0, truncated: false, fileHashes: [], taskStates: [], gitStatus: lines, gitHead: '' };
}

/** 读任务 context_json。 */
function ctxOf(db: DatabaseSync, taskId: string): Record<string, unknown> {
  const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string } | undefined;
  return JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
}

// ── A 本任务写入账只读口 ───────────────────────────────────────────────────
function groupA(): void {
  console.log('\n【A】本任务写入账只读口：相对路径 + 归一 + 去重保序；0 行 ≠ 缺表');
  const wd = '/work/proj';
  const db = mkDb(true);
  try {
    const ins = db.prepare('INSERT INTO wa_task_files (task_id, path, via) VALUES (?, ?, ?)');
    ins.run('T1', '/work/proj/plans/a.md', 'write_file');
    ins.run('T1', '/work/proj/src/b.ts', 'edit_file');
    ins.run('T1', '/work/proj/./plans/a.md', 'write_file'); // 同一文件的另一种写法 ⇒ 归一后去重
    ins.run('T2', '/work/proj/other.md', 'write_file');
    eq(taskWrittenRelPaths(db as never, 'T1', wd), ['plans/a.md', 'src/b.ts'],
      'A1 本任务路径转工作目录相对、`/` 归一、去重保序（不含 T2 的行）');
    eq(taskWrittenRelPaths(db as never, 'T2', wd), ['other.md'], 'A2 按 task_id 隔离（不把他人写账算本任务）');
    const none = taskWrittenRelPaths(db as never, 'T-none', wd);
    ok(Array.isArray(none) && none.length === 0, 'A3 有表但本任务 0 行 ⇒ `[]`（不是 null）', JSON.stringify(none));
    ok(none !== null, 'A4 0 行与缺表分得清（0 行 !== null）');
  } finally { try { db.close(); } catch { /* ignore */ } }
  const dbNo = mkDb(false);
  try {
    const nul = taskWrittenRelPaths(dbNo as never, 'T1', wd);
    ok(nul === null, 'A5 无 wa_task_files 表（老库/旧夹具）⇒ `null`（调用方回落旧行为）', String(nul));
  } finally { try { dbNo.close(); } catch { /* ignore */ } }
  eq(normalizeLedgerPath('.\\plans\\a.md'), 'plans/a.md', 'A6 反斜杠与 `./` 归一');
  ok(isPathInLedger('plans/a.md', new Set(['plans/a.md'])), 'A7 同路径命中');
  ok(isPathInLedger('apps/worker-ant/plans/a.md', new Set(['plans/a.md'])),
    'A8 工作目录是 git 仓子目录时：快照路径以 `/<写账相对路径>` 结尾 ⇒ 命中');
  ok(!isPathInLedger('other/a.md', new Set(['plans/a.md'])), 'A9 非账内路径不命中（不按文件名特判）');
}

// ── B compareSnapshots：taskWrites 只认账内 ────────────────────────────────
function groupB(): void {
  console.log('\n【B】compareSnapshots：传 taskWrites 只认账内路径；writeCalls 不放行；缺省旧行为');
  const before = gitSnap([]);
  const after = gitSnap([`?? ${FINDINGS_REL}`]);

  const b1 = compareSnapshots(before, after, { taskWrites: { paths: [PLAN_REL], writeCalls: 1 } });
  ok(!b1.some((s) => s.includes('[文件新增]')),
    'B1 M-04 回放：本任务写账无该台账、fileMutationCount=1 ⇒ 不报 [文件新增]', b1.join(' | '));

  const b2 = compareSnapshots(before, after, { taskWrites: { paths: [FINDINGS_REL], writeCalls: 0 } });
  ok(b2.some((s) => s.includes('[文件新增]') && s.includes(FINDINGS_REL)),
    'B2 反侧标本：写账里有该行 ⇒ 仍报 [文件新增]（真写入不被一起吞掉）', b2.join(' | '));

  const b3 = compareSnapshots(before, after, { taskWrites: { paths: [], writeCalls: 5 } });
  ok(!b3.some((s) => s.includes('[文件新增]')),
    'B3 写账为空且 writeCalls=5（含被拒写调用）⇒ 仍不归因（M-13：writeCalls 不作凭据）', b3.join(' | '));

  const b4 = compareSnapshots(before, after, {});
  ok(b4.some((s) => s.includes('[文件新增]') && s.includes(FINDINGS_REL)),
    'B4 兼容面：缺省不传 taskWrites ⇒ 旧行为逐字一致（仍报 [文件新增]）', b4.join(' | '));

  const beforeDel = gitSnap([]);
  const afterDel = gitSnap([' D gone.md']);
  const b5 = compareSnapshots(beforeDel, afterDel, { taskWrites: { paths: [], writeCalls: 0 } });
  ok(b5.some((s) => s.includes('[文件删除]') && s.includes('gone.md')),
    'B5 删侧语义不动：taskWrites 只过滤新增，删除仍如实报', b5.join(' | '));

  // 采样通道（非 git / 无 gitStatus）：`fileHashes` 形如 `/<rel>:<size>`
  const sb = { fileCount: 1, truncated: false, fileHashes: ['/a.md:1'], taskStates: [] };
  const sa = { fileCount: 2, truncated: false, fileHashes: ['/a.md:1', '/b.md:2'], taskStates: [] };
  const b6 = compareSnapshots(sb, sa, { taskWrites: { paths: ['b.md'] } });
  ok(b6.some((s) => s.includes('[文件新增]') && s.includes('b.md')),
    'B6 采样通道：账内有 b.md ⇒ 仍报 [文件新增]', b6.join(' | '));
  const b7 = compareSnapshots(sb, sa, { taskWrites: { paths: ['a.md'] } });
  ok(!b7.some((s) => s.includes('[文件新增]')),
    'B7 采样通道：账内只有 a.md（不是新增项）⇒ 不报 [文件新增]', b7.join(' | '));

  // 仓根是工作目录上级 ⇒ git 路径带前缀；按后缀命中
  const afterSub = gitSnap([`?? apps/worker-ant/${FINDINGS_REL}`]);
  const b8 = compareSnapshots(before, afterSub, { taskWrites: { paths: [FINDINGS_REL] } });
  ok(b8.some((s) => s.includes('[文件新增]') && s.includes(FINDINGS_REL)),
    'B8 工作目录为仓子目录：git 路径带前缀时按后缀命中写账', b8.join(' | '));

  // 截断分级不受影响（仍出 TRUNCATION_ISSUE_PREFIX 一条）
  const big = { fileCount: 2500, truncated: true, fileHashes: Array.from({ length: 2000 }, (_, i) => `/w/f${i}:1`), taskStates: [] };
  const b9 = compareSnapshots({ fileCount: 1, truncated: false, fileHashes: ['/w/a:1'], taskStates: [] }, big,
    { taskWrites: { paths: [] } });
  ok(b9.length === 1 && b9[0]!.startsWith(TRUNCATION_ISSUE_PREFIX),
    'B9 截断判定不受 taskWrites 波及（仍只出一条未做增删判定）', b9.join(' | '));
}

// ── C auditWorldConsistency（建 wa_task_files 表：写账轨）───────────────────
async function groupC(): Promise<void> {
  console.log('\n【C】auditWorldConsistency：第二通道 / data WARN / [文件新增] 只认本任务写入账（M-04/M-10）');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr183s3-c-'));
  const db = mkDb(true);
  try {
    const planAbs = mkfile(dir, PLAN_REL, '# plan\n');
    const readmeAbs = mkfile(dir, 'README.md', '# readme\n');
    // 事故当时已存在的世界（执行前快照）：只有 plan 与 README
    const beforeAt = inlineSnap([
      { rel: PLAN_REL, size: fs.statSync(planAbs).size },
      { rel: 'README.md', size: fs.statSync(readmeAbs).size },
    ]);
    // 事故当时**他人/引擎**写进来的东西（都不在本任务写账里）
    const findingsAbs = mkfile(dir, FINDINGS_REL, '# findings\n');
    mkfile(dir, 'data/monitor_20261218_3/state.json', '{"n":1}');
    mkfile(dir, 'data/ans-server.db-wal', 'wal');

    db.prepare('INSERT INTO wa_projects (id, name, working_dir) VALUES (?, ?, ?)').run('wp-s3', 'p', dir);
    const mkTask = (id: string, ctx: Record<string, unknown>): void => {
      db.prepare('INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES (?, ?, ?, ?, ?)')
        .run(id, 'wp-s3', id, 'executing', JSON.stringify(ctx));
    };
    const mkLedger = (taskId: string, absPath: string, via: string): void => {
      db.prepare('INSERT INTO wa_task_files (task_id, path, via) VALUES (?, ?, ?)').run(taskId, absPath, via);
    };
    const since = Date.now() - 60_000;
    const runAudit = async (taskId: string): Promise<{ checks: string[]; convs: string[] }> => {
      const convs: string[] = [];
      await auditWorldConsistency(db as never, taskId, 'wp-s3', (_tid, _role, content) => { convs.push(content); },
        { dataDir: dir, runStartedAtMs: since, fileMutationCount: 3 });
      const checks = (ctxOf(db, taskId).finalize_checks as string[]) ?? [];
      return { checks, convs };
    };

    // (1) M-04 回放：本任务写账只有方案文件（register_deliverable）
    mkTask('T-acc', { world_snapshot_before: beforeAt, finalize_checks: ['[PASS] 示例'] });
    mkLedger('T-acc', planAbs, 'register_deliverable');
    const acc = await runAudit('T-acc');
    const ch = acc.checks.find((c) => c.includes('第二通道')) || '';
    ok(ch.includes('本任务写入账记 1 个文件') && ch.includes(PLAN_REL),
      'C1 第二通道清单改列写账路径（本任务真写过的那 1 个）', ch);
    ok(!ch.includes(FINDINGS_REL) && !ch.includes('data/monitor_20261218_3')
      && !ch.includes('ans-server.db-wal'),
      'C2 清单不含监控台账、不含 data/monitor_20261218_3/*、不含 data/ans-server.db-wal（他人写入不冒名）', ch);
    ok(ch.includes('引擎记 3 次写调用（含被拒/未落盘）、写账 1 个') && ch.includes('不是世界全量'),
      'C3 与 fileMutationCount 的对账句保留，注明引擎计数含被拒/未落盘（M-13）', ch);
    ok(!acc.checks.some((c) => c.startsWith('[WARN] 世界模型审计')),
      'C4 M-04 回放：无 [文件新增] WARN、无 data/ 非沙箱 WARN',
      acc.checks.filter((c) => c.startsWith('[WARN]')).join(' | '));
    ok(!acc.checks.some((c) => c.includes('[文件新增]')), 'C5 checks 里没有任何 [文件新增]');
    eq(acc.convs.length, 0, 'C6 也不写 [B2世界模型审计] 告警会话行（无 warns）');

    // (2) 反侧标本：同一文件在写账里有本任务行（via write_file）⇒ 仍告警
    mkTask('T-write', { world_snapshot_before: beforeAt, finalize_checks: ['[PASS] 示例'] });
    mkLedger('T-write', findingsAbs, 'write_file');
    const wr = await runAudit('T-write');
    ok(wr.checks.some((c) => c.startsWith('[WARN] 世界模型审计：') && c.includes('[文件新增]') && c.includes(FINDINGS_REL)),
      'C7 反侧标本：写账有该行 ⇒ 仍报 [文件新增] WARN', wr.checks.join(' | '));
    ok(wr.convs.some((c) => c.includes('[B2世界模型审计]') && c.includes(FINDINGS_REL)),
      'C8 反侧标本：告警会话行照落（真告警不被吞）');

    // (3) 反侧标本（data/）：任务真写 data/sent_payloads/x.txt（写账有行）⇒ data/ WARN 仍在
    const dataAbs = mkfile(dir, DATA_REL, 'payload');
    mkTask('T-data', { world_snapshot_before: beforeAt, finalize_checks: ['[PASS] 示例'] });
    mkLedger('T-data', dataAbs, 'write_file');
    const dt = await runAudit('T-data');
    ok(dt.checks.some((c) => c.startsWith('[WARN] 世界模型审计：本任务写入了项目 data/ 下的非沙箱文件')
      && c.includes(DATA_REL)),
      'C9 反侧标本：真写 data/sent_payloads/x.txt（写账有行）⇒ data/ 非沙箱 WARN 仍在', dt.checks.join(' | '));

    // (4) 有表 0 行：本任务什么都没写过 ⇒ 写账 0 个、新增不归因（writeCalls=1 也不放行）
    mkTask('T-empty', { world_snapshot_before: beforeAt, finalize_checks: ['[PASS] 示例'] });
    const ep = await auditWorldConsistency(db as never, 'T-empty', 'wp-s3', () => {},
      { dataDir: dir, runStartedAtMs: since, fileMutationCount: 1 });
    void ep;
    const empChecks = (ctxOf(db, 'T-empty').finalize_checks as string[]) ?? [];
    const empCh = empChecks.find((c) => c.includes('第二通道')) || '';
    ok(empCh.includes('本任务写入账记 0 个文件') && !empCh.includes('monitor_findings'),
      'C10 有表 0 行：第二通道写账 0 个文件（不拿 mtime 扫描顶替）', empCh);
    ok(empCh.includes('引擎记 1 次写调用（含被拒/未落盘）、写账 0 个'),
      'C11 有表 0 行 + writeCalls=1（被拒写调用）⇒ 如实记差额、不归因（M-13）', empCh);
    ok(!empChecks.some((c) => c.startsWith('[WARN] 世界模型审计')),
      'C12 有表 0 行：无 [文件新增]、无 data/ WARN', empChecks.join(' | '));
  } finally {
    try { db.close(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// ── D 兼容面：无 wa_task_files 表 ⇒ 回落现行 mtime 扫描行为 ────────────────
async function groupD(): Promise<void> {
  console.log('\n【D】兼容面：无 wa_task_files 表（老库/旧夹具）⇒ 回落现行 mtime 扫描行为逐字不变');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr183s3-d-'));
  const db = mkDb(false); // ⚠ 不建 wa_task_files
  try {
    const planAbs = mkfile(dir, PLAN_REL, '# plan\n');
    const readmeAbs = mkfile(dir, 'README.md', '# readme\n');
    const beforeAt = inlineSnap([
      { rel: PLAN_REL, size: fs.statSync(planAbs).size },
      { rel: 'README.md', size: fs.statSync(readmeAbs).size },
    ]);
    mkfile(dir, FINDINGS_REL, '# findings\n');
    mkfile(dir, 'data/monitor_20261218_3/state.json', '{"n":1}');
    db.prepare('INSERT INTO wa_projects (id, name, working_dir) VALUES (?, ?, ?)').run('wp-old', 'p', dir);
    db.prepare('INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES (?, ?, ?, ?, ?)')
      .run('T-old', 'wp-old', 'old', 'executing', JSON.stringify({ world_snapshot_before: beforeAt, finalize_checks: ['[PASS] 示例'] }));
    const since = Date.now() - 60_000;
    const convs: string[] = [];
    await auditWorldConsistency(db as never, 'T-old', 'wp-old', (_t, _r, c) => { convs.push(c); },
      { dataDir: dir, runStartedAtMs: since, fileMutationCount: 2 });
    const checks = (ctxOf(db, 'T-old').finalize_checks as string[]) ?? [];
    const ch = checks.find((c) => c.includes('第二通道')) || '';
    ok(ch.includes('本任务命令窗口写入'), 'D1 无表 ⇒ 第二通道仍走现行 mtime 窗口盘点（旧文案逐字保留）', ch);
    ok(ch.includes(FINDINGS_REL), 'D2 无表 ⇒ 窗口扫到的他人文件照列（旧行为不漂移）', ch);
    ok(checks.some((c) => c.startsWith('[WARN] 世界模型审计：') && c.includes('[文件新增]') && c.includes(FINDINGS_REL)),
      'D3 无表 ⇒ [文件新增] 仍按旧判据报（兼容轨迹）', checks.join(' | '));
    ok(checks.some((c) => c.startsWith('[WARN] 世界模型审计：本任务写入了项目 data/')),
      'D4 无表 ⇒ data/ 非沙箱 WARN 仍按旧名单出', checks.join(' | '));
    ok(convs.some((c) => c.includes('[B2世界模型审计]')), 'D5 无表 ⇒ 告警会话行照旧落');
  } finally {
    try { db.close(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// ── E output-change-evidence：写账过滤（M-04/M-13）─────────────────────────
async function groupE(): Promise<void> {
  console.log('\n【E】output-change-evidence：collect/classify 只认写账；decide 去向不变');
  const wd = '/wd';
  const since = 1_000_000;
  const scan = {
    root: wd,
    files: [
      { abs: path.join(wd, FINDINGS_REL), rel: FINDINGS_REL, size: 1, mtimeMs: since + 10 },
      { abs: path.join(wd, PLAN_REL), rel: PLAN_REL, size: 1, mtimeMs: since + 9 },
      { abs: path.join(wd, 'src/a.ts'), rel: 'src/a.ts', size: 1, mtimeMs: since + 5 },
    ] as never,
  };
  const e1 = classifyChangeEvidence(scan, since, 1, []);
  eq([e1.kind, e1.total, e1.files.length], ['none', 0, 0],
    'E1 M-04 回放：写账为空（有表 0 行）⇒ kind=none（fileMutationCount=1 不算凭据）');
  const e2 = classifyChangeEvidence(scan, since, 1, [PLAN_REL]);
  eq([e2.kind, e2.total, e2.files], ['changed', 1, [PLAN_REL]],
    'E2 写账只含方案文件 ⇒ changed 且只列账内那 1 个（monitor 台账被排除）');
  const e3 = classifyChangeEvidence(scan, since, 1);
  eq([e3.kind, e3.total], ['changed', 3], 'E3 兼容面：缺省不传 ownedRel ⇒ 旧行为（全部 3 个）');
  const e4 = classifyChangeEvidence(scan, since, 1, null);
  eq([e4.kind, e4.total], ['changed', 3], 'E4 兼容面：ownedRel=null ⇒ 旧行为（与缺省逐字一致）');
  ok(e3.files.every((f) => e4.files.includes(f)) && e3.total === e4.total, 'E5 null 与缺省同结果');

  // decide 去向：none ⇒ fail_no_output（不 pause_changed）；changed + 步数够 ⇒ pause_changed
  const d1 = decideNoOutputDisposition(e1, { steps: 87 });
  ok(d1.action === 'fail_no_output' && !d1.note.includes('改动了'),
    'E6 写账空判出 none ⇒ fail_no_output（不置 output_insufficient_but_changed / pause_changed）', d1.note);
  ok(d1.note.includes('引擎记到 1 次写调用'),
    'E7 none 附注仍如实说引擎记到 1 次写调用（writeCalls 只作对账参考）', d1.note);
  const d2 = decideNoOutputDisposition(e2, { steps: 87 });
  eq(d2.action, 'pause_changed', 'E8 反侧标本：写账有行 ⇒ 仍 pause_changed（真写过未登记仍要人补登记）');
  ok(d2.note.includes(PLAN_REL), 'E9 附注列的是账内文件');

  // collectChangeEvidence：真目录 + 写账（db/taskId）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr183s3-e-'));
  const db = mkDb(true);
  try {
    const planAbs = mkfile(dir, PLAN_REL, '# plan\n');
    mkfile(dir, FINDINGS_REL, '# findings\n');
    const s2 = Date.now() - 60_000;
    const c1 = await collectChangeEvidence({
      workingDir: dir, sinceMs: s2, writeCalls: 1, db: db as never, taskId: 'T-e1',
    });
    eq([c1.kind, c1.total], ['none', 0],
      'E10 collect（传 db,taskId，写账 0 行）⇒ none：mtime 扫到的台账不归本任务（M-04）');
    db.prepare('INSERT INTO wa_task_files (task_id, path, via) VALUES (?, ?, ?)').run('T-e1', planAbs, 'write_file');
    const c2 = await collectChangeEvidence({
      workingDir: dir, sinceMs: s2, writeCalls: 1, db: db as never, taskId: 'T-e1',
    });
    eq([c2.kind, c2.total, c2.files], ['changed', 1, [PLAN_REL]],
      'E11 collect（写账含方案文件）⇒ changed 且只列账内文件');
    const c3 = await collectChangeEvidence({ workingDir: dir, sinceMs: s2, writeCalls: 1 });
    eq([c3.kind, c3.total], ['changed', 2], 'E12 兼容面：不传 db,taskId ⇒ 旧行为（两件都算）');
    const c4 = await collectChangeEvidence({
      workingDir: dir, sinceMs: s2, writeCalls: 1, db: mkDb(false) as never, taskId: 'T-e1',
    });
    eq([c4.kind, c4.total], ['changed', 2], 'E13 兼容面：无 wa_task_files 表（null）⇒ 旧行为');
    eq(CHANGE_EVIDENCE_LIST_LIMIT, 10, 'E14 列表上限未动');
  } finally {
    try { db.close(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// ── F 静态接线与守线 ──────────────────────────────────────────────────────
function groupF(): void {
  console.log('\n【F】静态接线与守线：executor 原行内、行数棘轮、无表 fallback 仍在、不按文件名特判');
  const ws = CODE(`${MAIN}/world-snapshot.ts`);
  ok(ws.includes('taskWrittenRelPaths(db, taskId, workingDir)'),
    'F1 audit 用已有 db/taskId 自取本任务写入账（不改 executor 审计调用形）');
  ok(ws.includes('taskWrites: { paths: ownedRel, writeCalls: opts?.fileMutationCount }'),
    'F2 有写账才传 taskWrites（无表 null 时不传 ⇒ 旧行为）');
  ok(ws.includes('scopeTaskIds: [taskId, ...childIds]'), 'F3 审计范围接线未动');
  ok(ws.includes("typeof f.mtimeMs === 'number' && f.mtimeMs >= since"),
    'F4 无表 fallback 的 mtime 窗口判据仍在（兼容轨迹）');
  ok(ws.includes('attributeAdditions(additions') && ws.includes('attributeAdditions(actualAdditions'),
    'F5 git 通道与采样通道的新增归因同走一处过滤（不另写两份判据）');
  ok(!ws.includes('monitor_findings'), 'F6 **不按文件名特判**：world-snapshot 源码无 monitor_findings 字面量');
  ok(!CODE(`${MAIN}/output-change-evidence.ts`).includes('monitor_findings'),
    'F7 **不按文件名特判**：output-change-evidence 源码无 monitor_findings 字面量');

  // compareSnapshots 仍是纯同步（无 await）
  const cmp = ws.slice(ws.indexOf('export function compareSnapshots('), ws.indexOf('export async function auditWorldConsistency('));
  ok(cmp.includes('taskWrites?: { paths: string[]; writeCalls?: number }'),
    'F8 compareSnapshots 签名含可选 taskWrites（缺省不传 ⇒ 旧行为）');
  ok(!/\bawait\b/.test(cmp), 'F9 compareSnapshots 仍是纯同步函数（无 await）');

  const ae = CODE(`${MAIN}/agent-executor.ts`);
  ok(ae.includes('writeCalls: fileMutationCount, db, taskId,'),
    'F10 executor 3178 原行内传 db, taskId 给 collectChangeEvidence（不新增行）');
  ok(ae.includes('{ dataDir: ctx.dataDir, runStartedAtMs, fileMutationCount, scan: auditScan, runId: ctx.runId }'),
    'F11 审计调用实参形未动（rr_zx_20260916_1:661 / rr_zx_20261104_1 L-14 仍绿）');
  const lines = RAW(`${MAIN}/agent-executor.ts`).split('\n').length;
  ok(lines <= 3999, 'F12 执行体行数 ≤3999（红线 <4000，本轮原行内改一处不新增行）', `lines=${lines}`);

  const ev = CODE(`${MAIN}/output-change-evidence.ts`);
  ok(ev.includes('export function classifyChangeEvidence(') && ev.includes('ownedRel?: readonly string[] | null'),
    'F13 classifyChangeEvidence 第 4 参可选 ownedRel（null/缺省走旧行为）');
  ok(ev.includes('ownedRel?: readonly string[] | null') && ev.includes('db?: Database.Database'),
    'F14 collectChangeEvidence 入参增可选 db/taskId');
  ok((ev.match(/filter\(\(r\) => !isRuntimeNoisePath\(r\)\)/g) ?? []).length >= 2,
    'F15 运行时噪声过滤两路仍在（未被写账过滤顶替）');
}

async function main(): Promise<void> {
  console.log('== zx_20261218_3 S3: 世界模型审计归因同源 ==');
  checkBuildPins(ok);
  groupA();
  groupB();
  await groupC();
  await groupD();
  await groupE();
  groupF();
  console.log(`\n[rr_zx_20261218_3_s3] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
