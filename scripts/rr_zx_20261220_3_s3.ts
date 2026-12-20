/**
 * zx_20261220_3 S3 受控回归 —— 协同分工真生效 + 环境采集同尺 + 拉卡名实。
 *
 * 覆盖（真源直引、零网络）：
 *   A shared-types：scaleRankWeight / rolePreferenceOf / clampNodeWeight / 值守词表；
 *   B matchNode：角色偏好（primary ×1.1）正反标本 + 缺省/worker 旧分不变；peerProfileOf 带 role；
 *   C planCapabilityDispatch：weightScaleFor 让项目权重真正改变派给谁；
 *   D buildDispatchPolicy：项目 primary 折进 weightScale；observer 排除；
 *   E collectNodeEnv：cpuUsage 注入不二次采样；relay_confirm_mode 如实（full/缺省 off）；
 *   F ANS 排序：role 只乘层内 score 不越三层；class_running 同分次级键；explain 含角色；
 *   G node-cluster：relayConfirmMode 从 status 收窄 + 本机覆盖；
 *   H 角色建议：可选 capabilities/positions 进 reasons（无则旧输出不变）；
 *   I 接线静态断言（orchestrator/main/node-heartbeat/team-plan/node-probe/PeersPage/routes）。
 * 纪律：断言文案不含失败字形；零网络、不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  scaleRankWeight,
  rolePreferenceOf,
  clampNodeWeight,
  isNodeRelayConfirmMode,
  NODE_RELAY_CONFIRM_LABEL,
} from '../packages/shared-types/src/nodes.js';
import { matchNode, type NodeMatchProfile } from '../apps/worker-ant-desktop/src/main/core/node-match.js';
import {
  peerProfileOf,
  planCapabilityDispatch,
} from '../apps/worker-ant-desktop/src/main/core/capability-dispatch.js';
import {
  buildDispatchPolicy,
  PROJECT_NODES_DDL,
} from '../apps/worker-ant-desktop/src/main/core/project-node-policy.js';
import { collectNodeEnv } from '../apps/worker-ant-desktop/src/main/core/node-heartbeat.js';
import { buildClusterView } from '../apps/worker-ant-desktop/src/main/core/node-cluster.js';
import { suggestNodeRole } from '../apps/worker-ant-desktop/src/main/core/node-role-advice.js';
import {
  rankDispatchCandidates,
  describeNode,
  scaleRankWeight as ansScaleRankWeight,
} from '../apps/ans-server/src/routes/node-ranking.js';
import type { AnsNode } from '@worker-ant/shared-types';
import type { DispatchRequirements } from '../apps/worker-ant-desktop/src/main/core/task-capability.js';
import type { NodeSettingDb } from '../apps/worker-ant-desktop/src/main/core/node-identity.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

const req = (over: Partial<DispatchRequirements> = {}): DispatchRequirements => ({
  categories: ['code'], intents: [], deviceClasses: [], confidence: 0.6, source: 'rule', ...over,
});
const profile = (over: Partial<NodeMatchProfile> = {}): NodeMatchProfile => ({
  nodeId: 'n1', isLocal: false, online: true,
  categories: ['code'], intents: [], deviceClasses: [],
  freeRatio: 0.8, weight: 5, reliability: { successRate: 0.8, avgLatencyMs: 1200, samples: 10 },
  ...over,
});

function ansNode(over: Partial<AnsNode>): AnsNode {
  return {
    node_id: 'n1', name: 'n1', api_key_prefix: 'k', resource_group: 'node:n1', platform: 'darwin/arm64',
    role: 'worker', weight: 1, participate: true, capabilities: [], card: { categories: ['code'] },
    status: {}, enrolled_at: '2026-12-20 00:00:00', last_seen_at: '2026-12-20 00:00:00', ...over,
  } as AnsNode;
}

function makeEnvDb(): NodeSettingDb {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, status TEXT);
    CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, status TEXT);
  `);
  db.prepare("INSERT INTO wa_settings (key, value) VALUES ('machine_max_concurrency', '4')").run();
  return db as unknown as NodeSettingDb;
}

function main(): void {
  console.log('\n【A】shared-types 共享真源');
  {
    eq(scaleRankWeight(5, 2), 10, 'A-1 5×2 = 10');
    eq(scaleRankWeight(10, 2), 10, 'A-2 乘积上限夹 10');
    eq(scaleRankWeight(1, 0.05), 0.1, 'A-3 倍率下限夹 0.1 且乘积下限夹 0.1');
    eq(scaleRankWeight(5, undefined), 5, 'A-4 缺省倍率 ⇒ 原权重');
    ok([scaleRankWeight(4, 2), scaleRankWeight(9, 3), scaleRankWeight(5, 0.02)].join(',') === [ansScaleRankWeight(4, 2), ansScaleRankWeight(9, 3), ansScaleRankWeight(5, 0.02)].join(','), 'A-5 ANS re-export 与共享实现行为等价');
    eq(rolePreferenceOf('primary'), 1.1, 'A-6 primary 偏好 1.1');
    eq([rolePreferenceOf('worker'), rolePreferenceOf('observer'), rolePreferenceOf(undefined), rolePreferenceOf('x')], [1, 1, 1, 1], 'A-7 其余/未知 = 1');
    eq([clampNodeWeight('5'), clampNodeWeight(0), clampNodeWeight(10), clampNodeWeight(''), clampNodeWeight(-1), clampNodeWeight(11), clampNodeWeight('abc')], [5, 0, 10, null, null, null, null], 'A-8 clampNodeWeight 0..10 边界');
    ok(isNodeRelayConfirmMode('full') && !isNodeRelayConfirmMode('x'), 'A-9 值守方式收窄');
    eq([NODE_RELAY_CONFIRM_LABEL.off, NODE_RELAY_CONFIRM_LABEL.accept, NODE_RELAY_CONFIRM_LABEL.full], ['无人值守', '有人值守 · 接单前确认', '有人值守 · 全程确认'], 'A-10 值守方式共享 label 逐字保留');
  }

  console.log('\n【B】matchNode 角色偏好 + peerProfileOf');
  {
    const base = matchNode(profile(), req());
    const worker = matchNode(profile({ role: 'worker' }), req());
    const primary = matchNode(profile({ role: 'primary' }), req());
    ok(base.veto === null && primary.veto === null, 'B-1 可派（无否决）');
    ok(Math.abs(worker.score - base.score) < 1e-12, 'B-2 worker 角色与缺省同分（旧分不变）', `${worker.score} vs ${base.score}`);
    ok(Math.abs(primary.score - base.score * 1.1) < 1e-9, 'B-3 primary = 缺省 × 1.1', `${primary.score} vs ${base.score * 1.1}`);
    ok(primary.reason.includes('角色:主节点(优先×1.1)'), 'B-4 primary reason 有角色说明', primary.reason);
    ok(!base.reason.includes('角色:'), 'B-5 缺省 reason 不出现角色段（旧文案不变）');
    const p = peerProfileOf(ansNode({ role: 'primary' }), Date.parse('2026-12-20T00:00:00Z'), null);
    eq(p.role, 'primary', 'B-6 peerProfileOf 带 role');
  }

  console.log('\n【C】planCapabilityDispatch weightScaleFor 改变派给谁');
  {
    const NOW = 1_000_000;
    const local = profile({ nodeId: 'local', isLocal: true, freeRatio: 0.2, weight: 1 });
    const peerA = profile({ nodeId: 'peer-a', freeRatio: 1, weight: 5 });
    const peerB = profile({ nodeId: 'peer-b', freeRatio: 1, weight: 5 });
    const ready = [{ id: 't1', title: 't1', requirements: req() }];
    const attempts = new Map<string, number>();
    const cooldownUntil = new Map<string, number>();
    const baseCall = {
      mode: 'capability', ready, local, peers: [peerA, peerB], attempts, cooldownUntil, now: NOW,
    };
    const plain = planCapabilityDispatch(baseCall);
    ok(plain.length === 1 && plain[0]!.peerNodeId === 'peer-a', 'C-1 无权重倍率时同分取先者 peer-a', JSON.stringify(plain.map((d) => d.peerNodeId)));
    const scaled = planCapabilityDispatch({
      ...baseCall,
      weightScaleFor: (nodeId) => (nodeId === 'peer-b' ? 10 : undefined),
    });
    ok(scaled.length === 1 && scaled[0]!.peerNodeId === 'peer-b', 'C-2 项目权重倍率（peer-b×10）真正改变选择 ⇒ peer-b', JSON.stringify(scaled.map((d) => ({ n: d.peerNodeId, m: d.margin }))));
    ok(scaled[0]!.peerScore > plain[0]!.peerScore, 'C-3 缩放后 peerScore 更高', `${scaled[0]!.peerScore} vs ${plain[0]!.peerScore}`);
  }

  console.log('\n【D】buildDispatchPolicy：项目 primary 折进 weightScale');
  {
    const db = new DatabaseSync(':memory:');
    db.exec(PROJECT_NODES_DDL);
    db.prepare("INSERT INTO wa_project_nodes (project_id, node_id, participate, role, weight) VALUES ('p1','peer-a',1,'primary',1)").run();
    db.prepare("INSERT INTO wa_project_nodes (project_id, node_id, participate, role, weight) VALUES ('p1','peer-b',1,'',1)").run();
    const NOW = Date.parse('2026-12-20T00:00:00Z');
    const ledger = {
      localNodeId: 'me',
      nodes: [
        ansNode({ node_id: 'peer-a', role: 'primary', last_seen_at: '2026-12-20 00:00:00' }),
        ansNode({ node_id: 'peer-b', role: 'worker', last_seen_at: '2026-12-20 00:00:00' }),
      ],
    };
    const pol = buildDispatchPolicy(db as never, 'p1', 'code', ledger, NOW);
    ok(!!pol, 'D-1 有政策');
    eq(pol!.candidateNodeIds.sort(), ['peer-a', 'peer-b'], 'D-2 两对端均在候选');
    ok(Math.abs((pol!.weightScale['peer-a'] ?? 0) - 1.1) < 1e-9, 'D-3 项目 primary 折进倍率 1.1', JSON.stringify(pol!.weightScale));
    ok(!('peer-b' in pol!.weightScale), 'D-4 普通权重 1 不写倍率（省载荷）');
    db.close();
  }

  console.log('\n【E】collectNodeEnv：cpuUsage 注入 + relay_confirm_mode');
  {
    const db = makeEnvDb();
    let sampled = 0;
    const sampler = { sample: () => { sampled++; return { percent: 99, at: 'x' }; } };
    const env = collectNodeEnv(db, { cpuUsage: 12.3, cpuSampler: sampler });
    eq(env.cpu_usage_percent, 12.3, 'E-1 注入 cpuUsage 12.3 生效');
    eq(sampled, 0, 'E-2 注入 cpuUsage ⇒ 不调采样器（同拍单采）');
    eq(env.relay_confirm_mode, 'off', 'E-3 未设置值守方式 ⇒ 如实 off');
    db.prepare("INSERT OR REPLACE INTO wa_settings (key, value) VALUES ('node.relay_confirm_mode', 'full')").run();
    eq(collectNodeEnv(db, { cpuUsage: null }).relay_confirm_mode, 'full', 'E-4 设置为 full ⇒ 快照如实 full');
    const hb = read('apps/worker-ant-desktop/src/main/core/node-heartbeat.ts');
    ok(hb.includes('opts.dataDir ? { dataDir: opts.dataDir } : {}') && hb.includes('latestEnv()') && hb.includes('relay_confirm_mode:'), 'E-5 心跳 dataDir/latestEnv/relay_confirm_mode 接线在场');
  }

  console.log('\n【F】ANS 排序：角色层内偏好 + class_running 次级键');
  {
    const NOW = '2026-12-20 00:00:00';
    const mk = (id: string, over: Record<string, unknown>) => ({
      node_id: id, weight: 1, status_json: JSON.stringify({ capacity_free_ratio: 0.5, ...over }), last_seen_at: NOW,
    });
    const r1 = rankDispatchCandidates([
      mk('worker', { capacity_free_ratio: 0.5 }),
      { ...mk('primary', { capacity_free_ratio: 0.5 }), role: 'primary' as const },
    ]);
    eq(r1.map((c) => c.nodeId), ['primary', 'worker'], 'F-1 同余力同权重 primary 排前');
    ok(Math.abs(r1[0]!.score - 0.55) < 1e-9, 'F-2 primary 层内 score = 0.5×1.1 = 0.55', String(r1[0]!.score));
    const r2 = rankDispatchCandidates([
      { ...mk('full-primary', { capacity_free_ratio: 0 }), role: 'primary' as const },
      mk('free-worker', { capacity_free_ratio: 0.1 }),
    ]);
    eq(r2.map((c) => c.nodeId), ['free-worker', 'full-primary'], 'F-3 角色不越过三层分组（满负荷 primary 仍在有闲之后）');
    const r3 = rankDispatchCandidates([
      mk('busy', { capacity_free_ratio: 0.5, class_running: { code: 3 } }),
      mk('idle', { capacity_free_ratio: 0.5, class_running: { code: 1 } }),
    ], { category: 'code' });
    eq(r3.map((c) => c.nodeId), ['idle', 'busy'], 'F-4 同层同分 class_running[code] 少者优先');
    const snap = describeNode({ ...mk('p', { capacity_free_ratio: 0.5 }), role: 'primary' as const });
    ok(snap.reason.includes('角色：主节点'), 'F-5 explainSelection 理由含角色说明', snap.reason);
  }

  console.log('\n【G】node-cluster 值守方式透传');
  {
    const NOW = Date.parse('2026-12-20T00:00:00Z');
    const view = buildClusterView({
      nodes: [
        ansNode({ node_id: 'me', name: 'me', status: { relay_confirm_mode: 'accept' } }),
        ansNode({ node_id: 'p1', name: 'p1', role: 'primary', status: { relay_confirm_mode: 'full' } }),
        ansNode({ node_id: 'p2', name: 'p2', status: { relay_confirm_mode: 'dirty' } }),
      ],
      localNodeId: 'me', localName: 'me', localRole: 'worker', local: { running: 0, queued: 0 },
      dispatches: [], localTier: 'pro', nowMs: NOW, localRelayConfirmMode: 'full',
    });
    const byId = new Map(view.nodes.map((n) => [n.id, n]));
    eq(byId.get('me')?.relayConfirmMode, 'full', 'G-1 本机行用 localRelayConfirmMode 覆盖');
    eq(byId.get('p1')?.relayConfirmMode, 'full', 'G-2 他机 status 透传 full');
    eq(byId.get('p2')?.relayConfirmMode, null, 'G-3 脏值收窄为 null（不猜）');
    const synth = buildClusterView({
      nodes: [], localNodeId: 'me', localName: 'me', localRole: 'worker', local: { running: 0, queued: 0 },
      dispatches: [], localTier: 'pro', nowMs: NOW, localRelayConfirmMode: 'accept',
    });
    eq(synth.nodes[0]?.relayConfirmMode, 'accept', 'G-4 本机合成行带值守方式');
  }

  console.log('\n【H】角色建议：能力/岗位依据（无则旧输出不变）');
  {
    const base = { online: true, currentRole: 'worker' as const, weight: 5, capacityFreeRatio: 0.8, bottleneck: null, freeSlots: 2, reliability: null };
    const plain = suggestNodeRole(base);
    ok(!plain.reasons.some((r) => r.includes('能力类目') || r.includes('公示岗位')), 'H-1 未给能力/岗位 ⇒ reasons 不出现新段（旧输出不变）');
    const rich = suggestNodeRole({ ...base, capabilities: ['code', 'text'], positions: ['p1', 'p2'] });
    ok(rich.reasons.some((r) => r.includes('能力类目：code / text')) && rich.reasons.some((r) => r.includes('公示岗位 2 个')), 'H-2 有能力/岗位 ⇒ reasons 带依据', JSON.stringify(rich.reasons));
    eq(rich.suggested, plain.suggested, 'H-3 建议角色本身不因展示性依据改变');
  }

  console.log('\n【I】接线静态断言');
  {
    const orch = read('apps/worker-ant-desktop/src/main/core/orchestrator.ts');
    ok(orch.includes('weightScaleFor: (nodeId, category) => policyOf(category)?.weightScale[nodeId]'), 'I-1 orchestrator 传 weightScaleFor');
    ok(orch.includes('role: localRole') && orch.includes("readNodeSetting(db as unknown as NodeSettingDb, NODE_SETTING_KEYS.role)"), 'I-2 orchestrator 本机画像带角色');
    ok(orch.includes('deps.localEnvOf?.()') && orch.includes('if (injected) return injected;'), 'I-3 orchestrator 复用注入环境快照');
    const idx = read('apps/worker-ant-desktop/src/main/index.ts');
    ok(idx.includes('let latestHeartbeatEnv:') && idx.includes('localEnvOf: () => latestHeartbeatEnv') && idx.includes('dataDir,\n        // M4'), 'I-4 main 传 dataDir 给心跳并把 latestEnv 注入编排器');
    const tp = read('apps/worker-ant-desktop/src/main/core/team-plan.ts');
    ok(tp.includes('bottleneck,') && tp.includes('freeSlots,') && tp.includes('capabilities: profile.categories') && tp.includes('positions: profile.positions ?? []'), 'I-5 team-plan 把环境/能力/岗位传入角色建议');
    const probe = read('apps/worker-ant-desktop/src/main/core/node-probe.ts');
    ok(probe.includes("source: 'a2a_agent_card'"), 'I-6 probe 结果标 source=a2a_agent_card');
    const pp = read('apps/worker-ant-desktop/renderer/src/pages/PeersPage.tsx');
    ok(pp.includes('节点能力卡（ANS 台账）') && pp.includes('A2A 门牌') && pp.includes('NODE_RELAY_CONFIRM_LABEL'), 'I-7 PeersPage 能力卡/门牌分开并显示值守方式');
    const an = read('apps/ans-server/src/routes/nodes.ts');
    ok(an.includes('clampNodeWeight(body.weight)') && an.includes('Invalid node weight (must be 0..10)') && an.includes('{ category },'), 'I-8 ANS PATCH 权重校验 + selectTargetNode 传 category');
    const nr = read('apps/ans-server/src/routes/node-ranking.ts');
    ok(nr.includes('rolePreferenceOf(item.role)') && nr.includes('classLoadOfStatus(n.status_json, opts?.category)'), 'I-9 ANS 排序接角色偏好与类目在跑');
  }

  console.log(`\n[rr_zx_20261220_3_s3] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main();
