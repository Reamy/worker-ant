/**
 * zx_20261205_2「账·衡·验」受控回归。
 *
 * A2 纯函数：`reconcileUsage`（逐步累加 vs result.usage 对账）、`usagePairOf`（旁路 input/output）、
 *   `buildUsageBreakdown`（main/side/prelude/bg/total）、`priceUsage`（按 1k 单价计价）。
 * A1 静态：`token-estimate` 不再做 `cur − prev`；`exec-step` 仍走 `stepTokenDelta` 一处真源。
 *
 * 判据读去注释后的代码；断言文案不含失败字形（全量 rr 汇总器按字形计数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
// zx_20261208_1 S1「一屏一事」：两个开关的键/标签随分区下沉 `lib/settings-options.ts`（标签同源），
//   读整份设置面（断言本身不变：GUI 读写口在册且标签与键同源）。
import { readSettingsSource } from './lib/settings-src.js';
import {
  reconcileUsage,
  usagePairOf,
  usagePairFromRaw,
  buildUsageBreakdown,
  priceUsage,
  contextWaterOf,
} from '../apps/worker-ant-desktop/src/main/core/usage-accounting.js';
import { addSideUsage } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import { buildContextLedgerView } from '../apps/worker-ant-desktop/src/main/core/context-ledger-view.js';
import { extractMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';
import { groupChecksByRun } from '../apps/worker-ant-desktop/src/main/core/run-checks-view.js';
import { stepsLedgerOf } from '../apps/worker-ant-desktop/renderer/src/lib/format.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const root = path.join(__dirname, '..');
const readCode = (p: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(root, p), 'utf-8')).join('\n');
const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const eqOk = (a: unknown, b: unknown, label: string): void =>
  ok(eq(a, b), label, `actual=${JSON.stringify(a)} expected=${JSON.stringify(b)}`);

async function main(): Promise<void> {
  console.log('\n【A1】一处真源：不再做 cur − prev 差分');
  {
    const tokenEstimate = readCode('apps/worker-ant-desktop/src/main/core/token-estimate.ts');
    ok(!/curPrompt\s*-\s*input\.prevPrompt/.test(tokenEstimate),
      'A1-1 token-estimate 不再用 curPrompt − prevPrompt 求增量');
    ok(!/curComp\s*-\s*input\.prevComp/.test(tokenEstimate),
      'A1-2 token-estimate 不再用 curComp − prevComp 求增量');
    ok(/Math\.max\(0,\s*curPrompt\)/.test(tokenEstimate) && /Math\.max\(0,\s*curComp\)/.test(tokenEstimate),
      'A1-3 usage 在场 ⇒ 本步值逐字采用（仅做非负钳位）');
    const step = readCode('apps/worker-ant-desktop/src/main/core/exec-step.ts');
    ok(/stepTokenDelta\(\{/.test(step), 'A1-4 exec-step 仍走 stepTokenDelta（一处真源）');
  }

  console.log('\n【A2】usage 对账（result.usage 是官方所有步之和）');
  {
    eqOk(reconcileUsage({ stepPrompt: 1500, stepComp: 400, official: { promptTokens: 1500, completionTokens: 400 } }),
      { prompt: 1500, completion: 400, reconciled: 'ok' },
      'A2-1 逐步累加与官方值一致 ⇒ ok');
    eqOk(reconcileUsage({ stepPrompt: 1500, stepComp: 400, official: { promptTokens: 1200, completionTokens: 300 } }),
      { prompt: 1200, completion: 300, reconciled: 'mismatch' },
      'A2-2 不一致 ⇒ mismatch 且以官方值为准（1200/300）');
    eqOk(reconcileUsage({ stepPrompt: 1500, stepComp: 400, official: undefined }),
      { prompt: 1500, completion: 400, reconciled: 'fallback' },
      'A2-3 官方值缺失 ⇒ 回退逐步累加值（fallback），不写 0');
    eqOk(reconcileUsage({ stepPrompt: 1500, stepComp: 400, official: { promptTokens: NaN, completionTokens: 0 } }),
      { prompt: 1500, completion: 400, reconciled: 'fallback' },
      'A2-4 官方值为 NaN ⇒ fallback');
    eqOk(reconcileUsage({ stepPrompt: 1500, stepComp: 400, official: { promptTokens: -1, completionTokens: 5 } }),
      { prompt: 1500, completion: 400, reconciled: 'fallback' },
      'A2-5 官方值为负 ⇒ fallback');
    eqOk(reconcileUsage({ stepPrompt: 0, stepComp: 0, official: { promptTokens: 0, completionTokens: 0 } }),
      { prompt: 0, completion: 0, reconciled: 'fallback' },
      'A2-6 官方值全 0（等价缺席）⇒ fallback');
    const ex = readCode('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
    const sdk = readCode('apps/worker-ant-desktop/src/main/core/run-stream-sdk.ts');
    // zx_20261205_4 A：`streamText` 与 `result.usage` 已搬进 run-stream-sdk（旧单次分支 `runLegacyStream`）。
    ok(/await result\.usage/.test(sdk), 'A2-7 收口真读 result.usage（run-stream-sdk）');
    ok(/reconcileUsage\(/.test(ex), 'A2-8 走纯函数 reconcileUsage（不内联第二套）');
    const persistSrc = readCode('apps/worker-ant-desktop/src/main/core/exec-usage-persist.ts');
    ok(/usage_reconciled/.test(persistSrc), 'A2-9 对账结果落账 usage_reconciled（exec-usage-persist）');
    ok(/mergeFinalizeChecks\([\s\S]*?usage 对账不一致/.test(ex) || /usage 对账不一致/.test(ex),
      'A2-10 不一致留可回查 WARN');
  }

  console.log('\n【A2b】旁路 usage 对与计价');
  {
    eqOk(usagePairOf({ usage: { promptTokens: 100, completionTokens: 20 }, text: 'x' }, 'p'),
      { input: 100, output: 20 },
      'A2b-1 有 usage ⇒ input/output 逐字取');
    eqOk(usagePairOf({ usage: { promptTokens: 500, outputTokens: 80 }, text: 'x' }, 'p'),
      { input: 500, output: 80 },
      'A2b-2 outputTokens 形同样认');
    eqOk(usagePairOf({ text: '0123456789' }, 'x'.repeat(400)),
      { input: 100, output: 3, estimated: true },
      'A2b-3 缺 usage ⇒ 按字÷4 估并标 estimated');
    eqOk(buildUsageBreakdown({
      main: { input: 100, output: 20 },
      side: { input: 30, output: 5 },
      prelude: { input: 10, output: 2 },
      bg_review: { input: 7, output: 1 },
    }).total, { input: 147, output: 28 },
      'A2b-4 total = main + side + prelude + bg（147/28）');
    ok(buildUsageBreakdown({ side: { input: 1, output: 0, estimated: true } }).total.estimated === true,
      'A2b-5 任一源 estimated ⇒ total 标 estimated');
    ok(Math.abs(priceUsage({ input: 1000, output: 1000 }, 0.002, 0.008) - 0.01) < 1e-9,
      'A2b-6 1000 输入 + 1000 输出 @0.002/0.008 = 0.01');
  }

  console.log('\n【A3】旁路/预读/复盘并入 usage_breakdown');
  {
    const acc: { sideTokens?: number; sideUsage?: { input: number; output: number; estimated?: boolean } } = { sideTokens: 0 };
    addSideUsage(acc, { input: 100, output: 20 });
    addSideUsage(acc, { input: 30, output: 5, estimated: true });
    eqOk(acc.sideUsage, { input: 130, output: 25, estimated: true },
      'A3-1 旁路 input/output 逐次累加（130/25，estimated 传播）');
    eqOk(acc.sideTokens, 155, 'A3-2 sideTokens = input+output（130+25）');
    addSideUsage(acc, { input: 0, output: 0 });
    eqOk(acc.sideTokens, 155, 'A3-3 全 0 不累加（不写空行）');
    eqOk(usagePairFromRaw({ tokens_in: 774, tokens_out: 299 }), { input: 774, output: 299 },
      'A3-4 prelude_usage 形状（tokens_in/out）');
    eqOk(usagePairFromRaw({ estTokens: 2697 }), { input: 0, output: 2697, estimated: true },
      'A3-5 bg_review_usage estTokens ⇒ output 估并标 estimated');
    eqOk(usagePairFromRaw(undefined), { input: 0, output: 0 },
      'A3-6 未记录 ⇒ 0/0（不编数）');
    const ex = readCode('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
    const persistSrc2 = readCode('apps/worker-ant-desktop/src/main/core/exec-usage-persist.ts');
    ok(/ctxJson\.usage_breakdown\s*=\s*breakdown/.test(persistSrc2), 'A3-7 落账出口写 usage_breakdown（exec-usage-persist）');
    ok(/ctxJson:\s*fctx/.test(ex) && /persistMainUsage\(/.test(ex), 'A3-8 finalize 收口走同一落账出口（fctx）');
    const accSrc = readCode('apps/worker-ant-desktop/src/main/core/exec-acceptance.ts');
    const closeSrc = readCode('apps/worker-ant-desktop/src/main/core/exec-close.ts');
    const finSrc = readCode('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
    ok(/addSideUsage\(/.test(accSrc) && /addSideUsage\(/.test(closeSrc) && /addSideUsage\(/.test(finSrc),
      'A3-9 验收/收口校验/finalize 三处旁路都改走 addSideUsage');
    const jobs = readCode('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
    ok(/usage_breakdown\s*=\s*bd/.test(jobs) && /bg_review:/.test(jobs), 'A3-10 后台复盘回写 bg_review');
  }

  console.log('\n【A4】上下文水位看最后一步 prompt');
  {
    eqOk(contextWaterOf({ lastPromptTokens: 156000, initialChars: 43897, windowTokens: 1_000_000 }),
      { tokens: 156000, pct: 16, source: 'prompt' },
      'A4-1 有 prompt ⇒ tokens=156000 / pct=16（不再加累计值）');
    eqOk(contextWaterOf({ lastPromptTokens: 0, initialChars: 43897, windowTokens: 1_000_000 }),
      { tokens: 10975, pct: 1, source: 'estimate' },
      'A4-2 usage 缺席 ⇒ 开局字符÷4 回退并标 estimate');
    eqOk(contextWaterOf({ lastPromptTokens: 5000, initialChars: 0, windowTokens: 0 }),
      { tokens: 5000, pct: 0, source: 'prompt' },
      'A4-3 未知窗口 ⇒ pct=0（不编比例）');
    const step = readCode('apps/worker-ant-desktop/src/main/core/exec-step.ts');
    ok(/contextWaterOf\(\{/.test(step), 'A4-4 水位走纯函数 contextWaterOf');
    ok(!/estimateTokensFromChars\(d\.ctxAssembledChars\)\s*\+\s*d\.totalTokensUsed/.test(step),
      'A4-5 反证：不再用「初始快照 + 累计 token」');
    ok(/contextWaterSource:\s*water\.source/.test(step), 'A4-6 水位来源上屏（prompt/estimate）');
  }

  console.log('\n【A5】双计数器 + 两个开关（真值展示 / 旧值闸）');
  {
    const sb = readCode('apps/worker-ant-desktop/src/main/core/settings-bool.ts');
    ok(/engine\.usage_accounting_v2/.test(sb) && /engine\.token_gate_on_real_usage/.test(sb),
      'A5-1 两个开关在 BOOL_SETTING_KEYS 在册');
    const sp = stripKeepingLines(readSettingsSource(root)).join('\n');
    ok(/engine\.usage_accounting_v2/.test(sp) && /engine\.token_gate_on_real_usage/.test(sp),
      'A5-2 renderer 设置页有 GUI 读写口（标签同源）');
    const step = readCode('apps/worker-ant-desktop/src/main/core/exec-step.ts');
    ok(/legacyPromptTokens/.test(step) && /legacyTokensUsed/.test(step) && /legacyCostUsed/.test(step),
      'A5-3 exec-step 同时维护真值/旧值双计数器');
    ok(/budget_gate_ratio/.test(step) && /budget_gate_mode/.test(step) && /budgetGateBand/.test(step),
      'A5-4 真值比例与闸比例分列（budget_usage_ratio / budget_gate_ratio）');
    ok(/d\.tokenGateOnReal \? d\.totalTokensUsed : d\.legacyTokensUsed/.test(step),
      'A5-5 闸按 tokenGateOnReal 选真值/旧值');
    const ex = readCode('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
    ok(/engine\.usage_accounting_v2/.test(ex) && /engine\.token_gate_on_real_usage/.test(ex),
      'A5-6 执行体在 run 起点读两个开关');
    ok(/记账口径已修正/.test(readCode('apps/worker-ant-desktop/src/main/core/exec-usage-persist.ts')), 'A5-7 迁移宽限期写可回查 WARN（落账出口）');
    ok(/const accTokens = d\.usageAccountingV2 \? d\.totalTokensUsed : d\.legacyTokensUsed/.test(step),
      'A5-8 usage_accounting_v2=false ⇒ 展示/落账也回旧口径');
  }

  console.log('\n【A6】ANS 账单用真值');
  {
    const step = readCode('apps/worker-ant-desktop/src/main/core/exec-step.ts');
    ok(/tokens_in:\s*stepPrompt\s*,\s*tokens_out:\s*stepComp/.test(step),
      'A6-1 agent-step 账单 tokens_in/out 取真值 stepPrompt/stepComp');
    ok(!/tokens_in:\s*legacyPrompt/.test(step), 'A6-2 反证：账单不取旧值 legacyPrompt');
    ok(/cost:\s*stepCostCny/.test(step), 'A6-3 账单费用与真值同一把尺');
  }

  console.log('\n【A7】上下文账 UI 口径');
  {
    const raw = JSON.stringify({
      execution_metrics: { token_breakdown: { tokens: { system: 100 }, totalTokens: 100, budgetTokens: 850000 } },
      cost_estimate: { inputTokens: 1000, outputTokens: 200, cost: 0.0036, all_in_cost: 0.005, usage_reconciled: 'mismatch' },
      usage_breakdown: { total: { input: 1300, output: 230 } },
    });
    const view = buildContextLedgerView(raw).ledger;
    eqOk([view?.inputTokens, view?.outputTokens, view?.cost, view?.allInInput, view?.allInOutput, view?.allInCost, view?.usageReconciled],
      [1000, 200, 0.0036, 1300, 230, 0.005, 'mismatch'],
      'A7-1 主循环/全口径/对账态各取真源');
    const noBd = buildContextLedgerView(JSON.stringify({
      execution_metrics: { token_breakdown: { totalTokens: 100 } },
      cost_estimate: { inputTokens: 10, outputTokens: 2, cost: 0.0001 },
    })).ledger;
    eqOk([noBd?.allInInput, noBd?.allInOutput, noBd?.allInCost, noBd?.usageReconciled], [null, null, null, null],
      'A7-2 旧任务无 usage_breakdown ⇒ null（不补 0）');
    const ledger = readCode('apps/worker-ant-desktop/renderer/src/components/task/TaskContextLedger.tsx');
    ok(/初始上下文\+产出/.test(ledger) && /累计实报（主循环）/.test(ledger) && /全口径（含旁路\/预读\/复盘）/.test(ledger),
      'A7-3 三个数分开命名（快照 / 主循环实报 / 全口径）');
    ok(/上下文裁剪线/.test(ledger), 'A7-4 850K 标为裁剪线，不再叫「预算」');
    ok(/快照/.test(ledger) && /不可相加/.test(ledger), 'A7-5 脚注说清「合计是快照、不可相加」');
    const meta = readCode('apps/worker-ant-desktop/renderer/src/components/task/TaskMetaStrip.tsx');
    ok(/初始上下文\+产出/.test(meta), 'A7-6 徽标条同词表（第二落点已同步）');
  }

  console.log('\n【B】里程碑判据抽取（章节作用域 + 两种写法）');
  {
    const doc = [
      '> 里程碑编号：S1–S3',
      '',
      '### S1 独立行写法',
      '**S1 验收判据**',
      '- 甲一',
      '- 甲二',
      '',
      '### S2 行内写法',
      '- **验收判据**：乙零',
      '- 乙一',
      '- 乙二',
      '',
      '### S3 空判据',
      '这里只有描述，没有判据。',
      '',
      '### S4 表列兜底',
      '',
      '| 里程碑 | 名称 | 完成判据 |',
      '|---|---|---|',
      '| S4 | 表列 | 丁一 / 丁二 |',
    ].join('\n');
    const s1 = extractMilestoneBrief(doc, 'S1');
    ok((s1?.acceptance ?? '').includes('甲一') && (s1?.acceptance ?? '').includes('甲二'),
      'B-1 独立行 `**S1 验收判据**` 仍可抽');
    const s2 = extractMilestoneBrief(doc, 'S2');
    ok((s2?.acceptance ?? '').includes('乙零') && (s2?.acceptance ?? '').includes('乙一') && (s2?.acceptance ?? '').includes('乙二'),
      'B-2 行内 `- **验收判据**：` + 后续 bullet 可抽');
    const s3 = extractMilestoneBrief(doc, 'S3');
    ok((s3?.acceptance ?? '') === '', 'B-3 空判据仍为空（不拿别的章节凑数）');
    const s4 = extractMilestoneBrief(doc, 'S4');
    ok((s4?.acceptance ?? '').includes('丁一'), 'B-4 排期表「完成判据」列兜底仍在');
    // 章节隔离：S2 章节里没有 S1 的判据；旧全文扫法会把 S1 的判据错给 S2。
    const isolated = [
      '### S1 甲',
      '**验收判据**',
      '- 只属于 S1',
      '',
      '### S2 乙',
      '无判据',
    ].join('\n');
    ok((extractMilestoneBrief(isolated, 'S2')?.acceptance ?? '') === '',
      'B-5 反证：不把 S1 的无前缀判据跨章节抽给 S2');
    const src = readCode('apps/worker-ant-desktop/src/main/core/plan-milestone-brief.ts');
    ok(src.includes('acceptanceFromSection') && src.includes('[-*]'),
      'B-6 抽取器按章节 + 接受行内写法（一处真源）');
    const lintSrc = readCode('apps/worker-ant-desktop/src/main/core/plan-doc-lint.ts');
    ok(/\*\*验收判据\*\*/.test(lintSrc) && /独立行/.test(lintSrc),
      'B-7 lint 文案同步列出两种可接受写法');
  }

  console.log('\n【C】收口可见性（按 run 分组 / 重试确认 / updated_at）');
  {
    const g = groupChecksByRun([
      '[WARN] [run aaa] 旧警告',
      '[PASS] [run aaa] 旧通过',
      '[WARN] [run bbb] 新警告',
      '[PASS] [run bbb] 新通过',
      '[INFO] 无 run 前缀的旧行',
    ]);
    eqOk([g.current, g.history, g.currentRunId],
      [['[WARN] [run bbb] 新警告', '[PASS] [run bbb] 新通过', '[INFO] 无 run 前缀的旧行'], ['[WARN] [run aaa] 旧警告', '[PASS] [run aaa] 旧通过'], 'bbb'],
      'C1-1 当前 run 进 current，历史 run 折叠；无前缀行留 current');
    eqOk(groupChecksByRun(['[PASS] 无前缀1', '[WARN] 无前缀2']),
      { current: ['[PASS] 无前缀1', '[WARN] 无前缀2'], history: [], currentRunId: null },
      'C1-2 旧任务全无前缀 ⇒ 渲染不变');
    eqOk(groupChecksByRun([]), { current: [], history: [], currentRunId: null }, 'C1-3 空数组');
    const close = readCode('apps/worker-ant-desktop/renderer/src/components/task/TaskCloseMeta.tsx');
    ok(/groupChecksByRun/.test(close) && /查看历史轮次 checks/.test(close),
      'C1-4 收口 UI 用分组函数 + 历史折叠');
    const page = readCode('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
    const dialog = readCode('apps/worker-ant-desktop/renderer/src/lib/dialog.tsx');
    ok(/confirmRetireBeforeRetry/.test(page) && /重试（清空重跑）会退休当前/.test(dialog),
      'C2-1 重试前确认成果退休（页面调 helper，文案在 dialog）');
    ok(/当前无成果（退休/.test(page), 'C4-1 completed 且零当前成果时有提示');
    const dlc = readCode('apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.ts');
    ok(/INSERT INTO wa_deliverables[\s\S]*updated_at[\s\S]*datetime\('now'\)/.test(dlc),
      'C3-1 新建交付物写 updated_at');
  }

  console.log('\n【D】验收覆盖提示（非阻断）');
  {
    const tasks = readCode('apps/worker-ant-desktop/renderer/src/pages/TasksPage.tsx');
    ok(/countReqBullets/.test(tasks) && /acceptanceCount/.test(tasks) && /题面有/.test(tasks),
      'D1-1 创建/编辑表单有「题面 N 条 / 验收 M 条」提示（不阻断提交）');
  }

  console.log('\n【E】目视发现：步数账回退');
  {
    eqOk(stepsLedgerOf({ steps_ledger: { used: 5, estimate: 10 } }), { used: 5, estimate: 10 },
      'E-1 有 steps_ledger ⇒ 原样使用');
    eqOk(stepsLedgerOf({ execution_metrics: { stepsUsed: 46 } }), { used: 46 },
      'E-2 旧任务无 steps_ledger ⇒ 回退 execution_metrics.stepsUsed（46）');
    ok(stepsLedgerOf(null) === null && stepsLedgerOf({ execution_metrics: { stepsUsed: 0 } }) === null,
      'E-3 都没有/为 0 ⇒ null（不把未记录说成 0 步有账）');
  }

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[rr_zx_20261205_2] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
