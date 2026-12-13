/** zx_20261210_2 S2：拆解题面的方案轮次号派生（I6）。 */
import { checkBuildPins } from './lib/rr-pins.js';
import { buildDecomposePrompt, deriveRoundTag } from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';

let pass=0, fail=0;
const ok=(c:boolean,l:string,d?:string)=>{ if(c){pass++;console.log(`  ok ${l}${d?` — ${d}`:''}`)}else{fail++;console.error(`  FAIL ${l}${d?` — ${d}`:''}`)} };
const eq=(a:unknown,b:unknown,l:string)=>ok(JSON.stringify(a)===JSON.stringify(b),l,`${JSON.stringify(a)} vs ${JSON.stringify(b)}`);

function main(): void {
  checkBuildPins(ok);
  console.log('\n【A】deriveRoundTag');
  eq(deriveRoundTag('方案文档：plans/improve/zx_20261209_1.md（§5 S_final）'), 'zx_20261209_1', '文档路径优先');
  eq(deriveRoundTag('命名规则 zx_4位年2位月2位日；参考 zx_20261210_1'), 'zx_20261210_1', '无文档路径时取首个 zx_ 号');
  eq(deriveRoundTag('普通任务，无方案编号'), null, '无号 ⇒ null（不回落当天）');
  eq(deriveRoundTag('plans/project/zx_20261207_5.md'), 'zx_20261207_5', 'project 目录同样认');

  console.log('\n【B】题面注入');
  const planDesc = 'S_final 实施。方案文档：plans/improve/zx_20261209_1.md（§5 S_final），按 zx_ 命名规则';
  const planTag = deriveRoundTag(planDesc);
  const withPlan = buildDecomposePrompt(planDesc);
  ok(withPlan.includes('方案编号基准') && !!planTag && withPlan.includes(planTag), '有方案号 ⇒ 注入方案编号基准');
  ok(!withPlan.includes('**日期基准**'), '有方案号 ⇒ 不再注入当天日期（I6 根因）');
  const noPlan = buildDecomposePrompt('请按命名规则 zx_4位年2位月2位日_当日序号命名输出文件');
  ok(noPlan.includes('**日期基准**') && noPlan.includes('今天是'), '无方案号但点名命名规则 ⇒ 仍给日期基准');
  const noRule = buildDecomposePrompt('做一个普通任务');
  ok(!noRule.includes('**日期基准**') && !noRule.includes('方案编号基准'), '都不命中 ⇒ 两段都不加（逐字节旧行为）');
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if(fail>0) process.exit(1);
}
main();
