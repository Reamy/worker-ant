/**
 * zx_20261120_1 M9「运·一页」：运维概览（**只读**）。
 *
 * 八块：调度队列 / 任务态 / 构建锁 / 数据库 / IM 补发 / cron / ANS / 磁盘。
 * 每块三态：有数 / 读不到（写原因）/ 未记录（`null`）——**不把读不到显示成 0**。
 * 本轮**不做任何写操作**（没有一键清理/重置）。
 */
import { PageHeader } from '../components/ui';
// zx_20261128_2 B5：UI-3 的唯一可机检违规——不再自写 `const card` 影子副本。
import { Section } from '../components/ui/Card';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, CheckCircle, Copy, RefreshCw, XCircle } from 'lucide-react';
import { invoke, ops as opsApi, type OpsOverview } from '../lib/ipc';
import { formatBytes } from '../lib/deliverable-view';

interface FoldBucket { tasks: number; rawChars: number; foldedChars: number; savedRatio: number | null }
interface FoldView {
  impact?: { tasks: number; byMode: Record<string, number>; on: FoldBucket; shadow: FoldBucket; off: { tasks: number }; partial?: { tasks: number; on: number; shadow: number }; skipped: number; scanned: number };
  impactError?: string;
  ab?: { found: boolean; reason?: string; tasks?: number; pairs?: number; medianDeltaPct?: number; qualityOk?: boolean; acceptanceOk?: boolean; decision?: 'can_flip' | 'keep_shadow'; note?: string; at?: string };
  abError?: string;
}

type Cell<T> = { ok: true; value: T } | { ok: false; error: string };
interface DigestView {
  windowDays: number;
  generatedAt: string;
  proposals?: Cell<{ created: number; applied: number; unverified?: number; rejected: number; rolledBack: number; quarantined: number; retired?: number; pending: number; byKind: Record<string, number> }>;
  quarantined?: Cell<Array<{ id: string; kind: string; target: string; note: string; reason: string; at: string }>>;
  denials?: Cell<{ thisWeek: number | null; lastWeek: number | null }>;
  qualityMedian?: Cell<{ thisWeek: number | null; lastWeek: number | null }>;
  healing?: Cell<{ thisWeek: { success: number; total: number }; lastWeek: { success: number; total: number } }>;
  pendingHealth?: Cell<{ readable: boolean; error?: string; summary: { total: number; stale14: number; insufficient: number; unknown: number; holds: number } }>;
  note?: string;
}

function fmtAge(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '未记录';
  const m = Math.floor(ms / 60_000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时 ${m % 60} 分`;
  return `${Math.floor(h / 24)} 天 ${h % 24} 小时`;
}

function fmtNum(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? '未采集' : String(Math.round(v * 100) / 100);
}

function State({ ok, reason }: { ok: boolean; reason?: string }) {
  return ok
    ? <span className="inline-flex items-center gap-1 text-ok"><CheckCircle className="w-3.5 h-3.5" />可读</span>
    : <span className="inline-flex items-center gap-1 text-bad"><XCircle className="w-3.5 h-3.5" />读不到：{reason || '未提供原因'}</span>;
}

export default function OpsPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<OpsOverview | null>(null);
  const [fold, setFold] = useState<FoldView | null>(null);
  const [foldError, setFoldError] = useState('');
  const [digest, setDigest] = useState<DigestView | null>(null);
  const [digestError, setDigestError] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await opsApi.overview());
      setError('');
    } catch (e) {
      setError((e as Error).message || String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // zx_20261204_4 S4：折叠账与 A/B 结论（只读；读不到写原因，不写 0）。
  useEffect(() => {
    void (async () => {
      try {
        const r = await invoke<FoldView>('metrics:toolFold');
        setFold(r ?? null);
        setFoldError('');
      } catch (e) {
        setFoldError((e as Error).message || String(e));
      }
    })();
  }, []);

  // zx_20261204_4 S6：自省周报（只读；每格独立报错）。
  useEffect(() => {
    void (async () => {
      try {
        setDigest(await invoke<DigestView>('selfEvolve:digest'));
        setDigestError('');
      } catch (e) {
        setDigestError((e as Error).message || String(e));
      }
    })();
  }, []);

  const issues: string[] = [];
  if (data) {
    if (data.jobs.ok && (data.jobs.value!.pending > 50 || (data.jobs.value!.oldestPendingMs ?? 0) > 10 * 60_000)) issues.push('调度队列有积压');
    if (data.tasks.ok && data.tasks.value!.stale > 0) issues.push(`有 ${data.tasks.value!.stale} 个执行态任务无心跳`);
    if (data.locks.ok && (data.locks.value!.expired > 0 || data.locks.value!.bad > 0)) issues.push('构建锁有过期/坏文件');
    if (data.im.ok && data.im.value!.dead > 0) issues.push(`IM 补发有 ${data.im.value!.dead} 条死信`);
    if (data.cron.ok && data.cron.value!.heartbeatOk === false) issues.push('cron 心跳超过 30 分钟');
    if (data.ans.ok && data.ans.value!.reachable === false) issues.push('ANS 探活失败');
    if (data.disk.ok && (data.disk.value!.freeBytes ?? Infinity) < 1024 ** 3) issues.push('磁盘余量不足 1GB');
  }

  async function copyDiagnostics(): Promise<void> {
    if (!data) return;
    const text = `工蚁运维概览 ${data.generatedAt}\n`
      + `调度：${data.jobs.ok ? JSON.stringify(data.jobs.value) : `读不到（${data.jobs.reason}）`}\n`
      + `任务：${data.tasks.ok ? JSON.stringify(data.tasks.value) : `读不到（${data.tasks.reason}）`}\n`
      + `锁：${data.locks.ok ? JSON.stringify({ total: data.locks.value!.total, active: data.locks.value!.active, expired: data.locks.value!.expired, bad: data.locks.value!.bad }) : `读不到（${data.locks.reason}）`}\n`
      + `数据库：${data.db.ok ? JSON.stringify(data.db.value) : `读不到（${data.db.reason}）`}\n`
      + `IM：${data.im.ok ? JSON.stringify(data.im.value) : `读不到（${data.im.reason}）`}\n`
      + `cron：${data.cron.ok ? JSON.stringify(data.cron.value) : `读不到（${data.cron.reason}）`}\n`
      + `ANS：${data.ans.ok ? JSON.stringify(data.ans.value) : `读不到（${data.ans.reason}）`}\n`
      + `磁盘：${data.disk.ok ? JSON.stringify(data.disk.value) : `读不到（${data.disk.reason}）`}\n`
      + `附件：${data.attachments.ok ? JSON.stringify(data.attachments.value) : `读不到（${data.attachments.reason}）`}\n`;
    try { await navigator.clipboard.writeText(text); } catch { setError('复制失败：浏览器未授权剪贴板'); }
  }

  // 无数据时的兜底文案要说真话：真在加载才写「加载中」，已失败就别继续假装在加载
  // （2026-11-22：IPC 信封缺失曾令八块恒显示「加载中」，错误态同样会退化成这一句）。
  const emptyLabel = loading ? '加载中' : '读取失败';
  return (
    <div>
      <div className="flex items-start justify-between mb-6">
        <div>
          <PageHeader eyebrow="系统健康" title="运维看板" claim="一屏看清它在不在干活：调度、在途、锁、库、IM、cron、ANS、磁盘——只读，不动手。" />
          <p className="text-xs text-ink-mute mt-1">
            {error ? `读取失败：${error}` : data ? (issues.length === 0 ? '此刻没有发现需要处理的事。' : `此刻有 ${issues.length} 件事值得看一眼：${issues.join('；')}`) : '读取中…'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => void copyDiagnostics()} disabled={!data} className="flex items-center gap-1 px-3 py-1.5 border rounded-control text-sm hover:bg-paper disabled:opacity-50"><Copy className="w-3.5 h-3.5" />复制诊断信息</button>
          <button onClick={() => void load()} disabled={loading} className="flex items-center gap-1 px-3 py-1.5 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50"><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />刷新</button>
        </div>
      </div>

      {data && (
        <p className="text-mini text-ink-mute mb-3">取样时刻：{data.generatedAt}（数字现算；读不到的项写原因，不写 0）</p>
      )}

      {/* zx_20261204_4 S4：折叠实绩 + A/B 结论（只读；shadow 的省比是假定值，不冒充已省）。 */}
      <Section className="mb-4">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-semibold">工具输出折叠（近 {fold?.impact?.scanned ?? '—'} 个任务）</h3>
          {foldError ? <State ok={false} reason={foldError} /> : null}
        </div>
        {fold?.impactError ? (
          <p className="text-sub text-ink-mute">折叠账读不到：{fold.impactError}</p>
        ) : fold?.impact ? (
          <div className="text-sub text-ink-soft space-y-1">
            <p>
              模式分布：{Object.entries(fold.impact.byMode).map(([k, v]) => `${k} ${v}`).join(' · ') || '无'}
              {fold.impact.skipped > 0 ? ` · 坏账跳过 ${fold.impact.skipped}` : ''}
            </p>
            <p>
              on：{fold.impact.on.tasks} 单 · {fold.impact.on.rawChars.toLocaleString()} → {fold.impact.on.foldedChars.toLocaleString()} 字符
              {fold.impact.on.savedRatio != null ? ` · 省 ${Math.round(fold.impact.on.savedRatio * 100)}%` : ' · 样本不足'}
              {' '}／ shadow：{fold.impact.shadow.tasks} 单（假定值，未生效）
              {fold.impact.partial && fold.impact.partial.tasks > 0 ? ` · 暂停/失败 ${fold.impact.partial.tasks} 单（partial，不计入省比）` : ''}
            </p>
          </div>
        ) : (
          <p className="text-sub text-ink-mute">未采集（还没有带 `tool_fold` 账的任务）</p>
        )}
        <div className="mt-2 border-t border-line pt-2 text-sub text-ink-soft">
          <span className="font-medium">最近一次 A/B：</span>
          {fold?.abError ? <span className="text-ink-mute">读不到（{fold.abError}）</span>
            : !fold?.ab ? <span className="text-ink-mute">未读取</span>
            : !fold.ab.found ? <span className="text-ink-mute">未跑过——{fold.ab.reason}</span>
            : (
              <span>
                {fold.ab.tasks} 个任务 / {fold.ab.pairs} 对 · token 中位
                <span className={(fold.ab.medianDeltaPct ?? 0) < 0 ? 'text-ok' : 'text-warn'}>
                  {' '}{(fold.ab.medianDeltaPct ?? 0) > 0 ? '+' : ''}{fold.ab.medianDeltaPct ?? '—'}%
                </span>
                {' '}· 质量 {fold.ab.qualityOk ? '通过' : '未全过'} · 验收 {fold.ab.acceptanceOk ? '通过' : '未全过'}
                {' '}
                <span className={`ml-1 px-1.5 py-0.5 rounded-full ${fold.ab.decision === 'can_flip' ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}>
                  {fold.ab.decision === 'can_flip' ? '可切开启' : '保持只记账'}
                </span>
                {fold.ab.note ? <span className="block mt-1 text-ink-mute">{fold.ab.note}</span> : null}
              </span>
            )}
        </div>
      </Section>

      {/* zx_20261204_4 S6：自省周报——这一周系统学到了什么、哪些被隔离了（只读）。 */}
      <Section className="mb-4">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-semibold">自省周报（近 {digest?.windowDays ?? 7} 天 · 只读）</h3>
          <div className="flex items-center gap-2">
            {/* zx_20261208_4 S4：效能/退役的下钻入口（不在导航表里新增一级入口，只做同域下钻）。 */}
            <button
              onClick={() => navigate('/self-evolve')}
              className="text-xs px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper"
            >
              台账与效能 →
            </button>
            {digestError ? <State ok={false} reason={digestError} /> : null}
          </div>
        </div>
        {!digest ? (
          <p className="text-sub text-ink-mute">未读取</p>
        ) : (
          <div className="text-sub text-ink-soft space-y-1">
            {digest.proposals?.ok ? (
              <p>
                提案：新建 <b>{digest.proposals.value.created}</b> · 待批 <b>{digest.proposals.value.pending}</b>
                {' '}· 本周生效 <b>{digest.proposals.value.applied}</b> · 拒绝 <b>{digest.proposals.value.rejected}</b>
                {/* zx_20261208_1 S4：未验证单列——「生效」不再是免检章，缺证据的改动手上有几条要看得见。 */}
                {' '}· 未验证 <b className={(digest.proposals.value.unverified ?? 0) > 0 ? 'text-warn' : ''}>{digest.proposals.value.unverified ?? 0}</b>
                {' '}· 本周隔离 <b className={digest.proposals.value.quarantined > 0 ? 'text-warn' : ''}>{digest.proposals.value.quarantined}</b>
                {' '}· 回滚 <b>{digest.proposals.value.rolledBack}</b>
                {/* zx_20261208_4 S4：退役单列（与回滚是两条终态路径，不混成一个数）。 */}
                {' '}· 本周退役 <b>{digest.proposals.value.retired ?? 0}</b>
              </p>
            ) : <p className="text-ink-mute">提案计数读不到：{digest.proposals?.error}</p>}
            {digest.denials?.ok ? (
              <p>同类拒绝：本周 {fmtNum(digest.denials.value.thisWeek)} · 上周 {fmtNum(digest.denials.value.lastWeek)}</p>
            ) : <p className="text-ink-mute">拒绝计数读不到：{digest.denials?.error}</p>}
            {digest.qualityMedian?.ok ? (
              <p>质量中位：本周 {fmtNum(digest.qualityMedian.value.thisWeek)} · 上周 {fmtNum(digest.qualityMedian.value.lastWeek)}</p>
            ) : <p className="text-ink-mute">质量中位读不到：{digest.qualityMedian?.error}</p>}
            {digest.healing?.ok ? (
              <p>自愈：本周 {digest.healing.value.thisWeek.success}/{digest.healing.value.thisWeek.total} · 上周 {digest.healing.value.lastWeek.success}/{digest.healing.value.lastWeek.total}</p>
            ) : <p className="text-ink-mute">自愈账读不到：{digest.healing?.error}</p>}
            {digest.pendingHealth?.ok ? (
              digest.pendingHealth.value.readable ? (
                <p>
                  待决证据复核：共 <b>{digest.pendingHealth.value.summary.total}</b> 条
                  {' '}· 仍成立 <b>{digest.pendingHealth.value.summary.holds}</b>
                  {' '}· 证据已不足 <b className={digest.pendingHealth.value.summary.insufficient > 0 ? 'text-warn' : ''}>{digest.pendingHealth.value.summary.insufficient}</b>
                  {' '}· 证据未知 <b>{digest.pendingHealth.value.summary.unknown}</b>
                  {' '}· 待决 ≥14 天 <b>{digest.pendingHealth.value.summary.stale14}</b>
                </p>
              ) : <p className="text-ink-mute">待决证据复核读不到：{digest.pendingHealth.value.error}</p>
            ) : <p className="text-ink-mute">待决证据复核读不到：{digest.pendingHealth?.error}</p>}
            {digest.quarantined?.ok && digest.quarantined.value.length > 0 ? (
              <div className="mt-1">
                <p className="font-medium text-warn">当前隔离 {digest.quarantined.value.length} 条（可在待办里解除或回滚）：</p>
                <ul className="mt-1 space-y-0.5">
                  {digest.quarantined.value.slice(0, 5).map((q) => (
                    <li key={q.id} className="text-mini text-ink-mute break-words">
                      <span className="font-mono">{q.kind}</span> {q.note || q.target} —— {q.reason || '未记录原因'}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {digest.note ? <p className="text-mini text-ink-mute">{digest.note}</p> : null}
          </div>
        )}
      </Section>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
        <Section>
          <div className="flex items-center justify-between mb-2"><h3 className="text-sm font-semibold">调度队列</h3>{data && <State ok={data.jobs.ok} reason={data.jobs.reason} />}</div>
          {data?.jobs.ok ? (
            <div className="text-sub text-ink-soft space-y-1">
              <p>待执行 <b>{data.jobs.value!.pending}</b> · 执行中 <b>{data.jobs.value!.running}</b> · 24h 失败 <b className={data.jobs.value!.failed24h > 0 ? 'text-bad' : ''}>{data.jobs.value!.failed24h}</b></p>
              <p>最老待执行：{fmtAge(data.jobs.value!.oldestPendingMs)}</p>
              <p className="text-mini text-ink-mute">按类型：{Object.entries(data.jobs.value!.byType).map(([k, v]) => `${k} ${v}`).join(' · ') || '无作业'}</p>
              <button onClick={() => navigate('/tasks')} className="text-mini text-accent hover:underline">打开任务列表</button>
            </div>
          ) : <p className="text-sub text-ink-mute">读不到这块：{data?.jobs.reason ?? emptyLabel}</p>}
        </Section>

        <Section>
          <div className="flex items-center justify-between mb-2"><h3 className="text-sm font-semibold">任务态</h3>{data && <State ok={data.tasks.ok} reason={data.tasks.reason} />}</div>
          {data?.tasks.ok ? (
            <div className="text-sub text-ink-soft space-y-1">
              <p>执行中 <b>{data.tasks.value!.executing}</b> · 运行 <b>{data.tasks.value!.running}</b> · 暂停 <b>{data.tasks.value!.paused}</b></p>
              <p className={data.tasks.value!.stale > 0 ? 'text-warn' : ''}>无心跳执行态：<b>{data.tasks.value!.stale}</b>{data.tasks.value!.staleOldest ? `（最老 ${data.tasks.value!.staleOldest}）` : ''}</p>
              <button onClick={() => navigate('/tasks')} className="text-mini text-accent hover:underline">去任务列表处置</button>
            </div>
          ) : <p className="text-sub text-ink-mute">读不到这块：{data?.tasks.reason ?? emptyLabel}</p>}
        </Section>

        <Section>
          <div className="flex items-center justify-between mb-2"><h3 className="text-sm font-semibold">构建锁</h3>{data && <State ok={data.locks.ok} reason={data.locks.reason} />}</div>
          {data?.locks.ok ? (
            <div className="text-sub text-ink-soft space-y-1">
              <p>在册 <b>{data.locks.value!.total}</b> · 持有中 <b>{data.locks.value!.active}</b> · 已过期 <b className={data.locks.value!.expired > 0 ? 'text-warn' : ''}>{data.locks.value!.expired}</b> · 坏文件 <b className={data.locks.value!.bad > 0 ? 'text-bad' : ''}>{data.locks.value!.bad}</b></p>
              {data.locks.value!.items.slice(0, 5).map((l) => (
                <p key={`${l.repoRoot}:${l.taskId}`} className="text-mini text-ink-mute truncate" title={l.repoRoot}>
                  {l.expired ? '已过期' : '持有中'} · {l.taskId.slice(0, 8)} · {l.command.slice(0, 60)}
                </p>
              ))}
              <p className="text-mini text-ink-mute">锁在 30 分钟后自愈；本页只读，不替你释放。</p>
            </div>
          ) : <p className="text-sub text-ink-mute">读不到这块：{data?.locks.reason ?? emptyLabel}</p>}
        </Section>

        <Section>
          <div className="flex items-center justify-between mb-2"><h3 className="text-sm font-semibold">数据库文件</h3>{data && <State ok={data.db.ok} reason={data.db.reason} />}</div>
          {data?.db.ok ? (
            <div className="text-sub text-ink-soft space-y-1">
              <p>主库 <b>{data.db.value!.dbBytes == null ? '未记录' : formatBytes(data.db.value!.dbBytes)}</b></p>
              <p>WAL <b>{data.db.value!.walBytes == null ? '未记录' : formatBytes(data.db.value!.walBytes)}</b> · SHM <b>{data.db.value!.shmBytes == null ? '未记录' : formatBytes(data.db.value!.shmBytes)}</b></p>
              <p className="text-mini text-ink-mute">WAL 偏大通常意味着长时间未检查点；本页只读。</p>
            </div>
          ) : <p className="text-sub text-ink-mute">读不到这块：{data?.db.reason ?? emptyLabel}</p>}
        </Section>

        <Section>
          <div className="flex items-center justify-between mb-2"><h3 className="text-sm font-semibold">IM 补发</h3>{data && <State ok={data.im.ok} reason={data.im.reason} />}</div>
          {data?.im.ok ? (
            <div className="text-sub text-ink-soft space-y-1">
              <p>待补发 <b>{data.im.value!.pending}</b> · 死信 <b className={data.im.value!.dead > 0 ? 'text-bad' : ''}>{data.im.value!.dead}</b> · 配额阻塞 <b>{data.im.value!.blocked_quota}</b> · 其它 <b>{data.im.value!.other}</b></p>
              <button onClick={() => navigate('/im')} className="text-mini text-accent hover:underline">去 IM 页处理</button>
            </div>
          ) : <p className="text-sub text-ink-mute">读不到这块：{data?.im.reason ?? emptyLabel}</p>}
        </Section>

        <Section>
          <div className="flex items-center justify-between mb-2"><h3 className="text-sm font-semibold">cron 心跳</h3>{data && <State ok={data.cron.ok} reason={data.cron.reason} />}</div>
          {data?.cron.ok ? (
            <div className="text-sub text-ink-soft space-y-1">
              <p>在册项目定时：<b>{data.cron.value!.registeredProjects}</b></p>
              <p className={data.cron.value!.heartbeatOk === false ? 'text-warn' : ''}>
                最近一次触发：{data.cron.value!.heartbeatAgeMs == null ? '未记录（从未触发）' : fmtAge(data.cron.value!.heartbeatAgeMs)}
                {data.cron.value!.lastSuccess === false ? '（上次失败）' : ''}
              </p>
              <p className="text-mini text-ink-mute">阈值 30 分钟（与健康自检同一数）。</p>
              {/* zx_20261215_2 S2：定时任务管理页入口（下钻页，不进一级导航——导航真源仍 24 项）。 */}
              <button onClick={() => navigate('/schedules')} className="text-mini text-accent hover:underline">
                定时任务管理（新建 / 启停 / 删除）
              </button>
            </div>
          ) : <p className="text-sub text-ink-mute">读不到这块：{data?.cron.reason ?? emptyLabel}</p>}
        </Section>

        <Section>
          <div className="flex items-center justify-between mb-2"><h3 className="text-sm font-semibold">ANS</h3>{data && <State ok={data.ans.ok} reason={data.ans.reason} />}</div>
          {data?.ans.ok ? (
            <div className="text-sub text-ink-soft space-y-1">
              <p className="truncate" title={data.ans.value!.baseUrl}>{data.ans.value!.baseUrl || '未配置地址'}</p>
              <p className={data.ans.value!.reachable === false ? 'text-bad' : ''}>
                {data.ans.value!.reachable == null ? '未探测' : data.ans.value!.reachable ? `可达（${data.ans.value!.latencyMs ?? '?'} ms）` : `不可达：${data.ans.value!.reason || '未提供原因'}`}
              </p>
              <p className="text-mini text-ink-mute">探活 2 秒有界；失败不代表任务一定跑不动。</p>
              <button onClick={() => navigate('/settings')} className="text-mini text-accent hover:underline">去设置检查</button>
            </div>
          ) : <p className="text-sub text-ink-mute">读不到这块：{data?.ans.reason ?? emptyLabel}</p>}
        </Section>

        <Section>
          <div className="flex items-center justify-between mb-2"><h3 className="text-sm font-semibold">磁盘</h3>{data && <State ok={data.disk.ok} reason={data.disk.reason} />}</div>
          {data?.disk.ok ? (
            <div className="text-sub text-ink-soft space-y-1">
              <p>可用 <b className={(data.disk.value!.freeBytes ?? Infinity) < 1024 ** 3 ? 'text-warn' : ''}>{data.disk.value!.freeBytes == null ? '未记录' : formatBytes(data.disk.value!.freeBytes)}</b></p>
              <p>总量 {data.disk.value!.totalBytes == null ? '未记录' : formatBytes(data.disk.value!.totalBytes)}</p>
            </div>
          ) : <p className="text-sub text-ink-mute">读不到这块：{data?.disk.reason ?? emptyLabel}</p>}
        </Section>

        <Section>
          <div className="flex items-center justify-between mb-2"><h3 className="text-sm font-semibold">附件（只读）</h3>{data && <State ok={data.attachments.ok} reason={data.attachments.reason} />}</div>
          {data?.attachments.ok ? (
            <div className="text-sub text-ink-soft space-y-1">
              <p>共 <b>{data.attachments.value!.totalFiles}</b> 件 · {formatBytes(data.attachments.value!.totalBytes)}</p>
              <p>被任务/成果引用 <b>{data.attachments.value!.referenced}</b> · 孤儿 <b className={data.attachments.value!.orphan > 0 ? 'text-warn' : ''}>{data.attachments.value!.orphan}</b></p>
              <p className="text-mini text-ink-mute">最老文件：{fmtAge(data.attachments.value!.oldestAgeMs)}；本块只读，不删任何文件。</p>
            </div>
          ) : <p className="text-sub text-ink-mute">读不到这块：{data?.attachments.reason ?? emptyLabel}</p>}
        </Section>
      </div>

      {issues.length > 0 && (
        <div className="mt-4 rounded-control border border-warn/30 bg-warn-soft px-3 py-2 text-sub text-warn flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
          <span>值得看一眼：{issues.join('；')}。本页只报事实，不替你做处置。</span>
        </div>
      )}
    </div>
  );
}
