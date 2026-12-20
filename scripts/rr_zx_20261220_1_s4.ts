/**
 * zx_20261220_1 S4 受控复跑 —— 部署脚本 + 端到端联调（Worker + 管理端服务 + 桌面取件激活）。
 *
 * 判据：
 *   E 端到端干跑：真实 Worker(handler + 真 SQL D1 mock) + 管理端 service(临时密钥) + 桌面 claimAndActivate；
 *     pending→签发→issued→本地验签激活；reject/revoke 不激活；坏签名不落库；早鸟永久+名额账；
 *     错 token 401 可读；
 *   S 运维脚本纯函数：help/db-init 三 SQL/部署/ set-token 仅 stdin/readSmoke 只读探活（成功与失败）；
 *   K 文档与静态：license-cloud.md 关键边界句、DEPLOY/ads 文档指针、脚本不把 token 放 argv/回显。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟；零真实网络。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { handleAdsEventRequest } from '../site/_worker.js';
import { createAdminService } from '../apps/_local-admin/src/service.js';
import type { AdminConfig } from '../apps/_local-admin/src/config.js';
import { claimAndActivate, submitLicenseClaim } from '../apps/worker-ant-desktop/src/main/core/license-claim.js';
import { encodeLicense, resolveLicenseTier, LICENSE_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/license.js';
import {
  SQL_FILES,
  buildDbInitCommands,
  buildDeployInvocation,
  buildSetTokenInvocation,
  buildSmokeRequests,
  helpText,
  readTokenForSetToken,
  runSmoke,
} from './license-cloud.mjs';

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
const NOW = new Date('2026-12-20T12:00:00.000Z');
const FP = 'AAAA-BBBB-CCCC-DDDD';
const KEY = crypto.generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const OTHER = crypto.generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const resp = (status: number, body: unknown): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function wrapStatement(sqlite: DatabaseSync, sql: string, args: unknown[]) {
  return {
    async first(col?: string) {
      const row = sqlite.prepare(sql).get(...(args as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      return col ? row[col] : row;
    },
    async all() {
      return { results: sqlite.prepare(sql).all(...(args as never[])) as Array<Record<string, unknown>>, success: true };
    },
    async run() {
      const info = sqlite.prepare(sql).run(...(args as never[])) as { changes?: number | bigint; lastInsertRowid?: number | bigint };
      return { meta: { changes: Number(info.changes ?? 0), last_row_id: Number(info.lastInsertRowid ?? 0) }, success: true };
    },
  };
}
function createD1Mock() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(read('scripts/license-d1.sql'));
  sqlite.exec(read('scripts/ads-events-d1.sql'));
  sqlite.exec(read('scripts/desktop-usage-d1.sql'));
  const db = {
    prepare(sql: string) {
      return Object.assign(wrapStatement(sqlite, sql, []), { bind(...args: unknown[]) { return wrapStatement(sqlite, sql, args); } });
    },
    async batch(stmts: Array<{ run(): Promise<unknown> }>) {
      const out: unknown[] = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
  return { sqlite, db };
}
function mkDeskDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));");
  return db;
}
const licenseKeyOf = (db: DatabaseSync): string | undefined =>
  (db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(LICENSE_SETTING_KEYS.key) as { value?: string } | undefined)?.value;

async function main(): Promise<void> {
  const tmps: string[] = [];
  try {
    console.log('\n【E】端到端干跑（真 Worker + 真管理端服务 + 真桌面取件核心）');
    {
      const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-s4-e2e-')); tmps.push(repo);
      fs.mkdirSync(path.join(repo, 'data'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'data', 'license-signing-key.pem'), KEY.privateKey, { mode: 0o600 });
      const cfg: AdminConfig = {
        repoRoot: repo,
        workerUrl: 'https://workerant.cn',
        adminToken: 'e2e-admin-token',
        mbdXToken: '',
        signingKeyPath: path.join(repo, 'data', 'license-signing-key.pem'),
        earlyBirdLedgerPath: path.join(repo, 'data', 'early-bird-redemptions.jsonl'),
        issuedLedgerPath: path.join(repo, 'data', 'admin-issued.jsonl'),
        signingPublicKeyPemOverride: KEY.publicKey,
      };
      const d1 = createD1Mock();
      const workerEnv = { ADS_DB: d1.db, LICENSE_ADMIN_TOKEN: 'e2e-admin-token' };
      const hosts: string[] = [];
      const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        hosts.push(u.host);
        if (u.host === 'workerant.cn') {
          return handleAdsEventRequest(new Request(String(url), init), workerEnv as never, NOW.getTime());
        }
        if (u.host === 'x.mbd.pub') {
          return resp(200, { code: 200, result: { state: 'success', orderamount: '899.00', payway: 1 } });
        }
        throw new Error(`unexpected host ${u.host}`);
      }) as unknown as typeof fetch;
      const svc = createAdminService({ config: cfg, fetchImpl, now: () => NOW });
      const verify = { publicKeyPem: KEY.publicKey, fingerprint: FP, now: NOW };
      const deskDb = mkDeskDb();

      // 1) pending → 签发 → issued → 本地验签激活
      const c1 = await submitLicenseClaim({ baseUrl: 'https://workerant.cn', orderNo: 'ORD-E2E-1001', fingerprint: FP, sku: 'pro-yearly', fetchImpl, timeoutMs: 2000 });
      ok(c1.ok && c1.status === 'pending' && typeof c1.claimId === 'number', 'E-1 桌面提交取件 ⇒ pending');
      const pre = await claimAndActivate(mkDeskDb(), { baseUrl: 'https://workerant.cn', orderNo: 'ORD-E2E-1001', fingerprint: FP, fetchImpl, timeoutMs: 2000, verify });
      ok(!pre.activated && pre.status === 'pending', 'E-2 未签发时不激活');
      const pendingList = await svc.listClaims('pending');
      ok(pendingList.ok && pendingList.claims?.some((c) => Number(c.id) === c1.claimId), 'E-3 管理端待签发能看到该取件');
      const issued = await svc.issueClaim({ claimId: c1.claimId! });
      ok(issued.ok && issued.issued?.tier === 'pro' && issued.issued?.expires_at === '2027-12-20T12:00:00.000Z', 'E-4 管理端签发并上传', issued.message);
      const act = await claimAndActivate(deskDb, { baseUrl: 'https://workerant.cn', orderNo: 'ORD-E2E-1001', fingerprint: FP, fetchImpl, timeoutMs: 2000, verify });
      ok(act.ok && act.activated && act.status === 'issued' && act.licenseState?.tier === 'pro', 'E-5 桌面取件 + 本地验签激活成功');
      eq(resolveLicenseTier(deskDb, verify), 'pro', 'E-6 桌面生效档位 pro');
      ok((licenseKeyOf(deskDb) || '').startsWith('WA-LICENSE-v1.'), 'E-7 许可文本落库');
      const ledgerLines = fs.readFileSync(path.join(repo, 'data', 'admin-issued.jsonl'), 'utf-8').trim().split('\n');
      ok(ledgerLines.length === 1 && JSON.parse(ledgerLines[0]!).order_no === 'ORD-E2E-1001', 'E-8 管理端本地签发台账落一行');
      ok(!fs.readFileSync(path.join(repo, 'data', 'admin-issued.jsonl'), 'utf-8').includes('WA-LICENSE-v1.'), 'E-9 台账不抄许可全文');
      ok(!hosts.includes('x.mbd.pub'), 'E-10 签发链路不访问面包多');

      // 2) reject
      const c2 = await submitLicenseClaim({ baseUrl: 'https://workerant.cn', orderNo: 'ORD-E2E-1002', fingerprint: '1111-1111-1111-1111', sku: 'pro-monthly', fetchImpl, timeoutMs: 2000 });
      const rj = await svc.rejectClaim(c2.claimId!, '金额不符');
      ok(rj.ok, 'E-11 管理端拒绝 pending 取件');
      const rej = await claimAndActivate(mkDeskDb(), { baseUrl: 'https://workerant.cn', orderNo: 'ORD-E2E-1002', fingerprint: '1111-1111-1111-1111', fetchImpl, timeoutMs: 2000, verify });
      ok(!rej.activated && rej.status === 'rejected', 'E-12 被拒取件不激活');

      // 3) issue → revoke
      const c3 = await submitLicenseClaim({ baseUrl: 'https://workerant.cn', orderNo: 'ORD-E2E-1003', fingerprint: '2222-2222-2222-2222', sku: 'team-monthly', fetchImpl, timeoutMs: 2000 });
      const i3 = await svc.issueClaim({ claimId: c3.claimId! });
      ok(i3.ok && i3.issued?.tier === 'team', 'E-13 Team 月付签发成功');
      const rv = await svc.revokeClaim(c3.claimId!);
      ok(rv.ok, 'E-14 管理端吊销取件');
      const r3 = await submitLicenseClaim({ baseUrl: 'https://workerant.cn', orderNo: 'ORD-E2E-1003', fingerprint: '2222-2222-2222-2222', fetchImpl, timeoutMs: 2000 });
      ok(!r3.ok && r3.status === 'revoked' && !r3.licenseText, 'E-15 吊销后取件回 revoked 且无文本');

      // 4) 坏签名：管理端直接传一份用错误私钥签的文本 ⇒ 桌面本地验签拒收
      const c4 = await submitLicenseClaim({ baseUrl: 'https://workerant.cn', orderNo: 'ORD-E2E-1004', fingerprint: '3333-3333-3333-3333', sku: 'pro-monthly', fetchImpl, timeoutMs: 2000 });
      const badText = encodeLicense(
        { v: 1, tier: 'pro', subject: '坏签名', issuedAt: NOW.toISOString(), expiresAt: '2027-12-20T12:00:00.000Z', devices: ['3333-3333-3333-3333'] } as never,
        OTHER.privateKey,
      );
      const badIssue = await fetchImpl('https://workerant.cn/api/admin/claims/' + c4.claimId + '/issue', {
        method: 'POST', headers: { authorization: 'Bearer e2e-admin-token', 'content-type': 'application/json' },
        body: JSON.stringify({ license_text: badText, tier: 'pro', expires_at: '2027-12-20T12:00:00.000Z' }),
      });
      ok(badIssue.status === 200, 'E-16 Worker 只存文本不验签（坏签名文本可入库，验签在桌面）');
      const badDb = mkDeskDb();
      const bad = await claimAndActivate(badDb, { baseUrl: 'https://workerant.cn', orderNo: 'ORD-E2E-1004', fingerprint: '3333-3333-3333-3333', fetchImpl, timeoutMs: 2000, verify: { publicKeyPem: KEY.publicKey, fingerprint: '3333-3333-3333-3333', now: NOW } });
      ok(!bad.activated && !bad.ok && bad.message.includes('校验失败') && licenseKeyOf(badDb) === undefined, 'E-17 坏签名文本在桌面验签被拒且不落库');

      // 5) 早鸟终身：永久 + 名额账
      const c5 = await submitLicenseClaim({ baseUrl: 'https://workerant.cn', orderNo: 'ORD-E2E-1005', fingerprint: '4444-4444-4444-4444', sku: 'early-bird', fetchImpl, timeoutMs: 2000 });
      const i5 = await svc.issueClaim({ claimId: c5.claimId!, skuId: 'early-bird' });
      ok(i5.ok && i5.issued?.expires_at === null && i5.issued?.tier === 'pro', 'E-18 早鸟终身签发永久许可');
      const ebl = fs.readFileSync(path.join(repo, 'data', 'early-bird-redemptions.jsonl'), 'utf-8').trim().split('\n');
      ok(ebl.length === 1 && JSON.parse(ebl[0]!).devices === 1, 'E-19 早鸟名额账记一行');
      const ebDb = mkDeskDb();
      const ebAct = await claimAndActivate(ebDb, { baseUrl: 'https://workerant.cn', orderNo: 'ORD-E2E-1005', fingerprint: '4444-4444-4444-4444', fetchImpl, timeoutMs: 2000, verify: { publicKeyPem: KEY.publicKey, fingerprint: '4444-4444-4444-4444', now: NOW } });
      ok(ebAct.activated && ebAct.licenseState?.expiresAt === null, 'E-20 早鸟桌面取件激活成功且永久');

      // 6) 订单核验 + 手录 + 总览
      const ord = await svc.createOrder({ order_no: 'ORD-E2E-1001', sku: 'pro-yearly', amount_fen: 89900 });
      ok(ord.ok, 'E-21 管理端手录订单');
      const svcMbd = createAdminService({ config: { ...cfg, mbdXToken: 'e2e-mbd-token' }, fetchImpl, now: () => NOW });
      const vo = await svcMbd.verifyOrder('ORD-E2E-1001');
      ok(vo.ok && vo.paid, 'E-22 旧版面包多订单核验走通（mock 响应）');
      const ov = await svc.overview(30);
      ok(ov.ok && ov.dashboard?.claims.issued === 3 && ov.dashboard?.orders === 1, 'E-23 总览聚合反映真实流程', JSON.stringify(ov.dashboard?.claims));

      // 7) 错 token
      const badSvc = createAdminService({ config: { ...cfg, adminToken: 'wrong' }, fetchImpl, now: () => NOW });
      const bt = await badSvc.listClaims('all');
      ok(!bt.ok && /token 不正确|401/.test(bt.message || ''), 'E-24 错管理 token 如实报 401');
    }

    console.log('\n【S】运维脚本纯函数与冒烟');
    {
      const help = helpText();
      for (const t of ['db-init', 'deploy', 'set-token', 'smoke', 'help']) ok(help.includes(t), `S-1 help 含 ${t}`);
      const cmds = buildDbInitCommands('db-x');
      ok(cmds.length === 3 && cmds.map((c) => c.sqlFile).join(',') === 'ads-events-d1.sql,desktop-usage-d1.sql,license-d1.sql', 'S-2 db-init 按序三份 SQL');
      ok(cmds.every((c) => fs.existsSync(c.sqlPath) && c.args.includes('--remote') && c.args.includes('db-x')), 'S-3 SQL 文件在场且 --remote 目标库正确');
      eq(SQL_FILES[SQL_FILES.length - 1], 'license-d1.sql', 'S-4 license-d1.sql 在列尾');
      const dep = buildDeployInvocation('proj-x');
      ok(dep.args.includes('pages') && dep.args.includes('deploy') && dep.args.includes('proj-x'), 'S-5 deploy 参数正确');
      const st = buildSetTokenInvocation('proj-x');
      ok(st.args.includes('pages') && st.args.includes('secret') && st.args.includes('put') && st.args.includes('LICENSE_ADMIN_TOKEN') && st.args.includes('proj-x'), 'S-6 set-token 调 wrangler pages secret put');
      ok(st.stdinOnly === true && !JSON.stringify(st).includes('s3cr3t'), 'S-7 set-token 仅 stdin 传值（无 token 字面）');
      eq(readTokenForSetToken({ WA_ADMIN_TOKEN: 'tok-1' }, ''), 'tok-1', 'S-8 token 优先取环境变量');
      eq(readTokenForSetToken({}, '  from-stdin \n'), 'from-stdin', 'S-9 token 可取 stdin 并 trim');
      const src = read('scripts/license-cloud.mjs');
      ok(src.includes("input: token + '\\n'") && !/args:\s*\[[^\]]*token/.test(src), 'S-10 脚本不把 token 放进 argv');
      ok(src.includes("不要把 token 写在命令行参数里"), 'S-11 拒绝命令行传 token 并给原因');

      const smokeReqs = buildSmokeRequests('https://workerant.cn///');
      ok(smokeReqs.length === 3 && smokeReqs[0]!.url === 'https://workerant.cn/api/license/claim' && smokeReqs[0]!.init.method === 'POST', 'S-12 冒烟请求去尾斜杠且首条为非法 claim');
      const okFetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        if (u.pathname === '/api/license/claim' && init?.method === 'POST') return resp(400, { error: { code: 'INVALID_REQUEST' } });
        if (u.pathname === '/api/license/claim' && init?.method === 'OPTIONS') return new Response(null, { status: 204 });
        if (u.pathname === '/api/admin/overview') return resp(401, { error: { code: 'UNAUTHORIZED' } });
        return resp(404, {});
      }) as unknown as typeof fetch;
      const sm = await runSmoke('https://workerant.cn', { fetchImpl: okFetch });
      ok(sm.ok === true && sm.checks.every((c) => c.ok), 'S-13 全部符合预期 ⇒ 冒烟通过');
      const badFetch = (async () => resp(200, { ok: true })) as unknown as typeof fetch;
      const sm2 = await runSmoke('https://workerant.cn', { fetchImpl: badFetch });
      ok(sm2.ok === false && sm2.checks.some((c) => !c.ok && c.detail.includes('期望')), 'S-14 非法响应 ⇒ 冒烟失败非 0 语义');
      const throwFetch = (async () => { throw new Error('ENOTFOUND'); }) as unknown as typeof fetch;
      const sm3 = await runSmoke('https://workerant.cn', { fetchImpl: throwFetch });
      ok(sm3.ok === false && sm3.checks[0]!.detail.includes('ENOTFOUND'), 'S-15 网络异常如实失败');
    }

    console.log('\n【K】文档与静态边界');
    {
      const doc = read('docs/license-cloud.md');
      for (const t of ['/api/license/claim', '/api/admin/overview', 'license_claims', 'LICENSE_ADMIN_TOKEN', 'K-2', '不落库 IP', '吊销', 'pnpm admin', 'MBD_X_TOKEN', 'mbd.pub']) {
        ok(doc.includes(t), `K-1 license-cloud.md 含 ${t}`);
      }
      ok(read('docs/DEPLOY.md').includes('docs/license-cloud.md'), 'K-2 DEPLOY.md 有指针');
      ok(read('docs/ads-monetization.md').includes('license-cloud.md'), 'K-3 ads-monetization.md 有同源看数说明');
      const src = read('scripts/license-cloud.mjs');
      ok(src.includes("'license-d1.sql'") && src.includes("'--remote'"), 'K-4 脚本建表含 license-d1.sql 与 --remote');
      ok(!/console\.log\([^)]*token\s*\)/.test(src), 'K-5 脚本不直接打印 token');
    }
  } finally {
    for (const d of tmps) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } }
  }

  console.log(`\n[rr_zx_20261220_1_s4] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
