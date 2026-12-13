/**
 * rr_zx_20261204_10_c2 —— S7「原文副本容量可见」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261204_10.md` §7 S7。
 * 基线：`getContextPayloadUsage` 已在 preload 暴露，但 renderer 零调用；`PayloadUsageView` 是死类型。
 *
 * 本套件守四件事：
 *   A 设置页真的调 `getContextPayloadUsage`，并显示上限/已用/条数
 *   B 读失败显示「读不到」，不显示 0
 *   C 容量值来自 API（不写死 64 MiB），界面不出现「节省」
 *   D 有刷新入口；preload/类型声明在位
 */
import fs from 'node:fs';
import path from 'node:path';
import { contextPayloadUsage } from '../apps/worker-ant-desktop/src/main/core/context-payloads.js';
import { readSettingsSource } from './lib/settings-src.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const ROOT = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');

function main(): void {
  console.log('\n=== zx_20261204_10 S7 · 原文副本容量可见 ===');
  const settings = readSettingsSource(ROOT);
  // S1 拆分后容量卡整体下沉 `components/settings/ContextSection.tsx`，且它是该区最后一张卡。
  const contextSrc = read('apps/worker-ant-desktop/renderer/src/components/settings/ContextSection.tsx');
  const cardStart = contextSrc.indexOf('原文副本留存');
  const card = cardStart >= 0 ? contextSrc.slice(cardStart) : '';

  ok(settings.includes('getContextPayloadUsage'), 'A1 设置页调用 context:payloadUsage');
  ok(card.includes('payloadUsage.usedBytes') && card.includes('payloadUsage.capBytes'), 'A2 显示已用/上限');
  ok(card.includes('payloadUsage.liveRows') && card.includes('payloadUsage.evictedRows'), 'A3 显示句柄/已驱逐条数');
  ok(card.includes('读不到'), 'B1 读失败显示「读不到」');
  ok(card.includes('payloadUsage.ok === false'), 'B1b 读失败按 `ok:false` 判（不是只看 IPC 是否 reject）');
  ok(!/payloadUsageErr[\s\S]{0,120}\b0\b/.test(card), 'B2 读失败不补 0');
  // 真跑降级：存储不可用 ⇒ ok=false + 可读原因（不是把全零当真实用量）。
  const broken = { prepare: () => { throw new Error('boom'); }, exec: () => { throw new Error('boom'); } };
  const u = contextPayloadUsage(broken as any);
  ok(u.ok === false && u.rows === 0, 'B3 存储不可用 ⇒ ok=false（正面断言）', String(u.ok));
  ok(String(u.error ?? '').length > 0, 'B4 降级给可读原因', String(u.error ?? ''));
  ok(card.includes('payloadUsage.capBytes') && !card.includes('64 * 1024'), 'C1 上限来自 API（不写死 64 MiB）');
  ok(!/省了\s*\d+\s*%/.test(card) && !card.includes('节省'), 'C2 容量卡不出现「省了 X% / 节省」字样');
  ok(card.includes('刷新') && card.includes('loadPayloadUsage()'), 'D1 有刷新入口');
  const preload = read('apps/worker-ant-desktop/src/preload/index.ts');
  ok(preload.includes("context:payloadUsage") && preload.includes('getContextPayloadUsage'), 'D2 preload 暴露容量口');
  const dts = read('apps/worker-ant-desktop/renderer/src/types/electron.d.ts');
  ok(dts.includes('getContextPayloadUsage'), 'D3 renderer 类型声明在位');
  ok(contextSrc.includes("id={blockAnchor('context-payload')}"), 'D4 容量卡走统一卡壳（可搜索/可折叠）');

  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261204_10_c2: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
