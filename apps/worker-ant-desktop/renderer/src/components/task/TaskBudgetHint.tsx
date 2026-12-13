/**
 * zx_20261205_4 D2「闸」：任务头部的**生效预算**读数（只读，不改用户设置）。
 *
 * 说清三件事：真实闸开启时谁先停（全局策略 vs 任务预算）、当前是 real 还是 legacy、
 * 真实已用多少。策略低于任务预算时给一行 WARN（如 3M < 4M）。
 */
import type { ReactNode } from 'react';
import { effectiveBudgetOf } from '../../../../src/main/core/effective-budget.js';
import { formatTokens } from '../../lib/format';
import { useSettings } from '../../lib/settingsStore';

function parseCtx(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  try { return JSON.parse(String(raw ?? '{}')) as Record<string, unknown>; } catch { return {}; }
}

export default function TaskBudgetHint(props: { task: Record<string, unknown> }): ReactNode {
  const settings = useSettings();
  const ctx = parseCtx(props.task.context_json);
  // zx_20261212_2 B7（F27）：任务级 > 项目级 > 全局策略。执行镜像 `budget_max_tokens` 是“生效预算”
  //   的快照，任务未设时它通常等于项目预算，作项目级回退用；任务级真源仍是 `max_tokens_per_task`。
  const mirrorTokens = Number(ctx.budget_max_tokens) || 0;
  const taskTokens = Number(ctx.max_tokens_per_task) || 0;
  const taskCost = Number(ctx.max_cost_usd_per_task) || Number(ctx.budget_max_cost) || 0;
  if (mirrorTokens <= 0 && taskTokens <= 0 && taskCost <= 0) return null;
  const policyTokens = Number(settings['policy.budget_tokens']) || 3_000_000;
  const view = effectiveBudgetOf({
    taskTokensUsed: Number(ctx.tokens_used) || 0,
    taskCostUsed: Number(ctx.cost_used) || 0,
    taskMaxTokens: taskTokens,
    projectMaxTokens: mirrorTokens,
    taskMaxCost: Number(ctx.max_cost_usd_per_task) || 0,
    projectMaxCost: Number(ctx.budget_max_cost) || 0,
    policyTokens,
    gateMode: String(ctx.budget_gate_mode ?? ''),
  });
  const srcLabel = view.tokenSource === 'task' ? '任务预算' : view.tokenSource === 'project' ? '项目预算' : view.tokenSource === 'policy' ? '全局策略' : '未设';
  return (
    <p className="text-mini text-ink-mute mt-1 flex items-center gap-1.5 flex-wrap">
      <span className="font-medium text-ink-soft">生效 Token 上限</span>
      <span className="font-mono">{view.effectiveTokenLimit > 0 ? formatTokens(view.effectiveTokenLimit) : '未设'}</span>
      <span>（{srcLabel}）</span>
      <span>· 真实已用 <span className="font-mono">{formatTokens(Number(ctx.tokens_used) || 0)}</span> / 生效预算 <span className="font-mono">{formatTokens(view.effectiveTokenLimit)}</span></span>
      <span className={`px-1.5 py-0.5 rounded-full ${view.gateMode === 'real' ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}>
        {view.gateMode === 'real' ? '真实闸' : '旧口径（迁移宽限）'}
      </span>
      {view.warning && <span className="text-warn w-full">⚠ {view.warning}</span>}
    </p>
  );
}
