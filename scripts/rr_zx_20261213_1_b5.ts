/**
 * zx_20261213_1 B5 受控回归：F22 探索硬上限的 GUI 读写口（设置 → 引擎与调度 → 命令执行）。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const read = (p: string) => fs.readFileSync(p, 'utf8');

function main(): void {
  checkBuildPins(ok);
  const page = read('apps/worker-ant-desktop/renderer/src/pages/SettingsPage.tsx');
  const section = read('apps/worker-ant-desktop/renderer/src/components/settings/EngineSection.tsx');
  const engine = read('apps/worker-ant-desktop/src/main/core/exec-step.ts');

  console.log('\n【A】设置页读写 `engine.exploration_hard_cap`');
  ok(page.includes("'engine.exploration_hard_cap'"), 'A1 键名在写口/读口');
  ok(page.includes("all['engine.exploration_hard_cap']"), 'A2 加载时回填');
  ok(page.includes('commitExplorationHardCap') && section.includes('commitExplorationHardCap'), 'A3 输入经提交函数');
  ok(page.includes('explorationHardCap') && page.includes('setExplorationHardCap'), 'A4 页面传参');

  console.log('\n【B】引擎与调度区有输入框');
  ok(section.includes('探索硬上限') && section.includes('type="number"'), 'B1 输入框与文案在册');
  ok(section.includes('0 = 派生'), 'B2 缺省语义写清');

  console.log('\n【C】引擎消费同一键');
  ok(engine.includes("engine.exploration_hard_cap") && engine.includes('exploreHardCap'), 'C1 执行体读同键并传给派生口');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
