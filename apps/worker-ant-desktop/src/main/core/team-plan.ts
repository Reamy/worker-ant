/**
 * zx_20261204_3 S7「队」：**项目级组队计划**——纯函数，零 IO、零时钟、零写库；rr 可直跑。
 *
 * 病根：已有单任务派发预演（`dispatch-preview.ts`）与单节点角色建议（`node-role-advice.ts`），
 *   但用户仍要一台一台想"谁当主节点、谁多接活、谁该休息"；没有一张**按项目**摊开的团队计划。
 *
 * 三条纪律：
 *   ① **不新造匹配器**：分数/否决一律取 `matchNode`；画像取 `peerProfileOf`；可靠性取
 *      `nodeReliabilityOf`——与派发链路同一把尺。
 *   ② **只建议，不改世界**：本模块不写库、不调 ANS、不派任务；采纳由 IPC 走既有 `nodes:update`。
 *   ③ **不知道就说不知道**：数据不足时 `why` 明写"数据不足"，不硬给角色/权重建议；
 *      权重建议夹在 1..10，**永不建议 0**（0 是用户明确退出协同，不由系统提）。
 */
import { canDispatch, isNodeOnline, type AnsNode, type NodeRole } from '@worker-ant/shared-types';
import { peerProfileOf } from './capability-dispatch.js';
import { nodeReliabilityOf } from './node-cluster.js';
import { matchNode, MIN_FREE_RATIO, MIN_RELIABILITY_SAMPLES, MIN_SUCCESS_RATE } from './node-match.js';
import { suggestNodeRole } from './node-role-advice.js';
import type { NodeDispatchRecord } from './node-dispatch-log.js';
import type { DispatchRequirements } from './task-capability.js';

export interface TeamTaskInput {
  id: string;
  title: string;
  requirements: DispatchRequirements;
}

export interface TeamAssignment {
  taskId: string;
  /** 任务标题（上屏用；计划本身只按 id 判）。 */
  taskTitle: string;
  nodeId: string;
  score: number;
  reason: string;
  alternatives: Array<{ nodeId: string; score: number; veto: string | null }>;
}

export interface TeamRoleChange {
  nodeId: string;
  from: NodeRole;
  to: NodeRole;
  why: string;
  /** 当前调用者是否有权改（worker 只能改自己）。 */
  applicable: boolean;
}

export interface TeamWeightChange {
  nodeId: string;
  from: number;
  to: number;
  why: string;
  applicable: boolean;
}

export interface TeamPlan {
  assignments: TeamAssignment[];
  roleChanges: TeamRoleChange[];
  weightChanges: TeamWeightChange[];
  unassigned: Array<{ taskId: string; reason: string }>;
  warnings: string[];
  generatedAt: string;
}

export interface TeamPlanInput {
  nodes: AnsNode[];
  tasks: TeamTaskInput[];
  localNodeId: string;
  /** 调用者角色（决定「能不能改他机」；与 ANS `canDispatch` 同义）。 */
  requesterRole: NodeRole;
  dispatches: NodeDispatchRecord[];
  nowMs?: number;
}

function numText(v: number | null | undefined): string {
  return typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v * 100)}%` : '未知';
}

/**
 * 权重建议——**保守规则**，只动 1 档，且永不 0：
 *   · 离线/观察者/权重≤0 ⇒ 不提（用户已表态）；
 *   · 成功率有样本且低于阈值，或余力低于下限 ⇒ -1；
 *   · 余力充足且成功率健康 ⇒ +1；
 *   · 其余 ⇒ 不提（数据不足）。
 */
function suggestWeight(
  weight: number,
  online: boolean,
  role: NodeRole,
  freeRatio: number | null,
  reliability: { successRate: number; samples: number } | null,
): { to: number; why: string } | null {
  if (!online || role === 'observer' || !Number.isFinite(weight) || weight <= 0) return null;
  const relHealthy = reliability != null && reliability.samples >= MIN_RELIABILITY_SAMPLES && reliability.successRate >= 0.7;
  const relBad = reliability != null && reliability.samples >= MIN_RELIABILITY_SAMPLES && reliability.successRate < MIN_SUCCESS_RATE;
  if (relBad) return { to: Math.max(1, weight - 1), why: `近 ${reliability!.samples} 单成功率 ${numText(reliability!.successRate)}（低于 ${numText(MIN_SUCCESS_RATE)}）——先少接一点` };
  if (freeRatio != null && freeRatio < MIN_FREE_RATIO) return { to: Math.max(1, weight - 1), why: `余力 ${numText(freeRatio)}（低于 ${numText(MIN_FREE_RATIO)}）——先少接一点` };
  if (relHealthy && freeRatio != null && freeRatio >= 0.5) {
    return { to: Math.min(10, weight + 1), why: `近 ${reliability!.samples} 单成功率 ${numText(reliability!.successRate)}、余力 ${numText(freeRatio)}——可多接一点` };
  }
  return null;
}

/** 造一张团队计划。**永不抛**（单个节点画像失败只跳过并记 warning）。 */
export function buildTeamPlan(input: TeamPlanInput): TeamPlan {
  const nowMs = Number.isFinite(input.nowMs) ? Number(input.nowMs) : Date.now();
  const warnings: string[] = [];
  const assignments: TeamAssignment[] = [];
  const roleChanges: TeamRoleChange[] = [];
  const weightChanges: TeamWeightChange[] = [];
  const unassigned: Array<{ taskId: string; reason: string }> = [];

  const profiles: Array<{ node: AnsNode; profile: ReturnType<typeof peerProfileOf>; reliability: ReturnType<typeof nodeReliabilityOf> }> = [];
  for (const node of input.nodes ?? []) {
    try {
      const reliability = nodeReliabilityOf(input.dispatches ?? [], node.node_id);
      const profile = { ...peerProfileOf(node, nowMs, reliability), isLocal: node.node_id === input.localNodeId };
      // `peerProfileOf` 用 `isNodeOnline` 判在线；这里再按同一判据保底（防调用方改了 now）。
      if (!profile.online) profile.online = isNodeOnline(node.last_seen_at, nowMs);
      profiles.push({ node, profile, reliability });
    } catch (e) {
      warnings.push(`节点 ${node.node_id.slice(0, 8)} 画像失败，已跳过：${(e as Error)?.message || String(e)}`);
    }
  }

  if (profiles.length === 0) warnings.push('没有可用的工蚁节点（未入网或全部离线）');
  if ((input.tasks ?? []).length === 0) warnings.push('本项目暂无可派任务');
  if (input.requesterRole === 'worker') warnings.push('当前节点是工作节点：只能调整自己的角色/权重，他机建议需主节点采纳');

  const canChangePeer = canDispatch({ role: input.requesterRole });

  // ---- 角色 / 权重建议（逐节点） ----
  for (const { node, profile, reliability } of profiles) {
    const applicable = node.node_id === input.localNodeId || canChangePeer;
    const st = node.status && typeof node.status === 'object' ? node.status as Record<string, unknown> : {};
    const basis = st.capacity_basis && typeof st.capacity_basis === 'object' ? st.capacity_basis as Record<string, unknown> : {};
    const bnRaw = basis.bottleneck;
    const bottleneck = bnRaw === 'cpu' || bnRaw === 'mem' || bnRaw === 'slot' || bnRaw === 'disk' ? bnRaw : null;
    const fsRaw = st.free_slots;
    const freeSlots = typeof fsRaw === 'number' && Number.isFinite(fsRaw) && fsRaw >= 0 ? Math.floor(fsRaw) : null;
    const advice = suggestNodeRole({
      online: profile.online,
      currentRole: node.role,
      weight: profile.weight,
      capacityFreeRatio: profile.freeRatio,
      bottleneck,
      freeSlots,
      reliability,
      capabilities: profile.categories,
      positions: profile.positions ?? [],
    });
    if (advice.suggested !== node.role && advice.confidence !== 'low') {
      roleChanges.push({
        nodeId: node.node_id,
        from: node.role,
        to: advice.suggested,
        why: advice.reasons.join('；'),
        applicable,
      });
    }
    const w = suggestWeight(profile.weight, profile.online, node.role, profile.freeRatio, reliability);
    if (w && w.to !== profile.weight) {
      weightChanges.push({
        nodeId: node.node_id,
        from: profile.weight,
        to: w.to,
        why: w.why,
        applicable,
      });
    }
  }

  // ---- 任务分配（逐任务 Top-3；重复分配由用户看表调整，不另造惩罚项） ----
  // 只考虑**可派**节点（与 `isDispatchable` 同义：参与 ∧ 非观察者 ∧ 权重>0），
  // 角色/权重建议仍覆盖全部节点（观察者也可能被建议改回来）。
  const dispatchable = profiles.filter(({ node, profile }) => node.participate && node.role !== 'observer' && profile.weight > 0);
  for (const task of input.tasks ?? []) {
    const scored = dispatchable.map(({ node, profile }) => {
      const r = matchNode(profile, task.requirements);
      return { nodeId: node.node_id, score: r.score, veto: r.veto, reason: r.reason, missing: r.missing };
    });
    const eligible = scored.filter((s) => s.veto == null && s.score > 0).sort((a, b) => b.score - a.score);
    if (eligible.length === 0) {
      const first = scored[0];
      unassigned.push({
        taskId: task.id,
        reason: first
          ? `没有可用节点：${first.veto ?? (first.missing.length > 0 ? `缺 ${first.missing.join('、')}` : first.reason)}`
          : '没有可用节点',
      });
      continue;
    }
    const top = eligible[0]!;
    assignments.push({
      taskId: task.id,
      taskTitle: task.title,
      nodeId: top.nodeId,
      score: Math.round(top.score * 1000) / 1000,
      reason: top.reason,
      alternatives: eligible.slice(1, 3).map((a) => ({ nodeId: a.nodeId, score: Math.round(a.score * 1000) / 1000, veto: a.veto })),
    });
  }

  return {
    assignments,
    roleChanges,
    weightChanges,
    unassigned,
    warnings,
    generatedAt: new Date(nowMs).toISOString(),
  };
}
