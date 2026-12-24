/**
 * zx_20261217_1 B3 受控回归：任务详情信息架构优化（修 M-25 用户反馈）。
 *
 * 覆盖（renderer 静态断言 + 两只标本）：
 *   G1 统一「预算与运行参数」席位 `TaskBudgetSeat`：执行形态常显下拉（不再藏在折叠卡）、费用读数/费用水位并入、
 *      费用闸三态提示同席、调整面板默认收起；页面已接线 cost/archetype props
 *   G2 重复读数合并：首屏只剩一处 Token 水位徽标（`data-budget-water`），无 `%预算` 第二徽标、无独立 💰 徽标；
 *      TaskCost 折叠卡已并入并从页面/文件移除
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const ROOT = path.join(__dirname, '..');
const rel = (s: string) => path.join(ROOT, s);
const read = (s: string) => fs.readFileSync(rel(s), 'utf-8');
const codeOf = (s: string) => stripKeepingLines(read(s)).join('\n');
const countOcc = (hay: string, needle: string): number => hay.split(needle).length - 1;

const SEAT = 'apps/worker-ant-desktop/renderer/src/components/task/TaskBudgetSeat.tsx';
const PAGE = 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx';
const COST = 'apps/worker-ant-desktop/renderer/src/components/task/TaskCost.tsx';

function groupG1(): void {
  console.log('\n【G1】统一「预算与运行参数」席位（TaskBudgetSeat）');
  const seat = codeOf(SEAT);
  ok(seat.includes('预算与运行参数'), 'G1-1 席位标题为「预算与运行参数」');
  ok(seat.includes('执行形态（覆盖）') && seat.includes('task-archetype-override') && seat.includes('仅对下一次运行生效'),
    'G1-2 执行形态为席位常显下拉（不再藏在折叠卡）');
  ok(seat.includes('费用（¥ 人民币）已用') && seat.includes('费用水位') && seat.includes('未设置金额上限'),
    'G1-3 费用读数与费用水位并入同一席位（含未设上限如实提示）');
  ok(seat.includes("costGateReason === 'no_price'") && seat.includes('费用闸未生效') && seat.includes('模型管理'),
    'G1-4 费用闸 no_price 提示同席（含指向模型管理）');
  ok(seat.includes('费用预算（¥ 人民币/任务') && seat.includes('留空 = 不设金额闸') && seat.includes('¥${props.ctxForm.max_cost_usd_per_task}'),
    'G1-5 费用预算编辑标签与草稿预览留在同席');
  ok(seat.includes('useState(false)') && seat.includes('{open && ('), 'G1-6 调整面板仍默认收起（常显读数 + 常显形态选择）');

  const page = codeOf(PAGE);
  ok(page.includes('costUsed={costUsed}') && page.includes('costUsageRatio={costUsageRatio}') && page.includes('costGateReason={costGateReason}'),
    'G1-7 页面把费用读数接线进 TaskBudgetSeat');
  ok(page.includes('archetypeOverride={archetypeOverride}') && page.includes('onArchetypeOverride={handleArchetypeOverride}') && page.includes('archetypeOptions={ARCHETYPE_OVERRIDE_OPTIONS}'),
    'G1-8 页面把执行形态覆盖接线进 TaskBudgetSeat（沿用既有 handleArchetypeOverride 写口）');
}

function groupG2(): void {
  console.log('\n【G2】重复读数合并 + TaskCost 折叠卡并入');
  const page = codeOf(PAGE);
  ok(countOcc(page, 'data-budget-water') === 1, 'G2-1 首屏 Token 水位徽标恰一处', String(countOcc(page, 'data-budget-water')));
  ok(!page.includes('%预算'), 'G2-2 不再有第二个「%预算」Token 徽标（合并为一处主读数）');
  ok(!page.includes('💰'), 'G2-3 不再有独立 💰 费用徽标（已并入预算席位）');
  // zx_20261221_1 S1：详情面拆块后新增「每步成本明细」占位块 `TaskCostSection`（新载体，不是旧 TaskCost 折叠卡）；
  //   判据仍钉「旧 TaskCost 组件不得挂载/引用」——按符号（JSX 标签/import 路径）判，不按子串误伤新块。
  ok(!/<TaskCost\b/.test(page) && !/from\s+['"][^'"]*\/TaskCost['"]/.test(page), 'G2-4 页面不再挂载/引用 TaskCost');
  ok(!fs.existsSync(rel(COST)), 'G2-5 TaskCost.tsx 已并入删除（单一真源，无死代码）');
  // 反证：页面仍挂载统一席位
  ok(page.includes('<TaskBudgetSeat'), 'G2-6 反证：统一预算席位仍在页面挂载');
}

function main(): void {
  checkBuildPins(ok);
  groupG1();
  groupG2();
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
