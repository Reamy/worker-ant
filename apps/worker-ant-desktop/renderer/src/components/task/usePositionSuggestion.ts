/**
 * zx_20261128_2 B2：任务详情的「建议岗位」视图与采纳动作。
 *
 * 从 `TaskDetailPage` 抽出的原因有二：
 *   ① 详情页有行数棘轮（rr_zx_20261128_1 R7: ≤2353），新功能不该把页面重新撑大；
 *   ② 取数/派生/写口三件事与页面状态无关——同一条建议面在别处（任务行、评审卡）也能复用。
 *
 * 纯派生部分（`buildPositionSuggestionView`）不碰 React，可被受控回归直跑。
 */
import { useMemo, useState } from 'react';
import { positions as positionsApi } from '../../lib/ipc';
import { positionMatchSourceLabel, positionFallbackReasonLabel } from '../../../../src/main/core/position-match-labels.js';

export interface PositionSuggestionView {
  suggestion: {
    positionId: string;
    name: string;
    score?: number;
    matched: string[];
    canAdopt: boolean;
    suggestedIsCurrent: boolean;
  } | null;
  reason: string;
  parentDiff: boolean;
  parentDiffApplied: boolean;
  /** zx_20261128_3 P1-b：对端明确上报了岗位但不含该 id（经验注入可能不完整）。 */
  remotePositionMissing: boolean;
}

interface SuggestionTask {
  id?: string;
  status?: string;
  context_json?: string;
}

interface PositionOption {
  id: string;
  name: string;
}

/**
 * 把 `context_json` 里的建议面归一成一份可渲染视图。
 * 兼容两种写法：`position_suggested`（建单建议）与 `position_match.suggested`（拆解建议）。
 */
export function buildPositionSuggestionView(
  task: SuggestionTask | null | undefined,
  posOptions: ReadonlyArray<PositionOption>,
  currentPositionId: string | undefined,
): PositionSuggestionView {
  try {
    const ctx = JSON.parse(task?.context_json || '{}') as {
      position_match?: Record<string, unknown>;
      position_suggested?: Record<string, unknown>;
    };
    const pm = (ctx.position_match ?? {}) as Record<string, unknown>;
    const ps = (ctx.position_suggested ?? null) as Record<string, unknown> | null;
    const pmId = typeof pm.suggested === 'string' ? pm.suggested : '';
    const id = pmId || String((ps?.positionId as string) ?? '');
    const reason = positionFallbackReasonLabel(pm.reason);
    const parentDiff = pm.parent_diff === true;
    const parentDiffApplied = pm.parent_diff_applied === true;
    const remotePositionMissing = pm.remote_position_missing === true;
    if (!id) return { suggestion: null, reason, parentDiff, parentDiffApplied, remotePositionMissing };
    const name = String((ps?.name as string) ?? '') || posOptions.find((p) => p.id === id)?.name || id.slice(0, 8);
    const rawScore = typeof pm.score === 'number' ? pm.score : Number(ps?.score ?? 0);
    const score = Number.isFinite(rawScore) && rawScore > 0 ? rawScore : undefined;
    const matched = (Array.isArray(pm.matched) ? pm.matched : Array.isArray(ps?.matched) ? ps!.matched : []).map(String).slice(0, 3);
    // 已是当前岗位 / 引擎已采纳 / 任务已结束 ⇒ 不给可点动作（终态改岗会改写经验来路）。
    const terminal = task?.status === 'completed' || task?.status === 'archived';
    const suggestedIsCurrent = currentPositionId === id;
    const canAdopt = !suggestedIsCurrent && pm.applied !== true && !terminal;
    return { suggestion: { positionId: id, name, score, matched, canAdopt, suggestedIsCurrent }, reason, parentDiff, parentDiffApplied, remotePositionMissing };
  } catch {
    return { suggestion: null, reason: '', parentDiff: false, parentDiffApplied: false, remotePositionMissing: false };
  }
}

export function usePositionSuggestion(opts: {
  task: SuggestionTask | null | undefined;
  posOptions: ReadonlyArray<PositionOption>;
  currentPositionId: string | undefined;
  reload: (taskId: string) => Promise<void>;
  onError: (err: unknown) => void;
}): {
  view: PositionSuggestionView;
  adopting: boolean;
  adopt: (taskId: string, positionId: string) => Promise<void>;
  matchSourceLabel: string;
} {
  const { task, posOptions, currentPositionId, reload, onError } = opts;
  const [adopting, setAdopting] = useState(false);
  const matchSourceLabel = positionMatchSourceLabel((() => {
    try {
      return (JSON.parse(task?.context_json || '{}') as { position_match?: { source?: unknown } }).position_match?.source;
    } catch { return ''; }
  })());
  const view = useMemo(
    () => buildPositionSuggestionView(task, posOptions, currentPositionId),
    [task, task?.context_json, task?.status, posOptions, currentPositionId],
  );
  async function adopt(taskId: string, positionId: string): Promise<void> {
    if (!taskId || !positionId || adopting) return;
    setAdopting(true);
    try {
      await positionsApi.adoptSuggestion(taskId, positionId);
      await reload(taskId);
    } catch (err) {
      onError(err);
    } finally {
      setAdopting(false);
    }
  }
  return { view, adopting, adopt, matchSourceLabel };
}
