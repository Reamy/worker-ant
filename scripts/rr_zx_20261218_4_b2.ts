/**
 * zx_20261218_4 B2 受控回归 —— 内容充分性判卷失败分类 / 有界重试 / 解析容错。
 *
 * 真标本（2026-12-18 5/5 任务）：`Failed after 3 attempts. Last error: You have exceeded the w` 被笼统记
 *   `http_error` 且日志截断 60 字；解析失败也落 `http_error`。
 * 本套件直引生产导出的 `classifySufficiencyError` / `callSufficiencyWithBoundedRetry` /
 *   `parseSufficiencyVerdict`（llmSufficiencyCheck 内走同一份实现），用 mock call 函数两侧验证。
 */
import { checkBuildPins } from './lib/rr-pins.js';
import {
  SUFFICIENCY_RETRY_MIN_REMAIN_MS,
  callSufficiencyWithBoundedRetry,
  classifySufficiencyError,
  parseSufficiencyVerdict,
} from '../apps/worker-ant-desktop/src/main/core/output-validator.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);
}

async function groupRetry(): Promise<void> {
  console.log('\n【A】有界重试（mock call 直测真实现）');
  // A1: 首次可重试 HTTP 错、第二次成功
  {
    const calls: Array<{ includeTemperature: boolean }> = [];
    const retries: string[] = [];
    const r = await callSufficiencyWithBoundedRetry({
      call: async (includeTemperature) => {
        calls.push({ includeTemperature });
        if (calls.length === 1) throw new Error('Failed after 3 attempts. Last error: You have exceeded the weekly limit');
        return 'OK';
      },
      startedAt: Date.now(), waitMs: 10_000,
      onRetry: (kind) => retries.push(kind),
    });
    eq(r, { value: 'OK', attempts: 2 }, 'A1 可重试错误重试一次后成功（attempts=2）');
    eq(calls.length, 2, 'A2 恰调用 2 次');
    ok(calls[0]!.includeTemperature && !calls[1]!.includeTemperature, 'A3 重试走无 temperature 参数');
    eq(retries, ['http_error'], 'A4 onRetry 记录 http_error 一次');
  }
  // A5: 持续 429 ⇒ 有界（只 2 次）后抛出
  {
    let n = 0;
    let attemptsSeen = 0;
    let errName = '';
    try {
      await callSufficiencyWithBoundedRetry({
        call: async () => { n++; throw new Error('429 Too Many Requests'); },
        startedAt: Date.now(), waitMs: 10_000,
      });
    } catch (e) {
      attemptsSeen = (e as { attempts?: number }).attempts ?? 0;
      errName = String((e as Error).message);
    }
    eq(n, 2, 'A5 持续失败只重试一次（总 2 次，不无限）');
    eq(attemptsSeen, 2, 'A6 抛出的错误带 attempts=2');
    ok(errName.includes('429'), 'A7 原错误语义保留');
  }
  // A8: 非可重试 4xx 配置错 ⇒ 不重试
  {
    let n = 0;
    let attemptsSeen = 0;
    try {
      await callSufficiencyWithBoundedRetry({
        call: async () => { n++; throw new Error('401 invalid api key'); },
        startedAt: Date.now(), waitMs: 10_000,
      });
    } catch (e) { attemptsSeen = (e as { attempts?: number }).attempts ?? 0; }
    eq([n, attemptsSeen], [1, 1], 'A8 非可重试 401 不重试（1 次）');
  }
  // A9: 超时 ⇒ 不重试、错误类型保留
  {
    let n = 0;
    let name = '';
    let attemptsSeen = 0;
    const timeoutErr = Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' });
    try {
      await callSufficiencyWithBoundedRetry({
        call: async () => { n++; throw timeoutErr; },
        startedAt: Date.now(), waitMs: 10_000,
      });
    } catch (e) {
      name = String((e as Error).name);
      attemptsSeen = (e as { attempts?: number }).attempts ?? 0;
    }
    eq([n, name, attemptsSeen], [1, 'TimeoutError', 1], 'A9 超时不重试（保持 TimeoutError）');
  }
  // A10: temperature 拒参去参重试保留（只 1 次）
  {
    const calls: boolean[] = [];
    const retries: string[] = [];
    const r = await callSufficiencyWithBoundedRetry({
      call: async (includeTemperature) => {
        calls.push(includeTemperature);
        if (calls.length === 1) throw new Error('temperature is not supported for this model');
        return 42;
      },
      startedAt: Date.now(), waitMs: 10_000,
      onRetry: (k) => retries.push(k),
    });
    eq(r, { value: 42, attempts: 2 }, 'A10 temperature 拒参去参重试成功');
    eq(calls, [true, false], 'A11 首次带 temperature、重试去参');
    eq(retries, ['temperature'], 'A12 重试原因记为 temperature');
  }
  // A13: 剩余预算不足（<3s）⇒ 不重试
  {
    let n = 0;
    try {
      await callSufficiencyWithBoundedRetry({
        call: async () => { n++; throw new Error('503 Service Unavailable'); },
        startedAt: Date.now(), waitMs: SUFFICIENCY_RETRY_MIN_REMAIN_MS - 500,
      });
    } catch { /* expected */ }
    eq(n, 1, 'A13 剩余预算不足不重试（1 次）');
  }
}

function groupClassify(): void {
  console.log('\n【B】失败分类');
  ok(classifySufficiencyError(Object.assign(new Error('x'), { name: 'AbortError' })).timedOut, 'B1 AbortError ⇒ timedOut');
  ok(classifySufficiencyError(Object.assign(new Error('x'), { name: 'TimeoutError' })).timedOut, 'B2 TimeoutError ⇒ timedOut');
  ok(classifySufficiencyError(new Error('fetch failed: ECONNRESET')).retryable, 'B3 网络错可重试');
  ok(classifySufficiencyError(new Error('503 Service Unavailable')).retryable, 'B4 5xx 可重试');
  ok(classifySufficiencyError(new Error('429 Too Many Requests')).retryable, 'B5 429 可重试');
  ok(!classifySufficiencyError(new Error('temperature is not supported')).retryable, 'B6 temperature 不走 http 重试分支');
  ok(!classifySufficiencyError(new Error('401 invalid api key')).retryable, 'B7 4xx 配置错不重试');
  ok(!classifySufficiencyError(new Error('prompt too long')).retryable, 'B8 不可重试语义保持');
  ok(classifySufficiencyError(new Error('Failed after 3 attempts. Last error: You have exceeded the w')).detail.includes('exceeded'), 'B9 明细保留原始错误文本');
}

function groupParse(): void {
  console.log('\n【C】结论解析（失败归 undecodable）');
  const fenced = parseSufficiencyVerdict('```json\n{"sufficient":false,"reason":"缺结论","suggestion":"补数据","missingAspects":["结论"]}\n```');
  eq(fenced, { valid: true, sufficient: false, reason: '缺结论', suggestion: '补数据', missingAspects: ['结论'] }, 'C1 围栏 JSON 正常解析');
  const plain = parseSufficiencyVerdict('{"sufficient":true,"reason":"ok","suggestion":"","missingAspects":[]}');
  ok(plain.valid && plain.sufficient === true, 'C2 纯 JSON 正常解析');
  const bad = parseSufficiencyVerdict('不是 JSON 的结论文本');
  ok(!bad.valid && bad.error.includes('JSON'), 'C3 非法 JSON 判为无效（供上层归 undecodable）');
  const arr = parseSufficiencyVerdict('[1,2]');
  ok(arr.valid && arr.sufficient === true, 'C4 数组缺 sufficient ⇒ 默认放行（与旧 parsed.sufficient ?? true 一致）');
}

function groupStatic(): void {
  console.log('\n【D】静态接线');
  const fs = require('node:fs') as typeof import('node:fs');
  const path = require('node:path') as typeof import('node:path');
  const src = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/output-validator.ts'), 'utf-8');
  ok(src.includes('callSufficiencyWithBoundedRetry({') && src.includes("reasonCode: 'undecodable'"), 'D1 真调用点走有界重试 + 解析失败归 undecodable');
  ok(src.includes('upstreamError: errInfo.detail') && src.includes('detail.slice(0, 200)'), 'D2 错误明细落 upstreamError 且日志不截到 60 字');
  ok(src.includes('classifySufficiencyError(err)'), 'D3 catch 走同一分类函数');
}

async function main(): Promise<void> {
  console.log('== zx_20261218_4 B2: 内容充分性判卷失败分类与有界重试 ==');
  checkBuildPins(ok);
  await groupRetry();
  groupClassify();
  groupParse();
  groupStatic();
  console.log(`\n[rr_zx_20261218_4_b2] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
