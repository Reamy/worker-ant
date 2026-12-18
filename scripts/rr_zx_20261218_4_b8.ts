/**
 * zx_20261218_4 B8 受控回归 —— M-23 /tmp 探针不入写账（读侧过滤 + 命令补账限工作目录内）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { taskWrittenRelPaths } from '../apps/worker-ant-desktop/src/main/core/task-file-ledger.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);
}

function main(): void {
  console.log('== zx_20261218_4 B8: /tmp 探针不入任务写账 ==');
  checkBuildPins(ok);
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_task_files (task_id TEXT NOT NULL, path TEXT NOT NULL, via TEXT NOT NULL,
    first_at TEXT DEFAULT (datetime('now')), last_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (task_id, path));`);
  const ins = db.prepare('INSERT INTO wa_task_files (task_id, path, via) VALUES (?,?,?)');
  const wd = '/work/proj';
  ins.run('T', '/work/proj/plans/a.md', 'write_file');
  ins.run('T', '/work/proj/src/b.ts', 'edit_file');
  ins.run('T', '/tmp/zx18_3_s3_probe.py', 'write_file');
  ins.run('T', '/work/proj/../outside.ts', 'write_file');
  ins.run('T', '/other/elsewhere.txt', 'write_file');
  eq(taskWrittenRelPaths(db as never, 'T', wd), ['plans/a.md', 'src/b.ts'],
    'A1 只返回工作目录内相对路径（/tmp、../、目录外全部过滤）');
  eq(taskWrittenRelPaths(db as never, 'T', ''), [], 'A2 无 workingDir ⇒ 空账（不把绝对路径当相对路径）');
  db.close();

  const ae = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/agent-executor.ts'), 'utf-8');
  ok(ae.includes('abs === wd || abs.startsWith(wd + path.sep)'), 'A3 命令补账回调限工作目录内（静态在册）');
  const ledger = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/task-file-ledger.ts'), 'utf-8');
  ok(ledger.includes("relRaw.startsWith('..' + path.sep)") && ledger.includes('path.isAbsolute(relRaw)'),
    'A4 读侧过滤 .. 前缀/绝对路径（静态在册）');
  console.log(`\n[rr_zx_20261218_4_b8] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
