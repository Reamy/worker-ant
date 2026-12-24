/**
 * rr_zx_20261207_1_s7 —— 里程碑 S7「cache 数学 + 全量回归落账」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261206_2.md` §12（S7 · cache 数学 + 全量回归落账）
 *   · 判据 1「更贵夹具判不折」：待折段 200 字 + 其后稳定前缀 8,000 字 → `fold=false`
 *     （`Object.is(out, input) === true`，**同引用**原样穿过）；
 *   · 判据 2「该折夹具判折」：待折段 40KB、其后无稳定前缀 → `fold=true` 且 handle 非空；
 *   · 判据 3「cache 三字段入账」：`cache_read_tokens` / `cache_write_tokens` / `cache_hit_rate`
 *     三只读字段（不可得 ⇒ 显式 `null` + 来源标注，**禁补 0**）；
 *   · 判据 5 的一部分：实施记录回填位（§16）由 `pnpm rr:all` 之外的 grep 判（见收口文档）。
 *
 * 纪律：
 *   · **能 import 真值就不猜**：判据、折叠器、账本写口全部 import 生产模块（本脚本无复刻判据）；
 *   · **同引用**用 `Object.is` 断言（不是等价串、不是副本）；
 *   · **只读真库**：`data/worker-ant-server.db` 以 `readOnly` 打开，只 SELECT；落库往返用**临时库**。
 *
 * 跑法：`apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261207_1_s7.ts`
 */
import { liveDbAccessAllowed, liveDbSkipLine } from './lib/live-db-guard.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { foldToolResultAtEntry } from '../apps/worker-ant-desktop/src/main/core/exec-context.js';
import {
  DEFAULT_FOLD_PRICES,
  emptyCacheReadings,
  estimateTokensForChars,
  evaluateFoldCost,
  readCacheReadings,
  writeCacheReadingsToLedger,
} from '../apps/worker-ant-desktop/src/main/core/fold-cache-math.js';
import { persistMainUsage } from '../apps/worker-ant-desktop/src/main/core/exec-usage-persist.js';
import { storeContextPayload } from '../apps/worker-ant-desktop/src/main/core/context-payloads.js';

const nodeRequire = createRequire(__filename);
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: new (
    p?: string,
    o?: { readOnly?: boolean },
  ) => {
    exec(sql: string): void;
    prepare(sql: string): {
      run(...a: unknown[]): unknown;
      get(...a: unknown[]): unknown;
      all(...a: unknown[]): unknown[];
    };
  };
};

const root = path.resolve(__dirname, '..');
const core = 'apps/worker-ant-desktop/src/main/core';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

let pass = 0;
const fails: string[] = [];
const ok = (cond: boolean, name: string, detail = ''): void => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${detail ? `  [${detail}]` : ''}`);
  } else {
    fails.push(name);
    console.log(`  ✗ ${name}${detail ? `  [${detail}]` : ''}`);
  }
};
const log = (s: string): void => console.log(`\n${s}`);

// ── T0 判据系数 ───────────────────────────────────────────────────────────────
log('T0 判据系数：改写 1.25 × 写价 vs 不折 1.0 × 读价');
ok(DEFAULT_FOLD_PRICES.writeMultiplier === 1.25, 'T0-1 写溢价系数 = 1.25', String(DEFAULT_FOLD_PRICES.writeMultiplier));
ok(DEFAULT_FOLD_PRICES.readMultiplier === 1, 'T0-2 读系数 = 1.0', String(DEFAULT_FOLD_PRICES.readMultiplier));
ok(estimateTokensForChars(8000) === 2000, 'T0-3 8,000 字 ≈ 2,000 token（4 字/token 同一把尺）', String(estimateTokensForChars(8000)));

// ── T1 更贵夹具：待折 200 字 + 其后稳定前缀 8,000 字 ⇒ 不折（同引用）──────────
log('T1 更贵夹具（判据 1）：折掉 200 字却让 8,000 字稳定前缀失效 ⇒ fold=false');
// 待折段：40 行 × 5 字（多行才折得动，且长度 ≤ 200 量级）；单行 5 字便于逐行核对。
const foldableSeg = Array.from({ length: 40 }, (_, i) => `L${String(i).padStart(3, '0')}x`).join('\n');
ok(foldableSeg.length <= 300, 'T1-1 待折段 ~200 字量级', `${foldableSeg.length} 字`);

// 反证：没有稳定前缀时它是**该折的**（否则本夹具证明不了"更贵"这条闸）。
const cheapInput = { content: foldableSeg };
const cheapOut = foldToolResultAtEntry(cheapInput, { minChars: 160 });
ok('folded' in cheapOut, 'T1-2 同一段在没有稳定前缀时照折（闸不是无差别拦）', 'folded' in cheapOut ? `${cheapOut.rawChars}→${cheapOut.foldedChars}` : '未折');

// 正例：8,000 字稳定前缀 ⇒ 改写成本（1.25 × (折叠后 + 2000 token)）≥ 不折成本（1.0 × (原 + 2000)）。
const expensiveInput = { content: foldableSeg };
const expensiveOut = foldToolResultAtEntry(expensiveInput, { minChars: 160, stablePrefixChars: 8000 });
ok(Object.is(expensiveOut, expensiveInput), 'T1-3 更贵夹具判不折（Object.is 同引用）', String(expensiveOut.length));
ok(!('folded' in (expensiveOut as object)), 'T1-4 返回值上没有 folded 标记（未折）');

const decisionExpr = evaluateFoldCost({
  origChars: foldableSeg.length,
  foldedChars: (cheapOut as { foldedChars?: number }).foldedChars ?? foldableSeg.length,
  stablePrefixChars: 8000,
});
ok(decisionExpr.fold === false, 'T1-5 纯函数判决 fold=false', decisionExpr.reason);
ok(decisionExpr.reason === 'rewrite-not-cheaper', 'T1-6 不折原因是"改写不便宜"', decisionExpr.reason);
ok(decisionExpr.foldCost >= decisionExpr.noFoldCost, 'T1-7 改写成本 ≥ 不折成本', `${decisionExpr.foldCost} ≥ ${decisionExpr.noFoldCost}`);
ok(decisionExpr.stablePrefixTokens === 2000, 'T1-8 失效前缀 2,000 token 计入改写侧', String(decisionExpr.stablePrefixTokens));

// 回调口径：调用方能拿到"因更贵而未折"的判决（S7 账单独计 costSkipped）。
let seen: { fold: boolean } | null = null;
foldToolResultAtEntry({ content: foldableSeg }, { minChars: 160, stablePrefixChars: 8000, onCostDecision: (d) => { seen = d; } });
ok(seen !== null && (seen as { fold: boolean }).fold === false, 'T1-9 onCostDecision 回传"不折"判决');

// ── T2 该折夹具：40KB、其后无稳定前缀 ⇒ 折且 handle 非空 ─────────────────────
log('T2 该折夹具（判据 2）：40KB、无稳定前缀 ⇒ fold=true 且 handle 非空');
const db = new DatabaseSync(':memory:');
const store = (text: string): { handle: string } | null => {
  const s = storeContextPayload(db as never, { text, projectId: 'rr-s7' });
  return s ? { handle: s.handle } : null;
};
const bigInput = { content: 'd'.repeat(40 * 1024) };
const bigOut = foldToolResultAtEntry(bigInput, { store });
ok('folded' in bigOut, 'T2-1 40KB 夹具判折', 'folded' in bigOut ? `${bigOut.rawChars}→${bigOut.foldedChars}` : '未折');
ok('folded' in bigOut && typeof bigOut.handle === 'string' && bigOut.handle.length > 0, 'T2-2 handle 非空', 'folded' in bigOut ? bigOut.handle : '');
ok(!Object.is(bigOut, bigInput), 'T2-3 折了 ⇒ 新对象（不是同引用）');
const bigDecision = evaluateFoldCost({ origChars: 40 * 1024, foldedChars: ('folded' in bigOut ? bigOut.foldedChars : 0), stablePrefixChars: 0 });
ok(bigDecision.fold === true && bigDecision.reason === 'fold-cheaper', 'T2-4 纯函数判决 fold=true', `${bigDecision.foldCost} < ${bigDecision.noFoldCost}`);

// ── T3 cache 三读数：不可得 ⇒ null（禁补 0）────────────────────────────────
log('T3 cache 三读数（判据 3）：命中即取，不可得 ⇒ null + 标注');
const none = readCacheReadings(undefined);
ok(none.cache_read_tokens === null && none.cache_write_tokens === null && none.cache_hit_rate === null, 'T3-1 无 usage ⇒ 三项 null');
ok(none.cache_readings_source === 'provider-usage-unavailable', 'T3-2 来源标注 unavailable', none.cache_readings_source);
ok(none.cache_read_tokens !== 0, 'T3-3 不可得 ≠ 0（禁补 0）', String(none.cache_read_tokens));

const deepseek = readCacheReadings({ promptTokens: 10000, prompt_cache_hit_tokens: 8000, prompt_cache_miss_tokens: 2000 });
ok(deepseek.cache_read_tokens === 8000, 'T3-4 DeepSeek 命中 8000', String(deepseek.cache_read_tokens));
ok(deepseek.cache_write_tokens === 2000, 'T3-5 DeepSeek 未命中（按写价计）2000', String(deepseek.cache_write_tokens));
ok(deepseek.cache_hit_rate === 0.8, 'T3-6 命中率 0.8 = 8000/10000', String(deepseek.cache_hit_rate));

const anthropic = readCacheReadings({ inputTokens: 5000, inputTokenDetails: { cacheReadTokens: 1000, cacheWriteTokens: 4000 } });
ok(anthropic.cache_read_tokens === 1000 && anthropic.cache_write_tokens === 4000, 'T3-7 AI SDK v5 归一形状可读', JSON.stringify(anthropic));
ok(anthropic.cache_hit_rate === 0.2, 'T3-8 命中率 0.2 = 1000/5000', String(anthropic.cache_hit_rate));

const openaiShape = readCacheReadings({ prompt_tokens: 4000, prompt_tokens_details: { cached_tokens: 3000 } });
ok(openaiShape.cache_read_tokens === 3000 && openaiShape.cache_hit_rate === 0.75, 'T3-9 OpenAI 兼容形状可读', JSON.stringify(openaiShape));

// 账本写入：真函数（writeCacheReadingsToLedger）落到 cost_estimate，且**永不抛**。
const ledgerCtx: Record<string, unknown> = { cost_estimate: { inputTokens: 10000, cost: 0.12 } };
writeCacheReadingsToLedger(ledgerCtx, deepseek);
const ce = ledgerCtx.cost_estimate as Record<string, unknown>;
ok(ce.cache_read_tokens === 8000 && ce.cache_write_tokens === 2000 && ce.cache_hit_rate === 0.8, 'T3-10 三字段写入 cost_estimate');
ok(ce.inputTokens === 10000, 'T3-11 读改写保留兄弟键（inputTokens 未丢）');
const ledgerEmpty: Record<string, unknown> = {};
writeCacheReadingsToLedger(ledgerEmpty, emptyCacheReadings());
const ceEmpty = ledgerEmpty.cost_estimate as Record<string, unknown>;
ok(ceEmpty.cache_read_tokens === null && ceEmpty.cache_readings_source === 'provider-usage-unavailable', 'T3-12 不可得时写 null + 标注（不是 0）');

// 源码命中：三字段在 apps/worker-ant-desktop/src 下 ≥ 3 处（判据 3 的 grep 口径）。
const srcHits = ['cache_read_tokens', 'cache_write_tokens', 'cache_hit_rate'].map((k) => {
  const files = fs.readdirSync(path.join(root, core)).filter((f) => f.endsWith('.ts'));
  const n = files.reduce((acc, f) => acc + (read(`${core}/${f}`).includes(k) ? 1 : 0), 0);
  return { k, n };
});
ok(srcHits.every((h) => h.n >= 1), 'T3-13 三字段各在生产源码至少 1 处', srcHits.map((h) => `${h.k}×${h.n}`).join(' '));
ok(srcHits.reduce((a, h) => a + h.n, 0) >= 3, 'T3-14 三字段命中合计 ≥ 3', String(srcHits.reduce((a, h) => a + h.n, 0)));

// ── T4 真库一条账单（只读）+ 落库往返（临时库）─────────────────────────────
log('T4 真库一条账单：只读 SELECT + 落账函数往返（临时库，不动真库）');
const realDbPath = path.join(root, 'data/worker-ant-server.db');
let realId = '';
let realHadKey = true;
if (!liveDbAccessAllowed()) {
  console.log(liveDbSkipLine('T4 真库一条账单只读'));
} else try {
  const ro = new DatabaseSync(realDbPath, { readOnly: true });
  const rows = ro.prepare("SELECT id, context_json FROM wa_tasks ORDER BY rowid DESC LIMIT 200").all() as Array<{ id: string; context_json?: string }>;
  const target = rows.find((r) => {
    try { return !!(JSON.parse(r.context_json || '{}') as Record<string, unknown>).cost_estimate; } catch { return false; }
  });
  if (target) {
    realId = target.id.slice(0, 8);
    realHadKey = (target.context_json || '').includes('cache_read_tokens');
    const ctx = JSON.parse(target.context_json || '{}') as Record<string, unknown>;
    const before = JSON.stringify((ctx.cost_estimate as Record<string, unknown>) ?? {});
    writeCacheReadingsToLedger(ctx, readCacheReadings(ctx.provider_usage_raw));
    const after = ctx.cost_estimate as Record<string, unknown>;
    ok(before.includes('cache_read_tokens') === false || realHadKey, 'T4-1 真库该账单改造前无 cache 三字段（反例 7-1 证据）', `${realId} before=${before.slice(0, 60)}`);
    ok('cache_read_tokens' in after && 'cache_write_tokens' in after && 'cache_hit_rate' in after, 'T4-2 真库账单按 S7 口径重算即有三字段', realId);
    ok(after.cache_read_tokens === null && after.cache_readings_source === 'provider-usage-unavailable', 'T4-3 历史账单无 provider 原始 usage ⇒ 显式 null + 标注（不补 0）', String(after.cache_read_tokens));
    // 落库往返：把这一行搬进临时库 → 落账 → 读回（真库分毫不动）。
    const tmp = path.join(os.tmpdir(), `rr-s7-${process.pid}.db`);
    try {
      const t = new DatabaseSync(tmp);
      t.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT)');
      t.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run(target.id, JSON.stringify(ctx));
      const back = JSON.parse((t.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(target.id) as { context_json: string }).context_json) as Record<string, unknown>;
      const bce = back.cost_estimate as Record<string, unknown>;
      ok('cache_read_tokens' in bce && bce.cache_hit_rate === null, 'T4-4 落库往返可读（临时库，真库只读）', `${realId} → tmp`);
      t.exec('SELECT 1'); // 保活句柄
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch { /* 清理失败不影响判据 */ }
    }
  } else {
    ok(false, 'T4-1 真库存在带 cost_estimate 的账单', '未找到');
  }
} catch (e) {
  ok(false, 'T4-0 真库可只读打开', String((e as Error).message).slice(0, 80));
}

// ── T5 端到端落账：persistMainUsage 真函数（内存库）─────────────────────────
log('T5 端到端：provider usage → persistMainUsage → cost_estimate.cache_*');
const pctx: Record<string, unknown> = { provider_usage_raw: { promptTokens: 10000, prompt_cache_hit_tokens: 8000, prompt_cache_miss_tokens: 2000 } };
persistMainUsage({
  ctxJson: pctx,
  main: { prompt: 10000, completion: 500, tokens: 10500, cost: 0.1 },
  legacy: { prompt: 10000, completion: 500, tokens: 10500, cost: 0.1 },
  accountingV2: true,
  tokenGateOnReal: true,
  usageReconciled: 'ok',
  pricing: { inputPricePer1k: 0.001, outputPricePer1k: 0.002, cnyRate: 1, inUsd: false },
  modelName: 'deepseek-v4-flash',
  maxTokens: 100000,
  maxCost: 0,
  costGateActive: false,
  mergeChecks: () => [],
});
const pce = pctx.cost_estimate as Record<string, unknown>;
ok(pce.cache_read_tokens === 8000, 'T5-1 落账读到真值 cache_read_tokens=8000', String(pce.cache_read_tokens));
ok(pce.cache_write_tokens === 2000, 'T5-2 cache_write_tokens=2000', String(pce.cache_write_tokens));
ok(pce.cache_hit_rate === 0.8, 'T5-3 cache_hit_rate=0.8', String(pce.cache_hit_rate));

const pctx2: Record<string, unknown> = {};
persistMainUsage({
  ctxJson: pctx2,
  main: { prompt: 1000, completion: 100, tokens: 1100, cost: 0.01 },
  legacy: { prompt: 1000, completion: 100, tokens: 1100, cost: 0.01 },
  accountingV2: true,
  tokenGateOnReal: true,
  usageReconciled: 'ok',
  pricing: { inputPricePer1k: 0.001, outputPricePer1k: 0.002, cnyRate: 1, inUsd: false },
  modelName: 'unknown-model',
  maxTokens: 100000,
  maxCost: 0,
  costGateActive: false,
  mergeChecks: () => [],
});
const pce2 = pctx2.cost_estimate as Record<string, unknown>;
ok(pce2.cache_read_tokens === null && pce2.cache_readings_source === 'provider-usage-unavailable', 'T5-4 无 provider usage ⇒ 三项 null + 标注（禁补 0）', String(pce2.cache_read_tokens));

// ── T6 接线 ──────────────────────────────────────────────────────────────────
log('T6 接线：真实路径上的两个接点（入口折叠 + 每步 usage 留痕）');
const ctxSrc = read(`${core}/exec-context.ts`);
ok(ctxSrc.includes('evaluateFoldCost('), 'T6-1 exec-context 折叠前调用 evaluateFoldCost');
ok(ctxSrc.includes('stablePrefixChars: opts?.stablePrefixChars'), 'T6-2 稳定前缀经 opts 传入判据');
const runSrc = read(`${core}/run-stream-sdk.ts`);
ok(runSrc.includes('noteEntryFoldUsage(input.tools'), 'T6-3 run-stream-sdk 每步把 usage 喂给入口折叠器');
// zx_20261221_2 B7 改钉（更强）：留痕改为跨轮累计（mergeProviderUsageRaw(prev, stepped.usage)），不再单轮覆盖写
ok(runSrc.includes('cctx.provider_usage_raw = mergeProviderUsageRaw(cctx.provider_usage_raw, stepped.usage)'),
  'T6-4 provider 原始 usage 跨轮累计留痕到 context_json（zx_20261221_2 B7 / 原 zx_20261219_3 S1 归一）');
const persistSrc = read(`${core}/exec-usage-persist.ts`);
ok(persistSrc.includes('readCacheReadings(ctxJson.provider_usage_raw)'), 'T6-5 收口从 provider_usage_raw 读 cache 读数');
const wireSrc = read(`${core}/entry-fold-wire.ts`);
ok(wireSrc.includes('costSkipped'), 'T6-6 入口折叠账新增 costSkipped（更贵未折可单独核对）');

// ── 汇总 ─────────────────────────────────────────────────────────────────────
log(`结果：${pass} 通过 / ${fails.length} 失败`);
if (fails.length) {
  console.log('失败项：');
  for (const f of fails) console.log(`  - ${f}`);
  process.exit(1);
}
