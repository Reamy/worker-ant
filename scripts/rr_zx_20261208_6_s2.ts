/**
 * zx_20261208_6 S2 受控回归：方案板取号 / 标题 / 依赖解析。
 *
 * 病根（zx_20261208_5 F7/F8/F9）：
 *   · `collectMilestones` 只认 `S+数字` ⇒ `S_final` 不登板；
 *   · `TITLE_HEADERS` 认「里程碑」不认「主题」⇒ 表行第 0 列 `**S1**` 被当标题；
 *   · `dependsOnFromSection` 不认 `- 依赖：**S1**` 的 bullet 前缀 ⇒ 依赖全空。
 *
 * 标本：`plans/improve/zx_20261208_6.md` 本身（§4 表头正是「里程碑 | 主题 | depends_on」，§5 依赖行正是 `- 依赖：**S1**`）。
 * 纪律：跑真实现读真文件；断言文案不含失败字形。
 */
import fs from 'node:fs';
import { collectMilestones } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import { extractMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

const DOC = 'plans/improve/zx_20261208_6.md';
const md = fs.readFileSync(DOC, 'utf-8');

function main(): void {
  console.log('\n【S2-1】取号：S_final 登板');
  const ms = collectMilestones(md);
  ok(ms.has('S1') && ms.has('S2') && ms.has('S3'), 'S2-1 数字里程碑仍识别', JSON.stringify([...ms]));
  ok(ms.has('S_final'), 'S2-2 `S_final` 被识别为里程碑', JSON.stringify([...ms]));

  console.log('\n【S2-2】标题：取章节/主题名，不取里程碑号');
  const b1 = extractMilestoneBrief(md, 'S1');
  ok(!!b1, 'S2-3 S1 简报存在');
  eq(b1?.title, '验收判卷一处真源', 'S2-4 S1 标题取「主题」列/章节名，不是 `**S1**`');
  const b2 = extractMilestoneBrief(md, 'S2');
  eq(b2?.title, '方案板建单链', 'S2-5 S2 标题正确');
  const b3 = extractMilestoneBrief(md, 'S3');
  eq(b3?.title, '后台作业与自动修复边界', 'S2-6 S3 标题正确');
  const bf = extractMilestoneBrief(md, 'S_final');
  eq(bf?.title, '全量回归与收口', 'S2-7 S_final 标题正确（heading 回退）');

  console.log('\n【S2-3】依赖：bullet 前缀与 depends_on 列');
  eq(b1?.dependsOn, [], 'S2-8 S1 无前置');
  eq(b2?.dependsOn, ['S1'], 'S2-9 S2 依赖 S1（`- 依赖：**S1**`）');
  eq(b3?.dependsOn, ['S1', 'S2'], 'S2-10 S3 依赖 S1、S2');
  eq(bf?.dependsOn, ['S1', 'S2', 'S3'], 'S2-11 S_final 依赖全部前序');

  console.log('\n【S2-3b】反证：正文引用不登板');
  const prose = ['方案里提到 S9 与 M7 的旧号，不是本方案里程碑。', '### S1 真里程碑', 'grep x'].join('\n');
  const pms = collectMilestones(prose);
  ok(pms.has('S1') && !pms.has('S9') && !pms.has('M7'), 'S2-12 正文引用不误登板', JSON.stringify([...pms]));

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
