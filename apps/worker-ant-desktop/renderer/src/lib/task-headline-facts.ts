/**
 * zx_20261220_1 S5：任务详情页事实 → `buildTaskHeadline` 入参的纯归一（只做归一，不做判定）。
 * 语义/词表/行序唯一真源都在 `main/core/task-headline.ts`；本模块不新增任何用户可见词。
 */
import { buildTaskHeadline, type TaskHeadlineInput, type TaskHeadlineView } from '../../../src/main/core/task-headline.js';
import type { FirstScreenAnswer } from '../../../src/main/core/task-first-screen.js';
import type { NextAction } from '../../../src/main/core/next-action.js';

export interface TaskHeadlineFacts {
  status: string;
  firstScreen: FirstScreenAnswer;
  nextAction?: NextAction | null;
  goalInfo?: { goal?: unknown } | null;
  depInfo?: { total: number; state: string; remaining: number } | null;
  effBudgetTok?: number | null;
  taskEstimate?: { basedOn: number; tokens: number; steps: number } | null;
  liveStatus?: { step?: unknown } | null;
  stepsLedger?: { used?: number | null; estimate?: number | null } | null;
  familyChildren?: ReadonlyArray<{ status?: string; title?: string }> | null;
  injectionSummary?: ReadonlyArray<{ source?: string; tokens?: number }> | null;
  curRatio?: number | null;
  pauseReasonCode?: string | null;
  pauseNote?: string | null;
  awaitingInput?: boolean;
  autoResume?: unknown;
  completionQuality?: Record<string, unknown> | null;
  completionEngine?: { score?: unknown; via?: unknown } | null;
  delivs?: ReadonlyArray<{ name?: string; is_primary?: unknown; acceptance_verified?: unknown }> | null;
  failureReason?: unknown;
  modelText?: string | null;
  modelTitle?: string | null;
  efficiency?: TaskHeadlineInput['efficiency'];
  archiveReason?: string | null;
  conclusion?: string | null;
}

export function buildTaskHeadlineView(f: TaskHeadlineFacts): TaskHeadlineView | null {
  return buildTaskHeadline({
    status: f.status,
    firstScreen: f.firstScreen,
    nextAction: f.nextAction ?? null,
    goalInfo: f.goalInfo ?? null,
    depInfo: f.depInfo
      ? { state: f.depInfo.total > 0 ? f.depInfo.state : 'met', total: f.depInfo.total, remaining: f.depInfo.remaining }
      : { state: 'met', total: 0, remaining: 0 },
    effBudgetTok: f.effBudgetTok ?? null,
    taskEstimate: f.taskEstimate && f.taskEstimate.basedOn > 0
      ? { tokens: f.taskEstimate.tokens, steps: f.taskEstimate.steps, basedOn: f.taskEstimate.basedOn }
      : null,
    liveStatus: f.liveStatus ?? null,
    stepsLedger: f.stepsLedger ?? null,
    familyChildren: f.familyChildren ?? [],
    injectionSummary: f.injectionSummary ?? [],
    curRatio: f.curRatio ?? null,
    pause: {
      code: f.pauseReasonCode ?? null,
      note: f.pauseNote ?? null,
      awaitingInput: f.awaitingInput === true,
      autoResume: (f.autoResume ?? null) as { due?: boolean | null; grants?: number | null; limit?: number | null } | null,
    },
    completionQuality: f.completionQuality ?? null,
    completionEngine: f.completionEngine ?? null,
    delivs: f.delivs ?? [],
    failureReason: f.failureReason,
    modelText: f.modelText ?? null,
    modelTitle: f.modelTitle ?? null,
    efficiency: f.efficiency ?? null,
    archiveReason: f.archiveReason ?? null,
    conclusion: f.conclusion ?? null,
  });
}
