/**
 * zx_20261213_1 B1 受控回归：看门狗按上下文缩放（F28）+ 后台作业同命令去重（F29）。
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { DEFAULT_WATCHDOG, scaleWatchdogForContext } from '../apps/worker-ant-desktop/src/main/core/exec-watchdog.js';
import { findLiveBackgroundJob } from '../apps/worker-ant-desktop/src/main/core/background-jobs.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const read = (p: string) => fs.readFileSync(p, 'utf8');

function main(): void {
  checkBuildPins(ok);

  console.log('\n【A】F28 看门狗随上下文体量放大（有界 3×）');
  const base = scaleWatchdogForContext(DEFAULT_WATCHDOG, 0);
  ok(base.idleMs === DEFAULT_WATCHDOG.idleMs && base.firstTokenMs === DEFAULT_WATCHDOG.firstTokenMs, 'A1 小上下文不放大');
  // zx_20261213_4 B3（F3）就地改钉：起算点 200K→80K chars（≈20K tokens）。
  //   判据形状不变（按体量放大、有界 3×），只把标本换成新口径下的两侧证据：
  //   130K chars（真标本上下文量级）必须 2×；400K 也封顶 3×（旧口径要到 200K 才放大）。
  const two = scaleWatchdogForContext(DEFAULT_WATCHDOG, 130_000);
  ok(two.idleMs === DEFAULT_WATCHDOG.idleMs * 2 && two.firstTokenMs === DEFAULT_WATCHDOG.firstTokenMs * 2, 'A2 130K chars ⇒ 2×（F3 真标本量级）', JSON.stringify(two));
  const capped = scaleWatchdogForContext(DEFAULT_WATCHDOG, 5_000_000);
  ok(capped.idleMs === DEFAULT_WATCHDOG.idleMs * 3 && capped.firstTokenMs === DEFAULT_WATCHDOG.firstTokenMs * 3, 'A3 再大也封顶 3×', JSON.stringify(capped));
  ok(capped.orphanMs === DEFAULT_WATCHDOG.orphanMs && capped.pollMs === DEFAULT_WATCHDOG.pollMs, 'A4 orphan/poll 不放大');
  const agent = read('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  ok(agent.includes('scaleWatchdogForContext(watchdogConfig(), ctxAssembledChars)'), 'A5 执行体按本 run 上下文接线');

  console.log('\n【B】F29 同任务同命令的在跑后台作业去重');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_background_jobs (
    id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, tool TEXT, command TEXT, cwd TEXT,
    pgid INTEGER, pid INTEGER, started_at TEXT, ended_at TEXT, exit_code INTEGER, status TEXT,
    leftover_probe_at TEXT, stopped_at TEXT, stop_signal TEXT, run_id TEXT, log_path TEXT,
    tracking_only INTEGER DEFAULT 0
  )`);
  db.prepare(`INSERT INTO wa_background_jobs (id, task_id, tool, command, status, started_at) VALUES ('j1','t1','execute_command','pnpm rr:all','running','2026-12-13 08:00:00')`).run();
  const hit = findLiveBackgroundJob(db as never, 't1', 'pnpm rr:all');
  ok(hit?.id === 'j1', 'B1 同任务同命令命中在跑作业', String(hit?.id));
  ok(findLiveBackgroundJob(db as never, 't1', 'pnpm typecheck') === null, 'B2 不同命令不命中');
  ok(findLiveBackgroundJob(db as never, 't2', 'pnpm rr:all') === null, 'B3 不同任务不命中');
  db.prepare("UPDATE wa_background_jobs SET status = 'exited' WHERE id = 'j1'").run();
  ok(findLiveBackgroundJob(db as never, 't1', 'pnpm rr:all') === null, 'B4 已 exited 的历史行不复用');
  const shell = read('apps/worker-ant-desktop/src/main/core/tools/shell.ts');
  ok(shell.includes('findLiveBackgroundJob(db, taskId, args.command)') && shell.includes('deduped: true'),
    'B5 execute_command 背景分支接线去重');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
