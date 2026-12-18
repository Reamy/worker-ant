/**
 * zx_20261218_14 S1（霍普金斯《科学的广告》· 度量衡 / 维特根斯坦·意义即用法）：
 * **自营广告源（社区版赞助位）**——只做两件事：
 *   ① `GET /api/v1/ads/feed?surface=`  桌面按位拉取启用且窗口内的 campaign（纯文本卡片）；
 *   ② `POST /api/v1/ads/events`        桌面回传匿名事件（impression / click / dismiss），幂等入账。
 *
 * 三条纪律：
 *   · **写入口不做成 HTTP API**（仿 `entitlements.ts`）——campaign 的增删启停只由运维用本地
 *     `scripts/ans-ads.mjs` 直接落库；对外只有「读 feed + 记匿名事件」两条 HMAC 路由。
 *   · **内容先清洗再下发**：超长/空标题/非 https 目标/非法时间窗的行**跳过并计 invalid**，
 *     绝不把半脏数据发给桌面（桌面再做一次协议校验，双保险）。
 *   · **事件只用白名单字段**：`event_id / campaign_id / surface / kind / occurred_at`；
 *     `key_prefix` 由服务端从 HMAC 头取（同 `routes/nodes.ts:321` 口径），不收任何业务数据。
 * 纯函数（`resolveAdFeed` / `recordAdEvents`）与路由壳分离：vitest 喂内存库直跑生产同一份。
 */
import type Database from 'better-sqlite3';
import { Elysia } from 'elysia';
import { randomUUID } from 'node:crypto';
import { AppError, ErrorCode } from '../utils/errors.js';

export interface AdCampaignRow {
  id: string;
  title: string;
  body: string;
  cta_label: string;
  target_url: string;
  weight: number;
  surfaces: string;
  starts_at: string | null;
  ends_at: string | null;
  enabled: number;
  note: string;
}

export interface AdCampaignPublic {
  id: string;
  title: string;
  body: string;
  cta_label: string;
  target_url: string;
  weight: number;
}

export const AD_FIELD_LIMITS = {
  title: 60,
  body: 120,
  cta_label: 10,
  target_url: 500,
  surface: 32,
  event_id: 64,
  campaign_id: 64,
} as const;

export const AD_FEED_MAX = 20;
export const AD_EVENTS_MAX_BATCH = 50;
export const AD_KINDS = ['impression', 'click', 'dismiss'] as const;
export type AdKind = (typeof AD_KINDS)[number];

export const AD_KILL_SWITCH_KEY = 'ads.enabled';

/** 目标链接白名单：仅 https、长度有界、不带凭据段。其余（http/javascript/file/data/空）一律 false。 */
export function isSafeAdTargetUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s || s.length > AD_FIELD_LIMITS.target_url) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    if (!u.hostname) return false;
    if (u.username || u.password) return false;
    return true;
  } catch {
    return false;
  }
}

/** 位名合法：空或 1..32 位小写字母/数字/下划线/逗号/连字符（query 里的 surface）。 */
export function isValidAdSurface(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  if (raw.length > AD_FIELD_LIMITS.surface) return false;
  return /^[a-z0-9_,-]*$/.test(raw);
}

function parseTime(raw: unknown): number | null | 'bad' {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') return 'bad';
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : 'bad';
}

/**
 * 清洗一条 campaign 行 → 可下发形状；不合规/不在窗口/停用 ⇒ `null`。
 * 返回 `{ campaign }` 或 `{ invalid: true }` 由调用方分开计数（窗口外不是 invalid，是「没投」）。
 */
export function sanitizeAdCampaign(
  row: AdCampaignRow,
  nowMs: number,
): { campaign: AdCampaignPublic } | { invalid: true } | null {
  if (!row || typeof row !== 'object') return { invalid: true };
  if (Number(row.enabled) !== 1) return null;
  const title = String(row.title ?? '').trim();
  const body = String(row.body ?? '').trim();
  const cta = String(row.cta_label ?? '').trim() || '了解';
  const url = String(row.target_url ?? '').trim();
  if (!title || title.length > AD_FIELD_LIMITS.title) return { invalid: true };
  if (body.length > AD_FIELD_LIMITS.body) return { invalid: true };
  if (cta.length > AD_FIELD_LIMITS.cta_label) return { invalid: true };
  if (!isSafeAdTargetUrl(url)) return { invalid: true };
  const start = parseTime(row.starts_at);
  const end = parseTime(row.ends_at);
  if (start === 'bad' || end === 'bad') return { invalid: true };
  if (start !== null && start > nowMs) return null;
  if (end !== null && end <= nowMs) return null;
  const wRaw = Number(row.weight);
  const weight = Number.isFinite(wRaw) && wRaw >= 1 ? Math.floor(wRaw) : 1;
  return {
    campaign: {
      id: String(row.id),
      title,
      body,
      cta_label: cta,
      target_url: url,
      weight,
    },
  };
}

/** 全局总开关是否被关掉（`ans_ads_settings['ads.enabled'] === '0'`；无行/其它值 ⇒ 开）。 */
export function adKillSwitchOff(db: Database.Database): boolean {
  try {
    const row = db.prepare('SELECT value FROM ans_ads_settings WHERE key = ?').get(AD_KILL_SWITCH_KEY) as
      | { value?: string }
      | undefined;
    return String(row?.value ?? '1') === '0';
  } catch {
    return false; // 读不到开关表 ⇒ 视为开（不因读故障把广告源整体关死，也不报错）
  }
}

/**
 * 解析 feed。`surface` 空串 = 不按位过滤；否则按逗号拆成请求位集合，`surfaces` 空（=全位）
 * 或逗号列表与请求位有交集即命中（`?surface=idle_card,long_task_card` 一次取两用位）。
 * 排序：weight DESC, id ASC；最多 `AD_FEED_MAX` 条。
 */
export function resolveAdFeed(
  db: Database.Database,
  surface: string,
  nowMs: number,
): { enabled: boolean; campaigns: AdCampaignPublic[]; invalid: number } {
  if (adKillSwitchOff(db)) return { enabled: false, campaigns: [], invalid: 0 };
  const want = String(surface ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const rows = db
    .prepare(
      `SELECT id, title, body, cta_label, target_url, weight, surfaces, starts_at, ends_at, enabled, note
         FROM ans_ad_campaigns WHERE enabled = 1 ORDER BY weight DESC, id ASC`,
    )
    .all() as AdCampaignRow[];
  let invalid = 0;
  const picked: AdCampaignPublic[] = [];
  for (const row of rows) {
    const s = sanitizeAdCampaign(row, nowMs);
    if (s === null) continue;
    if ('invalid' in s) {
      invalid++;
      continue;
    }
    const surfaces = String(row.surfaces ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    if (want.length > 0 && surfaces.length > 0 && !surfaces.some((x) => want.includes(x))) continue;
    picked.push(s.campaign);
  }
  return { enabled: true, campaigns: picked.slice(0, AD_FEED_MAX), invalid };
}

export interface AdEventInput {
  event_id: string;
  campaign_id: string;
  surface: string;
  kind: AdKind;
  occurred_at: string;
}

/**
 * 逐条校验并幂等落入 `ans_ad_events`。
 *   · 未知 campaign / 重复 event_id ⇒ 记 `ignored`（不报错——旧 campaign 下架后迟到的统计不该让整批失败）
 *   · 形状/枚举/时间非法 ⇒ 记 `invalid`
 *   · `occurred_at` 不得晚于 now+5 分钟（允许小钟差）
 */
export function recordAdEvents(
  db: Database.Database,
  keyPrefix: string,
  rawEvents: unknown,
  nowMs: number,
): { accepted: number; ignored: number; invalid: number } {
  const events = Array.isArray(rawEvents) ? rawEvents : [];
  const prefix = String(keyPrefix ?? '').slice(0, 8);
  const existsStmt = db.prepare('SELECT 1 AS x FROM ans_ad_campaigns WHERE id = ?');
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO ans_ad_events (id, event_id, campaign_id, key_prefix, surface, kind, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  let accepted = 0;
  let ignored = 0;
  let invalid = 0;
  for (const item of events) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      invalid++;
      continue;
    }
    const o = item as Record<string, unknown>;
    const eventId = typeof o.event_id === 'string' ? o.event_id.trim() : '';
    const campaignId = typeof o.campaign_id === 'string' ? o.campaign_id.trim() : '';
    const surface = typeof o.surface === 'string' ? o.surface.trim() : '';
    const kind = typeof o.kind === 'string' ? o.kind : '';
    const occurredRaw = typeof o.occurred_at === 'string' ? o.occurred_at : '';
    if (!eventId || eventId.length > AD_FIELD_LIMITS.event_id) {
      invalid++;
      continue;
    }
    if (!campaignId || campaignId.length > AD_FIELD_LIMITS.campaign_id) {
      invalid++;
      continue;
    }
    if (!isValidAdSurface(surface)) {
      invalid++;
      continue;
    }
    if (!(AD_KINDS as readonly string[]).includes(kind)) {
      invalid++;
      continue;
    }
    const t = Date.parse(occurredRaw);
    if (!Number.isFinite(t) || t > nowMs + 5 * 60_000) {
      invalid++;
      continue;
    }
    const known = existsStmt.get(campaignId) as { x?: number } | undefined;
    if (!known) {
      ignored++;
      continue;
    }
    const res = insertStmt.run(randomUUID(), eventId, campaignId, prefix, surface, kind, new Date(t).toISOString());
    if (Number(res.changes) === 1) accepted++;
    else ignored++;
  }
  return { accepted, ignored, invalid };
}

/** 调用方 key 前缀——与 `routes/nodes.ts` 的 `callerKeyPrefix` 同口径（`x-api-key` 前 8 位）。 */
function callerKeyPrefix(request: Request): string {
  return (request.headers.get('x-api-key') ?? '').slice(0, 8);
}

export function adsRoutes(db: Database.Database) {
  return new Elysia({ prefix: '/api/v1' })
    .get('/ads/feed', ({ query }) => {
      const raw = (query as Record<string, unknown> | undefined)?.surface;
      const surface = raw === undefined || raw === null ? '' : String(raw);
      if (!isValidAdSurface(surface)) {
        throw new AppError(ErrorCode.INVALID_REQUEST, 'invalid surface (allowed: a-z 0-9 _ , - up to 32 chars)', 400);
      }
      return { data: resolveAdFeed(db, surface, Date.now()) };
    })
    .post('/ads/events', ({ body, request }) => {
      const o = (body ?? {}) as { events?: unknown };
      if (!Array.isArray(o.events)) {
        throw new AppError(ErrorCode.INVALID_REQUEST, 'events must be an array', 400);
      }
      if (o.events.length > AD_EVENTS_MAX_BATCH) {
        throw new AppError(ErrorCode.INVALID_REQUEST, `too many events (max ${AD_EVENTS_MAX_BATCH} per batch)`, 400);
      }
      return { data: recordAdEvents(db, callerKeyPrefix(request), o.events, Date.now()) };
    });
}
