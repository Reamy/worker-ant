/**
 * zx_20261115_3 M6「简」（管子·度量衡 / 维特根斯坦·一个数只能有一个值）：
 * 任务详情的**上下文成本账**——七源分账（引擎落账）+ 注入摘要（注入账）。
 *
 * 三条纪律：
 *   ① 只读派生：token 用引擎写的 `execution_metrics.token_breakdown`（同一把 `chars÷4` 尺），本组件不另算；
 *   ② 三态分家：**未记录**（旧任务没有账）/ 已记录 / **读失败**（解析错误）——不把读不到说成 0；
 *   ③ 来源词表不复制第二份：注入来源的人话名引 main 侧 `injection-sources.ts`（零依赖）。
 */
import { useEffect, useState } from 'react';
import { ChevronRight, Gauge } from 'lucide-react';
import { injectionSourceLabel } from '../../../../src/main/core/injection-sources.js';
// zx_20261204_8 S7「省」：省账文案的唯一生成口（一律 inferred + 估算器名；空/非正数 ⇒ 不写行）。
import { inferredSavings } from '../../../../src/main/core/context-handle-view.js';
// zx_20261204_11 B「见」：压缩层账的人话摘要（零依赖；字符口径，不报 token/百分比）。
import {
  contextCompressSummary,
  type ContextCompressStatsView,
} from '../../../../src/main/core/context-compress-view.js';
/** 详情页也要这个形状——从组件再导出，免得它再写一条 import（该页有行数棘轮）。 */
export type { ContextCompressStatsView };
// zx_20261115_3 M6：账的形状取 main 侧纯函数模块（类型擦除，不引运行时依赖链）。
import type { ContextLedgerView } from '../../../../src/main/core/context-ledger-view.js';
import { formatTokens } from '../../lib/format';
// zx_20261206_2 §5 S5「一张总账」：账单读取的唯一出口 + 明细体（同一张卡上下两段）。
import { InjectionBillBody, useInjectionBill } from './TaskInjectionBillCard';
// 合账口径的唯一判据（纯函数；rr 脚本直引这一份，不另算）。
import { totalLedgerOf } from '../../lib/context-total-ledger';
// zx_20261218_12 S1「任务记忆回执」：回执姿态纯判据（终态才自动展开账单卡，让回执默认可见）。
import { isTaskMemoryReceiptStatus } from '../../../../src/main/core/memory-receipt.js';
import { formatCostCacheLine, type CostCacheView } from '../../../../src/main/core/cost-cache-view.js';

export type { ContextLedgerView };

export interface InjectionSummaryRow {
  source: string;
  rows: number;
  tokens: number;
}

const SOURCE_META: Array<{ key: string; label: string; tone: string }> = [
  { key: 'system', label: '系统骨架', tone: 'bg-line-strong' },
  { key: 'memory', label: '记忆', tone: 'bg-accent' },
  { key: 'knowledge', label: '知识', tone: 'bg-accent' },
  { key: 'tools', label: '工具面', tone: 'bg-warn' },
  { key: 'history', label: '历史', tone: 'bg-ok' },
  { key: 'user', label: '用户输入', tone: 'bg-bad' },
  { key: 'output', label: '模型产出', tone: 'bg-accent' },
];

/** 被裁字符的人话名（与上方分账同一组标签；只列真裁过的源）。 */
function trimmedLabels(trimmed: Record<string, number>): string {
  const labels: Record<string, string> = {};
  for (const s of SOURCE_META) labels[s.key] = s.label;
  labels.output = '模型产出';
  return Object.entries(trimmed)
    .filter(([, v]) => Number(v) > 0)
    .map(([k, v]) => `${labels[k] ?? k} ${Number(v)} 字`)
    .join('、');
}

export interface RoiBudgetView {
  applied: boolean;
  unchanged: boolean;
  reason: string;
  caps: Record<string, number>;
  samples: number;
  at: string;
  /** zx_20261208_5 S2-5：三档（`off` / `shadow` / `on`）；老账没有这格 ⇒ 省略。 */
  mode?: string;
  /** zx_20261208_5 S2-5「第三态」：护栏把 `on` 降回 `shadow` 的留痕；未降回 ⇒ 省略。 */
  guard?: { degraded: true; reason: string; samples: number; hits: number };
}

export default function TaskContextLedger({
  taskId,
  ledger,
  error,
  injections,
  roiBudget,
  compress,
  entryFold,
  taskStatus,
  costCache,
}: {
  /** 任务 id：总账卡内嵌「注入账单明细」的读取键（S5）。 */
  taskId: string;
  /** `null` = 本轮执行没有落分账（旧任务）；`undefined` 不应出现（main 总会给键）。 */
  ledger: ContextLedgerView | null;
  error: string;
  injections: InjectionSummaryRow[];
  /** zx_20261120_1 M8：按效预算（影子/生效/样本不足三态）；无记录 ⇒ 不渲染。 */
  roiBudget?: RoiBudgetView | null;
  /** zx_20261204_11 B：确定性压缩层账；旧任务/未接线 ⇒ null（不渲染，不补 0）。 */
  compress?: ContextCompressStatsView | null;
  /**
   * zx_20261207_2 S4：入口折叠（`context_json.entry_fold`）的 shadow 读数——只读展示；
   * 旧任务/未跑到 live 折叠 ⇒ 不传/全空，不渲染，不补 0。
   */
  entryFold?: { mode?: string; folded?: number; foldedChars?: number } | null;
  /** zx_20261218_12 S1：任务状态——终态（completed/failed）才呈记忆回执姿态并默认展开。 */
  taskStatus?: string | null;
  /** zx_20261219_3 S5：成本与缓存一行视图（由任务 context_json 经纯函数派生）；缺省不渲染。 */
  costCache?: CostCacheView | null;
}) {
  const [open, setOpen] = useState(false);
  // zx_20261218_12 S1：任务进入终态（completed / failed）时自动展开这张卡（回执默认可见）；
  //   非终态（run_in_progress/paused 等）保持原折叠态，不打扰（判据只此一处 `isTaskMemoryReceiptStatus`）。
  useEffect(() => {
    if (isTaskMemoryReceiptStatus(taskStatus)) setOpen(true);
  }, [taskStatus]);
  const total = Number(ledger?.totalTokens) || 0;
  const hasInjection = injections.length > 0;
  const compressSummary = compress ? contextCompressSummary(compress) : null;
  // zx_20261204_8 S7「省」：省账口径 = 被执行预算**真裁掉的字符**（`trimmedChars` 七源之和），
  //   换算一律走 `inferredSavings`（inferred + 估算器名）；没有裁剪 ⇒ tokens=0 ⇒ 不写省账行（宁缺不吹）。
  const trimmedTotal = ledger?.trimmedChars
    ? Object.values(ledger.trimmedChars).reduce((a, v) => a + (Number(v) || 0), 0)
    : 0;
  const savings = inferredSavings(trimmedTotal);
  const summary = error
    ? '读不到'
    : ledger
      ? `本次初始上下文约 ${formatTokens(total)} token${ledger.budgetTokens ? ` / 裁剪线 ${formatTokens(ledger.budgetTokens)}` : ''}`
      : '未记录';

  // ── S5 合账：注入账单（四组，预算器落账）+ 七源分账（引擎落账）→ 一行合计 ──
  // 口径唯一判据在 `lib/context-total-ledger.ts`：注入合计 = Σ 四组 tokens，余量 = 预算 − Σ 原始条目，
  // 偏差 = 两者之差 / 预算（衡量归并与原账是否同一口径，不是省下的比例）。
  const { bill, error: billError } = useInjectionBill(taskId);
  const billSlots = bill && Array.isArray(bill.slots) ? (bill.slots as Array<Record<string, unknown>>) : [];
  const billDropped = bill && Array.isArray(bill.dropped) ? (bill.dropped as Array<Record<string, unknown>>) : [];
  const trimmedSourceCount = ledger?.trimmedChars
    ? Object.values(ledger.trimmedChars).filter((v) => Number(v) > 0).length
    : null;
  const totals = totalLedgerOf({
    budget: bill ? Number(bill.budget) : null,
    slots: billSlots,
    droppedCount: bill ? billDropped.length : null,
    // 被折只认 `on` 下真替换了模型输入的条数；`shadow` 的候选数只作「本可折」旁白（不得计入已折）。
    foldedApplied: compress && compress.mode === 'on' ? compress.applied : 0,
    foldedCandidate: compress ? compress.compressed : 0,
    trimmedSources: trimmedSourceCount,
    shadow: compress?.mode === 'shadow',
  });

  return (
    <div className="bg-surface rounded-control border p-4">
      <button type="button" onClick={() => setOpen((v) => !v)} className="w-full text-left font-medium text-sm flex items-center gap-1">
        <ChevronRight className={`w-4 h-4 text-ink-mute shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        <Gauge className="w-4 h-4 text-accent shrink-0" />上下文总账
        <span className="text-micro font-normal text-ink-mute">上下文与成本 · 注入账单</span>
        <span className="text-micro font-normal text-ink-mute">{summary}</span>
      </button>
      {costCache && (
        <p className="text-micro text-ink-mute mt-1" data-cost-cache-line="">{formatCostCacheLine(costCache)}</p>
      )}
      {open && <div className="mt-2 space-y-2">
        {/* S5：一张总账的「一行合计」——注入合计 = 预算 − 余量；三枚计数各取各的真源。 */}
        {totals ? (
          <div className="text-mini text-ink-soft bg-paper border border-line rounded px-2 py-1">
            <span className="font-medium">注入合计</span>
            <span className="font-mono text-ink mx-1">{formatTokens(totals.used)}</span>token
            <span className="mx-1">=</span>预算 <span className="font-mono text-ink">{formatTokens(totals.budget)}</span>
            <span className="mx-1">−</span>余量 <span className="font-mono text-ink">{formatTokens(totals.remaining)}</span>
            <span className="ml-2">
              被折 <span className="font-mono text-ink">{totals.folded}</span> 条
              {totals.shadow && totals.foldedCandidate > 0 ? `（本可折 ${totals.foldedCandidate} 条，未生效）` : ''}
              {' · '}被裁 <span className="font-mono text-ink">{totals.trimmed == null ? '未记录' : `${totals.trimmed} 源`}</span>
              {' · '}被驱逐 <span className="font-mono text-ink">{totals.evicted == null ? '未记录' : `${totals.evicted} 条`}</span>
            </span>
            <span className="block text-micro text-ink-mute">
              合账偏差 {totals.deviation == null ? '未记录' : `${(totals.deviation * 100).toFixed(1)}%`}
              （分组归并 vs 账单原始条目，不是省下的比例）；被折只计 `on` 下真替换的条数，shadow 只记「本可折」。
            </span>
          </div>
        ) : (
          <p className="text-mini text-ink-mute bg-paper border border-line rounded px-2 py-1">
            注入账单未生成（或没有预算）⇒ 合计与余量不补 0；七源分账照下。
          </p>
        )}
        {error && <p className="text-mini text-bad bg-bad-soft border border-bad/30 rounded px-2 py-1">{error}</p>}
        {!error && !ledger && (
          <p className="text-mini text-ink-mute bg-paper border border-line rounded px-2 py-1">
            本轮执行<span className="font-medium">没有落上下文分账</span>（旧版本任务 / 未进入执行）——这不是"0 token"。
          </p>
        )}
        {!error && ledger && (
          <>
            <div className="flex h-2 w-full overflow-hidden rounded bg-paper">
              {SOURCE_META.map((s) => {
                const v = Number(ledger.tokens?.[s.key]) || 0;
                const pct = total > 0 ? Math.max(v > 0 ? 2 : 0, Math.round((v / total) * 100)) : 0;
                return v > 0 ? <div key={s.key} className={s.tone} style={{ width: `${pct}%` }} title={`${s.label}：${formatTokens(v)} token`} /> : null;
              })}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1 text-mini text-ink-soft">
              {SOURCE_META.map((s) => (
                <span key={s.key} className="flex items-center gap-1 min-w-0">
                  <span className={`inline-block w-2 h-2 rounded-control ${s.tone} shrink-0`} />
                  <span className="truncate">{s.label}</span>
                  <span className="ml-auto font-mono text-ink">{formatTokens(Number(ledger.tokens?.[s.key]) || 0)}</span>
                </span>
              ))}
            </div>
            {/* zx_20261205_3 D5：chars/4 是估算，中文会低估；账单看「累计实报」，不拿估算当账单。 */}
            <p className="text-mini text-ink-mute">token 数为按字符÷4 的估算（中文会低估）；仅供看分账比例，账单以「累计实报」为准。</p>
            <div className="text-mini text-ink-mute flex flex-wrap gap-x-3 gap-y-1">
              {/* zx_20261205_2 A7：把「快照」与「累计」分开说——合计不是累计消耗。 */}
              <span>初始上下文+产出 <span className="font-mono text-ink">{formatTokens(total)}</span> token<span className="text-ink-mute">（快照）</span></span>
              {ledger.budgetTokens != null && <span>上下文裁剪线 <span className="font-mono text-ink">{formatTokens(ledger.budgetTokens)}</span>（窗口 85%）</span>}
              {ledger.overBudget === true && <span className="text-warn">裁剪后仍超裁剪线（不可裁的源本身即超）</span>}
              {ledger.trimmedChars && Object.values(ledger.trimmedChars).some((v) => Number(v) > 0) && (
                <span>已裁：{trimmedLabels(ledger.trimmedChars)}</span>
              )}
              {(ledger.inputTokens != null || ledger.outputTokens != null) && (
                <span>累计实报（主循环）：输入 <span className="font-mono text-ink">{formatTokens(Number(ledger.inputTokens) || 0)}</span> / 输出 <span className="font-mono text-ink">{formatTokens(Number(ledger.outputTokens) || 0)}</span></span>
              )}
              {(ledger.allInInput != null || ledger.allInOutput != null) && (
                <span>全口径（含旁路/预读/复盘）：输入 <span className="font-mono text-ink">{formatTokens(Number(ledger.allInInput) || 0)}</span> / 输出 <span className="font-mono text-ink">{formatTokens(Number(ledger.allInOutput) || 0)}</span></span>
              )}
              {ledger.cost != null && ledger.cost > 0 && <span>主循环估算费用 <span className="font-mono text-ink">¥{ledger.cost.toFixed(4)}</span></span>}
              {ledger.allInCost != null && ledger.allInCost > 0 && <span>全口径估算费用 <span className="font-mono text-ink">¥{ledger.allInCost.toFixed(4)}</span></span>}
              {ledger.usageReconciled === 'mismatch' && <span className="text-warn">usage 对账不一致：已以 provider 官方值为准</span>}
              {ledger.usageReconciled === 'fallback' && <span>usage 官方值缺失：按逐步累加/字符估</span>}
            </div>
            {/* zx_20261204_8 S7「省」：省账可见，但一律标 inferred + 估算器名；没有裁剪就不写这一行。 */}
            {savings.tokens > 0 ? (
              <div className="text-mini text-ink-soft bg-paper border border-line rounded px-2 py-1">
                <span className="font-medium">省账（估算）</span>
                ：按预算裁掉 {trimmedTotal} 字 ≈ 少注入 {savings.tokens} token
                —— <span className="font-medium">推断 inferred</span> · 估算器 {savings.estimator}；
                不是 provider 真值、不称「账单」、不与实报 token 相加。
              </div>
            ) : (
              <p className="text-micro text-ink-mute">本轮没有因预算裁剪字符 ⇒ 不写省账行（宁缺不吹：压完不省就不报）。</p>
            )}
            {roiBudget && (
              <div className="text-mini text-ink-soft bg-paper border border-line rounded px-2 py-1">
                <span className="font-medium">按效预算</span>
                {roiBudget.guard?.degraded
                  ? '（已自动降回影子）'
                  : roiBudget.applied
                    ? '（已生效）'
                    : '（影子，未生效）'}：
                {roiBudget.unchanged
                  ? roiBudget.reason || '样本不足，未给建议'
                  : `${Object.entries(roiBudget.caps).map(([k, v]) => `${k} → ${v} token`).join(' / ')}；样本 ${roiBudget.samples}（相关，非因果）`}
                {/* zx_20261208_5 S2-5：降到影子**不是**静默——把"第几次命中、凭哪条判据"写在账上。 */}
                {roiBudget.guard?.degraded && (
                  <div className="text-micro text-warn">
                    第 {roiBudget.guard.hits} 次命中：{roiBudget.guard.reason}（样本 {roiBudget.guard.samples} 单）
                  </div>
                )}
              </div>
            )}
            <p className="text-micro text-ink-mute">口径：①「初始上下文+产出」是**开局快照 + 产出**，不是累计消耗；②「累计实报（主循环）」是 provider 逐步 usage 累加；③「全口径」再并入旁路/预读/复盘。三者问的是不同问题，不可相加；字符估与 provider 真值也不可相加（`core/token-estimate.ts` 一处真源）。</p>
          </>
        )}
        {/* zx_20261204_11 B「见」：压缩层账——shadow 也可见（此前只写 DB、无人读）。 */}
        {compressSummary && (
          <div className={`text-mini rounded px-2 py-1 border ${compressSummary.tone === 'ok' ? 'text-ok bg-ok-soft border-ok/30' : 'text-ink-soft bg-paper border-line'}`}>
            <span className="font-medium">确定性压缩</span>：{compressSummary.text}
          </div>
        )}
        {/* zx_20261207_2 S4：入口折叠 shadow 读数——折叠触发 0 条不渲染（不补 0 制造“已省”）。 */}
        {entryFold && Number(entryFold.folded) > 0 && (
          <div className="text-mini rounded px-2 py-1 border text-ink-soft bg-paper border-line">
            <span className="font-medium">入口折叠</span>：
            {entryFold.mode === 'on' ? '已生效' : '影子（未生效）'} · 折 {Number(entryFold.folded)} 条 / 可省 {Number(entryFold.foldedChars) || 0} 字
            {entryFold.mode !== 'on' ? '（切 on 后才会真正替换）' : ''}
          </div>
        )}
        <div className="pt-1 border-t border-line">
          <p className="text-mini text-ink-mute mb-1">注入账（本任务树写进了哪些记忆/知识，来源与人话名同源）</p>
          {hasInjection ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1 text-mini text-ink-soft">
              {injections.map((r) => (
                <span key={r.source} className="flex items-center gap-1 min-w-0">
                  <span className="truncate">{injectionSourceLabel(r.source)}</span>
                  <span className="ml-auto font-mono text-ink">{r.rows} 条 · {formatTokens(r.tokens)} token</span>
                </span>
              ))}
            </div>
          ) : (
            <p className="text-mini text-ink-mute">本任务树没有注入记录（不是"0 token 注入"——是这几次执行确实没写注入账）。</p>
          )}
        </div>
        {/* S5：同一张卡的下半段——注入账单明细（组行 ≤7，含「其余 N 条」折叠行）。 */}
        <div className="pt-1 border-t border-line">
          <InjectionBillBody taskId={taskId} bill={bill} error={billError} taskStatus={taskStatus} />
        </div>
      </div>}
    </div>
  );
}
