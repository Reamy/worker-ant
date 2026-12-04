/**
 * zx_20261202_5 S3 受控回归 —— 「里程碑与验收账」。
 *
 * 覆盖（对应方案 §4 S3 的 A4/A5）：
 *   M `[Sub] ` 前缀不再挡住里程碑号：`[Sub] S1 · x` -> S1；辩论/蚁群前缀同样剥；非号段仍 null。
 *   A 验收不可用：error/no_model ⇒ 应暂停、不记完成；no_json/no_user_criteria 不在暂停面。
 *   P 父收口：子任务“完成但未达目标”必须点名（checks/ctx）；严格模式才硬拦（缺省关）。
 *   W 接线：finalize 调 `acceptanceUnavailable(`；回填脚本默认 dry-run、`--apply` 才写。
 *
 * 纪律：直引生产真实现；断言文案不含失败字形；不新增 build 钉字面量；`checkBuildPins(ok)` 不传 distDir。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { milestoneFromTitle, stripMilestoneTitlePrefix } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import { acceptanceUnavailable } from '../apps/worker-ant-desktop/src/main/core/acceptance-guard.js';
import { isIncompleteCompletion } from '../apps/worker-ant-desktop/src/main/core/completion-truth.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const rootDir = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (p: string): string => fs.readFileSync(path.join(rootDir, p), 'utf-8');

function groupMilestone(): void {
  eq(stripMilestoneTitlePrefix('[Sub] S1 · 三心口径'), 'S1 · 三心口径', 'M1 剥 [Sub] 前缀');
  eq(stripMilestoneTitlePrefix('[Sub] [Sub] S5 · x'), 'S5 · x', 'M2 重复前缀折叠');
  eq(stripMilestoneTitlePrefix('[辩论-乐观] S2 · x'), 'S2 · x', 'M3 辩论前缀也剥');
  eq(stripMilestoneTitlePrefix('[蚁群-开发] M4 · x'), 'M4 · x', 'M4 蚁群前缀也剥');
  eq(milestoneFromTitle('[Sub] S1 · x', ['S']), 'S1', 'M5 [Sub] S1 能认成 S1（修复前为 null）');
  eq(milestoneFromTitle('S1 · x', ['S']), 'S1', 'M6 无前缀行为不变');
  eq(milestoneFromTitle('[Sub] 不是里程碑', ['S']), null, 'M7 非号段仍 null（反证）');
  eq(milestoneFromTitle('[Sub] S12 · x', ['S']), 'S12', 'M8 两位数号段');
}

function groupAcceptanceGuard(): void {
  ok(acceptanceUnavailable({ ran: false, reason: 'error' }), 'A1 验收异常（error）⇒ 不可用（应暂停）');
  ok(acceptanceUnavailable({ ran: false, reason: 'no_model' }), 'A2 无可用模型 ⇒ 不可用');
  ok(!acceptanceUnavailable({ ran: true, passed: true } as never), 'A3 已跑通过 ⇒ 不算不可用');
  ok(!acceptanceUnavailable({ ran: false, reason: 'no_user_criteria' }), 'A4 无用户判据 ⇒ 不暂停（仍走既有 WARN）');
  ok(!acceptanceUnavailable({ ran: false, reason: 'no_json' }), 'A5 模型回包不可解析 ⇒ 不暂停（给 agent 修正机会）');
  ok(!acceptanceUnavailable(null), 'A6 空 outcome ⇒ 不暂停（不猜）');
}

function groupParentTruth(): void {
  ok(isIncompleteCompletion({ completion_quality: { goal_achieved: false } }), 'P1 goal_achieved=false ⇒ 未达目标');
  ok(isIncompleteCompletion({ completion_quality: { goal_achieved: false, via: 'finalize_task' } }), 'P2 finalize 路径同样识别');
  ok(!isIncompleteCompletion({ completion_quality: { goal_achieved: true } }), 'P3 goal_achieved=true ⇒ 不算未达');
  const cf = read(`${A}/src/main/core/tools/control-finalize.ts`);
  ok(cf.includes("子任务“完成但未达目标”"), 'P4 父收口 warnings 点名未达子任务');
  ok(cf.includes("'$.parent_completion_incomplete'"), 'P5 未达子任务写入 ctx 供界面/复盘');
  ok(cf.includes("engine.parent_completion_strict"), 'P6 严格模式开关在册（缺省关）');
}

function groupWiring(): void {
  const cf = read(`${A}/src/main/core/tools/control-finalize.ts`);
  ok(cf.includes('acceptanceUnavailable(accOutcome)'), 'W1 finalize 调验收不可用判据');
  ok(cf.includes('PAUSE_REASON_AI_PROVIDER_FAILED'), 'W2 验收不可用暂停因由为 ai_provider_failed');
  ok(cf.includes('acceptance_unavailable: true'), 'W3 拒绝回执如实标注');
  const backfill = read('scripts/backfill_zx_20261202_5_milestones.ts');
  ok(backfill.includes('stripMilestoneTitlePrefix('), 'W4 回填脚本复用生产前缀判据（不另抄一份）');
  ok(backfill.includes("process.argv.includes('--apply')") && backfill.includes('dry-run'), 'W5 回填默认 dry-run、--apply 才写');
  ok(backfill.includes("status = 'completed'"), 'W6 只回填已完成任务');
}

function main(): void {
  console.log('\n=== zx_20261202_5 S3 里程碑前缀 ===');
  groupMilestone();
  console.log('\n=== zx_20261202_5 S3 验收不可用 ===');
  groupAcceptanceGuard();
  console.log('\n=== zx_20261202_5 S3 父收口真相 ===');
  groupParentTruth();
  console.log('\n=== zx_20261202_5 S3 接线 ===');
  groupWiring();
  console.log('\n=== build pins ===');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
