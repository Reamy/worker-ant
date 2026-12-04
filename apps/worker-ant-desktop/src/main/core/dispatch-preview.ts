/**
 * zx_20261202_1 S3「先算后派」：**派发预演**（方案 §4.2.1 / §4.2.5 / §8.1）。
 *
 * 病根：派发是个黑箱——"为什么派给它 / 为什么不派给我"用户看不到，只能事后从结果倒推。
 *   本模块把 `node-match` 的分数与否决原因**显式化**成一份可读件：Top-3 候选、四维可读分、
 *   固定词表的否决原因、可算的预计等待区间、以及"派谁 + 一句理由"的建议。
 *
 * ⚠ **预演只把 `node-match` 显式化，不是第二套判据**（方案 §8.1 点名要缓解的风险）：
 *   · 分数：`matchNode(profile, req).score` **原样取用**，本文件**没有任何权重/加总**；
 *   · 三面缺口：`capabilityGap(profile, req)` —— 与 `matchNode` 内部同引同一个函数；
 *   · 其余硬否决（离线 / 权重 0 / 余力过低 / 可靠性过低）：复用 `node-match` 导出的
 *     `MIN_FREE_RATIO` / `MIN_RELIABILITY_SAMPLES` / `MIN_SUCCESS_RATE` 重读**同一组条件**，
 *     并保持与 `matchNode` 完全相同的判定次序——因此"预演列出的第 1 条否决"恒等于
 *     "`matchNode` 返回的 `veto`"（rr B2 逐例对账）。
 *   · 预演**不改变**派发结果：派发仍走原链路（`collab-dispatch` 的既有出口）。
 *
 * ⚠ **纯函数、零 IO**：不接 db、不 prepare、不发事件、不改任何入参对象（只读 + 新对象回传）。
 *   时钟可注入（`now`），缺省 `Date.now()`——只为给 `generatedAt` 打戳，不参与任何判据。
 *
 * 三个导出各司其职：
 *   1. `buildDispatchPreview`  —— 纯函数核心：喂画像 + 需求，回预演件；
 *   2. `previewBeforeDispatch` —— 真台账适配：`NodeLedger` + 任务行 → 画像 → 调 1；
 *   3. `resolvePreviewDecision` —— 一键改派/锁本机的**纯判据**（不写库、不派发）。
 */
import { isNodeOnline, type AnsNode } from '@worker-ant/shared-types';
import {
  MIN_FREE_RATIO,
  MIN_RELIABILITY_SAMPLES,
  MIN_SUCCESS_RATE,
  capabilityGap,
  matchNode,
  type CapabilityGap,
  type NodeMatchProfile,
  type NodeReliability,
} from './node-match.js';
import { peerProfileOf } from './capability-dispatch.js';
import { requirementsForTask, type DispatchRequirements } from './task-capability.js';
import type { NodeLedger } from './node-list.js';

// ==================== 1 对外结构 ====================

/**
 * 四维可读分（**只读画像字段**，不做任何加权）：
 *   · `capability` —— 三面（类目/意图/设备品类）是否全部命中；
 *   · `weight`     —— 用户权重原值（1..10 作倍率；≤0 = 不参与协同，原值上屏便于用户核对）；
 *   · `freeRatio`  —— 余力占比（`null` = 未知，不补 0；与 `node-match` 同一口径）；
 *   · `reliability`—— 历史成功率与样本数（`null`/0 = 未测，与 `matchNode` 的"中性 0.5"同一中性）。
 */
export interface DispatchPreviewDims {
  capability: boolean;
  weight: number;
  freeRatio: number | null;
  reliability: { successRate: number | null; samples: number };
}

export interface DispatchPreviewCandidate {
  nodeId: string;
  isLocal: boolean;
  /** 直接来自 `matchNode().score`（有否决时为 0，与 `node-match` 一致）。 */
  score: number;
  dims: DispatchPreviewDims;
  /** 固定词表的人话否决原因（空数组 = 可派）。见 `VETO_TEXT`。 */
  vetoes: string[];
}

/** 预计等待区间（毫秒）；语义＝"到现在 → 可在该节点开始执行"（不含本件自身执行时长）。 */
export interface DispatchPreviewWait {
  minMs: number;
  maxMs: number;
  /** 用了哪几个输入算出来的（可对照核对，不写空话）。 */
  basis: string;
}

export interface DispatchPreviewSuggestion {
  nodeId: string | null;
  reason: string;
}

export interface DispatchPreview {
  taskId?: string;
  generatedAt: string;
  /** Top-N（缺省 3）；按 `score` 降序，同分按"否决少者 → nodeId 字典序"定序（确定、可复跑）。 */
  candidates: DispatchPreviewCandidate[];
  /** 缺输入（如没有 `free_slots`）⇒ **不给**，并在 `expectedWaitNote` 里说清为什么。 */
  expectedWait?: DispatchPreviewWait;
  expectedWaitNote?: string;
  suggestion: DispatchPreviewSuggestion;
  /** 用户选择"锁本机"时为 `true`（建议随之指向本机）。 */
  lockedLocal?: boolean;
}

/** 单台候选节点的预演输入（画像 + 算等待要用的余力/积压/租约）。 */
export interface DispatchPreviewNodeInput {
  profile: NodeMatchProfile;
  /** 空闲槽位（`max(0, machine_limit - running_tasks)`）；`null`/缺省 = 未知 ⇒ 不编等待。 */
  freeSlots?: number | null;
  /** 积压件数（该节点此刻在跑/排队的件数，真源是心跳 `jobs_running`）；缺省按 0。 */
  backlog?: number | null;
  /** 在跑件里最晚的剩余租约（ms）；缺省 = 未知（按 0，不猜）。 */
  leaseRemainingMs?: number | null;
}

export interface BuildDispatchPreviewInput {
  taskId?: string;
  /** 任务能力需求（真源 `requirementsForTask`；调用方洗好再喂）。 */
  requirements: DispatchRequirements;
  nodes: DispatchPreviewNodeInput[];
  /** 时钟注入（只用于 `generatedAt`）。 */
  now?: number;
  /** 直接给 `generatedAt`（优先于 `now`；回归用固定戳）。 */
  generatedAt?: string;
  /** 单件预计耗时（ms），缺省 60_000。 */
  perJobMs?: number;
  /** 取前几名，缺省 3。 */
  topN?: number;
  /** 已锁本机（用户拍板"就在本机跑"）。 */
  lockedLocal?: boolean;
}

// ==================== 2 固定否决词表 ====================

/**
 * 否决原因词表——与 `node-match` 的硬否决**一一对应**（顺序即 `matchNode` 的判定次序）。
 * 文案一经写入就当作**接口**：界面、回执、rr 断言都按它核对，改文案等于改契约。
 * 阈值不手抄：从 `node-match` 的常量派生（`MIN_FREE_RATIO` / `MIN_SUCCESS_RATE`）。
 */
export const VETO_TEXT = {
  offline: '离线',
  weightZero: '权重 0（用户关闭协同）',
  missingCategory: (label: string) => `缺类目:${label}`,
  missingIntent: (id: string) => `缺意图:${id}`,
  missingDevice: (label: string) => `缺设备品类:${label}`,
  freeTooLow: (free: number) => `余力 ${free.toFixed(2)} <${MIN_FREE_RATIO.toFixed(2)}`,
  lowReliability: (successRate: number) => `可靠性 ${successRate.toFixed(2)} <${MIN_SUCCESS_RATE.toFixed(2)}`,
} as const;

/** 一条否决都没命中 ⇒ 该节点此刻可派（与 `matchNode` 返回 `veto === null` 同义，rr B2 对账）。 */
function isVetoFree(c: DispatchPreviewCandidate): boolean {
  return c.vetoes.length === 0;
}

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/**
 * 全量否决清单（人话）。
 *
 * **次序与 `matchNode` 逐条对齐**：
 *   离线 → 权重 0 → 缺类目（按需求顺序）→ 缺意图 → 缺设备品类 → 余力过低 → 可靠性过低。
 * 三面缺口直接取 `capabilityGap()` 的 `missing`（`node-match` 内部同引），
 * 故中文类目名不另写一份（`类目:编码` → `缺类目:编码`，前缀改写而已）。
 */
function collectVetoes(profile: NodeMatchProfile, req: DispatchRequirements, gap: CapabilityGap): string[] {
  const out: string[] = [];
  if (!profile.online) out.push(VETO_TEXT.offline);
  if (Number.isFinite(profile.weight) && profile.weight <= 0) out.push(VETO_TEXT.weightZero);
  // 三面缺口：`gap.missing` 与 `matchNode` 的 matched/missing 同形同序（`类目:x` / `意图:x` / `品类:x`）。
  for (const m of gap.missing) {
    if (m.startsWith('类目:')) out.push(VETO_TEXT.missingCategory(m.slice('类目:'.length)));
    else if (m.startsWith('意图:')) out.push(VETO_TEXT.missingIntent(m.slice('意图:'.length)));
    else if (m.startsWith('品类:')) out.push(VETO_TEXT.missingDevice(m.slice('品类:'.length)));
  }
  // 余力：与 `matchNode` 同常量、同口径（`null` = 未知 ⇒ 按中性 0.5，不否决）。
  const free = profile.freeRatio === null ? 0.5 : clamp01(profile.freeRatio);
  if (free < MIN_FREE_RATIO) out.push(VETO_TEXT.freeTooLow(free));
  // 可靠性：同常量、同样本门槛（样本不足不据此否决——一条失败不该判死）。
  const rel = profile.reliability;
  if (rel && rel.samples >= MIN_RELIABILITY_SAMPLES && rel.successRate < MIN_SUCCESS_RATE) {
    out.push(VETO_TEXT.lowReliability(rel.successRate));
  }
  return out;
}

// ==================== 3 预计等待（展示算术，不参与派发） ====================

/** 单件预计耗时缺省值：60 秒（可被 `perJobMs` 覆盖）。 */
export const DEFAULT_PER_JOB_MS = 60_000;

/**
 * 预算某节点的等待区间。
 *
 * 语义：**从"现在"到"本件可以在该节点开始执行"**（不含本件自身执行时长）。
 * 口径（写死在这里，`basis` 逐项回显，便于用户/回归核账）：
 *   `slots = max(1, floor(free_slots))`、`轮次 = backlog > 0 ? ceil(backlog / slots) : 0`；
 *   先到先得 ⇒ 积压件排在本件之前，空槽先被排队者占走；
 *   `minMs = max(轮次 × perJobMs, 剩余租约)`；`maxMs = minMs + ceil(perJobMs / 2)`（抖动窗口＝半个单件）。
 *
 * **缺输入不编**：`free_slots` 未知 ⇒ 回 `{ note }`，调用方据此把 `expectedWait` 留空。
 */
function expectedWaitOf(
  node: DispatchPreviewNodeInput,
  perJobMs: number,
): { wait: DispatchPreviewWait } | { note: string } {
  const freeSlots = node.freeSlots;
  if (typeof freeSlots !== 'number' || !Number.isFinite(freeSlots)) {
    return { note: '缺少该节点的 free_slots（余力未知）——不编造预计等待，等心跳上报后再算' };
  }
  const slots = Math.max(1, Math.floor(freeSlots));
  const backlog = typeof node.backlog === 'number' && Number.isFinite(node.backlog)
    ? Math.max(0, Math.floor(node.backlog))
    : 0;
  const waves = backlog > 0 ? Math.ceil(backlog / slots) : 0;
  const baseMs = waves * perJobMs;
  const leaseMs = backlog > 0 && typeof node.leaseRemainingMs === 'number' && Number.isFinite(node.leaseRemainingMs)
    ? Math.max(0, node.leaseRemainingMs)
    : 0;
  const minMs = Math.max(baseMs, leaseMs);
  const maxMs = minMs + Math.ceil(perJobMs / 2);
  const basis = [
    `free_slots=${slots}`,
    `积压 ${backlog} 件`,
    `单件预计 ${Math.round(perJobMs / 1000)}s`,
    `轮次 ${waves}`,
    leaseMs > 0 ? `剩余租约 ${Math.round(leaseMs / 1000)}s` : '',
  ].filter(Boolean).join(' · ');
  return { wait: { minMs, maxMs, basis } };
}

// ==================== 4 核心：buildDispatchPreview（纯函数） ====================

/**
 * 生成一份派发预演（**纯函数**：零 IO、零副作用、不改入参）。
 *
 * 只做三件事（方案 §4.2.1 的纪律）：
 *   ① 取 Top-N：按 `matchNode` 的分数排序切片；
 *   ② 把分数拆成四维可读（字段直取画像，不重算）；
 *   ③ 把否决码翻成人话（固定词表 `VETO_TEXT`）。
 */
export function buildDispatchPreview(input: BuildDispatchPreviewInput): DispatchPreview {
  const nowMs = typeof input.now === 'number' && Number.isFinite(input.now) ? input.now : Date.now();
  const generatedAt = input.generatedAt ?? new Date(nowMs).toISOString();
  const perJobMs = typeof input.perJobMs === 'number' && Number.isFinite(input.perJobMs) && input.perJobMs > 0
    ? input.perJobMs
    : DEFAULT_PER_JOB_MS;
  const topN = typeof input.topN === 'number' && Number.isFinite(input.topN) && input.topN > 0
    ? Math.floor(input.topN)
    : 3;
  const req = input.requirements;

  // 逐台算（分数与否决**全部**来自 node-match 的同一把尺；本文件不做任何加总）。
  const scored = input.nodes.map((node) => {
    const result = matchNode(node.profile, req);
    const gap = capabilityGap(node.profile, req);
    const candidate: DispatchPreviewCandidate = {
      nodeId: node.profile.nodeId,
      isLocal: node.profile.isLocal,
      score: result.score,
      dims: {
        capability: gap.missing.length === 0,
        weight: node.profile.weight,
        freeRatio: node.profile.freeRatio,
        reliability: node.profile.reliability
          ? { successRate: node.profile.reliability.successRate, samples: node.profile.reliability.samples }
          : { successRate: null, samples: 0 },
      },
      vetoes: collectVetoes(node.profile, req, gap),
    };
    return { candidate, matchReason: result.reason, matchVeto: result.veto, input: node };
  });

  // 定序：分数降序 → 否决少者优先 → nodeId 字典序（最后一条只为让同分结果确定、可复跑）。
  const ordered = [...scored].sort((a, b) => {
    if (b.candidate.score !== a.candidate.score) return b.candidate.score - a.candidate.score;
    const av = a.candidate.vetoes.length;
    const bv = b.candidate.vetoes.length;
    if (av !== bv) return av - bv;
    return a.candidate.nodeId < b.candidate.nodeId ? -1 : a.candidate.nodeId > b.candidate.nodeId ? 1 : 0;
  });
  const top = ordered.slice(0, topN);
  const candidates = top.map((s) => s.candidate);

  // 建议：第一名可派 ⇒ 派它；第一名被否决 ⇒ **不往下顺延**（顺延等于替用户改判据，越权）。
  const lockedLocal = input.lockedLocal === true;
  let suggestion: DispatchPreviewSuggestion;
  let waitSource: DispatchPreviewNodeInput | null = top[0]?.input ?? null;
  if (lockedLocal) {
    const local = ordered.find((s) => s.candidate.isLocal);
    suggestion = local
      ? {
          nodeId: local.candidate.nodeId,
          reason: `已锁定本机执行（用户选择）`
            + (local.candidate.vetoes.length > 0 ? `｜如实提示：本机存在否决项 ${local.candidate.vetoes.join('、')}` : ''),
        }
      : { nodeId: null, reason: '已锁定本机执行，但本机不在本次预演候选里（台账未含本机）——请检查入网状态' };
    waitSource = local?.input ?? null;
  } else {
    const first = top[0];
    if (!first) {
      suggestion = { nodeId: null, reason: '无可派节点：本次没有任何候选节点（台账为空）' };
      waitSource = null;
    } else if (isVetoFree(first.candidate)) {
      suggestion = {
        nodeId: first.candidate.nodeId,
        reason: `${first.candidate.isLocal ? '本机' : '他机'} ${first.candidate.nodeId} 得分 ${first.candidate.score.toFixed(3)}｜${first.matchReason}`,
      };
    } else {
      suggestion = {
        nodeId: null,
        reason: `无可派节点：${first.candidate.nodeId} 被硬否决（${first.candidate.vetoes.join('、')}）；`
          + '预演不顺延到次优（顺延即替用户改判据），请先修正否决项或改派',
      };
    }
  }

  const preview: DispatchPreview = {
    generatedAt,
    candidates,
    suggestion,
    ...(input.taskId ? { taskId: input.taskId } : {}),
    ...(lockedLocal ? { lockedLocal: true } : {}),
  };

  // 预计等待：只给"建议的那台"算（预演是"派谁 + 等多久"的一问一答；逐台算会把可读件淹没）。
  if (waitSource) {
    const w = expectedWaitOf(waitSource, perJobMs);
    if ('wait' in w) preview.expectedWait = w.wait;
    else preview.expectedWaitNote = w.note;
  } else {
    preview.expectedWaitNote = '没有可评估的候选节点——不编造预计等待';
  }

  return preview;
}

// ==================== 5 真台账适配：previewBeforeDispatch ====================

export interface PreviewBeforeDispatchInput {
  /** 任务行（建单期的 `CreatedTaskInput` 即可满足）。 */
  task: { id: string; title: string; description?: string };
  /** ANS 台账（真机＝`fetchNodes`，回归喂假）；**含本机**时本机也进候选。 */
  ledger: NodeLedger;
  /** 时钟（在线判据与 `generatedAt` 共用）。 */
  now?: number;
  /** 已洗好的能力需求；缺省按 `requirementsForTask` 从标题/描述**规则派生**（与派发同源）。 */
  requirements?: DispatchRequirements;
  /** 已锁本机（岗位/本机"不派出去"等用户意志的汇总，由调用方判定后传入）。 */
  lockedLocal?: boolean;
  /** 出站台账 → 可靠性的注入点；缺省 `null`（未测，按 `matchNode` 的中性口径，不装好坏）。 */
  reliabilityOf?: (nodeId: string) => NodeReliability | null;
  /** 单件预计耗时（ms）；缺省 `DEFAULT_PER_JOB_MS`。 */
  perJobMs?: number;
}

/** 从台账节点的 `status` 快照里取整数（取不到 ⇒ `null`，不补 0）。 */
function intOf(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * 建单路径的真适配：台账 + 任务行 → 画像 → `buildDispatchPreview`。
 *
 * 与真机派发**同源**：
 *   · 对端画像走 `peerProfileOf`（能力卡 / 心跳余力 / 资源面 / 岗位 / 类目忙闲同一套派生）；
 *   · 本机若在台账里也走同一函数（只把 `isLocal` 改写），**不另写一份本机画像**；
 *   · 需求走 `requirementsForTask`（与派发同一派生口）。
 * 本机不在台账里 ⇒ 候选只含他机（如实，不合成一个"想象的本机"）。
 */
export function previewBeforeDispatch(input: PreviewBeforeDispatchInput): DispatchPreview {
  const nowMs = typeof input.now === 'number' && Number.isFinite(input.now) ? input.now : Date.now();
  const req = input.requirements ?? requirementsForTask({
    title: input.task.title,
    description: input.task.description ?? '',
  });
  const localId = String(input.ledger.localNodeId ?? '');
  const nodes: DispatchPreviewNodeInput[] = [];
  for (const node of (input.ledger.nodes ?? []) as AnsNode[]) {
    const nodeId = String(node.node_id ?? '');
    if (!nodeId) continue;
    const status = asRecord(node.status);
    const base = peerProfileOf(node, nowMs, input.reliabilityOf ? input.reliabilityOf(nodeId) : null);
    nodes.push({
      // 本机与他机同引一个画像函数——只把 `isLocal` 按台账的 localNodeId 改写。
      profile: { ...base, isLocal: localId !== '' && nodeId === localId, online: isNodeOnline(node.last_seen_at, nowMs) },
      freeSlots: intOf(status.free_slots),
      backlog: intOf(status.jobs_running),
      // 剩余租约在心跳快照里没有统一字段 ⇒ 缺省未知（不猜），等待区间只由轮次推。
      leaseRemainingMs: null,
    });
  }
  return buildDispatchPreview({
    requirements: req,
    nodes,
    now: nowMs,
    ...(input.lockedLocal !== undefined ? { lockedLocal: input.lockedLocal } : {}),
    ...(input.perJobMs !== undefined ? { perJobMs: input.perJobMs } : {}),
    taskId: input.task.id,
  });
}

// ==================== 6 一键改派 / 锁本机（纯判据） ====================

/** 用户对预演的选择：就这样 / 锁本机 / 改派给某个候选。 */
export type PreviewChoice =
  | { kind: 'accept' }
  | { kind: 'lock-local' }
  | { kind: 'reassign'; nodeId: string };

export interface PreviewDecisionResult {
  ok: boolean;
  /** 目标节点；`null` = 留本机（锁本机）或无法派（`ok=false`）。 */
  targetNodeId: string | null;
  lockedLocal: boolean;
  reason: string;
}

/**
 * 把"用户的选择"翻成"派发该走哪条"——**纯判据**，不写库、不派发。
 *
 * 硬规则（方案 §4.2.5 不变量）：
 *   · 被硬否决的节点**不得**被改派过去（权重 0 无任何路径可绕过）；
 *   · 改派只能落在本次预演的候选里（候选外＝没有依据，宁可拒绝也不猜）；
 *   · 锁本机 ⇒ `targetNodeId = null`（调用方**不传** `targetNodeId`，即"不派出去"）。
 *
 * 调用方拿到结果后：`targetNodeId != null` ⇒ 交给既有 `dispatchCreatedTask({ targetNodeId })`；
 * `lockedLocal` ⇒ 走本地执行（既有链路），不新增派发路。
 */
export function resolvePreviewDecision(preview: DispatchPreview, choice: PreviewChoice): PreviewDecisionResult {
  if (choice.kind === 'lock-local') {
    const local = preview.candidates.find((c) => c.isLocal);
    if (!local) {
      return { ok: false, targetNodeId: null, lockedLocal: true, reason: '锁本机失败：本机不在本次预演候选里（台账未含本机）' };
    }
    return {
      ok: true,
      targetNodeId: null,
      lockedLocal: true,
      reason: `已锁定本机执行（${local.nodeId}）`
        + (local.vetoes.length > 0 ? `；注意：本机存在否决项 ${local.vetoes.join('、')}` : ''),
    };
  }
  if (choice.kind === 'reassign') {
    const target = preview.candidates.find((c) => c.nodeId === choice.nodeId);
    if (!target) {
      return { ok: false, targetNodeId: null, lockedLocal: false, reason: `改派失败：${choice.nodeId} 不在本次预演候选中（无依据，不猜）` };
    }
    if (target.vetoes.length > 0) {
      return { ok: false, targetNodeId: null, lockedLocal: false, reason: `改派失败：${choice.nodeId} 被硬否决（${target.vetoes.join('、')}）` };
    }
    const rank = preview.candidates.findIndex((c) => c.nodeId === choice.nodeId) + 1;
    return { ok: true, targetNodeId: target.nodeId, lockedLocal: false, reason: `已改派到 ${target.nodeId}（预演第 ${rank} 名，得分 ${target.score.toFixed(3)}）` };
  }
  // accept：照预演建议走
  const id = preview.suggestion.nodeId;
  if (!id) {
    return { ok: false, targetNodeId: null, lockedLocal: preview.lockedLocal === true, reason: `无目标可确认：${preview.suggestion.reason}` };
  }
  return { ok: true, targetNodeId: id, lockedLocal: preview.lockedLocal === true, reason: `按预演执行：${preview.suggestion.reason}` };
}
