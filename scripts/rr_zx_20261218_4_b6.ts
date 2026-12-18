/**
 * zx_20261218_4 B6 受控回归 —— M-21 shell 写盘补入本任务写账。
 *
 * 病根：`wa_task_files` 只由 write_file/edit_file/register_deliverable 写；`flushTaskCommandWrites`
 *   的 register 回调曾是 no-op ⇒ execute_command/run_privileged 写出的文件不进写账 ⇒ 审计第二通道 /
 *   `[文件新增]` / `data/` WARN / change_evidence 全失效。
 * 改法：register 回调在 `repoChanged` 真实改动过滤 + `isRuntimeArtifactPath` + 工作目录限定之后
 *   `recordTaskFile(db, taskId, abs, via)`（仅写账，不恢复 doc 自动登记——保 P1-d）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { CommandWriteQueue } from '../apps/worker-ant-desktop/src/main/core/command-write-queue.js';
import { flushTaskCommandWrites } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import { taskWrittenRelPaths } from '../apps/worker-ant-desktop/src/main/core/task-file-ledger.js';
import { compareSnapshots } from '../apps/worker-ant-desktop/src/main/core/world-snapshot.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);
}

function mkdb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '');
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', title TEXT DEFAULT '',
      status TEXT DEFAULT 'running', parent_task_id TEXT DEFAULT '', context_json TEXT DEFAULT '{}', position_id TEXT DEFAULT '');
    CREATE TABLE wa_task_files (task_id TEXT NOT NULL, path TEXT NOT NULL, via TEXT NOT NULL,
      first_at TEXT DEFAULT (datetime('now')), last_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (task_id, path));
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', task_id TEXT DEFAULT '',
      type TEXT DEFAULT '', name TEXT DEFAULT '', description TEXT DEFAULT '', file_path TEXT,
      status TEXT DEFAULT 'draft', updated_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT DEFAULT '', role TEXT DEFAULT '',
      content TEXT DEFAULT '', token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
  `);
  db.prepare('INSERT INTO wa_tasks (id, project_id, title, status) VALUES (?,?,?,?)').run('T', 'P', 't', 'running');
  return db;
}

async function main(): Promise<void> {
  console.log('== zx_20261218_4 B6: shell 写盘补入本任务写账 ==');
  checkBuildPins(ok);
  const wdir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-b6-'));
  const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-b6-out-'));
  const db = mkdb() as unknown as { prepare: (s: string) => { run: (...a: unknown[]) => void; all: (...a: unknown[]) => Array<Record<string, unknown>> } };
  try {
    execFileSync('git', ['init', '-q'], { cwd: wdir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'rr@example.com'], { cwd: wdir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'RR'], { cwd: wdir, stdio: 'ignore' });
    fs.writeFileSync(path.join(wdir, 'keep.txt'), 'keep\n', 'utf-8');
    execFileSync('git', ['add', '--', 'keep.txt'], { cwd: wdir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-q', '-m', 'base'], { cwd: wdir, stdio: 'ignore' });

    const since = Date.now() - 500;
    const q = new CommandWriteQueue();
    q.enqueue({ projectId: 'P', taskId: 'T', workingDir: wdir, sinceMs: since, via: 'execute_command' });
    fs.mkdirSync(path.join(wdir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(wdir, 'src', 'a.ts'), 'export const a = 1;\n', 'utf-8');
    // 反侧：仅 mtime 变而内容未变（git 真实改动过滤应排除）
    const future = new Date(Date.now() + 100);
    fs.utimesSync(path.join(wdir, 'keep.txt'), future, future);
    // 工作目录外的写文件不应入账
    const outside = path.join(otherDir, 'out.txt');
    fs.writeFileSync(outside, 'x', 'utf-8');
    await flushTaskCommandWrites(db as never, q, 'T');

    const rows = db.prepare('SELECT path, via FROM wa_task_files WHERE task_id = ?').all('T');
    const aAbs = path.join(wdir, 'src', 'a.ts');
    ok(rows.some((r) => String(r.path) === aAbs && String(r.via) === 'execute_command'),
      'A1 execute_command 真实写出的 src/a.ts 补记入 wa_task_files（via 如实）', JSON.stringify(rows));
    ok(!rows.some((r) => String(r.path).endsWith('keep.txt')), 'A2 仅 mtime 变/内容未变（keep.txt）不入账（git 真实改动过滤）');
    ok(!rows.some((r) => String(r.path) === outside), 'A3 工作目录外文件不入账');

    const rel = taskWrittenRelPaths(db as never, 'T', wdir);
    eq(rel, ['src/a.ts'], 'A4 写账读口返回工作目录相对路径（shell 写盘可被归因）');
    const snapBefore = { fileCount: 0, truncated: false, fileHashes: [], taskStates: [], gitStatus: [], gitHead: '' };
    const snapAfter = { fileCount: 0, truncated: false, fileHashes: [], taskStates: [], gitStatus: ['?? src/a.ts'], gitHead: '' };
    const issues = compareSnapshots(snapBefore, snapAfter, { taskWrites: { paths: rel ?? [] } });
    ok(issues.some((s) => s.includes('[文件新增]') && s.includes('src/a.ts')),
      'A5 闭环：shell 写出的文件经写账归因仍报 [文件新增]（不再静默）', issues.join(' | '));

    // 只读命令窗口（无文件改动）⇒ 0 行
    const q2 = new CommandWriteQueue();
    const cleanSince = Date.now();
    q2.enqueue({ projectId: 'P', taskId: 'T2', workingDir: wdir, sinceMs: cleanSince, via: 'execute_command' });
    await flushTaskCommandWrites(db as never, q2, 'T2');
    const rows2 = db.prepare('SELECT path FROM wa_task_files WHERE task_id = ?').all('T2');
    eq(rows2.length, 0, 'A6 只读命令窗口不产生写账行');

    const dels = db.prepare('SELECT * FROM wa_deliverables WHERE task_id = ?').all('T');
    eq(dels.length, 0, 'A7 P1-d 保持：命令写窗口不自动登记 doc 交付物');

    const ae = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/agent-executor.ts'), 'utf-8');
    ok(ae.includes('recordTaskFile(db, taskId, abs, via)') && ae.includes('abs.startsWith(wd + path.sep)'),
      'A8 接线：register 回调限工作目录内补记（静态在册）');
  } finally {
    try { fs.rmSync(wdir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(otherDir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { db.close?.(); } catch { /* ignore */ }
  }
  console.log(`\n[rr_zx_20261218_4_b6] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
