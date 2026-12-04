/**
 * zx_20261129_4 乙「岗」：**确定性"做法"记忆**的生产者（零 LLM）。
 *
 * 病根（本轮基线）：程序记忆（`memory_type='procedural'`）此前**只由 Agent 工具或后台 LLM 回顾写入**，
 *   没有确定性生产者 ⇒ 既有技能蒸馏（`extractProceduralSkills` 要求 procedural 且 `success_count>=3`）
 *   长期没有候选 ⇒ `wa_position_skills` 0 条、"岗位为中心"的知识积累空转。
 *
 * 口径（道德经·为道日损 / 王阳明·知行合一 / 庄子·不预设）：
 *   · **准入复用一处真源**：能不能沉淀只问 `buildPositionLessonCandidate`（完成 ∧ 带岗 ∧ 验收通过 ∧ 有人话摘要/复盘），
 *     本模块**不另写第二份**"够不够格"的判断；
 *   · **零 LLM**：内容来自复盘/摘要，原样取用，不加工、不编造；
 *   · **一任务一笔**：`task_id` 已有一条确定性 procedural 即不再写；同岗同内容（fingerprint）再次成功只把 `success_count +1`；
 *   · **写失败不阻断收口**：由调用方 try/catch，这里只回结局。
 *
 * ⚠ 零 electron / 零网络；只引 `positions` 的纯派生与 `node:crypto`，rr 可直跑真实现。
 */
import { createHash, randomUUID } from 'node:crypto';
import { buildPositionLessonCandidate, type PositionDb } from './positions.js';

/** 确定性程序记忆的来源词（与 LLM 回顾写的 procedural 分开，读侧可辨）。 */
export const PROCEDURAL_MEMORY_SOURCE = 'deterministic_closeout';

export type ProceduralMemoryOutcome =
  | { written: 'created' | 'bumped'; memoryId: string; fingerprint: string }
  | { written: 'skipped'; reason: string };

function normalizeForFingerprint(text: string): string {
  return String(text ?? '').trim().replace(/\s+/g, ' ');
}

/** 同岗同内容 → 同一 fingerprint（只归一空白，不降大小写——中文为主，保留原文）。 */
export function proceduralFingerprint(positionId: string, content: string): string {
  return createHash('sha1').update(`${positionId}\u0000${normalizeForFingerprint(content)}`).digest('hex');
}

export interface ProceduralMemoryDb extends PositionDb {}

/**
 * 收口时落一条确定性 procedural（或对同 fingerprint 的既有行 `success_count +1`）。
 *
 * 返回 `written:'skipped'` 时 `reason` 用 `buildPositionLessonCandidate` 的既有拒因词
 * （`not_assigned` / `not_completed` / `acceptance_not_passed` / `no_summary` …），调用方据此决定是否告诉人。
 */
export function recordDeterministicProceduralMemory(db: ProceduralMemoryDb, taskId: string): ProceduralMemoryOutcome {
  const id = String(taskId ?? '').trim();
  if (!id) return { written: 'skipped', reason: 'empty_task_id' };
  const built = buildPositionLessonCandidate(db, id);
  if (!built.ok) return { written: 'skipped', reason: built.reason };

  const fingerprint = proceduralFingerprint(built.positionId, built.content);

  // 同一任务至多一笔（两个收口出口可能各调一次）。
  const sameTask = db.prepare(
    `SELECT id FROM wa_memories WHERE task_id = ? AND memory_type = 'procedural' AND source = ? AND deleted_at IS NULL LIMIT 1`,
  ).get(id, PROCEDURAL_MEMORY_SOURCE) as { id?: string } | undefined;
  if (sameTask?.id) return { written: 'skipped', reason: 'already' };

  // 同岗同做法：只累加成功次数，不新增行（技能蒸馏的 `success_count>=3` 才有意义）。
  const sameFingerprint = db.prepare(
    `SELECT id FROM wa_memories
     WHERE project_id = ? AND memory_type = 'procedural' AND source = ? AND deleted_at IS NULL
       AND json_extract(context_json, '$.deterministic_fingerprint') = ?
     LIMIT 1`,
  ).get(built.projectId, PROCEDURAL_MEMORY_SOURCE, fingerprint) as { id?: string } | undefined;
  if (sameFingerprint?.id) {
    db.prepare(
      `UPDATE wa_memories SET success_count = COALESCE(success_count, 0) + 1, updated_at = datetime('now') WHERE id = ?`,
    ).run(sameFingerprint.id);
    return { written: 'bumped', memoryId: sameFingerprint.id, fingerprint };
  }

  const memoryId = randomUUID();
  const context = JSON.stringify({
    deterministic: true,
    deterministic_fingerprint: fingerprint,
    position_id: built.positionId,
    source_task: id,
    // 复用价值：复盘来源标可复用；摘要来源如实标 false（与经验候选同一把尺）。
    reusable_experience: built.reusable ? 1 : 0,
  });
  db.prepare(
    `INSERT INTO wa_memories
       (id, project_id, task_id, content, memory_type, importance, source, reasoning, valence, context_json, updated_at, success_count)
     VALUES (?, ?, ?, ?, 'procedural', 0.6, ?, ?, 'neutral', ?, datetime('now'), 1)`,
  ).run(
    memoryId,
    built.projectId,
    id,
    built.content,
    PROCEDURAL_MEMORY_SOURCE,
    `任务 ${id} 的确定性收口（岗位 ${built.positionId}）`,
    context,
  );
  return { written: 'created', memoryId, fingerprint };
}
