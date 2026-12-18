/**
 * zx_20261210_1 S4 受控回归：成本与中止可靠性（I9/I12）。
 *
 *   I9：`yield_to_background` 接受 leftover；`wait_background_job` 连续等待达阈值自动让出（写 background_wait）。
 *   I12：watchdog 判孤儿时**按超时落暂停**（真实因由 ai_sdk_unavailable），不再留 ghost executing。
 *   I5/I13：属运维/流程纪律，落在方案与收口文档（本脚本只钉代码侧）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const rd = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');

function main(): void {
  checkBuildPins(ok);
  const shell = rd('apps/worker-ant-desktop/src/main/core/tools/shell.ts');
  const exe = rd('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  const pauseTaskSrc = rd('apps/worker-ant-desktop/src/main/core/pause-task.ts');

  console.log('\n【I9】后台等待不空转');
  ok(shell.includes('BG_WAIT_AUTO_YIELD') && shell.includes('bgWaitCounts'), '连续等待计数与阈值在位');
  ok(/waiting: true, yielded: true/.test(shell), '达阈值返回 yielded=true（自动让出本轮）');
  ok(/c\.background_wait = \{ jobId: after\.id/.test(shell), '自动让出写 background_wait（调度器据此恢复）');
  ok(/row\.status !== 'running' && row\.status !== 'leftover'/.test(shell), 'yield 接受 leftover（命令已返回、进程组仍活）');

  console.log('\n【I12】watchdog 孤儿落暂停');
  // zx_20261210_1 S4 收口：孤儿暂停抽到 pause-task.ts 的 pauseForWatchdogOrphan（R-75a），
  //   执行体只留调用——按新落点重定向（更强：入口/因由/附注三件都在）。
  ok(/v\.action === 'orphan'[\s\S]{0,500}?pauseForWatchdogOrphan\(db, taskId, v\.idleMs\)/.test(exe),
    '判孤儿后调用暂停入口（执行体接线在册）');
  ok(/export function pauseForWatchdogOrphan/.test(pauseTaskSrc) && /PAUSE_REASON_AI_SDK_UNAVAILABLE/.test(pauseTaskSrc),
    '孤儿暂停入口在 pause-task.ts（真实因由 ai_sdk_unavailable）');
  // zx_20261214_3 B2（M17）：附注秒数派生自 DEFAULT_WATCHDOG.orphanMs（60s），不再硬编码旧的 30s。
  ok(/中止发出后 \$\{Math\.round\(DEFAULT_WATCHDOG\.orphanMs \/ 1000\)\}s 未被观测/.test(pauseTaskSrc)
    && /from '\.\/exec-watchdog\.js'/.test(pauseTaskSrc)
    && !/中止发出后 30s 未被观测/.test(pauseTaskSrc),
    '暂停附注如实说明“中止未被观测”，秒数派生自 DEFAULT_WATCHDOG.orphanMs');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
