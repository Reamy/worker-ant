/**
 * zx_20261207_1「收口」受控回归。
 *
 * A 后台作业继续：`watchBackgroundJobs` 先 `probeLeftovers`；陈旧 leftover（组已散）落 exited。
 * B 待答选项：单个 option 里用「；」并列两个互斥项 ⇒ 拆成两条（A1）。
 * C 密钥闸：`rr_zx_20260924.ts` 的高熵误报清零（G1）。
 * D build pins。
 *
 * 纪律：断言文案不含失败字形；真实现/真文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { probeLeftovers } from '../apps/worker-ant-desktop/src/main/core/background-jobs.js';
import { expandSingleCombinedOption } from '../apps/worker-ant-desktop/src/main/core/im/options.js';
import { scanFilesForSecrets } from '../apps/worker-ant-desktop/src/main/core/secret-scan.js';
import { splitCriteriaLines, buildAcceptanceCheckPayload } from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function mkdb(): import('better-sqlite3').Database {
  const d = new DatabaseSync(':memory:');
  d.exec(`CREATE TABLE wa_background_jobs (
    id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', task_id TEXT DEFAULT '', tool TEXT NOT NULL,
    command TEXT NOT NULL, cwd TEXT DEFAULT '', pgid INTEGER, pid INTEGER,
    started_at TEXT, ended_at TEXT, exit_code INTEGER, status TEXT DEFAULT 'running',
    leftover_probe_at TEXT, stopped_at TEXT, stop_signal TEXT, run_id TEXT, log_path TEXT,
    tracking_only INTEGER NOT NULL DEFAULT 0
  )`);
  return d as unknown as import('better-sqlite3').Database;
}
const insJob = (d: import('better-sqlite3').Database, id: string, status: string, pgid: number): void => {
  (d as unknown as { prepare: (s: string) => { run: (...a: unknown[]) => unknown } })
    .prepare("INSERT INTO wa_background_jobs (id, tool, command, pgid, status, started_at) VALUES (?, 'execute_command', 'x', ?, ?, datetime('now'))")
    .run(id, pgid, status);
};

function groupA(): void {
  console.log('\n【A】后台作业继续');
  // 静态接线：watchBackgroundJobs 先 probeLeftovers，再查行
  const sched = read(`${A}/src/main/core/task-scheduler.ts`);
  const watchAt = sched.indexOf('private watchBackgroundJobs');
  const probeAt = sched.indexOf('probeLeftovers(this.db', watchAt);
  const queryAt = sched.indexOf('const rows = this.db.prepare', watchAt);
  ok(watchAt >= 0 && probeAt > watchAt && queryAt > probeAt, 'A1 watchBackgroundJobs 先 probeLeftovers 再查作业行');

  // 行为：陈旧 leftover（组已散）⇒ exited；组仍活 ⇒ 保持 leftover
  {
    const db = mkdb();
    insJob(db, 'j1', 'leftover', 111);
    const changed = probeLeftovers(db as unknown as Parameters<typeof probeLeftovers>[0], { isAlive: () => false });
    const s1 = (db.prepare("SELECT status FROM wa_background_jobs WHERE id='j1'").get() as { status: string }).status;
    eq([changed, s1], [1, 'exited'], 'A2 leftover 组已散 ⇒ exited（计数 0→1）');

    insJob(db, 'j2', 'leftover', 222);
    const changed2 = probeLeftovers(db as unknown as Parameters<typeof probeLeftovers>[0], { isAlive: () => true });
    const s2 = (db.prepare("SELECT status FROM wa_background_jobs WHERE id='j2'").get() as { status: string }).status;
    eq([changed2, s2], [0, 'leftover'], 'A3 组仍活 ⇒ 保持 leftover（不误恢复）');
  }
}

function groupB(): void {
  console.log('\n【B】待答选项拆分');
  eq(expandSingleCombinedOption(['批准，执行 bash scripts/rebuild-ans-native.sh；不批准，改用 pnpm rr:all --skip-env 并如实说明']),
    ['批准，执行 bash scripts/rebuild-ans-native.sh', '不批准，改用 pnpm rr:all --skip-env 并如实说明'],
    'B1 单 option 含「；」⇒ 拆两条（S5 真标本）');
  eq(expandSingleCombinedOption(['A', 'B']), ['A', 'B'], 'B2 多 option 原样');
  eq(expandSingleCombinedOption(['只有一条']), ['只有一条'], 'B3 无分号原样');
  eq(expandSingleCombinedOption(['一；二；三']), ['一', '二', '三'], 'B4 多条分号全拆');
}

function groupC(): void {
  console.log('\n【C】密钥闸误报');
  const hits = scanFilesForSecrets([path.join(ROOT, 'scripts/rr_zx_20260924.ts')]);
  eq(hits, [], 'C1 rr_zx_20260924.ts 高熵误报清零');
}

function groupD(): void {
  console.log('\n【D】验收判据分组（S2 回显）');
  const S1_BLOCK = [
    '**S1 验收判据**',
    '```bash',
    '# 1) 次序：三问条在结论段之前',
    'awk ...',
    '# 当前 firstscreen=1969 conclusion=1887 FAIL',
    '# 2) 证据不截断',
    'grep -c truncate ...',
    '# 当前 1',
    '# 3) 值列 ≤2 行',
    'grep -c line-clamp ...',
    '# 当前 0',
    '# 4) act 原因独立一行',
    'grep -c data-need-reason ...',
    '# 当前 0',
    '# 5) ②A 不持久化',
    'grep -c localStorage ...',
    '# 期望 0',
    '# 6) digest 仍在结论段',
    'awk ...',
    '# 期望 >=1',
    '# 7) 首行胶囊 ≤5',
    'grep -c data-first-screen-badge ...',
    '```',
  ].join('\n');
  const order = splitCriteriaLines(S1_BLOCK);
  eq(order.length, 7, 'D1 代码块按 7 条编号分组（旧实现 22 条）');
  ok(order[0]!.includes('# 1)') && order[6]!.includes('# 7)'), 'D2 首尾判据归属正确');
  const checks = order.map((c, i) => ({ criterion: c, passed: i < 5, reason: i < 5 ? 'ok' : '缺几何证据' }));
  const payload = buildAcceptanceCheckPayload(checks, '2026-12-07T00:00:00.000Z', order);
  eq(payload.criteria_echo_missing, undefined, 'D3 7 对 7 ⇒ 不再判 criteria_echo_missing');
  eq(payload.criteria_total, 7, 'D4 判据总数 7');
  eq((payload.failed ?? []).length, 2, 'D5 两条真实未达仍保留（不是放水）');

  // 旧口径：无编号标记的逐行判据仍逐行
  eq(splitCriteriaLines('一、甲\n二、乙'), ['一、甲', '二、乙'], 'D6 无标记时保留旧逐行口径');
}

function main(): void {
  groupA();
  groupB();
  groupC();
  groupD();
  console.log('\n【D】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, A, 'dist') });
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
