/**
 * zx_20261211_5 S3 复跑 —— 任务详情三个深操作拍平：预算 / 里程碑 / 产出物。
 *
 * 判据（承方案 §5 S3 · 与 S1 基线账本 T7/T8/T9 同口径）：
 *   B-1 预算账位在首屏且先于结论段：`<TaskBudgetSeat` JSX 使用点在 `id="stage-conclusion"` 之前，
 *       且带 `id="stage-budget"` 锚点容器（Tab 一次点击直达）。
 *   B-2 未设预算也有读数：TaskBudgetSeat 无 `max_tokens_per_task` 时文案含「未设」，并显示全局策略数值
 *       （`formatTokens(policyTokens)`）。
 *   B-3 写口沿用、不新增 IPC / 第二份算法：读数只认 `effectiveBudgetOf`（读取+草稿预览共 ≥2 处，同一函数），
 *       写口沿用页面 `handleSaveContext`（`onSaveContext={handleSaveContext}`），后者写 `max_tokens_per_task`
 *       （即 context_json 真源），故「改任务预算 → context_json.max_tokens_per_task 更新 → effectiveBudgetOf 生效上限随之变化」。
 *   M-1 里程碑不再套折叠：`<details` 计数 ≤ 1（仅「关联方案(规划)」保留）。
 *   M-2 每行主行动 ≤ 1：「开始/完成/重开」三个状态变更按钮都在行尾「更多」展开区内；
 *       行内唯一主行动是「新建实施任务」（待实施、无落地/已建时）。
 *   A-1 产出物默认展开 + 区头主要成果数：`useState(true)` ≥ 1，`主要成果` ≥ 3（含区头「主要成果 M 条」）。
 *   N-1 三个操作区各有锚点：TaskStageNav 含 stage-budget / stage-milestones / stage-artifacts 各 ≥1；
 *       TaskDetailPage 有对应 `id="stage-*"` 容器。
 *   C-1 复杂度不增：TaskDetailPage useState ≤ 110（zx_20261222_2 S1 新增 liveWaste 一枚，棘轮 109 → 110）。
 *
 * 纪律：G-6 无轮次字面量；断言 label/detail 不含失败字形（run-rr-all 以「✗」计失败记号）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const root = path.join(__dirname, '..');
const PG = 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx';
const SEAT = 'apps/worker-ant-desktop/renderer/src/components/task/TaskBudgetSeat.tsx';
const MS = 'apps/worker-ant-desktop/renderer/src/components/task/TaskMilestones.tsx';
const ART = 'apps/worker-ant-desktop/renderer/src/components/task/TaskArtifacts.tsx';
const NAV = 'apps/worker-ant-desktop/renderer/src/components/task/TaskStageNav.tsx';

const code = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

function main(): void {
  const pg = code(PG);
  const rawPg = fs.readFileSync(path.join(root, PG), 'utf-8');
  const seat = code(SEAT);
  const ms = code(MS);
  const art = code(ART);
  const nav = code(NAV);

  console.log('\n【B-1】预算账位在首屏且先于结论段');
  const seatIdx = pg.indexOf('<TaskBudgetSeat');
  const conclusionIdx = pg.indexOf('id="stage-conclusion"');
  ok(seatIdx > 0, 'B-1a TaskBudgetSeat 已渲染（JSX 使用点）', `idx=${seatIdx}`);
  ok(seatIdx > 0 && conclusionIdx > 0 && seatIdx < conclusionIdx, 'B-1b 预算账位先于结论段', `seat=${seatIdx} conclusion=${conclusionIdx}`);
  ok(pg.includes('id="stage-budget"'), 'B-1c 预算账位带 stage-budget 锚点容器');

  console.log('\n【B-2】未设预算也有读数（「未设」+ 全局策略数值）');
  ok(seat.includes('未设'), 'B-2a 无任务预算时账位文案含「未设」');
  // zx_20261212_2 B7（F27）：三级真源——任务未设先沿用**项目预算**，项目没有才用全局策略。
  ok(seat.includes('项目预算') && seat.includes('任务未设'), 'B-2b 文案说明任务未设时沿用「项目预算」');
  ok(/formatTokens\(view\.effectiveTokenLimit\)/.test(seat), 'B-2c 显示生效上限数值（formatTokens(view.effectiveTokenLimit)）');
  ok(seat.includes('effectiveBudgetOf'), 'B-2d 读数只认 effectiveBudgetOf');

  console.log('\n【B-3】写口沿用、不新增 IPC / 第二份算法');
  const effCount = (seat.match(/effectiveBudgetOf/g) || []).length;
  ok(effCount >= 2, 'B-3a 读数 + 草稿预览共用 effectiveBudgetOf（≥2 处）', `count=${effCount}`);
  ok(!/src\/main\/ipc/.test(seat) && !seat.includes("from 'electron'") && !seat.includes("ipcMain") && !seat.includes("ipcRenderer"), 'B-3b TaskBudgetSeat 不新增 IPC（不 import main/ipc / electron / ipc*）');
  ok(seat.includes('max_tokens_per_task'), 'B-3c 写口沿用 ctxForm.max_tokens_per_task（context_json 真源）');
  ok(pg.includes('onSaveContext={handleSaveContext}'), 'B-3d 保存走页面既有 handleSaveContext');
  const hsc = /async function handleSaveContext\(\)[\s\S]*?max_tokens_per_task:/.exec(pg);
  ok(Boolean(hsc), 'B-3e handleSaveContext 写 context_json.max_tokens_per_task');

  console.log('\n【M-1】里程碑不再套折叠（<details> ≤ 1）');
  const msDetails = (ms.match(/<details/g) || []).length;
  ok(msDetails <= 1, 'M-1a TaskMilestones <details> ≤ 1（仅「关联方案(规划)」）', `count=${msDetails}`);

  console.log('\n【M-2】每行主行动 ≤ 1（开始/完成/重开 收进「更多」）');
  const moreIdx = ms.indexOf('moreFor === x.milestone');
  ok(moreIdx > 0, 'M-2a 行尾「更多」展开机制存在');
  ok(ms.indexOf('>开始<') === -1 || ms.indexOf('>开始<') > moreIdx, 'M-2b 「开始」按钮在「更多」内');
  ok(ms.indexOf('>完成<') === -1 || ms.indexOf('>完成<') > moreIdx, 'M-2c 「完成」按钮在「更多」内');
  ok(ms.indexOf('>重开<') === -1 || ms.indexOf('>重开<') > moreIdx, 'M-2d 「重开」按钮在「更多」内');
  const newCount = (ms.match(/新建实施任务/g) || []).length;
  ok(newCount >= 1, 'M-2e 行内唯一主行动「新建实施任务」存在', `count=${newCount}`);

  console.log('\n【A-1】产出物默认展开 + 区头主要成果数');
  const artOpen = (art.match(/useState\(true\)/g) || []).length;
  const rawArt = fs.readFileSync(path.join(root, ART), 'utf-8');
  const artMajor = (rawArt.match(/主要成果/g) || []).length;
  ok(artOpen >= 1, 'A-1a 产出物 useState(true) 默认展开', `count=${artOpen}`);
  ok(artMajor >= 3, 'A-1b 「主要成果」≥ 3（基线 2 + 区头 1，grep -c 同口径）', `count=${artMajor}`);
  ok(/主要成果\s*\{primaryCount\}\s*条/.test(rawArt), 'A-1c 区头写成「主要成果 {primaryCount} 条」');

  console.log('\n【N-1】三个操作区各有锚点');
  const navB = (nav.match(/stage-budget/g) || []).length;
  const navM = (nav.match(/stage-milestones/g) || []).length;
  const navA = (nav.match(/stage-artifacts/g) || []).length;
  ok(navB >= 1 && navM >= 1 && navA >= 1, 'N-1a TaskStageNav 三锚点各 ≥1', `budget=${navB} ms=${navM} artifacts=${navA}`);
  ok(pg.includes('id="stage-budget"'), 'N-1b TaskDetailPage 有 stage-budget 容器');
  ok(pg.includes('id="stage-milestones"'), 'N-1c TaskDetailPage 有 stage-milestones 容器');
  ok(pg.includes('id="stage-artifacts"'), 'N-1d TaskDetailPage 有 stage-artifacts 容器');

  // zx_20261222_2 S1 改钉（棘轮 +1，仍是硬上限）：任务详情面新增「进行中浪费」状态 `liveWaste`
  //   （拒绝快照随既有 task.execution_signal=denial_waste 带出，方案 §S1 设计 3 的落点）⇒ 基线 109 → 110。
  console.log('\n【C-1】复杂度不增（TaskDetailPage useState ≤ 110）');
  const usCount = rawPg.split('\n').filter((l) => l.includes('useState')).length;
  ok(usCount <= 110, 'C-1a useState 行数 ≤ 110', `count=${usCount}`);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();