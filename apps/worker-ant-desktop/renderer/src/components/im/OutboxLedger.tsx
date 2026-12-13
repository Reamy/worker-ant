/**
 * 出站补发账子区（S7「一屏一事」拆分 · 出站）
 *
 * 从 `pages/IMPage.tsx` **原样搬出**出站补发账的 state / handler / effect / JSX。
 * **只搬不改**：数据取法（`im:outboxStats` / `im:outboxList`）、刷新时机（挂载取一次 +
 * `im.message_outbound` 事件刷新 + 手动刷新）、操作入口（补发 / 关闭 / 批量关闭 / 加载更多）
 * 与拆分前逐项一致，仅改变载体位置。
 *
 * 自包含：本组件自己订阅 `onTaskEvent` 的 `im.message_outbound` 刷新统计与明细（拆分前在页面
 * 单一订阅里处理，拆分后事件广播给本组件，效果等价）；挂载时消费一次托盘「出站未送达 →」意图。
 */
import { useEffect, useRef, useState } from 'react';
import { Section } from '../ui/Card';
import { invoke } from '../../lib/ipc';
import { confirmDialog } from '../../lib/dialog';
import { formatDbTime } from '../../lib/deliverable-view';
import { consumeImOutboxRequest } from '../../lib/uiIntent';
import {
  type OutboxStats, type OutboxRow,
  OUTBOX_GROUP_LABEL, OUTBOX_DISMISSABLE, OUTBOX_GROUP_ORDER, OUTBOX_PAGE, OUTBOX_KIND_LABEL,
  outboxReason, userLabel,
} from './im-shared';
import { ImZoneHeader } from './ImZoneHeader';

export function OutboxLedger() {
  // zx_20260911_2 M3(如实): 出站补发账只读统计——pending=待补发, dead=超窗/超次已放弃
  // zx_20260911_5 M1(得鱼忘筌/知行合一): 补四态(含 blocked_quota) + 逐条明细 + 单条手动补发
  const [outbox, setOutbox] = useState<OutboxStats>({pending:0,blocked_quota:0,dead:0,sent:0,dismissed:0,other:0,byStatus:{}});
  const [outboxOpen, setOutboxOpen] = useState(false);
  const [outboxRows, setOutboxRows] = useState<OutboxRow[]>([]);
  const [outboxBusy, setOutboxBusy] = useState<Set<string>>(new Set());
  const [outboxMsg, setOutboxMsg] = useState<{ok:boolean;text:string}|null>(null);
  // zx_20260930 M4-3: 明细**翻页**的两个状态——`outboxExhausted`=末页已取空（别再放下一个「加载更多」钮），
  //   `outboxMoreBusy`=取下一页中（按钮有在途态，点了有反馈）。
  const [outboxExhausted, setOutboxExhausted] = useState(false);
  const [outboxMoreBusy, setOutboxMoreBusy] = useState(false);
  // 页面级错误（拆分前写页面 `error`；本子区自包含后，取数失败就地显示，不把整页弄红——与通知账同一口径）。
  const [error, setError] = useState('');
  // zx_20260911_5 M1-5: 明细面板展开时, 出站/落账事件也刷新明细（此前失败落账完全不上报, 横幅只在手动点击后更新）
  const outboxOpenRef = useRef(false);
  useEffect(() => { outboxOpenRef.current = outboxOpen; }, [outboxOpen]);

  async function loadOutbox() { try { const d=await invoke('im:outboxStats') as unknown as OutboxStats|null; if(d) setOutbox({pending:d.pending||0,blocked_quota:d.blocked_quota||0,dead:d.dead||0,sent:d.sent||0,dismissed:d.dismissed||0,other:d.other||0,byStatus:d.byStatus||{}}); } catch(e){ setError(`读取补发账统计失败：${(e as Error).message}`); } }
  // zx_20260930 M4-3(得鱼忘筌): 首屏取第 0 页——此前写死 `limit:200` 且**没有下一页**，
  //   于是账超过 200 条时，多出来的行在界面上**根本不可达**（统计数得到、明细取不着）。
  async function loadOutboxRows() { try { const d=await invoke('im:outboxList',{limit:OUTBOX_PAGE, offset:0}) as unknown as OutboxRow[]|null; const rows=Array.isArray(d)?d:[]; setOutboxRows(rows); setOutboxExhausted(rows.length<OUTBOX_PAGE); } catch(e){ setError(`读取补发账明细失败：${(e as Error).message}`); } }
  /** zx_20260930 M4-3: 追加下一页（`offset` = 已列出的条数，**不整体替换**，与对话「加载更多」同一手法）。 */
  async function loadMoreOutboxRows() {
    setOutboxMoreBusy(true);
    try {
      const d=await invoke('im:outboxList',{limit:OUTBOX_PAGE, offset:outboxRows.length}) as unknown as OutboxRow[]|null;
      const more=Array.isArray(d)?d:[];
      // 按 id 去重：翻页期间若有新行落账，`offset` 会整体错位而**重复**列出同一条；
      //   重复显示是"账翻错了"，比少显示一行严重得多，故在此收一道（少显示由"加载更多"补回）。
      setOutboxRows(prev=>{ const seen=new Set(prev.map(r=>r.id)); return [...prev, ...more.filter(r=>!seen.has(r.id))]; });
      setOutboxExhausted(more.length<OUTBOX_PAGE);
    } catch(e){ setError(`读取补发账明细失败：${(e as Error).message}`); }
    finally { setOutboxMoreBusy(false); }
  }
  function toggleOutbox() { const next=!outboxOpen; setOutboxOpen(next); setOutboxMsg(null); if(next) void loadOutboxRows(); }
  async function handleOutboxRetry(id: string) {
    // zx_20260911_5 M1-4: 二次确认 + 明示配额口径（与 im:resend 同尺）——不静默消耗配额
    if (!(await confirmDialog({ title: '确认补发这条消息？\n\n手动补发走主动推送，会计入当日推送配额；配额耗尽时将无法送达。' }))) return;
    setOutboxBusy(s=>new Set(s).add(id)); setOutboxMsg(null);
    try {
      const r = await invoke('im:outboxRetry', id) as unknown as {ok:boolean;status:string;attempts:number;error?:string;note?:string};
      // zx_20260924_1 M8(终态说终态): 此前不论青红皂白都说「未送达」——把"本通道发不了件"这种
      //   **结构性、永远到不了**的结果，说成了"这一次没送到"(读起来是"再点点就好了")。
      //   现按返回的 status 分两说：还能试的 / 已经不会成了的。理由串一律取 main 给的 error，
      //   界面不另写一句同义文案（同源在 `channel-capabilities.ts`）。
      //   （`not_found` **不在此列**：main 把它包成 IpcError 抛出，走下方 catch——同一件事不多写一路。）
      const st = String(r?.status || '');
      let text: string;
      if (r?.ok) text = '已补发送达。';
      else if (st === 'unsupported_media') text = `${r?.error || '本通道发不了件'}（此项不会再送达）`;
      else if (st === 'dead') text = `最终未送达：${r?.error || '已放弃（超窗/超次）'}`;
      else if (st === 'sent') text = `该条此前已送达`;
      else text = `本次未送达：${r?.error || '未知原因'}（仍会继续补发）`;
      setOutboxMsg({ ok: !!r?.ok, text: `${text}${r?.note?`（${r.note}）`:''}` });
    } catch(e) { setOutboxMsg({ok:false,text:(e as Error).message||'补发失败'}); }
    finally { setOutboxBusy(s=>{const n=new Set(s);n.delete(id);return n;}); await loadOutbox(); if(outboxOpen) await loadOutboxRows(); }
  }
  // zx_20261110_1 B7: 终态行用户可主动关闭——关闭后不再补发，但记录保留可查。
  async function handleOutboxDismiss(id: string) {
    if (!(await confirmDialog({ title: '确认关闭这条记录？\n\n关闭后不再补发，记录保留仍可查看；此操作不可撤销。' }))) return;
    setOutboxBusy(s=>new Set(s).add(id)); setOutboxMsg(null);
    try {
      const r = await invoke('im:outboxDismiss', id, '用户关闭') as unknown as {ok:boolean;status?:string;error?:string};
      setOutboxMsg(r?.ok ? {ok:true,text:'已关闭，该条不再补发。'} : {ok:false,text:r?.error||'关闭失败'});
    } catch(e) { setOutboxMsg({ok:false,text:(e as Error).message||'关闭失败'}); }
    finally { setOutboxBusy(s=>{const n=new Set(s);n.delete(id);return n;}); await loadOutbox(); if(outboxOpen) await loadOutboxRows(); }
  }
  // 批量关闭只针对三态白名单——按钮上的数字即将被关闭的条数，不做"无过滤全清"。
  async function handleOutboxDismissTerminal() {
    const statuses = Array.from(OUTBOX_DISMISSABLE).filter(s=>(outboxCounts[s]||0)>0);
    const total = statuses.reduce((a,s)=>a+(outboxCounts[s]||0),0);
    if (total===0) { setOutboxMsg({ok:false,text:'当前没有可关闭的记录。'}); return; }
    if (!(await confirmDialog({ title: `确认关闭全部 ${total} 条不会送达的记录？\n\n仅关闭「最终未送达 / 不会送达 / 等待条件恢复」三类；待补发与已送达不受影响。关闭后不再补发，记录保留可查。` }))) return;
    try {
      const r = await invoke('im:outboxDismissTerminal', statuses, '用户批量关闭') as unknown as {dismissed:number};
      setOutboxMsg({ok:true,text:`已关闭 ${r?.dismissed||0} 条。`});
    } catch(e) { setOutboxMsg({ok:false,text:(e as Error).message||'批量关闭失败'}); }
    finally { await loadOutbox(); if(outboxOpen) await loadOutboxRows(); }
  }

  // 挂载：取统计一次 + 消费托盘「出站未送达 →」意图（跳转前先落，页面 lazy 分包，事件可能先于挂载）。
  useEffect(() => {
    void loadOutbox();
    if (consumeImOutboxRequest()) { setOutboxOpen(true); void loadOutboxRows(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 事件订阅：出站消息落账即刷新统计（明细展开时一并刷新）——拆分前在页面单一订阅里处理，此处自订阅，效果等价。
  useEffect(() => {
    if (!window.electronAPI?.onTaskEvent) return;
    return window.electronAPI.onTaskEvent((event) => {
      if (event.type === 'im.message_outbound') { void loadOutbox(); if (outboxOpenRef.current) void loadOutboxRows(); }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // zx_20260930 M4-3(一处真源): 分组与"共几条"**一律以统计口径为准**（main 的 `byStatus` = 一次 `GROUP BY status`）。
  //   统计取不到时（IPC 出错）退用"已列出的行"自算——那是**降级但如实**的口径（宁可说"我手上只有这些"，
  //   也不拿明细行数冒充全量）。
  const outboxCounts = outbox.byStatus && Object.keys(outbox.byStatus).length
    ? outbox.byStatus
    : outboxRows.reduce<Record<string,number>>((a,r)=>{a[r.status]=(a[r.status]||0)+1;return a;},{});
  // 组**成员**由统计定（未知态照样出场——新态若只排在已知次序表之外，行在账里、在页上整段不显示）；
  // 次序由 `OUTBOX_GROUP_ORDER` 定，其余按统计里的出现次序补在其后。
  const outboxGroupKeys = Array.from(new Set([...OUTBOX_GROUP_ORDER, ...Object.keys(outboxCounts)])).filter(g=>(outboxCounts[g]||0)>0);
  const outboxTotal = Object.values(outboxCounts).reduce((a,b)=>a+b,0);
  // 还有没有下一页：统计说还剩（已列 < 共几条），或末页恰好取满（暗示后面可能还有）。
  const outboxHasMore = !outboxExhausted && (outboxRows.length < outboxTotal || outboxRows.length >= OUTBOX_PAGE);

  return (
    <>
      <ImZoneHeader title="出站"
        claim="这里记的是「发出去没送达」的通知：待补发、等条件恢复、最终放弃，四态说清。"
        next="有未送达时点「查看明细」逐条补发；不会再送达的可一次批量关闭。" />
      {error&&<p className="text-bad text-sm mb-4">{error}</p>}
      {/* zx_20260911_5 M1(得鱼忘筌/王阳明·知行合一): 出站补发账——关键通知(完成/失败/介入/长进度)发送失败落此账短窗补发。
          四态穷尽(含等条件恢复的 blocked_quota / other 兜底); 「查看明细」把汇总翻回逐条, 并对未送达行提供「补发」。 */}
      {(outbox.pending>0||outbox.blocked_quota>0||outbox.dead>0||outbox.other>0)&&<div className={`mb-4 rounded-control text-sm border ${outbox.dead>0||outbox.other>0?'bg-bad-soft text-bad border-bad/30':'bg-warn-soft text-warn border-warn/30'}`}>
        <div className="p-3 flex items-center flex-wrap gap-x-2 gap-y-1">
          <span>{outbox.dead>0||outbox.other>0?'⚠️ ':'⏳ '}出站补发账：待补发 {outbox.pending} 条{outbox.blocked_quota>0?`，等待条件恢复 ${outbox.blocked_quota} 条`:''}，已送达 {outbox.sent} 条{outbox.dead>0?`，最终未送达 ${outbox.dead} 条`:''}{outbox.other>0?`，其它状态 ${outbox.other} 条（展开明细可见分组）`:''}</span>
          <button onClick={toggleOutbox} className="underline hover:no-underline">{outboxOpen?'收起明细':'查看明细'}</button>
          <button onClick={()=>{void loadOutbox(); if(outboxOpen) void loadOutboxRows();}} className="underline hover:no-underline">刷新</button>
        </div>
        {outboxOpen&&<div className="border-t border-current/20 px-3 py-2 max-h-96 overflow-y-auto">
          {outboxMsg&&<p className={`mb-2 text-xs ${outboxMsg.ok?'text-ok':'text-bad'}`}>{outboxMsg.ok?'✅':'❌'} {outboxMsg.text}</p>}
          {/* zx_20261110_1 B7: 账头批量出口——「不会再送达的」一次性清掉，但只限三态白名单。 */}
          {(() => {
            const n = Array.from(OUTBOX_DISMISSABLE).reduce((a,s)=>a+(outboxCounts[s]||0),0);
            return n>0 ? <div className="flex justify-end mb-2">
              <button onClick={()=>void handleOutboxDismissTerminal()} className="text-xs px-2 py-0.5 rounded border border-current/30 hover:bg-surface">关闭全部无法补发项（{n}）</button>
            </div> : null;
          })()}
          {/* M8: 分组表与 `OUTBOX_GROUP_LABEL` 同尺——新态漏在这张表里，行就整段不显示(账翻不开)。
              M4-3: 组**成员**改由统计（`outboxGroupKeys`）定，不再由这张次序表筛；每组标题写
              「显示 K / 共 M」——M 是全量口径，故"还有几条没取到"不必让用户自己按剩余行数去猜。 */}
          {outboxGroupKeys.length===0?<p className="text-xs opacity-70 py-2">暂无补发账记录。</p>:outboxGroupKeys.map(g=>{
            const rows=outboxRows.filter(r=>r.status===g);
            const tot=outboxCounts[g]||rows.length;
            return <div key={g} className="mb-3 last:mb-0">
              <p className="text-xs font-semibold mb-1">{OUTBOX_GROUP_LABEL[g]||g}（{rows.length<tot?`显示 ${rows.length} / 共 ${tot}`:tot}）</p>
              {rows.length===0&&<p className="text-xs opacity-60">该状态的记录尚未取到，点下方「加载更多」。</p>}
              <div className="space-y-1.5">
                {rows.map(r=><div key={r.id} className="bg-surface/70 rounded p-2 text-xs">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    {/* M1-3: 用户标识不裸奔 openid——短 handle + title 带全值；渠道名缺失也不显示裸 uuid。 */}
                    <span className="opacity-80">{formatDbTime(r.created_at)} ·<span title={r.channel_id?`渠道 ID：${r.channel_id}`:''}>{r.channel_name||'渠道未知'}</span> · <span title={r.external_user_id?`用户：${r.external_user_id}`:''}>{userLabel(r.external_user_id)}</span> · {OUTBOX_KIND_LABEL[r.kind]||r.kind} · 尝试 {r.attempts} 次</span>
                    {/* zx_20260924_1 M8(V-10 用户裁定「禁用并给 title 说明」): 本通道发不了件的媒体行，
                        补发钮**置灰但仍在**——用户有权知道它为什么点不动，藏起来就成了"这页什么也没说"。
                        理由串取自 main 侧派生的 `media_unsupported_reason`（真源在能力表），此处不另写一句。 */}
                    {r.status!=='sent'&&r.status!=='dismissed'&&<button onClick={()=>handleOutboxRetry(r.id)} disabled={outboxBusy.has(r.id)||r.media_unsupported} title={r.media_unsupported?`补发钮已置灰：${r.media_unsupported_reason}（本渠道没有发件能力，重试多少次都不会送达；请改用支持发件的渠道）`:'手动补发：计入当日推送配额；失败按 1/2/4 分钟退避、满 3 次转「最终未送达」'} className="shrink-0 px-2 py-0.5 rounded border border-current/30 hover:bg-surface disabled:opacity-50">{outboxBusy.has(r.id)?'补发中…':'补发'}</button>}
                    {/* zx_20261110_1 B7: 终态行给「关闭」出口——不会再送达的记录不能永远挂在账上。 */}
                    {OUTBOX_DISMISSABLE.has(r.status)&&<button onClick={()=>handleOutboxDismiss(r.id)} disabled={outboxBusy.has(r.id)} title="关闭这条记录：不再补发，记录保留可查（不可撤销）" className="shrink-0 px-2 py-0.5 rounded border border-current/30 hover:bg-surface disabled:opacity-50">关闭</button>}
                  </div>
                  {/* zx_20260912 M3(管子·度量衡): 「未送达」必须答得出「为什么」——逐条显示真原因，无则如实说无。 */}
                  {r.status!=='sent'&&r.status!=='dismissed'&&<p className="mt-1 break-words"><span className="opacity-70">失败原因：</span>{outboxReason(r)}</p>}
                  {r.status==='dismissed'&&<p className="mt-1 break-words"><span className="opacity-70">关闭：</span>{r.dismissed_at?formatDbTime(r.dismissed_at):'已关闭'}{r.dismiss_reason?`（${r.dismiss_reason}）`:''} · 原失败原因：{outboxReason(r)}</p>}
                  {/* zx_20260913 M1-5(上手状态): 已声明却从未渲染的 `next_retry_at` 现在如实显示——"什么时候会再试"是用户等得下去的关键。 */}
                  {r.status==='pending'&&r.next_retry_at&&<p className="opacity-60 mt-0.5">下次重试：{new Date(r.next_retry_at).toLocaleTimeString('zh-CN',{hour12:false}).slice(0,5)}</p>}
                  {r.last_attempt_at&&<p className="opacity-60 mt-0.5">最近尝试：{formatDbTime(r.last_attempt_at)}</p>}
                  {r.task_title&&<p className="opacity-70 mt-0.5 truncate">任务：{r.task_title}</p>}
                  <p className="text-ink-soft whitespace-pre-wrap break-words mt-1 max-h-40 overflow-y-auto">{r.message}</p>
                </div>)}
              </div>
            </div>;
          })}
          {/* M4-3: 全账口径的**如实**交代 + 翻页入口——"横幅说 300 条、明细只列 200 行"这件事，
              此前在界面上**没有任何一句话**；现在数得到的就取得到（点到底为止）。 */}
          {outboxGroupKeys.length>0&&<div className="pt-1 mt-1 border-t border-current/10 flex items-center justify-between gap-2">
            <span className="text-xs opacity-70">已显示 {outboxRows.length} / 共 {outboxTotal} 条</span>
            {outboxHasMore&&<button onClick={()=>void loadMoreOutboxRows()} disabled={outboxMoreBusy} className="text-xs px-2 py-0.5 rounded border border-current/30 hover:bg-surface disabled:opacity-50">{outboxMoreBusy?'加载中…':'加载更多'}</button>}
          </div>}
        </div>}
      </div>}
    </>
  );
}
