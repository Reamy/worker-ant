/**
 * zx_20261204_9 S1「省·证」受控回归：前台命令证据去重 + 后台作业卡只列真作业。
 *
 * 病根：每条前台 shell 命令既由 `noteRun` 写一条运行证据，又由 `wa_background_jobs` 的
 * 跟踪行在 settle 时再写一条 ⇒ 同一命令两账；且这些跟踪行在活动页冒充「后台作业」。
 *
 * 分组：
 *   A 真 `shellTools.bash('pwd')`：证据 0→1（不是 2）；该行 tracking_only=1；已退出不上屏。
 *   B 真 `startBackgroundCommand`：证据 0→1；tracking_only=0；run_id 非空；仍上屏。
 *   C 同任务四类行（前台 running/exited/leftover + 真后台 exited）验 list 过滤；停前台 leftover 不补证据。
 *   D 旧库迁移：DROP COLUMN 后跑真迁移常量，按 log_path 回填且幂等。
 *   E 静态接线：调用点显式传 trackingOnly / 默认过滤 / 迁移常量接进 database.ts。
 *
 * 纪律：零网络；A/B 各真起一条短命令（`pwd` / `node -e`），不碰用户进程；
 *   断言文案不含失败/通过字形；不写「只为下一轮」的字面量；夹具用真 DDL 与真迁移 SQL。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { stripKeepingLines } from './lib/rr-pins.js';
import { shellTools } from '../apps/worker-ant-desktop/src/main/core/tools/shell.js';
import {
  BACKGROUND_JOBS_DDL,
  BACKGROUND_JOBS_TRACKING_ONLY_COLUMN,
  BACKGROUND_JOBS_TRACKING_ONLY_BACKFILL,
  registerBackgroundJob,
  settleBackgroundJob,
  listBackgroundJobs,
  startBackgroundCommand,
  waitBackgroundJob,
  stopBackgroundJob,
} from '../apps/worker-ant-desktop/src/main/core/background-jobs.js';
import { RUNTIME_EVIDENCE_DDL } from '../apps/worker-ant-desktop/src/main/core/runtime-evidence.js';

const ROOT = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const DESKTOP_MAIN = path.join(ROOT, 'apps/worker-ant-desktop/src/main');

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

const asDb = (d: DatabaseSync): never => d as unknown as never;
const readCode = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

function newDb(withEvidence = true): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(BACKGROUND_JOBS_DDL);
  if (withEvidence) db.exec(RUNTIME_EVIDENCE_DDL);
  return db;
}
const evCount = (db: DatabaseSync, taskId: string): number =>
  Number((db.prepare('SELECT COUNT(*) AS c FROM wa_task_runtime_evidence WHERE task_id = ?').get(taskId) as { c: number }).c);
const jobCount = (db: DatabaseSync, taskId: string): number =>
  Number((db.prepare('SELECT COUNT(*) AS c FROM wa_background_jobs WHERE task_id = ?').get(taskId) as { c: number }).c);
const jobRaw = (db: DatabaseSync, id: string): Record<string, unknown> =>
  db.prepare('SELECT * FROM wa_background_jobs WHERE id = ?').get(id) as Record<string, unknown>;

/* ═══ A 真 shellTools 前台命令 ═══════════════════════════════════════════ */
async function sectionA(): Promise<void> {
  console.log('\n【A】真 shellTools 前台命令：一条命令一条证据');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr49-a-'));
  const db = newDb(true);
  try {
    eq(evCount(db, 'T-FG'), 0, 'A1 起跑前该任务证据为 0');
    const tools = shellTools({
      db: asDb(db), taskId: 'T-FG', projectId: 'p', workingDir: dir, ctx: { dataDir: dir },
    } as never) as unknown as { bash: { execute: (a: { command: string }) => Promise<string> } };
    const out = await tools.bash.execute({ command: 'pwd' });
    ok(out.includes(path.basename(dir)), 'A2 真命令跑通且回到该工作目录', String(out).slice(0, 120));
    eq(evCount(db, 'T-FG'), 1, 'A3 前台命令证据 0→1（不是 2）');
    eq(jobCount(db, 'T-FG'), 1, 'A4 同一条命令只登记一行');
    const raw = jobRaw(db, (db.prepare('SELECT id FROM wa_background_jobs WHERE task_id = ?').get('T-FG') as { id: string }).id);
    eq(raw.tracking_only, 1, 'A5 该行 tracking_only=1（前台跟踪行）');
    eq(raw.status, 'exited', 'A6 命令已退出 ⇒ exited');
    eq(raw.run_id, null, 'A7 跟踪行不写 run_id（证据只由 noteRun 写）');
    eq(listBackgroundJobs(asDb(db), { taskId: 'T-FG' }).length, 0, 'A8 已退出的前台跟踪行不上后台作业面板');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ═══ B 真后台作业 ═══════════════════════════════════════════════════════ */
async function sectionB(): Promise<void> {
  console.log('\n【B】真 startBackgroundCommand：证据与 run:<id> 逐字不变');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr49-b-'));
  const db = newDb(true);
  try {
    eq(evCount(db, 'T-BG'), 0, 'B1 起跑前该任务证据为 0');
    const started = startBackgroundCommand(asDb(db), {
      projectId: 'p', taskId: 'T-BG', tool: 'execute_command',
      command: `node -e "console.log('bg-s1')"`, cwd: dir, logDir: dir,
    });
    ok(started.ok, 'B2 后台作业可启动', started.ok ? started.jobId : started.error);
    if (!started.ok) return;
    const row = await waitBackgroundJob(asDb(db), started.jobId, 8000);
    eq(row?.status, 'exited', 'B3 短命令到 exited');
    eq(row?.tracking_only, 0, 'B4 真后台作业 tracking_only=0');
    ok(!!row?.run_id, 'B5 settle 后作业行带 run_id', String(row?.run_id));
    eq(evCount(db, 'T-BG'), 1, 'B6 真后台作业证据 0→1');
    const listed = listBackgroundJobs(asDb(db), { taskId: 'T-BG' });
    ok(listed.some((j) => j.id === started.jobId), 'B7 真后台 exited 行仍上屏');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ═══ C 同任务四类行的面板过滤 ═══════════════════════════════════════════ */
async function sectionC(): Promise<void> {
  console.log('\n【C】后台作业面板：只列真作业 + 仍在跑/遗留的行');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr49-c-'));
  const db = newDb(true);
  const T = 'T-MIX';
  try {
    const running = registerBackgroundJob(asDb(db), {
      id: 'c-run', taskId: T, tool: 'bash', command: 'sleep 1', cwd: '/tmp', trackingOnly: true,
    });
    const exitedTrack = registerBackgroundJob(asDb(db), {
      id: 'c-exit', taskId: T, tool: 'bash', command: 'sleep 1', cwd: '/tmp', trackingOnly: true, pid: 111, pgid: 111,
    });
    settleBackgroundJob(asDb(db), exitedTrack, { exitCode: 0 }, { isAlive: () => false });
    const leftoverTrack = registerBackgroundJob(asDb(db), {
      id: 'c-left', taskId: T, tool: 'bash', command: 'sleep 1', cwd: '/tmp', trackingOnly: true, pid: 222, pgid: 222,
    });
    settleBackgroundJob(asDb(db), leftoverTrack, { exitCode: 0 }, { isAlive: () => true });
    const trueBg = registerBackgroundJob(asDb(db), {
      id: 'c-bg', taskId: T, tool: 'execute_command', command: 'true', cwd: '/tmp',
      trackingOnly: false, pid: 333, pgid: 333, logPath: path.join(dir, 'none.log'),
    });
    settleBackgroundJob(asDb(db), trueBg, { exitCode: 0 }, { isAlive: () => false });

    const ids = listBackgroundJobs(asDb(db), { taskId: T }).map((j) => j.id);
    ok(ids.includes(running), 'C1 running 的前台跟踪行仍在（要能看到/停掉）', ids.join(','));
    ok(ids.includes(leftoverTrack), 'C2 leftover 的前台跟踪行仍在');
    ok(!ids.includes(exitedTrack), 'C3 已退出的前台跟踪行不上屏');
    ok(ids.includes(trueBg), 'C4 已退出的真后台作业仍上屏');
    eq(evCount(db, T), 1, 'C5 只有真后台作业写了 1 条证据（三行跟踪行 0 条）');

    // 停一条前台 leftover：不得再补第二条证据。
    let checks = 0;
    const stopped = await stopBackgroundJob(asDb(db), leftoverTrack, {
      isAlive: () => checks++ === 0,
      killGroup: () => {},
      groupCommand: () => 'sleep 1',
      sleep: async () => {},
    });
    eq(stopped.status, 'stopped', 'C6 前台 leftover 行可被停止');
    eq(evCount(db, T), 1, 'C7 停止前台跟踪行不再补证据（仍为 1）');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ═══ D 旧库迁移回填 ═════════════════════════════════════════════════════ */
function sectionD(): void {
  console.log('\n【D】旧库迁移：按 log_path 回填 tracking_only');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(BACKGROUND_JOBS_DDL);
    db.exec('ALTER TABLE wa_background_jobs DROP COLUMN tracking_only');
    db.prepare("INSERT INTO wa_background_jobs (id, tool, command, log_path) VALUES ('m-null','bash','x',NULL)").run();
    db.prepare("INSERT INTO wa_background_jobs (id, tool, command, log_path) VALUES ('m-path','bash','y','/tmp/j.log')").run();
    db.exec(BACKGROUND_JOBS_TRACKING_ONLY_COLUMN);
    db.exec(BACKGROUND_JOBS_TRACKING_ONLY_BACKFILL);
    const flag = (id: string): number =>
      Number((db.prepare('SELECT tracking_only FROM wa_background_jobs WHERE id = ?').get(id) as { tracking_only: number }).tracking_only);
    eq([flag('m-null'), flag('m-path')], [1, 0], 'D1 空 log_path 回填 1 / 有 log_path 保持 0');

    db.exec(BACKGROUND_JOBS_TRACKING_ONLY_BACKFILL);
    eq(flag('m-null'), 1, 'D2 重复回填不动已回填行（幂等）');
    db.prepare("INSERT INTO wa_background_jobs (id, tool, command, log_path, tracking_only) VALUES ('m-new','bash','z','/tmp/k.log',0)").run();
    db.exec(BACKGROUND_JOBS_TRACKING_ONLY_BACKFILL);
    eq(flag('m-new'), 0, 'D3 显式 0 且有 log_path 的新行不被回填');

    ok(/tracking_only\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+0/.test(BACKGROUND_JOBS_DDL), 'D4 建表 DDL 自带该列（新库无需迁移）');
  } finally {
    db.close();
  }
}

/* ═══ E 静态接线 ═════════════════════════════════════════════════════════ */
function sectionE(): void {
  console.log('\n【E】接线：调用点显式传值、面板默认过滤、迁移常量同源');
  const bg = readCode('apps/worker-ant-desktop/src/main/core/background-jobs.ts');
  ok(bg.includes('trackingOnly: true'), 'E1 makeShellHooks 显式传 trackingOnly: true');
  ok(bg.includes('trackingOnly: false'), 'E2 startBackgroundCommand 显式传 trackingOnly: false');
  ok(bg.includes("(tracking_only = 0 OR status IN ('running','leftover'))"), 'E3 listBackgroundJobs 默认过滤在册');
  ok(bg.includes('tracking_only: Number(raw.tracking_only) === 1 ? 1 : 0'), 'E4 viewRow 透传该列');
  ok((bg.match(/tracking_only === 1 \? null : recordBackgroundJobEvidence/g) ?? []).length >= 1,
    'E5 settle 对跟踪行不写证据');
  const database = readCode('apps/worker-ant-desktop/src/main/database.ts');
  ok(database.includes('BACKGROUND_JOBS_TRACKING_ONLY_COLUMN') && database.includes('BACKGROUND_JOBS_TRACKING_ONLY_BACKFILL'),
    'E6 迁移常量接进 database.ts（不手抄 SQL）');
  ok(!fs.existsSync(path.join(DESKTOP_MAIN, 'core/tools/shell.ts')) || readCode('apps/worker-ant-desktop/src/main/core/tools/shell.ts').includes('makeShellHooks('),
    'E7 shell.ts 前台路径仍经 makeShellHooks');
}

async function main(): Promise<void> {
  console.log(`rr_${SELF.replace(/^rr_/, '')} 受控回归（前台证据去重 / 后台卡只列真作业）`);
  await sectionA();
  await sectionB();
  await sectionC();
  sectionD();
  sectionE();
  console.log(`\n${fail === 0 ? 'OK' : 'FAIL'} ${SELF}: ${pass} 通过 / ${fail} 失败\n`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`${SELF} 未捕获异常（复跑未跑完，不得读作通过）：`, (e as Error).stack ?? e);
  console.log(`\nFAIL ${SELF}: ${pass} 通过 / ${fail + 1} 失败\n`);
  process.exit(1);
});
