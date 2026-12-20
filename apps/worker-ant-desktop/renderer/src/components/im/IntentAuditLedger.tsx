/**
 * 理解账子区（S7「一屏一事」拆分 · 通知账区的第二本账）
 *
 * 从 `pages/IMPage.tsx` **原样搬出**理解账的 state / handler / JSX。
 * **只搬不改**：数据取法（`im.intentAudit` / `im.intentAuditExport`）、刷新时机（展开时取一次 +
 * 手动刷新）、操作入口（查看 / 收起 / 刷新 / 导出 CSV / 前往任务）与拆分前逐项一致，仅改变载体位置。
 *
 * 与通知账各开各的折叠：一个问"理解对不对"，一个问"通知发没发"。
 */
import { useState } from 'react';
import { useAppEvent, useAppEventRefresher } from '../../lib/useAppEvents';
import { useNavigate } from 'react-router-dom';
import { Section } from '../ui/Card';
import { im } from '../../lib/ipc';
import { formatDbTime } from '../../lib/deliverable-view';
import type { IntentAuditRow } from '../../../../src/main/core/im/im-intent-audit.js';
import { INTENT_LABEL, INTENT_TONE, ROUTE_LABEL, userLabel } from './im-shared';

export function IntentAuditLedger({ channelId }: { channelId?: string | null }) {
  const navigate = useNavigate();
  // zx_20261108_1 B3: 理解账——每条入站消息为什么被当成任务/查询/闲聊、走的是哪条路由，连同理由一并可核对。
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditRows, setAuditRows] = useState<IntentAuditRow[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [auditMsg, setAuditMsg] = useState<{ok:boolean;text:string}|null>(null);

  async function loadIntentAudit() {
    setAuditLoading(true); setAuditError(''); setAuditMsg(null);
    try {
      const r = await im.intentAudit({ ...(channelId ? { channelId } : {}), limit: 100 });
      setAuditRows(r.rows); setAuditTotal(r.total);
    } catch(e) {
      const msg = (e as Error).message || '读取理解账失败';
      setAuditError((e as {code?:string}).code === 'TEAM_REQUIRED' ? `审计视图属于团队版能力：${msg}` : `读取理解账失败：${msg}`);
    } finally { setAuditLoading(false); }
  }
  function toggleIntentAudit() { const next=!auditOpen; setAuditOpen(next); if(next) void loadIntentAudit(); }
  // zx_20261220_3 S5：展开态订阅入站事件 + 全局 60s 兜底（保留手动刷新）。
  useAppEvent('nodes', (env) => { if (auditOpen && env.payload.type === 'im.message_inbound') void loadIntentAudit(); });
  useAppEventRefresher(() => { if (auditOpen) void loadIntentAudit(); });
  async function handleIntentAuditExport() {
    setAuditMsg(null);
    try {
      const r = await im.intentAuditExport({ ...(channelId ? { channelId } : {}) });
      setAuditMsg({ ok: true, text: `已导出 ${r.rows} 条到 ${r.savedTo}` });
    } catch(e) {
      const msg = (e as Error).message || '导出失败';
      setAuditMsg({ ok: false, text: (e as {code?:string}).code === 'TEAM_REQUIRED' ? `审计导出属于团队版能力：${msg}` : `导出失败：${msg}` });
    }
  }

  return (
    /* zx_20261108_1 B3(维特根斯坦·意义即使用 / 管子·度量衡): **理解账**——每条入站消息为什么被当成
        任务/查询/闲聊、走的是哪条路由，连同理由一并可核对；只读，团队版 `audit_view` / `audit_export` 闸。
        与上面的通知账各开各的折叠：一个问"理解对不对"，一个问"通知发没发"。 */
    <Section padded={false} className="mb-4 border-line text-sm">
      <div className="p-3 flex items-center flex-wrap gap-x-2 gap-y-1">
        <span className="text-ink-soft">{!auditOpen?'理解账（每条消息为何被当成任务/查询/闲聊）':auditLoading&&!auditRows.length?'理解账：读取中…':`理解账：最近 ${auditRows.length} 条${auditTotal>auditRows.length?`（共 ${auditTotal} 条）`:''}`}</span>
        <button onClick={toggleIntentAudit} className="text-accent underline hover:no-underline">{auditOpen?'收起':'查看'}</button>
        {auditOpen&&<button onClick={()=>void loadIntentAudit()} disabled={auditLoading} className="text-accent underline hover:no-underline disabled:opacity-50">刷新</button>}
        {auditOpen&&<button onClick={()=>void handleIntentAuditExport()} className="text-accent underline hover:no-underline">导出 CSV</button>}
        {auditOpen&&channelId&&<span className="text-xs text-ink-mute">仅当前渠道</span>}
        {auditMsg&&<span className={`text-xs ${auditMsg.ok?'text-ok':'text-bad'}`}>{auditMsg.text}</span>}
      </div>
      {auditOpen&&<div className="border-t border-line px-3 py-2 max-h-96 overflow-y-auto">
        {auditError?<p className="text-xs text-bad py-2">{auditError}</p>
          :auditLoading?<p className="text-xs text-ink-mute py-2">加载中…</p>
          :auditRows.length===0?<p className="text-xs text-ink-mute py-2">没有入站消息的理解记录。</p>
          :<div className="space-y-1.5">{auditRows.map(r=>(
            <div key={r.id} className="bg-paper rounded p-2 text-xs">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-ink-soft">{formatDbTime(r.createdAt)} · {r.channelName||r.channelId.slice(0,8)} · {userLabel(r.externalUserId)} · <span className={`px-1 rounded ${INTENT_TONE[r.intent]||'bg-line text-ink-soft'}`}>{INTENT_LABEL[r.intent]||r.intent||'未判定'}</span> · {ROUTE_LABEL[r.route]||r.route||'未记录'}</span>
                {r.taskId&&<button type="button" onClick={()=>navigate(`/tasks/${r.taskId}`)} className="shrink-0 px-1.5 py-0.5 rounded bg-accent-soft text-accent hover:bg-accent-soft" title={`前往任务：${r.taskId}`}>前往任务</button>}
              </div>
              {r.routeReason&&<p className="text-ink-mute mt-0.5 break-words">理由：{r.routeReason}</p>}
              {r.text&&<p className="text-ink-mute mt-0.5 break-words">{r.text}</p>}
            </div>
          ))}</div>}
      </div>}
    </Section>
  );
}
