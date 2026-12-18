/**
 * zx_20261120_3 M4「积·技」：**岗位可调用技能**的单一真源（DDL + 读写 + 审批注册）。
 *
 * 与 `wa_positions.skills_json` 的分界：
 *   · 四段里的「技能」是**说明书**（注入到岗位块，供模型阅读）；
 *   · 本表的技能是**可调用**的（`list_skills` 可见、`skill` 可执行），按岗位收窄，审批后才注册。
 *
 * 三条纪律：
 *   ① 草案**永不自动批准**、永不自动注入；只有 `draft → approved` 后注册进 `skill-registry` 的岗位表。
 *   ② 只按岗位收窄——未指派岗位的任务看不到任何岗位技能（与今日逐字节一致）。
 *   ③ 本模块零 electron；rr 可直跑（`skill-registry` 只涉及 fs/os，不涉 Electron）。
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { getPosition, type PositionDb } from './positions.js';
import {
  POSITION_SKILL_DESCRIPTION_MAX,
  POSITION_SKILL_NAME_MAX,
  POSITION_SKILL_STATUSES,
  POSITION_SKILL_STEPS_MAX,
  POSITION_SKILL_STEP_MAX,
  type PositionSkill,
  type PositionSkillStatus,
} from './position-skill-meta.js';
import { registerPositionSkill, unregisterPositionSkill } from './skill-registry.js';

/** 表 DDL 单一真源：`database.ts` 与 rr 夹具同引这一份。 */
export const POSITION_SKILLS_DDL = `
  CREATE TABLE IF NOT EXISTS wa_position_skills (
    id TEXT PRIMARY KEY,
    position_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    steps_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'draft',
    source_lesson_id TEXT NOT NULL DEFAULT '',
    use_count INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    approved_at TEXT,
    UNIQUE (position_id, name)
  );
  CREATE INDEX IF NOT EXISTS idx_wa_position_skills_pos_status ON wa_position_skills(position_id, status);
`;

export type PositionSkillResult =
  | { ok: true; skill: PositionSkill }
  | { ok: false; code: 'NOT_FOUND' | 'BAD_INPUT' | 'DUPLICATE' | 'BAD_STATE' | 'INTERNAL'; message: string };

function isStatus(v: unknown): v is PositionSkillStatus {
  return typeof v === 'string' && (POSITION_SKILL_STATUSES as readonly string[]).includes(v);
}

function rowToSkill(raw: Record<string, unknown>): PositionSkill {
  let steps: string[] = [];
  try {
    const parsed = JSON.parse(String(raw.steps_json ?? '[]'));
    if (Array.isArray(parsed)) steps = parsed.filter((s): s is string => typeof s === 'string');
  } catch { /* 坏 JSON ⇒ 空步骤（如实） */ }
  const status = isStatus(raw.status) ? raw.status : 'draft';
  return {
    id: String(raw.id ?? ''),
    positionId: String(raw.position_id ?? ''),
    name: String(raw.name ?? ''),
    description: String(raw.description ?? ''),
    steps,
    status,
    sourceLessonId: String(raw.source_lesson_id ?? ''),
    useCount: Number(raw.use_count ?? 0) || 0,
    lastUsedAt: String(raw.last_used_at ?? ''),
    createdAt: String(raw.created_at ?? ''),
    updatedAt: String(raw.updated_at ?? ''),
    approvedAt: String(raw.approved_at ?? ''),
  };
}

function sanitizeSteps(raw: unknown): { ok: true; steps: string[] } | { ok: false; message: string } {
  if (!Array.isArray(raw)) return { ok: false, message: '步骤必须是数组' };
  const steps: string[] = [];
  for (const v of raw) {
    if (typeof v !== 'string') return { ok: false, message: '步骤的每一项必须是字符串' };
    const t = v.trim();
    if (!t) continue;
    if (t.length > POSITION_SKILL_STEP_MAX) return { ok: false, message: `单步最多 ${POSITION_SKILL_STEP_MAX} 字` };
    steps.push(t);
  }
  if (steps.length === 0) return { ok: false, message: '至少要有一步' };
  if (steps.length > POSITION_SKILL_STEPS_MAX) return { ok: false, message: `步骤最多 ${POSITION_SKILL_STEPS_MAX} 条` };
  return { ok: true, steps };
}

export interface CreatePositionSkillInput {
  positionId: string;
  name: string;
  description?: string;
  steps: string[];
  sourceLessonId?: string;
}

/** 建草案（同岗位同名**任意状态**都算重复——改名或先删旧行）。 */
export function createPositionSkillDraft(db: PositionDb, input: CreatePositionSkillInput): PositionSkillResult {
  const positionId = String(input.positionId ?? '').trim();
  const name = String(input.name ?? '').trim();
  const description = String(input.description ?? '').trim();
  if (!positionId) return { ok: false, code: 'BAD_INPUT', message: '缺少岗位 id' };
  if (!name) return { ok: false, code: 'BAD_INPUT', message: '技能名不能为空' };
  if (name.length > POSITION_SKILL_NAME_MAX) return { ok: false, code: 'BAD_INPUT', message: `技能名最多 ${POSITION_SKILL_NAME_MAX} 字` };
  if (description.length > POSITION_SKILL_DESCRIPTION_MAX) {
    return { ok: false, code: 'BAD_INPUT', message: `说明最多 ${POSITION_SKILL_DESCRIPTION_MAX} 字` };
  }
  if (!getPosition(db, positionId)) return { ok: false, code: 'NOT_FOUND', message: '岗位不存在（可能已删除）' };
  const steps = sanitizeSteps(input.steps);
  if (!steps.ok) return { ok: false, code: 'BAD_INPUT', message: steps.message };
  const exists = db.prepare('SELECT 1 AS n FROM wa_position_skills WHERE position_id = ? AND name = ? LIMIT 1')
    .get(positionId, name) as { n?: number } | undefined;
  if (exists) return { ok: false, code: 'DUPLICATE', message: `该岗位已有同名技能「${name}」` };
  const id = `psk_${randomUUID().slice(0, 8)}`;
  try {
    db.prepare(
      `INSERT INTO wa_position_skills
         (id, position_id, name, description, steps_json, status, source_lesson_id)
       VALUES (?, ?, ?, ?, ?, 'draft', ?)`,
    ).run(id, positionId, name, description, JSON.stringify(steps.steps), String(input.sourceLessonId ?? '').trim());
    const row = db.prepare('SELECT * FROM wa_position_skills WHERE id = ?').get(id) as Record<string, unknown>;
    return { ok: true, skill: rowToSkill(row) };
  } catch (e) {
    return { ok: false, code: 'INTERNAL', message: (e as Error)?.message || String(e) };
  }
}

/**
 * zx_20261218_12 S3「岗·零」：**技能草案拒因的唯一判据**（纯函数，不碰库）。
 *
 * 为什么单独抽出来（维特根斯坦·意义即用法，不写第二把尺）：
 *   · 写路 `ensurePositionSkillDraftFromLesson`（生成草案）；
 *   · 读路 `explainPositionSkillDraftability`（「为什么 wa_position_skills 是 0」的分诊）；
 *   · 批量扫表 `ensurePositionSkillDraftsFromLessons` 的回执 reasons 快照。
 * 三处共用这一份判据与**既有理由字面量**（一字不改，老断言仍成立）：
 *   `not_accepted` / `not_reusable` / `not_promoted_to_skills` / `retired_or_superseded`。
 * 判据顺序与既有 if/else 逐行一致；`null` = 通过（可生成草案）。
 */
export type SkillDraftRejectionReason =
  | 'not_accepted'
  | 'not_reusable'
  | 'not_promoted_to_skills'
  | 'retired_or_superseded';

/** `wa_position_lessons` 判据所需的最小列形（写路 SELECT 与分诊 SELECT 都满足）。 */
export interface SkillDraftLessonRowLike {
  status?: string | null;
  reusable?: number | null;
  promoted_to?: string | null;
  retired_at?: string | null;
  superseded_by?: string | null;
}

/** 判据唯一真源：返回第一条拒因；`null` = 通过（`accepted ∧ reusable ∧ promoted_to='skills' ∧ 未退役/未被替代`）。 */
export function skillDraftRejection(row: SkillDraftLessonRowLike): SkillDraftRejectionReason | null {
  if (row.status !== 'accepted') return 'not_accepted';
  if (!row.reusable) return 'not_reusable';
  if (row.promoted_to !== 'skills') return 'not_promoted_to_skills';
  if (row.retired_at || row.superseded_by) return 'retired_or_superseded';
  return null;
}

/** 经验正文 → 技能名（写路与分诊同一份派生，避免两把尺）。 */
export function skillDraftNameFromContent(text: string): string {
  return String(text ?? '').replace(/[，。；;、,.\s]+/g, ' ').trim().slice(0, Math.min(24, POSITION_SKILL_NAME_MAX)) || '经验技能';
}

/**
 * zx_20261218_12 S3「岗·零」：分诊计数（**键名与 `skillDraftRejection` 同源** + 既有写路拒因）。
 * `already` / `duplicate` / `empty_content` / `other` 保持既有写路语义（不改名）。
 */
export interface SkillDraftabilityReasons {
  not_accepted: number;
  not_reusable: number;
  not_promoted_to_skills: number;
  retired_or_superseded: number;
  already: number;
  duplicate: number;
  empty_content: number;
  other: number;
}

/** 分诊计数键（顺序固定，供界面/断言逐键遍历）。 */
export const SKILL_DRAFTABILITY_REASON_KEYS = [
  'not_accepted', 'not_reusable', 'not_promoted_to_skills', 'retired_or_superseded',
  'already', 'duplicate', 'empty_content', 'other',
] as const satisfies readonly (keyof SkillDraftabilityReasons)[];

function emptySkillDraftabilityReasons(): SkillDraftabilityReasons {
  return {
    not_accepted: 0, not_reusable: 0, not_promoted_to_skills: 0, retired_or_superseded: 0,
    already: 0, duplicate: 0, empty_content: 0, other: 0,
  };
}

/** 只读分诊报告（`readable:false` = 旧库缺表，读不到 ≠ 0：此时 total/eligible/reasons 全 0）。 */
export interface PositionSkillDraftabilityReport {
  readable: boolean;
  total: number;
  eligible: number;
  reasons: SkillDraftabilityReasons;
}

/**
 * zx_20261129_4 乙：**已采纳且晋升为「技能」的经验** ⇒ 幂等生成 `wa_position_skills` 草案。
 *
 * 纪律：
 *   · 只认 `accepted ∧ reusable=1 ∧ promoted_to='skills' ∧ 未退役/未被替代`（与晋升同一把尺，
 *     判据由 `skillDraftRejection` 唯一提供，本函数不再自带 if/else）；
 *   · 以 `source_lesson_id` 去重（一条经验至多一条技能草案）；
 *   · 只产 `draft`——**永不自动批准**（`createPositionSkillDraft` 固定写 draft）。
 */
export function ensurePositionSkillDraftFromLesson(db: PositionDb, lessonId: string): { created: boolean; reason?: string } {
  const id = String(lessonId ?? '').trim();
  if (!id) return { created: false, reason: 'empty_lesson_id' };
  const row = db.prepare(
    `SELECT id, position_id, content, status, reusable, promoted_to, retired_at, superseded_by
     FROM wa_position_lessons WHERE id = ?`,
  ).get(id) as {
    id?: string; position_id?: string; content?: string; status?: string; reusable?: number;
    promoted_to?: string | null; retired_at?: string | null; superseded_by?: string | null;
  } | undefined;
  if (!row) return { created: false, reason: 'lesson_not_found' };
  const rejected = skillDraftRejection(row);
  if (rejected) return { created: false, reason: rejected };
  const exists = db.prepare('SELECT 1 AS n FROM wa_position_skills WHERE source_lesson_id = ? LIMIT 1')
    .get(id) as { n?: number } | undefined;
  if (exists?.n) return { created: false, reason: 'already' };

  const text = String(row.content ?? '').trim();
  if (!text) return { created: false, reason: 'empty_content' };
  const name = skillDraftNameFromContent(text);
  const r = createPositionSkillDraft(db, {
    positionId: String(row.position_id ?? ''),
    name,
    description: text.slice(0, POSITION_SKILL_DESCRIPTION_MAX),
    steps: [text],
    sourceLessonId: id,
  });
  if (r.ok) return { created: true };
  if (r.code === 'DUPLICATE') return { created: false, reason: 'duplicate' };
  return { created: false, reason: r.code };
}

/**
 * zx_20261218_12 S3「岗·零」：**只读分诊**——「为什么 `wa_position_skills` 是 0」。
 *
 * 纪律：与写路**同一把尺**（`skillDraftRejection` + 既有 `already` / `empty_content` / `duplicate` 语义与顺序），
 * `duplicate` 只读判定（同名技能已存在）不写库；每行经验恰好落一格；不抛异常。
 * 旧库缺 `wa_position_lessons` 或 `wa_position_skills` 表 ⇒ `readable:false` + 全 0（读不到 ≠ 0）。
 */
export function explainPositionSkillDraftability(db: PositionDb): PositionSkillDraftabilityReport {
  const reasons = emptySkillDraftabilityReasons();
  const unreadable = (): PositionSkillDraftabilityReport => ({ readable: false, total: 0, eligible: 0, reasons });

  type Row = SkillDraftLessonRowLike & { id?: string; position_id?: string; content?: string };
  let rows: Row[];
  try {
    rows = db.prepare(
      `SELECT id, position_id, content, status, reusable, promoted_to, retired_at, superseded_by
       FROM wa_position_lessons`,
    ).all() as Row[];
  } catch { return unreadable(); }
  // 技能表读不到 ⇒ already / duplicate / eligible 都无法判定：如实 readable:false（不编 0 冒充已统计）。
  try {
    db.prepare('SELECT 1 AS n FROM wa_position_skills LIMIT 1').get();
  } catch { return unreadable(); }

  let eligible = 0;
  for (const row of rows) {
    const rejected = skillDraftRejection(row);
    if (rejected) { reasons[rejected] += 1; continue; }
    const id = String(row.id ?? '').trim();
    const already = id
      ? (db.prepare('SELECT 1 AS n FROM wa_position_skills WHERE source_lesson_id = ? LIMIT 1').get(id) as { n?: number } | undefined)?.n
      : 0;
    if (already) { reasons.already += 1; continue; }
    const text = String(row.content ?? '').trim();
    if (!text) { reasons.empty_content += 1; continue; }
    const positionId = String(row.position_id ?? '').trim();
    // 与 `createPositionSkillDraft` 的前置校验同序：缺岗位 / 单步超长 ⇒ BAD_INPUT ⇒ other（如实归「其他」）。
    if (!positionId || text.length > POSITION_SKILL_STEP_MAX) { reasons.other += 1; continue; }
    const name = skillDraftNameFromContent(text);
    const dup = db.prepare('SELECT 1 AS n FROM wa_position_skills WHERE position_id = ? AND name = ? LIMIT 1')
      .get(positionId, name) as { n?: number } | undefined;
    if (dup) { reasons.duplicate += 1; continue; }
    eligible += 1;
  }
  return { readable: true, total: rows.length, eligible, reasons };
}

/**
 * 扫全表：把所有「已采纳 + 已晋升为技能」的经验补成草案（幂等；晋升后调用一次即可）。
 *
 * zx_20261218_12 S3：返回值增量加 `reasons`（写后只读分诊快照，与 `explainPositionSkillDraftability`
 * 同一份形状与判据）——既有 `{ created, skipped }` 字段与语义一字不动。
 */
export function ensurePositionSkillDraftsFromLessons(
  db: PositionDb,
): { created: number; skipped: number; reasons: SkillDraftabilityReasons } {
  const rows = db.prepare(
    `SELECT id FROM wa_position_lessons
     WHERE status = 'accepted' AND reusable = 1 AND promoted_to = 'skills'
       AND retired_at IS NULL AND superseded_by IS NULL`,
  ).all() as Array<{ id?: string }>;
  let created = 0;
  let skipped = 0;
  for (const r of rows) {
    const id = String(r.id ?? '');
    if (!id) continue;
    if (ensurePositionSkillDraftFromLesson(db, id).created) created += 1;
    else skipped += 1;
  }
  return { created, skipped, reasons: explainPositionSkillDraftability(db).reasons };
}

export function listPositionSkills(db: PositionDb, positionId: string, status?: PositionSkillStatus): PositionSkill[] {
  const pid = String(positionId ?? '').trim();
  if (!pid) return [];
  try {
    const rows = status
      ? db.prepare('SELECT * FROM wa_position_skills WHERE position_id = ? AND status = ? ORDER BY created_at DESC').all(pid, status)
      : db.prepare('SELECT * FROM wa_position_skills WHERE position_id = ? ORDER BY created_at DESC').all(pid);
    return (rows as Array<Record<string, unknown>>).map(rowToSkill);
  } catch { return []; } // 旧库/裸夹具无此表 ⇒ 空（读不到不等于“没有技能”）
}

export function getPositionSkill(db: PositionDb, id: string): PositionSkill | null {
  const row = db.prepare('SELECT * FROM wa_position_skills WHERE id = ?').get(String(id ?? '').trim()) as Record<string, unknown> | undefined;
  return row ? rowToSkill(row) : null;
}

/** 审批：只允许 `draft → approved/rejected`；批准后注册进岗位作用域注册表。 */
export function decidePositionSkill(
  db: PositionDb,
  id: string,
  decision: 'approved' | 'rejected',
  nowIso = new Date().toISOString(),
): PositionSkillResult {
  const skill = getPositionSkill(db, id);
  if (!skill) return { ok: false, code: 'NOT_FOUND', message: '技能不存在（可能已删除）' };
  if (skill.status !== 'draft') return { ok: false, code: 'BAD_STATE', message: '只有待审批技能才能决定（已批准/已拒绝不回到草案）' };
  try {
    db.prepare('UPDATE wa_position_skills SET status = ?, approved_at = ?, updated_at = ? WHERE id = ?')
      .run(decision, decision === 'approved' ? nowIso : null, nowIso, skill.id);
    if (decision === 'approved') {
      registerPositionSkill(skill.positionId, {
        name: skill.name,
        description: skill.description,
        category: 'position',
        content: skill.steps.join('\n'),
      });
    } else {
      unregisterPositionSkill(skill.positionId, skill.name);
    }
    const after = getPositionSkill(db, skill.id);
    return after ? { ok: true, skill: after } : { ok: false, code: 'INTERNAL', message: '审批后读不回来' };
  } catch (e) {
    return { ok: false, code: 'INTERNAL', message: (e as Error)?.message || String(e) };
  }
}

/** 记一次真调用（`skill` 工具命中岗位技能后）；按 id 或 名称 都可。 */
export function recordPositionSkillUse(db: PositionDb, idOrName: { id?: string; positionId?: string; name?: string }, nowIso = new Date().toISOString()): boolean {
  try {
    if (idOrName.id) {
      const r = db.prepare('UPDATE wa_position_skills SET use_count = use_count + 1, last_used_at = ? WHERE id = ?').run(nowIso, idOrName.id);
      return (r.changes ?? 0) > 0;
    }
    if (idOrName.positionId && idOrName.name) {
      const r = db.prepare('UPDATE wa_position_skills SET use_count = use_count + 1, last_used_at = ? WHERE position_id = ? AND name = ?')
        .run(nowIso, idOrName.positionId, idOrName.name);
      return (r.changes ?? 0) > 0;
    }
    return false;
  } catch { return false; }
}

/** 启动加载：把所有 approved 技能注册进进程级岗位注册表。 */
export function loadApprovedPositionSkills(db: Database.Database): number {
  try {
    const rows = db.prepare("SELECT * FROM wa_position_skills WHERE status = 'approved'").all() as Array<Record<string, unknown>>;
    let n = 0;
    for (const r of rows) {
      const s = rowToSkill(r);
      registerPositionSkill(s.positionId, {
        name: s.name,
        description: s.description,
        category: 'position',
        content: s.steps.join('\n'),
      });
      n++;
    }
    return n;
  } catch { return 0; }
}

/** 注入块用：该岗位 approved 技能名（最多 40 个，足够覆盖上限；不读步骤正文）。 */
export function approvedPositionSkillNames(db: PositionDb, positionId: string): string[] {
  try {
    const rows = db.prepare("SELECT name FROM wa_position_skills WHERE position_id = ? AND status = 'approved' ORDER BY name LIMIT 40")
      .all(String(positionId ?? '').trim()) as Array<{ name?: unknown }>;
    return rows.map((r) => String(r.name ?? '')).filter(Boolean);
  } catch { return []; }
}
