/**
 * zx_20261205_4 B1「段」：任务头部的**拆分建议**（只读提示，不自动建单）。
 *
 * 判据在 `core/split-advice.ts`；本组件只做投影与一个「去方案里程碑」跳转。
 * 放在 `TaskMetaStrip` 内，避免 `TaskDetailPage` 行数棘轮。
 */
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { splitAdviceOf } from '../../../../src/main/core/split-advice.js';

function parseCtx(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  try { return JSON.parse(String(raw ?? '{}')) as Record<string, unknown>; } catch { return {}; }
}

export default function TaskSplitHint(props: { task: Record<string, unknown> }): ReactNode {
  const navigate = useNavigate();
  const task = props.task;
  const ctx = parseCtx(task.context_json);
  const desc = String(task.description ?? '');
  const requirementCount = desc.split('\n').filter((line) => /^\s*[-*]\s+\S/.test(line)).length;
  const milestones = ctx.milestones_without_child_tasks;
  const milestoneCount = Array.isArray(milestones) ? milestones.length : (ctx.plan_milestones_registered ? 1 : 0);
  const est = (ctx.task_estimate ?? {}) as { steps?: number; tokens?: number };
  const advice = splitAdviceOf({
    estimatedSteps: Number(est.steps) || 0,
    estimatedTokens: Number(est.tokens) || 0,
    actualTokens: Number(ctx.tokens_used) || 0,
    requirementCount,
    milestoneCount,
    maxSteps: Number(ctx.max_steps) || 0,
  });
  if (!advice.suggest) return null;
  const parentId = String(task.parent_task_id ?? '');
  const maxSteps = Number(ctx.max_steps) || 0;
  return (
    <p className="text-mini text-warn mt-1 flex items-center gap-1.5 flex-wrap">
      <span className="font-medium">建议拆分</span>
      <span>{advice.reasons.join(' · ')}；建议按里程碑拆 {advice.segments} 段{maxSteps > 0 ? `，避免一次跑满 ${maxSteps} 步` : ''}。</span>
      {parentId && (
        <button type="button" onClick={() => navigate(`/tasks/${parentId}`)} className="underline text-accent hover:text-accent">
          去方案里程碑
        </button>
      )}
    </p>
  );
}
