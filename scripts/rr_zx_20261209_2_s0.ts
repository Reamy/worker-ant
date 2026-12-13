/**
 * zx_20261209_2 S0 受控回归：本轮 build 标识与方案/脚本在册（派生一致性，非字面量）。
 *
 * 本轮修 `zx_20261209_1_monitor_findings.md` 的 F1–F5；S0 只建可复跑基线：
 *   P1 build 标识唯一真源 → P2 形如 zx_YYYYMMDD[_x] → P3 方案在册 → P4 本脚本在册 → P5 全量钉子同值。
 * 纪律：断言文案不含成功/失败字形；只读文件，不依赖墙钟。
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

function main(): void {
  console.log('\n【S0】build 标识与在册核对');
  checkBuildPins(ok);

  const plan = path.join(ROOT, 'plans/improve/zx_20261209_2.md');
  ok(fs.existsSync(plan), '本轮方案在册：plans/improve/zx_20261209_2.md');

  // 五项发现的改动落点必须在本轮起跑时都在（防"方案写在空气里"）。
  const loci = [
    'apps/worker-ant-desktop/src/main/core/task-first-screen.ts',
    'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx',
    'apps/worker-ant-desktop/src/main/core/tool-registry.ts',
    'apps/worker-ant-desktop/src/main/core/model-selection.ts',
    'apps/worker-ant-desktop/src/main/core/exec-watchdog.ts',
    'apps/worker-ant-desktop/src/main/core/agent-executor.ts',
    'apps/worker-ant-desktop/src/main/core/run-stream-sdk.ts',
    'apps/worker-ant-desktop/src/main/core/tools/control.ts',
    'apps/worker-ant-desktop/src/main/core/tools/readonly.ts',
    'apps/worker-ant-desktop/src/main/core/tools/resource.ts',
  ];
  for (const rel of loci) ok(fs.existsSync(path.join(ROOT, rel)), `落点存在：${rel}`);

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
