/**
 * zx_20261017_1 批二（管子·度量衡 / 维特根斯坦·意义即使用）: **审计视图**——一屏回答"谁在什么时候改了什么"。
 *
 * 数据是 main 侧**一个读模型**（`core/audit-log.ts`）：新审计账 + 设备控制账 + 外部终端调用账
 *   投影成同一把尺，按时间倒序。界面不自己拼三张表（那正是本页要消灭的负担）。
 *
 * ⚠ 词表（来源/动作的人话名）与行形状**同引** `core/audit-labels.ts` 一处真源——不在此手抄第二份。
 * ⚠ 锁定档位：main 回 `TEAM_REQUIRED` ⇒ 整页只显示升级提示（与协同面板同形）；不显示一张空表
 *   冒充"没有审计记录"（那两件事不是一回事）。
 */
import { PageHeader } from '../components/ui';
import { useEffect, useState } from 'react';
import { ShieldCheck, RefreshCw, Download } from 'lucide-react';
import { audit as auditApi, IpcError } from '../lib/ipc';
import { useLiveQuery } from '../lib/useLiveQuery';
import { FreshnessPill } from '../components/FreshnessPill';
import { formatDbTime } from '../lib/deliverable-view';
import {
  AUDIT_SOURCES, AUDIT_SOURCE_LABEL, auditActionLabel, type AuditEventRow, type AuditSource,
} from '../../../src/main/core/audit-labels.js';

/** zx_20261115_1 M7「真」：结果徽标走中文词表（机器码留在 title 里，可悬停核对）。 */
const AUDIT_RESULT_LABEL: Record<string, string> = { ok: '成功', denied: '被拒', error: '失败' };

/** 结果徽标：ok / denied / error 三态各一色；新账动作无此概念（空串）⇒ 不渲染。 */
function ResultBadge({ result }: { result: string }) {
  if (!result) return <span className="text-ink-mute">—</span>;
  const cls = result === 'ok' ? 'bg-ok-soft text-ok'
    : result === 'denied' ? 'bg-warn-soft text-warn'
    : 'bg-bad-soft text-bad';
  return <span className={`text-micro px-1.5 py-0.5 rounded ${cls}`} title={result}>{AUDIT_RESULT_LABEL[result] ?? result}</span>;
}

function SourceBadge({ source }: { source: AuditSource }) {
  const cls = source === 'device' ? 'bg-accent-soft text-accent'
    : source === 'terminal' ? 'bg-accent-soft text-accent'
    : source === 'node' ? 'bg-accent-soft text-accent'
    : 'bg-paper text-ink-soft';
  return <span className={`text-micro px-1.5 py-0.5 rounded whitespace-nowrap ${cls}`}>{AUDIT_SOURCE_LABEL[source]}</span>;
}

function detailText(row: AuditEventRow): string {
  const keys = Object.keys(row.detail);
  if (keys.length === 0) return '';
  try { return JSON.stringify(row.detail); } catch { return ''; }
}

function Row({ row }: { row: AuditEventRow }) {
  const detail = detailText(row);
  // zx_20261115_1 M7：明细此前是一段 280px 截断的 JSON（看不见全貌也没法展开）⇒ 可展开/收起。
  const [open, setOpen] = useState(false);
  const target = [row.targetType, row.targetId].filter(Boolean).join(' / ');
  return (
    <tr className="border-t border-line align-top">
      <td className="py-2 pr-3 text-xs text-ink-mute whitespace-nowrap">{formatDbTime(row.createdAt)}</td>
      <td className="py-2 pr-3 whitespace-nowrap"><SourceBadge source={row.source} /></td>
      <td className="py-2 pr-3">
        <div className="text-sm text-ink">{auditActionLabel(row.action)}</div>
        <div className="text-micro text-ink-mute font-mono">{row.action}</div>
      </td>
      <td className="py-2 pr-3 text-xs text-ink-soft">
        <div>{target || '—'}</div>
        {row.actorRef && <div className="text-micro text-ink-mute font-mono">发起者：{row.actorRef}</div>}
      </td>
      <td className="py-2 pr-3 whitespace-nowrap">
        <ResultBadge result={row.result} />
        {row.note && <div className="text-micro text-warn mt-0.5">{row.note}</div>}
      </td>
      <td className="py-2 text-mini text-ink-mute font-mono max-w-[280px]">
        {detail ? (
          <button onClick={() => setOpen((v) => !v)} className="text-left hover:underline" title={open ? '收起' : '展开完整明细'}>
            <span className={open ? 'whitespace-pre-wrap break-all block max-w-[560px]' : 'block truncate'}>{detail}</span>
            <span className="text-micro text-accent">{open ? '收起' : '展开'}</span>
          </button>
        ) : '—'}
      </td>
    </tr>
  );
}

type LoadState =
  | { locked: true; message: string; events: AuditEventRow[] }
  | { locked: false; events: AuditEventRow[] };

export default function AuditPage() {
  const [source, setSource] = useState<AuditSource | ''>('');
  /** 页大小（200 起，每次 +200，上限 500 = core 的 MAX_LIMIT）。 */
  const [limit, setLimit] = useState(200);
  // 换来源筛选 ⇒ 回到 200（否则新筛选下"看着有一千条"的假象）。
  useEffect(() => { setLimit(200); }, [source]);
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // zx_20261018_3 批七：导出吃当前**筛选**（不吃分页——导出的就是这一屏口径的全部行）。
  const doExport = async () => {
    setExporting(true);
    setExportMsg(null);
    try {
      const r = await auditApi.exportCsv(source ? { source } : undefined);
      setExportMsg({ ok: true, text: `已导出 ${r.rows} 行 → ${r.savedTo}` });
    } catch (e) {
      setExportMsg({ ok: false, text: e instanceof IpcError ? e.message : (e as Error)?.message || String(e) });
    } finally {
      setExporting(false);
    }
  };
  const q = useLiveQuery<LoadState>(async () => {
    try {
      // zx_20261115_1 M7：页大小可增（此前写死 200、无翻页 ⇒ 第 201 条起在界面上永远看不到）。
      //   上限 500 是 core 的 `MAX_LIMIT`；到顶时界面如实提示"请用筛选或导出"，不假装已看全。
      const payload = await auditApi.list({ limit, ...(source ? { source } : {}) });
      return { locked: false, events: payload.events };
    } catch (e) {
      if (e instanceof IpcError && e.code === 'TEAM_REQUIRED') {
        return { locked: true, message: e.message, events: [] };
      }
      throw e;
    }
  }, [source, limit], {
    // 审计是可写动作的旁账：这几类事件到达时复取（不是数据源，只是刷新触发）。
    liveTypes: ['node.request_dispatched', 'node.request_result', 'device.discovered', 'device.status_changed'],
    debounceMs: 700,
  });

  if (q.loading && q.data == null) {
    return <div className="flex justify-center py-12"><div className="animate-spin h-8 w-8 border-2 border-accent border-t-transparent rounded-full" /></div>;
  }

  const locked = q.data?.locked === true;
  const events = q.data?.events ?? [];

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div>
          <PageHeader eyebrow="协同" title="审计视图" claim="谁在什么时候动了什么：三本账合成一条线，只读、不改历史。" />
          <p className="text-mini text-ink-mute mt-0.5">改档、派活、许可激活、设备控制与外部终端调用——同一时间线。</p>
        </div>
        <div className="flex items-center gap-2">
          <FreshnessPill q={q} />
          {!locked && (
            <button
              onClick={() => void doExport()}
              disabled={exporting}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-line rounded-control hover:bg-paper disabled:opacity-50"
              title="把当前筛选下的全部审计记录导出为 CSV"
            >
              <Download className="w-3.5 h-3.5" />
              {exporting ? '导出中…' : '导出 CSV'}
            </button>
          )}
          <button aria-label="刷新" onClick={() => void q.reload()} className="p-2 hover:bg-paper rounded-control" title="刷新">
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {locked ? (
        <div className="rounded-control border border-accent/25 bg-accent-soft px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-medium text-accent mb-1">
            <ShieldCheck className="w-4 h-4" />「审计视图」属于团队版能力
          </div>
          <div className="text-xs text-accent">{q.data?.locked ? q.data.message : ''}</div>
        </div>
      ) : (
        <>
          {q.error && (
            <div className="mb-4 rounded-control border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">
              读取审计记录失败：{q.error}
            </div>
          )}

          {exportMsg && (
            <div className={`mb-3 rounded-control border px-3 py-2 text-xs ${exportMsg.ok ? 'border-ok/30 bg-ok-soft text-ok' : 'border-bad/30 bg-bad-soft text-bad'}`}>
              {exportMsg.text}
            </div>
          )}

          <div className="mb-3 flex items-center gap-2 text-xs text-ink-mute">
            <span>来源</span>
            <select
              value={source}
              onChange={(e) => setSource(e.target.value as AuditSource | '')}
              className="border border-line rounded-control px-2 py-1 bg-surface"
            >
              <option value="">全部</option>
              {AUDIT_SOURCES.map((s) => <option key={s} value={s}>{AUDIT_SOURCE_LABEL[s]}</option>)}
            </select>
          </div>

          {events.length === 0 ? (
            <div className="rounded-control border border-dashed border-line px-4 py-10 text-center text-sm text-ink-mute">
              还没有审计记录。改档、派活、激活许可、设备控制与外部终端调用都会在这里留一行。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="text-mini text-ink-mute uppercase tracking-wider">
                    <th className="pb-2 pr-3 font-medium">时间</th>
                    <th className="pb-2 pr-3 font-medium whitespace-nowrap">来源</th>
                    <th className="pb-2 pr-3 font-medium">动作</th>
                    <th className="pb-2 pr-3 font-medium">对象</th>
                    <th className="pb-2 pr-3 font-medium">结果</th>
                    <th className="pb-2 font-medium">明细</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((row) => <Row key={`${row.source}:${row.id}`} row={row} />)}
                </tbody>
              </table>
              {/* zx_20261115_1 M7：页脚说明"看到了多少、还能不能多看"——不把一页当全量。 */}
              <div className="mt-3 flex items-center gap-3 text-sub text-ink-mute">
                <span>已显示 {events.length} 条</span>
                {events.length >= limit && limit < 500 && (
                  <button onClick={() => setLimit(Math.min(500, limit + 200))} className="underline text-accent">加载更多</button>
                )}
                {events.length >= 500 && (
                  <span className="text-warn">已达单页上限 500 条；更早的记录请用来源筛选或「导出 CSV」查看。</span>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
