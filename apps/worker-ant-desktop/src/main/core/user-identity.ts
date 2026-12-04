/**
 * zx_20261129_3 B2「我」：**用户身份的解析唯一处**。
 *
 * 病根：用户偏好原先强依赖 `wa_projects.owner_id`——项目没有 owner（导入、旧库、未登录建的项目）时，
 * 偏好块**整段不注入**，`remember_preference` 也直接回「未找到用户身份」。
 * 身份不该由"某个项目恰好写了谁"决定；它应按**确定性次序**解析，并在解析不到时如实回空（不猜）。
 *
 * 三轮次序（先近后远，都是库里能证明的事实）：
 *   1. 项目 owner（有 projectId 且非空）——同一个项目里，偏好归属该项目的所有者；
 *   2. 本机默认用户 `user.default_owner_id`——用户显式设过（偏好页写入时惰性落）；
 *   3. `wa_users` **恰一行**——单机单用户是桌面端最常见形态；
 *   4. `''`——多用户且无显式默认：不替用户挑人。
 *
 * ⚠ 零 electron / 零 LLM；读不到表一律按"这一层没有"处理，不抛。
 */

export interface UserIdentityDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all?(...args: unknown[]): unknown[];
  };
}

/** 本机默认用户设置键（唯一真源；与 settings 表键名同处一处）。 */
export const DEFAULT_OWNER_SETTING_KEY = 'user.default_owner_id';

/** 读写设置的最小库接口（写入口只多一个 `run`）。 */
export interface UserIdentityWriteDb extends UserIdentityDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    run(...args: unknown[]): unknown;
  };
}

function nonEmpty(v: unknown): string {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : '';
}

/** 按 §0 的三轮次序解析；解析不到 ⇒ `''`（调用方据此如实拒绝，不编身份）。 */
export function resolveOwnerUserId(db: UserIdentityDb, projectId?: string | null): string {
  const pid = nonEmpty(projectId);
  if (pid) {
    try {
      const row = db.prepare('SELECT owner_id FROM wa_projects WHERE id = ?').get(pid) as
        | { owner_id?: unknown }
        | undefined;
      const owner = nonEmpty(row?.owner_id);
      if (owner) return owner;
    } catch {
      /* 项目表读不到 ⇒ 下一层 */
    }
  }
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(DEFAULT_OWNER_SETTING_KEY) as
      | { value?: unknown }
      | undefined;
    const v = nonEmpty(row?.value);
    if (v) return v;
  } catch {
    /* 设置表读不到 ⇒ 下一层 */
  }
  try {
    const rows = db.prepare('SELECT id FROM wa_users LIMIT 2').all?.() ?? [];
    if (Array.isArray(rows) && rows.length === 1) return nonEmpty((rows[0] as { id?: unknown })?.id);
  } catch {
    /* 用户表读不到 ⇒ 不猜 */
  }
  return '';
}

/**
 * 写入本机默认用户（`user.default_owner_id`）。
 * 只在用户**显式**写入偏好时惰性调用——不是登录即写（登录态可能是测试账号，不该悄悄改归属）。
 * 返回是否写入成功（设置表缺失 ⇒ false，调用方据此如实提示）。
 */
export function rememberDefaultOwner(db: UserIdentityWriteDb, userId: string): boolean {
  const uid = nonEmpty(userId);
  if (!uid) return false;
  try {
    db.prepare(
      `INSERT INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(DEFAULT_OWNER_SETTING_KEY, uid);
    return true;
  } catch {
    return false;
  }
}
