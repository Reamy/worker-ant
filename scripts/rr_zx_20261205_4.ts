/**
 * zx_20261205_4「省·段·闸」受控回归。
 *
 * A：run 内历史压缩（保护块/配对/fail-open/shadow）与逐步循环（追加/步数/usage/中止）。
 * B/C/D 在后续批次补入。
 *
 * 判据读去注释后的代码；断言文案不含失败字形（全量 rr 汇总器按字形计数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
const root = path.join(__dirname, '..');
const readCode = (p: string): string => stripKeepingLines(fs.readFileSync(path.join(root, p), 'utf-8')).join('\n');
const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const eqOk = (a: unknown, b: unknown, label: string): void =>
  ok(eq(a, b), label, `actual=${JSON.stringify(a)} expected=${JSON.stringify(b)}`);

type AnyMsg = Record<string, unknown>;

function toolMsg(id: string, text: string): AnyMsg {
  return { role: 'tool', toolCallId: id, content: text };
}
const longText = (tag: string, lines = 40): string =>
  Array.from({ length: lines }, (_, i) => `${tag}-line-${i}-${'x'.repeat(80)}`).join('\n');

async function main(): Promise<void> {
  console.log('\n【A1】run 内历史压缩：保护块 / 配对 / 更短才替换');
  {
    const { compactRunHistory } = await import('../apps/worker-ant-desktop/src/main/core/run-compact.js');
    const sys = { role: 'system', content: 'SYSTEM-CONTRACT' };
    const messages = [
      sys,
      { role: 'assistant', content: 'a0', toolCalls: [{ toolCallId: 'c1' }] },
      toolMsg('c1', longText('old1')),
      toolMsg('c2', longText('old2')),
      toolMsg('c3', longText('old3')),
      toolMsg('c4', 'last-1'),
      toolMsg('c5', 'last-2'),
    ];
    const r = compactRunHistory(messages as never, { mode: 'shadow', keepToolMessages: 2, minChars: 100, maxReplace: 10 });
    eqOk(r.stats.toolMessages, 5, 'A1-1 tool 消息数');
    eqOk(r.stats.protectedToolMessages, 2, 'A1-2 最后 2 条受保护');
    ok(r.stats.compressed >= 1, 'A1-3 旧长 tool 被识别为可压');
    ok(r.messages[2].content === (messages[2] as AnyMsg).content, 'A1-4 shadow 下正文逐字不变');
    ok(r.messages[0].content === 'SYSTEM-CONTRACT', 'A1-5 system 原样保留');
    eqOk((r.messages[2] as AnyMsg).toolCallId, 'c1', 'A1-6 toolCallId 保留（配对不破）');

    const store = new Map<string, string>();
    const on = compactRunHistory(messages as never, {
      mode: 'on', keepToolMessages: 2, minChars: 100, maxReplace: 10,
      store: { put: (h, raw) => { store.set(h, raw); return true; } },
      handle: (i) => `h-test-${i}`,
    });
    ok(on.stats.applied >= 1, 'A1-7 on 实际替换');
    ok(String((on.messages[2] as AnyMsg).content).includes('[run-compact:'), 'A1-8 替换正文带折叠标注');
    ok(String((on.messages[2] as AnyMsg).content).includes('h-test-1'), 'A1-9 句柄入正文');
    ok(String((on.messages[2] as AnyMsg).content).length < String((messages[2] as AnyMsg).content).length, 'A1-10 替换后更短');
    ok(store.size >= 1, 'A1-11 原文已进仓');
    ok((on.messages[5] as AnyMsg).content === 'last-1' && (on.messages[6] as AnyMsg).content === 'last-2', 'A1-12 最近 K 条不动');

    const noStore = compactRunHistory(messages as never, { mode: 'on', keepToolMessages: 2, minChars: 100, store: undefined });
    ok(noStore.stats.applied === 0 && (noStore.messages[2] as AnyMsg).content === (messages[2] as AnyMsg).content,
      'A1-13 无原文仓 ⇒ fail-open（原文照旧）');
    const failStore = compactRunHistory(messages as never, { mode: 'on', keepToolMessages: 2, minChars: 100, store: { put: () => false } });
    ok(failStore.stats.applied === 0 && (failStore.messages[2] as AnyMsg).content === (messages[2] as AnyMsg).content,
      'A1-14 落盘失败 ⇒ fail-open');
  }

  console.log('\n【A0】外层逐步循环：追加 / 步数 / usage / 中止');
  {
    const { runSteppedLoop } = await import('../apps/worker-ant-desktop/src/main/core/run-step-loop.js');
    let calls = 0;
    let compactions = 0;
    const r = await runSteppedLoop({
      messages: [{ role: 'user', content: 'go' }] as never,
      maxSteps: 3,
      runStep: async (msgs) => {
        calls += 1;
        const toolStep = calls < 3;
        return {
          newMessages: (toolStep
            ? [{ role: 'assistant', content: `step${calls}`, saw: msgs.length }, { role: 'tool', content: `r${calls}` }]
            : [{ role: 'assistant', content: `step${calls}` }]) as never,
          text: `t${calls}`,
          usage: { promptTokens: 10, completionTokens: 2 },
          finishReason: toolStep ? 'tool-calls' : 'stop',
        };
      },
      compact: (msgs) => { compactions += 1; return msgs; },
    });
    eqOk(calls, 3, 'A0-1 工具步 2 + 最终答复 1');
    eqOk(compactions, 2, 'A0-2 步间压缩 2 次（最终答复后不压）');
    eqOk(r.text, 't1t2t3', 'A0-3 文本按步拼接');
    eqOk(r.usage, { promptTokens: 30, completionTokens: 6 }, 'A0-4 usage 求和');
    eqOk(r.messages.length, 6, 'A0-5 消息按步追加（1 + 2 + 2 + 1）');
    eqOk(r.lastText, 't3', 'A0-5b lastText 取最后一步');

    // A0 关键反证：最终答复（无 tool / finishReason=stop）不得再问一遍。
    let stopCalls = 0;
    const finalOnly = await runSteppedLoop({
      messages: [] as never, maxSteps: 10,
      runStep: async () => { stopCalls += 1; return { newMessages: [{ role: 'assistant', content: 'final' }] as never, text: 'final', finishReason: 'stop' }; },
    });
    ok(stopCalls === 1 && finalOnly.steps === 1, 'A0-6 最终答复即收口（不多跑一步）');

    let cappedCalls = 0;
    const capped = await runSteppedLoop({
      messages: [] as never, maxSteps: 2,
      runStep: async () => { cappedCalls += 1; return { newMessages: [{ role: 'tool', content: 'r' }] as never, text: `t${cappedCalls}`, finishReason: 'tool-calls' }; },
    });
    ok(cappedCalls === 2 && capped.steps === 2 && capped.aborted === false, 'A0-7 maxSteps 撞顶即停');

    let abortedCalls = 0;
    const a = await runSteppedLoop({
      messages: [] as never, maxSteps: 10,
      runStep: async () => { abortedCalls += 1; return { newMessages: [], text: '', aborted: true }; },
    });
    eqOk(abortedCalls, 1, 'A0-8 本步 aborted 即停');
    ok(a.aborted === true && a.steps === 1, 'A0-9 aborted 结果如实');

    let externalStopCalls = 0;
    const s = await runSteppedLoop({
      messages: [] as never, maxSteps: 10,
      runStep: async () => { externalStopCalls += 1; return { newMessages: [{ role: 'tool', content: 'r' }] as never, text: '', finishReason: 'tool-calls' }; },
      shouldStop: () => externalStopCalls >= 2,
    });
    ok(externalStopCalls === 2 && s.aborted === true, 'A0-10 外部 shouldStop 生效');
  }

  console.log('\n【A3】run_compact 三态接线（缺省 off）');
  {
    const { readRunCompactMode } = await import('../apps/worker-ant-desktop/src/main/core/run-compact-config.js');
    eqOk(readRunCompactMode({ prepare: () => ({ get: () => undefined }) } as never), 'off', 'A3-1 无设置 ⇒ off');
    eqOk(readRunCompactMode({ prepare: () => ({ get: () => ({ value: 'on' }) }) } as never), 'on', 'A3-2 on 原样读');
    eqOk(readRunCompactMode({ prepare: () => ({ get: () => ({ value: 'shadow' }) }) } as never), 'shadow', 'A3-3 shadow 原样读');
    eqOk(readRunCompactMode({ prepare: () => ({ get: () => ({ value: 'dirty' }) }) } as never), 'off', 'A3-4 脏值 ⇒ off（不猜）');
    const ex = readCode('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
    const sdk = readCode('apps/worker-ant-desktop/src/main/core/run-stream-sdk.ts');
    ok(/readRunCompactMode\(db\)/.test(ex) && /runSteppedBranch\(/.test(ex) && /cctx\.run_compact =/.test(sdk) && /runSteppedStream\(/.test(sdk),
      'A3-5 执行体接线三态 + 分支搬出 + 逐步循环 + 压缩账');
    const settings = readCode('apps/worker-ant-desktop/renderer/src/pages/SettingsPage.tsx');
    ok(/engine\.run_compact/.test(settings), 'A3-6 设置页有 run_compact 三态开关');
  }

  console.log('\n【A0b】真实 SDK 适配器：工具步 → 文本步（MockLanguageModelV1）');
  {
    const { runSteppedStream } = await import('../apps/worker-ant-desktop/src/main/core/run-stream-sdk.js');
    // rr 在仓库根跑，`ai` 只装在 app 的 node_modules ⇒ 用绝对 file URL 取同一份包。
    const aiDir = path.join(root, 'apps/worker-ant-desktop/node_modules/ai');
    const { MockLanguageModelV1, simulateReadableStream } = await import(pathToFileURL(path.join(aiDir, 'test/dist/index.mjs')).href);
    const { tool, jsonSchema } = await import(pathToFileURL(path.join(aiDir, 'dist/index.mjs')).href);
    let calls = 0;
    const model = new MockLanguageModelV1({
      doStream: async () => {
        calls += 1;
        if (calls === 1) {
          return { stream: simulateReadableStream({ chunks: [
            { type: 'tool-call', toolCallId: 'c1', toolName: 'echo', args: '{"x":1}' },
            { type: 'finish', finishReason: 'tool-calls', usage: { promptTokens: 10, completionTokens: 2 } },
          ] }) };
        }
        return { stream: simulateReadableStream({ chunks: [
          { type: 'text-delta', textDelta: 'DONE' },
          { type: 'finish', finishReason: 'stop', usage: { promptTokens: 20, completionTokens: 3 } },
        ] }) };
      },
    });
    const tools = { echo: tool({ description: 'echo', parameters: jsonSchema({ type: 'object', properties: { x: { type: 'number' } }, required: ['x'] }), execute: async (args: unknown) => ({ echo: (args as { x?: number })?.x ?? 0 }) }) };
    const stepped = await runSteppedStream({
      mode: 'on', model, messages: [{ role: 'user', content: 'go' }] as never, tools,
      maxSteps: 3, temperature: 0, maxOutputTokens: 100, abortSignal: new AbortController().signal,
      onStepFinish: () => {}, onChunk: () => {}, onTextDelta: () => {}, onStepEnd: () => {},
      store: { put: () => true }, handle: (i) => `h-adapter-${i}`,
    });
    eqOk(stepped.steps, 2, 'A0b-1 工具步 + 最终答复 = 2 步（不多跑）');
    ok(stepped.lastText.includes('DONE'), 'A0b-2 最终文本取最后一步');
    eqOk(stepped.messages.length, 4, 'A0b-3 消息配对追加（user/assistant/tool/assistant）');
    eqOk(stepped.usage, { promptTokens: 30, completionTokens: 5 }, 'A0b-4 usage 两步求和');
  }

  console.log('\n【A4】40 步受控 A/B（合成样本，按消息字符代理 prompt）');
  {
    const { compactRunHistory } = await import('../apps/worker-ant-desktop/src/main/core/run-compact.js');
    const { runSteppedLoop } = await import('../apps/worker-ant-desktop/src/main/core/run-step-loop.js');
    const system = { role: 'system', content: 'S'.repeat(2000) };
    const run = async (compact?: (m: never[]) => never[]) => {
      let cumulative = 0;
      const loop = await runSteppedLoop({
        messages: [system] as never,
        maxSteps: 40,
        runStep: async (msgs) => {
          cumulative += msgs.reduce((a, m) => a + String((m as AnyMsg).content ?? '').length, 0);
          return { newMessages: [{ role: 'assistant', content: 'a' }, { role: 'tool', content: 'T'.repeat(4000) }] as never, text: '', finishReason: 'tool-calls' };
        },
        compact,
      });
      return { cumulative, loop };
    };
    const base = await run(undefined);
    const store = new Map<string, string>();
    const comp = await run((msgs) => compactRunHistory(msgs as never, {
      mode: 'on', keepToolMessages: 4, minChars: 1000, maxReplace: 100,
      store: { put: (h, raw) => { store.set(h, raw); return true; } },
      handle: (i) => `h-a4-${i}`,
    }).messages as never);
    const ratio = comp.cumulative / base.cumulative;
    ok(ratio <= 0.7, `A4-1 40 步累计字符下降 ≥30%（实际 ${(Math.round((1 - ratio) * 1000) / 10)}%）`);
    eqOk(base.loop.steps, 40, 'A4-2 基线跑满 40 步');
    eqOk(comp.loop.steps, 40, 'A4-3 压缩跑满 40 步');
    const lastTools = comp.loop.messages.filter((m) => (m as AnyMsg).role === 'tool').slice(-4);
    ok(lastTools.every((m) => String((m as AnyMsg).content) === 'T'.repeat(4000)), 'A4-4 最后 4 条工具结果未被压缩');
    ok(store.size > 0, 'A4-5 旧工具原文进了本轮仓');
  }

  console.log('\n【B1】拆分建议（只读判据 + 任务头提示）');
  {
    const { splitAdviceOf } = await import('../apps/worker-ant-desktop/src/main/core/split-advice.js');
    const s1 = splitAdviceOf({ actualTokens: 3_064_883, estimatedSteps: 50, estimatedTokens: 364_024, maxSteps: 75, requirementCount: 2, milestoneCount: 1 });
    ok(s1.suggest && s1.reasons.some((r) => r.includes('3')), 'B1-1 S1 样本（3.06M / 75 步上限）⇒ 建议拆分');
    const s2 = splitAdviceOf({ actualTokens: 1_225_480, estimatedSteps: 45, estimatedTokens: 149_601, maxSteps: 88, requirementCount: 3 });
    ok(s2.suggest && s2.reasons.some((r) => r.includes('88')), 'B1-2 S2 样本（max_steps=88）⇒ 建议拆分');
    const short = splitAdviceOf({ actualTokens: 100_000, estimatedSteps: 10, estimatedTokens: 150_000, maxSteps: 20, requirementCount: 1 });
    ok(!short.suggest && short.segments === 1, 'B1-3 短任务不打扰');
    const meta = readCode('apps/worker-ant-desktop/renderer/src/components/task/TaskMetaStrip.tsx');
    ok(/TaskSplitHint/.test(meta), 'B1-4 任务头接线拆分提示');
    const hint = readCode('apps/worker-ant-desktop/renderer/src/components/task/TaskSplitHint.tsx');
    ok(/splitAdviceOf\(/.test(hint) && /去方案里程碑/.test(hint), 'B1-5 提示用纯判据 + 去方案里程碑入口');
  }

  console.log('\n【B2/C1】分段检查点（普通 60%/50%；规划 20 步/2M）');
  {
    const { segmentCheckpointVerdict } = await import('../apps/worker-ant-desktop/src/main/core/segment-checkpoint.js');
    eqOk(segmentCheckpointVerdict({ enabled: true, planProfile: false, stepCount: 36, maxSteps: 60, tokensUsed: 0, maxTokens: 4_000_000 }).reason, 'steps', 'B2-1 普通 60% 步数命中');
    eqOk(segmentCheckpointVerdict({ enabled: true, planProfile: false, stepCount: 10, maxSteps: 60, tokensUsed: 2_000_000, maxTokens: 4_000_000 }).reason, 'tokens', 'B2-2 普通 50% token 命中');
    eqOk(segmentCheckpointVerdict({ enabled: true, planProfile: true, stepCount: 20, maxSteps: 88, tokensUsed: 0, maxTokens: 4_000_000 }).reason, 'steps', 'C1-1 规划 20 步命中');
    ok(!segmentCheckpointVerdict({ enabled: true, planProfile: true, stepCount: 19, maxSteps: 88, tokensUsed: 1_900_000, maxTokens: 4_000_000 }).hit, 'C1-2 规划 19 步 / 1.9M 未命中');
    ok(!segmentCheckpointVerdict({ enabled: false, planProfile: false, stepCount: 99, maxSteps: 100, tokensUsed: 9_000_000, maxTokens: 10_000_000 }).hit, 'B2-3 开关关 ⇒ 不命中');
    ok(!segmentCheckpointVerdict({ enabled: true, planProfile: false, stepCount: 99, maxSteps: 100, tokensUsed: 9_000_000, maxTokens: 10_000_000, alreadyAdvised: true }).hit, 'B2-4 已提示过 ⇒ 不重复');
    const ex = readCode('apps/worker-ant-desktop/src/main/core/exec-step.ts');
    ok(/segmentCheckpointVerdict\(/.test(ex) && /engine\.segment_checkpoint/.test(ex), 'B2-5 exec-step 接线分段检查点');
    const sb = readCode('apps/worker-ant-desktop/src/main/core/settings-bool.ts');
    ok(/engine\.segment_checkpoint/.test(sb), 'B2-6 bool 白名单含开关');
  }

  console.log('\n【D2】生效预算读数（策略 vs 任务预算 / real vs legacy）');
  {
    const { effectiveBudgetOf } = await import('../apps/worker-ant-desktop/src/main/core/effective-budget.js');
    // zx_20261212_2 B7（F27）：三级真源——「任务 4M」要通过 taskMaxTokens 传，projectMaxTokens 是项目级。
    const pre = effectiveBudgetOf({ taskTokensUsed: 1_225_480, taskCostUsed: 2.4988, taskMaxTokens: 4_000_000, projectMaxTokens: 0, projectMaxCost: 2, policyTokens: 3_000_000, gateMode: 'legacy' });
    ok(pre.policyPreemptsTask && pre.effectiveTokenLimit === 3_000_000 && pre.tokenSource === 'policy',
      'D2-1 策略 3M < 任务 4M ⇒ 生效上限取策略、来源标 policy');
    ok(!!pre.warning && pre.warning.includes('3.0M') && pre.warning.includes('4.0M'), 'D2-2 错位给出可见 WARN');
    const okBudget = effectiveBudgetOf({ taskTokensUsed: 0, taskCostUsed: 0, taskMaxTokens: 8_000_000, projectMaxTokens: 0, projectMaxCost: 20, policyTokens: 8_500_000, gateMode: 'real' });
    ok(!okBudget.policyPreemptsTask && okBudget.effectiveTokenLimit === 8_000_000 && okBudget.tokenSource === 'task' && !okBudget.warning,
      'D2-3 8M 任务 / 8.5M 策略 ⇒ 任务预算生效、无错位 WARN');
    const legacy = effectiveBudgetOf({ taskTokensUsed: 0, taskCostUsed: 0, taskMaxTokens: 8_000_000, projectMaxTokens: 0, projectMaxCost: 20, policyTokens: 8_500_000, gateMode: 'legacy' });
    ok(!!legacy.warning && legacy.warning.includes('旧口径'), 'D2-4 未切真实闸 ⇒ 旧口径 WARN');
    const meta = readCode('apps/worker-ant-desktop/renderer/src/components/task/TaskMetaStrip.tsx');
    ok(/TaskBudgetHint/.test(meta), 'D2-5 任务头接线生效预算读数');
    const hint = readCode('apps/worker-ant-desktop/renderer/src/components/task/TaskBudgetHint.tsx');
    ok(/effectiveBudgetOf\(/.test(hint) && /policy\.budget_tokens/.test(hint), 'D2-6 读数用纯判据 + 全局策略设置');
  }

  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
