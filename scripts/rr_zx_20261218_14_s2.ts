/**
 * zx_20261218_14 S2 受控复跑 —— 桌面广告策略 / 账本 / 取源 / 接线。
 *
 * 判据：
 *   P 纯策略两侧标本：空闲触发 / 长任务触发 / 档位否决 / 开关 / kill switch / 预热 / 不可见 /
 *     最小间隔 / 会话上限 / 日上限 / 未触发 / 空闲优先于长任务。
 *   S 选条：权重生效且可复现、不连续同条、24h 抑制排除、全抑制返 null。
 *   U 外链白名单：https 收，其余拒。
 *   L 本地账：事件写入/日计数/mute 抑制/裁剪 1000/未报送字段白名单/标记后归零/设置读写/缓存坏 JSON。
 *   F 取源与回传：成功写缓存并顺手回传；失败回退过期缓存（stale）；无缓存空；未配置 ANS 如实拒；
 *     回传字段只白名单；失败保持待报。
 *   K 静态接线：IPC 唯一判据/安全外链/open 不读入参 URL/main 注册/DB 建表。
 * 纪律：断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AD_FIRST_DELAY_MS,
  AD_IDLE_MINUTES,
  AD_LONG_TASK_MINUTES,
  AD_MAX_PER_DAY,
  AD_MAX_PER_SESSION,
  AD_MIN_INTERVAL_MS,
  adShowVerdict,
  isSafeAdUrl,
  pickAdCampaign,
} from '../apps/worker-ant-desktop/src/main/core/ads/ad-policy.js';
import {
  AD_EVENTS_KEEP,
  adDayCount,
  adSuppressedCampaignIds,
  adsEnabled,
  ensureAdEventsTable,
  markAdEventsReported,
  readAdFeedCache,
  recordLocalAdEvent,
  setAdsEnabled,
  undeliveredAdEvents,
  writeAdFeedCache,
} from '../apps/worker-ant-desktop/src/main/core/ads/ad-store.js';
import {
  flushAdEvents,
  getCachedAdFeed,
  refreshAdFeed,
  resetAdFeedMemoryCache,
} from '../apps/worker-ant-desktop/src/main/core/ads/ad-feed.js';
import { localDayStartMs, longRunningSinceMs } from '../apps/worker-ant-desktop/src/main/core/ads/ad-runtime.js';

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
const APP_START = NOW - 10 * 60_000;
const base = {
  tier: 'community',
  enabled: true,
  feedEnabled: true,
  visible: true,
  nowMs: NOW,
  appStartedAtMs: APP_START,
  lastUserActivityAtMs: NOW - 6 * 60_000,
  longRunningSinceMs: null as number | null,
  lastShownAtMs: null as number | null,
  sessionShownCount: 0,
  dayShownCount: 0,
  availableCampaignCount: 2,
};

console.log('\n【P】准入与触发（纯函数）');
const vIdle = adShowVerdict(base);
ok(vIdle.show === true && vIdle.trigger === 'idle' && vIdle.surface === 'idle_card', 'P-1 社区档 + 空闲 6 分钟 ⇒ 空闲卡');
const vLong = adShowVerdict({ ...base, lastUserActivityAtMs: NOW - 10_000, longRunningSinceMs: NOW - 4 * 60_000 });
ok(vLong.show === true && vLong.trigger === 'long_task' && vLong.surface === 'long_task_card', 'P-2 长后台任务 4 分钟 + 近期有操作 ⇒ 长任务卡');
const vBoth = adShowVerdict({ ...base, longRunningSinceMs: NOW - 10 * 60_000 });
ok(vBoth.trigger === 'idle', 'P-3 空闲与长任务同时满足 ⇒ 先判空闲（优先级确定）');
eq(adShowVerdict({ ...base, tier: 'pro' }).reason, 'tier', 'P-4 pro 档不许（reason=tier）');
eq(adShowVerdict({ ...base, tier: 'team' }).reason, 'tier', 'P-5 team 档/试用不许（reason=tier）');
eq(adShowVerdict({ ...base, enabled: false }).reason, 'disabled', 'P-6 用户开关关掉 ⇒ disabled');
eq(adShowVerdict({ ...base, feedEnabled: false }).reason, 'kill_switch', 'P-7 ANS 总开关关掉 ⇒ kill_switch');
eq(adShowVerdict({ ...base, availableCampaignCount: 0 }).reason, 'no_campaign', 'P-8 无可用广告 ⇒ no_campaign');
eq(adShowVerdict({ ...base, appStartedAtMs: NOW - 30_000, lastUserActivityAtMs: NOW - 20_000 }).reason, 'warmup', 'P-9 启动 60 秒内不出');
eq(adShowVerdict({ ...base, visible: false }).reason, 'hidden', 'P-10 窗口不可见不出');
eq(adShowVerdict({ ...base, lastShownAtMs: NOW - 5 * 60_000 }).reason, 'min_interval', 'P-11 10 分钟最小间隔内不出');
eq(adShowVerdict({ ...base, sessionShownCount: AD_MAX_PER_SESSION }).reason, 'cap_session', 'P-12 会话上限生效');
eq(adShowVerdict({ ...base, dayShownCount: AD_MAX_PER_DAY }).reason, 'cap_day', 'P-13 日上限生效');
eq(adShowVerdict({ ...base, lastUserActivityAtMs: NOW - 10_000 }).reason, 'not_triggered', 'P-14 有操作且无长任务 ⇒ not_triggered');
ok(AD_IDLE_MINUTES === 5 && AD_LONG_TASK_MINUTES === 3, 'P-15 阈值常量：空闲 5 分钟 / 长任务 3 分钟');
ok(AD_FIRST_DELAY_MS === 60_000 && AD_MIN_INTERVAL_MS === 10 * 60_000, 'P-16 首启 60 秒 / 最小间隔 10 分钟常量在册');

console.log('\n【S】选条（权重 / 不连续 / 抑制）');
const mk = (id: string, weight: number) => ({ id, title: `t-${id}`, body: '', cta_label: '了解', target_url: 'https://example.com/' + id, weight });
const pool = [mk('a', 3), mk('b', 1)];
const d1 = pickAdCampaign(pool, { surface: 'idle_card', seed: 42 });
const d2 = pickAdCampaign(pool, { surface: 'idle_card', seed: 42 });
eq(d1?.id, d2?.id, 'S-1 同 seed 同结果（确定性可复现）');
let ca = 0; let cb = 0;
for (let s = 0; s < 400; s++) {
  const p = pickAdCampaign(pool, { surface: 'idle_card', seed: s });
  if (p?.id === 'a') ca++; else if (p?.id === 'b') cb++;
}
ok(ca > cb * 2, 'S-2 权重 3:1 生效（400 次统计 a 显著多于 b）', `a=${ca} b=${cb}`);
eq(pickAdCampaign(pool, { surface: 'idle_card', lastCampaignId: 'a', seed: 0 })?.id, 'b', 'S-3 不连续同条（上一条 a ⇒ 这次 b）');
eq(pickAdCampaign(pool, { surface: 'idle_card', suppressedIds: ['a'], seed: 0 })?.id, 'b', 'S-4 24h 抑制 id 被排除');
eq(pickAdCampaign([mk('a', 1)], { surface: 'idle_card', lastCampaignId: 'a', seed: 0 })?.id, 'a', 'S-5 只剩上一条可选时仍允许它（不永远空卡）');
eq(pickAdCampaign(pool, { surface: 'idle_card', suppressedIds: ['a', 'b'], seed: 0 }), null, 'S-6 全被抑制 ⇒ null（不编假广告）');
eq(pickAdCampaign([], { surface: 'idle_card', seed: 0 }), null, 'S-7 空列表 ⇒ null');

console.log('\n【U】外链白名单');
ok(isSafeAdUrl('https://example.com/a?b=1') === true, 'U-1 https 收');
ok(isSafeAdUrl('http://example.com') === false, 'U-2 http 拒');
ok(isSafeAdUrl('javascript:alert(1)') === false, 'U-3 javascript 拒');
ok(isSafeAdUrl('file:///etc/passwd') === false, 'U-4 file 拒');
ok(isSafeAdUrl('data:text/html,x') === false, 'U-5 data 拒');
ok(isSafeAdUrl('https://u:p@example.com') === false, 'U-6 带凭据拒');
ok(isSafeAdUrl('https://example.com/' + 'a'.repeat(500)) === false, 'U-7 超长拒');

console.log('\n【L】本地账（node:sqlite 内存库 + 生产建表函数）');
const db = new DatabaseSync(':memory:') as unknown as import('better-sqlite3').Database;
db.exec("CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')))");
ensureAdEventsTable(db);
const t0 = NOW;
const e1 = recordLocalAdEvent(db, { campaignId: 'c1', surface: 'idle_card', kind: 'impression', atMs: t0 });
ok(!!e1?.eventId, 'L-1 写入 impression 成功');
eq(adDayCount(db, t0 - 1), 1, 'L-2 当日计数含该次曝光');
eq(adDayCount(db, t0 + 86_400_000), 0, 'L-3 次日计数归零（按 occurred_at 比较）');
recordLocalAdEvent(db, { campaignId: 'c1', surface: 'idle_card', kind: 'dismiss', mode: 'mute', atMs: t0 + 1000 });
recordLocalAdEvent(db, { campaignId: 'c2', surface: 'idle_card', kind: 'dismiss', mode: 'close', atMs: t0 + 2000 });
const sup = adSuppressedCampaignIds(db, t0 + 3000);
ok(sup.includes('c1') && !sup.includes('c2'), 'L-4 mute 24h 抑制含 c1；close 不抑制');
recordLocalAdEvent(db, { campaignId: 'c1', surface: 'idle_card', kind: 'impression', atMs: t0 + 2 * 86_400_000 });
ok(!adSuppressedCampaignIds(db, t0 + 2 * 86_400_000 + 1000).includes('c1'), 'L-5 超过 24h 后 mute 失效');
const und = undeliveredAdEvents(db, 50);
ok(und.length === 4, 'L-6 未报送事件计数正确', `n=${und.length}`);
ok(und.every((e) => Object.keys(e).sort().join(',') === 'campaign_id,event_id,kind,occurred_at,surface'),
  'L-7 回传载荷只含白名单五字段（无任务/用户数据）');
const marked = markAdEventsReported(db, und.map((e) => e.event_id), t0 + 5000);
eq(marked, 4, 'L-8 标记已报送改动行数正确');
eq(undeliveredAdEvents(db, 50).length, 0, 'L-9 标记后无待报事件');
// 裁剪：清空后插 1005 条，保留 <= AD_EVENTS_KEEP
db.exec('DELETE FROM wa_ad_events');
for (let i = 0; i < AD_EVENTS_KEEP + 5; i++) {
  recordLocalAdEvent(db, { campaignId: 'c1', surface: 'idle_card', kind: 'impression', atMs: t0 + i });
}
const cnt = (db.prepare('SELECT COUNT(*) AS n FROM wa_ad_events').get() as { n: number }).n;
ok(cnt <= AD_EVENTS_KEEP && cnt > 0, 'L-10 本地事件裁剪到上限以内', `n=${cnt}`);
// 设置读写
eq(adsEnabled(db), true, 'L-11 ads.enabled 缺省开');
ok(setAdsEnabled(db, false) === true && adsEnabled(db) === false, 'L-12 关闭写库并读到关');
ok(setAdsEnabled(db, true) === true && adsEnabled(db) === true, 'L-13 再打开');
// feed 缓存
eq(readAdFeedCache(db), null, 'L-14 无缓存 ⇒ null');
writeAdFeedCache(db, { fetchedAt: t0, enabled: true, campaigns: [mk('a', 1)] });
const c = readAdFeedCache(db);
ok(c !== null && c.campaigns.length === 1 && c.campaigns[0]!.id === 'a', 'L-15 缓存写入回读一致');
db.prepare("INSERT OR REPLACE INTO wa_settings (key, value) VALUES ('ads.feed_cache', 'not-json')").run();
eq(readAdFeedCache(db), null, 'L-16 坏 JSON 缓存 ⇒ null（不猜）');

(async () => {

console.log('\n【R】运行态读数（长后台任务起点 / 本地日界）');
const rtDb = new DatabaseSync(':memory:') as unknown as import('better-sqlite3').Database;
rtDb.exec(`CREATE TABLE wa_jobs (id TEXT, status TEXT, type TEXT, started_at TEXT)`);
rtDb.exec(`CREATE TABLE wa_background_jobs (id TEXT, status TEXT, started_at TEXT)`);
eq(longRunningSinceMs(rtDb, NOW), null, 'R-1 无运行中任务 ⇒ null');
rtDb.prepare("INSERT INTO wa_jobs (id, status, type, started_at) VALUES (?, ?, ?, ?)").run('j1', 'running', 'ai-task', '2026-12-18 11:50:00');
eq(longRunningSinceMs(rtDb, NOW), Date.parse('2026-12-18T11:50:00Z'), 'R-2 wa_jobs 运行中任务起点被解析为 UTC 时刻');
rtDb.prepare("INSERT INTO wa_background_jobs (id, status, started_at) VALUES (?, ?, ?)").run('b1', 'running', '2026-12-18 11:45:00');
eq(longRunningSinceMs(rtDb, NOW), Date.parse('2026-12-18T11:45:00Z'), 'R-3 两源取更早者');
rtDb.prepare("UPDATE wa_jobs SET status = 'done'").run();
eq(longRunningSinceMs(rtDb, NOW), Date.parse('2026-12-18T11:45:00Z'), 'R-4 已结束的 wa_jobs 不再计入');
ok(localDayStartMs(NOW) <= NOW && new Date(localDayStartMs(NOW)).getHours() === 0 && new Date(localDayStartMs(NOW)).getMinutes() === 0,
  'R-5 本地日界是本地 0 点');

console.log('\n【F】取源与回传（注入假 fetch，不出网）');
const creds = { baseUrl: 'http://ans.invalid', apiKey: 'testkey123', secretKey: 's' };
const fetchDb = new DatabaseSync(':memory:') as unknown as import('better-sqlite3').Database;
fetchDb.exec("CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')))");
ensureAdEventsTable(fetchDb);
resetAdFeedMemoryCache();
const vEmpty = getCachedAdFeed(fetchDb as never, NOW);
ok(vEmpty.source === 'none' && vEmpty.campaigns.length === 0 && vEmpty.enabled === true, 'F-1 无缓存 ⇒ 空 feed（enabled 仍为 true，落到 no_campaign）');
const calls: Array<{ url: string; method: string; body?: string }> = [];
const feedJson = {
  data: {
    enabled: true,
    campaigns: [
      mk('good', 2),
      { id: 'badurl', title: '坏链', body: '', cta_label: '了解', target_url: 'http://insecure.example', weight: 1 },
      { id: 'toolong', title: '长'.repeat(61), body: '', cta_label: '了解', target_url: 'https://example.com/x', weight: 1 },
    ],
  },
};
const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  calls.push({ url: u, method: String(init?.method ?? 'GET'), body: typeof init?.body === 'string' ? init.body : undefined });
  if (u.includes('/api/v1/ads/feed')) return new Response(JSON.stringify(feedJson), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.includes('/api/v1/ads/events')) return new Response(JSON.stringify({ data: { accepted: 1, ignored: 0, invalid: 0 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  return new Response('no', { status: 404 });
}) as unknown as typeof fetch;

// 预置一条待报事件，验证 feed 成功后会顺手 flush
recordLocalAdEvent(fetchDb as never, { campaignId: 'good', surface: 'idle_card', kind: 'impression', atMs: NOW - 1000 });
const r1 = await refreshAdFeed(fetchDb as never, { nowMs: NOW, creds, fetchImpl: fakeFetch, force: true });
ok(r1.ok === true && !r1.skipped, 'F-2 拉取成功');
ok(r1.ok && r1.view.campaigns.length === 1 && r1.view.campaigns[0]!.id === 'good', 'F-3 坏条被本地再清洗丢弃（只剩 good）');
ok(r1.ok && r1.view.source === 'memory' && r1.view.stale === false, 'F-4 视图来源=memory 且不 stale');
const feedCall = calls.find((c) => c.url.includes('/api/v1/ads/feed'));
ok(!!feedCall && feedCall.url.includes('surface=idle_card%2Clong_task_card'), 'F-5 feed 请求带两个位');
const evCall = calls.find((c) => c.url.includes('/api/v1/ads/events'));
ok(!!evCall && evCall.method === 'POST', 'F-6 成功取源后顺手回传未报事件');
if (evCall?.body) {
  const parsed = JSON.parse(evCall.body) as { events: Array<Record<string, unknown>> };
  ok(parsed.events.length === 1 && Object.keys(parsed.events[0]!).sort().join(',') === 'campaign_id,event_id,kind,occurred_at,surface',
    'F-7 回传体字段白名单五键');
} else { ok(false, 'F-7 回传体缺失'); }
eq(undeliveredAdEvents(fetchDb as never, 50).length, 0, 'F-8 回传成功后待报归零');
// TTL 内非 force ⇒ 跳过网络
const callsBefore = calls.length;
const r2 = await refreshAdFeed(fetchDb as never, { nowMs: NOW + 5000, creds, fetchImpl: fakeFetch });
ok(r2.ok === true && r2.skipped === true && calls.length === callsBefore, 'F-9 TTL 内跳过网络');
// 过期 + 网络失败 ⇒ 回退缓存（stale）
resetAdFeedMemoryCache();
const failFetch = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
const r3 = await refreshAdFeed(fetchDb as never, { nowMs: NOW + 40 * 60_000, creds, fetchImpl: failFetch, force: true });
ok(r3.ok === false && /无响应|offline/.test(r3.reason), 'F-10 网络失败如实报原因', r3.ok ? '' : r3.reason);
const staleView = getCachedAdFeed(fetchDb as never, NOW + 40 * 60_000);
ok((staleView.source === 'cache' || staleView.source === 'memory') && staleView.stale === true && staleView.campaigns.length === 1,
  'F-11 失败回退持久化缓存且标 stale', `source=${staleView.source} stale=${staleView.stale} n=${staleView.campaigns.length}`);
// 未配置 ANS 凭据 ⇒ 如实拒
resetAdFeedMemoryCache();
const freshDb = new DatabaseSync(':memory:') as unknown as import('better-sqlite3').Database;
freshDb.exec("CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')))");
ensureAdEventsTable(freshDb);
const r4 = await refreshAdFeed(freshDb as never, { nowMs: NOW, creds: { baseUrl: 'http://x', apiKey: '', secretKey: '' }, fetchImpl: fakeFetch, force: true });
ok(r4.ok === false && r4.reason === 'ans_not_configured', 'F-12 未配置 ANS 凭据 ⇒ ans_not_configured');
// flush 直接测：失败保持待报
recordLocalAdEvent(freshDb as never, { campaignId: 'c1', surface: 'idle_card', kind: 'click', atMs: NOW });
const fFail = await flushAdEvents(freshDb as never, { nowMs: NOW, creds, fetchImpl: failFetch });
ok(fFail.ok === false && fFail.reported === 0, 'F-13 回传失败不改账');
eq(undeliveredAdEvents(freshDb as never, 50).length, 1, 'F-14 失败后仍待报');
const fOkFetch = (async () => new Response(JSON.stringify({ data: { accepted: 1 } }), { status: 200 })) as unknown as typeof fetch;
const fOk = await flushAdEvents(freshDb as never, { nowMs: NOW + 1000, creds, fetchImpl: fOkFetch });
ok(fOk.ok === true && fOk.reported === 1, 'F-15 重试成功置 reported_at');
const fNone = await flushAdEvents(freshDb as never, { nowMs: NOW + 2000, creds, fetchImpl: fOkFetch });
eq(fNone.reported, 0, 'F-16 无待报时不再发网络（0）');

console.log('\n【K】静态接线与边界');
const ipc = read('apps/worker-ant-desktop/src/main/ipc/ads.ipc.ts');
const policy = read('apps/worker-ant-desktop/src/main/core/ads/ad-policy.ts');
ok(ipc.includes('resolveLicenseTier') && ipc.includes('adShowVerdict') && ipc.includes('pickAdCampaign'),
  'K-1 IPC 复用唯一档位判据与唯一策略（不另写一套）');
ok(ipc.includes("ipcMain.handle('ads:tick'") && ipc.includes("ipcMain.handle('ads:open'") && ipc.includes("ipcMain.handle('ads:dismiss'")
  && ipc.includes("ipcMain.handle('ads:getState'") && ipc.includes("ipcMain.handle('ads:setEnabled'"), 'K-2 五个 ads:* IPC 齐');
ok(/ads:open[\s\S]{0,900}shell\.openExternal[\s\S]{0,300}isSafeAdUrl|isSafeAdUrl[\s\S]{0,400}shell\.openExternal/.test(ipc),
  'K-3 open 先校验 isSafeAdUrl 再 shell.openExternal');
ok(!/input\??\.\s*url|input\??\[['"]url/.test(ipc), 'K-4 open 不接受 renderer 传 URL');
ok(!/from ['"]electron['"]|better-sqlite3|node:fs/.test(policy), 'K-5 ad-policy 零依赖纯函数');
const mainSrc = read('apps/worker-ant-desktop/src/main/index.ts');
ok(mainSrc.includes("import { initAdsIpc } from './ipc/ads.ipc.js'") && mainSrc.includes('initAdsIpc(db)'), 'K-7 main 注册 initAdsIpc(db)');
const dbSrc = read('apps/worker-ant-desktop/src/main/database.ts');
ok(dbSrc.includes('ensureAdEventsTable(db)'), 'K-8 database.ts 建本地广告事件表');

console.log(`\n[rr_zx_20261218_14_s2] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
})();
