/**
 * zx_20261219_4 S1 受控回归 —— 引擎复算进入 finalize 主路径（方案 §四 S1）。
 *
 * 覆盖（真源直引；夹具走生产初始化顺序）：
 *   A `engineQualityInputsFromContext`：从 ctxJson 取输入与既有口径同源；缺/坏 ⇒ 0 / undefined 不抛；
 *   B `recomputeEngineQuality`：off 影子（engine_quality + quality_rubric 落账，不改 completion_quality）；
 *       on 硬闸（replacedBaseScore = min(95, rubric.total)）；缺形态 ⇒ rubric null 不编分；两次确定同值；
 *   C 端到端：经 `buildTools` 真跑 `finalize_task`（off）⇒ 落 engine_quality/quality_rubric、
 *       completion_quality 仍 finalize_task 自评 95；开关 on ⇒ 官方基础分取 rubric（与引擎读数一致）；
 *   D 静态接线：control-finalize 在最终写库前合并 engine_quality/quality_rubric；执行体 <4000 行；
 *       quality-engine 零 electron/网络/LLM。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { buildTools, assessCompletionQuality } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import {
  engineQualityInputsFromContext,
  recomputeEngineQuality,
} from '../apps/worker-ant-desktop/src/main/core/quality-engine.js';
import { readQualityRubricRecord, QUALITY_RUBRIC_SETTING_KEY } from '../apps/worker-ant-desktop/src/main/core/quality-rubric-chain.js';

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
const CF_SRC = readSrc('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
const QE_SRC = readSrc('apps/worker-ant-desktop/src/main/core/quality-engine.ts');
const AE_SRC = readSrc('apps/worker-ant-desktop/src/main/core/agent-executor.ts');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261219-4-s1-'));
let dbSeq = 0;
function mkdb() {
  const db = initDatabase(path.join(tmpRoot, `db-${++dbSeq}`));
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p', 'P', ?)").run(tmpRoot);
  return db as unknown as { prepare: (sql: string) => { run: (...a: unknown[]) => unknown; get: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[] } };
}
function ctxOf(db: ReturnType<typeof mkdb>, taskId: string): Record<string, unknown> {
  const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
  try { return JSON.parse(row?.context_json || '{}') as Record<string, unknown>; } catch { return {}; }
}

function seedTask(db: ReturnType<typeof mkdb>, taskId: string, opts: { archetype?: string | null; sw?: string | null; steps?: number; tokens?: number } = {}): string {
  const work = fs.mkdtempSync(path.join(tmpRoot, `wd-${taskId}-`));
  const out = path.join(work, 'out.md');
  fs.writeFileSync(out, 'x'.repeat(1200));
  const ctx: Record<string, unknown> = {
    archetype: opts.archetype === null ? undefined : (opts.archetype ?? 'code'),
    execution_metrics: { stepsUsed: opts.steps ?? 8, totalTokens: opts.tokens ?? 5000 },
    tokens_used: opts.tokens ?? 5000,
    budget_max_tokens: 100000,
    max_steps: 50,
  };
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES (?, 'p', 't', 'd', 'completed', ?)")
    .run(taskId, JSON.stringify(ctx));
  db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, status, file_path) VALUES (?, 'p', ?, 'doc', 'out', 'completed', ?)")
    .run(`d-${taskId}`, taskId, out);
  db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES (?, ?, 'assistant', 'ok', 0)").run(`c1-${taskId}`, taskId);
  db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES (?, ?, 'assistant', 'ok', 0)").run(`c2-${taskId}`, taskId);
  db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES (?, ?, 'assistant', 'ok', 0)").run(`c3-${taskId}`, taskId);
  db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES (?, ?, 'tool', ?, 0)").run(`c4-${taskId}`, taskId, '[write_file] {"ok":true,"path":"out.md"}');
  if (opts.sw != null) {
    db.prepare("INSERT INTO wa_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(QUALITY_RUBRIC_SETTING_KEY, opts.sw);
  }
  return work;
}

async function main(): Promise<void> {
  console.log('\n【A】engineQualityInputsFromContext 取数');
  eq(engineQualityInputsFromContext({ execution_metrics: { stepsUsed: 7 }, tokens_used: 100, budget_max_tokens: 200, max_steps: 10, archetype: ' code ' }),
    { stepCount: 7, tokensUsed: 100, budgetTokens: 200, maxSteps: 10, archetype: 'code' }, 'A-1 正常取数（archetype 去空白）');
  eq(engineQualityInputsFromContext({ steps_total: 12, cost_estimate: { tokens: 300 } }),
    { stepCount: 12, tokensUsed: 300, budgetTokens: 0, maxSteps: 0, archetype: undefined }, 'A-2 回退 steps_total / cost_estimate.tokens');
  eq(engineQualityInputsFromContext(null), { stepCount: 0, tokensUsed: 0, budgetTokens: 0, maxSteps: 0, archetype: undefined }, 'A-3 null 输入不抛、全 0 不编');

  console.log('\n【B】recomputeEngineQuality 影子 / 硬闸 / 缺形态 / 确定性');
  {
    const db = mkdb();
    const work = seedTask(db, 'b-off');
    const r = recomputeEngineQuality(db as never, 'b-off', { workingDir: work, assess: assessCompletionQuality, now: () => Date.parse('2026-12-19T12:00:00.000Z') });
    ok(!!r, 'B-1 off 返回结果');
    eq(r?.engine.via, 'engine_recompute', 'B-2 via=engine_recompute');
    ok(typeof r?.engine.score === 'number' && Number.isFinite(r.engine.score), 'B-3 引擎分为有限数', String(r?.engine.score));
    eq(r?.engine.at, '2026-12-19T12:00:00.000Z', 'B-4 at 走注入时钟');
    ok(!!r?.rubric && Object.keys(r.rubric).sort().join(',') === 'band,coverage,dims,total,version', 'B-5 标准卡恰五键');
    eq(r?.replacedBaseScore, null, 'B-6 off ⇒ replacedBaseScore=null（不改基础分）');
    const ctxAfter = ctxOf(db, 'b-off');
    ok(readQualityRubricRecord(ctxAfter) !== null, 'B-7 off 影子仍落 quality_rubric 到 DB');
    ok(ctxAfter.completion_quality == null, 'B-8 引擎复算不写 completion_quality（自评账不动）');
    const r2 = recomputeEngineQuality(db as never, 'b-off', { workingDir: work, assess: assessCompletionQuality, now: () => Date.parse('2026-12-19T12:00:00.000Z') });
    eq(r2?.engine, r?.engine, 'B-9 两次调用逐字同值（确定性）');
    eq(r2?.rubric, r?.rubric, 'B-10 标准卡两次同值');

    // 硬闸 on
    db.prepare("INSERT INTO wa_settings (key, value) VALUES (?, 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(QUALITY_RUBRIC_SETTING_KEY);
    const dbOn = mkdb();
    const workOn = seedTask(dbOn, 'b-on', { sw: 'true' });
    const rOn = recomputeEngineQuality(dbOn as never, 'b-on', { workingDir: workOn, assess: assessCompletionQuality, now: () => Date.parse('2026-12-19T12:00:00.000Z') });
    ok(!!rOn && typeof rOn.rubric?.total === 'number', 'B-11 on ⇒ rubric.total 可得');
    eq(rOn?.replacedBaseScore, Math.min(95, rOn?.rubric?.total ?? 0), 'B-12 on ⇒ replacedBaseScore=min(95,rubric.total)');
    ok(rOn?.replacedBaseScore !== null, 'B-13 on ⇒ replacedBaseScore 非空');

    // 缺形态
    const dbNo = mkdb();
    const workNo = seedTask(dbNo, 'b-noarch', { archetype: null });
    const rNo = recomputeEngineQuality(dbNo as never, 'b-noarch', { workingDir: workNo, assess: assessCompletionQuality, now: () => 0 });
    ok(!!rNo && typeof rNo.engine.score === 'number', 'B-14 缺形态仍给引擎读数');
    eq(rNo?.rubric, null, 'B-15 缺形态 ⇒ rubric=null（不编分）');
    eq(rNo?.replacedBaseScore, null, 'B-16 缺形态 ⇒ 不替换基础分');
  }

  console.log('\n【C】端到端：经 buildTools 真跑 finalize_task（off / on）');
  {
    const db = mkdb();
    const work = fs.mkdtempSync(path.join(tmpRoot, 'wd-finalize-off-'));
    const out = path.join(work, 'result.md');
    fs.writeFileSync(out, '# result\n' + 'y'.repeat(1200));
    db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p-off', 'P', ?) ON CONFLICT(id) DO UPDATE SET working_dir = excluded.working_dir").run(work);
    const ctx = { archetype: 'code', execution_metrics: { stepsUsed: 8, totalTokens: 5000 }, tokens_used: 5000, budget_max_tokens: 100000, max_steps: 50 };
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('f-off', 'p-off', '最终任务', 'd', 'executing', ?)").run(JSON.stringify(ctx));
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('f-c1', 'f-off', 'assistant', '完成', 0)").run();
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('f-c2', 'f-off', 'assistant', '完成2', 0)").run();
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('f-c3', 'f-off', 'assistant', '完成3', 0)").run();
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('f-c4', 'f-off', 'tool', ?, 0)").run('[write_file] {"ok":true,"path":"result.md"}');
    db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, status, file_path) VALUES ('f-d1', 'p-off', 'f-off', 'doc', 'result', 'completed', ?)").run(out);
    const tools = buildTools({ db, dataDir: path.join(tmpRoot, 'data-off') } as never, 'f-off', 'p-off', work) as unknown as Record<string, { execute: (a: unknown) => Promise<string> }>;
    const resp = JSON.parse(await tools.finalize_task!.execute({ summary: '实现完成并验证', quality: 'excellent' })) as { success?: boolean; status?: string; error?: string };
    ok(!resp.error, 'C-1 finalize_task 无错误返回', resp.error ?? JSON.stringify(resp).slice(0, 100));
    eq(resp.status, 'finalized', 'C-2 finalize_task 返回 finalized（状态由执行体收尾置 completed）');
    const c = ctxOf(db, 'f-off');
    const cq = c.completion_quality as { score?: number; via?: string; feedback?: string } | undefined;
    eq(cq?.via, 'finalize_task', 'C-3 官方分仍为自评来路 finalize_task');
    eq(cq?.score, 95, 'C-4 开关 off：官方分仍 95（自评基线不改）');
    const eqRec = c.engine_quality as { score?: number; via?: string; feedback?: string; at?: string } | undefined;
    ok(!!eqRec && eqRec.via === 'engine_recompute' && typeof eqRec.score === 'number', 'C-5 engine_quality 落库（via=engine_recompute）', JSON.stringify(eqRec)?.slice(0, 80));
    ok(!!c.quality_rubric && readQualityRubricRecord(c) !== null, 'C-6 quality_rubric 落库（经最终整列写回后仍在）');
    ok(String(cq?.feedback ?? '').includes('engine_quality'), 'C-7 feedback 如实说明引擎复算另记', String(cq?.feedback ?? '').slice(0, 80));
    ok(!String(cq?.feedback ?? '').includes('未跑引擎六维评估'), 'C-8 feedback 不再谎称未跑引擎六维');

    // on：开关开启 ⇒ 官方基础分取 rubric 总分（与引擎读数一致，CAP 后仍同）
    const dbOn = mkdb();
    const workOn = fs.mkdtempSync(path.join(tmpRoot, 'wd-finalize-on-'));
    const outOn = path.join(workOn, 'result.md');
    fs.writeFileSync(outOn, '# result\n' + 'z'.repeat(1200));
    dbOn.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p-on', 'P', ?)").run(workOn);
    dbOn.prepare("INSERT INTO wa_settings (key, value) VALUES (?, 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(QUALITY_RUBRIC_SETTING_KEY);
    const ctxOn = { archetype: 'code', execution_metrics: { stepsUsed: 8, totalTokens: 5000 }, tokens_used: 5000, budget_max_tokens: 100000, max_steps: 50 };
    dbOn.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('f-on', 'p-on', '最终任务', 'd', 'executing', ?)").run(JSON.stringify(ctxOn));
    dbOn.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('o-c1', 'f-on', 'assistant', '完成', 0)").run();
    dbOn.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('o-c2', 'f-on', 'assistant', '完成2', 0)").run();
    dbOn.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('o-c3', 'f-on', 'assistant', '完成3', 0)").run();
    dbOn.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('o-c4', 'f-on', 'tool', ?, 0)").run('[write_file] {"ok":true,"path":"result.md"}');
    dbOn.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, status, file_path) VALUES ('o-d1', 'p-on', 'f-on', 'doc', 'result', 'completed', ?)").run(outOn);
    const toolsOn = buildTools({ db: dbOn, dataDir: path.join(tmpRoot, 'data-on') } as never, 'f-on', 'p-on', workOn) as unknown as Record<string, { execute: (a: unknown) => Promise<string> }>;
    const respOn = JSON.parse(await toolsOn.finalize_task!.execute({ summary: '实现完成并验证', quality: 'excellent' })) as { error?: string };
    ok(!respOn.error, 'C-9 on finalize_task 无错误返回', respOn.error ?? '');
    const cOn = ctxOf(dbOn, 'f-on');
    const cqOn = cOn.completion_quality as { score?: number; feedback?: string } | undefined;
    const rubOn = readQualityRubricRecord(cOn);
    ok(!!rubOn && typeof rubOn.total === 'number', 'C-10 on quality_rubric 落库');
    eq(cqOn?.score, Math.min(95, rubOn?.total ?? 0), 'C-11 on 官方分 = min(95, rubric.total)（CAP 未触发时与基础分同）');
    eq(cqOn?.score, (cOn.engine_quality as { score?: number } | undefined)?.score, 'C-12 on 官方分与 engine_quality 读数一致');
    ok(String(cqOn?.feedback ?? '').includes('标准卡基础分'), 'C-13 on feedback 标明标准卡基础分');
  }

  console.log('\n【D】静态接线与边界');
  ok(CF_SRC.includes('recomputeEngineQuality(db, taskId, { workingDir, assess: assessCompletionQuality })'), 'D-1 control-finalize 调 recomputeEngineQuality（注入 assess）');
  ok(CF_SRC.includes('ctxJson.engine_quality = engineEval.engine'), 'D-2 合并 engine_quality 到 ctxJson');
  ok(CF_SRC.includes('ctxJson.quality_rubric = engineEval.rubric'), 'D-3 合并 quality_rubric 到 ctxJson（随最终整列写回）');
  ok(CF_SRC.includes('const baseScore = engineEval?.replacedBaseScore ?? declaredScore'), 'D-4 基础分取 replacedBaseScore 否则自评');
  ok(CF_SRC.indexOf('recomputeEngineQuality(db, taskId') > 0
    && CF_SRC.indexOf('recomputeEngineQuality(db, taskId') < CF_SRC.lastIndexOf('UPDATE wa_tasks SET context_json = ?')
    && CF_SRC.indexOf('ctxJson.engine_quality = engineEval.engine') > 0
    && CF_SRC.indexOf('ctxJson.engine_quality = engineEval.engine') < CF_SRC.lastIndexOf('UPDATE wa_tasks SET context_json = ?'),
    'D-5 复算与 engine_quality 合并都在最终整列写库之前');
  ok(!/from ['"]electron['"]|createSafeProvider|generateText|fetch\(/.test(QE_SRC), 'D-6 quality-engine 零 electron/网络/LLM');
  ok(AE_SRC.split('\n').length <= 4000, 'D-7 agent-executor 行数 <=4000', String(AE_SRC.split('\n').length));

  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
