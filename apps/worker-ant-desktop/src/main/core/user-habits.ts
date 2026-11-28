/**
 * zx_20261125_1 批5「知·我」（王阳明·知行合一）：**用户习惯建议**——只建议，不写库。
 *
 * 从既有真源确定性派生四类习惯，样本不足就**不出**（不硬凑）：
 *   · 模型：`wa_tasks.context_json.last_model` 的 top2（总样本 ≥3）；
 *   · 时段：任务 `created_at`（DB 是 UTC）按 `Asia/Shanghai` 转本地小时后的 top2（总样本 ≥10）；
 *   · 工具：`wa_projects.context_json.tool_usage` 聚合使用次数的 top3；
 *   · 形态：任务 `context_json.archetype` 的 top2（总样本 ≥5）。
 *
 * 每条都给 `evidence`（多少个样本里几个）与 `suggestedPreference`（用户点"记住"时才原样写进偏好）。
 * **本模块没有任何写口**：`habitSuggestions` 只读，忽略/记住的落库由调用方走既有
 * `preferences:create` / 本地忽略账。
 *
 * 口径说明：任务没有 user_id；按 `wa_projects.owner_id = userId` 归属——这是既有表能给出的
 * 唯一忠实归法（项目归属即任务归属）。
 *
 * ⚠ 零 electron / 零网络 / 零 LLM：rr 可用 `node:sqlite` 内存库直跑真实现。
 */

export interface HabitDb {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
  };
}

export type HabitKind = 'model' | 'active_hours' | 'tools' | 'archetype';

export interface HabitSuggestion {
  /** 稳定 id（`kind:value`），忽略账与 React key 都用它。 */
  id: string;
  kind: HabitKind;
  /** 人话类别名（"常用模型"/"常用时段"…）。 */
  label: string;
  /** 具体取值（模型名 / `09:00–10:00` / 工具名 / 形态名）。 */
  value: string;
  /** 证据：样本量 + 命中数（界面原样展示，可核）。 */
  evidence: string;
  /** 0–1，命中/样本（保留两位）。 */
  confidence: number;
  /** 用户"记住"时才写入偏好的那句话。 */
  suggestedPreference: string;
}

/** 时段时区（当前固定；项目/用户时区后续可扩展，但转换只此一处）。 */
export const USER_HABITS_TIMEZONE = 'Asia/Shanghai';
/** 中国标准时间固定 +08:00（1991 年后无夏令时；换算单列一处，不用 `toLocaleString` 猜）。 */
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export const HABIT_MODEL_MIN_SAMPLE = 3;
export const HABIT_ACTIVE_HOURS_MIN_SAMPLE = 10;
export const HABIT_ARCHETYPE_MIN_SAMPLE = 5;
export const HABIT_TOP = { model: 2, activeHours: 2, tools: 3, archetype: 2 } as const;

/**
 * DB 时刻（UTC、无时区串）→ `Asia/Shanghai` 的本地小时（0–23）。
 * 显式 +08:00，而不是把无时区串直接 `Date.parse`（那会按本机时区解释）。
 * 坏值 ⇒ `null`（不猜）。
 */
export function utcToShanghaiHour(raw: unknown): number | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  let iso = s.includes('T') ? s : s.replace(' ', 'T');
  if (!/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(iso)) iso += 'Z';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + SHANGHAI_OFFSET_MS).getUTCHours();
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function ratio(hit: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.round((hit / total) * 100) / 100;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function hourLabel(h: number): string {
  return `${pad2(h)}:00–${pad2((h + 1) % 24)}:00`;
}

/** 用户任务的最小读面：按项目归属取，`json_valid` 过滤坏 JSON。 */
const USER_TASKS_FROM = `FROM wa_tasks t JOIN wa_projects p ON p.id = t.project_id WHERE p.owner_id = ?`;

function tableExists(db: HabitDb, name: string): boolean {
  try {
    const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as
      | { ok?: number }
      | undefined;
    return Number(row?.ok) === 1;
  } catch {
    return false;
  }
}

/* ── 模型 ───────────────────────────────────────────────────── */

function modelSuggestions(db: HabitDb, userId: string): HabitSuggestion[] {
  const where = `${USER_TASKS_FROM}
      AND json_valid(t.context_json)
      AND COALESCE(json_extract(t.context_json, '$.last_model'), '') <> ''`;
  const totalRow = db.prepare(`SELECT COUNT(*) AS c ${where}`).get(userId) as { c?: unknown } | undefined;
  const total = num(totalRow?.c);
  if (total < HABIT_MODEL_MIN_SAMPLE) return [];
  const rows = db.prepare(
    `SELECT json_extract(t.context_json, '$.last_model') AS v,
            COUNT(*) AS c,
            COALESCE(MAX(COALESCE(t.updated_at, t.created_at)), '') AS latest
       ${where}
      GROUP BY v
      ORDER BY c DESC, v ASC
      LIMIT ?`,
  ).all(userId, HABIT_TOP.model) as Array<Record<string, unknown>>;
  return rows.map((r) => {
    const value = String(r.v ?? '').trim();
    const hit = num(r.c);
    return {
      id: `model:${value}`,
      kind: 'model',
      label: '常用模型',
      value,
      evidence: `最近 ${total} 个带模型的任务中 ${hit} 个使用该模型（最近 ${String(r.latest ?? '') || '无记录'}）`,
      confidence: ratio(hit, total),
      suggestedPreference: `我偏好使用模型 ${value} 来处理任务`,
    } satisfies HabitSuggestion;
  }).filter((s) => s.value !== '');
}

/* ── 时段 ───────────────────────────────────────────────────── */

function activeHourSuggestions(db: HabitDb, userId: string): HabitSuggestion[] {
  const rows = db.prepare(
    `SELECT t.created_at AS at ${USER_TASKS_FROM} AND t.created_at IS NOT NULL AND t.created_at <> ''`,
  ).all(userId) as Array<{ at?: unknown }>;
  const counts = new Map<number, number>();
  let total = 0;
  for (const r of rows) {
    const h = utcToShanghaiHour(r.at);
    if (h == null) continue;
    total++;
    counts.set(h, (counts.get(h) ?? 0) + 1);
  }
  if (total < HABIT_ACTIVE_HOURS_MIN_SAMPLE) return [];
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, HABIT_TOP.activeHours)
    .map(([hour, hit]) => ({
      id: `active_hours:${pad2(hour)}`,
      kind: 'active_hours' as const,
      label: '常用时段',
      value: hourLabel(hour),
      evidence: `近 ${total} 个任务中 ${hit} 个创建于该时段（${USER_HABITS_TIMEZONE}）`,
      confidence: ratio(hit, total),
      suggestedPreference: `我通常在北京时间 ${hourLabel(hour)} 之间工作`,
    }));
}

/* ── 工具 ───────────────────────────────────────────────────── */

interface ToolUsageRecord {
  toolName?: unknown;
  successCount?: unknown;
  failCount?: unknown;
}

function toolSuggestions(db: HabitDb, userId: string): HabitSuggestion[] {
  const rows = db.prepare('SELECT context_json FROM wa_projects WHERE owner_id = ?').all(userId) as Array<{
    context_json?: unknown;
  }>;
  const agg = new Map<string, { uses: number; success: number; fail: number }>();
  for (const row of rows) {
    let ctx: unknown;
    try {
      ctx = JSON.parse(String(row.context_json ?? '{}'));
    } catch {
      continue;
    }
    const usage = (ctx as { tool_usage?: unknown } | null)?.tool_usage;
    if (!usage || typeof usage !== 'object' || Array.isArray(usage)) continue;
    for (const rec of Object.values(usage as Record<string, unknown>)) {
      if (!rec || typeof rec !== 'object') continue;
      const u = rec as ToolUsageRecord;
      const name = typeof u.toolName === 'string' ? u.toolName.trim() : '';
      if (!name) continue;
      const success = Math.max(0, Math.floor(Number(u.successCount) || 0));
      const fail = Math.max(0, Math.floor(Number(u.failCount) || 0));
      const prev = agg.get(name) ?? { uses: 0, success: 0, fail: 0 };
      agg.set(name, { uses: prev.uses + success + fail, success: prev.success + success, fail: prev.fail + fail });
    }
  }
  const totalUses = [...agg.values()].reduce((n, v) => n + v.uses, 0);
  if (totalUses <= 0) return [];
  return [...agg.entries()]
    .filter(([, v]) => v.uses > 0)
    .sort((a, b) => b[1].uses - a[1].uses || a[0].localeCompare(b[0], 'zh'))
    .slice(0, HABIT_TOP.tools)
    .map(([name, v]) => ({
      id: `tools:${name}`,
      kind: 'tools' as const,
      label: '常用工具',
      value: name,
      evidence: `项目工具账共使用 ${v.uses} 次（成功 ${v.success} / 失败 ${v.fail}）`,
      confidence: ratio(v.uses, totalUses),
      suggestedPreference: `我常用工具 ${name}`,
    }));
}

/* ── 任务形态 ───────────────────────────────────────────────── */

function archetypeSuggestions(db: HabitDb, userId: string): HabitSuggestion[] {
  const valueExpr = `COALESCE(json_extract(t.context_json, '$.archetype'),
                               json_extract(t.context_json, '$.execution_metrics.archetype'))`;
  const where = `${USER_TASKS_FROM}
      AND json_valid(t.context_json)
      AND COALESCE(${valueExpr}, '') <> ''`;
  const totalRow = db.prepare(`SELECT COUNT(*) AS c ${where}`).get(userId) as { c?: unknown } | undefined;
  const total = num(totalRow?.c);
  if (total < HABIT_ARCHETYPE_MIN_SAMPLE) return [];
  const rows = db.prepare(
    `SELECT ${valueExpr} AS v,
            MAX(COALESCE(json_extract(t.context_json, '$.archetype_label'), '')) AS label,
            COUNT(*) AS c,
            COALESCE(MAX(COALESCE(t.updated_at, t.created_at)), '') AS latest
       ${where}
      GROUP BY v
      ORDER BY c DESC, v ASC
      LIMIT ?`,
  ).all(userId, HABIT_TOP.archetype) as Array<Record<string, unknown>>;
  return rows.map((r) => {
    const value = String(r.v ?? '').trim();
    const hit = num(r.c);
    const name = String(r.label ?? '').trim() || value;
    return {
      id: `archetype:${value}`,
      kind: 'archetype' as const,
      label: '常用任务形态',
      value: name,
      evidence: `近 ${total} 个任务中 ${hit} 个属于该形态（最近 ${String(r.latest ?? '') || '无记录'}）`,
      confidence: ratio(hit, total),
      suggestedPreference: `我多数任务属于「${name}」形态`,
    };
  }).filter((s) => s.value !== '');
}

/**
 * `habitSuggestions(db, userId)`：确定性、只读。任何一组读失败只跳过该组（不抛、不编）。
 * 顺序固定：模型 → 时段 → 工具 → 形态（界面与断言同一顺序）。
 */
export function habitSuggestions(db: HabitDb, userId: string): HabitSuggestion[] {
  const id = String(userId ?? '').trim();
  if (!id) return [];
  if (!tableExists(db, 'wa_tasks') || !tableExists(db, 'wa_projects')) return [];
  const out: HabitSuggestion[] = [];
  for (const group of [modelSuggestions, activeHourSuggestions, toolSuggestions, archetypeSuggestions]) {
    try {
      out.push(...group(db, id));
    } catch {
      /* 单组读失败 ⇒ 该组不出，其他组照常（不把"没读到"说成"没有习惯"） */
    }
  }
  return out;
}
