/**
 * zx_20261213_4 B1 受控回归：方案文档 lint 两处修复（F7 父题面残词 / F8 验收词表同源）。
 *
 * 分组：
 *   A F8：`### S1` + `- 验收（机检）：…` ⇒ 不再报 vacuity_hint；无验收无标记 ⇒ 仍报
 *   B F7：`- MCP服务` 这类 2 字残词不判；真 4 字要求缺失仍报，且**全量列出**
 *   C 接线：空性判据复用 `extractMilestoneBrief`（静态钉语句形状）
 *   Z build pins
 *
 * 运行：./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261213_4_b1.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { lintPlanDoc } from '../apps/worker-ant-desktop/src/main/core/plan-doc-lint.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const hasCode = (issues: Array<{ code: string }>, code: string): boolean => issues.some((i) => i.code === code);

/* ── A F8：空性判据复用简报抽取器 ─────────────────────────────────── */

function sectionA(): void {
  console.log('\n【A】F8 空性判据与「验收（机检）」同源');
  const withAcceptance = [
    '# 方案',
    '> 里程碑编号：S1–S2',
    '### S1 · 甲',
    '- 目标：把 A 改成 B。',
    '- 验收（机检）：`bash scripts/check-a.sh` 退出码 0',
    '### S2 · 乙',
    '- 目标：把 C 改成 D。',
    '- 验收：`bash scripts/check-b.sh` 退出码 0',
  ].join('\n');
  const issuesA = lintPlanDoc(withAcceptance);
  ok(!hasCode(issuesA, 'vacuity_hint'), 'A1 `- 验收（机检）：` / `- 验收：` 不再报空性', JSON.stringify(issuesA.map((i) => i.code)));

  const noMarker = [
    '# 方案',
    '> 里程碑编号：S1',
    '### S1 · 甲',
    '- 目标：把 A 改成 B。',
  ].join('\n');
  ok(hasCode(lintPlanDoc(noMarker), 'vacuity_hint'), 'A2 既无验收也无反例 ⇒ 仍报空性');

  const withCounter = [
    '# 方案',
    '> 里程碑编号：S1',
    '### S1 · 甲',
    '- 反例：当前 A 恒为假。',
  ].join('\n');
  ok(!hasCode(lintPlanDoc(withCounter), 'vacuity_hint'), 'A3 「反例」标记照旧有效');
}

/* ── B F7：2 字残词不判 + 未落点全量列出 ───────────────────────────── */

function sectionB(): void {
  console.log('\n【B】F7 父题面落点');
  const parent = [
    '- 类人类长期记忆：积累并沉淀项目知识',
    '- MCP服务',
    '- 递归自我改进优化：自改代码闭环',
    '- 各工蚁桌面端能够通过ANS了解环境',
    '- 智能设备接入：局域网发现',
    '- 岗位管理：财务 / 税务',
  ].join('\n');
  const plan = [
    '# 方案',
    '> 里程碑编号：S1',
    '### S1 · 甲',
    '- 目标：本轮只做三件。',
    '- 反例：当前首屏信息散在四段。',
  ].join('\n');
  const issues = lintPlanDoc(plan, { parentDescription: parent, rootPlan: true });
  const parentIssue = issues.find((i) => i.code === 'parent_requirement');
  ok(!!parentIssue, 'B1 真缺 5 条 4 字要求 ⇒ 报 parent_requirement');
  const msg = parentIssue?.message ?? '';
  ok(!msg.includes('服务'), 'B2 2 字残词「服务」不进未落点清单', msg.slice(0, 120));
  ok(!msg.includes(' 等'), 'B3 未落点不再用「等」省略', msg.slice(0, 160));
  ok(msg.includes('类人类长期记忆') && msg.includes('递归自我改进优化'), 'B4 未落点全量列出（含首末项）', msg.slice(0, 160));

  // 方案里写到其中两项 ⇒ 只剩 3 项；逐项都在文案里。
  const plan2 = plan + '\n覆盖：类人类长期记忆、递归自我改进优化。\n';
  const issue2 = lintPlanDoc(plan2, { parentDescription: parent, rootPlan: true }).find((i) => i.code === 'parent_requirement');
  ok(!!issue2 && !issue2.message.includes('类人类长期记忆'), 'B5 已写落点的项不再报', issue2?.message.slice(0, 120));
}

/* ── C 接线：空性判据复用简报抽取器 ─────────────────────────────── */

function sectionC(): void {
  console.log('\n【C】接线（静态钉语句形状）');
  const src = stripKeepingLines(read('apps/worker-ant-desktop/src/main/core/plan-doc-lint.ts')).join('\n');
  ok(/const brief = extractMilestoneBrief\(t, sec\.id\);/.test(src), 'C1 空性判据调 extractMilestoneBrief(t, sec.id)');
  ok(/brief\?\.acceptance\.trim\(\)/.test(src), 'C2 以抽取到的 acceptance 非空为通过');
  ok(/label\.length < 3/.test(src), 'C3 父题面 2 字残词过滤（label.length < 3）');
}

function main(): void {
  checkBuildPins(ok);
  sectionA();
  sectionB();
  sectionC();
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
