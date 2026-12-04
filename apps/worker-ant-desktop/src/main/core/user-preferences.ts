/**
 * zx_20261129_3 B2/B4「我」：**用户偏好区**的唯一读取口（系统提示里的 `## 用户偏好`）。
 *
 * zx_20261126_2 B2 起：这段查询原先内联在 `agent-executor` 里——直读拼上下文、**不记账**；
 *   抽成一口后一次读取同时给出 `text`（原样拼进系统提示）与 `injections`（逐条记 `user_preference`）。
 *
 * zx_20261129_3 的两处修正：
 *   ① **身份**：不再要求项目 `owner_id`——按 `resolveOwnerUserId` 三轮解析（项目 → 本机默认 → 单用户）；
 *      无 owner 的项目也能注入。
 *   ② **来源**：`user_correction` 纳入（旧白名单漏了它；用户在偏好页改一条内容后来源变 `user_correction`，
 *      旧实现会让这条偏好**从系统提示里消失**——越纠正越不生效）。
 *
 * ⚠ 零 electron / 零网络 / 零 LLM；读不到库/表 ⇒ 空块（没有偏好就不出段）。
 * ⚠ 兼容期：新表不存在（旧构建/回滚）时回落旧 semantic 查询——不是两份真源，只是迁移未执行时的退路。
 */
import { resolveOwnerUserId, type UserIdentityDb } from './user-identity.js';
import {
  readInjectionPreferences,
  USER_PREFERENCE_MAX_CHARS,
  type UserPreferenceDb,
} from './user-preferences-store.js';

/** 只声明用到的库窄面（rr 传 node:sqlite 内存库即可跑真实现）。 */
export type UserPreferenceDbLike = UserPreferenceDb & UserIdentityDb;

export interface UserPreferenceBlock {
  /** `''` = 没有可注入的偏好（不出段）。 */
  text: string;
  /** 真进了上下文的偏好（`ref_id` = 偏好行 id，`chars` = 正文长度）。 */
  injections: Array<{ ref_id: string; chars: number }>;
}

/** 旧路径（兼容期）的来源白名单——**含 `user_correction`**（修正 B4 的漏项）。 */
export const USER_PREFERENCE_SOURCES = [
  'user_instruction',
  'user_onboarding',
  'user_manual',
  'user_correction',
] as const;

/** 旧路径条数上限（仅在兼容期使用；新路径受字符预算约束）。 */
export const USER_PREFERENCE_LIMIT = 10;

function formatBlock(rows: ReadonlyArray<{ id: string; content: string }>): UserPreferenceBlock {
  if (rows.length === 0) return { text: '', injections: [] };
  return {
    text: '\n## 用户偏好\n' + rows.map((p, i) => `${i + 1}. ${p.content}`).join('\n'),
    injections: rows.filter((p) => p.id).map((p) => ({ ref_id: p.id, chars: p.content.length })),
  };
}

/** 新表是否已建（迁移未跑/旧构建 ⇒ 走兼容路径）。只探测一次，不读数据。 */
function centerTableReady(db: UserPreferenceDbLike): boolean {
  try {
    db.prepare('SELECT 1 FROM wa_user_preferences LIMIT 1').get();
    return true;
  } catch {
    return false;
  }
}

function readLegacyBlock(db: UserPreferenceDbLike, uid: string): UserPreferenceBlock {
  const placeholders = USER_PREFERENCE_SOURCES.map(() => '?').join(',');
  try {
    const rows = db
      .prepare(
        `SELECT id, content FROM wa_memories
          WHERE user_id = ? AND memory_type = 'semantic' AND source IN (${placeholders})
          ORDER BY importance DESC LIMIT ${USER_PREFERENCE_LIMIT}`,
      )
      .all?.(uid, ...USER_PREFERENCE_SOURCES) as Array<{ id?: unknown; content?: unknown }> | undefined;
    const prefs = (rows ?? [])
      .map((r) => ({ id: String(r.id ?? ''), content: String(r.content ?? '') }))
      .filter((p) => p.content !== '');
    // 兼容路径也尊重字符预算（同一把尺，不因走旧路就把提示塞满）。
    let used = 0;
    const kept = prefs.filter((p) => {
      if (used + p.content.length > USER_PREFERENCE_MAX_CHARS) return false;
      used += p.content.length;
      return true;
    });
    return formatBlock(kept);
  } catch {
    return { text: '', injections: [] };
  }
}

export function readUserPreferenceBlock(db: UserPreferenceDbLike, projectId: string): UserPreferenceBlock {
  try {
    const uid = resolveOwnerUserId(db, projectId);
    if (!uid) return { text: '', injections: [] };
    if (!centerTableReady(db)) return readLegacyBlock(db, uid);
    const { items } = readInjectionPreferences(db, uid, USER_PREFERENCE_MAX_CHARS);
    return formatBlock(items);
  } catch {
    /* 读不到库/表 ⇒ 没有偏好（不编、不报错） */
    return { text: '', injections: [] };
  }
}
