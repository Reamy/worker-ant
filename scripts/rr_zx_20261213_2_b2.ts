/**
 * zx_20261213_2 B2 受控回归：预算硬闸建议值 + 一步恢复横幅（F34）。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';
import { suggestBudgetRaise } from '../apps/worker-ant-desktop/src/main/core/effective-budget.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const read = (p: string) => fs.readFileSync(p, 'utf8');

function main(): void {
  checkBuildPins(ok);

  console.log('\n【A】建议新上限：max(2×上限, 1.2×已用) 取整 1M，有界');
  ok(suggestBudgetRaise(12_030_000, 6_000_000) === 15_000_000, 'A1 12.03M/6M ⇒ 15M', String(suggestBudgetRaise(12_030_000, 6_000_000)));
  ok(suggestBudgetRaise(0, 6_000_000) === 12_000_000, 'A2 未用/6M ⇒ 12M（2×）', String(suggestBudgetRaise(0, 6_000_000)));
  ok(suggestBudgetRaise(50_000_000, 30_000_000) === 60_000_000, 'A3 50M/30M ⇒ 60M', String(suggestBudgetRaise(50_000_000, 30_000_000)));
  ok(suggestBudgetRaise(500_000_000, 6_000_000) === 200_000_000, 'A4 封顶 200M', String(suggestBudgetRaise(500_000_000, 6_000_000)));

  console.log('\n【B】引擎写 budget_pause，界面一步恢复');
  const step = read('apps/worker-ant-desktop/src/main/core/exec-step.ts');
  ok(step.includes('c.budget_pause =') && step.includes('suggestBudgetRaise(realUsed, d.maxTokens)'), 'B1 暂停时写 used/max/suggested');
  const banner = read('apps/worker-ant-desktop/renderer/src/components/task/TaskBudgetPauseBanner.tsx');
  ok(banner.includes('tasks.context(props.task.id, { max_tokens_per_task: suggested })') && banner.includes('tasks.resume(props.task.id)'),
    'B2 按钮走既有 context+resume 产品闸');
  const page = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  ok(page.includes('<TaskBudgetPauseBanner'), 'B3 首屏渲染横幅');
  // 棘轮按实测抬升，逐次留痕（只抬到实测值，不多留余量）：
  //   2671→2676  zx_20261213_4 B2 当前模型实时刷新
  //   2676→2734  zx_20261213_3 S5 预算水位：S5 起点实测已 2697（上一轮抬棘轮后页面又长，未回填），S5 首屏预算水位净 +9 ⇒ 2734
  //   2734→2777  zx_20261214_2 S2 详情页动作直达 +40 / S3 +2 / S5 +1（按实测抬，不多留余量）⇒ 2777
  ok(page.split('\n').length - 1 <= 2777, 'B4 页面行数不超棘轮（zx_20261214_2 S2/S3/S5 按实测抬 2734→2777）', String(page.split('\n').length - 1));

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
