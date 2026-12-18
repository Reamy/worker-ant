/**
 * zx_20261216_2 B1 受控回归：M-11 预算强制收尾不再跳过内容充分性/子任务门。
 *
 * 覆盖：
 *   · P1 forcedFinalizeGateCap 纯判据（正常 / 强制且门过 / 强制且门未过封顶 45）
 *   · S1 接线：finalize_task 中内容充分性校验与子任务检查不再被 `if (!forcedByBudget)` 包住
 *   · S2 旧文案「产出内容充分性校验未执行」零处；新强制收尾 WARN / INFO 文案在位
 *   · S3 强制且门未过 → gateFailures → forcedFinalizeGateCap → score<60 走既有 paused_partial（不 completed）
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { forcedFinalizeGateCap, FORCED_GATE_FAIL_CAP } from '../apps/worker-ant-desktop/src/main/core/finalize-gate.js';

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
const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

function groupP(): void {
  console.log('\n【P】forcedFinalizeGateCap 纯判据');
  eq(FORCED_GATE_FAIL_CAP, 45, 'P1-1 强收尾门失败封顶 45（<60）');
  const normal = forcedFinalizeGateCap(false, ['x'], 80);
  eq(normal.score, 80, 'P1-2 非强制路径不封顶（门未过会先被 return 拒收，不走此函数）');
  ok(normal.cappedByGate === false && normal.note === '', 'P1-3 非强制无 note');
  const forcedOk = forcedFinalizeGateCap(true, [], 80);
  eq(forcedOk.score, 80, 'P1-4 强制收尾且门全过：不额外压分');
  ok(forcedOk.cappedByGate === false && forcedOk.note === '', 'P1-5 强制且门过无封顶 note');
  const forcedFail = forcedFinalizeGateCap(true, ['内容充分性未通过：a.md'], 80);
  eq(forcedFail.score, 45, 'P1-6 强制收尾且门未过：封顶 45');
  ok(forcedFail.cappedByGate === true && forcedFail.note.includes('封顶 45') && forcedFail.note.includes('暂停待人工'), 'P1-7 note 说明封顶与暂停');
  eq(forcedFinalizeGateCap(true, ['x'], 40).score, 40, 'P1-8 原本更低分（40）不被抬高');
}

function groupS(): void {
  console.log('\n【S】finalize_task 接线（M-11）');
  const src = CODE(`${A}/src/main/core/tools/control-finalize.ts`);
  // 内容充分性校验仍在（不再被 if (!forcedByBudget) 包住）：检查 docValidationTargets 前最近的 `{` 块是裸块
  const iTargets = src.indexOf('const finalizeTargets = docValidationTargets(');
  ok(iTargets > 0, 'S1-1 内容充分性校验入口在位');
  const before = src.slice(Math.max(0, iTargets - 1200), iTargets);
  const lastGuard = before.lastIndexOf('if (!forcedByBudget) {');
  const lastBare = before.lastIndexOf('gateFailures: string[] = [];');
  ok(lastBare > lastGuard, 'S1-2 内容校验位于 gateFailures 裸块之后（未被 if (!forcedByBudget) 整体包住）');
  ok(src.includes('budget强制收尾') === false, 'S1-3 无拼写噪声');
  ok(src.includes('gateFailures.push(`内容充分性未通过：'), 'S2-1 强制收尾内容不充分 → 记 gateFailures');
  ok(src.includes('gateFailures.push(`子任务失败未处置：') && src.includes('gateFailures.push(`子任务未完成：'), 'S2-2 强制收尾子任务门未过 → 记 gateFailures');
  ok(!src.includes('预算强制收尾放行：产出内容充分性校验未执行'), 'S2-3 旧「未执行」文案已移除');
  ok(src.includes('预算强制收尾放行：内容充分性校验与子任务门已照常执行（未跳过）'), 'S2-4 强制且门过有 INFO 留痕');
  ok(src.includes('forcedFinalizeGateCap(forcedByBudget, gateFailures, baseScoreWithCap)'), 'S3-1 分数封顶接 forcedFinalizeGateCap');
  // 封顶后走既有 paused_partial（finScore<60）——两处顺序：scoreWithCap 定义在 if (finScore < 60) 之前
  const iScore = src.indexOf('const scoreWithCap = forcedGate.score;');
  const iFin = src.indexOf('if (finScore < 60)');
  ok(iScore > 0 && iFin > iScore, 'S3-2 封顶在 finScore<60 判断之前（→ paused_partial 不冒充 completed）');
  ok(src.includes("status: 'paused_partial'"), 'S3-3 仍走既有 paused_partial 分支');
}

async function main(): Promise<void> {
  console.log('== zx_20261216_2 B1: M-11 预算强制收尾不再跳过完成门 ==');
  checkBuildPins(ok);
  groupP();
  groupS();
  console.log(`\n[rr_zx_20261216_2_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}
void main();
