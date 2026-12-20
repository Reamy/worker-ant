/**
 * zx_20261209_1 S1 五状态卡的**事实归一**（从 `TaskDetailPage.tsx` 抽出）。
 *
 * 为何抽出来：任务详情页有行数棘轮（`rr_zx_20261128_1` B1/O4/P6/Q6/R7 等，
 * ≤2601；每片必须继续下降）。S1 把「页面既有事实 → `decideStateMatrix` 入参」的
 * 归一（约 50 行）留在页面里会把它推过棘轮；本模块承接这一段，页面只留一句调用。
 *
 * 边界：**只做归一，不做判定**——桶/字段/文案仍唯一真源在 `main/core/state-matrix.ts`
 * 的 `decideStateMatrix`；本模块不新增任何用户可见词。
 */
import { decideStateMatrix, type StateMatrixView } from '../../../src/main/core/state-matrix.js';
import { presentTaskStatus } from './task-status-presentation.js';

/** 页面已算好的事实（类型按页面实际持有形状；缺值传 null/undefined，由真源判「未采集」）。 */
export interface StateMatrixFacts {
  status: string;
  goalInfo?: { goal?: unknown } | null;
  depInfo: { total: number; state: string; remaining: number };
  effBudgetTok: number;
  taskEstimate?: { basedOn: number; tokens: number; steps: number } | null;
  liveStatus?: { step?: unknown } | null;
  stepsLedger?: { used?: number | null; estimate?: number | null } | null;
  familyChildren: ReadonlyArray<{ status: string; title: string }>;
  injectionSummary: ReadonlyArray<{ source: string; tokens: number }>;
  curRatio?: number | null;
  pauseReasonCode?: string | null;
  pauseNote?: string | null;
  awaitingInput: boolean;
  autoResume?: unknown;
  completionQuality?: Record<string, unknown> | null;
  /** zx_20261219_4 S2：引擎复算读数（context_json.engine_quality；缺/旧任务 ⇒ null，不编）。 */
  completionEngine?: { score?: unknown; via?: unknown } | null;
  completionOverride?: {
    reason?: string | null;
    previous_acceptance?: { passed_total?: number | null; criteria_total?: number | null } | null;
  } | null;
  delivs: ReadonlyArray<{ name?: string; is_primary?: unknown; acceptance_verified?: unknown }>;
  failureReason?: unknown;
}

/** 页面事实 → 五状态卡答案（状态不认识 ⇒ null，整卡不渲染，不猜）。 */
export function buildStateMatrixView(f: StateMatrixFacts): StateMatrixView | null {
  const primaryDeliv = f.delivs.find((d) => Number(d.is_primary) === 1) ?? f.delivs[0] ?? null;
  return decideStateMatrix({
    status: f.status,
    goal: String(f.goalInfo?.goal ?? '').trim() || null,
    dep: { state: f.depInfo.total > 0 ? f.depInfo.state : 'met', total: f.depInfo.total, remaining: f.depInfo.remaining },
    budgetLimitTokens: f.effBudgetTok > 0 ? f.effBudgetTok : null,
    estimate: f.taskEstimate && f.taskEstimate.basedOn > 0
      ? { tokens: f.taskEstimate.tokens, steps: f.taskEstimate.steps, basedOn: f.taskEstimate.basedOn }
      : null,
    progress: {
      liveStep: f.liveStatus && typeof f.liveStatus.step === 'number' ? Number(f.liveStatus.step) : null,
      used: f.stepsLedger?.used ?? null,
      estimate: f.stepsLedger?.estimate ?? null,
    },
    runningChildrenTitles: f.familyChildren.filter((c) => presentTaskStatus(c.status).flags.isRunningNow).map((c) => c.title),
    childrenTotal: f.familyChildren.length,
    injections: f.injectionSummary.map((row) => ({ source: row.source, tokens: row.tokens })),
    budgetWaterRatio: f.curRatio,
    pause: {
      code: f.pauseReasonCode || null,
      note: f.pauseNote || null,
      awaitingInput: f.awaitingInput,
      autoResume: (f.autoResume ?? null) as { due?: boolean | null; grants?: number | null; limit?: number | null } | null,
    },
    completion: {
      quality: (f.completionQuality ?? null) as { score?: unknown; via?: unknown } | null,
      engine: (f.completionEngine ?? null) as { score?: unknown; via?: unknown } | null,
      primaryDeliverable: primaryDeliv?.name ?? null,
      primaryVerified: primaryDeliv && typeof primaryDeliv.acceptance_verified === 'number'
        ? Number(primaryDeliv.acceptance_verified) === 1
        : null,
      override: f.completionOverride
        ? {
            reason: f.completionOverride.reason ?? null,
            previousAcceptance: {
              passedTotal: f.completionOverride.previous_acceptance?.passed_total ?? null,
              criteriaTotal: f.completionOverride.previous_acceptance?.criteria_total ?? null,
            },
          }
        : null,
      goalAchieved: (f.completionQuality?.goal_achieved ?? null) as boolean | null,
      premature: (f.completionQuality?.premature ?? null) as boolean | null,
      goalEvidence: (f.completionQuality?.goal_evidence ?? null) as string | null,
    },
    failureReason: typeof f.failureReason === 'string' ? f.failureReason.trim() : null,
  });
}
