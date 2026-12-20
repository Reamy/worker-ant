/**
 * zx_20261219_3 S1 受控复跑 —— 输入缓存与推理读数采集入账。
 *
 * 判据（忠实于方案 zx_20261219_3 §S1）：
 *   A 纯函数 provider-usage：
 *      - providerMetadata `{openai:{cachedPromptTokens:128, reasoningTokens:4}}` ⇒ 128/4；
 *      - 缺失/负数/NaN ⇒ null；cached=0 保留真实 0；非缓存 providerMetadata ⇒ 全 null；
 *      - mergeUsagePart 多步累加（含 0 命中步计入 cacheSteps）；无读数步不置 0；
 *      - toProviderUsageRaw 有读数才加键（cacheReadTokens + 派生 prompt_cache_miss_tokens + reasoningTokens）；
 *        无读数仅两键（旧形状零回归）。
 *   B 与既有 readCacheReadings 对接：toProviderUsageRaw → cache_read_tokens=128 / cache_write_tokens=150 /
 *      hit_rate=0.4604 / source 可读；旧两键输入仍 provider-usage-unavailable。
 *   C 行为：
 *      - run-stepped-stream（假模型 finish 带 providerMetadata）⇒ usage 带 cacheReadTokens/reasoningTokens；
 *      - run-stepped-branch 写 provider_usage_raw 含缓存键（内存库）；
 *      - step-model-router finish 带 providerMetadata ⇒ StepRouteRecord 落 cacheReadTokens/cacheMissTokens/reasoningTokens；
 *      - 无 providerMetadata ⇒ 记录无这些键（旧形状）。
 *   D 静态接线与边界：step-model-router 读 providerMetadata；run-stream-sdk 消费 step-finish/finish；
 *      无读数不补 0（toProviderUsageRaw 两键）。
 * 纪律：断言文案不含失败字形；不写网；不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { LanguageModel } from 'ai';
import {
  readingsFromProviderMetadata, emptyAccumulatedUsage, mergeUsagePart, toProviderUsageRaw, usagePartOf,
} from '../apps/worker-ant-desktop/src/main/core/provider-usage.js';
import { readCacheReadings } from '../apps/worker-ant-desktop/src/main/core/fold-cache-math.js';
import { runSteppedLoop } from '../apps/worker-ant-desktop/src/main/core/run-step-loop.js';
import { runSteppedStream, runSteppedBranch } from '../apps/worker-ant-desktop/src/main/core/run-stream-sdk.js';
import { createStepRoutedModel } from '../apps/worker-ant-desktop/src/main/core/step-model-router.js';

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

function fakeModel(opts: { meta?: unknown; promptTokens?: number; completionTokens?: number; text?: string }): LanguageModel {
  const pm = opts.meta;
  const pt = opts.promptTokens ?? 278;
  const ct = opts.completionTokens ?? 4;
  const finish = {
    type: 'finish', finishReason: 'stop',
    usage: { promptTokens: pt, completionTokens: ct },
    ...(pm !== undefined ? { providerMetadata: pm } : {}),
  };
  return {
    specificationVersion: 'v1', provider: 'mock', modelId: 'mock-model',
    defaultObjectGenerationMode: undefined,
    doStream: async () => ({
      stream: new ReadableStream({
        start(c) {
          c.enqueue({ type: 'text-delta', textDelta: opts.text ?? 'ok' });
          c.enqueue(finish);
          c.close();
        },
      }),
      rawCall: { rawPrompt: null, rawSettings: {} },
      warnings: [],
    }),
    doGenerate: async () => ({
      text: opts.text ?? 'ok',
      usage: { promptTokens: pt, completionTokens: ct },
      finishReason: 'stop',
      ...(pm !== undefined ? { providerMetadata: pm } : {}),
      rawCall: { rawPrompt: null, rawSettings: {} },
      warnings: [],
    }),
  } as unknown as LanguageModel;
}

async function main(): Promise<void> {
  console.log('\n【A】provider-usage 纯函数');
  {
    const r = readingsFromProviderMetadata({ openai: { cachedPromptTokens: 128, reasoningTokens: 4 } });
    eq(r.cacheReadTokens, 128, 'A-1 providerMetadata openai.cachedPromptTokens=128');
    eq(r.reasoningTokens, 4, 'A-2 reasoningTokens=4');
    eq(r.cacheWriteTokens, null, 'A-3 无 cacheWrite 字段 ⇒ null（不编）');
    ok(typeof r.source === 'string' && r.source.includes('openai.cachedPromptTokens'), 'A-4 source 带路径', String(r.source));
    const zero = readingsFromProviderMetadata({ openai: { cachedPromptTokens: 0 } });
    eq(zero.cacheReadTokens, 0, 'A-5 cached=0 是真实零命中（保留 0）');
    const none = readingsFromProviderMetadata(undefined);
    ok(JSON.stringify([none.cacheReadTokens, none.cacheWriteTokens, none.reasoningTokens, none.source]) === JSON.stringify([null, null, null, null]), 'A-6 缺失 ⇒ 全 null');
    const bad = readingsFromProviderMetadata({ openai: { cachedPromptTokens: -3, reasoningTokens: 'abc' } });
    ok(JSON.stringify([bad.cacheReadTokens, bad.reasoningTokens]) === JSON.stringify([null, null]), 'A-7 负数/脏值 ⇒ null');
    const other = readingsFromProviderMetadata({ someProvider: { foo: 1 } });
    ok(JSON.stringify([other.cacheReadTokens, other.reasoningTokens]) === JSON.stringify([null, null]), 'A-8 不认识的 providerMetadata ⇒ null');
  }
  {
    let acc = emptyAccumulatedUsage();
    acc = mergeUsagePart(acc, { promptTokens: 278, completionTokens: 4, cacheReadTokens: 0, reasoningTokens: 4 });
    acc = mergeUsagePart(acc, { promptTokens: 300, completionTokens: 5, cacheReadTokens: 128, reasoningTokens: 0 });
    acc = mergeUsagePart(acc, { promptTokens: 200, completionTokens: 3 });
    eq(acc.promptTokens, 778, 'A-9 prompt 累加 778');
    eq(acc.completionTokens, 12, 'A-10 completion 累加 12');
    eq(acc.cacheReadTokens, 128, 'A-11 cacheRead 累加 0+128（缺省步不置 0）');
    eq(acc.cacheSteps, 2, 'A-12 cacheSteps=2（含真实 0 命中步）');
    eq(acc.reasoningTokens, 4, 'A-13 reasoning 累加 4+0');
    eq(acc.reasoningSteps, 2, 'A-14 reasoningSteps=2');
    const raw = toProviderUsageRaw(acc);
    eq(raw.cacheReadTokens, 128, 'A-15 raw.cacheReadTokens=128');
    eq(raw.prompt_cache_miss_tokens, 650, 'A-16 raw.prompt_cache_miss_tokens = 778-128 = 650');
    eq(raw.reasoningTokens, 4, 'A-17 raw.reasoningTokens=4');
    eq(raw.promptTokens, 778, 'A-18 raw.promptTokens 保留');
    eq(raw.completionTokens, 12, 'A-19 raw.completionTokens 保留');
  }
  {
    const acc = mergeUsagePart(emptyAccumulatedUsage(), { promptTokens: 100, completionTokens: 10 });
    const raw = toProviderUsageRaw(acc);
    eq(Object.keys(raw).sort().join(','), 'completionTokens,promptTokens', 'A-20 无读数 ⇒ 仅旧两键（不补 0、不加 cache 键）');
    const merged = mergeUsagePart(emptyAccumulatedUsage(), usagePartOf({ promptTokens: 100, completionTokens: 10, cacheReadTokens: 50, reasoningTokens: 2 }));
    ok(JSON.stringify([merged.cacheReadTokens, merged.reasoningTokens]) === JSON.stringify([50, 2]), 'A-21 usagePartOf 认扩展字段');
  }

  console.log('\n【B】与 readCacheReadings 对接');
  {
    const acc = mergeUsagePart(emptyAccumulatedUsage(), { promptTokens: 278, completionTokens: 4, cacheReadTokens: 128 });
    const raw = toProviderUsageRaw(acc);
    const cr = readCacheReadings(raw);
    eq(cr.cache_read_tokens, 128, 'B-1 cache_read_tokens=128');
    eq(cr.cache_write_tokens, 150, 'B-2 cache_write_tokens=150（由 miss 派生）');
    eq(cr.cache_hit_rate, 0.4604, 'B-3 cache_hit_rate=0.4604');
    ok(cr.cache_readings_source.startsWith('provider-usage:'), 'B-4 source 可读', cr.cache_readings_source);
    const old = readCacheReadings({ promptTokens: 278, completionTokens: 4 });
    eq(old.cache_readings_source, 'provider-usage-unavailable', 'B-5 旧两键 ⇒ 仍 unavailable（零回归）');
    eq(old.cache_read_tokens, null, 'B-6 旧两键 cache_read_tokens=null');
  }

  console.log('\n【C】流与路由行为');
  {
    // run-stepped-loop 累加缓存字段；无读数不出现键
    const r1 = await runSteppedLoop({
      messages: [],
      maxSteps: 1,
      runStep: async () => ({ newMessages: [], text: 'a', finishReason: 'stop', usage: { promptTokens: 278, completionTokens: 4, cacheReadTokens: 128, reasoningTokens: 4 } }),
    });
    eq(r1.usage.cacheReadTokens, 128, 'C-1 stepped-loop 聚合 cacheReadTokens');
    eq(r1.usage.reasoningTokens, 4, 'C-2 stepped-loop 聚合 reasoningTokens');
    const r2 = await runSteppedLoop({
      messages: [], maxSteps: 1,
      runStep: async () => ({ newMessages: [], text: 'a', finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 2 } }),
    });
    ok(!('cacheReadTokens' in r2.usage) && !('reasoningTokens' in r2.usage), 'C-3 无读数 ⇒ usage 不出现缓存/推理键（旧形状）');
  }
  {
    // run-stepped-stream：假模型 finish 带 providerMetadata；step-finish 由 AI SDK 从 provider finish 派生
    const out = await runSteppedStream({
      mode: 'shadow', model: fakeModel({ meta: { openai: { cachedPromptTokens: 128, reasoningTokens: 4 } } }),
      messages: [{ role: 'user', content: 'hi' }] as never[],
      tools: {}, maxSteps: 1, temperature: 0, maxOutputTokens: 100, abortSignal: new AbortController().signal,
      onStepFinish: () => {}, onChunk: () => {}, onTextDelta: () => {}, onStepEnd: () => {},
      handle: (n) => `h-${n}`,
    });
    eq(out.usage.cacheReadTokens, 128, 'C-4 runSteppedStream usage.cacheReadTokens=128');
    eq(out.usage.reasoningTokens, 4, 'C-5 runSteppedStream usage.reasoningTokens=4');
    eq(out.usage.promptTokens, 278, 'C-6 promptTokens=278');
    const outNone = await runSteppedStream({
      mode: 'shadow', model: fakeModel({}),
      messages: [{ role: 'user', content: 'hi' }] as never[],
      tools: {}, maxSteps: 1, temperature: 0, maxOutputTokens: 100, abortSignal: new AbortController().signal,
      onStepFinish: () => {}, onChunk: () => {}, onTextDelta: () => {}, onStepEnd: () => {},
      handle: (n) => `h-${n}`,
    });
    ok(!('cacheReadTokens' in outNone.usage), 'C-7 无 providerMetadata ⇒ usage 无 cache 键（旧形状）');
  }
  {
    // run-stepped-branch 写 provider_usage_raw
    const db = new DatabaseSync(':memory:') as unknown as import('better-sqlite3').Database;
    db.exec("CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}')");
    db.prepare("INSERT INTO wa_tasks (id, context_json) VALUES ('t1', '{}')").run();
    await runSteppedBranch({
      mode: 'shadow', db, taskId: 't1', model: fakeModel({ meta: { openai: { cachedPromptTokens: 128, reasoningTokens: 4 } } }),
      messages: [{ role: 'user', content: 'hi' }] as never[], tools: {}, maxSteps: 1, temperature: 0, maxOutputTokens: 100,
      abortSignal: new AbortController().signal, onStepFinish: () => {}, onChunk: () => {}, onTextDelta: () => {}, onStepEnd: () => {},
    });
    const ctx = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string }).context_json) as { provider_usage_raw?: Record<string, unknown> };
    eq(ctx.provider_usage_raw?.cacheReadTokens, 128, 'C-8 provider_usage_raw.cacheReadTokens=128');
    eq(ctx.provider_usage_raw?.prompt_cache_miss_tokens, 150, 'C-9 provider_usage_raw.prompt_cache_miss_tokens=150');
    eq(ctx.provider_usage_raw?.reasoningTokens, 4, 'C-10 provider_usage_raw.reasoningTokens=4');
    eq(readCacheReadings(ctx.provider_usage_raw).cache_hit_rate, 0.4604, 'C-11 收口读 provider_usage_raw 得 hit_rate=0.4604');
  }
  {
    // step-model-router 的 finish 观测（直接调 doStream 并消费假流）
    async function runRouter(meta?: unknown) {
      const inner = fakeModel({ meta });
      const decided: import('../apps/worker-ant-desktop/src/main/core/step-model-router.js').StepRouteRecord[] = [];
      const h = createStepRoutedModel({
        pro: { model: inner, name: 'pro-model', price: { input: 0.002, output: 0.008 } },
        flash: { model: null, name: null, price: null },
        cnyFactorOf: () => 1,
        onDecision: (r) => { decided.push(r); },
        stepOffset: 0,
      });
      const res = await h.model.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        inputFormat: 'messages',
      } as never);
      // 消费流促使 finish 分片经过 transform
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for await (const _ of res.stream as any) { /* drain */ }
      return decided[0]!;
    }
    const rec = await runRouter({ openai: { cachedPromptTokens: 128, reasoningTokens: 4 } });
    eq(rec.cacheReadTokens, 128, 'C-12 StepRouteRecord.cacheReadTokens=128');
    eq(rec.cacheMissTokens, 150, 'C-13 StepRouteRecord.cacheMissTokens=150');
    eq(rec.reasoningTokens, 4, 'C-14 StepRouteRecord.reasoningTokens=4');
    const recNone = await runRouter(undefined);
    ok(!Object.prototype.hasOwnProperty.call(recNone, 'cacheReadTokens') && !Object.prototype.hasOwnProperty.call(recNone, 'reasoningTokens'), 'C-15 无 providerMetadata ⇒ 记录无缓存/推理键（旧形状）', JSON.stringify(recNone));
    // doGenerate 同捕获
    const inner = fakeModel({ meta: { openai: { cachedPromptTokens: 64, reasoningTokens: 2 } } });
    const dt: import('../apps/worker-ant-desktop/src/main/core/step-model-router.js').StepRouteRecord[] = [];
    const h2 = createStepRoutedModel({
      pro: { model: inner, name: 'pro-model', price: { input: 0.002, output: 0.008 } },
      flash: { model: null, name: null, price: null },
      cnyFactorOf: () => 1, onDecision: (r) => { dt.push(r); },
    });
    await h2.model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], inputFormat: 'messages' } as never);
    ok(JSON.stringify([dt[0]?.cacheReadTokens, dt[0]?.reasoningTokens]) === JSON.stringify([64, 2]), 'C-16 doGenerate 也捕获 cacheReadTokens/reasoningTokens', JSON.stringify(dt[0]));
  }

  console.log('\n【D】静态接线');
  {
    const router = strip(read('apps/worker-ant-desktop/src/main/core/step-model-router.ts'));
    ok(router.includes('readingsFromProviderMetadata(meta)') && router.includes('cacheReadTokens: cr.cacheReadTokens'), 'D-1 step-model-router finish 读 providerMetadata');
    const sdk = strip(read('apps/worker-ant-desktop/src/main/core/run-stream-sdk.ts'));
    ok(sdk.includes("chunk.type === 'step-finish'") && sdk.includes('metaFromStepFinish') && sdk.includes('toProviderUsageRaw('), 'D-2 run-stream-sdk 消费 step-finish/finish 并归一写 provider_usage_raw');
    const loop = strip(read('apps/worker-ant-desktop/src/main/core/run-step-loop.ts'));
    ok(loop.includes('cacheReadTokens') && loop.includes('reasoningTokens'), 'D-3 run-step-loop 聚合缓存/推理字段');
    const fcm = strip(read('apps/worker-ant-desktop/src/main/core/fold-cache-math.ts'));
    ok(fcm.includes("'openai.cachedPromptTokens'"), 'D-4 readCacheReadings 认 openai.cachedPromptTokens');
  }

  console.log(`\n[rr_zx_20261219_3_s1] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
