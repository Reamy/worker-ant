/**
 * zx_20261130_2 S7（M3 · 批三）「问」：**按需拉卡**——点一下，主动问对端「你现在能干什么」。
 *
 * 与既有两块的分工（刻意不合并）：
 *   · `agent-discovery.ts`：**发现新人**（按 A2A 门牌找门外有谁），结果进「待接入」列表；
 *   · `node-list.ts` / `nodes:*`：读 **ANS 台账**（集群里谁在线、心跳上送的能力卡快照）；
 *   · 本模块：对**已知地址的对端**做**一次**只读探测，取它**此刻**的能力卡。语义是「问一句」，
 *     不是「取活」（`node-request-*` 是拉待办队列，语义不合，故不复用——已登记）。
 *
 * 为什么需要地址：台账 `AnsNode` 只有心跳上送的能力卡快照与环境快照（`status`），**不含主机地址**
 * （已知缺口，如实登记）。所以本模块的入参是调用方给出的 `address`——**不虚构默认地址**。
 * zx_20261217_4 S2「免手填」: `ans_nodes.reach_addr` 已随心跳上送（S1）并由 `GET /api/v1/nodes` 原样返回，
 *   故 `address` 缺省且给了 `nodeId` 时，可按 `nodeId` 从**同一份集群台账**取该节点的 `reach_addr` 当探测地址
 *   （`reachAddrOfLedger` + `probeNodeCardFromLedger`；台账取数口仍只有 `fetchNodes` 一处，不新开第二条）。
 *   取不到 ⇒ 如实回 `PROBE_NO_ADDRESS_REASON` 且**一次请求都不发**——不猜地址、不试默认端口。
 *
 * 复刻 `agent-discovery.ts` 的四条安全边界（不新开网络栈）：
 *   ① **只认私网**：字面 IP 由 `parseProbeTarget` 拦；域名由真 IO 的 DNS 解析结果再判一次；
 *   ② **有界**：`PROBE_TIMEOUT_MS` 超时、`PROBE_MAX_BODY_BYTES` 体积上限，超限即断；
 *   ③ **不跟随重定向**：真 IO（`defaultAgentDiscoveryIo`）对 3xx 一律如实拒绝；
 *   ④ **发现 ≠ 授权**：探测结果**不落库、不建配对、不发凭据**，只回给调用方展示。
 *
 * **单次点击单次请求 + 5 分钟缓存**（`PROBE_CACHE_TTL_MS`）：不轮询、不对同一地址连点轰炸对端。
 * ⚠ 零 electron / 零写库；真网络只在 `defaultAgentDiscoveryIo()` 里惰性发生，rr 注入假 IO 时零出网。
 */
import { isIP } from 'node:net';
import {
  defaultAgentDiscoveryIo,
  parseProbeTarget,
  type AgentDiscoveryIo,
  type DiscoveredAgentCard,
} from './agent-discovery.js';
import { isPrivateAddress } from './inbound-gate.js';
import type { AnsNode } from '@worker-ant/shared-types';

/** 单次探测的超时（与发现同一档：3 秒——超过这个时间，人已经在等）。 */
export const PROBE_TIMEOUT_MS = 3000;
/** 单次探测的响应体上限（64KB：一张门牌远小于它，超了就是不对的东西）。 */
export const PROBE_MAX_BODY_BYTES = 64 * 1024;
/** 同一地址的结果缓存存活期：5 分钟内二次点击复用，不重复请求对端。 */
export const PROBE_CACHE_TTL_MS = 5 * 60_000;
/**
 * zx_20261217_4 S2「免手填」：按 `nodeId` 从台账取址、取不到时的如实拒绝。
 * 「该节点未共享可达地址」——不猜地址、不试默认端口、**不发任何请求**。
 */
export const PROBE_NO_ADDRESS_REASON = '未提供对端地址——该节点未共享可达地址';
/** 既没给 `address` 也没给 `nodeId`（纯手填路径）时的既有文案——zx_20261130_2 S7 原句，保持不变。 */
export const PROBE_NO_ADDRESS_MANUAL_REASON = '未提供对端地址——环境卡不含主机地址，请从「发现」或手填地址再问';

/** 探测结果：`ok:false` 一律带 `reason`（不返回空壳卡——「没问到」不等于「什么都不会」）。 */
export interface NodeProbeResult {
  ok: boolean;
  card?: DiscoveredAgentCard;
  /** 命中的门牌完整地址（两跳中的哪一跳，如实可查）。 */
  cardUrl?: string;
  /** `scheme://host[:port]`（稳定形态，与待接入列表同口径）。 */
  endpoint?: string;
  reason?: string;
  /** 来自缓存（5 分钟内已问过）——界面据此可标「刚问过」。 */
  fromCache?: boolean;
  /** zx_20261220_3 S3：卡片来源——按需探测取的是 A2A 门牌（非 ANS 台账里的节点能力卡）。 */
  source?: 'a2a_agent_card';
}

interface CacheEntry {
  at: number;
  result: NodeProbeResult;
}

/** 模块级缓存（进程内；不落库——「此刻能干什么」不该变成账本）。 */
const probeCache = new Map<string, CacheEntry>();

/** 仅供受控回归清场（模块级内存态）。 */
export function __resetProbeCacheForTest(): void {
  probeCache.clear();
}

export interface ProbeOpts {
  io?: AgentDiscoveryIo;
  /** 固定「现在」（受控回归用，避免依赖真实时钟）。 */
  nowMs?: number;
}

function stripBrackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

/**
 * 二次围栏（纵深防御）：对已解析的 `endpoint` 再验一次「字面 IP 必须是私网」。
 *
 * `parseProbeTarget` 已经拦过一次；这里再验一次，因为「只探私网」是**本模块**对外承诺的安全边界，
 * 不能只依赖上游调用顺序（将来谁单独复用本模块，围栏也必须在）。域名不在这一步判——由真 IO 的
 * DNS 解析结果再判（`defaultAgentDiscoveryIo` 的 `privateLookup`），此处如实放行、不假装已判。
 */
function isPrivateEndpoint(endpoint: string): boolean {
  try {
    const host = stripBrackets(new URL(endpoint).hostname).toLowerCase();
    if (isIP(host) === 0) return true;
    return isPrivateAddress(host);
  } catch {
    return false;
  }
}

/**
 * `probeNodeCard({ address, nodeId }, opts?)`：对给定地址做**一次**只读拉卡。
 *
 * 成功 ⇒ `{ ok:true, card, cardUrl, endpoint }`；失败 ⇒ `{ ok:false, reason }`。
 * 同一 `endpoint` 在 `PROBE_CACHE_TTL_MS` 内重复调用直接复用缓存（含失败结果——避免连点轰炸对端），
 * 并标 `fromCache:true`。
 *
 * zx_20261217_4 S2：入参增 `nodeId?`（按需拉卡免手填的调用形态）。`address` 缺省时**不发请求**：
 *   · 给了 `nodeId`（应从台账取址却没取到）⇒ `PROBE_NO_ADDRESS_REASON`（该节点未共享可达地址）；
 *   · 连 `nodeId` 也没给（纯手填路径）⇒ 既有那句（请从「发现」或手填地址再问）。
 *   地址解析由调用方（`probeNodeCardFromLedger` / IPC 层）先做——本函数只认**已取到的 address**。
 */
export async function probeNodeCard(
  input: { address?: unknown; nodeId?: unknown },
  opts: ProbeOpts = {},
): Promise<NodeProbeResult> {
  const raw = typeof input?.address === 'string' ? input.address.trim() : '';
  const nodeId = typeof input?.nodeId === 'string' ? input.nodeId.trim() : '';
  if (!raw) {
    return {
      ok: false,
      reason: nodeId ? PROBE_NO_ADDRESS_REASON : PROBE_NO_ADDRESS_MANUAL_REASON,
    };
  }
  // 私网围栏在这一步就生效（公网字面 IP / 非 http(s) / 带账号密码一律拒）。
  const target = parseProbeTarget(raw);
  if (!target.ok) return { ok: false, reason: target.reason };
  if (!isPrivateEndpoint(target.endpoint)) {
    return { ok: false, reason: `只允许私网地址（${target.endpoint} 不是私网）——不探公网、不扫网段` };
  }

  const nowMs = opts.nowMs ?? Date.now();
  const cached = probeCache.get(target.endpoint);
  if (cached && nowMs - cached.at < PROBE_CACHE_TTL_MS) {
    return { ...cached.result, fromCache: true };
  }

  const io = opts.io ?? defaultAgentDiscoveryIo();
  const attempts: Array<{ url: string; reason: string }> = [];
  for (const candidate of target.candidates) {
    let probed;
    try {
      probed = await io.probe(new URL(candidate), {
        timeoutMs: PROBE_TIMEOUT_MS,
        maxBytes: PROBE_MAX_BODY_BYTES,
      });
    } catch (e) {
      attempts.push({ url: candidate, reason: (e as Error)?.message || String(e) });
      continue;
    }
    if (!probed.ok || !probed.card) {
      attempts.push({ url: candidate, reason: probed.reason || '未取到卡片' });
      continue;
    }
    const result: NodeProbeResult = {
      ok: true,
      card: probed.card,
      cardUrl: probed.cardUrl ?? candidate,
      endpoint: target.endpoint,
      source: 'a2a_agent_card',
    };
    probeCache.set(target.endpoint, { at: nowMs, result });
    return result;
  }

  const failed: NodeProbeResult = {
    ok: false,
    endpoint: target.endpoint,
    reason: `未取到能力卡：${attempts.map((a) => `${a.url} → ${a.reason}`).join('；')}`,
  };
  probeCache.set(target.endpoint, { at: nowMs, result: failed });
  return failed;
}

/**
 * zx_20261217_4 S2「免手填」：从**同一份集群台账**（`GET /api/v1/nodes` 的 `data`）里取某节点的可达地址。
 *
 * 纯函数（不触网、不读库）——调用方把 `fetchNodes` 取到的 `nodes` 原样递进来（全仓唯一的台账取数口）。
 * `reach_addr` 缺字段 / `null` / 空串 / 只有空白 ⇒ `null`（不知道就说不知道；不补空串、不猜地址）。
 */
export function reachAddrOfLedger(nodes: readonly AnsNode[], nodeId: string): string | null {
  const id = String(nodeId ?? '').trim();
  if (!id) return null;
  const row = nodes.find((n) => n.node_id === id);
  const raw = typeof row?.reach_addr === 'string' ? row.reach_addr.trim() : '';
  return raw || null;
}

/** `nodes:probeCapability` 的入参形状（与 IPC / preload 同形）。 */
export interface ProbeCapabilityInput {
  address?: unknown;
  nodeId?: unknown;
}

/**
 * zx_20261217_4 S2「免手填」：`nodes:probeCapability` 的**取址 + 探测**（electron-free——IPC 与受控回归共用
 * 同一份实现，不在 rr 里另写一份分支）。
 *
 * 取址只两条路（缺一不可，绝不猜）：
 *   ① 调用方给的 `address`（手填兜底）优先——此时**不读台账**；
 *   ② 为空且有 `nodeId` ⇒ 经 `loadLedger` 读**同一份集群台账**（IPC 侧传 `fetchNodes` ⇒ `GET /api/v1/nodes`，
 *      不新开第二条读取路径），取该节点的 `reach_addr` 当探测地址；
 *      台账里没这个节点 / 它未共享地址（`reach_addr` 为 `null`）⇒ 目标地址为空 ⇒ 如实拒。
 * 取不到地址 ⇒ `probeNodeCard` 直接回 `PROBE_NO_ADDRESS_REASON` 且**一次请求都不发**。
 * 四条安全边界（只私网 / 有界 / 不跟随重定向 / 发现≠授权）与 5 分钟缓存仍由 `probeNodeCard` 原样把关——
 * 本函数只做取址与编排，不碰网络。
 */
export async function probeNodeCardFromLedger(
  input: ProbeCapabilityInput,
  deps: {
    /** 读**同一份**集群台账（`GET /api/v1/nodes` 的 `data`）——IPC 侧传 `fetchNodes(...).nodes`。 */
    loadLedger: () => Promise<readonly AnsNode[]> | readonly AnsNode[];
    io?: AgentDiscoveryIo;
    nowMs?: number;
  },
): Promise<NodeProbeResult & { nodeId: string | null }> {
  const address = typeof input?.address === 'string' ? input.address.trim() : '';
  const nodeId = typeof input?.nodeId === 'string' ? input.nodeId.trim() : '';
  let target = address;
  if (!target && nodeId) {
    target = reachAddrOfLedger(await deps.loadLedger(), nodeId) ?? '';
  }
  const result = await probeNodeCard(
    { address: target, nodeId: nodeId || undefined },
    { io: deps.io, nowMs: deps.nowMs },
  );
  return { ...result, nodeId: nodeId || null };
}
