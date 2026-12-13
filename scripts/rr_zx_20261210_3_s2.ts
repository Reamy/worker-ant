/**
 * rr_zx_20261210_3_s2 —— S5 预算硬闸「真实用量」口径订正的受控回归。
 *
 * 病灶：`engine.token_gate_on_real_usage=false` 时，迁移宽限的旧口径只有几个百分点
 *   （真库 `71615725`：真实 ¥20.02/¥20（100%）而旧口径 3%）；S5 硬闸却拿旧口径
 *   `Math.max(ratio, costRatio)` 判 ⇒ 真值早已越过倍数阈值的任务（如 `zx_20261210_1`
 *   登记的 9.45M/4M=236%）也不会被停。71615725 的 token 暴涨主因是暂停后自启（S1 修）。
 *
 * 治法：硬闸输入改 `Math.max(realRatio, realCostRatio)`，文案的来源与用量同取真值；
 *   band/工具禁用的迁移宽限不动（那是另一件事，且已有既有判据钉住）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { resolveBudgetHardPauseRatio, shouldHardPauseBudget } from '../apps/worker-ant-desktop/src/main/core/budget-gate.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const rd = (p: string): string => fs.readFileSync(path.join(__dirname, '..', p), 'utf-8');

function main(): void {
  checkBuildPins(ok);

  console.log('\n【A】纯判据（不随本轮改动回归）');
  ok(shouldHardPauseBudget(2.36, '').pause === true && shouldHardPauseBudget(2.36, '').threshold === 2, '缺省 2.0：236% 触发');
  ok(shouldHardPauseBudget(1.9, '').pause === false, '190% 不触发');
  ok(shouldHardPauseBudget(9, '0').pause === false, '0 = 关闭');
  eq(resolveBudgetHardPauseRatio('abc'), 2, '非法 ⇒ 缺省 2');
  eq(resolveBudgetHardPauseRatio('0'), 0, '0 合法');

  console.log('\n【B】236% 标本：旧口径放过 / 真实用量必须触发');
  // zx_20261210_1 登记的标本：真实 9.45M / 预算 4M（236%）仍在跑；迁移宽限旧口径只有几个百分点。
  // 71615725 本身在 100%（¥20.02/¥20）时未到 2 倍阈值——它的 token 暴涨主因是暂停后自启（S1 修），
  // 这里钉的是「真值 236% 时闸不能按 3% 判」这一口径错位。
  const legacyOver = Math.max(0.03, 0.03);
  const realOver = Math.max(2.36, 1.0);
  ok(shouldHardPauseBudget(legacyOver, '').pause === false, '旧口径 3% 不触发（缺陷现场）');
  ok(shouldHardPauseBudget(realOver, '').pause === true, '真实用量取严 250% 触发（订正后行为）');

  console.log('\n【C】接线：硬闸输入与文案同取真值（剥注释后扫描）');
  const exec = stripKeepingLines(rd('apps/worker-ant-desktop/src/main/core/exec-step.ts')).join('\n');
  ok(exec.includes('Math.max(realRatio, realCostRatio)'), '硬闸输入为真实 token/费用比例取严');
  ok(!exec.includes('const overRatio = Math.max(ratio, costRatio)'), '硬闸不再用迁移宽限的 legacy 口径');
  ok(exec.includes('真实 token ${realUsed}/${d.maxTokens}') && exec.includes('真实费用 ¥${realCost.toFixed(2)}/${d.maxCost}'),
    '硬闸文案报真实 token / 真实费用');
  ok(exec.includes("realCostRatio > realRatio ? '费用' : realRatio > realCostRatio ? 'Token'"),
    '文案来源（Token/费用）按真值比例判定');
  ok(exec.includes('shouldHardPauseBudget(overRatio') && exec.includes('reason: PAUSE_REASON_POLICY_PAUSED'),
    '超限仍落 policy_paused（既有行为不变）');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}
main();
