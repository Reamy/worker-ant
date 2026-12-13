/**
 * rr_zx_20261210_4_s1 —— 「执行中卡住」S1：每步首包宽限（看门狗按**每一次**模型调用起算）。
 *
 * 病灶：默认 legacy 分支只在 run 开头记一次 `noteModelCallStart`，`onFirstToken` 又全局只认一次
 *   ⇒ 第 2 步起 `awaitingFirstToken` 恒 false，等首包 180s 即 abort。
 *   真库 14 天 `run.abort_sent`：180s 档 33 条 / 360s 档 1 条。
 *
 * 治法：步级路由包装器在每次 `doStream/doGenerate` 进出记 start/首分片/end。
 * 本套件直跑**真包装器**（假模型流）与**真看门狗状态机**（假时钟），不扫字符串冒充行为。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LanguageModel } from 'ai';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { createStepRoutedModel } from '../apps/worker-ant-desktop/src/main/core/step-model-router.js';
import {
  createWatchdogState, noteModelCallStart, noteFirstToken, noteModelCallEnd,
  touchActivity, watchdogVerdict, DEFAULT_WATCHDOG,
} from '../apps/worker-ant-desktop/src/main/core/exec-watchdog.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const rd = (p: string): string => fs.readFileSync(path.join(__dirname, '..', p), 'utf-8');

/* ══════════════════ A. 看门狗：首包宽限按次起算（假时钟） ══════════════════ */
function groupA(): void {
  console.log('\n【A】第 2 步等首包 200s：宽限内不判死；首包后 200s 无分片仍判死');
  const t0 = 1_000_000;
  // 模拟上一轮 run 的第一次调用（首包已到），随后调用结束、工具心跳把活动推到最后时刻。
  const st = createWatchdogState(t0);
  noteModelCallStart(st, t0);
  noteFirstToken(st, t0 + 1_000);
  noteModelCallEnd(st);
  touchActivity(st, t0 + 1_000);

  // 第 2 次调用（新的一步）：从这里重新起算首包窗口。
  const t1 = t0 + 1_000;
  noteModelCallStart(st, t1);
  const waiting = watchdogVerdict(st, t1 + 200_000, DEFAULT_WATCHDOG);
  eq(waiting.action, 'none', '新一步等首包 200s 不判死（360s 档）');
  eq(waiting.idleMs, 200_000, 'idleMs 如实报真实空闲毫秒');

  // 反证：同一时刻若**没有**按次记 start（旧行为：awaitingFirstToken=false），180s 规则会 abort。
  const legacyState = createWatchdogState(t0);
  noteModelCallStart(legacyState, t0);
  noteFirstToken(legacyState, t0 + 1_000);
  noteModelCallEnd(legacyState);
  touchActivity(legacyState, t0 + 1_000);
  eq(watchdogVerdict(legacyState, t1 + 200_000, DEFAULT_WATCHDOG).action, 'abort', '旧行为（无按次 start）200s 即 abort');

  // 首包到了之后，中途 200s 无分片 ⇒ 回到 180s 规则照常判死（强度不变）。
  noteFirstToken(st, t1 + 200_000);
  const stalled = watchdogVerdict(st, t1 + 400_000, DEFAULT_WATCHDOG);
  eq(stalled.action, 'abort', '首包后流中途停 200s 仍判死');
}

/* ══════════════════ B. 真包装器：每次调用 start/first/end 各一次 ══════════════════ */
async function consume(stream: ReadableStream<unknown>): Promise<void> {
  const reader = stream.getReader();
  for (;;) { const r = await reader.read(); if (r.done) break; }
  reader.releaseLock();
}

function fakeModel(chunks: Array<Record<string, unknown>>): LanguageModel {
  return {
    provider: 'rr-fake',
    modelId: 'rr-fake',
    specificationVersion: 'v1',
    defaultObjectGenerationMode: undefined,
    doStream: async () => ({ stream: new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); } }) }),
    doGenerate: async () => ({ text: 'x', usage: { promptTokens: 1, completionTokens: 1 }, finishReason: 'stop' }),
  } as unknown as LanguageModel;
}

async function groupB(): Promise<void> {
  console.log('\n【B】路由包装器：每次 doStream 各记一次 start / first / end');
  const order: string[] = [];
  const handle = createStepRoutedModel({
    pro: { model: fakeModel([{ type: 'text-delta', textDelta: 'hi' }, { type: 'finish', usage: { promptTokens: 1, completionTokens: 1 } }]), name: 'pro-x', price: null },
    flash: { model: null, name: null, price: null },
    onCallStart: () => order.push('start'),
    onFirstChunk: () => order.push('first'),
    onCallEnd: () => order.push('end'),
  });
  const call = (content: string) => (handle.model.doStream as (o: Record<string, unknown>) => Promise<{ stream: ReadableStream<unknown> }>)({ prompt: [{ role: 'user', content }] });

  const r1 = await call('第一步');
  eq(order, ['start'], 'doStream 一返回就已记 start（此时还没消费流）');
  await consume(r1.stream);
  eq(order, ['start', 'first', 'end'], '首个分片记 first、流结束记 end');

  const r2 = await call('第二步');
  await consume(r2.stream);
  eq(order, ['start', 'first', 'end', 'start', 'first', 'end'], '第二次调用重新起算（各记一次，不吞上一次状态）');

  // doGenerate 同一把尺。
  order.length = 0;
  await (handle.model.doGenerate as (o: Record<string, unknown>) => Promise<unknown>)({ prompt: [{ role: 'user', content: 'g' }] });
  eq(order, ['start', 'first', 'end'], 'doGenerate 同样 start/first/end 各一次');
}

/* ══════════════════ C. 接线（剥注释后扫描） ══════════════════ */
function groupC(): void {
  console.log('\n【C】接线：执行体把每次调用边界接到看门狗');
  const exec = stripKeepingLines(rd('apps/worker-ant-desktop/src/main/core/agent-executor.ts')).join('\n');
  ok(exec.includes('onCallStart: () => noteModelCallStart(wdLocal, Date.now())'), 'agent-executor：onCallStart → noteModelCallStart');
  ok(exec.includes('onFirstChunk: () => noteFirstToken(wdLocal, Date.now())'), 'agent-executor：onFirstChunk → noteFirstToken');
  ok(exec.includes('onCallEnd: () => noteModelCallEnd(wdLocal)'), 'agent-executor：onCallEnd → noteModelCallEnd');
  const route = stripKeepingLines(rd('apps/worker-ant-desktop/src/main/core/exec-step-routing.ts')).join('\n');
  ok(route.includes('onCallStart: opts.onCallStart') && route.includes('onFirstChunk: opts.onFirstChunk') && route.includes('onCallEnd: opts.onCallEnd'), '路由接线层原样透传三个回调');
}

async function main(): Promise<void> {
  checkBuildPins(ok);
  groupA();
  await groupB();
  groupC();
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
