/**
 * zx_20261212_2 B5 受控回归：实施简报章节号（F3）。
 *
 * 病根：`plan-milestone-brief.ts` 的描述首行写死「方案文档：<doc>（§5 S1）」，而不同方案的
 *   里程碑章节不同（zx_20261211_5 的里程碑在 §三）——题面给出错误章节锚点。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';
import { buildPlanMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function main(): void {
  checkBuildPins(ok);
  const md = [
    '### S1 主路径走查与基线账本',
    '',
    '验收判据：',
    '1. `test -s plans/x.md` 退出码 0。',
  ].join('\n');
  const b = buildPlanMilestoneBrief({ planTitle: '示例方案', milestone: 'S1', markdown: md, docPath: '/repo/plans/improve/x.md', relDocPath: 'plans/improve/x.md' });
  ok(!!b, 'A1 简报可构造');
  const desc = String(b?.description ?? '');
  ok(desc.includes('方案文档：plans/improve/x.md（S1）'), 'A2 章节号不再写死 §5', desc.split('\n')[1] ?? '');
  ok(!desc.includes('§5'), 'A3 描述里没有错误的 §5 锚点');

  const src = fs.readFileSync('apps/worker-ant-desktop/src/main/core/plan-milestone-brief.ts', 'utf8');
  ok(src.includes('方案文档：${doc}（${ms}）'), 'A4 源码模板已去掉 §5');
  ok(!src.includes('（§5 ${ms}）'), 'A5 旧模板已移除');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
