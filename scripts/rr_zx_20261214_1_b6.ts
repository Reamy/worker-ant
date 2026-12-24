/**
 * zx_20261214_1 B6 受控回归 —— 「标记完成」不再静默/二次判卷/误重跑（A1/A1b/A1c）。
 *
 * 钉住四件事：
 *   H-1 有判据 + 账上未验 + 人未确认 ⇒ 补判一次；
 *   H-2 人已确认未达（confirmUnmet）⇒ **不再二次判卷**（复用刚落的账）；
 *   H-3 账上已验过 / 无判据 ⇒ 不补判；
 *   W-1 两处入口都有即时反馈（“正在核验验收判据”），主进程落「核验中/完成/异常」会话行；
 *   W-2 已完成任务点重试先确认（A1c）。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { shouldRunAcceptanceBeforeHumanComplete } from '../apps/worker-ant-desktop/src/main/core/human-complete-gate.js';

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
  console.log('\n【H-1/H-2/H-3】补判决策');
  ok(shouldRunAcceptanceBeforeHumanComplete({ criteria: 'x', verified: false }) === true, 'H-1a 有判据+未验+未确认 ⇒ 补判');
  ok(shouldRunAcceptanceBeforeHumanComplete({ criteria: 'x', verified: false, confirmUnmet: true }) === false, 'H-2a confirmUnmet ⇒ 不二次判卷');
  ok(shouldRunAcceptanceBeforeHumanComplete({ criteria: 'x', verified: true }) === false, 'H-3a 已验过 ⇒ 不补判');
  ok(shouldRunAcceptanceBeforeHumanComplete({ criteria: '   ', verified: false }) === false, 'H-3b 无判据 ⇒ 不补判');

  console.log('\n【W-1】即时反馈与核验留痕');
  const ipc = readCode('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
  ok(/shouldRunAcceptanceBeforeHumanComplete\(\{ criteria, verified: ac\?\.verified === true, confirmUnmet \}\)/.test(ipc), 'W-1a IPC 使用同源决策');
  ok(/正在核验验收判据/.test(ipc), 'W-1b 主进程落「正在核验」会话行');
  ok(/核验完成，结论已落账/.test(ipc), 'W-1c 主进程落「核验完成」会话行');
  ok(/核验异常/.test(ipc), 'W-1d 异常也有可见留痕');
  const td = readCode('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  ok(/正在核验验收判据/.test(td), 'W-1e 详情页点击后立即可见');
  const tp = readCode('apps/worker-ant-desktop/renderer/src/pages/TasksPage.tsx');
  ok(/正在核验验收判据/.test(tp) && /'info'/.test(tp), 'W-1f 列表页 info toast 即时可见');

  console.log('\n【W-2】已完成任务重试先确认（A1c）');
  ok(/任务已完成。确定重新执行？/.test(td), 'W-2a 详情页重试有明确确认');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
