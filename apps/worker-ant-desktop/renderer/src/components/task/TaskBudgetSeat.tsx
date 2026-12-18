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
import type { TaskArchetype } from '../../../../src/main/core/task-archetype.js';
// zx_20261213_3 S5「做准」：步数 / Token / 预算水位**只经 `exec-metrics` 一处派生**（与账本同一份）。
import { deriveExecMetricsView, budgetWaterOf } from '../../../../src/main/core/exec-metrics.js';
// zx_20261214_2 S5：预估 / 实际 / 偏差三数的**唯一拼装点**——只收上面那份 `execView`，不另读一份 ctx。
import { estimateBiasOf } from '../../lib/estimate-bias';
// zx_20261218_1 S3「估算-预算-步数同尺」：开工估算 vs 当前生效上限的**唯一一把尺**（纯函数·零依赖零 IO）。
//   本组件只把 execView 的估算数与 view.effectiveTokenLimit、execView.maxSteps 这两个上限喂进去，不重算 ratio。
import { estimateBudgetView } from '../../../../src/main/core/estimate-budget-view.js';
import { formatTokens, formatMoney } from '../../lib/format';
import { useSettings, patchSetting } from '../../lib/settingsStore';
import { invoke } from '../../lib/ipc';

/** 与 TaskBudgetHint 同款：context_json 可能是对象，也可能是 JSON 字符串，统一解出可索引记录。 */
function parseCtx(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  try { return JSON.parse(String(raw ?? '{}')) as Record<string, unknown>; } catch { return {}; }
}

export interface TaskCtxForm {
  max_tokens_per_task: string;
  max_cost_usd_per_task: string;
}

export default function TaskBudgetSeat(props: {
  // zx_20261212_2 修复：只读 `context_json`——用窄形状，`TaskItem` 可直接赋入（不必强转/放宽整对象）。
  task: { context_json?: unknown };
  /** zx_20261212_2 B7（F27）：项目级预算——任务未设时先沿用它，再回落全局策略。 */
  projectBudget?: { max_tokens_per_task?: number; max_cost_usd_per_task?: number };
  /** zx_20261213_3 S5：运行中实时读数（引擎心跳）——有值时覆盖落账值，水位随步实时变化。 */
  live?: { tokensUsed?: number | null; stepsUsed?: number | null } | null;
  ctxForm: TaskCtxForm;
  setCtxForm: (v: TaskCtxForm) => void;
  onSaveContext: () => void | Promise<void>;
  /** zx_20261217_1 B3（修 M-25）：统一「预算与运行参数」账位——费用读数/费用水位并入同一席（原在 TaskCost 折叠卡）。 */
  costUsed?: number;
  costMax?: number;
  costUsageRatio?: number;
  costBand?: number;
  costSrcLabel?: string;
  costNoCapKnown?: boolean;
  costGateReason?: 'active' | 'no_cap' | 'no_price' | undefined;
  costEstimate?: { cost?: number; model?: string; inputTokens?: number; outputTokens?: number };
  /** 执行形态覆盖（原藏在 TaskCost 折叠区 showContext 内，现提升为与预算同级常显）。 */
  archetypeOverride: string;
  onArchetypeOverride: (next: string) => void;
  archetypeOptions: Array<{ value: TaskArchetype; label: string }>;
}): ReactNode {
  const settings = useSettings();
  const ctx = parseCtx(props.task.context_json);
  // 任务级预算真源（写口 `tasks.context` 落的是这两个字段），区别于执行镜像 budget_max_tokens / budget_max_cost。
  const taskTokens = Number(ctx.max_tokens_per_task) || 0;
  const taskCost = Number(ctx.max_cost_usd_per_task) || 0;
  const projectTokens = Number(props.projectBudget?.max_tokens_per_task) || 0;
  const projectCost = Number(props.projectBudget?.max_cost_usd_per_task) || 0;
  // zx_20261213_3 S5「做准」：步数 / Token / 累计调用**只认 `deriveExecMetricsView` 一处**——
  //   运行中带 props.live（心跳实时），收口后读同一份落账；本组件不再自读 tokens_used 另算一份。
  const execView = deriveExecMetricsView(ctx, props.live ?? null);
  // zx_20261214_2 S5：预估 / 实际 / 偏差**三项同出上面这一份 `execView`**（`source` 恒为 'exec-metrics'）：
  //   运行中 `execView` 已把心跳 live 值覆盖进来（取 live、不取落账），收口后读落账；
  //   本组件不读 `task_estimate` / `execution_metrics` 第二遍，也不在这里做任何取值决策。
  const estBias = estimateBiasOf(execView);
  const callsTotal = execView.callsTotal;
  const runsTotal = execView.runsTotal;
  const policyTokens = Number(settings['policy.budget_tokens']) || 3_000_000;
  const gateMode = String(ctx.budget_gate_mode ?? '');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);

  // 只认 effectiveBudgetOf 一处算法；用「当前值 / 草稿值」分别算「现在」与「改后」。
  const viewOf = (tokens: number, cost: number) => effectiveBudgetOf({
    // zx_20261213_3 S5：已用口径也走 `execView`（实时值优先），与显示行同一份，不另读上下文。
    taskTokensUsed: execView.tokensUsed,
    taskCostUsed: Number(ctx.cost_used) || 0,
    taskMaxTokens: tokens,
    projectMaxTokens: projectTokens,
    taskMaxCost: cost,
    projectMaxCost: projectCost,
    policyTokens,
    gateMode,
  });

  const view = viewOf(taskTokens, taskCost);
  // zx_20261213_3 S5「预算水位」：已用 / 生效上限 → 水位与剩余，换算只经 `budgetWaterOf`。
  const water = budgetWaterOf(execView.tokensUsed, view.effectiveTokenLimit);
  // zx_20261218_1 S3「估算-预算-步数同尺」：开工估算 vs 当前生效上限**同一把尺**（17_4 台账 M-21）——
  //   估算数取上面那份 `execView`（与预估项同一真源，不另读 ctx），上限取 `view.effectiveTokenLimit` 与
  //   `execView.maxSteps`（zx_20261218_2 B3：步数上限由 exec-metrics 单读点派生，账位不直读 ctx.max_steps）；
  //   档位 / 倍数 / 一行文案全部由纯函数 `estimateBudgetView` 给出，本组件**不重算 ratio**。
  const estBudget = estimateBudgetView({
    estimateTokens: execView.estimateTokens,
    estimateSteps: execView.estimateSteps,
    budgetMaxTokens: view.effectiveTokenLimit,
    maxSteps: execView.maxSteps,
  });
  // zx_20261217_1 B3（修 M-25）：费用水位与 Token 水位同一席位（读值由页面按既有 exec-metrics/cost 口径传入）。
  const costUsedNum = props.costUsed;
  const costMaxNum = props.costMax;
  const costWaterPct = props.costUsageRatio != null ? Math.max(0, Math.min(1, props.costUsageRatio))
    : (costMaxNum != null && costMaxNum > 0 && costUsedNum != null ? Math.max(0, Math.min(1, costUsedNum / costMaxNum)) : null);
  const costBandNow = props.costBand ?? 0;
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

  /** zx_20261216_1 B2（M-18/M-20）：把全局策略硬停阈值同步到任务/项目 Token 上限（一键解除「设置 40M 却按 20M 停」）。 */
  const syncPolicyToBase = async (): Promise<void> => {
    const base = Math.max(draftTokens > 0 ? draftTokens : taskTokens, projectTokens);
    const target = Math.max(1, base);
    setSyncing(true);
    try {
      await invoke('settings:set', 'policy.budget_tokens', String(target));
      patchSetting('policy.budget_tokens', String(target));
      setReceipt(`已同步全局策略 Token 上限为 ${formatTokens(target)}（与任务/项目预算对齐）`);
    } catch (e) {
      setReceipt(`同步失败：${(e as Error)?.message || String(e)}`);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="bg-surface rounded-control border p-3 mb-3">
      <div className="flex items-center gap-2 flex-wrap">
        <SlidersHorizontal className="w-4 h-4 text-accent shrink-0" />
        <span className="text-sm font-medium text-ink-soft">预算与运行参数</span>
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
          <span className="text-ink-mute">· 累计真实已用 <span className="font-mono">{formatTokens(execView.tokensUsed)}</span>
            {callsTotal > 0 ? <span className="text-ink-mute">（{callsTotal} 次调用{runsTotal > 1 ? ` / ${runsTotal} 次重跑` : ''}）</span> : null}
          </span>
          {/* zx_20261213_3 S5：预算水位常驻——运行中随心跳实时变（`props.live` 覆盖落账值）；未设上限只见已用。 */}
          <span data-first-screen-badge="budget-water" className="text-ink-mute">
            · 预算水位 {water.waterPct == null
              ? '未设上限'
              : <><span className={`font-mono ${water.waterPct >= 0.95 ? 'text-bad' : water.waterPct >= 0.7 ? 'text-warn' : 'text-ok'}`}>{Math.round(water.waterPct * 100)}%</span>
                <span className="text-ink-mute">（剩余 {(water.remainingTokens ?? 0) < 0 ? '已超 ' : ''}{formatTokens(Math.abs(water.remainingTokens ?? 0))} · {execView.stepsUsed} 步{execView.live ? ' · 运行中' : ''}）</span></>}
          </span>
          {/* zx_20261214_2 S5（治 G3 的「看得见」）：预估 / 实际 / 偏差三项**就地并列**在步数·Token·水位这一行旁。
              三数同出 `execView`（`exec-metrics` 一份真源）：运行中取心跳 live 值、收口后读落账；
              三项都取不到时整行只写「未采集」（不编 0）。偏差着色走既有 `estBiasToneOf` 分档 token，零新增色。 */}
          {/* zx_20261217_1 B3（修 M-25）：费用读数与费用水位并入同一预算席位（不再散落首屏/折叠卡）。 */}
          <span data-first-screen-badge="cost-water" className="text-ink-mute" title="费用口径：cost_used / budget_max_cost（费用上限来源同 Token 预算三级来源）">
            · 费用（¥ 人民币）已用 <span className="font-mono">{costUsedNum != null ? formatMoney(costUsedNum, { digits: 4 }) : (props.costEstimate?.cost != null ? formatMoney(props.costEstimate.cost, { digits: 4 }) : '未收口计账')}</span>
            {costMaxNum != null && costMaxNum > 0
              ? <> / {formatMoney(costMaxNum, { digits: 2 })}{props.costSrcLabel ?? ''} · 费用水位 <span className={`font-mono ${(costWaterPct ?? 0) >= 0.95 ? 'text-bad' : (costWaterPct ?? 0) >= 0.7 ? 'text-warn' : 'text-ok'}`}>{costWaterPct == null ? '—' : `${Math.round(costWaterPct * 100)}%`}</span></>
              : (props.costNoCapKnown ? <>（未设置金额上限，仅 Token 闸）</> : null)}
          </span>
          <span
            data-first-screen-badge="estimate-bias"
            className="text-ink-mute"
            title={[
              '预估 = 开工预估步数（task_estimate.steps）；实际 = 已用步数；偏差 = 实际 vs 预估 token 偏差%。',
              '三项同出 exec-metrics 一份真源（deriveExecMetricsView）：运行中取心跳实时值，收口后读落账。',
              estBias.estBiasLive ? '当前偏差取自运行中实时值（非落账）。' : '',
            ].filter(Boolean).join('\n')}
          >
            · {estBias.missing
              ? '未采集'
              : estBias.parts.map((p, i) => (
                <span key={p.key} data-estimate-bias-part={p.key} className={p.tone}>{i > 0 ? ' · ' : ''}{p.text}</span>
              ))}
          </span>
          {/* zx_20261218_1 S3（治 17_4 M-21）：估算 vs 当前生效上限**一行讲清**（同尺纯函数 `estimateBudgetView`）。
              估算超预算时如实说「已超预算」，但**不加预算**——改预算仍须用户拍板（走右侧「调整」）。
              缺估算时如实写「未采集」，不编 0。 */}
          <span
            data-first-screen-badge="estimate-budget"
            className={estBudget.level === 'over_budget' ? 'text-warn' : 'text-ink-mute'}
            title="开工估算（estimateTokens、estimateSteps）与当前生效上限（生效 Token 上限、max_steps）同一把尺（estimate-budget-view.ts）；超预算只提示，不改预算。"
          >
            · {estBudget.line}
          </span>
        </span>
        <button type="button" onClick={() => { setOpen((v) => !v); setReceipt(null); }} className="ml-auto text-micro px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper shrink-0">
          {open ? '收起' : '调整'}
        </button>
      </div>

      {/* zx_20261217_1 B3（修 M-25）：执行形态提升为账位常显行（原藏在 TaskCost 折叠区 showContext 内，入口太深）。 */}
      <div className="mt-1.5 flex items-center gap-2 flex-wrap text-xs">
        <label htmlFor="task-archetype-override" className="text-ink-mute">执行形态（覆盖）</label>
        <select
          id="task-archetype-override"
          value={props.archetypeOverride}
          onChange={(e) => { void props.onArchetypeOverride(e.target.value); }}
          className="px-2 py-0.5 border rounded text-xs bg-surface"
        >
          <option value="">按默认（自动判定）</option>
          {props.archetypeOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <span className="text-micro text-ink-mute">仅对下一次运行生效，不影响本轮已落的账。</span>
      </div>

      {open && (
        <div className="mt-2 pt-2 border-t space-y-2">
          {/* 写前对照：当前生效上限与来源。 */}
          <p className="text-mini text-ink-mute">
            当前生效：{view.effectiveTokenLimit > 0 ? `${formatTokens(view.effectiveTokenLimit)}（${srcLabel}）` : '未设'}；真实已用 {formatTokens(execView.tokensUsed)}（预算水位 {water.waterPct == null ? '未设上限' : `${Math.round(water.waterPct * 100)}%`}）
            {props.ctxForm.max_cost_usd_per_task ? `；草稿费用上限 ¥${props.ctxForm.max_cost_usd_per_task}` : ''}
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
            {preview.policyPreemptsTask && (
              <button
                type="button"
                onClick={() => void syncPolicyToBase()}
                disabled={syncing}
                className="ml-2 text-micro px-2 py-0.5 rounded border border-warn/40 text-warn hover:bg-warn-soft disabled:opacity-50"
                title="把全局策略 policy.budget_tokens 调到与任务/项目 Token 预算相同，避免策略闸更早把任务暂停"
              >
                {syncing ? '同步中…' : '同步全局策略上限到此值'}
              </button>
            )}
          </p>
          {/* 三级来源：任务 > 项目 > 全局策略。 */}
          <p className="text-micro text-ink-mute">来源优先级：任务预算 &gt; 项目预算 &gt; 全局策略；任务留空时先沿用项目预算，项目也没有才用全局策略。</p>
          {/* zx_20261217_1 B3：费用闸三态提示随账位同源（原在 TaskCost 折叠卡；口径与 main 落库三态原因一致）。 */}
          {props.costGateReason === 'no_price' && (
            <p className="text-micro text-warn">费用闸未生效：所选模型未配置单价，费用无法计量（仅 Token 闸生效）。可在「模型管理」为该模型配置单价。</p>
          )}
          {props.costGateReason === 'no_cap' && costUsedNum != null && (
            <p className="text-micro text-ink-mute">本任务未设金额上限：费用照常累计，仅按 Token 预算收敛。如需金额硬闸，可在上方「费用预算」填写。</p>
          )}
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