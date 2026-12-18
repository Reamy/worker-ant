/**
 * zx_20261218_15 S3：工蚁统一匿名广告事件端点（Cloudflare Pages Advanced Mode）。
 *
 * 路由：`POST /api/ads/events`（`site/_routes.json` 仅把 `/api/ads/*` 交给本 worker，其它静态资源照走 CDN）。
 * 契约（与 ANS `/api/v1/ads/events` 同白名单）：
 *   请求体 `{ events: [{ event_id, campaign_id, surface, kind, occurred_at }] }`，单批 ≤50、体 ≤64KB；
 *   `kind ∈ impression|click|dismiss`；`occurred_at` 合法且不晚于 now+5 分钟；
 *   响应 `{ data: { accepted, ignored, invalid } }`；重复 `event_id` 计 ignored（D1 主键 `INSERT OR IGNORE`）。
 * 隐私：不读取/不落库 IP、UA、Cookie、用户标识；只写事件五字段 + received_at（D1 默认 datetime('now')）。
 * 绑定：D1 database binding `ADS_DB`（变量名固定；建表 SQL 见 scripts/ads-events-d1.sql）。
 *   未绑定 ⇒ 503 `{ error: { code: 'ADS_DB_UNBOUND', message: ... } }`（桌面端保留待报，绑定后自动重试）。
 * 其它方法 405；OPTIONS 204；非 `/api/ads/events` 路径交由 `env.ASSETS`（若提供）或 404。
 */

export const ADS_EVENTS_PATH = '/api/ads/events';
export const ADS_EVENTS_MAX_BATCH = 50;
export const ADS_EVENTS_MAX_BODY_BYTES = 64 * 1024;
const KINDS = ['impression', 'click', 'dismiss'];
const FIELD_MAX = { event_id: 64, campaign_id: 64, surface: 32 };

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders },
  });
}

function isValidSurface(raw) {
  return typeof raw === 'string' && raw.length <= FIELD_MAX.surface && /^[a-z0-9_,-]*$/.test(raw);
}

/**
 * 纯函数：校验并归一事件数组。返回 `{ valid: [{ event_id, campaign_id, surface, kind, occurred_at }], invalid }`。
 * 时间归一为 ISO 字符串；`occurred_at` 晚于 now+5 分钟或非法 ⇒ invalid。
 */
export function validateAdEventBatch(events, nowMs = Date.now()) {
  if (!Array.isArray(events)) return { valid: [], invalid: 0 };
  const valid = [];
  let invalid = 0;
  for (const item of events) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      invalid++;
      continue;
    }
    const eventId = typeof item.event_id === 'string' ? item.event_id.trim() : '';
    const campaignId = typeof item.campaign_id === 'string' ? item.campaign_id.trim() : '';
    const surface = typeof item.surface === 'string' ? item.surface.trim() : '';
    const kind = typeof item.kind === 'string' ? item.kind : '';
    const occurredRaw = typeof item.occurred_at === 'string' ? item.occurred_at : '';
    if (!eventId || eventId.length > FIELD_MAX.event_id) {
      invalid++;
      continue;
    }
    if (!campaignId || campaignId.length > FIELD_MAX.campaign_id) {
      invalid++;
      continue;
    }
    if (!isValidSurface(surface)) {
      invalid++;
      continue;
    }
    if (!KINDS.includes(kind)) {
      invalid++;
      continue;
    }
    const t = Date.parse(occurredRaw);
    if (!Number.isFinite(t) || t > nowMs + 5 * 60_000) {
      invalid++;
      continue;
    }
    valid.push({ event_id: eventId, campaign_id: campaignId, surface, kind, occurred_at: new Date(t).toISOString() });
  }
  return { valid, invalid };
}

async function handleAdsEventPost(request, env, nowMs = Date.now()) {
  const lenHeader = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(lenHeader) && lenHeader > ADS_EVENTS_MAX_BODY_BYTES) {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'body too large (max 64KB)' } }, 413);
  }
  let text;
  try {
    text = await request.text();
  } catch {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'unreadable body' } }, 400);
  }
  if (text.length > ADS_EVENTS_MAX_BODY_BYTES) {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'body too large (max 64KB)' } }, 413);
  }
  let body;
  try {
    body = JSON.parse(text || '{}');
  } catch {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'invalid JSON' } }, 400);
  }
  const rawEvents = body && typeof body === 'object' ? body.events : undefined;
  if (!Array.isArray(rawEvents)) {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'events must be an array' } }, 400);
  }
  if (rawEvents.length > ADS_EVENTS_MAX_BATCH) {
    return jsonResponse(
      { error: { code: 'INVALID_REQUEST', message: `too many events (max ${ADS_EVENTS_MAX_BATCH} per batch)` } },
      400,
    );
  }
  const { valid, invalid } = validateAdEventBatch(rawEvents, nowMs);
  if (invalid === rawEvents.length) {
    return jsonResponse({ data: { accepted: 0, ignored: 0, invalid } }, 200);
  }

  const db = env && env.ADS_DB;
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
    return jsonResponse(
      {
        error: {
          code: 'ADS_DB_UNBOUND',
          message: 'D1 binding ADS_DB is not configured; bind worker-ant-ads to ADS_DB and redeploy',
        },
      },
      503,
    );
  }

  const sql =
    'INSERT OR IGNORE INTO ad_events (event_id, campaign_id, surface, kind, occurred_at) VALUES (?, ?, ?, ?, ?)';
  let results;
  try {
    const stmts = valid.map((e) => db.prepare(sql).bind(e.event_id, e.campaign_id, e.surface, e.kind, e.occurred_at));
    results = await db.batch(stmts);
  } catch (e) {
    return jsonResponse({ error: { code: 'ADS_STORE_FAILED', message: (e && e.message) || String(e) } }, 500);
  }
  let accepted = 0;
  if (Array.isArray(results)) {
    for (const r of results) {
      const changes = Number((r && r.meta && r.meta.changes) ?? 0);
      if (changes > 0) accepted++;
    }
  }
  const ignored = valid.length - accepted;
  return jsonResponse({ data: { accepted, ignored, invalid } }, 200);
}

export async function handleAdsEventRequest(request, env, nowMs = Date.now()) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'bad url' } }, 400);
  }
  if (url.pathname !== ADS_EVENTS_PATH) {
    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') return env.ASSETS.fetch(request);
    return jsonResponse({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
  if (request.method !== 'POST')
    return jsonResponse({ error: { code: 'METHOD_NOT_ALLOWED', message: 'use POST' } }, 405, {
      allow: 'POST, OPTIONS',
    });
  return handleAdsEventPost(request, env, nowMs);
}

export default {
  async fetch(request, env) {
    return handleAdsEventRequest(request, env);
  },
};
