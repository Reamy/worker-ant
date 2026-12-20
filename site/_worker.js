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
 * zx_20261219_1 S2：新增匿名桌面使用上报端点 `POST /api/desktop/usage`（同一 worker、同一 D1 绑定 `ADS_DB`）。
 *   请求体只收五个白名单字段：`{ install_id, app_version, platform, arch, license_tier }`（体 ≤4KB；不读 IP/UA/Cookie）。
 *   `install_id` 必须是本机随机 UUID v4；`platform ∈ darwin|win32|linux`；`arch ∈ x64|arm64|ia32|arm`；
 *   `license_tier ∈ community|pro|team`。落 `desktop_installs`（首见/最近使用/版本/档位/上报次数 upsert）与
 *   `desktop_usage_days`（按 UTC 日去重）。未绑定 ⇒ 503 `DESKTOP_DB_UNBOUND`；写失败 ⇒ 500 `DESKTOP_STORE_FAILED`。
 * 其它方法 405；OPTIONS 204；非 API 路径交由 `env.ASSETS`（若提供）或 404。
 */

export const ADS_EVENTS_PATH = '/api/ads/events';
export const DESKTOP_USAGE_PATH = '/api/desktop/usage';
export const LICENSE_CLAIM_PATH = '/api/license/claim';
export const LICENSE_WEBHOOK_PATH = '/api/license/webhook/mbd';
export const LICENSE_ADMIN_PREFIX = '/api/admin/';
export const LICENSE_CLAIM_MAX_BODY_BYTES = 4 * 1024;
export const LICENSE_WEBHOOK_MAX_BODY_BYTES = 16 * 1024;
export const LICENSE_ISSUE_MAX_BODY_BYTES = 24 * 1024;
export const LICENSE_TEXT_MAX_LEN = 16384;
export const LICENSE_CLAIM_RATE_WINDOW_MS = 60_000;
export const LICENSE_CLAIM_RATE_MAX = 8;
const ORDER_NO_RE = /^[A-Za-z0-9_-]{4,64}$/;
const FINGERPRINT_RE = /^[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/;
const SKU_RE = /^[a-z0-9-]{1,32}$/;
const LICENSE_TEXT_RE = /^WA-LICENSE-v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const LICENSE_TIERS = ['community', 'pro', 'team'];
const CLAIM_STATUSES = ['pending', 'issued', 'rejected', 'revoked'];
export const DESKTOP_USAGE_MAX_BODY_BYTES = 4 * 1024;
const USAGE_PLATFORMS = ['darwin', 'win32', 'linux'];
const USAGE_ARCHS = ['x64', 'arm64', 'ia32', 'arm'];
const USAGE_TIERS = ['community', 'pro', 'team'];
const INSTALL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const APP_VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]{1,20})?$/;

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

/**
 * 纯函数：校验桌面使用上报载荷（只取五个白名单字段；多余字段忽略；不读 IP/UA）。
 * 返回 `{ ok:true, payload }` 或 `{ ok:false, reason }`。
 */
export function validateDesktopUsagePayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return { ok: false, reason: 'body must be a JSON object' };
  const installId = typeof body.install_id === 'string' ? body.install_id.trim().toLowerCase() : '';
  const appVersion = typeof body.app_version === 'string' ? body.app_version.trim() : '';
  const platform = typeof body.platform === 'string' ? body.platform.trim() : '';
  const arch = typeof body.arch === 'string' ? body.arch.trim() : '';
  const licenseTier = typeof body.license_tier === 'string' ? body.license_tier.trim() : '';
  if (!INSTALL_ID_RE.test(installId)) return { ok: false, reason: 'install_id must be a UUID v4' };
  if (!APP_VERSION_RE.test(appVersion) || appVersion.length > 32) return { ok: false, reason: 'app_version invalid' };
  if (!USAGE_PLATFORMS.includes(platform)) return { ok: false, reason: 'platform must be darwin|win32|linux' };
  if (!USAGE_ARCHS.includes(arch)) return { ok: false, reason: 'arch must be x64|arm64|ia32|arm' };
  if (!USAGE_TIERS.includes(licenseTier)) return { ok: false, reason: 'license_tier must be community|pro|team' };
  return {
    ok: true,
    payload: { install_id: installId, app_version: appVersion, platform, arch, license_tier: licenseTier },
  };
}

async function handleDesktopUsagePost(request, env) {
  const lenHeader = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(lenHeader) && lenHeader > DESKTOP_USAGE_MAX_BODY_BYTES) {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'body too large (max 4KB)' } }, 413);
  }
  let text;
  try {
    text = await request.text();
  } catch {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'unreadable body' } }, 400);
  }
  if (text.length > DESKTOP_USAGE_MAX_BODY_BYTES) {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'body too large (max 4KB)' } }, 413);
  }
  let body;
  try {
    body = JSON.parse(text || '{}');
  } catch {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'invalid JSON' } }, 400);
  }
  const checked = validateDesktopUsagePayload(body);
  if (!checked.ok) return jsonResponse({ error: { code: 'INVALID_REQUEST', message: checked.reason } }, 400);
  const p = checked.payload;
  const db = env && env.ADS_DB;
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
    return jsonResponse(
      {
        error: {
          code: 'DESKTOP_DB_UNBOUND',
          message: 'D1 binding ADS_DB is not configured; bind worker-ant-ads to ADS_DB and redeploy',
        },
      },
      503,
    );
  }
  const upsertSql =
    'INSERT INTO desktop_installs (install_id, first_seen, last_seen, first_version, app_version, platform, arch, license_tier, report_count) ' +
    "VALUES (?, datetime('now'), datetime('now'), ?, ?, ?, ?, ?, 1) " +
    'ON CONFLICT(install_id) DO UPDATE SET ' +
    "last_seen = datetime('now'), app_version = excluded.app_version, platform = excluded.platform, " +
    'arch = excluded.arch, license_tier = excluded.license_tier, report_count = desktop_installs.report_count + 1';
  const daySql =
    "INSERT OR IGNORE INTO desktop_usage_days (install_id, day, app_version, license_tier) VALUES (?, date('now'), ?, ?)";
  try {
    await db.batch([
      db.prepare(upsertSql).bind(p.install_id, p.app_version, p.app_version, p.platform, p.arch, p.license_tier),
      db.prepare(daySql).bind(p.install_id, p.app_version, p.license_tier),
    ]);
  } catch (e) {
    return jsonResponse({ error: { code: 'DESKTOP_STORE_FAILED', message: (e && e.message) || String(e) } }, 500);
  }
  return jsonResponse({ data: { accepted: true } }, 200);
}

/* ── zx_20261220_1 S1：云许可取件柜（订单 / 取件 / 已签发 / 管理端统计） ──────────
 * 边界：Worker 不保存私钥、不验签、不做联网许可校验；只存管理员本地签好的许可文本并原样投递。
 * 隐私：不读取也不落库 IP/UA/Cookie/邮箱/姓名；指纹是桌面既有机器哈希。
 */

function sqlTs(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function safeStrEqual(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  let diff = sa.length ^ sb.length;
  const n = Math.max(sa.length, sb.length);
  for (let i = 0; i < n; i++) diff |= (sa.charCodeAt(i) || 0) ^ (sb.charCodeAt(i) || 0);
  return diff === 0;
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  let out = '';
  for (const b of new Uint8Array(buf)) out += b.toString(16).padStart(2, '0');
  return out;
}

async function readJsonBody(request, maxBytes) {
  const lenHeader = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(lenHeader) && lenHeader > maxBytes) {
    return { ok: false, res: jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'body too large' } }, 413) };
  }
  let text;
  try {
    text = await request.text();
  } catch {
    return { ok: false, res: jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'unreadable body' } }, 400) };
  }
  if (text.length > maxBytes) {
    return { ok: false, res: jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'body too large' } }, 413) };
  }
  try {
    return { ok: true, body: JSON.parse(text || '{}') };
  } catch {
    return { ok: false, res: jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'invalid JSON' } }, 400) };
  }
}

/** 纯函数：校验取件载荷。order_no / fingerprint / sku 白名单形状，不做任何订单真伪判断。 */
export function normalizeLicenseClaimInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return { ok: false, reason: 'body must be a JSON object' };
  const orderNo = typeof body.order_no === 'string' ? body.order_no.trim() : '';
  const fingerprint = typeof body.fingerprint === 'string' ? body.fingerprint.trim().toUpperCase() : '';
  const skuRaw = typeof body.sku === 'string' ? body.sku.trim() : '';
  if (!ORDER_NO_RE.test(orderNo)) return { ok: false, reason: 'order_no must be 4-64 chars of [A-Za-z0-9_-]' };
  if (!FINGERPRINT_RE.test(fingerprint)) return { ok: false, reason: 'fingerprint must be XXXX-XXXX-XXXX-XXXX' };
  if (skuRaw && !SKU_RE.test(skuRaw)) return { ok: false, reason: 'sku must match [a-z0-9-] (max 32)' };
  return { ok: true, value: { order_no: orderNo, fingerprint, sku: skuRaw } };
}

/** 纯函数：管理端手录/核验订单载荷。 */
export function normalizeLicenseOrderInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return { ok: false, reason: 'body must be a JSON object' };
  const orderNo = typeof body.order_no === 'string' ? body.order_no.trim() : '';
  const sku = typeof body.sku === 'string' ? body.sku.trim() : '';
  const amount = Number(body.amount_fen ?? 0);
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) : '';
  const sourceRaw = typeof body.source === 'string' ? body.source.trim() : '';
  const source = ['manual', 'verify', 'sync'].includes(sourceRaw) ? sourceRaw : 'manual';
  const stateRaw = typeof body.state === 'string' ? body.state.trim().toLowerCase() : '';
  const state = stateRaw === '' ? 'paid' : stateRaw;
  if (!['paid', 'unpaid', 'refunded'].includes(state))
    return { ok: false, reason: 'state must be paid|unpaid|refunded' };
  if (!ORDER_NO_RE.test(orderNo)) return { ok: false, reason: 'order_no must be 4-64 chars of [A-Za-z0-9_-]' };
  if (sku && !SKU_RE.test(sku)) return { ok: false, reason: 'sku must match [a-z0-9-] (max 32)' };
  if (!Number.isInteger(amount) || amount < 0 || amount > 1_000_000_000) {
    return { ok: false, reason: 'amount_fen must be a non-negative integer (cents)' };
  }
  return { ok: true, value: { order_no: orderNo, sku, amount_fen: amount, note, source, state } };
}

/** 纯函数：管理端签发票据载荷（只收已签好的文本，不验签、不重签）。 */
export function validateLicenseIssuePayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return { ok: false, reason: 'body must be a JSON object' };
  const licenseText = typeof body.license_text === 'string' ? body.license_text.trim() : '';
  if (licenseText.length === 0 || licenseText.length > LICENSE_TEXT_MAX_LEN || !LICENSE_TEXT_RE.test(licenseText)) {
    return { ok: false, reason: 'license_text must be single-line WA-LICENSE-v1.<payload>.<sig> (max 16384 chars)' };
  }
  const tier = typeof body.tier === 'string' ? body.tier.trim() : '';
  if (!LICENSE_TIERS.includes(tier)) return { ok: false, reason: 'tier must be community|pro|team' };
  let expiresAt = null;
  if (body.expires_at !== undefined && body.expires_at !== null && body.expires_at !== '') {
    if (typeof body.expires_at !== 'string') return { ok: false, reason: 'expires_at must be ISO date string or null' };
    const t = Date.parse(body.expires_at);
    if (!Number.isFinite(t)) return { ok: false, reason: 'expires_at invalid' };
    expiresAt = new Date(t).toISOString();
  }
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) : '';
  return { ok: true, value: { license_text: licenseText, tier, expires_at: expiresAt, note } };
}

function d1Ready(env) {
  const db = env && env.ADS_DB;
  return db && typeof db.prepare === 'function' ? db : null;
}

function claimRowToPayload(row, withText) {
  return {
    order_no: row.order_no,
    claim_id: Number(row.id),
    status: row.status,
    sku: row.sku || '',
    tier: row.tier || null,
    expires_at: row.expires_at || null,
    requested_at: row.created_at,
    ...(withText && row.status === 'issued' && row.license_text ? { license_text: row.license_text } : {}),
  };
}

async function handleLicenseClaimPost(request, env, nowMs) {
  const parsed = await readJsonBody(request, LICENSE_CLAIM_MAX_BODY_BYTES);
  if (!parsed.ok) return parsed.res;
  const checked = normalizeLicenseClaimInput(parsed.body);
  if (!checked.ok) return jsonResponse({ error: { code: 'INVALID_REQUEST', message: checked.reason } }, 400);
  const db = d1Ready(env);
  if (!db) {
    return jsonResponse(
      {
        error: {
          code: 'LICENSE_DB_UNBOUND',
          message: 'D1 binding ADS_DB is not configured; bind worker-ant-ads to ADS_DB and redeploy',
        },
      },
      503,
    );
  }
  const v = checked.value;
  const now = sqlTs(nowMs);
  try {
    let row = await db
      .prepare(
        'SELECT id, order_no, fingerprint, sku, status, license_text, tier, expires_at, created_at, updated_at ' +
          'FROM license_claims WHERE order_no = ? AND fingerprint = ?',
      )
      .bind(v.order_no, v.fingerprint)
      .first();
    if (!row) {
      const windowStart = sqlTs(nowMs - LICENSE_CLAIM_RATE_WINDOW_MS);
      const cnt = await db
        .prepare('SELECT COUNT(*) AS c FROM license_claims WHERE order_no = ? AND created_at >= ?')
        .bind(v.order_no, windowStart)
        .first();
      if (Number(cnt && cnt.c) >= LICENSE_CLAIM_RATE_MAX) {
        return jsonResponse(
          {
            error: {
              code: 'TOO_MANY_CLAIMS',
              message: `too many claim requests for this order in 60s (max ${LICENSE_CLAIM_RATE_MAX})`,
            },
          },
          429,
        );
      }
      await db
        .prepare(
          "INSERT OR IGNORE INTO license_claims (order_no, fingerprint, sku, status, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, ?)",
        )
        .bind(v.order_no, v.fingerprint, v.sku, now, now)
        .run();
      row = await db
        .prepare(
          'SELECT id, order_no, fingerprint, sku, status, license_text, tier, expires_at, created_at, updated_at ' +
            'FROM license_claims WHERE order_no = ? AND fingerprint = ?',
        )
        .bind(v.order_no, v.fingerprint)
        .first();
    }
    if (!row)
      return jsonResponse({ error: { code: 'LICENSE_STORE_FAILED', message: 'claim row missing after insert' } }, 500);
    return jsonResponse({ data: claimRowToPayload(row, true) }, 200);
  } catch (e) {
    return jsonResponse({ error: { code: 'LICENSE_STORE_FAILED', message: (e && e.message) || String(e) } }, 500);
  }
}

/** 预留 webhook 入口（本店未开通闪电支付，callback_url 当前不生效；只入账待审订单、不自动签发）。 */
async function handleLicenseWebhookPost(request, env, nowMs) {
  const parsed = await readJsonBody(request, LICENSE_WEBHOOK_MAX_BODY_BYTES);
  if (!parsed.ok) return parsed.res;
  const body = parsed.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'body must be a JSON object' } }, 400);
  }
  const data = body.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : body;
  const orderNo = String(
    data.out_trade_no ?? data.out_order_id ?? data.order_id ?? data.orderid ?? body.out_trade_no ?? '',
  ).trim();
  if (!ORDER_NO_RE.test(orderNo)) {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'order number missing or invalid' } }, 400);
  }
  const type = typeof body.type === 'string' ? body.type : '';
  const state = String(body.state ?? data.state ?? '').toLowerCase();
  const paid = type === 'charge_succeeded' || state === 'success' || state === 'paid';
  if (!paid) return jsonResponse({ data: { accepted: false, ignored: true, reason: 'not_paid' } }, 200);
  const skuRaw = String(data.sku ?? body.sku ?? '').trim();
  const sku = skuRaw && SKU_RE.test(skuRaw) ? skuRaw : '';
  const amountRaw = Number(data.amount ?? data.orderamount ?? body.amount ?? 0);
  const amountFen = Number.isFinite(amountRaw) && amountRaw >= 0 ? Math.round(amountRaw) : 0;
  const db = d1Ready(env);
  if (!db) {
    return jsonResponse(
      {
        error: {
          code: 'LICENSE_DB_UNBOUND',
          message: 'D1 binding ADS_DB is not configured; bind worker-ant-ads to ADS_DB and redeploy',
        },
      },
      503,
    );
  }
  const now = sqlTs(nowMs);
  try {
    await db
      .prepare(
        'INSERT INTO license_orders (order_no, sku, amount_fen, state, source, note, created_at, updated_at) ' +
          "VALUES (?, ?, ?, 'paid', 'webhook', '', ?, ?) " +
          'ON CONFLICT(order_no) DO UPDATE SET ' +
          "sku = CASE WHEN excluded.sku <> '' THEN excluded.sku ELSE license_orders.sku END, " +
          'amount_fen = excluded.amount_fen, state = excluded.state, ' +
          "source = CASE WHEN license_orders.source = 'manual' THEN 'manual' ELSE excluded.source END, " +
          'updated_at = excluded.updated_at',
      )
      .bind(orderNo, sku, amountFen, now, now)
      .run();
    return jsonResponse({ data: { accepted: true, order_no: orderNo, source: 'webhook' } }, 200);
  } catch (e) {
    return jsonResponse({ error: { code: 'LICENSE_STORE_FAILED', message: (e && e.message) || String(e) } }, 500);
  }
}

function adminAuthFailure(request, env) {
  const expected = env && typeof env.LICENSE_ADMIN_TOKEN === 'string' ? env.LICENSE_ADMIN_TOKEN.trim() : '';
  if (!expected) {
    return jsonResponse(
      {
        error: {
          code: 'ADMIN_DISABLED',
          message: 'LICENSE_ADMIN_TOKEN is not configured; set it via wrangler pages secret put',
        },
      },
      503,
    );
  }
  const header = request.headers.get('authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(header);
  const given = m ? m[1].trim() : '';
  if (!given || !safeStrEqual(given, expected)) {
    return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'missing or invalid admin token' } }, 401);
  }
  return null;
}

function clampInt(raw, min, max, dflt) {
  if (raw === null || raw === undefined || raw === '') return dflt;
  const n = Number(raw);
  if (!Number.isFinite(n)) return dflt;
  const i = Math.trunc(n);
  return i < min ? min : i > max ? max : i;
}

function decodeLicensePayload(licenseText) {
  try {
    const parts = String(licenseText || '').split('.');
    if (parts.length < 3) return null;
    let b = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b.length % 4 === 0 ? '' : '='.repeat(4 - (b.length % 4));
    b += pad;
    let json;
    if (typeof atob === 'function') {
      const bin = atob(b);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      json = new TextDecoder().decode(bytes);
    } else if (typeof Buffer !== 'undefined') {
      json = Buffer.from(b, 'base64').toString('utf8');
    } else {
      return null;
    }
    const o = JSON.parse(json);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
  } catch {
    return null;
  }
}
export { decodeLicensePayload };

async function adminClaimRow(row, withText) {
  const full = await sha256Hex(row.license_text || '');
  const payload = withText && row.license_text ? decodeLicensePayload(row.license_text) : null;
  const devices = payload && Array.isArray(payload.devices) ? payload.devices.map((x) => String(x)) : [];
  const out = {
    id: Number(row.id),
    order_no: row.order_no,
    fingerprint: row.fingerprint,
    sku: row.sku || '',
    status: row.status,
    tier: row.tier || null,
    expires_at: row.expires_at || null,
    note: row.note || '',
    created_at: row.created_at,
    updated_at: row.updated_at,
    has_license: Boolean(withText && row.license_text),
    license_sha256: withText && row.license_text ? full.slice(0, 12) : null,
    license_bytes: withText && row.license_text ? row.license_text.length : 0,
    devices,
    license_devices_count: devices.length,
  };
  return out;
}

function claimsSelectSql(whereStatus) {
  return (
    'SELECT id, order_no, fingerprint, sku, status, license_text, tier, expires_at, note, created_at, updated_at ' +
    'FROM license_claims' +
    (whereStatus ? ' WHERE status = ?' : '') +
    ' ORDER BY id DESC LIMIT ? OFFSET ?'
  );
}

async function handleAdminRequest(request, env, url, nowMs) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
  const authFail = adminAuthFailure(request, env);
  if (authFail) return authFail;
  const db = d1Ready(env);
  if (!db) {
    return jsonResponse(
      {
        error: {
          code: 'LICENSE_DB_UNBOUND',
          message: 'D1 binding ADS_DB is not configured; bind worker-ant-ads to ADS_DB and redeploy',
        },
      },
      503,
    );
  }
  const path = url.pathname;
  const method = request.method;
  try {
    if (path === LICENSE_ADMIN_PREFIX + 'orders') {
      if (method === 'GET') {
        const limit = clampInt(url.searchParams.get('limit'), 1, 200, 100);
        const offset = clampInt(url.searchParams.get('offset'), 0, 1_000_000, 0);
        const orderRows =
          (
            await db
              .prepare(
                'SELECT order_no, sku, amount_fen, state, source, note, created_at, updated_at FROM license_orders ORDER BY updated_at DESC, order_no ASC LIMIT ? OFFSET ?',
              )
              .bind(limit, offset)
              .all()
          ).results || [];
        const orders = [];
        for (const o of orderRows) {
          const cr =
            (
              await db
                .prepare(
                  'SELECT id, order_no, fingerprint, sku, status, tier, expires_at, note, created_at, updated_at FROM license_claims WHERE order_no = ? ORDER BY id DESC',
                )
                .bind(o.order_no)
                .all()
            ).results || [];
          orders.push({
            order_no: o.order_no,
            sku: o.sku,
            amount_fen: Number(o.amount_fen || 0),
            state: o.state,
            source: o.source,
            note: o.note,
            created_at: o.created_at,
            updated_at: o.updated_at,
            claims: cr.map((c) => ({
              id: Number(c.id),
              fingerprint: c.fingerprint,
              sku: c.sku || '',
              status: c.status,
              tier: c.tier || null,
              expires_at: c.expires_at || null,
              note: c.note || '',
              created_at: c.created_at,
              updated_at: c.updated_at,
            })),
          });
        }
        return jsonResponse({ data: { orders, limit, offset } }, 200);
      }
      if (method === 'POST') {
        const parsed = await readJsonBody(request, LICENSE_CLAIM_MAX_BODY_BYTES);
        if (!parsed.ok) return parsed.res;
        const checked = normalizeLicenseOrderInput(parsed.body);
        if (!checked.ok) return jsonResponse({ error: { code: 'INVALID_REQUEST', message: checked.reason } }, 400);
        const v = checked.value;
        const now = sqlTs(nowMs);
        await db
          .prepare(
            'INSERT INTO license_orders (order_no, sku, amount_fen, state, source, note, created_at, updated_at) ' +
              'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
              'ON CONFLICT(order_no) DO UPDATE SET ' +
              "sku = CASE WHEN excluded.sku <> '' THEN excluded.sku ELSE license_orders.sku END, " +
              'amount_fen = excluded.amount_fen, state = excluded.state, source = excluded.source, ' +
              "note = CASE WHEN excluded.note <> '' THEN excluded.note ELSE license_orders.note END, " +
              'updated_at = excluded.updated_at',
          )
          .bind(v.order_no, v.sku, v.amount_fen, v.state, v.source, v.note, now, now)
          .run();
        const order = await db
          .prepare(
            'SELECT order_no, sku, amount_fen, state, source, note, created_at, updated_at FROM license_orders WHERE order_no = ?',
          )
          .bind(v.order_no)
          .first();
        return jsonResponse({ data: { order } }, 200);
      }
      return jsonResponse({ error: { code: 'METHOD_NOT_ALLOWED', message: 'use GET or POST' } }, 405, {
        allow: 'GET, POST, OPTIONS',
      });
    }

    if (path === LICENSE_ADMIN_PREFIX + 'claims' && method === 'GET') {
      const status = (url.searchParams.get('status') || 'all').trim();
      if (status !== 'all' && !CLAIM_STATUSES.includes(status)) {
        return jsonResponse(
          { error: { code: 'INVALID_REQUEST', message: 'status must be pending|issued|rejected|revoked|all' } },
          400,
        );
      }
      const limit = clampInt(url.searchParams.get('limit'), 1, 200, 100);
      const offset = clampInt(url.searchParams.get('offset'), 0, 1_000_000, 0);
      const rows =
        (
          await (status === 'all'
            ? db.prepare(claimsSelectSql(false)).bind(limit, offset).all()
            : db.prepare(claimsSelectSql(true)).bind(status, limit, offset).all())
        ).results || [];
      const claims = [];
      for (const r of rows) claims.push(await adminClaimRow(r, true));
      return jsonResponse({ data: { claims, limit, offset } }, 200);
    }

    if (path === LICENSE_ADMIN_PREFIX + 'overview' && method === 'GET') {
      const days = clampInt(url.searchParams.get('days'), 1, 365, 30);
      const sinceMs = nowMs - days * 86_400_000;
      const sinceIso = new Date(sinceMs).toISOString();
      const sinceDay = sinceIso.slice(0, 10);
      const claimRows =
        (await db.prepare('SELECT status, COUNT(*) AS c FROM license_claims GROUP BY status').all()).results || [];
      const claims = { pending: 0, issued: 0, rejected: 0, revoked: 0, total: 0 };
      for (const r of claimRows) {
        const c = Number(r.c || 0);
        if (r.status in claims) claims[r.status] = c;
        claims.total += c;
      }
      const ordersRow = await db.prepare('SELECT COUNT(*) AS c FROM license_orders').first();
      const revRow = await db
        .prepare(
          "SELECT COUNT(*) AS orders, SUM(CASE WHEN state = 'paid' THEN 1 ELSE 0 END) AS paid_orders, SUM(CASE WHEN state = 'paid' THEN amount_fen ELSE 0 END) AS paid_fen FROM license_orders",
        )
        .first();
      const revSkuRows =
        (
          await db
            .prepare(
              "SELECT sku, COUNT(*) AS c, SUM(CASE WHEN state = 'paid' THEN amount_fen ELSE 0 END) AS fen FROM license_orders GROUP BY sku ORDER BY fen DESC, c DESC",
            )
            .all()
        ).results || [];
      const revSourceRows =
        (
          await db
            .prepare(
              "SELECT source, COUNT(*) AS c, SUM(CASE WHEN state = 'paid' THEN amount_fen ELSE 0 END) AS fen FROM license_orders GROUP BY source ORDER BY fen DESC, c DESC",
            )
            .all()
        ).results || [];
      const adsRows =
        (
          await db
            .prepare(
              'SELECT campaign_id, surface, substr(occurred_at, 1, 10) AS day, kind, COUNT(*) AS c ' +
                'FROM ad_events WHERE occurred_at >= ? GROUP BY campaign_id, surface, day, kind ORDER BY day DESC, campaign_id ASC, surface ASC',
            )
            .bind(sinceIso)
            .all()
        ).results || [];
      const ads = adsRows.map((r) => ({
        campaign_id: String(r.campaign_id),
        surface: String(r.surface),
        day: String(r.day),
        kind: String(r.kind),
        count: Number(r.c || 0),
      }));
      const usageTotal = await db
        .prepare(
          'SELECT COUNT(*) AS total, ' +
            'SUM(CASE WHEN last_seen >= ? THEN 1 ELSE 0 END) AS active_24h, ' +
            'SUM(CASE WHEN last_seen >= ? THEN 1 ELSE 0 END) AS active_7d FROM desktop_installs',
        )
        .bind(sqlTs(nowMs - 86_400_000), sqlTs(nowMs - 7 * 86_400_000))
        .first();
      const byTierRows =
        (
          await db
            .prepare(
              'SELECT license_tier, COUNT(*) AS c, MAX(last_seen) AS last_used FROM desktop_installs GROUP BY license_tier ORDER BY c DESC',
            )
            .all()
        ).results || [];
      const byVersionRows =
        (
          await db
            .prepare(
              'SELECT app_version, COUNT(*) AS c FROM desktop_installs GROUP BY app_version ORDER BY c DESC LIMIT 20',
            )
            .all()
        ).results || [];
      const byPlatformRows =
        (
          await db
            .prepare(
              'SELECT platform, arch, COUNT(*) AS c FROM desktop_installs GROUP BY platform, arch ORDER BY c DESC',
            )
            .all()
        ).results || [];
      const dailyRows =
        (
          await db
            .prepare(
              'SELECT day, COUNT(*) AS dau FROM desktop_usage_days WHERE day >= ? GROUP BY day ORDER BY day DESC LIMIT 60',
            )
            .bind(sinceDay)
            .all()
        ).results || [];
      const recentRows =
        (
          await db
            .prepare(
              'SELECT install_id, app_version, platform, arch, license_tier, last_seen FROM desktop_installs ORDER BY last_seen DESC LIMIT 10',
            )
            .all()
        ).results || [];
      return jsonResponse(
        {
          data: {
            generated_at: new Date(nowMs).toISOString(),
            days,
            since: sinceIso,
            claims,
            orders: Number((ordersRow && ordersRow.c) || 0),
            revenue: {
              orders: Number((revRow && revRow.orders) || 0),
              paid_orders: Number((revRow && revRow.paid_orders) || 0),
              paid_fen: Number((revRow && revRow.paid_fen) || 0),
              by_sku: revSkuRows.map((r) => ({
                sku: String(r.sku || ''),
                orders: Number(r.c || 0),
                paid_fen: Number(r.fen || 0),
              })),
              by_source: revSourceRows.map((r) => ({
                source: String(r.source || ''),
                orders: Number(r.c || 0),
                paid_fen: Number(r.fen || 0),
              })),
            },
            ads,
            usage: {
              total: Number((usageTotal && usageTotal.total) || 0),
              active_24h: Number((usageTotal && usageTotal.active_24h) || 0),
              active_7d: Number((usageTotal && usageTotal.active_7d) || 0),
              by_tier: byTierRows.map((r) => ({
                license_tier: r.license_tier,
                count: Number(r.c || 0),
                last_used: r.last_used || null,
              })),
              by_version: byVersionRows.map((r) => ({ app_version: r.app_version, count: Number(r.c || 0) })),
              by_platform: byPlatformRows.map((r) => ({ platform: r.platform, arch: r.arch, count: Number(r.c || 0) })),
              daily: dailyRows.map((r) => ({ day: r.day, dau: Number(r.dau || 0) })),
              recent: recentRows.map((r) => ({
                install_short: String(r.install_id || '').slice(0, 8),
                app_version: r.app_version,
                platform: r.platform,
                arch: r.arch,
                license_tier: r.license_tier,
                last_seen: r.last_seen,
              })),
            },
          },
        },
        200,
      );
    }

    const claimAction = /^\/api\/admin\/claims\/(\d+)\/(issue|reject|revoke)$/.exec(path);
    if (claimAction) {
      if (method !== 'POST') {
        return jsonResponse({ error: { code: 'METHOD_NOT_ALLOWED', message: 'use POST' } }, 405, {
          allow: 'POST, OPTIONS',
        });
      }
      const id = Number(claimAction[1]);
      const action = claimAction[2];
      const parsed = await readJsonBody(
        request,
        action === 'issue' ? LICENSE_ISSUE_MAX_BODY_BYTES : LICENSE_CLAIM_MAX_BODY_BYTES,
      );
      if (!parsed.ok) return parsed.res;
      const now = sqlTs(nowMs);
      const existing = await db
        .prepare(
          'SELECT id, order_no, fingerprint, sku, status, license_text, tier, expires_at, note, created_at, updated_at FROM license_claims WHERE id = ?',
        )
        .bind(id)
        .first();
      if (!existing) return jsonResponse({ error: { code: 'CLAIM_NOT_FOUND', message: 'claim not found' } }, 404);
      if (action === 'issue') {
        const checked = validateLicenseIssuePayload(parsed.body);
        if (!checked.ok) return jsonResponse({ error: { code: 'INVALID_REQUEST', message: checked.reason } }, 400);
        const v = checked.value;
        await db
          .prepare(
            "UPDATE license_claims SET status = 'issued', license_text = ?, tier = ?, expires_at = ?, note = CASE WHEN ? <> '' THEN ? ELSE note END, updated_at = ? WHERE id = ?",
          )
          .bind(v.license_text, v.tier, v.expires_at, v.note, v.note, now, id)
          .run();
      } else if (action === 'reject') {
        if (existing.status !== 'pending') {
          return jsonResponse(
            { error: { code: 'INVALID_STATE', message: `cannot reject claim in status ${existing.status}` } },
            409,
          );
        }
        const note =
          parsed.body && typeof parsed.body === 'object' && typeof parsed.body.note === 'string'
            ? parsed.body.note.trim().slice(0, 200)
            : '';
        await db
          .prepare(
            "UPDATE license_claims SET status = 'rejected', license_text = '', tier = '', expires_at = NULL, note = CASE WHEN ? <> '' THEN ? ELSE note END, updated_at = ? WHERE id = ?",
          )
          .bind(note, note, now, id)
          .run();
      } else {
        if (existing.status !== 'issued') {
          return jsonResponse(
            { error: { code: 'INVALID_STATE', message: `cannot revoke claim in status ${existing.status}` } },
            409,
          );
        }
        await db
          .prepare("UPDATE license_claims SET status = 'revoked', license_text = '', updated_at = ? WHERE id = ?")
          .bind(now, id)
          .run();
      }
      const row = await db
        .prepare(
          'SELECT id, order_no, fingerprint, sku, status, license_text, tier, expires_at, note, created_at, updated_at FROM license_claims WHERE id = ?',
        )
        .bind(id)
        .first();
      return jsonResponse({ data: { claim: await adminClaimRow(row, true) } }, 200);
    }

    return jsonResponse({ error: { code: 'NOT_FOUND', message: 'admin route not found' } }, 404);
  } catch (e) {
    return jsonResponse({ error: { code: 'ADMIN_STORE_FAILED', message: (e && e.message) || String(e) } }, 500);
  }
}

export async function handleAdsEventRequest(request, env, nowMs = Date.now()) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return jsonResponse({ error: { code: 'INVALID_REQUEST', message: 'bad url' } }, 400);
  }
  const isAds = url.pathname === ADS_EVENTS_PATH;
  const isUsage = url.pathname === DESKTOP_USAGE_PATH;
  const isClaim = url.pathname === LICENSE_CLAIM_PATH;
  const isWebhook = url.pathname === LICENSE_WEBHOOK_PATH;
  const isAdmin = url.pathname.startsWith(LICENSE_ADMIN_PREFIX);
  if (!isAds && !isUsage && !isClaim && !isWebhook && !isAdmin) {
    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') return env.ASSETS.fetch(request);
    return jsonResponse({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
  if (isAdmin) return handleAdminRequest(request, env, url, nowMs);
  if (isClaim || isWebhook) {
    if (request.method !== 'POST') {
      return jsonResponse({ error: { code: 'METHOD_NOT_ALLOWED', message: 'use POST' } }, 405, {
        allow: 'POST, OPTIONS',
      });
    }
    return isClaim ? handleLicenseClaimPost(request, env, nowMs) : handleLicenseWebhookPost(request, env, nowMs);
  }
  if (request.method !== 'POST')
    return jsonResponse({ error: { code: 'METHOD_NOT_ALLOWED', message: 'use POST' } }, 405, {
      allow: 'POST, OPTIONS',
    });
  return isAds ? handleAdsEventPost(request, env, nowMs) : handleDesktopUsagePost(request, env);
}

export default {
  async fetch(request, env) {
    return handleAdsEventRequest(request, env);
  },
};
