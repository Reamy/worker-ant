/**
 * zx_20261218_4 B4 受控回归 —— M-20 standard→complex 累计 Token 阈值不再在 step 5 误报。
 *
 * 实证：`exec-step.ts:1158` 每 5 步评估一次；S2 step5=226,383 / S3 step5=258,952（每步 27–65K），
 *   旧 200K 阈值对常规标准任务必然触发。B4 阈值改为导出常量 `STANDARD_TOKEN_ESCALATION_THRESHOLD=1_000_000`。
 */
import { checkBuildPins } from './lib/rr-pins.js';
import {
  STANDARD_TOKEN_ESCALATION_THRESHOLD,
  reassessComplexityDuringExecution,
} from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);
}

function main(): void {
  console.log('== zx_20261218_4 B4: complexity 升级阈值 ==');
  checkBuildPins(ok);

  ok(STANDARD_TOKEN_ESCALATION_THRESHOLD >= 1_000_000, 'A1 standard 阈值 ≥1M（不再 200K）', String(STANDARD_TOKEN_ESCALATION_THRESHOLD));

  // 真实事故标本（step 5 累计）不再升级
  eq(reassessComplexityDuringExecution({ originalLevel: 'standard', currentSteps: 5, cumulativeTokens: 226_383, envErrors: 0 }), null,
    'A2 S2 实测 step5=226,383 ⇒ 不升级');
  eq(reassessComplexityDuringExecution({ originalLevel: 'standard', currentSteps: 5, cumulativeTokens: 258_952, envErrors: 0 }), null,
    'A3 S3 实测 step5=258,952 ⇒ 不升级');

  // 阈值两侧标本
  eq(reassessComplexityDuringExecution({ originalLevel: 'standard', currentSteps: 15, cumulativeTokens: STANDARD_TOKEN_ESCALATION_THRESHOLD, envErrors: 0 }), null,
    'A4 恰等于阈值（>）⇒ 不升级');
  const over = reassessComplexityDuringExecution({ originalLevel: 'standard', currentSteps: 15, cumulativeTokens: STANDARD_TOKEN_ESCALATION_THRESHOLD + 1, envErrors: 0 });
  ok(over?.newLevel === 'complex' && over?.suggestedMaxSteps === 25 && over.reason.includes(`${Math.floor(STANDARD_TOKEN_ESCALATION_THRESHOLD / 1000)}K`)
    && over.reason.includes(String(STANDARD_TOKEN_ESCALATION_THRESHOLD + 1)),
    'A5 超过阈值 ⇒ 升级 complex（reason 含实际值与派生阈值）', JSON.stringify(over));

  // 既有分支保留
  const env = reassessComplexityDuringExecution({ originalLevel: 'standard', currentSteps: 5, cumulativeTokens: 100, envErrors: 2 });
  ok(env?.newLevel === 'complex' && env.reason.includes('环境错误'), 'A6 环境错误 ≥2 仍升级 complex');
  const simpleSteps = reassessComplexityDuringExecution({ originalLevel: 'simple', currentSteps: 6, cumulativeTokens: 10_000, envErrors: 0 });
  ok(simpleSteps?.newLevel === 'standard' && simpleSteps.reason.includes('步数超简单'), 'A7 simple 步数 >5 仍升 standard');
  const simpleTok = reassessComplexityDuringExecution({ originalLevel: 'simple', currentSteps: 5, cumulativeTokens: 100_001, envErrors: 0 });
  ok(simpleTok?.newLevel === 'standard' && simpleTok.reason.includes('100K'), 'A8 simple 100K 分支原样保留');
  eq(reassessComplexityDuringExecution({ originalLevel: 'complex', currentSteps: 999, cumulativeTokens: 99_000_000, envErrors: 9 }), null,
    'A9 complex 不再升级');

  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../apps/worker-ant-desktop/src/main/core/task-archetype.ts'), 'utf-8') as string;
  ok(!src.includes('cumulativeTokens > 200_000') && src.includes('STANDARD_TOKEN_ESCALATION_THRESHOLD'), 'A10 旧 200K 字面量已收成一处常量');

  console.log(`\n[rr_zx_20261218_4_b4] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
