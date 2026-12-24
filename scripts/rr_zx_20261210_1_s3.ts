/**
 * zx_20261210_1 S3 受控回归：界面/交互修复（I1/I2/I8/I14）。
 *
 *   I1 能力 chips：flex-wrap + leading-none（不再 inline-block 相撞）
 *   I2 耗时口径：task:get 回传 execStartedAt（首个 executing），页面以它为起点；纯函数验“执行 7 分钟 vs 建单 57 分钟”
 *   I8 豁免弹窗：失败时关闭并显性说出剩余原因；提供“全部豁免并收口”
 *   I14 pending 任务：任务列表与族卡都给人工资格（标记完成/放弃）
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { elapsedMsBetweenDbTimes } from '../apps/worker-ant-desktop/src/main/core/task-first-screen.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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
  const models = rd('apps/worker-ant-desktop/renderer/src/pages/ModelsPage.tsx');
  const page = rd('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  const ipc = rd('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
  const tasksPage = rd('apps/worker-ant-desktop/renderer/src/pages/TasksPage.tsx');
  const children = rd('apps/worker-ant-desktop/renderer/src/components/task/TaskChildrenCard.tsx');

  console.log('\n【I1】能力 chips 不叠');
  ok(/flex flex-wrap items-center gap-1/.test(models) && /bg-line rounded leading-none/.test(models),
    'chips 容器 flex-wrap、chip leading-none');
  ok(!/inline-block text-micro px-1 py-0\.5 bg-line rounded mr-0\.5/.test(models), '旧的 inline-block 写法已退场');

  console.log('\n【I2】执行耗时口径');
  ok(/execStartedAt/.test(ipc) && /new_status'\) = 'executing'/.test(ipc), 'task:get 回传首个 executing 时刻');
  // zx_20261221_1 S1：开始时刻派生下沉到 `hooks/useTaskDetailState`（同一文件经详情面合并读取器返回），
  //   TS strict 下 `task` 可能为 null ⇒ 写法为 `task!.created_at`；判据语义（执行起点优先、回落建单时刻）不变。
  ok(/execStartedAt \?\? task!?\.created_at/.test(page), '页面以执行起点为准，无起点才回落建单时刻');
  // 真标本：15:14 建单 / 16:04 开跑 / 16:11 查看 ⇒ 执行约 7 分钟，总历时约 57 分钟。
  const created = '2026-12-09 07:14:35'; // UTC（15:14 CST）
  const exec = '2026-12-09 08:04:50';    // UTC（16:04 CST）
  const nowMs = Date.parse('2026-12-09T08:11:59Z');
  const execMs = elapsedMsBetweenDbTimes(exec, null, nowMs);
  const totalMs = elapsedMsBetweenDbTimes(created, null, nowMs);
  ok(execMs !== null && Math.abs(execMs - 7 * 60 * 1000 - 9000) < 60_000,
    '执行耗时≈7 分钟（不再是建单至今）', String(execMs));
  ok(totalMs !== null && totalMs > execMs! + 45 * 60 * 1000, '总历时仍可另算（差≈50 分钟）', `${totalMs}`);

  console.log('\n【I8】豁免弹窗');
  ok(/setWaiveTarget\(null\);[\s\S]{0,200}?豁免并收口未完成/.test(page), '失败时关闭弹窗并显性回执');
  ok(page.includes('全部豁免并收口'), '提供“全部豁免并收口”一键');

  console.log('\n【I14】pending 任务人工资格');
  ok(/t\.status==='pending'&&<button aria-label="标记完成"/.test(tasksPage), '任务列表 pending 行有「标记完成」');
  ok(children.includes("c.status === 'pending'") && /c\.status === 'pending'[\s\S]{0,260}?标记完成/.test(children),
    '族卡 pending 子任务有「标记完成」');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
