/**
 * rr_zx_20261222_1_w4 —— 修复轮 W4「复杂度升级阈值参照任务自身估算」（M-01）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { reassessComplexityDuringExecution, STANDARD_TOKEN_ESCALATION_THRESHOLD } from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function main(): void {
  console.log('\n########## zx_20261222_1 W4 · 复杂度阈值参照估算 ##########');
  // A_20261221_1 规划任务真标本：估算 1,879,440，1,361,435 时不报
  const below = reassessComplexityDuringExecution({
    originalLevel: 'standard', currentSteps: 25, cumulativeTokens: 1_361_435, envErrors: 0, estimatedTokens: 1_879_440,
  });
  ok(below === null, 'W4-1 估算 1.88M 的任务在 1.36M 不报超预期');
  const above = reassessComplexityDuringExecution({
    originalLevel: 'standard', currentSteps: 25, cumulativeTokens: 1_879_441, envErrors: 0, estimatedTokens: 1_879_440,
  });
  ok(above !== null && above.newLevel === 'complex', 'W4-2 超过估算阈值才升级');
  ok(!!above && above.reason.includes('1879K'), 'W4-3 文案阈值取实际阈值', above?.reason);
  // 旧行为：不传估算仍 1M
  const legacy = reassessComplexityDuringExecution({
    originalLevel: 'standard', currentSteps: 25, cumulativeTokens: STANDARD_TOKEN_ESCALATION_THRESHOLD + 1, envErrors: 0,
  });
  ok(legacy !== null && legacy.reason.includes('1000K'), 'W4-4 不传估算时仍按 1M（旧行为钉住）');
  const under1m = reassessComplexityDuringExecution({
    originalLevel: 'standard', currentSteps: 25, cumulativeTokens: 500_000, envErrors: 0, estimatedTokens: 200_000,
  });
  ok(under1m === null, 'W4-5 估算 <1M 时仍用 1M 标准阈值');
  const simple = reassessComplexityDuringExecution({
    originalLevel: 'simple', currentSteps: 6, cumulativeTokens: 10_000, envErrors: 0, estimatedTokens: 9_000_000,
  });
  ok(simple !== null && simple.newLevel === 'standard', 'W4-6 simple 分支不受估算影响');
  const complex = reassessComplexityDuringExecution({
    originalLevel: 'complex', currentSteps: 999, cumulativeTokens: 99_000_000, envErrors: 9, estimatedTokens: 1,
  });
  ok(complex === null, 'W4-7 complex 不升级');

  const src = fs.readFileSync(path.join(__dirname, '..', 'apps/worker-ant-desktop/src/main/core/exec-step.ts'), 'utf-8');
  ok(src.includes('estimatedTokens: d.estTokens,'), 'W4-8 exec-step 调用点传 estimatedTokens: d.estTokens');
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261222_1_w4: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}
main();
