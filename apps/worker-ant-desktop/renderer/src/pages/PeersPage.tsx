/**
 * zx_20261004 M4/M5/M6（海德格尔·在世存在·共在 / 亚里士多德·潜能成现实 / 老子·知人者智，自知者明）:
 * **协同面板**——让"能协同"上屏成"正协同"。
 *
 * 三件事各自落地：
 *   - **共在一屏**（M4）：他机与本机**同一面镜子**（都读 ANS 台账里那一行），按角色分组（米勒 7±2），
 *     本机置顶。行内给 名/平台/CPU/内存/磁盘/忙闲/角色/权重/在线态。
 *   - **档位可配**（M5）：本机的 角色×权重×参与 改即 `nodes:update` 落到 ANS（派单真源）并镜像本地。
 *   - **自知者明**（M6）：本机行读的是**ANS 回传的本机台账行**（`status` 即心跳送上去的那份快照），
 *     不在此另算一份环境——"报出去的忙"与"面板上看见的忙"因此必是同一个数。
 *
 * zx_20261011 M4（知行合一）: 补齐**发送侧**——此前那句"暂不支持跨机派发"的诚实声明**兑现成能力**：
 *   顶部横幅**删除**，换成「派活」卡（类目 × 目标（自动/手动）× 描述 ⇒ `nodes:dispatch`）与
 *   「我派出去的活」出站台账（`nodes:dispatches` + 有界轮询 `nodes:dispatch-result` 读回终态）。
 *   派发本身是**对等**的：本机也须已入网（有身份才有读回凭据），失败一律如实上屏。
 */
// zx_20261128_3 P2（UI-3）：卡片/分段统一走共用原语。
import { Card, Section } from '../components/ui/Card';
import { useEffect, useState } from 'react';
import { confirmDialog } from '../lib/dialog';
import { invoke, nodes as nodesApi, external as externalApi, type NodesClusterPayload, type ClusterNode, type TerminalGrant, type RelayConfirmMode, type RelayConfirmModeView } from '../lib/ipc';
import { useLiveQuery } from '../lib/useLiveQuery';
// S6（方案 §4.3.4「一条事件通道替代 9 处轮询」）：本页三处定时器全部收编——
//   秒针走 `useNowTick` 共用钟，派单读回与终端面兜底走 `nodes` / `devices` 键订阅。
import { useNowTick } from '../lib/useNowTick';
import { useAppEvent, useAppEvents, useAppEventRefresher } from '../lib/useAppEvents';
// zx_20261018_2 批六「见新」：门态/留痕以事件驱动为主，轮询只作兜底——节拍一处真源。
// S6：终端面的兜底节拍常量已不再被本页使用（改由 `nodes`/`devices` 事件 + 全局 60s 兜底）。

import { FreshnessPill } from '../components/FreshnessPill';
// zx_20261115_2 M5：读失败 ≠ 没有——五路查询各自带因由与重试，不再退化成「暂无」。
import LoadFailure from '../components/LoadFailure';
import { TeamPlanPanel } from '../components/team/TeamPlanPanel';
import { readNodeEnv, readNodeBacklog, isNodeOnline, seenAgo, snapshotAgo, isSnapshotStale, dispatchFillView, slotFillView, fillColor, capacityView, capacityColor, diskUsageView, bottleneckView, adviceReliabilityOf, CALL_STATUS_LABEL, DISPATCH_STATUS_LABEL, nodeCategories, nodePositions, classLoadView, canRemovePeer, canEditNode, selectionReasonOf, parseNodeWeightInput, nodeDispatchState, type NodeEnvView } from '../lib/node-view';
import { formatBytes, formatDbTime, parseDbTime } from '../lib/deliverable-view';
import { resultBrief } from '../lib/result-brief';
import { Network, RefreshCw, Cpu, HardDrive, MemoryStick, Check, Send, Trash2, DoorOpen, Gauge, RotateCcw, GitBranch } from 'lucide-react';
// 角色枚举/人话名/可派单判据**一律取自共享真源**（M5「一处真源」）——此处不写第二份字符串表。
import { NODE_ROLES, NODE_ROLE_LABEL, NODE_ROLE_DESC, NODE_RELAY_CONFIRM_LABEL, isDispatchable, NODE_CARD_DISPATCH_CATEGORIES, NODE_CARD_CATEGORY_LABEL, type AnsNode, type NodeRole, type NodeCardCategory } from '../../../../../packages/shared-types/src/nodes.js';
// M13 调用记录的形状取自 main 侧真源（`node-call-log.ts`）——不手抄镜像。仅类型引用，打包期擦除。
import type { NodeCallRecord } from '../../../src/main/core/node-call-log.js';
// zx_20261011 M4 出站记录的形状取自 main 侧真源（`node-dispatch-log.ts`）——不手抄镜像。仅类型引用，打包期擦除。
import type { NodeDispatchRecord } from '../../../src/main/core/node-dispatch-log.js';
// zx_20261012：「为何未入网」枚举取自 main 侧真源（`node-heartbeat.ts`）——不手抄字符串表。仅类型引用，打包期擦除。
import type { NodeEnrollmentReason } from '../../../src/main/core/node-heartbeat.js';
// zx_20261130_2 S6（M1）：档位人话名取 main 侧唯一一份（本页不手抄"社区版/专业版/团队版"）。
import { TIER_LABEL } from '../../../src/main/core/feature-limits.js';
// zx_20261014_4 批三：「门」留痕行的形状取自 main 侧真源（`external-calls.ts`）——不手抄镜像。仅类型引用，打包期擦除。
import type { ExternalCallRow } from '../../../src/main/core/external-calls.js';
// zx_20261023_5 批一：待派任务三分组的形状取 main 侧真源（`collab-dispatch.ts`），仅类型引用、打包期擦除。
import type { DispatchBoardPayload } from '../../../src/main/core/collab-dispatch.js';
// zx_20261121_3 M5：页头 / 主按钮 / 三态收进共用原语（只换呈现，判据与请求原样）
import { PageHeader, Button, EmptyState, ErrorState, Skeleton } from '../components/ui';
// zx_20261106_3 B7：发现到的 A2A 门牌形状取自 main 侧真源（`agent-discovery.ts`），仅类型引用、打包期擦除。
import type { DiscoveredAgent } from '../../../src/main/core/agent-discovery.js';
// zx_20261130_2 S7（M3）：按需拉卡的返回形状取 main 侧真源（仅类型引用）。
import type { NodeProbeResult } from '../../../src/main/core/node-probe.js';
// zx_20261108_1 B2：角色建议判据（pure、零 IO ⇒ 渲染层可直引；同 `node-receipt.js` 范式）。
import { suggestNodeRole, type RoleAdvice, type SuggestedRole } from '../../../src/main/core/node-role-advice.js';

/**
 * 在线判据与"多久前"共用的节拍（10s 一推进）——阈值本身取自共享真源，见 node-view.ts。
 *
 * S6（方案 §4.3.4）：这里原先是本页自开的 `setInterval`；现在直接复用 `lib/useNowTick` 的**共用钟**
 * （全应用只此一处基准定时器），本页不再持有自己的节拍。
 */
const useTick = useNowTick;

/**
 * zx_20261115_2 M5（名实·一个意思）: **「可派单」只有这一个判据**——参与 ∧ 非观察者（共享真源 `isDispatchable`）
 *   ∧ 此刻在线（阈值见 `node-view.ts`）。旧版徽标只看前者、派活下拉又各自要求在线 ⇒ 同一台离线机
 *   行上写「可派单」却选不到。徽标与候选都走这里，不再各写一份判据。
 */
function canDispatchNow(node: AnsNode, nowMs: number): boolean {
  return isDispatchable(node) && isNodeOnline(node.last_seen_at, nowMs);
}

function OnlineDot({ online }: { online: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 text-mini ${online ? 'text-ok' : 'text-ink-mute'}`}>
      <span className={`w-2 h-2 rounded-full ${online ? 'bg-ok' : 'bg-line-strong'}`} />
      {online ? '在线' : '离线'}
    </span>
  );
}

function EnvLine({ env }: { env: NodeEnvView | null }) {
  if (!env) return <span className="text-xs text-ink-mute">尚无环境快照（从未心跳）</span>;
  const memUsed = env.total_mem != null && env.free_mem != null ? env.total_mem - env.free_mem : null;
  const fill = dispatchFillView(env);
  const disk = diskUsageView(env);
  const bottleneck = bottleneckView(env);
  const cpuTitle = ['真 CPU 利用率（两次采样做差）', env.cpu_model ? `CPU 型号：${env.cpu_model}` : '']
    .filter(Boolean).join('；');
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-mute">
        {/* M1：先示**真 CPU 利用率**；load 只作旁证（Windows 无此数 ⇒ '—'，不显假的 0.00）。 */}
        <span className="inline-flex items-center gap-1" title={cpuTitle}>
          <Cpu className="w-3.5 h-3.5" />{env.cpu_count ?? '?'} 核 · CPU {env.cpu_usage_percent != null ? `${env.cpu_usage_percent}%` : '—'} · 负载 {env.load_avg1 != null ? env.load_avg1.toFixed(2) : '—'}
        </span>
        <span className="inline-flex items-center gap-1"><MemoryStick className="w-3.5 h-3.5" />{memUsed != null ? `${formatBytes(memUsed)} / ${formatBytes(env.total_mem)}` : '—'}</span>
        {/* zx_20261108_1 B2：磁盘给"已用/总量（可用%）"——只报剩余字节答不了"这盘还剩几成"。 */}
        <span className="inline-flex items-center gap-1" title="磁盘已用 / 总量（可用百分比）">
          <HardDrive className="w-3.5 h-3.5" />{disk.label}
        </span>
        {/* zx_20261022_3 批一：槽位与作业**分开写**——槽位是机器执行位（与执行闸同源），作业是我方队列里的活。 */}
        <span className="inline-flex items-center gap-1" title="机器执行槽位（在跑任务 ÷ 机器并发上限，与执行闸同源）">
          <Gauge className="w-3.5 h-3.5" />槽位 {env.running_tasks != null && env.machine_limit != null ? `${env.running_tasks} / ${env.machine_limit}` : '—'}
          {env.free_slots != null ? `（空 ${env.free_slots}）` : ''}
        </span>
        <span className="text-ink-mute" title="派单作业数 ÷ 项目缺省并发——不是机器槽位">作业 {fill.label}</span>
        {env.platform && (
          <span className="text-ink-mute">
            {env.platform}/{env.arch} · OS {env.os_release ?? '未知'}{env.hostname ? ` · ${env.hostname}` : ''}
          </span>
        )}
      </div>
      {/* zx_20261108_1 B2：余力取严的**瓶颈一句**——无瓶颈数据就不说（不编）。 */}
      {bottleneck && <div className="mt-0.5 text-micro text-warn">{bottleneck}</div>}
    </>
  );
}

/**
 * zx_20261129_3 A5「见」：未收口的中转积压。
 *   零积压/未上报都不占版面（旧 ANS 不回该字段 ⇒ 不画成 0）；>15 分钟（= 租约时长）标警示色，
 *   因为超过它就该被 ANS 收口为 error，还挂着说明对端已失联或正在回收边缘。
 */
function BacklogLine({ node }: { node: AnsNode }) {
  const b = readNodeBacklog(node);
  if (b.assigned == null || b.assigned === 0) return null;
  const mins = b.oldestSec != null ? Math.max(1, Math.round(b.oldestSec / 60)) : null;
  const stale = b.oldestSec != null && b.oldestSec > 900;
  return (
    <div className={`mt-0.5 text-micro ${stale ? 'text-warn' : 'text-ink-mute'}`}>
      待办积压 {b.assigned} 单{mins != null ? ` · 最久 ${mins} 分钟` : ''}
      {stale ? '（超过租约，应已收口）' : ''}
    </div>
  );
}

/**
 * M11 能力卡 + zx_20261112_1 B5「衡」岗位：该节点**对外的那份自述**（读台账 `card`，与心跳上送同源）。
 *   岗位**未上报**（旧版心跳无该字段）≠「没有岗位」——两种都如实说，不画成同一句话。
 */
function CardLine({ node }: { node: AnsNode }) {
  const cats = nodeCategories(node);
  const pos = nodePositions(node);
  if (cats.length === 0 && !pos.reported) return null;
  return (
    <div className="mt-1.5 space-y-1">
      {cats.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap text-micro text-ink-mute">
          <span>能做</span>
          {cats.map(c => (
            <span key={c} className="px-1.5 py-0.5 rounded bg-accent-soft text-accent">{NODE_CARD_CATEGORY_LABEL[c]}</span>
          ))}
        </div>
      )}
      <div className="flex items-center gap-1.5 flex-wrap text-micro text-ink-mute">
        <span>岗位</span>
        {!pos.reported ? (
          <span className="text-ink-mute">未上报</span>
        ) : pos.items.length === 0 ? (
          <span className="text-ink-mute">（无）</span>
        ) : (
          pos.items.map(p => (
            <span key={p.id} title={`${p.id} · v${p.version}`}
              className="px-1.5 py-0.5 rounded bg-ok-soft text-ok">{p.name}</span>
          ))
        )}
      </div>
    </div>
  );
}

/**
 * zx_20261112_1 B5：六类目在飞数——按固定顺序逐类上屏（不按数值排序，免得次序跳动）。
 *   旧快照/未上报 ⇒ 每类「未知」（不拿 0 冒充「都闲着」）。
 */
function ClassLoadStrip({ env }: { env: NodeEnvView | null }) {
  const rows = classLoadView(env);
  return (
    <div className="mt-1.5 flex items-center gap-1.5 flex-wrap text-micro text-ink-mute">
      <span className="text-ink-mute">类目在飞</span>
      {rows.map(r => (
        <span key={r.category} className="px-1.5 py-0.5 rounded bg-paper">
          {r.label} {r.running == null ? '未知' : r.running}
        </span>
      ))}
    </div>
  );
}

function Bar({ label, text, ratio, color }: { label: string; text: string; ratio: number | null; color: (r: number | null) => string }) {
  const pct = ratio == null ? 0 : Math.min(100, Math.round(ratio * 100));
  return (
    <div className="flex items-center gap-2">
      <span className="text-mini text-ink-mute w-16 shrink-0">{label} {text}</span>
      <div className="h-1.5 w-28 rounded-full bg-paper overflow-hidden">
        <div className={`h-full ${color(ratio)}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/**
 * zx_20261007 M2：**两个数，两件事**——「派单填充」答"我给自己派了几成活"，
 * 「机器余力」答"这台机器还剩多少力"。二者会背离（我方闲但机器被别处占满时，填充低而余力也低），
 * 合并成一个数就是把两件事说成一件（旧版把它叫"忙闲"，是名实不符）。
 */
function LoadBars({ env }: { env: NodeEnvView | null }) {
  const slots = slotFillView(env);
  const cap = capacityView(env);
  return (
    <div className="flex items-center gap-3 sm:gap-4 flex-wrap">
      <Bar label="机器槽位" text={slots.label} ratio={slots.ratio} color={fillColor} />
      <Bar label="机器余力" text={cap.label} ratio={cap.ratio} color={capacityColor} />
    </div>
  );
}

/** 耗时 → 人话。`null` 一律 `—`——两时刻缺一即**不知道**，不补 0 冒充"瞬时完成"（承 `node-call-log.ts` 注释）。 */
function formatDuration(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} 分 ${Math.round((ms % 60_000) / 1000)} 秒`;
}

/** 结果的"一句话"取自**一处真源** `lib/result-brief.ts`（markdown 产出物去壳取正文首段，见其注记）。 */

/**
 * zx_20261011 M9（追加批）: **请求载荷**的"一句话"——优先 `prompt`（接收侧建本地任务读的就是它，
 * 单源），退到整份 JSON（有界截断）。台账行靠它答"这一单派/派来的是什么"。
 */
function requestBrief(payload: Record<string, unknown> | null): string {
  if (!payload) return '';
  if (typeof payload.prompt === 'string' && payload.prompt.trim()) return payload.prompt.trim();
  try { const s = JSON.stringify(payload); return s === '{}' ? '' : s; } catch { return ''; }
}

/** 回传结果里的本地任务终态（`completed`/`paused`…）——与摘要并排，让"执行方那句话"有所属（M9）。 */
function resultTaskStatus(result: Record<string, unknown> | null): string {
  return result && typeof result.taskStatus === 'string' ? result.taskStatus : '';
}

function CallRecordRow({ rec }: { rec: NodeCallRecord }) {
  const tone = rec.status === 'done' ? 'bg-ok-soft text-ok'
    : rec.status === 'error' ? 'bg-bad-soft text-bad'
      : rec.status === 'cancelled' ? 'bg-paper text-ink-soft' : 'bg-warn-soft text-warn';
  const brief = resultBrief(rec.result);
  const asked = requestBrief(rec.requestPayload);
  const taskStatus = resultTaskStatus(rec.result);
  return (
    <Section padded={false} className="p-3">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-soft">{rec.category || '未分类'}</span>
        <span className={`text-micro px-1.5 py-0.5 rounded ${tone}`}>{CALL_STATUS_LABEL[rec.status]}</span>
        <span className="text-mini text-ink-mute font-mono" title="请求方（AI 终端）key 前缀">{rec.requesterKeyPrefix || '—'}</span>
        <span className="text-mini text-ink-mute ml-auto">耗时 {formatDuration(rec.durationMs)}</span>
      </div>
      <div className="mt-1 flex items-center gap-3 flex-wrap text-micro text-ink-mute">
        <span>到场 {formatDbTime(rec.receivedAt) || '—'}</span>
        {rec.completedAt && <span>收口 {formatDbTime(rec.completedAt)}</span>}
        <span className="font-mono text-mini text-ink-mute">{rec.requestId.slice(0, 8)}</span>
      </div>
      {asked && (
        <div className="mt-1.5 text-xs text-ink-soft whitespace-pre-wrap break-words line-clamp-2">
          <span className="text-micro text-ink-mute mr-1">请求内容</span>{asked}
        </div>
      )}
      {brief && (
        <div className="mt-1 text-xs text-ink-soft whitespace-pre-wrap break-words line-clamp-3">
          <span className="text-micro text-ink-mute mr-1">执行结果{taskStatus ? `（任务 ${taskStatus}）` : ''}</span>{brief}
        </div>
      )}
    </Section>
  );
}

/**
 * zx_20261011_1 M4（双向澄清）: **待答问题块**——B 端（执行方）提问后，派活方在此作答。
 *   可选按钮（B 端给的 `options`）一按即填；自由作答亦可。作答 ⇒ `nodes:answer-question` ⇒ `onDone` 复取台账。
 *   只在该单**当前在问**（`questionStatus==='asked'`）时出现——答完即隐（答案转而显示在行尾「我已作答」）。
 */
function QuestionBlock({ rec, onDone }: { rec: NodeDispatchRecord; onDone: () => void }) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const q = rec.question;
  if (!q) return null;
  async function answer() {
    const a = draft.trim();
    if (!a) return;
    setBusy(true); setErr('');
    try {
      const r = await nodesApi.answerQuestion(rec.requestId, a);
      if (r.ok) { onDone(); } else { setErr(r.note || '作答失败'); }
    } catch (e) { setErr((e as Error)?.message || String(e)); }
    finally { setBusy(false); }
  }
  return (
    <div className="mt-2 rounded border border-warn/30 bg-warn-soft px-2 py-1.5">
      <div className="text-micro text-warn mb-0.5">执行方提问（待你作答）</div>
      <div className="text-xs text-ink whitespace-pre-wrap break-words">{q.question}</div>
      {q.options && q.options.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {q.options.map(o => (
            <button key={o} onClick={() => setDraft(o)} className="text-micro px-1.5 py-0.5 border border-warn/30 text-warn rounded hover:bg-warn-soft">{o}</button>
          ))}
        </div>
      )}
      <div className="mt-1.5 flex items-center gap-2">
        <input value={draft} onChange={e => setDraft(e.target.value)} placeholder="作答…"
          className="flex-1 min-w-[10rem] px-2 py-1 border rounded text-xs" />
        <button onClick={() => void answer()} disabled={busy || !draft.trim()}
          className="text-xs px-2 py-1 bg-warn text-paper rounded hover:bg-warn disabled:opacity-50">
          {busy ? '提交中…' : '作答'}
        </button>
      </div>
      {err && <p className="mt-1 text-mini text-bad">{err}</p>}
    </div>
  );
}

/** zx_20261011 M4: 一条**出站**记录行（与入站 `CallRecordRow` 对照：这里多一个「目标节点」）。 */
/**
 * zx_20261030_1 M2「见」：**这一单走到哪了**——只印三项真数，不编百分比。
 *
 *   · 有 `total`（历史估时）⇒「第 3/8 步」；
 *   · 无 `total` ⇒「已进行 4 分钟」（由**派出时刻**算，不拿 `step` 当分母）；
 *   · 无 `progress`（对端旧版本 / 尚未开始）⇒「对方未上报进度」——**不退化成 0%**。
 * `note` 是"最近一步做了什么"（事件在步末发），文案写「最近一步」，不写「正在」。
 */
function DispatchProgressLine({ rec }: { rec: NodeDispatchRecord }) {
  const p = rec.progress;
  if (!p) {
    return <p className="mt-1.5 text-micro text-ink-mute">对方未上报进度（对端为旧版本，或尚未走到第一步）。</p>;
  }
  const started = Date.parse(rec.dispatchedAt);
  const elapsedMs = Number.isFinite(started) ? Math.max(0, Date.now() - started) : null;
  const head = p.total != null
    ? `第 ${Math.min(p.step, p.total)}/${p.total} 步${p.step > p.total ? '（已超出估时）' : ''}`
    : `已进行 ${formatDuration(elapsedMs)}`;
  return (
    <div className="mt-1.5 flex items-start gap-1.5 text-mini text-warn">
      <span className="inline-block w-1.5 h-1.5 rounded-full bg-warn mt-1.5 animate-pulse shrink-0" />
      <span className="break-all">
        {head}
        {p.note ? <span className="text-ink-mute"> · 最近一步：{p.note}</span> : null}
        <span className="text-ink-mute"> · 更新于 {formatDbTime(p.at) || p.at}</span>
      </span>
    </div>
  );
}

function DispatchRow({ rec, nameOf, onDone }: { rec: NodeDispatchRecord; nameOf: (id: string) => string; onDone: () => void }) {
  const [stopBusy, setStopBusy] = useState(false);
  const [stopNote, setStopNote] = useState('');
  const tone = rec.status === 'done' ? 'bg-ok-soft text-ok'
    : rec.status === 'error' ? 'bg-bad-soft text-bad'
      : rec.status === 'cancelled' ? 'bg-paper text-ink-soft' : 'bg-warn-soft text-warn';
  const brief = resultBrief(rec.result);
  const asked = requestBrief(rec.requestPayload);
  const taskStatus = resultTaskStatus(rec.result);
  const target = rec.targetNodeId ? (nameOf(rec.targetNodeId) || rec.targetNodeId.slice(0, 8)) : '待分配';

  // zx_20261030_1 M3「止」: 叫停。回来的 `status` 即真实处置——已停 ⇒ 台账刷新成「已停止」；
  //   仍在跑 ⇒ 只说"已请求"，**不谎称已停**（旧版对端不读叫停位，会照常跑完并按真实结局回传）。
  async function onStop() {
    setStopBusy(true); setStopNote('');
    try {
      const r = await nodesApi.cancelDispatch(rec.requestId);
      if (!r.ok) { setStopNote(r.note === 'not-enrolled' ? '本机尚未入网，无法叫停。' : `叫停失败：${r.note || '未知原因'}`); return; }
      if (r.request?.status === 'cancelled') {
        setStopNote('已停止。');
        onDone();
      } else {
        setStopNote('已请求停止——对端将在下一步检查点真停并回传「已停止」。若对端版本较旧（不认叫停位），这单会照常跑完并按真实结局回传。');
      }
    } catch (e) { setStopNote((e as Error)?.message || String(e)); }
    finally { setStopBusy(false); }
  }
  return (
    <Section padded={false} className="p-3">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-soft">{rec.category || '未分类'}</span>
        <span className={`text-micro px-1.5 py-0.5 rounded ${tone}`}>{DISPATCH_STATUS_LABEL[rec.status]}</span>
        {rec.questionStatus === 'asked' && rec.status === 'pending' && <span className="text-micro px-1.5 py-0.5 rounded bg-warn-soft text-warn">待作答</span>}
        <span className="text-mini text-ink-mute">→ {target}</span>
        <span className="text-mini text-ink-mute ml-auto">耗时 {formatDuration(rec.durationMs)}</span>
      </div>
      <div className="mt-1 flex items-center gap-3 flex-wrap text-micro text-ink-mute">
        <span>派出 {formatDbTime(rec.dispatchedAt) || '—'}</span>
        {rec.resultAt && <span>收口 {formatDbTime(rec.resultAt)}</span>}
        <span className="font-mono text-mini text-ink-mute">{rec.requestId.slice(0, 8)}</span>
      </div>
      {/* zx_20261104_3 M2：每一次派单都答得出「为什么派给它」（ANS 择机理由原样转述）。 */}
      <div className="mt-1 text-micro text-ink-mute break-words">
        <span className="text-ink-mute mr-1">派单理由</span>{selectionReasonOf(rec.selection)}
      </div>
      {/* M2：未收口才谈得上"进行中"——收口后由结果行说话。 */}
      {rec.status === 'pending' && <DispatchProgressLine rec={rec} />}
      {/* M3：未收口才有"停"可言——终态件不再提供死动作。 */}
      {rec.status === 'pending' && (
        <div className="mt-1.5 flex items-start gap-2 flex-wrap">
          <button onClick={() => void onStop()} disabled={stopBusy}
            className="text-micro px-2 py-0.5 border border-bad/30 text-bad rounded hover:bg-bad-soft disabled:opacity-50 shrink-0">
            {stopBusy ? '叫停中…' : '停止'}
          </button>
          {stopNote && <span className="text-micro text-ink-mute break-all">{stopNote}</span>}
        </div>
      )}
      {asked && (
        <div className="mt-1.5 text-xs text-ink-soft whitespace-pre-wrap break-words line-clamp-2">
          <span className="text-micro text-ink-mute mr-1">派单内容</span>{asked}
        </div>
      )}
      {/* M4: 执行方的一问（在问时给作答框；答过则只留答案痕迹）。 */}
      {/* zx_20261011_2 D10（名实·终态不可复活）: 只有**仍在等答**（行还 `pending`）才给作答框与「待作答」徽标。
          已终态（done/error）却仍带提问者，是"执行方未获作答即自行决断收口"——ANS `/answer` 现已挡住对终态件的
          作答（D10 闸），故此处**不再提供死动作**，只如实说明这一问已过期。旧版（M1）承诺"作答后会重跑"
          是一条**已被堵死**的路（作答只会被 400 拒绝），名实不符。 */}
      {rec.questionStatus === 'asked' && rec.status !== 'pending' && (
        <p className="mt-1.5 text-micro text-warn">
          本单已收口（{DISPATCH_STATUS_LABEL[rec.status]}）——未获作答即收口
          {rec.status === 'cancelled'
            ? '：已叫停，这一问不再作答（该提问已过期）。'
            : '：执行方已就这一问自行决断（该提问已过期，不能再作答）。'}
        </p>
      )}
      {rec.questionStatus === 'asked' && rec.status === 'pending' && <QuestionBlock rec={rec} onDone={onDone} />}
      {rec.answer && (
        <div className="mt-1 text-xs text-ink-soft whitespace-pre-wrap break-words">
          <span className="text-micro text-ink-mute mr-1">我已作答</span>{rec.answer.answer}
        </div>
      )}
      {brief && (
        <div className="mt-1 text-xs text-ink-soft whitespace-pre-wrap break-words line-clamp-3">
          <span className="text-micro text-ink-mute mr-1">{rec.status === 'cancelled' ? '叫停记录' : '执行方回传'}{taskStatus ? `（任务 ${taskStatus}）` : ''}</span>{brief}
        </div>
      )}
    </Section>
  );
}

/**
 * zx_20261011 M4（知行合一）: **派活卡**——把旧声明"暂不支持跨机派发"兑现成一个动作。
 *   类目（可派活词表 `NODE_CARD_DISPATCH_CATEGORIES`——`presence` 不可派活，不列出；缺省 `project_task`）×
 *   目标（**自动** / 从"可派单 ∧ 卡含该类目"的他机里选——与 ANS 侧同源判据先收窄候选）×
 *   描述（落 `payload.prompt`；接收侧 `node-request-runner.ts` 据此建本地任务）。
 *   结果**如实上屏**：未入网 ⇒ 明确说"先入网"；其余失败原样给原因（不粉饰）。
 */
function DispatchCard({ candidates, onDone }: { candidates: AnsNode[]; onDone: () => void }) {
  const [category, setCategory] = useState<NodeCardCategory>('project_task');
  const [target, setTarget] = useState<string>('');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [ok, setOk] = useState(false);

  // 目标候选随类目收窄；换类目后原目标可能不再合格 ⇒ 清空它（不留"看着选中、ANS 却不认"的假目标）。
  const targets = candidates.filter(n => nodeCategories(n).includes(category));
  useEffect(() => {
    setTarget(prev => (prev && !targets.some(n => n.node_id === prev) ? '' : prev));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category]);

  async function onDispatch() {
    setBusy(true); setNote('');
    try {
      const r = await nodesApi.dispatch({
        category,
        ...(prompt.trim() ? { payload: { prompt: prompt.trim() } } : {}),
        ...(target ? { targetNodeId: target } : {}),
      });
      if (r.ok) {
        setOk(true);
        setNote(`已派出（目标 ${target || r.targetNodeId || '待 ANS 分配'}；状态 ${r.status}）。结果会在下方台账中回填。`);
        onDone();
      } else {
        setOk(false);
        setNote(r.note === 'not-enrolled' ? '本机尚未入网——请先加入协同网络，才能派活。' : `派发失败：${r.note}`);
      }
    } catch (e) { setOk(false); setNote((e as Error)?.message || String(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="mb-5 rounded-control border border-accent/25 bg-accent-soft/50 px-4 py-3">
      <div className="text-sm font-medium text-accent mb-2 inline-flex items-center gap-1.5"><Send className="w-4 h-4" />派活</div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-mini text-ink-soft inline-flex items-center gap-1">类目
          <select value={category} onChange={e => setCategory(e.target.value as NodeCardCategory)} className="px-1.5 py-0.5 border rounded text-xs bg-surface">
            {NODE_CARD_DISPATCH_CATEGORIES.map(c => <option key={c} value={c}>{NODE_CARD_CATEGORY_LABEL[c]}</option>)}
          </select>
        </label>
        <label className="text-mini text-ink-soft inline-flex items-center gap-1">目标
          <select value={target} onChange={e => setTarget(e.target.value)} className="px-1.5 py-0.5 border rounded text-xs bg-surface">
            <option value="">自动（按负载/权重选）</option>
            {targets.map(n => <option key={n.node_id} value={n.node_id}>{n.name || n.node_id.slice(0, 8)}</option>)}
          </select>
        </label>
        <button onClick={() => void onDispatch()} disabled={busy}
          className="inline-flex items-center gap-1 text-xs px-3 py-1 bg-accent text-paper rounded hover:bg-accent/90 disabled:opacity-50">
          <Send className="w-3 h-3" />{busy ? '派发中…' : '派发'}
        </button>
      </div>
      <textarea value={prompt} onChange={e => setPrompt(e.target.value)} rows={2}
        placeholder="任务描述（可留空）——接收方据此建一件本地任务"
        className="mt-2 w-full px-2 py-1 border rounded text-xs resize-y" />
      {targets.length === 0 && (
        <p className="mt-1 text-micro text-warn">
          当前无他机可派「{NODE_CARD_CATEGORY_LABEL[category]}」类的活（可派他机须：参与协同 ∧ 非观察者 ∧ 在线，且卡含该类目）；选「自动」时若此刻无人可派，ANS 会先挂起待有节点上线。
        </p>
      )}
      {note && <p className={`mt-2 text-xs ${ok ? 'text-ok' : 'text-bad'}`}>{note}</p>}
      <p className="mt-1 text-micro text-ink-mute">派发方须为本网节点（对等派发）——未入网时此卡会如实拒绝。</p>
    </div>
  );
}

/**
 * zx_20261011 M4: **我派出去的活**（出站台账）。与入站"AI 终端调用记录"对照（两个方向各一本账）。
 *   非终态者由本组件**有界轮询** `nodes.dispatch-result` 读回（终态落地 emit `node.request_result` ⇒
 *   `liveTypes` 触发本查询重取；有界：~200s 后自停，不无限轮询拖住面板）。
 */
function DispatchLedger({ nameOf }: { nameOf: (id: string) => string }) {
  const q = useLiveQuery(async () => nodesApi.dispatches(), [], {
    // M4：四类事件皆触发重取——派出/收口之外，B 端提问 / 本机作答也要让台账(与待答块)即时上屏。
    liveTypes: ['node.request_dispatched', 'node.request_result', 'node.request_question', 'node.request_answered'],
    debounceMs: 700,
  });
  const records = q.data?.records ?? [];
  const pendingKey = records.filter(r => r.status === 'pending').map(r => r.requestId).join(',');

  /**
   * S6（方案 §4.3.4「每迁一处，删一处 setInterval，不并存」）：
   * 原「只要台账行还是 pending 就每 5s 读回一次」改为订阅 `nodes` 键
   * （`node.request_result` / `node.request_completed` 都归 `node.presence` 类）。
   * 语义保留：行离开 `pending` ⇒ `pendingKey` 变空 ⇒ 不再读（旧实现"行离开 pending 本身即止"）。
   */
  const pendingIds = pendingKey ? pendingKey.split(',') : [];
  useAppEvent('nodes', () => {
    if (pendingIds.length === 0) return;
    void Promise.allSettled(pendingIds.map((id) => nodesApi.dispatchResult(id))).then(() => q.reload());
  }, pendingIds.length > 0);

  return (
    <div className="mt-6 pt-5 border-t border-line">
      {/* zx_20261115_2 M5：main 缺省只取最近 50 条——标题如实写窗口，不把 limit 说成全部；
          从未读成功时也不把「0 条」当成事实。 */}
      <p className="text-mini font-semibold text-ink-mute uppercase tracking-wider mb-1.5">
        我派出去的活（{q.error && q.data == null ? '读取失败' : `最近 ${records.length} 条，上限 50`}）
      </p>
      {q.error && (
        <div className="mb-2">
          <LoadFailure what="「我派出去的活」" reason={q.error} onRetry={() => void q.reload()} busy={q.loading} />
        </div>
      )}
      {records.length === 0
        ? (q.error ? null : <p className="text-xs text-ink-mute py-3">尚无派出记录——用上方「派活」发出第一单后在此留痕（派出/读回收口各一条）。</p>)
        : <div className="space-y-2">{records.map(r => <DispatchRow key={r.requestId} rec={r} nameOf={nameOf} onDone={() => void q.reload()} />)}</div>}
    </div>
  );
}

const ADVICE_CONFIDENCE_LABEL: Record<RoleAdvice['confidence'], string> = { low: '低', medium: '中', high: '高' };

/**
 * zx_20261108_1 B2：**角色建议**小块——只摆建议与理由；采纳须用户点击并二次确认（不自动改）。
 * 建议与当前角色一致时只作说明（不摆一个点了也没变化的按钮）。
 */
function RoleAdviceCard({ advice, currentRole, editable, busy, onAdopt }: {
  advice: RoleAdvice;
  currentRole: NodeRole;
  editable: boolean;
  busy: boolean;
  onAdopt: (role: SuggestedRole) => void;
}) {
  const same = advice.suggested === currentRole;
  return (
    <div className="mt-1.5 rounded border border-dashed border-line bg-paper/60 px-2 py-1.5 text-mini text-ink-soft">
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="font-medium">角色建议：{NODE_ROLE_LABEL[advice.suggested]}</span>
        <span className="text-ink-mute">（置信 {ADVICE_CONFIDENCE_LABEL[advice.confidence]}）</span>
        <span className="text-ink-mute">{same ? '· 与当前角色一致' : '· 仅供参考，不会自动改'}</span>
      </div>
      <ul className="mt-0.5 list-disc pl-4 text-ink-mute space-y-0.5">
        {advice.reasons.map((r, i) => <li key={`${i}-${r}`}>{r}</li>)}
      </ul>
      {!same && editable && (
        <button onClick={() => onAdopt(advice.suggested)} disabled={busy}
          className="mt-1 inline-flex items-center gap-1 text-mini px-2 py-0.5 border border-accent/30 text-accent rounded hover:bg-accent-soft disabled:opacity-50">
          <Check className="w-3 h-3" />采纳为{NODE_ROLE_LABEL[advice.suggested]}
        </button>
      )}
    </div>
  );
}

function NodeRow({ node, local, localRole, localNodeId, nowMs, reliability, onSaved, onRemove }: { node: AnsNode; local: boolean; localRole: NodeRole | null; localNodeId: string | null; nowMs: number; reliability: { successRate: number; avgLatencyMs: number | null; samples: number } | null; onSaved: () => void; onRemove?: () => void }) {
  const env = readNodeEnv(node);
  const online = isNodeOnline(node.last_seen_at, nowMs);
  // zx_20261115_2 M5：徽标与派活下拉同一个判据（此前徽标不含在线 ⇒ 同一词两套意思）。
  const canDispatch = canDispatchNow(node, nowMs);
  // zx_20261219_1 S3：设置区「当前生效」预览——只经共享判据派生（含具体不可派原因）。
  const dispatchState = nodeDispatchState(node, nowMs);
  // zx_20261017_1 批四: 可否改档的唯一判据（本机行恒可编；他机须本机 primary/observer）——不在此内联。
  const editable = canEditNode(localRole, node, localNodeId);
  const [role, setRole] = useState<NodeRole>(node.role);
  const [weight, setWeight] = useState(String(node.weight));
  const [participate, setParticipate] = useState(node.participate);
  // zx_20261011 M8（追加批）: 节点名——此前无写口（派活目标下拉只显 name，两台同名即无法分辨）。
  const [name, setName] = useState(node.name);
  // zx_20261115_1 M4：「接活」与「派活」是两个方向，分开控制。仅本机行可改（对端无从知晓）。
  // zx_20261115_2 M5：初值**只是占位**（失败安全=关）——是否可信由 `participateOutKnown` 说；
  //   没读到当前值时既不显示"允许"，保存时也不写（旧版按"允许"显示，保存把"开"真写回去了）。
  const [participateOut, setParticipateOut] = useState(false);
  const [participateOutKnown, setParticipateOutKnown] = useState(false);
  // 本机行的首读从"读取中"起算——不让默认值先被当成"未读到"闪一下；他机行不读它。
  const [participateOutBusy, setParticipateOutBusy] = useState(local);
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  // zx_20261218_14 S5 → zx_20261219_1 S3：本机值守方式（`node.relay_confirm_mode` off/accept/full）。
  //   视图词表由 main `node-relay-approval.ts` 经 `nodes:getRelayConfirm` 的 `views` 下发——本页不写第二份字面量表。
  const [relayMode, setRelayMode] = useState<RelayConfirmMode>('off');
  const [relayViews, setRelayViews] = useState<RelayConfirmModeView[]>([]);
  const [relayBusy, setRelayBusy] = useState(false);
  useEffect(() => {
    if (!local) return;
    let alive = true;
    nodesApi.getRelayConfirm()
      .then((r) => { if (alive) { setRelayMode(r.mode); setRelayViews(Array.isArray(r.views) ? r.views : []); } })
      .catch(() => { /* 读不到保持 off 占位（保存前不会写）；视图区如实显示读取中/不可用 */ });
    return () => { alive = false; };
  }, [local]);
  async function changeRelayMode(mode: RelayConfirmMode) {
    setRelayMode(mode); setRelayBusy(true); setSaveErr(null);
    try {
      await nodesApi.setRelayConfirm(mode);
    } catch (e) {
      setSaveErr((e as Error)?.message || '保存失败');
      try { const r = await nodesApi.getRelayConfirm(); setRelayMode(r.mode); if (Array.isArray(r.views)) setRelayViews(r.views); } catch { /* 回读失败保持原值 */ }
    } finally { setRelayBusy(false); }
  }

  // zx_20261108_1 B2：四源余力 + 瓶颈 + 可靠性画像 ⇒ 角色建议（纯函数，只建议）。
  const advice = suggestNodeRole({
    online,
    currentRole: node.role,
    weight: node.weight,
    capacityFreeRatio: env?.capacity_free_ratio ?? null,
    bottleneck: env?.capacity_basis?.bottleneck ?? null,
    freeSlots: env?.free_slots ?? null,
    reliability,
  });

  // 台账刷新后回填（保存成功 → 复取 → 值一致；他处改动 → 这里跟手）。
  useEffect(() => { setRole(node.role); setWeight(String(node.weight)); setParticipate(node.participate); setName(node.name); }, [node.role, node.weight, node.participate, node.name]);
  // 本机行才读"是否允许派给别人"（他机行不显示这个开关）。
  // zx_20261115_2 M5：读不到 ⇒ 保持**未知**（不显示"允许"，保存时也不写）——旧注释那句
  //   "读不到按允许显示，保存时会以真值覆盖"是错的：保存写的就是那个假的"开"。
  useEffect(() => {
    if (!local) return;
    let alive = true;
    setParticipateOutBusy(true);
    nodesApi.getParticipateOut()
      .then((r) => { if (alive) { setParticipateOut(r.enabled); setParticipateOutKnown(true); } })
      .catch(() => { if (alive) setParticipateOutKnown(false); })
      .finally(() => { if (alive) setParticipateOutBusy(false); });
    return () => { alive = false; };
  }, [local]);

  /** 重读"允许派给他人"：返回真值；读不到返回 `null`（未知——调用方不得写回）。 */
  async function readParticipateOut(): Promise<boolean | null> {
    setParticipateOutBusy(true);
    try {
      const r = await nodesApi.getParticipateOut();
      setParticipateOut(r.enabled);
      setParticipateOutKnown(true);
      return r.enabled;
    } catch {
      setParticipateOutKnown(false);
      return null;
    } finally { setParticipateOutBusy(false); }
  }

  async function save() {
    setSaving(true); setSaveErr(null);
    try {
      // zx_20261219_1 S3：权重先做 0–10 前端校验（非法不发 PATCH，行内报因）。
      const parsedWeight = parseNodeWeightInput(weight);
      if (!parsedWeight.ok) {
        setSaveErr(parsedWeight.reason);
        return;
      }
      // 名字留空即**不改名**（不把空串 PATCH 上去把台账名清掉）——其余三键恒发。
      const patch = { role, weight: parsedWeight.value, participate, ...(name.trim() ? { name: name.trim() } : {}) };
      await nodesApi.update(node.node_id, patch);
      // 本机行另存"派出去"开关（本地设置，不入 ANS）。
      // 未读到当前值 ⇒ 保存前先重取；仍读不到就**不写**（绝不把未知当"开"写回）。
      if (local) {
        const value = participateOutKnown ? participateOut : await readParticipateOut();
        if (value != null) await nodesApi.setParticipateOut(value);
      }
      onSaved();
    } catch (e) {
      setSaveErr((e as Error)?.message || '保存失败');
    } finally { setSaving(false); }
  }

  /** zx_20261108_1 B2：采纳建议**只改角色**（走既有 `nodes:update`）——须用户二次确认，无自动路径。 */
  async function adoptRole(suggested: SuggestedRole) {
    const label = NODE_ROLE_LABEL[suggested];
    if (!(await confirmDialog({ title: `把「${node.name || node.node_id.slice(0, 8)}」的角色改为${label}`, confirmText: '改角色', body: '只改角色，不动权重与参与开关；以 ANS 台账为准。' }))) return;
    setSaving(true); setSaveErr(null);
    try {
      await nodesApi.update(node.node_id, { role: suggested });
      setRole(suggested);
      onSaved();
    } catch (e) {
      setSaveErr((e as Error)?.message || '采纳失败');
    } finally { setSaving(false); }
  }

  return (
    <div className={`rounded-control border p-3 ${local ? 'bg-accent-soft/40 border-accent/25' : 'bg-surface'}`}>
      <div className="flex items-center gap-2 flex-wrap">
        <Network className={`w-4 h-4 ${local ? 'text-accent' : 'text-ink-mute'}`} />
        <span className="font-medium text-sm text-ink">{node.name || node.node_id}</span>
        {local && <span className="text-micro px-1.5 py-0.5 rounded bg-accent text-paper">本机</span>}
        <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-soft">{NODE_ROLE_LABEL[node.role]}</span>
        <span className="text-micro text-ink-mute tnum">权重 {node.weight}</span>
        {/* zx_20261115_2 M5：与派活下拉同一个判据——离线机不再被写成「可派单」。 */}
        <span className={`text-micro px-1.5 py-0.5 rounded ${canDispatch ? 'bg-ok-soft text-ok' : 'bg-paper text-ink-mute'}`} title="按当前节点档位与在线状态实时派生">{dispatchState.label}</span>
        <OnlineDot online={online} />
        <span className="text-mini text-ink-mute ml-auto tnum">心跳 {seenAgo(node.last_seen_at, nowMs)}</span>
      </div>
      <div className="mt-1.5"><EnvLine env={env} /></div>
      <BacklogLine node={node} />
      <CardLine node={node} />
      <div className="mt-1.5 flex items-center gap-3 flex-wrap">
        <LoadBars env={env} />
        {/* M3：快照时刻**带"距今多久"**——只显绝对时刻时，"20 分钟前的旧数据"与"刚报的"看着一样。
            超 `NODE_OFFLINE_SEC` 转红，让"陈"自己说话（阈值由共享真源 `isSnapshotStale` 定，不在此抄数）。 */}
        {env?.collected_at && (
          <span className={`text-micro ${isSnapshotStale(env.collected_at, nowMs) ? 'text-bad font-medium' : 'text-ink-mute'}`}>
            {isSnapshotStale(env.collected_at, nowMs) ? '数据陈旧' : '快照'} {formatDbTime(env.collected_at)} · {snapshotAgo(env.collected_at, nowMs)}
          </span>
        )}
      </div>
      <ClassLoadStrip env={env} />
      {/* M3：断网期间的快照——"这段数据是陈的"必须上屏（此前落库即沉默）。 */}
      {env?.stale_since && (
        <div className="mt-1 text-micro text-warn">
          数据陈旧：自 {formatDbTime(env.stale_since)} 起未再更新（上报恢复后自动清除）
        </div>
      )}
      {/* zx_20261108_1 B2：一屏回答"它该当什么角色"——只建议；采纳走既有改档口（见 `adoptRole`）。 */}
      <RoleAdviceCard advice={advice} currentRole={node.role} editable={editable} busy={saving} onAdopt={(r) => void adoptRole(r)} />
      {editable ? (
        <div className={`mt-2 pt-2 border-t space-y-2 ${local ? 'border-accent/15' : 'border-line'}`}>
          {/* ── 节点档位 · 同步到协同网络（存 ANS 台账） ─────────────────── */}
          <div>
            <p className="text-mini font-semibold text-ink-soft">节点档位 <span className="font-normal text-ink-mute">· 同步到协同网络</span></p>
            <div className="mt-1 flex items-end gap-3 flex-wrap">
              <label className="text-mini text-ink-mute flex flex-col gap-0.5">名称
                <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder="节点名（留空即不改）"
                  className="w-40 px-1.5 py-0.5 border rounded text-xs" />
              </label>
              <label className="text-mini text-ink-mute flex flex-col gap-0.5">角色
                <select value={role} onChange={e => setRole(e.target.value as NodeRole)} className="px-1.5 py-0.5 border rounded text-xs bg-surface">
                  {NODE_ROLES.map(r => <option key={r} value={r}>{NODE_ROLE_LABEL[r]}</option>)}
                </select>
              </label>
              <label className="text-mini text-ink-mute flex flex-col gap-0.5">权重（0–10）
                <input type="number" step="0.1" min="0" max="10" value={weight} onChange={e => setWeight(e.target.value)} className="w-20 px-1.5 py-0.5 border rounded text-xs" />
              </label>
              <label className="text-mini text-ink-mute inline-flex items-center gap-1 pb-1" title="关掉后这台机器不再接收别人派来的活（存 ANS 台账）">
                <input type="checkbox" checked={participate} onChange={e => setParticipate(e.target.checked)} />接收派单（接收其他工蚁派来的任务）
              </label>
              <button onClick={save} disabled={saving} className="inline-flex items-center gap-1 text-mini px-2 py-0.5 bg-accent text-paper rounded hover:bg-accent/90 disabled:opacity-50">
                <Check className="w-3 h-3" />{saving ? '保存中…' : '保存节点设置'}
              </button>
            </div>
            <p className="mt-1 text-micro text-ink-mute">{NODE_ROLE_DESC[role]}</p>
            <p className="mt-0.5 text-micro text-ink-mute">权重 0 = 不参与协同；1–10 越高越优先接单。当前生效：<span className={dispatchState.dispatchable ? 'text-ok' : 'text-ink-soft'}>{dispatchState.label}</span></p>
          </div>

          {/* ── 本机协同设置 · 只在本机生效（即时保存） ─────────────────── */}
          {local && (<>
            <hr className="my-2 border-0 border-t border-line" />
            <div className="pt-1 space-y-1.5">
              <p className="text-mini font-semibold text-ink-soft">本机协同设置 <span className="font-normal text-ink-mute">· 只在本机生效</span></p>
              <div className="flex items-center gap-3 flex-wrap">
                {participateOutKnown ? (
                  <label className="text-mini text-ink-mute inline-flex items-center gap-1" title="关掉后这台机器把自己的活也只在本机跑，不派给其他工蚁（本地设置）">
                    <input type="checkbox" checked={participateOut} onChange={e => setParticipateOut(e.target.checked)} />允许派给他人（把本机任务派给其他工蚁；随「保存节点设置」写入）
                  </label>
                ) : (
                  // 读不到当前值 ⇒ 如实说"未读到"，不摆一个看似"已允许"的勾；保存前会先重取，仍读不到就不写。
                  <span className="text-mini text-warn inline-flex items-center gap-1" title="本地设置读不到 ⇒ 本次保存不会改动这一项">
                    允许派给他人：{participateOutBusy ? '读取中…' : '未读到当前值'}
                    {!participateOutBusy && (
                      <button type="button" onClick={() => void readParticipateOut()} disabled={participateOutBusy}
                        className="px-1.5 py-0.5 border border-warn/30 rounded hover:bg-warn-soft disabled:opacity-50">
                        重试读取
                      </button>
                    )}
                  </span>
                )}
              </div>
              <div>
                <p className="text-mini text-ink-mute">值守方式 <span className="text-micro">（跨机派来的任务如何确认；选择即保存；读不到时仅显示读取中，不写入）</span></p>
                {relayViews.length > 0 ? (
                  <div className="mt-1 grid grid-cols-1 gap-1.5" role="radiogroup" aria-label="值守方式">
                    {relayViews.map(v => (
                      <label key={v.value}
                        className={`flex items-start gap-2 rounded-control border px-2 py-1.5 cursor-pointer ${relayMode === v.value ? 'border-accent/40 bg-surface' : 'border-line bg-paper/60 hover:bg-paper'}`}>
                        <input type="radio" name={`relay-mode-${node.node_id}`} value={v.value}
                          checked={relayMode === v.value} disabled={relayBusy}
                          onChange={() => void changeRelayMode(v.value)} className="mt-0.5" />
                        <span className="min-w-0">
                          <span className="text-mini font-medium text-ink">{v.label}</span>
                          <span className="text-micro text-ink-mute"> · {v.summary}</span>
                          <span className="block text-micro text-ink-mute">{v.description}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1 text-micro text-ink-mute">值守方式读取中…</p>
                )}
                <p className="mt-1 text-micro text-ink-mute">企业场景：主节点派单；有人值守节点先由本机管理员确认；无人值守节点直接接单执行，需要拍板时问派单方。</p>
              </div>
            </div>
          </>)}
          {saveErr && <p className="text-mini text-bad">{saveErr}</p>}
          <p className="text-micro text-ink-mute">
            {local ? '「节点档位」改本机名称与档位（存 ANS，供派单选目标）；「本机协同设置」只影响本机。' : '改的是对端节点的名称与档位（存 ANS，立即影响派单选目标）。'}
          </p>
        </div>
      ) : !local ? (
        // zx_20261017_1 批四: 只读不是"坏了"——如实说明是哪一道闸，并给出唯一可行动作。
        <div className="mt-2 pt-2 border-t border-line">
          <p className="text-micro text-ink-mute">{NODE_ROLE_DESC[node.role]}</p>
          <p className="mt-1 text-micro text-ink-mute">只读：本机是工作节点（只接不分），不能改他机档位。把本机角色改为主节点或观察者后即可编辑他机。</p>
        </div>
      ) : null}
      {/* zx_20261011_3（老子·知止）: **只删他机 ∧ 离线**——本机行不删（删自己=退出协同网络）、在线行不删
          （对方仍在网，删了下一拍即回）。判据**一处**（`canRemovePeer`），此处不内联第二份。 */}
      {!local && canRemovePeer(local, online) && onRemove ? (
        <div className="mt-2 pt-2 border-t border-line flex items-center gap-2 flex-wrap">
          <button onClick={onRemove}
            className="inline-flex items-center gap-1 text-mini px-2 py-0.5 border border-bad/30 text-bad rounded hover:bg-bad-soft">
            <Trash2 className="w-3 h-3" />移出网络
          </button>
          <span className="text-micro text-ink-mute">离线节点——移出即从台账删除并吊销其 key</span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * zx_20261010_1 M4（维特根斯坦·意义即使用）: **入职卡**——把此前那句"若已配 `node.enrollment_token`…"的
 *   **空话**（那个键没有任何操作能写）补成**可操作的门**。两条路任选其一：
 *     - **粘贴令牌**：文本框 + 「注册」（`nodes.enroll(token)`）；
 *     - **一键申请**：用本机既有 ANS 凭据向 ANS 签一枚令牌（`nodes.requestToken()`）并**紧接注册**。
 *   结果**如实上屏**（成功 ⇒ 本机行即将出现；失败 ⇒ 原样显示原因，并保留另一条路）。
 *   仅在本机**未入网**（`enrollState.enrolled === false`）时出现——已入网即换被动提示（见下）。
 */
function EnrollCard({ hasToken, initialName, reason, onDone }: { hasToken: boolean; initialName: string; reason?: NodeEnrollmentReason | null; onDone: () => void }) {
  const [token, setToken] = useState('');
  // zx_20261011 M8（追加批）: 入网时可**就地取名**（否则两实例同机默认同名 hostname，台账无从分辨）。
  //   预填本机当前名（`enroll-state.name`，异步到达后回填——用户未动过输入框时才会被覆盖）。
  const [name, setName] = useState(initialName);
  const [nameTouched, setNameTouched] = useState(false);
  const [busy, setBusy] = useState<null | 'input' | 'apply'>(null);
  const [note, setNote] = useState('');
  const [ok, setOk] = useState(false);

  useEffect(() => { if (!nameTouched) setName(initialName); }, [initialName, nameTouched]);

  /** 走 `nodes:enroll`（可带令牌/名字，也可不带——令牌不带则用本地已存的那枚）。返回是否入网成功。 */
  async function enrollWith(t?: string): Promise<boolean> {
    const r = await nodesApi.enroll(t, name.trim() || undefined);
    if (r.enrolled) {
      setOk(true);
      setNote(r.started
        ? '已入网，心跳/中转已启动——本机行即将出现在台账中。'
        : '已入网，但心跳/中转未能在本次起得来（重开桌面即会补起）。');
      onDone();
      return true;
    }
    setOk(false);
    setNote(r.note || '注册未成功。');
    return false;
  }

  async function onInput() {
    const t = token.trim();
    if (!t && !hasToken) { setOk(false); setNote('请先粘贴一枚注册令牌，或用「一键申请」。'); return; }
    setBusy('input'); setNote('');
    try { await enrollWith(t || undefined); }
    catch (e) { setOk(false); setNote((e as Error)?.message || String(e)); }
    finally { setBusy(null); }
  }

  async function onApply() {
    setBusy('apply'); setNote('');
    try {
      const r = await nodesApi.requestToken();
      if (!r.ok) { setOk(false); setNote(r.note || '申请令牌失败——可改用「粘贴令牌」这条路。'); return; }
      await enrollWith(); // 令牌已写回 settings，紧接注册（不带参 ⇒ 用刚存的那枚）
    } catch (e) { setOk(false); setNote((e as Error)?.message || String(e)); }
    finally { setBusy(null); }
  }

  const canRegister = busy === null && (token.trim().length > 0 || hasToken);
  return (
    <div className="mb-5 rounded-control border border-accent/25 bg-accent-soft px-4 py-3">
      <div className="text-sm font-medium text-accent mb-1">加入本 ANS 的协同网络</div>
      <p className="text-xs text-accent mb-3">
        本机尚未登记到 ANS 节点台账。两种方式任选其一：<b>粘贴</b>一枚注册令牌，或用本机 ANS 凭据<b>一键申请</b>一枚。
      </p>
      {/* zx_20261012：如实说清**为何**判未入网——凭据仍占位时，本机手里的 key 并非注册所得（判据增②）。 */}
      {reason === 'placeholder-credential' && (
        <p className="text-xs text-accent mb-3">
          本机 ANS 凭据仍是内置占位（<b>非注册所得</b>），故不计为协同网络一员。
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text" value={token} onChange={e => setToken(e.target.value)}
          placeholder="粘贴注册令牌（enr-…）" disabled={busy !== null}
          className="flex-1 min-w-[16rem] px-2 py-1 border rounded text-xs"
        />
        <input
          type="text" value={name} onChange={e => { setName(e.target.value); setNameTouched(true); }}
          placeholder="节点名（同机多实例时用来分辨）" disabled={busy !== null}
          className="w-48 px-2 py-1 border rounded text-xs"
        />
        <button onClick={() => void onInput()} disabled={!canRegister}
          className="text-xs px-3 py-1 bg-accent text-paper rounded hover:bg-accent/90 disabled:opacity-50">
          {busy === 'input' ? '注册中…' : hasToken && !token.trim() ? '用已存令牌注册' : '注册'}
        </button>
        <button onClick={() => void onApply()} disabled={busy !== null}
          className="text-xs px-3 py-1 border border-accent text-accent rounded hover:bg-accent-soft disabled:opacity-50">
          {busy === 'apply' ? '申请中…' : '一键申请'}
        </button>
      </div>
      {note && <p className={`mt-2 text-xs ${ok ? 'text-ok' : 'text-bad'}`}>{note}</p>}
    </div>
  );
}

/** 留痕结果的徽标色/人话（三态一处——`ok`/`denied`/`error`；未知值如实回原样）。 */
function callResultTone(result: string): string {
  return result === 'ok' ? 'bg-ok-soft text-ok'
    : result === 'denied' ? 'bg-warn-soft text-warn'
      : result === 'error' ? 'bg-bad-soft text-bad' : 'bg-paper text-ink-soft';
}
function callResultLabel(result: string): string {
  return result === 'ok' ? '成功' : result === 'denied' ? '被拒' : result === 'error' ? '执行失败' : (result || '—');
}

/** 留痕行里的"朝哪儿使的劲"——`{name|deviceId} · {action}`（有哪样给哪样，不补空）。 */
function callTargetBrief(args: Record<string, unknown>): string {
  const name = typeof args.name === 'string' ? args.name : (typeof args.deviceId === 'string' ? args.deviceId : '');
  const action = typeof args.action === 'string' ? args.action : '';
  return [name, action].filter(Boolean).join(' · ');
}

/**
 * zx_20261014_4 批三（道德经·善闭无关楗而不可开 / 罗尔斯·无知之幕 / 管子·度量衡）: **「门」区块**——
 *   外部 AI 终端接入的**人侧**：开关 → 待审批（显名 + 短码 + 勾能力）→ 已授权（可**吊销**）→ 调用留痕。
 *   ⚠ **凭据不经用户手**：这里只让用户"点同意/不同意"，明文只从门端点**直发**终端（罗尔斯·无知之幕）。
 *   ⚠ 授权闸**缺省给意图、不给原始动作**（zx_20261018_1 D-2）：`intent_control` 默认勾选，
 *     `device_control` 默认不勾——要让终端直发原始动作，用户须**显式**勾；"不勾任何一项"仍是合法选择。
 *   ⚠ **被拒也上屏**：留痕表里 `denied` 行照样列出（`reason` 记判据档位，不写"失败"两个字了事）。
 */
/** 授权到期如实上屏：`null` = 长期（显式设定），过期则标红并说明须重新批准。 */
function GrantExpiry({ at }: { at: string | null }) {
  if (!at) return <span>授权有效期 长期</span>;
  const d = parseDbTime(at);
  const expired = !!d && d.getTime() < Date.now();
  return (
    <span className={expired ? 'text-bad' : undefined}>
      授权至 {formatDbTime(at)}{expired ? '（已过期，需重新批准）' : ''}
    </span>
  );
}

type GrantDevice = { id: string; name: string; room: string; kind_class: string; authorized: boolean; controllable: boolean };

function grantSummary(g: TerminalGrant): string {
  const scope = g.scope.mode === 'all'
    ? '全部已授权设备'
    : `已选 ${g.scope.devices.length} 台设备${g.scope.rooms.length ? ` / ${g.scope.rooms.length} 个房间` : ''}${g.scope.kinds.length ? ` / ${g.scope.kinds.join('、')}` : ''}`;
  const rate = [
    g.rate.perMinute ? `${g.rate.perMinute}/分` : '',
    g.rate.perHour ? `${g.rate.perHour}/时` : '',
    g.rate.perDay ? `${g.rate.perDay}/天` : '',
  ].filter(Boolean).join(' · ') || '不限频';
  return `范围：${scope}；频率：${rate}；联动：${g.linkageAllowed ? '允许' : '不允许'}`;
}

/** zx_20261121_2 M3：授权边界编辑器（全部/按设备/按房间/按品类 + 频率 + 联动）。 */
function TerminalGrantSection({ terminalId, grant, devices, onSaved }: {
  terminalId: string;
  grant: TerminalGrant;
  devices: GrantDevice[];
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState<'all' | 'selected'>(grant.scope.mode);
  const [devIds, setDevIds] = useState<string[]>(grant.scope.devices);
  const [rooms, setRooms] = useState(grant.scope.rooms.join('，'));
  const [kinds, setKinds] = useState(grant.scope.kinds.join('，'));
  const [perMinute, setPerMinute] = useState(String(grant.rate.perMinute ?? ''));
  const [perHour, setPerHour] = useState(String(grant.rate.perHour ?? ''));
  const [perDay, setPerDay] = useState(String(grant.rate.perDay ?? ''));
  const [linkage, setLinkage] = useState(grant.linkageAllowed);

  async function save(): Promise<void> {
    setBusy(true); setErr('');
    try {
      const next: TerminalGrant = {
        scope: {
          mode,
          devices: mode === 'selected' ? devIds : [],
          rooms: mode === 'selected' ? rooms.split(/[，,]/).map(s => s.trim()).filter(Boolean) : [],
          kinds: mode === 'selected' ? kinds.split(/[，,]/).map(s => s.trim()).filter(Boolean) : [],
        },
        rate: {
          ...(perMinute.trim() ? { perMinute: Number(perMinute) } : {}),
          ...(perHour.trim() ? { perHour: Number(perHour) } : {}),
          ...(perDay.trim() ? { perDay: Number(perDay) } : {}),
        },
        linkageAllowed: linkage,
      };
      await externalApi.grantUpdate(terminalId, next);
      setOpen(false);
      onSaved();
    } catch (e) { setErr((e as Error)?.message || String(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="mt-1">
      <div className="flex items-center gap-2 flex-wrap text-micro text-ink-mute">
        <span>{grantSummary(grant)}</span>
        <button type="button" onClick={() => setOpen(v => !v)} className="text-accent hover:underline">{open ? '收起边界' : '改授权边界'}</button>
      </div>
      {open && (
        <div className="mt-1.5 rounded border border-line bg-paper p-2 space-y-1.5">
          <div className="flex items-center gap-3 text-mini">
            <label className="inline-flex items-center gap-1"><input type="radio" checked={mode === 'all'} onChange={() => setMode('all')} />全部已授权设备</label>
            <label className="inline-flex items-center gap-1"><input type="radio" checked={mode === 'selected'} onChange={() => setMode('selected')} />按范围选择</label>
          </div>
          {mode === 'selected' && (
            <>
              <div className="max-h-28 overflow-y-auto rounded border border-line bg-surface p-1.5 space-y-0.5">
                {devices.length === 0 && <p className="text-micro text-ink-mute">台账暂无设备（发现并授权后可选）。</p>}
                {devices.map(d => (
                  <label key={d.id} className="flex items-center gap-1.5 text-mini text-ink-soft">
                    <input type="checkbox" checked={devIds.includes(d.id)} onChange={e => setDevIds(prev => e.target.checked ? [...prev, d.id] : prev.filter(x => x !== d.id))} />
                    {d.name}{d.room ? `（${d.room}）` : ''} <span className="text-ink-mute">{d.kind_class}</span>
                    {!d.authorized && <span className="text-warn">未授权</span>}
                  </label>
                ))}
              </div>
              <div className="flex items-center gap-2 text-mini">
                <label className="text-ink-mute shrink-0">房间</label>
                <input value={rooms} onChange={e => setRooms(e.target.value)} placeholder="客厅，卧室（逗号分隔）" className="flex-1 border rounded px-1.5 py-0.5 text-mini" />
              </div>
              <div className="flex items-center gap-2 text-mini">
                <label className="text-ink-mute shrink-0">品类</label>
                <input value={kinds} onChange={e => setKinds(e.target.value)} placeholder="light，cover（逗号分隔）" className="flex-1 border rounded px-1.5 py-0.5 text-mini" />
              </div>
            </>
          )}
          <div className="flex items-center gap-2 flex-wrap text-mini">
            <label className="text-ink-mute">频率</label>
            <input value={perMinute} onChange={e => setPerMinute(e.target.value)} placeholder="每分钟" className="w-16 border rounded px-1.5 py-0.5 text-mini" />
            <input value={perHour} onChange={e => setPerHour(e.target.value)} placeholder="每小时" className="w-16 border rounded px-1.5 py-0.5 text-mini" />
            <input value={perDay} onChange={e => setPerDay(e.target.value)} placeholder="每天" className="w-16 border rounded px-1.5 py-0.5 text-mini" />
            <span className="text-ink-mute">空/0 = 不限</span>
          </div>
          <label className="inline-flex items-center gap-1 text-mini text-ink-soft">
            <input type="checkbox" checked={linkage} onChange={e => setLinkage(e.target.checked)} />
            允许联动（多步/多设备意图）
          </label>
          {err && <p className="text-micro text-bad">{err}</p>}
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void save()} disabled={busy} className="text-mini px-2.5 py-0.5 bg-ok text-paper rounded hover:bg-ok disabled:opacity-50">{busy ? '保存中…' : '保存边界'}</button>
            <button type="button" onClick={() => setOpen(false)} disabled={busy} className="text-mini px-2.5 py-0.5 border rounded text-ink-soft hover:bg-surface">取消</button>
          </div>
        </div>
      )}
    </div>
  );
}

function DoorCard() {
  // zx_20261018_2 批六：main 侧在开关/新待批/批准/拒绝/吊销后发 `external.status_changed`，
  //   每次门内调用落账后发 `external.call_recorded`——三块数据各自订阅即刷，不再等 5s 轮询。
  const st = useLiveQuery(async () => externalApi.status(), [], { debounceMs: 500, liveTypes: ['external.status_changed'] });
  const list = useLiveQuery(async () => externalApi.list(), [], { debounceMs: 500, liveTypes: ['external.status_changed'] });
  const calls = useLiveQuery(async () => externalApi.listCalls(50), [], { debounceMs: 500, liveTypes: ['external.call_recorded'] });
  // zx_20261023_5 批四：局域网里**看见的**终端（30 秒无广播即散）。
  // zx_20261029_2 M4：浏览**常驻**（随入站门起停），本页只读——不再由 `lanList` 首调兼任开关。
  const lan = useLiveQuery(async () => externalApi.lanList(), [], {
    debounceMs: 500,
    liveTypes: ['external.lan_changed', 'external.status_changed'],
  });
  // 常驻发现的实况（运行中 / 未运行的原因）——门一开就随门而起，不依赖本页是否打开。
  const browse = useLiveQuery(async () => externalApi.lanStatus(), [], {
    debounceMs: 500,
    liveTypes: ['external.lan_changed', 'external.status_changed'],
  });
  // zx_20261106_3 B7：通用 AI 终端发现（A2A 门牌）——手工地址探测 + 局域网有界扫描。
  //   发现 ≠ 授权：列表只在内存、10 分钟未再见即散；点「接入」才走既有配对账。
  const discovery = useLiveQuery(async () => externalApi.agentList(), [], {
    debounceMs: 500,
    liveTypes: ['external.lan_changed', 'external.status_changed'],
  });
  const [probeAddr, setProbeAddr] = useState('');
  // zx_20261130_2 S7（M3）「问」：按需拉卡的最近一次结果（null = 还没问过）。
  const [capResult, setCapResult] = useState<NodeProbeResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [discoveryNote, setDiscoveryNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [toggling, setToggling] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  // 勾选态按 `pairingId` 记——一批待批里逐条各勾各的（新来一条不会串味；已处理的条目的勾选自然失效）。
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  // zx_20261201_3 C2：批量签发（每行「名称,形制」；各端各拿各的核对码）。
  const [batchText, setBatchText] = useState('');
  const [batchOut, setBatchOut] = useState<Array<{ name: string; pairingId: string; pairCode: string; kind: string }> | null>(null);
  // zx_20261115_2 M5：门是**次级**——默认折叠，先让工蚁节点占首屏；有待批时标题旁带一个数，折叠也不漏看。
  const [open, setOpen] = useState(false);

  const status = st.data;
  const pending = list.data?.pending ?? [];
  const terminals = list.data?.terminals ?? [];
  const caps = list.data?.capabilities ?? [];
  // 勾选框初值由 main 一处真源下发（与 IM 审批同一份 `DEFAULT_TERMINAL_CAPABILITIES`）。
  const defaults = list.data?.defaultCapabilities ?? [];
  // zx_20261201_3 C2：按形制取勾选初值（手机含 task_request、眼镜不含 device_control；老端 other 回全局缺省）。
  const kindDefault = (kind: string) =>
    list.data?.kinds?.find((k) => k.id === kind)?.defaultCapabilities ?? defaults;
  const records = calls.data?.calls ?? [];
  const approved = terminals.filter(t => t.status === 'approved');
  const lanItems = lan.data?.items ?? [];
  const discoveryItems = discovery.data?.items ?? [];

  const reloadAll = () => { void st.reload(); void list.reload(); void calls.reload(); void lan.reload(); void browse.reload(); void discovery.reload(); };
  const capLabel = (id: string) => caps.find(c => c.id === id)?.label ?? id;
  const termName = (id: string) => terminals.find(t => t.id === id)?.name || id.slice(0, 8);

  // **有界兜底**（zx_20261018_2 批六 → S6 改造）：
  //   事件已覆盖开关/新待批/调用落账，故常态不需要自开时钟；门关且无待批 ⇒ 不订阅（没有东西会变，不空转）。
  //   S6（方案 §4.3.4「每迁一处，删一处 setInterval，不并存」）：原先 5s/30s 两档 `setInterval` 已删——
  //     快路径 = `nodes` / `devices` 两个键的事件；
  //     最终一致 = 全局唯一 60s 兜底（`useAppEventRefresher`，待接入列表 30s 过期也是它顺手收起）。
  const shouldPoll = status?.running === true || pending.length > 0 || lanItems.length > 0 || discoveryItems.length > 0;
  useAppEvents(['nodes', 'devices'], reloadAll, shouldPoll);
  useAppEventRefresher(reloadAll);

  async function toggle(on: boolean) {
    setToggling(true); setNote(null);
    try {
      const r = await externalApi.setInbound(on);
      setNote({ ok: r.running === on, text: r.detail });
    } catch (e) { setNote({ ok: false, text: (e as Error)?.message || String(e) }); }
    finally { setToggling(false); reloadAll(); }
  }

  // `fn` 可回一句**下一步人话**（如局域网接入后的核对码）；不回则用通用「已处理。」。
  async function act(key: string, fn: () => Promise<unknown>) {
    setBusyId(key); setNote(null);
    try { const msg = await fn(); setNote({ ok: true, text: typeof msg === 'string' ? msg : '已处理。' }); }
    catch (e) { setNote({ ok: false, text: (e as Error)?.message || String(e) }); }
    finally { setBusyId(null); reloadAll(); }
  }

  // zx_20261201_3 C2：批量签发——每行「名称,形制」；空行忽略；形制留空 ⇒ other。
  async function batchCreate() {
    const ends = batchText.split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
      const [name, kind] = line.split(/[,，]/).map((s) => s.trim());
      return { name, ...(kind ? { kind } : {}) };
    });
    if (ends.length === 0) { setNote({ ok: false, text: '每行写一个「名称,形制」，至少一行。' }); return; }
    setBusyId('batch'); setNote(null); setBatchOut(null);
    try {
      const r = await externalApi.batchRequest(ends);
      setBatchOut(r.ends);
      setNote({ ok: true, text: `已签发 ${r.ends.length} 个端；请在各自屏幕上核对短码后分别批准。` });
    } catch (e) { setNote({ ok: false, text: (e as Error)?.message || String(e) }); }
    finally { setBusyId(null); reloadAll(); }
  }

  // 重签的下一步对用户有用（「等终端下次轮询」），故不用 `act` 的通用「已处理。」盖掉 main 回的那句话。
  async function reissue(t: { id: string; name: string }) {
    setBusyId(t.id); setNote(null);
    try {
      const r = await externalApi.reissue(t.id);
      setNote({ ok: true, text: `${t.name || '该终端'}：${r.message || '旧凭据已作废；新凭据将在终端下次轮询时送达。'}` });
    } catch (e) { setNote({ ok: false, text: (e as Error)?.message || String(e) }); }
    finally { setBusyId(null); reloadAll(); }
  }

  // B7：手工探测一个地址——**发现 ≠ 授权**，命中只进待接入列表，不建配对、不给凭据。
  async function probe() {
    const a = probeAddr.trim();
    if (!a) return;
    setDiscoveryNote(null);
    try {
      const r = await externalApi.agentProbe(a);
      setDiscoveryNote({ ok: true, text: `发现了「${r.agent.name}」——门牌 ${r.agent.cardUrl}，已加入下方待接入列表。` });
      setProbeAddr('');
    } catch (e) { setDiscoveryNote({ ok: false, text: (e as Error)?.message || String(e) }); }
    finally { reloadAll(); }
  }

  // zx_20261130_2 S7（M3）「问一下」：对同一地址做**一次**只读拉卡（main 侧 5 分钟缓存，不轮询）。
  //   失败如实显示 reason（不显示空壳卡）；结果**不是授权**，不改变配对状态。
  // zx_20261217_4 S2「免手填」：台账里有 `reach_addr` 的节点走集群卡逐节点行的「按需拉卡」（免手填）；
  //   这里的手填输入框**保留作兜底**（台账查不到地址的节点仍可手填一次）。
  async function askCapability() {
    const a = probeAddr.trim();
    if (!a) return;
    setCapResult(null);
    try {
      const r = await nodesApi.probeCapability(a);
      setCapResult(r);
    } catch (e) {
      setCapResult({ ok: false, reason: (e as Error)?.message || String(e) });
    }
  }

  // B7：局域网 `_a2a._tcp` 有界扫描（仅私网、4 秒窗口、最多探 8 个目标）。
  async function scanA2A() {
    setScanning(true); setDiscoveryNote(null);
    try {
      const r = await externalApi.agentScan();
      setDiscoveryNote({
        ok: r.found > 0,
        text: r.found > 0
          ? `局域网 A2A 扫描：找到 ${r.found} 个门牌（探测了 ${r.targets} 个地址）。`
          : `局域网 A2A 扫描：没有找到可接入的门牌（探测了 ${r.targets} 个地址${r.error ? `；${r.error}` : ''}）。`,
      });
    } catch (e) { setDiscoveryNote({ ok: false, text: (e as Error)?.message || String(e) }); }
    finally { setScanning(false); reloadAll(); }
  }

  // B7：把发现项转为**待批申请**（走既有配对账）——核对码要与对方屏幕上的一致才批准。
  async function requestAgent(item: DiscoveredAgent) {
    setBusyId(item.id); setNote(null);
    try {
      const r = await externalApi.agentRequest(item.id);
      const mode = r.negotiation.mode === 'intent'
        ? '意图优先（intent/resolve → intent/execute）'
        : '原始调用（invoke）';
      setNote({ ok: true, text: `已转为待批申请——核对码 ${r.pairCode}（与「${item.name}」屏幕上显示的 6 位码比对后，在下方点「同意」）。协商：${mode}。` });
    } catch (e) { setNote({ ok: false, text: (e as Error)?.message || String(e) }); }
    finally { setBusyId(null); reloadAll(); }
  }

  return (
    <div className="mb-5 rounded-control border border-line-strong bg-paper/60 px-4 py-3">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="text-sm font-medium text-ink inline-flex items-center gap-1.5"><DoorOpen className="w-4 h-4" />门 · 外部 AI 终端接入</div>
        {!open && pending.length > 0 && (
          <span className="text-micro px-1.5 py-0.5 rounded bg-warn-soft text-warn">待审批 {pending.length}</span>
        )}
        <button type="button" onClick={() => setOpen(v => !v)} className="ml-auto text-mini text-accent hover:underline">
          {open ? '收起' : `展开（待批 ${pending.length} · 已授权 ${approved.length}）`}
        </button>
        <label className="inline-flex items-center gap-1.5 text-xs text-ink-soft">
          <input type="checkbox" checked={status?.enabled ?? false} disabled={toggling || !status}
            onChange={e => void toggle(e.target.checked)} />
          {toggling ? '切换中…' : (status?.enabled ? '已开' : '关闭')}
        </label>
      </div>
      {/* `enabled`（用户意图）与 `running`（真在监听）**分开如实说**——锁定时不被误说成"已开"。 */}
      <p className="mt-1 text-mini text-ink-soft">{status ? status.detail : '读不到门的实况（IPC 未就绪）…'}</p>
      {open && (<>
      {/* zx_20261029_2 M4：常驻发现的实况——未运行时把原因如实说出（门未开 / Team 未解锁 / 起不来）。 */}
      <p className="mt-0.5 text-micro text-ink-mute">
        {browse.data ? `常驻发现：${browse.data.running ? '运行中' : '未运行'} — ${browse.data.detail}` : '常驻发现：读取中…'}
      </p>
      <p className="mt-1 text-micro text-ink-mute">
        开门后，局域网内的 AI 终端可发现本机并申请配对。批准后它们<b>只能</b>读设备清单（<b>脱敏</b>：只给名字/类型/可做的动作，
        不给网络地址与授权态）并按名字控设备——每一次调用（<b>含被拒</b>）都在下方留痕。
      </p>
      {note && <p className={`mt-1.5 text-mini ${note.ok ? 'text-ok' : 'text-bad'}`}>{note.text}</p>}

      {/* zx_20261023_5 批四：局域网里**看见的** AI 终端——发现 ≠ 接入；点「接入」才走配对。 */}
      <div className="mt-3 pt-3 border-t border-line">
        <p className="text-mini font-semibold text-ink-mute uppercase tracking-wider mb-1.5">局域网发现的终端（{lanItems.length}）</p>
        <p className="text-micro text-ink-mute">
          {lan.data?.detail ?? '读取中…'}
          {lan.data?.running && <span className="ml-1 text-ok">· 浏览中</span>}
        </p>
        {!lan.data?.locked && lanItems.length > 0 && (
          <div className="mt-1.5 space-y-1.5">{lanItems.map(d => (
            <div key={d.id} className="rounded-control border border-accent/30 bg-accent-soft/60 px-3 py-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-medium text-sm text-ink">{d.name}</span>
                <span className="text-micro text-ink-mute font-mono">{d.address}{d.port ? `:${d.port}` : ''}</span>
                {d.version && <span className="text-micro text-ink-mute">v{d.version}</span>}
                <span className="text-micro text-ink-mute ml-auto">
                  {Math.max(0, Math.round((Date.now() - d.lastSeenMs) / 1000))} 秒前听到
                </span>
              </div>
              <div className="mt-0.5 text-micro text-ink-mute">
                能力：{d.capabilities.length ? d.capabilities.join(' / ') : '（未自述——配对后可查）'}
              </div>
              <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                <button disabled={busyId === d.id}
                  onClick={() => void act(d.id, async () => {
                    const r = await externalApi.lanRequest(d.id);
                    return `已转为待批申请——核对码 ${r.pairCode}（请与终端屏幕上显示的 6 位码比对后，在下方点「同意」）。`;
                  })}
                  className="text-mini px-2.5 py-0.5 bg-accent text-paper rounded hover:bg-accent disabled:opacity-50">
                  {busyId === d.id ? '处理中…' : '接入'}
                </button>
                <button disabled={busyId === d.id}
                  onClick={() => void act(d.id, () => externalApi.lanIgnore(d.id))}
                  className="text-mini px-2.5 py-0.5 border border-line-strong text-ink-soft rounded hover:bg-surface disabled:opacity-50">
                  忽略 24 小时
                </button>
                <span className="text-micro text-ink-mute">看见不等于授权——未批准的终端调不动任何能力。</span>
              </div>
            </div>
          ))}</div>
        )}
        {!lan.data?.locked && lanItems.length === 0 && (
          <p className="text-xs text-ink-mute py-1">暂无——局域网内广播的 AI 终端会出现在这里；30 秒无广播即消失。</p>
        )}
      </div>

      {/* zx_20261106_3 B7：通用 AI 终端发现（A2A 门牌）——手工地址探测 + 局域网有界扫描。
          发现 ≠ 授权：列表只在内存、10 分钟未再见即散；点「接入」才转成待批申请、走既有配对账。 */}
      <div className="mt-3 pt-3 border-t border-line">
        <p className="text-mini font-semibold text-ink-mute uppercase tracking-wider mb-1.5">通用 AI 终端发现（A2A · {discoveryItems.length}）</p>
        <p className="text-micro text-ink-mute">
          按标准门牌 <span className="font-mono">/.well-known/agent-card.json</span> 发现<b>通用</b> AI 终端；只探私网地址，3 秒超时、64KB 上限、不跟随跨域重定向。发现不等于授权。
        </p>
        <div className="mt-2 flex items-center gap-2 flex-wrap">
          <input value={probeAddr} onChange={e => setProbeAddr(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void probe(); }}
            placeholder="地址或 URL，如 192.168.1.20:8080"
            className="flex-1 min-w-[180px] text-xs border border-line-strong rounded px-2 py-1" />
          <button disabled={!probeAddr.trim() || scanning} onClick={() => void probe()}
            className="text-mini px-2.5 py-0.5 bg-sidebar text-sidebar-ink rounded hover:bg-sidebar disabled:opacity-50">探测</button>
          {/* zx_20261130_2 S7（M3）「问一下」：问对端**此刻**能干什么（只读；单次点击单次请求，5 分钟内复用）。 */}
          <button disabled={!probeAddr.trim()} onClick={() => void askCapability()}
            title="对同一地址问一次能力卡（main 侧 5 分钟内复用结果，不轮询）"
            className="text-mini px-2.5 py-0.5 border border-accent/40 text-accent rounded hover:bg-accent-soft disabled:opacity-50">问一下</button>
          <button disabled={scanning} onClick={() => void scanA2A()}
            className="text-mini px-2.5 py-0.5 border border-line-strong text-ink-soft rounded hover:bg-surface disabled:opacity-50">
            {scanning ? '扫描中…' : '扫描局域网 A2A'}
          </button>
        </div>
        {discoveryNote && <p className={`mt-1.5 text-mini ${discoveryNote.ok ? 'text-ok' : 'text-bad'}`}>{discoveryNote.text}</p>}
        {/* S7：按需拉卡的结果——回卡则说「能干什么」，失败如实说原因（不含空壳卡）。 */}
        {capResult && (
          capResult.ok && capResult.card ? (
            <div className="mt-1.5 rounded-control border border-accent/30 bg-accent-soft/60 px-3 py-2 text-mini">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-medium text-ink">{capResult.card.name}</span>
                {capResult.card.version && <span className="text-micro text-ink-mute">v{capResult.card.version}</span>}
                {capResult.fromCache && <span className="text-micro text-ink-mute">（5 分钟内问过，复用结果）</span>}
                <span className="text-micro text-ink-mute ml-auto font-mono">{capResult.endpoint}</span>
              </div>
              <div className="mt-0.5 text-micro text-ink-mute">
                技能：{capResult.card.skills.length ? capResult.card.skills.map(s => s.name).join(' / ') : '（未自述）'}
                {capResult.card.intents.length ? ` · 意图：${capResult.card.intents.join(' / ')}` : ''}
              </div>
              <div className="mt-0.5 text-micro text-ink-mute">这只是「能干什么」的回答，<b>不等于</b>已授权——要接入仍走下方配对。</div>
            </div>
          ) : (
            <p className="mt-1.5 text-mini text-bad">问不到能力卡：{capResult.reason ?? '原因未知'}</p>
          )
        )}
        {discovery.data?.locked && <p className="mt-1.5 text-mini text-warn">{discovery.data.detail}</p>}
        {!discovery.data?.locked && discoveryItems.length > 0 && (
          <div className="mt-1.5 space-y-1.5">{discoveryItems.map((d) => (
            <div key={d.id} className="rounded-control border border-accent/30 bg-accent-soft px-3 py-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-medium text-sm text-ink">{d.name}</span>
                <span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent">{d.source === 'mdns' ? 'mDNS' : '手工'}</span>
                <span className="text-micro text-ink-mute font-mono">{d.endpoint}</span>
                {d.card.version && <span className="text-micro text-ink-mute">v{d.card.version}</span>}
                <span className="text-micro text-ink-mute ml-auto">{Math.max(0, Math.round((Date.now() - d.lastSeenMs) / 1000))} 秒前见到</span>
              </div>
              {d.card.description && <div className="mt-0.5 text-micro text-ink-mute">{d.card.description}</div>}
              <div className="mt-0.5 text-micro text-ink-mute">
                意图：{d.card.intents.length ? d.card.intents.join(' / ') : '（未声明——接入后走 invoke 原始调用）'}
                {d.card.skills.length > 0 && <span> · 技能：{d.card.skills.map(s => s.name).join(' / ')}</span>}
              </div>
              <div className="mt-1 flex items-center gap-2 flex-wrap">
                <button disabled={busyId === d.id} onClick={() => void requestAgent(d)}
                  className="text-mini px-2.5 py-0.5 bg-accent text-paper rounded hover:bg-accent/90 disabled:opacity-50">
                  {busyId === d.id ? '处理中…' : '接入'}
                </button>
                <button disabled={busyId === d.id} onClick={() => void act(d.id, () => externalApi.agentIgnore(d.id))}
                  className="text-mini px-2.5 py-0.5 border border-line-strong text-ink-soft rounded hover:bg-surface disabled:opacity-50">忽略 24 小时</button>
                <span className="text-micro text-ink-mute">门牌 {d.cardUrl}</span>
              </div>
            </div>
          ))}</div>
        )}
        {!discovery.data?.locked && discoveryItems.length === 0 && (
          <p className="text-xs text-ink-mute py-1">暂无——输入地址探测，或扫描局域网里宣告 <span className="font-mono">_a2a._tcp</span> 的终端。10 分钟未再见即从列表消失。</p>
        )}
      </div>

      {/* zx_20261201_3 C2：批量签发——一次给同一 owner 下多端各建 pending；批准仍逐端、各拿各的凭据。 */}
      <div className="mt-3 pt-3 border-t border-line">
        <p className="text-mini font-semibold text-ink-mute uppercase tracking-wider mb-1.5">批量签发（多端）</p>
        <p className="text-xs text-ink-mute mb-1.5">
          每行一个：名称,形制（如「眼镜,glasses」「耳机,earbuds」；形制可省）。每端各拿各的核对码与凭据，不共享一把钥匙。
        </p>
        <textarea value={batchText} onChange={(e) => setBatchText(e.target.value)} rows={3}
          className="w-full rounded-control border border-line bg-surface px-2 py-1 text-sm font-mono"
          placeholder={'眼镜,glasses\n耳机,earbuds\n戒指,ring'} />
        <div className="mt-1.5 flex items-center gap-2 flex-wrap">
          <button onClick={() => void batchCreate()} disabled={busyId === 'batch'}
            className="text-xs px-3 py-1 bg-accent text-paper rounded hover:bg-accent/90 disabled:opacity-50">
            {busyId === 'batch' ? '签发中…' : '签发'}
          </button>
          <span className="text-micro text-ink-mute">形制：{(list.data?.kinds ?? []).map((k) => k.id).filter((id) => id !== 'other').join(' / ')}</span>
        </div>
        {batchOut && batchOut.length > 0 && (
          <ul className="mt-1.5 space-y-0.5 text-mini text-ink-soft">
            {batchOut.map((e) => (
              <li key={e.pairingId}><span className="text-ink">{e.name}</span> · {e.kind} · 核对码 <span className="font-mono text-warn">{e.pairCode}</span></li>
            ))}
          </ul>
        )}
      </div>

      {/* 待审批：显名 + 短码 + 勾能力。 */}
      <div className="mt-3 pt-3 border-t border-line">
        <p className="text-mini font-semibold text-ink-mute uppercase tracking-wider mb-1.5">待审批申请（{pending.length}）</p>
        {pending.length === 0
          ? <p className="text-xs text-ink-mute py-1">暂无待批申请——外部终端发起配对后会出现在这里。</p>
          : <div className="space-y-2">{pending.map(p => {
            const chosen = picked[p.id] ?? kindDefault(p.kind);
            return (
              <div key={p.id} className="rounded-control border border-warn/30 bg-warn-soft/60 p-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-sm text-ink">{p.name || '（未具名）'}</span>
                  <span className="text-mini text-ink-mute" title="端自报的形制（只影响默认权限与文案，不是放行依据）">{p.kind_label}</span>
                  {p.source === 'lan' && <span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent">局域网发现</span>}
                  {p.source === 'discovery' && <span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent">A2A 地址发现</span>}
                  <span className="text-mini text-ink-mute">核对码
                    <span className="ml-1 font-mono text-base tracking-widest text-warn">{p.pair_code}</span>
                  </span>
                  <span className="text-mini text-ink-mute ml-auto">申请于 {formatDbTime(p.created_at) || '—'}</span>
                </div>
                <div className="mt-0.5 text-micro text-ink-mute">
                  来源 {p.last_remote_addr || '未知'} · 请与终端屏幕上显示的 6 位核对码比对，一致再点「同意」
                </div>
                <div className="mt-1.5 flex items-center gap-3 flex-wrap text-mini text-ink-soft">
                  <span className="text-ink-mute">允许能力</span>
                  {caps.map(c => (
                    <label key={c.id} className="inline-flex items-center gap-1" title={`${c.note}${c.invocable ? '' : '（该能力不可经 /invoke 直调，只走意图协议）'}`}>
                      <input type="checkbox" checked={chosen.includes(c.id)}
                        onChange={e => setPicked(prev => {
                          const cur = prev[p.id] ?? defaults;
                          return { ...prev, [p.id]: e.target.checked ? [...cur, c.id] : cur.filter(x => x !== c.id) };
                        })} />
                      {c.label}
                    </label>
                  ))}
                  {chosen.length === 0 && <span className="text-micro text-ink-mute">（不勾＝只配对，不授予任何能力）</span>}
                </div>
                <ul className="mt-1 space-y-0.5 text-micro text-ink-mute list-disc list-inside">
                  {caps.map(c => <li key={c.id}><span className="text-ink-mute">{c.label}</span>：{c.note}</li>)}
                </ul>
                <div className="mt-2 flex items-center gap-2 flex-wrap">
                  <button onClick={() => void act(p.id, () => externalApi.approve(p.id, chosen))} disabled={busyId === p.id}
                    className="text-xs px-3 py-1 bg-ok text-paper rounded hover:bg-ok disabled:opacity-50">
                    {busyId === p.id ? '处理中…' : '同意'}
                  </button>
                  <button onClick={() => void act(p.id, () => externalApi.reject(p.id))} disabled={busyId === p.id}
                    className="text-xs px-3 py-1 border border-line-strong text-ink-soft rounded hover:bg-surface disabled:opacity-50">
                    拒绝
                  </button>
                  <span className="text-micro text-ink-mute">同意后凭据由本机<b>直发</b>该终端（不经你手），它随即出现在下方「已授权终端」。</span>
                </div>
                {/* 批四：**只管说**——不新增数据流、不新增按钮。人不在电脑前时，同一条申请也能在 IM 里批。 */}
                <p className="mt-1 text-micro text-ink-mute">不在电脑前？也可在 IM 里回复「同意接入 {p.pair_code}」或「拒绝接入 {p.pair_code}」。</p>
              </div>
            );
          })}</div>}
      </div>

      {/* 已授权终端（可吊销）。 */}
      <div className="mt-3 pt-3 border-t border-line">
        <p className="text-mini font-semibold text-ink-mute uppercase tracking-wider mb-1.5">已授权终端（{approved.length}）</p>
        {approved.length === 0
          ? <p className="text-xs text-ink-mute py-1">尚无已授权终端——同意一条待批申请后会出现在这里。</p>
          : <div className="space-y-2">{approved.map(t => (
            <Section padded={false} className="p-3">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-medium text-sm text-ink">{t.name || '（未具名）'}</span>
                <span className="text-mini text-ink-mute">{t.kind_label}</span>
                <span className="text-mini text-ink-mute font-mono" title="凭据 key 前缀">{t.key_prefix || '—'}</span>
                <span className={`text-micro px-1.5 py-0.5 rounded ${t.delivered ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}>
                  {t.delivered ? '凭据已送达' : '凭据未送达（终端尚未取走）'}
                </span>
                {/* 未送达才给「重新签发」：进程重启后内存凭据已失，终端轮询只会回 credentials_lost；
                    这一键让终端**重新拿到一把**（旧钥匙作废），不必吊销重走核对码。 */}
                {!t.delivered && (
                  <button onClick={() => void reissue(t)} disabled={busyId === t.id}
                    title="旧凭据立即作废，铸一把新钥匙；终端下次轮询取走（只回一次）"
                    className="inline-flex items-center gap-1 text-mini px-2 py-0.5 border border-warn/30 text-warn rounded hover:bg-warn-soft disabled:opacity-50">
                    <RotateCcw className="w-3 h-3" />{busyId === t.id ? '重签中…' : '重新签发凭据'}
                  </button>
                )}
                <button onClick={() => void act(t.id, () => externalApi.revoke(t.id))} disabled={busyId === t.id}
                  className="ml-auto inline-flex items-center gap-1 text-mini px-2 py-0.5 border border-bad/30 text-bad rounded hover:bg-bad-soft disabled:opacity-50">
                  <Trash2 className="w-3 h-3" />{busyId === t.id ? '吊销中…' : '吊销'}
                </button>
              </div>
              <div className="mt-1 flex items-center gap-3 flex-wrap text-micro text-ink-mute">
                <span>能力：{t.capabilities.length ? t.capabilities.map(capLabel).join(' / ') : '（无）'}</span>
                <span>最近活动 {t.last_seen_at ? formatDbTime(t.last_seen_at) : '从未'}</span>
                <span>来源 {t.last_remote_addr || '未知'}</span>
                <span>批准 {formatDbTime(t.approved_at) || '—'}</span>
                <GrantExpiry at={t.grant_expires_at} />
              </div>
              <TerminalGrantSection terminalId={t.id} grant={t.grant} devices={list.data?.devices ?? []} onSaved={reloadAll} />
            </Section>
          ))}</div>}
      </div>

      {/* 外部调用留痕（**含被拒**）——仿 `AuditRow`：显名 + 结果 + 时间。 */}
      <div className="mt-3 pt-3 border-t border-line">
        <p className="text-mini font-semibold text-ink-mute uppercase tracking-wider mb-1.5">外部调用留痕（{records.length}）</p>
        {records.length === 0
          ? <p className="text-xs text-ink-mute py-1">尚无调用——外部终端经门控设备后在此留痕（<b>含被拒</b>：白名单外/未获许可/执行失败各记一行）。</p>
          : <div className="space-y-1.5">{records.map((r: ExternalCallRow) => (
            <div key={r.id} className="flex items-center gap-2 flex-wrap rounded border bg-surface px-2 py-1.5 text-xs">
              <span className={`text-micro px-1.5 py-0.5 rounded ${callResultTone(r.result)}`}>{callResultLabel(r.result)}</span>
              <span className="text-ink-soft">{termName(r.terminal_id)}</span>
              <span className="text-mini text-ink-mute">{capLabel(r.capability)}</span>
              {callTargetBrief(r.args) && <span className="text-mini text-ink-mute font-mono">{callTargetBrief(r.args)}</span>}
              {r.reason && <span className="text-micro text-ink-mute font-mono" title="判据档位">{r.reason}</span>}
              <span className="text-micro text-ink-mute ml-auto">{formatDbTime(r.created_at)}</span>
            </div>
          ))}</div>}
      </div>
      </>)}
    </div>
  );
}

/**
 * zx_20261023_5 批一（毛选·集中优势兵力 / 维特根斯坦·意义即使用）: **待派任务三分组**。
 *   「可派 / 等待依赖 / 上游已死」不是三个装饰性标签——判据与真派**同一把尺**（`decideCreateDispatch`），
 *   且依赖两组按依赖态本身分类（开关没开时也看得见"在等谁/谁死了"）。
 */
function DispatchBoardCard({ board }: { board: DispatchBoardPayload }) {
  const total = board.eligible.length + board.waiting.length + board.dead.length;
  // zx_20261126_2 A3：第四组——判据说"不外派"的常态件。只展示理由，不制造待办。
  const localTotal = board.localTotal ?? 0;
  const inBook = total + localTotal;
  const groups = [
    { key: 'eligible', title: '可派', hint: '依赖已满足、符合外派条件', tone: 'bg-ok-soft text-ok border-ok/30', items: board.eligible },
    { key: 'waiting', title: '等待依赖', hint: '前置未完成——完成后自动走派发决策', tone: 'bg-warn-soft text-warn border-warn/30', items: board.waiting },
    { key: 'dead', title: '上游已死', hint: '前置已失败/归档——不会自动解锁，须人工处置', tone: 'bg-bad-soft text-bad border-bad/30', items: board.dead },
  ].filter(g => g.items.length > 0);

  return (
    <Section padded={false} className="mb-5 border-line px-4 py-3">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="text-sm font-medium text-ink inline-flex items-center gap-1.5"><GitBranch className="w-4 h-4" />待派任务 · 按依赖分组</div>
        <span className="text-micro text-ink-mute">在册 {inBook} 件（本拍扫描 pending {board.scanned} 件）</span>
      </div>
      {!board.enabled && (
        <p className="mt-1 text-mini text-ink-mute">「建单即派」未开启——「可派」组恒空；在「设置 · 多机协同编排」开启后，依赖满足的任务会自动外派。</p>
      )}
      {inBook === 0
        ? <p className="mt-1 text-xs text-ink-mute">暂无待派任务——新建任务且依赖（若有）已满足时，会出现在这里。</p>
        : (
          <div className="mt-2 space-y-2">
            {groups.map(g => (
              <div key={g.key}>
                <p className="text-mini text-ink-mute mb-1">{g.title}（{g.items.length}）<span className="text-ink-mute"> · {g.hint}</span></p>
                <div className="space-y-1">
                  {g.items.map(it => (
                    <div key={it.taskId} className="flex items-center gap-2 text-xs">
                      <span className={`shrink-0 px-1.5 py-0.5 rounded border ${g.tone}`}>{g.title}</span>
                      <span className="truncate text-ink-soft" title={it.taskId}>{it.title || it.taskId.slice(0, 8)}</span>
                      <span className="text-ink-mute shrink-0">{it.projectName || it.projectId.slice(0, 8)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {localTotal > 0 && (
              <div>
                <p className="text-mini text-ink-mute mb-1">留在本机（{localTotal}）<span className="text-ink-mute"> · 判据说此刻不外派——逐条给出第一个不满足项；这是常态，不是错误</span></p>
                <div className="space-y-1">
                  {board.local.map(it => (
                    <div key={it.taskId} className="flex items-center gap-2 text-xs flex-wrap">
                      <span className="shrink-0 px-1.5 py-0.5 rounded border border-line bg-paper text-ink-soft">{it.label}</span>
                      <span className="truncate text-ink-soft" title={it.taskId}>{it.title || it.taskId.slice(0, 8)}</span>
                      <span className="text-ink-mute shrink-0">{it.projectName || it.projectId.slice(0, 8)}</span>
                    </div>
                  ))}
                  {localTotal > board.local.length && (
                    <p className="text-mini text-ink-mute">另有 {localTotal - board.local.length} 件未列出（只计数，不刷屏）。</p>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
    </Section>
  );
}

/** 0–1 → 百分比；`null` 如实 `—`（不知道不伪造成 0%）。 */
function pct(v: number | null): string {
  return v == null ? '—' : `${Math.round(v * 100)}%`;
}

/** 耗时毫秒 → 人话；`null` 如实 `—`。 */
function latencyText(ms: number | null): string {
  if (ms == null) return '—';
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function ClusterStat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="rounded-control bg-paper px-3 py-2">
      <div className={`text-lg font-semibold leading-tight ${tone ?? 'text-ink'}`}>{value}</div>
      <div className="text-mini text-ink-mute">{label}</div>
    </div>
  );
}

/**
 * zx_20261217_4 S2「免手填」：无台账地址时「按需拉卡」按钮禁用的**原因**（禁用也要说清为什么 + 下一步）。
 * 开关名照抄设置页（『共享私网可达地址』），不另起一个说法。
 */
const NO_PROBE_ADDR_REASON = '该节点未共享地址——在设置里开启『共享私网可达地址』或在对方桌面端开启';

/** 逐节点一行（集群卡展开后）——只放上屏用得到的数，不知道的一律 `—`。 */
function ClusterNodeRow({ n, probeBusy, probeResult, onProbe }: {
  n: ClusterNode;
  /** zx_20261217_4 S2「免手填」：本行按需拉卡的忙碌态 / 最近结果（由 ClusterCard 持状态——谁问的显示在谁那一行）。 */
  probeBusy: boolean;
  probeResult: NodeProbeResult | null;
  onProbe: () => void;
}) {
  const caps = n.capabilities.map(c => NODE_CARD_CATEGORY_LABEL[c]).join(' / ') || '未上报能力';
  // zx_20261217_4 S2「免手填」：按需拉卡只对**在线且有 reach_addr 的他机**可点（地址取自台账同一份载荷；
  //   本机不探测自己）。无地址 ⇒ 按钮禁用并写明原因（不猜地址、不试默认端口）。
  const canProbe = !n.local && n.online && !!n.reachAddr;
  return (
    <div className={`text-xs px-2 py-1.5 rounded ${n.local ? 'bg-accent-soft/60' : 'bg-paper'}`}>
      <div className="flex items-center gap-2 flex-wrap">
        <span className={`w-2 h-2 rounded-full shrink-0 ${n.online ? 'bg-ok' : 'bg-line-strong'}`} />
        <span className="font-medium text-ink truncate max-w-[14rem]" title={n.name}>{n.name}</span>
        {n.local && <span className="text-micro px-1 rounded bg-accent-soft text-accent">本机</span>}
        <span className="text-ink-mute">{NODE_ROLE_LABEL[n.role]}{n.tier ? ` · ${TIER_LABEL[n.tier]}` : ''}{n.relayConfirmMode ? ` · ${NODE_RELAY_CONFIRM_LABEL[n.relayConfirmMode]}` : ''}</span>
        {!n.online && <span className="text-ink-mute">离线</span>}
        {n.atCapacity && <span className="text-warn font-medium">满载</span>}
      </div>
      <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-mini text-ink-mute">
        <span>{n.online ? '在线' : '离线'} · 槽位 {n.freeSlots ?? '—'} · 运行 {n.running ?? '—'} · 排队 {n.queued}</span>
        <span>CPU {n.cpu != null ? `${n.cpu}%` : '—'} · 内存 {pct(n.mem)} · 磁盘 {pct(n.disk)}</span>
        {/* zx_20261115_2 M5：样本窗口写明——集群成功率取最近 200 条，与出站台账的 50 条上限不是同一本账。 */}
        <span title="按最近 200 条派单样本计算">成功率 {pct(n.successRate)}（最近 200 条）· 延迟 {latencyText(n.latency)}</span>
        <span className="text-ink-mute">节点能力卡（ANS 台账）：{caps}</span>
      </div>
      {/* zx_20261217_4 S2「免手填」：台账地址直接上屏 + 一键按需拉卡（免手填；手填输入框仍留作兜底）。 */}
      <div className="mt-1 flex items-center gap-2 flex-wrap text-mini">
        <span className="text-ink-mute">
          可达地址：{n.reachAddr ? <span className="font-mono text-ink-soft">{n.reachAddr}</span> : '未共享'}
        </span>
        {!n.local && (
          <>
            <button type="button" disabled={!canProbe || probeBusy} onClick={onProbe}
              title={canProbe ? '按台账地址问一次该节点此刻的 A2A 门牌（只读；5 分钟内复用结果，不轮询；节点能力卡以上方 ANS 台账为准）' : NO_PROBE_ADDR_REASON}
              className="text-mini px-2 py-0.5 border border-accent/40 text-accent rounded hover:bg-accent-soft disabled:opacity-50">
              {probeBusy ? '拉卡中…' : '按需拉卡'}
            </button>
            {!n.online && <span className="text-ink-mute">离线——不在线不拉卡</span>}
            {n.online && !n.reachAddr && <span className="text-ink-mute">{NO_PROBE_ADDR_REASON}</span>}
          </>
        )}
      </div>
      {/* 结果：回卡说「能干什么」，失败如实说原因（不含空壳卡）；只读——不等于已授权。 */}
      {probeResult && (probeResult.ok && probeResult.card ? (
        <div className="mt-1 rounded bg-accent-soft/50 px-2 py-1 text-mini">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-medium text-ink">{probeResult.card.name}</span>
            {probeResult.card.version && <span className="text-micro text-ink-mute">v{probeResult.card.version}</span>}
            {probeResult.fromCache && <span className="text-micro text-ink-mute">（5 分钟内问过，复用结果）</span>}
            <span className="text-micro text-ink-mute ml-auto font-mono">{probeResult.endpoint}</span>
          </div>
          <div className="mt-0.5 text-micro text-ink-mute">A2A 门牌（按需探测，不是节点能力卡）：{probeResult.endpoint}</div>
          <div className="mt-0.5 text-micro text-ink-mute">
            技能：{probeResult.card.skills.length ? probeResult.card.skills.map(s => s.name).join(' / ') : '（未自述）'}
            {probeResult.card.intents.length ? ` · 意图：${probeResult.card.intents.join(' / ')}` : ''}
          </div>
          <div className="mt-0.5 text-micro text-ink-mute">这只是「能干什么」的回答，<b>不等于</b>已授权——要接入仍走下方配对。</div>
        </div>
      ) : (
        <p className="mt-1 text-mini text-bad">问不到能力卡：{probeResult.reason ?? '原因未知'}</p>
      ))}
    </div>
  );
}

/**
 * zx_20261030_1 M4「认」: **集群概览卡**——一屏四数（在线 / 运行中 / 排队 / 满载）+ 瓶颈一句话，
 *   逐节点详情默认收起（米勒 7±2：先给"需要你知道的"）。数取 main 纯函数 `buildClusterView`，
 *   本组件只摆盘不另算（聚合与逐行同源，防两处各记各的）。
 */
function ClusterCard({ view }: { view: NodesClusterPayload }) {
  const [open, setOpen] = useState(false);
  // zx_20261217_4 S2「免手填」：按需拉卡——传 `nodeId`（`address` 留空），取址由 main 从**同一份**集群台账的
  //   `reach_addr` 做（`nodes:probeCapability`）；结果按 nodeId 记在发起点那一行。
  const [probeBusyId, setProbeBusyId] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Record<string, NodeProbeResult>>({});
  async function probeNode(n: ClusterNode) {
    setProbeBusyId(n.id);
    try {
      const r = await nodesApi.probeCapability('', n.id);
      setProbeResults(prev => ({ ...prev, [n.id]: r }));
    } catch (e) {
      setProbeResults(prev => ({ ...prev, [n.id]: { ok: false, reason: (e as Error)?.message || String(e) } }));
    } finally { setProbeBusyId(null); }
  }
  const t = view.totals;
  return (
    <Section padded={false} className="mb-4 border-line px-4 py-3">
      <div className="flex items-center justify-between">
        <p className="text-mini font-semibold text-ink-mute uppercase tracking-wider">集群一屏</p>
        <button type="button" onClick={() => setOpen(v => !v)} className="text-mini text-accent hover:underline">
          {open ? '收起逐节点' : `逐节点详情（${view.nodes.length}）`}
        </button>
      </div>
      <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
        <ClusterStat label="在线" value={t.online} tone={t.online > 0 ? 'text-ok' : 'text-ink-mute'} />
        <ClusterStat label="运行中" value={t.running} />
        <ClusterStat label="排队" value={t.queued} tone={t.queued > 0 ? 'text-warn' : undefined} />
        <ClusterStat label="满载" value={t.atCapacity} tone={t.atCapacity > 0 ? 'text-bad' : 'text-ink-mute'} />
      </div>
      {view.bottlenecks.length > 0 && (
        <p className="mt-2 text-xs text-warn">瓶颈：{view.bottlenecks.join('；')}</p>
      )}
      {view.error && (
        <p className="mt-1 text-xs text-bad">台账读取失败：{view.error}（下方本机计数为本地实时读）</p>
      )}
      {open && (
        <div className="mt-3 space-y-1.5 border-t border-line pt-2">
          {view.nodes.length === 0
            ? <p className="text-xs text-ink-mute py-2">还没有任何节点。</p>
            : view.nodes.map(n => (
              <ClusterNodeRow key={n.id} n={n} probeBusy={probeBusyId === n.id}
                probeResult={probeResults[n.id] ?? null} onProbe={() => void probeNode(n)} />
            ))}
        </div>
      )}
    </Section>
  );
}

export default function PeersPage() {
  const nowMs = useTick();
  // zx_20261011_3: 「移出网络」失败时的如实上屏（不清空即一直显示，成功/重试时清）。
  const [removeErr, setRemoveErr] = useState<string | null>(null);
  // zx_20261018_1 批一: 首次入网的一次性引导（Team 才问；问过即不再出现）。
  const [onboardBusy, setOnboardBusy] = useState(false);
  const [onboardErr, setOnboardErr] = useState<string | null>(null);
  // liveTypes 是**刷新触发**，不是数据源：两类事件都只让本页**重新向 ANS 取台账**——
  //   数据仍只有 ANS 一个来源（M6）。`node.heartbeat` 是必须的：心跳每 ~30s 更新 `last_seen_at`，
  //   不据此刷，本机在线点在 90s（NODE_OFFLINE_SEC）后会假性转灰。
  const q = useLiveQuery(async () => nodesApi.list(), [], {
    liveTypes: ['node.presence_changed', 'node.heartbeat'],
    debounceMs: 700,
  });
  const data = q.data;
  // M13：AI 终端**调用记录**（纯本地读 `wa_event_log` 聚合，不触网）。`liveTypes` 是刷新触发——
  //   到场/收口各一条持久化事件（M12 的 worker 发出），命中即重取本机事件投影。
  const reqs = useLiveQuery(async () => nodesApi.requests(), [], {
    liveTypes: ['node.request_received', 'node.request_completed'],
    debounceMs: 700,
  });
  const records = reqs.data?.records ?? [];
  // zx_20261010_1 M4（维特根斯坦·意义即使用）: 本机**入网态**（纯本地读，不触 ANS）——入职卡据 `enrolled`
  //   决定显不显示。与 `q` 同触发刷新：注册成功广播 `node.presence_changed`，两个查询一起复取。
  const es = useLiveQuery(async () => nodesApi.enrollState(), [], {
    liveTypes: ['node.presence_changed'],
    debounceMs: 700,
  });
  // zx_20261017_1 批三: 建单即派开关 + 最近一次自动外派（纯本地读；开关本体在「设置 · 多机协同编排」）。
  const auto = useLiveQuery(async () => nodesApi.autoDispatch(), [], {
    liveTypes: ['node.request_dispatched'],
    debounceMs: 700,
  });
  // zx_20261112_2 B1：外派策略三态切换（off / default / always）的本地忙碌与失败提示。
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoErr, setAutoErr] = useState('');
  // zx_20261120_1 M5：跨机只读代码分析（缺省开；只对「研究类 + 项目有 origin」生效）。
  const [remoteReadonly, setRemoteReadonly] = useState(true);
  useEffect(() => {
    void invoke<{ data?: Record<string, string> }>('settings:getAll')
      .then((res) => {
        const v = res?.data?.['node.remote_readonly_code'];
        setRemoteReadonly(v === undefined || v === null ? true : !(v === 'false' || v === '0'));
      })
      .catch(() => { /* 读不到按缺省（开） */ });
  }, []);
  const toggleRemoteReadonly = async (next: boolean): Promise<void> => {
    setRemoteReadonly(next); setAutoErr('');
    try { await invoke('settings:set', 'node.remote_readonly_code', next ? '1' : '0'); }
    catch (e) { setRemoteReadonly(!next); setAutoErr(`开关保存失败：${(e as Error)?.message || String(e)}`); }
  };
  const changeAutoMode = async (mode: 'off' | 'default' | 'always'): Promise<void> => {
    setAutoBusy(true); setAutoErr('');
    try {
      const r = await nodesApi.setAutoDispatchMode(mode);
      if ((r as { error?: { message?: string } }).error) setAutoErr((r as { error?: { message?: string } }).error?.message || '切换失败');
      void auto.reload();
    } catch (e) { setAutoErr((e as Error)?.message || String(e)); }
    finally { setAutoBusy(false); }
  };
  // zx_20261023_5 批一: 待派任务三分组——纯本地读；上游收口（task.completed/task.failed）与派发发生时会变，故订阅这几类。
  const board = useLiveQuery(async () => nodesApi.dispatchBoard(), [], {
    liveTypes: ['node.request_dispatched', 'node.presence_changed', 'task.completed', 'task.failed'],
    debounceMs: 700,
  });
  // zx_20261030_1 M4「认」: 集群一屏（本机 + 对端汇总）。在线/槽位随心跳变，运行/排队随任务与派发变。
  const cluster = useLiveQuery(async () => nodesApi.cluster(), [], {
    liveTypes: ['node.presence_changed', 'node.heartbeat', 'node.request_dispatched', 'node.request_result', 'task.status_changed', 'task.completed', 'task.failed'],
    debounceMs: 700,
  });
  // zx_20261005 M22（Team 档软闸）：锁定则整页只显示升级提示（导航项仍保留，见方案批六 M22）。
  const gate = data?.gate ?? null;
  const localId = data?.localNodeId ?? null;
  const localNode = data?.nodes.find(n => n.node_id === localId) ?? null;
  const others = (data?.nodes ?? []).filter(n => n.node_id !== localId);
  // zx_20261011_2 M4（名实·知行合一）: 派活候选**按能被派的判据**先收窄——参与 ∧ 非观察者 ∧ 在线。
  //   此前把 `others` 原样喂进下拉：观察者/未参与/离线的他机**照样列得出来**，选中提交才被 ANS 拒
  //   （E2E ③ 实测：B 已转观察者，A 的窗口里它仍在）。**分组仍用 `others`**（面板要如实展示所有邻居，包括
  //   在线的观察者）——只收窄"可派给谁"。离线的以"自动"兜底留路：ANS 侧可挂起待其上线。
  // zx_20261115_2 M5：判据与节点行徽标**同一处**（`canDispatchNow`），不再各写一份。
  const dispatchCandidates = others.filter(n => canDispatchNow(n, nowMs));
  // 分组顺序**由枚举派生**（不手写角色列表）——加一档（本轮明令不加）时这里自动多一组。
  const groups = NODE_ROLES.map(role => ({ role, peers: others.filter(n => n.role === role) })).filter(g => g.peers.length > 0);
  // zx_20261011 M4: 出站台账里目标节点 id → 名字（用同一份台账解，不另取）。
  const nameOf = (id: string) => data?.nodes.find(n => n.node_id === id)?.name || '';
  // zx_20261108_1 B2：角色建议的可靠性画像取自集群行（同一份出站台账、同一把样本下限尺）。
  const clusterById = new Map((cluster.data?.nodes ?? []).map(n => [n.id, n]));
  const reliabilityFor = (id: string) => adviceReliabilityOf(clusterById.get(id));

  // zx_20261011_3: 把一台**离线他机**移出协同网络（`nodes:delete` ⇒ ANS 硬删除 + 吊销其 key）。
  //   确认文案**说清后果**（不是"删一行"那么轻）——对方对 ANS 的全部调用将失效，需重新入网。
  /**
   * 一次性**告知**（zx_20261029_2 M7：询问 → 告知）：Team 已解锁 ∧ 已入网 ∧ **此刻确由缺省开着** ∧ 尚未告知。
   * 判据在 main 一处（`shouldPromptAutoDispatch`），此处只按如实状态摆卡片——不自行推导"该不该说"。
   * 显式设置过的（用户自己的选择）不再打扰；社区/Pro 永不出现。
   */
  const showOnboard = !!gate?.unlocked && es.data?.enrolled === true
    && !!auto.data && auto.data.enabled && auto.data.policy.source === 'default' && !auto.data.prompted;
  async function answerOnboard(accept: boolean) {
    setOnboardBusy(true); setOnboardErr(null);
    try {
      await nodesApi.confirmAutoDispatch(accept);
      void auto.reload();
    } catch (e) {
      setOnboardErr((e as Error)?.message || String(e));
    } finally { setOnboardBusy(false); }
  }

  async function removePeer(n: AnsNode) {
    const label = n.name || n.node_id.slice(0, 8);
    const okToRemove = await confirmDialog({
      title: `把「${label}」移出协同网络`,
      danger: true,
      confirmText: '移出网络',
      body: '· 从 ANS 台账删除该节点行；\n· 吊销该节点的 key——对方对 ANS 的全部调用将失效（401），需用新令牌重新入网。\n\n离线节点通常无法自行响应此操作。',
    });
    if (!okToRemove) return;
    setRemoveErr(null);
    try {
      await nodesApi.remove(n.node_id);
    } catch (e) {
      setRemoveErr(`移出「${label}」失败：${(e as Error)?.message || String(e)}`);
    } finally {
      void q.reload();
    }
  }

  // zx_20261121_3 M5：页头一句主张——只由已读到的台账 / 集群数派生（读不到就说读不到，不编）。
  const peersClaim = gate && !gate.unlocked
    ? `当前档位 ${gate.tierLabel}——多机协同是团队版能力`
    : data == null
      ? (q.loading ? '正在读取 ANS 节点台账…' : '节点台账尚未读到')
      : data.error
        ? '节点台账读不到——原因与重试见下方'
        : data.nodes.length === 0
          ? '节点台账为空——本机行尚未出现在台账里'
          : cluster.data
            ? `在线 ${cluster.data.totals.online} 台 · 离线 ${cluster.data.totals.offline} 台 · 排队 ${cluster.data.totals.queued} 项`
            : `本机与 ${others.length} 台其他节点在此协同`;

  if (q.loading && q.data == null) return (
    <div>
      <PageHeader eyebrow="协同" title="协同面板" claim="正在读取 ANS 节点台账…" />
      <div className="space-y-2" role="status" aria-live="polite">
        <span className="sr-only">载入中…</span>
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[132px]" />)}
      </div>
    </div>
  );

  return (
    <div>
      <PageHeader
        eyebrow="协同"
        title="协同面板"
        claim={peersClaim}
        actions={<FreshnessPill q={q} />}
        primaryAction={<Button variant="primary" size="sm" onClick={() => void q.reload()} icon={<RefreshCw className="w-3.5 h-3.5" />}>刷新</Button>}
      />

      {gate && !gate.unlocked ? (
        <div className="rounded-control border border-accent/25 bg-accent-soft px-4 py-3">
          <div className="flex items-center gap-2 mb-1">
            <div className="text-sm font-medium text-accent">「多机协同」是团队版旗舰能力</div>
            <span className="text-micro px-1.5 py-0.5 rounded-full bg-surface text-accent border border-accent/25">
              当前：{gate.tierLabel}
            </span>
          </div>
          <div className="text-xs text-accent">{gate.detail}</div>
          <ul className="mt-1.5 text-mini text-accent list-disc pl-4 space-y-0.5">
            <li>团队版：最多 20 台协同节点（含本机），能力优先派发、跨机进度与失败收口、AI 终端接入。</li>
            <li>跨机外派只发「不需要本机工作目录」的任务（纯调研且题面不涉仓库/文件）；派没派、为什么没派，任务详情第一屏可见。</li>
            <li>专业版：仍是单机专业版——并发与项目照常，不跨机派活、不接入外部终端。</li>
            <li>本页的入网、派活、AI 终端接入都属于团队版能力，需团队授权包；锁定档位不删数据、不拦在跑任务。</li>
          </ul>
        </div>
      ) : (<>
      {data?.error && (
        <div className="mb-4">
          <ErrorState title="读不到 ANS 节点台账" reason={data.error} onRetry={() => void q.reload()} />
        </div>
      )}
      {removeErr && (
        <div className="mb-4 rounded-control border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">
          {removeErr}
        </div>
      )}
      {/* zx_20261115_2 M5：传输层读失败（IPC 抛错）此前从未上屏，页面只剩「暂无其他工蚁节点」——
          那是在替读不到打掩护。失败给因由与重试；空态只在**真读到且无因由**时才说。 */}
      {q.error && (
        <div className="mb-4">
          <LoadFailure what="「ANS 节点台账」" reason={q.error} onRetry={() => void q.reload()} busy={q.loading} />
        </div>
      )}

      {/* zx_20261030_1 M4「认」: 集群一屏——先给"现在卡在哪"（在线/运行中/排队/满载 + 瓶颈），逐节点可展开。 */}
      {cluster.data && <ClusterCard view={cluster.data} />}
      {cluster.error && (
        <div className="mb-4">
          <LoadFailure what="「集群一屏」" reason={cluster.error} onRetry={() => void cluster.reload()} busy={cluster.loading} />
        </div>
      )}

      {/* zx_20261204_3 S8「队」：项目级组队建议——按匹配分数给任务分配与角色/权重建议，确认后采纳。 */}
      <div className="mb-4"><TeamPlanPanel /></div>

      {/* zx_20261017_1 批三: 建单即派状态——开关在「设置 · 多机协同编排」；此处**如实**显示开/关、
          来由（缺省替用户开 / 用户自己设的）与最近一次自动外派。
          未读到（`auto.data == null`）不渲染，不把"还没读到"显示成"未开启"。 */}
      {auto.data && (() => {
        // 三态：关 / 满负荷才溢出（缺省替团队版开）/ 总是外派（用户显式开）。
        const mode: 'off' | 'default' | 'always' = !auto.data!.enabled
          ? 'off'
          : auto.data!.policy.source === 'default' ? 'default' : 'always';
        const enrolled = es.data?.enrolled === true;
        const role = localNode?.role ?? null;
        const canDispatchRole = role === 'primary' || role === 'observer';
        const requisites: Array<{ ok: boolean | null; label: string; how: string }> = [
          { ok: true, label: '团队版已解锁', how: '当前档位已含多机协同' },
          { ok: enrolled, label: '本机已入网', how: '先在下方完成入网' },
          { ok: localNode ? !!localNode.participate : null, label: '本机参与协同（接活）', how: '在本机卡片把「参与」打开；派活只看角色与入网，不看这一项' },
          { ok: localNode ? canDispatchRole : null, label: `派发方角色 ${role ?? '未知'}`, how: '本机改成 primary 或 observer 才能派活（worker 只接不分）' },
        ];
        // zx_20261121_3 M5：这是**设置面板**不是结果——纸面 + 线；颜色只留给「已开启」的那一枚态标。
        const tone = mode === 'off' ? 'border-line bg-paper text-ink-soft'
          : 'border-line bg-surface text-ink';
        return (
          <div className={`mb-4 rounded-control border px-3 py-2.5 text-xs ${tone}`}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">
                建单即派：{mode === 'off' ? '已关闭' : mode === 'default' ? '满负荷才外派（缺省）' : '总是外派'}
              </span>
              <span className="text-mini opacity-80">{auto.data!.policy.reason}</span>
            </div>
            <div className="mt-1.5 flex items-center gap-1.5">
              {([
                ['off', '关闭'],
                ['default', '满负荷才外派'],
                ['always', '总是外派'],
              ] as const).map(([m, label]) => (
                <button key={m} type="button" disabled={autoBusy} onClick={() => void changeAutoMode(m)}
                  className={`px-2 py-0.5 rounded-control border ${mode === m ? 'bg-accent text-paper border-accent' : 'bg-surface text-ink-soft border-line-strong hover:bg-paper'} disabled:opacity-50`}>
                  {label}
                </button>
              ))}
              {autoBusy && <span className="text-micro opacity-70">写入中…</span>}
            </div>
            {autoErr && <div className="mt-1 text-bad">{autoErr}</div>}
            <label className="mt-1.5 flex items-start gap-1.5 text-mini">
              <input type="checkbox" className="mt-0.5" checked={remoteReadonly} onChange={(e) => void toggleRemoteReadonly(e.target.checked)} />
              <span>
                跨机只读代码分析（缺省开）：研究类任务且项目有 git origin 时，对端 clone 后**只读**分析并回结论；写文件/执行命令会被拒绝。
              </span>
            </label>
            <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-0.5 text-mini">
              {requisites.map((r) => (
                <div key={r.label} className="flex items-start gap-1">
                  <span className={r.ok === true ? 'text-ok' : r.ok === false ? 'text-bad' : 'text-ink-mute'}>
                    {r.ok === true ? '✓' : r.ok === false ? '✕' : '?'}
                  </span>
                  <span className={r.ok === false ? 'text-bad' : ''}>{r.label}{r.ok === false ? `——${r.how}` : ''}</span>
                </div>
              ))}
            </div>
            <div className="mt-1 text-mini opacity-80">
              {auto.data!.last
                ? `最近一次：${formatDbTime(auto.data!.last.at)} 派给 ${nameOf(auto.data!.last.nodeId) || auto.data!.last.nodeId.slice(0, 8)}（类目 ${auto.data!.last.category}）`
                : mode === 'off'
                  ? '关闭后不会自动外派；仍可在任务详情手动派活。'
                  : '还没有自动外派记录——只有「无父、无依赖、无附件、且不需要本机工作目录」的任务才符合条件。'}
            </div>
          </div>
        );
      })()}
      {/* zx_20261115_2 M5：读不到 ≠ 未开启——`auto.data == null` 不渲染卡片，但失败要有因由与重试。 */}
      {auto.error && (
        <div className="mb-4">
          <LoadFailure what="「建单即派」" reason={auto.error} onRetry={() => void auto.reload()} busy={auto.loading} />
        </div>
      )}

      {/* zx_20261018_1 批一: 首次满足条件的**一次性告知**（zx_20261029_2 M7：询问→告知）——说过即不再出现。 */}
      {showOnboard && (
        <div className="mb-4 rounded-control border border-accent/25 bg-accent-soft px-3 py-2.5 text-xs text-accent">
          <div className="font-medium">已为本机开启「建单即派」：仅在本机满负荷时溢出到其他节点</div>
          <div className="mt-0.5 text-accent">
            团队版已解锁且本机已入网，因此默认替你打开了它——本机跑得动就先在本机跑，跑满了才把新任务交给擅长这类活的对端。
            只外派无父、无依赖、无附件、且**不需要本机工作目录**的任务（纯调研且题面不涉及仓库/文件）；其余一律留在本机。
          </div>
          {onboardErr && <div className="mt-1 text-bad">{onboardErr}</div>}
          <div className="mt-1.5 flex items-center gap-2">
            <button onClick={() => void answerOnboard(true)} disabled={onboardBusy}
              className="px-2.5 py-1 bg-accent text-paper rounded hover:bg-accent/90 disabled:opacity-50">
              {onboardBusy ? '处理中…' : '知道了'}
            </button>
            <button onClick={() => void answerOnboard(false)} disabled={onboardBusy}
              className="px-2.5 py-1 border border-accent/30 text-accent rounded hover:bg-surface disabled:opacity-50">
              一键关闭
            </button>
            <span className="text-micro text-accent">以后可在「设置 · 多机协同编排」随时改。</span>
          </div>
        </div>
      )}

      {/* zx_20261115_2 M5：节点区（本机 + 他机）**先于门卡**——打开协同面板第一眼该看到工蚁节点；
          门是次级能力（外部 AI 终端接入），默认折叠。 */}
      {localNode
        ? <div className="mb-5">
            <p className="text-mini font-semibold text-ink-mute uppercase tracking-wider mb-1.5">自知者明 · 本机</p>
            <NodeRow node={localNode} local localRole={localNode.role} localNodeId={localId} nowMs={nowMs} reliability={reliabilityFor(localNode.node_id)} onSaved={() => void q.reload()} />
          </div>
        // zx_20261011_3（名实）: 本机**以为**已入网（`enrolled`），而 ANS 回 401/403 ⇒ 凭据被拒。
        //   很可能是本机已被移出协同网络（`node.resource_group` 是**本地**设置，ANS 删除动不了它 ⇒ `enrolled`
        //   仍为 true）。此时**绝不**再说"等待台账收录"（那行永远不会来），改一条如实且**可行动**的说明。
        : (es.data?.enrolled === true && (data?.errorStatus === 401 || data?.errorStatus === 403))
          ? <div className="mb-5 rounded-control border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
              本机凭据被 ANS 拒绝（HTTP {data?.errorStatus}）——若本机已被移出协同网络，需由网络内其他节点签发新令牌、粘贴新令牌后重新入网。
            </div>
          // zx_20261115_2 M5：入网态读不到 ⇒ 如实说（此前整块不渲染，用户只看到"什么都没有"）。
          : es.error
            ? <div className="mb-5">
                <LoadFailure what="「本机入网态」" reason={es.error} onRetry={() => void es.reload()} busy={es.loading} />
              </div>
            // 其余：**必须**真读到台账（`data` 存在且无 `error`）才谈得上"等收录"——否则 `data===undefined`
            //   时 `!data.error` 为真会落进分支、显示"心跳上报后即出现"这条**假承诺**（那行永远不会来）。
            : data && !data.error && (
              es.data?.enrolled === false
                // zx_20261010_1 M4: 未入网 ⇒ 入职卡（粘贴令牌 / 一键申请两条路；此前只有一句无路可走的空提示）。
                ? <EnrollCard hasToken={es.data.hasToken} initialName={es.data?.name ?? ''} reason={es.data?.reason} onDone={() => { void q.reload(); void es.reload(); }} />
                : es.data?.enrolled === true
                  // 已入网但台账暂无本机行 ⇒ 首次心跳尚未落库（正常瞬时态）——如实说"已入网、等收录"。
                  ? <div className="mb-5 rounded-control border border-line bg-paper px-3 py-2 text-xs text-ink-mute">
                      本机已入网，等待 ANS 台账收录本机行（心跳上报后即出现）。
                    </div>
                  // 入网态尚未读到 ⇒ 不显示，避免闪一下本不该出现的卡片。
                  : null
            )}

      {/* zx_20261115_2 M5：读不到台账（`data==null` / IPC 抛错）或 ANS 明确回错时，不把空 `others` 说成「暂无其他工蚁节点」。 */}
      {data && !data.error && !q.error && (groups.length === 0
        ? <EmptyState
            title="暂无其他工蚁节点"
            description="同一局域网内其他工蚁入网后会出现在这里。"
            action={<Button variant="secondary" size="sm" onClick={() => void q.reload()}>刷新台账</Button>}
          />
        : groups.map(g => (
          <div key={g.role} className="mb-5">
            <p className="text-mini font-semibold text-ink-mute uppercase tracking-wider mb-1.5">{NODE_ROLE_LABEL[g.role]}（{g.peers.length}）</p>
            <div className="space-y-2">
              {g.peers.map(n => <NodeRow key={n.node_id} node={n} local={false} localRole={localNode?.role ?? null} localNodeId={localId} nowMs={nowMs} reliability={reliabilityFor(n.node_id)} onSaved={() => void q.reload()} onRemove={() => void removePeer(n)} />)}
            </div>
          </div>
        )))}

      {/* zx_20261014_4 批三: 「门」区块（外部 AI 终端接入的人侧）——先开门，才谈得上接入。
          与 ANS 入网无关（门是**本机**的入站服务），故**不**要求 `localNode` 在场。
          zx_20261115_2 M5：默认折叠（节点优先，门是次级）；有待批时标题旁带数，折叠也不漏看。 */}
      <DoorCard />

      {/* zx_20261011 M4: 「派活」卡——只在**本机已入网**（台账有本机行）时给；派发方须有身份。 */}
      {localNode && <DispatchCard candidates={dispatchCandidates} onDone={() => void q.reload()} />}

      {/* zx_20261023_5 批一: 待派任务三分组（可派 / 等待依赖 / 上游已死）——不再只有一个在线列表。 */}
      {localNode && board.data && <DispatchBoardCard board={board.data} />}
      {localNode && board.error && (
        <div className="mb-5">
          <LoadFailure what="「待派任务」" reason={board.error} onRetry={() => void board.reload()} busy={board.loading} />
        </div>
      )}

      {/* zx_20261011 M4: 本机**派出去**的活（出站台账，与下方入站记录对照）。 */}
      <DispatchLedger nameOf={nameOf} />

      {/* M13：外客（AI 终端）经 ANS 派来的请求在此留痕——被谁派、办成没办成、耗时多久，一面可看。 */}
      <div className="mt-6 pt-5 border-t border-line">
        {/* zx_20261115_2 M5：main 缺省只取最近 50 条——标题如实写窗口；从未读成功时不说「0 条」。 */}
        <p className="text-mini font-semibold text-ink-mute uppercase tracking-wider mb-1.5">
          AI 终端调用记录（{reqs.error && reqs.data == null ? '读取失败' : `最近 ${records.length} 条，上限 50`}）
        </p>
        {reqs.error && (
          <div className="mb-2">
            <LoadFailure what="「AI 终端调用记录」" reason={reqs.error} onRetry={() => void reqs.reload()} busy={reqs.loading} />
          </div>
        )}
        {records.length === 0
          ? (reqs.error ? null : <p className="text-xs text-ink-mute py-3">尚无调用记录——外部终端经 ANS 派来的请求会在此留痕（到场/收口各一条）。</p>)
          : <div className="space-y-2">{records.map(r => <CallRecordRow key={r.requestId} rec={r} />)}</div>}
      </div>
      </>)}
    </div>
  );
}
