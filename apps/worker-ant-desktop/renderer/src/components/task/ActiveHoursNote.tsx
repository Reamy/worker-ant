/**
 * zx_20261212_1 P3（A-F19b）：项目活跃时段窗口外，`pending` 任务不会被自动扫描拉起——显式提示。
 *
 * 抽成独立组件（不进 TaskDetailPage 正文）以守住页面行数棘轮（R-75/页面 ≤2616 基线）。
 * 判据：任务 `pending` ∧ 项目有活跃时段窗口 ∧ 当前小时在 `[start,end)` 之外 ⇒ 出横幅；
 *   文案同时说明**手动执行不受时段限制**（F21a 已核实：用户主动动作入队 resume-ai-task，不走扫描）。
 */
import type { ReactNode } from 'react';

export interface ProjectRhythm {
  start: number;
  end: number;
}

/** 从"项目行"（含 `context_json` 字符串/对象）解析活跃时段窗口；缺/坏 ⇒ `null`（不编）。 */
export function rhythmOfProject(proj: unknown): ProjectRhythm | null {
  try {
    const raw = (proj as { context_json?: unknown } | null | undefined)?.context_json;
    const ctx = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const r = (ctx as { rhythm?: { activeHourStart?: unknown; activeHourEnd?: unknown } } | null | undefined)?.rhythm;
    return typeof r?.activeHourStart === 'number' && typeof r?.activeHourEnd === 'number'
      ? { start: r.activeHourStart, end: r.activeHourEnd }
      : null;
  } catch { return null; }
}

export default function ActiveHoursNote({ status, rhythm, nowMs }: { status: string | undefined; rhythm: ProjectRhythm | null; nowMs?: number }): ReactNode {
  if (!status || status !== 'pending' || !rhythm) return null;
  const hour = new Date(nowMs ?? Date.now()).getHours();
  if (hour >= rhythm.start && hour < rhythm.end) return null;
  return (
    <div role="status" className="mb-3 px-3 py-2 rounded border border-warn/30 bg-warn-soft text-xs text-warn">
      当前 {hour} 时不在项目活跃时段 [{rhythm.start},{rhythm.end})，本任务**不会自动拉起**；点「执行 / 恢复」可手动启动（手动动作不受时段限制）。
    </div>
  );
}
