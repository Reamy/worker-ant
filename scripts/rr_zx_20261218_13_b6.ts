/**
 * rr_zx_20261218_13_b6 —— 修复轮 B6（M-20）：code 探索硬线 40 → 48（ratio 0.5 开始生效的大任务区间）。
 *
 * 正例：code 87 步 => 44（旧 cap 40 压住）；96 步 => 48；130 步 => 48（封顶）；
 * 反例（边界逐值不变）：code 40 步 => 20；code 80 步 => 40；code 71 步 => 36；
 * 其他原型：plan_profile 60 => 48、research 45 => 36、configuration 130 => 30、document 71 => 20；
 * 静态：EXPLORATION_HARD_CAP.code = 48（唯一真源），configuration 仍 30。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  resolveExplorationQuota, EXPLORATION_HARD_CAP, EXPLORATION_QUOTA_RATIO,
} from '../apps/worker-ant-desktop/src/main/core/step-budget.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');

function main(): void {
  console.log('== zx_20261218_13 B6: code 探索硬线 40→48 ==');
  checkBuildPins(ok);

  console.log('\n【A】code 新区间（大任务比例生效）');
  eq(resolveExplorationQuota(87, 'code'), { soft: 12, hard: 44 }, 'A1 code 87 步 ⇒ 44（旧 cap 40 压住）');
  eq(resolveExplorationQuota(96, 'code'), { soft: 12, hard: 48 }, 'A2 code 96 步 ⇒ 48');
  eq(resolveExplorationQuota(130, 'code'), { soft: 12, hard: 48 }, 'A3 code 130 步 ⇒ 48（封顶有界）');

  console.log('\n【B】边界逐值不变（不误伤小/中步数及他型）');
  eq(resolveExplorationQuota(40, 'code'), { soft: 12, hard: 20 }, 'B1 code 40 步仍 20');
  eq(resolveExplorationQuota(80, 'code'), { soft: 12, hard: 40 }, 'B2 code 80 步仍 40');
  eq(resolveExplorationQuota(71, 'code'), { soft: 12, hard: 36 }, 'B3 code 71 步仍 36');
  eq(resolveExplorationQuota(60, 'plan_profile'), { soft: 12, hard: 48 }, 'B4 plan_profile 60 步仍 48');
  eq(resolveExplorationQuota(45, 'research'), { soft: 12, hard: 36 }, 'B5 research 45 步仍 36');
  eq(resolveExplorationQuota(130, 'configuration'), { soft: 12, hard: 30 }, 'B6 configuration 130 步仍 30');
  eq(resolveExplorationQuota(71, 'document'), { soft: 12, hard: 20 }, 'B7 document 71 步仍 20');
  eq(EXPLORATION_QUOTA_RATIO.code, 0.5, 'B8 code ratio 仍 0.5');

  console.log('\n【C】静态');
  const src = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/step-budget.ts'), 'utf8');
  ok(/code:\s*48/.test(src) && /configuration:\s*30/.test(src), 'C1 code=48 / configuration=30 在册');
  eq(EXPLORATION_HARD_CAP.code, 48, 'C2 EXPLORATION_HARD_CAP.code = 48');
  eq(EXPLORATION_HARD_CAP.configuration, 30, 'C3 configuration 仍 30');

  console.log(`\n[rr_zx_20261218_13_b6] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
