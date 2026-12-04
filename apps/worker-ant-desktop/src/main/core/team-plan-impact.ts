/**
 * zx_20261204_3 S9「队」：组队实绩的**只读聚合**——不写库、不新表。
 *
 * 数据源＝既有跨机派发台账（`NodeDispatchRecord[]`）；采纳次数由调用方给（IPC 在
 * `nodes:teamApply` 成功后用既有 settings 计数）。本模块只做加法，不猜、不补 0：
 *   · 未收口（`pending`）不进成功率分母；
 *   · 已收口样本 < 3 ⇒ 成功率 `null`（一单成功不叫"稳"，与 `node-cluster` 同尺）；
 *   · 耗时只取有 `durationMs` 的收口单，缺数不计入分母。
 */
import type { NodeDispatchRecord } from './node-dispatch-log.js';

/** 样本下限——与 `node-cluster.ts` 的 `MIN_RATE_SAMPLES` 同值（不改两边口径）。 */
const MIN_RATE_SAMPLES = 3;

export interface TeamPlanImpactBucket {
  nodeId: string;
  total: number;
  done: number;
  error: number;
  pending: number;
  cancelled: number;
  /** 已收口样本 < 3 ⇒ `null`；分母 = done + error。 */
  successRate: number | null;
  avgDurationMs: number | null;
}

export interface TeamPlanImpact {
  total: number;
  done: number;
  error: number;
  pending: number;
  cancelled: number;
  successRate: number | null;
  avgDurationMs: number | null;
  byNode: TeamPlanImpactBucket[];
  /** 组队计划被采纳的次数（调用方从 settings 计数读；没有就 0，不编）。 */
  adoptions: number;
}

function rate(done: number, error: number): number | null {
  const settled = done + error;
  return settled >= MIN_RATE_SAMPLES ? Math.round((done / settled) * 10000) / 10000 : null;
}

function avgDuration(records: NodeDispatchRecord[]): number | null {
  const vals = records.map((r) => r.durationMs).filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  if (vals.length === 0) return null;
  return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
}

/** 聚合一批派发记录。坏记录（缺 targetNodeId）归到 `unknown` 桶，不丢。 */
export function teamPlanImpact(dispatches: NodeDispatchRecord[], opts: { adoptions?: number } = {}): TeamPlanImpact {
  const records = Array.isArray(dispatches) ? dispatches : [];
  const byNodeMap = new Map<string, NodeDispatchRecord[]>();
  for (const r of records) {
    const key = typeof r.targetNodeId === 'string' && r.targetNodeId.trim() ? r.targetNodeId.trim() : 'unknown';
    const list = byNodeMap.get(key);
    if (list) list.push(r);
    else byNodeMap.set(key, [r]);
  }

  const bucketOf = (nodeId: string, list: NodeDispatchRecord[]): TeamPlanImpactBucket => {
    const done = list.filter((r) => r.status === 'done').length;
    const error = list.filter((r) => r.status === 'error').length;
    return {
      nodeId,
      total: list.length,
      done,
      error,
      pending: list.filter((r) => r.status === 'pending').length,
      cancelled: list.filter((r) => r.status === 'cancelled').length,
      successRate: rate(done, error),
      avgDurationMs: avgDuration(list),
    };
  };

  const byNode = [...byNodeMap.entries()]
    .map(([nodeId, list]) => bucketOf(nodeId, list))
    .sort((a, b) => b.total - a.total || a.nodeId.localeCompare(b.nodeId));

  const done = records.filter((r) => r.status === 'done').length;
  const error = records.filter((r) => r.status === 'error').length;

  return {
    total: records.length,
    done,
    error,
    pending: records.filter((r) => r.status === 'pending').length,
    cancelled: records.filter((r) => r.status === 'cancelled').length,
    successRate: rate(done, error),
    avgDurationMs: avgDuration(records),
    byNode,
    adoptions: Math.max(0, Math.floor(Number(opts.adoptions) || 0)),
  };
}
