/**
 * zx_20261218_15 S3 受控复跑 —— 统一匿名事件端点（site/_worker.js） + 桌面静态上报。
 *
 * 判据：
 *   W Worker：合法批量 accepted / 重复 ignored / 非法 invalid；未绑 D1 503 ADS_DB_UNBOUND；
 *     批量 >50 400；坏 JSON 400；过大 413；GET 405；OPTIONS 204；非 API 路径走 ASSETS；
 *     validateAdEventBatch 纯函数两侧标本；只写五要素（不读用户数据）。
 *   E 桌面上报：静态端点成功置 reported_at、只发五字段白名单、无 HMAC 头；设置 ads.events_url 覆盖；
 *     静态失败且有 ANS 凭据回退 ANS；静态失败无 ANS 时保留待报（通过非凭证场景说明）；pull 成功后顺手 flush。
 *   K 静态：_worker.js/_routes.json/_headers/URL 常量/文档接线。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import worker, {
  ADS_EVENTS_MAX_BATCH,
  ADS_EVENTS_MAX_BODY_BYTES,
  ADS_EVENTS_PATH,
  handleAdsEventRequest,
  validateAdEventBatch,
} from '../site/_worker.js';
import {
  ADS_STATIC_SETTING_KEYS,
  DEFAULT_AD_EVENTS_URL,
  flushAdEvents,
  refreshAdFeed,
  resetAdFeedMemoryCache,
} from '../apps/worker-ant-desktop/src/main/core/ads/ad-feed.js';
import {
  ensureAdEventsTable,
  recordLocalAdEvent,
  undeliveredAdEvents,
} from '../apps/worker-ant-desktop/src/main/core/ads/ad-store.js';

type AnyDb = import('better-sqlite3').Database;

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
const NOW = Date.parse('2026-12-18T12:00:00.000Z');

function mkMockD1() {
  const rows = new Map<string, Record<string, unknown>>();
  const bound: Array<Record<string, unknown>> = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return { sql, args };
        },
      };
    },
    async batch(stmts: Array<{ sql: string; args: unknown[] }>) {
      const results: Array<{ meta: { changes: number } }> = [];
      for (const s of stmts) {
        const [eventId, campaignId, surface, kind, occurredAt] = s.args as string[];
        bound.push({ event_id: eventId, campaign_id: campaignId, surface, kind, occurred_at: occurredAt, sql: s.sql });
        if (!rows.has(eventId)) {
          rows.set(eventId, { event_id: eventId, campaign_id: campaignId, surface, kind, occurred_at: occurredAt });
          results.push({ meta: { changes: 1 } });
        } else {
          results.push({ meta: { changes: 0 } });
        }
      }
      return results;
    },
  };
  return { db, rows, bound, env: { ADS_DB: db } };
}
const post = (body: unknown, env: Record<string, unknown>, headers: Record<string, string> = {}) =>
  worker.fetch(new Request('https://workerant.cn' + ADS_EVENTS_PATH, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
  }), env);
// zx_20261218_16：判据不得依赖真实墙钟——相对固定的 NOW 取过去时刻（原实现用 Date.now()，在 12:00Z 之后会使合法样本被 NOW+5min 判非法）。
const REAL_PAST = new Date(NOW - 60_000).toISOString();
const ev = (over: Record<string, unknown> = {}) => ({
  event_id: 'e1', campaign_id: 'c1', surface: 'idle_card', kind: 'impression', occurred_at: REAL_PAST, ...over,
});

async function main(): Promise<void> {
  console.log('\n【W】Worker 端点');
  const v = validateAdEventBatch([ev(), ev({ event_id: 'e2', kind: 'click' }), ev({ event_id: 'bad', kind: 'view' }), ev({ event_id: 'future', occurred_at: '2030-01-01T00:00:00Z' }), 'x'], NOW);
  ok(v.valid.length === 2 && v.invalid === 3, 'W-1 纯校验：2 合法 / 3 非法（枚举/未来时间/非对象）');
  ok(v.valid[0]!.occurred_at === REAL_PAST, 'W-2 合法时间归一 ISO');

  const mock = mkMockD1();
  let res = await post({ events: [ev(), ev(), ev({ event_id: 'e2', kind: 'click' })] }, mock.env);
  ok(res.status === 200, 'W-3 合法批量 200');
  let j = (await res.json()) as { data: { accepted: number; ignored: number; invalid: number } };
  ok(j.data.accepted === 2 && j.data.ignored === 1 && j.data.invalid === 0, 'W-4 accepted=2 / 重复 event_id ignored=1 / invalid=0', JSON.stringify(j));
  ok(mock.rows.size === 2, 'W-5 只落入了 2 条唯一事件');
  ok(mock.bound.every((b) => Object.keys(b).filter((k) => k !== 'sql').sort().join(',') === 'campaign_id,event_id,kind,occurred_at,surface'),
    'W-6 只绑定白名单五字段（无 IP/UA/用户数据）');
  res = await post({ events: [ev({ event_id: 'e3', surface: 'idle_card', kind: 'click' })] }, mock.env);
  j = (await res.json()) as { data: { accepted: number; ignored: number; invalid: number } };
  ok(res.status === 200 && j.data.accepted === 1, 'W-7 新事件再入 1 条');
  // 未绑定 D1 ⇒ 503，且带明确 error code
  res = await post({ events: [ev({ event_id: 'unbound1' })] }, {});
  const unb = (await res.json()) as { error?: { code?: string; message?: string } };
  ok(res.status === 503 && unb.error?.code === 'ADS_DB_UNBOUND', 'W-8 未绑定 D1 ⇒ 503 ADS_DB_UNBOUND', JSON.stringify(unb));
  // 非法批量 / 坏 JSON / 过大 / 方法
  const many = Array.from({ length: ADS_EVENTS_MAX_BATCH + 1 }, (_, i) => ev({ event_id: `m-${i}` }));
  res = await post({ events: many }, mock.env);
  eq(res.status, 400, 'W-9 批量 >50 ⇒ 400');
  res = await post('{bad', mock.env);
  eq(res.status, 400, 'W-10 坏 JSON ⇒ 400');
  res = await post('{}', mock.env);
  eq(res.status, 400, 'W-11 缺 events 数组 ⇒ 400');
  res = await post(JSON.stringify({ events: [ev()] }).padEnd(ADS_EVENTS_MAX_BODY_BYTES + 10, ' '), mock.env);
  eq(res.status, 413, 'W-12 请求体过大 ⇒ 413');
  res = await worker.fetch(new Request('https://workerant.cn' + ADS_EVENTS_PATH, { method: 'GET' }), mock.env);
  ok(res.status === 405 && res.headers.get('allow')?.includes('POST'), 'W-13 GET ⇒ 405 + Allow');
  res = await worker.fetch(new Request('https://workerant.cn' + ADS_EVENTS_PATH, { method: 'OPTIONS' }), mock.env);
  eq(res.status, 204, 'W-14 OPTIONS ⇒ 204');
  // 全非法事件（无 D1 也直接 200 invalid 计数；不写库）
  res = await post({ events: [ev({ event_id: 'x', kind: 'bad' })] }, {});
  j = (await res.json()) as { data: { accepted: number; ignored: number; invalid: number } };
  ok(res.status === 200 && j.data.invalid === 1 && j.data.accepted === 0, 'W-15 全非法批次如实返 invalid=1（不写库）');
  // 非 API 路径走 ASSETS
  let assetCalled = false;
  res = await handleAdsEventRequest(new Request('https://workerant.cn/index.html'), { ASSETS: { fetch: async () => { assetCalled = true; return new Response('asset', { status: 200 }); } } });
  ok(assetCalled && res.status === 200, 'W-16 非 /api/ads/events 交回 ASSETS');
  // D1 抛错 ⇒ 500 ADS_STORE_FAILED（不谎报成功）
  res = await post({ events: [ev({ event_id: 'boom1' })] }, { ADS_DB: { prepare: () => ({ bind: () => ({}) }), batch: async () => { throw new Error('d1 down'); } } });
  ok(res.status === 500 && (await res.text()).includes('ADS_STORE_FAILED'), 'W-17 D1 失败 ⇒ 500 ADS_STORE_FAILED');

  console.log('\n【E】桌面静态上报与回退');
  const SCHEMA = `
  CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
  CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, status TEXT DEFAULT 'pending', title TEXT DEFAULT '', description TEXT DEFAULT '', acceptance_criteria TEXT DEFAULT '', context_json TEXT DEFAULT '{}', created_at TEXT, updated_at TEXT);
  `;
  const mkDb = (): AnyDb => { const d = new DatabaseSync(':memory:') as unknown as AnyDb; d.exec(SCHEMA); ensureAdEventsTable(d); return d; };
  {
    const db = mkDb();
    recordLocalAdEvent(db as never, { campaignId: 'c1', surface: 'idle_card', kind: 'impression', atMs: NOW });
    recordLocalAdEvent(db as never, { campaignId: 'c1', surface: 'idle_card', kind: 'click', atMs: NOW + 1 });
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), method: String(init?.method ?? 'GET'), headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? init.body : undefined });
      return new Response(JSON.stringify({ data: { accepted: 2, ignored: 0, invalid: 0 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await flushAdEvents(db as never, { nowMs: NOW + 10, fetchImpl: f, eventsUrl: 'https://collect.test/api/ads/events' });
    ok(r.ok === true && r.reported === 2, 'E-1 静态端点上报成功计 2 条');
    ok(calls.length === 1 && calls[0]!.url === 'https://collect.test/api/ads/events' && calls[0]!.method === 'POST', 'E-2 请求打到静态端点且为 POST');
    const h = calls[0]!.headers;
    ok(!('x-api-key' in h) && !('x-signature' in h) && !('x-timestamp' in h) && (h['content-type'] ?? h['Content-Type']) === 'application/json',
      'E-3 静态上报不带 HMAC 凭据头', JSON.stringify(Object.keys(h)));
    const body = JSON.parse(calls[0]!.body || '{}') as { events: Array<Record<string, unknown>> };
    ok(body.events.length === 2 && body.events.every((e) => Object.keys(e).sort().join(',') === 'campaign_id,event_id,kind,occurred_at,surface'),
      'E-4 只发五字段白名单');
    eq(undeliveredAdEvents(db as never, 50).length, 0, 'E-5 成功后待报归零');
  }
  {
    const db = mkDb();
    recordLocalAdEvent(db as never, { campaignId: 'c1', surface: 'idle_card', kind: 'impression', atMs: NOW });
    const calls: string[] = [];
    const f = (async (url: string | URL | Request) => {
      const u = String(url); calls.push(u);
      if (u.startsWith('https://static.test/')) return new Response('down', { status: 503 });
      if (u.includes('/api/v1/ads/events')) return new Response(JSON.stringify({ data: { accepted: 1 } }), { status: 200 });
      return new Response('no', { status: 404 });
    }) as unknown as typeof fetch;
    const r = await flushAdEvents(db as never, { nowMs: NOW + 10, fetchImpl: f, eventsUrl: 'https://static.test/api/ads/events' });
    ok(r.ok === true && r.reported === 1 && calls.length === 2 && calls[1]!.includes('/api/v1/ads/events'),
      'E-6 静态端点 503 且有 ANS 凭据 ⇒ 回退 ANS 成功', calls.join(' | '));
    eq(undeliveredAdEvents(db as never, 50).length, 0, 'E-7 回退成功后待报归零');
  }
  {
    const db = mkDb();
    db.prepare("INSERT INTO wa_settings (key, value) VALUES (?, ?)").run(ADS_STATIC_SETTING_KEYS.eventsUrl, 'https://custom.test/collect');
    recordLocalAdEvent(db as never, { campaignId: 'c1', surface: 'idle_card', kind: 'dismiss', mode: 'close', atMs: NOW } as never);
    const urls: string[] = [];
    const f = (async (url: string | URL | Request) => { urls.push(String(url)); return new Response('down', { status: 500 }); }) as unknown as typeof fetch;
    const r = await flushAdEvents(db as never, { nowMs: NOW + 10, fetchImpl: f });
    ok(r.ok === false && urls.includes('https://custom.test/collect'), 'E-8 ads.events_url 设置覆盖生效');
    ok(urls.some((u) => u.includes('/api/v1/ads/events')), 'E-9 静态失败回退 ANS（本 rr 默认开发态 dev 凭据）');
    const before = urls.length;
    const r2 = await flushAdEvents(db as never, { nowMs: NOW + 20, fetchImpl: f, eventsUrl: 'https://explicit.test/e' });
    ok(r2.ok === false && urls.slice(before).includes('https://explicit.test/e'), 'E-10 显式 eventsUrl 优先于设置');
  }
  {
    // 静态失败且无有效回退响应 ⇒ 保留待报
    const db = mkDb();
    recordLocalAdEvent(db as never, { campaignId: 'c1', surface: 'idle_card', kind: 'impression', atMs: NOW });
    const f = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    const r = await flushAdEvents(db as never, { nowMs: NOW + 10, fetchImpl: f, eventsUrl: 'https://down.test/e' });
    ok(r.ok === false && r.reported === 0 && undeliveredAdEvents(db as never, 50).length === 1, 'E-11 上报失败保留待报');
  }
  {
    // refreshAdFeed 静态取源成功时顺手 flush 静态事件端点
    const db = mkDb();
    resetAdFeedMemoryCache();
    recordLocalAdEvent(db as never, { campaignId: 'c1', surface: 'idle_card', kind: 'impression', atMs: NOW - 5 });
    const calls: Array<{ url: string; method: string }> = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url); calls.push({ url: u, method: String(init?.method ?? 'GET') });
      if (u.includes('/ads.json')) return new Response(JSON.stringify({ enabled: true, campaigns: [{ id: 'c1', title: 'T', body: '', cta_label: '看', target_url: 'https://example.com', weight: 1 }] }), { status: 200 });
      if (u.includes('/api/ads/events')) return new Response(JSON.stringify({ data: { accepted: 1 } }), { status: 200 });
      return new Response('no', { status: 404 });
    }) as unknown as typeof fetch;
    const r = await refreshAdFeed(db as never, { nowMs: NOW, fetchImpl: f, force: true, feedUrls: ['https://site.test/ads.json'], eventsUrl: 'https://site.test/api/ads/events' });
    const evCall = calls.find((c) => c.url.includes('/api/ads/events') && c.method === 'POST');
    ok(r.ok === true && !!evCall, 'E-12 取源成功后顺手 POST 静态事件端点', calls.map((c) => `${c.method} ${c.url}`).join(' | '));
    eq(undeliveredAdEvents(db as never, 50).length, 0, 'E-13 顺手 flush 成功后待报归零');
  }

  console.log('\n【K】静态接线');
  const routes = JSON.parse(read('site/_routes.json')) as { include?: string[]; exclude?: string[] };
  ok(Array.isArray(routes.include) && routes.include.includes('/api/ads/*'), 'K-1 _routes.json 仅接管 /api/ads/*');
  const workerSrc = read('site/_worker.js');
  ok(workerSrc.includes("path: '/api/ads/events'") || workerSrc.includes("ADS_EVENTS_PATH = '/api/ads/events'"), 'K-2 worker 路径常量在册');
  ok(workerSrc.includes('ADS_DB_UNBOUND') && workerSrc.includes('INSERT OR IGNORE INTO ad_events'), 'K-3 worker 含未绑定错误码与幂等写库');
  ok(!/cf-connecting-ip|x-forwarded-for|user-agent|cookie/i.test(workerSrc.replace(/\/\*[\s\S]*?\*\//g, '')), 'K-4 worker 不读取 IP/UA/Cookie（隐私边界）');
  const feedSrc = read('apps/worker-ant-desktop/src/main/core/ads/ad-feed.ts');
  ok(feedSrc.includes('DEFAULT_AD_EVENTS_URL') && feedSrc.includes('resolveAdEventsUrl'), 'K-5 桌面默认静态事件端点接线');
  const doc = read('docs/ads-monetization.md');
  ok(doc.includes('site/_worker.js') && doc.includes('site/_routes.json') && doc.includes('ADS_DB'), 'K-6 文档含 Worker 与绑定指引');
  const siteReadme = read('site/README.md');
  ok(siteReadme.includes('_worker.js') && siteReadme.includes('_routes.json'), 'K-7 site/README 同步 Worker 说明');

  console.log(`\n[rr_zx_20261218_15_s3] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
