/**
 * zx_20261220_3 S1 受控回归 —— 辅助 LLM 调用统一账（成本真折算 + 旁路同账 + 三处绕过补记）。
 *
 * 覆盖（真源直引、零网络）：
 *   A aux-llm-usage：usage 解析（AI SDK v4 / OpenAI 裸 JSON / cache 读数）、价格映射、成本计算（复用 stepCostWithCache）、
 *     带价/无价上报、裸回包上报；
 *   B buildAuxUsageRecord：真实 usage 记账 vs 缺 usage 回落估算标 estimated；
 *   C rollupAllInCost + persistMainUsage：真实分项相加（不等于主模型重算价）、旧数据回退等价旧公式、usage_breakdown 形状不变；
 *   D 三处绕过：task-decompose 的 makeAnsDecomposeDeps 行为 + 静态接线；audio-transcribe transcribeAudio 行为 + 静态接线；
 *     im-router classifyIntentWithLLM 静态接线（函数体内仍恰 1 处 fetch）；
 *   E addSideUsage 成本累加（不改变 sideUsage 形状）、压缩/预读/复盘接线静态断言。
 * 纪律：断言文案不含失败字形；零网络、不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  auxTokensFromUsage,
  auxUsageDetail,
  auxPricingFromOptimal,
  auxCostFromUsage,
  reportAuxLlmUsage,
  reportAuxChatCompletion,
  buildAuxUsageRecord,
  type BillingPostClient,
} from '../apps/worker-ant-desktop/src/main/core/aux-llm-usage.js';
import {
  addSideUsage,
  buildUsageBreakdown,
  rollupAllInCost,
  priceUsage,
} from '../apps/worker-ant-desktop/src/main/core/usage-accounting.js';
import { persistMainUsage } from '../apps/worker-ant-desktop/src/main/core/exec-usage-persist.js';
import { decomposeTask, makeAnsDecomposeDeps, postDecomposeChat } from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';
import { transcribeAudio } from '../apps/worker-ant-desktop/src/main/core/audio-transcribe.js';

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
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

async function main(): Promise<void> {
  console.log('\n【A】aux-llm-usage：解析、定价、上报');
  {
    eq(auxTokensFromUsage({ promptTokens: 10, completionTokens: 5 }), { tokensIn: 10, tokensOut: 5 }, 'A-1 AI SDK v4 形状保持');
    eq(auxTokensFromUsage({ inputTokens: 3, outputTokens: 4 }), { tokensIn: 3, tokensOut: 4 }, 'A-2 input/output 形状保持');
    eq(auxTokensFromUsage({ totalTokens: 8 }), { tokensIn: 8, tokensOut: 0 }, 'A-3 只有 total 记入 in');
    eq(auxTokensFromUsage(undefined), { tokensIn: 0, tokensOut: 0 }, 'A-4 无 usage 为 0');

    const openai = { choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } } };
    eq(auxUsageDetail(openai), { tokensIn: 100, tokensOut: 20, cacheReadTokens: 40 }, 'A-5 OpenAI 裸回包 unwrap + cache 读数');
    eq(auxUsageDetail({ promptTokens: 5, completionTokens: 2 }), { tokensIn: 5, tokensOut: 2, cacheReadTokens: null }, 'A-6 无 cache 读数 ⇒ null（不补 0）');

    const p = auxPricingFromOptimal({ model_name: 'deepseek-v4-flash', input_price_per_1k: 1, output_price_per_1k: 2, cache_read_price_per_1k: 0.25 });
    eq(p, { inputPricePer1k: 1, outputPricePer1k: 2, cacheReadPricePer1k: 0.25, modelName: 'deepseek-v4-flash' }, 'A-7 optimal 回包价格映射');
    eq(auxPricingFromOptimal({ model_name: 'x' }), undefined, 'A-8 缺价格 ⇒ undefined（不编 0 价）');

    // 100 in (40 cached) + 10 out @ in=1/out=2/cache=0.25 per 1k = 60/1000*1 + 40/1000*0.25 + 10/1000*2 = 0.09
    const cachedCost = auxCostFromUsage({ promptTokens: 100, completionTokens: 10, promptTokensDetails: { cachedTokens: 40 } }, p, 'deepseek-v4-flash');
    ok(cachedCost !== null && Math.abs(cachedCost - 0.09) < 1e-9, 'A-9 缓存命中价折算 = 0.09', String(cachedCost));
    const noCacheCost = auxCostFromUsage({ promptTokens: 100, completionTokens: 10 }, p, 'deepseek-v4-flash');
    ok(noCacheCost !== null && Math.abs(noCacheCost - 0.12) < 1e-9, 'A-10 无缓存读数 ⇒ 全价 0.12', String(noCacheCost));
    eq(auxCostFromUsage({ promptTokens: 100, completionTokens: 10 }, undefined, 'x'), null, 'A-11 无价 ⇒ null');

    const posts: Array<{ p: string; b: Record<string, unknown> }> = [];
    const client: BillingPostClient = { post: async (p, b) => { posts.push({ p, b: b as Record<string, unknown> }); return {}; } };
    reportAuxLlmUsage(client, 'deepseek-v4-flash', { promptTokens: 100, completionTokens: 10, promptTokensDetails: { cachedTokens: 40 } }, 'p1', p);
    await tick();
    eq(posts.length, 1, 'A-12 带价上报一条账（0 到 1）');
    eq(posts[0]?.b.endpoint_id, 'aux-llm', 'A-13 endpoint_id=aux-llm');
    eq(posts[0]?.b.tokens_in, 100, 'A-14 tokens_in 真值');
    eq(posts[0]?.b.tokens_out, 10, 'A-15 tokens_out 真值');
    ok(Math.abs(Number(posts[0]?.b.cost) - 0.09) < 1e-9, 'A-16 上报 cost = 折算值 0.09', String(posts[0]?.b.cost));
    eq(posts[0]?.b.currency, 'CNY', 'A-17 币种 CNY');

    reportAuxLlmUsage(client, 'deepseek-v4-flash', { promptTokens: 10, completionTokens: 5 }, undefined);
    await tick();
    eq(posts[1]?.b.cost, 0, 'A-18 无价 ⇒ cost=0（不编价）');
    reportAuxLlmUsage(client, 'deepseek-v4-flash', { promptTokens: 0, completionTokens: 0 }, undefined, p);
    await tick();
    eq(posts.length, 2, 'A-19 token 全 0 ⇒ 不写空账');

    reportAuxChatCompletion(client, 'deepseek-v4-flash', openai, 'p2', p);
    await tick();
    eq([posts[2]?.b.tokens_in, posts[2]?.b.tokens_out, posts[2]?.b.project_id], [100, 20, 'p2'], 'A-20 裸回包 usage 补记（tokens + project）');
    ok(Math.abs(Number(posts[2]?.b.cost) - 0.11) < 1e-9, 'A-21 裸回包带缓存价 0.11（60*1 + 40*0.25 + 20*2 每千）', String(posts[2]?.b.cost));
  }

  console.log('\n【B】buildAuxUsageRecord：真实 usage 与估算回落');
  {
    const p = { inputPricePer1k: 1, outputPricePer1k: 2, cacheReadPricePer1k: null, modelName: 'deepseek-v4-flash' };
    const real = buildAuxUsageRecord({ promptTokens: 200, completionTokens: 100 }, { fallbackIn: 999, fallbackOut: 999, model: 'deepseek-v4-flash', pricing: p });
    eq([real.tokens_in, real.tokens_out, real.tokens, real.model], [200, 100, 300, 'deepseek-v4-flash'], 'B-1 真实 usage 取值且不被估算覆盖');
    ok(Math.abs(Number(real.cost_cny) - 0.4) < 1e-9, 'B-2 成本 = 200/1000*1 + 100/1000*2 = 0.4', String(real.cost_cny));
    ok(!('estimated' in real), 'B-3 真实 usage 不标 estimated');

    const est = buildAuxUsageRecord(undefined, { fallbackIn: 10, fallbackOut: 20, model: 'x', pricing: p });
    eq([est.tokens_in, est.tokens_out, est.tokens, est.estimated], [10, 20, 30, true], 'B-4 无 usage 回落估算并标 estimated');
    ok(!('cost_cny' in est), 'B-5 估算不写 cost_cny（不把估当真实价）');
  }

  console.log('\n【C】rollupAllInCost 与 persistMainUsage 合成');
  {
    const pricing = { inputPricePer1k: 0.001, outputPricePer1k: 0.002, cnyRate: 1 };
    const breakdown = buildUsageBreakdown({
      main: { input: 1000, output: 100 },
      side: { input: 100, output: 50 },
      prelude: { input: 200, output: 100 },
      bg_review: { input: 50, output: 20 },
    });
    const r = rollupAllInCost({
      mainCostCny: 0.1,
      mainPricing: pricing,
      breakdown,
      sideCostCny: 0.02,
      preludeRaw: { tokens_in: 200, tokens_out: 100, cost_cny: 0.03 },
      bgReviewRaw: { tokens_in: 50, tokens_out: 20, cost_cny: 0.01 },
    });
    ok(Math.abs(r.allInCostCny - 0.16) < 1e-9, 'C-1 真实分项相加 = 0.1+0.02+0.03+0.01 = 0.16', String(r.allInCostCny));
    eq([r.main.priced, r.side.priced, r.prelude.priced, r.bg_review.priced], [true, true, true, true], 'C-2 四项均为真实记录价');
    eq(r.anyEstimated, false, 'C-3 全真实价 ⇒ 不标 estimated');
    eq(r.allInTokens, breakdown.total.input + breakdown.total.output, 'C-4 allInTokens 与 total 同源');

    // 旧数据（无成本字段）回退主模型价：等于 主真实成本 + 各项按主模型价估算
    const legacyBd = buildUsageBreakdown({
      main: { input: 1000, output: 100 },
      side: { input: 100, output: 50 },
      prelude: { input: 200, output: 100 },
      bg_review: { input: 0, output: 70, estimated: true },
    });
    const legacy = rollupAllInCost({
      mainCostCny: 0.1,
      mainPricing: pricing,
      breakdown: legacyBd,
      sideCostCny: undefined,
      preludeRaw: { tokens_in: 200, tokens_out: 100 },
      bgReviewRaw: { estTokens: 70 },
    });
    const expectedLegacy = Math.round((0.1
      + priceUsage({ input: 100, output: 50 }, 0.001, 0.002, 1)
      + priceUsage({ input: 200, output: 100 }, 0.001, 0.002, 1)
      + priceUsage({ input: 0, output: 70 }, 0.001, 0.002, 1)) * 1_000_000) / 1_000_000;
    ok(Math.abs(legacy.allInCostCny - expectedLegacy) < 1e-9, 'C-5 旧数据回退 = 主真实成本 + 各项主模型价估算', `${legacy.allInCostCny} vs ${expectedLegacy}`);
    const oldFormula = Math.round((0.1 + Math.max(0, priceUsage({ input: 1300, output: 320 }, 0.001, 0.002, 1) - priceUsage({ input: 1000, output: 100 }, 0.001, 0.002, 1))) * 1_000_000) / 1_000_000;
    ok(Math.abs(legacy.allInCostCny - oldFormula) <= 2e-6, 'C-5b 与旧公式差异在分项舍入误差内', `${legacy.allInCostCny} vs ${oldFormula}`);
    eq(legacy.anyEstimated, true, 'C-6 旧数据标 estimated');
    eq([legacy.side.priced, legacy.prelude.priced, legacy.bg_review.priced], [false, false, false], 'C-7 回退项 priced=false');

    // persistMainUsage 集成：真实成本进 cost_estimate，usage_breakdown 形状不变
    const ctx: Record<string, unknown> = {
      prelude_usage: { tokens_in: 200, tokens_out: 100, cost_cny: 0.03 },
      bg_review_usage: { tokens_in: 50, tokens_out: 20, cost_cny: 0.01 },
    };
    persistMainUsage({
      ctxJson: ctx,
      main: { prompt: 1000, completion: 100, tokens: 1100, cost: 0.1 },
      side: { input: 100, output: 50 },
      sideTokens: 150,
      sideCostCny: 0.02,
      legacy: { prompt: 1000, completion: 100, tokens: 1100, cost: 0.1 },
      accountingV2: true,
      tokenGateOnReal: true,
      usageReconciled: 'ok',
      pricing: { inputPricePer1k: 0.001, outputPricePer1k: 0.002, cnyRate: 1, inUsd: false },
      modelName: 'deepseek-v4-flash',
      maxTokens: 100000,
      maxCost: 0,
      costGateActive: false,
      mergeChecks: () => [],
    });
    const ce = ctx.cost_estimate as Record<string, unknown>;
    ok(Math.abs(Number(ce.all_in_cost) - 0.16) < 1e-9, 'C-8 all_in_cost = 四项真实成本之和 0.16', String(ce.all_in_cost));
    const mainPriceRecompute = priceUsage({ input: 1000 + 100 + 200 + 50, output: 100 + 50 + 100 + 20 }, 0.001, 0.002, 1);
    ok(Math.abs(Number(ce.all_in_cost) - mainPriceRecompute) > 1e-6, 'C-9 all_in_cost 不等于主模型单价重算值', `${ce.all_in_cost} vs ${mainPriceRecompute}`);
    eq(Object.keys(ctx.usage_breakdown as Record<string, unknown>).sort(), ['bg_review', 'main', 'prelude', 'side', 'total'], 'C-10 usage_breakdown 形状不变（保住旧读方）');
    eq((ce.cost_breakdown as { allInCostCny: number }).allInCostCny, 0.16, 'C-11 cost_breakdown 纯追加分项');
    eq(ce.cost_breakdown_estimated, false, 'C-12 cost_breakdown_estimated=false');
  }

  console.log('\n【D】三处绕过补记');
  {
    // task-decompose：makeAnsDecomposeDeps 行为
    const posts: Array<Record<string, unknown>> = [];
    const deps = makeAnsDecomposeDeps({
      getOptimalModel: async () => ({
        url: 'http://127.0.0.1:1/v1', api_key: 'k', model_name: 'deepseek-v4-flash',
        input_price_per_1k: 0.002, output_price_per_1k: 0.004, cache_read_price_per_1k: null,
      }),
      post: async (_p, b) => { posts.push(b as Record<string, unknown>); return {}; },
    });
    const ep = await deps.resolveModel();
    ok(!!ep && ep.input_price_per_1k === 0.002, 'D-1 makeAnsDecomposeDeps 端点带价');
    deps.reportUsage?.(ep!, { promptTokens: 1000, completionTokens: 500 });
    await tick();
    eq(posts.length, 1, 'D-2 拆解 reportUsage 产生一条 billing 记录（0 到 1）');
    eq([posts[0]?.endpoint_id, posts[0]?.tokens_in, posts[0]?.tokens_out], ['aux-llm', 1000, 500], 'D-3 拆解账字段正确');
    ok(Math.abs(Number(posts[0]?.cost) - 0.004) < 1e-9, 'D-4 拆解账成本 = 1000/1000*0.002 + 500/1000*0.004 = 0.004', String(posts[0]?.cost));

    // decomposeTask：chat 成功（含补写）都触发 reportUsage
    const seen: Array<Record<string, unknown>> = [];
    const tmpl = JSON.stringify([
      { title: '子任务一', description: '做一', acceptance_criteria: '判据一', purpose: '目的', dependsOn: [] },
    ]);
    const r = await decomposeTask('一个需要拆的大任务', {
      deps: {
        resolveModel: async () => ({ url: 'u', api_key: 'k', model_name: 'm', input_price_per_1k: 1, output_price_per_1k: 2 }),
        chat: async () => ({ ok: true as const, text: tmpl, usage: { promptTokens: 11, completionTokens: 7 } }),
        reportUsage: (endpoint, usage) => { seen.push({ m: endpoint.model_name, usage }); },
      },
    });
    ok(seen.length >= 1, 'D-5 decomposeTask chat 成功回调 reportUsage', `seen=${seen.length} r=${r.length}`);
    eq(seen[0]?.m, 'm', 'D-6 reportUsage 收到端点');

    // audio-transcribe：transcribeAudio 成功回调 reportUsage
    const auSeen: Array<{ model: string; usage: unknown }> = [];
    const tr = await transcribeAudio('/tmp/nonexistent.wav', {
      selectModel: async () => ({ url: 'u', api_key: 'k', model_name: 'audio-m', input_price_per_1k: 1, output_price_per_1k: 2 }),
      readFile: async () => Buffer.from('fake'),
      chat: async () => ({ ok: true as const, text: '转写文本', usage: { prompt_tokens: 30, completion_tokens: 9 } }),
      reportUsage: (endpoint, usage) => { auSeen.push({ model: endpoint.model_name, usage }); },
    });
    ok(tr.ok && tr.text === '转写文本', 'D-7 transcribeAudio 成功返回');
    eq(auSeen.length, 1, 'D-8 transcribeAudio 成功回调 reportUsage 一次');
    eq([auSeen[0]?.model, (auSeen[0]?.usage as { prompt_tokens?: number }).prompt_tokens], ['audio-m', 30], 'D-9 reportUsage 收到端点与 usage');

    // 静态接线：task-decompose / im-router / audio-transcribe / 压缩 / 预读 / 复盘
    const td = read('apps/worker-ant-desktop/src/main/core/task-decompose.ts');
    ok(td.includes('reportAuxLlmUsage(client, endpoint.model_name') && td.includes('auxPricingOfDecomposeEndpoint(endpoint)'), 'D-10 拆解两路都接统一出口与价格');
    const envFn = td.slice(td.indexOf('export function makeEnvDecomposeDeps'), td.indexOf('export interface OptimalModelClient'));
    ok(envFn.includes('auxModelRequest()') && envFn.includes('reportUsage(endpoint, usage)'), 'D-11 makeEnvDecomposeDeps 改用 auxModelRequest 且接 reportUsage');
    ok(!/\bfetch\s*\(/.test(envFn) && envFn.includes('ansSignedRequest('), 'D-12 makeEnvDecomposeDeps 零裸 fetch（走签名出路）');

    const ir = read('apps/worker-ant-desktop/src/main/services/im-router.ts');
    const clsStart = ir.indexOf('async function classifyIntentWithLLM(');
    const clsEnd = ir.indexOf('// ====== 创建任务 ======', clsStart);
    const clsBody = ir.slice(clsStart, clsEnd);
    ok(clsBody.includes('reportAuxChatCompletion(billingClient') && clsBody.includes('auxPricingFromOptimal(modelData)'), 'D-13 IM 意图分类接统一出口与价格');
    eq((clsBody.match(/\bfetch\s*\(/g) ?? []).length, 1, 'D-14 classifyIntentWithLLM 内仍恰 1 处 fetch（仅模型 chat）');

    const at = read('apps/worker-ant-desktop/src/main/core/audio-transcribe.ts');
    ok(at.includes('reportUsage: (endpoint, usage)') && at.includes('auxPricingOfAudioEndpoint(endpoint)'), 'D-15 audio-transcribe 接统一出口与价格');
    ok(at.includes('usage?: unknown') && at.includes('(data as { usage?: unknown }).usage'), 'D-16 postChatCompletion 解析并返回 usage');

    const comp = read('apps/worker-ant-desktop/src/main/core/context-compaction-run.ts');
    ok(comp.includes('pricing?: AuxPricing | null') && comp.includes('reportAuxLlmResult(opts?.client, modelName, result, undefined, opts?.pricing)'), 'D-17 压缩带价上报');
    ok(comp.includes('usageOf()') && comp.includes('costCny: comp.costCny ?? null'), 'D-18 压缩返回累计 usage 与成本');
    const ae = read('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
    ok(ae.includes('compactionUsage') && ae.includes('addSideUsage(ctx, { input: compactionUsage.input') && ae.includes('sideCostCny: ctx.sideCostCny'), 'D-19 压缩 usage 并入任务 side 且带成本');
    const mm = read('apps/worker-ant-desktop/src/main/core/memory-manager.ts');
    ok(mm.includes('buildAuxUsageRecord(result.usage') && mm.includes('prelude_usage = buildAuxUsageRecord'), 'D-20 prelude_usage 改真实 usage 记录');
    const jobs = read('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
    ok(jobs.includes('buildAuxUsageRecord(result.usage') && jobs.includes('rollupAllInCost({') && !jobs.includes('priceUsage(bd.total'), 'D-21 bg-review 真实 usage + 统一 rollup（不再按主模型价重算）');
  }

  console.log('\n【E】addSideUsage 成本累加');
  {
    const acc: { sideTokens?: number; sideUsage?: { input: number; output: number; estimated?: boolean }; sideCostCny?: number } = { sideTokens: 0 };
    addSideUsage(acc, { input: 100, output: 20 }, 0.03);
    eq(acc.sideUsage, { input: 100, output: 20 }, 'E-1 sideUsage 形状未变（可深比对）');
    eq(acc.sideTokens, 120, 'E-2 sideTokens 累加');
    eq(acc.sideCostCny, 0.03, 'E-3 sideCostCny 累加');
    addSideUsage(acc, { input: 10, output: 5 }, 0.005);
    ok(Math.abs(Number(acc.sideCostCny) - 0.035) < 1e-9, 'E-4 多次成本累加 = 0.035', String(acc.sideCostCny));
    const acc2: { sideTokens?: number; sideUsage?: { input: number; output: number; estimated?: boolean }; sideCostCny?: number } = {};
    addSideUsage(acc2, { input: 0, output: 0 }, 0.1);
    ok(acc2.sideCostCny === undefined && acc2.sideTokens === undefined, 'E-5 全 0 不写成本/账');
  }

  console.log(`\n[rr_zx_20261220_3_s1] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
