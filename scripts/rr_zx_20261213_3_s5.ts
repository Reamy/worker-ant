/**
 * zx_20261213_3 S5 受控回归：执行步数与对话轮次「做准」——口径唯一 + 预算水位实时 + 早点收口。
 *
 * 方案：plans/improve/zx_20261213_3.md §S5；本文件逐条对应 S5 的机检判据，
 * 一律**直跑真实现**（`exec-metrics` / `step-budget` 的纯函数），源码断言只用来证"接线只有一处"，
 * 不用"源码里 grep 某标识符存在"冒充行为。
 *
 * 分组：
 *   一 口径唯一：`deriveExecMetricsView` 是 stepsUsed / callsTotal / runsTotal / tokensUsed 的唯一派生点
 *                （行为：落账取数、运行中 live 覆盖、老任务回退），首屏（TaskBudgetSeat / TaskDetailPage）
 *                与账本（format.ts `stepsLedgerOf`）都调它，页面里不再自己 `Number(ctx.tokens_used)`
 *   二 预算水位：「预算水位」上首屏（TaskDetailPage grep ≥1 + badge），`budgetWaterOf` 换算（水位/剩余/超支/未设上限）
 *   三 早点收口：`resolveConcludeReadOnlySteps`（缺省 20 / 可配 / 脏值回落）+ `shouldInjectConcludeHint`
 *                + `buildConcludeHintText`，exec-step 只在"取值→判→注一次"处调它们（阈值不再硬写 20）
 *   Z build pins
 *
 * 运行：./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261213_3_s5.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { deriveExecMetricsView, budgetWaterOf } from '../apps/worker-ant-desktop/src/main/core/exec-metrics.js';
import {
  resolveConcludeReadOnlySteps,
  shouldInjectConcludeHint,
  buildConcludeHintText,
  CONCLUDE_READONLY_STEPS_DEFAULT,
  CONCLUDE_READONLY_STEPS_MIN,
  CONCLUDE_READONLY_STEPS_MAX,
} from '../apps/worker-ant-desktop/src/main/core/step-budget.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** 首屏「预算水位」的验收正则（与方案 §S5 机检命令逐字一致）。 */
const BUDGET_WATER_GREP = /stepsUsed|callsTotal|runsTotal|预算水位|budgetWater/g;

function main(): void {
  checkBuildPins(ok);

  // ───────────────────────── 一 口径唯一 ─────────────────────────
  console.log('\n【A】口径唯一：stepsUsed / callsTotal / runsTotal / tokensUsed 只经 exec-metrics 派生');

  const settled = deriveExecMetricsView({
    execution_metrics: { stepsUsed: 7, callsTotal: 12, runsTotal: 3, totalTokens: 1000 },
  });
  ok(settled.source === 'exec-metrics', 'A1 视图来源恒为 exec-metrics', settled.source);
  ok(settled.stepsUsed === 7 && settled.callsTotal === 12 && settled.runsTotal === 3 && settled.tokensUsed === 1000,
    'A2 收口后读同一份落账（步数/调用/重跑/Token）', JSON.stringify(settled));
  ok(settled.live === false, 'A3 无 live 时标记为非实时');

  const running = deriveExecMetricsView(
    { execution_metrics: { stepsUsed: 3, callsTotal: 4, runsTotal: 1, totalTokens: 500 } },
    { tokensUsed: 1500, stepsUsed: 9 },
  );
  ok(running.tokensUsed === 1500 && running.stepsUsed === 9 && running.live === true,
    'A4 运行中 live 值覆盖落账值（水位实时的基础）', JSON.stringify(running));

  const legacy = deriveExecMetricsView({ tokens_used: 300, steps_ledger: { used: 5 } });
  ok(legacy.tokensUsed === 300 && legacy.stepsUsed === 5 && legacy.callsTotal === 0,
    'A5 老任务无 execution_metrics ⇒ 回退 tokens_used / steps_ledger.used（读不到不补假数）', JSON.stringify(legacy));

  const junk = deriveExecMetricsView('not-json');
  ok(junk.stepsUsed === 0 && junk.tokensUsed === 0 && junk.callsTotal === 0, 'A6 脏 ctx 不抛、一律 0');

  const seat = read('apps/worker-ant-desktop/renderer/src/components/task/TaskBudgetSeat.tsx');
  const page = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  const fmt = read('apps/worker-ant-desktop/renderer/src/lib/format.ts');
  ok(seat.includes('deriveExecMetricsView'), 'A7 首屏「预算账位」读 exec-metrics 同一份');
  ok(!seat.includes('Number(ctx.tokens_used)'), 'A8 首屏不再另算第二份 tokens（Number(ctx.tokens_used) 已删）');
  ok(!seat.includes('usageMetrics'), 'A9 callsTotal/runsTotal 不再自抄一份字段读取');
  ok(page.includes('deriveExecMetricsView') && page.includes('budgetWaterOf'),
    'A10 任务详情页首屏读数与水位换算同源（exec-metrics 一处）');
  ok(fmt.includes('deriveExecMetricsView') && !fmt.includes('c.execution_metrics?.stepsUsed'),
    'A11 账本侧步骤账（stepsLedgerOf）也走同一份派生，不再自算');
  const execMetricsSrc = read('apps/worker-ant-desktop/src/main/core/exec-metrics.ts');
  ok(execMetricsSrc.includes('export function deriveExecMetricsView') && execMetricsSrc.includes('export function budgetWaterOf'),
    'A12 唯一派生点与水位换算都在 exec-metrics.ts 导出');

  // ───────────────────────── 二 预算水位上首屏 ─────────────────────────
  console.log('\n【B】预算水位：首屏常驻 + 运行中实时 + 换算一处');

  const hit = (page.match(BUDGET_WATER_GREP) ?? []).length;
  ok(hit >= 1, 'B1 TaskDetailPage grep 命中「步数/水位」词表 ≥1', `命中 ${hit} 处`);
  ok(page.includes('data-budget-water'), 'B2 首屏有预算水位的专属徽标（运行中随心跳刷新）');
  ok(page.includes('live={liveExecMetrics}'), 'B3 运行中实时值（心跳）注入预算账位');
  ok(seat.includes('budgetWaterOf') && seat.includes('预算水位'), 'B4 预算账位常驻「预算水位」且经同一换算');

  const w = budgetWaterOf(250, 1000);
  ok(w.waterPct === 0.25 && w.remainingTokens === 750, 'B5 水位 = 已用/上限，剩余 = 上限-已用', JSON.stringify(w));
  const over = budgetWaterOf(1200, 1000);
  ok(over.waterPct === 1.2 && over.remainingTokens === -200, 'B6 超支如实（水位>1、剩余为负）', JSON.stringify(over));
  const noLimit = budgetWaterOf(1200, 0);
  ok(noLimit.waterPct === null && noLimit.remainingTokens === null, 'B7 未设上限 ⇒ 不编百分比');
  const zeroUsed = budgetWaterOf(0, 1000);
  ok(zeroUsed.waterPct === 0 && zeroUsed.remainingTokens === 1000, 'B8 未用 ⇒ 0% / 满额剩余');

  // ───────────────────────── 三 早点收口 ─────────────────────────
  console.log('\n【C】早点收口：连续只读步触阈值时注入收口提示（判定与文案一处）');

  ok(resolveConcludeReadOnlySteps(undefined) === 20, 'C1 未配置 ⇒ 缺省 20 步', `缺省 ${CONCLUDE_READONLY_STEPS_DEFAULT}`);
  ok(resolveConcludeReadOnlySteps('5') === 5, 'C2 setting 可配（5 步）');
  ok(resolveConcludeReadOnlySteps(String(CONCLUDE_READONLY_STEPS_MIN - 1)) === CONCLUDE_READONLY_STEPS_DEFAULT,
    'C3 低于下限视为脏值 ⇒ 回落缺省');
  ok(resolveConcludeReadOnlySteps(String(CONCLUDE_READONLY_STEPS_MAX + 1)) === CONCLUDE_READONLY_STEPS_DEFAULT,
    'C4 高于上限视为脏值 ⇒ 回落缺省');
  ok(resolveConcludeReadOnlySteps('abc') === CONCLUDE_READONLY_STEPS_DEFAULT, 'C5 非数 ⇒ 回落缺省');

  ok(shouldInjectConcludeHint(19, 20) === false, 'C6 19 步（阈值 20）不提示');
  ok(shouldInjectConcludeHint(20, 20) === true, 'C7 连续只读步到阈值 ⇒ 注入收口提示');
  ok(shouldInjectConcludeHint(21, 20) === true, 'C8 超过阈值同样算「该收口」');
  ok(shouldInjectConcludeHint(0, 20) === false, 'C9 0 步不提示');
  ok(shouldInjectConcludeHint(5, 5) === true, 'C10 阈值可配后按配置判定（5 步即触发）');
  const hint = buildConcludeHintText(20, 20);
  ok(hint.includes('收口') && hint.includes('20') && hint.includes('write_file'),
    'C11 文案说清「直接落笔 or 按现有信息收口」并带阈值', hint.slice(0, 60));

  const stepSrc = read('apps/worker-ant-desktop/src/main/core/exec-step.ts');
  ok(stepSrc.includes('shouldInjectConcludeHint') && stepSrc.includes('buildConcludeHintText'),
    'C12 执行体只在「取值 → 判 → 注一次」处调同一份判定/文案');
  ok(stepSrc.includes('CONCLUDE_READONLY_STEPS_SETTING_KEY') && stepSrc.includes('resolveConcludeReadOnlySteps'),
    'C13 引擎读可配阈值（setting 键与判据同源）');
  ok(!stepSrc.includes('readOnlySteps === 20'), 'C14 阈值不再硬写 20（收拢为一处可配）');
  // zx_20261218_3 S1（M-06）改钉为更强形状：由布尔「只提示一次」升级为「0–3 级别单调递进、每级各响一次、
  //   非只读步归零」（concludeHintLevel + readOnlyStepsAtLastHint + 仅当 esc.level > curLevel 才注入）。
  //   不是放宽：旧布尔 concludeHintFired 已删，行为由新 rr（rr_zx_20261218_3_s1）回放证。
  ok(stepSrc.includes('concludeHintLevel') && !stepSrc.includes('concludeHintFired'),
    'C15 提示级别单调递进（concludeHintLevel 0–3；旧布尔 concludeHintFired 已删）');
  ok(stepSrc.includes('readOnlyStepsAtLastHint') && stepSrc.includes('buildConcludeHintEscalation'),
    'C15b 升级判据/文案由 step-budget 的 buildConcludeHintEscalation 一处产出，提示时记录只读步位');
  ok(/esc\.level\s*<=\s*curLevel/.test(stepSrc) || /esc\.level\s*>\s*curLevel/.test(stepSrc),
    'C15c 同级不重复注入（仅当级别高于已提示级别才注入）');
  ok(/d\.readOnlySteps = 0;\s*\n\s*d\.concludeHintLevel = 0;/.test(stepSrc),
    'C15d 非只读步归零（readOnlySteps 与 concludeHintLevel 一起归零）');
  const keys = read('apps/worker-ant-desktop/src/main/core/settings-keys.ts');
  ok(keys.includes("CONCLUDE_READONLY_STEPS_SETTING_KEY = 'engine.conclude_readonly_steps'"),
    'C16 setting 键字面量只此一处（engine.conclude_readonly_steps）');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
