/**
 * zx_20261220_1 S2 受控复跑 —— 桌面端内置购买与自助激活（5 SKU · 取件 · 本地验签）。
 *
 * 判据：
 *   P SKU 真源：5 条、价格/档位与 pricing.ts 同源；到期/设备上限；URL 白名单；
 *   C 取件客户端：订单号归一、端点派生、提交/轮询各状态与错误映射（不抛、不编成功）；
 *   A 取件激活：pending 不写库；issued+合法临时 Ed25519 许可 → 验签落库/档位变 pro；
 *     坏签名不落库；rejected/revoked/error 不写库；永久/到期语义；
 *   K 接线与安全：IPC 四通道、purchase-window 沙箱与 mbd.pub 围栏、LicenseSection 购买/取件 UI 与手动折叠、
 *     SettingsPage 回传、渲染层无硬编码价。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟；零网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { PRICING, EARLY_BIRD } from '../apps/worker-ant-desktop/src/main/core/pricing.js';
import {
  PURCHASE_SKUS,
  assertPurchaseSkuConsistency,
  deviceCapFor,
  expiresAtFor,
  isAllowedCheckoutUrl,
  skuById,
} from '../apps/worker-ant-desktop/src/main/core/purchase-skus.js';
import {
  DEFAULT_LICENSE_CLAIM_BASE,
  claimAndActivate,
  claimEndpointOf,
  normalizeOrderNo,
  submitLicenseClaim,
} from '../apps/worker-ant-desktop/src/main/core/license-claim.js';
import { encodeLicense, resolveLicenseTier, LICENSE_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/license.js';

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
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const FP = 'AAAA-BBBB-CCCC-DDDD';
const NOW = new Date('2026-12-20T12:00:00.000Z');
const KEY = crypto.generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const mkLicense = (over: Record<string, unknown> = {}) =>
  encodeLicense(
    {
      v: 1,
      tier: 'pro',
      subject: 'test@example.com',
      issuedAt: '2026-12-20T12:00:00.000Z',
      expiresAt: '2028-01-01T00:00:00.000Z',
      devices: [FP],
      ...over,
    } as never,
    KEY.privateKey,
  );

function mkDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));");
  return db;
}
const licenseKeyOf = (db: DatabaseSync): string | undefined => {
  const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(LICENSE_SETTING_KEYS.key) as { value?: string } | undefined;
  return row?.value;
};
const mkFetch = (handler: (url: string, init?: RequestInit) => Promise<Response> | Response) => {
  const calls: Array<{ url: string; method: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(bodyText); } catch { /* noop */ }
    calls.push({ url: String(url), method: String(init?.method ?? 'GET'), body, headers: (init?.headers ?? {}) as Record<string, string> });
    return handler(String(url), init);
  }) as unknown as typeof fetch;
  return { f, calls };
};
const resp = (status: number, body: unknown): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function main(): Promise<void> {
  console.log('\n【P】SKU 真源与 URL 围栏');
  {
    ok(PURCHASE_SKUS.length === 5, 'P-1 恰 5 个在售 SKU');
    eq(PURCHASE_SKUS.map((s) => s.id).join(','), 'pro-monthly,pro-yearly,early-bird,team-monthly,team-yearly', 'P-2 SKU id 顺序与集合');
    const pm = skuById('pro-monthly')!;
    const py = skuById('pro-yearly')!;
    const eb = skuById('early-bird')!;
    const tm = skuById('team-monthly')!;
    const ty = skuById('team-yearly')!;
    ok(pm.priceCny === PRICING.pro.priceMonthlyCny && py.priceCny === PRICING.pro.priceYearlyCny, 'P-3 Pro 月/年价格取自 PRICING.pro');
    ok(eb.priceCny === EARLY_BIRD.priceCny && eb.tier === EARLY_BIRD.appliesTier && eb.perpetual && eb.termDays === 0, 'P-4 早鸟价格/档位/永久取自 EARLY_BIRD');
    ok(tm.priceCny === PRICING.team.priceMonthlyCny && ty.priceCny === PRICING.team.priceYearlyCny && tm.tier === 'team' && ty.tier === 'team', 'P-5 Team 月/年价格/档位取自 PRICING.team');
    ok(PURCHASE_SKUS.every((s) => isAllowedCheckoutUrl(s.checkoutUrl)), 'P-6 5 条 checkoutUrl 全是 https mbd.pub');
    ok(skuById('nope') === null && skuById(null) === null, 'P-7 未知/非法 sku ⇒ null');
    ok(deviceCapFor(eb) === 3 && deviceCapFor(ty) === 20, 'P-8 设备上限：个人 3 / 团队 20');
    ok(expiresAtFor(pm, '2026-12-20T00:00:00.000Z') === '2027-01-19T00:00:00.000Z', 'P-9 月付 +30 天到期');
    ok(expiresAtFor(py, '2026-12-20T00:00:00.000Z') === '2027-12-20T00:00:00.000Z', 'P-10 年付 +365 天到期');
    ok(expiresAtFor(eb, '2026-12-20T00:00:00.000Z') === null, 'P-11 早鸟永久 ⇒ 到期 null');
    ok(expiresAtFor(pm, 'not-a-date') === null, 'P-12 非法 paidAt ⇒ null 不编日期');
    let threw = false;
    try { assertPurchaseSkuConsistency(); } catch { threw = true; }
    ok(!threw, 'P-13 SKU 一致性自检通过');

    ok(isAllowedCheckoutUrl('https://mbd.pub/o/bread/abc=='), 'P-14 允许 https://mbd.pub/...');
    ok(isAllowedCheckoutUrl('https://pay.mbd.pub/x'), 'P-15 允许子域 pay.mbd.pub');
    ok(!isAllowedCheckoutUrl('http://mbd.pub/x'), 'P-16 拒 http');
    ok(!isAllowedCheckoutUrl('https://mbd.pub.evil.com/x'), 'P-17 拒仿冒后缀域');
    ok(!isAllowedCheckoutUrl('https://user:pass@mbd.pub/x'), 'P-18 拒带凭据 URL');
    ok(!isAllowedCheckoutUrl('javascript:alert(1)') && !isAllowedCheckoutUrl('') && !isAllowedCheckoutUrl(null), 'P-19 拒非 https/空/非串');
  }

  console.log('\n【C】订单号与取件客户端');
  {
    ok(normalizeOrderNo('  ORD-1234  ').ok === true && (normalizeOrderNo('  ORD-1234  ') as { value: string }).value === 'ORD-1234', 'C-1 订单号去空白');
    ok(normalizeOrderNo('ab').ok === false && normalizeOrderNo('ORD$1').ok === false && normalizeOrderNo('').ok === false, 'C-2 过短/非法字符/空被拒');
    eq(claimEndpointOf(), `${DEFAULT_LICENSE_CLAIM_BASE}/api/license/claim`, 'C-3 默认取件端点');
    eq(claimEndpointOf('https://example.test/'), 'https://example.test/api/license/claim', 'C-4 基础地址补路径');
    eq(claimEndpointOf('https://example.test/api/license/claim'), 'https://example.test/api/license/claim', 'C-5 已是完整路径不重复拼接');

    {
      const m = mkFetch(() => resp(200, { data: { status: 'pending', claim_id: 7, order_no: 'ORD-1234' } }));
      const r = await submitLicenseClaim({ orderNo: ' ORD-1234 ', fingerprint: FP.toLowerCase(), sku: 'pro-yearly', fetchImpl: m.f, timeoutMs: 1000 });
      ok(r.ok && r.status === 'pending' && r.claimId === 7, 'C-6 pending 回执');
      ok(m.calls.length === 1 && m.calls[0]!.url === `${DEFAULT_LICENSE_CLAIM_BASE}/api/license/claim` && m.calls[0]!.method === 'POST', 'C-7 请求打到默认端点且 POST');
      ok(m.calls[0]!.body.order_no === 'ORD-1234' && m.calls[0]!.body.fingerprint === FP && m.calls[0]!.body.sku === 'pro-yearly', 'C-8 请求体三字段归一正确');
    }
    {
      const m = mkFetch(() => resp(200, { data: { status: 'issued', claim_id: 8, license_text: 'WA-LICENSE-v1.a.b', tier: 'pro', expires_at: '2027-01-01T00:00:00.000Z' } }));
      const r = await submitLicenseClaim({ orderNo: 'ORD-1234', fingerprint: FP, fetchImpl: m.f, timeoutMs: 1000 });
      ok(r.ok && r.status === 'issued' && r.licenseText === 'WA-LICENSE-v1.a.b' && r.tier === 'pro', 'C-9 issued 回执带文本/档位');
      ok(!('sku' in m.calls[0]!.body), 'C-10 未传 sku 时不发该键');
    }
    {
      const r = await submitLicenseClaim({ orderNo: 'ORD-1234', fingerprint: FP, fetchImpl: mkFetch(() => resp(200, { data: { status: 'issued' } })).f, timeoutMs: 1000 });
      ok(!r.ok && r.status === 'error' && r.message.includes('缺少许可文本'), 'C-11 issued 缺文本如实报错');
    }
    {
      const r429 = await submitLicenseClaim({ orderNo: 'ORD-1234', fingerprint: FP, fetchImpl: mkFetch(() => resp(429, { error: { code: 'TOO_MANY_CLAIMS', message: 'x' } })).f, timeoutMs: 1000 });
      ok(!r429.ok && r429.status === 'error' && r429.message.includes('频繁'), 'C-12 429 映射为可读提示');
      const r400 = await submitLicenseClaim({ orderNo: 'ORD-1234', fingerprint: FP, fetchImpl: mkFetch(() => resp(400, { error: { code: 'INVALID_REQUEST', message: 'bad fingerprint' } })).f, timeoutMs: 1000 });
      ok(!r400.ok && r400.message.includes('参数不合法') && r400.message.includes('bad fingerprint'), 'C-13 400 带服务端原因');
      const r503 = await submitLicenseClaim({ orderNo: 'ORD-1234', fingerprint: FP, fetchImpl: mkFetch(() => resp(503, { error: { code: 'LICENSE_DB_UNBOUND', message: 'unbound' } })).f, timeoutMs: 1000 });
      ok(!r503.ok && r503.message.includes('尚未初始化'), 'C-14 503 映射为未初始化');
      const rRej = await submitLicenseClaim({ orderNo: 'ORD-1234', fingerprint: FP, fetchImpl: mkFetch(() => resp(200, { data: { status: 'rejected' } })).f, timeoutMs: 1000 });
      ok(!rRej.ok && rRej.status === 'rejected' && rRej.message.includes('被拒绝'), 'C-15 rejected 如实拒');
      const rRev = await submitLicenseClaim({ orderNo: 'ORD-1234', fingerprint: FP, fetchImpl: mkFetch(() => resp(200, { data: { status: 'revoked' } })).f, timeoutMs: 1000 });
      ok(!rRev.ok && rRev.status === 'revoked' && rRev.message.includes('吊销'), 'C-16 revoked 如实拒');
      const rBad = await submitLicenseClaim({ orderNo: 'ORD-1234', fingerprint: FP, fetchImpl: mkFetch(() => resp(200, 'not-json')).f, timeoutMs: 1000 });
      ok(!rBad.ok && rBad.status === 'error', 'C-17 坏 JSON ⇒ error 不抛');
      const rNet = await submitLicenseClaim({ orderNo: 'ORD-1234', fingerprint: FP, fetchImpl: mkFetch(() => { throw new Error('ECONNREFUSED'); }).f, timeoutMs: 1000 });
      ok(!rNet.ok && rNet.message.includes('网络不可用') && rNet.message.includes('ECONNREFUSED'), 'C-18 网络错误如实提示');
      const slow = (async (_u: string | URL | Request, init?: RequestInit) => {
        return await new Promise<Response>((_resolve, reject) => {
          // 保持事件循环存活（submitLicenseClaim 的计时器 unref），以便 abort 真正触发
          const keepAlive = setTimeout(() => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), 120);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(keepAlive);
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        });
      }) as unknown as typeof fetch;
      const rTo = await submitLicenseClaim({ orderNo: 'ORD-1234', fingerprint: FP, fetchImpl: slow, timeoutMs: 15 });
      ok(!rTo.ok && rTo.message.includes('超时'), 'C-19 超时如实提示');
    }
  }

  console.log('\n【A】取件 + 本地验签激活');
  {
    const verify = { publicKeyPem: KEY.publicKey, fingerprint: FP, now: NOW };
    {
      const db = mkDb();
      const r = await claimAndActivate(db, {
        orderNo: 'ORD-1234', fingerprint: FP, fetchImpl: mkFetch(() => resp(200, { data: { status: 'pending' } })).f, timeoutMs: 1000, verify,
      });
      ok(!r.activated && r.status === 'pending' && licenseKeyOf(db) === undefined, 'A-1 pending 不写库');
    }
    {
      const db = mkDb();
      const text = mkLicense();
      const r = await claimAndActivate(db, {
        orderNo: 'ORD-1234', fingerprint: FP, sku: 'pro-yearly',
        fetchImpl: mkFetch(() => resp(200, { data: { status: 'issued', license_text: text, tier: 'pro', expires_at: '2028-01-01T00:00:00.000Z' } })).f,
        timeoutMs: 1000, verify,
      });
      ok(r.activated && r.ok && r.status === 'issued' && r.message.includes('已激活'), 'A-2 issued+合法签名 ⇒ 激活成功');
      eq(licenseKeyOf(db), text, 'A-3 许可文本落库');
      eq(resolveLicenseTier(db, verify), 'pro', 'A-4 生效档位变 pro');
      ok(r.licenseState?.tier === 'pro' && r.licenseState?.kind === 'licensed', 'A-5 回传激活后的 LicenseState');
    }
    {
      const db = mkDb();
      const otherKey = crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
      const bad = encodeLicense(
        { v: 1, tier: 'pro', subject: 'test@example.com', issuedAt: '2026-12-20T12:00:00.000Z', expiresAt: '2028-01-01T00:00:00.000Z', devices: [FP] } as never,
        otherKey.privateKey,
      );
      const r = await claimAndActivate(db, {
        orderNo: 'ORD-1234', fingerprint: FP,
        fetchImpl: mkFetch(() => resp(200, { data: { status: 'issued', license_text: bad } })).f,
        timeoutMs: 1000, verify,
      });
      ok(!r.activated && !r.ok && r.message.includes('校验失败'), 'A-6 坏签名 ⇒ 拒绝激活');
      ok(licenseKeyOf(db) === undefined, 'A-7 坏签名不落库');
      eq(resolveLicenseTier(db, verify), 'community', 'A-8 档位仍 community（fail-open）');
    }
    {
      const db = mkDb();
      const otherFp = mkLicense({ devices: ['FFFF-FFFF-FFFF-FFFF'] });
      const r = await claimAndActivate(db, {
        orderNo: 'ORD-1234', fingerprint: FP,
        fetchImpl: mkFetch(() => resp(200, { data: { status: 'issued', license_text: otherFp } })).f,
        timeoutMs: 1000, verify,
      });
      ok(!r.activated && r.message.includes('校验失败') && licenseKeyOf(db) === undefined, 'A-9 设备不匹配 ⇒ 不激活');
    }
    {
      const db = mkDb();
      const text = mkLicense();
      const r = await claimAndActivate(db, {
        orderNo: 'ORD-1234', fingerprint: FP,
        fetchImpl: mkFetch(() => resp(200, { data: { status: 'rejected' } })).f, timeoutMs: 1000, verify,
      });
      ok(!r.activated && r.status === 'rejected' && licenseKeyOf(db) === undefined, 'A-10 rejected 不写库');
    }
    {
      // 永久许可（早鸟）通过取件激活
      const db = mkDb();
      const text = mkLicense({ expiresAt: null, tier: 'pro' });
      const r = await claimAndActivate(db, {
        orderNo: 'ORD-EB01', fingerprint: FP,
        fetchImpl: mkFetch(() => resp(200, { data: { status: 'issued', license_text: text } })).f, timeoutMs: 1000, verify,
      });
      ok(r.activated && r.licenseState?.expiresAt === null && resolveLicenseTier(db, verify) === 'pro', 'A-11 永久许可取件激活成功');
    }
  }

  console.log('\n【K】静态接线与安全');
  {
    const ipc = read('apps/worker-ant-desktop/src/main/ipc/license.ipc.ts');
    ok(ipc.includes("'license:claim_submit'") && ipc.includes("'license:claim_poll'"), 'K-1 取件提交/轮询 IPC 在册');
    ok(ipc.includes("'license:open_checkout'") && ipc.includes("'license:checkout_fallback'"), 'K-2 收银台/浏览器 IPC 在册');
    ok(/from '\.\.\/core\/license-claim\.js'/.test(ipc) && /from '\.\.\/core\/purchase-skus\.js'/.test(ipc), 'K-3 IPC 调 core 真源（不在壳里重写）');
    ok(/pricingRows\(\)/.test(ipc) && ipc.includes('PURCHASE_SKUS'), 'K-4 pricing 载荷含 SKUS 且仍调 pricingRows()');
    const claimCore = read('apps/worker-ant-desktop/src/main/core/license-claim.ts');
    ok(claimCore.includes('deviceFingerprint()') && claimCore.includes('deviceFingerprints()') && !/deviceFingerprint/.test(ipc), 'K-5 取件用本机指纹（core 一处产出，IPC 壳不自算）');
    ok(ipc.includes("via: 'claim'") && ipc.includes("action: 'license.activate'"), 'K-6 取件激活沿用 license.activate 审计口径');

    const win = stripComments(read('apps/worker-ant-desktop/src/main/purchase-window.ts'));
    ok(win.includes('contextIsolation: true') && win.includes('nodeIntegration: false') && win.includes('sandbox: true'), 'K-7 收银台窗口三隔离开关');
    ok(win.includes('isAllowedCheckoutUrl') && !/preload\s*:/.test(win), 'K-8 收银台只认 mbd.pub 白名单且不注入 preload');
    ok(/will-navigate/.test(win) && /setWindowOpenHandler/.test(win), 'K-9 外链/跳转被围栏');
    ok(/openExternalCheckout/.test(win) && /shell\.openExternal\(url\)/.test(win), 'K-10 系统浏览器兜底存在且只对校验后 URL 调用');

    const sec = read('apps/worker-ant-desktop/renderer/src/components/settings/LicenseSection.tsx');
    for (const token of ['data-license-purchase', 'data-license-skus', 'data-license-sku', 'data-license-claim', 'claimSubmit', 'claimPoll', 'openCheckout', 'checkoutFallback', 'data-license-manual-activate', '粘贴许可文本（WA-LICENSE-v1.…）']) {
      ok(sec.includes(token), `K-11 LicenseSection 含 ${token}`);
    }
    const setp = read('apps/worker-ant-desktop/renderer/src/pages/SettingsPage.tsx');
    ok(setp.includes('onClaimActivated') && setp.includes('licenseApi.usage()'), 'K-12 SettingsPage 接收激活回执并刷新用量');
    const ripc = read('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
    for (const token of ['claimSubmit', 'claimPoll', 'openCheckout', 'checkoutFallback', 'LicensePricingPayload']) {
      ok(ripc.includes(token), `K-13 renderer ipc 含 ${token}`);
    }
    const rendererFiles: string[] = [];
    const walk = (dir: string): void => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (/\.(ts|tsx|css)$/.test(ent.name)) rendererFiles.push(p);
      }
    };
    walk(path.join(root, 'apps/worker-ant-desktop/renderer/src'));
    const hard = rendererFiles.filter((f) => /¥\s?(99|599|899|1999|5990)\b/.test(read(path.relative(root, f)))).map((f) => path.relative(root, f));
    eq(hard.length, 0, 'K-14 渲染层无硬编码价格串');
  }

  console.log(`\n[rr_zx_20261220_1_s2] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
