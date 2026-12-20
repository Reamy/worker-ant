/**
 * zx_20261220_1 S3 受控复跑 —— 工蚁管理端（独立 Electron 应用 · 不进公开仓）。
 *
 * 判据：
 *   G 配置：env 文件解析、环境变量覆盖、摘要不含任何 token/私钥；
 *   S 签发纯函数：临时 Ed25519 密钥签出可验、设备上限/指纹、到期规则、早鸟名额、坏输入拒；
 *   O 面包多旧版查询：响应解析、x-token 只发往 x.mbd.pub、无凭据不触网、错误如实；
 *   A 看板聚合：广告 CTR（0 曝光 null/—）、活跃率、claims 合计；
 *   P 服务层往返：取件→本地签发→上传 Worker→本地台账（早鸟名额账）；缺私钥/售罄/坏 token 如实失败；
 *   K Electron/静态安全：三隔离、preload 白名单、渲染层无 Node/fetch、CSP、公开仓排除、脚本在册。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟；零真实网络。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { parseEnvText, resolveAdminConfig, summarizeAdminConfig, type AdminConfig } from '../apps/_local-admin/src/config.js';
import { signLicenseForClaim } from '../apps/_local-admin/src/sign.js';
import { parseMbdOldOrderResponse, verifyMianbaoduoOrder, MBD_OLD_ORDER_ENDPOINT, MBD_ORDER_TIMEOUT_MS, MBD_ORDER_RETRIES } from '../apps/_local-admin/src/orders.js';
import { createCfClient } from '../apps/_local-admin/src/cf.js';
import { LICENSE_CLAIM_TIMEOUT_MS } from '../apps/worker-ant-desktop/src/main/core/license-claim.js';
import { buildDashboard, formatCtr, summarizeAds, summarizeRevenue, summarizeUsage } from '../apps/_local-admin/src/aggregate.js';
import { createAdminService } from '../apps/_local-admin/src/service.js';
import { ADMIN_LABELS } from '../apps/_local-admin/src/labels.js';
import { TIER_LABEL } from '../apps/worker-ant-desktop/src/main/core/feature-limits.js';
import { verifyLicense } from '../apps/worker-ant-desktop/src/main/core/license.js';
import { PRICING, EARLY_BIRD } from '../apps/worker-ant-desktop/src/main/core/pricing.js';
import { PURCHASE_SKUS } from '../apps/worker-ant-desktop/src/main/core/purchase-skus.js';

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
const FP = 'AAAA-BBBB-CCCC-DDDD';
const NOW = new Date('2026-12-20T12:00:00.000Z');
const KEY = crypto.generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const privPem = KEY.privateKey;
const pubPem = KEY.publicKey;

const resp = (status: number, body: unknown): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function mkTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-admin-rr-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'license-signing-key.pem'), privPem, { mode: 0o600 });
  return dir;
}

async function main(): Promise<void> {
  const tmps: string[] = [];
  try {
    console.log('\n【G】配置解析与脱敏');
    {
      const parsed = parseEnvText('# comment\nWA_ADMIN_TOKEN="tok-abc"\nMBD_X_TOKEN=mbd-secret\nEMPTY=\nBAD LINE\n');
      ok(parsed.WA_ADMIN_TOKEN === 'tok-abc' && parsed.MBD_X_TOKEN === 'mbd-secret' && parsed.EMPTY === '', 'G-1 KEY=VALUE 解析/引号/空值');
      const dir = mkTempRepo(); tmps.push(dir);
      fs.writeFileSync(path.join(dir, 'data', 'admin.env'), 'WA_ADMIN_TOKEN=from-file\nMBD_X_TOKEN=file-mbd\nWA_ADMIN_WORKER_URL=https://file.example.com/\n');
      const cfg = resolveAdminConfig({ env: {} as NodeJS.ProcessEnv, repoRoot: dir });
      ok(cfg.adminToken === 'from-file' && cfg.mbdXToken === 'file-mbd' && cfg.workerUrl === 'https://file.example.com', 'G-2 从 data/admin.env 读取（workerUrl 去尾斜杠）');
      const cfg2 = resolveAdminConfig({ env: { WA_ADMIN_TOKEN: 'from-env', WA_ADMIN_WORKER_URL: 'https://env.example.com' } as NodeJS.ProcessEnv, repoRoot: dir });
      ok(cfg2.adminToken === 'from-env' && cfg2.workerUrl === 'https://env.example.com' && cfg2.mbdXToken === 'file-mbd', 'G-3 环境变量优先、其余回落文件');
      const summary = summarizeAdminConfig(cfg, PURCHASE_SKUS.map((s) => ({ id: s.id, label: s.label, tier: s.tier, priceCny: s.priceCny, termDays: s.termDays, perpetual: s.perpetual, summary: s.summary })));
      const txt = JSON.stringify(summary);
      ok(summary.adminTokenConfigured === true && summary.mbdXTokenConfigured === true && summary.signingKeyExists === true, 'G-4 摘要只给 configured 布尔');
      ok(!txt.includes('from-file') && !txt.includes('file-mbd') && !txt.includes('PRIVATE KEY'), 'G-5 摘要不含 token/私钥明文');
      eq(summary.skus.length, 5, 'G-6 摘要带 5 个公开 SKU 元数据');
      const svcSum = createAdminService({ config: cfg, fetchImpl: (async () => resp(500, {})) as unknown as typeof fetch }).configSummary();
      const svcLabels = svcSum.labels;
      ok(svcSum.skus.find((x) => x.id === 'team-yearly')?.deviceCap === 20 && svcSum.skus.find((x) => x.id === 'pro-monthly')?.deviceCap === 3, 'G-6b SKU 元数据带设备上限（团队 20 / 个人 3）');
      ok(svcLabels.tiers.pro === TIER_LABEL.pro && svcLabels.tiers.community === '社区版' && svcLabels.tiers.team === '团队版', 'G-7 档位词表与桌面 TIER_LABEL 同源（中文）');
      ok(svcLabels.sources.manual === '手动录入' && svcLabels.sources.verify === '核验导入' && svcLabels.sources.sync === '面包多同步', 'G-8 来源词表统一中文');
      ok(svcLabels.surfaces.idle_card === '空闲卡片' && svcLabels.orderStates.paid === '已支付' && svcLabels.claimStatuses.issued === '已签发', 'G-9 位置/订单状态/取件状态词表统一中文');
      ok(ADMIN_LABELS.tiers.pro === TIER_LABEL.pro, 'G-10 标签模块直引 TIER_LABEL（非手抄）');
    }

    console.log('\n【S】签发纯函数');
    {
      const issuedAt = '2026-12-20T12:00:00.000Z';
      const r = signLicenseForClaim({
        orderNo: 'ORD-9001', skuId: 'pro-yearly', claims: [{ id: 1, order_no: 'ORD-9001', fingerprint: FP }],
        issuedAt, privateKeyPem: privPem, publicKeyPem: pubPem,
      });
      ok(r.ok === true, 'S-1 合法 Pro 年付签发成功', r.ok ? '' : r.message);
      if (r.ok) {
        const v = verifyLicense(r.licenseText, { publicKeyPem: pubPem, now: new Date(issuedAt), fingerprints: [FP] });
        ok(v.ok && v.payload?.tier === 'pro' && v.payload?.devices[0] === FP && v.payload?.expiresAt === '2027-12-20T12:00:00.000Z', 'S-2 签出文本可被公共验签函数验过（tier/设备/默认年付到期正确）');
        ok(r.tier === 'pro' && r.expiresAt === '2027-12-20T12:00:00.000Z', 'S-3 回执 tier/到期一致');
      }
      const eb = signLicenseForClaim({
        orderNo: 'ORD-EB01', skuId: 'early-bird', claims: [{ id: 2, order_no: 'ORD-EB01', fingerprint: FP }],
        issuedAt, privateKeyPem: privPem, publicKeyPem: pubPem, redeemedEarlyBird: 0,
      });
      ok(eb.ok && eb.expiresAt === null && eb.tier === EARLY_BIRD.appliesTier && eb.payload.expiresAt === null, 'S-4 早鸟终身永久 + 档位取自 EARLY_BIRD');
      const soldOut = signLicenseForClaim({
        orderNo: 'ORD-EB02', skuId: 'early-bird', claims: [{ id: 3, order_no: 'ORD-EB02', fingerprint: FP }],
        issuedAt, privateKeyPem: privPem, publicKeyPem: pubPem, redeemedEarlyBird: EARLY_BIRD.seats,
      });
      ok(!soldOut.ok && soldOut.code === 'EARLY_BIRD_SOLD_OUT', 'S-5 早鸟满席拒签');
      const perpExp = signLicenseForClaim({
        orderNo: 'ORD-EB03', skuId: 'early-bird', claims: [{ id: 4, order_no: 'ORD-EB03', fingerprint: FP }],
        issuedAt, expiresAt: '2027-01-01T00:00:00.000Z', privateKeyPem: privPem, publicKeyPem: pubPem,
      });
      ok(!perpExp.ok && perpExp.code === 'PERPETUAL_NEEDS_NULL', 'S-6 早鸟填了到期被拒');
      const finiteNull = signLicenseForClaim({
        orderNo: 'ORD-P1', skuId: 'pro-monthly', claims: [{ id: 5, order_no: 'ORD-P1', fingerprint: FP }],
        issuedAt, expiresAt: null, privateKeyPem: privPem, publicKeyPem: pubPem,
      });
      ok(!finiteNull.ok && finiteNull.code === 'FINITE_NEEDS_EXPIRY', 'S-7 有期限 SKU 到期为 null 被拒');
      const noDev = signLicenseForClaim({ orderNo: 'ORD-X', skuId: 'pro-monthly', claims: [], privateKeyPem: privPem, publicKeyPem: pubPem });
      ok(!noDev.ok && noDev.code === 'NO_DEVICES', 'S-8 无设备指纹被拒');
      const badFp = signLicenseForClaim({ orderNo: 'ORD-X', skuId: 'pro-monthly', claims: [], devices: ['BAD'], privateKeyPem: privPem, publicKeyPem: pubPem });
      ok(!badFp.ok && badFp.code === 'BAD_FINGERPRINT', 'S-9 坏指纹被拒');
      const many = Array.from({ length: 4 }, (_, i) => `0000-0000-0000-000${i}`);
      const tooManyPro = signLicenseForClaim({ orderNo: 'ORD-X', skuId: 'pro-monthly', claims: [], devices: many, privateKeyPem: privPem, publicKeyPem: pubPem });
      ok(!tooManyPro.ok && tooManyPro.code === 'TOO_MANY_DEVICES', 'S-10 Pro 超 3 台被拒');
      const team20 = Array.from({ length: 20 }, (_, i) => `0000-0000-0000-${String(i).padStart(4, '0')}`);
      const teamOk = signLicenseForClaim({ orderNo: 'ORD-T20', skuId: 'team-yearly', claims: [], devices: team20, privateKeyPem: privPem, publicKeyPem: pubPem });
      ok(teamOk.ok && teamOk.devices.length === 20, 'S-11 Team 20 台可签');
      const team21 = signLicenseForClaim({ orderNo: 'ORD-T21', skuId: 'team-yearly', claims: [], devices: [...team20, 'FFFF-FFFF-FFFF-FFFF'], privateKeyPem: privPem, publicKeyPem: pubPem });
      ok(!team21.ok && team21.code === 'TOO_MANY_DEVICES', 'S-12 Team 21 台被拒');
      const badKey = signLicenseForClaim({ orderNo: 'ORD-BK', skuId: 'pro-monthly', claims: [{ id: 1, order_no: 'ORD-BK', fingerprint: FP }], privateKeyPem: 'not-a-key', publicKeyPem: pubPem });
      ok(!badKey.ok && badKey.code === 'BAD_PRIVATE_KEY', 'S-13 坏私钥被拒');
      const wrongPub = signLicenseForClaim({ orderNo: 'ORD-WP', skuId: 'pro-monthly', claims: [{ id: 1, order_no: 'ORD-WP', fingerprint: FP }], privateKeyPem: privPem, publicKeyPem: generateOtherPub() });
      ok(!wrongPub.ok && wrongPub.code === 'SELF_VERIFY_FAILED', 'S-14 签前自证不通过 ⇒ 不出件');
    }

    console.log('\n【O】面包多旧版订单查询');
    {
      const good = parseMbdOldOrderResponse({ code: 200, result: { state: 'success', orderamount: '99.00', payway: 1, orderid: 'ORD-1' } }, 'ORD-1');
      ok(good.ok && good.found && good.paid && good.amountText === '99.00' && good.paywayText === '微信支付', 'O-1 success 响应解析为已支付 + 金额原文');
      const o1b = parseMbdOldOrderResponse({ code: 200, result: { state: 'success', orderamount: 99, payway: 'zfb', urlkey: 'YZaWkpdvZg==', ordertime: 1766200000 } }, 'ORD-1B');
      ok(o1b.ok && o1b.paid && o1b.amountYuan === 99 && o1b.paywayText === '支付宝' && o1b.productKey === 'YZaWkpdvZg==' && o1b.orderedAt === '2025-12-20T03:06:40.000Z', 'O-1b 真实旧接口字段：zfb→支付宝/urlkey/ordertime(Unix 秒)/金额元');
      const unpaid = parseMbdOldOrderResponse({ code: 200, result: { state: 'waiting', orderamount: 99, payway: 'wx' } }, 'ORD-2');
      ok(unpaid.ok && unpaid.found && !unpaid.paid && unpaid.paywayText === '微信支付', 'O-2 非 success 不认已支付（wx 映射微信）');
      const refunded = parseMbdOldOrderResponse({ code: 200, result: { state: 'success', payway: 'refund', orderamount: 99, orderid: 'ORD-RF', urlkey: 'YZaWkpduag==', ordertime: 1766200000 } }, 'ORD-RF');
      ok(refunded.ok && refunded.found && !refunded.paid && refunded.refunded === true && refunded.message.includes('已退款') && refunded.paywayText === undefined, 'O-2b 真单退款形态（state=success + payway=refund）识别为已退款而非已支付');
      const notFound = parseMbdOldOrderResponse({ code: 400, result: {}, error_info: '无此订单' }, 'ORD-3');
      ok(!notFound.ok && notFound.found === false && notFound.message.includes('无此订单'), 'O-3 未找到如实回（error_info 字段）');
      const noTok = await verifyMianbaoduoOrder('ORD-1', { token: '' });
      ok(!noTok.ok && noTok.configured === false && noTok.message.includes('未配置'), 'O-4 无 x-token 不触网且如实说未配置');
      const badOrder = await verifyMianbaoduoOrder('ab', { token: 'x' });
      ok(!badOrder.ok && badOrder.message.includes('格式'), 'O-5 坏订单号被拒');

      const calls: Array<{ url: string; headers: Record<string, string> }> = [];
      const f = (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
        return resp(200, { code: 200, result: { state: 'success', orderamount: '899.00', payway: 2 } });
      }) as unknown as typeof fetch;
      const okReq = await verifyMianbaoduoOrder(' ORD-1234 ', { token: 'secret-x-token', fetchImpl: f, timeoutMs: 500, retryDelayMs: 1 });
      ok(okReq.ok && okReq.paid, 'O-6 带凭据查询成功');
      ok(calls.length === 1 && calls[0]!.url.startsWith(MBD_OLD_ORDER_ENDPOINT) && calls[0]!.url.includes('order_id=ORD-1234'), 'O-7 请求打到旧版端点且订单号编码');
      ok(calls[0]!.headers['x-token'] === 'secret-x-token' && !calls[0]!.url.includes('secret-x-token'), 'O-8 x-token 只在请求头，不拼进 URL');
      const f400 = (async () => resp(400, { code: 400, result: {}, error_info: '无此订单' })) as unknown as typeof fetch;
      const e400 = await verifyMianbaoduoOrder('ORD-FAKE', { token: 'x', fetchImpl: f400, timeoutMs: 500, retryDelayMs: 1 });
      ok(!e400.ok && !e400.found && e400.message.includes('无此订单'), 'O-9b HTTP 400 + 旧接口 JSON error_info 正确解析为「无此订单」');
      const f503 = (async () => resp(503, { message: 'down' })) as unknown as typeof fetch;
      const e503 = await verifyMianbaoduoOrder('ORD-1', { token: 'x', fetchImpl: f503, timeoutMs: 500, retryDelayMs: 1 });
      ok(!e503.ok && e503.message.includes('503'), 'O-9 HTTP 非 200 如实报错');
      const fThrow = (async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch;
      const eNet = await verifyMianbaoduoOrder('ORD-1', { token: 'x', fetchImpl: fThrow, timeoutMs: 500, retryDelayMs: 1 });
      ok(!eNet.ok && eNet.message.includes('无法连接') && eNet.message.includes('已重试 2 次'), 'O-10 网络错误如实报错且标明重试次数');
      let retryCalls = 0;
      const fRetry = (async () => {
        retryCalls++;
        if (retryCalls === 1) throw new Error('ECONNRESET');
        return resp(200, { code: 200, result: { state: 'success', orderamount: 12, payway: 'wx', urlkey: 'x' } });
      }) as unknown as typeof fetch;
      const retried = await verifyMianbaoduoOrder('ORD-R1', { token: 'x', fetchImpl: fRetry, timeoutMs: 500, retryDelayMs: 1 });
      ok(retried.ok && retried.paid && retryCalls === 2, 'O-11 网络失败自动退避重试后成功');
      let timeoutCalls = 0;
      const fHang = (async (_u: string | URL | Request, init?: RequestInit) => {
        timeoutCalls++;
        return await new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }) as unknown as typeof fetch;
      const timed = await verifyMianbaoduoOrder('ORD-T', { token: 'x', fetchImpl: fHang, timeoutMs: 20, retries: 1, retryDelayMs: 1 });
      ok(!timed.ok && timed.message.includes('超时') && timed.message.includes('已重试 1 次') && timeoutCalls === 2, 'O-12 超时自动重试并按次数如实报错');
      ok(MBD_ORDER_TIMEOUT_MS === 30_000 && MBD_ORDER_RETRIES === 2 && LICENSE_CLAIM_TIMEOUT_MS === 30_000, 'O-13 国内网络超时参数：面包多 30s/重试 2、桌面取件 30s');
    }

    console.log('\n【A】看板聚合');
    {
      const ads = summarizeAds([
        { campaign_id: 'c1', surface: 'idle_card', day: '2026-12-19', kind: 'impression', count: 10 },
        { campaign_id: 'c1', surface: 'idle_card', day: '2026-12-19', kind: 'click', count: 2 },
        { campaign_id: 'c1', surface: 'idle_card', day: '2026-12-19', kind: 'dismiss', count: 1 },
        { campaign_id: 'c2', surface: 'long_task_card', day: '2026-12-20', kind: 'click', count: 1 },
      ]);
      ok(ads.rows.length === 2 && ads.rows[0]!.campaign_id === 'c2' && ads.rows[0]!.ctr === null, 'A-1 按日倒序；0 曝光 ctr=null 不写 0');
      const c1 = ads.rows.find((r) => r.campaign_id === 'c1')!;
      ok(c1.impression === 10 && c1.click === 2 && c1.dismiss === 1 && Math.abs((c1.ctr ?? 0) - 0.2) < 1e-9, 'A-2 c1 曝光/点击/关闭/CTR 精确');
      ok(ads.totals.impression === 10 && ads.totals.click === 3 && Math.abs((ads.totals.ctr ?? 0) - 0.3) < 1e-9, 'A-3 合计精确');
      eq(formatCtr(0, 0), '—', 'A-4 0 曝光 CTR 显示 —');
      eq(formatCtr(8, 1), '12.5%', 'A-5 CTR 百分比格式');
      eq(summarizeAds(null).rows.length, 0, 'A-6 空输入不抛');

      const u0 = summarizeUsage({ total: 0 });
      ok(u0.total === 0 && u0.activeRate24h === null, 'A-7 总实例 0 ⇒ 活跃率 null');
      const u = summarizeUsage({ total: 4, active_24h: 2, active_7d: 3, by_tier: [{ license_tier: 'pro', count: 2, last_used: 't' }], by_version: [{ app_version: '0.13.0', count: 4 }], by_platform: [{ platform: 'darwin', arch: 'arm64', count: 3 }], daily: [{ day: '2026-12-20', dau: 2 }], recent: [{ install_short: 'aaaaaaaa' }] });
      ok(u.activeRate24h === 0.5 && u.by_tier.length === 1 && u.by_version[0]!.count === 4 && u.daily[0]!.dau === 2, 'A-8 使用分布/DAU 精确');
      const rev = summarizeRevenue({ orders: 3, paid_orders: 2, paid_fen: 608900, by_sku: [{ sku: 'pro-monthly', orders: 1, paid_fen: 9900 }, { sku: 'team-yearly', orders: 1, paid_fen: 599000 }], by_source: [{ source: 'manual', orders: 2, paid_fen: 608900 }] });
      ok(rev.orders === 3 && rev.paid_orders === 2 && rev.paid_fen === 608900 && rev.avg_fen === 304450 && rev.by_sku.length === 2 && rev.by_source.length === 1, 'A-10 收入汇总/客单价（分）精确');
      const rev0 = summarizeRevenue({ orders: 0, paid_orders: 0, paid_fen: 0, by_sku: [], by_source: [] });
      ok(rev0.avg_fen === null && rev0.paid_fen === 0, 'A-11 无已支付订单 ⇒ 客单价 null（不编 0）');
      ok(summarizeRevenue(null).orders === 0 && summarizeRevenue({ orders: 1, paid_orders: 1, by_sku: [{ sku: 'x', orders: 1, paid_fen: 1234 }] }).paid_fen === 1234, 'A-12 收入缺汇总字段时由明细兜底、空输入不抛');
      const dash = buildDashboard({ generated_at: 't', days: 30, claims: { pending: 1, issued: 2 }, orders: 3, revenue: { orders: 3, paid_orders: 2, paid_fen: 608900 }, ads: [], usage: { total: 1 } });
      ok(dash.claims.total === 3 && dash.claims.pending === 1 && dash.orders === 3 && dash.days === 30 && dash.revenue.paid_fen === 608900, 'A-9 buildDashboard 缺字段兜底 + 收入入模型');
    }

    console.log('\n【P】服务层往返（mock Worker + 临时仓库 + 临时密钥）');
    {
      const dir = mkTempRepo(); tmps.push(dir);
      const cfg: AdminConfig = {
        repoRoot: dir,
        workerUrl: 'https://workerant.cn',
        adminToken: 'test-worker-token',
        mbdXToken: 'test-mbd-token',
        signingKeyPath: path.join(dir, 'data', 'license-signing-key.pem'),
        earlyBirdLedgerPath: path.join(dir, 'data', 'early-bird-redemptions.jsonl'),
        issuedLedgerPath: path.join(dir, 'data', 'admin-issued.jsonl'),
        signingPublicKeyPemOverride: pubPem,
      };
      const claimsStore: Array<Record<string, unknown>> = [
        { id: 11, order_no: 'ORD-1101', fingerprint: FP, sku: 'pro-yearly', status: 'pending', tier: null, expires_at: null, created_at: '2026-12-20 10:00:00', updated_at: '2026-12-20 10:00:00' },
        { id: 12, order_no: 'ORD-1202', fingerprint: 'FFFF-EEEE-DDDD-CCCC', sku: 'early-bird', status: 'pending', tier: null, expires_at: null, created_at: '2026-12-20 10:01:00', updated_at: '2026-12-20 10:01:00' },
      ];
      const uploads: Array<{ id: number; body: Record<string, unknown>; auth: string }> = [];
      const workerCalls: string[] = [];
      const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        workerCalls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
        const auth = String((init?.headers as Record<string, string>)?.authorization ?? '');
        if (auth !== 'Bearer test-worker-token') return resp(401, { error: { code: 'UNAUTHORIZED', message: 'bad' } });
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        if (u.pathname === '/api/admin/claims' && (init?.method ?? 'GET') === 'GET') {
          return resp(200, { data: { claims: claimsStore.map((c) => ({ ...c, has_license: c.status === 'issued', license_sha256: c.status === 'issued' ? 'abcdef012345' : null })) } });
        }
        if (u.pathname === '/api/admin/orders' && (init?.method ?? 'GET') === 'GET') {
          return resp(200, { data: { orders: [{ order_no: 'ORD-1101', sku: 'pro-yearly', amount_fen: 89900, state: 'paid', source: 'manual', claims: [] }] } });
        }
        if (u.pathname === '/api/admin/orders' && init?.method === 'POST') {
          return resp(200, { data: { order: { ...body, state: 'paid', source: 'manual' } } });
        }
        const m = /^\/api\/admin\/claims\/(\d+)\/(issue|reject|revoke)$/.exec(u.pathname);
        if (m && init?.method === 'POST') {
          const id = Number(m[1]);
          const c = claimsStore.find((x) => Number(x.id) === id);
          if (!c) return resp(404, { error: { code: 'CLAIM_NOT_FOUND', message: 'not found' } });
          if (m[2] === 'issue') {
            uploads.push({ id, body, auth });
            c.status = 'issued';
            c.tier = body.tier;
            c.expires_at = body.expires_at;
            return resp(200, { data: { claim: { ...c, has_license: true, license_sha256: 'abcdef012345' } } });
          }
          if (m[2] === 'reject') { c.status = 'rejected'; return resp(200, { data: { claim: { ...c } } }); }
          c.status = 'revoked';
          return resp(200, { data: { claim: { ...c } } });
        }
        if (u.pathname === '/api/admin/overview') {
          return resp(200, { data: { generated_at: NOW.toISOString(), days: 30, claims: { pending: 1, issued: 1 }, orders: 1, ads: [], usage: { total: 1, active_24h: 1 } } });
        }
        return resp(404, { error: { code: 'NOT_FOUND', message: 'no' } });
      }) as unknown as typeof fetch;
      const svc = createAdminService({ config: cfg, fetchImpl, now: () => NOW });

      const summary = svc.configSummary();
      ok(!JSON.stringify(summary).includes('test-worker-token') && !JSON.stringify(summary).includes('test-mbd-token'), 'P-1 服务摘要不含 token');

      const issued = await svc.issueClaim({ claimId: 11, skuId: 'pro-yearly' });
      ok(issued.ok === true && issued.issued?.tier === 'pro' && issued.issued?.expires_at === '2027-12-20T12:00:00.000Z', 'P-2 服务签发成功（默认年付到期）', issued.message);
      const up = uploads[0]!;
      ok(uploads.length === 1 && up.id === 11 && up.auth === 'Bearer test-worker-token', 'P-3 上传到 Worker 对应 claim 且带 Bearer');
      ok(String(up.body.license_text).startsWith('WA-LICENSE-v1.') && !('private_key' in up.body), 'P-4 只上传已签文本（无私钥字段）');
      const v = verifyLicense(String(up.body.license_text), { publicKeyPem: pubPem, now: NOW, fingerprints: [FP] });
      ok(v.ok && v.payload?.tier === 'pro' && v.payload?.devices[0] === FP, 'P-5 上传文本可用公钥验过且绑定取件指纹');
      const ledger = fs.readFileSync(path.join(dir, 'data', 'admin-issued.jsonl'), 'utf-8').trim().split('\n');
      const rec = JSON.parse(ledger[0]!);
      ok(ledger.length === 1 && rec.order_no === 'ORD-1101' && rec.claim_id === 11 && rec.tier === 'pro' && String(rec.license_sha256).length === 16, 'P-6 本地签发台账写入（无文本/无私钥）');
      ok(!fs.readFileSync(path.join(dir, 'data', 'admin-issued.jsonl'), 'utf-8').includes('WA-LICENSE-v1.'), 'P-7 本地台账不抄许可文本全文');

      const eb = await svc.issueClaim({ claimId: 12, skuId: 'early-bird' });
      ok(eb.ok === true && eb.issued?.expires_at === null, 'P-8 早鸟签发成功且永久');
      const ebl = fs.readFileSync(path.join(dir, 'data', 'early-bird-redemptions.jsonl'), 'utf-8').trim().split('\n');
      ok(ebl.length === 1 && JSON.parse(ebl[0]!).at === NOW.toISOString(), 'P-9 早鸟名额账追加一行');
      const eb2 = await svc.issueClaim({ claimId: 12, skuId: 'early-bird' });
      ok(eb2.ok === true && fs.readFileSync(path.join(dir, 'data', 'early-bird-redemptions.jsonl'), 'utf-8').trim().split('\n').length === 2, 'P-10 再次签发早鸟再记一行（幂等以云端为准）');

      // 早鸟售罄：临时仓库写满 100 行 → 拒签且不调用上传
      const dir2 = mkTempRepo(); tmps.push(dir2);
      fs.writeFileSync(path.join(dir2, 'data', 'early-bird-redemptions.jsonl'), Array.from({ length: EARLY_BIRD.seats }, () => JSON.stringify({ at: 'x' })).join('\n') + '\n');
      const uploads2: string[] = [];
      const f2 = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        if (u.pathname === '/api/admin/claims') return resp(200, { data: { claims: [{ id: 21, order_no: 'ORD-2101', fingerprint: FP, sku: 'early-bird', status: 'pending', tier: null, expires_at: null }] } });
        if (u.pathname.includes('/issue')) { uploads2.push(String(url)); return resp(500, { error: { code: 'X', message: 'should not call' } }); }
        return resp(404, { error: { code: 'NOT_FOUND', message: 'no' } });
      }) as unknown as typeof fetch;
      const svc2 = createAdminService({
        config: { ...cfg, repoRoot: dir2, signingKeyPath: path.join(dir2, 'data', 'license-signing-key.pem'), earlyBirdLedgerPath: path.join(dir2, 'data', 'early-bird-redemptions.jsonl'), issuedLedgerPath: path.join(dir2, 'data', 'admin-issued.jsonl') },
        fetchImpl: f2, now: () => NOW,
      });
      const sold = await svc2.issueClaim({ claimId: 21, skuId: 'early-bird' });
      ok(!sold.ok && sold.code === 'EARLY_BIRD_SOLD_OUT' && uploads2.length === 0, 'P-11 早鸟满席 ⇒ 拒签且不上传');

      // 缺私钥
      fs.rmSync(path.join(dir2, 'data', 'license-signing-key.pem'));
      const noKey = await svc2.issueClaim({ claimId: 21, skuId: 'pro-monthly' });
      ok(!noKey.ok && noKey.code === 'SIGNING_KEY_MISSING', 'P-12 私钥文件缺失 ⇒ 如实失败');

      // 坏 token ⇒ Worker 401 转可读
      const badSvc = createAdminService({ config: { ...cfg, adminToken: 'wrong' }, fetchImpl, now: () => NOW });
      const badTok = await badSvc.listClaims('all');
      ok(!badTok.ok && /token 不正确|401/.test(badTok.message || ''), 'P-13 坏 token 映射为可读错误');
      const noTokSvc = createAdminService({ config: { ...cfg, adminToken: '' }, fetchImpl, now: () => NOW });
      const noTok = await noTokSvc.overview(30);
      ok(!noTok.ok && (noTok.message || '').includes('未配置 WA_ADMIN_TOKEN'), 'P-14 未配 token 不触网且如实提示');

      // 手录订单 / 拒绝 / 吊销 / 核验 / 总览
      const co = await svc.createOrder({ order_no: 'ORD-1101', sku: 'pro-yearly', amount_fen: 89900, note: '手录' });
      ok(co.ok === true, 'P-15 服务手录订单');
      const badCo = await svc.createOrder({ order_no: 'x', sku: 'nope', amount_fen: -1 });
      ok(!badCo.ok && badCo.code === 'BAD_REQUEST', 'P-16 手录订单本地校验');
      const rj = await svc.rejectClaim(11, '重复');
      ok(rj.ok === true, 'P-17 拒绝取件走 Worker');
      const rv = await svc.revokeClaim(11);
      ok(rv.ok === true, 'P-18 吊销取件走 Worker');
      const ov = await svc.overview(30);
      ok(ov.ok === true && ov.dashboard?.claims.pending === 1 && ov.dashboard?.usage.total === 1, 'P-19 服务总览返回 dashboard');
      const orders = await svc.listOrders();
      ok(orders.ok === true && orders.orders?.length === 1 && orders.orders[0]!.order_no === 'ORD-1101', 'P-20 服务订单列表');
      const mbdCalls: Array<{ url: string; headers: Record<string, string>; method: string; body?: Record<string, unknown> }> = [];
      const fMbd = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        mbdCalls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string>, method: String(init?.method ?? 'GET'), body });
        if (u.host === 'x.mbd.pub' && u.pathname === '/api/order-detail') {
          return resp(200, { code: 200, result: { state: 'success', orderamount: 899, payway: 'alipay', orderid: 'ORD-1101', urlkey: 'YZaWkpdvZg==' } });
        }
        if (u.host === 'x.mbd.pub' && u.pathname === '/api/order-list') {
          return resp(200, { code: 200, result: { count: 1, orders: [{ orderid: 'ORD-SYNC-1', orderamount: 1999, payway: 'wx', urlkey: 'YZaWkpdvaA', ordertime: 1766200000 }] } });
        }
        if (u.pathname === '/api/admin/orders' && init?.method === 'POST') {
          return resp(200, { data: { order: { ...body, state: 'paid' } } });
        }
        return resp(404, { error: { code: 'NOT_FOUND', message: 'no' } });
      }) as unknown as typeof fetch;
      const svcMbd = createAdminService({ config: cfg, fetchImpl: fMbd, now: () => NOW });
      const vo = await svcMbd.verifyOrder('ORD-1101');
      ok(vo.ok && vo.paid && vo.saved === true && vo.skuId === 'pro-yearly' && vo.amountYuan === 899, 'P-21 订单核验成功并按 urlkey 映射 SKU、自动记入订单台账');
      const detailCall = mbdCalls.find((c) => c.url.startsWith(MBD_OLD_ORDER_ENDPOINT))!;
      const saveCall = mbdCalls.find((c) => c.url.includes('/api/admin/orders') && c.method === 'POST')!;
      ok(detailCall && detailCall.headers['x-token'] === 'test-mbd-token' && detailCall.url.includes('order_id=ORD-1101'), 'P-21b 核验只打 x.mbd.pub 旧接口且 x-token 只在请求头');
      ok(saveCall && saveCall.headers.authorization === 'Bearer test-worker-token' && !JSON.stringify(saveCall.body).includes('test-mbd-token'), 'P-21c 自动入账走 Worker 管理端且不带面包多凭据');
      ok(saveCall && saveCall.body?.sku === 'pro-yearly' && saveCall.body?.amount_fen === 89900 && saveCall.body?.source === 'verify', 'P-21d 入账字段：SKU/金额（元→分）/来源 verify');
      ok(!JSON.stringify(vo).includes('test-mbd-token'), 'P-22 核验结果不含凭据');
      const sy = await svcMbd.syncOrders(100);
      ok(sy.ok && sy.imported === 1 && sy.failed === 0, 'P-23 从面包多同步订单列表导入 1 笔');
      const syncCall = mbdCalls.filter((c) => c.url.includes('/api/admin/orders') && c.method === 'POST').pop()!;
      ok(syncCall.body?.order_no === 'ORD-SYNC-1' && syncCall.body?.sku === 'early-bird' && syncCall.body?.amount_fen === 199900 && syncCall.body?.source === 'sync', 'P-24 同步按 urlkey 忽略 base64 = 差异映射 early-bird 且 source=sync');
      // 列表接口返回 0 单时：按本地取件订单号复核 order-detail 补入
      const fbCalls: string[] = [];
      const fbPosts: Array<Record<string, unknown>> = [];
      const fFb = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        fbCalls.push(`${init?.method ?? 'GET'} ${u.host}${u.pathname}`);
        if (u.host === 'x.mbd.pub' && u.pathname === '/api/order-list') return resp(200, { code: 200, result: { count: 0, orders: [] } });
        if (u.host === 'x.mbd.pub' && u.pathname === '/api/order-detail') return resp(200, { code: 200, result: { state: 'success', orderamount: 99, payway: 'zfb', orderid: 'ORD-FB-1', urlkey: 'YZaWkpduag==' } });
        if (u.pathname === '/api/admin/claims') return resp(200, { data: { claims: [{ id: 1, order_no: 'ORD-FB-1', fingerprint: FP, sku: 'pro-monthly', status: 'issued', tier: 'pro', expires_at: null, created_at: '', updated_at: '' }] } });
        if (u.pathname === '/api/admin/orders' && init?.method === 'POST') { fbPosts.push(body); return resp(200, { data: { order: { ...body, state: 'paid' } } }); }
        return resp(404, { error: { code: 'NOT_FOUND', message: 'no' } });
      }) as unknown as typeof fetch;
      const svcFb = createAdminService({ config: cfg, fetchImpl: fFb, now: () => NOW });
      const syFb = await svcFb.syncOrders(100);
      ok(syFb.ok && syFb.imported === 1 && syFb.fromList === 0 && syFb.fromClaims === 1, 'P-25 列表 0 单时按本地取件订单号复核 order-detail 补入（fromClaims=1）', JSON.stringify(syFb));
      ok(fbPosts.length === 1 && fbPosts[0]!.order_no === 'ORD-FB-1' && fbPosts[0]!.sku === 'pro-monthly' && fbPosts[0]!.amount_fen === 9900 && fbPosts[0]!.source === 'sync', 'P-26 补入订单字段正确（urlkey 匹配 pro-monthly / 99 元→9900 分 / source=sync）');
      // 真·0 单且无取件：不谎报已全量同步，给原因与本地数量
      const fEmpty = (async (url: string | URL | Request) => {
        const u = new URL(String(url));
        if (u.host === 'x.mbd.pub' && u.pathname === '/api/order-list') return resp(200, { code: 200, result: { count: 0, orders: [] } });
        if (u.pathname === '/api/admin/claims') return resp(200, { data: { claims: [] } });
        if (u.pathname === '/api/admin/overview') return resp(200, { data: { orders: 1, claims: {}, ads: [], usage: {} } });
        return resp(404, { error: { code: 'NOT_FOUND', message: 'no' } });
      }) as unknown as typeof fetch;
      const sEmpty = await createAdminService({ config: cfg, fetchImpl: fEmpty, now: () => NOW }).syncOrders(100);
      ok(sEmpty.ok && sEmpty.imported === 0 && sEmpty.message.includes('返回 0 单') && sEmpty.message.includes('本地台账当前 1 笔'), 'P-27 上游 0 单如实说明原因与本地台账数量');
      // 退款识别：核验把订单更新为 refunded；同步列表 refund 也标记 refunded
      const refundPosts: Array<Record<string, unknown>> = [];
      const fRefund = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        if (u.host === 'x.mbd.pub' && u.pathname === '/api/order-detail') {
          return resp(200, { code: 200, result: { state: 'success', payway: 'refund', orderamount: 99, orderid: 'b4702533521ca94b4f0fc55a1c7a5d8f', urlkey: 'YZaWkpduag==', ordertime: 1766200000 } });
        }
        if (u.host === 'x.mbd.pub' && u.pathname === '/api/order-list') {
          return resp(200, { code: 200, result: { count: 1, orders: [{ orderid: 'ORD-SYNC-RF', orderamount: 99, payway: 'refund', urlkey: 'YZaWkpduag==', ordertime: 1766200000 }] } });
        }
        if (u.pathname === '/api/admin/claims') return resp(200, { data: { claims: [] } });
        if (u.pathname === '/api/admin/orders' && init?.method === 'POST') { refundPosts.push(body); return resp(200, { data: { order: { ...body, state: body.state ?? 'paid' } } }); }
        return resp(404, { error: { code: 'NOT_FOUND', message: 'no' } });
      }) as unknown as typeof fetch;
      const svcRefund = createAdminService({ config: cfg, fetchImpl: fRefund, now: () => NOW });
      const rv2 = await svcRefund.verifyOrder('b4702533521ca94b4f0fc55a1c7a5d8f');
      ok(rv2.ok && rv2.found && !rv2.paid && rv2.refunded === true && rv2.saved === true && rv2.message.includes('已退款'), 'P-28 核验退款订单：识别已退款并更新订单台账');
      ok(refundPosts[0]?.order_no === 'b4702533521ca94b4f0fc55a1c7a5d8f' && refundPosts[0]?.state === 'refunded' && refundPosts[0]?.source === 'verify' && refundPosts[0]?.sku === 'pro-monthly', 'P-28b 退款入账 body 带 state=refunded/source=verify/SKU');
      const syRefund = await svcRefund.syncOrders(100);
      const rfPost = refundPosts.find((p) => p.order_no === 'ORD-SYNC-RF');
      ok(syRefund.ok && syRefund.imported === 1 && rfPost?.state === 'refunded' && rfPost?.source === 'sync' && syRefund.message.includes('退款'), 'P-29 同步列表中的 payway=refund 订单按已退款入账并提示', JSON.stringify(syRefund));
    }

    console.log('\n【M】广告管理与超时重试（cf 客户端）');
    {
      const dirAd = mkTempRepo(); tmps.push(dirAd);
      fs.mkdirSync(path.join(dirAd, 'site'), { recursive: true });
      fs.writeFileSync(path.join(dirAd, 'site', 'ads.json'), read('site/ads.json'));
      let published = 0;
      const cfgAd: AdminConfig = {
        repoRoot: dirAd,
        workerUrl: 'https://workerant.cn',
        adminToken: 'test-worker-token',
        mbdXToken: 'test-mbd-token',
        signingKeyPath: path.join(dirAd, 'data', 'license-signing-key.pem'),
        earlyBirdLedgerPath: path.join(dirAd, 'data', 'early-bird-redemptions.jsonl'),
        issuedLedgerPath: path.join(dirAd, 'data', 'admin-issued.jsonl'),
        signingPublicKeyPemOverride: pubPem,
      };
      const svcAd = createAdminService({
        config: cfgAd,
        fetchImpl: (async () => resp(500, {})) as unknown as typeof fetch,
        publishAdsImpl: async () => { published++; return { ok: true, message: 'mock publish ok', output: 'deployed' }; },
        now: () => NOW,
      });
      const g0 = await svcAd.adsGet();
      ok(g0.ok && g0.campaigns.length >= 1 && g0.file === path.join(dirAd, 'site', 'ads.json'), 'M-1 adsGet 读取 site/ads.json 并通过唯一校验真源');
      const edited = g0.campaigns.map((c, i) => i === 0 ? { ...c, title: '测试标题已改' } : c);
      const s1 = await svcAd.adsSave({ enabled: false, campaigns: edited });
      ok(s1.ok && s1.ads?.enabled === false && s1.ads?.campaigns[0]?.title === '测试标题已改', 'M-2 adsSave 写盘并可回读');
      const raw = JSON.parse(fs.readFileSync(path.join(dirAd, 'site', 'ads.json'), 'utf-8'));
      ok(raw.enabled === false && raw.updated_at === NOW.toISOString() && raw.campaigns[0].title === '测试标题已改', 'M-3 落盘含 updated_at/全局开关/修改内容');
      const before = fs.readFileSync(path.join(dirAd, 'site', 'ads.json'), 'utf-8');
      const badSave = await svcAd.adsSave({ enabled: true, campaigns: [{ id: 'x1', title: 't', body: '', cta_label: '了解', target_url: 'http://insecure.example', weight: 1 }] });
      ok(!badSave.ok && (badSave.message || '').includes('校验失败') && fs.readFileSync(path.join(dirAd, 'site', 'ads.json'), 'utf-8') === before, 'M-4 非法 URL 拒写且原文件不变');
      const added = await svcAd.adsSave({ enabled: true, campaigns: [...edited, { title: '新增测试', target_url: 'https://example.com/new', body: '正文', cta_label: '了解', weight: 2, surfaces: ['idle_card'] }] });
      ok(added.ok && added.ads?.campaigns.length === edited.length + 1 && /^ad_[0-9a-f]{8}$/.test(String(added.ads?.campaigns[edited.length]?.id)) && added.ads?.campaigns[edited.length]?.surfaces === 'idle_card', 'M-5 新增条目自动生成 ad_ 前缀 id 且 surfaces 数组归一为串');
      const pub = await svcAd.adsPublish();
      ok(pub.ok && published === 1 && (pub.message || '').includes('mock publish ok'), 'M-6 adsPublish 校验通过后调发布实现');
      fs.writeFileSync(path.join(dirAd, 'site', 'ads.json'), '{bad json');
      const gBad = await svcAd.adsGet();
      ok(!gBad.ok && gBad.errors.length > 0, 'M-7 坏 JSON 如实报错不抛');
      const pubBad = await svcAd.adsPublish();
      ok(!pubBad.ok && (pubBad.message || '').includes('校验') && published === 1, 'M-8 校验不过不触发发布');

      // cf 客户端重试/超时
      let c1 = 0;
      const fOnce = (async () => { c1++; if (c1 === 1) throw new Error('ECONNRESET'); return resp(200, { data: { orders: [] } }); }) as unknown as typeof fetch;
      const cl1 = createCfClient({ workerUrl: 'https://workerant.cn', adminToken: 't', fetchImpl: fOnce, timeoutMs: 500, retryDelayMs: 1 });
      const r1 = await cl1.listOrders(1, 0);
      ok(r1.ok && c1 === 2, 'M-9 Cloudflare 请求网络失败自动重试后成功');
      let c2 = 0;
      const f401 = (async () => { c2++; return resp(401, { error: { code: 'UNAUTHORIZED', message: 'bad' } }); }) as unknown as typeof fetch;
      const r2 = await createCfClient({ workerUrl: 'https://workerant.cn', adminToken: 't', fetchImpl: f401, timeoutMs: 500, retryDelayMs: 1 }).listOrders(1, 0);
      ok(!r2.ok && c2 === 1, 'M-10 401 不重试（鉴权错误立即返回）');
      let c3 = 0;
      const fDown = (async () => { c3++; throw new Error('ETIMEDOUT'); }) as unknown as typeof fetch;
      const r3 = await createCfClient({ workerUrl: 'https://workerant.cn', adminToken: 't', fetchImpl: fDown, timeoutMs: 500, retryDelayMs: 1 }).listOrders(1, 0);
      ok(!r3.ok && c3 === 3 && (r3.message || '').includes('已重试 2 次'), 'M-11 持续网络失败重试 2 次后如实报错');
      const cfSrc = read('apps/_local-admin/src/cf.ts');
      ok(cfSrc.includes('DEFAULT_TIMEOUT_MS = 25_000') && cfSrc.includes('DEFAULT_RETRIES = 2'), 'M-12 Cloudflare 客户端缺省 25s 超时 + 2 次重试');
    }

    console.log('\n【Q】按订单聚合与超发校验');
    {
      const dirQ = mkTempRepo(); tmps.push(dirQ);
      const cfgQ: AdminConfig = {
        repoRoot: dirQ, workerUrl: 'https://workerant.cn', adminToken: 'test-worker-token', mbdXToken: '',
        signingKeyPath: path.join(dirQ, 'data', 'license-signing-key.pem'),
        earlyBirdLedgerPath: path.join(dirQ, 'data', 'early-bird-redemptions.jsonl'),
        issuedLedgerPath: path.join(dirQ, 'data', 'admin-issued.jsonl'),
        signingPublicKeyPemOverride: pubPem,
      };
      const FP20 = 'DDDD-0000-0000-0020';
      const FP21 = 'DDDD-0000-0000-0021';
      const existingDevices = Array.from({ length: 19 }, (_, i) => `EEEE-0000-0000-${String(i + 1).padStart(4, '0')}`);
      const claimsQ = [
        { id: 501, order_no: 'ORD-Q-1', fingerprint: existingDevices[0], sku: 'team-yearly', status: 'issued', tier: 'team', expires_at: null, created_at: '2026-12-20 10:00:00', updated_at: '2026-12-20 10:00:00', devices: existingDevices },
        { id: 502, order_no: 'ORD-Q-1', fingerprint: FP20, sku: 'team-yearly', status: 'pending', tier: null, expires_at: null, created_at: '2026-12-20 10:01:00', updated_at: '2026-12-20 10:01:00' },
      ];
      const upPosts: Array<Record<string, unknown>> = [];
      const fQ = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        if (u.pathname === '/api/admin/claims') return resp(200, { data: { claims: claimsQ } });
        if (u.pathname === '/api/admin/orders') return resp(200, { data: { orders: [] } });
        if (u.pathname.endsWith('/issue') && init?.method === 'POST') {
          upPosts.push({ path: u.pathname, body });
          const id = Number(u.pathname.split('/')[4]);
          const c = claimsQ.find((x) => x.id === id);
          if (c) { c.status = 'issued'; c.tier = String(body.tier); c.expires_at = body.expires_at as string | null; }
          return resp(200, { data: { claim: { ...c, has_license: true } } });
        }
        return resp(404, { error: { code: 'NOT_FOUND', message: 'no' } });
      }) as unknown as typeof fetch;
      const svcQ = createAdminService({ config: cfgQ, fetchImpl: fQ, now: () => NOW });
      const over = await svcQ.issueClaim({ claimId: 502, devices: [FP20, FP21] });
      ok(!over.ok && over.code === 'OVER_ISSUE' && (over.message || '').includes('超发拦截') && (over.message || '').includes('21') && (over.message || '').includes('20') && upPosts.length === 0, 'Q-1 团队订单已占用 19 台 + 本次 2 台 ⇒ 超发拦截（21/20）且不上传', over.message);
      const fit = await svcQ.issueClaim({ claimId: 502, devices: [FP20] });
      ok(fit.ok && upPosts.length === 1, 'Q-2 占用 19 + 本次 1 台 = 20/20 ⇒ 允许签发');
      // 重签同一 claim：排除自身旧设备后再校验（已签发 19+1=20 台，重签同一份仍 20 ≤20）
      const reissue = await svcQ.issueClaim({ claimId: 502, devices: [FP20] });
      // 此时 claimsQ 中 502 已是 issued 且 devices 由 mock 不回填；服务按 fallback [FP20] 计入 used? 排除自身 id ⇒ used 为 501 的 19 台；+ FP20=20 允许
      ok(reissue.ok, 'Q-3 重签同一取件排除自身占用（仍 20/20 允许）');
      // 个人档上限 3
      const claimsQ2 = [
        { id: 601, order_no: 'ORD-Q-PRO', fingerprint: '1111-1111-1111-1111', sku: 'pro-monthly', status: 'issued', tier: 'pro', expires_at: null, created_at: '', updated_at: '', devices: ['1111-1111-1111-1111', '2222-2222-2222-2222'] },
        { id: 602, order_no: 'ORD-Q-PRO', fingerprint: '3333-3333-3333-3333', sku: 'pro-monthly', status: 'pending', tier: null, expires_at: null, created_at: '', updated_at: '' },
      ];
      const fQ2 = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        if (u.pathname === '/api/admin/claims') return resp(200, { data: { claims: claimsQ2 } });
        if (u.pathname === '/api/admin/orders') return resp(200, { data: { orders: [] } });
        if (u.pathname.endsWith('/issue') && init?.method === 'POST') return resp(200, { data: { claim: { ...claimsQ2[1], status: 'issued', tier: 'pro' } } });
        return resp(404, { error: { code: 'NOT_FOUND', message: 'no' } });
      }) as unknown as typeof fetch;
      const svcQ2 = createAdminService({ config: cfgQ, fetchImpl: fQ2, now: () => NOW });
      const overPro = await svcQ2.issueClaim({ claimId: 602, devices: ['3333-3333-3333-3333', '4444-4444-4444-4444'] });
      ok(!overPro.ok && overPro.code === 'OVER_ISSUE' && (overPro.message || '').includes('上限 3 台'), 'Q-4 个人档占用 2 + 本次 2 ⇒ 超发拦截（4/3）', overPro.message);
      const fitPro = await svcQ2.issueClaim({ claimId: 602 });
      ok(fitPro.ok, 'Q-5 个人档占用 2 + 本次 1（默认取件指纹）= 3/3 ⇒ 允许签发');
    }

    console.log('\n【K】Electron 安全与公开仓排除');
    {
      const mainSrc = read('apps/_local-admin/src/main.ts');
      for (const token of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true', 'webSecurity: true', 'webviewTag: false']) {
        ok(mainSrc.includes(token), `K-1 主进程窗口配置含 ${token}`);
      }
      ok(mainSrc.includes("preload: path.join(__dirname, '..', 'preload.cjs')"), 'K-2 preload 仅本地文件');
      ok(mainSrc.includes('fileURLToPath(import.meta.url)') && mainSrc.includes('const __dirname'), 'K-2b ESM 主进程自建 __dirname（不依赖 CJS 全局）');
      ok(mainSrc.includes("'will-navigate'") && mainSrc.includes('setWindowOpenHandler') && mainSrc.includes('loadFile('), 'K-3 本地加载 + 外链拦截');
      for (const ch of ['admin:config', 'admin:overview', 'admin:listOrders', 'admin:listClaims', 'admin:createOrder', 'admin:verifyOrder', 'admin:syncOrders', 'admin:issueClaim', 'admin:rejectClaim', 'admin:revokeClaim', 'admin:adsGet', 'admin:adsSave', 'admin:adsPublish']) {
        ok(mainSrc.includes(`'${ch}'`), `K-4 IPC 白名单在册：${ch}`);
      }
      ok(!/console\.(log|info|warn|error)\([^)]*(adminToken|mbdXToken|privateKeyPem|licenseText)/.test(mainSrc), 'K-5 主进程不打印凭据/私钥/许可文本');
      const pre = read('apps/_local-admin/preload.cjs');
      ok(pre.includes("contextBridge.exposeInMainWorld('adminApi'") && pre.includes("require('electron')"), 'K-6 preload 只暴露 adminApi');
      ok(!/require\(['"](fs|child_process|node:)/.test(pre) && !/process\./.test(pre), 'K-7 preload 无 Node/进程 API');
      ok((pre.match(/ipcRenderer\.invoke\('admin:/g) ?? []).length === 13, 'K-8 preload 只列 13 个白名单 invoke');
      const app = read('apps/_local-admin/public/app.js');
      ok(!/\bfetch\s*\(/.test(app) && !/require\s*\(/.test(app) && !/process\./.test(app) && !/XMLHttpRequest/.test(app), 'K-9 渲染层零 fetch/require/process/XHR');
      ok(/adminApi\.overview/.test(app) && /adminApi\.issueClaim/.test(app) && /adminApi\.verifyOrder/.test(app) && /adminApi\.syncOrders/.test(app), 'K-10 渲染层只经 adminApi');
      // GUI 修复：本地时区展示/输入、刷新反馈、同步按钮
      const htmlPage = read('apps/_local-admin/public/index.html');
      const tfSrc = read('apps/_local-admin/public/timefmt.js');
      const ctx: Record<string, unknown> = {};
      vm.runInNewContext(tfSrc, ctx);
      const TF = ctx.WaTimeFmt as { parseDate(v: unknown): Date | null; formatLocal(v: unknown): string; toLocalInput(v: unknown): string; fromLocalInputToIso(v: unknown): string | null; localInputPlusDays(d: number, n?: number): string; tzLabel(): string };
      const dUtc = new Date('2026-12-20T04:00:00.000Z');
      const pad2 = (n: number): string => String(n).padStart(2, '0');
      const wantLocal = `${dUtc.getFullYear()}-${pad2(dUtc.getMonth() + 1)}-${pad2(dUtc.getDate())} ${pad2(dUtc.getHours())}:${pad2(dUtc.getMinutes())}:${pad2(dUtc.getSeconds())}`;
      eq(TF.formatLocal('2026-12-20 04:00:00'), wantLocal, 'K-21 SQLite UTC 时间按本地时区展示');
      eq(TF.formatLocal('2026-12-20T04:00:00.000Z'), wantLocal, 'K-22 ISO Z 时间按本地时区展示');
      eq(TF.formatLocal('not-a-date'), '—', 'K-23 坏时间不编造（—）');
      eq(TF.fromLocalInputToIso(TF.toLocalInput('2026-12-20T04:00:00.000Z')), '2026-12-20T04:00:00.000Z', 'K-24 本地 datetime-local ↔ UTC ISO 往返无损');
      eq(TF.fromLocalInputToIso(''), null, 'K-25 空到期输入 → null（永久）');
      ok(/^UTC[+-]\d{2}:\d{2}$/.test(TF.tzLabel()), 'K-26 时区标注在册');
      ok(htmlPage.includes('timefmt.js') && htmlPage.indexOf('timefmt.js') < htmlPage.indexOf('app.js'), 'K-27 渲染页先载入 timefmt.js');
      ok(htmlPage.includes('type="datetime-local"') && htmlPage.includes('到期时间（本地时间'), 'K-28 到期输入使用本地 datetime-local 且标明本地时间');
      ok(app.includes('数据时刻（${TF.tzLabel()}）：') && app.includes('fmtTime(r.orderedAt)') && app.includes('金额=${rawYuan(r.amountYuan)}'), 'K-29 数据时刻/下单时间/金额展示本地化与元口径');
      ok(app.includes('刷新中…') && app.includes('已刷新 · ') && htmlPage.includes('data-refresh-msg'), 'K-30 刷新按钮有进行中与完成反馈');
      ok(app.includes('syncOrders') && htmlPage.includes('id="sync-orders"') && htmlPage.includes('同步面包多订单'), 'K-31 面包多订单同步入口在册');
      ok(app.includes('fromLocalInputToIso(expRaw)') && app.includes('localInputPlusDays(picked.termDays)'), 'K-32 签发到期本地输入转 ISO 再提交');
      ok((app.match(/日期（UTC）/g) ?? []).length >= 2, 'K-33 D1 按日聚合明确标注 UTC 日（广告日与日活日两处）');
      ok(read('apps/_local-admin/src/orders.ts').includes("'https://x.mbd.pub/api/order-detail'") && !read('apps/_local-admin/src/orders.ts').includes('x.mianbaoduo.com'), 'K-34 订单查询指向可解析的 x.mbd.pub 旧接口');
      const html = read('apps/_local-admin/public/index.html');
      ok(/Content-Security-Policy/.test(html) && /default-src 'self'/.test(html) && /connect-src 'none'/.test(html), 'K-11 渲染页 CSP 自限（禁外部连接）');
      for (const t of ['总览', '订单与待签发', '签发确认', '已签发', '收入明细', '广告管理', '广告与运营']) ok(htmlPage.includes(t), `K-12 七页签在册：${t}`);
      // 本轮 GUI 反馈：中文统一展示 + 收入明细 + IMK 噪声过滤
      ok(htmlPage.includes('data-page="revenue"') && htmlPage.includes('收入明细') && htmlPage.includes('收入明细清单') && htmlPage.includes('按方案汇总') && htmlPage.includes('按来源汇总') && htmlPage.includes('按日汇总'), 'K-35 收入明细页与汇总区在册');
      ok(app.includes('data-revenue-kpi') && app.includes('data-revenue-order') && app.includes('已支付订单') && app.includes('总收入') && app.includes('平均客单价'), 'K-36 收入 KPI/明细渲染在册');
      ok(app.includes('tierText(') && app.includes('sourceText(') && app.includes('stateText(') && app.includes('platformText(') && app.includes('surfaceText(') && app.includes('skuText(') && app.includes('fmtYuan('), 'K-37 统一中文标签函数与金额元格式在全页面使用');
      ok(htmlPage.includes('金额（元）') && !htmlPage.includes('金额（分）') && !htmlPage.includes('>SKU<') && htmlPage.includes('按活动 × 日期 × 位置') && app.includes('点击率') && !app.includes('>CTR<'), 'K-38 界面标题/列名统一中文（金额元/方案/活动/位置/点击率）');
      ok(app.includes("tierText(r.license_tier)") && app.includes("tierText(c.tier)") && app.includes("sourceText(o.source)") && app.includes("stateText(o.state)") && app.includes("surfaceText(r.surface)"), 'K-39 同信息跨页同词（档位/来源/状态/位置）');
      ok(app.includes("fmtTime(r.orderedAt)") && app.includes("fmtTime(o.created_at)") && app.includes("fmtTime(c.expires_at)"), 'K-40 各处时间统一本地格式化');
      const launcher = read('scripts/run-local-admin.mjs');
      ok(launcher.includes('IMKCFRunLoopWakeUpReliable') && launcher.includes('pipeFiltered') && launcher.includes('!IMK_NOISE_RE.test(line)'), 'K-41 启动器仅过滤 macOS IMK 已知无害噪声行，其余 stderr 透传');
      ok(!/Developer Key/.test(app), 'K-42 界面不残留英文 Developer Key 文案');
      ok(htmlPage.includes('data-page="admanage"') && htmlPage.includes('ads-publish') && htmlPage.includes('ad-form-save') && htmlPage.includes('新增广告') && htmlPage.includes('发布到 Cloudflare'), 'K-43 广告管理页与编辑表单/发布按钮在册');
      ok(app.includes('adsGet') && app.includes('adsSave') && app.includes('adsPublish') && app.includes('persistAds') && app.includes('publishAds') && app.includes('toggle-ad') && app.includes('edit-ad') && app.includes('delete-ad'), 'K-44 广告管理读写/发布/启停/编辑/删除接线在册');
      ok(app.includes('renderAdsManage') && app.includes('近 30 天 曝光 / 点击 / 点击率') && app.includes('map(surfaceText)'), 'K-45 广告列表含近 30 天效果与中文位置');
      ok(htmlPage.includes('order-license-summary') && htmlPage.includes('issue-quota') && htmlPage.includes('按订单 / 授权方式聚合'), 'K-46 订单聚合展示与签发配额提示容器在册');
      ok(app.includes('orderLicenseGroups') && app.includes('renderOrderLicenseSummary') && app.includes('issueQuotaState') && app.includes('超发') && app.includes('禁止签发'), 'K-47 按订单/授权方式聚合与超发拦截前端接线在册');
      ok(app.includes('已签发 ${u.issued} 份 · 占用') && app.includes('设备占用 / 上限') && app.includes('已占用 ${used} 台'), 'K-48 订单表/聚合表/签发表单同口径展示已签发数与设备占用');
      const htmlIds = [...htmlPage.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
      const dupIds = htmlIds.filter((id, i) => htmlIds.indexOf(id) !== i);
      ok(dupIds.length === 0, 'K-49 管理端 HTML 无重复 id', dupIds.join(','));
      const usedIds = [...new Set([...app.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))];
      const missingIds = usedIds.filter((id) => !htmlIds.includes(id));
      ok(missingIds.length === 0, 'K-50 app.js 引用的 DOM id 全部存在于 index.html（防初始化中断）', missingIds.join(','));
      ok(app.includes("r.refunded ? '状态=已退款'") && htmlPage.includes('id="verify-msg"') && htmlPage.includes('id="sync-msg"'), 'K-51 核验/同步结果区与退款状态展示在册');
      const style = read('apps/_local-admin/public/style.css');
      ok(!/url\(\s*['"]?https?:/.test(style) && !/@import/.test(style), 'K-13 样式无外链字体/资源');

      const pkg = JSON.parse(read('apps/_local-admin/package.json')) as { private?: boolean; main?: string };
      ok(pkg.private === true && pkg.main === 'dist/main.js', 'K-14 管理端 package.json 私有且入口 dist/main.js');
      const ws = read('pnpm-workspace.yaml');
      ok(!ws.includes('_local-admin'), 'K-15 管理端不进 pnpm workspace（不改公开构建图）');
      const oss = read('scripts/publish-oss.ts');
      const line = oss.split('\n').find((l) => l.startsWith('const EXCLUDE_PREFIXES = ')) ?? '';
      ok(line.includes("'apps/_local-admin/'"), 'K-16 publish-oss 排除管理端目录');
      ok(/^const EXCLUDE_PREFIXES = \[.*\];$/.test(line), 'K-17 EXCLUDE_PREFIXES 保持单行（供 oss-secret-scan.sh sed 解析）');
      const rootPkg = JSON.parse(read('package.json')) as { scripts?: Record<string, string> };
      ok(Boolean(rootPkg.scripts?.admin) && Boolean(rootPkg.scripts?.['admin:build']), 'K-18 根 scripts 有 admin / admin:build');
      ok(fs.existsSync(path.join(root, 'apps/_local-admin/dist/main.js')), 'K-19 管理端主进程构建产物存在（admin:build）');
      ok(fs.existsSync(path.join(root, 'scripts/run-local-admin.mjs')), 'K-20 启动脚本在册');
    }
  } finally {
    for (const d of tmps) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } }
  }

  console.log(`\n[rr_zx_20261220_1_s3] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

function generateOtherPub(): string {
  const k = crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  return k.publicKey;
}

main().catch((e) => { console.error(e); process.exit(1); });
