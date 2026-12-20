/**
 * S6 · 完成态三段（方案 `plans/improve/zx_20261202_1.md` §4.3.5「完成态重构（承 D1/D5）」）
 *
 * 方案原句：
 *   · 首屏顺序：**成果卡（件 + 验收摘要 + 下一步）→ 过程（折叠）→ 成本行**；
 *   · 成果卡不出现参数词；一句话说清"你要的东西在哪、能不能用、下一步点哪"。
 *
 * 为什么单独成组件而不是塞进 TaskDetailPage 的 JSX：
 *   任务详情页已有 2300+ 行、十余块卡片，直接在里面挪动顺序风险极高（且容易把既有块挪丢）。
 *   这里做成**完成态首屏摘要条**：三段的顺序、文案与"参数词不进成果卡"的边界都封在本文件内，
 *   页面只需在 `status === 'completed'` 时把它放在首位——顺序即由 JSX 位置保证。
 *
 * 三段职责（与下方既有详细块不重复，只做"首屏一眼"）：
 *   ① 成果卡：**几件、在哪、能不能用、下一步点哪**（不出现 tokens/context_json/exit_code 这类工程词）；
 *   ② 过程：默认**收起**（`<details>`，贡布里希「预期—修正」F1：先给结果图式，细节按需展开）；
 *   ③ 成本行：tokens / 质量分 / 费用 / 完成来源——参数信息只允许出现在这一段。
 *
 * 令牌纪律（承 S5）：只用既有 token 类（paper/surface/line/ink/accent/ok/warn/bad、rounded-card、
 *   text-sm/text-xs/text-micro），**不新造**第二套尺寸或颜色。
 */

import type { ReactElement } from 'react';
// zx_20261204_9 S3「标」：质量分文案唯一真源经 `lib/task-badges` 转出（与 main 的 quality-label 同引一份）。
import { qualityLabel } from '../../lib/task-badges';

/** 成果的最小形状（页面把 `DelivItem` 传进来即可，本组件不 import 页面类型） */
export interface CompletionDeliverable {
  id: string;
  name?: string;
  type?: string;
  file_path?: string | null;
  file_exists?: boolean | null;
}

export interface TaskCompletionDigestProps {
  /** 成果清单（本页已加载的那一批） */
  deliverables: CompletionDeliverable[];
  /** 成果总数（含未加载的页；0 时说明"无成果"是事实而不是没读） */
  deliverablesTotal: number;
  /** 验收摘要（无验收账 ⇒ null，如实显示"未记录验收"，不编 0/0 通过） */
  acceptance: {
    /** 引擎是否真核验过（`verified`）；false ⇒ "未核验"要如实说 */
    verified: boolean;
    criteriaTotal: number;
    passedTotal: number;
    /** 未达且**未被豁免**的条数 */
    failedCount: number;
    /** 用户已逐条豁免的条数 */
    waivedCount: number;
  } | null;
  /** 过程摘要所需的三个数（对话条数 / 步数 / 已跑时长文案） */
  conversationCount: number;
  stepCount: number;
  elapsedText: string;
  /** 成本行数据（参数词只在这一段出现） */
  tokens: number;
  qualityScore?: number | null;
  /** zx_20261204_9 S3：分值来路（finalize_task=收口自评）；缺键 ⇒ null ⇒ 按“质量”显示。 */
  qualityVia?: string | null;
  /** zx_20261219_4 S4：效率与浪费步一行（`context_json.completion_efficiency` 派生；缺 ⇒ null 不显示）。 */
  efficiencyText?: string | null;
  costText?: string | null;
  /** 下一步：打开产出物列表 */
  onOpenDeliverables: () => void;
  /** 下一步：打开首个成果（就地预览） */
  onOpenFirstDeliverable?: () => void;
  /** 下一步：跳到过程（执行流/日志）——展开折叠后仍可直达详细块 */
  onOpenProcess?: () => void;
  /** zx_20261214_1 B14（M27）：结论 / 目标达成（完成态唯一一块的组成部分）。 */
  conclusion: string | null;
  goal: string | null;
}

/**
 * 页面手上的**原始输入**（S6：任务详情页有行数棘轮，页面只递对象，形状判定封在本文件内）。
 *
 * 为什么要这道适配：`acceptanceCheck` 是 main 回包的**原始形状**（字段可能缺），
 * 「算不算核验过 / 几条未达（去掉已豁免）」这条推导只能有一处——
 * 页内再抄一遍就会出现"摘要说 3/3、详细块说 2/3"的第二份真源。
 */
export interface CompletionDigestInput {
  deliverables: CompletionDeliverable[];
  deliverablesTotal: number;
  /** 验收账原文（可为 null/undefined = 没有这份账；缺字段一律按"0 条 / 未核验"如实处理） */
  acceptanceCheck?: {
    checked_at?: string | null;
    criteria_total?: number | null;
    passed?: unknown[];
    failed?: Array<{ waived?: boolean }> | null;
  } | null;
  /** 用户已逐条豁免的条数（页面现算，转手递进来） */
  acceptanceWaivedCount: number;
  conversationCount: number;
  stepCount: number;
  /** 成本行用的 token 数 */
  tokens: number;
  qualityScore?: number | null;
  qualityVia?: string | null;
  /** zx_20261219_4 S4：`context_json.completion_efficiency`（效率 + waste 子账；旧任务缺 waste 键不补 0）。 */
  completionEfficiency?: unknown;
  /** zx_20261214_1 B14（M27）：结论 / 目标达成——并入完成态**唯一**一块（StateCoreInfo 的 completed 桶不再渲染）。 */
  conclusion?: string | null;
  goal?: string | null;
  /** 费用原值（元）；null/undefined ⇒ 成本行不显示费用 */
  cost?: number | null;
  onOpenDeliverables: () => void;
  onOpenFirstDeliverable?: () => void;
  onOpenProcess?: () => void;
}

/**
 * 原始输入 ⇒ 组件 props（验收摘要的推导**只在这里算一遍**）。
 *
 * 约定：`acceptanceCheck == null` ⇒ `acceptance: null`（界面如实显示"未记录验收"），
 * 绝不把"没读到账"渲染成"0/0 条达成"。
 */
export function completionDigestProps(input: CompletionDigestInput): TaskCompletionDigestProps {
  const a = input.acceptanceCheck;
  return {
    deliverables: input.deliverables,
    deliverablesTotal: input.deliverablesTotal,
    acceptance: a
      ? {
        verified: a.checked_at != null || (a.criteria_total ?? 0) > 0,
        criteriaTotal: a.criteria_total ?? 0,
        passedTotal: (a.passed ?? []).length,
        failedCount: (a.failed ?? []).filter((f) => (f as { waived?: boolean } | null)?.waived !== true).length,
        waivedCount: input.acceptanceWaivedCount,
      }
      : null,
    conversationCount: input.conversationCount,
    stepCount: input.stepCount,
    elapsedText: '',
    tokens: input.tokens,
    qualityScore: input.qualityScore ?? null,
    qualityVia: input.qualityVia ?? null,
    efficiencyText: efficiencyTextOf(input.completionEfficiency),
    costText: input.cost != null ? `¥${input.cost.toFixed(4)}` : null,
    onOpenDeliverables: input.onOpenDeliverables,
    onOpenFirstDeliverable: input.onOpenFirstDeliverable,
    onOpenProcess: input.onOpenProcess,
    conclusion: input.conclusion ?? null,
    goal: input.goal ?? null,
  };
}

/**
 * zx_20261219_4 S4：完成效率一行（只读 `completion_efficiency`，不重算、不补 0）。
 * 形如 `效率：步数 107/55（1.95×） · 撞墙 5 步（拒绝 5 · 错误 0 · 构建失败 0 · 重复 0）`；
 * 旧任务无 waste 子键 ⇒ 只写步数/估算；无 stepsUsed ⇒ null（不渲染）。
 */
export function efficiencyTextOf(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as { stepsUsed?: unknown; estimateSteps?: unknown; ratio?: unknown; toolDenials?: unknown; waste?: Record<string, unknown> | null };
  const used = Number(e.stepsUsed);
  if (!Number.isFinite(used) || used <= 0) return null;
  const est = Number(e.estimateSteps);
  const ratio = typeof e.ratio === 'number' && Number.isFinite(e.ratio) ? e.ratio : null;
  let text = `效率：步数 ${Math.floor(used)}${Number.isFinite(est) && est > 0 ? `/${Math.floor(est)}` : ''}${ratio != null ? `（${ratio}×）` : ''}`;
  const w = e.waste;
  if (w && typeof w === 'object') {
    const n = (k: string): number => { const v = Number(w[k]); return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0; };
    const total = n('denied') + n('tool_error') + n('build_failed') + n('repeat_call');
    if (total > 0) text += ` · 撞墙 ${n('wastedSteps') || total} 步（拒绝 ${n('denied')} · 错误 ${n('tool_error')} · 构建失败 ${n('build_failed')} · 重复 ${n('repeat_call')}）`;
  } else {
    const d = Number(e.toolDenials);
    if (Number.isFinite(d) && d > 0) text += ` · 工具拒绝 ${Math.floor(d)}`;
  }
  return text;
}

export default function TaskCompletionDigest(props: TaskCompletionDigestProps): ReactElement {
  const {
    deliverables, deliverablesTotal, acceptance,
    conversationCount, stepCount, elapsedText,
    tokens, qualityScore, qualityVia, costText, efficiencyText,
    onOpenDeliverables, onOpenFirstDeliverable, onOpenProcess,
    conclusion, goal,
  } = props;

  const first = deliverables[0];
  const total = Math.max(deliverablesTotal, deliverables.length);
  // "能不能用"：本地文件是否还在盘上（读不到就如实说"未核对"，不冒充可用）
  const firstUsable = first ? (first.file_exists === true ? '文件在盘上' : first.file_exists === false ? '文件已不在盘上' : '未核对文件位置') : '';

  return (
    <div className="space-y-3 mb-4">
      {/* S6-成果卡 —— 方案 §4.3.5 第 1 段：件 + 验收摘要 + 下一步（此段不出现工程参数词） */}
      <section
        id="completion-result-card"
        aria-label="完成成果卡"
        className="bg-surface border border-line rounded-card p-4 shadow-card"
      >
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-ok">已完成</span>
          <span className="text-sm text-ink">
            {total > 0 ? `产出 ${total} 件成果` : '没有登记成果'}
          </span>
          {first?.name && (
            <span className="text-xs text-ink-soft truncate max-w-[24rem]" title={first.name}>
              第一个：{first.name}
            </span>
          )}
          {first && <span className="text-micro text-ink-mute">{firstUsable}</span>}
        </div>

        <p className="mt-2 text-sm text-ink-soft">
          {total > 0
            ? '东西都在「产出物」里（可预览、可打开所在目录）；下面一行是验收结论。'
            : '这次没有落盘成果——如果本来就只要一段答复，看下面的对话即可。'}
        </p>
        {/* zx_20261214_1 B14（M27）：结论 / 目标达成并入本块——完成态只保留这一块“已完成”。 */}
        {conclusion && <p className="mt-2 text-sm text-ink-soft"><span className="text-xs text-ink-mute">结论：</span>{conclusion}</p>}
        {goal && <p className="mt-1 text-sm text-ink-soft"><span className="text-xs text-ink-mute">目标达成：</span>{goal}</p>}

        <div className="mt-2 flex items-center gap-2 flex-wrap text-xs">
          {acceptance ? (
            acceptance.verified ? (
              <span className={acceptance.failedCount > 0 ? 'text-bad font-medium' : 'text-ok font-medium'}>
                验收 {acceptance.passedTotal}/{acceptance.criteriaTotal} 条达成
                {acceptance.failedCount > 0 ? ` · 未达 ${acceptance.failedCount} 条` : ''}
                {acceptance.waivedCount > 0 ? ` · 已豁免 ${acceptance.waivedCount} 条` : ''}
              </span>
            ) : (
              <span className="text-warn font-medium">验收未核验（账上没有核对结论，不等于已通过）</span>
            )
          ) : (
            <span className="text-ink-mute">未记录验收</span>
          )}
        </div>

        <div className="mt-3 flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={onOpenDeliverables}
            className="px-3 py-1.5 text-sm bg-accent text-paper rounded-control hover:bg-accent/90"
          >
            打开产出物
          </button>
          {first && onOpenFirstDeliverable && (
            <button
              type="button"
              onClick={onOpenFirstDeliverable}
              className="px-3 py-1.5 text-sm border border-line-strong rounded-control text-ink-soft hover:bg-paper"
            >
              看第一个成果
            </button>
          )}
          <span className="text-micro text-ink-mute">下一步：先看成果是否合用；不合用再用下方「重试（清空重跑）」。</span>
        </div>
      </section>

      {/* S6-过程（折叠，默认收起）—— 方案 §4.3.5 第 2 段：先给结果，细节按需展开 */}
      <details id="completion-process-fold" className="group bg-paper border border-line rounded-control px-3 py-2">
        <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden flex items-center gap-2 text-xs text-ink-soft">
          <span className="font-medium">过程</span>
          <span className="text-ink-mute">
            对话 {conversationCount} 条 · 步数 {stepCount}{elapsedText ? ` · 耗时 ${elapsedText}` : ''}
          </span>
          <span className="ml-auto text-micro text-ink-mute">点开看执行流与日志</span>
        </summary>
        <div className="mt-2 text-xs text-ink-soft space-y-1">
          <p>过程默认收起——完成态先回答"做成了什么"，过程只在你要复盘时展开。</p>
          {onOpenProcess && (
            <button
              type="button"
              onClick={onOpenProcess}
              className="text-micro px-2 py-0.5 border border-line-strong rounded hover:bg-surface"
            >
              跳到执行流 / 日志
            </button>
          )}
        </div>
      </details>

      {/* S6-成本行 —— 方案 §4.3.5 第 3 段：参数信息只允许出现在这一段 */}
      <p id="completion-cost-line" className="text-micro text-ink-mute flex items-center gap-3 flex-wrap">
        <span>成本</span>
        <span className="tnum">{tokens.toLocaleString()} tokens</span>
        {/* zx_20261204_9 S3：finalize_task 写入的是收口自评，文案冠「自评」；数值不动。 */}
        {qualityScore != null && <span>质量分 {qualityLabel(qualityScore, qualityVia)}</span>}
        {efficiencyText && <span id="completion-efficiency-line">{efficiencyText}</span>}
        {costText && <span>{costText}</span>}
        <span className="text-ink-mute">（明细见下方「成本」与「上下文账」两块）</span>
      </p>
    </div>
  );
}
