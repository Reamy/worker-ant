/**
 * zx_20261210_1 S5 受控回归：理论细项“实现或显式降级”的登记。
 *
 * 钉两件事：
 *   A 方案里有“典型理论细项处置”表，三项（图式/步级按需/成功率权重）各有处置与理由；
 *   B 代码**不冒充**已实现：step-model-router 无 successRate；exec-context 无图式逻辑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const rd = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');

function main(): void {
  checkBuildPins(ok);
  const plan = rd('plans/improve/zx_20261210_1.md');
  const router = rd('apps/worker-ant-desktop/src/main/core/step-model-router.ts');
  const ctx = rd('apps/worker-ant-desktop/src/main/core/exec-context.ts');

  console.log('\n【A】方案登记');
  ok(plan.includes('典型理论细项处置') && plan.includes('S5，显式登记不假装落地'), '有理论细项处置表');
  ok(/图式优先注入[\s\S]{0,140}?承接/.test(plan), '图式项：承接（不重复实现）+理由');
  ok(/步级按需注入[\s\S]{0,140}?不做/.test(plan), '步级按需：不做 +理由');
  ok(/历史成功率权重[\s\S]{0,140}?不做/.test(plan), '成功率权重：不做 +理由');

  console.log('\n【B】代码不冒充');
  ok(!/successRate|成功率/.test(router), 'step-model-router 未声称成功率权重（与降级登记一致）');
  ok(!/图式/.test(ctx), 'exec-context 未声称图式优先（既有 capacity 在 memory-select，不在 S3）');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
