/**
 * IM 管理页共享层（S7「一屏一事」拆分）
 *
 * 本文件从 `pages/IMPage.tsx` **原样搬出**常量表、类型与纯函数，供四个子区组件
 * （渠道 / 会话 / 出站 / 通知账）共用。**只搬不改**：所有取值、文案、判定逻辑与
 * 拆分前逐字一致，仅改变载体位置（一处真源，避免各子区各抄一份）。
 *
 * 被搬出的内容：
 *  - 类型：Channel / Conversation / OptimisticSend / OutboxStats / OutboxRow / NotifyLogRow / ChannelStatus / ChannelStatusMeta
 *  - 常量表：INTENT_LABEL / INTENT_TONE / ROUTE_LABEL / CONFIDENCE_LABEL / SAFE_CONFIG_KEYS /
 *            DELIVERY_TONE_CLS / OUTBOX_GROUP_LABEL / OUTBOX_DISMISSABLE / OUTBOX_GROUP_ORDER /
 *            OUTBOX_PAGE / OUTBOX_KIND_LABEL / NOTIFY_OUTCOME_LABEL / NOTIFY_KIND_LABEL /
 *            NOTIFY_LOG_PAGE / CHANNEL_TYPES / CONV_PAGE / CH_STATUS_META / UNKNOWN_STATUS_META
 *  - 纯函数：jsonTextOf / userLabel / configSummary / dayLabel / outboxReason / statusMeta
 */
import type { ImMediaRef } from '../../../../src/main/core/im/im-media-view.js';
import { parseDbTime } from '../../lib/deliverable-view';

export interface Channel { id: string; channel_type: string; name: string; config: string; status: string; created_at: string; }
// zx_20260912 M2-4: seq = 会话行 rowid（main 侧 `SELECT rowid AS seq`）——分页游标与稳定次序同一把尺。
// zx_20260913 M1-4: status/last_error/outbox_id —— 出站送达态写在事本身的行上（未送达也到场）。
// zx_20261108_1 B3: 入站行多三列——「理解结果」（intent/route）与一句路由理由，供界面核对。
export interface Conversation { id: string; seq: number; external_user_id: string; message_json: string; direction: string; created_at: string; status?: string; last_error?: string; outbox_id?: string; task_id?: string; task_title?: string; intent?: string; route?: string; route_reason?: string; /** zx_20261115_1 M7：来自规则/模型的置信度（此前只写不读）。 */ intent_confidence?: string; }
/** B3: 意图/路由的词只作**展示投影**——判定真源在 main `core/im-intent.ts`，此处不另写规则。 */
export const INTENT_LABEL: Record<string, string> = {
  start_task: '启动', create_task: '建任务', query_status: '查询', general_chat: '闲聊', ambiguous: '待澄清',
};
export const INTENT_TONE: Record<string, string> = {
  start_task: 'bg-ok-soft text-ok',
  create_task: 'bg-accent-soft text-accent',
  query_status: 'bg-accent-soft text-accent',
  general_chat: 'bg-line text-ink-soft',
  ambiguous: 'bg-warn-soft text-warn',
};
export const ROUTE_LABEL: Record<string, string> = {
  help: '帮助', query: '查询', start: '启动', create: '建单', greeting: '问候', llm: '模型判定',
  ambiguous: '待澄清', group_gate: '群聊拒绝', group_silent: '群聊静默', preference: '偏好记忆',
  selection: '编号选择', terminal_pair: '终端配对', intent_approval: '设备计划确认', approval: '审批', agent_reply: '代理回复', command: '项目指令',
  // zx_20261115_1 M7：确认分支此前缺词 → 屏上直接显示英文 raw key。
  confirmation: '待确认',
};
/** zx_20261115_1 M7：置信度**上屏**（此前 `intent_confidence` 只写不读，用户看不到"这只是模型猜的"）。 */
export const CONFIDENCE_LABEL: Record<string, string> = { high: '置信高', medium: '置信中', low: '置信低' };
/** zx_20260930 M2: `message_json` 里的正文（认不出就是空串）——用来判"刚按下发送的那一行，
 *  是不是**真的**已经在服务端返回的这一屏里"。手发的两条路写进库的都是这一串：手发文字＝用户原文，
 *  手发件＝`📎 件名`（失败行由 `im-outbox.entryPreview` 写同一串，故成/败两支同一把尺）。 */
export function jsonTextOf(raw?: string): string {
  try { const o = JSON.parse(raw || '') as { text?: unknown }; return typeof o?.text === 'string' ? o.text : ''; } catch { return ''; }
}
// zx_20260913 M1-3(庄子·得鱼忘筌): 用户标识不裸奔完整 openid——稳定短 handle(尾 6 位) + 完整值移入 title。
//   无 id 如实说「未知用户」；**不伪造昵称**（M0 已证入站载荷无昵称字段，编一个就是假话）。
export function userLabel(id?: string | null): string {
  const v = (id || '').trim();
  if (!v) return '未知用户';
  return v.length <= 10 ? v : `…${v.slice(-6)}`;
}
// zx_20260913 M1-3: 渠道行摘要只取**类型白名单里的非密钥字段**（黑名单会漏，白名单不会）。
export const SAFE_CONFIG_KEYS: Record<string, string[]> = {
  'wecom': ['corpId'], 'feishu': ['appId'], 'qqbot': ['app_id'], 'dingtalk': ['clientId', 'robotCode'], 'wechat-personal': [],
};
export function configSummary(type: string, cfgRaw: string): string {
  let cfg: Record<string, unknown> = {};
  try { cfg = JSON.parse(cfgRaw || '{}') as Record<string, unknown>; } catch { return ''; }
  const keys = SAFE_CONFIG_KEYS[type] || [];
  const parts: string[] = [];
  for (const k of keys) {
    const v = String(cfg[k] ?? '').trim();
    if (v) parts.push(`${k} …${v.slice(-4)}`);
  }
  return parts.join(' · ');
}
// zx_20260913 M1-5: 对话按**自然日**分组（今日/昨日/更早＋日期小标题）——7004 条平铺翻不动。
// 库内时间列是 UTC 且不带 Z——解析只此一份（lib/deliverable-view 的 parseDbTime），本页只做分组
export function dayLabel(createdAt?: string | null): string {
  const d = parseDbTime((createdAt || '').trim());
  if (!d) return '更早';
  const now = new Date();
  const ymd = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (ymd(d) === ymd(now)) return '今日';
  if (ymd(d) === ymd(y)) return '昨日';
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
/** 出站送达态（仅 outbound 有语义）——`sent` 说已送达，`failed` 如实说未送达 + 原因；inbound 不据此说话。
 *  zx_20260920 M3: 判定已移入 `lib/convDelivery.ts`（纯函数，受控复跑直调真实现），
 *  此处只把 tone 翻成配色档——**决定与配色各一处**，不再在 JSX 里各判一份。 */
export const DELIVERY_TONE_CLS: Record<'ok' | 'bad' | 'busy', string> = {
  ok: 'text-ok', bad: 'text-bad', busy: 'text-warn',
};
/** zx_20260920 M3-b(乐观气泡): 一条**只存在于当前页面**的出站消息。
 *  它不参与 `seq`/滚动/按日分组——那些账算的是库里真有的行，掺进取会虚增"↑ N 条新消息"。 */
export interface OptimisticSend {
  key: string;
  /** 归属渠道——换渠道即看不见别人的占位（不靠"记得清空"来保证，靠归属本身）。 */
  channelId: string;
  externalUserId: string;
  text: string;
  at: string;
  /** zx_20261003 M13: 手发**件**时带上那件（`imMediaOf` 从文件选择器路径判出的形状）——
   *  与真行到场后那条路**同一个控件**（`ImMediaBubble`），故占位与落定长得一样、不跳一下。
   *  纯文本手发不带它 ⇒ 仍走文本气泡。 */
  media?: ImMediaRef;
  /** 非空 = 真行**没到场**（取数失败，或取回了但这一行不在其中）——这条**只存在于此页**，重新加载即消失，须如实说。
   *  zx_20260930 M2: 与 `sent` 合读才不撒两种谎——"没送达"和"发出了但这屏还没取到"是两件事。 */
  failed?: string;
  /** 发送那一跳**本身**成没成（不取决于真行取没取回来）。缺省＝还没回来。 */
  sent?: boolean;
}
// zx_20260911_5 M1: 出站补发账——四态穷尽统计(含等条件恢复的 blocked_quota) + 逐条明细
// zx_20260930 M4-3(一处真源): `byStatus` = main 侧**未折叠**的逐状态计数，与上面五档同出一次 `GROUP BY status`。
//   折叠档答"共有多少条没送达"，它答"哪几态、各几条"——分组表按**它**出组与"共 M 条"，
//   否则"显示得下的"会被当成"总共有的"（账 >200 条时用户数得到、翻不着）。
export interface OutboxStats { pending:number; blocked_quota:number; dead:number; sent:number; dismissed:number; other:number; byStatus?:Record<string,number> }
// zx_20260912 M3(管子·度量衡): 逐条记因——last_error=最近一次失败的真原因(null ⇒ 如实说"原因未记录"，不回填猜测)。
// zx_20260924_1 M8(一处真源): channel_type/media_* 是补发路与界面判"这是不是一条件"的键；
//   `media_unsupported`/`media_unsupported_reason` 由 main 侧 `listOutbox` **派生好一起返回**
//   （渲染层拿不到能力表，自己拼一句同义文案就是第二份真源）⇒ 这里只照抄，不自判、不手抄文案。
export interface OutboxRow { id:string; channel_id:string|null; channel_name:string|null; channel_type:string|null; external_user_id:string|null; task_id:string|null; task_title:string|null; kind:string; message:string; media_path:string|null; media_kind:string|null; media_unsupported:boolean; media_unsupported_reason:string; attempts:number; status:string; created_at:string|null; next_retry_at:number|null; last_error:string|null; last_attempt_at:string|null; dismissed_at:string|null; dismiss_reason:string|null }
// zx_20260924_1 M8(终态说终态): `unsupported_media` 是**第三类结果**——"通道结构上发不了件"，
//   与 pending("还没成，会再试")、dead("试过了，已放弃") 各不相同，界面上必须各说各的。
export const OUTBOX_GROUP_LABEL: Record<string,string> = { pending:'待补发', blocked_quota:'等待条件恢复（配额/登录态恢复后自动重试）', unsupported_media:'不会送达（重试无效；原因见该行"失败原因"）', dead:'最终未送达（已放弃：超窗/超次）', sent:'已送达', dismissed:'已关闭（用户主动关闭，不再补发）' };
/** zx_20261110_1 B7: 可关闭三态——与 main 侧 `OUTBOX_DISMISSABLE` 同集合（渲染层只是第二处载体，不另造判据）。 */
export const OUTBOX_DISMISSABLE = new Set(['dead','unsupported_media','blocked_quota']);
/** zx_20260930 M4-3: 分组**次序**表——只定先后，**不定成员**（成员由 `byStatus` 定，未知态照样出场，
 *  否则"新态"会被这张表筛掉，行在账里、在页上整段不显示）。 */
export const OUTBOX_GROUP_ORDER = ['pending','blocked_quota','unsupported_media','dead','sent'];
/** zx_20260930 M4-3(一处真源): 明细页大小——与 main 侧单页上限（`OUTBOX_PAGE_MAX`=500）同向且更小，
 *  故渲染层这一侧**永远不会**撞到 main 的夹取上限，"翻得到底"这句承诺才成立。 */
export const OUTBOX_PAGE = 200;
/** zx_20260912 M3: 失败原因如实显示——没尝试过就说没尝试过，尝试过但没记到原因就说没记到，绝不拿空话冒充原因。 */
export function outboxReason(r: OutboxRow): string {
  const e = (r.last_error || '').trim();
  if (e) return e;
  return r.attempts > 0 ? '原因未记录（本次未送达）' : '尚未尝试补发';
}
// zx_20260930 M1: 手发两条路(`manual_reply`/`manual_media`)此前漏在这张表外 ⇒ 补发账里只显示英文 kind，
//   用户读到"manual_media"不知道那是什么。与上面那张分组表同一把尺：新 kind 漏在这张表里，账就翻不开。
export const OUTBOX_KIND_LABEL: Record<string,string> = { notification:'通知', ask_user:'提问', pause_needed:'介入暂停', manual_reply:'手工回话', manual_media:'手工发件' };
// zx_20261106_1 M7(维特根斯坦·意义即使用): 通知账是**第二本账**，与上面的补发账不混。
//   补发账记「发出去了、但没送达」（供补发）；这本记「决定发没发、结果如何」（供追问"到底通不通知我"），
//   含**从未真正发出**的 `skipped`（无目标）与 `suppressed`（窗口内聚并）。
//   结果词表真源在 `core/im/im-notify-log.ts` 的 `NOTIFY_OUTCOMES`——renderer 侧只是第二处载体，
//   用 `Record<string,string>` 而非联合类型：main 新增取值时界面退化为显示原值（不冒充已知态）。
export const NOTIFY_OUTCOME_LABEL: Record<string,string> = { intent:'意图（尚未回填结果）', sent:'已发', skipped:'跳过', suppressed:'聚并', error:'失败' };
/** 通知类型词表——与补发账那张 kind 表**不是同一组键**（通知账还含 task_failed/model_degrade 等）。
 *  未收录的照样显示原值（如实的英文 kind 好过一句"未知"）；新 kind 漏在这张表里不碍账，只碍可读性。 */
export const NOTIFY_KIND_LABEL: Record<string,string> = { notification:'通知', task_failed:'任务失败', pause_needed:'介入暂停', model_degrade:'模型降级', admin_notify:'管理员通知', primary_deliverable:'主成果', external_pairing:'外部配对', ask_user:'提问' };
/** 与 main 侧 `im:notifyLogList` 的默认/上限（50 / 200）同向且更小，故这一侧永远不会撞到夹取上限。 */
export const NOTIFY_LOG_PAGE = 50;
export interface NotifyLogRow { id:string; task_id:string|null; task_title:string|null; kind:string; suppressed:number; outcome:string; detail:string|null; at:string|null }

export const CHANNEL_TYPES = ['wechat-personal','qqbot','dingtalk','feishu','wecom'] as const;

/** zx_20260911_5 M2-3: 对话分页页大小——与 main 侧 `im:conversations` 的 LIMIT 50 同尺。 */
export const CONV_PAGE = 50;

// zx_20260911_5 M2-1(维特根斯坦·意义即用法): 徽标须如实映射 adapter 真实落库态。
// E11 实测 wechat-adapter 会落 status='error'(取码失败/无 token/扫码后无 token)，旧三元把它
// 落入 else 分支显示「已停止」——名不符实。现 error 独立为红色「异常」；pending 仍为「等待扫码」。
// zx_20260912 M1(海德格尔·在场): 断连重连中/长轮询连续失败——还没放弃但不健康，不可冒充「运行中」。
//
// zx_20260912 M6/G8(维特根斯坦·同一把尺): **renderer 侧状态词表＝唯一真源**。
// main 侧的唯一真源是 `core/im/im-channel-status.ts` 的 SQL 谓词；renderer 拿不到它（跨进程、且这里只有裸 status 字符串），
// 故本表是同一词表的**第二处载体**——用 `Record<ChannelStatus, …>` 让 TS **强制穷举**：
// main 新增一个运行态而此处未作决定 ⇒ typecheck 红（编译期兜住，不再靠人记得改）。
// 病根：此前"状态"被三处**各自手抄清单**——徽标映射 / 启停按钮显隐 / 扫码收口，
// `starting` 因三处都漏而**两个按钮皆无**（DB 确会落 starting：feishu 握手未成、onReady 才转 running），
// 用户对卡在 starting 的渠道**无任何界面手段可干预**。现四处决定全从本表出，一处改、处处同尺。
export type ChannelStatus = 'inactive' | 'stopped' | 'active' | 'running' | 'starting' | 'pending' | 'degraded' | 'error';
export interface ChannelStatusMeta {
  /** 徽标文案 */
  label: string;
  /** 徽标底色 */
  cls: string;
  /** 有值＝显示「启动」按钮，值即按钮 title（启动/重新启动/强制重启）——一个字段兼作显隐与措辞，无从漏抄 */
  start?: string;
  /** true＝显示「停止」按钮 */
  stop?: boolean;
  /** 状态说明行（running 期跃迁 detail）用告警色而非灰 */
  alarm: boolean;
  /** 扫码弹窗：'ok'＝收口（登录成功）/ 'fail'＝收口并如实报错 / 'none'＝继续等（本渠道状态而非 QR 端点自己的词表） */
  qrClose: 'ok' | 'fail' | 'none';
}
export const CH_STATUS_META: Record<ChannelStatus, ChannelStatusMeta> = {
  inactive: { label:'已停止',      cls:'bg-paper text-ink-mute',     start:'启动',                    alarm:false, qrClose:'none' },
  // 'stopped' 现行 main 侧无写入点（该列只写 inactive/active 与适配器运行态），保留为历史库值别名以免旧行显示错位。
  stopped:  { label:'已停止',      cls:'bg-paper text-ink-mute',     start:'启动',                    alarm:false, qrClose:'none' },
  active:   { label:'运行中',      cls:'bg-ok-soft text-ok',   stop:true,                       alarm:false, qrClose:'ok'   },
  running:  { label:'运行中',      cls:'bg-ok-soft text-ok',   stop:true,                       alarm:false, qrClose:'ok'   },
  // 握手中：可中止、可强制重启（与 degraded 同待遇）——不可像此前那样"两钮皆无"。
  starting: { label:'启动中',      cls:'bg-warn-soft text-warn', start:'强制重启', stop:true,     alarm:false, qrClose:'none' },
  pending:  { label:'等待扫码',    cls:'bg-warn-soft text-warn', stop:true,                       alarm:false, qrClose:'none' },
  degraded: { label:'降级·重连中',  cls:'bg-warn-soft text-warn', start:'强制重启', stop:true,     alarm:true,  qrClose:'none' },
  error:    { label:'异常',        cls:'bg-bad-soft text-bad',       start:'重新启动',                 alarm:true,  qrClose:'fail' },
};
/** 词表未收录的值（该列 DDL 是 TEXT，可能是历史/未来取值）——**不冒充「已停止」**（那是假话），
 *  如实说「未知状态」并**两个按钮都给**：与 main 侧「非 inactive 即试一次」同一失败方向——
 *  宁可让用户试，不静默搁置。 */
export const UNKNOWN_STATUS_META: ChannelStatusMeta = { label:'未知状态', cls:'bg-paper text-ink-mute', start:'启动', stop:true, alarm:false, qrClose:'none' };
export const statusMeta = (s: string): ChannelStatusMeta => CH_STATUS_META[s as ChannelStatus] ?? UNKNOWN_STATUS_META;
