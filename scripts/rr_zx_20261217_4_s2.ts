/**
 * zx_20261217_4 S2 受控回归 —— 按需拉卡免手填。
 *
 * 覆盖（直跑真实现，不 mock 业务逻辑）：
 *   A 有 `reach_addr` 且有 `nodeId` ⇒ 假 IO 断言**请求 URL 即该地址**（取自同一份集群台账的 `reach_addr`）；
 *      5 分钟缓存照旧（期内复用不重发 / 过期重问）；手填 `address` 仍优先（兜底，此时不读台账）。
 *   B 无地址 ⇒ 返回 reason（`PROBE_NO_ADDRESS_REASON`）且**假 IO 请求计数为 0**（不猜地址、不试默认端口）；
 *      既无 address 也无 nodeId ⇒ 既有手填文案不变。
 *   C 四条安全边界原样：只私网（公网/带凭据/非 http 一律拒，零请求）/ 有界（超时+体积上限透传，候选有界）/
 *      不跟随重定向（仍走 `defaultAgentDiscoveryIo` 那一份 IO，本模块不自己发请求）/ 发现≠授权（结果只有卡与原因）。
 *   D 集群载荷：`buildClusterView` 的 `ClusterNode.reachAddr` 原样透传 `reach_addr`（未共享 ⇒ null；
 *      本机合成行 ⇒ null）。
 *   E IPC 与面板（源码断言；真逻辑已在 A–C 经真函数跑过）：
 *      `nodes:probeCapability` 走 `probeNodeCardFromLedger` + `fetchNodes`（同一份 `GET /api/v1/nodes`，
 *      不新开第二条读取路径、不直连网络）；PeersPage 按 `reachAddr` 渲染、无地址按钮禁用并写明原因；
 *      角色建议 / 采纳链路仍在（不回归、无第二条写路径）。
 *
 * 纪律：零网络（全假 IO）/ 零 electron；不以真实墙钟为判据；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AnsNode } from '../packages/shared-types/src/nodes.js';
import { AGENT_CARD_PROBE_PATHS, type AgentDiscoveryIo, type AgentCardProbe } from '../apps/worker-ant-desktop/src/main/core/agent-discovery.js';
import {
  PROBE_CACHE_TTL_MS,
  PROBE_MAX_BODY_BYTES,
  PROBE_NO_ADDRESS_MANUAL_REASON,
  PROBE_NO_ADDRESS_REASON,
  PROBE_TIMEOUT_MS,
  __resetProbeCacheForTest,
  probeNodeCard,
  probeNodeCardFromLedger,
  reachAddrOfLedger,
  type NodeProbeResult,
} from '../apps/worker-ant-desktop/src/main/core/node-probe.js';
import { buildClusterView } from '../apps/worker-ant-desktop/src/main/core/node-cluster.js';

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

// ── 夹具：台账行（`GET /api/v1/nodes` 的 `data` 元素形状） ────────────────────
function ansNode(over: Partial<AnsNode> & { node_id: string }): AnsNode {
  return {
    name: over.node_id,
    api_key_prefix: 'kp',
    resource_group: 'rg',
    platform: 'darwin',
    role: 'worker',
    weight: 1,
    participate: true,
    capabilities: [],
    card: null,
    status: null,
    enrolled_at: '2026-12-17 09:00:00',
    last_seen_at: '2026-12-17 11:59:00',
    ...over,
  } as AnsNode;
}

/** 台账标本：n-a 有私网可达地址；n-b 明说 null；n-c 缺字段；n-pub 公网（纵深防御标本）；n-cred 带凭据。 */
const LEDGER: AnsNode[] = [
  ansNode({ node_id: 'me', name: '本机', reach_addr: '10.0.0.9:27184' }),
  ansNode({ node_id: 'n-a', name: '邻居甲', reach_addr: '192.168.1.20:27184' }),
  ansNode({ node_id: 'n-b', name: '邻居乙', reach_addr: null }),
  ansNode({ node_id: 'n-c', name: '邻居丙' }),
  ansNode({ node_id: 'n-pub', name: '公网标本', reach_addr: '8.8.8.8:27184' }),
  ansNode({ node_id: 'n-cred', name: '带凭据标本', reach_addr: 'http://user:pw@192.168.1.20:27184' }),
  ansNode({ node_id: 'n-ftp', name: '非 http 标本', reach_addr: 'ftp://192.168.1.20:27184' }),
];

/** 假 IO：只记下「被请求的 URL 与参数」，不出网；`failUrls` 里的 URL 如实回失败。 */
function fakeIo(failUrls: string[] = []): AgentDiscoveryIo & {
  calls: string[];
  opts: Array<{ timeoutMs: number; maxBytes: number }>;
} {
  const calls: string[] = [];
  const opts: Array<{ timeoutMs: number; maxBytes: number }> = [];
  return {
    calls,
    opts,
    async probe(url: URL, o: { timeoutMs: number; maxBytes: number }): Promise<AgentCardProbe> {
      const u = url.toString();
      calls.push(u);
      opts.push(o);
      if (failUrls.includes(u)) {
        return { ok: false, card: null, cardUrl: null, status: 0, reason: '假 IO 指定失败', bodyBytes: 0 };
      }
      return {
        ok: true,
        card: {
          name: '邻居甲的门牌', description: 'rr 标本', version: '0.1.0', protocol: 'a2a',
          intents: ['task'], skills: [{ id: 's1', name: '技能一' }], features: [],
        },
        cardUrl: u,
        status: 200,
        reason: '',
        bodyBytes: 128,
      };
    },
  };
}

const NOW = Date.parse('2026-12-17T12:00:00Z');
const CARD_URL_A = `http://192.168.1.20:27184${AGENT_CARD_PROBE_PATHS[0]}`;

// ─────────────────────────────────────────────────────────────
async function sectionA(): Promise<void> {
  console.log('\n=== A 有 reach_addr + nodeId ⇒ 假 IO 的请求 URL 即该地址（+ 缓存 / 手填优先） ===');
  __resetProbeCacheForTest();

  // A-1 台账取址 ⇒ 探的正是台账里那个地址
  let ledgerReads = 0;
  const io = fakeIo();
  const r1 = await probeNodeCardFromLedger({ nodeId: 'n-a' }, {
    loadLedger: () => { ledgerReads += 1; return LEDGER; }, io, nowMs: NOW,
  });
  eq(io.calls, [CARD_URL_A], 'A-1 ★有 reach_addr + nodeId ⇒ 假 IO 请求 URL 即台账该地址（同一份集群载荷）');
  ok(r1.ok === true && r1.endpoint === 'http://192.168.1.20:27184', 'A-2 成功回卡，endpoint 即该地址的 origin', JSON.stringify({ ok: r1.ok, endpoint: r1.endpoint }));
  eq(r1.nodeId, 'n-a', 'A-3 nodeId 原样回显');
  eq(ledgerReads, 1, 'A-4 缺 address 且有 nodeId ⇒ 读台账恰一次（同一份 GET /api/v1/nodes 载荷）');
  eq(io.opts[0], { timeoutMs: PROBE_TIMEOUT_MS, maxBytes: PROBE_MAX_BODY_BYTES },
    'A-5 有界边界原样：超时 + 体积上限随探测透传');

  // A-6 5 分钟缓存：期内二次调用复用结果，不再发请求
  const r2 = await probeNodeCardFromLedger({ nodeId: 'n-a' }, {
    loadLedger: () => LEDGER, io, nowMs: NOW + 4 * 60_000,
  });
  ok(r2.ok === true && r2.fromCache === true && io.calls.length === 1,
    'A-6 5 分钟内二次点击 ⇒ 复用缓存（fromCache=true），假 IO 请求数仍为 1', `calls=${io.calls.length}`);
  const r3 = await probeNodeCardFromLedger({ nodeId: 'n-a' }, {
    loadLedger: () => LEDGER, io, nowMs: NOW + PROBE_CACHE_TTL_MS + 1,
  });
  ok(r3.ok === true && !r3.fromCache && io.calls.length === 2,
    'A-7 过期（>5 分钟）⇒ 重新问一次（不把旧快照当现在）', `calls=${io.calls.length}`);

  // A-8 手填 address 仍优先（兜底）——此时不读台账
  __resetProbeCacheForTest();
  let manualLedgerReads = 0;
  const io2 = fakeIo();
  const r4 = await probeNodeCardFromLedger({ address: '10.0.0.5:8080', nodeId: 'n-a' }, {
    loadLedger: () => { manualLedgerReads += 1; return LEDGER; }, io: io2, nowMs: NOW,
  });
  eq(io2.calls, [`http://10.0.0.5:8080${AGENT_CARD_PROBE_PATHS[0]}`], 'A-8 ★手填 address 优先（兜底）⇒ 请求 URL 即手填地址');
  eq(manualLedgerReads, 0, 'A-9 手填 address 在手 ⇒ 不读台账（不多一次取数）');
  ok(r4.ok === true && r4.endpoint === 'http://10.0.0.5:8080', 'A-10 手填路径照旧成功');

  // A-11 probeNodeCard 自身也吃 { address, nodeId }
  __resetProbeCacheForTest();
  const io3 = fakeIo();
  const r5 = await probeNodeCard({ address: '192.168.1.20:27184', nodeId: 'n-a' }, { io: io3, nowMs: NOW });
  eq(io3.calls, [CARD_URL_A], 'A-11 probeNodeCard({ address, nodeId }) ⇒ 请求 URL 即该地址');
  ok(r5.ok === true, 'A-12 直接调用 probeNodeCard 成功');
}

// ─────────────────────────────────────────────────────────────
async function sectionB(): Promise<void> {
  console.log('\n=== B 无地址 ⇒ 返回 reason 且假 IO 请求计数为 0 ===');
  const cases: Array<{ label: string; input: { nodeId?: string; address?: string } }> = [
    { label: 'B-1 ★台账行 reach_addr=null ⇒ 如实拒、零请求', input: { nodeId: 'n-b' } },
    { label: 'B-2 ★台账行缺 reach_addr 字段 ⇒ 如实拒、零请求', input: { nodeId: 'n-c' } },
    { label: 'B-3 ★台账里没这个节点 ⇒ 如实拒、零请求', input: { nodeId: 'n-missing' } },
    { label: 'B-4 address 为空串 + nodeId ⇒ 如实拒、零请求', input: { address: '', nodeId: 'n-b' } },
    { label: 'B-5 address 只有空白 + nodeId ⇒ 如实拒、零请求', input: { address: '   ', nodeId: 'n-b' } },
  ];
  for (const c of cases) {
    __resetProbeCacheForTest();
    const io = fakeIo();
    const r = await probeNodeCardFromLedger(c.input, { loadLedger: () => LEDGER, io, nowMs: NOW });
    ok(r.ok === false && r.reason === PROBE_NO_ADDRESS_REASON,
      c.label, `reason=${JSON.stringify(r.reason)}`);
    eq(io.calls.length, 0, `${c.label} · 假 IO 请求计数为 0`);
    eq(r.nodeId, c.input.nodeId ?? null, `${c.label} · nodeId 回显`);
  }

  // B-6 probeNodeCard 自身：给了 nodeId 却没 address ⇒ 该节点未共享可达地址
  __resetProbeCacheForTest();
  const ioB = fakeIo();
  const rb = await probeNodeCard({ nodeId: 'n-x' }, { io: ioB, nowMs: NOW });
  ok(rb.ok === false && rb.reason === PROBE_NO_ADDRESS_REASON, 'B-6 probeNodeCard({ nodeId }) 无地址 ⇒ 如实回「该节点未共享可达地址」', JSON.stringify(rb.reason));
  eq(ioB.calls.length, 0, 'B-7 probeNodeCard 无地址 ⇒ 零请求');

  // B-8 既无 address 也无 nodeId（纯手填路径）⇒ 既有文案保持不变
  const rEmpty = await probeNodeCard({}, { io: ioB, nowMs: NOW });
  ok(rEmpty.ok === false && rEmpty.reason === PROBE_NO_ADDRESS_MANUAL_REASON,
    'B-8 既无 address 也无 nodeId ⇒ 保持既有文案（手填兜底语义不变）', JSON.stringify(rEmpty.reason));
  eq(ioB.calls.length, 0, 'B-9 纯空入参 ⇒ 零请求');

  // B-10 reason 文案与需求口径逐字一致
  eq(PROBE_NO_ADDRESS_REASON, '未提供对端地址——该节点未共享可达地址', 'B-10 reason 文案逐字一致');

  // B-11 reachAddrOfLedger 的收窄（缺字段 / null / 空白 / 空 id 一律 null）
  eq(reachAddrOfLedger(LEDGER, 'n-a'), '192.168.1.20:27184', 'B-11 reachAddrOfLedger 取到 reach_addr');
  eq(reachAddrOfLedger(LEDGER, 'n-b'), null, 'B-12 reach_addr=null ⇒ null');
  eq(reachAddrOfLedger(LEDGER, 'n-c'), null, 'B-13 缺字段 ⇒ null');
  eq(reachAddrOfLedger(LEDGER, 'nope'), null, 'B-14 无此节点 ⇒ null');
  eq(reachAddrOfLedger(LEDGER, ''), null, 'B-15 空 nodeId ⇒ null');
  eq(reachAddrOfLedger([ansNode({ node_id: 'w', reach_addr: '   ' })], 'w'), null, 'B-16 只有空白 ⇒ null（不补空串）');
  eq(reachAddrOfLedger([ansNode({ node_id: 'w', reach_addr: ' 10.1.1.1:27184 ' })], 'w'), '10.1.1.1:27184',
    'B-17 两侧空白收窄后取地址');
}

// ─────────────────────────────────────────────────────────────
async function sectionC(): Promise<void> {
  console.log('\n=== C 四条安全边界原样（只私网 / 有界 / 不跟随重定向 / 发现≠授权） ===');
  // C-1 只私网：台账里出现公网地址（纵深防御标本）⇒ 拒、零请求
  __resetProbeCacheForTest();
  const io1 = fakeIo();
  const rPub = await probeNodeCardFromLedger({ nodeId: 'n-pub' }, { loadLedger: () => LEDGER, io: io1, nowMs: NOW });
  ok(rPub.ok === false && !!rPub.reason && rPub.reason.includes('只允许私网'),
    'C-1 公网地址（台账标本）⇒ 只私网边界拦下', JSON.stringify(rPub.reason));
  eq(io1.calls.length, 0, 'C-2 公网地址 ⇒ 零请求');

  // C-3 带账号密码 / 非 http 一律拒
  const io2 = fakeIo();
  const rCred = await probeNodeCardFromLedger({ nodeId: 'n-cred' }, { loadLedger: () => LEDGER, io: io2, nowMs: NOW });
  ok(rCred.ok === false && !!rCred.reason, 'C-3 带账号密码的地址 ⇒ 拒', JSON.stringify(rCred.reason));
  const rFtp = await probeNodeCardFromLedger({ nodeId: 'n-ftp' }, { loadLedger: () => LEDGER, io: io2, nowMs: NOW });
  ok(rFtp.ok === false && !!rFtp.reason, 'C-4 非 http(s) 地址 ⇒ 拒', JSON.stringify(rFtp.reason));
  eq(io2.calls.length, 0, 'C-5 两种非法地址均零请求');

  // C-6 有界：候选有界（同一 origin 的约定门牌路径，最多 AGENT_CARD_PROBE_PATHS 条）
  __resetProbeCacheForTest();
  const allFailUrls = AGENT_CARD_PROBE_PATHS.map((p) => `http://192.168.1.20:27184${p}`);
  const io3 = fakeIo(allFailUrls);
  const rFail = await probeNodeCardFromLedger({ nodeId: 'n-a' }, { loadLedger: () => LEDGER, io: io3, nowMs: NOW });
  eq(io3.calls.length, AGENT_CARD_PROBE_PATHS.length, 'C-6 候选有界：恰试 AGENT_CARD_PROBE_PATHS 条（不扫网段）');
  ok(io3.calls.every((u) => u.startsWith('http://192.168.1.20:27184/')), 'C-7 候选都落在该地址同一 origin');
  ok(rFail.ok === false && !!rFail.reason && rFail.reason.includes('未取到能力卡'),
    'C-8 全都失败 ⇒ 如实回原因（不返回空壳卡）', JSON.stringify(rFail.reason));

  // C-9 发现≠授权：结果只含卡与因由，不含配对码/凭据字段
  __resetProbeCacheForTest();
  const io4 = fakeIo();
  const rOk = await probeNodeCardFromLedger({ nodeId: 'n-a' }, { loadLedger: () => LEDGER, io: io4, nowMs: NOW });
  const keys = Object.keys(rOk).sort();
  ok(keys.every((k) => ['card', 'cardUrl', 'endpoint', 'fromCache', 'nodeId', 'ok', 'reason', 'source'].includes(k)),
    'C-9 ★发现≠授权：结果只含卡与因由（无配对码 / 凭据 / 写口）', keys.join(','));
  ok(!JSON.stringify(rOk).includes('pairCode') && !JSON.stringify(rOk).includes('secret'),
    'C-10 结果序列化后不含 pairCode / secret');

  // C-11 不跟随重定向：模块本身不直接发请求（真 IO 只在 opts.io 缺省时懒加载，重定向仍由它拒）
  const NP = readSrc('apps/worker-ant-desktop/src/main/core/node-probe.ts');
  ok(!/from\s+'node:https?'/.test(NP) && !/\bfetch\s*\(/.test(NP) && !/from\s+'electron'/.test(NP),
    'C-11 node-probe.ts 不自己发请求、不引 electron（网络只在注入的 io / 既有 defaultAgentDiscoveryIo）');
  ok(NP.includes('opts.io ?? defaultAgentDiscoveryIo()'), 'C-12 真网络仍走既有 defaultAgentDiscoveryIo（同一个 IO，不新开网络栈）');
}

// ─────────────────────────────────────────────────────────────
function sectionD(): void {
  console.log('\n=== D 集群载荷：ClusterNode.reachAddr 原样透传 reach_addr ===');
  const view = buildClusterView({
    nodes: LEDGER,
    localNodeId: 'me',
    localName: '本机',
    localRole: 'worker',
    local: { running: 0, queued: 0 },
    dispatches: [],
    localTier: 'community',
    nowMs: NOW,
  });
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  eq(byId.get('n-a')?.reachAddr, '192.168.1.20:27184', 'D-1 ★ClusterNode.reachAddr 原样透传 reach_addr');
  eq(byId.get('n-b')?.reachAddr, null, 'D-2 reach_addr=null ⇒ reachAddr=null');
  eq(byId.get('n-c')?.reachAddr, null, 'D-3 缺字段 ⇒ reachAddr=null（不编地址）');
  eq(byId.get('me')?.reachAddr, '10.0.0.9:27184', 'D-4 本机行在台账里同样透传（同一份载荷）');

  // D-5 本机不在台账 ⇒ 合成行 reachAddr 如实 null
  const synth = buildClusterView({
    nodes: [ansNode({ node_id: 'other', reach_addr: '192.168.1.30:27184' })],
    localNodeId: 'me', localName: '本机', localRole: 'worker', local: { running: 0, queued: 0 },
    dispatches: [], localTier: 'community', nowMs: NOW,
  });
  eq(synth.nodes.find((n) => n.id === 'me')?.reachAddr, null, 'D-5 本机合成行 ⇒ reachAddr=null（不编地址）');
  eq(synth.nodes.find((n) => n.id === 'other')?.reachAddr, '192.168.1.30:27184', 'D-6 他机行照常透传');

  // D-7 源码：ClusterNode 声明里有 reachAddr；聚类处读的是 reach_addr（不用 status 里的第二份）
  const NC = readSrc('apps/worker-ant-desktop/src/main/core/node-cluster.ts');
  ok(NC.includes('reachAddr: string | null;') && NC.includes("node.reach_addr"), 'D-7 ClusterNode 声明 reachAddr，取自 reach_addr');
  ok(!NC.includes('reachable'), 'D-8 集群视图不碰 reachable（地址只认 reach_addr 一列）');
}

// ─────────────────────────────────────────────────────────────
function sectionE(): void {
  console.log('\n=== E IPC 与面板：复用同一份台账取址 / 面板按 reachAddr 渲染 / 不回归 ===');
  const IPC = readSrc('apps/worker-ant-desktop/src/main/ipc/nodes.ipc.ts');
  const start = IPC.indexOf("ipcMain.handle('nodes:probeCapability'");
  const end = IPC.indexOf('ipcMain.handle(', start + 10);
  const block = start >= 0 ? IPC.slice(start, end > start ? end : undefined) : '';
  ok(start > 0 && block.length > 0, 'E-1 nodes:probeCapability handler 在册');
  ok(block.includes('probeNodeCardFromLedger'), 'E-2 handler 走 probeNodeCardFromLedger（与 rr 跑的是同一份实现）');
  ok(block.includes('fetchNodes') && block.includes('ensureNodeIdentity'), 'E-3 handler 取址复用 fetchNodes（同一份 GET /api/v1/nodes）');
  ok(!block.includes('ansSignedRequest') && !/\bfetch\s*\(/.test(block), 'E-4 handler 不直连网络、不新开第二条读取路径');
  ok(!block.includes('defaultAgentDiscoveryIo'), 'E-5 handler 不自造 IO');

  // E-6 全仓 main 只有 node-list.ts 一处发 GET /api/v1/nodes（唯一取数口）
  const hits: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${ent.name}`;
      if (ent.isDirectory()) { if (ent.name !== 'node_modules' && ent.name !== 'dist') walk(rel); continue; }
      if (!/\.(ts|tsx)$/.test(ent.name)) continue;
      if (readSrc(rel).includes("'/api/v1/nodes'")) hits.push(rel);
    }
  };
  walk('apps/worker-ant-desktop/src/main');
  eq(hits, ['apps/worker-ant-desktop/src/main/core/node-list.ts'],
    'E-6 ★GET /api/v1/nodes 的读取口仍只有 node-list.ts 一处（不新开第二条集群读取路径）');

  // E-7 probeNodeCardFromLedger 的回显/签名（IPC 层直接返回它）
  const NP = readSrc('apps/worker-ant-desktop/src/main/core/node-probe.ts');
  ok(NP.includes('export async function probeNodeCardFromLedger(') && NP.includes('nodeId: nodeId || null'),
    'E-7 probeNodeCardFromLedger 导出且 nodeId 回显');
  ok(NP.includes('export function reachAddrOfLedger('), 'E-8 reachAddrOfLedger 导出（纯函数，供 rr 直跑）');

  // E-9 renderer preload 的 probeCapability 形参未变（(address, nodeId?)）
  const RIPC = readSrc('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
  ok(RIPC.includes('probeCapability: (address: string, nodeId?: string) =>'), 'E-9 preload probeCapability 签名不变（address, nodeId?）');

  // E-10 PeersPage：按 reachAddr 渲染 + 免手填按钮 + 无地址禁用并写明原因
  const PP = readSrc('apps/worker-ant-desktop/renderer/src/pages/PeersPage.tsx');
  ok(PP.includes('const NO_PROBE_ADDR_REASON =') && PP.includes('该节点未共享地址——在设置里开启『共享私网可达地址』或在对方桌面端开启'),
    'E-10 无地址原因文案在册（含下一步：设置里开启 / 对方桌面端开启）');
  ok(PP.includes('const canProbe = !n.local && n.online && !!n.reachAddr'), 'E-11 可点判据：在线且有 reachAddr（本机不探自己）');
  ok(PP.includes("await nodesApi.probeCapability('', n.id)"), 'E-12 ★免手填：按 nodeId 拉卡（address 留空，由 main 从台账取址）');
  ok(PP.includes('disabled={!canProbe || probeBusy}'), 'E-13 无地址 ⇒ 按钮禁用');
  ok(PP.includes('按需拉卡') && PP.includes('可达地址：') && PP.includes('{n.reachAddr ?'), 'E-14 面板按 reachAddr 渲染可达地址并给「按需拉卡」按钮');
  ok(PP.includes('<ClusterNodeRow key={n.id} n={n} probeBusy='), 'E-15 ClusterNode 行逐层传入拉卡状态');
  // 手填输入框仍在（兜底）
  ok(PP.includes('value={probeAddr}') && PP.includes('nodesApi.probeCapability(a)'), 'E-16 手填地址输入框与「问一下」仍保留作兜底');

  // E-17 角色建议 / 采纳链路不回归（未重做、未改判据、无第二条写路径）
  ok(PP.includes('suggestNodeRole(') && PP.includes('<RoleAdviceCard '), 'E-17 角色建议链路仍在（suggestNodeRole / RoleAdviceCard）');
  ok(PP.includes('nodesApi.update(node.node_id, { role: suggested })'), 'E-18 采纳仍走既有 nodes:update（不改写路径）');
  const updateCalls = (PP.match(/nodesApi\.update\(/g) ?? []).length;
  eq(updateCalls, 2, 'E-19 PeersPage 的 nodesApi.update 调用恰 2 处（保存 + 采纳）——无第二条写路径');
  const NM = readSrc('apps/worker-ant-desktop/src/main/core/node-match.ts');
  ok(NM.includes('MIN_FREE_RATIO') && NM.includes('MIN_SUCCESS_RATE') && NM.includes('MIN_RELIABILITY_SAMPLES'),
    'E-20 角色建议阈值常量仍只在 node-match.ts 一份（未另加第二份阈值）');
}

async function main(): Promise<void> {
  await sectionA();
  await sectionB();
  await sectionC();
  sectionD();
  sectionE();
  console.log(`\n[rr_zx_20261217_4_s2] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
