/**
 * zx_20261212_2 B7 受控回归：预算来源三级真源（F27）。
 *
 * 病根（2026-12-12 实测）：任务未设任务预算时，首屏「预算账位」显示「未设 · 沿用全局策略 20.10M」，
 *   但项目级 `budget.max_tokens_per_task=6M` —— 执行镜像 `budget_max_tokens` 也是 6M；账位漏读了项目级。
 * 修法：`effectiveBudgetOf` 认 task > project > policy 三级；账位/Hint 传任务级与项目级两个字段。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';
import { effectiveBudgetOf } from '../apps/worker-ant-desktop/src/main/core/effective-budget.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const base = { taskTokensUsed: 0, taskCostUsed: 0, projectMaxCost: 0, gateMode: 'real' };

function groupHierarchy(): void {
  console.log('\n【A】三级来源：任务 > 项目 > 全局策略');
  const taskWins = effectiveBudgetOf({ ...base, taskMaxTokens: 5_000_000, projectMaxTokens: 6_000_000, policyTokens: 20_100_000 });
  ok(taskWins.effectiveTokenLimit === 5_000_000 && taskWins.tokenSource === 'task', 'A1 任务级优先', JSON.stringify(taskWins));

  const projectFallback = effectiveBudgetOf({ ...base, taskMaxTokens: 0, projectMaxTokens: 6_000_000, policyTokens: 20_100_000 });
  ok(projectFallback.effectiveTokenLimit === 6_000_000 && projectFallback.tokenSource === 'project',
    'A2 任务未设时沿用项目级（不是直接全局策略）', JSON.stringify(projectFallback));

  const policyOnly = effectiveBudgetOf({ ...base, taskMaxTokens: 0, projectMaxTokens: 0, policyTokens: 20_100_000 });
  ok(policyOnly.effectiveTokenLimit === 20_100_000 && policyOnly.tokenSource === 'policy',
    'A3 任务/项目都未设才用全局策略', JSON.stringify(policyOnly));

  const none = effectiveBudgetOf({ ...base, taskMaxTokens: 0, projectMaxTokens: 0, policyTokens: 0 });
  ok(none.tokenSource === 'none' && none.effectiveTokenLimit === 0, 'A4 三级都未设 = none');
}

function groupPolicyPreempt(): void {
  console.log('\n【B】全局策略更小时先停，并点名被压的是哪一级');
  const taskPreempt = effectiveBudgetOf({ ...base, taskMaxTokens: 30_000_000, projectMaxTokens: 6_000_000, policyTokens: 20_100_000 });
  ok(taskPreempt.effectiveTokenLimit === 20_100_000 && taskPreempt.tokenSource === 'policy' && taskPreempt.policyPreemptsTask,
    'B1 任务 30M / 策略 20.1M ⇒ 策略先停');
  ok(String(taskPreempt.warning).includes('任务预算'), 'B2 warning 点名任务预算', String(taskPreempt.warning));

  const projectPreempt = effectiveBudgetOf({ ...base, taskMaxTokens: 0, projectMaxTokens: 6_000_000, policyTokens: 3_000_000 });
  ok(projectPreempt.effectiveTokenLimit === 3_000_000 && projectPreempt.tokenSource === 'policy', 'B3 项目 6M / 策略 3M ⇒ 策略先停');
  ok(String(projectPreempt.warning).includes('项目预算'), 'B4 warning 点名项目预算', String(projectPreempt.warning));
}

function groupCost(): void {
  console.log('\n【C】费用上限同样取任务级优先、项目级兜底');
  const a = effectiveBudgetOf({ ...base, taskMaxTokens: 0, projectMaxTokens: 0, taskMaxCost: 5, projectMaxCost: 10, policyTokens: 0 });
  ok(a.costLimit === 5, 'C1 任务级费用优先', String(a.costLimit));
  const b = effectiveBudgetOf({ ...base, taskMaxTokens: 0, projectMaxTokens: 0, taskMaxCost: 0, projectMaxCost: 10, policyTokens: 0 });
  ok(b.costLimit === 10, 'C2 任务未设时用项目级费用', String(b.costLimit));
}

function groupWiring(): void {
  console.log('\n【D】接线：账位/Hint 传两级，页面把项目预算传进账位');
  const seat = fs.readFileSync('apps/worker-ant-desktop/renderer/src/components/task/TaskBudgetSeat.tsx', 'utf8');
  ok(seat.includes('projectBudget?: { max_tokens_per_task?: number; max_cost_usd_per_task?: number }'),
    'D1 账位有项目预算入参');
  ok(seat.includes('taskMaxTokens: tokens') && seat.includes('projectMaxTokens: projectTokens'), 'D2 账位同时传任务级/项目级');
  ok(seat.includes("view.tokenSource === 'project'"), 'D3 账位能显示项目来源');

  const page = fs.readFileSync('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx', 'utf8');
  // zx_20261212_2 B11：解析抽到 lib/project-budget、页面用 ref 传值（仍须接线到位）。
  ok(page.includes('projectBudgetOf(proj)') && page.includes('projectBudget={projBudgetRef.current'),
    'D4 详情页解析项目预算并传入账位');

  const hint = fs.readFileSync('apps/worker-ant-desktop/renderer/src/components/task/TaskBudgetHint.tsx', 'utf8');
  ok(hint.includes('taskMaxTokens: taskTokens') && hint.includes('projectMaxTokens: mirrorTokens'),
    'D5 Hint 也用同一把三级尺');
}

function main(): void {
  checkBuildPins(ok);
  groupHierarchy();
  groupPolicyPreempt();
  groupCost();
  groupWiring();
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
