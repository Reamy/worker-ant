/**
 * zx_20261215_3 B1 受控回归：后台作业状态机与证据链（M-07 + M-13 根因）。
 *
 * 病根（20261215_2 全程监控）：
 *   · M-07：`probeLeftovers` 把所有 `status='running'` 且 pgid 活着的行都改成 `leftover`，
 *     不分「前台命令跟踪行」（tracking_only=1）与「真后台作业」（tracking_only=0）——
 *     真后台作业刚起就被误标 leftover，任务被暂停并提示“去停掉它”。
 *   · M-13：`settleBackgroundJob` 开头 `status !== 'running'` 早退 ⇒ 行被（合法或探针）标成
 *     leftover 后真退出时丢 `exit_code`/`ended_at`，证据链失真。
 *
 * 覆盖：
 *   A 真后台作业（tracking_only=0）组活 ⇒ probe 不改态、计数 0；
 *   B 前台跟踪行（tracking_only=1）组活 ⇒ probe 改 leftover、计数 0→1；
 *   C 死组 running 两种 tracking_only ⇒ 都收敛 exited（正面计数）；legacy 真后台 leftover 死组 ⇒ exited；
 *   D 真后台作业 settle ⇒ exited + exit_code + ended_at + 单条 run_id 证据（ok=1）；
 *   E leftover 真后台行 settle ⇒ exit_code=7 / ended_at 非空 / 证据单条（M-13 直接根因闭合）；
 *   F stopped 行 settle ⇒ 零动作（反例侧）；
 *   G 端到端：真起 `startBackgroundCommand` + `waitBackgroundJob` ⇒ exited 且 exit_code=0；
 *   H 静态：探针判据含 tracking_only、settle 早退放宽含 leftover。
 *
 * 纪律：直引生产实现；node:sqlite 内存库；`checkBuildPins(ok)`；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  BACKGROUND_JOBS_DDL,
  registerBackgroundJob,
  attachBackgroundPid,
  probeLeftovers,
  settleBackgroundJob,
  startBackgroundCommand,
  waitBackgroundJob,
  getBackgroundJob,
} from '../apps/worker-ant-desktop/src/main/core/background-jobs.js';
import { RUNTIME_EVIDENCE_DDL } from '../apps/worker-ant-desktop/src/main/core/runtime-evidence.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

function newDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(BACKGROUND_JOBS_DDL);
  db.exec(RUNTIME_EVIDENCE_DDL);
  return db;
}

const asDb = (db: DatabaseSync) => db as unknown as Parameters<typeof probeLeftovers>[0];

function evidenceRows(db: DatabaseSync, taskId: string): Array<{ id: string; ok: number; exit_code: number | null }> {
  return db.prepare(
    'SELECT id, ok, exit_code FROM wa_task_runtime_evidence WHERE task_id = ? ORDER BY rowid ASC',
  ).all(taskId) as Array<{ id: string; ok: number; exit_code: number | null }>;
}

async function mainAsync(): Promise<void> {
  checkBuildPins(ok);

  console.log('\n【A】真后台作业（tracking_only=0）组活：探针不改态');
  {
    const db = newDb();
    const id = registerBackgroundJob(db, {
      taskId: 't-a', tool: 'execute_command', command: 'pnpm rr:all', cwd: '/tmp', trackingOnly: false,
    });
    attachBackgroundPid(db, id, 4242);
    eq(getBackgroundJob(db, id)?.status, 'running', 'A1 登记后初始 running');
    const beforeLeftover = (db.prepare("SELECT COUNT(*) AS n FROM wa_background_jobs WHERE id = ? AND status = 'leftover'").get(id) as { n: number }).n;
    const changed = probeLeftovers(asDb(db), { isAlive: () => true });
    const row = getBackgroundJob(db, id);
    const afterLeftover = (db.prepare("SELECT COUNT(*) AS n FROM wa_background_jobs WHERE id = ? AND status = 'leftover'").get(id) as { n: number }).n;
    eq([changed, beforeLeftover, afterLeftover], [0, 0, 0], 'A2 探针计数 0（leftover 行数 0→0）');
    eq(row?.status, 'running', 'A3 真后台作业仍为 running（不被误标 leftover）');
    eq(row?.leftover_probe_at, null, 'A4 leftover_probe_at 仍为 null');
    eq(probeLeftovers(asDb(db), { isAlive: () => true }), 0, 'A5 重复探针仍 0 变化');
  }

  console.log('\n【B】前台跟踪行（tracking_only=1）组活：探针改 leftover（原语义保留）');
  {
    const db = newDb();
    const id = registerBackgroundJob(db, {
      taskId: 't-b', tool: 'bash', command: 'npm run dev &', cwd: '/tmp', trackingOnly: true,
    });
    attachBackgroundPid(db, id, 4243);
    const changed = probeLeftovers(asDb(db), { isAlive: () => true });
    const row = getBackgroundJob(db, id);
    eq(changed, 1, 'B1 探针计数 0→1（正面计数）');
    eq(row?.status, 'leftover', 'B2 前台跟踪行被判 leftover');
    ok(row?.leftover_probe_at != null, 'B3 leftover_probe_at 落时刻');
  }

  console.log('\n【C】组已散：running 两种 tracking_only 均收敛 exited；legacy leftover 亦收敛');
  {
    const db = newDb();
    const trackId = registerBackgroundJob(db, {
      taskId: 't-c', tool: 'bash', command: 'true', cwd: '/tmp', trackingOnly: true,
    });
    attachBackgroundPid(db, trackId, 4250);
    const bgId = registerBackgroundJob(db, {
      taskId: 't-c', tool: 'execute_command', command: 'true', cwd: '/tmp', trackingOnly: false,
    });
    attachBackgroundPid(db, bgId, 4251);
    const legacyId = registerBackgroundJob(db, {
      taskId: 't-c', tool: 'execute_command', command: 'true', cwd: '/tmp', trackingOnly: false,
    });
    attachBackgroundPid(db, legacyId, 4252);
    db.prepare("UPDATE wa_background_jobs SET status = 'leftover', leftover_probe_at = datetime('now') WHERE id = ?").run(legacyId);
    const beforeExited = (db.prepare("SELECT COUNT(*) AS n FROM wa_background_jobs WHERE task_id = 't-c' AND status = 'exited'").get() as { n: number }).n;
    const changed = probeLeftovers(asDb(db), { isAlive: () => false });
    const afterExited = (db.prepare("SELECT COUNT(*) AS n FROM wa_background_jobs WHERE task_id = 't-c' AND status = 'exited'").get() as { n: number }).n;
    eq([changed, beforeExited, afterExited], [3, 0, 3], 'C1 探针把 3 行收敛 exited（exited 0→3）');
    eq(getBackgroundJob(db, trackId)?.status, 'exited', 'C2 跟踪行死组 ⇒ exited');
    eq(getBackgroundJob(db, bgId)?.status, 'exited', 'C3 真后台作业死组 ⇒ exited');
    eq(getBackgroundJob(db, legacyId)?.status, 'exited', 'C4 legacy leftover 真后台行死组 ⇒ exited');
  }

  console.log('\n【D】真后台作业 settle：终态账 + 单条证据 run_id');
  {
    const db = newDb();
    const id = registerBackgroundJob(db, {
      taskId: 't-d', tool: 'execute_command', command: 'echo ok', cwd: '/tmp', trackingOnly: false,
    });
    attachBackgroundPid(db, id, 4244);
    eq(evidenceRows(db, 't-d').length, 0, 'D1 settle 前证据 0 条');
    settleBackgroundJob(asDb(db), id, { exitCode: 0 }, { isAlive: () => false });
    const row = getBackgroundJob(db, id);
    eq(row?.status, 'exited', 'D2 终态 exited');
    eq(row?.exit_code, 0, 'D3 exit_code=0 落账');
    ok(row?.ended_at != null, 'D4 ended_at 非空');
    ok(row?.run_id != null, 'D5 run_id 非空');
    const evs = evidenceRows(db, 't-d');
    eq(evs.length, 1, 'D6 证据 0→1（恰一条）');
    eq([evs[0]?.ok, evs[0]?.exit_code], [1, 0], 'D7 证据 ok=1 且 exit_code=0');
    eq(row?.run_id, evs[0]?.id, 'D8 run_id 指向该证据行');
  }

  console.log('\n【E】leftover 真后台行 settle：exit_code/ended_at 落账（M-13 根因闭合）');
  {
    const db = newDb();
    const id = registerBackgroundJob(db, {
      taskId: 't-e', tool: 'execute_command', command: 'exit 7', cwd: '/tmp', trackingOnly: false,
    });
    attachBackgroundPid(db, id, 4244);
    db.prepare("UPDATE wa_background_jobs SET status = 'leftover', leftover_probe_at = datetime('now') WHERE id = ?").run(id);
    settleBackgroundJob(asDb(db), id, { exitCode: 7 }, { isAlive: () => false });
    const row = getBackgroundJob(db, id);
    eq(row?.status, 'exited', 'E1 leftover 行 settle 后转 exited');
    eq(row?.exit_code, 7, 'E2 exit_code=7 落账（不再丢成 null）');
    ok(row?.ended_at != null, 'E3 ended_at 非空');
    eq(row?.run_id != null, true, 'E4 run_id 非空');
    const evs = evidenceRows(db, 't-e');
    eq(evs.length, 1, 'E5 单条证据（不重复记账）');
    eq([evs[0]?.ok, evs[0]?.exit_code], [0, 7], 'E6 证据如实 ok=0 且 exit_code=7');
    eq(row?.run_id, evs[0]?.id, 'E7 run_id 指向该证据行');
  }

  console.log('\n【F】stopped 行 settle：零动作（终态不被覆盖）');
  {
    const db = newDb();
    const id = registerBackgroundJob(db, {
      taskId: 't-f', tool: 'execute_command', command: 'sleep 99', cwd: '/tmp', trackingOnly: false,
    });
    attachBackgroundPid(db, id, 4245);
    db.prepare("UPDATE wa_background_jobs SET status = 'stopped', stopped_at = datetime('now') WHERE id = ?").run(id);
    settleBackgroundJob(asDb(db), id, { exitCode: 0 }, { isAlive: () => false });
    const row = getBackgroundJob(db, id);
    eq(row?.status, 'stopped', 'F1 仍为 stopped');
    eq(row?.exit_code, null, 'F2 exit_code 保持 null');
    eq(row?.ended_at, null, 'F3 ended_at 保持 null');
    eq(evidenceRows(db, 't-f').length, 0, 'F4 不写证据');
  }

  console.log('\n【G】端到端：startBackgroundCommand + waitBackgroundJob 返回真实 exitCode');
  {
    const db = newDb();
    const started = startBackgroundCommand(asDb(db), {
      projectId: 'p', taskId: 't-real', tool: 'execute_command',
      command: 'node -e "process.exit(0)"', cwd: process.cwd(),
    });
    ok(started.ok, 'G1 后台命令启动成功', started.ok ? started.jobId : started.error);
    if (started.ok) {
      const row = await waitBackgroundJob(asDb(db), started.jobId, 8000);
      eq(row?.status, 'exited', 'G2 wait 返回到终态 exited');
      eq(row?.exit_code, 0, 'G3 wait 返回真实 exit_code=0（非 null）');
      const stored = getBackgroundJob(db, started.jobId);
      eq(stored?.exit_code, 0, 'G4 库内行 exit_code=0');
      ok(stored?.ended_at != null, 'G5 库内行 ended_at 非空');
      ok(stored?.run_id != null, 'G6 库内行 run_id 非空');
      eq(evidenceRows(db, 't-real').length, 1, 'G7 端到端证据 0→1（单条）');
    }
  }

  console.log('\n【H】静态：探针判据含 tracking_only，settle 早退放宽含 leftover');
  {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'apps/worker-ant-desktop/src/main/core/background-jobs.ts'), 'utf-8',
    );
    const code = stripKeepingLines(src).join('\n');
    const probeStart = code.indexOf('export function probeLeftovers(');
    const settleStart = code.indexOf('export function settleBackgroundJob(');
    ok(probeStart >= 0 && settleStart >= 0, 'H1 两个函数体均在源码中定位到');
    const probeBody = code.slice(probeStart, code.indexOf('\n}\n', probeStart) + 3);
    const settleBody = code.slice(settleStart, code.indexOf('\n}\n', settleStart) + 3);
    ok(probeBody.includes('row.tracking_only === 1'), 'H2 probeLeftovers 的 running→leftover 判据含 row.tracking_only === 1');
    ok(settleBody.includes("row.status !== 'leftover'") && settleBody.includes("row.status !== 'running'"),
      'H3 settleBackgroundJob 早退允许 running 与 leftover');
  }

  console.log(`\n[rr_zx_20261215_3_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void mainAsync();
