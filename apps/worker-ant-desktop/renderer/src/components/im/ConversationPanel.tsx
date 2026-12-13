/**
 * 会话子区（S7「一屏一事」拆分 · 会话 · 默认落点）
 *
 * 从 `pages/IMPage.tsx` **原样搬出**对话面板的 state / handler / effect / JSX。
 * **只搬不改**：数据取法（`im.conversations` 首屏/翻页/前插、`im.send`/`im.sendMedia` 手发、
 * `im:resend` 重发、`im:outboxRetry` 补发）、刷新时机（打开取一页 + 事件前插/短窗重取 + 自愈 +
 * 可见性补一次）、操作入口（搜索/方向筛选/加载更多/回话对象/重发/补发/复制/发送/发件）与拆分前逐项一致。
 *
 * 自包含：本组件自己订阅 `onTaskEvent` 的入站/出站事件（前插、短窗重取、红点刷新）与 `nodes` 自愈，
 * 拆分前这些在页面单一订阅里处理，拆分后事件广播给本组件，效果等价。未读红点刷新经 `onUnreadChange`
 * 回调通知页面（红点画在渠道列表上，属页面职责）。
 */
import { useEffect, useRef, useState } from 'react';
import { useAppEventRefresher } from '../../lib/useAppEvents';
import { useNavigate } from 'react-router-dom';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { X, CornerUpLeft, Send, Loader2, Paperclip, Copy } from 'lucide-react';
import { Section } from '../ui/Card';
import { im, invoke } from '../../lib/ipc';
import { formatDbTime } from '../../lib/deliverable-view';
import { resolveReplyPeer, replyPeerNotice } from '../../lib/reply-peer';
import { convBusyOf, convDeliveryOf } from '../../lib/convDelivery';
import { messageViewOf } from '../../lib/messageView';
import { imMediaOf, baseNameOf } from '../../../../src/main/core/im/im-media-view.js';
import { channelCapabilities } from '../../../../src/main/core/im/channel-capabilities.js';
import { ClampText } from '../ClampText';
import { ImMediaBubble } from '../ImMediaBubble';
import { ImZoneHeader } from './ImZoneHeader';
import {
  type Channel, type Conversation, type OptimisticSend,
  CONV_PAGE, INTENT_LABEL, INTENT_TONE, ROUTE_LABEL, CONFIDENCE_LABEL, DELIVERY_TONE_CLS,
  jsonTextOf, userLabel, dayLabel,
} from './im-shared';

export interface ConversationPanelProps {
  channelId: string;
  channels: Channel[];
  onClose: () => void;
  /** 未读红点刷新（红点画在渠道列表上，属页面职责）——本组件在"看过"时回调。 */
  onUnreadChange: () => void;
}

export function ConversationPanel({ channelId, channels, onClose, onUnreadChange }: ConversationPanelProps) {
  const navigate = useNavigate();
  const [convs, setConvs] = useState<Conversation[]>([]);
  /** zx_20261002 M3: **显式选定**的回话对象（null = 未选，取列表最新一条作默认）。 */
  const [replyPeer, setReplyPeer] = useState<string | null>(null);
  const [convHasMore, setConvHasMore] = useState(false);
  const [convLoadingMore, setConvLoadingMore] = useState(false);
  const [convLoading, setConvLoading] = useState(false);
  const [optimistic, setOptimistic] = useState<OptimisticSend[]>([]);
  const [resending, setResending] = useState<Set<string>>(new Set());
  // 补发在途态（拆分前用页面共享的 `outboxBusy`；本子区自包含后自维护，语义等价：都是"这条正在补发"）。
  const [retryingOutbox, setRetryingOutbox] = useState<Set<string>>(new Set());
  const [resendMsg, setResendMsg] = useState<{ok:boolean;text:string}|null>(null);
  const [convQ, setConvQ] = useState('');
  const [convDirection, setConvDirection] = useState<'' | 'inbound' | 'outbound'>('');
  const convScrollRef = useRef<HTMLDivElement | null>(null);
  const atTopRef = useRef(true);
  const seenMaxSeqRef = useRef(0);
  const prevScrollHRef = useRef(0);
  const [newOnTop, setNewOnTop] = useState(0);
  const [copyTip, setCopyTip] = useState('');
  const [sendText, setSendText] = useState('');
  const [sendMsg, setSendMsg] = useState<{ok:boolean;text:string}|null>(null);
  // 发送/发件在途态（拆分前用页面共享的 `uiBusy`；本子区只关心 im-send/im-media 两个键，自维护等价）。
  const [uiBusy, setUiBusy] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');

  const convChannel = channelId;
  const convChannelRef = useRef<string | null>(null);
  useEffect(() => { convChannelRef.current = convChannel; }, [convChannel]);
  const convQRef = useRef('');
  const convDirRef = useRef<'' | 'inbound' | 'outbound'>('');
  useEffect(() => { convQRef.current = convQ; convDirRef.current = convDirection; }, [convQ, convDirection]);
  const outboundGenRef = useRef(0);
  /** 当前筛选（服务端参数）——取数路径唯一出口，避免各处各拼一份条件（同一把尺）。 */
  const convFilter = () => ({ q: convQ.trim() || undefined, direction: convDirection || undefined });

  // M2-3: 首次/刷新取最新一页(替换); 「加载更多」按 rowid 游标追加(不整体替换, 滚动位置不跳)。
  async function showConvs(cid: string) {
    setResendMsg(null); setError('');
    setSendMsg(null); setSendText(''); setCopyTip('');
    setConvs([]); setReplyPeer(null);
    setNewOnTop(0); atTopRef.current = true; prevScrollHRef.current = 0; seenMaxSeqRef.current = 0;
    setConvLoading(true);
    try { const d=await im.conversations(cid, { offset: 0, ...convFilter() }) as unknown as Conversation[]; const list=Array.isArray(d)?d:[]; setConvs(list); setConvHasMore(list.length>=CONV_PAGE); setReplyPeer(list[0]?.external_user_id || null); } catch(e){ setError(`读取对话失败：${(e as Error).message || e}`); }
    finally { setConvLoading(false); }
    // 打开**该渠道**的对话 ⇒ 只清该渠道未读（此前无参 = 全局清零，连别的渠道一并抹平）。
    void im.markRead(cid).then(() => onUnreadChange()).catch(() => {});
  }
  async function loadMoreConvs() {
    if (!convChannel || convLoadingMore) return;
    const oldestSeq = convs.length > 0 ? convs[convs.length - 1]!.seq : undefined;
    if (oldestSeq === undefined) return;
    setConvLoadingMore(true); setError('');
    try {
      const d=await im.conversations(convChannel, { beforeSeq: oldestSeq, ...convFilter() }) as unknown as Conversation[]; const list=Array.isArray(d)?d:[];
      setConvs(prev=>[...prev, ...list]); setConvHasMore(list.length>=CONV_PAGE);
    } catch(e){ setError(`加载更多对话失败：${(e as Error).message || e}`); }
    finally { setConvLoadingMore(false); }
  }
  /** 实时入站只前插新行（seq 大于当前最大者），保留用户已翻出的旧页；同 id 就地更新。 */
  async function prependNewConvs(cid: string, expect?: { text: string; afterSeq: number }): Promise<{ ok: boolean; landed: boolean }> {
    try {
      const d = await im.conversations(cid, { offset: 0, q: convQRef.current.trim() || undefined, direction: convDirRef.current || undefined }) as unknown as Conversation[];
      const list = Array.isArray(d) ? d : [];
      setConvs(prev => {
        if (prev.length === 0) return list;
        const incoming = new Map(list.map(c => [c.id, c]));
        const updated = prev.map(c => incoming.has(c.id) ? { ...c, ...incoming.get(c.id)! } : c);
        const maxSeq = Math.max(...prev.map(c => Number(c.seq) || 0));
        const fresh = list.filter(c => (Number(c.seq) || 0) > maxSeq);
        return [...fresh, ...updated];
      });
      const landed = !expect || list.some(c =>
        c.direction === 'outbound'
        && (Number(c.seq) || 0) > expect.afterSeq
        && jsonTextOf(c.message_json) === expect.text);
      return { ok: true, landed };
    } catch (e) { setError(`实时刷新对话失败：${(e as Error).message || e}`); return { ok: false, landed: false }; }
  }
  /** 出站事件的**短窗重取**：立即取一次，再隔 ~0.8s 各补一次（两档即停）。 */
  function refetchOutboundSoon(cid: string) {
    const gen = ++outboundGenRef.current;
    const step = (i: number) => {
      if (outboundGenRef.current !== gen) return;
      if (convChannelRef.current !== cid) return;
      if (document.visibilityState !== 'visible') return;
      void prependNewConvs(cid);
      if (i < 2) setTimeout(() => step(i + 1), 800);
    };
    step(0);
  }
  async function handleResend(convId: string) {
    setResending(s=>new Set(s).add(convId));
    try {
      const r = await invoke<{resent?:boolean;note?:string}>('im:resend',convId);
      setResendMsg({ ok:true, text: r?.note ? `已重发。${r.note}` : '已重发。' });
    } catch(e) {
      setResendMsg({ ok:false, text: (e as Error).message || '重发失败' });
    } finally { setResending(s=>{const n=new Set(s);n.delete(convId);return n;}); }
  }
  /** 补发（走补发账同一套语义）——拆分前调页面 `handleOutboxRetry`（用共享 `outboxBusy`）；
   *  本子区自包含后自调 `im:outboxRetry` 并自维护 `retryingOutbox`，行为等价。 */
  async function handleRetryOutbox(outboxId: string) {
    setRetryingOutbox(s=>new Set(s).add(outboxId));
    try {
      const r = await invoke('im:outboxRetry', outboxId) as unknown as {ok:boolean;status:string;error?:string;note?:string};
      const st = String(r?.status || '');
      let text: string;
      if (r?.ok) text = '已补发送达。';
      else if (st === 'unsupported_media') text = `${r?.error || '本通道发不了件'}（此项不会再送达）`;
      else if (st === 'dead') text = `最终未送达：${r?.error || '已放弃（超窗/超次）'}`;
      else if (st === 'sent') text = `该条此前已送达`;
      else text = `本次未送达：${r?.error || '未知原因'}（仍会继续补发）`;
      setResendMsg({ ok: !!r?.ok, text: `${text}${r?.note?`（${r.note}）`:''}` });
    } catch(e) { setResendMsg({ ok:false, text:(e as Error).message||'补发失败' }); }
    finally { setRetryingOutbox(s=>{const n=new Set(s);n.delete(outboxId);return n;}); await prependNewConvs(convChannel); }
  }
  /** 手工回话——收件人显式选定优先；发送只清输入框，搜索与筛选原样；失败按真因上屏。 */
  async function handleSend() {
    const peer = resolveReplyPeer(replyPeer, convs).peer;
    const body = sendText.trim();
    if (!convChannel || !peer || !body || uiBusy.has('im-send')) return;
    const key = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const afterSeq = convs.reduce((m, c) => Math.max(m, Number(c.seq) || 0), 0);
    setOptimistic(p => [...p, { key, channelId: convChannel, externalUserId: peer, text: body, at: new Date().toISOString() }]);
    setSendText(''); setSendMsg(null); setUiBusy(s=>new Set(s).add('im-send'));
    let failure = '';
    try {
      const r = await im.send(convChannel, peer, body);
      setSendMsg({ ok:true, text: r?.note ? `已发送。${r.note}` : '已发送。' });
    } catch(e) { failure = (e as Error).message || '发送失败'; setSendMsg({ ok:false, text: failure }); }
    finally { setUiBusy(s=>{const n=new Set(s);n.delete('im-send');return n;}); }
    const { ok, landed } = await prependNewConvs(convChannel, { text: body, afterSeq });
    setOptimistic(p => landed
      ? p.filter(o => o.key !== key)
      : p.map(o => o.key === key
          ? { ...o, sent: !failure, failed: failure || (ok ? '已发出，但这一屏还没取到它（可能被当前筛选挡住）' : '界面未能同步') }
          : o));
  }
  /** 手工**发件**——与 `handleSend` 同形同尺。 */
  async function handlePickMedia() {
    const peer = resolveReplyPeer(replyPeer, convs).peer;
    if (!convChannel || !peer || uiBusy.has('im-media') || !convCap.media) return;
    setSendMsg(null);
    const api = window.electronAPI;
    if (!api?.openFileDialog) { setSendMsg({ ok: false, text: '当前环境不支持文件选择（未运行在桌面端）' }); return; }
    let filePath: string | null = null;
    try { filePath = await api.openFileDialog(); }
    catch (e) { setSendMsg({ ok: false, text: `选择文件失败：${(e as Error).message || e}` }); return; }
    if (!filePath) return;
    const name = baseNameOf(filePath);
    const key = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const afterSeq = convs.reduce((m, c) => Math.max(m, Number(c.seq) || 0), 0);
    const media = imMediaOf(JSON.stringify({ media: { path: filePath, name } })) || undefined;
    setOptimistic(p => [...p, { key, channelId: convChannel, externalUserId: peer, text: `📎 ${name}`, media, at: new Date().toISOString() }]);
    setUiBusy(s => new Set(s).add('im-media'));
    let failure = '';
    try {
      await im.sendMedia(convChannel, peer, filePath);
      setSendMsg({ ok: true, text: `已发出「${name}」。` });
    } catch (e) { failure = (e as Error).message || '发件失败'; setSendMsg({ ok: false, text: failure }); }
    finally { setUiBusy(s => { const n = new Set(s); n.delete('im-media'); return n; }); }
    const { ok, landed } = await prependNewConvs(convChannel, { text: `📎 ${name}`, afterSeq });
    setOptimistic(p => landed
      ? p.filter(o => o.key !== key)
      : p.map(o => o.key === key
          ? { ...o, sent: !failure, failed: failure || (ok ? '已发出，但这一屏还没取到它（可能被当前筛选挡住）' : '界面未能同步') }
          : o));
  }
  /** Enter 发送 / Shift+Enter 换行。**中文输入法组字中不误发**（`isComposing`）。 */
  function handleSendKey(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault(); void handleSend();
  }
  async function handleCopy(text: string) {
    try { await navigator.clipboard.writeText(text); setCopyTip('已复制'); }
    catch { setCopyTip('复制失败：当前环境不允许写剪贴板'); }
    window.setTimeout(() => setCopyTip(''), 2000);
  }
  function backToTop() { setNewOnTop(0); if (convScrollRef.current) convScrollRef.current.scrollTop = 0; }

  // 打开/切换渠道 ⇒ 取第一页（拆分前由页面 `showConvs` 在渠道列表点"对话"时调用；本子区挂载/换渠道即取）。
  useEffect(() => { void showConvs(channelId); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [channelId]);
  // 搜索词/方向变化 → 重新取第一页（300ms 防抖）。
  useEffect(() => {
    const t = setTimeout(() => { void showConvs(channelId); }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convQ, convDirection]);
  // 新消息到达：顶端则跟进，否则保住阅读位置 + 提示条（按 seq 计数）。
  useEffect(() => {
    const maxSeq = () => convs.reduce((m, c) => Math.max(m, Number(c.seq) || 0), 0);
    const el = convScrollRef.current;
    const fresh = convs.filter(c => (Number(c.seq) || 0) > seenMaxSeqRef.current).length;
    seenMaxSeqRef.current = maxSeq();
    if (!el) return;
    const grew = el.scrollHeight - prevScrollHRef.current;
    prevScrollHRef.current = el.scrollHeight;
    if (atTopRef.current) { el.scrollTop = 0; setNewOnTop(0); }
    else { if (grew > 0) el.scrollTop += grew; if (fresh > 0) setNewOnTop(n => n + fresh); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convs]);
  // 事件订阅：入站前插 / 出站短窗重取 / 红点刷新 / 正看着的渠道入站即清未读。
  useEffect(() => {
    if (!window.electronAPI?.onTaskEvent) return;
    return window.electronAPI.onTaskEvent((event) => {
      if (event.type === 'im.message_inbound' || event.type === 'im.message_outbound') {
        const cid = String(event.channelId ?? event.channel_id ?? '');
        if (event.type === 'im.message_inbound') void onUnreadChange();
        if (cid && cid === convChannelRef.current) {
          if (event.type === 'im.message_outbound') refetchOutboundSoon(cid);
          else void prependNewConvs(cid);
        }
        if (event.type === 'im.message_inbound' && document.visibilityState === 'visible' && cid === convChannelRef.current) {
          void im.markRead(cid).then(() => onUnreadChange()).catch(() => {});
        }
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 「该会话进入可视」——窗口从后台转回可见时，若正开着某渠道，只清该渠道未读。
  useEffect(() => {
    const onVisible = () => {
      const cid = convChannelRef.current;
      if (document.visibilityState === 'visible' && cid) void im.markRead(cid).then(() => onUnreadChange()).catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 兜底自愈（zx_20260920 M3-a 不变量在拆分后仍成立）：S6 口径是「事件快路径 + 全局唯一 60s 兜底」，
  //   本子区自订阅事件后，兜底同样登记进全局 60s —— 自愈面必须覆盖"正在看的那一屏"（事件一丢，
  //   "打开着等一条回复"的用户就永远等不到）。仅在页面可见时补，后台空转无意义。
  useAppEventRefresher(() => {
    const cid = convChannelRef.current;
    if (document.visibilityState === 'visible' && cid) void prependNewConvs(cid);
  });

  const peerView = resolveReplyPeer(replyPeer, convs);
  const convPeer = peerView.peer;
  const peerNotice = replyPeerNotice(peerView);
  const convCap = channelCapabilities(channels.find(c => c.id === convChannel)?.channel_type || '');

  return (
    <>
      <ImZoneHeader title="会话"
        claim="这里收发用户与工蚁的消息：最新在上、往下更早，未读在你打开时清零。"
        next="选中一条消息右侧的「回话」可指定对象；发不出的入站会标出原因。" />
      <Section padded={false} className="mt-6 p-4">
      {error&&<p className="text-bad text-sm mb-2">{error}</p>}
      <div className="flex items-center justify-between mb-3"><h3 className="font-semibold text-sm">最近对话<span className="ml-2 font-normal text-ink-mute text-xs" title="会话按时间倒序：最新一条在最上，往下是更早的">最新在上 · 往下更早</span></h3><button aria-label="关闭" onClick={onClose} className="p-1 hover:bg-paper rounded"><X className="w-4 h-4"/></button></div>
      <div className="flex items-center gap-2 mb-3"><input value={convQ} onChange={e=>setConvQ(e.target.value)} placeholder="搜索消息内容…" className="flex-1 px-3 py-1.5 border rounded-control text-xs focus:outline-none focus:ring-2 focus:ring-accent"/><select value={convDirection} onChange={e=>setConvDirection(e.target.value as ''|'inbound'|'outbound')} className="px-2 py-1.5 border rounded-control text-xs focus:outline-none focus:ring-2 focus:ring-accent"><option value="">全部方向</option><option value="inbound">仅收到</option><option value="outbound">仅发送</option></select></div>
      {resendMsg&&<p className={`text-xs mb-2 ${resendMsg.ok?'text-ok':'text-bad'}`}>{resendMsg.ok?'✅':'❌'} {resendMsg.text}</p>}
      {copyTip&&<p className="text-xs mb-2 text-ink-mute">{copyTip}</p>}
      {newOnTop>0&&<button onClick={backToTop} className="w-full mb-2 py-1 rounded-control bg-accent-soft text-accent text-xs hover:bg-accent-soft">↑ {newOnTop} 条新消息 · 点击回到最新</button>}
      <div ref={convScrollRef} onScroll={e=>{atTopRef.current = e.currentTarget.scrollTop<=24;}} className="space-y-2 h-[55vh] min-h-[20rem] overflow-y-auto">
        {optimistic.filter(o=>o.channelId===convChannel).map(o=>(<div key={o.key} className={`p-2 rounded text-sm ${o.failed?(o.sent?'bg-warn-soft':'bg-bad-soft'):'bg-paper'}`}><div className="flex items-center justify-between mb-0.5"><p className="text-xs text-ink-mute">→ 发送 · <span title={`用户：${o.externalUserId}`}>{userLabel(o.externalUserId)}</span> · {formatDbTime(o.at)}{o.failed?<span className={o.sent?'text-warn':'text-bad'}> · {o.sent?'已发出，真行未见':'未送达'} · {o.failed}（此条仅存于当前页面）</span>:<span className="text-warn"> · 发送中…</span>}</p></div>{o.media?<ImMediaBubble media={o.media} onNotice={(t,ok)=>setSendMsg({ok,text:t})}/>:<ClampText text={o.text} textClassName="text-ink-soft" />}</div>))}
        {convLoading&&convs.length===0?<p className="text-sm text-ink-mute text-center py-4">加载中…</p>:convs.length===0&&optimistic.filter(o=>o.channelId===convChannel).length===0?<p className="text-sm text-ink-mute text-center py-4">{convQ||convDirection?'没有符合条件的对话':'暂无对话'}</p>:(()=>{const groups:Array<[string,Conversation[]]>=[];for(const c of convs){const l=dayLabel(c.created_at);const last=groups[groups.length-1];if(last&&last[0]===l)last[1].push(c);else groups.push([l,[c]]);}return groups.map(([label,items])=>(<div key={label}><p className="text-xs font-semibold text-ink-mute mb-1 mt-2 first:mt-0">{label}（{items.length}）</p>{items.map(c=>{const busy=convBusyOf(c,{resending,retryingOutbox});const dv=convDeliveryOf(c,busy);return (<div key={c.id} className={`p-2 rounded text-sm ${c.direction==='inbound'?'bg-accent-soft':'bg-paper'}`}><div className="flex items-center justify-between mb-0.5"><p className="text-xs text-ink-mute">{c.direction==='inbound'?'← 收到':'→ 发送'} · <span title={c.external_user_id?`用户：${c.external_user_id}`:''}>{userLabel(c.external_user_id)}</span> · {formatDbTime(c.created_at)}
{c.direction==='inbound'&&c.intent&&<span className={`ml-1 px-1 rounded ${INTENT_TONE[c.intent]||'bg-line text-ink-soft'}`} title={c.route_reason||`路由：${ROUTE_LABEL[c.route||'']||c.route||'未记录'}`}>{INTENT_LABEL[c.intent]||c.intent}</span>}
{c.direction==='inbound'&&c.intent_confidence&&c.intent_confidence!=='high'&&<span className={`ml-1 px-1 rounded ${c.intent_confidence==='medium'?'bg-warn-soft text-warn':'bg-bad-soft text-bad'}`} title="这是按规则/模型判出的置信度；中/低置信时工蚁会先追问确认再执行">{CONFIDENCE_LABEL[c.intent_confidence]||c.intent_confidence}</span>}
{c.direction==='inbound'&&c.route_reason&&<span className="ml-1 text-ink-mute" title={`路由：${ROUTE_LABEL[c.route||'']||c.route||'未记录'}`}>{c.route_reason}</span>}{dv&&<span className={DELIVERY_TONE_CLS[dv.tone]} title={dv.reason?`上次失败：${dv.reason}`:undefined}> · {dv.label}</span>}{c.task_id&&<button type="button" onClick={()=>navigate(`/tasks/${c.task_id}`)} className="ml-1 px-1 rounded bg-line text-ink-soft hover:bg-accent-soft hover:text-accent" title={`查看任务：${c.task_title||c.task_id}`}>属于任务{c.task_title?`「${c.task_title}」`:''}</button>}</p><div className="flex items-center gap-1 shrink-0">
    {!!c.external_user_id&&<button aria-label="回复" onClick={()=>setReplyPeer(c.external_user_id)} disabled={(replyPeer||'')===c.external_user_id} className="text-ink-mute hover:text-accent disabled:opacity-40 disabled:cursor-default" title={(replyPeer||'')===c.external_user_id?'当前回话对象就是此人':`回话给 ${userLabel(c.external_user_id)}`}><CornerUpLeft className="w-3 h-3"/></button>}
    {c.direction==='outbound'&&<button onClick={()=>{ if(c.status==='failed'&&c.outbox_id) void handleRetryOutbox(c.outbox_id); else void handleResend(c.id); }} disabled={busy!=='idle'} className="text-ink-mute hover:text-accent disabled:opacity-50" title={busy!=='idle'?'正在处理这条消息…':c.status==='failed'?'补发这条未送达的消息（走补发账同一套语义）':c.status==='blocked_quota'?'重发（此前发送条件缺失未送达；条件恢复前仍会失败）':'重发'}>{busy!=='idle'?<Loader2 className="w-3 h-3 animate-spin"/>:<Send className="w-3 h-3"/>}</button>}</div></div>{(()=>{const md = imMediaOf(c.message_json);if (md)return (<ImMediaBubble key={c.id} media={md} onNotice={(t,ok)=>setSendMsg({ok,text:t})}/>);
const mv = messageViewOf(c.message_json);
if (mv.kind !== 'text') return (<div className="flex items-start gap-1"><p className="flex-1 whitespace-pre-wrap break-words text-ink-mute italic" title={mv.label?`类型：${mv.label}`:undefined}><Paperclip className="inline w-3 h-3 mr-1 -mt-0.5 text-ink-mute"/>{mv.text}</p></div>);
return (<div className="flex items-start gap-1"><ClampText text={mv.text} className="flex-1" textClassName="text-ink-soft"/>{mv.text&&<button aria-label="复制这条消息" onClick={()=>void handleCopy(mv.text)} className="shrink-0 text-ink-mute hover:text-accent" title="复制这条消息"><Copy className="w-3 h-3"/></button>}</div>);})()}</div>);})}</div>));})()}</div>
      {convHasMore&&<div className="mt-2 text-center"><button onClick={()=>void loadMoreConvs()} disabled={convLoadingMore} className="px-3 py-1.5 border rounded-control text-xs hover:bg-paper disabled:opacity-50">{convLoadingMore?'加载中…':'加载更多'}</button></div>}
      <div className="mt-3 pt-3 border-t border-line">{sendMsg&&<p className={`text-xs mb-2 ${sendMsg.ok?'text-ok':'text-bad'}`}>{sendMsg.ok?'✅':'❌'} {sendMsg.text}</p>}<div className="flex items-center justify-between mb-1"><p className="text-xs text-ink-mute">发送给 <span title={convPeer?`用户：${convPeer}`:''}>{convPeer?userLabel(convPeer):'（暂无可回话的对象）'}</span>{peerView.selected&&<span className="ml-1 px-1 rounded bg-accent-soft text-accent" title="已选定的回话对象——筛选或新入站都不会改它">已选定</span>}{peerNotice&&<span className="ml-1 text-warn">（{peerNotice}）</span>}</p><p className="text-micro text-ink-mute">Enter 发送 · Shift+Enter 换行</p></div><div className="flex items-end gap-2"><textarea value={sendText} onChange={e=>setSendText(e.target.value)} onKeyDown={handleSendKey} disabled={!convPeer||uiBusy.has('im-send')} rows={2} placeholder={convPeer?'输入要回复的内容…':'本页还没有任何会话记录，收到消息后才能回话'} className="flex-1 px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent disabled:bg-paper resize-none"/><button onClick={()=>void handleSend()} disabled={!convPeer||uiBusy.has('im-send')||!sendText.trim()} className="flex items-center gap-1.5 px-3 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50">{uiBusy.has('im-send')?<Loader2 className="w-4 h-4 animate-spin"/>:<Send className="w-4 h-4"/>}发送</button>
<button onClick={()=>void handlePickMedia()} disabled={!convPeer||uiBusy.has('im-media')||!convCap.media} title={convCap.note} className="flex items-center gap-1.5 px-3 py-2 border rounded-control text-sm hover:bg-paper disabled:opacity-50">{uiBusy.has('im-media')?<Loader2 className="w-4 h-4 animate-spin"/>:<Paperclip className="w-4 h-4"/>}</button></div>{!convCap.media&&<p className="mt-1 text-micro text-warn">{convCap.note}</p>}</div>
    </Section>
    </>
  );
}
