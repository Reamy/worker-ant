/**
 * zx_20261217_4 S1 受控回归 —— 节点可达快照：心跳上送私网可达地址，ANS 台账增列 `reach_addr`。
 *
 * 覆盖（直跑真实现，不 mock 业务逻辑）：
 *   A 采集与判定：`pickReachableHost` / `computeReachable` 与 `isPrivateAddress` 同尺（私网通过、
 *       公网/回环拒）；无可用地址 ⇒ `null`（不写 127.0.0.1、不编默认）；`collectNodeEnv` 开关 off
 *       ⇒ 快照**无** `reachable` 键，on ∧ 入站门在听 ∧ 注入网卡 ⇒ `{host, port}`。
 *   B 心跳 payload：开关缺省 off ⇒ 心跳 status 无 `reachable` 键；on ⇒ 带上（真 `startNodeHeartbeat` 主体）。
 *   C ANS 落列：`ans_nodes.reach_addr` 迁移幂等（旧库建表缺列 → 启动补列 + 二次启动不报错）；
 *       `GET /api/v1/nodes` 节点行**含** `reach_addr`，未上送为 `null`（不补空串）；公网/回环拒收；
 *       地址**不**在 `status_json` 里留第二份。
 *   D 开关三件齐：`readBoolSettingDefaultOff` 读口 + `BOOL_SETTING_KEYS` 在册 + SettingsPage 读/写口 + Switch。
 *   E 隐私边界：能力卡 `NodeCard` 与门牌 `AgentCard` JSON 不出现地址字段；两处源码不含 `reach_addr/reachable`。
 *
 * 纪律：零网络（fake inbound server / 内存库）/ 零 electron；不以真实墙钟为判据；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Elysia } from 'elysia';
import { initDatabase } from '../apps/ans-server/src/db/schema.js';
import { nodeEnrollRoute, nodesRoutes, normalizeReachAddr } from '../apps/ans-server/src/routes/nodes.js';
import { hmacAuth } from '../apps/ans-server/src/utils/security.js';
import { handleRouteError } from '../apps/ans-server/src/utils/error-handler.js';
import {
  collectNodeEnv,
  computeReachable,
  pickReachableHost,
  startNodeHeartbeat,
  REACHABILITY_SHARE_SETTING_KEY,
  type NodeReachable,
} from '../apps/worker-ant-desktop/src/main/core/node-heartbeat.js';
import { writeNodeSetting } from '../apps/worker-ant-desktop/src/main/core/node-identity.js';
import {
  isPrivateAddress,
  startInboundGate,
  stopInboundGate,
  isInboundRunning,
  inboundRunningPort,
  buildAgentCard,
  AGENT_CARD_FIELDS,
  type InboundServer,
} from '../apps/worker-ant-desktop/src/main/core/inbound-gate.js';
import { buildNodeCard } from '../apps/worker-ant-desktop/src/main/core/node-card.js';
import { BOOL_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/settings-bool.js';

const ROOT = path.join(__dirname, '..');
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

/** 固定网卡标本（受控回归不依赖跑测机器的真实网络）。 */
const FIXTURE_PRIVATE = {
  lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
  en0: [
    { family: 'IPv6', address: 'fe80::1', internal: false },
    { family: 'IPv4', address: '192.168.1.20', internal: false },
  ],
} as unknown as NodeJS.Dict<import('node:os').NetworkInterfaceInfo[]>;
const FIXTURE_PUBLIC_ONLY = {
  en0: [{ family: 'IPv4', address: '8.8.8.8', internal: false }],
} as unknown as NodeJS.Dict<import('node:os').NetworkInterfaceInfo[]>;
const FIXTURE_LOOPBACK_ONLY = {
  en0: [{ family: 'IPv4', address: '127.0.0.1', internal: false }],
} as unknown as NodeJS.Dict<import('node:os').NetworkInterfaceInfo[]>;

/** 假 inbound server（不真开 socket）——只为让 `isInboundRunning()` 为真且端口可注入。 */
function fakeInboundFactory(): () => InboundServer {
  return () => ({
    listen(_port: number, cb: () => void) { cb(); },
    close(cb: () => void) { cb(); },
    on() { /* 假 server 不上报 error */ },
  });
}

/** 桌面侧最小夹具库（wa_settings / wa_jobs / wa_tasks + 设备台账 DDL，与 rr_zx_20261004 同一份形状）。 */
const DEVICE_DDL = `
  CREATE TABLE wa_devices (
    id TEXT PRIMARY KEY, name TEXT DEFAULT '', alias TEXT DEFAULT '', room TEXT DEFAULT '', kind TEXT DEFAULT 'unknown',
    kind_class TEXT NOT NULL DEFAULT '',
    protocol TEXT NOT NULL, address TEXT NOT NULL, port INTEGER,
    capabilities_json TEXT DEFAULT '[]', controllable INTEGER DEFAULT 0,
    authorized INTEGER DEFAULT 0, status_json TEXT,
    desired_json TEXT,
    first_seen TEXT DEFAULT (datetime('now')), last_seen TEXT DEFAULT (datetime('now')), online INTEGER);
  CREATE UNIQUE INDEX idx_wa_devices_ident ON wa_devices(protocol, address);
  CREATE INDEX idx_wa_devices_last_seen ON wa_devices(last_seen DESC);
  CREATE TABLE wa_device_actions (
    id TEXT PRIMARY KEY, device_id TEXT NOT NULL, action TEXT NOT NULL,
    args_json TEXT DEFAULT '{}', result TEXT DEFAULT '', task_id TEXT DEFAULT '',
    actor_kind TEXT DEFAULT '', actor_ref TEXT DEFAULT '', plan_id TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now')));
`;
const DESKTOP_FIXTURE_SCHEMA = `
  CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')));
  CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, status TEXT DEFAULT 'pending', type TEXT DEFAULT '', payload TEXT DEFAULT '', started_at TEXT);
  CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, status TEXT DEFAULT 'pending');
` + DEVICE_DDL;

function makeDesktopDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(DESKTOP_FIXTURE_SCHEMA);
  return d;
}
const fakeSampler = (percent: number) => ({ sample: () => ({ percent, at: '2026-12-17T00:00:00.000Z' }) });

// ─────────────────────────────────────────────────────────────
function sectionA(): void {
  console.log('\n=== A 采集与判定：与 isPrivateAddress 同尺（私网通过 / 公网·回环拒 / 无地址 null） ===');
  // 1) 同一把尺：pick 认什么、isPrivateAddress 就认什么（127/8 回环例外——picked 必须拒）
  const hosts = [
    '192.168.1.20', '10.0.0.5', '172.16.0.9', '172.31.255.1', '172.15.0.1',
    '8.8.8.8', '1.2.3.4', '127.0.0.1', '169.254.10.1',
  ];
  for (const h of hosts) {
    const raw = pickReachableHost({ en0: [{ family: 'IPv4', address: h, internal: false }] } as unknown as NodeJS.Dict<import('node:os').NetworkInterfaceInfo[]>);
    const expect = isPrivateAddress(h) && !/^127\./.test(h) ? h : null;
    eq(raw, expect, `A-1 [${h}] pickReachableHost 与 isPrivateAddress 同尺（回环拒）`);
  }
  eq(pickReachableHost(FIXTURE_PRIVATE), '192.168.1.20', 'A-2 私网 IPv4 ⇒ 取到（internal 回环跳过，IPv6 跳过）');
  eq(pickReachableHost(FIXTURE_PUBLIC_ONLY), null, 'A-3 只有公网 ⇒ null（不编默认）');
  eq(pickReachableHost(FIXTURE_LOOPBACK_ONLY), null, 'A-4 只有回环 ⇒ null（不写 127.0.0.1）');
  eq(pickReachableHost({}), null, 'A-5 无网卡 ⇒ null');

  // 2) computeReachable：入站门没在听 ⇒ null；端口非法 ⇒ null；在听 + 私网 ⇒ {host, port}
  eq(computeReachable({ inboundRunning: false, inboundPort: 27184, ifaces: FIXTURE_PRIVATE }), null,
    'A-6 入站门未在听 ⇒ reachable=null（不带端口、不编地址）');
  eq(computeReachable({ inboundRunning: true, inboundPort: 0, ifaces: FIXTURE_PRIVATE }), null,
    'A-7 端口非法（0）⇒ null');
  eq(computeReachable({ inboundRunning: true, inboundPort: 70000, ifaces: FIXTURE_PRIVATE }), null,
    'A-8 端口越界（70000）⇒ null');
  eq(computeReachable({ inboundRunning: true, inboundPort: 27184, ifaces: FIXTURE_PRIVATE }),
    { host: '192.168.1.20', port: 27184 }, 'A-9 在听 + 私网 + 端口 ⇒ {host, port}');
  eq(computeReachable({ inboundRunning: true, inboundPort: 27184, ifaces: FIXTURE_PUBLIC_ONLY }), null,
    'A-10 在听但只有公网 ⇒ null');

  // 3) collectNodeEnv：开关缺省关 ⇒ 快照无 reachable 键；开 ⇒ 带上
  const db = makeDesktopDb();
  const envOff = collectNodeEnv(db as unknown as Parameters<typeof collectNodeEnv>[0], {
    cpuSampler: fakeSampler(30) as unknown as Parameters<typeof collectNodeEnv>[1]['cpuSampler'], dataDir: ROOT, cpus: 4, ifaces: FIXTURE_PRIVATE,
  });
  ok(!Object.prototype.hasOwnProperty.call(envOff, 'reachable'),
    'A-11 开关缺省 off ⇒ collectNodeEnv 快照**无** reachable 键（默认不共享）');
  writeNodeSetting(db as unknown as Parameters<typeof writeNodeSetting>[0], REACHABILITY_SHARE_SETTING_KEY, 'true');
  const envOnNoGate = collectNodeEnv(db as unknown as Parameters<typeof collectNodeEnv>[0], {
    cpuSampler: fakeSampler(30) as unknown as Parameters<typeof collectNodeEnv>[1]['cpuSampler'], dataDir: ROOT, cpus: 4, ifaces: FIXTURE_PRIVATE,
  });
  ok(Object.prototype.hasOwnProperty.call(envOnNoGate, 'reachable') && envOnNoGate.reachable === null,
    'A-12 开关 on 且入站门未在听 ⇒ 带 reachable 键且如实为 null', JSON.stringify(envOnNoGate.reachable));

  // 起假入站门（不真开 socket）→ isInboundRunning() 为真，端口取实际监听端口
  const started = startInboundGate({
    enabled: true, nodeName: () => 'rr-s1-node', agentVersion: '0.1.0', port: 27184,
    serverFactory: fakeInboundFactory() as unknown as Parameters<typeof startInboundGate>[0]['serverFactory'],
    mdnsFactory: null,
  });
  ok(started.started && isInboundRunning() && inboundRunningPort() === 27184,
    'A-13 假入站门已就绪（isInboundRunning / inboundRunningPort 同源）', JSON.stringify(started));
  const envOn = collectNodeEnv(db as unknown as Parameters<typeof collectNodeEnv>[0], {
    cpuSampler: fakeSampler(30) as unknown as Parameters<typeof collectNodeEnv>[1]['cpuSampler'], dataDir: ROOT, cpus: 4, ifaces: FIXTURE_PRIVATE,
  });
  eq(envOn.reachable, { host: '192.168.1.20', port: 27184 },
    'A-14 开关 on + 入站门在听 + 注入网卡 ⇒ reachable={host, port}（私网 IPv4 + 实际端口）');
  const envOnPublic = collectNodeEnv(db as unknown as Parameters<typeof collectNodeEnv>[0], {
    cpuSampler: fakeSampler(30) as unknown as Parameters<typeof collectNodeEnv>[1]['cpuSampler'], dataDir: ROOT, cpus: 4, ifaces: FIXTURE_PUBLIC_ONLY,
  });
  ok(Object.prototype.hasOwnProperty.call(envOnPublic, 'reachable') && envOnPublic.reachable === null,
    'A-15 开关 on 但只有公网 ⇒ 带键且为 null（不编地址）');
  stopInboundGate();
  ok(!isInboundRunning(), 'A-16 停门后 isInboundRunning() 为假（收摊）');
}

// ─────────────────────────────────────────────────────────────
async function sectionB(): Promise<void> {
  console.log('\n=== B 心跳 payload：开关 off 无 reachable 键 / on 才带（真 startNodeHeartbeat 主体） ===');
  const db = makeDesktopDb();
  const sent: Array<{ nodeId: string; status: Record<string, unknown> }> = [];
  const hb = startNodeHeartbeat(db as unknown as Parameters<typeof startNodeHeartbeat>[0], {
    send: async (nodeId, status) => { sent.push({ nodeId, status: status as unknown as Record<string, unknown> }); return { ok: true, note: '' }; },
    autoStart: false,
    now: () => Date.UTC(2026, 11, 17, 8, 0, 0),
  });
  await hb.tick();
  ok(sent.length === 1 && !Object.prototype.hasOwnProperty.call(sent[0]!.status, 'reachable'),
    'B-1 开关缺省 off ⇒ 心跳 payload **无** reachable 键', JSON.stringify(Object.keys(sent[0]!.status).slice(-3)));
  ok(!JSON.stringify(sent[0]!.status).includes('"reachable"'),
    'B-2 序列化后也不含 "reachable" 字样（键确实没出门）');

  writeNodeSetting(db as unknown as Parameters<typeof writeNodeSetting>[0], REACHABILITY_SHARE_SETTING_KEY, 'true');
  await hb.tick();
  ok(sent.length === 2 && Object.prototype.hasOwnProperty.call(sent[1]!.status, 'reachable'),
    'B-3 开关 on ⇒ 心跳 payload 带上 reachable 键',
    JSON.stringify(sent[1]!.status.reachable));

  // 开 + 假入站门在听：真机网卡可能是 null 或私网地址，但端口必须是实际监听端口，地址必须私网
  startInboundGate({
    enabled: true, nodeName: () => 'rr-s1-node', agentVersion: '0.1.0', port: 27184,
    serverFactory: fakeInboundFactory() as unknown as Parameters<typeof startInboundGate>[0]['serverFactory'],
    mdnsFactory: null,
  });
  await hb.tick();
  const r3 = sent[2]!.status.reachable as NodeReachable | null;
  const r3Ok = r3 === null || (
    typeof r3 === 'object' && r3.port === 27184 && typeof r3.host === 'string'
    && isPrivateAddress(r3.host) && !/^127\./.test(r3.host)
  );
  ok(r3Ok, 'B-4 开关 on + 门在听 ⇒ reachable 为 null 或 {私网 IPv4, 实际端口 27184}', JSON.stringify(r3));

  stopInboundGate();
  writeNodeSetting(db as unknown as Parameters<typeof writeNodeSetting>[0], REACHABILITY_SHARE_SETTING_KEY, 'false');
  await hb.tick();
  ok(sent.length === 4 && !Object.prototype.hasOwnProperty.call(sent[3]!.status, 'reachable'),
    'B-5 关回 off ⇒ 心跳 payload 又不带 reachable 键（可回滚）');
  hb.stop();
}

// ─────────────────────────────────────────────────────────────
type Handle = { handle(r: Request): Response | Promise<Response> };
async function call(
  app: Handle, method: string, p: string, headers: Record<string, string>, body?: string,
): Promise<{ status: number; text: string; json: () => unknown }> {
  const r = await app.handle(new Request(`http://localhost${p}`, { method, headers, body }));
  const text = await r.text();
  return { status: r.status, text, json: () => JSON.parse(text) as unknown };
}
function hmacHeaders(apiKey: string, secret: string, bodyText = ''): Record<string, string> {
  const ts = String(Date.now());
  const sig = createHmac('sha256', secret).update(`${ts}\n${bodyText}`).digest('hex');
  return { 'content-type': 'application/json', 'x-api-key': apiKey, 'x-timestamp': ts, 'x-signature': sig };
}

async function sectionC(): Promise<void> {
  console.log('\n=== C ANS 落列：迁移幂等 + GET /api/v1/nodes 的 reach_addr（未上送为 null） ===');
  const prevEnv = { keys: process.env.ANS_API_KEYS, enc: process.env.ANS_ENCRYPTION_KEY };
  process.env.ANS_API_KEYS = 'dev-key:dev-secret';
  process.env.ANS_ENCRYPTION_KEY = '00'.repeat(32);

  // 1) 旧库（ans_nodes 缺 reach_addr 列）→ initDatabase 补列 → 二次 initDatabase 不报错
  const tmpDir = fs.mkdtempSync(path.join(ROOT, 'data', 'tmp_s1_rr_'));
  const oldDbPath = path.join(tmpDir, 'old-ans.db');
  let db1: ReturnType<typeof initDatabase> | null = null;
  let db2: ReturnType<typeof initDatabase> | null = null;
  try {
    const raw = new DatabaseSync(oldDbPath);
    raw.exec(`CREATE TABLE ans_nodes (
      id TEXT PRIMARY KEY, node_id TEXT UNIQUE NOT NULL, name TEXT DEFAULT '', api_key_prefix TEXT DEFAULT '',
      resource_group TEXT DEFAULT '', platform TEXT DEFAULT '', role TEXT DEFAULT 'worker', weight REAL DEFAULT 1.0,
      participate INTEGER DEFAULT 1, capabilities_json TEXT DEFAULT '[]', card_json TEXT DEFAULT '{}',
      status_json TEXT DEFAULT '{}', enrolled_at TEXT DEFAULT (datetime('now')), last_seen_at TEXT,
      status TEXT DEFAULT 'active'
    )`);
    raw.prepare("INSERT INTO ans_nodes (id, node_id, name, status) VALUES ('old-1', 'n-old', 'old-node', 'active')").run();
    raw.close();

    db1 = initDatabase(oldDbPath);
    const cols = (db1.prepare('PRAGMA table_info(ans_nodes)').all() as Array<{ name: string }>).map((c) => c.name);
    ok(cols.includes('reach_addr'), 'C-1 旧库启动迁移补列 ans_nodes.reach_addr');
    const oldRow = db1.prepare('SELECT reach_addr FROM ans_nodes WHERE node_id = ?').get('n-old') as { reach_addr: unknown };
    ok(oldRow.reach_addr === null, 'C-2 旧行 reach_addr 如实为 NULL（不补空串）', JSON.stringify(oldRow.reach_addr));
    db1.close();
    db1 = null;

    let secondThrew = false;
    try {
      db2 = initDatabase(oldDbPath);
    } catch {
      secondThrew = true;
    }
    ok(!secondThrew && db2 !== null, 'C-3 二次启动 initDatabase 不报错（迁移幂等）');
    if (db2) {
      const cols2 = (db2.prepare('PRAGMA table_info(ans_nodes)').all() as Array<{ name: string }>).map((c) => c.name);
      ok(cols2.filter((n) => n === 'reach_addr').length === 1, 'C-4 二次启动后列仍恰一份（不重复加列）');
      db2.close();
      db2 = null;
    }
  } finally {
    try { db1?.close(); } catch { /* ignore */ }
    try { db2?.close(); } catch { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  // 2) 真路由：注册 + 心跳 + GET /api/v1/nodes
  const db = initDatabase(':memory:');
  const enrollmentApp = new Elysia().onError(handleRouteError).use(nodeEnrollRoute(db)) as unknown as Handle;
  const guardedApp = new Elysia().onError(handleRouteError).use(hmacAuth(db)).use(nodesRoutes(db)) as unknown as Handle;
  const mint = (token: string): void => {
    db.prepare("INSERT INTO ans_enrollment_tokens (token, created_by, max_uses, used_count) VALUES (?, 'rr', 5, 0)").run(token);
  };
  const register = (body: Record<string, unknown>) =>
    call(enrollmentApp, 'POST', '/api/v1/nodes/register', { 'content-type': 'application/json' }, JSON.stringify(body));
  const reachOf = (nodeId: string): unknown =>
    (db.prepare('SELECT reach_addr FROM ans_nodes WHERE node_id = ?').get(nodeId) as { reach_addr: unknown } | undefined)?.reach_addr;
  const statusJsonOf = (nodeId: string): unknown =>
    (db.prepare('SELECT status_json FROM ans_nodes WHERE node_id = ?').get(nodeId) as { status_json: string } | undefined)?.status_json;

  // 注册：带合法私网 / 公网 / 不带
  mint('tok-reach');
  const regA = await register({ enrollment_token: 'tok-reach', node_id: 'n-reach', name: 'reach-node', reachable: { host: '192.168.1.20', port: 27184 } });
  ok(regA.status === 201, 'C-5 注册带可达快照 ⇒ 201', regA.text.slice(0, 80));
  eq(reachOf('n-reach'), '192.168.1.20:27184', 'C-6 注册上送的私网可达地址落 reach_addr（host:port）');

  mint('tok-pub');
  const regB = await register({ enrollment_token: 'tok-pub', node_id: 'n-pub', name: 'pub-node', reachable: { host: '8.8.8.8', port: 27184 } });
  ok(regB.status === 201, 'C-7 注册带公网地址仍 201（不入库地址）');
  eq(reachOf('n-pub'), null, 'C-8 注册带公网地址 ⇒ reach_addr=null（ANS 侧纵深防御拒收）');

  mint('tok-none');
  await register({ enrollment_token: 'tok-none', node_id: 'n-none', name: 'none-node' });
  eq(reachOf('n-none'), null, 'C-9 未上送 ⇒ reach_addr=null（不补空串）');

  // 取节点自己的 key/secret 签心跳
  mint('tok-hb');
  const regHb = await register({ enrollment_token: 'tok-hb', node_id: 'n-hb', name: 'hb-node' });
  const hbCreds = regHb.json() as { api_key: string; secret: string };
  const heartbeat = (nodeId: string, status: Record<string, unknown>) => {
    const text = JSON.stringify({ node_id: nodeId, status });
    return call(guardedApp, 'POST', '/api/v1/nodes/heartbeat', hmacHeaders(hbCreds.api_key, hbCreds.secret, text), text);
  };

  // 心跳上送合法私网
  const hb1 = await heartbeat('n-hb', { cpu: 0.4, reachable: { host: '192.168.1.20', port: 27184 } });
  ok(hb1.status === 200, 'C-10 心跳（带 reachable）⇒ 200');
  eq(reachOf('n-hb'), '192.168.1.20:27184', 'C-11 心跳上送的私网地址落 reach_addr');
  eq(JSON.parse(String(statusJsonOf('n-hb'))), { cpu: 0.4 },
    'C-12 地址只在 reach_addr 一列（status_json 不留第二份）');

  // 心跳上送回环 / 公网 ⇒ 拒收，且清掉旧值
  await heartbeat('n-hb', { cpu: 0.4, reachable: { host: '127.0.0.1', port: 27184 } });
  eq(reachOf('n-hb'), null, 'C-13 心跳上送回环 127.0.0.1 ⇒ reach_addr=null（拒收并清旧值）');
  await heartbeat('n-hb', { cpu: 0.4, reachable: { host: '192.168.1.20', port: 27184 } });
  await heartbeat('n-hb', { cpu: 0.4, reachable: { host: '203.0.113.7', port: 27184 } });
  eq(reachOf('n-hb'), null, 'C-14 心跳上送公网 203.0.113.7 ⇒ reach_addr=null（拒收）');
  await heartbeat('n-hb', { cpu: 0.4, reachable: null });
  eq(reachOf('n-hb'), null, 'C-15 心跳上送 reachable=null ⇒ reach_addr=null');

  // 再次上送合法地址 → 然后用「开关关」的形状（无 reachable 键）心跳 ⇒ 旧地址清回 null
  await heartbeat('n-hb', { cpu: 0.4, reachable: { host: '10.2.3.4', port: 27185 } });
  eq(reachOf('n-hb'), '10.2.3.4:27185', 'C-16 合法私网（10/8）另一端口 ⇒ 落库更新');
  await heartbeat('n-hb', { cpu: 0.4 });
  eq(reachOf('n-hb'), null, 'C-17 心跳不带 reachable 键（开关关）⇒ reach_addr 清回 NULL（旧地址不残留）');

  // 最后放一个合法值，验 GET /api/v1/nodes 原样返回
  await heartbeat('n-hb', { cpu: 0.4, reachable: { host: '192.168.1.20', port: 27184 } });
  const list = await call(guardedApp, 'GET', '/api/v1/nodes', hmacHeaders('dev-key', 'dev-secret'));
  ok(list.status === 200, 'C-18 GET /api/v1/nodes ⇒ 200');
  const data = (list.json() as { data: Array<Record<string, unknown>> }).data;
  const rowHb = data.find((r) => r.node_id === 'n-hb');
  const rowNone = data.find((r) => r.node_id === 'n-none');
  ok(data.every((r) => Object.prototype.hasOwnProperty.call(r, 'reach_addr')),
    'C-19 GET /api/v1/nodes 每个节点行都含 reach_addr 字段');
  ok(!!rowHb && rowHb.reach_addr === '192.168.1.20:27184', 'C-20 节点行 reach_addr 原样返回', JSON.stringify(rowHb?.reach_addr));
  ok(!!rowNone && rowNone.reach_addr === null,
    'C-21 未上送的节点行 reach_addr 如实为 null（不是空串）', JSON.stringify(rowNone?.reach_addr));
  ok(!!rowHb && !JSON.stringify(rowHb.card ?? {}).includes('reach') && !JSON.stringify(rowHb.status ?? {}).includes('reachable'),
    'C-22 /api/v1/nodes 行内的 card / status 均不含地址字段（只有 reach_addr 一列）');

  // 3) 防御函数本身的同尺标本
  eq(normalizeReachAddr({ host: '192.168.1.20', port: 27184 }), '192.168.1.20:27184', 'C-23 normalizeReachAddr 私网通过');
  eq(normalizeReachAddr({ host: '172.16.0.1', port: 27184 }), '172.16.0.1:27184', 'C-24 normalizeReachAddr 172.16/12 通过');
  eq(normalizeReachAddr({ host: '169.254.1.1', port: 27184 }), '169.254.1.1:27184', 'C-25 normalizeReachAddr 链路本地通过（同 isPrivateAddress 尺）');
  eq(normalizeReachAddr({ host: '127.0.0.1', port: 27184 }), null, 'C-26 normalizeReachAddr 回环拒');
  eq(normalizeReachAddr({ host: '8.8.8.8', port: 27184 }), null, 'C-27 normalizeReachAddr 公网拒');
  eq(normalizeReachAddr({ host: '::1', port: 27184 }), null, 'C-28 normalizeReachAddr 非 IPv4 形式拒');
  eq(normalizeReachAddr({ host: '192.168.1.20', port: 0 }), null, 'C-29 normalizeReachAddr 端口 0 拒');
  eq(normalizeReachAddr(null), null, 'C-30 normalizeReachAddr null ⇒ null');

  db.close();
  if (prevEnv.keys === undefined) delete process.env.ANS_API_KEYS; else process.env.ANS_API_KEYS = prevEnv.keys;
  if (prevEnv.enc === undefined) delete process.env.ANS_ENCRYPTION_KEY; else process.env.ANS_ENCRYPTION_KEY = prevEnv.enc;
}

// ─────────────────────────────────────────────────────────────
function sectionD(): void {
  console.log('\n=== D 开关三件齐（读口 / 写口 / Switch） ===');
  ok(BOOL_SETTING_KEYS.includes(REACHABILITY_SHARE_SETTING_KEY),
    'D-1 键 node.reachability_share 在 BOOL_SETTING_KEYS 在册');
  const SB = readSrc('apps/worker-ant-desktop/src/main/core/settings-bool.ts');
  const keyIdx = SB.indexOf("'node.reachability_share',");
  ok(keyIdx > 0, 'D-2 白名单里确有该键字面量');
  const beforeKey = keyIdx > 0 ? SB.slice(Math.max(0, keyIdx - 700), keyIdx) : '';
  ok(beforeKey.includes('缺省关') && beforeKey.includes('readBoolSettingDefaultOff'),
    'D-3 键注释注明缺省关族与 readBoolSettingDefaultOff 读口');
  const HB = readSrc('apps/worker-ant-desktop/src/main/core/node-heartbeat.ts');
  ok(HB.includes('readBoolSettingDefaultOff') && !HB.includes('readBoolSetting('),
    'D-4 后端读口走 readBoolSettingDefaultOff（不是缺省即开的 readBoolSetting）');
  ok(HB.includes(REACHABILITY_SHARE_SETTING_KEY), 'D-5 后端消费的键名同引真源常量（不手抄第二份）');

  const SP = readSrc('apps/worker-ant-desktop/renderer/src/pages/SettingsPage.tsx');
  ok(SP.includes("boolSetting(all['node.reachability_share'])"),
    "D-6 SettingsPage 读口 boolSetting(all['node.reachability_share']) 在册（缺省 undefined ⇒ false）");
  ok(SP.includes("all['node.reachability_share'] === undefined ? false : boolSetting(all['node.reachability_share'])"),
    'D-7 读口缺省分支如实为 off（boolSetting 缺省即开，不加 undefined 判定会把没设读成开）');
  ok(/saveSetting\('共享私网可达地址',\s*'node\.reachability_share'/.test(SP)
    && SP.includes("invoke('settings:set', key, value)"),
    'D-8 SettingsPage 写口（经统一 settings:set 写口）在册');
  ok(SP.includes('toggleReachabilityShare'), 'D-9 SettingsPage 切换处理器在册');
  ok(SP.includes('reachabilityShare,') && SP.includes('toggleReachabilityShare,'),
    'D-10 SettingsPage 把状态与处理器传进分区组件 props');
  const SS = readSrc('apps/worker-ant-desktop/renderer/src/components/settings/ServiceSection.tsx');
  ok(SS.includes('<Switch on={p.reachabilityShare} onToggle={p.toggleReachabilityShare}'),
    'D-11 用户可见 Switch 在册（ServiceSection）');
  ok(SS.includes('共享私网可达地址') && SP.includes('共享私网可达地址'), 'D-12 中文文案在册（用户看得见）');
  const OPT = readSrc('apps/worker-ant-desktop/renderer/src/lib/settings-options.ts');
  ok(OPT.includes(`'${REACHABILITY_SHARE_SETTING_KEY}'`),
    'D-13 EXPOSED_BOOL_KEYS 收录（三名单并集 == 白名单，用户点得到）');
}

// ─────────────────────────────────────────────────────────────
function sectionE(): void {
  console.log('\n=== E 隐私边界：能力卡与门牌 JSON 不出现地址字段 ===');
  const db = makeDesktopDb();
  // 能力卡 NodeCard（空设备台账即可组卡；地址不得进卡）
  const card = buildNodeCard(
    { id: 'n-privacy', name: '隐私卡测试' } as unknown as Parameters<typeof buildNodeCard>[0],
    db as unknown as Parameters<typeof buildNodeCard>[1],
    'darwin/arm64',
  );
  const cardJson = JSON.stringify(card);
  ok(!cardJson.includes('192.168.1.20') && !/"reach(_addr|able)?"/.test(cardJson)
    && !Object.prototype.hasOwnProperty.call(card, 'reachable') && !Object.prototype.hasOwnProperty.call(card, 'reach_addr'),
    'E-1 能力卡 NodeCard 不出现地址字段（无 reachable / reach_addr / 私网地址值）', cardJson.slice(0, 120));
  ok(!('reachable' in card) && !('reach_addr' in card), 'E-2 NodeCard 键集合不含地址键');

  // 门牌 AgentCard（url 给 null ⇒ 门牌里不带任何 IP）
  const agentCard = buildAgentCard('隐私门牌测试', '0.1.0', null);
  eq(Object.keys(agentCard).sort(), [...AGENT_CARD_FIELDS].sort(),
    'E-3 门牌顶层字段 == AGENT_CARD_FIELDS 单源（无新增地址字段）');
  const agentJson = JSON.stringify(agentCard);
  ok(!/"reach(_addr|able)?"/.test(agentJson) && !agentJson.includes('192.168.1.20'),
    'E-4 门牌 JSON 不出现地址字段 / 私网地址值');

  // 源码面：卡与门牌的组装体完全不提可达地址；心跳源码日志行不打印地址
  const NC = readSrc('apps/worker-ant-desktop/src/main/core/node-card.ts');
  const AD = readSrc('apps/worker-ant-desktop/src/main/core/agent-discovery.ts');
  ok(!/reach_addr|reachable/.test(NC), 'E-5 node-card.ts 不含 reach_addr / reachable（不碰可达地址）');
  ok(!/reach_addr|reachable/.test(AD), 'E-6 agent-discovery.ts 不含 reach_addr / reachable（门牌不碰可达地址）');
  const HB = readSrc('apps/worker-ant-desktop/src/main/core/node-heartbeat.ts');
  const logLines = HB.split('\n').filter((l) => /console\.(log|warn|error|info|debug)\(/.test(l));
  ok(logLines.every((l) => !/reachable|reach_addr|host:/.test(l)),
    'E-7 node-heartbeat.ts 的日志行不含 reachable / host 明文', `log 行 ${logLines.length}`);
}

async function main(): Promise<void> {
  sectionA();
  await sectionB();
  await sectionC();
  sectionD();
  sectionE();
  console.log(`\n[rr_zx_20261217_4_s1] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
