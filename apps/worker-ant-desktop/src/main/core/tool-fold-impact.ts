/**
 * zx_20261204_3 S3「省」：工具输出折叠的**只读实绩账**——不新表、不写库，从既有
 * `wa_tasks.context_json.execution_metrics.tool_fold` 聚合。
 *
 * 为什么要把 `on` 与 `shadow` 分开算：
 *   `shadow` 的 `foldedChars` 是"若开启"的假定值，模型实际仍看到原文。把两种模式加在一起
 *   算"省了多少"，就是把假设当事实（承 `feedback_criteria_must_not_depend_on_wallclock` 同类纪律）。
 *   故本模块给 `on` 与 `shadow` 各一份，并明确 `savedRatioOn` 只在 `on` 上算。
 *
 * 纪律：只读、纯聚合、有界（默认最近 500 个任务）；坏 JSON 跳过并计入 `skipped`，不中断。
 */
export interface ToolFoldImpactDb {
  prepare(sql: string): { all(...args: unknown[]): unknown[] };
}

export interface ToolFoldImpactBucket {
  tasks: number;
  rawChars: number;
  foldedChars: number;
  /** 1 - folded/raw；分母 0 ⇒ `null`（不除零、不报 0% 当"没省"）。 */
  savedRatio: number | null;
}

export interface ToolFoldImpact {
  /** 有 `tool_fold` 账的任务数（三种模式合计）。 */
  tasks: number;
  byMode: Record<string, number>;
  on: ToolFoldImpactBucket;
  shadow: ToolFoldImpactBucket;
  off: { tasks: number };
  /** zx_20261205_3 C2：暂停/失败任务的折叠账（不计入 completed 的省比，如实单列）。 */
  partial: { tasks: number; on: number; shadow: number };
  /** 坏 JSON / 缺字段被跳过的行数（不补 0）。 */
  skipped: number;
  /** 扫描上界（最近多少个任务）。 */
  scanned: number;
}

function emptyBucket(): ToolFoldImpactBucket {
  return { tasks: 0, rawChars: 0, foldedChars: 0, savedRatio: null };
}

function finalize(b: ToolFoldImpactBucket): ToolFoldImpactBucket {
  return { ...b, savedRatio: b.rawChars > 0 ? Math.round((1 - b.foldedChars / b.rawChars) * 10000) / 10000 : null };
}

/**
 * 聚合最近任务。`limit` 默认 500，夹在 1..5000；读失败向上抛（调用方决定怎么显示"读不到"）。
 */
export function toolFoldImpact(db: ToolFoldImpactDb, opts: { limit?: number } = {}): ToolFoldImpact {
  const limit = Math.max(1, Math.min(5000, Math.floor(Number(opts.limit) || 500)));
  const rows = db
    .prepare('SELECT status, context_json FROM wa_tasks WHERE context_json IS NOT NULL ORDER BY rowid DESC LIMIT ?')
    .all(limit) as Array<{ status?: string | null; context_json?: string }>;

  const on = emptyBucket();
  const shadow = emptyBucket();
  const partial = { tasks: 0, on: 0, shadow: 0 };
  let offTasks = 0;
  let tasks = 0;
  let skipped = 0;
  const byMode: Record<string, number> = {};

  for (const row of rows) {
    let ctx: unknown;
    try {
      ctx = JSON.parse(row.context_json ?? '{}');
    } catch {
      skipped++;
      continue;
    }
    const tf = (ctx as { execution_metrics?: { tool_fold?: unknown } })?.execution_metrics?.tool_fold;
    if (!tf || typeof tf !== 'object') continue;
    const o = tf as Record<string, unknown>;
    const mode = typeof o.mode === 'string' && o.mode.trim() ? o.mode.trim() : 'unknown';
    const rawChars = Number(o.rawChars);
    const foldedChars = Number(o.foldedChars);
    if (!Number.isFinite(rawChars) || !Number.isFinite(foldedChars) || rawChars < 0 || foldedChars < 0) {
      skipped++;
      continue;
    }
    tasks++;
    byMode[mode] = (byMode[mode] ?? 0) + 1;
    if (mode === 'off') {
      offTasks++;
      continue;
    }
    // zx_20261205_3 C2：暂停/失败样本单列 partial——不把 partial 的省比混进 completed 结论。
    if (String(row.status ?? '') !== 'completed') {
      partial.tasks++;
      if (mode === 'on') partial.on++;
      else partial.shadow++;
      continue;
    }
    const bucket = mode === 'on' ? on : shadow;
    bucket.tasks++;
    bucket.rawChars += rawChars;
    bucket.foldedChars += foldedChars;
  }

  return {
    tasks,
    byMode,
    on: finalize(on),
    shadow: finalize(shadow),
    off: { tasks: offTasks },
    partial,
    skipped,
    scanned: rows.length,
  };
}
