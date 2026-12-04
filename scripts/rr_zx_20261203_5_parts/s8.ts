import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261203_5.js';
import { stripKeepingLines } from '../lib/rr-pins.js';

/** S8「闪」：任务列表执行中不再整块闪骨架。 */
export function runS8(h: RrHarness): void {
  console.log('\n=== S8 闪：任务列表执行中不闪 ===');

  const code = stripKeepingLines(fs.readFileSync(
    path.join(h.root, h.A, 'renderer/src/pages/TasksPage.tsx'), 'utf-8',
  )).join('\n');

  h.ok(code.includes('allTasksRef'), 'S8-1 列表持有 allTasksRef（跨闭包读当前行数）');
  h.ok(code.includes('if (allTasksRef.current.length === 0) setLoading(true);'), 'S8-2 只有首次无行才置 loading');
  h.ok(code.includes('allTasksRef.current = acc;'), 'S8-3 每次读回同步 ref');

  const stepStart = code.indexOf("if (event.type === 'task.step_finished' && event.taskId)");
  const stepEnd = stepStart >= 0 ? code.indexOf('return;', stepStart) : -1;
  const stepSeg = stepStart >= 0 && stepEnd > stepStart ? code.slice(stepStart, stepEnd) : '';
  h.ok(stepSeg.includes('setProgressMap'), 'S8-4 step 事件仍轻量更新进度');
  h.ok(stepSeg.length > 0 && !stepSeg.includes('loadTasks'), 'S8-5 step 事件不再整表重拉（防闪根因）');
}
