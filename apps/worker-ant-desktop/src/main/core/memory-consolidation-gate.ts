/**
 * zx_20261204_1 S2「闸」: 记忆巩固作业的**空转闸**（纯判据 + 低成本计数）。
 *
 * 病根：`consolidate-memories` 每小时固定跑一轮；多数 Phase 的候选为空时本就不调 LLM，
 *   但「项目知识全景」此前是无条件调用（S1 已加输入指纹，S6 已整体退役）。本模块把「本轮到底有没有活」
 *   收成一份判据：五类候选计数全为 0 ⇒ 跳过 LLM 密集 Phase，只留非 LLM 卫生。
 *
 * ⚠ 间隔重复（时间驱动）、再巩固（候选对驱动）**不并入**本闸：
 *   它们各有自己的到期/候选判据，且失败需要下一轮重试；本闸只挡「可证明无事可做」的五类
 *   （辩证扬弃 / 情景→语义 / 程序→技能 / 缘起条件 / 自我设限信念）。
 *   `panoramaMissing` 仅保留作**诊断计数**；zx_20261204_2 S6 起 panorama 已退役，不再参与开闸。
 *
 * ⚠ 谓词常量与各 Phase 的取数**同源**（memory-manager / memory-consolidation / jobs 均引用这里），
 *   避免「计数说没有、Phase 却取到」的两套尺。
 */
import type Database from 'better-sqlite3';
import { PANORAMA_TOP_K } from './memory-constants.js';
import { MEM_LIVE_SQL } from './memory-lifecycle.js';

/** 情景→语义抽象候选（success_count≥3 且未标记 abstracted）。 */
export const ABSTRACT_CANDIDATE_WHERE =
  "memory_type = 'episodic' AND success_count >= 3 AND (context_json NOT LIKE '%\"abstracted\":true%')";

/** 程序→技能草案候选（success_count≥3 且未标记 skill_compiled）。 */
export const PROCEDURAL_CANDIDATE_WHERE =
  "memory_type = 'procedural' AND success_count >= 3 AND (context_json NOT LIKE '%\"skill_compiled\":true%')";

/** 记忆缘起条件候选（semantic/procedural，importance 达门槛，尚无 applicability）。 */
export const APPLICABILITY_MIN_IMPORTANCE = 0.6;
export const APPLICABILITY_CANDIDATE_WHERE =
  `memory_type IN ('semantic','procedural') AND importance >= ${APPLICABILITY_MIN_IMPORTANCE} AND (context_json NOT LIKE '%"applicability"%')`;

/** 自我设限信念候选（失败任务且未标记已提取）。 */
export const BELIEF_TASK_WHERE =
  "status = 'failed' AND (context_json NOT LIKE '%\"limiting_belief_extracted\":true%')";

/** 辩证扬弃候选（已打冲突标记且指向对题）。 */
export const CONFLICT_WHERE =
  "context_json LIKE '%\"conflict_flag\":true%' AND context_json LIKE '%\"conflict_with\"%'";

export interface ApplicabilityMark {
  conditions: string[];
  stability: 'stable' | 'volatile';
  extracted_at: string;
  /** 「既无条件也非 volatile」是模型的合法结论——落这个标记，下一轮不再重问。 */
  no_conditions?: true;
}

/** 缘起条件标记（S3）：有无条件都写 applicability，只是无解时多一个 `no_conditions` 标记。 */
export function buildApplicabilityContext(
  conditions: readonly string[],
  stability: 'stable' | 'volatile',
  extractedAt: string,
): ApplicabilityMark {
  const list = [...conditions];
  if (list.length > 0 || stability === 'volatile') {
    return { conditions: list, stability, extracted_at: extractedAt };
  }
  return { conditions: [], stability, extracted_at: extractedAt, no_conditions: true };
}

/** 自我设限信念的「已检查」标记（S3）：找到与否都落，避免同一失败任务每小时重问。 */
export function beliefTaskCheckedPatch(found: boolean, reason?: string): Record<string, unknown> {
  return {
    limiting_belief_extracted: true,
    limiting_belief_found: found,
    ...(reason ? { limiting_belief_checked_reason: reason } : {}),
  };
}

interface BeliefTaskDb {
  prepare(sql: string): { run(...args: unknown[]): unknown };
}

/** 落「已检查」标记（S3）；写不进只导致下一轮重试，不阻断。 */
export function markBeliefTaskChecked(
  db: BeliefTaskDb,
  task: { id: string; context_json: string },
  found: boolean,
  reason?: string,
): void {
  try {
    const tctx = JSON.parse(task.context_json || '{}') as Record<string, unknown>;
    Object.assign(tctx, beliefTaskCheckedPatch(found, reason));
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(tctx), task.id);
  } catch { /* 标记写不进 ⇒ 下一轮重试 */ }
}

export interface ConsolidationWorkCounts {
  conflicts: number;
  abstractionCandidates: number;
  proceduralCandidates: number;
  applicabilityCandidates: number;
  beliefTasks: number;
  panoramaMissing: number;
}

export function noConsolidationWork(): ConsolidationWorkCounts {
  return {
    conflicts: 0,
    abstractionCandidates: 0,
    proceduralCandidates: 0,
    applicabilityCandidates: 0,
    beliefTasks: 0,
    panoramaMissing: 0,
  };
}

/** 前五项任一 > 0 ⇒ 有活（`panoramaMissing` 只作诊断，不参与）；全 0 ⇒ 可跳过 LLM 密集 Phase。 */
export function hasLlmWork(counts: ConsolidationWorkCounts): boolean {
  // zx_20261204_2 S6「损」：panorama 已退役（注入段早已被零 LLM 事实册取代，作业也不再重算）。
  //   缺全景**不再**拉高 LLM 工作；该计数字段保留作诊断，不参与开闸。
  return counts.conflicts > 0
    || counts.abstractionCandidates > 0
    || counts.proceduralCandidates > 0
    || counts.applicabilityCandidates > 0
    || counts.beliefTasks > 0;
}

/**
 * 低成本计数（每轮一次，毫秒级）。`projectIds` 为空 ⇒ 全 0（不猜）。
 * 读库失败如实抛出，由调用方记日志——不静默变 0（那会让闸永远关闭）。
 */
export function countConsolidationWork(db: Database.Database, projectIds: readonly string[]): ConsolidationWorkCounts {
  if (projectIds.length === 0) return noConsolidationWork();
  const ph = projectIds.map(() => '?').join(',');
  const count = (sql: string, ...params: unknown[]): number =>
    Number((db.prepare(sql).get(...params) as { c?: number } | undefined)?.c ?? 0);

  return {
    conflicts: count(
      `SELECT COUNT(*) AS c FROM wa_memories WHERE project_id IN (${ph}) AND ${MEM_LIVE_SQL} AND ${CONFLICT_WHERE}`,
      ...projectIds,
    ),
    abstractionCandidates: count(
      `SELECT COUNT(*) AS c FROM wa_memories WHERE project_id IN (${ph}) AND ${ABSTRACT_CANDIDATE_WHERE}`,
      ...projectIds,
    ),
    proceduralCandidates: count(
      `SELECT COUNT(*) AS c FROM wa_memories WHERE project_id IN (${ph}) AND ${PROCEDURAL_CANDIDATE_WHERE}`,
      ...projectIds,
    ),
    applicabilityCandidates: count(
      `SELECT COUNT(*) AS c FROM wa_memories WHERE project_id IN (${ph}) AND ${APPLICABILITY_CANDIDATE_WHERE}`,
      ...projectIds,
    ),
    beliefTasks: count(
      `SELECT COUNT(*) AS c FROM wa_tasks WHERE project_id IN (${ph}) AND ${BELIEF_TASK_WHERE}`,
      ...projectIds,
    ),
    panoramaMissing: count(
      `SELECT COUNT(*) AS c FROM (
         SELECT project_id FROM wa_memories
         WHERE project_id IN (${ph}) AND memory_type IN ('semantic','procedural','retrospective','negative')
         GROUP BY project_id HAVING COUNT(*) >= ?
       ) cand
       WHERE NOT EXISTS (
         SELECT 1 FROM wa_memories pan WHERE pan.project_id = cand.project_id AND pan.memory_type = 'panorama'
       )`,
      ...projectIds,
      PANORAMA_TOP_K,
    ),
  };
}
