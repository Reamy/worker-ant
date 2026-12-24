/**
 * rr_zx_20261222_1_w1 —— 修复轮 W1「降级换 provider 后选型四元组与计价同步」（M-12 / M-26 / M-28）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { applyEndpointHop, providerIdentityFromUrl } from '../apps/worker-ant-desktop/src/main/core/model-hop.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const ROOT = path.join(__dirname, '..');
const rd = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function groupA(): void {
  console.log('\n【A】applyEndpointHop（纯函数）');
  const base = {
    url: 'https://ark.cn-beijing.volces.com/api/plan/v3',
    model_name: 'kimi-k3.1-pro',
    provider_id: 'bytedance',
    provider_name: '字节跳动豆包（ByteDance / 火山方舟）',
    input_price_per_1k: 0.013,
    output_price_per_1k: 0.068,
    provider_currency: 'CNY',
  };
  // 真标本：fallback 只带 url/model/capabilities（旧 ANS 形状）⇒ 不能留旧家 provider/价
  const m1: Record<string, unknown> = { ...base };
  applyEndpointHop(m1, {
    url: 'https://api.deepseek.com', model_name: 'deepseek-v4-flash',
    capabilities: ['chat', 'reasoning'],
  }, 'drop', { replaceMeta: true });
  ok(m1.model_name === 'deepseek-v4-flash', 'A-1 模型名换成 fallback');
  ok(m1.provider_id === 'deepseek', 'A-2 provider_id 按 URL host 派生 deepseek', String(m1.provider_id));
  ok(m1.provider_name === 'DeepSeek（深度求索）', 'A-3 provider_name 派生正确', String(m1.provider_name));
  ok(m1.input_price_per_1k === undefined && m1.output_price_per_1k === undefined, 'A-4 旧家价不保留（缺则删除，不冒用 kimi 价）');
  ok(m1.api_key === '', 'A-5 drop 策略不沿用旧钥匙');

  // fallback 自带身份/价格（新路径）⇒ 原样采用
  const m2: Record<string, unknown> = { ...base };
  applyEndpointHop(m2, {
    url: 'https://api.deepseek.com', model_name: 'deepseek-v4-flash',
    provider_id: 'deepseek', provider_name: 'DeepSeek（深度求索）', model_id: 'mid-1',
    input_price_per_1k: 0.002, output_price_per_1k: 0.008,
  }, 'drop', { replaceMeta: true });
  ok(m2.provider_id === 'deepseek' && m2.provider_name === 'DeepSeek（深度求索）', 'A-6 fallback 自带 provider 采用之');
  ok(m2.input_price_per_1k === 0.002 && m2.output_price_per_1k === 0.008, 'A-7 fallback 自带价格采用之');
  ok(m2.model_id === 'mid-1', 'A-8 model_id 随跳走');

  // tier2/tier3 旧语义（replaceMeta 缺省）：有值才覆盖，缺失保持前值
  const m3: Record<string, unknown> = { ...base };
  applyEndpointHop(m3, { url: 'https://ark.cn-beijing.volces.com/api/v3', model_name: 'kimi-k3.1-pro' }, 'reuse');
  ok(m3.provider_id === 'bytedance' && m3.input_price_per_1k === 0.013, 'A-9 非 replaceMeta 保留前值（tier2/tier3 旧语义）');

  ok(providerIdentityFromUrl('https://api.deepseek.com/v1')?.provider_id === 'deepseek', 'A-10 URL 派生 deepseek');
  ok(providerIdentityFromUrl('https://unknown.example.com/v1').provider_id === undefined, 'A-11 未知 host 不编 provider');
}

function groupB(): void {
  console.log('\n【B】静态接线');
  const ex = rd('apps/worker-ant-desktop/src/main/core/exec-model-select.ts');
  ok(ex.includes("from './model-hop.js'"), 'B-1 exec-model-select 引 model-hop');
  ok(/applySwap\(sdkFallbackCfg, 'drop', \{ replaceMeta: true \}\)/.test(ex), 'B-2 sdk_fallback 走 replaceMeta:true');
  ok(ex.includes('applyEndpointHop(modelResult, hop, apiKeyPolicy, opts)'), 'B-3 applySwap 调纯函数');
  const ae = rd('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  ok(ae.includes('sdkFallbackRecordFrom(sdkFallbackCfg!)'), 'B-4a agent-executor 用 model-hop 纯函数落 sdk_fallback');
  const hopSrc = rd('apps/worker-ant-desktop/src/main/core/model-hop.ts');
  for (const k of ['provider_id', 'provider_name', 'input_price_per_1k', 'output_price_per_1k', 'cache_read_price_per_1k', 'model_id']) {
    ok(hopSrc.includes(`'${k}'`), `B-4b sdkFallbackRecordFrom 保留 ${k}`);
  }
  ok(hopSrc.includes('cfg[k] !== undefined') && hopSrc.includes('rec[k] = cfg[k]'), 'B-4c undefined 键不落（保持旧编码语义）');
}

function main(): void {
  console.log('\n########## zx_20261222_1 W1 · 降级后 provider/价格同步 ##########');
  groupA();
  groupB();
}
main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261222_1_w1: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
