/**
 * zx_20261202_5 S4 受控回归 —— 「详情刷新与可见性」。
 *
 * 覆盖（对应方案 §4 S4 的 B1/B2/B3；B4 单层守卫已补，见 S4_回填）：
 *   R 事件分流：file/deliverable 事件只调轻量 `refreshDeliverablesLight`，不再整页 `loadProject`；
 *     整页刷新只在 awaiting_input/终态/验收豁免等结构性事件。
 *   S 滚动保持：`loadProject` 有 preserveScroll + app-scroll 容器；刷新保留已加载页数（不缩回一页）。
 *   T 后台作业时间：`TaskBackgroundJobs` 走 `formatTimeOrRaw`（不裸渲染 UTC）。
 *   I 任务 ID：TasksPage/TaskDetail 都有 8 位短 ID + 复制完整 UUID。
 *
 * 纪律：直引/静态扫生产源码；断言文案不含失败字形；不新增 build 钉字面量；`checkBuildPins(ok)` 不传 distDir。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const rootDir = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (p: string): string => fs.readFileSync(path.join(rootDir, p), 'utf-8');
const detail = (): string => read(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
const between = (src: string, start: string, end: string): string => {
  const i = src.indexOf(start);
  if (i < 0) return '';
  const j = src.indexOf(end, i + start.length);
  return j < 0 ? src.slice(i) : src.slice(i, j);
};

function groupEventRouting(): void {
  const src = detail();
  const fileBranch = between(src, "if (event.type === 'file.created'", '// S4：产出物登记');
  ok(fileBranch.includes('refreshDeliverablesLight()'), 'R1 file 事件走轻量产出物刷新');
  ok(!fileBranch.includes('loadProject('), 'R2 file 事件不再整页 loadProject（反证）');
  const delivBranch = between(src, "if (event.type === 'deliverable.registered'", '// S4：任务终态');
  ok(delivBranch.includes('refreshDeliverablesLight()'), 'R3 deliverable 事件走轻量刷新');
  ok(!delivBranch.includes('loadProject('), 'R4 deliverable 事件不整页重拉（反证）');
  ok(!/其他事件：防抖300ms[\s\S]{0,120}?loadProject\(\)/.test(src), 'R5 已移除“其他事件一律整页刷新”的兜底');
  ok(src.includes("event.type === 'task.completed' || event.type === 'task.failed' || event.type === 'task.acceptance_waived'"), 'R6 终态/验收豁免才整页刷新');
  const statusBranch = between(src, "if (event.type === 'task.status_changed' && event.taskId === activeTaskId)", '// D3 (2026-09-02)');
  ok(statusBranch.includes('return;'), 'R7 status_changed 不再落到底部兜底（有 return）');
  ok(statusBranch.includes("ns === 'completed' || ns === 'failed' || ns === 'archived'"), 'R8 仅终态状态变化触发整页刷新');
}

function groupScroll(): void {
  const src = detail();
  ok(src.includes('opts.preserveScroll'), 'S1 loadProject 支持 preserveScroll');
  ok(src.includes("document.getElementById('app-scroll')"), 'S2 用 app-scroll 容器保存/恢复滚动');
  ok(src.includes('const convLimit = Math.max(LIST_PAGE_SIZE, convs.length)'), 'S3 刷新保留已加载对话页数');
  ok(src.includes('const delivLimit = Math.max(LIST_PAGE_SIZE, delivs.length)'), 'S4 刷新保留已加载产出物页数');
  const layout = read(`${A}/renderer/src/components/AppLayout.tsx`);
  // 类名现为模板串（按路由追加 wa-flat-lines）：钉 id + 基础类同时在场。
  ok(layout.includes('id="app-scroll"') && layout.includes('flex-1 overflow-auto p-6 lg:p-8'), 'S5 全局滚动容器有唯一 id');
  ok(src.includes("loadProject({ preserveScroll: false })"), 'S6 切任务/首进不恢复旧滚动');
}

function groupSingleGuard(): void {
  const app = read(`${A}/renderer/src/App.tsx`);
  ok(app.includes('<Route element={<ProtectedRoute />}>') && app.includes('<Outlet />'),
    'B4 单层守卫 + Outlet（路由切换不再逐页重挂）');
  ok(!/<ProtectedRoute>/.test(app) && !/<\/ProtectedRoute>/.test(app),
    'B4 反证：不再逐路由包裹 <ProtectedRoute>…</ProtectedRoute>');
}

function groupTime(): void {
  const bg = read(`${A}/renderer/src/components/task/TaskBackgroundJobs.tsx`);
  ok(bg.includes('formatTimeOrRaw(j.started_at)'), 'T1 后台作业开始时间走本地时区格式化');
  ok(!bg.includes('开始 {j.started_at}'), 'T2 反证：不再裸渲染 UTC 串');
}

function groupTaskId(): void {
  const tasks = read(`${A}/renderer/src/pages/TasksPage.tsx`);
  ok(tasks.includes('async function copyTaskId('), 'I1 任务列表有复制完整 ID 的入口');
  ok(/copyTaskId\(t\.id\)/.test(tasks) && /t\.id\.slice\(0, 8\)/.test(tasks), 'I2 列表行显示 8 位短 ID 并可复制');
  const src = detail();
  ok(src.includes('async function copyTaskId('), 'I3 详情页有复制完整 ID 的入口');
  ok(/copyTaskId\(task\.id\)/.test(src) && /task\.id\.slice\(0, 8\)/.test(src), 'I4 详情页显示 8 位短 ID 并可复制');
  ok(/title=\{`任务 ID：\$\{t\.id\}（点击复制完整 ID）`\}/.test(tasks), 'I5 列表悬浮显示完整 ID');
}

function main(): void {
  console.log('\n=== zx_20261202_5 S4 事件分流 ===');
  groupEventRouting();
  console.log('\n=== zx_20261202_5 S4 滚动保持 ===');
  groupScroll();
  console.log('\n=== zx_20261202_5 S4 单层守卫 ===');
  groupSingleGuard();
  console.log('\n=== zx_20261202_5 S4 后台作业时间 ===');
  groupTime();
  console.log('\n=== zx_20261202_5 S4 任务 ID ===');
  groupTaskId();
  console.log('\n=== build pins ===');
  checkBuildPins((cond, label, detailText) => ok(cond, label, detailText));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
