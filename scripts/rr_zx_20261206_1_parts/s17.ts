import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261206_1.js';

/** S17 七种浪费基线：7 行齐全、每行有数字或「未采集」；方案里有同一张表。 */
export function runS17(h: RrHarness): void {
  console.log('\n=== S17 七种浪费基线 ===');

  const baselinePath = path.join(h.root, 'data/baseline_zx_20261206_1.json');
  const planPath = path.join(h.root, 'plans/improve/zx_20261206_1.md');
  h.ok(fs.existsSync(baselinePath), '基线 JSON 在位', baselinePath);
  const raw = fs.readFileSync(baselinePath, 'utf-8');
  const json = JSON.parse(raw) as { wastes?: Array<{ key?: string; label?: string; value?: number | null; note?: string }> };
  const wastes = Array.isArray(json.wastes) ? json.wastes : [];
  h.eq(wastes.length, 7, '基线恰 7 行');
  h.ok(wastes.every((w) => typeof w.label === 'string' && w.label.trim().length > 0), '每行有 label');
  h.ok(wastes.every((w) => typeof w.note === 'string' && w.note.trim().length > 0), '每行有口径注（含未采集原因）');
  h.ok(wastes.every((w) => w.value === null || typeof w.value === 'number'), '每行值是数字或 null（未采集不补 0）');
  const labels = wastes.map((w) => String(w.label));
  h.ok(labels.includes('空转轮询次数') && labels.includes('工具调用数') && labels.includes('重试次数'), '关键读数在册');

  const plan = fs.readFileSync(planPath, 'utf-8');
  h.ok(/##\s*12\.\s*S17 七种浪费基线/.test(plan), '方案 §12 基线表在册');
  for (const label of labels) {
    h.ok(plan.includes(label), `方案表含 ${label}`);
  }
}
