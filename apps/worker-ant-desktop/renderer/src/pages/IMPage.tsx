/**
 * IM 管理页（S7「一屏一事」）
 *
 * 本页只做**一件事**：把 IM 的四类内容按「渠道 / 会话 / 出站 / 通知账」分成四个子区，
 * 一屏只呈现一个子区，默认落在「会话」。子区组件见 `components/im/`：
 *   · ChannelList.tsx        —— 渠道（渠道列表 + 逐渠道未读红点 + 启停/诊断/编辑/删除/二维码/对话入口）
 *   · ConversationPanel.tsx  —— 会话（对话面板，默认落点；自包含取数/刷新/手发/重发/补发）
 *   · OutboxLedger.tsx       —— 出站（出站补发账，自包含）
 *   · NotifyLedger.tsx       —— 通知账（通知意图账，自包含）
 *   · IntentAuditLedger.tsx  —— 通知账区的第二本账（理解账，自包含）
 *   · im-shared.ts           —— 常量表 / 类型 / 纯函数（一处真源，各子区共用）
 *
 * **只搬不改**：数据取法、刷新时机、操作入口逐项对齐拆分前（拆分前四类内容同屏，
 * 现改为页内标签切换）。本页保留：渠道列表取数 + 渠道启停/诊断/编辑/删除/二维码 handler +
 * 事件订阅（渠道状态刷新 / 二维码收口 / 未读红点刷新）+ 自愈 + 二维码与创建/编辑弹窗。
 *
 * 为什么用**页内标签**而非子路由：四类内容共享同一份渠道列表与同一套事件订阅，子路由会把
 * 它们拆到不同挂载周期、各自重复取数；页内标签保持"一次挂载、共享上下文"，且默认落「会话」
 * 只需一个初始 state，不引入路由跳转的额外状态同步。
 */
import { Section } from '../components/ui/Card';
import { ImZoneHeader } from '../components/im/ImZoneHeader';
import { useState, useEffect, useRef, useCallback } from 'react';
import { useAppEvent, useAppEventRefresher } from '../lib/useAppEvents';
import { confirmDialog } from '../lib/dialog';
import { im, invoke } from '../lib/ipc';
import { Plus, MessageSquare, RefreshCw, Loader2 } from 'lucide-react';
import { type Channel, statusMeta, CHANNEL_TYPES } from '../components/im/im-shared';
import { ChannelList } from '../components/im/ChannelList';
import { ConversationPanel } from '../components/im/ConversationPanel';
import { OutboxLedger } from '../components/im/OutboxLedger';
import { NotifyLedger } from '../components/im/NotifyLedger';
import { IntentAuditLedger } from '../components/im/IntentAuditLedger';

/** 四个子区（页内标签）——默认落「会话」。 */
type ImTab = 'channels' | 'conversation' | 'outbox' | 'notify';
const IM_TABS: { key: ImTab; label: string }[] = [
  { key: 'conversation', label: '会话' },
  { key: 'channels', label: '渠道' },
  { key: 'outbox', label: '出站' },
  { key: 'notify', label: '通知账' },
];

export default function IMPage() {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // 页内标签：默认落「会话」（S7 目标）。
  const [tab, setTab] = useState<ImTab>('conversation');
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState<Record<string,string>>({channel_type:'wechat-personal',name:''});
  const [editing, setEditing] = useState<Channel|null>(null);
  const [qrChannel, setQrChannel] = useState<{id:string;name:string;img:string}|null>(null);
  const [convChannel, setConvChannel] = useState<string|null>(null);
  // zx_20260911_5 M2-4(上手状态): 二维码过期/失败须在弹窗内如实显示, 不再拿"加载中..."冒充。
  const [qrMsg, setQrMsg] = useState<{ok:boolean;text:string}|null>(null);
  const [diagnosing, setDiagnosing] = useState<Set<string>>(new Set());
  const [diagResults, setDiagResults] = useState<Record<string,Array<{check:string;pass:boolean;detail:string}>>>({});
  // zx_20260912 M1(海德格尔·在场): 运行期跃迁的如实说明（"重连中（第 3 次）"/失败原因），随 channel.status_changed 到达。
  const [statusDetail, setStatusDetail] = useState<Record<string,string>>({});
  // 启停进行中——按钮有在途态（此前点了无反馈，用户会重复点）。
  const [busyChannels, setBusyChannels] = useState<Set<string>>(new Set());
  // zx_20260913 M1-2(在场): 刷新/添加/保存的**在途态**——不复用 busyChannels(那是"渠道启停"的语义,
  //   混用会让渠道行的启停按钮跟着转, 语义串台)。键为动作名, 与渠道 id 无关。
  const [uiBusy, setUiBusy] = useState<Set<string>>(new Set());
  // zx_20261003 M12(维特根斯坦·意义即使用): **逐渠道**未读——渠道行红点用它。取值**只来自 main**
  //   （`im.unreadByChannel`），界面不自算（承 zx_20260914 M1-3 口径：未读账 main 一处算）。
  const [unreadByChannel, setUnreadByChannel] = useState<Record<string, number>>({});

  useEffect(() => {
    loadChannels(); void refreshUnreadByChannel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // zx_20261002 M2: **挂载不再清零**（原 `useEffect(() => void im.markRead(), [])` 已删）。
  //   病根（方案 §1.1-5）：进 `/im` 默认停在**渠道列表**（对话面板需 `convChannel &&` 才渲染），
  //   挂载即全局清零 ⇒ 红点在"尚未读任何对话"时消失，回来已分不清哪些是新消息。
  //   现改为**该会话被点开 / 进入可视**时才清（见 `showConvs` 与下方 visibilitychange 监听）。
  async function loadChannels() { setLoading(true); try { const d=await im.channels() as unknown as Channel[]; setChannels(d); setError(''); } catch(e){setError((e as Error).message)} finally{setLoading(false)} }
  /** 静默刷新：只换数据、不进整页 spinner。整页 spinner 会把用户正在看的对话/补发账面板整个卸载。 */
  async function refreshChannels() { try { const d=await im.channels() as unknown as Channel[]; setChannels(d); setError(''); } catch(e){setError((e as Error).message)} }
  /**
   * zx_20261003 M12: 取**逐渠道**未读（红点）。数来自 main 一处算，界面只换数据、**不自算**。
   * 取不到不打断页面（红点缺省即"无未读"，不假装有、也不把整页弄红）。
   */
  async function refreshUnreadByChannel() { try { const d=await im.unreadByChannel() as unknown as {byChannel?:Record<string,number>}|null; setUnreadByChannel(d?.byChannel||{}); } catch(e){ void e; } }

  // zx_20260905 批6: IM 渠道页实时——channel.started/stopped 事件驱动刷新（main 已转发，此前页面零订阅仅操作时手动 reload）
  // zx_20260906 批4 (4a): 入站消息实时——main 在 im-router 落库后发 im.message_inbound；正在查看该渠道则即时刷新新对话
  const convChannelRef = useRef<string | null>(null);
  useEffect(() => { convChannelRef.current = convChannel; }, [convChannel]);
  // zx_20261002 M2: 「该会话**进入可视**」——窗口从后台转回可见时，若正开着某渠道的对话，才算看过它，
  //   只清该渠道。与 `showConvs`（被点开）合起来构成"看过"的两个入口；窗口隐藏时不动作
  //   （否则最小化也吞掉未读——那条纪律由 §1.1-5 与 M1 的降噪口径共同钉住）。
  useEffect(() => {
    const onVisible = () => {
      const cid = convChannelRef.current;
      if (document.visibilityState === 'visible' && cid) void im.markRead(cid).then(() => refreshUnreadByChannel()).catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  // zx_20260912 M2-1: 扫码弹窗所看渠道——扫码结果走 channel.status_changed 事件驱动收口（2s 轮询降为兜底）。
  const qrChannelRef = useRef<{ id: string } | null>(null);
  useEffect(() => { qrChannelRef.current = qrChannel; }, [qrChannel]);
  // zx_20260911_5 M2-4: 二维码轮询/硬上限句柄——统一由 closeQr 清理(手动关闭也不漏)。
  // S6（方案 §4.3.4）：二维码的 5s 轮询已删 ⇒ 只剩**硬上限**这一个 `setTimeout`（它不是轮询）。
  const qrHardStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!window.electronAPI?.onTaskEvent) return;
    return window.electronAPI.onTaskEvent((event) => {
      // 事件驱动刷新一律走静默刷新（不进整页 spinner）——否则状态一变就把正在看的面板卸载掉。
      if (event.type === 'channel.started' || event.type === 'channel.stopped') void refreshChannels();
      // zx_20260912 M1: 运行期跃迁（降级/恢复/放弃）——落库已由 main 完成，这里如实跟上并记下原因。
      if (event.type === 'channel.status_changed') {
        const cid = String(event.channelId ?? '');
        if (cid) {
          setStatusDetail(prev => ({ ...prev, [cid]: String(event.detail ?? '') }));
          void refreshChannels();
          // zx_20260912 M2-1: 扫码结果也走这条通道（M1 已把 pollQrStatus 的跃迁收编进 reporter）——
          // 弹窗据此即时收口；下方 2s 轮询只作兜底（事件为主）。
          const q = qrChannelRef.current;
          if (q && cid === q.id) {
            // G8: 收口条件走词表（qrClose）——与下方兜底轮询同一份决定，不再各判一份清单。
            const qr = statusMeta(String(event.status ?? '')).qrClose;
            if (qr === 'ok') { closeQr(); }
            else if (qr === 'fail') { closeQr(); setError(String(event.detail ?? '') || '扫码登录失败，请重试。'); }
          }
        }
      }
      // zx_20261003 M12: 入站会改变某渠道的未读 ⇒ 红点即时跟上（含**非**当前打开的渠道）。
      //   对话前插/短窗重取/正看着的渠道清未读已由 `ConversationPanel` 自订阅处理（拆分后各子区自订阅，效果等价）。
      if (event.type === 'im.message_inbound') void refreshUnreadByChannel();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // zx_20260913 M1-6(苏轼「不识庐山」/佛学·无常): 事件会丢, 界面不能把"没收到事件"当成"没有变化"。
  //   低频自愈——**仅页面可见时**轮询(后台空转无意义)；转回可见时立刻补一次。
  //   对话前插的自愈由 `ConversationPanel` 自订阅处理（拆分后各子区自订阅，效果等价）。
  const selfHeal = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    void refreshChannels();
    void refreshUnreadByChannel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useAppEvent('nodes', selfHeal);
  useAppEventRefresher(selfHeal);
  useEffect(() => {
    document.addEventListener('visibilitychange', selfHeal);
    return () => document.removeEventListener('visibilitychange', selfHeal);
  }, [selfHeal]);
  /** S6：二维码弹窗开着时，`nodes` 键事件（渠道状态跃迁）到达即直查一次；弹窗关着是空操作。 */
  useAppEvent('nodes', () => { const q = qrChannelRef.current; if (q) void checkQrOnce(q.id); });
  /** S6：全局唯一 60s 兜底——弹窗开着时也查一次（防适配器根本不上报的情况）。 */
  useAppEventRefresher(() => { const q = qrChannelRef.current; if (q) void checkQrOnce(q.id); });
  // zx_20260911_5 M2-2(如实): 关键操作失败不再静默——保存/启停/删除/二维码/对话/诊断统一写页面级 error,
  // 成功则清空。复用既有 error state 与样式(奥卡姆: 不新增 toast 框架)。
  async function handleSave() {
    setError(''); setUiBusy(s=>new Set(s).add('save'));
    try {
      const { name, channel_type, ...cfgFields } = form;
      const config = Object.fromEntries(Object.entries(cfgFields).filter(([,v]) => v));
      if (editing) {
        await im.updateChannel(editing.id, { name: name || channel_type, config: JSON.stringify(config) });
      } else {
        await im.createChannel(channel_type, name || channel_type, config);
      }
      setShowCreate(false); setEditing(null);
      setForm({channel_type:'wechat-personal',name:''});
      // M1-1: 保存后静默刷新——带着整页 spinner 重载会把正在看的对话/补发账面板整个卸载。
      await refreshChannels();
    } catch(e) { setError(`${editing?'保存':'添加'}渠道失败：${(e as Error).message || e}`); }
    finally { setUiBusy(s=>{const n=new Set(s);n.delete('save');return n;}); }
  }
  function openEdit(ch: Channel) {
    const cfg = (() => { try { return JSON.parse(ch.config || '{}'); } catch { return {}; } })();
    setEditing(ch);
    setForm({ channel_type: ch.channel_type, name: ch.name || '', ...Object.fromEntries(Object.entries(cfg).map(([k,v]) => [k, String(v)])) });
    setShowCreate(true);
  }
  async function handleStart(id: string) {
    setError(''); setBusyChannels(s=>new Set(s).add(id));
    try { await im.startChannel(id); await refreshChannels(); setStatusDetail(p=>({...p,[id]:''})); }
    catch(e){ setError(`启动渠道失败：${(e as Error).message || e}`); }
    finally { setBusyChannels(s=>{const n=new Set(s);n.delete(id);return n;}); }
  }
  async function handleStop(id: string) {
    setError(''); setBusyChannels(s=>new Set(s).add(id));
    try { await im.stopChannel(id); await refreshChannels(); setStatusDetail(p=>({...p,[id]:''})); }
    catch(e){ setError(`停止渠道失败：${(e as Error).message || e}`); }
    finally { setBusyChannels(s=>{const n=new Set(s);n.delete(id);return n;}); }
  }
  async function handleDelete(id: string) { if (!(await confirmDialog({ title: '确定删除？' }))) return; setError(''); try { await im.deleteChannel(id); await refreshChannels(); } catch(e){ setError(`删除渠道失败：${(e as Error).message || e}`); } }
  /** M1-1/M1-2: 「刷新」钮——走**静默刷新**(已存在), 并带自己的在途态(不混用 busyChannels)。 */
  async function handleRefreshClick() {
    if (uiBusy.has('refresh')) return;
    setError(''); setUiBusy(s=>new Set(s).add('refresh'));
    try { await refreshChannels(); } finally { setUiBusy(s=>{const n=new Set(s);n.delete('refresh');return n;}); }
  }
  // zx_20260911_5 M2-4(海德格尔·上手状态): 二维码弹窗不卡死——
  //  · 无码/过期/失败/不支持时在弹窗内如实说明(不再以"加载中..."冒充);
  //  · 过期或失败终态 → 如实收口(清轮询 + 关弹窗), 不留悬窗;
  //  · 8 分钟硬上限同样收口; 关闭按钮/遮罩点击也会清轮询(旧实现只在登录成功时清, 手动关闭会漏)。
  function closeQr() {
    // S6：二维码轮询已删（没有 qrTimer 要清），只剩硬上限定时器；
    //   手动关闭/成功/失败/过期四条出口都会走到这里，故清理只此一处。
    if (qrHardStopRef.current) { clearTimeout(qrHardStopRef.current); qrHardStopRef.current = null; }
    setQrChannel(null);
  }
  /**
   * S6（方案 §4.3.4）：二维码状态**直查一次**——供"事件到达"与"全局 60s 兜底"两条路复用。
   *
   * 判据与事件处理同一把尺：`statusMeta(cur.status).qrClose`（G8 词表），
   * 不再像旧轮询那样另认一个 `'active'`（两处清单不一致曾是实机缺陷）。
   */
  async function checkQrOnce(channelId: string) {
    try {
      const list = await im.channels() as unknown as Channel[];
      const cur = list.find(c => c.id === channelId);
      if (cur && statusMeta(cur.status).qrClose === 'ok') { closeQr(); setChannels(list); return; }
      const q = await invoke<{ status?: string }>('im:getQr', channelId) as unknown as { status?: string };
      if (q?.status === 'expired' || q?.status === 'error') {
        closeQr();
        setError(q.status === 'expired' ? '二维码已过期，请重新获取。' : '二维码获取失败，请检查渠道配置后重试。');
      }
    } catch (e) {
      closeQr();
      setError(`二维码状态刷新失败：${(e as Error).message || e}`);
    }
  }
  async function showQr(ch: Channel) {
    closeQr(); setQrMsg(null); setError('');
    try {
      const r = await invoke<{qrcode_img?:string;status?:string}>('im:getQr',ch.id) as unknown as {qrcode_img?:string;status?:string};
      if (!r?.qrcode_img) {
        const st = r?.status;
        setQrMsg({ ok:false, text: st==='expired' ? '二维码已过期，请关闭后重新获取。'
          : st==='error' ? '获取二维码失败，请检查渠道配置后重试。'
          : st==='unsupported' ? '该渠道不支持扫码登录。'
          : '未取到二维码，请稍后重试。' });
        setQrChannel({id:ch.id,name:ch.name||ch.channel_type,img:''});
        return;
      }
      setQrChannel({id:ch.id,name:ch.name||ch.channel_type,img:r.qrcode_img});
      // zx_20260912 M2-1(海德格尔·在场): 扫码结果以 channel.status_changed 事件为主（见上方事件处理）。
      // S6（方案 §4.3.4）：原先这里还有一条 5s 兜底轮询，已删——现在收口靠两条：
      //   ① 事件（`channel.status_changed` → `nodes` 键 → 上面的订阅里 `checkQrOnce`）；
      //   ② 全局唯一 60s 兜底（`useAppEventRefresher`），弹窗开着时也查一次。
      //   只保留 8 分钟硬上限（`setTimeout`，不是轮询），防止弹窗永不收口。
      qrHardStopRef.current = setTimeout(()=>{ closeQr(); setError('二维码长时间未扫描，已自动关闭，请重新获取。'); }, 8*60*1000);
    } catch(e) { setError(`获取二维码失败：${(e as Error).message || e}`); }
  }
  async function handleDiagnose(id: string) { setError(''); setDiagnosing(d=>new Set(d).add(id)); try { const r=await invoke('im:diagnose',id) as unknown as Array<{check:string;pass:boolean;detail:string}>; setDiagResults(d=>({...d,[id]:r||[]})); } catch(e){ setError(`诊断失败：${(e as Error).message || e}`); } finally { setDiagnosing(d=>{const n=new Set(d);n.delete(id);return n;}); } }
  /** 渠道列表点「对话」——设置当前会话渠道并切到「会话」子区（拆分前是就地展开对话面板）。 */
  function showConvs(id: string) { setConvChannel(id); setTab('conversation'); }

  const typeLabel = (t: string) => ({'wechat-personal':'微信个人号',qqbot:'QQ',feishu:'飞书',dingtalk:'钉钉',wecom:'企业微信'} as Record<string,string>)[t]||t;

  if (loading) return <div className="flex justify-center py-12"><div className="animate-spin h-8 w-8 border-2 border-accent border-t-transparent rounded-full"/></div>;
  return (
    <div>
      {/* S7：页面级标题交给各子区的 ImZoneHeader（一屏一事），这里只留全局动作条（刷新 / 添加渠道），
          操作入口与拆分前一致——任何标签页都能刷新渠道列表、都能添加渠道。 */}
      <div className="flex items-center justify-between mb-4"><p className="text-xs text-ink-mute">一屏只看一件事：用下方标签在「会话／渠道／出站／通知账」间切换。</p><div className="flex items-center gap-2"><button onClick={handleRefreshClick} disabled={uiBusy.has('refresh')} title="刷新（静默：不打断正在看的对话与补发账）" className="p-2 hover:bg-paper rounded-control disabled:opacity-50">{uiBusy.has('refresh')?<Loader2 className="w-4 h-4 animate-spin"/>:<RefreshCw className="w-4 h-4"/>}</button><button onClick={()=>setShowCreate(true)} className="flex items-center gap-2 px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90"><Plus className="w-4 h-4"/>添加渠道</button></div></div>
      {error&&<p className="text-bad text-sm mb-4">{error}</p>}

      {/* 页内标签：一屏只呈现一个子区，默认落「会话」。 */}
      <div role="tablist" className="flex items-center gap-1 mb-4 border-b border-line">
        {IM_TABS.map(t => (
          <button key={t.key} role="tab" aria-selected={tab===t.key} onClick={()=>setTab(t.key)}
            className={`px-3 py-2 text-sm rounded-t-control ${tab===t.key?'text-accent border-b-2 border-accent font-medium':'text-ink-mute hover:text-ink'}`}>{t.label}</button>
        ))}
      </div>

      {tab==='conversation' && (
        convChannel
          ? <ConversationPanel channelId={convChannel} channels={channels} onClose={()=>setConvChannel(null)} onUnreadChange={()=>void refreshUnreadByChannel()} />
          : <><ImZoneHeader title="会话" claim="这里收发用户与工蚁的消息：默认落点，一屏只看一段对话。" next="到「渠道」点某个渠道的「对话」，即可打开与回复。" /><Section padded={false} className="p-12 text-center text-ink-mute"><MessageSquare className="w-12 h-12 mx-auto mb-3 opacity-30"/><p className="text-lg mb-2">还没有打开任何会话</p><p className="text-sm">到「渠道」里点某个渠道的「对话」按钮，即可查看与回复。</p><button onClick={()=>setTab('channels')} className="mt-4 px-4 py-2 border rounded-control text-sm hover:bg-paper">去渠道列表</button></Section></>
      )}

      {tab==='channels' && (
        <ChannelList channels={channels} typeLabel={typeLabel} statusDetail={statusDetail} busyChannels={busyChannels}
          diagnosing={diagnosing} diagResults={diagResults} unreadByChannel={unreadByChannel}
          showQr={showQr} showConvs={showConvs} handleDiagnose={handleDiagnose} openEdit={openEdit}
          handleStart={handleStart} handleStop={handleStop} handleDelete={handleDelete} />
      )}

      {tab==='outbox' && <OutboxLedger />}

      {tab==='notify' && (<><NotifyLedger /><IntentAuditLedger channelId={convChannel} /></>)}

      {qrChannel && <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={closeQr}><div className="bg-surface rounded-card shadow-lg p-6 text-center" onClick={e=>e.stopPropagation()}><h3 className="font-bold mb-2">{qrChannel.name} — 扫码登录</h3>{qrChannel.img?<img src={qrChannel.img} alt="QR" className="w-[16rem] h-[16rem] mx-auto"/>:qrMsg?<p className={`py-8 px-4 text-sm ${qrMsg.ok?'text-ink-mute':'text-bad'}`}>{qrMsg.text}</p>:<p className="text-ink-mute py-8">加载中...</p>}<button onClick={closeQr} className="mt-4 px-4 py-2 border rounded-control text-sm hover:bg-paper">关闭</button></div></div>}
      {showCreate && <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={()=>{setShowCreate(false);setEditing(null);}}><div className="bg-surface rounded-card shadow-lg p-6 w-full max-w-md max-h-[80vh] overflow-y-auto" onClick={e=>e.stopPropagation()}><h3 className="text-lg font-bold mb-4">{editing?'编辑渠道':'添加 IM 渠道'}</h3><div className="space-y-3"><div><label className="block text-sm font-medium mb-1">渠道类型</label><select value={form.channel_type} disabled={!!editing} onChange={e=>setForm({channel_type:e.target.value,name:form.name})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent disabled:bg-paper">{CHANNEL_TYPES.map(t=><option key={t} value={t}>{typeLabel(t)}</option>)}</select></div><div><label className="block text-sm font-medium mb-1">名称</label><input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent" placeholder={typeLabel(form.channel_type)}/></div>
{/* 渠道类型特定配置 */}
	    {form.channel_type==='wechat-personal' && <p className="text-xs text-ink-mute bg-paper p-2 rounded">微信个人号：通过扫码登录，无需额外配置参数</p>}
{form.channel_type==='qqbot' && <><p className="text-xs text-ink-mute bg-paper p-2 rounded">QQ 开放平台 Bot，通过 Gateway WebSocket 长连接接收消息（免公网 IP）</p><div><label className="block text-sm font-medium mb-1">App ID</label><input value={form.app_id||''} onChange={e=>setForm({...form,app_id:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"/></div><div><label className="block text-sm font-medium mb-1">Client Secret</label><input type="password" value={form.client_secret||''} onChange={e=>setForm({...form,client_secret:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"/></div></>}
{form.channel_type==='dingtalk' && <><p className="text-xs text-ink-mute bg-paper p-2 rounded">钉钉 Stream 长连接模式（免公网 IP）</p><div><label className="block text-sm font-medium mb-1">AppKey（Client ID）</label><input value={form.clientId||''} onChange={e=>setForm({...form,clientId:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"/></div><div><label className="block text-sm font-medium mb-1">AppSecret（Client Secret）</label><input type="password" value={form.clientSecret||''} onChange={e=>setForm({...form,clientSecret:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"/></div><div><label className="block text-sm font-medium mb-1">Robot Code（可选）</label><input value={form.robotCode||''} onChange={e=>setForm({...form,robotCode:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"/></div></>}
{form.channel_type==='feishu' && <><p className="text-xs text-ink-mute bg-paper p-2 rounded">飞书 WebSocket 长连接模式（免公网 IP，需在开放平台开启长连接）</p><div><label className="block text-sm font-medium mb-1">App ID</label><input value={form.appId||''} onChange={e=>setForm({...form,appId:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"/></div><div><label className="block text-sm font-medium mb-1">App Secret</label><input type="password" value={form.appSecret||''} onChange={e=>setForm({...form,appSecret:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"/></div></>}
{form.channel_type==='wecom' && <><p className="text-xs text-warn bg-warn-soft p-2 rounded">企业微信：<b>仅可发送</b>；接收用户消息未实现（企业微信无原生 WebSocket/长轮询，桌面端无公网回调服务）。此渠道的对话为单向——工蚁发出的通知能到达，用户的回复不会进入引擎。</p><div><label className="block text-sm font-medium mb-1">Corp ID</label><input value={form.corpId||''} onChange={e=>setForm({...form,corpId:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"/></div><div><label className="block text-sm font-medium mb-1">Corp Secret</label><input type="password" value={form.corpSecret||''} onChange={e=>setForm({...form,corpSecret:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"/></div><div><label className="block text-sm font-medium mb-1">Agent ID</label><input value={form.agentId||''} onChange={e=>setForm({...form,agentId:e.target.value})} className="w-full px-3 py-2 border rounded-control text-sm focus:outline-none focus:ring-2 focus:ring-accent"/></div></>}
</div><div className="flex justify-end gap-2 mt-6"><button onClick={()=>{setShowCreate(false);setEditing(null);}} disabled={uiBusy.has('save')} className="px-4 py-2 border rounded-control text-sm hover:bg-paper disabled:opacity-50">取消</button><button onClick={handleSave} disabled={uiBusy.has('save')} className="flex items-center gap-2 px-4 py-2 bg-accent text-paper rounded-control text-sm hover:bg-accent/90 disabled:opacity-50">{uiBusy.has('save')&&<Loader2 className="w-4 h-4 animate-spin"/>}{editing?'保存':'添加'}</button></div></div></div>}
    </div>
  );
}
