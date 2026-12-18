/**
 * zx_20261217_3 B1 受控回归：模型调用重试与额度终态（M-01、M-22；M-24 复核留痕）。
 *
 * 病根：
 *   · S1 步 10 连接超时 / S2 步 19 周额度耗尽均连试 4 次（文案写「至多 3 次；重试会升档」），
 *     第 4 次后无终态、任务静默 executing 等到 watchdog/self_heal 超时回收（M-01/M-22）；
 *   · `runLegacyStream` / `runSteppedStream` 消费 `fullStream` 时忽略 `{type:'error'}` 分片 ⇒ 错误被吞；
 *   · 额度文案 `You have exceeded the weekly usage quota…` 不被 `isAccountFatalError` 识别。
 *
 * 覆盖：G1 判据纯函数两只标本；G2 重试常量与文案同源；G3 错误分片捕获接线；G4 额度错误不可重试包装；G5 执行体识别接线。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { classifyExecutionFailure, describeExecutionError, isQuotaExhaustedError } from '../apps/worker-ant-desktop/src/main/core/exec-error.js';
import { STREAM_MAX_RETRIES } from '../apps/worker-ant-desktop/src/main/core/step-model-router.js';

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
  console.log('\n【G1】额度耗尽判据（两只标本）');
  const weekly = 'You have exceeded the weekly usage quota. It will reset at 2026-12-21 00:00:00 +0800 CST. We recommend upgrading your plan.';
  ok(isQuotaExhaustedError(new Error(weekly)), 'G1-1 火山方舟周额度文案命中');
  ok(isQuotaExhaustedError('insufficient_quota'), 'G1-2 insufficient_quota 命中');
  ok(isQuotaExhaustedError(new Error('quota exceeded')), 'G1-3 quota exceeded 命中');
  ok(isQuotaExhaustedError(new Error('账户余额不足')), 'G1-4 余额不足命中');
  const wrapped = new Error(`Failed after 4 attempts. Last error: ${weekly}`);
  ok(isQuotaExhaustedError(wrapped), 'G1-5 RetryError 包装消息命中');
  ok(!isQuotaExhaustedError(new Error('Cannot connect to API: Connect Timeout Error (attempted address: ark.cn-beijing.volces.com:443, timeout: 10000ms)')), 'G1-6 连接超时不误判为额度耗尽');
  ok(!isQuotaExhaustedError(new Error('429 Too Many Requests: rate limit')), 'G1-7 瞬时限流不误判为额度耗尽');
  ok(!isQuotaExhaustedError(new Error('汇总日报')), 'G1-8 普通文本不命中');
  eq(classifyExecutionFailure(new Error(weekly)), 'account_fatal', 'G1-9 额度耗尽归 account_fatal');
  eq(classifyExecutionFailure(new Error('429 rate limit')), 'rate_limited', 'G1-10 429 仍归 rate_limited');
  eq(classifyExecutionFailure(new Error('Connect Timeout Error')), 'unknown', 'G1-11 连接超时归 unknown');
  ok(describeExecutionError(new Error(weekly)).includes('更换模型/端点') && describeExecutionError(new Error(weekly)).includes('原始错误'),
    'G1-12 describeExecutionError 给出可行动提示且保留原文');
}

function groupG2(): void {
  console.log('\n【G2】重试次数唯一真源与文案派生');
  eq(STREAM_MAX_RETRIES, 3, 'G2-1 STREAM_MAX_RETRIES=3');
  const sdk = CODE(`${A}/src/main/core/run-stream-sdk.ts`);
  ok((sdk.match(/maxRetries:\s*STREAM_MAX_RETRIES/g) ?? []).length === 2, 'G2-2 两处 streamText 的 maxRetries 均取常量');
  ok(!/maxRetries:\s*\d/.test(sdk), 'G2-3 run-stream-sdk 无手抄 maxRetries 数字');
  const routing = CODE(`${A}/src/main/core/exec-step-routing.ts`);
  ok(routing.includes('STREAM_MAX_RETRIES') && routing.includes('STREAM_MAX_RETRIES + 1'), 'G2-4 重试会话行文案由常量派生（次数与共次尝试）');
  ok(!/至多 3 次；重试会升档/.test(routing), 'G2-5 旧误导文案已移除');
  ok(routing.includes('flash→pro') && routing.includes('已是 pro 则原档退避重试'), 'G2-6 升档口径如实说明');
}

function groupG3(): void {
  console.log('\n【G3】fullStream error 分片捕获接线');
  const sdk = CODE(`${A}/src/main/core/run-stream-sdk.ts`);
  ok((sdk.match(/chunk\.type === 'error'/g) ?? []).length === 2, 'G3-1 stepped/legacy 两分支均捕获 error 分片');
  ok((sdk.match(/if \(streamError && !ToolExecutionError\.isInstance\(streamError\)\) throw streamError;/g) ?? []).length === 2,
    'G3-2 两分支均在消费后抛出非工具错误');
  ok(/import \{[^}]*ToolExecutionError/.test(sdk), 'G3-3 ToolExecutionError 由 ai 引入');
}

function groupG4(): void {
  console.log('\n【G4】额度错误不可重试包装（step-model-router）');
  const router = CODE(`${A}/src/main/core/step-model-router.ts`);
  ok(router.includes("from './exec-error.js'") && /isQuotaExhaustedError\(e\)/.test(router), 'G4-1 doStream catch 识别额度错误');
  ok(/name = 'QuotaExhaustedError'/.test(router) && /throw err;/.test(router), 'G4-2 抛普通 Error（非 APICallError）以停止 AI SDK 重试');
  ok(/export const STREAM_MAX_RETRIES = 3/.test(router), 'G4-3 常量单点定义并导出');
}

function groupG5(): void {
  console.log('\n【G5】执行体接线');
  const exe = CODE(`${A}/src/main/core/agent-executor.ts`);
  ok(exe.includes('isQuotaExhaustedError'), 'G5-1 执行体引入额度判据');
  ok(/isAccountFatalError[\s\S]{0,220}isQuotaExhaustedError\(err\)/.test(exe), 'G5-2 isAccountFatalError 认额度耗尽（走账户级分支切换备用/暂停）');
  const lines = fs.readFileSync(path.join(root, `${A}/src/main/core/agent-executor.ts`), 'utf-8').split('\n').length;
  ok(lines < 4000, 'G5-3 执行体仍守 R-75a < 4000 行', `lines=${lines}`);
}

async function main(): Promise<void> {
  console.log('== zx_20261217_3 B1: 模型调用重试与额度终态（M-01/M-22）==');
  checkBuildPins(ok);
  groupG1();
  groupG2();
  groupG3();
  groupG4();
  groupG5();
  console.log(`\n[rr_zx_20261217_3_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
