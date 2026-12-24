/**
 * zx_20261214_1 B14 受控回归 —— 已完成态只留一块（M27）。
 *
 * 用户真标本：预算**上面**是 StateCoreInfo（已完成：结论/产出物/质量/目标），**下面**是 TaskCompletionDigest
 *   （已完成：成果卡/验收/过程/成本）——两块同名。治法：completed 不再渲染 StateCoreInfo；结论/目标达成
 *   并入 TaskCompletionDigest，完成态由这一块承担。
 *
 * 钉住三件事：
 *   S-1 页面在 completed 时传 `stateKey=null`（不渲染第二块）；
 *   S-2 digest 收到 结论/目标达成 并在成果卡里显示；
 *   S-3 交付明细（TaskCompletionReport）仍不重复这三项。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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
  console.log('\n【S-1】completed 不渲染 StateCoreInfo（唯一“已完成”块）');
  const page = readCode('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  ok(page.includes("onlyKeys={statusView.flags.isCompleted ? ['what', 'where'] : undefined}") && !/<StateCoreInfo\b/.test(page), 'S-1a completed 首屏卡只留 what/where（摘要由结论段 digest 唯一承担）');
  ok(/statusView\.flags\.isCompleted && \(\s*<TaskCompletionDigest/.test(page), 'S-1b digest 仍是完成态唯一首屏块');

  console.log('\n【S-2】digest 承接 结论 / 目标达成');
  ok(/conclusion: coreInfoFacts\.conclusion \?\? null, goal: coreInfoFacts\.goal \?\? null/.test(page), 'S-2a 页面把结论/目标递给 digest');
  const digest = readCode('apps/worker-ant-desktop/renderer/src/components/task/TaskCompletionDigest.tsx');
  ok(/结论：/.test(digest) && /目标达成：/.test(digest), 'S-2b digest 成果卡显示结论与目标达成');
  const completes = (digest.match(/>已完成</g) ?? []).length;
  ok(completes === 1, 'S-2c digest 只有一枚「已完成」标题', `count=${completes}`);

  console.log('\n【S-3】交付明细不重复三项');
  const report = readCode('apps/worker-ant-desktop/renderer/src/components/task/TaskCompletionReport.tsx');
  ok(!/完成质量分/.test(report) && !/目标达成：/.test(report) && !/本任务（含子任务）/.test(report), 'S-3a 交付明细无重复格');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
