/**
 * zx_20261215_1 B3 受控回归：空响应处置与 ghost 重排竞态（M-10）。
 *
 * 覆盖：
 *   · G1 isEmptyModelStep 纯判据（两侧标本：真空响应 / 有文本 / 有工具 / 有 usage / aborted）
 *   · G2 countToolCallsInMessages（assistant tool-call part / tool 角色消息 / 纯文本）
 *   · G3 emptyModelResponseError 明确错误文案与重试次数
 *   · G4 run-stepped-loop 既有编排不回归（工具步→最终答复）
 *   · W1 接线：run-stream-sdk 的 runStep 用 isEmptyModelStep 判定并重试/抛错
 *   · W2 接线：agent-executor 收口路在 closePromise settle 后才注销 run 句柄（finally 有 !closePathTaken 守卫）
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import {
  runSteppedLoop,
  isEmptyModelStep,
  countToolCallsInMessages,
  emptyModelResponseError,
  EMPTY_MODEL_RESPONSE_MAX_RETRIES,
} from '../apps/worker-ant-desktop/src/main/core/run-step-loop.js';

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
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

function groupG1(): void {
  console.log('\n【G1】isEmptyModelStep 纯判据');
  ok(isEmptyModelStep({ text: '', toolCallCount: 0, promptTokens: 0, completionTokens: 0 }) === true,
    'G1-1 真空响应（空文本/无工具/usage 0/0）判为空');
  ok(isEmptyModelStep({ text: '   ', toolCallCount: 0, promptTokens: 0, completionTokens: 0 }) === true,
    'G1-2 纯空白文本也算空');
  ok(isEmptyModelStep({ text: '最终答复', toolCallCount: 0, promptTokens: 0, completionTokens: 0 }) === false,
    'G1-3 有文本的最终答复不判空');
  ok(isEmptyModelStep({ text: '', toolCallCount: 1, promptTokens: 0, completionTokens: 0 }) === false,
    'G1-4 有工具调用的步不判空');
  ok(isEmptyModelStep({ text: '', toolCallCount: 0, promptTokens: 12, completionTokens: 0 }) === false,
    'G1-5 provider 上报 promptTokens>0 不判空');
  ok(isEmptyModelStep({ text: '', toolCallCount: 0, promptTokens: 0, completionTokens: 3 }) === false,
    'G1-6 provider 上报 completionTokens>0 不判空');
  ok(isEmptyModelStep({ text: '', toolCallCount: 0, promptTokens: 0, completionTokens: 0, aborted: true }) === false,
    'G1-7 已中止的步不判空（交给中止路）');
  eq(EMPTY_MODEL_RESPONSE_MAX_RETRIES, 1, 'G1-8 重试上限 = 1 次');
}

function groupG2(): void {
  console.log('\n【G2】countToolCallsInMessages');
  eq(countToolCallsInMessages([]), 0, 'G2-1 空消息列表 = 0');
  eq(countToolCallsInMessages([{ role: 'assistant', content: [{ type: 'text', text: 'hi' }] }]), 0, 'G2-2 纯文本 assistant = 0');
  eq(countToolCallsInMessages([{ role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'read_file' }] }]), 1,
    'G2-3 assistant tool-call part = 1');
  eq(countToolCallsInMessages([{ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1' }] }]), 1,
    'G2-4 tool 角色结果消息 = 1');
  eq(countToolCallsInMessages([{ role: 'assistant', content: [{ type: 'tool-call' }, { type: 'tool-call' }] }, { role: 'tool', content: [] } as never]), 3,
    'G2-5 两条 tool-call part + 一条 tool 消息 = 3');
  eq(countToolCallsInMessages(null as never), 0, 'G2-6 null 不抛 = 0');
}

function groupG3(): void {
  console.log('\n【G3】emptyModelResponseError');
  const e = emptyModelResponseError(1);
  ok(e instanceof Error && e.message.includes('empty_model_response'), 'G3-1 错误含 empty_model_response 标识');
  ok(e.message.includes('空响应') && e.message.includes('1 次'), 'G3-2 错误文案说明空响应与已重试次数');
}

async function groupG4(): Promise<void> {
  console.log('\n【G4】run-stepped-loop 既有编排不回归');
  let calls = 0;
  const r = await runSteppedLoop({
    messages: [{ role: 'user', content: 'go' }] as never,
    maxSteps: 5,
    runStep: async () => {
      calls += 1;
      return calls === 1
        ? { newMessages: [{ role: 'assistant', content: 'step1' }, { role: 'tool', content: 'res' }] as never, text: '', finishReason: 'tool-calls' }
        : { newMessages: [{ role: 'assistant', content: 'done' }] as never, text: 'done', finishReason: 'stop' };
    },
  });
  eq(r.steps, 2, 'G4-1 工具步 + 最终答复共 2 步');
  eq(r.lastText, 'done', 'G4-2 lastText 取最终答复');
}

function groupW1(): void {
  console.log('\n【W1】接线：run-stream-sdk 空响应识别与重试');
  const src = CODE(`${A}/src/main/core/run-stream-sdk.ts`);
  ok(/isEmptyModelStep\(\{/.test(src), 'W1-1 runStep 调用 isEmptyModelStep 识别空响应');
  ok(/countToolCallsInMessages\(out\.newMessages\)/.test(src), 'W1-2 工具调用计数来自本步新消息');
  ok(/EMPTY_MODEL_RESPONSE_MAX_RETRIES/.test(src) && /emptyModelResponseError\(emptyRetry\)/.test(src),
    'W1-3 达重试上限抛 emptyModelResponseError');
  ok(/if \(!empty\) return out;/.test(src), 'W1-4 非空响应原样返回');
}

function groupW2(): void {
  console.log('\n【W2】接线：收口路 run 句柄在 closePromise settle 后才注销');
  const src = CODE(`${A}/src/main/core/agent-executor.ts`);
  ok(/const releaseRunRegistration = \(\): void => \{ try \{ unregisterTaskRun\(taskId, controller\); \}/.test(src),
    'W2-1 定义 releaseRunRegistration（唯一注销口）');
  ok(/\(r\) => \{ try \{ mergeCloseMetrics\(\); runWorldAudit\?\.\(\); \} finally \{ releaseRunRegistration\(\); \} return r; \}/.test(src)
    && /\(e\) => \{ try \{ mergeCloseMetrics\(\); runWorldAudit\?\.\(\); \} finally \{ releaseRunRegistration\(\); \} throw e; \}/.test(src),
    'W2-2 成功/异常两路都在 closePromise settle 后注销 run 句柄');
  ok(/if \(!closePathTaken\) unregisterTaskRun\(taskId, controller\);/.test(src),
    'W2-3 finally 注销受 !closePathTaken 守卫（收口路不在 finally 提前注销）');
  const uncondCount = (src.match(/(?<!\) )unregisterTaskRun\(taskId, controller\);/g) ?? []).length;
  ok(uncondCount >= 3, 'W2-4 其它出口（提前 return/异常路）注销口仍在', `count=${uncondCount}`);
}

async function main(): Promise<void> {
  console.log('== zx_20261215_1 B3: 空响应处置与 ghost 重排竞态 ==');
  groupG1();
  groupG2();
  groupG3();
  await groupG4();
  groupW1();
  groupW2();
  console.log(`\n[rr_zx_20261215_1_b3] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
