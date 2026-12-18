/**
 * zx_20261218_14 S2 → **zx_20261218_15 S1/S3**：**广告源拉取与匿名事件回传**（桌面侧）。
 *
 * 源优先级（2026-12-18 用户裁定：官网为主 + GitHub 备用 + 统一统计）：
 *   ① 显式 `opts.creds`（旧 ANS 路径，向后兼容 rr/自建 ANS）→ ANS HMAC feed；
 *   ② 普通下载用户（无 ANS 凭据）→ 静态只读 JSON：
 *        - `ads.feed_url` 设置（若为合法 https）→ 首选
 *        - `DEFAULT_AD_FEED_URLS`：官网 `https://workerant.cn/ads.json` 主 + GitHub raw 备
 *        - 每个请求加 `?t=<分钟>` 破 CDN 缓存；5 秒超时、不重试、响应 ≤256KB；
 *   ③ 静态全失败且本机已配置 ANS 凭据 → 回退 ANS feed；
 *   ④ 全部失败 → 保留上次持久化缓存（可标 stale），无缓存则空（不抛、不编广告）。
 * 上报同样双轨：显式 `opts.creds` 走 ANS HMAC；普通用户 POST 静态端点（`ads.events_url` 覆盖，
 *   缺省 `https://workerant.cn/api/ads/events`）；静态失败且 ANS 已配置时回退 ANS。
 * 零 electron 依赖；fetch/creds/时钟可注入，rr 不出网直跑真实现。
 */
import {
  ansCredentialsConfigured,
  ansFailureNote,
  ansSignedRequest,
  resolveAnsCreds,
  type AnsCreds,
  type AnsSettingDb,
} from '../ans-signed-request.js';
import { readSettingRaw } from '../settings-bool.js';
import { AD_SURFACES, isCampaignActiveAt, isSafeAdUrl, type AdCampaign } from './ad-policy.js';
import {
  markAdEventsReported,
  readAdFeedCache,
  undeliveredAdEvents,
  writeAdFeedCache,
  type AdFeedCache,
  type AdStoreDb,
} from './ad-store.js';

export type AdDb = AdStoreDb & AnsSettingDb;

export const AD_FEED_TTL_MS = 30 * 60_000;
export const AD_FEED_TIMEOUT_MS = 5000;
/** 静态 JSON 响应体上限（防误抓大文件）。 */
export const AD_STATIC_MAX_BYTES = 256 * 1024;

/** 官网主源 + GitHub raw 备源（公开只读 JSON；不含任何密钥）。 */
export const DEFAULT_AD_FEED_URLS = [
  'https://workerant.cn/ads.json',
  'https://raw.githubusercontent.com/Reamy/worker-ant/main/site/ads.json',
] as const;

/** 统一匿名事件上报端点（Cloudflare Pages `_worker.js`，D1 存储）。 */
export const DEFAULT_AD_EVENTS_URL = 'https://workerant.cn/api/ads/events';

export const ADS_STATIC_SETTING_KEYS = {
  feedUrl: 'ads.feed_url',
  eventsUrl: 'ads.events_url',
} as const;

let memCache: AdFeedCache | null = null;

/** rr 用：清掉进程内缓存，免得跨用例串味。 */
export function resetAdFeedMemoryCache(): void {
  memCache = null;
}

export interface AdFeedView {
  enabled: boolean;
  campaigns: AdCampaign[];
  fetchedAt: number | null;
  stale: boolean;
  source: 'memory' | 'cache' | 'none';
}

/**
 * 清洗 feed 里的 campaign（ANS 与静态 JSON 同一把尺；坏条目/停用条目丢弃，不抛）。
 * 支持静态文件的可选字段：`enabled`（false 跳过）、`surfaces`（串或数组）、`starts_at/ends_at`。
 */
export function sanitizeFeedCampaigns(raw: unknown): AdCampaign[] {
  if (!Array.isArray(raw)) return [];
  const out: AdCampaign[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    if (o.enabled === false) continue;
    const id = typeof o.id === 'string' ? o.id.trim() : '';
    const title = typeof o.title === 'string' ? o.title.trim() : '';
    const body = typeof o.body === 'string' ? o.body.trim() : '';
    const cta = (typeof o.cta_label === 'string' ? o.cta_label.trim() : '') || '了解';
    const url = typeof o.target_url === 'string' ? o.target_url.trim() : '';
    if (!id || !title || title.length > 60 || body.length > 120 || cta.length > 10) continue;
    if (!isSafeAdUrl(url)) continue;
    const w = Number(o.weight);
    const weight = Number.isFinite(w) && w >= 1 ? Math.floor(w) : 1;
    // 可选位限制：串或字符串数组；非法字符/超长 ⇒ 丢弃整条（不让脏配置扩散）。
    const surfacesRaw = Array.isArray(o.surfaces)
      ? o.surfaces.filter((s): s is string => typeof s === 'string').map((s) => s.trim()).filter(Boolean).join(',')
      : typeof o.surfaces === 'string' ? o.surfaces.trim() : '';
    if (surfacesRaw.length > 64 || !/^[a-z0-9_,-]*$/.test(surfacesRaw)) continue;
    const parseWindow = (v: unknown): string | null | undefined | 'bad' => {
      if (v === undefined || v === null || v === '') return undefined;
      if (typeof v !== 'string') return 'bad';
      const t = Date.parse(v);
      return Number.isFinite(t) ? v.trim() : 'bad';
    };
    const starts = parseWindow(o.starts_at);
    const ends = parseWindow(o.ends_at);
    if (starts === 'bad' || ends === 'bad') continue;
    const campaign: AdCampaign = { id, title, body, cta_label: cta, target_url: url, weight };
    if (surfacesRaw) campaign.surfaces = surfacesRaw;
    if (starts !== undefined && starts !== null) campaign.starts_at = starts;
    if (ends !== undefined && ends !== null) campaign.ends_at = ends;
    out.push(campaign);
  }
  return out;
}

function activeCampaignsOf(cache: AdFeedCache, nowMs: number): AdCampaign[] {
  if (!cache.enabled) return [];
  return cache.campaigns.filter((c) => isCampaignActiveAt(c, nowMs));
}

/**
 * 读当前可用 feed（不触网）：内存缓存 > 持久化缓存 > 空。
 * 无任何缓存 ⇒ `{ enabled:true, campaigns:[], fetchedAt:null, stale:false, source:'none' }`
 *   ——判据据此落到 `no_campaign`（"现在没有可展示的"），不是"kill switch 关了"。
 * `campaigns` 已按当前时刻过滤（停用/时间窗外不列入）。
 */
export function getCachedAdFeed(db: AdDb, nowMs: number, ttlMs = AD_FEED_TTL_MS): AdFeedView {
  if (memCache) {
    const stale = nowMs - memCache.fetchedAt >= ttlMs;
    return { enabled: memCache.enabled, campaigns: activeCampaignsOf(memCache, nowMs), fetchedAt: memCache.fetchedAt, stale, source: 'memory' };
  }
  const persisted = readAdFeedCache(db);
  if (persisted) {
    memCache = persisted;
    const stale = nowMs - persisted.fetchedAt >= ttlMs;
    return { enabled: persisted.enabled, campaigns: activeCampaignsOf(persisted, nowMs), fetchedAt: persisted.fetchedAt, stale, source: 'cache' };
  }
  return { enabled: true, campaigns: [], fetchedAt: null, stale: false, source: 'none' };
}

export interface AdFetchOpts {
  nowMs?: number;
  creds?: AnsCreds;
  fetchImpl?: typeof fetch;
  force?: boolean;
  ttlMs?: number;
  /** rr/测试：覆盖静态源 URL 列表（默认读设置 + 官网/GitHub 常量）。 */
  feedUrls?: ReadonlyArray<string>;
  /** 取源成功后顺手 flush 时使用的静态上报端点覆盖。 */
  eventsUrl?: string;
}

export type AdRefreshResult =
  | { ok: true; skipped: boolean; view: AdFeedView }
  | { ok: false; reason: string; view: AdFeedView };

/** 解析静态 feed URL 候选：`opts.feedUrls` > 设置 `ads.feed_url` > 官网主 + GitHub 备。 */
export function resolveAdFeedUrls(db: AdDb, override?: ReadonlyArray<string>): string[] {
  if (override && override.length > 0) {
    return override.filter((u): u is string => typeof u === 'string' && isSafeAdUrl(u));
  }
  const out: string[] = [];
  try {
    const custom = readSettingRaw(db, ADS_STATIC_SETTING_KEYS.feedUrl);
    if (custom && isSafeAdUrl(custom.trim())) out.push(custom.trim());
  } catch { /* 读不到设置 ⇒ 用默认 */ }
  for (const u of DEFAULT_AD_FEED_URLS) if (!out.includes(u)) out.push(u);
  return out;
}

/** 解析静态事件上报 URL：`opts.eventsUrl` > 设置 `ads.events_url` > 默认官网端点。 */
export function resolveAdEventsUrl(db: AdDb, override?: string): string {
  if (override && isSafeAdUrl(override)) return override;
  try {
    const custom = readSettingRaw(db, ADS_STATIC_SETTING_KEYS.eventsUrl);
    if (custom && isSafeAdUrl(custom.trim())) return custom.trim();
  } catch { /* fallthrough */ }
  return DEFAULT_AD_EVENTS_URL;
}

/** 破 CDN 缓存：按分钟追加 `t=<分钟>`（官网 `no-cache` 之外再兜一层 CDN 边缘缓存）。 */
export function withCacheBust(url: string, nowMs: number): string {
  try {
    const u = new URL(url);
    u.searchParams.set('t', String(Math.floor(nowMs / 60_000)));
    return u.toString();
  } catch {
    return url;
  }
}

interface ParsedFeed {
  enabled: boolean;
  campaigns: AdCampaign[];
}

async function fetchStaticFeed(
  url: string,
  opts: AdFetchOpts,
  nowMs: number,
): Promise<{ ok: true; feed: ParsedFeed } | { ok: false; reason: string }> {
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const resp = await doFetch(withCacheBust(url, nowMs), {
      method: 'GET',
      headers: { accept: 'application/json', 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(AD_FEED_TIMEOUT_MS),
    });
    if (!resp.ok) return { ok: false, reason: `HTTP ${resp.status} ${url}` };
    const text = await resp.text();
    if (text.length > AD_STATIC_MAX_BYTES) return { ok: false, reason: `too large ${url}` };
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { return { ok: false, reason: `not json ${url}` }; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: `bad shape ${url}` };
    const root = ('data' in (raw as Record<string, unknown>) && (raw as Record<string, unknown>).data && typeof (raw as Record<string, unknown>).data === 'object')
      ? ((raw as Record<string, unknown>).data as Record<string, unknown>)
      : (raw as Record<string, unknown>);
    if (!Array.isArray(root.campaigns)) return { ok: false, reason: `missing campaigns ${url}` };
    const enabled = root.enabled === true;
    return { ok: true, feed: { enabled, campaigns: enabled ? sanitizeFeedCampaigns(root.campaigns) : [] } };
  } catch (e) {
    const msg = (e as Error)?.message || String(e);
    const reason = (e as Error)?.name === 'TimeoutError' || /abort|timeout/i.test(msg) ? `timeout ${url}` : `fetch_error ${url}: ${msg}`;
    return { ok: false, reason };
  }
}

async function fetchAnsFeed(
  creds: AnsCreds,
  opts: AdFetchOpts,
): Promise<{ ok: true; feed: ParsedFeed } | { ok: false; reason: string }> {
  const path = `/api/v1/ads/feed?surface=${encodeURIComponent(AD_SURFACES.join(','))}`;
  const r = await ansSignedRequest(creds, path, {
    method: 'GET',
    timeoutMs: AD_FEED_TIMEOUT_MS,
    retries: 0,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
  if (!r.ok) return { ok: false, reason: ansFailureNote(r) };
  try {
    const body = (await r.response!.json()) as { data?: { enabled?: unknown; campaigns?: unknown } };
    const enabled = body?.data?.enabled === true;
    return { ok: true, feed: { enabled, campaigns: enabled ? sanitizeFeedCampaigns(body?.data?.campaigns) : [] } };
  } catch (e) {
    return { ok: false, reason: `parse_error: ${(e as Error)?.message || String(e)}` };
  }
}

/**
 * 拉取 feed（TTL 内且非 force ⇒ 跳过网络）。
 * 成功 ⇒ 更新内存+持久化缓存并顺手 flush 未报事件；任何失败 ⇒ `ok:false` + 原因，view 仍是缓存。
 */
export async function refreshAdFeed(db: AdDb, opts: AdFetchOpts = {}): Promise<AdRefreshResult> {
  const now = opts.nowMs ?? Date.now();
  const ttl = opts.ttlMs ?? AD_FEED_TTL_MS;
  const cached = getCachedAdFeed(db, now, ttl);
  if (!opts.force && cached.source === 'memory' && !cached.stale) {
    return { ok: true, skipped: true, view: cached };
  }
  if (!opts.force && cached.source === 'cache' && !cached.stale) {
    return { ok: true, skipped: true, view: cached };
  }

  const commit = async (feed: ParsedFeed): Promise<AdRefreshResult> => {
    const fresh: AdFeedCache = { fetchedAt: now, enabled: feed.enabled, campaigns: feed.campaigns };
    memCache = fresh;
    writeAdFeedCache(db, fresh);
    // 顺手回传还没报的匿名事件（失败不影响本次取源结果）。
    try {
      await flushAdEvents(db, {
        nowMs: now,
        ...(opts.creds ? { creds: opts.creds } : {}),
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
        ...(opts.eventsUrl ? { eventsUrl: opts.eventsUrl } : {}),
      });
    } catch { /* 忽略 */ }
    return { ok: true, skipped: false, view: getCachedAdFeed(db, now, ttl) };
  };

  // ① 显式 creds = 旧 ANS 路径（既有调用方/回归）。
  if (opts.creds) {
    if (!ansCredentialsConfigured(opts.creds)) {
      return { ok: false, reason: 'ans_not_configured', view: cached };
    }
    const r = await fetchAnsFeed(opts.creds, opts);
    if (r.ok) return commit(r.feed);
    return { ok: false, reason: r.reason, view: getCachedAdFeed(db, now, ttl) };
  }

  // ② 静态源：官网主 → GitHub 备。
  const urls = resolveAdFeedUrls(db, opts.feedUrls);
  let lastReason = '';
  for (const u of urls) {
    const r = await fetchStaticFeed(u, opts, now);
    if (r.ok) return commit(r.feed);
    lastReason = r.reason;
  }

  // ③ 静态全失败 + 本机已配置 ANS ⇒ 回退 ANS。
  try {
    const creds = resolveAnsCreds(db as AnsSettingDb);
    if (ansCredentialsConfigured(creds)) {
      const r = await fetchAnsFeed(creds, opts);
      if (r.ok) return commit(r.feed);
      lastReason = `${lastReason}; ans: ${r.reason}`;
    }
  } catch { /* 不回退失败不影响最终返回原因 */ }

  return { ok: false, reason: lastReason || 'no_feed_source', view: getCachedAdFeed(db, now, ttl) };
}

export interface AdEventUploadOpts {
  nowMs?: number;
  creds?: AnsCreds;
  fetchImpl?: typeof fetch;
  /** rr/测试覆盖静态上报端点。 */
  eventsUrl?: string;
}

/**
 * 批量回传未上报事件（每批 ≤50）。
 *   · 显式 `opts.creds` ⇒ 旧 ANS HMAC 路径（兼容）；
 *   · 否则 POST 静态端点（`ads.events_url` 或默认官网端点，无凭据、只发白名单五字段）；
 *   · 静态失败且 ANS 已配置 ⇒ 回退 ANS；仍失败 ⇒ 保留待报（返回原因，不抛）。
 * 成功 ⇒ 按 event_id 置 `reported_at`。
 */
export async function flushAdEvents(
  db: AdDb,
  opts: AdEventUploadOpts = {},
): Promise<{ ok: boolean; reported: number; reason?: string }> {
  const now = opts.nowMs ?? Date.now();
  const events = undeliveredAdEvents(db, 50);
  if (events.length === 0) return { ok: true, reported: 0 };
  const doFetch = opts.fetchImpl ?? fetch;

  const reportViaAns = async (creds: AnsCreds): Promise<{ ok: boolean; reported: number; reason?: string }> => {
    if (!ansCredentialsConfigured(creds)) return { ok: false, reported: 0, reason: 'ans_not_configured' };
    const r = await ansSignedRequest(creds, '/api/v1/ads/events', {
      method: 'POST',
      body: { events },
      timeoutMs: AD_FEED_TIMEOUT_MS,
      retries: 0,
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    });
    if (!r.ok) return { ok: false, reported: 0, reason: ansFailureNote(r) };
    const changed = markAdEventsReported(db, events.map((e) => e.event_id), now);
    return { ok: true, reported: changed };
  };

  if (opts.creds) return reportViaAns(opts.creds);

  let staticReason = '';
  const target = resolveAdEventsUrl(db, opts.eventsUrl);
  try {
    const resp = await doFetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events }),
      signal: AbortSignal.timeout(AD_FEED_TIMEOUT_MS),
    });
    if (resp.ok) {
      const changed = markAdEventsReported(db, events.map((e) => e.event_id), now);
      return { ok: true, reported: changed };
    }
    staticReason = `HTTP ${resp.status}`;
  } catch (e) {
    const msg = (e as Error)?.message || String(e);
    staticReason = (e as Error)?.name === 'TimeoutError' || /abort|timeout/i.test(msg) ? 'timeout' : msg;
  }

  // 静态失败 ⇒ 若本机配置了 ANS 凭据，回退 ANS（自建 ANS 用户不丢账）。
  try {
    const creds = resolveAnsCreds(db as AnsSettingDb);
    if (ansCredentialsConfigured(creds)) {
      const ansRes = await reportViaAns(creds);
      if (ansRes.ok) return ansRes;
      return { ok: false, reported: 0, reason: `static:${staticReason}; ans:${ansRes.reason}` };
    }
  } catch { /* fallthrough */ }
  return { ok: false, reported: 0, reason: staticReason || 'report_failed' };
}
