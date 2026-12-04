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

/** 单次探测的超时（与发现同一档：3 秒——超过这个时间，人已经在等）。 */
export const PROBE_TIMEOUT_MS = 3000;
/** 单次探测的响应体上限（64KB：一张门牌远小于它，超了就是不对的东西）。 */
export const PROBE_MAX_BODY_BYTES = 64 * 1024;
/** 同一地址的结果缓存存活期：5 分钟内二次点击复用，不重复请求对端。 */
export const PROBE_CACHE_TTL_MS = 5 * 60_000;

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
 * `probeNodeCard({ address }, opts?)`：对给定地址做**一次**只读拉卡。
 *
 * 成功 ⇒ `{ ok:true, card, cardUrl, endpoint }`；失败 ⇒ `{ ok:false, reason }`。
 * 同一 `endpoint` 在 `PROBE_CACHE_TTL_MS` 内重复调用直接复用缓存（含失败结果——避免连点轰炸对端），
 * 并标 `fromCache:true`。
 */
export async function probeNodeCard(
  input: { address?: unknown },
  opts: ProbeOpts = {},
): Promise<NodeProbeResult> {
  const raw = typeof input?.address === 'string' ? input.address.trim() : '';
  if (!raw) {
    return {
      ok: false,
      reason: '未提供对端地址——环境卡不含主机地址，请从「发现」或手填地址再问',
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
