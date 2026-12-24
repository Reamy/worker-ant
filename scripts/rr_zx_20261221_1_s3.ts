/**
 * rr_zx_20261221_1_s3 —— 里程碑 S3「任务详情页每步成本/缓存与档位明细上屏 + 人工收口成本漏记修补」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261221_1.md` §4 S3（目标 / 设计 1–5 / 验收判据 1–7）。
 *
 * 分组：
 *   A  `buildStepCostView`（真实现）：汇总 cacheHR ≈ 0.968 且与 `buildCostCacheView` 逐字段相等；
 *      miss 序列 `[300,300,300,300,300,9000]` ⇒ 第 6 步 `missSpike=true`、其余 false；
 *      缺 `cacheReadTokens` 的步 ⇒ 该字段 null（**不是 0**）；坏输入不抛。
 *   B  `flashUnavailableReason` 落账：pro 含 reasoning + flashTier=null ⇒ 含 `reasoning` 且 `tier` 仍 pro
 *      （决策零变化）；pro 无 reasoning + flash 可用 ⇒ 该字段不写（键不出现）；ANS 零命中 ⇒ 原因指向 ANS。
 *   C  M-03 回填三侧：`cost_estimate` 缺 `cost` + `cost_used>0` ⇒ 补 `cost` 且保留 input/output；
 *      已有完整 `cost` ⇒ 原样不动；无 `cost_estimate` ⇒ 沿用既有回填（不回归）；
 *      `model-performance` 读旧账行成本不再为 NULL（且全无成本仍为 null，不补 0）。
 *   D  静态：renderer grep ≥ 1；`TaskContextLedger` 的 `data-cost-cache-line` 仍在（汇总未删）；
 *      `step-cost-view.ts` 零依赖（不引 electron / better-sqlite3）；不新增 IPC 字段。
 *
 * ⚠ 不打开真库、不碰生产行为；内存库用 `node:sqlite`（不依赖 better-sqlite3 ABI）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildStepCostView,
  markCacheMissSpikes,
  CACHE_MISS_SPIKE_K,
  CACHE_MISS_SPIKE_FACTOR,
} from '../apps/worker-ant-desktop/src/main/core/step-cost-view.js';
import {
  buildCostCacheView,
  buildCostCacheViewFromTaskContext,
} from '../apps/worker-ant-desktop/src/main/core/cost-cache-view.js';
import { appendStepModelRecord, readStepModelsRecord } from '../apps/worker-ant-desktop/src/main/core/step-model-router.js';
import { describeFlashUnavailable, stepModelRecordMeta, wireStepRoutedModel } from '../apps/worker-ant-desktop/src/main/core/exec-step-routing.js';
import { backfillManualCompletionAccounting } from '../apps/worker-ant-desktop/src/main/core/exec-metrics.js';
import { collectModelPerformance } from '../apps/worker-ant-desktop/src/main/core/model-performance.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (a: unknown, b: unknown, label: string): void =>
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);

const ROOT = path.join(__dirname, '..');
const rd = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

// ── 桩 LanguageModel（与 rr_zx_20261216_4_s4 同款：真流分片，finish 带 usage）───────────────
function fakeModel(name: string): { model: unknown; calls: unknown[] } {
  const calls: unknown[] = [];
  const model = {
    provider: 'rr-fake',
    modelId: name,
    specificationVersion: 'v1',
    defaultObjectGenerationMode: 'tool',
    doStream: async (options: unknown) => {
      calls.push(options);
      const chunks = [
        { type: 'text-delta', textDelta: 'ok' },
        { type: 'finish', finishReason: 'stop', usage: { promptTokens: 1000, completionTokens: 500 } },
      ];
      const stream = new ReadableStream<unknown>({
        start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); },
      });
      return { stream } as never;
    },
    doGenerate: async () => ({}) as never,
  };
  return { model, calls };
}
const userMsg = (text: string) => ({ role: 'user', content: [{ type: 'text', text }] });
const toolCallMsg = (names: string[]) => ({
  role: 'assistant',
  content: names.map((n, i) => ({ type: 'tool-call', toolCallId: `tc-${i}`, toolName: n, args: {} })),
});
const toolResultMsg = (name: string) => ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'tc-0', toolName: name, result: {} }] });
/** 机械步 prompt（上一步全是只读工具）⇒ routeStepModel 判 mechanical。 */
const MECH_PROMPT = [userMsg('任务'), toolCallMsg(['read_file']), toolResultMsg('read_file')] as never;

/** 消费整条流（TransformStream 的 transform 只在读流时跑；不消费 ⇒ finish 不结算）。 */
const consume = async (r: unknown): Promise<number> => {
  let n = 0;
  for await (const _ch of (r as { stream: ReadableStream<unknown> }).stream) n += 1;
  return n;
};

type AnyDb = {
  prepare: (sql: string) => { get: (...a: unknown[]) => unknown; run: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[] };
  exec: (s: string) => void;
};

const ctxOf = (db: AnyDb, id: string): Record<string, unknown> =>
  JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(id) as { context_json: string }).context_json) as Record<string, unknown>;

/** 一步的落账样本（形状照 `StepRouteRecord` 如实带字段；不给的字段就真缺——用来钉「缺 ⇒ null」）。 */
const stepRec = (o: {
  step: number; promptTokens?: number; cacheReadTokens?: number; cacheMissTokens?: number; cost?: number | null;
  tier?: string; reason?: string; model?: string;
}): Record<string, unknown> => ({
  step: o.step, attempt: 1, tier: o.tier ?? 'pro', model: o.model ?? 'glm-5.4',
  reason: o.reason ?? 'mechanical', switchReason: o.reason ?? 'mechanical',
  fellBack: false, fallbackReason: null, upgraded: false,
  promptTokens: o.promptTokens ?? 0, completionTokens: 100,
  ...(o.cacheReadTokens === undefined ? {} : { cacheReadTokens: o.cacheReadTokens }),
  ...(o.cacheMissTokens === undefined ? {} : { cacheMissTokens: o.cacheMissTokens }),
  cost: o.cost === undefined ? 0.01 : o.cost,
  at: '2026-12-21T00:00:00.000Z',
});

// ══ A 每步成本视图（真实现）════════════════════════════════════════════════════════════════
function groupA(): void {
  console.log('\n【A】buildStepCostView：汇总同值 + miss 突增 + 缺字段 null');

  // A-1 汇总：cacheRead=2,330,880 / cacheMiss=76,955 / prompt=2,407,835 ⇒ cacheHR ≈ 0.968
  const stepsA = [
    stepRec({ step: 1, promptTokens: 600_000, cacheReadTokens: 560_000, cacheMissTokens: 40_000 }),
    stepRec({ step: 2, promptTokens: 600_000, cacheReadTokens: 580_000, cacheMissTokens: 20_000 }),
    stepRec({ step: 3, promptTokens: 603_835, cacheReadTokens: 590_880, cacheMissTokens: 12_955 }),
    stepRec({ step: 4, promptTokens: 604_000, cacheReadTokens: 600_000, cacheMissTokens: 4_000 }),
  ];
  const ctxA = {
    step_models: { at: '2026-12-21T00:00:00.000Z', flashModel: null, tiers: 2, steps: stepsA },
  };
  const viewA = buildStepCostView(ctxA);
  eq(
    [viewA.summary.cacheReadTokens, viewA.summary.promptTokens, viewA.summary.cacheHitRate],
    [2_330_880, 2_407_835, 0.968],
    'A-1 汇总 cacheRead=2,330,880 / prompt=2,407,835 / cacheHitRate=0.968',
  );
  ok(Math.abs((viewA.summary.cacheHitRate ?? 0) - 0.968) <= 0.001, 'A-1b cacheHitRate 与 0.968 差 ≤ 0.001（±0.001）',
    String(viewA.summary.cacheHitRate));
  ok(viewA.summary.line.includes('输入缓存命中 2.33M/2.41M（96.8%）'), 'A-1c 汇总行沿用 formatCostCacheLine 文案', viewA.summary.line);
  // 逐字段与 buildCostCacheView 相等（不另算一份）
  const direct = buildCostCacheView({ costEstimate: null, stepModels: ctxA.step_models });
  const fromCtx = buildCostCacheViewFromTaskContext(ctxA);
  eq(viewA.summary, direct, 'A-2 汇总逐字段 === buildCostCacheView（不另算一份）');
  eq(viewA.summary, fromCtx, 'A-2b 汇总逐字段 === buildCostCacheViewFromTaskContext');
  ok(Object.keys(direct).every((k) => JSON.stringify((viewA.summary as unknown as Record<string, unknown>)[k]) === JSON.stringify((direct as unknown as Record<string, unknown>)[k])),
    'A-2c 逐键比对：汇总每个键与 buildCostCacheView 同值');
  // 有 cost_estimate 时同样逐字段相等（非全 null 路径）
  const ctxA2 = {
    cost_estimate: { inputTokens: 2_407_835, outputTokens: 900, cache_read_tokens: 2_330_880, cache_hit_rate: 0.968, inputPricePer1k: 4, cache_read_price_per_1k: 0.4, cny_rate: 7 },
    step_models: ctxA.step_models,
  };
  eq(buildStepCostView(ctxA2).summary, buildCostCacheViewFromTaskContext(ctxA2),
    'A-2d cost_estimate 在场 ⇒ 汇总（含节省估算）与 buildCostCacheView 逐字段相等');
  ok(buildStepCostView(ctxA2).summary.savedCostCny !== null, 'A-2e 节省估算沿用既有真源（非 null）',
    String(buildStepCostView(ctxA2).summary.savedCostCny));
  // 每步行：cacheMiss 汇总自洽
  eq(viewA.steps.map((s) => s.cacheMissTokens).reduce<number>((a, b) => a + (b ?? 0), 0), 76_955, 'A-3 每步 cacheMissTokens 合计 = 76,955');
  eq(viewA.steps.map((s) => s.cacheReadTokens).reduce<number>((a, b) => a + (b ?? 0), 0), 2_330_880, 'A-3b 每步 cacheReadTokens 合计 = 2,330,880');
  ok(viewA.hasStepModels === true && viewA.steps.length === 4, 'A-3c hasStepModels=true 且 4 步');
  eq([viewA.steps[0].step, viewA.steps[0].tier, viewA.steps[0].model, viewA.steps[0].switchReason],
    [1, 'pro', 'glm-5.4', 'mechanical'], 'A-3d 行字段 {step,tier,model,switchReason} 如实派生');

  // A-4 miss 序列 [300×5, 9000] ⇒ 第 6 步 missSpike=true，其余 false
  const missSeq = [300, 300, 300, 300, 300, 9000];
  const ctxSpike = {
    step_models: {
      at: 't', flashModel: null, tiers: 2,
      steps: missSeq.map((m, i) => stepRec({ step: i + 1, promptTokens: m + 100, cacheReadTokens: 100, cacheMissTokens: m })),
    },
  };
  const viewSpike = buildStepCostView(ctxSpike);
  eq(viewSpike.steps.map((s) => s.missSpike), [false, false, false, false, false, true],
    'A-4 序列 [300×5,9000] ⇒ 只有第 6 步 missSpike=true');
  ok(viewSpike.steps[5].cacheMissTokens === 9000 && viewSpike.steps[0].cacheMissTokens === 300, 'A-4b missSpike 步的 cacheMissTokens 原样保留');
  // 纯函数直跑（不改入参、默认 k=5/factor=5）
  eq([CACHE_MISS_SPIKE_K, CACHE_MISS_SPIKE_FACTOR], [5, 5], 'A-5 默认 k=5 / factor=5');
  const rawIn = missSeq.map((m) => ({ cacheMissTokens: m }));
  const marked = markCacheMissSpikes(rawIn);
  eq(marked.map((s) => s.missSpike), [false, false, false, false, false, true], 'A-5b markCacheMissSpikes 默认参数同判');
  ok(!('missSpike' in rawIn[5]), 'A-5c markCacheMissSpikes 不修改入参（纯函数）');
  eq(markCacheMissSpikes([{ cacheMissTokens: null }, { cacheMissTokens: 9000 }, { cacheMissTokens: 9000 }]).map((s) => s.missSpike),
    [false, false, false], 'A-6 无读数步不猜（null ⇒ false；基线里无读数 ⇒ false）');
  eq(markCacheMissSpikes([{ cacheMissTokens: 300 }, { cacheMissTokens: 9000 }], { factor: 40 }).map((s) => s.missSpike),
    [false, false], 'A-6b factor 可注入（9000 > 300×40 不成立 ⇒ false）');
  eq(markCacheMissSpikes([{ cacheMissTokens: 100 }, { cacheMissTokens: 200 }, { cacheMissTokens: 800 }]).map((s) => s.missSpike),
    [false, false, true], 'A-6c 偶数窗取中位均值（[100,200] 中位 150 ⇒ 800 > 750 ⇒ true）');

  // A-7 缺 cacheReadTokens 的步 ⇒ 该字段 null（不是 0）
  const ctxMissing = {
    step_models: {
      at: 't', flashModel: null, tiers: 2,
      steps: [
        { step: 1, attempt: 1, tier: 'pro', model: 'glm-5.4', reason: 'hard_default', fellBack: false, upgraded: false, promptTokens: 1000, completionTokens: 10, cost: 0.01, at: 't' },
      ],
    },
  };
  const viewMissing = buildStepCostView(ctxMissing);
  ok(viewMissing.steps[0].cacheReadTokens === null, 'A-7 缺 cacheReadTokens 的步 ⇒ 该字段 null（不补 0）',
    JSON.stringify(viewMissing.steps[0].cacheReadTokens));
  ok(viewMissing.steps[0].cacheReadTokens !== 0, 'A-7b 该字段不是 0');
  ok(viewMissing.steps[0].cacheMissTokens === null, 'A-7c 缺 cacheMissTokens ⇒ null');
  ok(viewMissing.summary.cacheReadTokens === null && viewMissing.summary.available === false,
    'A-7d 汇总无缓存读数 ⇒ cacheReadTokens null 且 available=false（不编百分比）');
  // 旧记录只有 reason（无 switchReason 别名）⇒ 按别名取到
  eq(viewMissing.steps[0].switchReason, 'hard_default', 'A-7e 旧记录只有 reason ⇒ switchReason 按别名取（不编）');

  // A-8 账头 flashUnavailableReason 回显
  const ctxReason = { step_models: { ...ctxA.step_models, flashUnavailableReason: '主模型能力含 reasoning（chat,reasoning）：禁 flash 降档以防 reasoning_content 回放 400，全步走 pro' } };
  ok(String(buildStepCostView(ctxReason).flashUnavailableReason ?? '').includes('reasoning'), 'A-8 账头 flashUnavailableReason 回显到视图');
  ok(buildStepCostView(ctxA).flashUnavailableReason === null, 'A-8b 无该键 ⇒ null（不编）');

  // A-9 坏输入不抛
  const empty = buildStepCostView(null);
  ok(empty.steps.length === 0 && empty.hasStepModels === false && empty.summary.available === false, 'A-9 null 输入 ⇒ 空视图（不抛、不补 0）');
  ok(buildStepCostView('{bad json').steps.length === 0, 'A-9b 坏 JSON 串 ⇒ 空视图（不抛）');
  eq(buildStepCostView(JSON.stringify(ctxA)).steps.length, viewA.steps.length, 'A-9c 字符串 ctx 与对象 ctx 同解');
}

// ══ B flashUnavailableReason 落账 ═══════════════════════════════════════════════════════════
async function groupB(): Promise<void> {
  console.log('\n【B】flashUnavailableReason 落账（仅解释、不改决策）');

  const metaReasoning = stepModelRecordMeta({ proCapabilities: ['chat', 'reasoning'], flashTier: null });
  ok(metaReasoning.flashUnavailableReason !== null && metaReasoning.flashUnavailableReason.includes('reasoning'),
    'B-1 pro 含 reasoning + flashTier=null ⇒ 原因含 reasoning', String(metaReasoning.flashUnavailableReason));
  ok(metaReasoning.flashModel === null, 'B-1b flashModel=null（未解析到 flash 档）');
  ok(metaReasoning.flashUnavailableReason === describeFlashUnavailable(['chat', 'reasoning'], null),
    'B-1c 原因与 describeFlashUnavailable 同源（不另算一份）');

  // B-2 全链路：wireStepRoutedModel → onDecision → appendStepModelRecord → context_json.step_models
  const db = new DatabaseSync(':memory:') as unknown as AnyDb;
  db.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}');`);
  db.exec(`CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT, event_type TEXT,
    aggregate_type TEXT, aggregate_id TEXT, aggregate_version INTEGER DEFAULT 1, payload TEXT, metadata TEXT DEFAULT '{}', occurred_at TEXT);`);
  db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t-b-reasoning', '{}');
  const pro = fakeModel('glm-5.4');
  const wired = wireStepRoutedModel({
    db: db as never, taskId: 't-b-reasoning', projectId: 'p1', runId: 'run-b',
    provider: { chat: () => pro.model as never }, modelName: 'glm-5.4',
    inputPricePer1k: 1, outputPricePer1k: 2, cnyFactorOf: () => 7,
    flashTier: null, proCapabilities: ['chat', 'reasoning'],
  }) as unknown as { doStream: (o: unknown) => Promise<unknown> };
  await consume(await wired.doStream({ prompt: MECH_PROMPT }));
  const recB = readStepModelsRecord(db as never, 't-b-reasoning');
  ok(!!recB && typeof recB.flashUnavailableReason === 'string' && recB.flashUnavailableReason.includes('reasoning'),
    'B-2 ★step_models 顶层落 flashUnavailableReason（含 reasoning）', String(recB?.flashUnavailableReason ?? null));
  eq(recB?.flashModel, null, 'B-2b 账头 flashModel 仍 null');
  ok(recB?.steps[0]?.tier === 'pro', 'B-2c ★tier 仍为 pro（决策零变化）', String(recB?.steps[0]?.tier));
  ok(recB?.steps[0]?.fellBack === true && recB?.steps[0]?.reason === 'mechanical',
    'B-2d 机械步照旧「想走 flash 但回落」：fellBack=true / reason=mechanical（既有语义未改）',
    JSON.stringify({ fellBack: recB?.steps[0]?.fellBack, reason: recB?.steps[0]?.reason }));

  // B-3 pro 无 reasoning + flash 可用 ⇒ 原因 null / 字段不写
  const endpoint = {
    url: 'https://example.invalid/v1', apiKey: 'k', name: 'deepseek-v4-flash',
    price: { input: 1, output: 2 },
  };
  const metaOk = stepModelRecordMeta({ proCapabilities: ['chat'], flashTier: endpoint });
  eq(metaOk, { flashModel: 'deepseek-v4-flash', flashUnavailableReason: null },
    'B-3 pro 无 reasoning + flash 可用 ⇒ 原因 null（flashModel 如实记）');
  db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t-b-flashok', '{}');
  appendStepModelRecord(db as never, 't-b-flashok', { ...(recB!.steps[0] as never) }, metaOk);
  const recOk = readStepModelsRecord(db as never, 't-b-flashok');
  ok(!!recOk && !('flashUnavailableReason' in recOk), 'B-3b ★flash 可用 ⇒ 该字段不写（键不出现，不编空串）',
    JSON.stringify(Object.keys(recOk ?? {})));

  // B-4 ANS 零命中（非 reasoning）⇒ 原因指向 ANS 选型
  db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t-b-ans', '{}');
  const wiredAns = wireStepRoutedModel({
    db: db as never, taskId: 't-b-ans', projectId: 'p1', runId: 'run-b2',
    provider: { chat: () => pro.model as never }, modelName: 'glm-5.4',
    inputPricePer1k: 1, outputPricePer1k: 2, cnyFactorOf: () => 7,
    flashTier: null, proCapabilities: ['chat'],
  }) as unknown as { doStream: (o: unknown) => Promise<unknown> };
  await consume(await wiredAns.doStream({ prompt: MECH_PROMPT }));
  const recAns = readStepModelsRecord(db as never, 't-b-ans');
  ok(typeof recAns?.flashUnavailableReason === 'string' && recAns.flashUnavailableReason.includes('ANS'),
    'B-4 ANS 未返回便宜档 ⇒ 原因指向 auxModelRequest（不编「reasoning」原因）', String(recAns?.flashUnavailableReason ?? null));

  // B-5 静态：接线处用同一份 meta；不改 tier 决策与 fallbackReason
  const routingSrc = rd('apps/worker-ant-desktop/src/main/core/exec-step-routing.ts');
  ok(routingSrc.includes('appendStepModelRecord(opts.db, opts.taskId, withRun, stepModelRecordMeta(opts))'),
    'B-5 接线 onDecision 传 stepModelRecordMeta(opts)（落账唯一来源）');
  ok(routingSrc.includes('unavailableReason: describeFlashUnavailable(opts.proCapabilities, opts.flashTier)'),
    'B-5b 既有 flash spec 的 unavailableReason 表达式原样保留（未改回落决策）');
  const routerSrc = rd('apps/worker-ant-desktop/src/main/core/step-model-router.ts');
  ok(routerSrc.includes('flashUnavailableReason?: string | null') && routerSrc.includes('!curHasReason && reason'),
    'B-5c step_models 类型新增 flashUnavailableReason 且旧账缺原因时可续补（已有不覆盖）');
  const db2 = new DatabaseSync(':memory:') as unknown as AnyDb;
  db2.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}');`);
  db2.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t-b-keep', JSON.stringify({
    step_models: { at: 't', flashModel: null, tiers: 2, flashUnavailableReason: '旧原因', steps: [] },
  }));
  appendStepModelRecord(db2 as never, 't-b-keep', { ...(recB!.steps[0] as never) }, { flashModel: null, flashUnavailableReason: '新原因' });
  eq(readStepModelsRecord(db2 as never, 't-b-keep')?.flashUnavailableReason, '旧原因', 'B-5d 已有原因不覆盖（apend 只补缺）');
}

// ══ C M-03 人工收口成本漏记修补 ═════════════════════════════════════════════════════════════
function groupC(): void {
  console.log('\n【C】M-03 回填三侧 + model-performance 读侧回退');

  const db = new DatabaseSync(':memory:') as unknown as AnyDb;
  db.exec(`CREATE TABLE wa_tasks (
    id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL DEFAULT '', status TEXT DEFAULT 'pending',
    context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));`);
  const ins = (id: string, ctx: Record<string, unknown>, status = 'completed', updatedAt = '2026-12-21 01:00:00'): void => {
    db.prepare('INSERT INTO wa_tasks (id, project_id, title, status, context_json, updated_at) VALUES (?,?,?,?,?,?)')
      .run(id, 'p1', `任务 ${id}`, status, JSON.stringify(ctx), updatedAt);
  };

  // C-1 cost_estimate 缺 cost（18_12 S6/S7 真标本形态）+ cost_used=44.425844 ⇒ 只补 cost 及缺失身份键
  ins('t-c-partial', {
    cost_used: 44.425844, tokens_used: 1234, model_selection: { model: 'glm-5.4' },
    cost_estimate: { inputTokens: 3000, outputTokens: 900 },
  });
  const r1 = backfillManualCompletionAccounting(db as never, 't-c-partial');
  ok(r1.filledCost === true, 'C-1 缺 cost 且 cost_used>0 ⇒ 回填（filledCost=true）');
  const c1 = ctxOf(db, 't-c-partial').cost_estimate as Record<string, unknown>;
  eq(c1.cost, 44.425844, 'C-1b ★回填后 cost=44.425844');
  eq([c1.inputTokens, c1.outputTokens], [3000, 900], 'C-1c ★既有 inputTokens/outputTokens 原样保留');
  eq([c1.currency, c1.model, c1.source], ['CNY', 'glm-5.4', 'manual_updateStatus_backfill_cost'],
    'C-1d 缺失的 currency/model/source 补齐（model 取 model_selection）');
  const r1b = backfillManualCompletionAccounting(db as never, 't-c-partial');
  ok(r1b.filledCost === false, 'C-1e 幂等：二次调用无变化（filledCost=false）');

  // C-2 已有完整 cost ⇒ 原样不动（不覆盖）
  ins('t-c-keep', { cost_used: 99.9, tokens_used: 10, cost_estimate: { cost: 1.23, currency: 'CNY', source: 'engine', inputTokens: 5, outputTokens: 6 } });
  const r2 = backfillManualCompletionAccounting(db as never, 't-c-keep');
  const c2 = ctxOf(db, 't-c-keep').cost_estimate as Record<string, unknown>;
  ok(r2.filledCost === false, 'C-2 已有有限 cost ⇒ 不回填');
  eq([c2.cost, c2.source, c2.inputTokens, c2.outputTokens], [1.23, 'engine', 5, 6], 'C-2b ★已有完整 cost ⇒ 原样不动');
  // 已有 cost=0 也是有限数（合法值，不覆盖）
  ins('t-c-zero', { cost_used: 5, tokens_used: 10, cost_estimate: { cost: 0, currency: 'CNY' } });
  backfillManualCompletionAccounting(db as never, 't-c-zero');
  eq((ctxOf(db, 't-c-zero').cost_estimate as Record<string, unknown>).cost, 0, 'C-2c cost=0 是有限数 ⇒ 不覆盖（不把 0 当缺）');

  // C-3 无 cost_estimate + cost_used>0 ⇒ 沿用既有回填（不回归）
  ins('t-c-none', { cost_used: 19.403922, tokens_used: 9435024, model_selection: { model: 'glm-5.3-pro' }, execution_metrics: { totalTokens: 10167504 } });
  const r3 = backfillManualCompletionAccounting(db as never, 't-c-none');
  ok(r3.filledCost === true && r3.tokenViewsDiffer === true, 'C-3 无 cost_estimate ⇒ 沿用既有回填（filledCost + tokenViewsDiffer）');
  const c3 = ctxOf(db, 't-c-none').cost_estimate as Record<string, unknown>;
  eq([c3.cost, c3.currency, c3.tokens, c3.model, c3.source], [19.403922, 'CNY', 9435024, 'glm-5.3-pro', 'manual_updateStatus_backfill'],
    'C-3b 既有回填形状逐字不变（source=manual_updateStatus_backfill）');

  // C-4 cost_estimate 缺 cost 但 cost_used=0 ⇒ 不补（无真值可补，不编 0）
  ins('t-c-zero-used', { cost_used: 0, tokens_used: 0, cost_estimate: { inputTokens: 10, outputTokens: 2 } });
  const r4 = backfillManualCompletionAccounting(db as never, 't-c-zero-used');
  const c4 = ctxOf(db, 't-c-zero-used').cost_estimate as Record<string, unknown>;
  ok(r4.filledCost === false && c4.cost === undefined, 'C-4 cost_used=0 ⇒ 不补 cost（不编 0）');

  // C-5 model-performance 读侧：旧账行只有 cost_used ⇒ 成本不再为 NULL
  ins('t-mp-old', {
    last_model: 'glm-5.4-old', execution_metrics: { totalTokens: 5000 }, cost_used: 44.425844,
    cost_estimate: { inputTokens: 3000, outputTokens: 900 },
  });
  ins('t-mp-new', {
    last_model: 'glm-5.4-old', execution_metrics: { totalTokens: 6000 }, cost_estimate: { cost: 10.5 },
  });
  ins('t-mp-nocost', { last_model: 'glm-5.4-nocost', execution_metrics: { totalTokens: 7000 } });
  const perf = collectModelPerformance(db as never, { now: Date.parse('2026-12-21T12:00:00Z'), windowDays: 90 });
  const by = Object.fromEntries(perf.rows.map((r) => [r.model, r]));
  ok(by['glm-5.4-old']?.avgCost !== null, 'C-5 ★model-performance 读旧账行成本不再为 NULL', String(by['glm-5.4-old']?.avgCost));
  ok(Math.abs((by['glm-5.4-old']?.avgCost ?? 0) - (44.425844 + 10.5) / 2) < 1e-9,
    'C-5b 旧账回退 cost_used 与既有 cost 同池取均值', String(by['glm-5.4-old']?.avgCost));
  eq(by['glm-5.4-nocost']?.avgCost, null, 'C-5c 全无成本 ⇒ 仍 null（不补 0）');
  const perfSrc = rd('apps/worker-ant-desktop/src/main/core/model-performance.ts');
  ok(perfSrc.includes("COALESCE(json_extract(context_json, '$.cost_estimate.cost'),")
    && perfSrc.includes("json_extract(context_json, '$.cost_used')) AS cost"),
    'C-5d 读侧 SQL：COALESCE(cost_estimate.cost, cost_used)（仅读侧回退）');
}

// ══ D 静态：renderer + 零依赖 + 不新增 IPC ═══════════════════════════════════════════════
function groupD(): void {
  console.log('\n【D】静态：renderer 明细上屏 + 汇总锚点仍在 + 零依赖');
  const costSecRel = 'apps/worker-ant-desktop/renderer/src/pages/task-detail/TaskCostSection.tsx';
  const costSec = rd(costSecRel);
  const hits = costSec.match(/cacheMiss|missSpike|step_models|buildStepCostView/g) ?? [];
  ok(hits.length >= 1, 'D-1 renderer grep 命中 cacheMiss|missSpike|step_models|buildStepCostView ≥ 1', `hits=${hits.length}`);
  ok(costSec.includes('buildStepCostView(p.ctx)'), 'D-2 直接消费 core 纯函数 buildStepCostView(ctx)（不新增 IPC 字段）');
  ok(costSec.includes('未采集'), 'D-3 读不到显示「未采集」');
  ok(!costSec.includes('useState('), 'D-4 不新增 useState（S1 的 ≤109 状态棘轮不受影响）');
  ok(!/window\.electronAPI|invoke\(/.test(costSec), 'D-5 不新增 IPC 调用');
  ok(costSec.includes('formatCostCacheLine'), 'D-6 汇总行沿用 formatCostCacheLine（文案唯一生成口）');
  ok(!costSec.includes('data-cost-cache-line'), 'D-7 不复制 data-cost-cache-line 锚点（汇总锚点仍唯一在 TaskContextLedger）');
  const lines = costSec.split('\n');
  ok(lines.length <= 600, 'D-8 TaskCostSection ≤ 600 行', `lines=${lines.length}`);
  ok(lines.every((l) => l.length <= 2000), 'D-9 无 > 2000 字符超长行', `max=${Math.max(...lines.map((l) => l.length))}`);
  ok(!/#[0-9a-fA-F]{3,8}\b/.test(costSec), 'D-10 无裸十六进制色（走既有 token 色）');

  const ledger = rd('apps/worker-ant-desktop/renderer/src/components/task/TaskContextLedger.tsx');
  ok(ledger.includes('data-cost-cache-line') && ledger.includes('formatCostCacheLine(costCache)'),
    'D-11 TaskContextLedger 的 data-cost-cache-line 汇总行仍在（未删汇总）');
  const close = rd('apps/worker-ant-desktop/renderer/src/pages/task-detail/DetailClose.tsx');
  ok(close.includes('<TaskCostSection p={p} />'), 'D-12 详情页仍挂 TaskCostSection（汇总行之下）');
  const ledgerIdx = close.indexOf('TaskContextLedger');
  const costIdx = close.indexOf('<TaskCostSection');
  ok(ledgerIdx > 0 && costIdx > ledgerIdx, 'D-13 每步明细排在汇总「成本与缓存」（TaskContextLedger）之后');
  const stepListPath = path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/pages/task-detail/TaskStepList.tsx');
  ok(!fs.existsSync(stepListPath) || rd('apps/worker-ant-desktop/renderer/src/pages/task-detail/TaskStepList.tsx').includes('missSpike'),
    'D-14 TaskStepList.tsx 若存在则同源显示 missSpike（S1 未产出的该组件 ⇒ 只此一处在 TaskCostSection）');

  const viewSrc = rd('apps/worker-ant-desktop/src/main/core/step-cost-view.ts');
  ok(viewSrc.includes("from './cost-cache-view.js'") && viewSrc.includes('buildCostCacheView('),
    'D-15 step-cost-view 复用 buildCostCacheView（汇总不另算一份）');
  ok(!/from ['"](electron|better-sqlite3|node:)/.test(viewSrc), 'D-16 step-cost-view 零依赖（不引 electron / DB / node 内建）');
  ok(viewSrc.includes('export function buildStepCostView') && viewSrc.includes('export function markCacheMissSpikes'),
    'D-17 导出 buildStepCostView / markCacheMissSpikes');
  ok(viewSrc.includes('export const CACHE_MISS_SPIKE_K = 5') && viewSrc.includes('export const CACHE_MISS_SPIKE_FACTOR = 5'),
    'D-18 miss 突增常量 k=5 / factor=5 可机检');
}

async function main(): Promise<void> {
  console.log('\n########## zx_20261221_1 S3 · 每步成本/缓存/档位明细上屏 + 人工收口成本漏记修补 ##########');
  groupA();
  await groupB();
  groupC();
  groupD();
}

main().then(() => {
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261221_1_s3: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}).catch((e) => {
  console.error('rr_zx_20261221_1_s3 异常：', e);
  process.exit(1);
});
