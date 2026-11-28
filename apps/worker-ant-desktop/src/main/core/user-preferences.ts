/**
 * zx_20261126_2 B2「账」：**用户偏好区**的唯一读取口（系统提示里的 `## 用户偏好`）。
 *
 * 病根：这段查询原先内联在 `agent-executor` 里——直读拼上下文、**不记账**（用户账本的
 *   "偏好注入账"因此恒 0），且让执行体又多长十几行（受 R-75a「< 4000 行」闸约束）。
 *
 * 现在一次读取同时给出两样：
 *   · `text`       —— 原样拼进系统提示的块（与改动前逐字节一致：同一 SQL、同一排序、同一格式）；
 *   · `injections` —— 逐条 `{ ref_id, chars }`，交给 `recordContextInjections` 记 `user_preference`。
 *
 * ⚠ 零 electron / 零网络 / 零 LLM；读不到库/表 ⇒ 空块（与旧行为一致：没有偏好就不出段）。
 */
/** 只声明用到的库窄面（rr 传 node:sqlite 内存库即可跑真实现）。 */
export interface UserPreferenceDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
}

export interface UserPreferenceBlock {
  /** `''` = 没有可注入的偏好（不出段）。 */
  text: string;
  /** 真进了上下文的偏好（`ref_id` = 记忆 id，`chars` = 正文长度）。 */
  injections: Array<{ ref_id: string; chars: number }>;
}

/** 偏好条数上限（原内联 SQL 的 LIMIT 10，唯一一处）。 */
export const USER_PREFERENCE_LIMIT = 10;

/** 偏好来源三态（与改动前同一白名单：手写 / 引导 / 手动指令）。 */
export const USER_PREFERENCE_SOURCES = ['user_instruction', 'user_onboarding', 'user_manual'] as const;

export function readUserPreferenceBlock(db: UserPreferenceDb, projectId: string): UserPreferenceBlock {
  const out: UserPreferenceBlock = { text: '', injections: [] };
  try {
    const proj = db.prepare('SELECT owner_id FROM wa_projects WHERE id = ?').get(projectId) as
      | { owner_id?: string }
      | undefined;
    const uid = proj?.owner_id || '';
    if (!uid) return out;
    const placeholders = USER_PREFERENCE_SOURCES.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT id, content FROM wa_memories
          WHERE user_id = ? AND memory_type = 'semantic' AND source IN (${placeholders})
          ORDER BY importance DESC LIMIT ${USER_PREFERENCE_LIMIT}`,
      )
      .all(uid, ...USER_PREFERENCE_SOURCES) as Array<{ id?: unknown; content?: unknown }>;
    if (rows.length === 0) return out;
    const prefs = rows.map((r) => ({ id: String(r.id ?? ''), content: String(r.content ?? '') }));
    out.text = '\n## 用户偏好\n' + prefs.map((p, i) => `${i + 1}. ${p.content}`).join('\n');
    out.injections = prefs.filter((p) => p.id).map((p) => ({ ref_id: p.id, chars: p.content.length }));
  } catch { /* 读不到库/表 ⇒ 没有偏好（不编、不报错） */ }
  return out;
}
