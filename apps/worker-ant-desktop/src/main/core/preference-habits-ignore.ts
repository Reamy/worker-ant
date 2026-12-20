/**
 * zx_20261220_2 S6：**忽略习惯的服务端持久化**——`wa_settings.preferences.ignored_habits`（JSON：userId → habitId[]）。
 *
 * 病根：`PreferencesPage` 的「忽略」只写浏览器 `localStorage['wa_habit_ignored']`，换端/清缓存即复活，
 *   且 main 侧 `preferences:habits` 每次都要把全部建议原样返回。
 * 纪律：不新增表（`wa_settings` 既有键值）；坏 JSON 回落空 map；每用户上限 200；空/超长 habitId 拒绝；
 *   写入 best-effort（失败返回 error 不抛）。
 */
export const IGNORED_HABITS_SETTING_KEY = 'preferences.ignored_habits';
export const IGNORED_HABITS_MAX_PER_USER = 200;
const MAX_HABIT_ID_CHARS = 200;

export interface HabitIgnoreDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    run(...args: unknown[]): unknown;
  };
}

type HabitIgnoreError = { code: 'INVALID_REQUEST' | 'INTERNAL'; message: string };
export type HabitIgnoreResult =
  | { ok: true; ids: string[] }
  | { ok: false; error: HabitIgnoreError };

function parseMap(raw: unknown): Record<string, string[]> {
  try {
    const o = JSON.parse(String(raw ?? '{}'));
    if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
    const out: Record<string, string[]> = {};
    for (const [uid, v] of Object.entries(o as Record<string, unknown>)) {
      if (!Array.isArray(v)) continue;
      const ids = [...new Set(v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()))];
      if (ids.length > 0) out[uid] = ids.slice(-IGNORED_HABITS_MAX_PER_USER);
    }
    return out;
  } catch {
    return {};
  }
}

/** 某用户已忽略的 habitId 列表（读不到/坏 JSON ⇒ 空数组）。 */
export function ignoredHabitsFor(db: HabitIgnoreDb, userId: string): string[] {
  const uid = String(userId ?? '').trim();
  if (!uid) return [];
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(IGNORED_HABITS_SETTING_KEY) as { value?: unknown } | undefined;
    return parseMap(row?.value)[uid] ?? [];
  } catch {
    return [];
  }
}

/** 追加忽略 id（幂等、每用户上限 200），返回该用户最新列表。 */
export function ignoreHabit(db: HabitIgnoreDb, userId: string, habitId: string): HabitIgnoreResult {
  const uid = String(userId ?? '').trim();
  const hid = String(habitId ?? '').trim();
  if (!uid) return { ok: false, error: { code: 'INVALID_REQUEST', message: '缺少用户 id' } };
  if (!hid || hid.length > MAX_HABIT_ID_CHARS) {
    return { ok: false, error: { code: 'INVALID_REQUEST', message: `habitId 不能为空且不超过 ${MAX_HABIT_ID_CHARS} 字` } };
  }
  try {
    const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(IGNORED_HABITS_SETTING_KEY) as { value?: unknown } | undefined;
    const map = parseMap(row?.value);
    const ids = [...new Set([...(map[uid] ?? []), hid])].slice(-IGNORED_HABITS_MAX_PER_USER);
    map[uid] = ids;
    db.prepare(
      "INSERT OR REPLACE INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))",
    ).run(IGNORED_HABITS_SETTING_KEY, JSON.stringify(map));
    return { ok: true, ids };
  } catch (e) {
    return { ok: false, error: { code: 'INTERNAL', message: (e as Error).message || '写入失败' } };
  }
}
