/**
 * zx_20261201_2 B5 受控回归——完成账效率参考：只加账、不改分。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCompletionEfficiency,
  efficiencyAdvisory,
} from '../apps/worker-ant-desktop/src/main/core/completion-efficiency.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const hot = buildCompletionEfficiency({ stepsUsed: 50, estimateSteps: 23, toolDenials: 4, shellExplore: 30 });
ok(hot.stepsUsed === 50, '记录步数');
ok(hot.estimateSteps === 23, '记录估算');
ok(hot.ratio === 2.17, '比率 50/23', String(hot.ratio));
ok(hot.toolDenials === 4 && hot.shellExplore === 30, '记录拒绝与探索');
const hotMsg = efficiencyAdvisory(hot);
ok(hotMsg.includes('50/23') && hotMsg.includes('4'), '效率参考含步数与拒绝', hotMsg);

const normal = buildCompletionEfficiency({ stepsUsed: 10, estimateSteps: 20, toolDenials: 0, shellExplore: 3 });
ok(efficiencyAdvisory(normal) === '', '正常范围不刷提示', efficiencyAdvisory(normal));

const unknown = buildCompletionEfficiency({ stepsUsed: 8, estimateSteps: 0, toolDenials: 0, shellExplore: 0 });
ok(unknown.ratio === null, '无估算不编比率');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/agent-executor.ts'), 'utf8');
ok(src.includes('applyCompletionEfficiency') && src.includes('recordCompletionEfficiency'), '执行体接线效率账 helper');
const mod = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/completion-efficiency.ts'), 'utf8');
ok(mod.includes('completion_efficiency'), '效率模块写 completion_efficiency 键');

console.log(`\n[rr_zx_20261201_2_b5] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
