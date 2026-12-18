/**
 * zx_20261214_3 B3 受控回归 —— 预算闸/选型标签/通知去重：M19 + M2′ + M1/M23。
 *
 * 分组：
 *   M19  真实口径迁移 WARN：文案指向「任务 Token 预算」、同时给真实/旧口径与占比、说明闸仍按旧口径；
 *        闸语义与 `engine.token_gate_on_real_usage` 缺省不切（只改文案/指标诚实）。
 *   M2′  pro 槽位模型本身是 flash 族（deepseek-v4-flash）且 flash 槽 null ⇒ 不算回落（fellBack=false）、
 *        收口行按**实际模型族**计 flash（不再 flash 0 / pro N）；非 flash 名（glm-5.3-pro）回落仍 true。
 *   M1/M23 相同 `[降级通知]` / `[选型·指定]` / `[选型·沿用]` 同文只落一条；事实变化（模型/端点变了）
 *        文案不同 ⇒ 照常落新行（两侧标本）；`context_json.model_selection` 仍每次落库。
 *
 * 纪律：零网络（globalThis.fetch 桩）/ 零 electron；断言文案只用 PASS/FAIL；含 0→1 正面断言与两侧标本。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stripKeepingLines } from './lib/rr-pins.js';
import {
  appendStepModelRecord,
  createStepRoutedModel,
  isFlashModelName,
  readStepModelsRecord,
  stepModelCheckLine,
  STEP_MODELS_MULTI_TIER_SQL,
  type StepRouteRecord,
  type StepTierModelSpec,
} from '../apps/worker-ant-desktop/src/main/core/step-model-router.js';
import {
  isStepModelSwapSignal,
  shouldRefetchOnStepModel,
  type ModelSelection,
} from '../apps/worker-ant-desktop/src/main/core/model-selection.js';
import {
  formatUsageAccountingWarn,
  persistMainUsage,
} from '../apps/worker-ant-desktop/src/main/core/exec-usage-persist.js';
import {
  insertSystemNoticeOnce,
  selectModelForTask,
  type AnsClientLike,
} from '../apps/worker-ant-desktop/src/main/core/exec-model-select.js';

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

// ── 步级路由夹具 ──────────────────────────────────────────────────────────────

function fakeTierModel(calls: unknown[]): { model: never } {
  const model = {
    provider: 'fake',
    modelId: 'fake',
    specificationVersion: 'v1',
    defaultObjectGenerationMode: 'tool',
    doGenerate: async () => { throw new Error('not used'); },
    doStream: async (opts: { prompt: unknown }) => {
      calls.push(opts.prompt);
      return {
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'stream-start' });
            c.enqueue({ type: 'text-delta', textDelta: 'ok' });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 100, completionTokens: 50 } });
            c.close();
          },
        }),
      };
    },
  };
  return { model: model as never };
}

function tierSpec(name: string, calls: unknown[]): StepTierModelSpec & { model: never; name: string } {
  return { model: fakeTierModel(calls).model, name, price: { input: 1, output: 2 } };
}

async function consume(res: unknown): Promise<void> {
  for await (const _ch of (res as { stream: ReadableStream }).stream) { /* drain */ }
}

const HARD_PROMPT = [{ role: 'user', content: [{ type: 'text', text: '拆解这个任务' }] }] as never;
const MECH_PROMPT = [
  { role: 'user', content: [{ type: 'text', text: '任务' }] },
  { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', args: { path: 'a.md' } }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'read_file', result: 'x' }] },
] as never;

const DUMMY_SEL: ModelSelection = {
  strategySource: 'auto', strategy: 'balanced', model: 'deepseek-v4-flash', endpoint: '本机',
  capabilityMatch: 'full', reason: '', inputPricePer1k: null, outputPricePer1k: null, currency: null, pinned: null,
};

async function sectionM2(): Promise<void> {
  console.log('\n【M2′】flash 名主模型不误记回落 + 收口行按实际模型族统计');
  ok(isFlashModelName('deepseek-v4-flash') === true, 'M2-0a deepseek-v4-flash 判 flash 族');
  ok(isFlashModelName('deepseek-flash') === true && isFlashModelName('gemini-2.5-flash') === true
    && isFlashModelName('flash-lite') === true && isFlashModelName('deepseek-flash:free') === true,
    'M2-0b 常见 flash 族命名均可判出');
  ok(isFlashModelName('deepseek-v4-pro') === false && isFlashModelName('glm-5.3-pro') === false
    && isFlashModelName('flashlight') === false && isFlashModelName('') === false && isFlashModelName(null) === false,
    'M2-0c 非 flash 名/子串词/空值不误判');

  // 标本 A：主模型本身是 flash 族、flash 槽 null、机械步 ⇒ 走 pro 槽位但不算回落
  const proCallsA: unknown[] = [];
  const decA: StepRouteRecord[] = [];
  const hA = createStepRoutedModel({
    pro: tierSpec('deepseek-v4-flash', proCallsA),
    flash: { model: null, name: null, price: null },
    onDecision: (r) => decA.push(r),
  });
  await consume(await hA.model.doStream({ prompt: MECH_PROMPT } as never));
  const recA = decA[0];
  ok(recA?.model === 'deepseek-v4-flash' && recA?.reason === 'mechanical', 'M2-1a 机械步实际执行 deepseek-v4-flash', JSON.stringify(recA));
  ok(recA?.fellBack === false, 'M2-1b ★flash 族主模型不记回落（fellBack=false）', `fellBack=${String(recA?.fellBack)}`);
  ok(proCallsA.length === 1, 'M2-1c 实际委派 pro 槽位模型（flash 槽为空）');
  ok(isStepModelSwapSignal(recA) === false, 'M2-1d ★isStepModelSwapSignal 不再误报换路');
  ok(shouldRefetchOnStepModel(DUMMY_SEL, recA) === false, 'M2-1e 已有选型时不误触发补读');

  // 标本 B：pro 是非 flash 名、flash 槽 null、机械步 ⇒ 真回落仍 true
  const proCallsB: unknown[] = [];
  const decB: StepRouteRecord[] = [];
  const hB = createStepRoutedModel({
    pro: tierSpec('glm-5.3-pro', proCallsB),
    flash: { model: null, name: null, price: null },
    onDecision: (r) => decB.push(r),
  });
  await consume(await hB.model.doStream({ prompt: MECH_PROMPT } as never));
  const recB = decB[0];
  ok(recB?.model === 'glm-5.3-pro' && recB?.tier === 'pro', 'M2-2a 非 flash 名 pro 执行机械步', JSON.stringify(recB));
  ok(recB?.fellBack === true, 'M2-2b ★真回落仍如实记 fellBack=true（对照侧）', `fellBack=${String(recB?.fellBack)}`);
  ok(isStepModelSwapSignal(recB) === true && shouldRefetchOnStepModel(DUMMY_SEL, recB) === true,
    'M2-2c 真回落仍触发换路信号/补读');

  // 标本 C：flash 槽可用时机械步照常走 flash 槽
  const proCallsC: unknown[] = [];
  const flashCallsC: unknown[] = [];
  const decC: StepRouteRecord[] = [];
  const hC = createStepRoutedModel({
    pro: tierSpec('deepseek-v4-pro', proCallsC),
    flash: tierSpec('deepseek-v4-flash', flashCallsC),
    onDecision: (r) => decC.push(r),
  });
  await consume(await hC.model.doStream({ prompt: MECH_PROMPT } as never));
  ok(decC[0]?.tier === 'flash' && decC[0]?.model === 'deepseek-v4-flash' && decC[0]?.fellBack === false,
    'M2-3 flash 槽可用 ⇒ 机械步仍走 flash 槽（旧行为不变）', JSON.stringify(decC[0]));

  // 收口行：按实际模型族统计（不是槽位 tier）
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}')");
  db.prepare('INSERT INTO wa_tasks (id) VALUES (?)').run('t-flash-pro');
  appendStepModelRecord(db as never, 't-flash-pro', { ...recA!, step: 1 }, { flashModel: null });
  appendStepModelRecord(db as never, 't-flash-pro', { ...recA!, step: 2 }, { flashModel: null });
  const lineFlash = stepModelCheckLine(db as never, 't-flash-pro');
  ok(!!lineFlash && lineFlash.includes('flash 2 / pro 0'),
    'M2-4a ★flash 名主模型收口行计 flash 2 / pro 0（不再 flash 0 / pro 2）', lineFlash ?? 'null');
  ok(!!lineFlash && !lineFlash.includes('flash 0 / pro 2') && !lineFlash.includes('flash 0 / pro 0'),
    'M2-4b 收口行无 flash 0 误导计数');

  const recPro: StepRouteRecord = {
    ...recB!, step: 1, model: 'glm-5.3-pro', tier: 'pro', fellBack: true,
  };
  db.prepare('INSERT INTO wa_tasks (id) VALUES (?)').run('t-pro');
  appendStepModelRecord(db as never, 't-pro', recPro, { flashModel: null });
  appendStepModelRecord(db as never, 't-pro', { ...recPro, step: 2 }, { flashModel: null });
  const linePro = stepModelCheckLine(db as never, 't-pro');
  ok(!!linePro && linePro.includes('flash 0 / pro 2'),
    'M2-4c 非 flash 名 pro 模型收口行仍 flash 0 / pro 2（对照侧）', linePro ?? 'null');

  db.prepare('INSERT INTO wa_tasks (id) VALUES (?)').run('t-mixed');
  appendStepModelRecord(db as never, 't-mixed', { ...decC[0]!, step: 1 }, { flashModel: 'deepseek-v4-flash' });
  appendStepModelRecord(db as never, 't-mixed', { ...recPro, step: 2 }, { flashModel: 'deepseek-v4-flash' });
  const lineMixed = stepModelCheckLine(db as never, 't-mixed');
  ok(!!lineMixed && lineMixed.includes('flash 1 / pro 1'), 'M2-4d 混合任务 flash 1 / pro 1', lineMixed ?? 'null');

  // tier 仍按槽位落库（SQL 多档占比语义不变）：t-flash-pro 两步 tier 都是 pro ⇒ 单档
  const back = readStepModelsRecord(db as never, 't-flash-pro');
  ok(back?.steps.every((s) => s.tier === 'pro'), 'M2-5a 落账 tier 仍记执行槽位 pro（口径不重定义）',
    back?.steps.map((s) => s.tier).join(',') ?? '');
  const agg = db.prepare(STEP_MODELS_MULTI_TIER_SQL).get() as { tasks_with_steps?: number; tasks_multi_tier?: number };
  ok(agg?.tasks_with_steps === 3 && agg?.tasks_multi_tier === 1,
    'M2-5b 多档占比 SQL 仍按槽位复算：3 任务中仅混合任务多档', JSON.stringify(agg));

  const smr = readCode(`${A}/src/main/core/step-model-router.ts`);
  ok(/export function isFlashModelName\(name: unknown\): boolean/.test(smr), 'M2-6a isFlashModelName 导出在册');
  ok(/fellBack: decision\.tier === 'flash' && !isFlashModelName\(String\(opts\.pro\.name \?\? ''\)\)/.test(smr),
    'M2-6b 回落判定排除 flash 族 pro 模型');
  ok(/const family: StepTier = isFlashModelName\(s\.model\) \? 'flash' : 'pro';/.test(smr),
    'M2-6c stepModelCheckLine 按实际模型族计数');
  db.close();
}

function sectionM19(): void {
  console.log('\n【M19】真实口径迁移 WARN：指向任务预算 + 双口径可见 + 闸语义不动');
  const warnNear = formatUsageAccountingWarn({
    realTokens: 6500, legacyTokens: 1000, maxTokens: 10000, realRatio: 0.65, gateMode: 'legacy',
  });
  ok(warnNear.includes('任务 Token 预算'), 'M19-1a 文案点名「任务 Token 预算」', warnNear);
  ok(!warnNear.includes('项目预算'), 'M19-1b 不再误称「项目预算」');
  ok(warnNear.includes('真实用量 6500') && warnNear.includes('旧口径 1000') && warnNear.includes('真实'),
    'M19-1c 真实/旧口径两数都在');
  ok(warnNear.includes('65%') && warnNear.includes('旧口径占比 10%'), 'M19-1d 真实占比与旧口径占比都给', warnNear);
  ok(warnNear.includes('接近') && !warnNear.includes('超过'), 'M19-1e 未满 100% 说「接近」');
  ok(warnNear.includes('budget_gate_mode=legacy') && warnNear.includes('未硬停') && warnNear.includes('闸仍按旧口径'),
    'M19-1f 明说闸仍按旧口径、未硬停');

  const warnOver = formatUsageAccountingWarn({
    realTokens: 12000, legacyTokens: 2000, maxTokens: 10000, realRatio: 1.2, gateMode: 'legacy',
  });
  ok(warnOver.includes('超过') && !warnOver.includes('接近') && warnOver.includes('120%') && warnOver.includes('20%'),
    'M19-2 超过 100% 说「超过」（另一侧标本）', warnOver);

  const run = (tokenGateOnReal: boolean, realTokens: number, legacyTokens: number): {
    ctx: Record<string, unknown>; added: string[];
  } => {
    const ctx: Record<string, unknown> = {};
    const added: string[] = [];
    persistMainUsage({
      ctxJson: ctx,
      main: { prompt: realTokens, completion: 0, tokens: realTokens, cost: 0.1 },
      legacy: { prompt: legacyTokens, completion: 0, tokens: legacyTokens, cost: 0.01 },
      accountingV2: true,
      tokenGateOnReal,
      usageReconciled: 'ok',
      pricing: { inputPricePer1k: 0.001, outputPricePer1k: 0.002, cnyRate: 1, inUsd: false },
      modelName: 'deepseek-v4-flash',
      maxTokens: 10000,
      maxCost: 0,
      costGateActive: false,
      mergeChecks: (_prev, fresh) => { added.push(...fresh); return fresh; },
    });
    return { ctx, added };
  };

  const rLegacy = run(false, 6500, 1000);
  ok(rLegacy.added.length === 1 && rLegacy.added[0]!.includes('任务 Token 预算') && !rLegacy.added[0]!.includes('项目预算'),
    'M19-3a persistMainUsage 迁移宽限真正落 WARN（含任务 Token 预算、不含项目预算）', rLegacy.added[0] ?? 'none');
  ok(rLegacy.ctx.budget_gate_mode === 'legacy' && rLegacy.ctx.budget_gate_ratio === 0.1 && rLegacy.ctx.budget_usage_ratio === 0.65,
    'M19-3b 闸比例仍按旧口径 0.1、展示真实口径 0.65（行为未变）', JSON.stringify({
      mode: rLegacy.ctx.budget_gate_mode, gate: rLegacy.ctx.budget_gate_ratio, usage: rLegacy.ctx.budget_usage_ratio,
    }));

  const rBelow = run(false, 5900, 5900);
  ok(rBelow.added.length === 0, 'M19-3c 真实占比 59% ⇒ 不出 WARN（阈值 60% 未动）');
  const rAt = run(false, 6000, 6000);
  ok(rAt.added.length === 1, 'M19-3d 真实占比 60% ⇒ 出 WARN（0→1 正面断言）');

  const rReal = run(true, 6500, 100);
  ok(rReal.added.length === 0 && rReal.ctx.budget_gate_mode === 'real' && rReal.ctx.budget_gate_ratio === 0.65,
    'M19-3e tokenGateOnReal=true ⇒ 无迁移 WARN、闸按真实口径 0.65（开关语义不动）');

  const up = readCode(`${A}/src/main/core/exec-usage-persist.ts`);
  ok(/formatUsageAccountingWarn\(/.test(up) && /export function formatUsageAccountingWarn/.test(up),
    'M19-4a 落账出口调用同一纯函数成文');
  ok(up.includes('记账口径已修正'), 'M19-4b 保留「记账口径已修正」可回查关键字（旧钉兼容）');
  ok(!up.includes('项目预算'), 'M19-4c exec-usage-persist.ts 不再出现「项目预算」');
  const ex = readCode(`${A}/src/main/core/agent-executor.ts`);
  ok(ex.includes("readBoolSettingDefaultOff(db, 'engine.token_gate_on_real_usage')"),
    'M19-4d engine.token_gate_on_real_usage 仍缺省关（不擅切闸）');
  const sb = readCode(`${A}/src/main/core/settings-bool.ts`);
  ok(sb.includes("'engine.token_gate_on_real_usage'"), 'M19-4e 设置键仍在册（接线未拆）');
}

// ── 选型通知去重夹具（逐列照抄 rr_zx_20261214_2_s3.ts，不放宽）──────────────────

const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_channels (id TEXT PRIMARY KEY, channel_type TEXT, status TEXT DEFAULT 'active');
CREATE TABLE wa_im_conversations (id TEXT PRIMARY KEY, channel_id TEXT, external_user_id TEXT, direction TEXT, message_json TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_notify_log (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, kind TEXT, suppressed INTEGER DEFAULT 0, outcome TEXT DEFAULT '', detail TEXT DEFAULT '', at INTEGER);
`;

type AnyDb = import('better-sqlite3').Database;

function mkDb(taskId: string, ctx: Record<string, unknown> = {}, settings: Record<string, string> = {}): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  for (const [k, v] of Object.entries(settings)) {
    d.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)').run(k, v);
  }
  d.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run(taskId, JSON.stringify(ctx));
  return d as unknown as AnyDb;
}

function convRows(db: AnyDb, taskId: string): Array<{ role: string; content: string }> {
  return db.prepare('SELECT role, content FROM wa_task_conversations WHERE task_id = ? ORDER BY rowid ASC')
    .all(taskId) as Array<{ role: string; content: string }>;
}

function replyOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'm-main', model_name: 'main-model', provider_id: 'pv-main', provider_name: '主供应商',
    url: 'https://main.example.com/v1', api_key: 'k',
    capabilities: ['chat', 'function-calling'],
    input_price_per_1k: 0.001, output_price_per_1k: 0.002, provider_currency: 'CNY',
    sameProviderFallback: null, crossProviderFallback: null, fallback: null,
    ...over,
  };
}

async function sectionNotices(): Promise<void> {
  console.log('\n【M1/M23】重复通知去重（同文幂等、变文重发）');
  const realFetch = globalThis.fetch;
  let probeOk = false;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    const good = probeOk || url.includes('backup.example.com');
    return {
      ok: good, status: good ? 200 : 503,
      json: async () => ({ data: [] }), text: async () => '',
    } as unknown as Response;
  }) as unknown as typeof fetch;

  try {
    // A. 探活未过无备用 ⇒ `[降级通知]` 同文只落一条；换模型名 ⇒ 变文重发
    {
      const taskId = 'task-b3-degrade';
      const db = mkDb(taskId, { keep_me: 42 });
      let modelName = 'main-model';
      const ans: AnsClientLike = {
        getOptimalModel: async () => JSON.parse(JSON.stringify(replyOf({ model_name: modelName }))),
      };
      const base = {
        db, taskId, projectId: 'p1', taskCtxJson: '{}',
        ansClient: ans, archetype: 'code' as const, modelStrategy: 'balanced',
      };
      await selectModelForTask(base);
      await selectModelForTask(base);
      const degrade1 = convRows(db, taskId).filter((r) => r.role === 'system' && r.content.startsWith('[降级通知]'));
      ok(degrade1.length === 1, 'M1-1a ★同任务两次选型（同事实）只落 1 条 [降级通知]', `count=${degrade1.length}`);
      ok(degrade1[0]?.content.includes('main-model') === true, 'M1-1b 降级文案含当前模型名', degrade1[0]?.content ?? '');
      const ctx1 = JSON.parse(String((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string }).context_json)) as Record<string, unknown>;
      ok((ctx1.model_selection as { model?: string } | undefined)?.model === 'main-model', 'M1-1c context_json.model_selection 照常落库');
      ok(ctx1.keep_me === 42, 'M1-1d 兄弟键 keep_me 仍在（json_set 单键未整份覆写）');

      modelName = 'main-model-2';
      await selectModelForTask(base);
      const degrade2 = convRows(db, taskId).filter((r) => r.role === 'system' && r.content.startsWith('[降级通知]'));
      ok(degrade2.length === 2 && degrade2[1]!.content.includes('main-model-2'),
        'M1-1e ★事实变化（模型变了）⇒ 文案不同，照常落第 2 条', `count=${degrade2.length}`);
      const ctx2 = JSON.parse(String((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json: string }).context_json)) as Record<string, unknown>;
      ok((ctx2.model_selection as { model?: string } | undefined)?.model === 'main-model-2', 'M1-1f 选型记录随新模型更新');
    }

    // B. `[选型·指定]` 同文只落一条；回落模型变 ⇒ 变文重发
    {
      probeOk = true;
      const taskId = 'task-b3-pinned';
      const db = mkDb(taskId, {}, { 'model.default_model': 'deepseek-v4-pro' });
      let replyModel = 'deepseek-v4-flash';
      const ans: AnsClientLike = {
        getOptimalModel: async () => JSON.parse(JSON.stringify(replyOf({
          id: 'm-flash', model_name: replyModel, url: 'https://ok.example.com/v1',
        }))),
      };
      const base = {
        db, taskId, projectId: 'p1', taskCtxJson: '{}',
        ansClient: ans, archetype: 'code' as const, modelStrategy: 'balanced',
      };
      await selectModelForTask(base);
      await selectModelForTask(base);
      const pinned1 = convRows(db, taskId).filter((r) => r.content.startsWith('[选型·指定]'));
      ok(pinned1.length === 1, 'M1-2a ★两次同事实选型只落 1 条 [选型·指定]', `count=${pinned1.length}`);
      ok(pinned1[0]?.content === '[选型·指定] 指定模型 deepseek-v4-pro 未出现在本次 ANS 选型返回的端点池中，已自动选型为 deepseek-v4-flash',
        'M1-2b 文案逐字正确（zx_20261216_1 B2/M-13：池外措辞不称端点不可用）', pinned1[0]?.content ?? '');
      ok(!String(pinned1[0]?.content ?? '').includes('不在本次可用端点中'),
        'M1-2b2 不再把「未出现在选型池」说成「可用端点」问题');

      replyModel = 'deepseek-v4-max';
      await selectModelForTask(base);
      const pinned2 = convRows(db, taskId).filter((r) => r.content.startsWith('[选型·指定]'));
      ok(pinned2.length === 2 && pinned2[1]!.content.includes('deepseek-v4-max'),
        'M1-2c ★回落结果变了 ⇒ 落第 2 条 [选型·指定]', `count=${pinned2.length}`);
    }

    // C. 账户级故障 `[降级通知]` 同文只落一条；备用模型变了 ⇒ 第 2 条
    {
      probeOk = false;
      const taskId = 'task-b3-sdkfb';
      let fbModel = 'backup-model';
      let ctxJsonObj: Record<string, unknown> = {
        sdk_fallback: { url: 'https://backup.example.com/v1', model_name: fbModel },
      };
      const db = mkDb(taskId, ctxJsonObj);
      const ans: AnsClientLike = { getOptimalModel: async () => JSON.parse(JSON.stringify(replyOf())) };
      const call = (): Promise<unknown> => selectModelForTask({
        db, taskId, projectId: 'p1', taskCtxJson: JSON.stringify(ctxJsonObj),
        ansClient: ans, archetype: 'code', modelStrategy: 'balanced',
      });
      await call();
      await call();
      const fbLines1 = convRows(db, taskId).filter((r) => r.content.startsWith('[降级通知]'));
      ok(fbLines1.length === 1 && fbLines1[0]!.content.includes('账户级故障') && fbLines1[0]!.content.includes('backup-model'),
        'M1-3a ★账户级故障降级通知同文只落 1 条', `count=${fbLines1.length}`);

      fbModel = 'backup-model-2';
      ctxJsonObj = { sdk_fallback: { url: 'https://backup.example.com/v1', model_name: fbModel } };
      await call();
      const fbLines2 = convRows(db, taskId).filter((r) => r.content.startsWith('[降级通知]'));
      ok(fbLines2.length === 2 && fbLines2[1]!.content.includes('backup-model-2'),
        'M1-3b 备用模型变了 ⇒ 落第 2 条（事实变化仍能重发）', `count=${fbLines2.length}`);
    }

    // D. 去重 helper 本体：0→1 正面断言 + 同文幂等 + 变文新增
    {
      const taskId = 'task-b3-helper';
      const db = mkDb(taskId);
      const first = insertSystemNoticeOnce(db as never, taskId, '[测试] 同一句');
      const second = insertSystemNoticeOnce(db as never, taskId, '[测试] 同一句');
      const third = insertSystemNoticeOnce(db as never, taskId, '[测试] 另一句');
      const rows = convRows(db, taskId);
      ok(first === true && second === false && third === true,
        'M1-4a helper 返回 true/false/true（0→1 正面 + 幂等）', `${String(first)}/${String(second)}/${String(third)}`);
      ok(rows.length === 2 && rows[0]!.role === 'system' && rows[1]!.content === '[测试] 另一句',
        'M1-4b 库里恰 2 行 system（同文只落 1、异文落新）', `rows=${rows.length}`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }

  // 静态：helper 是通知写口唯一调用处（账户降级 / 探活降级 / 指定结果）
  const ems = readCode(`${A}/src/main/core/exec-model-select.ts`);
  ok(/export function insertSystemNoticeOnce\(db: Database\.Database, taskId: string, content: string\): boolean/.test(ems),
    'M1-5a insertSystemNoticeOnce 导出在册（signature 未放宽）');
  ok(ems.includes("WHERE task_id = ? AND role = 'system' AND content = ? LIMIT 1"),
    'M1-5b 判重按 task_id + role=system + content 精确匹配');
  const helperCalls = (ems.match(/insertSystemNoticeOnce\(/g) ?? []).length;
  // zx_20261217_1 B1（修 M-22）：新增两处同走 helper 的通知写口（能力纠偏 `[选型·纠偏]` / `[选型建议]`）——
  //   仍全部经唯一写口 insertSystemNoticeOnce，不另写落库。
  ok(helperCalls === 6, 'M1-5c helper 定义 1 + 五处通知写口调用（账户降级/探活降级/指定结果/能力纠偏/选型建议）', `count=${helperCalls}`);
  ok(/insertSystemNoticeOnce\(\s*db, taskId,\s*`\[降级通知\] 检测到 AI 供应商账户级故障/.test(ems),
    'M1-5d 账户级故障 [降级通知] 走 helper');
  ok(/const line = degradeNoticeText\(\{[\s\S]*?\}\);\s*insertSystemNoticeOnce\(db, taskId, line\);/.test(ems),
    'M1-5e 探活/切换 [降级通知] 走 helper');
  ok(/const line = pinned\.source === 'resume'[\s\S]*?insertSystemNoticeOnce\(db, taskId, line\);/.test(ems),
    'M1-5f [选型·指定/沿用] 走 helper');
  const ms = readCode(`${A}/src/main/core/model-selection.ts`);
  ok(/if \(evt\.fellBack === true\) return true;/.test(ms), 'M1-5g isStepModelSwapSignal 口径未变（仍认 fellBack/upgraded）');
}

async function main(): Promise<void> {
  await sectionM2();
  sectionM19();
  await sectionNotices();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
