/**
 * zx_20261218_14 S2：**桌面广告本地账与缓存**（只读/只写本地 DB，零网络、零 electron）。
 *
 * 表 `wa_ad_events`（`database.ts` 建；或 `ensureAdEventsTable` 供 rr 的内存库直跑生产 DDL）：
 *   本地事件先落此表，再由 `ad-feed.ts` 批量回传 ANS；保留最近 1000 行。
 * 设置键：`ads.enabled`（缺省开，`boolSetting` 判）、`ads.feed_cache`（上次 feed JSON，离线回退）。
 * 纪律：表/列缺失或读失败一律 `null`/`[]`/默认（不抛、不编数）；写入用参数化 SQL。
 */
import { readBoolSetting, readSettingRaw } from '../settings-bool.js';
import type { AdCampaign } from './ad-policy.js';

export interface AdStoreDb {
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
}

export const ADS_SETTING_KEYS = {
  enabled: 'ads.enabled',
  feedCache: 'ads.feed_cache',
} as const;

export const AD_EVENTS_KEEP = 1000;
export const AD_EVENT_KINDS = ['impression', 'click', 'dismiss'] as const;
export type AdEventKind = (typeof AD_EVENT_KINDS)[number];

export type AdDismissMode = 'close' | 'mute';

/** 建本地事件表——与 `database.ts` 同一份 DDL（rr 的内存库调它即跑生产建表逻辑）。 */
export function ensureAdEventsTable(db: { exec(sql: string): unknown }): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_ad_events (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL UNIQUE,
      campaign_id TEXT NOT NULL,
      surface TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT '',
      occurred_at TEXT NOT NULL,
      reported_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_wa_ad_events_occurred ON wa_ad_events(occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_wa_ad_events_reported ON wa_ad_events(reported_at);
  `);
}

export interface LocalAdEventInput {
  campaignId: string;
  surface: string;
  kind: AdEventKind;
  mode?: AdDismissMode | '';
  atMs: number;
}

function newEventId(): string {
  try {
    return globalThis.crypto.randomUUID();
  } catch {
    return `ad-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

/**
 * 记一条本地广告事件并裁剪到最近 `AD_EVENTS_KEEP` 行。返回 `{ eventId }`；写失败返 `null`（不抛）。
 * 事件上报到 ANS 时**只取白名单字段**（见 `undeliveredAdEvents`），`mode` 只留本地。
 */
export function recordLocalAdEvent(db: AdStoreDb, input: LocalAdEventInput): { eventId: string } | null {
  try {
    const eventId = newEventId();
    const id = newEventId();
    db.prepare(
      `INSERT INTO wa_ad_events (id, event_id, campaign_id, surface, kind, mode, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      eventId,
      String(input.campaignId ?? '').slice(0, 64),
      String(input.surface ?? '').slice(0, 32),
      input.kind,
      input.mode ?? '',
      new Date(input.atMs).toISOString(),
    );
    try {
      db.prepare(
        `DELETE FROM wa_ad_events WHERE id NOT IN (
           SELECT id FROM wa_ad_events ORDER BY occurred_at DESC, rowid DESC LIMIT ?
         )`,
      ).run(AD_EVENTS_KEEP);
    } catch { /* 裁剪失败不影响已写入的事件 */ }
    return { eventId };
  } catch {
    return null;
  }
}

/** 当日（自 `dayStartMs` 起）已展示条数——读不到按 0（偏保守：多发比少发更不打扰）。 */
export function adDayCount(db: AdStoreDb, dayStartMs: number): number {
  try {
    const row = db.prepare(
      "SELECT COUNT(*) AS n FROM wa_ad_events WHERE kind = 'impression' AND occurred_at >= ?",
    ).get(new Date(dayStartMs).toISOString()) as { n?: number } | undefined;
    return Number(row?.n) || 0;
  } catch {
    return 0;
  }
}

/** 24h 内被用户「不再显示」（mute）的 campaign id 列表。 */
export function adSuppressedCampaignIds(db: AdStoreDb, nowMs: number): string[] {
  try {
    const since = new Date(nowMs - 24 * 60 * 60_000).toISOString();
    const rows = db.prepare(
      "SELECT DISTINCT campaign_id FROM wa_ad_events WHERE kind = 'dismiss' AND mode = 'mute' AND occurred_at >= ?",
    ).all(since) as Array<{ campaign_id?: string }>;
    return rows.map((r) => String(r.campaign_id ?? '')).filter(Boolean);
  } catch {
    return [];
  }
}

export interface UploadAdEvent {
  event_id: string;
  campaign_id: string;
  surface: string;
  kind: AdEventKind;
  occurred_at: string;
}

/** 未上报事件（按发生时间升序，最多 `limit` 条）——白名单字段，**绝无**任务/用户数据。 */
export function undeliveredAdEvents(db: AdStoreDb, limit = 50): UploadAdEvent[] {
  try {
    const rows = db.prepare(
      'SELECT event_id, campaign_id, surface, kind, occurred_at FROM wa_ad_events WHERE reported_at IS NULL ORDER BY occurred_at ASC, rowid ASC LIMIT ?',
    ).all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      event_id: String(r.event_id ?? ''),
      campaign_id: String(r.campaign_id ?? ''),
      surface: String(r.surface ?? ''),
      kind: String(r.kind ?? 'impression') as AdEventKind,
      occurred_at: String(r.occurred_at ?? ''),
    })).filter((e) => e.event_id && e.campaign_id);
  } catch {
    return [];
  }
}

/** 标记一批事件已成功上报；返回改动行数（失败返 0，不抛）。 */
export function markAdEventsReported(db: AdStoreDb, eventIds: ReadonlyArray<string>, atMs: number): number {
  if (!eventIds.length) return 0;
  let changed = 0;
  try {
    const iso = new Date(atMs).toISOString();
    for (const id of eventIds) {
      const res = db.prepare('UPDATE wa_ad_events SET reported_at = ? WHERE event_id = ? AND reported_at IS NULL').run(iso, id);
      changed += Number((res as { changes?: number })?.changes) || 0;
    }
  } catch { /* 标记失败 ⇒ 下次重试 */ }
  return changed;
}

/** 有效用户开关（缺省开）。 */
export function adsEnabled(db: AdStoreDb): boolean {
  return readBoolSetting(db, ADS_SETTING_KEYS.enabled);
}

/** 写 `ads.enabled`（`'true'`/`'false'`）；返回是否写入成功。 */
export function setAdsEnabled(db: AdStoreDb, enabled: boolean): boolean {
  try {
    db.prepare(
      `INSERT INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(ADS_SETTING_KEYS.enabled, enabled ? 'true' : 'false');
    return true;
  } catch {
    return false;
  }
}

export interface AdFeedCache {
  fetchedAt: number;
  enabled: boolean;
  campaigns: AdCampaign[];
}

/** 读持久化的 feed 缓存（坏 JSON / 无行 ⇒ null，不猜）。 */
export function readAdFeedCache(db: AdStoreDb): AdFeedCache | null {
  const raw = readSettingRaw(db, ADS_SETTING_KEYS.feedCache);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<AdFeedCache>;
    const campaigns = Array.isArray(v.campaigns) ? v.campaigns.filter((c): c is AdCampaign => !!c && typeof (c as AdCampaign).id === 'string') : [];
    const fetchedAt = Number(v.fetchedAt);
    if (!Number.isFinite(fetchedAt)) return null;
    return { fetchedAt, enabled: v.enabled === true, campaigns };
  } catch {
    return null;
  }
}

/** 写 feed 缓存（失败安静返回 false）。 */
export function writeAdFeedCache(db: AdStoreDb, cache: AdFeedCache): boolean {
  try {
    db.prepare(
      `INSERT INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(ADS_SETTING_KEYS.feedCache, JSON.stringify(cache));
    return true;
  } catch {
    return false;
  }
}
