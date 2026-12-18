/**
 * zx_20261213_4 B3 受控回归：看门狗按体量放大口径（F3）/ 降级通知同名不清（F4）/ 自动重试真因文案（F5）。
 *
 * 分组：
 *   A 看门狗缩放：130K chars ⇒ 2×（真标本量级）；79K ⇒ 1×；封顶 3×
 *   B 重试文案：看门狗空闲 ⇒ 说「看门狗中止 / 不是模型报错 / 第 1 步重来 / 用量照常计」；无真因 ⇒ 原文案
 *   C 降级通知：同名换端点必须说「同一模型的其他供应商/端点」，且主选模型名先留
 *   D 接线：agent-executor 落 sdk_failed_reason；ai-task 两处都按真因成文
 *   Z build pins
 *
 * 运行：./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261213_4_b3.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { DEFAULT_WATCHDOG, scaleWatchdogForContext } from '../apps/worker-ant-desktop/src/main/core/exec-watchdog.js';
import { sdkRetryResumeMessage, SDK_RETRY_RESUME_MSG } from '../apps/worker-ant-desktop/src/main/core/sdk-incident.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const readCode = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

function sectionA(): void {
  console.log('\n【A】看门狗按体量放大（F3）');
  ok(scaleWatchdogForContext(DEFAULT_WATCHDOG, 79_000).idleMs === DEFAULT_WATCHDOG.idleMs, 'A1 79K chars 不放大（<20K tokens）');
  const two = scaleWatchdogForContext(DEFAULT_WATCHDOG, 130_000);
  ok(two.idleMs === DEFAULT_WATCHDOG.idleMs * 2, 'A2 130K chars ⇒ 2×（真标本量级：184.8s 静默不再被 180s 杀）', String(two.idleMs));
  ok(two.firstTokenMs === DEFAULT_WATCHDOG.firstTokenMs * 2, 'A3 首包宽限同步放大');
  const cap = scaleWatchdogForContext(DEFAULT_WATCHDOG, 5_000_000);
  ok(cap.idleMs === DEFAULT_WATCHDOG.idleMs * 3 && cap.firstTokenMs === DEFAULT_WATCHDOG.firstTokenMs * 3, 'A4 封顶 3× 不变');
  ok(cap.orphanMs === DEFAULT_WATCHDOG.orphanMs && cap.pollMs === DEFAULT_WATCHDOG.pollMs, 'A5 orphan/poll 不放大');
}

function sectionB(): void {
  console.log('\n【B】自动重试真因文案（F5）');
  const wd = sdkRetryResumeMessage({ sdk_failed_reason: 'watchdog_idle_timeout' });
  ok(wd.includes('看门狗中止') && wd.includes('不是模型报错'), 'B1 看门狗命中 ⇒ 说真因', wd);
  // zx_20261214_1 B3（M10）：重启改为**续步累计**——文案不再承诺“从第 1 步重来”。
  ok(wd.includes('接着执行') && wd.includes('步号累计') && wd.includes('用量照常计入'), 'B2 说清续步与用量', wd);
  ok(sdkRetryResumeMessage({}) === SDK_RETRY_RESUME_MSG, 'B3 无真因 ⇒ 旧文案逐字不变');
  ok(sdkRetryResumeMessage({ sdk_failed_reason: 'ECONNRESET' }) === SDK_RETRY_RESUME_MSG, 'B4 其它 SDK 错 ⇒ 旧文案');
  const exec = readCode('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  ok(exec.includes('retryCtx.sdk_failed_reason = String(errMsg).slice(0, 200)'), 'B5 开事故时落真因');
  const ai = readCode('apps/worker-ant-desktop/src/main/core/jobs/ai-task.ts');
  ok((ai.match(/sdkRetryResumeMessage\(/g) ?? []).length === 2, 'B6 ai-task 两条回队路径都按真因成文');
  ok(ai.includes('readRetryContext(db, taskId)'), 'B7 入队前读事故账');
}

function sectionC(): void {
  console.log('\n【C】降级通知同名换端点（F4）');
  const src = readCode('apps/worker-ant-desktop/src/main/core/exec-model-select.ts');
  // zx_20261214_1 B8（M1）：同名判据的基准改为 **pinned.requested**（用户指定模型），
  //   ANS 首跳返回名可能已被换过；旧断言钉的是“用 modelResult.model_name 作基准”的旧真源。
  ok(src.includes("const primaryModelName = String(pinned?.requested || modelResult.model_name || '未知')"), 'C1 换路前先留用户指定模型名');
  ok(src.includes('const sameModelSwap = swapped && String(modelResult.model_name'), 'C2 判定是否同名换路');
  // zx_20261214_1 B8：文案成文搬到 model-selection.ts 的纯函数；exec-model-select 只调用它。
  const msSrc = readCode('apps/worker-ant-desktop/src/main/core/model-selection.ts');
  ok(msSrc.includes('已切换到同一模型的其他供应商/端点') && src.includes('degradeNoticeText({'), 'C3 同名 ⇒ 明说换的是供应商/端点（一处成文）');
  ok(src.includes('provider_name || modelResult.provider_id'), 'C4 文案用供应商人话名（回落 id）');
}

function main(): void {
  checkBuildPins(ok);
  sectionA();
  sectionB();
  sectionC();
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
