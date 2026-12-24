/**
 * zx_20261219_3 S3 受控复跑 —— 缓存折扣计价与成本账对齐。
 *
 * 判据（忠实于方案 zx_20261219_3 §S3）：
 *   A stepCostWithCache（唯一计价函数）：
 *      - 有缓存读数 + 缓存价 ⇒ uncached×input + cached×cacheRead + comp×output（cnyFactor 同旧）；
 *      - 缓存价 null / 缓存读数 null ⇒ 与旧公式逐字相等（保守全价）；
 *      - cached > prompt 夹紧（不产生负成本）；用量/单价缺失 ⇒ null（不编 0）。
 *   B stepCostCny 委托同一函数（step-model-router 与 exec-step 共用）。
 *   C step-model-router 真实 finish(providerMetadata cached=128, prompt=278, comp=4) + price.cacheRead
 *      ⇒ rec.cost 为缓存折扣后值（与 stepCostWithCache 同值）。
 *   D ANS 目录：deepseek-v4-flash / glm-5.4 / kimi-k3.1-pro 等缓存单价在册且合法（0<价≤输入价）；
 *      `cacheReadPriceOf` 命中/未知/空名；optimal-model 回包主跳与降级跳接线（静态）。
 *   E 桌面接线：exec-model-select applySwap/pinned 搬 cache_read_price_per_1k；
 *      agent-executor 传 cacheReadPricePer1k/定价与 stepScope；exec-step 用 stepCostWithCache + readingsFromProviderMetadata；
 *      exec-usage-persist 写 cache_read_price_per_1k/cache_pricing_source；shared-types ModelEndpoint 字段。
 * 纪律：断言文案不含失败字形；不写网；不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LanguageModel } from 'ai';
import { stepCostWithCache } from '../apps/worker-ant-desktop/src/main/core/model-cost.js';
import { stepCostCny, createStepRoutedModel } from '../apps/worker-ant-desktop/src/main/core/step-model-router.js';
import { cacheReadPriceOf, getRecommendedConfig } from '../apps/ans-server/src/services/recommended-config.js';

let pass = 0; let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

function fakeModel(meta: unknown, promptTokens = 278, completionTokens = 4): LanguageModel {
  return {
    specificationVersion: 'v1', provider: 'mock', modelId: 'mock',
    doStream: async () => ({
      stream: new ReadableStream({
        start(c) {
          c.enqueue({ type: 'text-delta', textDelta: 'ok' });
          c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens, completionTokens }, providerMetadata: meta } as never);
          c.close();
        },
      }),
      rawCall: { rawPrompt: null, rawSettings: {} }, warnings: [],
    }),
    doGenerate: async () => ({ text: 'ok', usage: { promptTokens, completionTokens }, finishReason: 'stop', providerMetadata: meta, rawCall: { rawPrompt: null, rawSettings: {} }, warnings: [] }),
  } as unknown as LanguageModel;
}

async function main(): Promise<void> {
  console.log('\n【A】stepCostWithCache');
  const priceNoCache = { input: 0.002, output: 0.008 };
  const priceCache = { input: 0.002, output: 0.008, cacheRead: 0.00004 };
  {
    const got = stepCostWithCache({ promptTokens: 1000, completionTokens: 100, cacheReadTokens: 800 }, priceCache, () => 1, 'm');
    eq(got, 0.001232, 'A-1 1000 prompt(800 cached)+100 comp ⇒ 0.001232（200×0.002+800×0.00004+100×0.008 每千）');
    const full = stepCostWithCache({ promptTokens: 1000, completionTokens: 100, cacheReadTokens: 800 }, priceNoCache, () => 1, 'm');
    eq(full, 0.0028, 'A-2 无缓存价 ⇒ 逐字旧公式 0.0028');
    const noReading = stepCostWithCache({ promptTokens: 1000, completionTokens: 100, cacheReadTokens: null }, priceCache, () => 1, 'm');
    eq(noReading, 0.0028, 'A-3 无缓存读数（null）⇒ 旧公式 0.0028');
    const zeroCache = stepCostWithCache({ promptTokens: 1000, completionTokens: 100, cacheReadTokens: 0 }, priceCache, () => 1, 'm');
    eq(zeroCache, 0.0028, 'A-4 cached=0 ⇒ 全价旧公式');
    const fx = stepCostWithCache({ promptTokens: 1000, completionTokens: 100, cacheReadTokens: 800 }, priceCache, () => 7.2, 'gpt');
    eq(fx, Math.round(0.001232 * 7.2 * 1_000_000) / 1_000_000, 'A-5 cnyFactor 同旧乘数');
    const over = stepCostWithCache({ promptTokens: 100, completionTokens: 10, cacheReadTokens: 200 }, priceCache, () => 1, 'm');
    eq(over, Math.round((100 / 1000 * 0.00004 + 10 / 1000 * 0.008) * 1_000_000) / 1_000_000, 'A-6 cached>prompt 夹紧（不产生负成本）');
    eq(stepCostWithCache({ promptTokens: null, completionTokens: 1 }, priceCache, () => 1, 'm'), null, 'A-7 prompt 缺失 ⇒ null');
    eq(stepCostWithCache({ promptTokens: 10, completionTokens: 1 }, { input: null, output: 0.008 }, () => 1, 'm'), null, 'A-8 input 价缺失 ⇒ null（不编 0）');
    eq(stepCostWithCache({ promptTokens: 10, completionTokens: 1 }, { input: 0.002, output: null }, () => 1, 'm'), null, 'A-9 output 价缺失 ⇒ null');
    eq(stepCostWithCache({ promptTokens: 10, completionTokens: 1, cacheReadTokens: 100 }, { input: 0.002, output: 0.008, cacheRead: -1 }, () => 1, 'm'), 0.000028, 'A-10 非法缓存价（负）⇒ 回全价 10×0.002+1×0.008 每千');
  }

  console.log('\n【B】stepCostCny 委托同一函数');
  {
    const u = { promptTokens: 1000, completionTokens: 100, cacheReadTokens: 800 };
    const p = { input: 0.002, output: 0.008, cacheRead: 0.00004 };
    eq(stepCostCny(u, p, () => 1, 'm'), stepCostWithCache(u, p, () => 1, 'm'), 'B-1 stepCostCny ≡ stepCostWithCache');
    eq(stepCostCny({ promptTokens: 10, completionTokens: 10 }, { input: null, output: null }, () => 1, 'm'), null, 'B-2 未知价仍 null（旧行为）');
  }

  console.log('\n[C] step-model-router 真实 finish + 缓存价');
  {
    const decided: Array<{ cost: number | null; cacheReadTokens?: number | null }> = [];
    const h = createStepRoutedModel({
      pro: { model: fakeModel({ openai: { cachedPromptTokens: 128 } }), name: 'flash-model', price: { input: 0.002, output: 0.008, cacheRead: 0.00004 } },
      flash: { model: null, name: null, price: null },
      cnyFactorOf: () => 1, onDecision: (r) => { decided.push(r); },
    });
    const res = await h.model.doStream({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], inputFormat: 'messages' } as never);
    for await (const _ of res.stream as never) { /* drain */ }
    const expect = stepCostWithCache({ promptTokens: 278, completionTokens: 4, cacheReadTokens: 128 }, { input: 0.002, output: 0.008, cacheRead: 0.00004 }, () => 1, 'flash-model');
    eq(decided[0]?.cacheReadTokens, 128, 'C-1 记录 cacheReadTokens=128');
    eq(decided[0]?.cost, expect, 'C-2 rec.cost 采用缓存折扣价（与 stepCostWithCache 同值）');
    ok((decided[0]?.cost ?? 1) < stepCostWithCache({ promptTokens: 278, completionTokens: 4 }, { input: 0.002, output: 0.008 }, () => 1, 'flash-model')!, 'C-3 折后成本低于全价');
  }

  console.log('\n【D】ANS 目录缓存单价与回包接线');
  {
    const cfg = getRecommendedConfig();
    eq(cacheReadPriceOf(cfg, 'deepseek-v4-flash'), 0.00004, 'D-1 deepseek-v4-flash 缓存价 0.00004/1k');
    eq(cacheReadPriceOf(cfg, 'glm-5.4'), 0.002, 'D-2 glm-5.4 缓存价 0.002/1k');
    eq(cacheReadPriceOf(cfg, 'kimi-k3.1-pro'), 0.0013, 'D-3 kimi-k3.1-pro 缓存价 0.0013/1k');
    eq(cacheReadPriceOf(cfg, 'no-such-model-xyz'), null, 'D-4 未知模型 ⇒ null');
    eq(cacheReadPriceOf(cfg, ''), null, 'D-5 空名 ⇒ null');
    eq(cacheReadPriceOf(cfg, null), null, 'D-6 null 名 ⇒ null');
    const j = JSON.parse(read('apps/ans-server/src/data/recommended-models.json')) as { models: Array<{ name: string; input_price_per_1k?: number; cache_read_price_per_1k?: number }> };
    const annotated = j.models.filter((m) => m.cache_read_price_per_1k !== undefined);
    ok(annotated.length >= 20, 'D-7 目录缓存单价标注 >=20', String(annotated.length));
    let bad = 0;
    for (const m of annotated) {
      if (!(typeof m.cache_read_price_per_1k === 'number' && m.cache_read_price_per_1k > 0 && m.cache_read_price_per_1k <= Number(m.input_price_per_1k))) bad++;
    }
    eq(bad, 0, 'D-8 所有缓存价合法（0 < 缓存价 ≤ 输入价）');
    for (const name of ['deepseek-v4-flash', 'glm-5.4', 'kimi-k3.1-pro', 'deepseek-v4-pro']) {
      ok(annotated.some((m) => m.name === name), `D-9 活跃池模型 ${name} 有缓存价`);
    }
    const opt = strip(read('apps/ans-server/src/routes/optimal-model.ts'));
    ok(opt.includes('cacheReadPriceOf(getRecommendedConfig(), result.primary.model_name)') && opt.includes('cacheReadPriceOf(getRecommendedConfig(), e.model_name)'), 'D-10 optimal-model 主跳与降级跳都附缓存价');
    ok(opt.includes('cache_read_price_per_1k?: number | null'), 'D-11 回包类型含可选缓存价字段');
    const st = strip(read('packages/shared-types/src/models.ts'));
    ok(st.includes('cache_read_price_per_1k?: number | null'), 'D-12 shared-types ModelEndpoint 带缓存价字段');
  }

  console.log('\n【E】桌面接线');
  {
    const sel = strip(read('apps/worker-ant-desktop/src/main/core/exec-model-select.ts'));
    // zx_20261222_1 W1：applySwap 的键表已迁进 model-hop.ts（META_KEYS），与 pinned 池提升两处合计 ≥2。
    const hop = strip(read('apps/worker-ant-desktop/src/main/core/model-hop.ts'));
    const cacheKeyHits = ((sel.match(/'cache_read_price_per_1k'/g) || []).length) + ((hop.match(/'cache_read_price_per_1k'/g) || []).length);
    ok(sel.includes("'cache_read_price_per_1k'") && hop.includes("'cache_read_price_per_1k'") && cacheKeyHits >= 2, 'E-1 applySwap(新真源 model-hop) 与 pinned 池提升都搬 cache_read_price_per_1k');
    const ae = strip(read('apps/worker-ant-desktop/src/main/core/agent-executor.ts'));
    ok(ae.includes('cacheReadPricePer1k: (modelResult.cache_read_price_per_1k as number | undefined) ?? null'), 'E-2 agent-executor 传缓存价（路由/定价/persist）');
    ok(ae.includes('get cacheReadPricePer1k()'), 'E-3 stepScope 暴露 cacheReadPricePer1k');
    const step = strip(read('apps/worker-ant-desktop/src/main/core/exec-step.ts'));
    ok(step.includes('stepCostWithCache(') && step.includes('readingsFromProviderMetadata(event.providerMetadata)'), 'E-4 exec-step 缓存折扣计价同源');
    ok(step.includes('cacheReadPricePer1k?: number | null'), 'E-5 StepScope 字段在册');
    const persist = strip(read('apps/worker-ant-desktop/src/main/core/exec-usage-persist.ts'));
    ok(persist.includes('ce.cache_read_price_per_1k = pricing.cacheReadPricePer1k') && persist.includes("'catalog:cache_read_price_per_1k'"), 'E-6 cost_estimate 记录所用缓存价与来源');
    const routing = strip(read('apps/worker-ant-desktop/src/main/core/exec-step-routing.ts'));
    ok(routing.includes('cacheReadPricePer1k?: number | null') && routing.includes('cacheRead: opts.cacheReadPricePer1k ?? null'), 'E-7 路由档位价格带 cacheRead');
  }

  console.log(`\n[rr_zx_20261219_3_s3] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
