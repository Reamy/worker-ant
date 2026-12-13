/**
 * zx_20261212_2 B8 受控回归：后台作业退出后的执行证据刷新与 run 引用（F31）。
 *
 * 病根（2026-12-13 S_final 实测）：rr:all 后台作业先落 `leftover` 证据（ok=0/exit=null），
 *   进程组散掉后由探针改 `exited`，但证据行从未更新；agent 只拿到 wait 的只读 run ⇒ 验收
 *   判「非执行证据」→ 反复重跑全量（6 次）。
 *
 * 修法：
 *   · 探针收敛 leftover→exited 时，若日志尾含明确成功标记（rr:all「0 失败」/ RR_ALL_OK），刷新证据 ok=1；
 *   · 调度恢复消息带上证据 `run:<id>`，agent 可直接引用。
 *
 * 纪律：直引生产实现；`checkBuildPins(ok)`；文案不含失败字形。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { probeLeftovers } from '../apps/worker-ant-desktop/src/main/core/background-jobs.js';
import { RUNTIME_EVIDENCE_DDL } from '../apps/worker-ant-desktop/src/main/core/runtime-evidence.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function makeDb(): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_background_jobs (
    id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, tool TEXT, command TEXT, cwd TEXT,
    pgid INTEGER, pid INTEGER, started_at TEXT, ended_at TEXT, exit_code INTEGER, status TEXT,
    leftover_probe_at TEXT, stopped_at TEXT, stop_signal TEXT, run_id TEXT, log_path TEXT,
    tracking_only INTEGER DEFAULT 0
  )`);
  db.exec(RUNTIME_EVIDENCE_DDL);
  return db;
}

function seed(db: InstanceType<typeof DatabaseSync>, logPath: string, runId: string): void {
  db.prepare(`INSERT INTO wa_background_jobs
    (id, task_id, tool, command, pgid, pid, started_at, status, run_id, log_path, tracking_only)
    VALUES ('job-1','task-1','execute_command','pnpm rr:all --skip-env --keep',12345,12345,'2026-12-13 08:00:00','leftover',?,?,0)`)
    .run(runId, logPath);
  db.prepare(`INSERT INTO wa_task_runtime_evidence
    (id, task_id, tool, command, ok, exit_code, timed_out, output_tail, created_at)
    VALUES (?, 'task-1', 'execute_command', 'pnpm rr:all --skip-env --keep', 0, NULL, 0, 'leftover', '2026-12-13 08:00:00')`)
    .run(runId);
}

function writeLog(name: string, body: string): string {
  const p = path.join(os.tmpdir(), name);
  fs.writeFileSync(p, body, 'utf8');
  return p;
}

function main(): void {
  checkBuildPins(ok);

  console.log('\n【A】退出日志含明确成功标记：证据刷新为 ok=1');
  {
    const db = makeDb();
    const log = writeLog('rr-b8-ok.log', '...\n══════ 结果：416 通过 / 0 失败 ══════\n');
    seed(db, log, 'run-ok');
    const changed = probeLeftovers(db as never, { isAlive: () => false });
    const job = db.prepare('SELECT status, run_id FROM wa_background_jobs WHERE id = ?').get('job-1') as { status: string; run_id: string };
    const ev = db.prepare('SELECT ok, output_tail FROM wa_task_runtime_evidence WHERE id = ?').get(job.run_id) as { ok: number; output_tail: string };
    const old = db.prepare('SELECT ok FROM wa_task_runtime_evidence WHERE id = ?').get('run-ok') as { ok: number };
    ok(changed === 1 && job.status === 'exited', 'A1 探针把 leftover 收敛为 exited', JSON.stringify({ changed, job }));
    ok(job.run_id !== 'run-ok' && ev.ok === 1, 'A2 追加一条终态证据（ok=1）并把 run_id 指过去', JSON.stringify(ev));
    ok(String(ev.output_tail).includes('0 失败'), 'A3 终态证据尾含最终汇总', String(ev.output_tail).slice(0, 60));
    ok(old.ok === 0, 'A4 旧 leftover 证据保留（append-only，不 UPDATE）', String(old.ok));
  }

  console.log('\n【B】日志没有成功标记：不臆造成功');
  {
    const db = makeDb();
    const log = writeLog('rr-b8-unknown.log', '... 命令已返回，结果未知\n');
    seed(db, log, 'run-unknown');
    probeLeftovers(db as never, { isAlive: () => false });
    const job = db.prepare('SELECT run_id FROM wa_background_jobs WHERE id = ?').get('job-1') as { run_id: string };
    ok(job.run_id === 'run-unknown', 'B1 无成功标记时不追加证据、run_id 不变', job.run_id);
  }

  console.log('\n【C】恢复消息带证据 run');
  {
    const src = fs.readFileSync('apps/worker-ant-desktop/src/main/core/task-scheduler.ts', 'utf8');
    ok(src.includes('证据 run:${r.run_id}'), 'C1 调度恢复消息引用证据 run:<id>');
    ok(src.includes('runId: r.run_id'), 'C2 background_wait_done 记录 runId');
  }

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
