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

/* ══════════════════════════════════════════════════════════════════════════
 * zx_20261220_2 S2：技能「注入 → 调用 → 成败」只读漏斗（既有真源聚合，不新增表/写口）。
 *   · 已批准技能：`wa_project_skills.status='approved'`（可按 project_id 过滤）；
 *   · 注入：`wa_context_injections.source='project_skill'` 且 `ref_id='skill:<name>'`（按任务项目归属）；
 *   · 调用/失败：`wa_task_conversations.role='tool'` 的 `[skill]` 行（复用 `parseSkillToolResult`）；
 *   · 读不到表/旧库 ⇒ 全 0，不抛；`nowMs` 可注入（rr 固定时刻，不依赖真实墙钟）。
 * ══════════════════════════════════════════════════════════════════════════ */

export interface SkillFunnelDb {
  prepare(sql: string): { all(...args: unknown[]): unknown[] };
}

export interface SkillFunnelItem {
  name: string;
  injected: number;
  calls: number;
  errors: number;
  useCount: number;
  lastCallAt: string | null;
}

export interface SkillFunnelSummary {
  skills: number;
  injected: number;
  calls: number;
  errors: number;
  zeroCall: number;
  zeroCallSkills: string[];
}

export interface SkillFunnelResult {
  windowDays: number;
  summary: SkillFunnelSummary;
  items: SkillFunnelItem[];
}

function sqlUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function dbMs(raw: unknown): number | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const iso = s.includes('T') ? (/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/** 只读技能漏斗；缺表/坏行逐段兜底为 0/忽略，不抛。 */
export function querySkillFunnel(
  db: SkillFunnelDb,
  opts: { projectId?: string; days?: number; nowMs?: number } = {},
): SkillFunnelResult {
  const days = Math.max(1, Math.min(365, Math.floor(Number(opts.days) || 30)));
  const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
  const since = sqlUtc(nowMs - days * 86_400_000);
  const projectId = String(opts.projectId ?? '').trim();
  const empty: SkillFunnelResult = {
    windowDays: days,
    summary: { skills: 0, injected: 0, calls: 0, errors: 0, zeroCall: 0, zeroCallSkills: [] },
    items: [],
  };
  try {
    const skillRows = projectId
      ? db.prepare("SELECT name, use_count FROM wa_project_skills WHERE status = 'approved' AND project_id = ? ORDER BY name").all(projectId)
      : db.prepare("SELECT name, use_count FROM wa_project_skills WHERE status = 'approved' ORDER BY name").all();
    const skills = new Map<string, { useCount: number }>();
    for (const r of skillRows as Array<{ name?: unknown; use_count?: unknown }>) {
      const name = String(r.name ?? '').trim();
      if (!name) continue;
      const cur = skills.get(name) ?? { useCount: 0 };
      cur.useCount += Number(r.use_count ?? 0) || 0;
      skills.set(name, cur);
    }
    const injected = new Map<string, number>();
    try {
      const injRows = projectId
        ? db.prepare(
          `SELECT ci.ref_id AS ref_id FROM wa_context_injections ci
             JOIN wa_tasks t ON t.id = ci.task_id
            WHERE ci.source = 'project_skill' AND ci.created_at > ? AND t.project_id = ?`,
        ).all(since, projectId)
        : db.prepare(
          "SELECT ref_id FROM wa_context_injections WHERE source = 'project_skill' AND created_at > ?",
        ).all(since);
      for (const r of injRows as Array<{ ref_id?: unknown }>) {
        const ref = String(r.ref_id ?? '');
        if (!ref.startsWith('skill:')) continue;
        const name = ref.slice('skill:'.length).trim();
        if (!name) continue;
        injected.set(name, (injected.get(name) ?? 0) + 1);
      }
    } catch { /* 缺表：按 0 计 */ }
    const calls = new Map<string, { calls: number; errors: number; lastCallAt: string | null; lastMs: number | null }>();
    try {
      const convRows = projectId
        ? db.prepare(
          `SELECT tc.content AS content, tc.created_at AS created_at FROM wa_task_conversations tc
             JOIN wa_tasks t ON t.id = tc.task_id
            WHERE tc.role = 'tool' AND tc.content LIKE '[skill] %' AND tc.created_at > ? AND t.project_id = ?`,
        ).all(since, projectId)
        : db.prepare(
          "SELECT content, created_at FROM wa_task_conversations WHERE role = 'tool' AND content LIKE '[skill] %' AND created_at > ?",
        ).all(since);
      for (const r of convRows as Array<{ content?: unknown; created_at?: unknown }>) {
        const parsed = parseSkillToolResult(String(r.content ?? ''));
        if (!parsed) continue;
        const cur = calls.get(parsed.name) ?? { calls: 0, errors: 0, lastCallAt: null, lastMs: null };
        cur.calls += 1;
        if (parsed.error) cur.errors += 1;
        const ms = dbMs(r.created_at);
        if (ms !== null && (cur.lastMs === null || ms >= cur.lastMs)) {
          cur.lastMs = ms;
          cur.lastCallAt = String(r.created_at ?? '') || null;
        }
        calls.set(parsed.name, cur);
      }
    } catch { /* 缺表：按 0 计 */ }
    const items: SkillFunnelItem[] = [...skills.entries()].map(([name, s]) => {
      const c = calls.get(name);
      return {
        name,
        injected: injected.get(name) ?? 0,
        calls: c?.calls ?? 0,
        errors: c?.errors ?? 0,
        useCount: s.useCount,
        lastCallAt: c?.lastCallAt ?? null,
      };
    });
    items.sort((a, b) => b.injected - a.injected || b.calls - a.calls || a.name.localeCompare(b.name));
    const zeroCallSkills = items.filter((i) => i.calls === 0).map((i) => i.name);
    return {
      windowDays: days,
      summary: {
        skills: items.length,
        injected: items.reduce((n, i) => n + i.injected, 0),
        calls: items.reduce((n, i) => n + i.calls, 0),
        errors: items.reduce((n, i) => n + i.errors, 0),
        zeroCall: zeroCallSkills.length,
        zeroCallSkills,
      },
      items,
    };
  } catch {
    return empty;
  }
}
