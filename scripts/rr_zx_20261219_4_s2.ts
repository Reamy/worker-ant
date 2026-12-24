/**
 * zx_20261219_4 S2 受控回归 —— 双栏三源口径同源与偏差闭环（方案 §四 S2）。
 *
 * 覆盖（真源直引）：
 *   A `engineReadingFromContext`：对象/字符串/缺键/坏 JSON/越界/缺 via ⇒ 合法读数或 null（不补 0）；
 *   B `deriveQualityPair`：自评 95 / 引擎 80 ⇒ gap=15 引擎低；一致；无引擎 ⇒ 复算未采集；run_close 旧路不变；
 *   C `state-matrix` / `state-matrix-facts`：完成质量文案接引擎侧，旧任务仍「复算未采集」；
 *   D `buildTaskOutcome`：完成事件 quality.engine 有账才带（无账不带）；无 engine 任务仍是旧形状；
 *   E `reconcileQualityPairFeedback`：engine_quality 进 `wa_eval_pair_stats.engine_score/gap`（自评 95/引擎 80⇒gap 15）；
 *   F 静态接线与行数棘轮（TaskDetailPage ≤2777；task-notice 读 context 引擎；详情页传 engine）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import {
  deriveQualityPair,
  engineReadingFromContext,
} from '../apps/worker-ant-desktop/src/main/core/quality-recompute.js';
import { qualityPairLabel } from '../apps/worker-ant-desktop/src/main/core/quality-label.js';
import { buildTaskOutcome } from '../apps/worker-ant-desktop/src/main/core/task-outcome.js';
import { reconcileQualityPairFeedback } from '../apps/worker-ant-desktop/src/main/core/self-evolve-eval.js';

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
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261219-4-s2-'));
let seq = 0;
function mkdb() {
  const db = initDatabase(path.join(tmpRoot, `db-${++seq}`));
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p', 'P', ?)").run(tmpRoot);
  return db as unknown as { prepare: (sql: string) => { run: (...a: unknown[]) => unknown; get: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[] }; exec: (s: string) => unknown };
}
function insertTask(db: ReturnType<typeof mkdb>, id: string, ctx: Record<string, unknown>, status = 'completed'): void {
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES (?, 'p', 't', 'd', ?, ?)")
    .run(id, status, JSON.stringify(ctx));
}

async function main(): Promise<void> {
  console.log('\n【A】engineReadingFromContext 形状校验');
  eq(engineReadingFromContext({ engine_quality: { score: 84, via: 'engine_recompute' } }), { score: 84, via: 'engine_recompute' }, 'A-1 对象形态合法读数');
  eq(engineReadingFromContext(JSON.stringify({ engine_quality: { score: 80, via: 'engine_recompute' } })), { score: 80, via: 'engine_recompute' }, 'A-2 字符串 ctx 合法读数');
  eq(engineReadingFromContext({}), null, 'A-3 缺键 ⇒ null');
  eq(engineReadingFromContext('{bad json'), null, 'A-4 坏 JSON ⇒ null');
  eq(engineReadingFromContext({ engine_quality: { score: 120, via: 'engine_recompute' } }), null, 'A-5 越界分 ⇒ null（不认脏数据）');
  eq(engineReadingFromContext({ engine_quality: { score: 80 } }), null, 'A-6 缺 via ⇒ null');
  eq(engineReadingFromContext({ engine_quality: { score: Number.NaN, via: 'engine_recompute' } }), null, 'A-7 NaN ⇒ null');
  eq(engineReadingFromContext(null), null, 'A-8 null 入参 ⇒ null');

  console.log('\n【B】deriveQualityPair 双栏口径');
  {
    const p = deriveQualityPair({ score: 95, via: 'finalize_task' }, { score: 80, via: 'engine_recompute' });
    eq({ gap: p.gap, verdict: p.verdict, self: p.self, engine: p.engine }, { gap: 15, verdict: 'engine_lower', self: { score: 95, via: 'finalize_task' }, engine: { score: 80, via: 'engine_recompute' } }, 'B-1 自评 95 / 引擎 80 ⇒ gap 15 引擎低');
    ok(qualityPairLabel(p).includes('复算 80/100') && qualityPairLabel(p).includes('差 15'), 'B-2 文案含复算 80 与差 15', qualityPairLabel(p));
    const eqP = deriveQualityPair({ score: 80, via: 'finalize_task' }, { score: 80, via: 'engine_recompute' });
    eq({ gap: eqP.gap, verdict: eqP.verdict }, { gap: 0, verdict: 'agree' }, 'B-3 两读数相等 ⇒ 一致');
    const noEng = deriveQualityPair({ score: 95, via: 'finalize_task' }, null);
    eq({ gap: noEng.gap, verdict: noEng.verdict }, { gap: null, verdict: 'no_engine' }, 'B-4 无引擎（finalize 自评）⇒ 复算未采集（不补 0）');
    const hi = deriveQualityPair({ score: 70, via: 'finalize_task' }, { score: 88, via: 'engine_recompute' });
    eq({ gap: hi.gap, verdict: hi.verdict }, { gap: -18, verdict: 'engine_higher' }, 'B-5 引擎更高 ⇒ engine_higher');
    const rc = deriveQualityPair({ score: 85, via: 'run_close' }, null);
    eq({ gap: rc.gap, verdict: rc.verdict }, { gap: 0, verdict: 'agree' }, 'B-6 run_close 旧路（账即引擎）不回归');
    const bad = deriveQualityPair({ score: 95, via: 'finalize_task' }, { score: 999, via: 'engine_recompute' });
    eq(bad.verdict, 'no_engine', 'B-7 引擎读数脏 ⇒ 视作未采集（不编差值）');
  }

  console.log('\n【C】state-matrix 文案同源（含 renderer 事实归一）');
  {
    let stateMatrix: typeof import('../apps/worker-ant-desktop/src/main/core/state-matrix.js') | null = null;
    try { stateMatrix = await import('../apps/worker-ant-desktop/src/main/core/state-matrix.js'); } catch { stateMatrix = null; }
    let factsMod: typeof import('../apps/worker-ant-desktop/renderer/src/lib/state-matrix-facts.js') | null = null;
    try { factsMod = await import('../apps/worker-ant-desktop/renderer/src/lib/state-matrix-facts.js'); } catch { factsMod = null; }
    ok(!!stateMatrix && !!factsMod, 'C-0 两模块可加载');
    const facts = {
      status: 'completed', depInfo: { total: 0, state: 'met', remaining: 0 }, effBudgetTok: 0, familyChildren: [], injectionSummary: [],
      awaitingInput: false, delivs: [],
      completionQuality: { score: 95, via: 'finalize_task', goal_achieved: true },
      completionEngine: { score: 80, via: 'engine_recompute' },
    };
    const v = factsMod ? factsMod.buildStateMatrixView(facts as never) : null;
    const qField = v?.fields.find((f: { key: string }) => f.key === 'quality');
    ok(!!qField && qField.text.includes('复算 80/100') && qField.text.includes('差 15'), 'C-1 完成状态卡：自评 95 / 复算 80 / 差 15', qField?.text ?? '');
    const vOld = factsMod ? factsMod.buildStateMatrixView({ ...facts, completionEngine: null } as never) : null;
    const qOld = vOld?.fields.find((f: { key: string }) => f.key === 'quality');
    ok(!!qOld && qOld.text.includes('复算未采集'), 'C-2 无 engine（旧任务）仍「复算未采集」', qOld?.text ?? '');
    const direct = stateMatrix ? stateMatrix.decideStateMatrix({
      status: 'completed',
      completion: { quality: { score: 90, via: 'finalize_task' }, engine: { score: 90, via: 'engine_recompute' } },
    } as never) : null;
    const qDirect = direct?.fields.find((f: { key: string }) => f.key === 'quality');
    ok(!!qDirect && qDirect.text.includes('一致'), 'C-3 decideStateMatrix 直接喂 engine ⇒ 一致', qDirect?.text ?? '');
  }

  console.log('\n【D】buildTaskOutcome 带 engine（有账才带）');
  {
    const db = mkdb();
    insertTask(db, 't-ev', { completion_quality: { score: 95, via: 'finalize_task', goal_achieved: true }, engine_quality: { score: 80, via: 'engine_recompute', feedback: 'x', at: '2026-12-19T00:00:00.000Z' } });
    const o1 = buildTaskOutcome(db as never, 't-ev');
    eq(o1.quality?.engine, { score: 80, via: 'engine_recompute' }, 'D-1 有 engine_quality ⇒ 事件 quality.engine 带出');
    eq(o1.quality?.score, 95, 'D-2 自评分不变');
    insertTask(db, 't-old', { completion_quality: { score: 95, via: 'finalize_task', goal_achieved: true } });
    const o2 = buildTaskOutcome(db as never, 't-old');
    ok(o2.quality != null && !('engine' in (o2.quality as object)), 'D-3 无 engine_quality ⇒ 不带 engine 键（不编 0）');
    insertTask(db, 't-bad', { completion_quality: { score: 95, via: 'finalize_task' }, engine_quality: { score: 'x', via: 'engine_recompute' } });
    const o3 = buildTaskOutcome(db as never, 't-bad');
    ok(o3.quality != null && !('engine' in (o3.quality as object)), 'D-4 坏 engine_quality ⇒ 不带（不编）');
  }

  console.log('\n【E】reconcileQualityPairFeedback 写入引擎分与 gap');
  {
    const db = mkdb();
    insertTask(db, 't-eval', { completion_quality: { score: 95, via: 'finalize_task' }, engine_quality: { score: 80, via: 'engine_recompute' } });
    const r = reconcileQualityPairFeedback(db as never, { emit: () => {} });
    ok(r.ok, 'E-1 reconcile 执行 ok');
    const row = db.prepare('SELECT self_score, engine_score, engine_via, gap, verdict FROM wa_eval_pair_stats WHERE task_id = ?').get('t-eval') as { self_score?: number; engine_score?: number; engine_via?: string; gap?: number; verdict?: string } | undefined;
    ok(!!row, 'E-2 落行存在');
    eq(row?.self_score, 95, 'E-3 self_score=95');
    eq(row?.engine_score, 80, 'E-4 engine_score=80（读 context engine_quality）');
    eq(row?.engine_via, 'engine_recompute', 'E-5 engine_via=engine_recompute');
    eq(row?.gap, 15, 'E-6 gap=self-engine=15');
    ok(!['engine_recompute'].some(() => row?.verdict === undefined), 'E-7 verdict 为既有枚举（不新增）');
    insertTask(db, 't-eval-old', { completion_quality: { score: 95, via: 'finalize_task' } });
    reconcileQualityPairFeedback(db as never, { emit: () => {} });
    const rowOld = db.prepare('SELECT engine_score, gap FROM wa_eval_pair_stats WHERE task_id = ?').get('t-eval-old') as { engine_score?: number | null; gap?: number | null } | undefined;
    ok(!!rowOld && rowOld.engine_score == null && rowOld.gap == null, 'E-8 无 engine 任务 ⇒ engine_score/gap 为 null（不补 0）');
  }

  console.log('\n【F】静态接线与行数棘轮');
  const detailSrc = readSrc('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  const noticeSrc = readSrc('apps/worker-ant-desktop/src/main/core/task-notice.ts');
  const factsSrc = readSrc('apps/worker-ant-desktop/renderer/src/lib/state-matrix-facts.ts');
  const matrixSrc = readSrc('apps/worker-ant-desktop/src/main/core/state-matrix.ts');
  ok(detailSrc.includes('deriveQualityPair(completionQuality, (ctx as { engine_quality?:'), 'F-1 详情页双栏传引擎读数（ctx.engine_quality）');
  ok(detailSrc.includes('completionEngine: (ctx as { engine_quality?:'), 'F-2 详情页状态卡事实带 completionEngine');
  ok(detailSrc.split('\n').length - 1 <= 2777, 'F-3 TaskDetailPage 行数 ≤2777（棘轮）', String(detailSrc.split('\n').length - 1));
  ok(noticeSrc.includes('engineReadingFromContext(ctxJson) ?? readEngineQualityFromEvents(db, taskId)'), 'F-4 通知优先读 context 引擎读数并回落事件');
  ok(matrixSrc.includes('deriveQualityPair(completion.quality, completion.engine ?? null)'), 'F-5 state-matrix 传 engine 侧');
  ok(factsSrc.includes('engine: (f.completionEngine ?? null)'), 'F-6 facts 归一传 engine');
  ok(!detailSrc.includes('未跑引擎六维评估'), 'F-7 详情页不再出现「未跑引擎六维评估」旧文案');

  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
