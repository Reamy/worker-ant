/**
 * zx_20261207_3「段·头·量」受控回归。
 *
 * A S1 段内 ≤7：过程/收尾经 `TaskSubFold` 二级折叠（顶层块数断言在 rr_zx_20261206_6 的 AST 快照）。
 * B S2 折叠头唯一：记忆注入池 / 岗位注入 / 本次附件三处走 FoldHead / FOLD_*。
 * C S3 S1 几何/徽标：徽标标记 2 枚（≤5）、高度预算注释、1440×900 无头实测证据已回填。
 * D build pins。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function groupA(): void {
  console.log('\n【A】段内 ≤7（S1）');
  const page = read(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  const sub = read(`${A}/renderer/src/components/task/TaskSubFold.tsx`);
  const subCode = stripKeepingLines(sub).join('\n');
  // zx_20261208_4 S6：TaskSubFold 从二级折叠降为**同级分区**（`<section>`，不折叠）——层级从三层压到两层。
  //   分区头仍走唯一折叠头 `FoldHead`（`arrow={false}`）。判据保持「唯一形状」强度，并钉现层级事实。
  ok(subCode.includes('FoldHead') && subCode.includes('arrow={false}') && subCode.includes('<section') && !subCode.includes('<details'),
    'A1 TaskSubFold 分区头走 FoldHead（同级分区，不折叠）');
  ok(page.includes('TaskSubFold') && page.includes('title="执行明细"') && page.includes('title="收尾底账"'),
    'A2 过程/收尾段经段内二级折叠');
  ok(!/count=\{[0-9]/.test(page), 'A3 段头块数仍由 Children 派生（无手写 count 数字）');
}

function groupB(): void {
  console.log('\n【B】折叠头唯一（S2）');
  const page = read(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  const mem = read(`${A}/renderer/src/components/task/TaskMemoryInjectCard.tsx`);
  ok(mem.includes('FoldHead') && mem.includes('FOLD_DETAILS_CLASS') && mem.includes('FOLD_SUMMARY_CLASS'),
    'B1 记忆注入池折叠走 FoldHead / FOLD_*');
  // 读**代码形状**，不读注释（注释里说明"页面不再持有 showAtts/showPosInject"是文字，不是状态）。
  const stateCode = /const \[showPosInject|setShowPosInject\(|showPosInject \?|const \[showAtts|setShowAtts\(|showAtts \?/;
  ok(!stateCode.test(page), 'B2 岗位注入/附件不再用自写 state 折叠（代码形状）');
  ok(page.includes('岗位注入') && page.includes('本次附件') && (page.match(/<FoldHead>/g) ?? []).length >= 2,
    'B3 岗位注入/附件折叠头走 FoldHead');
}

function groupC(): void {
  console.log('\n【C】S1 几何/徽标（S3）');
  const fsb = read(`${A}/renderer/src/components/task/FirstScreenBar.tsx`);
  const badgeCount = (fsb.match(/data-first-screen-badge/g) ?? []).length;
  // zx_20261212_2 B10（F19）：新增「当前模型」chip ⇒ 2→3 枚；上界仍 ≤5。
  ok(badgeCount >= 2 && badgeCount <= 5 && fsb.includes('data-first-screen-badge="model"'),
    'C1 首屏徽标 ≥2（含当前模型）且 ≤5', `实测 ${badgeCount}`);
  ok(fsb.includes('data-first-screen') && fsb.includes('data-need-reason'), 'C2 首屏/act 因由标记在册');
  ok(fsb.includes('合计最坏 128px ≤ 132px'), 'C3 高度预算注释在册（按排版 token 逐项可算）');
  const plan = read('plans/improve/zx_20261207_3.md');
  ok(plan.includes('113.5px') && plan.includes('1440×900') && plan.includes('徽标 2 枚'),
    'C4 1440×900 无头实测证据已回填（113.5px / 徽标 2 枚 / ≤132 / ≤5）');
}

function main(): void {
  groupA();
  groupB();
  groupC();
  console.log('\n【D】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, A, 'dist') });
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
