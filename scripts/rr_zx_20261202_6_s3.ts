/**
 * zx_20261202_6 S3 受控回归 —— 「执行态实时翻牌」。
 *
 * 病根（2026-12-02 用户实测）：已完成任务「追加输入」恢复后，详情页徽标停在 `queued`（已排队）；
 * 作业真正开跑时 main 发 `task.status_changed{executing}`，页面只更新状态词、没更新执行态徽标，
 * 必须手点右上角刷新才变 `live`。
 *
 * 本套件钉两件事：
 *   A `execStateOnStatusEvent` 的映射（四类 + 未知不猜）；
 *   B 详情页 status_changed 分支真调用它并 `setExecState`（接线，不是只写了个函数）。
 *
 * 纪律：直引生产真实现；断言文案不含失败字形；不新增 build 钉字面量；`checkBuildPins(ok)` 不传 distDir。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { execStateOnStatusEvent } from '../apps/worker-ant-desktop/renderer/src/lib/exec-view.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

function main(): void {
  console.log('\n=== zx_20261202_6 S3 执行态事件映射 ===');
  eq(execStateOnStatusEvent('executing')?.state, 'live', 'A1 executing ⇒ live（作业真开跑）');
  eq(execStateOnStatusEvent('running')?.state, 'live', 'A2 running ⇒ live');
  eq(execStateOnStatusEvent('pending')?.state, 'queued', 'A3 pending ⇒ queued（恢复后排队）');
  eq(execStateOnStatusEvent('paused')?.state, 'idle', 'A4 paused ⇒ idle（徽标隐藏）');
  eq(execStateOnStatusEvent('completed')?.state, 'terminal', 'A5 completed ⇒ terminal');
  eq(execStateOnStatusEvent('failed')?.state, 'terminal', 'A6 failed ⇒ terminal');
  eq(execStateOnStatusEvent('archived')?.state, 'terminal', 'A7 archived ⇒ terminal');
  eq(execStateOnStatusEvent('planning'), null, 'A8 未知状态不猜（返回 null）');
  eq(execStateOnStatusEvent('   '), null, 'A9 空状态不猜');

  console.log('\n=== zx_20261202_6 S3 详情页接线 ===');
  {
    const src = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'), 'utf-8');
    ok(src.includes('execStateOnStatusEvent'), 'B1 详情页引入执行态翻牌函数');
    ok(/const es = execStateOnStatusEvent\(ns\);/.test(src), 'B2 status_changed 分支真调用（按状态词）');
    ok(/if \(es\) setExecState\(es\);/.test(src), 'B3 调用结果真写进执行态（不是只调不用）');
  }

  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
