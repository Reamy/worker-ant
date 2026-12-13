/**
 * zx_20261211_5 S3（治 T7）·「预算账位」：任务详情首屏的预算读 + 写操作区。
 *
 * 病根（S1 基线账本 T7）：预算读数藏在收尾段（默认关）→ TaskCost 自带折叠 → 点「编辑」才出表单，
 *   写口埋三层；且任务未设预算时 `TaskBudgetHint` 直接 `return null`——首屏看不到任何预算数字。
 *
 * 本组件把「读」和「写」提到首屏一条：
 *   - 常显「生效上限 N（来源：全局策略 / 任务预算）· 真实已用 M」；
 *     未设任务预算时写「未设 · 沿用全局策略 N」（N = 全局策略数值，来自 `settings['policy.budget_tokens']`）。
 *   - 右侧「调整」展开小面板：改任务级 Token 上限 / 费用上限（沿用页面的 `ctxForm` 与 `handleSaveContext` 保存路径），
 *     写前预览「改后谁先停」，写后回执新上限。
 *
 * 铁律（方案 §5 S3）：
 *   - 读数**只认 `effectiveBudgetOf`**（与 `TaskBudgetHint` 同一函数，不新增第二份算法）；
 *   - 任务级 Token 预算的真源是 `context_json.max_tokens_per_task`（写口落下的字段），
 *     而 `budget_max_tokens` 是执行镜像——本组件读真源，故「改任务预算 → 生效上限随之变化」成立；
 *   - 预算编辑入口只留首屏这一处，`TaskCost` 的编辑表单只保留形态覆盖等其余字段；
 *   - 策略暂停的 `PolicyPauseBanner` 改的是**全局策略**，本组件改的是**任务级预算**，界面文案说清两者独立。
 */
import { useState, type ReactNode } from 'react';
import { SlidersHorizontal, Check, X } from 'lucide-react';
import { effectiveBudgetOf } from '../../../../src/main/core/effective-budget.js';
import { formatTokens, formatMoney } from '../../lib/format';
import { useSettings } from '../../lib/settingsStore';
import type { TaskCtxForm } from './TaskCost';

/** 与 TaskBudgetHint 同款：context_json 可能是对象，也可能是 JSON 字符串，统一解出可索引记录。 */
function parseCtx(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  try { return JSON.parse(String(raw ?? '{}')) as Record<string, unknown>; } catch { return {}; }
}

export default function TaskBudgetSeat(props: {
  // zx_20261212_2 修复：只读 `context_json`——用窄形状，`TaskItem` 可直接赋入（不必强转/放宽整对象）。
  task: { context_json?: unknown };
  /** zx_20261212_2 B7（F27）：项目级预算——任务未设时先沿用它，再回落全局策略。 */
  projectBudget?: { max_tokens_per_task?: number; max_cost_usd_per_task?: number };
  ctxForm: TaskCtxForm;
  setCtxForm: (v: TaskCtxForm) => void;
  onSaveContext: () => void | Promise<void>;
}): ReactNode {
  const settings = useSettings();
  const ctx = parseCtx(props.task.context_json);
  // 任务级预算真源（写口 `tasks.context` 落的是这两个字段），区别于执行镜像 budget_max_tokens / budget_max_cost。
  const taskTokens = Number(ctx.max_tokens_per_task) || 0;
  const taskCost = Number(ctx.max_cost_usd_per_task) || 0;
  const projectTokens = Number(props.projectBudget?.max_tokens_per_task) || 0;
  const projectCost = Number(props.projectBudget?.max_cost_usd_per_task) || 0;
  // zx_20261213_1 F10/F11：累计调用/重跑（stepsUsed 只记最后一次 run，token 跨 run 累计）。
  const usageMetrics = (ctx.execution_metrics ?? {}) as { callsTotal?: number; runsTotal?: number };
  const callsTotal = Number(usageMetrics.callsTotal) || 0;
  const runsTotal = Number(usageMetrics.runsTotal) || 0;
  const policyTokens = Number(settings['policy.budget_tokens']) || 3_000_000;
  const gateMode = String(ctx.budget_gate_mode ?? '');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);

  // 只认 effectiveBudgetOf 一处算法；用「当前值 / 草稿值」分别算「现在」与「改后」。
  const viewOf = (tokens: number, cost: number) => effectiveBudgetOf({
    taskTokensUsed: Number(ctx.tokens_used) || 0,
    taskCostUsed: Number(ctx.cost_used) || 0,
    taskMaxTokens: tokens,
    projectMaxTokens: projectTokens,
    taskMaxCost: cost,
    projectMaxCost: projectCost,
    policyTokens,
    gateMode,
  });

  const view = viewOf(taskTokens, taskCost);
  const draftTokens = Number(props.ctxForm.max_tokens_per_task) || 0;
  const draftCost = Number(props.ctxForm.max_cost_usd_per_task) || 0;
  const preview = viewOf(draftTokens, draftCost);

  const srcLabel = view.tokenSource === 'task' ? '任务预算'
    : view.tokenSource === 'project' ? '项目预算'
      : view.tokenSource === 'policy' ? '全局策略' : '未设';

  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      await props.onSaveContext();
      setReceipt(
        draftTokens > 0 || draftCost > 0
          ? `已保存：Token 上限 ${draftTokens > 0 ? formatTokens(draftTokens) : '未设'}${draftCost > 0 ? ` · 费用上限 ${formatMoney(draftCost, { digits: 2 })}` : ''}`
          : `已保存：任务预算已清空（沿用${projectTokens > 0 ? '项目预算' : '全局策略'}）`,
      );
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-surface rounded-control border p-3 mb-3">
      <div className="flex items-center gap-2 flex-wrap">
        <SlidersHorizontal className="w-4 h-4 text-accent shrink-0" />
        <span className="text-sm font-medium text-ink-soft">预算</span>
        {/* 常显读数：生效上限 + 来源 + 真实已用；未设任务预算也显示（含「未设」与全局策略数值）。 */}
        <span className="text-mini text-ink-soft flex items-center gap-1 flex-wrap">
          {view.tokenSource === 'none' ? (
            <span>未设预算</span>
          ) : (
            <>
              <span className="text-ink-mute">生效 Token 上限</span>
              <span className="font-mono">{formatTokens(view.effectiveTokenLimit)}</span>
              <span>（{srcLabel}{view.tokenSource === 'project' ? '；任务未设' : ''}）</span>
            </>
          )}
          <span className="text-ink-mute">· 累计真实已用 <span className="font-mono">{formatTokens(Number(ctx.tokens_used) || 0)}</span>
            {callsTotal > 0 ? <span className="text-ink-mute">（{callsTotal} 次调用{runsTotal > 1 ? ` / ${runsTotal} 次重跑` : ''}）</span> : null}
          </span>
        </span>
        <button type="button" onClick={() => { setOpen((v) => !v); setReceipt(null); }} className="ml-auto text-micro px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper shrink-0">
          {open ? '收起' : '调整'}
        </button>
      </div>

      {open && (
        <div className="mt-2 pt-2 border-t space-y-2">
          {/* 写前对照：当前生效上限与来源。 */}
          <p className="text-mini text-ink-mute">
            当前生效：{view.effectiveTokenLimit > 0 ? `${formatTokens(view.effectiveTokenLimit)}（${srcLabel}）` : '未设'}；真实已用 {formatTokens(Number(ctx.tokens_used) || 0)}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label className="text-xs font-medium">Token 预算（任务级，留空 = 沿用项目预算/全局策略）</label>
              <input type="number" value={props.ctxForm.max_tokens_per_task} onChange={(e) => props.setCtxForm({ ...props.ctxForm, max_tokens_per_task: e.target.value })} className="w-full px-2 py-1 border rounded text-xs mt-0.5" placeholder="如 8000000" />
            </div>
            <div>
              <label className="text-xs font-medium">费用预算（¥ 人民币/任务，留空 = 不设金额闸）</label>
              <input type="number" step="0.01" value={props.ctxForm.max_cost_usd_per_task} onChange={(e) => props.setCtxForm({ ...props.ctxForm, max_cost_usd_per_task: e.target.value })} className="w-full px-2 py-1 border rounded text-xs mt-0.5" placeholder="留空 = 不设金额闸" />
            </div>
          </div>
          {/* 写前预览：「改后谁先停」。 */}
          <p className="text-mini text-ink-soft">
            改后谁先停：{preview.tokenSource === 'none'
              ? '未设'
              : `${preview.tokenSource === 'task' ? '任务预算' : preview.tokenSource === 'project' ? '项目预算' : '全局策略'} ${formatTokens(preview.effectiveTokenLimit)}`}
            {preview.warning ? <span className="text-warn">（{preview.warning}）</span> : null}
          </p>
          {/* 三级来源：任务 > 项目 > 全局策略。 */}
          <p className="text-micro text-ink-mute">来源优先级：任务预算 &gt; 项目预算 &gt; 全局策略；任务留空时先沿用项目预算，项目也没有才用全局策略。</p>
          {receipt && <p className="text-mini text-ok" role="status">{receipt}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="px-2 py-1 border rounded text-xs hover:bg-paper"><X className="w-3 h-3 inline" />取消</button>
            <button type="button" onClick={() => void save()} disabled={busy} className="px-2 py-1 bg-accent text-paper rounded text-xs hover:bg-accent/90 disabled:opacity-50"><Check className="w-3 h-3 inline" />{busy ? '保存中…' : '保存'}</button>
          </div>
        </div>
      )}
    </div>
  );
}