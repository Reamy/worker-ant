/**
 * 通知账子区（S7「一屏一事」拆分 · 通知账）
 *
 * 从 `pages/IMPage.tsx` **原样搬出**通知意图账的 state / handler / JSX。
 * **只搬不改**：数据取法（`im:notifyLogList`）、刷新时机（展开时取一次 + 手动刷新）、
 * 操作入口（查看 / 收起 / 刷新）与拆分前逐项一致，仅改变载体位置。
 *
 * 与出站补发账**各开各的折叠**（两本账问的不是一件事，展开一个不该翻出另一个）。
 */
import { useState } from 'react';
import { useAppEvent, useAppEventRefresher } from '../../lib/useAppEvents';
import { Section } from '../ui/Card';
import { invoke } from '../../lib/ipc';
import { formatDbTime } from '../../lib/deliverable-view';
import { type NotifyLogRow, NOTIFY_OUTCOME_LABEL, NOTIFY_KIND_LABEL, NOTIFY_LOG_PAGE } from './im-shared';
import { ImZoneHeader } from './ImZoneHeader';

export function NotifyLedger() {
  // zx_20261106_1 M7: 通知意图账——与补发账**各开各的折叠**（两本账问的不是一件事，展开一个不该翻出另一个）。
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [notifyRows, setNotifyRows] = useState<NotifyLogRow[]>([]);
  const [notifyLoading, setNotifyLoading] = useState(false);
  const [notifyError, setNotifyError] = useState('');

  // zx_20261106_1 M7: 取通知意图账——只读；`at` 由 main 侧转 ISO 字符串（不让这里猜毫秒/时区）。
  //   失败只影响本面板（`notifyError` 就地显示），不把整页弄红——补发账/渠道列表仍可用。
  async function loadNotifyLog() {
    setNotifyLoading(true); setNotifyError('');
    try {
      const d = await invoke('im:notifyLogList', { limit: NOTIFY_LOG_PAGE, offset: 0 }) as unknown as NotifyLogRow[]|null;
      setNotifyRows(Array.isArray(d) ? d : []);
    } catch(e) { setNotifyError((e as Error).message || '读取通知账失败'); }
    finally { setNotifyLoading(false); }
  }
  function toggleNotify() { const next=!notifyOpen; setNotifyOpen(next); if(next) void loadNotifyLog(); }
  // zx_20261220_3 S5：展开态订阅 IM 收发事件 + 全局 60s 兜底（保留手动刷新）。
  useAppEvent('nodes', (env) => { if (notifyOpen && (env.payload.type === 'im.message_outbound' || env.payload.type === 'im.message_inbound')) void loadNotifyLog(); });
  useAppEventRefresher(() => { if (notifyOpen) void loadNotifyLog(); });

  return (
    /* zx_20261106_1 M7(海德格尔·在场 / 维特根斯坦·意义即使用): 通知意图账——回答「这条任务**到底有没有**尝试通知我」。
        与上面的补发账并列但**恒在**：补发账只在"发了没成"时现身，而用户追问的常是"怎么没通知我"，
        那件事只能靠这本账证明（想过/发了/跳过/聚并各说各的）；只读、不触发发送。 */
    <><ImZoneHeader title="通知账"
      claim="这里回答「这条任务到底有没有尝试通知我」：通知意图账与理解账并排，只读、不触发发送。"
      next="先看通知账的「结果」（想过／发了／跳过／聚并），再看理解账判断它打算做什么。" /><Section padded={false} className="mb-4 border-line text-sm">
      <div className="p-3 flex items-center flex-wrap gap-x-2 gap-y-1">
        {/* 未展开时**不报条数**——没取过就说"最近 0 条"是假话（页上那条数是"我没取"，不是"库里没有"）。 */}
        <span className="text-ink-soft">{!notifyOpen?'通知账（决定发没发、结果如何）':notifyLoading&&!notifyRows.length?'通知账：读取中…':`通知账：最近 ${notifyRows.length} 条`}</span>
        <button onClick={toggleNotify} className="text-accent underline hover:no-underline">{notifyOpen?'收起':'查看'}</button>
        {notifyOpen&&<button onClick={()=>void loadNotifyLog()} disabled={notifyLoading} className="text-accent underline hover:no-underline disabled:opacity-50">刷新</button>}
      </div>
      {notifyOpen&&<div className="border-t border-line px-3 py-2 max-h-96 overflow-y-auto">
        {notifyError?<p className="text-xs text-bad py-2">读取通知账失败：{notifyError}</p>
          :notifyLoading?<p className="text-xs text-ink-mute py-2">加载中…</p>
          :notifyRows.length===0?<p className="text-xs text-ink-mute py-2">没有通知意图记录。</p>
          :<div className="space-y-1.5">{notifyRows.map(r=>{
            // 空结果**不等于**「意图待回填」：迁移前的老行没有结果列，结果**永远不会**被回填；
            //   把两者混成一词，用户会把一屏历史当"还在等"。故单列一个旧账词，并说明缘由。
            const outcome = r.outcome || 'legacy';
            const outcomeText = outcome==='legacy' ? '旧账（未记结果）' : (NOTIFY_OUTCOME_LABEL[outcome]||outcome);
            const tone = outcome==='sent'?'text-ok':outcome==='error'?'text-bad':outcome==='skipped'?'text-ink-mute':outcome==='suppressed'?'text-warn':'text-ink-soft';
            return <div key={r.id} className="bg-paper rounded p-2 text-xs">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                {/* 任务标题取不到（已删/无归属）时退短 id，不拿 id 冒充标题；两样都没有就如实说"无任务"。 */}
                <span className="text-ink-soft">{formatDbTime(r.at)} · {r.task_title||(r.task_id?r.task_id.slice(0,8):'（无任务）')} · {NOTIFY_KIND_LABEL[r.kind]||r.kind} · <span className={tone} title={outcome==='legacy'?'该行写入于结果列上线之前，结果未被记录，也不会被回填':(r.suppressed?'同项目同类型在聚并窗口内，本次未真发':undefined)}>{outcomeText}</span></span>
                {/* `suppressed=1` 是**落库事实**（窗口内被聚并），与 outcome 列分开说——两者可并存（outcome 常停在 intent）。 */}
                {!!r.suppressed&&<span className="shrink-0 text-micro px-1.5 py-0.5 rounded-full bg-warn-soft text-warn" title="同项目同类型在聚并窗口内，本次未真发">窗口内聚并</span>}
              </div>
              {r.detail&&<p className="text-ink-mute mt-0.5 break-words">原因：{r.detail}</p>}
            </div>;
          })}</div>}
      </div>}
    </Section></>
  );
}
