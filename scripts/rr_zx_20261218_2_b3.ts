/**
 * zx_20261218_2 B3 受控回归 —— M-14：`max_steps` 归入 `exec-metrics` 单读点（UI 同源收口）。
 *
 * 病根：zx_20261218_1 S3 在 `TaskBudgetSeat.tsx` 直读 `ctx.max_steps` 喂给 `estimateBudgetView`，
 *   撞既有 `rr_zx_20261214_2_s5` S-3c 的 ctx 允许名单；S5 临时把 `max_steps` 增列进允许名单。
 * 收口：`ExecMetricsView` 增 `maxSteps: number | null`，`deriveExecMetricsView` 从同一份 ctx 用
 *   `positiveOrNull(ctx.max_steps)` 口径派生（缺 / 0 / 负 ⇒ null，**不编 0**）；
 *   `TaskBudgetSeat.tsx` 改吃 `execView.maxSteps`，不再直读 `ctx.max_steps`；
 *   `rr_zx_20261214_2_s5` 允许名单恢复严格 4 键。
 *
 * 断言：
 *   M 有值 / 缺省 / 0 / 负 / 脏值 两侧（positiveOrNull 口径）；
 *   S 账位源码无 `ctx.max_steps`、只吃 `execView.maxSteps`；
 *   U exec-metrics 为唯一读点（两文件间：读 `ctx.max_steps` 的只有它）。
 *
 * 纪律：断言文案不含失败字形（run-rr-all 以该字形计失败记号）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { deriveExecMetricsView } from '../apps/worker-ant-desktop/src/main/core/exec-metrics.js';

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
const METRICS = 'apps/worker-ant-desktop/src/main/core/exec-metrics.ts';
const SEAT = 'apps/worker-ant-desktop/renderer/src/components/task/TaskBudgetSeat.tsx';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const codeOnly = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

const metrics = read(METRICS);
const seat = read(SEAT);
const seatCode = codeOnly(seat);

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【M】maxSteps 派生口径：有值取真值，缺省 / 0 / 负 / 脏值 ⇒ null（不编 0）');

const withSteps = deriveExecMetricsView({ max_steps: 451 });
eq(withSteps.maxSteps, 451, 'M-1 有值标本：ctx.max_steps=451 ⇒ execView.maxSteps=451');

const missing = deriveExecMetricsView({});
eq(missing.maxSteps, null, 'M-2 缺省标本：无 max_steps ⇒ maxSteps=null（不编 0）');

const zero = deriveExecMetricsView({ max_steps: 0 });
eq(zero.maxSteps, null, 'M-3 0 值标本：max_steps=0 ⇒ maxSteps=null（不把 0 当步数上限）');

const negative = deriveExecMetricsView({ max_steps: -5 });
eq(negative.maxSteps, null, 'M-4 负值标本：max_steps=-5 ⇒ maxSteps=null');

const dirty = deriveExecMetricsView({ max_steps: 'abc' });
eq(dirty.maxSteps, null, 'M-5 脏值标本：max_steps 非数字 ⇒ maxSteps=null（不冒 NaN）');

const numericStr = deriveExecMetricsView({ max_steps: '451' });
eq(numericStr.maxSteps, 451, 'M-6 数字串标本：max_steps="451" ⇒ maxSteps=451（positiveOrNull 同口径）');

const withLive = deriveExecMetricsView({ max_steps: 451 }, { tokensUsed: 100, stepsUsed: 3 });
eq(withLive.maxSteps, 451, 'M-7 运行中 live 只覆盖步数/Token，不覆盖步数上限（仍取 ctx.max_steps=451）');

const withEstimate = deriveExecMetricsView({ max_steps: 451, task_estimate: { steps: 287, tokens: 40_076_316 } });
ok(withEstimate.maxSteps === 451 && withEstimate.estimateSteps === 287,
  'M-8 步数上限与估算同出同一份 execView（maxSteps=451 / estimateSteps=287）',
  JSON.stringify({ maxSteps: withEstimate.maxSteps, estimateSteps: withEstimate.estimateSteps }));

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【S】账位同源：TaskBudgetSeat 只吃 execView.maxSteps，源码无 ctx.max_steps');

ok(/maxSteps:\s*execView\.maxSteps/.test(seat),
  'S-1 账位把 execView.maxSteps 喂给 estimateBudgetView');
ok(!/\bctx\.max_steps\b/.test(seatCode),
  'S-2 账位代码（剥注释）里没有 ctx.max_steps 直读');
ok(!/Number\([^)]*max_steps/.test(seatCode),
  'S-3 账位无 Number(...max_steps) 自转换（换算只在 exec-metrics）');
ok(!/maxSteps:\s*null|maxSteps:\s*undefined/.test(seatCode),
  'S-4 账位不自行编 maxSteps 缺省值（直传 execView.maxSteps）');

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【U】单读点：账位↔exec-metrics 之间，读 ctx.max_steps 的只有 exec-metrics');

ok(/maxSteps:\s*number\s*\|\s*null/.test(metrics),
  'U-1 ExecMetricsView 声明 maxSteps: number | null');
ok(/maxSteps:\s*positiveOrNull\(ctx\.max_steps\)/.test(metrics),
  'U-2 deriveExecMetricsView 以 positiveOrNull(ctx.max_steps) 派生 maxSteps');
const seatReads = /\bctx\.max_steps\b/.test(seatCode);
const metricsReads = /\bctx\.max_steps\b/.test(codeOnly(metrics));
ok(!seatReads && metricsReads,
  'U-3 两侧合看：读 ctx.max_steps 的恰是 exec-metrics（账位不读）',
  `seatReads=${seatReads} metricsReads=${metricsReads}`);

console.log(`\n[rr_zx_20261218_2_b3] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
