/**
 * zx_20261214_2 S4 受控复跑 —— 步数轮次「预估越跑越准」：偏差闭环校准。
 *
 * 判据（逐条对应方案 §S4「验收（机检）」）：
 *   P-1 校准纯函数可直跑：喂「均值 40 步 + 近单平均偏差 +30%」⇒ 系数 1.3、修正后 **52 步**（40×1.3）；
 *       喂**空样本** ⇒ 系数 1、原值 40 原样返回（连一次 round 都不重做）。
 *   P-2 有界：极端样本（+90% / −90%）⇒ 系数只贴 `[0.7, 1.5]` 边，不出现负值或失控放大。
 *   P-3 单信号优先：只有 `ratio`（无 `estBiasPct`）时，`ratio=1.3` 折成同一把尺的 +30% ⇒ 系数 1.3；
 *       两种信号都在时**只用** `estBiasPct`（同一份偏差不混算两遍）。
 *   W-1 窗口不足即原值：样本数 < 下限（3）⇒ 系数 1、`calibrated=false`。
 *   E-1 接线：真调 `estimateTaskBudget`（真库夹具）——近单平均偏差 +30% ⇒ `steps` 由 40 → 52，
 *       且 `task_estimate.calibrated === true`、`calibrationFactor === 1.3`、`basedOn` 语义不变（仍是加权均值样本数）。
 *   E-2 原路径不回归：本项目**无**偏差样本 ⇒ `task_estimate` 与校准前**逐字一致**
 *       （键集合仍只有 `tokens/steps/basedOn`，一个校准键都不许出现）。
 *   E-3 不跨项目 / 不计未完成：别项目的偏差样本、本项目的非 completed 任务都不许进校准窗口。
 *
 * 纪律：断言文案不含失败字形「✗」（run-rr-all 以「✗」计失败记号）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CALIBRATION_FACTOR_MAX,
  CALIBRATION_FACTOR_MIN,
  CALIBRATION_MIN_SAMPLES,
  applyStepCalibration,
  calibrationFactorOf,
  calibrationTraceOf,
  readRecentBiasSamples,
  tokenCalibrationFactorOf,
} from '../apps/worker-ant-desktop/src/main/core/estimate-calibration.js';
import { estimateTaskBudget } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';

type AnyDb = import('better-sqlite3').Database;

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
const MOD = 'apps/worker-ant-desktop/src/main/core/estimate-calibration.ts';
const EXEC = 'apps/worker-ant-desktop/src/main/core/agent-executor.ts';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【P】纯函数直跑：+30% ⇒ 1.3 ⇒ 40 步变 52 步；空样本 ⇒ 系数 1 原值不动');

// ── P-1 主判据（方案原文那条）：单样本 +30%，minSamples=1 直喂（纯函数本身不吃窗口闸） ──
// zx_20261218_14 S6 改钉：步数尺只认 `ratio`（原先拿 token 偏差乘步数是维度错配，已归位）。
const p1 = calibrationFactorOf([{ ratio: 1.3 }], { minSamples: 1 });
eq(p1.factor, 1.3, 'P-1a 近单步数比值中位 1.3 ⇒ 系数 1.3');
eq(p1.sampleCount, 1, 'P-1b 参与计算的样本数如实带出');
ok(p1.calibrated === true, 'P-1c 真校准过 ⇒ calibrated=true（留痕才有依据）');
const s1 = applyStepCalibration(40, [{ ratio: 1.3 }], { minSamples: 1 });
eq(s1.steps, 52, 'P-1d 均值 40 步 × 1.3 ⇒ 修正后 52 步');
const tokenOnly = calibrationFactorOf([{ estBiasPct: 30 }], { minSamples: 1 });
ok(tokenOnly.factor === 1 && tokenOnly.calibrated === false && tokenOnly.sampleCount === 0,
  'P-1e 反证：只有 token 偏差（无 ratio）⇒ 步数因子必须为 1（各用各的尺）');

// ── P-2 空样本：系数恒 1，且**原值原样**返回（连 round 都不重做） ──
const p2 = calibrationFactorOf([]);
eq(p2.factor, 1, 'P-2a 空样本 ⇒ 系数恒 1');
ok(p2.calibrated === false, 'P-2b 空样本不算"校准过"（不许写校准痕迹）');
const s2 = applyStepCalibration(40, []);
ok(s2.steps === 40, 'P-2c 空样本 ⇒ 输出 40 原值不变（守序：不因缺样本凭空改预估）');
// 非整数均值也不许被顺手 round 掉——"逐字回原公式"必须是恒等映射，不是"四舍五入后碰巧相等"
const s2b = applyStepCalibration(40.4, []);
ok(s2b.steps === 40.4, 'P-2d 非整数均值（40.4）在系数 1 时原样透传（证明走的是恒等路径，不是 round）', String(s2b.steps));

console.log('\n【P】有界：极端样本只贴边');
const hi = calibrationFactorOf([{ ratio: 1.9 }], { minSamples: 1 });
eq(hi.factor, CALIBRATION_FACTOR_MAX, 'P-3a 步数比值 1.9 ⇒ 系数贴 1.5 上界（不放大到 1.9）');
const lo = calibrationFactorOf([{ ratio: 0.4 }], { minSamples: 1 });
eq(lo.factor, CALIBRATION_FACTOR_MIN, 'P-3b 步数比值 0.4 ⇒ 系数贴 0.7 下界（不出现 0.4）');
const insane = calibrationFactorOf([{ ratio: 0.1 }, { ratio: 9 }], { minSamples: 1 });
ok(insane.factor >= CALIBRATION_FACTOR_MIN && insane.factor <= CALIBRATION_FACTOR_MAX,
  'P-3c 荒谬比值（0.1 / 9）后系数仍在 [0.7, 1.5] 内', String(insane.factor));
ok(applyStepCalibration(40, [{ ratio: 0.5 }], { minSamples: 1 }).steps === 28,
  'P-3d 40 步 × 0.7 ⇒ 28 步（下界也真的生效，不只是常量写了）');

console.log('\n【P】单信号优先：ratio 兜底，不混算');
const r1 = calibrationFactorOf([{ ratio: 1.3 }], { minSamples: 1 });
eq(r1.factor, 1.3, 'P-4a ratio=1.3 ⇒ 步数系数 1.3');
ok(r1.medianRatio === 1.3, 'P-4b medianRatio 如实带出（供留痕/核查）');
const both = calibrationFactorOf([{ estBiasPct: 30, ratio: 1.5 }], { minSamples: 1 });
eq(both.factor, 1.5, 'P-4c 两种信号并存 ⇒ 步数尺只认 ratio（不混算 token 偏差）', JSON.stringify(both));
const tok = tokenCalibrationFactorOf([{ estBiasPct: 30, ratio: 0.5 }], { minSamples: 1 });
eq(tok.factor, 1.3, 'P-4d token 尺只认 estBiasPct（+30% ⇒ 1.3）');

console.log('\n【W】窗口不足 ⇒ 系数 1');
const few = calibrationFactorOf([{ ratio: 1.3 }, { ratio: 1.3 }]);
ok(few.calibrated === false && few.factor === 1,
  `W-1 样本 ${2} 条 < 窗口下限 ${CALIBRATION_MIN_SAMPLES} ⇒ 系数 1、不算校准过`, JSON.stringify(few));
const capped = calibrationFactorOf(
  Array.from({ length: 20 }, () => ({ ratio: 1.3 })), { minSamples: 1, window: 5 },
);
eq(capped.sampleCount, 5, 'W-2 窗口上限生效：喂 20 条只取最近 5 条（旧账不拖住新估）');
eq(JSON.stringify(calibrationTraceOf(p2)), '{}', 'W-3 未校准 ⇒ 痕迹为空对象（spread 后键不存在，原路径逐字不变）');

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【E】接线：真调 `estimateTaskBudget`（真调生产符号，被删/改名即编译期失败）');

/**
 * 夹具：只建 `estimateTaskBudget` 真会读写的表与列（照抄生产读取路径，不放宽）。
 * ⚠ `project_id` / `status` / `updated_at` 必须真在：校准窗口正是按这三列取"本项目近单"。
 */
const SCHEMA = `
CREATE TABLE wa_tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  status TEXT DEFAULT 'pending',
  title TEXT DEFAULT '',
  description TEXT DEFAULT '',
  acceptance_criteria TEXT DEFAULT '',
  context_json TEXT DEFAULT '{}',
  created_at TEXT,
  updated_at TEXT
);
`;
function mkDb(): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  return d as unknown as AnyDb;
}
/** 插一行任务（`at` 让"最近"有确定次序，不依赖墙钟）。 */
function addTask(
  d: AnyDb, id: string, projectId: string | null, ctx: Record<string, unknown>,
  opts: { status?: string; at?: number } = {},
): void {
  d.prepare('INSERT INTO wa_tasks (id, project_id, status, context_json, updated_at) VALUES (?,?,?,?,?)')
    .run(id, projectId, opts.status ?? 'completed', JSON.stringify(ctx), new Date(1_700_000_000_000 + (opts.at ?? 0) * 1000).toISOString());
}
/** 一条"历史同类样本"：estSteps 步 + 1000 token（估时只认 stepsUsed / tokens_used）。 */
function sampleCtx(steps: number, tokens = 1000): Record<string, unknown> {
  return { tokens_used: tokens, execution_metrics: { stepsUsed: steps } };
}
/** 一条"已收口的近单"：带 estBiasPct（token 偏差%）与 completion_efficiency.ratio。 */
function biasCtx(estBiasPct: number, ratio: number | null = null): Record<string, unknown> {
  return {
    archetype: 'code',
    execution_metrics: { stepsUsed: 40, totalTokens: 1300, estBiasPct },
    completion_efficiency: { stepsUsed: 40, estimateSteps: 40, ratio: ratio ?? 1 },
  };
}

// ── E-1 有偏差样本：40 步均值 ⇒ 52 步 + 如实留痕 ──
const db1 = mkDb();
addTask(db1, 't1', 'pA', biasCtx(30, 1.3), { at: 1 });
addTask(db1, 't2', 'pA', biasCtx(30, 1.3), { at: 2 });
addTask(db1, 't3', 'pA', biasCtx(30, 1.3), { at: 3 });
addTask(db1, 't-src', 'pA', sampleCtx(40), { at: 0 });
addTask(db1, 't-cur', 'pA', { task_goal: '保持别动我' }, { status: 'running', at: 9 });
const e1 = estimateTaskBudget(db1 as never, { taskId: 't-cur', similar: [{ id: 't-src', similarity: 1 }], archetype: 'code' });
eq(e1.steps, 52, 'E-1a 加权均值 40 步 + 同形态近单步数比值中位 1.3 ⇒ 落账 steps = 52');
eq(e1.tokens, 1300, 'E-1b tokens 按 token 尺校准：1000 × (1 + 30%) = 1300');
eq(e1.basedOn, 1, 'E-1c basedOn 语义不变：仍是"加权均值依据的样本数"= 1（不是偏差样本数 3）');
const te1 = (JSON.parse(
  (db1.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t-cur') as { context_json: string }).context_json,
) as { task_estimate: Record<string, unknown>; task_goal?: string }).task_estimate;
ok(te1.calibrated === true, 'E-1d `task_estimate` 带「已校准」痕迹（calibrated=true）', JSON.stringify(te1));
eq(te1.calibrationFactor, 1.3, 'E-1e 痕迹里步数系数 1.3');
eq(te1.calibrationSamples, 3, 'E-1f 痕迹里步数样本数 3');
eq(te1.tokenCalibrationFactor, 1.3, 'E-1g 痕迹里 token 系数 1.3（旧键只管步数，token 另键）');
eq(te1.calibrationBucket, 'code', 'E-1h 痕迹里带形态分桶 code');
ok(typeof te1.calibrationNote === 'string' && te1.calibrationNote.includes('已按本形态(code)校准'),
  'E-1i 痕迹带一句如实说明（含「已按本形态(code)校准」）', String(te1.calibrationNote));
eq(te1.basedOn, 1, 'E-1j 痕迹内 basedOn 仍为 1（语义未被偏差样本数顶替）');
ok((JSON.parse(
  (db1.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t-cur') as { context_json: string }).context_json,
) as { task_goal?: string }).task_goal === '保持别动我',
  'E-1k 写痕只动 `task_estimate` 一个键（同期兄弟键原样在场）');

// ── E-2 无偏差样本 ⇒ 与校准前逐字一致 ──
const db2 = mkDb();
addTask(db2, 's-src', 'pB', sampleCtx(40), { at: 0 });
addTask(db2, 'n1', 'pB', sampleCtx(40), { at: 1 }); // 已完成，但**没有** estBiasPct / ratio
addTask(db2, 'n2', 'pB', sampleCtx(40), { at: 2 });
addTask(db2, 'n3', 'pB', sampleCtx(40), { at: 3 });
addTask(db2, 'n-cur', 'pB', {}, { status: 'running', at: 9 });
estimateTaskBudget(db2 as never, { taskId: 'n-cur', similar: [{ id: 's-src', similarity: 1 }], archetype: 'code' });
const te2Raw = (JSON.parse(
  (db2.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('n-cur') as { context_json: string }).context_json,
) as { task_estimate: Record<string, unknown> }).task_estimate;
eq(JSON.stringify(te2Raw), JSON.stringify({ tokens: 1000, steps: 40, basedOn: 1 }),
  'E-2a 无偏差样本 ⇒ `task_estimate` 逐字 = `{tokens:1000, steps:40, basedOn:1}`（校准键一个都不出现）');
ok(!('calibrated' in te2Raw) && !('calibrationFactor' in te2Raw),
  'E-2b 键集合未扩张（原路径不回归：系数 1 时逐字回原公式）', Object.keys(te2Raw).join(','));

// ── E-3 不跨项目 / 不计未完成 ──
const db3 = mkDb();
// 别项目 3 条 +30%：不许被本项目借来用
addTask(db3, 'x1', 'pOther', biasCtx(30), { at: 1 });
addTask(db3, 'x2', 'pOther', biasCtx(30), { at: 2 });
addTask(db3, 'x3', 'pOther', biasCtx(30), { at: 3 });
// 本项目 3 条 +30%，但**都没收口**（status ≠ completed）：也不许计入
addTask(db3, 'y1', 'pC', biasCtx(30), { status: 'running', at: 4 });
addTask(db3, 'y2', 'pC', biasCtx(30), { status: 'paused', at: 5 });
addTask(db3, 'y3', 'pC', biasCtx(30), { status: 'failed', at: 6 });
addTask(db3, 'c-src', 'pC', sampleCtx(40), { at: 0 });
addTask(db3, 'c-cur', 'pC', {}, { status: 'running', at: 9 });
eq(readRecentBiasSamples(db3 as never, 'c-cur', { archetype: 'code' }).length, 0,
  'E-3a 别项目 / 未完成的偏差样本都不进校准窗口（读库口当场为 0 条）');
const e3 = estimateTaskBudget(db3 as never, { taskId: 'c-cur', similar: [{ id: 'c-src', similarity: 1 }], archetype: 'code' });
eq(e3.steps, 40, 'E-3b 同项目无有效近单 ⇒ steps 仍 40（不借别项目的偏差改本项目的预估）');

// ── E-4 已完成且带偏差的单子真的被读到（正面断言，防 E-3a 的 0 条来自"压根没实现"） ──
addTask(db3, 'c-done', 'pC', biasCtx(30), { at: 7 });
const late = readRecentBiasSamples(db3 as never, 'c-cur', { archetype: 'code' });
eq(late.length, 1, 'E-4a 补一条本项目已完成样本后，窗口读到 1 条（E-3a 的 0 条是口径正确，不是功能缺失）');
eq(late[0].estBiasPct, 30, 'E-4b 读到的是 `execution_metrics.estBiasPct` 这个真源字段');
eq(late[0].ratio, 1, 'E-4c 同时读到 `completion_efficiency.ratio` 这个真源字段');

// ═════════════════════════════════════════════════════════════════════════
console.log('\n【K】源码级守序：接线在册、无第二份换算、无新增落账表');
const mod = read(MOD);
const exec = read(EXEC);
ok(exec.includes("from './estimate-calibration.js'") && /writeCalibratedEstimate\(/.test(exec),
  'K-1 `estimate()` 真接线本模块（import + 调用同在，不是"写了模块没人用"）');
ok(/CALIBRATION_FACTOR_MIN = 0\.7/.test(mod) && /CALIBRATION_FACTOR_MAX = 1\.5/.test(mod),
  'K-2 有界区间 [0.7, 1.5] 写在唯一换算点（改一处即全局生效）');
ok(!/ALTER TABLE|CREATE TABLE/.test(mod),
  'K-3 不新增落账：本模块只读 `wa_tasks`（无建表/加列语句）');
ok((mod.match(/1 \+ medianBiasPct \/ 100/g) || []).length === 1,
  'K-4 「token 偏差⇒系数」的换算式全仓只在 `estimate-calibration.ts` 一处出现（不出现第二套口径）');

console.log(`\n[rr_zx_20261214_2_s4] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
