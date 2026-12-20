/**
 * zx_20261220_3 S2 受控回归 —— 步级路由缓存粘滞 + flash 缓存价 + 后台记忆巩固硬闸。
 *
 * 覆盖（真源直引、零网络）：
 *   A routeStepModel：缺省旧行为逐字不变；粘滞状态（prevTier/mechanicalStreak/prevCacheReadTokens）规则正反标本；
 *   B createStepRoutedModel(stickyTier)：序列演练（单机械步不降 → 连续两机械步降 flash → 保持 → 难步回 pro）；
 *     缺省 stickyTier=false 仍为旧行为（第 2 步机械步 reason=mechanical）；
 *   C resolveFlashTier 缓存价（有/无两种标本）+ 接线静态断言（不再硬编码 cacheRead null，stickyTier: true）；
 *   D memory-llm-budget 纯函数：预算消耗/耗尽/记账/摘要/设置读取边界；
 *   E spacedRepetition 预算 0 时零模型调用（真实现 + 内存库 + 假 ansClient）；
 *   F 巩固/复盘接线静态断言（紧 maxTokens、预算传入、设置读取、bg 预算日志）。
 * 纪律：断言文案不含失败字形；零网络、不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  routeStepModel,
  createStepRoutedModel,
  STICKY_DOWNGRADE_MIN_CONSECUTIVE_MECHANICAL,
  type StepRouteRecord,
  type StepTierModelSpec,
} from '../apps/worker-ant-desktop/src/main/core/step-model-router.js';
import { resolveFlashTier } from '../apps/worker-ant-desktop/src/main/core/exec-step-routing.js';
import {
  createLlmCallBudget,
  tryConsumeLlmCall,
  recordLlmBudgetUsage,
  budgetSummary,
  readMemoryConsolidationMaxCalls,
  MEMORY_CONSOLIDATION_MAX_CALLS_KEY,
  DEFAULT_MEMORY_CONSOLIDATION_MAX_CALLS,
  DEFAULT_BACKGROUND_REVIEW_MAX_CALLS,
  MEMORY_VERDICT_MAX_TOKENS,
  MEMORY_SHORT_JSON_MAX_TOKENS,
  MEMORY_LONG_JSON_MAX_TOKENS,
  BACKGROUND_REVIEW_EXTRACT_MAX_TOKENS,
} from '../apps/worker-ant-desktop/src/main/core/memory-llm-budget.js';
import { spacedRepetition } from '../apps/worker-ant-desktop/src/main/core/memory-consolidation.js';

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

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

type PromptMsg = { role: string; content: unknown };
const userMsg = (text: string): PromptMsg => ({ role: 'user', content: [{ type: 'text', text }] });
const toolCallMsg = (names: string[]): PromptMsg => ({
  role: 'assistant',
  content: names.map((n, i) => ({ type: 'tool-call', toolCallId: `c${i}`, toolName: n, args: {} })),
});
const toolResultMsg = (name: string): PromptMsg => ({
  role: 'tool',
  content: [{ type: 'tool-result', toolCallId: 'c0', toolName: name, result: 'ok' }],
});

function fakeTier(name: string, calls: string[], opts?: { cacheReadTokens?: number }): { spec: StepTierModelSpec; model: never } {
  const spec: StepTierModelSpec = {
    model: {
      provider: `fake.${name}`,
      modelId: name,
      specificationVersion: 'v1',
      defaultObjectGenerationMode: 'tool',
      doGenerate: async () => { throw new Error('not used'); },
      doStream: async () => {
        calls.push(name);
        const chunks: Array<Record<string, unknown>> = [
          { type: 'stream-start' },
          { type: 'text-delta', textDelta: 'x' },
          {
            type: 'finish',
            finishReason: 'stop',
            usage: { promptTokens: 1000, completionTokens: 100 },
            ...(opts?.cacheReadTokens !== undefined
              ? { providerMetadata: { openai: { prompt_tokens_details: { cached_tokens: opts.cacheReadTokens } }, deepseek: { prompt_cache_hit_tokens: opts.cacheReadTokens } } }
              : {}),
          },
        ];
        const stream = new ReadableStream<unknown>({
          start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); },
        });
        return { stream } as never;
      },
    } as never,
    name,
    price: { input: 1, output: 2, cacheRead: 0.25 },
  };
  return { spec, model: spec.model };
}

async function consume(r: unknown): Promise<void> {
  for await (const _ch of (r as { stream: ReadableStream<unknown> }).stream) { /* drain */ }
}

async function main(): Promise<void> {
  console.log('\n【A】routeStepModel：旧行为不变 + 粘滞规则');
  {
    const d1 = routeStepModel({ mechanical: true, attempt: 1 });
    ok(d1.tier === 'flash' && d1.reason === 'mechanical' && !('switched' in d1), 'A-1 缺省机械首试仍 flash/mechanical（旧行为不变）', JSON.stringify(d1));
    const d2 = routeStepModel({ mechanical: false, attempt: 1 });
    ok(d2.tier === 'pro' && d2.reason === 'hard_default' && !('switched' in d2), 'A-2 缺省难步仍 pro/hard_default');
    const d3 = routeStepModel({ mechanical: true, attempt: 2 });
    ok(d3.tier === 'pro' && d3.reason === 'retry_upgrade' && d3.upgraded, 'A-3 缺省重试升档不变');
    const d4 = routeStepModel({ mechanical: false, attempt: 2 });
    ok(d4.tier === 'pro' && d4.reason === 'retry_upgrade' && !d4.upgraded, 'A-4 缺省 pro 重试封顶不变');

    eq(STICKY_DOWNGRADE_MIN_CONSECUTIVE_MECHANICAL, 2, 'A-5 降档门槛常量 = 2');
    const s1 = routeStepModel({ mechanical: true, attempt: 1, prevTier: 'pro', mechanicalStreak: 0, prevCacheReadTokens: null });
    ok(s1.tier === 'pro' && s1.reason === 'sticky_keep' && s1.switched === false, 'A-6 pro 后首个机械步保持 pro（不单步抖动）', JSON.stringify(s1));
    const s2 = routeStepModel({ mechanical: true, attempt: 1, prevTier: 'pro', mechanicalStreak: 1, prevCacheReadTokens: null });
    ok(s2.tier === 'flash' && s2.reason === 'mechanical_downgrade' && s2.switched === true, 'A-7 连续第二个机械步降 flash', JSON.stringify(s2));
    const s3 = routeStepModel({ mechanical: true, attempt: 1, prevTier: 'pro', mechanicalStreak: 1, prevCacheReadTokens: 800 });
    ok(s3.tier === 'pro' && s3.reason === 'sticky_keep', 'A-8 上步暖缓存命中 ⇒ 机械步不降档（保护缓存）', JSON.stringify(s3));
    const s4 = routeStepModel({ mechanical: true, attempt: 1, prevTier: 'flash', mechanicalStreak: 3, prevCacheReadTokens: 0 });
    ok(s4.tier === 'flash' && s4.reason === 'flash_keep' && s4.switched === false, 'A-9 flash 后机械步保持 flash');
    const s5 = routeStepModel({ mechanical: false, attempt: 1, prevTier: 'flash', mechanicalStreak: 3 });
    ok(s5.tier === 'pro' && s5.reason === 'hard_default' && s5.switched === true, 'A-10 flash 后难步立即回 pro');
    const s6 = routeStepModel({ mechanical: true, attempt: 2, prevTier: 'flash', mechanicalStreak: 1 });
    ok(s6.tier === 'pro' && s6.reason === 'retry_upgrade' && s6.upgraded && s6.switched === true, 'A-11 粘滞下 flash 重试升 pro');
    const s7 = routeStepModel({ mechanical: true, attempt: 2, prevTier: 'pro', mechanicalStreak: 0 });
    ok(s7.tier === 'pro' && s7.reason === 'retry_upgrade' && !s7.upgraded && s7.switched === false, 'A-12 粘滞下 pro 重试维持 pro');
  }

  console.log('\n【B】createStepRoutedModel：粘滞开/关序列');
  {
    // 粘滞关（缺省）⇒ 旧行为：首步 pro、第二步机械 flash（reason mechanical）
    const callsOld: string[] = [];
    const hOld = createStepRoutedModel({
      pro: { ...fakeTier('pro-old', callsOld).spec, name: 'pro-old' } as never,
      flash: fakeTier('flash-old', callsOld).spec,
      cnyFactorOf: () => 1,
    });
    const p1 = [userMsg('任务')];
    const p2 = [userMsg('任务'), toolCallMsg(['read_file']), toolResultMsg('read_file')];
    await consume(await hOld.model.doStream({ prompt: p1 } as never));
    await consume(await hOld.model.doStream({ prompt: p2 } as never));
    eq(hOld.ledger.map((r) => [r.tier, r.reason]), [['pro', 'hard_default'], ['flash', 'mechanical']], 'B-1 stickyTier=false ⇒ 旧行为逐字不变');
    ok(!('switched' in (hOld.ledger[1] as StepRouteRecord)), 'B-2 非粘滞记录无 switched 键');

    // 粘滞开 ⇒ 序列：pro → 机械1 保持 → 机械2 降 flash → 机械保持 → 难步回 pro
    const calls: string[] = [];
    const recs: StepRouteRecord[] = [];
    const h = createStepRoutedModel({
      pro: { ...fakeTier('pro', calls).spec, name: 'pro' } as never,
      flash: fakeTier('flash', calls).spec,
      cnyFactorOf: () => 1,
      stickyTier: true,
      onDecision: (r) => recs.push(r),
    });
    const mechOf = (n: number) => [userMsg('任务'), toolCallMsg(['read_file']), toolResultMsg('read_file'), userMsg(`step ${n}`)];
    await consume(await h.model.doStream({ prompt: p1 } as never));                  // 1: 首步 pro
    await consume(await h.model.doStream({ prompt: mechOf(2) } as never));           // 2: 机械1 保持 pro
    await consume(await h.model.doStream({ prompt: mechOf(3) } as never));           // 3: 机械2 降 flash
    await consume(await h.model.doStream({ prompt: mechOf(4) } as never));           // 4: 机械保持 flash
    await consume(await h.model.doStream({ prompt: [userMsg('任务 5')] } as never)); // 5: 难步回 pro
    eq(recs.map((r) => [r.tier, r.reason, r.switched]), [
      ['pro', 'hard_default', false],
      ['pro', 'sticky_keep', false],
      ['flash', 'mechanical_downgrade', true],
      ['flash', 'flash_keep', false],
      ['pro', 'hard_default', true],
    ], 'B-3 粘滞序列：单步不切 → 连续机械降 flash → 保持 → 难步回 pro');
    eq(recs.map((r) => r.switchReason), recs.map((r) => r.reason), 'B-4 switchReason 与 reason 同源');
    eq(calls, ['pro', 'pro', 'flash', 'flash', 'pro'], 'B-5 实际委派档位序列与决策一致');
  }

  console.log('\n【C】flash 缓存价与接线');
  {
    const mkAns = (reply: Record<string, unknown>) => ({ getOptimalModel: async () => reply });
    const ep1 = await resolveFlashTier(mkAns({ url: 'u', api_key: 'k', model_name: 'qwen-c', input_price_per_1k: 0.5, output_price_per_1k: 1.5, cache_read_price_per_1k: 0.1 }));
    ok(ep1?.price.cacheRead === 0.1, 'C-1 回包带 cache_read_price_per_1k ⇒ 取到缓存价 0.1', JSON.stringify(ep1?.price));
    const ep2 = await resolveFlashTier(mkAns({ url: 'u', api_key: 'k', model_name: 'qwen-c', input_price_per_1k: 0.5, output_price_per_1k: 1.5 }));
    ok(ep2?.price.cacheRead === null, 'C-2 缺缓存价 ⇒ null（保守全价，不编 0）', JSON.stringify(ep2?.price));
    const routing = read('apps/worker-ant-desktop/src/main/core/exec-step-routing.ts');
    ok(!routing.includes('cacheRead: null') && routing.includes('cacheRead: opts.flashTier.price.cacheRead ?? null'), 'C-3 flash 价不再硬编码 null（有价用价缺价 null）');
    ok(routing.includes('stickyTier: true'), 'C-4 生产接线启用 stickyTier');
  }

  console.log('\n【D】memory-llm-budget 纯函数');
  {
    eq(createLlmCallBudget(-1).maxCalls, DEFAULT_MEMORY_CONSOLIDATION_MAX_CALLS, 'D-1 负值回落缺省 12');
    eq(createLlmCallBudget(0).maxCalls, 0, 'D-2 0 合法（禁用 LLM）');
    const b = createLlmCallBudget(2);
    eq([tryConsumeLlmCall(b), tryConsumeLlmCall(b), tryConsumeLlmCall(b)], [true, true, false], 'D-3 预算 2：前两次放行第三次拒绝');
    eq([b.calls, b.skipped], [2, 1], 'D-4 calls=2 skipped=1');
    eq(tryConsumeLlmCall(undefined), true, 'D-5 无预算 ⇒ 放行（旧调用零变化）');
    const pricing = { inputPricePer1k: 1, outputPricePer1k: 2, cacheReadPricePer1k: null, modelName: 'deepseek-v4-flash' };
    recordLlmBudgetUsage(b, { promptTokens: 1000, completionTokens: 500 }, pricing, 'deepseek-v4-flash');
    eq([b.tokensIn, b.tokensOut, b.costCny], [1000, 500, 2], 'D-6 预算记账：tokens 1000/500 cost = 1+1 = 2');
    recordLlmBudgetUsage(b, { promptTokens: 100, completionTokens: 0 }, undefined, 'x');
    eq(b.costCny, 2, 'D-7 无价只记 tokens 不编成本');
    eq(budgetSummary(b), { maxCalls: 2, llmCalls: 2, skippedByBudget: 1, tokensIn: 1100, tokensOut: 500, costCny: 2 }, 'D-8 摘要字段齐全');

    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
    eq(readMemoryConsolidationMaxCalls(db as never), 12, 'D-9 未设置 ⇒ 缺省 12');
    db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(MEMORY_CONSOLIDATION_MAX_CALLS_KEY, '5');
    eq(readMemoryConsolidationMaxCalls(db as never), 5, 'D-10 设置 5 ⇒ 5');
    db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(MEMORY_CONSOLIDATION_MAX_CALLS_KEY, '0');
    eq(readMemoryConsolidationMaxCalls(db as never), 0, 'D-11 设置 0 ⇒ 0（纯规则）');
    db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(MEMORY_CONSOLIDATION_MAX_CALLS_KEY, 'abc');
    eq(readMemoryConsolidationMaxCalls(db as never), 12, 'D-12 非法值 ⇒ 回落缺省 12');
    db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(MEMORY_CONSOLIDATION_MAX_CALLS_KEY, '-3');
    eq(readMemoryConsolidationMaxCalls(db as never), 12, 'D-13 负值 ⇒ 回落缺省 12');
    db.close();
    eq([MEMORY_VERDICT_MAX_TOKENS, MEMORY_SHORT_JSON_MAX_TOKENS, MEMORY_LONG_JSON_MAX_TOKENS, BACKGROUND_REVIEW_EXTRACT_MAX_TOKENS], [32, 512, 1024, 1024], 'D-14 紧输出预算常量');
    eq([DEFAULT_MEMORY_CONSOLIDATION_MAX_CALLS, DEFAULT_BACKGROUND_REVIEW_MAX_CALLS], [12, 8], 'D-15 缺省调用上限 12 / 8');
  }

  console.log('\n【E】spacedRepetition 预算 0：零模型调用（真实现 + 内存库）');
  {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE wa_memories (id TEXT PRIMARY KEY, project_id TEXT, content TEXT, memory_type TEXT, importance REAL, valence TEXT, created_at TEXT, last_reinforced_at TEXT, context_json TEXT)`);
    for (let i = 0; i < 3; i++) {
      db.prepare('INSERT INTO wa_memories (id, project_id, content, memory_type, importance, valence, created_at, last_reinforced_at, context_json) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(`m${i}`, 'p1', `经验 ${i}`, 'semantic', 0.9, 'positive', '2020-01-01 00:00:00', null, '{}');
    }
    let modelResolves = 0;
    const mgr = { db, ansClient: { getOptimalModel: async () => { modelResolves++; return null; } } } as never;
    const budget = createLlmCallBudget(0);
    const validated = await spacedRepetition(mgr, 'p1', budget);
    eq(validated, 0, 'E-1 预算 0 ⇒ 结果 0');
    eq(modelResolves, 0, 'E-2 预算 0 ⇒ 一次 getOptimalModel 都不发（零模型调用）');
    eq(budget.skipped, 1, 'E-3 记 skipped=1（如实记因）');

    // 预算 1 且端点取不到 URL ⇒ 只解析一次模型、不发起 chat、calls=1
    let resolves2 = 0;
    const mgr2 = { db, ansClient: { getOptimalModel: async () => { resolves2++; return { url: '', api_key: '', model_name: '' }; } } } as never;
    const budget2 = createLlmCallBudget(1);
    await spacedRepetition(mgr2, 'p1', budget2);
    eq([resolves2, budget2.calls], [1, 1], 'E-4 预算 1 + 无端点 ⇒ 模型只解析 1 次且 calls=1');
    db.close();
  }

  console.log('\n【F】巩固/复盘接线静态断言');
  {
    const cons = read('apps/worker-ant-desktop/src/main/core/memory-consolidation.ts');
    ok(cons.includes('MEMORY_VERDICT_MAX_TOKENS') && cons.includes('MEMORY_SHORT_JSON_MAX_TOKENS'), 'F-1 巩固显式紧 maxTokens 常量');
    ok(cons.includes('tryConsumeLlmCall(budget)') && cons.includes('recordLlmBudgetUsage(budget'), 'F-2 间隔重复/辩证扬弃接预算');
    ok(cons.includes('if (modelMeta === undefined) modelMeta = await mgr.ansClient.getOptimalModel') && !cons.includes('maxTokens: m.max_output_tokens || 4096'), 'F-3 模型解析复用一次且不再一律 4096');
    const mm = read('apps/worker-ant-desktop/src/main/core/memory-manager.ts');
    ok(mm.includes('tryConsumeLlmCall(budget)') && mm.includes('nextBudgetedModel(') && mm.includes('reportBudgetedAux(this.ansClient') && mm.includes('MEMORY_LONG_JSON_MAX_TOKENS'), 'F-4 memory-manager 各 Phase 接预算/紧预算/记账');
    ok(mm.includes('abstractSemanticKnowledge(projectId: string, budget?: LlmCallBudget)') && mm.includes('reconsolidateMemories(projectId: string, budget?: LlmCallBudget)') && mm.includes('generateTaskRetrospective(taskId: string, projectId: string, budget?: LlmCallBudget)'), 'F-5 巩固/复盘方法签名接 budget');
    const kg = read('apps/worker-ant-desktop/src/main/core/memory-kg.ts');
    ok(kg.includes('MEMORY_LONG_JSON_MAX_TOKENS') && kg.includes('tryConsumeLlmCall(budget)'), 'F-6 三元组提取接预算');
    const jobs = read('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
    ok(jobs.includes('readMemoryConsolidationMaxCalls(db)') && jobs.includes('createLlmCallBudget(DEFAULT_BACKGROUND_REVIEW_MAX_CALLS)'), 'F-7 两个作业建预算（设置键 + 复盘缺省）');
    ok(jobs.includes('BACKGROUND_REVIEW_EXTRACT_MAX_TOKENS') && !jobs.includes('maxTokens: 4000'), 'F-8 复盘主提取收紧到 1024（不再 4000）');
    ok(jobs.includes('budgetSummary(llmBudget)') && jobs.includes('budgetSummary(bgBudget)'), 'F-9 作业记录预算使用摘要');
    ok(jobs.includes('memory.dialecticalSublateMemories(project_id, llmBudget)') && jobs.includes('memory.spacedRepetition(project_id, llmBudget)')
      && jobs.includes('memory.abstractSemanticKnowledge(project_id, llmBudget)') && jobs.includes('memory.extractProceduralSkills(project_id, llmBudget)')
      && jobs.includes('memory.reconsolidateMemories(project_id, llmBudget)') && jobs.includes('memory.extractApplicabilityConditions(c.id, project_id, llmBudget)')
      && jobs.includes('memory.extractLimitingBeliefs(project_id, llmBudget)'), 'F-10 巩固全部 LLM Phase 传入同一预算');
  }

  console.log(`\n[rr_zx_20261220_3_s2] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
