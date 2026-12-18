/**
 * zx_20261218_10：技能使用统计（总览「技能使用 Top 10」的数据源，只读、零 electron）。
 *
 * 取数口径与 `admin:toolStats` 同族：扫 `wa_task_conversations` 的 `role='tool'` 行
 *   （执行器 `exec-step` 落 `[<工具名>] <结果>`）。技能调用结果是 `[skill] <result JSON>`：
 *   prompt 类技能的结果 JSON 以 `{"skill":"<名字>",…}` 开头；未知技能为 `{"error":"未知技能: <名>"}`；
 *   长结果落盘后 content 是 `[skill] {"stream":..,"path":..,"size":..,"preview":"{\"skill\":\"<名>\"…"}`，
 *   故解析先试 JSON，再退回正则取 `"skill"` / 未知技能名。截断/坏行归入 `(未知技能)`，不丢行。
 */
export interface SkillUsageStat {
  skill_name: string;
  /** 近 N 天调用总数（含失败）。 */
  call_count: number;
  /** 其中结果带 error / `[错误]` 的调用数。 */
  error_count: number;
}

export interface SkillUsageStatsResult {
  stats: SkillUsageStat[];
  total: number;
}

export interface SkillStatsDb {
  prepare(sql: string): { all(...args: unknown[]): unknown[] };
}

function unescapeJsonString(s: string): string {
  try { return JSON.parse(`"${s}"`) as string; } catch { return s; }
}

/** 单条 `[skill] …` 工具结果行 → 技能名 + 是否失败。非 skill 行返回 null。 */
export function parseSkillToolResult(content: string): { name: string; error: boolean } | null {
  const raw = String(content ?? '');
  if (!raw.startsWith('[skill] ')) return null;
  const body = raw.slice('[skill] '.length);
  try {
    const obj = JSON.parse(body) as { skill?: unknown; error?: unknown };
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      const error = typeof obj.error === 'string' && obj.error.trim() !== '';
      let name = typeof obj.skill === 'string' ? obj.skill.trim() : '';
      if (!name && typeof obj.error === 'string') {
        const m = /未知技能[:：]\s*([^。，,;；\s]+)/.exec(obj.error);
        if (m?.[1]) name = m[1].trim();
      }
      return { name: name || '(未知技能)', error };
    }
  } catch { /* 截断/落盘引用形 JSON：走正则兜底 */ }
  // 落盘引用形里内层 JSON 被外层 JSON.stringify 转义（`\"skill\":\"name\"`）——引号前可有反斜杠。
  const m = /\\*["']skill\\*["']\s*:\s*\\*["']([^"'\\]+)\\*["']/.exec(body);
  let name = m?.[1] ? unescapeJsonString(m[1]).trim() : '';
  if (!name) {
    const em = /未知技能[:：]\s*([^。，,;；\s\\]+)/.exec(body);
    if (em?.[1]) name = em[1].trim();
  }
  const error = /\\*["']error\\*["']\s*:/.test(body) || body.startsWith('[错误]');
  return { name: name || '(未知技能)', error };
}

export function querySkillUsageStats(db: SkillStatsDb, opts?: { days?: number; limit?: number }): SkillUsageStatsResult {
  const days = Math.max(1, Math.min(365, Math.floor(Number(opts?.days) || 7)));
  const limit = Math.max(1, Math.min(100, Math.floor(Number(opts?.limit) || 10)));
  let rows: Array<{ content?: unknown }>;
  try {
    rows = db.prepare(
      "SELECT content FROM wa_task_conversations WHERE role = 'tool' AND content LIKE '[skill] %' AND created_at > datetime('now', ?)",
    ).all(`-${days} days`) as Array<{ content?: unknown }>;
  } catch {
    return { stats: [], total: 0 };
  }
  const map = new Map<string, { call_count: number; error_count: number }>();
  let total = 0;
  for (const row of rows) {
    const parsed = parseSkillToolResult(String(row?.content ?? ''));
    if (!parsed) continue;
    total++;
    const cur = map.get(parsed.name) || { call_count: 0, error_count: 0 };
    cur.call_count++;
    if (parsed.error) cur.error_count++;
    map.set(parsed.name, cur);
  }
  const stats = [...map.entries()]
    .map(([skill_name, v]) => ({ skill_name, ...v }))
    .sort((a, b) => b.call_count - a.call_count || a.skill_name.localeCompare(b.skill_name))
    .slice(0, limit);
  return { stats, total };
}
