/**
 * rr_zx_20261221_2_b3 —— 修复轮 B3「模型温度约束：按模型钳制 temperature」（M-18）受控回归。
 *
 * 背景：`kimi-k3.1-pro` 只接受 `temperature=1`；引擎直传 adaptiveStrategy.temperature（0.2/0.3/0.5/0.7）→
 *   `` `temperature` only 1 is allowed for this model `` 两次 → paused(ai_sdk_unavailable)（S2 第 128 步）。
 * 钉：
 *   A  `resolveModelTemperature` / `isTemperatureOneOnlyModel` / `isTemperatureConstraintError`（真实现）：
 *      kimi-k3.1-pro 任意 desired（含 undefined）→ 1；deepseek-v4-flash/glm-5.4 原样返回 desired；
 *      错误识别两向（真报错文案 true / 普通错误 false）；温度=1 约束族匹配大小写/前后空白。
 *   B  接线静态：agent-executor 两处 `temperature:` 均过 `resolveModelTemperature(modelName`；exec-deviation /
 *      exec-acceptance 的 0.1 过 `resolveModelTemperature(m.model_name`；run-stream-sdk 捕获温度约束错并按 1 重试一次。
 *   C  边界：desired=0 对不受限模型保持 0（不误改）；desired undefined 对不受限返回 undefined；kimi 返回 1。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveModelTemperature,
  isTemperatureOneOnlyModel,
  isTemperatureConstraintError,
  TEMPERATURE_ONE_ONLY_MODELS,
} from '../apps/worker-ant-desktop/src/main/core/model-temperature.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (a: unknown, b: unknown, label: string): void =>
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
const ROOT = path.join(__dirname, '..');
const rd = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function groupA(): void {
  console.log('\n【A】model-temperature 纯函数');
  ok(Array.isArray(TEMPERATURE_ONE_ONLY_MODELS) && TEMPERATURE_ONE_ONLY_MODELS.length > 0, 'A-0 约束模型表非空');
  ok(isTemperatureOneOnlyModel('kimi-k3.1-pro'), 'A-1 kimi-k3.1-pro 属仅许 1 族');
  ok(isTemperatureOneOnlyModel('  KIMI-K3.1-PRO '), 'A-2 大小写/空白归一');
  ok(!isTemperatureOneOnlyModel('deepseek-v4-flash') && !isTemperatureOneOnlyModel('glm-5.4'), 'A-3 其它模型不误伤');
  eq(resolveModelTemperature('kimi-k3.1-pro', 0.3), 1, 'A-4 kimi + 0.3 ⇒ 1');
  eq(resolveModelTemperature('kimi-k3.1-pro', undefined), 1, 'A-5 kimi + undefined ⇒ 1');
  eq(resolveModelTemperature('deepseek-v4-flash', 0.3), 0.3, 'A-6 deepseek-flash + 0.3 ⇒ 0.3（原样）');
  eq(resolveModelTemperature('glm-5.4', 0.7), 0.7, 'A-7 glm-5.4 + 0.7 ⇒ 0.7（原样）');
  eq(resolveModelTemperature('deepseek-v4-flash', 0), 0, 'A-8 边界：desired=0 不被改');
  eq(resolveModelTemperature('deepseek-v4-flash', undefined), undefined, 'A-9 边界：desired undefined 原样');
  ok(isTemperatureConstraintError('`temperature` only 1 is allowed for this model Request id: 021797829076820f'), 'A-10 真报错文案命中');
  ok(isTemperatureConstraintError('temperature only 1 is allowed for this model'), 'A-11 无引号变体命中');
  ok(!isTemperatureConstraintError('You have exceeded the 5-hour usage quota'), 'A-12 配额错不误判');
  ok(!isTemperatureConstraintError('network timeout'), 'A-13 网络错不误判');
}

function groupB(): void {
  console.log('\n【B】静态接线');
  const ae = rd('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  const hits = (ae.match(/temperature: resolveModelTemperature\(/g) || []).length;
  ok(hits >= 2, 'B-1 agent-executor 主循环两处 temperature 经 resolveModelTemperature', `hits=${hits}`);
  ok(/temperature: resolveModelTemperature\(modelName, options\?\.temperature \?\? adaptiveStrategy\.temperature\)/.test(ae), 'B-2 传入选型 modelName 与 desired 温度');
  const dev = rd('apps/worker-ant-desktop/src/main/core/exec-deviation.ts');
  ok(/temperature: resolveModelTemperature\(m\.model_name, 0\.1\)/.test(dev), 'B-3 exec-deviation 旁路 0.1 经 resolveModelTemperature(m.model_name)');
  const acc = rd('apps/worker-ant-desktop/src/main/core/exec-acceptance.ts');
  ok(/temperature: resolveModelTemperature\(m\.model_name as string, 0\.1\)/.test(acc), 'B-4 exec-acceptance 验收 0.1 经 resolveModelTemperature(m.model_name)');
  const sdk = rd('apps/worker-ant-desktop/src/main/core/run-stream-sdk.ts');
  ok(sdk.includes("from './model-temperature.js'") && sdk.includes('isTemperatureConstraintError('), 'B-5 run-stream-sdk 引入错误识别做 1 次重试');
  ok(/[Tt]emperature\s*=\s*1/.test(sdk) && /tempRetried/.test(sdk), 'B-6 重试把 temperature 置 1 且只重试一次');
}

function main(): void {
  console.log('\n########## zx_20261221_2 B3 · 模型温度约束 ##########');
  groupA();
  groupB();
}
main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261221_2_b3: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
