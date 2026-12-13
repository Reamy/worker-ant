/**
 * zx_20261213_2 B1 受控回归：`task:update` 基字段变更留事件/审计（F33）。
 * 只记字段名，不记值——标题/描述可能含隐私。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function main(): void {
  checkBuildPins(ok);
  const src = fs.readFileSync('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts', 'utf8');
  const at = src.indexOf("ipcMain.handle('task:update'");
  const block = at >= 0 ? src.slice(at, at + 9000) : '';

  console.log('\n【A】事件与审计在 update 处理内');
  ok(block.includes("eventBus.emit('task.updated'"), 'A1 emit task.updated');
  ok(block.includes("action: 'task.update'"), 'A2 recordAudit task.update');
  ok(block.includes('fields: changedFields'), 'A3 只带字段名');

  console.log('\n【B】反证：不把值写进载荷');
  ok(!/task\.updated'[^;]*title:\s*title/.test(block), 'B1 载荷不含 title 值');
  ok(!/task\.updated'[^;]*description:\s*description/.test(block), 'B2 载荷不含 description 值');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
