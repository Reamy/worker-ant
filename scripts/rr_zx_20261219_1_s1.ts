/**
 * zx_20261219_1 S1 受控复跑 —— 广告点击统计修复与周期补报。
 *
 * 判据（忠实于方案 zx_20261219_1 §S1）：
 *   A 真因与接线（静态，按语句形状不按行号）：
 *     1) `ads:open` 在记录 click 之后立即调用 `maybeFlush()`（此前缺失 ⇒ 点完关应用即丢）；
 *     2) `ads:tick` 在档位/开关 early return **之前**检查待报事件并补报（停用/换档/断网后仍有周期重试）；
 *     3) `ads:dismiss` 仍 flush；`maybeFlush` 仍有 `flushInFlight` 防重入保护；
 *     4) `ads.ipc.ts` 引用了 `undeliveredAdEvents`（待报判据来自 ad-store 真源）。
 *   B 行为正反标本（内存库 + 假 fetch）：
 *     仅一条 click 未报（无 impression）⇒ flush 成功上报 kind='click' 且置 reported_at；
 *     请求体只含白名单五字段；失败（503 / 抛错）保留待报并可重试成功；无待报时不发请求。
 *   C 口径：本地事件表白名单字段与 worker click 合法性未漂。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ensureAdEventsTable,
  recordLocalAdEvent,
  undeliveredAdEvents,
  markAdEventsReported,
} from '../apps/worker-ant-desktop/src/main/core/ads/ad-store.js';
import { flushAdEvents } from '../apps/worker-ant-desktop/src/main/core/ads/ad-feed.js';
import { validateAdEventBatch } from '../site/_worker.js';

type AnyDb = import('better-sqlite3').Database;

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const NOW = Date.parse('2026-12-19T08:00:00.000Z');

const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, status TEXT DEFAULT 'pending', title TEXT DEFAULT '', description TEXT DEFAULT '', acceptance_criteria TEXT DEFAULT '', context_json TEXT DEFAULT '{}', created_at TEXT, updated_at TEXT);
`;

function mkDb(): AnyDb {
  const db = new DatabaseSync(':memory:') as unknown as AnyDb;
  db.exec(SCHEMA);
  ensureAdEventsTable(db);
  return db;
}

/** 去掉注释后的源码（避免注释里的字样骗过静态断言）。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

async function main(): Promise<void> {
  const ipcSrc = stripComments(read('apps/worker-ant-desktop/src/main/ipc/ads.ipc.ts'));

  console.log('\n【A】真因与接线（静态）');
  {
    const openStart = ipcSrc.indexOf("ipcMain.handle('ads:open'");
    const openEnd = ipcSrc.indexOf("ipcMain.handle('ads:dismiss'");
    const openBlock = openStart >= 0 && openEnd > openStart ? ipcSrc.slice(openStart, openEnd) : '';
    const recIdx = openBlock.indexOf("kind: 'click'");
    const flushIdx = openBlock.indexOf('maybeFlush()');
    ok(openBlock.length > 0, 'A-1 定位到 ads:open 处理块');
    ok(recIdx >= 0 && flushIdx > recIdx, 'A-2 ads:open 在记录 click 之后立即调用 maybeFlush()', `record@${recIdx} flush@${flushIdx}`);
    ok(!openBlock.includes('setTimeout'), 'A-3 点击上报不依赖延时/定时器（即时触发）');
  }
  {
    const tickStart = ipcSrc.indexOf("ipcMain.handle('ads:tick'");
    const tickEnd = ipcSrc.indexOf("ipcMain.handle('ads:open'");
    const tickBlock = tickStart >= 0 && tickEnd > tickStart ? ipcSrc.slice(tickStart, tickEnd) : '';
    const pendingIdx = tickBlock.indexOf('undeliveredAdEvents(adDb, 1)');
    const tierIdx = tickBlock.indexOf("resolveLicenseTier(licDb)");
    const flushIdx = tickBlock.indexOf('maybeFlush()', pendingIdx >= 0 ? pendingIdx : 0);
    ok(tickBlock.length > 0, 'A-4 定位到 ads:tick 处理块');
    ok(pendingIdx >= 0, 'A-5 ads:tick 检查本地待报事件（undeliveredAdEvents）');
    ok(tierIdx > pendingIdx && pendingIdx >= 0, 'A-6 待报检查位于档位 early return 之前（换档/停用也能补报）', `pending@${pendingIdx} tier@${tierIdx}`);
    ok(flushIdx > pendingIdx && pendingIdx >= 0, 'A-7 待报存在时调用 maybeFlush()');
  }
  {
    const dismissStart = ipcSrc.indexOf("ipcMain.handle('ads:dismiss'");
    const stateStart = ipcSrc.indexOf("ipcMain.handle('ads:getState'");
    const dismissBlock = dismissStart >= 0 && stateStart > dismissStart ? ipcSrc.slice(dismissStart, stateStart) : '';
    const recIdx = dismissBlock.indexOf("kind: 'dismiss'");
    const flushIdx = dismissBlock.indexOf('maybeFlush()');
    ok(recIdx >= 0 && flushIdx > recIdx, 'A-8 ads:dismiss 仍记录后立即 flush');
    ok(/flushInFlight\s*=\s*true/.test(ipcSrc) && /if\s*\(\s*flushInFlight\s*\)\s*return/.test(ipcSrc), 'A-9 maybeFlush 保留 flushInFlight 防重入保护');
    ok(ipcSrc.includes('undeliveredAdEvents'), 'A-10 ads.ipc 引用 ad-store 的 undeliveredAdEvents 真源');
    ok(!/readFileSync|fs\./.test(ipcSrc), 'A-11 不引入本地文件旁路（仍走 DB + HTTP）');
  }

  console.log('\n【B】行为正反标本');
  {
    const db = mkDb();
    recordLocalAdEvent(db as never, { campaignId: 'ad_click_only', surface: 'idle_card', kind: 'click', atMs: NOW });
    eq(undeliveredAdEvents(db as never, 50).length, 1, 'B-1 仅一条 click 进待报队列');
    const calls: Array<{ url: string; method: string; body: { events: Array<Record<string, unknown>> } }> = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), method: String(init?.method ?? 'GET'), body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response(JSON.stringify({ data: { accepted: 1, ignored: 0, invalid: 0 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await flushAdEvents(db as never, { nowMs: NOW + 1000, fetchImpl: f, eventsUrl: 'https://collect.test/api/ads/events' });
    ok(r.ok === true && r.reported === 1, 'B-2 仅 click 也能成功上报（不依赖 impression 触发）', JSON.stringify(r));
    ok(calls.length === 1 && calls[0]!.method === 'POST' && calls[0]!.url === 'https://collect.test/api/ads/events', 'B-3 POST 到静态事件端点');
    const evs = calls[0]!.body.events;
    ok(evs.length === 1 && evs[0]!.kind === 'click' && evs[0]!.campaign_id === 'ad_click_only' && evs[0]!.surface === 'idle_card',
      'B-4 上报载荷为 click + campaign + surface');
    ok(evs.every((e) => Object.keys(e).sort().join(',') === 'campaign_id,event_id,kind,occurred_at,surface'),
      'B-5 只发白名单五字段');
    eq(undeliveredAdEvents(db as never, 50).length, 0, 'B-6 成功后待报归零');

    const wv = validateAdEventBatch(evs, NOW + 2000);
    ok(wv.valid.length === 1 && wv.invalid === 0, 'C-1 worker 校验器接受该 click 载荷');
  }
  {
    const db = mkDb();
    recordLocalAdEvent(db as never, { campaignId: 'ad_retry', surface: 'idle_card', kind: 'click', atMs: NOW });
    const f503 = (async () => new Response(JSON.stringify({ error: { code: 'ADS_DB_UNBOUND' } }), { status: 503 })) as unknown as typeof fetch;
    const r1 = await flushAdEvents(db as never, { nowMs: NOW + 1000, fetchImpl: f503, eventsUrl: 'https://collect.test/api/ads/events' });
    ok(r1.ok === false && r1.reported === 0, 'B-7 503 上报失败如实返回');
    eq(undeliveredAdEvents(db as never, 50).length, 1, 'B-8 503 后事件保留待报');
    const fThrow = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    const r2 = await flushAdEvents(db as never, { nowMs: NOW + 2000, fetchImpl: fThrow, eventsUrl: 'https://collect.test/api/ads/events' });
    ok(r2.ok === false && r2.reported === 0 && undeliveredAdEvents(db as never, 50).length === 1, 'B-9 网络抛错不抛给调用方且保留待报');
    const fOk = (async () => new Response(JSON.stringify({ data: { accepted: 1 } }), { status: 200 })) as unknown as typeof fetch;
    const r3 = await flushAdEvents(db as never, { nowMs: NOW + 3000, fetchImpl: fOk, eventsUrl: 'https://collect.test/api/ads/events' });
    ok(r3.ok === true && r3.reported === 1 && undeliveredAdEvents(db as never, 50).length === 0, 'B-10 下次 tick 重试成功并清零');
  }
  {
    const db = mkDb();
    let called = 0;
    const f = (async () => { called++; return new Response('{}', { status: 200 }); }) as unknown as typeof fetch;
    const r = await flushAdEvents(db as never, { nowMs: NOW, fetchImpl: f, eventsUrl: 'https://collect.test/api/ads/events' });
    ok(r.ok === true && r.reported === 0 && called === 0, 'B-11 无待报事件时不发网络请求');
    // markAdEventsReported 保持幂等/只更新未报行
    recordLocalAdEvent(db as never, { campaignId: 'ad_idem', surface: 'idle_card', kind: 'impression', atMs: NOW });
    const ev = undeliveredAdEvents(db as never, 50)[0]!;
    eq(markAdEventsReported(db as never, [ev.event_id], NOW + 10), 1, 'B-12 标记已报改动 1 行');
    eq(markAdEventsReported(db as never, [ev.event_id], NOW + 20), 0, 'B-13 重复标记改动 0 行（幂等）');
  }

  console.log(`\n[rr_zx_20261219_1_s1] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
