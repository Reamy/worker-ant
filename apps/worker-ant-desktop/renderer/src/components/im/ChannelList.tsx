/**
 * 渠道列表子区（S7「一屏一事」拆分 · 渠道）
 *
 * 从 `pages/IMPage.tsx` **原样搬出**渠道列表的 JSX（含逐渠道未读红点、状态徽标、配置摘要、
 * 诊断结果、二维码/对话/诊断/编辑/启停/删除入口）。**只搬不改**：所有数据与 handler 由页面
 * 经 props 传入，本组件只负责渲染，不持有 state、不自行取数——操作入口与拆分前逐项一致。
 */
import { MessageSquare, QrCode, Loader2, Stethoscope, Edit, Play, Square, Trash2 } from 'lucide-react';
import { Section } from '../ui/Card';
import { type Channel, statusMeta, configSummary } from './im-shared';
import { ImZoneHeader } from './ImZoneHeader';

export interface ChannelListProps {
  channels: Channel[];
  typeLabel: (t: string) => string;
  statusDetail: Record<string, string>;
  busyChannels: Set<string>;
  diagnosing: Set<string>;
  diagResults: Record<string, { pass: boolean; check: string; detail: string }[]>;
  unreadByChannel: Record<string, number>;
  showQr: (ch: Channel) => void;
  showConvs: (id: string) => void;
  handleDiagnose: (id: string) => void;
  openEdit: (ch: Channel) => void;
  handleStart: (id: string) => void;
  handleStop: (id: string) => void;
  handleDelete: (id: string) => void;
}

export function ChannelList(props: ChannelListProps) {
  const { channels, typeLabel, statusDetail, busyChannels, diagnosing, diagResults, unreadByChannel,
    showQr, showConvs, handleDiagnose, openEdit, handleStart, handleStop, handleDelete } = props;

  return (
    <>
      <ImZoneHeader title="渠道"
        claim="微信／飞书／钉钉各一条渠道：扫码或填凭据即可接入，未读红点画在渠道行上。"
        next="点行内「对话」看消息，或「诊断」查接入是否通；发不出先从这一屏查。" />
      {channels.length===0
      ? <Section padded={false} className="p-12 text-center text-ink-mute"><MessageSquare className="w-12 h-12 mx-auto mb-3 opacity-30"/><p className="text-lg mb-2">暂无 IM 渠道</p></Section>
      : <div className="space-y-3">{channels.map(ch=>{const sm=statusMeta(ch.status);const cfgSum=configSummary(ch.channel_type,ch.config);const un=unreadByChannel[ch.id]||0;return(<Section key={ch.id} padded={false} className="p-4"><div className="flex items-center justify-between"><div><div className="flex items-center gap-2 mb-1"><h3 className="font-semibold">{ch.name||typeLabel(ch.channel_type)}</h3>{/* zx_20261003 M12: 逐渠道未读红点——数来自 main（`im.unreadByChannel`），界面不自算。 */}{un>0&&<span className="px-1.5 py-0.5 rounded-full bg-bad text-paper text-xs leading-none" title={`${un} 条未读`}>{un>99?'99+':un}</span>}<span className="text-xs text-ink-mute">{typeLabel(ch.channel_type)}</span>{ch.channel_type==='wecom'&&<span className="text-xs px-1.5 py-0.5 rounded-full bg-warn-soft text-warn" title="企业微信无入站通道：能发出通知，收不到用户回复">仅出站</span>}<span className={`text-xs px-1.5 py-0.5 rounded-full ${sm.cls}`}>{sm.label}</span></div>{/* M1-3(庄子·得鱼忘筌): 不再裸奔 uuid——显示渠道名/类型之外只给**非密钥**配置摘要；原 id 移入 title(悬停可看)。 */}<p className="text-xs text-ink-mute font-mono select-all" title={`渠道 ID：${ch.id}`}>{cfgSum||(ch.channel_type==='wechat-personal'?'扫码登录（无附加配置）':'—')}</p>{statusDetail[ch.id]&&<p className={`text-xs mt-0.5 ${sm.alarm?'text-warn':'text-ink-mute'}`}>{statusDetail[ch.id]}</p>}</div><div className="flex items-center gap-1">
        {ch.channel_type==='wechat-personal'&&<button aria-label="二维码" onClick={()=>showQr(ch)} className="p-1.5 hover:bg-accent-soft rounded" title="二维码"><QrCode className="w-4 h-4 text-accent"/></button>}
        <button aria-label="对话" onClick={()=>showConvs(ch.id)} className="p-1.5 hover:bg-paper rounded" title="对话"><MessageSquare className="w-4 h-4 text-ink-mute"/></button>
        <button aria-label="诊断" onClick={()=>handleDiagnose(ch.id)} className="p-1.5 hover:bg-accent/90 rounded" title="诊断">{diagnosing.has(ch.id)?<Loader2 className="w-4 h-4 text-accent animate-spin"/>:<Stethoscope className="w-4 h-4 text-accent"/>}</button>
        <button aria-label="编辑" onClick={() => openEdit(ch)} className="p-1.5 hover:bg-paper rounded" title="编辑"><Edit className="w-4 h-4 text-ink-mute"/></button>
        {sm.start&&<button aria-label="处理中" onClick={()=>handleStart(ch.id)} disabled={busyChannels.has(ch.id)} className="p-1.5 hover:bg-ok-soft rounded disabled:opacity-50" title={sm.start}>{busyChannels.has(ch.id)?<Loader2 className="w-4 h-4 text-ok animate-spin"/>:<Play className="w-4 h-4 text-ok"/>}</button>}
        {sm.stop&&<button aria-label="处理中" onClick={()=>handleStop(ch.id)} disabled={busyChannels.has(ch.id)} className="p-1.5 hover:bg-warn-soft rounded disabled:opacity-50">{busyChannels.has(ch.id)?<Loader2 className="w-4 h-4 text-warn animate-spin"/>:<Square className="w-4 h-4 text-warn"/>}</button>}
        <button aria-label="删除" onClick={()=>handleDelete(ch.id)} className="p-1.5 hover:bg-bad-soft rounded"><Trash2 className="w-4 h-4 text-bad"/></button>
      </div></div>
      {/* 诊断结果 */}
      {diagResults[ch.id]&&<div className="mt-3 p-3 bg-paper rounded-control space-y-1">{diagResults[ch.id]!.map((r,i)=>(<div key={i} className={`text-xs ${r.pass?'text-ok':'text-bad'}`}>{r.pass?'✅':'❌'} {r.check}: {r.detail}</div>))}</div>}
      </Section>);})}</div>}
    </>
  );
}
