/**
 * zx_20261214_1 B7 受控回归 —— 可观测性三件（M2/M11/M12）。
 *
 * 钉住四件事：
 *   O-1 失败尝试有回调接线：路由模型 `onCallError` → `[重试] 第 N 步第 X 次尝试失败…` 会话行；
 *   O-2 abort 后的收尾观察窗为 60s（不再 30s 就判 ai_sdk_unavailable）；
 *   O-3 后台作业“未取到退出码”≠成功：只有 `exited ∧ exit_code===0` 才算 ok（M11）；
 *   O-4 既有 watchdog rr 的缺省标签同步。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { DEFAULT_WATCHDOG } from '../apps/worker-ant-desktop/src/main/core/exec-watchdog.js';

const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

function main(): void {
  console.log('\n【O-1】失败尝试的观测接线');
  const router = readCode('apps/worker-ant-desktop/src/main/core/step-model-router.ts');
  ok(/onCallError\?:/.test(router) && /opts\.onCallError\?\.\(\{ step, attempt: attemptNow, error:/.test(router), 'O-1a 路由模型在失败 catch 调 onCallError');
  const routing = readCode('apps/worker-ant-desktop/src/main/core/exec-step-routing.ts');
  ok(/onCallError: opts\.onCallError/.test(routing), 'O-1b 接线层透传 onCallError');
  const ae = readCode('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  const routingSrc = readCode('apps/worker-ant-desktop/src/main/core/exec-step-routing.ts');
  ok(/makeStepCallErrorNotifier\(db, taskId\)/.test(ae)
    && /\[重试\] 第 \$\{info\.step\} 步第 \$\{info\.attempt\} 次尝试失败/.test(routingSrc),
    'O-1c 落「重试」会话行（用户可见，执行体只留一句接线）');

  console.log('\n【O-2】abort 后收尾窗 60s');
  ok(DEFAULT_WATCHDOG.orphanMs === 60_000, 'O-2a 缺省 orphanMs=60000', `orphanMs=${DEFAULT_WATCHDOG.orphanMs}`);

  console.log('\n【O-3】未取到退出码 ≠ 成功');
  const sched = readCode('apps/worker-ant-desktop/src/main/core/task-scheduler.ts');
  ok(/const ok = r\.status === 'exited' && r\.exit_code === 0/.test(sched), 'O-3a 成功判据要求 exited 且 exit_code===0（null 不算 ok）');

  console.log('\n【O-4】既有 watchdog rr 标签同步');
  const wd = readCode('scripts/rr_zx_20261110_2_watchdog.ts');
  ok(/缺省 180s \/ 60s \/ 15s/.test(wd), 'O-4a 既有 rr 缺省标签与真值一致');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
