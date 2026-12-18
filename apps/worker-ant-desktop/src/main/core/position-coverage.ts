/**
 * zx_20261129_4 乙「岗」：**岗位覆盖读模型**（只读、不新增表）。
 *
 * 病根（2026-11-29 历史基线）：岗位成了"知识中心"，但当时真库 447 任务只有 75 带岗位（约 17%）、岗位技能 0 条；
 *   用户看不到"覆盖到哪、建议有没有被采纳、技能攒了多少"，岗位账就一直空转。
 *   2026-12-17 复核实测：总计 663 任务 / 287 带岗位（43.3%），2026-11-29 后 216/212（98.1%），岗位技能仍 0 条
 *   （数字随运行变化，**勿把本头注当当前真值**；现行值以库内实查为准）。
 *
 * 纪律（沿用 OpsPage / 知识待办已确立的「读不到 ≠ 0」）：
 *   · 每个分组独立 try/catch——某张表读不到时该格回 `null`（界面写「未采集」），**绝不写 0**；
 *   · 计数型指标读得到就是真 0（"这周没有建议"本身是 0），与"读不到"是两件事；
 *   · 零 LLM / 零网络 / 不写库；`now` 可注入（rr 不依赖墙钟）。
 */
import type Database from 'better-sqlite3';
import { lessonFreshness, type LessonFreshness } from './positions.js';

export interface PositionCoverageDb {
  prepare: Database.Database['prepare'];
}

export interface PositionCoverage {
  tasks: { total: number | null; withPosition: number | null; completedWithPosition: number | null };
  bySource: Record<string, number> | null;
  suggestions: { pendingAdopt: number | null };
  lessons: { accepted: number | null; pending: number | null; freshness: Record<LessonFreshness, number> | null };
  skills: { draft: number | null; approved: number | null };
  positions: { total: number | null; enabled: number | null };
}

function count(db: PositionCoverageDb, sql: string): number | null {
  try {
    const r = db.prepare(sql).get() as { n?: unknown } | undefined;
    return typeof r?.n === 'number' ? r.n : null;
  } catch {
    return null;
  }
}

function groupCounts(db: PositionCoverageDb, sql: string): Record<string, number> | null {
  try {
    const rows = db.prepare(sql).all() as Array<{ k?: unknown; n?: unknown }>;
    const out: Record<string, number> = {};
    for (const r of rows) {
      const k = String(r.k ?? '(none)');
      const n = typeof r.n === 'number' ? r.n : 0;
      out[k] = n;
    }
    return out;
  } catch {
    return null;
  }
}

export function buildPositionCoverage(db: PositionCoverageDb, nowIso: string = new Date().toISOString()): PositionCoverage {
  const total = count(db, 'SELECT COUNT(*) AS n FROM wa_tasks');
  const withPosition = count(db, "SELECT COUNT(*) AS n FROM wa_tasks WHERE position_id IS NOT NULL AND position_id <> ''");
  const completedWithPosition = count(
    db,
    "SELECT COUNT(*) AS n FROM wa_tasks WHERE status = 'completed' AND position_id IS NOT NULL AND position_id <> ''",
  );
  const bySource = groupCounts(
    db,
    "SELECT COALESCE(json_extract(context_json, '$.position_source'), '(none)') AS k, COUNT(*) AS n FROM wa_tasks GROUP BY k",
  );
  const pendingAdopt = count(
    db,
    "SELECT COUNT(*) AS n FROM wa_tasks WHERE (position_id IS NULL OR position_id = '') AND json_extract(context_json, '$.position_suggested') IS NOT NULL",
  );

  const accepted = count(db, "SELECT COUNT(*) AS n FROM wa_position_lessons WHERE status = 'accepted'");
  const pending = count(db, "SELECT COUNT(*) AS n FROM wa_position_lessons WHERE status = 'pending'");
  let freshness: Record<LessonFreshness, number> | null = null;
  try {
    const rows = db.prepare("SELECT verified_at FROM wa_position_lessons WHERE status = 'accepted'").all() as Array<{ verified_at?: unknown }>;
    const bucket: Record<LessonFreshness, number> = { fresh: 0, aging: 0, stale: 0, unverified: 0 };
    for (const r of rows) {
      const f = lessonFreshness({ verifiedAt: String(r.verified_at ?? '') }, null, nowIso);
      bucket[f] += 1;
    }
    freshness = bucket;
  } catch {
    freshness = null;
  }

  return {
    tasks: { total, withPosition, completedWithPosition },
    bySource,
    suggestions: { pendingAdopt },
    lessons: { accepted, pending, freshness },
    skills: {
      draft: count(db, "SELECT COUNT(*) AS n FROM wa_position_skills WHERE status = 'draft'"),
      approved: count(db, "SELECT COUNT(*) AS n FROM wa_position_skills WHERE status = 'approved'"),
    },
    positions: {
      total: count(db, 'SELECT COUNT(*) AS n FROM wa_positions'),
      enabled: count(db, 'SELECT COUNT(*) AS n FROM wa_positions WHERE enabled = 1'),
    },
  };
}
