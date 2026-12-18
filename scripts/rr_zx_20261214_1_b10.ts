/**
 * zx_20261214_1 B10 受控回归 —— 基线注入 / 里程碑声明 / 体量（M8/M13/M19）。
 *
 * 钉住三件事：
 *   B-1 S1 的实施简报要求「基线值表」（后续 S 的判据会跨 S 引用）；
 *   D-1 实施建单前幂等补齐方案文档的「里程碑编号」声明（已有则一字不动；无 S 章节不猜）；
 *   W-1 admin.ipc 在建单路径调用该纯函数（不再让实施任务 finalize 时回改方案）。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { buildPlanMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';
import { ensureMilestoneDeclaration } from '../apps/worker-ant-desktop/src/main/core/plan-doc-lint.js';

const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

function main(): void {
  console.log('\n【B-1】S1 简报要求基线值表');
  const md = '### S1 三线走查\n\n- 依赖：无\n- 目标：量现状。\n- 验收判据：账本非空。\n';
  const s1 = buildPlanMilestoneBrief({ planTitle: 't', milestone: 'S1', markdown: md, docPath: '/x.md' });
  ok(!!s1 && s1.description.includes('基线值表'), 'B-1a S1 描述含「基线值表」要求', s1?.description.slice(-60));
  const s2md = '### S2 一屏直达\n\n- 依赖：S1\n- 目标：做首屏。\n- 验收判据：清单非空。\n';
  const s2 = buildPlanMilestoneBrief({ planTitle: 't', milestone: 'S2', markdown: s2md, docPath: '/x.md' });
  ok(!!s2 && !s2.description.includes('基线值表'), 'B-1b 非 S1 不追加（不改变既有题面）');

  console.log('\n【D-1】里程碑声明幂等补齐');
  const noDecl = '## 三、里程碑\n\n### S1 甲\n\n内容\n\n### S2 乙\n\n内容\n';
  const d1 = ensureMilestoneDeclaration(noDecl);
  ok(d1.changed && /里程碑编号：S1、S2/.test(d1.text), 'D-1a 缺声明 ⇒ 追加 S1、S2', `changed=${d1.changed}`);
  const withDecl = '> 里程碑编号：S1–S2\n\n### S1 甲\n';
  const d2 = ensureMilestoneDeclaration(withDecl);
  ok(!d2.changed && d2.text === withDecl, 'D-1b 已有声明 ⇒ 一字不动');
  const noMs = '# 方案\n\n没有里程碑章节\n';
  const d3 = ensureMilestoneDeclaration(noMs);
  ok(!d3.changed && d3.text === noMs, 'D-1c 无 S 章节 ⇒ 不猜、不动');

  console.log('\n【W-1】建单路径接线');
  const admin = readCode('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  ok(/ensureMilestoneDeclaration\(raw\)/.test(admin) && /fs\.writeFileSync\(picked\.docPath/.test(admin),
    'W-1a plan:milestoneBrief 建单前补齐声明');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
