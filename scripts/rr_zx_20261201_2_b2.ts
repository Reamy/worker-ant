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

// 40 步规划子档：ceil(40×0.8)=32，硬线上限 36，故 hard=32；软线仍是有界 12。
eq(resolveExplorationQuota(40, 'plan_profile').hard, 32, 'plan_profile 40 步 hard=32');
// 60 步规划子档：ceil(60×0.8)=48，被上限 36 截断。
eq(resolveExplorationQuota(60, 'plan_profile').hard, 36, 'plan_profile 60 步 hard=36');
// code 的既有硬线不因规划子档被抬高。
eq(resolveExplorationQuota(60, 'code').hard, 30, 'code 60 步 hard=30 不变');

const ROOT = path.join(__dirname, '..');
const fin = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts'), 'utf8');
ok(fin.includes('探索配额撞顶') && fin.includes("resolveExplorationQuota(bctx.max_steps, 'plan_profile')"), '收口撞顶 WARN 接线 plan_profile');
const budget = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/step-budget.ts'), 'utf8');
ok(budget.includes("'$.max_steps'"), '步数预算模块落 max_steps 供收口判撞顶');

console.log(`\n[rr_zx_20261201_2_b2] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
