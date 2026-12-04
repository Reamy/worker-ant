/**
 * zx_20261129_3 B1/B3/B4「我」：**用户偏好（第三记忆中心）**的存储真源。
 *
 * 为什么独立成表（而不是继续借住 `wa_memories`）：
 *   - 项目知识以**项目**为中心、岗位经验以**岗位**为中心、用户偏好以**用户**为中心——三者是不同的
 *     "语言游戏"（维特根斯坦）：生命周期、注入时机、审阅方式都不同。混在一张 semantic 记忆表里，
 *     偏好的来源/采纳/停用只能靠约定维持，约定一漂就静默失效（纠正后被白名单漏掉即是一例）。
 *   - 独立表后：`accepted` 才注入、`pending` 是候选、`retired` 是墓碑；迁移幂等、可回滚（旧行不删）。
 *
 * ⚠ 零 electron / 零 LLM；读写只走本模块（`ipc/admin.ipc.ts`、`tools/write.ts`、注入读取同引）。
 */

import { randomUUID } from 'node:crypto';
import { MEM_LIVE_SQL } from './memory-lifecycle.js';

/** 建表真源（`database.ts` 与 rr 夹具同引，防生产建表与夹具漂移）。 */
export const USER_PREFERENCES_DDL = `
  CREATE TABLE IF NOT EXISTS wa_user_preferences (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    content TEXT NOT NULL,
    content_key TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'user_manual',
    status TEXT NOT NULL DEFAULT 'accepted',
    importance REAL DEFAULT 0.5,
    evidence_json TEXT DEFAULT '{}',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    retired_at TEXT,
    UNIQUE(user_id, content_key)
  );
  CREATE INDEX IF NOT EXISTS idx_wa_user_prefs ON wa_user_preferences(user_id, status);
`;

/** 偏好状态：已生效 / 待确认（候选）/ 已停用（墓碑）。 */
export const USER_PREFERENCE_STATUSES = ['accepted', 'pending', 'retired'] as const;
export type UserPreferenceStatus = (typeof USER_PREFERENCE_STATUSES)[number];

/** 来源词表（人话名在渲染层按此映射；新来源须同时进这里与注入白名单判断）。 */
export const USER_PREFERENCE_SOURCES = [
  'user_instruction',
  'user_onboarding',
  'user_manual',
  'user_correction',
  'auto_extract',
] as const;
export type UserPreferenceSource = (typeof USER_PREFERENCE_SOURCES)[number];

/** 注入总字符预算：宁可少而准，不把系统提示塞满（道德经·为道日损）。 */
export const USER_PREFERENCE_MAX_CHARS = 600;

export interface UserPreferenceRow {
  id: string;
  user_id: string;
  content: string;
  content_key: string;
  source: string;
  status: UserPreferenceStatus;
  importance: number;
  evidence_json: string;
  created_at: string;
  updated_at: string;
  retired_at: string | null;
}

export interface UserPreferenceDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all?(...args: unknown[]): unknown[];
    run?(...args: unknown[]): unknown;
  };
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}
function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

/** 归一化：去首尾空白、折叠连续空白（迁移去重与写入口共用同一把尺）。 */
export function normalizePreferenceContent(content: string): string {
  return content.trim().replace(/\s+/g, ' ');
}

/** 去重键：归一化后的正文本身（无哈希碰撞、可直接读；长度上限由写入口收窄）。 */
export function contentKeyOf(content: string): string {
  return normalizePreferenceContent(content).slice(0, 400);
}

function toRow(raw: unknown): UserPreferenceRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  const userId = str(r.user_id);
  const content = str(r.content);
  if (!id || !userId || !content) return null;
  return {
    id,
    user_id: userId,
    content,
    content_key: str(r.content_key),
    source: str(r.source) || 'user_manual',
    status: oneOf(r.status, USER_PREFERENCE_STATUSES, 'accepted'),
    importance: num(r.importance, 0.5),
    evidence_json: str(r.evidence_json) || '{}',
    created_at: str(r.created_at),
    updated_at: str(r.updated_at),
    retired_at: str(r.retired_at) || null,
  };
}

/** 列表：默认不含墓碑；`statuses` 显式给出时按给出者取（空数组 ⇒ 空）。 */
export function listUserPreferences(
  db: UserPreferenceDb,
  userId: string,
  statuses: readonly UserPreferenceStatus[] = ['accepted', 'pending'],
): UserPreferenceRow[] {
  const uid = userId.trim();
  if (!uid || statuses.length === 0) return [];
  try {
    const ph = statuses.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT * FROM wa_user_preferences
          WHERE user_id = ? AND status IN (${ph})
          ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, importance DESC, updated_at DESC`,
      )
      .all?.(uid, ...statuses) ?? [];
    return (rows as unknown[]).map(toRow).filter((r): r is UserPreferenceRow => r !== null);
  } catch {
    return [];
  }
}

export interface CreatePreferenceInput {
  userId: string;
  content: string;
  source?: string;
  importance?: number;
  status?: UserPreferenceStatus;
  evidence?: Record<string, unknown>;
}

export interface CreatePreferenceResult {
  row: UserPreferenceRow | null;
  /** `true` = 本次新建；`false` = 已存在（内容相同），按"显式写入即采纳"规则处理。 */
  created: boolean;
}

/**
 * 写入一条偏好（同一用户 + 同一归一化内容唯一）。
 * 规则：显式写入（用户点"保存"/工具记住）**直接 accepted**；候选扫描传 `status:'pending'`。
 * 若同内容已存在：不新增一行；`pending` 被显式写入时升为 `accepted`（用户的"记住"就是采纳）。
 */
export function createUserPreference(db: UserPreferenceDb, input: CreatePreferenceInput): CreatePreferenceResult {
  const userId = input.userId.trim();
  const content = normalizePreferenceContent(input.content);
  if (!userId || !content) return { row: null, created: false };
  const key = contentKeyOf(content);
  const status: UserPreferenceStatus = input.status ?? 'accepted';
  const source = oneOf(input.source, USER_PREFERENCE_SOURCES, 'user_manual');
  const importance = Math.min(1, Math.max(0, input.importance ?? 0.5));
  const evidence = JSON.stringify(input.evidence ?? {});
  try {
    const existingRaw = db
      .prepare('SELECT * FROM wa_user_preferences WHERE user_id = ? AND content_key = ?')
      .get(userId, key);
    const existing = toRow(existingRaw);
    if (existing) {
      if (existing.status === 'pending' && status === 'accepted') {
        db.prepare(
          `UPDATE wa_user_preferences SET status='accepted', source=?, importance=?, updated_at=datetime('now') WHERE id=?`,
        ).run?.(source, importance, existing.id);
      }
      const refreshed = toRow(db.prepare('SELECT * FROM wa_user_preferences WHERE id = ?').get(existing.id));
      return { row: refreshed, created: false };
    }
    const id = randomUUID();
    db.prepare(
      `INSERT INTO wa_user_preferences (id,user_id,content,content_key,source,status,importance,evidence_json)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run?.(id, userId, content, key, source, status, importance, evidence);
    return { row: toRow(db.prepare('SELECT * FROM wa_user_preferences WHERE id = ?').get(id)), created: true };
  } catch {
    return { row: null, created: false };
  }
}

/** 更新正文/重要度/状态；正文变更会重算去重键（撞键 ⇒ 返回 null，交给调用方如实提示）。 */
export function updateUserPreference(
  db: UserPreferenceDb,
  id: string,
  patch: { content?: string; importance?: number; status?: UserPreferenceStatus; source?: string },
): UserPreferenceRow | null {
  try {
    const sets: string[] = [];
    const args: unknown[] = [];
    if (typeof patch.content === 'string') {
      const content = normalizePreferenceContent(patch.content);
      if (!content) return null;
      sets.push('content = ?', 'content_key = ?');
      args.push(content, contentKeyOf(content));
    }
    if (typeof patch.importance === 'number' && Number.isFinite(patch.importance)) {
      sets.push('importance = ?');
      args.push(Math.min(1, Math.max(0, patch.importance)));
    }
    if (patch.status !== undefined) {
      sets.push('status = ?');
      args.push(oneOf(patch.status, USER_PREFERENCE_STATUSES, 'accepted'));
      sets.push('retired_at = CASE WHEN ? = \'retired\' THEN datetime(\'now\') ELSE NULL END');
      args.push(patch.status);
    }
    if (patch.source !== undefined) {
      sets.push('source = ?');
      args.push(oneOf(patch.source, USER_PREFERENCE_SOURCES, 'user_manual'));
    }
    if (sets.length === 0) return toRow(db.prepare('SELECT * FROM wa_user_preferences WHERE id = ?').get(id));
    sets.push("updated_at = datetime('now')");
    args.push(id);
    db.prepare(`UPDATE wa_user_preferences SET ${sets.join(', ')} WHERE id = ?`).run?.(...args);
    return toRow(db.prepare('SELECT * FROM wa_user_preferences WHERE id = ?').get(id));
  } catch {
    return null;
  }
}

/** 停用（墓碑，不物理删——可回滚）。 */
export function retireUserPreference(db: UserPreferenceDb, id: string): boolean {
  return updateUserPreference(db, id, { status: 'retired' }) !== null;
}

/* ── 注入读取 ─────────────────────────────────────────────────────────────── */

export interface InjectedPreference {
  id: string;
  content: string;
  chars: number;
}

/**
 * 取注入用偏好：只取 `accepted`，按 importance 降序；总长超预算时**整条跳过**（不截半句）。
 * 返回条目与总字符数——注入账逐条记 `ref_id`，UI 可显示"当前 N 条 / 约 X 字"。
 */
export function readInjectionPreferences(
  db: UserPreferenceDb,
  userId: string,
  maxChars: number = USER_PREFERENCE_MAX_CHARS,
): { items: InjectedPreference[]; chars: number } {
  const rows = listUserPreferences(db, userId, ['accepted']);
  const items: InjectedPreference[] = [];
  let used = 0;
  for (const row of rows) {
    const cost = row.content.length;
    if (used + cost > maxChars) continue;
    items.push({ id: row.id, content: row.content, chars: cost });
    used += cost;
  }
  return { items, chars: used };
}

/* ── 迁移（旧 semantic 行 → 新表；幂等、不删旧行）──────────────────────── */

export interface PreferenceMigrationResult {
  /** 旧表里被扫描到的候选行数。 */
  legacy: number;
  /** 新建的行数。 */
  migrated: number;
  /** 已存在（同内容）而跳过的行数。 */
  skipped: number;
  /** 无 user_id（无法归属）而跳过的行数。 */
  unattributed: number;
}

/**
 * 迁移：`wa_memories` 中 `project_id IS NULL ∧ semantic ∧ 活记忆` 的偏好来源行复制进新表。
 *   - 用户指令/引导/手动/纠正 ⇒ `accepted`（它们本就是"已生效"的偏好）；
 *   - `auto_extract` ⇒ `pending`（旧实现直接生效，本轮改为候选制；迁移不替用户预采纳）。
 * 旧行**不删**——回滚时读旧路径仍可用；幂等由 `UNIQUE(user_id, content_key)` 保证。
 */
export function migrateLegacyUserPreferences(db: UserPreferenceDb): PreferenceMigrationResult {
  const out: PreferenceMigrationResult = { legacy: 0, migrated: 0, skipped: 0, unattributed: 0 };
  let rows: unknown[] = [];
  try {
    rows =
      db
        .prepare(
          `SELECT id, user_id, content, source, importance
             FROM wa_memories
            WHERE project_id IS NULL
              AND memory_type = 'semantic'
              AND source IN ('user_instruction','user_onboarding','user_manual','user_correction','auto_extract')
              AND ${MEM_LIVE_SQL}`,
        )
        .all?.() ?? [];
  } catch {
    return out; // 旧表/列不存在 ⇒ 没什么可迁
  }
  for (const raw of rows as unknown[]) {
    out.legacy += 1;
    const r = raw as Record<string, unknown>;
    const userId = str(r.user_id).trim();
    const content = str(r.content);
    if (!userId || normalizePreferenceContent(content) === '') {
      out.unattributed += 1;
      continue;
    }
    const source = str(r.source) || 'user_manual';
    const status: UserPreferenceStatus = source === 'auto_extract' ? 'pending' : 'accepted';
    const res = createUserPreference(db, {
      userId,
      content,
      source,
      status,
      importance: num(r.importance, 0.5),
      evidence: { legacy_memory_id: str(r.id) },
    });
    if (!res.row) {
      out.unattributed += 1;
      continue;
    }
    if (res.created) out.migrated += 1;
    else out.skipped += 1;
  }
  return out;
}
