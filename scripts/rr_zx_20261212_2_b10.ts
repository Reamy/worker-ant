/**
 * zx_20261212_2 B10 受控回归：执行期可见当前模型 / “降档”措辞 / 开始实施回执 / 退出码文案
 * （F19 · F20 · F2 · F5 · F12）。
 *
 * 纪律：源码形状断言 + 生产纯函数；`checkBuildPins(ok)`；文案不含失败字形。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';
import { sanitizeModelSelection } from '../apps/worker-ant-desktop/src/main/core/model-selection.js';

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

  console.log('\n【A】F19 执行期可见「当前模型（供应商/模型）」');
  const sel = sanitizeModelSelection({
    strategySource: 'natural', strategy: 'capability-best', model: 'deepseek-v4-pro',
    endpoint: '云端', capabilityMatch: 'full', modelId: '00d55bf4', providerId: 'bytedance',
    inputPricePer1k: null, outputPricePer1k: null, currency: 'CNY', pinned: null,
  });
  ok(sel?.providerId === 'bytedance', 'A1 选型记录保留 providerId', String(sel?.providerId));
  const bar = read('apps/worker-ant-desktop/renderer/src/components/task/FirstScreenBar.tsx');
  ok(bar.includes('modelChip?: string') && bar.includes('data-first-screen-badge="model"'),
    'A2 首屏三问条支持模型 chip');
  const page = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  const toolsFold = read('apps/worker-ant-desktop/renderer/src/components/task/TaskToolsFold.tsx');
  ok(page.includes('modelText: modelChipText(modelSelection)') && toolsFold.includes('tools.modelText'), 'A3 任务详情把当前模型经同一真源传入首屏投影并在运行参数折叠摘要显示');

  console.log('\n【B】F20 不预设“降档”');
  const ms = read('apps/worker-ant-desktop/src/main/core/model-selection.ts');
  ok(ms.includes("label: '指定模型未采用'") && !ms.includes("label: '模型已降档'"),
    'B1 徽标改为中性「指定模型未采用」');

  console.log('\n【C】F2/F5 开始实施回执说清校验与时段');
  const hook = read('apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts');
  ok(hook.includes('尝试创建') && hook.includes('逐条校验'), 'C1 确认框不再承诺“必将创建”');
  ok(hook.includes('不在项目活跃时段') && hook.includes('搁置'), 'C2 确认框说明时段外会搁置');

  console.log('\n【D】F12 退出码文案');
  const sched = read('apps/worker-ant-desktop/src/main/core/task-scheduler.ts');
  ok(sched.includes('已退出但未取到退出码（leftover 探针收敛）'), 'D1 如实区分“未取到退出码”');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
