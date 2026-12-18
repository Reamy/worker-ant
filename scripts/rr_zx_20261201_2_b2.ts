/**
 * zx_20261201_2 B2 受控回归——规划子档探索配额有界补偿，不抬高 code 的既有限额。
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveExplorationQuota } from '../apps/worker-ant-desktop/src/main/core/step-budget.js';

let pass = 0;
let fail = 0;
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  if (a === e) { pass++; console.log(`  PASS ${label} — ${a}`); }
  else { fail++; console.error(`  FAIL ${label} — ${a} vs ${e}`); }
}
function ok(cond: boolean, label: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}`); }
  else { fail++; console.error(`  FAIL ${label}`); }
}

// 40 步规划子档：ceil(40×0.8)=32，硬线上限 48，故 hard=32；软线仍是有界 12（S7 后不变）。
eq(resolveExplorationQuota(40, 'plan_profile').hard, 32, 'plan_profile 40 步 hard=32');
// zx_20261218_12 S7（M-03）改钉（更强）：60 步规划子档硬线 36 → 48——ceil(60×0.8)=48 不再被上限压住。
eq(resolveExplorationQuota(60, 'plan_profile').hard, 48, 'plan_profile 60 步 hard=48（S7/M-03 改钉）');
// 两侧标本：45 步按 ratio 派生 36（< cap）、41 步派生 33——仍是"按比例派生"，不是写死常量。
eq(resolveExplorationQuota(45, 'plan_profile').hard, 36, 'plan_profile 45 步按 ratio 派生 hard=36');
eq(resolveExplorationQuota(41, 'plan_profile').hard, 33, 'plan_profile 41 步按 ratio 派生 hard=33');
// 其它原型逐值不变（M-03 只抬 plan_profile 一档）。
eq(resolveExplorationQuota(60, 'code').hard, 30, 'code 60 步 hard=30 不变');
eq(resolveExplorationQuota(60, 'research').hard, 36, 'research 60 步 hard=36 不变');
eq(resolveExplorationQuota(60, 'document').hard, 20, 'document 60 步 hard=20 不变');
eq(resolveExplorationQuota(60, 'conversation').hard, 20, 'conversation 60 步 hard=20 不变');

const ROOT = path.join(__dirname, '..');
const fin = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts'), 'utf8');
ok(fin.includes('探索配额撞顶') && fin.includes("resolveExplorationQuota(bctx.max_steps, 'plan_profile')"), '收口撞顶 WARN 接线 plan_profile');
const budget = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/step-budget.ts'), 'utf8');
ok(budget.includes("'$.max_steps'"), '步数预算模块落 max_steps 供收口判撞顶');

console.log(`\n[rr_zx_20261201_2_b2] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
