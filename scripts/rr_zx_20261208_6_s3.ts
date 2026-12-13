/**
 * zx_20261208_6 S3 受控回归：后台作业生命周期 / 看门狗 / 自动修复闸 / 自宿主命令。
 *
 * 病根（zx_20261208_5 F16/F20/F17）：leftover 被当终态 ⇒ 看门狗按 idle 判孤儿 ⇒ 重排再起
 *   第二份 rr:all；自动修复在收口后仍立项改产品码；任务试图自己退宿主重建 ABI。
 *
 * 纪律：直跑真实现；node:sqlite 内存库；断言文案不含失败字形。
 */
import { DatabaseSync } from 'node:sqlite';
import {
  BACKGROUND_JOBS_DDL, BACKGROUND_JOBS_TRACKING_ONLY_COLUMN, waitBackgroundJob, getBackgroundJob,
  blockingBackgroundJobs, isBlockingBackgroundStatus, backgroundWaitVerdict,
} from '../apps/worker-ant-desktop/src/main/core/background-jobs.js';
import { createWatchdogState, touchStep, watchdogVerdict, DEFAULT_WATCHDOG } from '../apps/worker-ant-desktop/src/main/core/exec-watchdog.js';
import { verificationFixGate } from '../apps/worker-ant-desktop/src/main/core/verification-issues.js';
import { isSelfHostTerminatingCommand, externalActionRequired } from '../apps/worker-ant-desktop/src/main/core/external-action.js';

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
  try { db.exec(BACKGROUND_JOBS_TRACKING_ONLY_COLUMN); } catch { /* 已含 */ }
  return db;
}

function insertJob(db: DatabaseSync, id: string, taskId: string, status: string, pgid: number, pid: number): void {
  db.prepare(
    "INSERT INTO wa_background_jobs (id, project_id, task_id, tool, command, pgid, pid, status) VALUES (?, 'p', ?, 'execute_command', 'pnpm rr:all', ?, ?, ?)",
  ).run(id, taskId, pgid, pid, status);
}

async function main(): Promise<void> {
  console.log('\n【S3-1】wait 在 leftover 下等组退出（waitGroupExit）');
  {
    const db = newDb();
    insertJob(db, 'j-left-alive', 't1', 'leftover', 123, 123);
    const fast = { sleep: async () => {}, platform: 'darwin' as const };
    const alive = await waitBackgroundJob(db, 'j-left-alive', 0, { ...fast, waitGroupExit: true, isAlive: () => true });
    eq(alive?.status, 'leftover', 'S3-1 组仍活 + 超时 ⇒ 交回 leftover（调用方继续等/让出）');
    const dead = await waitBackgroundJob(db, 'j-left-alive', 1000, { ...fast, waitGroupExit: true, isAlive: () => false });
    eq(dead?.status, 'exited', 'S3-2 组已散 ⇒ 探活后如实回 exited');
    eq(getBackgroundJob(db, 'j-left-alive')?.status, 'exited', 'S3-3 库内状态同步为 exited');
  }
  {
    const db = newDb();
    insertJob(db, 'j-left-default', 't1', 'leftover', 124, 124);
    const r = await waitBackgroundJob(db, 'j-left-default', 1000, { sleep: async () => {}, platform: 'darwin' as const });
    eq(r?.status, 'leftover', 'S3-4 缺省（waitGroupExit=false）仍把 leftover 当终态——旧调用方逐字不变');
    eq(backgroundWaitVerdict('leftover'), 'wait-leftover', 'S3-5 调度口径：leftover => wait-leftover');
  }

  console.log('\n【S3-2】看门狗：有活作业不按 idle 判 abort');
  {
    const s = createWatchdogState(0);
    touchStep(s, 0);
    const live = watchdogVerdict(s, 200_000, DEFAULT_WATCHDOG, { hasLiveBackgroundJob: true });
    eq(live.action, 'none', 'S3-6 活作业 + idle 200s ⇒ 不 abort');
    eq(live.reason, 'live_background_job', 'S3-7 原因如实写 live_background_job');
    const dead = watchdogVerdict(s, 200_000, DEFAULT_WATCHDOG, { hasLiveBackgroundJob: false });
    eq(dead.action, 'abort', 'S3-8 无活作业 ⇒ 恢复原判据（abort）');
  }

  console.log('\n【S3-3】活作业仍阻塞/可被识别');
  {
    const db = newDb();
    insertJob(db, 'j-block', 't2', 'leftover', 200, 200);
    ok(isBlockingBackgroundStatus('leftover'), 'S3-9 leftover 属阻塞态');
    eq(blockingBackgroundJobs(db, 't2').length, 1, 'S3-10 本任务 leftover 作业被识别为阻塞');
    db.prepare("UPDATE wa_background_jobs SET status = 'exited' WHERE id = 'j-block'").run();
    eq(blockingBackgroundJobs(db, 't2').length, 0, 'S3-11 exited 后不再阻塞');
  }

  console.log('\n【S3-4】自动修复闸');
  {
    eq(verificationFixGate({}).allow, false, 'S3-12 缺省 proposal-only：不自动立项');
    eq(verificationFixGate({ autoFixEnabled: true }).allow, true, 'S3-13 开关打开 ⇒ 允许');
    eq(verificationFixGate({ autoFixEnabled: true, respectNoCodeChange: true }).allow, false, 'S3-14 用户裁定不改代码 ⇒ 否决');
    eq(verificationFixGate({ autoFixEnabled: true, closureCommitted: true }).allow, false, 'S3-15 收口已提交 ⇒ 否决');
    eq(verificationFixGate({ respectNoCodeChange: true, userConfirmed: true }).allow, true, 'S3-16 用户显式确认 ⇒ 放行');
  }

  console.log('\n【S3-5】自宿主动作外部化');
  {
    eq(isSelfHostTerminatingCommand('osascript -e \'tell application "Electron" to quit\''), 'osascript quit', 'S3-17 osascript quit 命中');
    eq(isSelfHostTerminatingCommand('pkill -f Electron'), 'pkill Electron', 'S3-18 pkill Electron 命中');
    eq(isSelfHostTerminatingCommand('killall Electron'), 'killall Electron', 'S3-19 killall Electron 命中');
    eq(isSelfHostTerminatingCommand('grep -n Electron src/main.ts'), null, 'S3-20 普通 grep Electron 不误伤');
    eq(isSelfHostTerminatingCommand('kill -9 1234'), null, 'S3-21 裸 kill pid 不误伤（不知道 pid 是谁）');
    eq(externalActionRequired('pkill -f Electron')?.kind, 'self_host_termination', 'S3-22 返回 external_action_required 载荷');
  }

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

void main();
