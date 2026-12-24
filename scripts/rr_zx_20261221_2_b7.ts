/**
 * rr_zx_20261221_2_b7 —— 修复轮 B7「缓存读数跨轮累计与展示口径」（M-23）受控回归。
 *
 * 背景：多轮 resume 后 `provider_usage_raw` 只保留最后一轮（run-stream-sdk 覆盖写），S1/S2/S3 均如此；
 *   `formatCostCacheLine` 用单轮命中率 + 累计 promptTokens ⇒ 「743.2K/38.72M（95.9%）」自相矛盾（实际 1.9%）。
 * 钉：
 *   A  `mergeProviderUsageRaw`（真实现）：两轮累加 prompt/completion/cacheRead/cacheWrite/reasoning 与
 *      prompt_cache_miss_tokens；某轮无 cache 读数保持 null 不补 0；单轮（prev 缺）与旧口径一致。
 *   B  `buildCostCacheView` / `formatCostCacheLine`：分子/分母/百分比同口径——cacheHitRate 以
 *      `cacheReadTokens/promptTokens` 重算为准；不一致输入下不出现自相矛盾百分比；一致输入/空输入行为不变。
 *   C  静态接线：`run-stream-sdk.ts` 写 `provider_usage_raw` 经 `mergeProviderUsageRaw(cctx.provider_usage_raw, …)` 累计。
 */
import fs from 'node:fs';
import path from 'node:path';
import { mergeProviderUsageRaw } from '../apps/worker-ant-desktop/src/main/core/provider-usage.js';
import { buildCostCacheView, formatCostCacheLine } from '../apps/worker-ant-desktop/src/main/core/cost-cache-view.js';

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
  console.log('\n【A】mergeProviderUsageRaw 跨轮累计');
  const prev = { promptTokens: 1000, completionTokens: 10, cacheReadTokens: 800, cacheWriteTokens: 50, reasoningTokens: 5 };
  const merged = mergeProviderUsageRaw(prev, { promptTokens: 500, completionTokens: 5, cacheReadTokens: 400, cacheWriteTokens: 20, reasoningTokens: 3 });
  eq(merged.promptTokens, 1500, 'A-1 prompt 累加 1000+500');
  eq(merged.completionTokens, 15, 'A-2 completion 累加 10+5');
  eq(merged.cacheReadTokens, 1200, 'A-3 cacheRead 累加 800+400');
  eq(merged.cacheWriteTokens, 70, 'A-4 cacheWrite 累加 50+20');
  eq(merged.reasoningTokens, 8, 'A-5 reasoning 累加 5+3');
  eq(merged.prompt_cache_miss_tokens, 300, 'A-6 miss 由累计派生 1500-1200=300');
  ok(merged.cache_read_source === 'cacheReadTokens', 'A-7 source 保持');

  const single = mergeProviderUsageRaw(undefined, { promptTokens: 500, completionTokens: 5, cacheReadTokens: 400 });
  eq(single.promptTokens, 500, 'A-8 单轮（prev 缺）prompt=500');
  eq(single.cacheReadTokens, 400, 'A-9 单轮 cacheRead=400');
  eq(single.prompt_cache_miss_tokens, 100, 'A-10 单轮 miss=100');

  // 边界：上一轮有 cache 读数、本轮无 cache 读数 ⇒ 保留上一轮（不置 null）；两轮都无 ⇒ 不写 cache 字段（不补 0）
  const keepPrev = mergeProviderUsageRaw(prev, { promptTokens: 500, completionTokens: 5 });
  eq(keepPrev.cacheReadTokens, 800, 'A-11 本轮无 cache 读数 ⇒ 保留上轮 800（不补 0）');
  eq(keepPrev.promptTokens, 1500, 'A-12 prompt 仍累加 1500');
  const noCache = mergeProviderUsageRaw(undefined, { promptTokens: 500, completionTokens: 5 });
  ok(!('cacheReadTokens' in noCache) && !('cache_read_source' in noCache), 'A-13 全无 cache 读数 ⇒ 不写 cache 键（旧两键形状）');
  // 坏 prev 形状不抛
  const bad = mergeProviderUsageRaw('not-an-object', { promptTokens: 1, completionTokens: 1 });
  eq(bad.promptTokens, 1, 'A-14 坏 prev 不抛且按空处理');
}

function groupB(): void {
  console.log('\n【B】buildCostCacheView / formatCostCacheLine 口径一致');
  // 不一致标本：单轮 hitRate 0.9591 + 累计 prompt 38.7M（应显示 1.9%）
  const v = buildCostCacheView({ costEstimate: { inputTokens: 38_715_484, cache_read_tokens: 743_168, cache_hit_rate: 0.9591 } });
  ok(Math.abs((v.cacheHitRate as number) - 0.0192) < 0.0005, 'B-1 cacheHitRate 重算为 cacheRead/prompt≈0.0192（不再用单轮 0.9591）', String(v.cacheHitRate));
  ok(v.line.includes('（1.9%）') && !v.line.includes('95.9%'), 'B-2 展示百分比与分子/分母同口径（1.9%，不出现 95.9%）', v.line);
  // 一致标本行为不变
  const v2 = buildCostCacheView({ costEstimate: { inputTokens: 1_000_000, cache_read_tokens: 600_000, cache_hit_rate: 0.6 } });
  eq(v2.cacheHitRate, 0.6, 'B-3 一致标本 hitRate=0.6 原样');
  ok(v2.line.includes('输入缓存命中 600.0K/1.00M（60.0%）'), 'B-4 一致标本文案原样', v2.line);
  // 空 / 零命中行为不变
  eq(buildCostCacheView({}).line, '输入缓存读数不可得', 'B-5 空输入仍「不可得」');
  const z = buildCostCacheView({ costEstimate: { inputTokens: 1000, cache_read_tokens: 0, cache_hit_rate: 0 } });
  ok(z.available === true && z.line.includes('（0.0%）'), 'B-6 零命中仍如实 0.0%', z.line);
  // 直接喂不一致 view 给 formatCostCacheLine：也以分子/分母为准
  const line = formatCostCacheLine({ ...v2, cacheHitRate: 0.99 });
  ok(line.includes('（60.0%）'), 'B-7 formatCostCacheLine 以分子/分母为准（忽略不一致 cacheHitRate）', line);
}

function groupC(): void {
  console.log('\n【C】静态接线');
  const sdk = rd('apps/worker-ant-desktop/src/main/core/run-stream-sdk.ts');
  ok(/mergeProviderUsageRaw\(cctx\.provider_usage_raw,/.test(sdk), 'C-1 run-stream-sdk 写 provider_usage_raw 走 mergeProviderUsageRaw(prev, …) 累计');
  ok(!/cctx\.provider_usage_raw\s*=\s*toProviderUsageRaw\(mergeUsagePart\(emptyAccumulatedUsage\(\)/.test(sdk), 'C-2 反证：单轮覆盖写已不在');
  const view = rd('apps/worker-ant-desktop/src/main/core/cost-cache-view.ts');
  ok(/cacheReadTokens \/ promptTokens/.test(view), 'C-3 cost-cache-view 以 cacheReadTokens/promptTokens 派生口径');
}

function main(): void {
  console.log('\n########## zx_20261221_2 B7 · 缓存读数跨轮累计与展示口径 ##########');
  groupA();
  groupB();
  groupC();
}
main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261221_2_b7: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
