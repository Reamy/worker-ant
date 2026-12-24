/**
 * zx_20261208_4 S4「效能上屏 + 退役终态」——**自进化台账页**（方案 §5 S4）。
 *
 * 这一页只回答两个问题（P5 留痕可复核 / P6 说得出为什么）：
 *   ① **这条规则到底有没有用？** —— 「效能」列直接消费 `proposalImpact()` 的既有判定
 *      （`better / worse / flat / insufficient`），并把**样本量**（批准前 / 后各几次）与**观察窗**
 *      （一窗几天、观察了几天）一并摆出来。`insufficient` **原样显示「证据不足」**，绝不显示成 0 或 "—"
 *      ——「查过、确实 0 次」与「查不出来」是两件事，混成一个数字就是造假（P5）。
 *   ② **要不要让它退役？** —— 「退役建议」列消费 `scanRetireCandidates()`（只读扫描）：
 *      连续 N 个观察窗判 `worse` 且隔离满 M 天才给建议；**点确认才落 `retired`**（人闸在 main 侧，
 *      本页只是"把建议连证据一起摆出来，让人拍板"）。退役后不再进候选池，但台账与逐窗证据都留着，
 *      可复查、可恢复（恢复只回到「已隔离」，不会自动重新生效）。
 *
 * 纪律：
 *   · **不重算**任何阈值：判定、样本、窗口全部原样来自 main；本页没有一份自己的口径副本；
 *   · **读不到就说读不到**：`impact === null` ⇒ 「无前后可比（未生效）」，汇总读不到 ⇒ 显示原因而非四条 0；
 *   · **不新增导航入口**（方案边界⑤）：本页由运维页「自省周报」卡片进入，不登记进 `navConfig.ts`。
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '../components/ui';
import { Section } from '../components/ui/Card';
import {
  admin,
  type SelfEvolveImpactReport,
  type SelfEvolveImpactRow,
  type SelfEvolveImpactSummary,
  type SelfEvolveRetireVerdict,
} from '../lib/ipc';
import { confirmDialog, notifyDialog } from '../lib/dialog';
import { STATUS_LABEL } from '../lib/self-evolve-view.js';

/** 四态观感（一处真源；判定文字与色板都在这里，不在 JSX 里散着写）。 */
const VERDICT_META: Record<SelfEvolveImpactReport['verdict'], { label: string; cls: string }> = {
  better: { label: '变好', cls: 'bg-ok-soft text-ok' },
  worse: { label: '变差', cls: 'bg-bad-soft text-bad' },
  flat: { label: '无变化', cls: 'bg-line text-ink-soft' },
  // 「证据不足」是**结论**，不是空值：不许被渲染成 0 / "—"。
  insufficient: { label: '证据不足', cls: 'bg-warn-soft text-warn' },
};

/** zx_20261222_2 S2：预验证徽标（一次预验证段的三态 + 未跑；色板用既有 token）。 */
const PREVERIFY_META: Record<'ok' | 'failed' | 'skipped' | 'none', { label: string; cls: string }> = {
  ok: { label: '预验证通过', cls: 'bg-ok-soft text-ok' },
  failed: { label: '预验证失败', cls: 'bg-bad-soft text-bad' },
  skipped: { label: '预验证跳过', cls: 'bg-warn-soft text-warn' },
  // 没跑过 ≠ 通过：pending 且无预验证段 ⇒ 明确写「未跑」。
  none: { label: '预验证未跑', cls: 'bg-line text-ink-soft' },
};

/** zx_20261210_1 S2：可靠性维度的趋势词与比率格式化（一处，不在 JSX 散写）。 */
const REL_VERDICT_LABEL: Record<string, string> = { down: '向好', up: '变差', flat: '持平', insufficient: '证据不足' };
const ratePct = (r: number | null | undefined): string => (r == null ? '未采集' : `${(r * 100).toFixed(1)}%`);

/** `insufficient` 的四种因由人话（说不出为什么不足，就等于把"不知道"写成了事实）。 */
const INSUFFICIENT_REASON_LABEL: Record<string, string> = {
  too_early: '批准后观察期未满 3 天',
  no_before_sample: '批准前没有基线样本',
  no_signal_source: '本机没有可查的信号源',
  bad_payload: '载荷缺信号键（算不出在数哪个信号）',
};

/** 提案状态人话见 `lib/self-evolve-view.ts`（D-c-2：状态词表只在 lib/，页面零处）。 */

/** 退役因由人话（与 main 侧 `RETIRE_REASON_LABEL` 同义；此处只做展示，不参与判定）。 */
const RETIRE_REASON_LABEL: Record<SelfEvolveRetireVerdict['reason'], string> = {
  eligible: '建议退役（待人工确认）',
  already_retired: '已退役',
  not_quarantined: '未隔离，不适用退役',
  no_quarantine_time: '隔离时刻不可解析',
  quarantine_too_early: '隔离未满期',
  insufficient_evidence: '证据不足（不动手）',
  streak_broken: '恶化不连续',
  no_impact: '算不出影响',
};

/** 次数：`null` ⇒ 「未采集」（**不写成 0**）。 */
function fmtCount(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? '未采集' : `${Math.round(v * 100) / 100} 次`;
}

function fmtDays(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? '未记录' : `${Math.round(v * 10) / 10} 天`;
}

/** 一行的「效能」单元格：判定态 + 样本量 + 观察窗（三段缺一不可）。 */
function ImpactCell({ report }: { report: SelfEvolveImpactReport | null }) {
  if (!report) {
    return (
      <div className="text-mini text-ink-mute">
        无前后可比（提案未生效；不是 0 次）
      </div>
    );
  }
  const meta = VERDICT_META[report.verdict];
  const reasonText =
    report.verdict === 'insufficient' ? (INSUFFICIENT_REASON_LABEL[report.reason ?? ''] ?? report.reason ?? '未说明因由') : '';
  return (
    <div className="space-y-0.5">
      <div className="flex items-center gap-1.5">
        <span className={`text-micro px-1.5 py-0.5 rounded ${meta.cls}`}>{meta.label}</span>
        <span className="text-mini text-ink-mute">{report.metricLabel}</span>
      </div>
      {/* 样本量：批准前/后各有几次 + 已观察几天（`null` ⇒ 未采集，绝不落成 0）。 */}
      <div className="text-mini text-ink-soft">
        样本：前 {fmtCount(report.before)} / 后 {fmtCount(report.after)} · 已观察 {fmtDays(report.daysSince)}
      </div>
      {/* 观察窗：一窗几天（口径写在格子里，读者不用去别处找）。 */}
      <div className="text-micro text-ink-mute">观察窗 {report.windowDays} 天 · 信号键 {report.signalKey || '未确定'}</div>
      {reasonText ? <div className="text-micro text-warn">证据不足原因：{reasonText}</div> : null}
    </div>
  );
}

export default function SelfEvolvePage() {
  const [items, setItems] = useState<SelfEvolveImpactRow[]>([]);
  const [summary, setSummary] = useState<SelfEvolveImpactSummary | null>(null);
  const [summaryError, setSummaryError] = useState('');
  const [retireScan, setRetireScan] = useState<{ scanned: number; candidates: number; error: string }>({ scanned: 0, candidates: 0, error: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await admin.selfEvolveImpact(200);
      setItems(Array.isArray(r.items) ? r.items : []);
      setSummary(r.summary ?? null);
      setSummaryError(r.summaryError ?? '');
      setRetireScan(r.retireScan ?? { scanned: 0, candidates: 0, error: '' });
      setError('');
    } catch (e) {
      setError((e as Error).message || String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 退役：**必须点确认**（弹窗写清后果与可逆性）；确认标记 `true` 是 main 侧人闸的唯一开关。 */
  const onRetire = useCallback(async (row: SelfEvolveImpactRow) => {
    const v = row.retire;
    const okGo = await confirmDialog({
      title: `退役「${row.note || row.target}」`,
      body: `依据：${v?.detail ?? '（无判定）'}\n退役后它不再进入候选池（不能被批准、不会被自动隔离扫描选中），但台账与逐窗证据保留，可在此页恢复为「已隔离」。`,
      confirmText: '确认退役',
      danger: true,
    });
    if (!okGo) return;
    setBusyId(row.id);
    try {
      const r = await admin.selfEvolveRetire(row.id, true, v?.detail);
      notifyDialog({ title: '已退役', body: r.detail || '状态已落 retired' });
      await load();
    } catch (e) {
      notifyDialog({ title: '未能退役', body: (e as Error).message || String(e), tone: 'error' });
    } finally {
      setBusyId('');
    }
  }, [load]);

  /** 恢复：`retired` → `quarantined`（仍停效；要重新生效得走 release，那是另一条路径）。 */
  const onUndoRetire = useCallback(async (row: SelfEvolveImpactRow) => {
    const okGo = await confirmDialog({
      title: `撤回退役「${row.note || row.target}」`,
      body: '撤回后状态回到「已隔离」：仍然停效、**不会**自动重新生效（要重新生效须另行 release）。退役记录与证据保留。',
      confirmText: '撤回退役',
    });
    if (!okGo) return;
    setBusyId(row.id);
    try {
      const r = await admin.selfEvolveUnretire(row.id, true);
      notifyDialog({ title: '已撤回退役', body: r.detail || '状态已回到已隔离' });
      await load();
    } catch (e) {
      notifyDialog({ title: '未能撤回', body: (e as Error).message || String(e), tone: 'error' });
    } finally {
      setBusyId('');
    }
  }, [load]);

  const rowsWithRetire = items.filter((r) => r.retire !== null);
  const retiredRows = items.filter((r) => r.retired);

  return (
    <div className="max-w-[1100px]">
      <PageHeader
        eyebrow="自进化 · 台账"
        title="自进化台账：每条规则有没有用、要不要退役"
        claim="效能列原样取 proposalImpact 的判定（变好 / 变差 / 无变化 / 证据不足），样本量与观察窗一并摆出；证据不足就是证据不足，不折算成 0。退役须人工确认，退役后台账与逐窗证据仍可复查。"
        actions={
          <div className="flex items-center gap-2">
            <Link to="/ops" className="text-xs px-2.5 py-1 rounded border border-line-strong text-ink-soft hover:bg-paper">← 运维概览</Link>
            <button onClick={() => void load()} className="text-xs px-2.5 py-1 rounded border border-line-strong text-ink-soft hover:bg-paper">刷新</button>
          </div>
        }
      />

      {error ? (
        <Section className="mb-4">
          <p className="text-sm text-bad">台账读不到：{error}</p>
        </Section>
      ) : null}

      {/* ① 一张改进账：三类提案的四态分布（读不到 ⇒ 说原因，不写四条 0）。 */}
      <Section className="mb-4">
        <h3 className="text-sm font-semibold mb-2">改进账（已生效 / 已隔离 / 已回滚 的提案，按影响判定分布）</h3>
        {summaryError ? (
          <p className="text-sm text-bad">改进账读不到：{summaryError}</p>
        ) : !summary ? (
          <p className="text-sub text-ink-mute">{loading ? '读取中…' : '未读取'}</p>
        ) : (
          <div className="text-sub text-ink-soft space-y-1">
            <p>
              合计 <b>{summary.total}</b> 条：变好 <b className="text-ok">{summary.better}</b>
              {' '}· 变差 <b className="text-bad">{summary.worse}</b>
              {' '}· 无变化 <b>{summary.flat}</b>
              {' '}· 证据不足 <b className="text-warn">{summary.insufficient}</b>
            </p>
            <ul className="text-mini text-ink-mute space-y-0.5">
              {Object.entries(summary.byKind).map(([kind, c]) => (
                <li key={kind}>
                  <span className="font-mono">{kind}</span>：变好 {c.better} · 变差 {c.worse} · 无变化 {c.flat} · 证据不足 {c.insufficient}（共 {c.total}）
                </li>
              ))}
            </ul>
            {/* zx_20261210_1 S2：可靠性维度与能力维度同表呈现（此前只算不上屏）。 */}
            {summary.reliability && (
              <div className="mt-2 border-t border-line pt-2 text-mini text-ink-soft space-y-0.5" data-eval-reliability>
                <p className="font-medium text-ink-soft">可靠性维度（v{summary.reliability.version}，两窗对比）</p>
                <p>
                  失败率趋势：{REL_VERDICT_LABEL[summary.reliability.failureTrend.verdict] ?? summary.reliability.failureTrend.verdict}
                  （前窗 {ratePct(summary.reliability.failureTrend.before.rate)} → 后窗 {ratePct(summary.reliability.failureTrend.after.rate)}
                  {summary.reliability.failureTrend.deltaPct == null ? '，Δ未采集' : `，Δ${summary.reliability.failureTrend.deltaPct.toFixed(1)}pp`}）
                </p>
                <p>
                  重试成本：后窗升档 {summary.reliability.retryCost.retrySteps} 步
                  {summary.reliability.retryCost.costTotal == null ? '（成本未知价）' : `，¥${summary.reliability.retryCost.costTotal.toFixed(4)}`}
                  （未知价 {summary.reliability.retryCost.costUnknownSteps} 步；前窗 {summary.reliability.retryCost.beforeRetrySteps} 步）
                </p>
                <p>
                  打回率：{ratePct(summary.reliability.reworkRate.rate)}
                  （打回 {summary.reliability.reworkRate.rework}/{summary.reliability.reworkRate.total}；前窗 {ratePct(summary.reliability.reworkRate.beforeRate)}）
                </p>
              </div>
            )}
          </div>
        )}
        <p className="mt-2 text-mini text-ink-mute">
          退役扫描：评估 {retireScan.scanned} 条（隔离中 / 已退役），其中 <b>{retireScan.candidates}</b> 条达到「建议退役」。
          {retireScan.error ? ` 扫描读不到：${retireScan.error}` : ''} 扫描只读，不写库。
        </p>
      </Section>

      {/* ② 退役建议：只把"到点的"列出来，附逐窗证据（点了才退）。 */}
      <Section className="mb-4">
        <h3 className="text-sm font-semibold mb-2">退役建议（连续 N 窗变差 + 隔离满期，须人工确认）</h3>
        {rowsWithRetire.length === 0 ? (
          <p className="text-sub text-ink-mute">没有处于「已隔离 / 已退役」的提案，暂无退役建议。</p>
        ) : (
          <ul className="space-y-1.5">
            {rowsWithRetire.map((row) => {
              const v = row.retire as SelfEvolveRetireVerdict;
              return (
                <li key={row.id} className="text-sub border border-line rounded px-2 py-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-mini text-ink-mute">{row.kind}</span>
                    <span className="text-ink">{row.note || row.target}</span>
                    <span className={`text-micro px-1.5 py-0.5 rounded ${v.eligible ? 'bg-bad-soft text-bad' : 'bg-line text-ink-soft'}`}>
                      {RETIRE_REASON_LABEL[v.reason]}
                    </span>
                    <span className="text-micro text-ink-mute">
                      隔离 {fmtDays(v.quarantineDays)} · 连续变差 {v.streak}/{v.thresholds.worseWindows} 窗 · 一窗 {v.thresholds.windowDays} 天
                    </span>
                    {v.eligible ? (
                      <button
                        onClick={() => void onRetire(row)}
                        disabled={busyId === row.id}
                        className="ml-auto text-xs px-2 py-0.5 rounded border border-bad/40 text-bad hover:bg-bad-soft disabled:opacity-50"
                      >
                        {busyId === row.id ? '处理中…' : '确认退役'}
                      </button>
                    ) : null}
                    {row.retired ? (
                      <button
                        onClick={() => void onUndoRetire(row)}
                        disabled={busyId === row.id}
                        className="ml-auto text-xs px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50"
                      >
                        恢复为「已隔离」
                      </button>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-mini text-ink-soft">{v.detail}</p>
                  {v.windows.length > 0 ? (
                    <p className="text-micro text-ink-mute">
                      逐窗：{v.windows.map((w) => `${w.windowEnd.slice(0, 10)} ${VERDICT_META[w.verdict].label}（后 ${fmtCount(w.after)}）`).join(' · ')}
                    </p>
                  ) : null}
                  {row.retired && row.retireReason ? (
                    <p className="text-micro text-ink-mute">退役于 {row.retireAt ?? '未记录'}（{row.retireBy ?? '未记录'}）：{row.retireReason}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {/* ③ 台账全表：效能列是主角（判定 + 样本量 + 观察窗）。 */}
      <Section>
        <h3 className="text-sm font-semibold mb-2">台账（近 200 条 · 效能为 proposalImpact 原样判定）</h3>
        {loading ? (
          <p className="text-sub text-ink-mute">读取中…</p>
        ) : items.length === 0 ? (
          <p className="text-sub text-ink-mute">台账为空：还没有任何自进化提案。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sub">
              <thead>
                <tr className="text-left text-mini text-ink-mute border-b border-line">
                  <th className="py-1 pr-2 font-normal">提案</th>
                  <th className="py-1 pr-2 font-normal">状态</th>
                  <th className="py-1 pr-2 font-normal">效能（判定 · 样本 · 观察窗）</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <tr key={row.id} className="border-b border-line/60 align-top">
                    <td className="py-1.5 pr-2">
                      <div className="text-mini text-ink-mute font-mono">{row.kind}</div>
                      <div className="text-ink max-w-[280px] break-words">{row.note || row.target}</div>
                      <div className="text-micro text-ink-mute">{row.createdAt || '未记录'}</div>
                    </td>
                    <td className="py-1.5 pr-2 whitespace-nowrap">
                      <span className={row.retired ? 'text-ink-mute' : row.status === 'quarantined' || row.status === 'unverified' ? 'text-warn' : 'text-ink-soft'}>
                        {STATUS_LABEL[row.status] ?? row.status}
                      </span>
                      {/* zx_20261222_2 S2：待决行加一枚预验证徽标（通过 / 失败 / 跳过 / 未跑；非待决行仅在有记录时显示）。 */}
                      {(row.status === 'pending' || row.preverify) ? (
                        <div className="mt-1">
                          <span
                            className={`text-micro px-1.5 py-0.5 rounded ${PREVERIFY_META[row.preverify?.verdict ?? 'none'].cls}`}
                            title={row.preverify ? `最近预验证：${row.preverify.at}` : '尚未预验证'}
                          >
                            {PREVERIFY_META[row.preverify?.verdict ?? 'none'].label}
                          </span>
                        </div>
                      ) : null}
                    </td>
                    <td className="py-1.5 pr-2">
                      <ImpactCell report={row.impact} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-mini text-ink-mute">
          共 {items.length} 条；其中已退役 {retiredRows.length} 条（退役后不再进入候选池，台账与证据保留）。
        </p>
      </Section>
    </div>
  );
}
