/**
 * zx_20261218_14 S6 受控复跑 —— 预估同尺校准（步数用步数尺 / token 用 token 尺 / 同形态同桶 / 稳健中位数）。
 *
 * 判据：
 *   X 错配根治：token 偏差不拽步数；ratio 不拽 token；两者各算各的。
 *   B 形态分桶：只取同项目同 `context_json.archetype`；桶内样本不足不校准；形态未知不借样本；不跨项目。
 *   R 稳健：中位数抗离群；离群截断；系数有界。
 *   E 端到端 estimateTaskBudget：两把尺同时校准 + 痕迹键（bucket/signal/两系数）；仅 token 校准时不写步数系数。
 *   Z 空/坏/缺表：返空数组、原值逐字不变、不抛。
 *   K 静态：行数红线 ≤3998、接线含 archetype、步数函数不读 estBiasPct、无建表。
 * 纪律：断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CALIBRATION_FACTOR_MAX,
  CALIBRATION_FACTOR_MIN,
  applyStepCalibration,
  applyTokenCalibration,
  calibrationFactorOf,
  readRecentBiasSamples,
  tokenCalibrationFactorOf,
} from '../apps/worker-ant-desktop/src/main/core/estimate-calibration.js';
import { estimateTaskBudget } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import { stripKeepingLines } from './lib/rr-pins.js';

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
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

console.log('\n【X】维度错配根治（各用各的尺）');
const tokOnly = calibrationFactorOf([{ estBiasPct: 120, ratio: 1.0 }], { minSamples: 1 });
ok(tokOnly.factor === 1 && tokOnly.calibrated === false, 'X-1 token 偏差 +120% 但步数比值 1.0 ⇒ 步数因子 1（不再错配）');
const tokFactor = tokenCalibrationFactorOf([{ estBiasPct: 120, ratio: 1.0 }], { minSamples: 1 });
eq(tokFactor.factor, CALIBRATION_FACTOR_MAX, 'X-2 token 尺按自身 +120% ⇒ 贴上限 1.5');
const stepOnly = calibrationFactorOf([{ estBiasPct: 0, ratio: 1.4 }], { minSamples: 1 });
eq(stepOnly.factor, 1.4, 'X-3 步数尺按 ratio 1.4 ⇒ 1.4');
const tokZero = tokenCalibrationFactorOf([{ estBiasPct: 0, ratio: 1.4 }], { minSamples: 1 });
ok(tokZero.factor === 1 && tokZero.calibrated === false, 'X-4 token 尺按自身 0 偏差 ⇒ 1（不被 ratio 拽）');
const both = applyStepCalibration(40, [{ ratio: 1.3, estBiasPct: 90 }], { minSamples: 1 });
eq(both.steps, 52, 'X-5 步数 40 × ratio 1.3 = 52（同条 estBiasPct 90 不参与）');
const bothTok = applyTokenCalibration(1000, [{ ratio: 1.3, estBiasPct: 90 }], { minSamples: 1 });
eq(bothTok.tokens, 1500, 'X-6 token 1000 × 1.5（+90% 贴上限）= 1500');

console.log('\n【B】形态分桶（同项目 + 同 archetype）');
const SCHEMA = `
CREATE TABLE wa_tasks (
  id TEXT PRIMARY KEY, project_id TEXT, status TEXT DEFAULT 'pending',
  title TEXT DEFAULT '', description TEXT DEFAULT '', acceptance_criteria TEXT DEFAULT '',
  context_json TEXT DEFAULT '{}', created_at TEXT, updated_at TEXT
);`;
function mkDb(): AnyDb {
  const d = new DatabaseSync(':memory:') as unknown as AnyDb;
  d.exec(SCHEMA);
  return d;
}
function addTask(d: AnyDb, id: string, projectId: string | null, ctx: Record<string, unknown>, atSec: number, status = 'completed'): void {
  d.prepare('INSERT INTO wa_tasks (id, project_id, status, context_json, updated_at) VALUES (?,?,?,?,?)')
    .run(id, projectId, status, JSON.stringify(ctx), new Date(1_700_000_000_000 + atSec * 1000).toISOString());
}
const doneCtx = (archetype: string, ratio: number, bias: number | null = null, steps = 40) => ({
  archetype,
  tokens_used: 1000,
  execution_metrics: { stepsUsed: steps, ...(bias !== null ? { estBiasPct: bias } : {}) },
  completion_efficiency: { stepsUsed: steps, estimateSteps: steps, ratio },
});
// 项目 p1：12 条 code ratio 1.5 + 3 条 document ratio 1.1；项目 p2：5 条 document ratio 2.0（不许跨项目）
const db = mkDb();
for (let i = 0; i < 12; i++) addTask(db, `c${i}`, 'p1', doneCtx('code', 1.5, 20), i + 1);
for (let i = 0; i < 3; i++) addTask(db, `d${i}`, 'p1', doneCtx('document', 1.1, -10), 20 + i);
for (let i = 0; i < 5; i++) addTask(db, `x${i}`, 'p2', doneCtx('document', 2.0, 50), 30 + i);
addTask(db, 'cur-doc', 'p1', { archetype: 'document' }, 99, 'running');
addTask(db, 'cur-code', 'p1', { archetype: 'code' }, 99, 'running');
addTask(db, 'cur-unknown', 'p1', {}, 99, 'running');

const docSamples = readRecentBiasSamples(db as never, 'cur-doc');
ok(docSamples.length === 3 && docSamples.every((s) => s.ratio === 1.1), 'B-1 当前文档任务只取同项目 3 条 document（不含 12 条 code、不含 p2）');
const docFactor = calibrationFactorOf(docSamples);
eq(docFactor.factor, 1.1, 'B-2 文档桶因子 1.1（不被 code 1.5 拽）');
const codeSamples = readRecentBiasSamples(db as never, 'cur-code');
ok(codeSamples.length === 12 && codeSamples.every((s) => s.ratio === 1.5), 'B-3 code 桶取到 12 条 ratio 1.5');
eq(calibrationFactorOf(codeSamples).factor, CALIBRATION_FACTOR_MAX, 'B-4 code 1.5 贴上限');
// 桶样本不足（2 条）⇒ 不校准
addTask(db, 'z1', 'p1', { archetype: 'media', execution_metrics: { estBiasPct: 50 }, completion_efficiency: { ratio: 1.4 } }, 50);
addTask(db, 'z2', 'p1', { archetype: 'media', execution_metrics: { estBiasPct: 50 }, completion_efficiency: { ratio: 1.4 } }, 51);
addTask(db, 'cur-media', 'p1', { archetype: 'media' }, 100, 'running');
const mediaSamples = readRecentBiasSamples(db as never, 'cur-media');
ok(mediaSamples.length === 2, 'B-5 小桶读到 2 条（< 下限 3）');
const mediaCal = calibrationFactorOf(mediaSamples);
ok(mediaCal.factor === 1 && mediaCal.calibrated === false, 'B-6 桶内不足 3 条 ⇒ 不校准（不跨形态借样本）');
// 形态未知 ⇒ 不借
eq(readRecentBiasSamples(db as never, 'cur-unknown').length, 0, 'B-7 当前形态未知 ⇒ 0 样本');
// 显式 archetype 覆盖当前任务缺失
eq(readRecentBiasSamples(db as never, 'cur-unknown', { archetype: 'document' }).length, 3, 'B-8 调用方传 archetype 可显式分桶');
// 显式 archetpye 优先于当前任务行
eq(readRecentBiasSamples(db as never, 'cur-code', { archetype: 'document' })[0]?.ratio, 1.1, 'B-9 options.archetype 优先');

console.log('\n【R】稳健统计（中位 / 截断 / 有界）');
const steardy = [
  ...Array.from({ length: 10 }, () => ({ ratio: 1.2, estBiasPct: 10 })),
  { ratio: 5.0, estBiasPct: 900 },
];
eq(calibrationFactorOf(steardy).factor, 1.2, 'R-1 10 条 1.2 + 1 条 5.0 ⇒ 中位 1.2（均值会被拽飞）');
eq(tokenCalibrationFactorOf(steardy).factor, 1.1, 'R-2 token 中位 +10% ⇒ 1.1');
const two = calibrationFactorOf([{ ratio: 1.2 }, { ratio: 9 }], { minSamples: 2 });
eq(two.factor, CALIBRATION_FACTOR_MAX, 'R-3 离群先截断到 4 再中位 ⇒ 有界 1.5');
const low = calibrationFactorOf([{ ratio: 0.05 }, { ratio: 0.05 }]);
ok(low.factor >= CALIBRATION_FACTOR_MIN && low.factor <= CALIBRATION_FACTOR_MAX, 'R-4 下界仍 ≥0.7');
const extremeBias = tokenCalibrationFactorOf([{ estBiasPct: -500 }], { minSamples: 1 });
eq(extremeBias.factor, CALIBRATION_FACTOR_MIN, 'R-5 极端负偏差贴下界 0.7');
eq(medianRatioOfCheck(), 1.2, 'R-6 中位数常量口径检查');
function medianRatioOfCheck(): number { return calibrationFactorOf([{ ratio: 1.2 }, { ratio: 1.2 }]).medianRatio ?? 0; }
// 验证截断值本身（ratio 9 截到 4，ratio 0.05 截到 0.25 后再求中位）
const win = calibrationFactorOf([{ ratio: 9 }], { minSamples: 1 });
eq(win.factor, CALIBRATION_FACTOR_MAX, 'R-7 单条 ratio 9 截断后因子仍是有界 1.5（medianRatio 如实为 4）');
ok(win.medianRatio === 4, 'R-8 medianRatio 为截断后的 4（可复核）');

console.log('\n【E】端到端 estimateTaskBudget：两把尺 + 痕迹');
const dbE = mkDb();
for (let i = 0; i < 3; i++) addTask(dbE, `e${i}`, 'pE', doneCtx('code', 1.3, 30), i + 1);
addTask(dbE, 'e-src', 'pE', { tokens_used: 1000, execution_metrics: { stepsUsed: 40 } }, 0);
addTask(dbE, 'e-cur', 'pE', { archetype: 'code' }, 99, 'running');
const est = estimateTaskBudget(dbE as never, { taskId: 'e-cur', similar: [{ id: 'e-src', similarity: 1 }], archetype: 'code' });
eq(est.steps, 52, 'E-1 steps 40 × 1.3 = 52');
eq(est.tokens, 1300, 'E-2 tokens 1000 × 1.3 = 1300');
const te = (JSON.parse((dbE.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('e-cur') as { context_json: string }).context_json) as { task_estimate: Record<string, unknown> }).task_estimate;
ok(te.calibrated === true && te.calibrationFactor === 1.3 && te.tokenCalibrationFactor === 1.3
  && te.calibrationBucket === 'code' && te.calibrationSignal === 'step_ratio'
  && te.calibrationSamples === 3 && te.tokenCalibrationSamples === 3, 'E-3 痕迹含两把尺系数 + 形态桶 + 信号 + 样本数', JSON.stringify(te));
ok(typeof te.calibrationNote === 'string' && te.calibrationNote.includes('步数×1.3') && te.calibrationNote.includes('token×1.3'), 'E-4 说明人话含两把尺');
// 仅 token 校准场景
const dbT = mkDb();
for (let i = 0; i < 3; i++) addTask(dbT, `t${i}`, 'pT', { archetype: 'code', execution_metrics: { stepsUsed: 40, estBiasPct: 30 }, completion_efficiency: { stepsUsed: 40, estimateSteps: 40, ratio: 1 } }, i + 1);
addTask(dbT, 't-src', 'pT', { tokens_used: 1000, execution_metrics: { stepsUsed: 40 } }, 0);
addTask(dbT, 't-cur', 'pT', { archetype: 'code' }, 99, 'running');
const estT = estimateTaskBudget(dbT as never, { taskId: 't-cur', similar: [{ id: 't-src', similarity: 1 }], archetype: 'code' });
ok(estT.steps === 40 && estT.tokens === 1300, 'E-5 只有 token 偏差 ⇒ 步数不动 40、token 1300');
const teT = (JSON.parse((dbT.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t-cur') as { context_json: string }).context_json) as { task_estimate: Record<string, unknown> }).task_estimate;
ok(teT.calibrated === true && teT.tokenCalibrationFactor === 1.3 && !('calibrationFactor' in teT) && teT.calibrationSignal === 'token_bias',
  'E-6 仅 token 校准：写 token 系数、不写步数系数、信号为 token_bias', JSON.stringify(teT));
// 跨形态端到端：当前任务 archetype document，code 样本不生效
const estDoc = estimateTaskBudget(dbE as never, { taskId: 'e-cur', similar: [{ id: 'e-src', similarity: 1 }], archetype: 'document' });
// e-cur 已有 task_estimate ⇒ 重估跳过；换一个新任务验证
addTask(dbE, 'e-cur-doc', 'pE', { archetype: 'document' }, 100, 'running');
const estDoc2 = estimateTaskBudget(dbE as never, { taskId: 'e-cur-doc', similar: [{ id: 'e-src', similarity: 1 }], archetype: 'document' });
ok(estDoc2.steps === 40 && estDoc2.tokens === 1000, 'E-7 切 document 桶（无样本）⇒ 原值 40/1000 不变');
void estDoc;

console.log('\n【Z】空/坏/缺表');
eq(readRecentBiasSamples(mkDb() as never, 'nope').length, 0, 'Z-1 无任务行 ⇒ []');
const dbBad = mkDb();
dbBad.prepare('INSERT INTO wa_tasks (id, project_id, status, context_json, updated_at) VALUES (?,?,?,?,?)')
  .run('bad1', 'pB', 'completed', '{not json', '2026-01-01T00:00:00Z');
dbBad.prepare('INSERT INTO wa_tasks (id, project_id, status, context_json, updated_at) VALUES (?,?,?,?,?)')
  .run('bad2', 'pB', 'completed', JSON.stringify(doneCtx('code', 1.4)), '2026-01-01T00:00:01Z');
addTask(dbBad, 'bad-cur', 'pB', { archetype: 'code' }, 99, 'running');
const badSamples = readRecentBiasSamples(dbBad as never, 'bad-cur');
ok(badSamples.length === 1 && badSamples[0]!.ratio === 1.4, 'Z-2 坏 JSON 跳过、其余照用');
const noTable = new DatabaseSync(':memory:') as unknown as AnyDb;
eq(readRecentBiasSamples(noTable as never, 'x').length, 0, 'Z-3 缺表 ⇒ [] 不抛');
const noCal = applyStepCalibration(40.4, []);
ok(noCal.steps === 40.4 && noCal.calibration.calibrated === false, 'Z-4 空样本 ⇒ 原值逐字透传（含非整数）');

console.log('\n【K】静态守序与行数红线');
const mod = read('apps/worker-ant-desktop/src/main/core/estimate-calibration.ts');
const execSrc = read('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
const lines = execSrc.split('\n').length - (execSrc.endsWith('\n') ? 1 : 0);
ok(lines <= 3998, 'K-1 agent-executor 行数仍 ≤3998（红线 <4000）', `lines=${lines}`);
ok(execSrc.includes('archetype: (typeof o.archetype === \'string\' && o.archetype.trim())') && execSrc.includes('estimateTaskBudget(db, { taskId, similar, archetype })'),
  'K-2 两处单行接线：分桶参数传入 + 估时带 archetype');
const stepFnStart = mod.indexOf('export function calibrationFactorOf');
const tokenFnStart = mod.indexOf('export function tokenCalibrationFactorOf');
ok(stepFnStart > 0 && tokenFnStart > stepFnStart && !stripKeepingLines(mod.slice(stepFnStart, tokenFnStart)).includes('estBiasPct'),
  'K-3 步数因子函数体不读 estBiasPct（不再错配）');
ok((mod.match(/1 \+ medianBiasPct \/ 100/g) || []).length === 1, 'K-4 token 换算式只一处');
ok(!/ALTER TABLE|CREATE TABLE/.test(mod), 'K-5 不新增落账表');
ok(mod.includes('rowArch !== wantArchetype') && mod.includes('if (!wantArchetype) return [];'), 'K-6 读库口按形态过滤且形态未知返空');

console.log(`\n[rr_zx_20261218_14_s6] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
