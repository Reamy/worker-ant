/**
 * zx_20261219_3 S5 受控复跑 —— 成本与缓存上屏 + 收口口径。
 *
 * 判据（忠实于方案 zx_20261219_3 §S5）：
 *   A buildCostCacheView / formatCostCacheLine 两侧：
 *      - 有读数：命中 tokens/率、推理输出、截断步数、估算节省（CNY）行文案精确；
 *      - 全 null ⇒ available:false +「输入缓存读数不可得」（不出现百分比/节省）；
 *      - 缺缓存价 ⇒ savedCostCny=null 且行无「省」；truncated=0 ⇒ 行无截断；
 *      - 只有 step_models 缓存读数 ⇒ 命中率由 cached/prompt 派生；
 *      - USD（cny_rate）折算入估算节省；cached=0 真实零命中仍 available；
 *      - 坏 JSON/null/非对象输入 ⇒ 不抛、不可得视图。
 *   B buildCostCacheViewFromTaskContext：读 cost_estimate + step_models.steps 聚合。
 *   C stepModelCheckLine：
 *      - 有缓存读数/截断步时追加「；缓存命中 X/Y（Z%）；输出截断 N 步」；
 *      - 旧记录（无这些字段）⇒ 旧行逐字不变。
 *   D 静态：TaskContextLedger 引 formatCostCacheLine 且有 data-cost-cache-line；无新增 Section/Card；无裸十六进制色；
 *      TaskDetailPage 传入 buildCostCacheViewFromTaskContext(ctx)；ModelsPage 未强改（优先一屏清晰）。
 * 纪律：断言文案不含失败字形；不写网；不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildCostCacheView, buildCostCacheViewFromTaskContext, formatCostCacheLine, type CostCacheView,
} from '../apps/worker-ant-desktop/src/main/core/cost-cache-view.js';
import { stepModelCheckLine } from '../apps/worker-ant-desktop/src/main/core/step-model-router.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0; let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

async function main(): Promise<void> {
  console.log('\n【A】cost-cache-view 纯函数');
  {
    const ctx = {
      cost_estimate: {
        inputTokens: 1_000_000, outputTokens: 1_000,
        cache_read_tokens: 600_000, cache_write_tokens: 400_000, cache_hit_rate: 0.6,
        inputPricePer1k: 0.002, cache_read_price_per_1k: 0.00004, currency: 'CNY',
      },
      step_models: { steps: [{ reasoningTokens: 500, outputTruncated: true }, { reasoningTokens: 500 }] },
    };
    const v = buildCostCacheViewFromTaskContext(ctx);
    eq(v.available, true, 'A-1 available=true');
    eq(v.cacheReadTokens, 600000, 'A-2 cacheReadTokens=600000');
    eq(v.cacheHitRate, 0.6, 'A-3 cacheHitRate=0.6');
    eq(v.reasoningTokens, 1000, 'A-4 reasoningTokens=1000（跨步聚合）');
    eq(v.truncatedSteps, 1, 'A-5 truncatedSteps=1');
    eq(v.savedCostCny, 1.176, 'A-6 savedCostCny=600×0.00196=1.176');
    eq(v.line, '输入缓存命中 600.0K/1.00M（60.0%） · 推理输出 1.0K · 输出截断 1 步 · 缓存估算省 ¥1.1760', 'A-7 行文案精确');
    eq(formatCostCacheLine(v), v.line, 'A-8 line 与 formatCostCacheLine 同源');
  }
  {
    const v = buildCostCacheView({});
    eq(v.available, false, 'A-9 全空 ⇒ available=false');
    eq(v.line, '输入缓存读数不可得', 'A-10 行文案「输入缓存读数不可得」');
    ok(!v.line.includes('%') && !v.line.includes('省'), 'A-11 不出现百分比/节省');
    eq(v.savedCostCny, null, 'A-12 savedCostCny=null');
    const bad = buildCostCacheViewFromTaskContext('{not-json');
    ok(JSON.stringify([bad.available, bad.line]) === JSON.stringify([false, '输入缓存读数不可得']), 'A-13 坏 JSON ⇒ 不可得视图不抛');
    const nil = buildCostCacheViewFromTaskContext(null);
    eq(nil.available, false, 'A-14 null ⇒ 不可得');
  }
  {
    const v = buildCostCacheView({
      costEstimate: { inputTokens: 1000, cache_read_tokens: 800, cache_hit_rate: 0.8, inputPricePer1k: 0.002 },
    });
    eq(v.savedCostCny, null, 'A-15 缺缓存价 ⇒ savedCostCny=null');
    ok(!v.line.includes('省'), 'A-16 缺缓存价行无「省」');
    ok(v.line.includes('输入缓存命中 800/1.0K（80.0%）'), 'A-17 命中行在', v.line);
    const v0 = buildCostCacheView({ costEstimate: { inputTokens: 1000, cache_read_tokens: 800, cache_hit_rate: 0.8 }, stepModels: { steps: [{ outputTruncated: false }] } });
    eq(v0.truncatedSteps, 0, 'A-18 steps 存在且无截断 ⇒ truncatedSteps=0');
    ok(!v0.line.includes('输出截断'), 'A-19 truncated=0 不印截断');
  }
  {
    // 仅 step_models 有缓存读数 ⇒ 派生 hitRate
    const v = buildCostCacheView({ stepModels: { steps: [{ promptTokens: 1000, cacheReadTokens: 600 }, { promptTokens: 1000, cacheReadTokens: 200 }] } });
    eq(v.cacheReadTokens, 800, 'A-20 step 聚合 cacheRead=800');
    eq(v.promptTokens, 2000, 'A-21 step 聚合 prompt=2000');
    eq(v.cacheHitRate, 0.4, 'A-22 派生 hitRate=0.4');
    ok(v.line.startsWith('输入缓存命中 800/2.0K（40.0%）'), 'A-23 派生文案在', v.line);
  }
  {
    // USD cny_rate 折算
    const v = buildCostCacheView({ costEstimate: { inputTokens: 1000, cache_read_tokens: 1000, cache_hit_rate: 1, inputPricePer1k: 0.002, cache_read_price_per_1k: 0.00004, cny_rate: 7.2 } });
    eq(v.savedCostCny, Math.round((1000 / 1000) * (0.002 - 0.00004) * 7.2 * 1_000_000) / 1_000_000, 'A-24 USD 按 cny_rate 折算节省');
    const z = buildCostCacheView({ costEstimate: { inputTokens: 1000, cache_read_tokens: 0, cache_hit_rate: 0 } });
    eq(z.available, true, 'A-25 cached=0 真实零命中 ⇒ available=true');
    ok(z.line.includes('输入缓存命中 0/1.0K（0.0%）'), 'A-26 零命中如实显示 0', z.line);
  }

  console.log('\n【B】stepModelCheckLine 收口行');
  {
    const db = new DatabaseSync(':memory:') as unknown as import('better-sqlite3').Database;
    db.exec("CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}')");
    const ins = (id: string, steps: unknown[]) => {
      db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run(id, JSON.stringify({
        step_models: { at: 't', flashModel: null, tiers: 2, steps },
      }));
    };
    ins('t-cache', [
      { step: 1, attempt: 1, tier: 'pro', model: 'deepseek-v4-flash', reason: 'hard_default', fellBack: false, upgraded: false, promptTokens: 278, completionTokens: 4, cost: 0.000337, at: 't' },
      { step: 2, attempt: 1, tier: 'pro', model: 'deepseek-v4-flash', reason: 'mechanical', fellBack: false, upgraded: false, promptTokens: 300, completionTokens: 5, cost: 0.0002, cacheReadTokens: 150, outputTruncated: true, at: 't' },
    ]);
    const line = stepModelCheckLine(db, 't-cache');
    ok(!!line && line.includes('；缓存命中 150/578（26.0%）；输出截断 1 步）'), 'B-1 有读数追加缓存命中与截断', line ?? 'null');
    ins('t-old', [
      { step: 1, attempt: 1, tier: 'pro', model: 'deepseek-v4-flash', reason: 'hard_default', fellBack: false, upgraded: false, promptTokens: 100, completionTokens: 10, cost: 0.001, at: 't' },
    ]);
    const oldLine = stepModelCheckLine(db, 't-old');
    eq(oldLine, '[INFO] 步级模型：flash 1 / pro 0（模型 1 种；重试升档 0 步；步成本合计 ¥0.001000）', 'B-2 旧记录（无缓存/截断）⇒ 旧行逐字不变');
    db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t-none', '{}');
    eq(stepModelCheckLine(db, 't-none'), null, 'B-3 无步级记录 ⇒ null（不编）');
  }

  console.log('\n【C】静态接线');
  {
    const ledger = strip(read('apps/worker-ant-desktop/renderer/src/components/task/TaskContextLedger.tsx'));
    ok(ledger.includes("text-ink-mute mt-1\" data-cost-cache-line=\"\">{formatCostCacheLine(costCache)}"), 'C-1 TaskContextLedger 渲染 data-cost-cache-line 一行');
    ok(ledger.includes('formatCostCacheLine') && ledger.includes('CostCacheView'), 'C-2 引入纯函数真源（不手拼文案）');
    const added = ledger.slice(ledger.indexOf('data-cost-cache-line') - 120, ledger.indexOf('data-cost-cache-line') + 120);
    ok(!/rounded-card|Section/.test(added), 'C-3 一行摘要不新增卡片/Section');
    const detail = strip(read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'));
    ok(detail.includes('costCache={buildCostCacheViewFromTaskContext(ctx)}'), 'C-4 TaskDetailPage 传入派生视图');
    const viewSrc = strip(read('apps/worker-ant-desktop/src/main/core/cost-cache-view.ts'));
    ok(!/#[0-9a-fA-F]{3,6}\b/.test(viewSrc), 'C-5 cost-cache-view 无裸十六进制色');
    ok(viewSrc.includes('export function formatCostCacheLine') && viewSrc.includes('export function buildCostCacheViewFromTaskContext'), 'C-6 纯函数导出面完整');
  }

  console.log(`\n[rr_zx_20261219_3_s5] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
