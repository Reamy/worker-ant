/**
 * rr_zx_20261218_13_b5 —— 修复轮 B5（M-19）：未判成（verified=false）分支渲染明确未达项 + 「豁免此条」；
 * 文案按有无 failed 条件化；暂停横幅「查看验收块」对 unjudged 可见；证据段暂停有验收账默认展开。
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
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const rd = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const code = (rel: string): string => stripKeepingLines(rd(rel)).join('\n');

function main(): void {
  console.log('== zx_20261218_13 B5: 未判成验收展示与豁免入口一致 ==');
  checkBuildPins(ok);

  console.log('\n【A】TaskAcceptance 未判成分支');
  const ta = code(`${A}/renderer/src/components/task/TaskAcceptance.tsx`);
  ok(ta.includes('unjudgedFailed') && ta.includes('unjudgedUnwaived'), 'A1 未判成分支有 failed 列表数据（unjudgedFailed/unjudgedUnwaived）');
  ok(ta.includes('unjudgedFailed.length > 0 &&') && ta.includes('unjudgedFailed.map((f, i) =>'), 'A2 failed 非空才渲染列表');
  const waiveCount = (ta.match(/豁免此条/g) || []).length;
  ok(waiveCount >= 2, 'A3 「豁免此条」按钮在 verified 与 unjudged 两分支都有（≥2 处）', `count=${waiveCount}`);
  ok(ta.includes('只记用户接受、不改判卷结论'), 'A4 未判成分支豁免语义明示（不改判卷结论）');
  ok(ta.includes('unjudgedUnwaived.length > 0 ?') && !ta.includes('，或逐条豁免后「标记完成」'),
    'A5 文案按有无未豁免 failed 条件化（无失败项不再提逐条豁免）');
  ok(ta.includes('重新判卷'), 'A6 「重新判卷」按钮仍保留（未撤掉既有出路）');
  ok(ta.includes("setWaiveTarget({ criteria: [String(f.criterion ?? '')] })") && ta.includes("setWaiveReason('')"),
    'A7 未判成条目点击复用既有 setWaiveTarget/setWaiveReason 写口');

  console.log('\n【B】TaskDetailPage 暂停横幅与证据段');
  const pageRaw = rd(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  const page = code(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  const lines = pageRaw.split('\n').length;
  ok(lines <= 2777, 'B1 TaskDetailPage 行数仍守页面棘轮（≤2777）', `lines=${lines}`);
  ok(page.includes('statusView.flags.isPaused && !!acceptanceCheck') &&
     page.includes('acceptanceCheck.verified === false ? ((acceptanceCheck.failed ?? []).length > 0 || (acceptanceCheck.criteria_total ?? 0) > 0)'),
    'B2 证据段在 paused + 有验收账（unjudged/未达）时默认展开');
  ok(page.includes('acceptanceCheck.verified === false && (acceptanceCheck.failed ?? []).some'),
    'B3 暂停横幅「查看验收块」条件扩到 unjudged + failed 非空');
  ok(page.includes("document.getElementById('acceptance-check')?.scrollIntoView"), 'B4 查看验收块仍跳转 #acceptance-check 锚点');

  console.log(`\n[rr_zx_20261218_13_b5] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
