/**
 * rr_zx_20261204_11_d1 —— 批次 D「容量清理」的受控回归。
 *
 * 方案：`plans/improve/zx_20261204_11.md` §二 批次 D。
 * 基线（B5）：设置页容量卡只有「刷新」，计划 B6 的「清理」未做；上限亦不可配置。
 *
 * 本套件守四件事：
 *   A 清理只抹正文：liveRows→0、usedBytes→0、rows 不变、evictedRows 增加；
 *   B 句柄仍可解释：再取回 ⇒ evicted=true、text 为空（不假装可取回）；
 *   C 幂等 / 再写：再清一次 0；清理后新落盘仍可用；坏库不抛；
 *   D 接线：IPC 在册、preload/类型暴露、设置页按钮走确认且按 liveRows 禁用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CONTEXT_PAYLOAD_DDL,
  clearContextPayloadBodies,
  contextPayloadUsage,
  retrieveContextPayload,
  storeContextPayload,
} from '../apps/worker-ant-desktop/src/main/core/context-payloads.js';
import { readSettingsSource } from './lib/settings-src.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const ROOT = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');

function makeDb(): any {
  const db = new DatabaseSync(':memory:') as any;
  db.exec(CONTEXT_PAYLOAD_DDL);
  return db;
}

// ── A/B 清理语义 ──────────────────────────────────────────────────────
function groupAB(): void {
  console.log('\n=== A/B 清理只抹正文、句柄仍可解释 ===');
  const db = makeDb();
  const a = storeContextPayload(db, { text: 'first payload 一', projectId: 'p1' })!;
  const b = storeContextPayload(db, { text: 'second payload 二', projectId: 'p1' })!;
  ok(Boolean(a?.handle && b?.handle), 'A1 两条原文已落盘');
  const before = contextPayloadUsage(db);
  eq([before.liveRows, before.rows, before.evictedRows], [2, 2, 0], 'A2 清理前 live=2 / rows=2 / evicted=0');

  const cleared = clearContextPayloadBodies(db);
  eq(cleared, 2, 'A3 清理返回清掉的条数');
  const after = contextPayloadUsage(db);
  eq([after.liveRows, after.rows, after.evictedRows], [0, 2, 2], 'A4 live=0 / rows 不变 / evicted=2');
  eq(after.usedBytes, 0, 'A5 usedBytes=0');

  const r = retrieveContextPayload(db, a.handle);
  eq([r.ok, r.evicted, r.text], [false, true, ''], 'B1 已清理 ⇒ evicted=true、text 为空');
  ok(!r.ok, 'B2 不给「看着像原文」的坏副本');
}

// ── C 幂等 / 再写 / 坏库 ──────────────────────────────────────────────
function groupC(): void {
  console.log('\n=== C 幂等 / 清理后仍可写 / 坏库不抛 ===');
  const db = makeDb();
  storeContextPayload(db, { text: 'one' });
  eq(clearContextPayloadBodies(db), 1, 'C1 首次清理 1 条');
  eq(clearContextPayloadBodies(db), 0, 'C2 再清一次 0 条（幂等）');
  const c = storeContextPayload(db, { text: 'after clear 三' });
  ok(Boolean(c?.handle), 'C3 清理后新落盘仍可用');
  eq(contextPayloadUsage(db).liveRows, 1, 'C4 新落盘计入 liveRows');
  const bad = { prepare: () => { throw new Error('boom'); } } as any;
  eq(clearContextPayloadBodies(bad), 0, 'C5 坏库 ⇒ 0（不抛）');
}

// ── D 接线 ────────────────────────────────────────────────────────────
function groupD(): void {
  console.log('\n=== D 接线：IPC / preload / 设置页 ===');
  const ipc = read('apps/worker-ant-desktop/src/main/ipc/context-payloads.ipc.ts');
  ok(ipc.includes("'context:payloadClear'"), 'D1 main 注册 context:payloadClear');
  ok(ipc.includes('clearContextPayloadBodies(pdb)'), 'D2 handler 调 core 真实现');

  const preload = read('apps/worker-ant-desktop/src/preload/index.ts');
  ok(preload.includes('clearContextPayloads:') && preload.includes("ipcRenderer.invoke('context:payloadClear')"), 'D3 preload 暴露清理口');
  const types = read('apps/worker-ant-desktop/src/preload/types.ts');
  ok(types.includes('clearContextPayloads(): Promise<{ cleared: number }>'), 'D4 preload 类型在册');
  const dts = read('apps/worker-ant-desktop/renderer/src/types/electron.d.ts');
  ok(dts.includes('clearContextPayloads(): Promise<{ cleared: number }>'), 'D5 renderer 类型在册');

  const page = readSettingsSource(ROOT);
  ok(page.includes('async function clearPayloads()'), 'D6 设置页有清理处理器');
  ok(page.includes('await confirmDialog('), 'D7 清理走确认框');
  ok(page.includes('clearContextPayloads()'), 'D8 处理器真调 preload');
  ok(page.includes('payloadUsage.liveRows === 0'), 'D9 没有可清正文时禁用按钮');
  ok(page.includes('await loadPayloadUsage()'), 'D10 清理后刷新容量（回执与数字同源）');
}

groupAB();
groupC();
groupD();
console.log(`\n[rr_zx_20261204_11_d1] ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
