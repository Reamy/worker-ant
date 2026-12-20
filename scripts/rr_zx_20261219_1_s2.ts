/**
 * zx_20261219_1 S2 受控复跑 —— 桌面端基本信息匿名上报（Cloudflare D1 + 桌面模块 + 看数脚本）。
 *
 * 判据（忠实于方案 zx_20261219_1 §S2）：
 *   W Worker 端点：合法 5 字段 200；upsert 首见/最近使用语义；同日 day 去重；多余字段忽略；
 *     非法 install_id/version/platform/arch/tier 各 400；体 >4KB 413；坏 JSON 400；GET 405；OPTIONS 204；
 *     未绑定 503 DESKTOP_DB_UNBOUND；D1 失败 500 DESKTOP_STORE_FAILED；非 API 路径走 ASSETS；不读 IP/UA/Cookie。
 *   D 桌面模块：UUID 持久化/幂等；关闭设置不发请求；请求体恰 5 字段且带正确 URL/头；
 *     成功写 last_success_at；503/网络错不抛且不写成功时间；非法版本/端点跳过；定时调度首次+间隔+stop；
 *     tier 三值归一 + 非法回落 community。
 *   K 静态：_routes.json 两模式；SQL 表/索引；main 仅 isPackaged 接线；IPC/设置 UI/文档/脚本在册。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟；零网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import worker, {
  ADS_EVENTS_PATH,
  DESKTOP_USAGE_MAX_BODY_BYTES,
  DESKTOP_USAGE_PATH,
  handleAdsEventRequest,
  validateDesktopUsagePayload,
} from '../site/_worker.js';
import {
  DESKTOP_USAGE_ENDPOINT,
  DESKTOP_USAGE_INITIAL_DELAY_MS,
  DESKTOP_USAGE_INTERVAL_MS,
  DESKTOP_USAGE_SETTING_KEYS,
  USAGE_ARCHS,
  USAGE_PAYLOAD_KEYS,
  USAGE_PLATFORMS,
  USAGE_TIERS,
  buildUsagePayload,
  normalizeUsageArch,
  normalizeUsagePlatform,
  normalizeUsageTier,
  reportDesktopUsage,
  resolveDesktopInstallId,
  resolveUsageEndpoint,
  startDesktopUsageReporting,
  type UsageDb,
} from '../apps/worker-ant-desktop/src/main/core/desktop-usage-report.js';
import { formatDesktopStats, parseWranglerRows } from './desktop-stats.mjs';

type AnyDb = import('better-sqlite3').Database;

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

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const validBody = (over: Record<string, unknown> = {}) => ({
  install_id: UUID_A,
  app_version: '0.13.0',
  platform: 'darwin',
  arch: 'arm64',
  license_tier: 'community',
  ...over,
});

function mkUsageD1() {
  const installs = new Map<string, Record<string, unknown>>();
  const days = new Map<string, Record<string, unknown>>();
  const calls: Array<{ sql: string; args: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      return { bind(...args: unknown[]) { return { sql, args }; } };
    },
    async batch(stmts: Array<{ sql: string; args: unknown[] }>) {
      const results: Array<{ meta: { changes: number } }> = [];
      for (const s of stmts) {
        calls.push(s);
        if (s.sql.includes('INSERT INTO desktop_installs')) {
          const [id, firstVersion, appVersion, platform, arch, tier] = s.args as string[];
          const ex = installs.get(id);
          if (ex) {
            ex.app_version = appVersion; ex.platform = platform; ex.arch = arch; ex.license_tier = tier;
            ex.report_count = Number(ex.report_count) + 1;
          } else {
            installs.set(id, { install_id: id, first_version: firstVersion, app_version: appVersion, platform, arch, license_tier: tier, report_count: 1 });
          }
          results.push({ meta: { changes: 1 } });
        } else if (s.sql.includes('INSERT OR IGNORE INTO desktop_usage_days')) {
          const [id, appVersion, tier] = s.args as string[];
          const key = `${id}|day`;
          if (!days.has(key)) days.set(key, { install_id: id, app_version: appVersion, license_tier: tier });
          results.push({ meta: { changes: 1 } });
        }
      }
      return results;
    },
  };
  return { db, env: { ADS_DB: db }, calls, installs, days };
}

const postUsage = (body: unknown, env: Record<string, unknown>, extra: Record<string, string> = {}) =>
  worker.fetch(new Request('https://workerant.cn' + DESKTOP_USAGE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extra },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }), env);

const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
`;

function mkDb(): AnyDb & UsageDb {
  const db = new DatabaseSync(':memory:') as unknown as AnyDb;
  db.exec(SCHEMA);
  return db as unknown as AnyDb & UsageDb;
}

const FAKE_UUID = '33333333-3333-4333-8333-333333333333';

async function main(): Promise<void> {
  console.log('\n【W】Worker 端点');
  {
    const v = validateDesktopUsagePayload(validBody({ install_id: UUID_A.toUpperCase(), extra_field: 'ignored' }));
    ok(v.ok === true && v.payload!.install_id === UUID_A, 'W-1 合法载荷通过且 install_id 归一为小写');
    ok(Object.keys(v.payload!).sort().join(',') === [...USAGE_PAYLOAD_KEYS].sort().join(','), 'W-2 归一结果仅 5 个白名单字段（多余字段忽略）');
    for (const [label, over] of [
      ['install_id 非 UUID v4', { install_id: 'not-a-uuid' }],
      ['version 非法', { app_version: 'v0.13' }],
      ['platform 非法', { platform: 'ios' }],
      ['arch 非法', { arch: 'mips' }],
      ['tier 非法', { license_tier: 'enterprise' }],
    ] as Array<[string, Record<string, unknown>]>) {
      const r = validateDesktopUsagePayload(validBody(over));
      ok(r.ok === false, `W-3 ${label} ⇒ 拒绝（${(r as { reason?: string }).reason ?? ''}）`);
    }
    ok(validateDesktopUsagePayload(null).ok === false && validateDesktopUsagePayload([]).ok === false, 'W-4 非对象/数组载荷拒绝');
  }
  {
    const mock = mkUsageD1();
    let res = await postUsage(validBody(), mock.env);
    eq(res.status, 200, 'W-5 合法上报 200');
    let j = (await res.json()) as { data?: { accepted?: boolean } };
    ok(j.data?.accepted === true, 'W-6 响应 data.accepted=true');
    ok(mock.calls.length === 2, 'W-7 写两条语句（installs upsert + usage_days）');
    const up = mock.calls.find((c) => c.sql.includes('INSERT INTO desktop_installs'))!;
    ok(up.sql.includes('ON CONFLICT(install_id) DO UPDATE') && up.sql.includes('report_count = desktop_installs.report_count + 1'), 'W-8 installs 走 upsert 且 report_count 自增');
    eq(up.args.join('|'), [UUID_A, '0.13.0', '0.13.0', 'darwin', 'arm64', 'community'].join('|'), 'W-9 installs 绑定 6 个白名单值（首版=当前版=app_version）');
    const day = mock.calls.find((c) => c.sql.includes('desktop_usage_days'))!;
    ok(day.sql.includes("date('now')") && day.sql.includes('INSERT OR IGNORE'), 'W-10 usage_days 用 UTC date(now) + INSERT OR IGNORE 同日去重');
    ok(!/cf-connecting-ip|user-agent|cookie|x-forwarded-for/i.test(stripComments(read('site/_worker.js'))), 'W-11 worker 代码不读取 IP/UA/Cookie');

    res = await postUsage(validBody({ app_version: '0.13.1' }), mock.env);
    eq(res.status, 200, 'W-12 同一 install_id 再次上报 200');
    eq(mock.installs.size, 1, 'W-13 同一安装仍只占 1 行');
    const row = mock.installs.get(UUID_A)!;
    ok(row.report_count === 2 && row.first_version === '0.13.0' && row.app_version === '0.13.1', 'W-14 first_version 保留、app_version 更新、report_count=2');
    eq(mock.days.size, 1, 'W-15 同日 usage_days 不重复');
  }
  {
    const mock = mkUsageD1();
    let res = await postUsage(validBody({ license_tier: 'gold' }), mock.env);
    eq(res.status, 400, 'W-16 非法 tier ⇒ 400');
    res = await postUsage('{bad', mock.env);
    eq(res.status, 400, 'W-17 坏 JSON ⇒ 400');
    res = await postUsage(JSON.stringify(validBody()).padEnd(DESKTOP_USAGE_MAX_BODY_BYTES + 10, ' '), mock.env);
    eq(res.status, 413, 'W-18 体 >4KB ⇒ 413');
    res = await worker.fetch(new Request('https://workerant.cn' + DESKTOP_USAGE_PATH, { method: 'GET' }), mock.env);
    ok(res.status === 405 && (res.headers.get('allow') ?? '').includes('POST'), 'W-19 GET ⇒ 405 + Allow');
    res = await worker.fetch(new Request('https://workerant.cn' + DESKTOP_USAGE_PATH, { method: 'OPTIONS' }), mock.env);
    eq(res.status, 204, 'W-20 OPTIONS ⇒ 204');
    res = await postUsage(validBody(), {});
    const unb = (await res.json()) as { error?: { code?: string } };
    ok(res.status === 503 && unb.error?.code === 'DESKTOP_DB_UNBOUND', 'W-21 未绑定 D1 ⇒ 503 DESKTOP_DB_UNBOUND', JSON.stringify(unb));
    res = await postUsage(validBody(), { ADS_DB: { prepare: () => ({ bind: () => ({}) }), batch: async () => { throw new Error('d1 down'); } } });
    const failBody = (await res.json()) as { error?: { code?: string } };
    ok(res.status === 500 && failBody.error?.code === 'DESKTOP_STORE_FAILED', 'W-22 D1 失败 ⇒ 500 DESKTOP_STORE_FAILED');
    let assetCalled = false;
    res = await handleAdsEventRequest(new Request('https://workerant.cn/index.html'), { ASSETS: { fetch: async () => { assetCalled = true; return new Response('asset', { status: 200 }); } } });
    ok(assetCalled && res.status === 200, 'W-23 非 API 路径仍交回 ASSETS');
    // 广告旧端点不回归
    res = await worker.fetch(new Request('https://workerant.cn' + ADS_EVENTS_PATH, { method: 'GET' }), mock.env);
    eq(res.status, 405, 'W-24 旧广告端点 GET 仍 405');
  }

  console.log('\n【D】桌面模块');
  {
    const db = mkDb();
    const id1 = resolveDesktopInstallId(db, () => FAKE_UUID);
    const id2 = resolveDesktopInstallId(db, () => UUID_B);
    ok(id1 === FAKE_UUID && id2 === FAKE_UUID, 'D-1 安装 ID 首次生成后复用同值');
    const raw = (db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(DESKTOP_USAGE_SETTING_KEYS.installId) as { value?: string })?.value;
    eq(raw, FAKE_UUID, 'D-2 安装 ID 持久化在 wa_settings');
    eq(resolveDesktopInstallId(db, () => 'bad-id'), FAKE_UUID, 'D-3 已有合法 ID 时不被非法生成器覆盖');
    const fresh = mkDb();
    eq(resolveDesktopInstallId(fresh, () => 'not-uuid'), null, 'D-4 新库生成器非法 ⇒ null（不落脏 ID）');
    eq(buildUsagePayload({ installId: UUID_A, appVersion: '0.13.0', platform: 'win32', arch: 'x64', licenseTier: 'pro' })?.license_tier, 'pro', 'D-5 buildUsagePayload 三档保留');
    eq(buildUsagePayload({ installId: UUID_A, appVersion: '0.13.0', platform: 'linux', arch: 'arm64', licenseTier: 'weird' })?.license_tier, 'community', 'D-6 非法 tier 回落 community');
    eq(buildUsagePayload({ installId: UUID_A, appVersion: 'bad', platform: 'darwin', arch: 'arm64', licenseTier: 'community' }), null, 'D-7 非法版本 ⇒ null');
    ok(USAGE_PLATFORMS.length === 3 && USAGE_ARCHS.length === 4 && USAGE_TIERS.length === 3, 'D-8 枚举与协议一致');
    ok(normalizeUsagePlatform('win32') === 'win32' && normalizeUsagePlatform('ios') === null && normalizeUsageArch('ia32') === 'ia32' && normalizeUsageArch('ppc') === null, 'D-9 platform/arch 归一两侧标本');
    ok(normalizeUsageTier('team') === 'team' && normalizeUsageTier('gold') === 'community', 'D-10 tier 归一两侧标本');
    ok(resolveUsageEndpoint() === DESKTOP_USAGE_ENDPOINT && resolveUsageEndpoint('http://insecure.test/x') === null && resolveUsageEndpoint('https://ok.test/x') === 'https://ok.test/x', 'D-11 端点仅接受 https');
  }
  {
    const db = mkDb();
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(url), method: String(init?.method ?? 'GET'),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(String(init?.body ?? '{}')),
      });
      return new Response(JSON.stringify({ data: { accepted: true } }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await reportDesktopUsage({
      db, appVersion: '0.13.0', platform: 'darwin', arch: 'arm64',
      fetchImpl: f, endpoint: 'https://collect.test/api/desktop/usage', generateInstallId: () => FAKE_UUID,
    });
    ok(r.ok === true, 'D-12 默认开启 ⇒ 上报成功');
    ok(calls.length === 1 && calls[0]!.url === 'https://collect.test/api/desktop/usage' && calls[0]!.method === 'POST', 'D-13 请求 URL/方法正确');
    ok((calls[0]!.headers['content-type'] ?? calls[0]!.headers['Content-Type']) === 'application/json' && !('cookie' in calls[0]!.headers) && !('authorization' in calls[0]!.headers), 'D-14 无 Cookie/凭据头');
    ok(Object.keys(calls[0]!.body).sort().join(',') === [...USAGE_PAYLOAD_KEYS].sort().join(','), 'D-15 请求体恰 5 个白名单字段', Object.keys(calls[0]!.body).join(','));
    ok(calls[0]!.body.install_id === FAKE_UUID && calls[0]!.body.license_tier === 'community', 'D-16 载荷含持久化安装 ID 与真实档位（默认 community）');
    const last = (db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(DESKTOP_USAGE_SETTING_KEYS.lastReportedAt) as { value?: string })?.value;
    ok(typeof last === 'string' && last.length > 10, 'D-17 成功写 last_success_at');
  }
  {
    // 关闭设置 ⇒ 不发请求
    const db = mkDb();
    db.prepare("INSERT INTO wa_settings (key, value) VALUES (?, 'false')").run(DESKTOP_USAGE_SETTING_KEYS.enabled);
    let called = 0;
    const f = (async () => { called++; return new Response('{}', { status: 200 }); }) as unknown as typeof fetch;
    const r = await reportDesktopUsage({ db, appVersion: '0.13.0', platform: 'darwin', arch: 'arm64', fetchImpl: f, endpoint: 'https://collect.test/u', generateInstallId: () => FAKE_UUID });
    ok(r.ok === false && r.skipped === 'disabled' && called === 0, 'D-18 usage_report.enabled=false ⇒ 不发任何请求');
    db.prepare("UPDATE wa_settings SET value='0' WHERE key = ?").run(DESKTOP_USAGE_SETTING_KEYS.enabled);
    const r0 = await reportDesktopUsage({ db, appVersion: '0.13.0', platform: 'darwin', arch: 'arm64', fetchImpl: f, endpoint: 'https://collect.test/u', generateInstallId: () => FAKE_UUID });
    ok(r0.ok === false && r0.skipped === 'disabled' && called === 0, 'D-19 历史写法 0 同样视为关闭');
  }
  {
    const db = mkDb();
    const f503 = (async () => new Response('down', { status: 503 })) as unknown as typeof fetch;
    const r1 = await reportDesktopUsage({ db, appVersion: '0.13.0', platform: 'darwin', arch: 'arm64', fetchImpl: f503, endpoint: 'https://collect.test/u', generateInstallId: () => FAKE_UUID });
    ok(r1.ok === false && r1.reason === 'HTTP 503', 'D-20 503 如实返回原因');
    const fThrow = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    const r2 = await reportDesktopUsage({ db, appVersion: '0.13.0', platform: 'darwin', arch: 'arm64', fetchImpl: fThrow, endpoint: 'https://collect.test/u', generateInstallId: () => FAKE_UUID });
    ok(r2.ok === false && r2.reason === 'offline', 'D-21 网络抛错不抛给调用方');
    eq((db.prepare('SELECT COUNT(*) AS n FROM wa_settings WHERE key = ?').get(DESKTOP_USAGE_SETTING_KEYS.lastReportedAt) as { n?: number })?.n ?? 0, 0, 'D-22 失败不写 last_success_at');
    const r3 = await reportDesktopUsage({ db, appVersion: 'not-semver', platform: 'darwin', arch: 'arm64', fetchImpl: f503, endpoint: 'https://collect.test/u', generateInstallId: () => FAKE_UUID });
    ok(r3.ok === false && r3.skipped === 'invalid_payload', 'D-23 非法版本跳过不上报');
    const r4 = await reportDesktopUsage({ db, appVersion: '0.13.0', platform: 'darwin', arch: 'arm64', fetchImpl: f503, endpoint: 'http://insecure.test/u', generateInstallId: () => FAKE_UUID });
    ok(r4.ok === false && r4.skipped === 'invalid_endpoint', 'D-24 非 https 端点跳过不上报');
  }
  {
    // 调度两侧标本：假 timer 驱动
    const db = mkDb();
    let fetches = 0;
    const f = (async () => { fetches++; return new Response(JSON.stringify({ data: { accepted: true } }), { status: 200 }); }) as unknown as typeof fetch;
    const timeouts: Array<{ fn: () => void; ms: number }> = [];
    const intervals: Array<{ fn: () => void; ms: number }> = [];
    let cancelled = 0;
    const handle = startDesktopUsageReporting({
      db, appVersion: '0.13.0', platform: 'darwin', arch: 'arm64', fetchImpl: f,
      endpoint: 'https://collect.test/u', generateInstallId: () => FAKE_UUID,
      setTimeoutFn: (fn, ms) => { timeouts.push({ fn, ms }); return { cancel: () => { cancelled++; } }; },
      setIntervalFn: (fn, ms) => { intervals.push({ fn, ms }); return { cancel: () => { cancelled++; } }; },
    });
    eq(timeouts.length, 1, 'D-25 启动注册 1 个延迟定时器');
    eq(timeouts[0]!.ms, DESKTOP_USAGE_INITIAL_DELAY_MS, 'D-26 首次延迟等于常量（8s）');
    eq(fetches, 0, 'D-27 延迟到点前不发请求');
    timeouts[0]!.fn();
    await new Promise((r) => setImmediate(r));
    eq(fetches, 1, 'D-28 首次延迟到点后上报 1 次');
    eq(intervals.length, 1, 'D-29 首次上报后注册周期定时器');
    eq(intervals[0]!.ms, DESKTOP_USAGE_INTERVAL_MS, 'D-30 周期等于 6 小时');
    intervals[0]!.fn();
    await new Promise((r) => setImmediate(r));
    eq(fetches, 2, 'D-31 周期到点再报 1 次');
    handle.stop();
    ok(cancelled >= 1, 'D-32 stop 取消定时器');
    timeouts[0]!.fn();
    intervals[0]!.fn();
    await new Promise((r) => setImmediate(r));
    eq(fetches, 2, 'D-33 stop 后再触发回调不再上报');
  }

  console.log('\n【S】看数脚本');
  {
    const empty = formatDesktopStats({ summary: { total: 0 }, tiers: [], versions: [], platforms: [], daily: [], recent: [], days: 30 });
    ok(empty.includes('尚无桌面端使用记录'), 'S-1 空库明说尚无记录');
    const out = formatDesktopStats({
      days: 30,
      summary: { total: 5, active_24h: 2, active_7d: 3, active_nd: 4, latest: '2026-12-19 01:00:00' },
      tiers: [{ license_tier: 'community', installs: 3, last_used: '2026-12-19 01:00:00' }, { license_tier: 'pro', installs: 2, last_used: '2026-12-18 01:00:00' }],
      versions: [{ app_version: '0.13.0', installs: 5 }],
      platforms: [{ platform: 'darwin', arch: 'arm64', installs: 5 }],
      daily: [{ day: '2026-12-19', dau: 2 }],
      recent: [{ id_prefix: '11111111', last_seen: '2026-12-19 01:00:00', license_tier: 'community', app_version: '0.13.0', platform: 'darwin', arch: 'arm64' }],
    });
    ok(out.includes('总计 5') && out.includes('近 24h 2') && out.includes('community | 3 台') && out.includes('pro | 2 台'), 'S-2 汇总与档位分布');
    ok(out.includes('darwin/arm64 | 5 台') && out.includes('2026-12-19 | 2') && out.includes('11111111 |'), 'S-3 平台/日活/最近使用');
    ok(out.includes('匿名安装实例') && out.includes('≠ 下载数'), 'S-4 口径声明：实例数不等于下载数');
    eq(parseWranglerRows('not json').length, 0, 'S-5 wrangler 坏输出返回空');
    eq(parseWranglerRows(JSON.stringify([{ results: [{ total: 1 }] }]))[0]?.total, 1, 'S-6 解析 wrangler 结果包裹');
  }

  console.log('\n【K】静态接线');
  {
    const routes = JSON.parse(read('site/_routes.json')) as { include?: string[] };
    ok(Array.isArray(routes.include) && routes.include.includes('/api/ads/*') && routes.include.includes('/api/desktop/*'),
      'K-1 _routes.json 同时 include /api/ads/* 与 /api/desktop/*');
    const workerSrc = stripComments(read('site/_worker.js'));
    ok(workerSrc.includes("DESKTOP_USAGE_PATH = '/api/desktop/usage'") && workerSrc.includes('validateDesktopUsagePayload'), 'K-2 worker 导出路径常量与校验函数');
    ok(workerSrc.includes('ON CONFLICT(install_id) DO UPDATE') && workerSrc.includes('desktop_usage_days') && workerSrc.includes('DESKTOP_DB_UNBOUND') && workerSrc.includes('DESKTOP_STORE_FAILED'),
      'K-3 worker 含 upsert/day 写入与两个错误码');
    const sql = read('scripts/desktop-usage-d1.sql');
    ok(sql.includes('CREATE TABLE IF NOT EXISTS desktop_installs') && sql.includes('CREATE TABLE IF NOT EXISTS desktop_usage_days') && sql.includes('PRIMARY KEY (install_id, day)'), 'K-4 D1 SQL 两表与日去重主键');
    const mainSrc = stripComments(read('apps/worker-ant-desktop/src/main/index.ts'));
    ok(mainSrc.includes('app.isPackaged') && mainSrc.includes('startDesktopUsageReporting') && mainSrc.includes("WA_USAGE_REPORT !== '0'"), 'K-5 main 仅 isPackaged 且非禁用环境变量时启动上报');
    ok(/stopCore\(\)[\s\S]{0,400}_usageReporter\?\.stop\(\)/.test(mainSrc), 'K-6 stopCore 停止上报调度');
    ok(mainSrc.includes('initUsageReportIpc(db)'), 'K-7 注册 usage IPC');
    const ipcSrc = stripComments(read('apps/worker-ant-desktop/src/main/ipc/usage-report.ipc.ts'));
    ok(ipcSrc.includes("'usage:getState'") && ipcSrc.includes("'usage:setEnabled'"), 'K-8 IPC 两 handler 在册');
    const lic = read('apps/worker-ant-desktop/renderer/src/components/settings/LicenseSection.tsx');
    ok(lic.includes('匿名使用统计') && lic.includes('随机安装 ID') && lic.includes('许可档位') && lic.includes('不含账号、任务、文件内容'), 'K-9 设置页开关 + 字段/隐私说明');
    const ipcClient = read('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
    ok(ipcClient.includes("usage:getState") && ipcClient.includes("usage:setEnabled"), 'K-10 渲染层 IPC 客户端在册');
    const doc = read('docs/desktop-usage-reporting.md');
    ok(doc.includes('POST /api/desktop/usage') && doc.includes('不采集/不落库') && doc.includes('不是') && doc.includes('desktop-stats.mjs'), 'K-11 文档写明端点/隐私/非下载数口径/看数');
    const siteReadme = read('site/README.md');
    ok(siteReadme.includes('/api/desktop/usage') && siteReadme.includes('desktop-stats.mjs'), 'K-12 site/README 同步');
    const statsSrc = read('scripts/desktop-stats.mjs');
    ok(statsSrc.includes('desktop_installs') && statsSrc.includes('desktop_usage_days') && statsSrc.includes('--remote'), 'K-13 看数脚本查询两表且走 wrangler remote');
  }

  console.log(`\n[rr_zx_20261219_1_s2] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
