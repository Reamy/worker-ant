/**
 * zx_20261218_15 S1 受控复跑 —— 桌面静态广告源（官网主 + GitHub 备 + 缓存/ANS 兼容 + surface/时间窗过滤）。
 *
 * 判据：
 *   U URL 常量与解析：官网主 → GitHub 备 顺序；设置覆盖为首选；cache-bust 分钟参数。
 *   S 清洗与过滤：静态可选字段（enabled/surfaces/starts_at/ends_at）同尺校验；坏值丢弃；
 *     isCampaignActiveAt 时间窗/位/坏时间串。
 *   R 取源顺序：官网成功不访 GitHub；官网失败走 GitHub 备；两者皆败（无 ANS）保留缓存；
 *     两者皆败且 ANS 已配置回退 ANS；显式 creds 走旧 ANS 路径；停投 enabled=false；`{data}` 包装兼容；
 *     大响应/非 JSON/缺 campaigns 走下一源；缓存时间窗过滤。
 *   K 静态接线：常量域名/路径、IPC 过滤接入、site 文件后续由 S2/S3 提供。
 * 纪律：断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AD_STATIC_MAX_BYTES,
  ADS_STATIC_SETTING_KEYS,
  DEFAULT_AD_EVENTS_URL,
  DEFAULT_AD_FEED_URLS,
  getCachedAdFeed,
  refreshAdFeed,
  resetAdFeedMemoryCache,
  resolveAdEventsUrl,
  resolveAdFeedUrls,
  sanitizeFeedCampaigns,
  withCacheBust,
} from '../apps/worker-ant-desktop/src/main/core/ads/ad-feed.js';
import { isCampaignActiveAt } from '../apps/worker-ant-desktop/src/main/core/ads/ad-policy.js';
import { ensureAdEventsTable, writeAdFeedCache } from '../apps/worker-ant-desktop/src/main/core/ads/ad-store.js';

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

const NOW = Date.parse('2026-12-18T12:00:00.000Z');
const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, status TEXT DEFAULT 'pending', title TEXT DEFAULT '', description TEXT DEFAULT '', acceptance_criteria TEXT DEFAULT '', context_json TEXT DEFAULT '{}', created_at TEXT, updated_at TEXT);
`;
function mkDb(): AnyDb {
  const d = new DatabaseSync(':memory:') as unknown as AnyDb;
  d.exec(SCHEMA);
  ensureAdEventsTable(d);
  return d;
}
const mkCampaign = (id: string, extra: Record<string, unknown> = {}) => ({
  id, title: `标题-${id}`, body: '一句说明', cta_label: '了解', target_url: 'https://example.com/' + id, weight: 1, ...extra,
});
const responseOf = (body: unknown, status = 200): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

console.log('\n【U】URL 常量与解析');
eq(DEFAULT_AD_FEED_URLS[0], 'https://workerant.cn/ads.json', 'U-1 官网主源 URL 正确');
eq(DEFAULT_AD_FEED_URLS[1], 'https://raw.githubusercontent.com/Reamy/worker-ant/main/site/ads.json', 'U-2 GitHub 备用 URL 正确');
eq(DEFAULT_AD_EVENTS_URL, 'https://workerant.cn/api/ads/events', 'U-3 统一事件上报端点正确');
const udb = mkDb();
eq(JSON.stringify(resolveAdFeedUrls(udb as never)), JSON.stringify([...DEFAULT_AD_FEED_URLS]), 'U-4 默认候选 = 官网 → GitHub');
udb.prepare("INSERT INTO wa_settings (key, value) VALUES (?, ?)").run(ADS_STATIC_SETTING_KEYS.feedUrl, 'https://mirror.example.com/ads.json');
const custom = resolveAdFeedUrls(udb as never);
ok(custom.length === 3 && custom[0] === 'https://mirror.example.com/ads.json' && custom[1] === DEFAULT_AD_FEED_URLS[0], 'U-5 ads.feed_url 设置覆盖为首选（其余仍为后备）');
ok(resolveAdFeedUrls(udb as never, ['https://x.example.com/a.json']).join(',') === 'https://x.example.com/a.json', 'U-6 opts.feedUrls 显式覆盖生效');
ok(resolveAdFeedUrls(udb as never, ['http://bad.test/a.json']).length === 0, 'U-7 非 https 候选被拒');
const busted = withCacheBust('https://workerant.cn/ads.json', NOW);
ok(busted.startsWith('https://workerant.cn/ads.json?') && busted.includes(`t=${Math.floor(NOW / 60_000)}`), 'U-8 cache-bust 追加分钟参数');
const busted2 = withCacheBust('https://x.example.com/a.json?x=1', NOW + 60_000);
ok(busted2.includes('x=1') && busted2.includes(`t=${Math.floor((NOW + 60_000) / 60_000)}`), 'U-9 已有查询串时追加 & 不破坏');
eq(resolveAdEventsUrl(mkDb() as never), DEFAULT_AD_EVENTS_URL, 'U-10 事件端点默认取官网常量');
const edb = mkDb();
edb.prepare("INSERT INTO wa_settings (key, value) VALUES (?, ?)").run(ADS_STATIC_SETTING_KEYS.eventsUrl, 'https://collect.example.com/e');
eq(resolveAdEventsUrl(edb as never), 'https://collect.example.com/e', 'U-11 ads.events_url 设置覆盖');
eq(resolveAdEventsUrl(edb as never, 'http://bad.example/e'), 'https://collect.example.com/e', 'U-12 非法覆盖回落设置/默认');

console.log('\n【S】静态字段清洗与活动判定');
const parsed = sanitizeFeedCampaigns([
  mkCampaign('ok', { surfaces: 'idle_card,long_task_card', starts_at: '2026-12-01T00:00:00Z', ends_at: '2027-01-01T00:00:00Z' }),
  mkCampaign('arr', { surfaces: ['idle_card'] }),
  mkCampaign('disabled', { enabled: false }),
  mkCampaign('badurl', { target_url: 'http://insecure.example' }),
  mkCampaign('badtime', { starts_at: 'not-a-date' }),
  mkCampaign('badend', { ends_at: 'nope' }),
  mkCampaign('badsurf', { surfaces: 'IDLE CARD' }),
  { id: 'notext' },
]);
ok(parsed.length === 2 && parsed[0]!.id === 'ok' && parsed[0]!.surfaces === 'idle_card,long_task_card'
  && parsed[0]!.starts_at === '2026-12-01T00:00:00Z' && parsed[0]!.ends_at === '2027-01-01T00:00:00Z',
  'S-1 合法静态条目保留可选字段');
ok(parsed[1]!.id === 'arr' && parsed[1]!.surfaces === 'idle_card', 'S-2 surfaces 数组归一为逗号串');
ok(!parsed.some((c) => c.id === 'disabled' || c.id === 'badurl' || c.id === 'badtime' || c.id === 'badend' || c.id === 'badsurf'),
  'S-3 停用/坏链接/坏时间/非法位 全部被丢弃');
const cTime = mkCampaign('t', { starts_at: '2026-12-18T11:00:00Z', ends_at: '2026-12-18T13:00:00Z', surfaces: 'idle_card' });
ok(isCampaignActiveAt(cTime as never, NOW) === true, 'S-4 时间窗内有效');
ok(isCampaignActiveAt(cTime as never, Date.parse('2026-12-18T10:59:00Z')) === false, 'S-5 开始前无效');
ok(isCampaignActiveAt(cTime as never, Date.parse('2026-12-18T13:00:00Z')) === false, 'S-6 到点即失效（ends <= now）');
ok(isCampaignActiveAt(cTime as never, NOW, 'idle_card') === true && isCampaignActiveAt(cTime as never, NOW, 'long_task_card') === false, 'S-7 位过滤正确');
ok(isCampaignActiveAt(mkCampaign('all') as never, NOW, 'idle_card') === true && isCampaignActiveAt(mkCampaign('all') as never, NOW, 'long_task_card') === true, 'S-8 无 surfaces 视为全部位');
ok(isCampaignActiveAt(mkCampaign('bad', { starts_at: 'garbage' }) as never, NOW) === false, 'S-9 坏时间串视为不投放');

async function main(): Promise<void> {
  console.log('\n【R】取源顺序与缓存');
  {
    const db = mkDb();
    resetAdFeedMemoryCache();
    const calls: string[] = [];
    const f = (async (url: string | URL | Request) => {
      const u = String(url);
      calls.push(u);
      if (u.includes('workerant.cn/ads.json')) return responseOf({ enabled: true, campaigns: [mkCampaign('web1')] });
      if (u.includes('raw.githubusercontent.com')) return responseOf({ enabled: true, campaigns: [mkCampaign('gh1')] });
      return responseOf({ error: 'no' }, 404);
    }) as unknown as typeof fetch;
    const r = await refreshAdFeed(db as never, { nowMs: NOW, fetchImpl: f, force: true, feedUrls: [...DEFAULT_AD_FEED_URLS] });
    ok(r.ok === true && r.view.campaigns.map((c) => c.id).join() === 'web1', 'R-1 官网成功 ⇒ 用官网内容');
    ok(calls.length === 1 && calls[0]!.startsWith('https://workerant.cn/ads.json?') && calls[0]!.includes(`t=${Math.floor(NOW / 60_000)}`),
      'R-2 官网成功时不再访问 GitHub（且带 cache-bust）', calls.join(' | '));
    // 持久化：重置内存后从缓存读
    resetAdFeedMemoryCache();
    const cachedView = getCachedAdFeed(db as never, NOW);
    ok(cachedView.source === 'cache' && cachedView.campaigns.length === 1 && cachedView.campaigns[0]!.id === 'web1', 'R-3 成功结果落持久化缓存（重启可读）');
  }
  {
    const db = mkDb();
    resetAdFeedMemoryCache();
    const calls: string[] = [];
    const f = (async (url: string | URL | Request) => {
      const u = String(url);
      calls.push(u);
      if (u.includes('workerant.cn')) return responseOf('missing', 404);
      if (u.includes('raw.githubusercontent.com')) return responseOf({ enabled: true, campaigns: [mkCampaign('gh2')] });
      return responseOf({}, 404);
    }) as unknown as typeof fetch;
    const r = await refreshAdFeed(db as never, { nowMs: NOW, fetchImpl: f, force: true, feedUrls: [...DEFAULT_AD_FEED_URLS] });
    ok(r.ok === true && r.view.campaigns[0]!.id === 'gh2' && calls.length === 2, 'R-4 官网 404 ⇒ 走 GitHub 备用', calls.join(' | '));
  }
  {
    // 停投 + data 包装 + 坏响应跳过
    const db = mkDb();
    resetAdFeedMemoryCache();
    let n = 0;
    const f = (async (url: string | URL | Request) => {
      const u = String(url); n++;
      if (n === 1) return responseOf({ data: { enabled: true, campaigns: [mkCampaign('wrapped')] } });
      if (u.includes('github')) return responseOf('x'.repeat(AD_STATIC_MAX_BYTES + 10));
      return responseOf({ nope: true });
    }) as unknown as typeof fetch;
    const r1 = await refreshAdFeed(db as never, { nowMs: NOW, fetchImpl: f, force: true, feedUrls: ['https://a.test/ads.json', 'https://b.test/ads.json'] });
    ok(r1.ok === true && r1.view.campaigns[0]!.id === 'wrapped', 'R-5 支持 {data:{enabled,campaigns}} 包装形状');
    resetAdFeedMemoryCache();
    const f2 = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('workerant.cn')) return responseOf({ enabled: false, campaigns: [mkCampaign('hidden')] });
      return responseOf({}, 404);
    }) as unknown as typeof fetch;
    const r2 = await refreshAdFeed(db as never, { nowMs: NOW + 1000, fetchImpl: f2, force: true, feedUrls: [...DEFAULT_AD_FEED_URLS] });
    ok(r2.ok === true && r2.view.enabled === false && r2.view.campaigns.length === 0, 'R-6 enabled=false 全局停投（即使带 campaigns 也不出）');
    resetAdFeedMemoryCache();
    const calls3: string[] = [];
    const f3 = (async (url: string | URL | Request) => {
      const u = String(url); calls3.push(u);
      if (u.includes('a.test')) return responseOf('x'.repeat(AD_STATIC_MAX_BYTES + 10));
      if (u.includes('b.test')) return responseOf('not json');
      if (u.includes('c.test')) return responseOf({ enabled: true });
      if (u.includes('d.test')) return responseOf({ enabled: true, campaigns: [mkCampaign('good')] });
      return responseOf({}, 404);
    }) as unknown as typeof fetch;
    const r3 = await refreshAdFeed(db as never, { nowMs: NOW + 2000, fetchImpl: f3, force: true, feedUrls: ['https://a.test/ads.json', 'https://b.test/ads.json', 'https://c.test/ads.json', 'https://d.test/ads.json'] });
    ok(r3.ok === true && r3.view.campaigns[0]!.id === 'good' && calls3.length === 4, 'R-7 过大/非 JSON/缺 campaigns 均跳到下一源');
  }
  {
    // 缓存回退 + stale
    const db = mkDb();
    resetAdFeedMemoryCache();
    writeAdFeedCache(db as never, { fetchedAt: NOW - 60 * 60_000, enabled: true, campaigns: [mkCampaign('cached') as never] });
    resetAdFeedMemoryCache();
    let ansCalls = 0;
    const f = (async (url: string | URL | Request) => {
      if (String(url).includes('/api/v1/ads/feed') || String(url).includes('/api/v1/ads/events')) { ansCalls++; return responseOf({}, 500); }
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const r = await refreshAdFeed(db as never, { nowMs: NOW, fetchImpl: f, force: true, feedUrls: [...DEFAULT_AD_FEED_URLS] });
    ok(r.ok === false && /offline|fetch_error/.test(r.reason), 'R-8 所有源失败如实返回原因', r.reason);
    const v = getCachedAdFeed(db as never, NOW);
    ok(v.source === 'memory' || v.source === 'cache', 'R-9 失败后仍有缓存视图');
    ok(v.stale === true && v.campaigns.some((c) => c.id === 'cached'), 'R-10 过期缓存标记 stale 但仍可用');
    void ansCalls;
  }
  {
    // 静态全失败 + 显式 creds 走旧 ANS；静态全失败无显式 creds 时 ANS 回退（rr 默认开发态 dev creds）
    const db = mkDb();
    resetAdFeedMemoryCache();
    const calls: string[] = [];
    const f = (async (url: string | URL | Request) => {
      const u = String(url); calls.push(u);
      if (u.includes('/api/v1/ads/feed')) return responseOf({ data: { enabled: true, campaigns: [mkCampaign('ans1')] } });
      return responseOf('no', 404);
    }) as unknown as typeof fetch;
    const creds = { baseUrl: 'http://ans.invalid', apiKey: 'testkey123', secretKey: 's' };
    const r1 = await refreshAdFeed(db as never, { nowMs: NOW, creds, fetchImpl: f, force: true });
    ok(r1.ok === true && r1.view.campaigns[0]!.id === 'ans1' && calls[0]!.includes('/api/v1/ads/feed'), 'R-11 显式 creds 仍走旧 ANS feed（兼容）');
    resetAdFeedMemoryCache();
    calls.length = 0;
    const f2 = (async (url: string | URL | Request) => {
      const u = String(url); calls.push(u);
      if (u.includes('/api/v1/ads/feed')) return responseOf({ data: { enabled: true, campaigns: [mkCampaign('ansFallback')] } });
      return responseOf('no', 404);
    }) as unknown as typeof fetch;
    const r2 = await refreshAdFeed(db as never, { nowMs: NOW + 1000, fetchImpl: f2, force: true, feedUrls: [...DEFAULT_AD_FEED_URLS] });
    ok(r2.ok === true && r2.view.campaigns[0]!.id === 'ansFallback'
      && calls[0]!.includes('workerant.cn') && calls[1]!.includes('raw.githubusercontent.com') && calls[2]!.includes('/api/v1/ads/feed'),
      'R-12 静态两源失败且 ANS 已配置 ⇒ 回退 ANS', calls.join(' | '));
  }
  {
    // 缓存时间窗过滤：未来开始的与已结束的不出现在 view
    const db = mkDb();
    resetAdFeedMemoryCache();
    writeAdFeedCache(db as never, {
      fetchedAt: NOW, enabled: true, campaigns: [
        mkCampaign('active') as never,
        mkCampaign('future', { starts_at: '2026-12-19T00:00:00Z' }) as never,
        mkCampaign('past', { ends_at: '2026-12-01T00:00:00Z' }) as never,
      ],
    });
    resetAdFeedMemoryCache();
    const v = getCachedAdFeed(db as never, NOW);
    ok(v.campaigns.length === 1 && v.campaigns[0]!.id === 'active', 'R-13 缓存视图按当前时间窗过滤（future/past 不出）');
  }

  console.log('\n【K】静态接线');
  const feedSrc = read('apps/worker-ant-desktop/src/main/core/ads/ad-feed.ts');
  const ipcSrc = read('apps/worker-ant-desktop/src/main/ipc/ads.ipc.ts');
  ok(feedSrc.includes('https://workerant.cn/ads.json') && feedSrc.includes('https://raw.githubusercontent.com/Reamy/worker-ant/main/site/ads.json'), 'K-1 静态源 URL 常量在册');
  ok(feedSrc.includes("feedUrl: 'ads.feed_url'") && feedSrc.includes("eventsUrl: 'ads.events_url'"), 'K-2 设置覆盖键在册');
  ok(feedSrc.includes('withCacheBust') && feedSrc.includes('AD_FEED_TIMEOUT_MS'), 'K-3 cache-bust 与 5s 超时接线');
  ok(ipcSrc.includes('isCampaignActiveAt(c, nowMs, verdict.surface)'), 'K-4 IPC 按触发位过滤活动 campaign');
  ok(feedSrc.includes('sanitizeFeedCampaigns') && feedSrc.includes('fetchStaticFeed') && feedSrc.includes('fetchAnsFeed'), 'K-5 静态与 ANS 共用同一清洗/双路取源');

  console.log(`\n[rr_zx_20261218_15_s1] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
