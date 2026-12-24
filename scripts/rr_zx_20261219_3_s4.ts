/**
 * zx_20261219_3 S4 受控复跑 —— 输出预算治理与截断可见。
 *
 * 判据（忠实于方案 zx_20261219_3 §S4）：
 *   A output-budget 纯函数：384000→32768；8192→8192；4096→4096；32768→32768；0/NaN/null/缺省→8192；
 *      isOutputTruncated：'length' true；'stop'/'tool-calls'/undefined/null false。
 *   B step-model-router：finishReason='length' ⇒ rec.outputTruncated=true；'tool-calls' ⇒ 无该键（旧形状）；
 *      doGenerate 同。
 *   C run-step-loop / run-stepped-stream / legacy：
 *      - truncatedSteps 0→1（finishReason='length'）；全 stop ⇒ 0；usage 缓存聚合不回归；
 *      - run-legacy-stream 返回 truncatedSteps。
 *   D 记账：buildStepAttributionRow outputTruncated=true 写键；缺省不写；recordStepAttribution 落库读回。
 *   E 静态接线：agent-executor 用 resolveStepOutputCap（反证不再裸用 `Number(modelResult.max_output_tokens) || 8192`）；
 *      exec-step 用 isOutputTruncated、落 `[输出截断]` 会话行与 step_attribution.outputTruncated；
 *      StepFinishEvent 带 finishReason。
 * 纪律：断言文案不含失败字形；不写网；不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { LanguageModel } from 'ai';
import { OUTPUT_BUDGET_LIMITS, resolveStepOutputCap, isOutputTruncated } from '../apps/worker-ant-desktop/src/main/core/output-budget.js';
import { createStepRoutedModel } from '../apps/worker-ant-desktop/src/main/core/step-model-router.js';
import { runSteppedLoop } from '../apps/worker-ant-desktop/src/main/core/run-step-loop.js';
import { runSteppedStream, runLegacyStream } from '../apps/worker-ant-desktop/src/main/core/run-stream-sdk.js';
import { buildStepAttributionRow, recordStepAttribution, readStepAttribution } from '../apps/worker-ant-desktop/src/main/core/injection-bill.js';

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

function fakeModel(opts: { finishReason?: string; promptTokens?: number; completionTokens?: number } = {}): LanguageModel {
  const fr = opts.finishReason ?? 'stop';
  const pt = opts.promptTokens ?? 20; const ct = opts.completionTokens ?? 5;
  return {
    specificationVersion: 'v1', provider: 'mock', modelId: 'mock',
    doStream: async () => ({
      stream: new ReadableStream({
        start(c) {
          c.enqueue({ type: 'text-delta', textDelta: 'ok' });
          c.enqueue({ type: 'finish', finishReason: fr, usage: { promptTokens: pt, completionTokens: ct } });
          c.close();
        },
      }),
      rawCall: { rawPrompt: null, rawSettings: {} }, warnings: [],
    }),
    doGenerate: async () => ({ text: 'ok', usage: { promptTokens: pt, completionTokens: ct }, finishReason: fr, rawCall: { rawPrompt: null, rawSettings: {} }, warnings: [] }),
  } as unknown as LanguageModel;
}

async function routerFinish(finishReason: string, useGenerate = false) {
  const decided: Array<{ outputTruncated?: boolean }> = [];
  const inner = fakeModel({ finishReason });
  const h = createStepRoutedModel({
    pro: { model: inner, name: 'pro-model', price: { input: 0.002, output: 0.008 } },
    flash: { model: null, name: null, price: null },
    cnyFactorOf: () => 1, onDecision: (r) => { decided.push(r); },
  });
  if (useGenerate) {
    await h.model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], inputFormat: 'messages' } as never);
  } else {
    const res = await h.model.doStream({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], inputFormat: 'messages' } as never);
    for await (const _ of res.stream as never) { /* drain */ }
  }
  return decided[0];
}

async function main(): Promise<void> {
  console.log('\n【A】output-budget 纯函数');
  eq(OUTPUT_BUDGET_LIMITS.defaultStepCap, 32768, 'A-0a 默认上限 32768');
  eq(OUTPUT_BUDGET_LIMITS.fallbackLegacyCap, 8192, 'A-0b 缺省端点回落 8192');
  eq(resolveStepOutputCap({ modelMaxOutputTokens: 384000 }), 32768, 'A-1 384000 ⇒ 32768');
  eq(resolveStepOutputCap({ modelMaxOutputTokens: 8192 }), 8192, 'A-2 8192 ⇒ 8192');
  eq(resolveStepOutputCap({ modelMaxOutputTokens: 4096 }), 4096, 'A-3 4096 ⇒ 4096');
  eq(resolveStepOutputCap({ modelMaxOutputTokens: 32768 }), 32768, 'A-4 32768 ⇒ 32768');
  eq(resolveStepOutputCap({ modelMaxOutputTokens: 0 }), 8192, 'A-5 0 ⇒ 8192');
  eq(resolveStepOutputCap({ modelMaxOutputTokens: NaN }), 8192, 'A-6 NaN ⇒ 8192');
  eq(resolveStepOutputCap({ modelMaxOutputTokens: null }), 8192, 'A-7 null ⇒ 8192');
  eq(resolveStepOutputCap({}), 8192, 'A-8 缺省 ⇒ 8192');
  eq(isOutputTruncated('length'), true, 'A-9 length ⇒ true');
  eq(isOutputTruncated('stop'), false, 'A-10 stop ⇒ false');
  eq(isOutputTruncated('tool-calls'), false, 'A-11 tool-calls ⇒ false');
  eq(isOutputTruncated(undefined), false, 'A-12 undefined ⇒ false');
  eq(isOutputTruncated(null), false, 'A-13 null ⇒ false');

  console.log('\n【B】step-model-router 截断记录');
  {
    const rec = await routerFinish('length');
    eq(rec?.outputTruncated, true, 'B-1 finishReason=length ⇒ outputTruncated=true');
    const rec2 = await routerFinish('tool-calls');
    ok(!Object.prototype.hasOwnProperty.call(rec2, 'outputTruncated'), 'B-2 tool-calls ⇒ 记录无 outputTruncated 键（旧形状）');
    const rec3 = await routerFinish('length', true);
    eq(rec3?.outputTruncated, true, 'B-3 doGenerate length ⇒ outputTruncated=true');
    const rec4 = await routerFinish('stop', true);
    ok(!Object.prototype.hasOwnProperty.call(rec4, 'outputTruncated'), 'B-4 doGenerate stop ⇒ 无截断键');
  }

  console.log('\n【C】步循环与流聚合 truncatedSteps');
  {
    const r = await runSteppedLoop({
      messages: [{ role: 'user', content: 'hi' } as never], maxSteps: 3,
      runStep: async () => ({ newMessages: [], text: 'a', finishReason: 'length', usage: { promptTokens: 10, completionTokens: 5 } }),
    });
    eq(r.truncatedSteps, 3, 'C-1 finishReason=length 连续 ⇒ 每步计入 truncatedSteps（到 maxSteps=3）');
    eq(r.steps, 3, 'C-2 length 不再提前收口：续步至 maxSteps（zx_20261221_2 B1 新口径）');
    const r0 = await runSteppedLoop({
      messages: [], maxSteps: 1,
      runStep: async () => ({ newMessages: [], text: 'a', finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 5 } }),
    });
    eq(r0.truncatedSteps, 0, 'C-3 stop ⇒ truncatedSteps=0');
    const out = await runSteppedStream({
      mode: 'shadow', model: fakeModel({ finishReason: 'length' }),
      messages: [{ role: 'user', content: 'hi' }] as never[], tools: {}, maxSteps: 1, temperature: 0, maxOutputTokens: 100,
      abortSignal: new AbortController().signal, onStepFinish: () => {}, onChunk: () => {}, onTextDelta: () => {}, onStepEnd: () => {},
      handle: (n) => `h-${n}`,
    });
    eq(out.truncatedSteps, 1, 'C-4 runSteppedStream 透传 truncatedSteps=1');
    const out2 = await runSteppedStream({
      mode: 'shadow', model: fakeModel({ finishReason: 'stop' }),
      messages: [{ role: 'user', content: 'hi' }] as never[], tools: {}, maxSteps: 1, temperature: 0, maxOutputTokens: 100,
      abortSignal: new AbortController().signal, onStepFinish: () => {}, onChunk: () => {}, onTextDelta: () => {}, onStepEnd: () => {},
      handle: (n) => `h-${n}`,
    });
    eq(out2.truncatedSteps, 0, 'C-5 stop ⇒ 0');
    const legacy = await runLegacyStream({
      model: fakeModel({ finishReason: 'length' }), messages: [{ role: 'user', content: 'hi' }] as never[], tools: {}, maxSteps: 1,
      temperature: 0, maxOutputTokens: 100, abortSignal: new AbortController().signal, onStepFinish: () => {}, onChunk: () => {}, onTextDelta: () => {}, onStepEnd: () => {},
    });
    eq(legacy.truncatedSteps, 1, 'C-6 legacy 聚合 truncatedSteps=1');
  }

  console.log('\n【D】步级账 outputTruncated');
  {
    const row = buildStepAttributionRow({ step: 1, promptTokens: 10, outputTruncated: true, at: 't' });
    eq(row.outputTruncated, true, 'D-1 buildStepAttributionRow 写 outputTruncated=true');
    const row0 = buildStepAttributionRow({ step: 1, promptTokens: 10, at: 't' });
    ok(!('outputTruncated' in row0), 'D-2 未截断不写该键（旧形状）');
    const db = new DatabaseSync(':memory:') as unknown as import('better-sqlite3').Database;
    db.exec("CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}')");
    db.prepare("INSERT INTO wa_tasks (id, context_json) VALUES ('t1', ?)").run(JSON.stringify({ injection_bill: { taskId: 't1', slots: [], dropped: [] } }));
    eq(recordStepAttribution({ db, taskId: 't1', step: 1, promptTokens: 10, outputTruncated: true, at: '2026-12-19T00:00:00.000Z' }), true, 'D-3 记录写入成功');
    const rows = readStepAttribution((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string }).context_json);
    eq(rows[0]?.outputTruncated, true, 'D-4 落库读回 outputTruncated=true');
  }

  console.log('\n【E】静态接线');
  {
    const ae = strip(read('apps/worker-ant-desktop/src/main/core/agent-executor.ts'));
    ok(ae.includes('resolveStepOutputCap({ modelMaxOutputTokens: modelResult.max_output_tokens })'), 'E-1 agent-executor 用 resolveStepOutputCap');
    ok(!ae.includes('Number(modelResult.max_output_tokens) || 8192'), 'E-2 反证：旧裸取端点上限写法已不在');
    ok(ae.includes("import { resolveStepOutputCap } from './output-budget.js'"), 'E-3 引入 output-budget');
    const step = strip(read('apps/worker-ant-desktop/src/main/core/exec-step.ts'));
    ok(step.includes('isOutputTruncated(event.finishReason)') && step.includes('[输出截断]'), 'E-4 exec-step 判定截断并落会话提示');
    ok(step.includes('outputTruncated: isOutputTruncated(event.finishReason)'), 'E-5 exec-step 落 step_attribution.outputTruncated');
    ok(step.includes('readonly finishReason?: unknown;'), 'E-6 StepFinishEvent 带 finishReason');
    const sdk = strip(read('apps/worker-ant-desktop/src/main/core/run-stream-sdk.ts'));
    ok(sdk.includes('truncatedSteps: loop.truncatedSteps') && sdk.includes('truncatedSteps: legacyTruncatedSteps'), 'E-7 run-stream-sdk 返回 truncatedSteps（两条分支）');
  }

  console.log(`\n[rr_zx_20261219_3_s4] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
