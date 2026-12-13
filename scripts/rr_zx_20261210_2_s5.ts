/** zx_20261210_2 S5：预算硬闸（纯判据 + 接线 + 设置 UI）。 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { resolveBudgetHardPauseRatio, shouldHardPauseBudget } from '../apps/worker-ant-desktop/src/main/core/budget-gate.js';

let pass=0, fail=0;
const ok=(c:boolean,l:string,d?:string)=>{ if(c){pass++;console.log(`  ok ${l}${d?` — ${d}`:''}`)}else{fail++;console.error(`  FAIL ${l}${d?` — ${d}`:''}`)} };
const rd=(p:string)=>fs.readFileSync(path.join(__dirname,'..',p),'utf-8');

function main(): void {
  checkBuildPins(ok);
  console.log('\n【A】纯判据');
  ok(shouldHardPauseBudget(2.36, '').pause === true && shouldHardPauseBudget(2.36, '').threshold === 2, '缺省 2.0：236% 触发');
  ok(shouldHardPauseBudget(1.9, '').pause === false, '190% 不触发');
  ok(shouldHardPauseBudget(9, '0').pause === false, '0 = 关闭');
  eq(resolveBudgetHardPauseRatio('abc'), 2, '非法 ⇒ 缺省 2');
  eq(resolveBudgetHardPauseRatio('2.5'), 2.5, '支持小数');
  eq(resolveBudgetHardPauseRatio('0'), 0, '0 合法');

  console.log('\n【B】接线/UI');
  const exec = rd('apps/worker-ant-desktop/src/main/core/exec-step.ts');
  ok(exec.includes('shouldHardPauseBudget') && exec.includes("reason: PAUSE_REASON_POLICY_PAUSED") && exec.includes('budget_hard_pause'), 'exec-step：超限落 policy_paused 并 abort');
  ok(exec.includes('BUDGET_HARD_PAUSE_RATIO_KEY'), '引擎读同一个设置键');
  // zx_20261210_3 S2 订正（改旧断言＝改钉更强的新真源）：硬闸输入必须是**真实用量**，
  //   不得回退到迁移宽限的 legacy 口径（真库事故 71615725：真实 100% / 旧口径 3% ⇒ 整闸失效）。
  const execCode = stripKeepingLines(exec).join('\n');
  ok(execCode.includes('Math.max(realRatio, realCostRatio)'), '硬闸按真实用量（realRatio/realCostRatio）取严');
  ok(!execCode.includes('const overRatio = Math.max(ratio, costRatio)'), '硬闸不再使用迁移宽限口径（ratio/costRatio）');
  const sp = rd('apps/worker-ant-desktop/renderer/src/pages/SettingsPage.tsx');
  ok(sp.includes('BUDGET_HARD_PAUSE_RATIO_KEY') && sp.includes('commitBudgetHardRatio'), '设置页读写接线');
  const ss = rd('apps/worker-ant-desktop/renderer/src/components/settings/ServiceSection.tsx');
  ok(ss.includes('budgetHardRatio') && ss.includes('预算硬闸'), '服务设置分区有输入行');
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if(fail>0) process.exit(1);
}
function eq(a:unknown,b:unknown,l:string){ ok(JSON.stringify(a)===JSON.stringify(b),l,`${JSON.stringify(a)} vs ${JSON.stringify(b)}`); }
main();
