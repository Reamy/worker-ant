/**
 * zx_20261115_3 M6「简」（管子·度量衡 / 维特根斯坦·一个数只能有一个值）：
 * 任务详情的**上下文成本账**——七源分账（引擎落账）+ 注入摘要（注入账）。
 *
 * 三条纪律：
 *   ① 只读派生：token 用引擎写的 `execution_metrics.token_breakdown`（同一把 `chars÷4` 尺），本组件不另算；
 *   ② 三态分家：**未记录**（旧任务没有账）/ 已记录 / **读失败**（解析错误）——不把读不到说成 0；
 *   ③ 来源词表不复制第二份：注入来源的人话名引 main 侧 `injection-sources.ts`（零依赖）。
 */
import { useState } from 'react';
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
}

export default function TaskContextLedger({
  ledger,
  error,
  injections,
  roiBudget,
  compress,
}: {
  /** `null` = 本轮执行没有落分账（旧任务）；`undefined` 不应出现（main 总会给键）。 */
  ledger: ContextLedgerView | null;
  error: string;
  injections: InjectionSummaryRow[];
  /** zx_20261120_1 M8：按效预算（影子/生效/样本不足三态）；无记录 ⇒ 不渲染。 */
  roiBudget?: RoiBudgetView | null;
  /** zx_20261204_11 B：确定性压缩层账；旧任务/未接线 ⇒ null（不渲染，不补 0）。 */
  compress?: ContextCompressStatsView | null;
}) {
  const [open, setOpen] = useState(false);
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
      ? `本次上下文约 ${formatTokens(total)} token${ledger.budgetTokens ? ` / 预算 ${formatTokens(ledger.budgetTokens)}` : ''}`
      : '未记录';

  return (
    <div className="bg-surface rounded-control border p-4">
      <button type="button" onClick={() => setOpen((v) => !v)} className="w-full text-left font-medium text-sm flex items-center gap-1">
        <ChevronRight className={`w-4 h-4 text-ink-mute shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        <Gauge className="w-4 h-4 text-accent shrink-0" />上下文与成本
        <span className="text-micro font-normal text-ink-mute">{summary}</span>
      </button>
      {open && <div className="mt-2 space-y-2">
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
            <div className="text-mini text-ink-mute flex flex-wrap gap-x-3 gap-y-1">
              <span>合计 <span className="font-mono text-ink">{formatTokens(total)}</span> token</span>
              {ledger.budgetTokens != null && <span>预算 <span className="font-mono text-ink">{formatTokens(ledger.budgetTokens)}</span></span>}
              {ledger.overBudget === true && <span className="text-warn">裁剪后仍超预算（不可裁的源本身即超）</span>}
              {ledger.trimmedChars && Object.values(ledger.trimmedChars).some((v) => Number(v) > 0) && (
                <span>已裁：{trimmedLabels(ledger.trimmedChars)}</span>
              )}
              {(ledger.inputTokens != null || ledger.outputTokens != null) && (
                <span>实报 token：输入 <span className="font-mono text-ink">{formatTokens(Number(ledger.inputTokens) || 0)}</span> / 输出 <span className="font-mono text-ink">{formatTokens(Number(ledger.outputTokens) || 0)}</span></span>
              )}
              {ledger.cost != null && ledger.cost > 0 && <span>估算费用 <span className="font-mono text-ink">¥{ledger.cost.toFixed(4)}</span></span>}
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
                {roiBudget.applied ? '（已生效）' : '（影子，未生效）'}：
                {roiBudget.unchanged
                  ? roiBudget.reason || '样本不足，未给建议'
                  : `${Object.entries(roiBudget.caps).map(([k, v]) => `${k} → ${v} token`).join(' / ')}；样本 ${roiBudget.samples}（相关，非因果）`}
              </div>
            )}
            <p className="text-micro text-ink-mute">口径：token 为 chars÷4 估算（`core/token-estimate.ts` 一处真源）；「实报 token」取 provider usage。两者不可相加。</p>
          </>
        )}
        {/* zx_20261204_11 B「见」：压缩层账——shadow 也可见（此前只写 DB、无人读）。 */}
        {compressSummary && (
          <div className={`text-mini rounded px-2 py-1 border ${compressSummary.tone === 'ok' ? 'text-ok bg-ok-soft border-ok/30' : 'text-ink-soft bg-paper border-line'}`}>
            <span className="font-medium">确定性压缩</span>：{compressSummary.text}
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
      </div>}
    </div>
  );
}
