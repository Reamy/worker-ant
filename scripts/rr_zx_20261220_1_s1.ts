/**
 * zx_20261220_1 S1 受控复跑 —— Cloudflare 许可取件与订单服务（site/_worker.js + D1）。
 *
 * 判据（忠实于方案 zx_20261220_1 §S1）：
 *   V 纯校验：claim / order / issue 载荷白名单形状与边界。
 *   C 取件：首提建 pending、同 (order_no,fingerprint) 幂等、非法 400、超大体 413、GET 405、OPTIONS 204、
 *     未绑 D1 503、60s 同订单第 9 个新指纹 429、跨窗恢复。
 *   A 管理端：缺 token 503 ADMIN_DISABLED、错/缺 token 401、手录订单 upsert、签发/拒绝/吊销状态机、
 *     issue 校验、claim 取回文本与元数据、列表不泄 license_text、overview 精确聚合。
 *   W webhook 预留：非支付忽略、支付入账不自动签发、manual 不被 webhook 改来源。
 *   K 静态：SQL 表无 IP/UA/邮箱列；_routes.json 含四组路径；Worker 无 node: 导入/私钥/明文 token。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟；零网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  handleAdsEventRequest,
  LICENSE_ADMIN_PREFIX,
  LICENSE_CLAIM_MAX_BODY_BYTES,
  LICENSE_CLAIM_PATH,
  LICENSE_CLAIM_RATE_MAX,
  LICENSE_WEBHOOK_PATH,
  normalizeLicenseClaimInput,
  normalizeLicenseOrderInput,
  validateLicenseIssuePayload,
} from '../site/_worker.js';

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

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const sqlTs = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const FP1 = 'AAAA-BBBB-CCCC-DDDD';
const FP2 = '1111-2222-3333-4444';
const GOOD_LICENSE = 'WA-LICENSE-v1.eyJ2IjoxLCJ0aWVyIjoicHJvIn0.SGVsbG9TaWduYXR1cmU';

function wrapStatement(sqlite: DatabaseSync, sql: string, args: unknown[]) {
  return {
    async first(col?: string) {
      const row = sqlite.prepare(sql).get(...(args as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      return col ? row[col] : row;
    },
    async all() {
      const results = sqlite.prepare(sql).all(...(args as never[])) as Array<Record<string, unknown>>;
      return { results, success: true };
    },
    async run() {
      const info = sqlite.prepare(sql).run(...(args as never[])) as { changes?: number | bigint; lastInsertRowid?: number | bigint };
      return { meta: { changes: Number(info.changes ?? 0), last_row_id: Number(info.lastInsertRowid ?? 0) }, success: true };
    },
  };
}

function createMockD1(sqlite: DatabaseSync) {
  return {
    prepare(sql: string) {
      return Object.assign(wrapStatement(sqlite, sql, []), {
        bind(...args: unknown[]) { return wrapStatement(sqlite, sql, args); },
      });
    },
    async batch(stmts: Array<{ run(): Promise<unknown> }>) {
      const out: unknown[] = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

function mkEnv(token: string | null = 'test-admin-token') {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(read('scripts/license-d1.sql'));
  sqlite.exec(read('scripts/ads-events-d1.sql'));
  sqlite.exec(read('scripts/desktop-usage-d1.sql'));
  const env: Record<string, unknown> = { ADS_DB: createMockD1(sqlite) };
  if (token !== null) env.LICENSE_ADMIN_TOKEN = token;
  return { sqlite, env };
}

async function call(
  pathname: string,
  method: string,
  env: Record<string, unknown>,
  body?: unknown,
  headers: Record<string, string> = {},
  nowMs: number = NOW,
): Promise<{ status: number; body: any }> {
  const init: RequestInit = { method, headers: { ...headers } };
  if (body !== undefined) {
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await handleAdsEventRequest(new Request('https://workerant.cn' + pathname, init), env as never, nowMs);
  const text = await res.text();
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

const adminHeaders = (token = 'test-admin-token') => ({ authorization: `Bearer ${token}` });

async function main(): Promise<void> {
  console.log('\n【V】纯校验');
  {
    const ok1 = normalizeLicenseClaimInput({ order_no: 'ORD-1234', fingerprint: FP1.toLowerCase(), sku: 'pro-yearly' });
    ok(ok1.ok === true && ok1.value.fingerprint === FP1 && ok1.value.sku === 'pro-yearly', 'V-1 claim 合法：指纹归一大写');
    ok(normalizeLicenseClaimInput({ order_no: 'ab', fingerprint: FP1 }).ok === false, 'V-2 order_no 过短被拒');
    ok(normalizeLicenseClaimInput({ order_no: 'ORD-1234', fingerprint: 'BAD' }).ok === false, 'V-3 指纹形状错误被拒');
    ok(normalizeLicenseClaimInput({ order_no: 'ORD-1234', fingerprint: FP1, sku: 'BAD SKU' }).ok === false, 'V-4 sku 非法被拒');
    ok(normalizeLicenseClaimInput('x').ok === false, 'V-5 非对象被拒');

    const o1 = normalizeLicenseOrderInput({ order_no: 'ORD-1234', sku: 'pro-monthly', amount_fen: 9900, note: '核对' });
    ok(o1.ok === true && o1.value.amount_fen === 9900 && o1.value.source === 'manual', 'V-6 order 合法（source 缺省 manual）');
    ok(normalizeLicenseOrderInput({ order_no: 'ORD-1234', source: 'verify' }).value.source === 'verify' && normalizeLicenseOrderInput({ order_no: 'ORD-1234', source: 'sync' }).value.source === 'sync', 'V-6b source 支持 verify/sync');
    ok(normalizeLicenseOrderInput({ order_no: 'ORD-1234', source: 'evil' }).value.source === 'manual', 'V-6c 非法 source 归一 manual');
    ok(normalizeLicenseOrderInput({ order_no: 'ORD-1234' }).value.state === 'paid' && normalizeLicenseOrderInput({ order_no: 'ORD-1234', state: 'refunded' }).value.state === 'refunded' && normalizeLicenseOrderInput({ order_no: 'ORD-1234', state: 'evil' }).ok === false, 'V-6d state 缺省 paid，支持 refunded/unpaid，非法被拒');
    ok(normalizeLicenseOrderInput({ order_no: 'ORD-1234', amount_fen: -1 }).ok === false, 'V-7 负金额被拒');
    ok(normalizeLicenseOrderInput({ order_no: 'ORD-1234', amount_fen: 1.5 }).ok === false, 'V-8 非整数金额被拒');

    const i1 = validateLicenseIssuePayload({ license_text: GOOD_LICENSE, tier: 'pro', expires_at: '2027-12-31T23:59:59+08:00' });
    ok(i1.ok === true && i1.value.expires_at === '2027-12-31T15:59:59.000Z', 'V-9 issue 合法：expires_at 归一 UTC ISO');
    ok(validateLicenseIssuePayload({ license_text: 'WA-LICENSE-v1.bad', tier: 'pro' }).ok === false, 'V-10 许可文本形状非法被拒');
    ok(validateLicenseIssuePayload({ license_text: GOOD_LICENSE, tier: 'gold' }).ok === false, 'V-11 非法 tier 被拒');
    ok(validateLicenseIssuePayload({ license_text: GOOD_LICENSE, tier: 'pro', expires_at: 'not-a-date' }).ok === false, 'V-12 坏到期被拒');
    ok(validateLicenseIssuePayload({ license_text: GOOD_LICENSE, tier: 'pro', expires_at: null }).ok === true, 'V-13 永久（expires_at=null）合法');
  }

  console.log('\n【C】取件端点');
  {
    const { env } = mkEnv(null);
    let r = await call(LICENSE_ADMIN_PREFIX + 'overview', 'GET', env, undefined, adminHeaders());
    ok(r.status === 503 && r.body?.error?.code === 'ADMIN_DISABLED', 'C-1 未配 ADMIN_TOKEN ⇒ 503 ADMIN_DISABLED');

    const { sqlite, env: env2 } = mkEnv();
    r = await call(LICENSE_ADMIN_PREFIX + 'overview', 'GET', env2);
    ok(r.status === 401 && r.body?.error?.code === 'UNAUTHORIZED', 'C-2 缺 token ⇒ 401');
    r = await call(LICENSE_ADMIN_PREFIX + 'overview', 'GET', env2, undefined, adminHeaders('wrong-token'));
    ok(r.status === 401, 'C-3 错 token ⇒ 401');
    r = await call(LICENSE_CLAIM_PATH, 'OPTIONS', env2);
    eq(r.status, 204, 'C-4 OPTIONS ⇒ 204');
    r = await call(LICENSE_CLAIM_PATH, 'GET', env2);
    eq(r.status, 405, 'C-5 GET /api/license/claim ⇒ 405');
    r = await call(LICENSE_CLAIM_PATH, 'POST', env2, { order_no: 'ab', fingerprint: FP1 });
    eq(r.status, 400, 'C-6 非法 order_no ⇒ 400');
    r = await call(LICENSE_CLAIM_PATH, 'POST', env2, '{bad');
    eq(r.status, 400, 'C-7 坏 JSON ⇒ 400');
    r = await call(LICENSE_CLAIM_PATH, 'POST', env2, JSON.stringify({ order_no: 'ORD-1234', fingerprint: FP1 }).padEnd(LICENSE_CLAIM_MAX_BODY_BYTES + 10, ' '));
    eq(r.status, 413, 'C-8 请求体过大 ⇒ 413');
    r = await call(LICENSE_CLAIM_PATH, 'POST', {}, { order_no: 'ORD-1234', fingerprint: FP1 });
    ok(r.status === 503 && r.body?.error?.code === 'LICENSE_DB_UNBOUND', 'C-9 未绑 D1 ⇒ 503 LICENSE_DB_UNBOUND');

    r = await call(LICENSE_CLAIM_PATH, 'POST', env2, { order_no: 'ORD-1234', fingerprint: FP1, sku: 'pro-yearly' });
    ok(r.status === 200 && r.body?.data?.status === 'pending' && typeof r.body?.data?.claim_id === 'number', 'C-10 首提 ⇒ 200 pending + claim_id');
    ok(r.body?.data?.license_text === undefined, 'C-11 pending 不带 license_text');
    const firstId = r.body.data.claim_id;
    r = await call(LICENSE_CLAIM_PATH, 'POST', env2, { order_no: 'ORD-1234', fingerprint: FP1, sku: 'pro-yearly' });
    ok(r.status === 200 && r.body?.data?.claim_id === firstId, 'C-12 同 (order, fingerprint) 幂等：同 claim_id');
    const cnt = sqlite.prepare('SELECT COUNT(*) AS c FROM license_claims WHERE order_no = ?').get('ORD-1234') as { c: number };
    eq(Number(cnt.c), 1, 'C-13 幂等后仍 1 行');

    for (let i = 0; i < LICENSE_CLAIM_RATE_MAX; i++) {
      const fp = `0000-0000-0000-${String(i).padStart(4, '0').toUpperCase()}`;
      r = await call(LICENSE_CLAIM_PATH, 'POST', env2, { order_no: 'ORD-RATE-1', fingerprint: fp });
      if (r.status !== 200) { ok(false, `C-14 第 ${i + 1} 个指纹应 200`, JSON.stringify(r)); break; }
      if (i === LICENSE_CLAIM_RATE_MAX - 1) ok(r.status === 200, 'C-14 同订单 60s 内前 8 个指纹放行');
    }
    r = await call(LICENSE_CLAIM_PATH, 'POST', env2, { order_no: 'ORD-RATE-1', fingerprint: 'FFFF-FFFF-FFFF-FFFF' });
    ok(r.status === 429 && r.body?.error?.code === 'TOO_MANY_CLAIMS', 'C-15 同订单 60s 内第 9 个新指纹 ⇒ 429 TOO_MANY_CLAIMS');
    r = await call(LICENSE_CLAIM_PATH, 'POST', env2, { order_no: 'ORD-RATE-1', fingerprint: 'FFFF-FFFF-FFFF-FFFF' }, {}, NOW + 61_000);
    ok(r.status === 200 && r.body?.data?.status === 'pending', 'C-16 越过 60s 窗口后放行');
  }

  console.log('\n【A】管理端签发/拒绝/吊销与订单');
  {
    const { env, sqlite } = mkEnv();
    let r = await call(LICENSE_CLAIM_PATH, 'POST', env, { order_no: 'ORD-2001', fingerprint: FP1, sku: 'pro-yearly' });
    const claimId = r.body.data.claim_id as number;

    r = await call(LICENSE_ADMIN_PREFIX + 'orders', 'POST', env, { order_no: 'ORD-2001', sku: 'pro-yearly', amount_fen: 89900, note: '手录' }, adminHeaders());
    ok(r.status === 200 && r.body?.data?.order?.order_no === 'ORD-2001' && r.body.data.order.source === 'manual', 'A-1 手录订单 upsert');
    r = await call(LICENSE_ADMIN_PREFIX + 'claims/' + claimId + '/issue', 'POST', env, { license_text: 'bad', tier: 'pro' }, adminHeaders());
    eq(r.status, 400, 'A-2 签发非法文本 ⇒ 400');
    r = await call(LICENSE_ADMIN_PREFIX + 'claims/999999/issue', 'POST', env, { license_text: GOOD_LICENSE, tier: 'pro' }, adminHeaders());
    ok(r.status === 404 && r.body?.error?.code === 'CLAIM_NOT_FOUND', 'A-3 不存在 claim ⇒ 404');

    r = await call(LICENSE_ADMIN_PREFIX + 'claims/' + claimId + '/issue', 'POST', env, {
      license_text: GOOD_LICENSE, tier: 'pro', expires_at: '2027-12-31T23:59:59+08:00', note: 'ok',
    }, adminHeaders());
    ok(r.status === 200 && r.body?.data?.claim?.status === 'issued' && r.body?.data?.claim?.tier === 'pro' && r.body.data.claim.expires_at === '2027-12-31T15:59:59.000Z', 'A-4 签发成功：issued/tier/到期归一');
    ok(r.body?.data?.claim?.has_license === true && typeof r.body.data.claim.license_sha256 === 'string' && r.body.data.claim.license_sha256.length === 12, 'A-5 管理端回执带 has_license + sha256 前 12 位');
    ok(!('license_text' in (r.body?.data?.claim || {})), 'A-6 管理端签发回执不回传 license_text 全文');

    r = await call(LICENSE_CLAIM_PATH, 'POST', env, { order_no: 'ORD-2001', fingerprint: FP1 });
    ok(r.status === 200 && r.body?.data?.status === 'issued' && r.body.data.license_text === GOOD_LICENSE && r.body.data.tier === 'pro', 'A-7 取件端拿到已签发文本与档位/到期');
    ok(r.body?.data?.expires_at === '2027-12-31T15:59:59.000Z', 'A-8 取件端到期与签发一致');

    r = await call(LICENSE_ADMIN_PREFIX + 'claims/' + claimId + '/reject', 'POST', env, { note: 'x' }, adminHeaders());
    ok(r.status === 409, 'A-9 已签发 claim 不可直接 reject ⇒ 409');
    r = await call(LICENSE_ADMIN_PREFIX + 'claims/' + claimId + '/revoke', 'POST', env, {}, adminHeaders());
    ok(r.status === 200 && r.body?.data?.claim?.status === 'revoked', 'A-10 revoke 成功 ⇒ revoked');
    r = await call(LICENSE_CLAIM_PATH, 'POST', env, { order_no: 'ORD-2001', fingerprint: FP1 });
    ok(r.status === 200 && r.body?.data?.status === 'revoked' && r.body?.data?.license_text === undefined, 'A-11 吊销后取件回 revoked 且不带文本');
    r = await call(LICENSE_ADMIN_PREFIX + 'claims/' + claimId + '/revoke', 'POST', env, {}, adminHeaders());
    eq(r.status, 409, 'A-12 重复 revoke ⇒ 409');

    r = await call(LICENSE_CLAIM_PATH, 'POST', env, { order_no: 'ORD-2002', fingerprint: FP2 });
    const claim2 = r.body.data.claim_id as number;
    r = await call(LICENSE_ADMIN_PREFIX + 'claims/' + claim2 + '/reject', 'POST', env, { note: '金额不符' }, adminHeaders());
    ok(r.status === 200 && r.body?.data?.claim?.status === 'rejected' && r.body?.data?.claim?.note === '金额不符', 'A-13 reject pending ⇒ rejected + note');
    r = await call(LICENSE_CLAIM_PATH, 'POST', env, { order_no: 'ORD-2002', fingerprint: FP2 });
    ok(r.body?.data?.status === 'rejected' && r.body?.data?.license_text === undefined, 'A-14 被拒后取件不带文本');

    // 带设备名单的签发文本：Worker 列表解析出 devices（供管理端按订单聚合/超发校验）
    {
      const payload = Buffer.from(JSON.stringify({ v: 1, tier: 'team', subject: 't', issuedAt: '2026-12-20T00:00:00.000Z', expiresAt: null, devices: [FP1, FP2] })).toString('base64url');
      const teamLicense = `WA-LICENSE-v1.${payload}.SGVsbG9TaWduYXR1cmU`;
      r = await call(LICENSE_CLAIM_PATH, 'POST', env, { order_no: 'ORD-2004', fingerprint: FP1, sku: 'team-yearly' });
      const cid4 = r.body.data.claim_id as number;
      r = await call(LICENSE_ADMIN_PREFIX + 'claims/' + cid4 + '/issue', 'POST', env, { license_text: teamLicense, tier: 'team', expires_at: null }, adminHeaders());
      ok(r.status === 200, 'A-14c 带 devices 载荷签发成功');
      r = await call(LICENSE_ADMIN_PREFIX + 'claims?status=issued', 'GET', env, undefined, adminHeaders());
      const row4 = (r.body?.data?.claims || []).find((c: any) => Number(c.id) === cid4);
      ok(row4 && Array.isArray(row4.devices) && row4.devices.length === 2 && row4.devices[0] === FP1 && row4.devices[1] === FP2 && row4.license_devices_count === 2, 'A-14d 管理端列表从许可载荷解析 devices（不返回 license_text 全文）');
    }

    // 第三张仍处于 issued 的 claim：验证列表 has_license/hash 与不泄全文
    r = await call(LICENSE_CLAIM_PATH, 'POST', env, { order_no: 'ORD-2003', fingerprint: '5555-6666-7777-8888' });
    const claim3 = r.body.data.claim_id as number;
    r = await call(LICENSE_ADMIN_PREFIX + 'claims/' + claim3 + '/issue', 'POST', env, { license_text: GOOD_LICENSE, tier: 'team', expires_at: null }, adminHeaders());
    ok(r.status === 200 && r.body?.data?.claim?.status === 'issued' && r.body.data.claim.expires_at === null, 'A-14b 永久签发 expires_at=null');

    r = await call(LICENSE_ADMIN_PREFIX + 'claims?status=all', 'GET', env, undefined, adminHeaders());
    ok(r.status === 200 && Array.isArray(r.body?.data?.claims) && r.body.data.claims.length === 4, 'A-15 claims 列表返回 4 行', JSON.stringify(r.body));
    ok(r.body.data.claims.every((c: Record<string, unknown>) => !('license_text' in c)), 'A-16 claims 列表不泄 license_text');
    ok(r.body.data.claims.some((c: Record<string, unknown>) => c.has_license === true && c.status === 'issued' && String(c.license_sha256 || '').length === 12), 'A-17 已签发行显示 has_license + hash 前 12 位');
    r = await call(LICENSE_ADMIN_PREFIX + 'claims?status=bad', 'GET', env, undefined, adminHeaders());
    eq(r.status, 400, 'A-18 非法 status 过滤 ⇒ 400');

    r = await call(LICENSE_ADMIN_PREFIX + 'orders', 'GET', env, undefined, adminHeaders());
    ok(r.status === 200 && r.body?.data?.orders?.length === 1 && r.body.data.orders[0].claims.length === 1 && r.body.data.orders[0].claims[0].fingerprint === FP1, 'A-19 orders 列表带对应 claim 摘要');
    r = await call(LICENSE_ADMIN_PREFIX + 'orders', 'POST', env, { order_no: 'ORD-2001', sku: 'pro-yearly', amount_fen: 89900, note: '改' }, adminHeaders());
    ok(r.status === 200 && r.body?.data?.order?.note === '改', 'A-20 同订单手录覆盖更新');
  }

  console.log('\n【W】webhook 预留与 overview 聚合');
  {
    const { env, sqlite } = mkEnv();
    let r = await call(LICENSE_WEBHOOK_PATH, 'POST', env, { type: 'complaint', data: { out_trade_no: 'ORD-3001' } });
    ok(r.status === 200 && r.body?.data?.accepted === false && r.body?.data?.ignored === true, 'W-1 非支付事件忽略');
    r = await call(LICENSE_WEBHOOK_PATH, 'POST', env, { type: 'charge_succeeded', data: { out_trade_no: 'ORD-3001', amount: 9900, description: 'Pro 月付' } });
    ok(r.status === 200 && r.body?.data?.accepted === true, 'W-2 charge_succeeded 入账');
    const ord = sqlite.prepare('SELECT order_no, amount_fen, source FROM license_orders WHERE order_no = ?').get('ORD-3001') as Record<string, unknown>;
    ok(ord && Number(ord.amount_fen) === 9900 && ord.source === 'webhook', 'W-3 webhook 订单落库 source=webhook');
    r = await call(LICENSE_ADMIN_PREFIX + 'orders', 'POST', env, { order_no: 'ORD-3001', sku: 'pro-monthly', amount_fen: 9900 }, adminHeaders());
    ok(r.status === 200 && r.body?.data?.order?.state === 'paid', 'W-3b 手录订单缺省状态 paid');
    r = await call(LICENSE_ADMIN_PREFIX + 'orders', 'POST', env, { order_no: 'ORD-3002', sku: 'pro-monthly', amount_fen: 9900, source: 'verify', state: 'refunded', note: '面包多核验：已退款' }, adminHeaders());
    ok(r.status === 200 && r.body?.data?.order?.state === 'refunded', 'W-3c 管理端订单可更新为已退款（退款识别落库）');
    r = await call(LICENSE_WEBHOOK_PATH, 'POST', env, { type: 'charge_succeeded', data: { out_trade_no: 'ORD-3001', amount: 9900 } });
    const ord2 = sqlite.prepare('SELECT source, sku FROM license_orders WHERE order_no = ?').get('ORD-3001') as Record<string, unknown>;
    ok(ord2.source === 'manual' && ord2.sku === 'pro-monthly', 'W-4 webhook 不覆盖手动录单的来源/SKU');

    // 独立库做 overview 精确聚合
    const o = mkEnv();
    o.sqlite.exec(`
      INSERT INTO license_orders (order_no, sku, amount_fen, state, source, note, created_at, updated_at) VALUES
        ('ORD-A', 'pro-monthly', 9900, 'paid', 'manual', '', '${sqlTs(NOW - 3600_000)}', '${sqlTs(NOW - 3600_000)}'),
        ('ORD-B', 'team-yearly', 599000, 'paid', 'manual', '', '${sqlTs(NOW - 7200_000)}', '${sqlTs(NOW - 7200_000)}');
      INSERT INTO license_claims (order_no, fingerprint, sku, status, license_text, tier, expires_at, note, created_at, updated_at) VALUES
        ('ORD-A', 'AAAA-0000-0000-0001', 'pro-monthly', 'pending', '', '', NULL, '', '${sqlTs(NOW - 1000)}', '${sqlTs(NOW - 1000)}'),
        ('ORD-B', 'AAAA-0000-0000-0002', 'team-yearly', 'issued', '${GOOD_LICENSE}', 'team', '2027-12-31T00:00:00.000Z', '', '${sqlTs(NOW - 2000)}', '${sqlTs(NOW - 2000)}'),
        ('ORD-B', 'AAAA-0000-0000-0003', 'team-yearly', 'rejected', '', '', NULL, '', '${sqlTs(NOW - 3000)}', '${sqlTs(NOW - 3000)}'),
        ('ORD-B', 'AAAA-0000-0000-0004', 'team-yearly', 'revoked', '', 'team', NULL, '', '${sqlTs(NOW - 4000)}', '${sqlTs(NOW - 4000)}');
      INSERT INTO ad_events (event_id, campaign_id, surface, kind, occurred_at) VALUES
        ('e1', 'c1', 'idle_card', 'impression', '${new Date(NOW - 3600_000).toISOString()}'),
        ('e2', 'c1', 'idle_card', 'click', '${new Date(NOW - 3500_000).toISOString()}'),
        ('e3', 'c2', 'long_task_card', 'impression', '${new Date(NOW - 2 * 86_400_000).toISOString()}');
      INSERT INTO desktop_installs (install_id, first_seen, last_seen, first_version, app_version, platform, arch, license_tier, report_count) VALUES
        ('aaaa1111-0000-4000-8000-000000000001', '${sqlTs(NOW - 10 * 86_400_000)}', '${sqlTs(NOW - 3600_000)}', '0.13.0', '0.13.0', 'darwin', 'arm64', 'pro', 3),
        ('bbbb2222-0000-4000-8000-000000000002', '${sqlTs(NOW - 20 * 86_400_000)}', '${sqlTs(NOW - 3 * 86_400_000)}', '0.12.0', '0.12.0', 'win32', 'x64', 'team', 1);
      INSERT INTO desktop_usage_days (install_id, day, app_version, license_tier) VALUES
        ('aaaa1111-0000-4000-8000-000000000001', '${new Date(NOW).toISOString().slice(0, 10)}', '0.13.0', 'pro'),
        ('aaaa1111-0000-4000-8000-000000000001', '${new Date(NOW - 86_400_000).toISOString().slice(0, 10)}', '0.13.0', 'pro'),
        ('bbbb2222-0000-4000-8000-000000000002', '${new Date(NOW - 86_400_000).toISOString().slice(0, 10)}', '0.12.0', 'team');
    `);
    r = await call(LICENSE_ADMIN_PREFIX + 'overview?days=30', 'GET', o.env, undefined, adminHeaders());
    const d = r.body?.data;
    ok(r.status === 200 && d.claims.pending === 1 && d.claims.issued === 1 && d.claims.rejected === 1 && d.claims.revoked === 1 && d.claims.total === 4, 'W-5 overview claims 四态计数精确', JSON.stringify(d?.claims));
    eq(d.orders, 2, 'W-6 overview 订单数 = 2');
    ok(d.revenue && d.revenue.orders === 2 && d.revenue.paid_orders === 2 && d.revenue.paid_fen === 608900, 'W-6b overview 收入汇总：2 笔已支付 / 608900 分', JSON.stringify(d.revenue));
    ok(Array.isArray(d.revenue.by_sku) && d.revenue.by_sku.length === 2 && d.revenue.by_sku.some((x: any) => x.sku === 'team-yearly' && x.paid_fen === 599000), 'W-6c overview 按方案收入汇总精确');
    ok(Array.isArray(d.revenue.by_source) && d.revenue.by_source.length === 1 && d.revenue.by_source[0].source === 'manual' && d.revenue.by_source[0].paid_fen === 608900, 'W-6d overview 按来源收入汇总精确');
    ok(d.ads.length === 3 && d.ads.some((a: any) => a.campaign_id === 'c1' && a.kind === 'click' && a.count === 1), 'W-7 overview 广告按 campaign×day×kind 聚合');
    ok(d.usage.total === 2 && d.usage.active_24h === 1 && d.usage.active_7d === 2, 'W-8 overview 实例/24h/7d 活跃精确', JSON.stringify(d.usage));
    ok(d.usage.by_tier.length === 2 && d.usage.by_version.length === 2 && d.usage.by_platform.length === 2, 'W-9 overview 档位/版本/平台分布');
    ok(d.usage.daily.length === 2 && d.usage.daily.find((x: any) => x.day === new Date(NOW - 86_400_000).toISOString().slice(0, 10))?.dau === 2, 'W-10 overview DAU 按日精确');
    ok(d.usage.recent.length === 2 && d.usage.recent[0].install_short.length === 8, 'W-11 overview recent 只给 8 位脱敏前缀');
    r = await call(LICENSE_ADMIN_PREFIX + 'overview?days=9999', 'GET', o.env, undefined, adminHeaders());
    ok(r.status === 200 && r.body?.data?.days === 365, 'W-12 days 越界夹紧到 1..365');
  }

  console.log('\n【K】静态边界');
  {
    const sql = read('scripts/license-d1.sql');
    ok(/CREATE TABLE IF NOT EXISTS license_orders/.test(sql) && /CREATE TABLE IF NOT EXISTS license_claims/.test(sql), 'K-1 D1 建表含 orders/claims');
    ok(!/\b(ip|ua|cookie|email|phone|real_name)\b/i.test(sql.replace(/--[^\n]*/g, '')), 'K-2 表结构无 IP/UA/Cookie/邮箱/电话列');
    const routes = JSON.parse(read('site/_routes.json')) as { include: string[] };
    for (const p of ['/api/ads/*', '/api/desktop/*', '/api/license/*', '/api/admin/*']) {
      ok(routes.include.includes(p), `K-3 _routes.json include ${p}`);
    }
    const workerSrc = read('site/_worker.js');
    ok(!/from ['"]node:/.test(workerSrc) && !/require\(['"]node:/.test(workerSrc), 'K-4 Worker 无 node: 内置导入（Pages 运行时兼容）');
    ok(!/BEGIN [A-Z ]*PRIVATE KEY/.test(workerSrc), 'K-5 Worker 源码无私钥');
    ok(!workerSrc.includes('test-admin-token'), 'K-6 Worker 源码无明文管理 token');
    ok(workerSrc.includes('LICENSE_CLAIM_PATH') && workerSrc.includes('LICENSE_WEBHOOK_PATH') && workerSrc.includes('LICENSE_ADMIN_PREFIX'), 'K-7 路由常量在册');
    ok(workerSrc.includes("'LICENSE_DB_UNBOUND'") && workerSrc.includes("'ADMIN_DISABLED'") && workerSrc.includes("'UNAUTHORIZED'"), 'K-8 关键错误码在册');
  }

  console.log(`\n[rr_zx_20261220_1_s1] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
