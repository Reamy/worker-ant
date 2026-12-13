/**
 * zx_20261127_10 RSI-5「记分卡」——**只读派生视图**。
 *
 * 五格：验收一次通过率 / 质量分中位数 / 拒绝次数每天 / 自愈成功率 / 提案数与生效数。
 *
 * 纪律（沿用 OpsPage 已确立的「读不到 ≠ 0」）：
 *   · **表缺失 / 坏数据 / 比率型指标零样本 ⇒ `value: null`**，展示层写「未采集」，**绝不写 0**；
 *   · **计数型指标（拒绝次数、提案/生效数）读得到就是真 0**——"这周一次没拒绝"本身是 0，
 *     与"账读不到"是两件事。二者的分界就是**能不能算出一个数**：能算（计数）就报数，算不出（比率）才留空。
 *   · 每格带 `drill`（可点回的具体对象：任务 id / 提案 id），界面据此跳转；
 *   · 零网络、零 LLM、只读：可直跑真实现。
 */
import type Database from 'better-sqlite3';

export type ScorecardKey = 'acceptance_first_pass' | 'quality_median' | 'denials_per_day' | 'healing_success' | 'proposals';

export interface ScorecardCell {
  key: ScorecardKey;
  label: string;
  /** **null = 未采集**（绝不写 0） */
  value: number | null;
  /** 展示单位/口径 */
  unit: string;
  /** 样本数（0 或 null ⇒ 未采集） */
  sample: number;
  /** 可点回的对象（最多 5 个） */
  drill: Array<{ kind: 'task' | 'proposal' | 'healing'; id: string; title?: string }>;
  /** 为什么读不到（`value === null` 时给人看） */
  reason?: string;
}

export interface Scorecard {
  windowDays: number;
  cells: ScorecardCell[];
}

const DRILL_MAX = 5;

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? Math.round(((s[mid - 1]! + s[mid]!) / 2) * 10) / 10 : s[mid]!;
}

/** 派生五格。`windowDays` 只作用于"拒绝次数/天"与"自愈成功率"（其余是历史累计口径）。 */
export function computeScorecard(db: Database.Database, opts: { windowDays?: number; now?: number } = {}): Scorecard {
  const windowDays = Math.max(1, Math.floor(Number(opts.windowDays) || 30));
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const since = new Date(now - windowDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const cells: ScorecardCell[] = [];

  // ① 验收一次通过率：已判卷任务里，首次即全过的比例
  cells.push((() => {
    try {
      const rows = db.prepare(
        `SELECT id, title, json_extract(context_json,'$.acceptance_check.passed_total') AS p,
                json_extract(context_json,'$.acceptance_check.criteria_total') AS t
           FROM wa_tasks WHERE json_extract(context_json,'$.acceptance_check.verified') = 1`,
      ).all() as Array<{ id: string; title?: string; p?: number; t?: number }>;
      const judged = rows.filter((r) => Number(r.t) > 0);
      if (judged.length === 0) return { key: 'acceptance_first_pass' as const, label: '验收一次通过率', value: null, unit: '%', sample: 0, drill: [], reason: '还没有已判卷的任务' };
      const passed = judged.filter((r) => Number(r.p) >= Number(r.t));
      return {
        key: 'acceptance_first_pass' as const, label: '验收一次通过率',
        value: Math.round((passed.length / judged.length) * 1000) / 10, unit: '%', sample: judged.length,
        drill: judged.slice(0, DRILL_MAX).map((r) => ({ kind: 'task' as const, id: r.id, title: r.title })),
      };
    } catch { return { key: 'acceptance_first_pass' as const, label: '验收一次通过率', value: null, unit: '%', sample: 0, drill: [], reason: '验收账读不到' }; }
  })());

  // ② 质量分中位数
  cells.push((() => {
    try {
      const rows = db.prepare("SELECT id, title, quality_score FROM wa_tasks WHERE quality_score IS NOT NULL")
        .all() as Array<{ id: string; title?: string; quality_score: number }>;
      const m = median(rows.map((r) => Number(r.quality_score)).filter((x) => Number.isFinite(x)));
      if (m === null) return { key: 'quality_median' as const, label: '质量分中位数', value: null, unit: '分', sample: 0, drill: [], reason: '还没有质量分' };
      return {
        key: 'quality_median' as const, label: '质量分中位数', value: m, unit: '分', sample: rows.length,
        drill: rows.slice(0, DRILL_MAX).map((r) => ({ kind: 'task' as const, id: r.id, title: r.title })),
      };
    } catch { return { key: 'quality_median' as const, label: '质量分中位数', value: null, unit: '分', sample: 0, drill: [], reason: '质量账读不到' }; }
  })());

  // ③ 拒绝次数/天
  cells.push((() => {
    try {
      const c = Number((db.prepare("SELECT COUNT(*) AS c FROM wa_task_runtime_evidence WHERE created_at >= ? AND deny_reason IS NOT NULL AND deny_reason != ''").get(since) as { c: number }).c) || 0;
      const rows = db.prepare("SELECT id, task_id FROM wa_task_runtime_evidence WHERE created_at >= ? AND deny_reason IS NOT NULL AND deny_reason != '' LIMIT ?").all(since, DRILL_MAX) as Array<{ id: string; task_id: string }>;
      return {
        key: 'denials_per_day' as const, label: '拒绝次数/天', value: Math.round((c / windowDays) * 100) / 100, unit: '次/天', sample: c,
        drill: rows.map((r) => ({ kind: 'task' as const, id: r.task_id })),
        ...(c === 0 ? { reason: `近 ${windowDays} 天没有拒绝记录` } : {}),
      };
    } catch { return { key: 'denials_per_day' as const, label: '拒绝次数/天', value: null, unit: '次/天', sample: 0, drill: [], reason: '运行证据读不到' }; }
  })());

  // ④ 自愈成功率（healing 五态：只有 healed 算成功）
  cells.push((() => {
    try {
      const rows = db.prepare("SELECT anomaly, action, outcome, created_at FROM wa_self_healing_logs WHERE created_at >= ?").all(since) as Array<{ anomaly?: string; outcome?: string }>;
      if (rows.length === 0) return { key: 'healing_success' as const, label: '自愈成功率', value: null, unit: '%', sample: 0, drill: [], reason: `近 ${windowDays} 天没有自愈记录` };
      const healed = rows.filter((r) => String(r.outcome) === 'healed').length;
      return {
        key: 'healing_success' as const, label: '自愈成功率', value: Math.round((healed / rows.length) * 1000) / 10, unit: '%', sample: rows.length,
        drill: rows.slice(0, DRILL_MAX).map((r) => ({ kind: 'healing' as const, id: String(r.anomaly ?? ''), title: String(r.outcome ?? '') })),
      };
    } catch { return { key: 'healing_success' as const, label: '自愈成功率', value: null, unit: '%', sample: 0, drill: [], reason: '自愈账读不到' }; }
  })());

  // ⑤ 提案数与生效数
  cells.push((() => {
    try {
      const rows = db.prepare('SELECT id, kind, target, status FROM wa_self_evolve_proposals').all() as Array<{ id: string; kind?: string; target?: string; status?: string }>;
      // 计数型：读得到就是真 0（"还没有提案"本身就是 0 条），不是"未采集"。
      // S4：`unverified` 也是"已生效"（只是没绑校验命令）——单列在 drill 文案里如实标状态，
      //   不把"生效"说成"通过"，也不把它当没发生过（否则未验证的改进在成绩单上消失）。
      const applied = rows.filter((r) => String(r.status) === 'applied' || String(r.status) === 'unverified').length;
      return {
        key: 'proposals' as const, label: '提案数 / 生效数', value: applied, unit: '条生效', sample: rows.length,
        drill: rows.slice(0, DRILL_MAX).map((r) => ({ kind: 'proposal' as const, id: r.id, title: `${r.target ?? ''}（${r.status ?? ''}）` })),
      };
    } catch { return { key: 'proposals' as const, label: '提案数 / 生效数', value: null, unit: '条', sample: 0, drill: [], reason: '提案账读不到' }; }
  })());

  return { windowDays, cells };
}
