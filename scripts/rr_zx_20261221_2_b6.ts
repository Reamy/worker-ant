/**
 * rr_zx_20261221_2_b6 —— 修复轮 B6「判据路径缺失文案与归类（M-17 残余）」受控回归。
 *
 * 钉：`UNVERIFIED_REASON_LABEL.criteria_path_missing` 与 `unverifiedReasonText` 不再武断写「判据缺陷，不是交付缺陷」，
 * 改为如实两可：「可能是判据路径笔误，或交付尚未产出该文件」；仍列出缺失路径（≤5 条，余以「等 N 条」收口）。
 * 形状不变：`criteria_path_missing` / `ambiguous_paths` / `criteria_path_resolved` 读取逻辑原样。
 */
import fs from 'node:fs';
import path from 'node:path';
import { UNVERIFIED_REASON_LABEL, unverifiedReasonText } from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/acceptance-check.ts'), 'utf-8');

const label = String(UNVERIFIED_REASON_LABEL.criteria_path_missing || '');
ok(label.includes('判据路径笔误'), 'A-1 标签含「判据路径笔误」可能性', label);
ok(label.includes('尚未产出'), 'A-2 标签含「交付尚未产出该文件」可能性', label);
ok(!label.includes('不是交付缺陷'), 'A-3 标签不再武断「不是交付缺陷」', label);
ok(!src.includes('判据缺陷，不是交付缺陷'), 'A-4 源码不再残留旧武断文案');

const t1 = unverifiedReasonText({ reason: 'criteria_path_missing', criteria_path_missing: ['main/index.ts'] });
ok(t1.includes('判据路径笔误') && t1.includes('main/index.ts'), 'B-1 带缺失路径时：两可文案 + 路径在场', t1);
ok(t1.includes('判据引用的路径在仓库中不存在'), 'B-2 保留「路径在仓库中不存在」事实句');
const t2 = unverifiedReasonText({ reason: 'criteria_path_missing' });
ok(t2 === label, 'B-3 无缺失路径 ⇒ 返回标签原文', t2);
const t3 = unverifiedReasonText({ reason: 'criteria_path_missing', criteria_path_missing: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'] });
ok(t3.includes('等 6 条'), 'B-4 >5 条以「等 N 条」收口', t3);
const t4 = unverifiedReasonText({ reason: 'criteria_path_missing', criteria_path_missing: ['x.ts'], ambiguous_paths: ['y/z.ts'], criteria_path_resolved: [{ resolved_from: 'project_deliverable:p1' }] });
ok(t4.includes('不猜指向哪一个') && t4.includes('已按同项目其他任务登记的产出物解析'), 'B-5 ambiguous/cross 注记原样保留', t4);
const t5 = unverifiedReasonText({ reason: 'criteria_echo_missing', criteria_echo_missing: 2 });
ok(t5.includes('2 条判据无法与模型回话一一对应'), 'B-6 其它成因码不受影响', t5);

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261221_2_b6: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
