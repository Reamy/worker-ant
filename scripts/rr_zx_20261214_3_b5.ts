/**
 * zx_20261214_3 B5 受控回归 —— 测试基础设施：M15（rr 日志同步模式）+ M16（快照扫描 deadline 透传）。
 *
 * 钉住四件事：
 *   S-1 `captureWorldSnapshot(db, projectId, opts)` 的 `opts` 真透传到 `scanWorkingDirOnce`：
 *       `deadlineMs: -1` ⇒ 扫描立即超时并如实 `truncatedScan=true`（确定性，不依赖墙钟快慢）；
 *       `deadlineMs: 120_000` ⇒ 小夹具完整不截断；缺省第三参仍工作（生产缺省行为不变）。
 *       `maxEntries` 同证：给 1 时被截且文件数 ≤1。
 *   L-1 `logger.ts` 的 `WA_LOG_SYNC_ONLY === '1'` 分支在（模块求值期定案），同步分支**不出现**
 *       `pino.transport`（无 worker / 无 exit flush 钩子），普通分支仍保留 pino.transport 与既有静态钉表达式。
 *   L-2 `scripts/run-rr-all.mjs` 为子进程注入 `WA_LOG_SYNC_ONLY: '1'`（且仍注入 `WA_LOG_FILE_PREFIX: 'rr'`）。
 *   L-3 `scripts/rr_zx_20260928.ts` 已删掉摘 `exit` 监听器的绕过。
 *   L-4 行为证据：子进程以 `WA_LOG_SYNC_ONLY=1` 加载 logger、写一条日志并 `process.exit(0)`，
 *       退出码 0 且 stdout 有该日志、stderr 无 `_flushSync took too long`。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3（`node:sqlite` 自建最小 DDL）；PASS/FAIL 文本不带上/叉字形。
 */
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';

// 本套件自身 import world-snapshot 会触发 logger 模块求值；先设同步模式（动态 import 在其后）避免起 worker。
process.env.WA_LOG_SYNC_ONLY = '1';

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

function fixtureDb(workingDir: string): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, working_dir TEXT DEFAULT '');
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT, status TEXT);
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, project_id TEXT, name TEXT, status TEXT, file_path TEXT);
  `);
  db.prepare('INSERT INTO wa_projects (id, name, working_dir) VALUES (?, ?, ?)').run('P1', 'P1', workingDir);
  return db;
}

async function testSnapshotOpts(): Promise<void> {
  console.log('\n[S-1] captureWorldSnapshot opts 透传 scanWorkingDirOnce');
  const { captureWorldSnapshot } = await import(`../${A}/src/main/core/world-snapshot.js`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-b5-snap-'));
  const N = 80;
  try {
    for (let i = 0; i < N; i++) fs.writeFileSync(path.join(dir, `f_${String(i).padStart(4, '0')}.txt`), 'x');
    const db = fixtureDb(dir);

    // 反例：deadline 为负 ⇒ deadlineAt 已过 ⇒ walkWorkingDir 第一步即 truncatedScan=true（确定性）。
    const cut = await captureWorldSnapshot(db as never, 'P1', { deadlineMs: -1 });
    ok(!!cut && cut.truncated === true && cut.fileCount === 0,
      'S-1a deadlineMs:-1 透传到扫描 ⇒ 立即超时（truncated=true, fileCount=0）',
      cut ? `truncated=${cut.truncated} fileCount=${cut.fileCount}` : 'null');

    // 正例：非约束 deadline ⇒ 80 文件全量扫完、不截断。
    const full = await captureWorldSnapshot(db as never, 'P1', { deadlineMs: 120_000 });
    ok(!!full && full.fileCount === N && full.truncated === false,
      'S-1b deadlineMs:120000 ⇒ 全量 fileCount 等于实建文件数且 truncated=false',
      full ? `fileCount=${full.fileCount} truncated=${full.truncated}` : 'null');

    // maxEntries 也透传：给 1 时最多收 1 个文件即截断。
    const cap = await captureWorldSnapshot(db as never, 'P1', { maxEntries: 1 });
    ok(!!cap && cap.truncated === true && cap.fileCount <= 1,
      'S-1c maxEntries:1 透传 ⇒ 截断且 fileCount<=1',
      cap ? `truncated=${cap.truncated} fileCount=${cap.fileCount}` : 'null');

    // 缺省第三参（undefined）仍可编译/运行，小夹具在默认 10s deadline 内完整。
    const def = await captureWorldSnapshot(db as never, 'P1');
    ok(!!def && def.fileCount === N && def.truncated === false,
      'S-1d 缺省 opts（undefined）行为不变 ⇒ 完整扫描不截断',
      def ? `fileCount=${def.fileCount} truncated=${def.truncated}` : 'null');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响断言 */ }
  }
}

function testLoggerSyncSource(): void {
  console.log('\n[L-1..L-3] 日志同步模式与 runner 注入、绕过已删');
  const lg = readCode(`${A}/src/main/core/logger.ts`);
  ok(/const LOG_SYNC_ONLY = process\.env\.WA_LOG_SYNC_ONLY === '1'/.test(lg),
    'L-1a logger.ts 在模块求值期读 WA_LOG_SYNC_ONLY === 1');
  const syncAt = lg.indexOf('if (LOG_SYNC_ONLY)');
  const elseAt = syncAt >= 0 ? lg.indexOf('} else {', syncAt) : -1;
  const syncBranch = syncAt >= 0 && elseAt > syncAt ? lg.slice(syncAt, elseAt) : '';
  const normalBranch = elseAt >= 0 ? lg.slice(elseAt) : '';
  ok(syncBranch.length > 0 && !/pino\.transport/.test(syncBranch),
    'L-1b 同步分支内零 pino.transport（无 worker / 无 exit flush 钩子）',
    `分支长 ${syncBranch.length}`);
  ok(syncBranch.length > 0 && /pino\.destination\(\{\s*dest:\s*1,\s*sync:\s*true\s*\}\)/.test(syncBranch),
    'L-1c 同步分支用同步 stdout 目标（pino.destination sync:true）');
  ok(/pino\.transport\(/.test(normalBranch),
    'L-1d 普通分支仍保留 pino.transport（桌面生产行为不变）');
  ok(/file: path\.join\(getLogDir\(\), LOG_FILE_PREFIX\)/.test(lg)
    && /const LOG_FILE_PREFIX = logFilePrefix\(process\.env\.WA_LOG_FILE_PREFIX\)/.test(lg),
    'L-1e 既有静态钉表达式保留（file: path.join(getLogDir(), LOG_FILE_PREFIX) 等）');
  ok(/pino\.multistream\(streams\)/.test(lg) && /_flushables\.push\(dest/.test(lg)
    && /export function flushLoggersSync\(\)/.test(lg),
    'L-1f multistream / _flushables 登记 / flushLoggersSync 均在（关机 flush 契约不变）');

  const runner = fs.readFileSync(path.join(ROOT, 'scripts/run-rr-all.mjs'), 'utf-8');
  ok(/WA_LOG_SYNC_ONLY:\s*'1'/.test(runner),
    "L-2a run-rr-all.mjs 为子进程注入 WA_LOG_SYNC_ONLY: '1'");
  ok(/WA_LOG_FILE_PREFIX:\s*'rr'/.test(runner),
    "L-2b run-rr-all.mjs 仍注入 WA_LOG_FILE_PREFIX: 'rr'");

  const r28 = fs.readFileSync(path.join(ROOT, 'scripts/rr_zx_20260928.ts'), 'utf-8');
  ok(!r28.includes("removeAllListeners('exit')") && !r28.includes('removeAllListeners("exit")'),
    'L-3 rr_zx_20260928.ts 已无 removeAllListeners(exit) 绕过');
}

function testLoggerSyncBehavior(): void {
  console.log('\n[L-4] 子进程同步日志模式行为：写日志后 process.exit(0)');
  const tsx = path.join(ROOT, A, 'node_modules/.bin/tsx');
  const code = [
    '(async () => {',
    "  const m = await import('./apps/worker-ant-desktop/src/main/core/logger.ts');",
    "  const l = m.createLogger('b5-sync');",
    "  l.info('b5-sync-ok');",
    '  process.exit(0);',
    '})();',
  ].join('\n');
  const r = spawnSync(tsx, ['-e', code], {
    cwd: ROOT,
    env: { ...process.env, WA_LOG_SYNC_ONLY: '1' },
    encoding: 'utf-8',
    timeout: 20_000,
  });
  ok(r.status === 0,
    'L-4a 子进程退出码 0（同步模式无 exit flush 竞态）',
    `status=${r.status} signal=${r.signal} err=${String(r.stderr || '').slice(0, 200)}`);
  ok(String(r.stdout || '').includes('b5-sync-ok'),
    'L-4b 日志确实同步写到了 stdout（正面断言：不是只"不抛"）',
    String(r.stdout || '').trim().slice(0, 160));
  ok(!/flushSync took too long/.test(String(r.stderr || '')),
    'L-4c stderr 无 _flushSync took too long');
}

async function main(): Promise<void> {
  await testSnapshotOpts();
  testLoggerSyncSource();
  testLoggerSyncBehavior();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
