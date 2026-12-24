import type { TaskDetailState } from '../../hooks/useTaskDetailState';
import { formatCostCacheLine } from '../../../../src/main/core/cost-cache-view.js';
import { buildStepCostView, type StepCostRow } from '../../../../src/main/core/step-cost-view.js';
import { formatTokens } from '../../lib/format';

/**
 * 任务详情页「每步成本/缓存/档位明细」区块（zx_20261221_1 S3 填充；S1 的占位壳）。
 *
 * 落点：既有汇总「成本与缓存」行（`TaskContextLedger` 里的那一行汇总锚点）**之下**，
 * 逐步骤列出 `cacheReadTokens / cacheMissTokens / promptTokens / cost / tier / switchReason` 与
 * miss 突增小标（`missSpike`）；账头有 `step_models.flashUnavailableReason` 时如实回显「未启用 flash 的原因」。
 *
 * 三条边界（承方案 §2 S3）：
 *   · **不新增 IPC 字段**：直接用既有 `TaskDetailState.ctx`（`context_json`）喂 core 纯函数
 *     `buildStepCostView` 派生，与 rr 同引这一份（一个词一个用法）；
 *   · **读不到显示「未采集」，不显示 0**：`null` 就是没有这个数（缺 `cacheReadTokens` 的步不会变成 0）；
 *   · 汇总行沿用 `formatCostCacheLine`（文案唯一生成口），不另写一份格式。
 */
function fmtTok(n: number | null): string {
  return n === null ? '未采集' : formatTokens(n);
}

function fmtCost(n: number | null): string {
  return n === null ? '未采集' : `¥${n.toFixed(4)}`;
}

/** 一行：一步的档位/模型/cacheRead/miss/prompt/费用 + 档位理由 + miss 突增小标。 */
function StepCostLine({ r }: { r: StepCostRow }) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-mini text-ink-soft border-t border-line pt-1 first:border-t-0 first:pt-0"
      data-step-cost-row=""
    >
      <span className="font-mono text-ink shrink-0">
        #{r.step ?? '?'}{r.attempt !== null && r.attempt > 1 ? `×${r.attempt}` : ''}
      </span>
      <span
        className={`text-micro px-inline py-hair rounded-full shrink-0 ${
          r.tier === 'flash' ? 'bg-ok-soft text-ok' : 'bg-accent-soft text-accent'
        }`}
        title="实际执行档位（flash 轻算力 / pro 强算力）"
      >
        {r.tier ?? '未采集'}
      </span>
      <span className="truncate text-micro" title={r.model ?? ''}>{r.model ?? '未采集'}</span>
      <span className="shrink-0">cacheRead <span className="font-mono text-ink">{fmtTok(r.cacheReadTokens)}</span></span>
      <span className="shrink-0">miss <span className="font-mono text-ink">{fmtTok(r.cacheMissTokens)}</span></span>
      <span className="shrink-0">prompt <span className="font-mono text-ink">{fmtTok(r.promptTokens)}</span></span>
      <span className="shrink-0">费用 <span className="font-mono text-ink">{fmtCost(r.cost)}</span></span>
      {r.switchReason && <span className="shrink-0 text-ink-mute">档位理由 {r.switchReason}</span>}
      {r.fallbackReason && (
        <span className="shrink-0 text-warn" title={r.fallbackReason}>回落：{r.fallbackReason}</span>
      )}
      {r.missSpike && (
        <span
          className="text-micro px-inline py-hair rounded-full bg-warn-soft/70 text-warn shrink-0"
          data-miss-spike=""
          title="本步 cacheMissTokens 超过前 5 步中位的 5 倍（稳定前缀边界被打破的信号）"
        >
          miss 突增
        </span>
      )}
    </div>
  );
}

export default function TaskCostSection({ p }: { p: TaskDetailState }) {
  const view = buildStepCostView(p.ctx);
  if (!view.hasStepModels) {
    return (
      <div className="bg-surface rounded-control border p-4" data-step-cost-section="">
        <p className="text-mini font-medium">每步成本与缓存明细</p>
        <p className="text-micro text-ink-mute mt-1">
          未采集：本任务没有步级模型账（旧任务 / 未走步级路由）——读不到不补 0。
        </p>
      </div>
    );
  }
  return (
    <div className="bg-surface rounded-control border p-4" data-step-cost-section="">
      <div className="flex flex-wrap items-center gap-1 font-medium text-mini">
        每步成本与缓存明细
        <span className="text-micro font-normal text-ink-mute">
          （{view.steps.length} 步 · 逐项取自 step_models.steps[]，读不到显示「未采集」）
        </span>
      </div>
      <p className="text-micro text-ink-mute mt-1" data-step-cost-summary="">
        汇总：{formatCostCacheLine(view.summary)}
        {view.flashModel ? ` · flash 档 ${view.flashModel}` : ''}
      </p>
      {view.flashUnavailableReason && (
        <p className="text-micro text-ink-mute mt-1" data-flash-unavailable-reason="">
          未启用 flash：{view.flashUnavailableReason}
        </p>
      )}
      <div className="mt-2 space-y-1">
        {view.steps.map((r, i) => <StepCostLine key={i} r={r} />)}
      </div>
      <p className="text-micro text-ink-mute mt-1">
        口径：miss = prompt − cacheRead（落账时派生）；miss 突增 = cacheMissTokens &gt; 前 5 步中位 × 5；
        缺字段写 null、不补 0（派生口径唯一在 core/step-cost-view.ts）。
      </p>
    </div>
  );
}
