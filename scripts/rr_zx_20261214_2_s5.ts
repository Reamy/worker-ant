/**
 * zx_20261214_2 S5 受控复跑 —— 首屏「预估 / 效率 / 偏差」同源上屏。
 *
 * 判据（逐条对应方案 §S5「验收（机检）」）：
 *   S 同源：首屏三项（预估步数 / 实际步数 / 偏差%）都从**同一次** `deriveExecMetricsView` 的返回对象里取，
 *          页面与「预算账位」不得再各读一遍 `task_estimate` / `execution_metrics`（不另算第二份口径）。
 *   L 运行中实时：心跳 `liveMetricsOf` 命中时，实际步数与偏差都取 live 值，**不取**落账值（`estBiasLive=true`）。
 *   N 不回归：`stepsUsed` / `callsTotal` / `runsTotal` / `tokensUsed` 的取值与回退顺序逐档与改前一致，
 *          `budgetWaterOf` 换算与「预算水位」读数标记不受影响。
 *   M 未采集：三项都取不到 ⇒ 只写「未采集」，`actualSteps` 为 null（**不是 0**）；真记过 0 步则如实是 0。
 *   T 零新增色：偏差着色只走既有 `text-bad` / `text-warn` / `text-ok` / `text-ink-mute`。
 *
 * 纪律：断言文案不含失败字形「✗」（run-rr-all 以「✗」计失败记号）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { deriveExecMetricsView, liveMetricsOf, budgetWaterOf } from '../apps/worker-ant-desktop/src/main/core/exec-metrics.js';
import { estimateBiasOf } from '../apps/worker-ant-desktop/renderer/src/lib/estimate-bias.js';
import { estBiasToneOf } from '../apps/worker-ant-desktop/renderer/src/lib/format.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

const root = path.join(__dirname, '..');
const SEAT = 'apps/worker-ant-desktop/renderer/src/components/task/TaskBudgetSeat.tsx';
const PAGE = 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx';
const TRIPLE = 'apps/worker-ant-desktop/renderer/src/lib/estimate-bias.ts';
const METRICS = 'apps/worker-ant-desktop/src/main/core/exec-metrics.ts';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

const seat = read(SEAT);
const page = read(PAGE);
const triple = read(TRIPLE);
const metrics = read(METRICS);

/**
 * 只看**代码**、不看注释：本任务会在注释里解释「为何不读 task_estimate / execution_metrics」，
 * 若连同注释一起匹配，会把「声明纪律」误判成「违反纪律」。块注释与整行 `//` 注释都剥掉。
 */
const codeOnly = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
const seatCode = codeOnly(seat);
const tripleCode = codeOnly(triple);

// 一份「收口后」的标本：预估 40 步，落账实际 52 步，偏差 +30%
const settledCtx = {
  task_estimate: { steps: 40, tokens: 800_000, basedOn: 5 },
  execution_metrics: { stepsUsed: 52, callsTotal: 60, runsTotal: 2, totalTokens: 900_000, estBiasPct: 30 },
};

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【S】同源：三数出自同一次 exec-metrics 派生');

const settled = deriveExecMetricsView(settledCtx);
eq(settled.source, 'exec-metrics', 'S-1a 视图来源恒为 exec-metrics（首屏据此可判「不是页面另算的第二份」）');
eq(settled.estimateSteps, 40, 'S-1b 预估步数取 `task_estimate.steps`（40）');
eq(settled.estimateTokens, 800_000, 'S-1c 预估 Token 取 `task_estimate.tokens`');
eq(settled.stepsUsed, 52, 'S-1d 实际步数取 `execution_metrics.stepsUsed`（52）');
eq(settled.estBiasPct, 30, 'S-1e 偏差取 `execution_metrics.estBiasPct`（+30%）');
ok(settled.estBiasLive === false, 'S-1f 收口后偏差标记为非实时（读的是落账）');

const settledTriple = estimateBiasOf(settled);
eq(settledTriple.source, 'exec-metrics', 'S-2a 三数拼装的 source 与视图同一份（exec-metrics）');
eq(settledTriple.text, '预估 40 步 · 实际 52 步 · 偏差 +30%', 'S-2b 同一份视图 ⇒ 一行三数（预估/实际/偏差）');
eq(settledTriple.estimateSteps, settled.estimateSteps, 'S-2c 预估项与视图字段逐字相同（不二次换算）');
eq(settledTriple.actualSteps, settled.stepsUsed, 'S-2d 实际项与视图字段逐字相同');
eq(settledTriple.estBiasPct, settled.estBiasPct, 'S-2e 偏差项与视图字段逐字相同');

// 源码级：首屏读且只读这一份，不另读 ctx 字段
const seatDeriveCount = (seat.match(/deriveExecMetricsView\(/g) ?? []).length;
eq(seatDeriveCount, 1, 'S-3a 预算账位只派生一次（deriveExecMetricsView 调用点 = 1）');
ok(seat.includes('estimateBiasOf(execView)'), 'S-3b 三数拼装**直接吃** execView（不是自己再算一份）');
// 「不另读一份」判据用**允许名单**：预算账位本来就要读这几个写口字段（表单/闸模式），
// 除此之外的 ctx 字段一律不许读——预估 / 实际 / 偏差的字段读取只能发生在 exec-metrics。
// zx_20261218_2 B3（M-14）：`max_steps` 已归入 exec-metrics 单读点（ExecMetricsView.maxSteps），
//   账位只吃 `execView.maxSteps` ⇒ 允许名单恢复严格 4 键（不把步数上限当例外放进账位直读）。
const seatCtxKeys = [...seatCode.matchAll(/\bctx\.([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]);
const ALLOWED_CTX_KEYS = new Set(['max_tokens_per_task', 'max_cost_usd_per_task', 'cost_used', 'budget_gate_mode']);
const strayCtxKeys = seatCtxKeys.filter((k) => !ALLOWED_CTX_KEYS.has(k));
ok(strayCtxKeys.length === 0,
  'S-3c 预算账位不读 `task_estimate` / `execution_metrics`（ctx 只读预算写入用字段）',
  `ctx 读到的键：${[...new Set(seatCtxKeys)].join(',') || '(无)'}`);
ok(!/task_estimate/.test(seatCode) || !/ctx/.test(seatCode.split('task_estimate')[0].slice(-40)),
  'S-3c2 `task_estimate` 在账位里只出现在展示文案（title），不作取值来源');
ok(!/execution_metrics/.test(seatCode), 'S-3d 预算账位不读 `execution_metrics`（实际/偏差只在 exec-metrics 里取一次）');
ok(!/liveStatus/.test(seatCode), 'S-3e 预算账位不直读心跳原始对象（live 经 liveMetricsOf 归一化后注入）');
ok(/task_estimate/.test(metrics) && /execution_metrics/.test(metrics),
  'S-3f 两处字段读取都在 exec-metrics.ts 里（唯一读点）');
ok(/maxSteps:\s*positiveOrNull\(ctx\.max_steps\)/.test(metrics),
  'S-3f2 步数上限 `max_steps` 也在 exec-metrics.ts 单一读点派生（positiveOrNull：0/负/缺 ⇒ null）');
ok(!/\bctx\.max_steps\b/.test(seatCode),
  'S-3f3 预算账位不读 `ctx.max_steps`（步数上限只经 execView.maxSteps）');
ok((tripleCode.match(/task_estimate/g) ?? []).length === 0 && (tripleCode.match(/execution_metrics/g) ?? []).length === 0,
  'S-4a 三数拼装模块自己不读 ctx（只收 ExecMetricsView，不成为第二个读数点）');
ok(/export function estimateBiasOf/.test(triple), 'S-4b 三数拼装点唯一导出（estimateBiasOf）');

// 验收命令原文：grep -cE "estBiasPct|偏差|预估" .../TaskBudgetSeat.tsx ≥ 1
const seatGrep = (seat.match(/estBiasPct|偏差|预估/g) ?? []).length;
ok(seatGrep >= 1, 'S-5 可见：TaskBudgetSeat 命中「estBiasPct|偏差|预估」≥1', `命中 ${seatGrep} 处`);
ok(seat.includes('data-first-screen-badge="estimate-bias"'), 'S-6 首屏三数有专属标记（estimate-bias）');
ok(seat.includes("data-estimate-bias-part={p.key}"), 'S-7 三项逐项可定位（estimate / actual / bias 各自 DOM 标记）');

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【L】运行中实时：心跳命中 ⇒ 取 live、不取落账');

const liveRaw = { step: 12, totalTokens: 340_000, estBiasPct: 40 };
const live = liveMetricsOf(liveRaw);
ok(live != null, 'L-1 liveMetricsOf 命中心跳（step / totalTokens / estBiasPct 归一化）', JSON.stringify(live));
eq(live?.stepsUsed, 12, 'L-1b 心跳 step ⇒ stepsUsed');
eq(live?.estBiasPct, 40, 'L-1c 心跳 estBiasPct ⇒ 偏差实时值（40）');

const running = deriveExecMetricsView(settledCtx, live);
eq(running.stepsUsed, 12, 'L-2a 运行中实际步数取 live 12（**不取**落账 52）');
eq(running.tokensUsed, 340_000, 'L-2b 运行中 Token 取 live（不取落账 900000）');
eq(running.estBiasPct, 40, 'L-2c 运行中偏差取 live +40%（**不取**落账 +30%）');
ok(running.estBiasLive === true, 'L-2d 偏差标记为实时（estBiasLive=true）');
ok(running.live === true, 'L-2e 视图整体标为运行中');

const runningTriple = estimateBiasOf(running);
eq(runningTriple.actualSteps, 12, 'L-3a 首屏「实际」= live 步数');
eq(runningTriple.estBiasPct, 40, 'L-3b 首屏「偏差」= live 偏差');
ok(runningTriple.text.includes('实际 12 步') && runningTriple.text.includes('偏差 +40%'),
  'L-3c 首屏文案如实反映运行中三数', runningTriple.text);
eq(runningTriple.estimateSteps, 40, 'L-3d 运行中「预估」仍取开工预估（不随 live 变）');

// live 只有偏差没有步数时：偏差实时、步数仍读落账（各自独立回退，不整组切换）
const biasOnly = deriveExecMetricsView(settledCtx, liveMetricsOf({ estBiasPct: 55 }));
eq(biasOnly.estBiasPct, 55, 'L-4a 仅心跳偏差时：偏差取 live 55');
eq(biasOnly.stepsUsed, 52, 'L-4b 同一份视图里步数仍读落账 52（逐项回退，不整组连带）');

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【N】不回归：既有 steps / tokens / 调用数 / 水位口径不变');

eq(settled.callsTotal, 60, 'N-1a callsTotal 仍读 execution_metrics.callsTotal（60）');
eq(settled.runsTotal, 2, 'N-1b runsTotal 仍读 execution_metrics.runsTotal（2）');
const legacy = deriveExecMetricsView({ tokens_used: 300, steps_ledger: { used: 5 } });
ok(legacy.stepsUsed === 5 && legacy.tokensUsed === 300 && legacy.callsTotal === 0,
  'N-2 老任务无 execution_metrics ⇒ 仍回退 tokens_used / steps_ledger.used', JSON.stringify(legacy));
const junk = deriveExecMetricsView('not-json');
ok(junk.stepsUsed === 0 && junk.tokensUsed === 0 && junk.callsTotal === 0 && junk.runsTotal === 0,
  'N-3 脏 ctx 不抛、步数/Token/调用/重跑一律 0（与改前一致）');
const w = budgetWaterOf(250, 1000);
ok(w.waterPct === 0.25 && w.remainingTokens === 750, 'N-4a 水位换算不变（250/1000 ⇒ 25% · 剩 750）');
const noLimit = budgetWaterOf(1200, 0);
ok(noLimit.waterPct === null && noLimit.remainingTokens === null, 'N-4b 未设上限 ⇒ 不编百分比（不变）');

ok(seat.includes('data-first-screen-badge="budget-water"'), 'N-5a 「预算水位」读数标记仍在（未被三数挤掉）');
ok(seat.includes('累计真实已用'), 'N-5b 「累计真实已用 Token」读数仍在');
ok(seat.includes('预算水位'), 'N-5c 「预算水位」文案仍在');
ok(/formatTokens\(view\.effectiveTokenLimit\)/.test(seat), 'N-5d 生效上限显示走同一 formatter（不变）');
ok(seat.includes('effectiveBudgetOf') && seat.includes('budgetWaterOf'),
  'N-5e 上限算法（effectiveBudgetOf）与水位换算（budgetWaterOf）仍各只一处');
ok(/execView\.stepsUsed/.test(seat) && /execView\.tokensUsed/.test(seat),
  'N-5f 步数 / Token 读数仍取 execView（与三数同一份，不新开读点）');

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【M】未采集：不编 0，且「0 步」与「没记过」分得开');

const empty = estimateBiasOf(deriveExecMetricsView({}));
ok(empty.missing === true, 'M-1a 空 ctx + 无心跳 ⇒ 三项全缺（missing=true）');
eq(empty.text, '未采集', 'M-1b 三项全缺 ⇒ 整行只写「未采集」');
ok(empty.actualSteps === null, 'M-1c 未记过步数 ⇒ actualSteps=null（**不是 0**）', String(empty.actualSteps));

const estOnly = estimateBiasOf(deriveExecMetricsView({ task_estimate: { steps: 40, tokens: 100 } }));
ok(estOnly.missing === false, 'M-2a 只有预估 ⇒ 不是「全缺」（仍要显示能显示的那一项）');
ok(estOnly.text.includes('预估 40 步'), 'M-2b 预估如实显示', estOnly.text);
ok(estOnly.text.includes('实际 未采集') && estOnly.text.includes('偏差 未采集'),
  'M-2c 缺的两项逐项写「未采集」（不拿 0 顶替）', estOnly.text);
ok(!/实际 0 步/.test(estOnly.text), 'M-2d 不出现「实际 0 步」这种编造读数');

const zeroSteps = estimateBiasOf(deriveExecMetricsView({ execution_metrics: { stepsUsed: 0 } }));
eq(zeroSteps.actualSteps, 0, 'M-3a 真记过 0 步 ⇒ 如实是 0（与「没记过」区分）');
ok(zeroSteps.missing === false, 'M-3b 记过 0 步不算「三项全缺」');

const bad = deriveExecMetricsView({ execution_metrics: { estBiasPct: 'abc' }, task_estimate: { steps: 'x' } });
ok(bad.estBiasPct === null && bad.estimateSteps === null,
  'M-4 脏值（非数字偏差 / 非数字预估）⇒ null，不冒 NaN', JSON.stringify({ b: bad.estBiasPct, s: bad.estimateSteps }));
const zeroEst = deriveExecMetricsView({ task_estimate: { steps: 0, tokens: 0 } });
ok(zeroEst.estimateSteps === null && zeroEst.estimateTokens === null,
  'M-5 预估写 0 ⇒ 视为「未预估」（null），不显示「预估 0 步」');

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【T】零新增色：偏差着色只走既有分档 token');

const allowed = new Set(['text-bad', 'text-warn', 'text-ok', 'text-ink-mute']);
ok(allowed.has(estBiasToneOf(80)) && estBiasToneOf(80) === 'text-bad', 'T-1a 偏差 ≥50% ⇒ text-bad（既有 token）');
eq(estBiasToneOf(30), 'text-warn', 'T-1b 偏差 ≥25% ⇒ text-warn');
eq(estBiasToneOf(5), 'text-ok', 'T-1c 偏差 <25% ⇒ text-ok');
eq(estBiasToneOf(-80), 'text-bad', 'T-1d 省得太多也警觉（取绝对值）');
eq(estBiasToneOf(null), 'text-ink-mute', 'T-1e 没有偏差 ⇒ 中性色（不是 0%）');
ok(!/#[0-9a-fA-F]{3,8}\b/.test(triple) && !/style=\{\{\s*color/.test(triple),
  'T-2a 三数拼装模块零硬编码颜色（无 #hex / 无内联 color）');
ok(!/bg-\[#/.test(seat), 'T-2b 预算账位无新增自定义底色');
ok(seat.includes('estimate-bias') && triple.includes('estBiasToneOf'),
  'T-3 偏差着色经 format.ts 的 estBiasToneOf（分档只一处）');

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【P】页面侧也收拢到同一份（不再自成一段另算偏差）');
ok(/const estBiasPct = execView\.estBiasPct/.test(page),
  'P-1 页面 `estBiasPct` 直接取 execView（不再自读 ctx.execution_metrics.estBiasPct）');
ok(/const liveBias = execView\.estBiasLive \? execView\.estBiasPct : null/.test(page),
  'P-2 页面 `liveBias` 由 execView 分流（不再自读 liveStatus.estBiasPct）');
ok(!/const m = \(ctx as \{ execution_metrics\?: \{ estBiasPct\?: unknown \} \}\)\.execution_metrics/.test(page),
  'P-3 旧的「偏差自成一段」闭包已移除');

console.log(`\n[rr_zx_20261214_2_s5] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
