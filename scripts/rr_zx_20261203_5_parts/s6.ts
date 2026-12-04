import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261203_5.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
import { childWaiverCheckLines } from '../../apps/worker-ant-desktop/src/main/core/tools/control-finalize.js';

/** S6「账」：父收口账点名子任务验收豁免。 */
export function runS6(h: RrHarness): void {
  console.log('\n=== S6 账：父收口账点名子任务豁免 ===');

  const child = (status: string, acceptance: unknown, title = 'S4 对账与回归') => ({
    id: 'c1', title, status,
    context_json: JSON.stringify({ acceptance_check: acceptance }),
  });

  // ── 1. 已完成子任务有豁免 => 父账出现一行，点名标题与判据 ────────────────────
  {
    const lines = childWaiverCheckLines([
      child('completed', {
        criteria_total: 5, passed_total: 4,
        failed: [{ criterion: 'backend/ mvn test 成功', reason: '本机无 MySQL', waived: true }],
      }),
    ]);
    h.eq(lines.length, 1, 'S6-1 有豁免 => 父账 1 行（0→1 正面断言）');
    h.ok(lines[0]?.includes('S4 对账与回归'), 'S6-2 点名子任务标题', lines[0]);
    h.ok(lines[0]?.includes('1 条'), 'S6-3 点明豁免条数', lines[0]);
    h.ok(lines[0]?.includes('backend/ mvn test 成功'), 'S6-4 点明被豁免的判据', lines[0]);
  }

  // ── 2. 无豁免 / 非 completed / 坏账 => 不加行 ───────────────────────────────
  {
    h.eq(childWaiverCheckLines([child('completed', { failed: [{ criterion: 'x', passed: true }] })]).length, 0, 'S6-5 无豁免 => 0 行');
    h.eq(childWaiverCheckLines([child('failed', { failed: [{ criterion: 'x', waived: true }] })]).length, 0, 'S6-6 非 completed 子任务不点名豁免');
    h.eq(childWaiverCheckLines([{ id: 'bad', title: '坏账', status: 'completed', context_json: '{not json' }]).length, 0, 'S6-7 坏 JSON 返回 0 行且不抛');
    h.eq(childWaiverCheckLines([]).length, 0, 'S6-8 无子任务 => 0 行');
  }

  // ── 3. 静态接线：finalize 使用同一纯函数（不另写一份解析） ───────────────────
  {
    const src = stripKeepingLines(fs.readFileSync(
      path.join(h.root, 'apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts'), 'utf-8',
    )).join('\n');
    h.ok(src.includes('checks.push(...childWaiverCheckLines(myChildren))'), 'S6-9 父收口账使用 childWaiverCheckLines');
    h.ok(/export function childWaiverCheckLines\(/.test(src), 'S6-10 纯函数在册可直测');
  }
}
