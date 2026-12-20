/**
 * zx_20261004 M10（周易·观卦「观国之光」/ 黑格尔·合理才存在 / 米勒 7±2）: **设备面板**——让局域网设备"看得见、控得住（且只控被允许的）"。
 *
 * 一屏四事：
 *   - **发现**（M7）：起/停发现（用户显式动作，**不自动扫网**），实时落台账（`device.discovered`）。
 *   - **台账**（M7）：名/类别/协议/地址/是否可控/是否已授权/最近状态——能力**一律设备自述**（庄子·不预设）。
 *   - **授权**（M9·知行合一）：逐设备"允许控制"开关，开才可真下命令（未授权只可读）。
 *   - **控制**（M9）：手动下发动作——**按钮由设备自述能力派生**（`core/devices/action-catalog.ts` 唯一真源），
 *     高频动作用按钮、其余折叠进「更多」；自述词认不出来就如实标「能力未识别」，不回落成开/关。
 *
 * ⚠ **界面不预判能不能控**：按不按键由服务端 `deviceControlVerdict`（K-6 一处真源）裁定，
 *   被拒时把"为什么 + 如何授权"**原样上屏**——界面不自写第二份判据（"判据两处"即是漂移）。
 *   界面只如实**呈现**台账自带字段（`authorized`/`controllable`）作为提示，不作裁决。
 *
 * zx_20261005 M22（Team 档软闸）：设备发现/控制属 Team 档能力——锁定（`gate.unlocked=false`）时
 *   顶部显示升级提示、发现/授权/控制动作**禁用**；台账仍可见（只读无害）。判据真源在 `core/team-gate.ts`。
 * zx_20261029_2 M6（阶梯）：拆成两道闸——**发现/渠道接入归 Pro**（`discoveryGate`，`pro-gate.ts`），
 *   **控制归 Team**（`gate`，`team-gate.ts`）。顶部按缺哪档分别提示，"开始发现"看 Pro，授权/控制看 Team。
 */
// zx_20261128_3 P2（UI-3）：卡片/分段统一走共用原语。
import { Section } from '../components/ui/Card';
import { useState, useEffect, useCallback } from 'react';
import {
  devices as devicesApi,
  invoke,
  IpcError,
  type DevicesListPayload,
  type DeviceRule,
  type RulePreview,
  type RuleRunRow,
} from '../lib/ipc';
import { confirmDialog } from '../lib/dialog';
import { useLiveQuery } from '../lib/useLiveQuery';
// S6（方案 §4.3.4 迁移顺序 6/7）：设备面板原 30s 状态轮询改为 `devices` 键订阅 + 全局 60s 兜底。
import { useAppEvent, useAppEventRefresher } from '../lib/useAppEvents';
// zx_20261029_2 M2：布尔 setting 判据取 main 侧**零依赖**真源（settings-bool 不引 electron/sqlite），
//   界面与引擎读同一个口——不在渲染层另抄一份「'false' 才算关」。
import { boolSetting } from '../../../src/main/core/settings-bool.js';
import { useSettings } from '../lib/settingsStore';
import { FreshnessPill } from '../components/FreshnessPill';
import { formatDbTime } from '../lib/deliverable-view';
import { Router, RefreshCw, Radar, Power, PowerOff, ShieldCheck, ShieldOff, Lock, Radio, Pencil, Home, Plus, Search, Thermometer, Sun, Wind, Settings2, Play, SlidersHorizontal, CircleHelp, ChevronDown } from 'lucide-react';
// zx_20261023_5 批三: 统一接入向导（一步一屏；渠道目录由 main 的 `devices:channels` 给，界面不预判）。
import { DeviceOnboardingWizard } from '../components/DeviceOnboardingWizard';
import { CloudConfigBlock } from '../components/devices/CloudAccountsBlock';
import { TestResultLine } from '../components/devices/TestResultLine';
// zx_20261208_1 S6「口径上屏」：厂商**目录**与未适配的**唯一答复**取 main 侧零依赖真源（运行期引用，
//   与 main 同一句文案、同一个错误码）——界面不写第二份"哪家未适配/为什么不行"。
import {
  E_PROVIDER_UNSUPPORTED,
  unsupportedProviderResult,
  type ProviderCatalogEntry,
} from '../../../src/main/core/providers/provider-catalog.js';
import type { ProviderRequestsPayload } from '../lib/ipc';
// 台账行 / 审计行 / 控制结果形状取自 main 侧零依赖语义模块真源（仅类型，打包期擦除）。
import type { AnsDevice, DeviceActionRow, DeviceControlOutcome, DeviceShadow, TaskRef } from '../../../src/main/core/device-registry.js';
// zx_20261121_3 M5：页头 / 主按钮 / 三态收进共用原语（只换呈现，判据与请求原样）
import { PageHeader, Button, EmptyState, ErrorState, Skeleton, Pill } from '../components/ui';
// zx_20261014_1 批一/批二: "我们叫它什么"（别名优先、回退自述名）——**运行期**取零依赖真源，
//   与 main 侧同一份实现（若各处自写一份，改名后就会出现"面板叫 A、留痕叫 B"）。
import { deviceCallName } from '../../../src/main/core/device-name.js';
// zx_20261112_2 B3：传动分档零依赖真源（渲染层与 main 同引一份）。
import { DEVICE_CONTROL_CHANNEL_LABEL, deviceControlChannel } from '../../../src/main/core/device-transport.js';
// zx_20261013_1 批五: MQTT 配置态形状取自 main 侧零依赖适配层真源（仅类型，打包期擦除）。
import type { MqttStatusPayload } from '../../../src/main/core/device-mqtt.js';
// zx_20261022_3 批三: 实时状态投影/摘要与发现错误聚合取**零依赖**真源（运行期，不拉 node:crypto/DB），
//   与 main 侧 `device_status` 工具、面板三处同一句判据——不各猜一遍。
import {
  aggregateDiscoveryErrors,
  liveSourceLabel,
  liveStateOf,
  liveStateSummary,
  type DeviceTestResult,
} from '../../../src/main/core/device-diagnostics.js';
// zx_20261029_2 M5: 品类人话 / 判定来源 / 品类兜底现算——全部取 main 侧零依赖真源（运行期）。
//   渲染层**不另抄**品类词表：词表的第二落点会漂，届时面板说"窗帘"、意图说"cover"。
import { deviceKindClassOf, kindClassLabel, kindClassSource } from '../../../src/main/core/device-kind.js';
// zx_20261208_1 S2「能力驱动」：设备动作的**唯一真源**（人话标签/图标/是否需参数/高频排序只写一份），
//   列表行动作按钮与联动规则抽屉的动作下拉**同走这一份**——不各写一套（两份就会漂两份）。
//   ⚠ 目录与授权判定无关：能不能下发仍由服务端 `deviceControlVerdict`（K-6 一处真源）裁定。
import {
  deviceActionOptions,
  splitRowActions,
  type DeviceActionOption,
} from '../../../src/main/core/devices/action-catalog.js';

const PROTOCOL_LABEL: Record<string, string> = { mdns: 'mDNS', ssdp: 'SSDP', http: 'HTTP', mqtt: 'MQTT', cloud: '三方云', miio: '米家 miIO' };

/**
 * zx_20261029_2 M5（维特根斯坦·意义即用法）: 设备行的「来源」= 这条品类判定的依据从哪来。
 *
 * 基础词表取 main 零依赖真源 `kindClassSource`（本页不另抄一份）；
 * 只有三方云的 Provider id 需要人话名——地址约定 `<providerId>:<deviceId>`（见 `core/device-provider.ts`），
 * 表外 id 原样显示并补「云」字，不猜它是哪家。
 */
// zx_20261101_2 M1：注册表 id 可能是复合形态（`tuya@<accountId>` / `homeassistant@<accountId>`）——
//   人话名按**基名**匹配，而不是按整串查表（否则多账号设备的来源会显示成 `tuya@abc云`）。
const CLOUD_PROVIDER_LABEL: Record<string, string> = { tuya: '涂鸦', homeassistant: 'Home Assistant' };

/** 取注册表 id 的基名（`tuya@x` ⇒ `tuya`；裸 `tuya` 原样）。仅用于**显示**。 */
function baseProviderIdOf(providerId: string): string {
  const i = providerId.indexOf('@');
  return i > 0 ? providerId.slice(0, i) : providerId;
}

function deviceSourceLabel(dev: AnsDevice): string {
  if (dev.protocol !== 'cloud') return kindClassSource(dev.protocol);
  const sep = dev.address.indexOf(':');
  const providerId = sep > 0 ? dev.address.slice(0, sep) : '';
  if (!providerId) return kindClassSource(dev.protocol);
  const base = baseProviderIdOf(providerId);
  const name = CLOUD_PROVIDER_LABEL[base] ?? base;
  return name === 'Home Assistant' ? name : `${name}云`;
}

/**
 * zx_20261015_3 批四（道德经·知止不殆）: **在线三态**徽章——`true`=在 / `false`=不在 / `null`=未知。
 * ⚠ **不**用 `last_seen`（"我们何时见过它"）冒充"它此刻在"——没见过可用性上报就如实显"未知"。
 */
function OnlineBadge({ online }: { online: boolean | null }) {
  const [cls, label] = online === true ? ['bg-ok-soft text-ok', '在']
    : online === false ? ['bg-bad-soft text-bad', '不在']
    : ['bg-paper text-ink-mute', '未知'];
  return (
    <span className={`text-micro px-1.5 py-0.5 rounded ${cls}`}
      title={online === null ? '设备尚未上报可用性（LWT/avty）——未知，不等于「不在」' : '来自设备可用性事件（LWT/avty 主题），非发现载荷推断'}>
      在线：{label}
    </span>
  );
}

/** 结果徽标：`ok`/`denied`/`error` 三态各一色（被拒**可见**——"全量留痕"含拒绝件）。 */
function ResultBadge({ result }: { result: string }) {
  const cls = result === 'ok' ? 'bg-ok-soft text-ok'
    : result === 'denied' ? 'bg-warn-soft text-warn'
    : 'bg-bad-soft text-bad';
  return <span className={`text-micro px-1.5 py-0.5 rounded ${cls}`}>{result}</span>;
}

/**
 * zx_20261208_1 S2: 动作图标——目录里只存**名字**（零依赖，main 侧不引 lucide），
 *   具体图标组件在这里映射；表外能力统一给「未知」问号（不随手挑一个像「开」的图标骗人）。
 */
function ActionIcon({ icon, className }: { icon: DeviceActionOption['icon']; className?: string }) {
  switch (icon) {
    case 'power': return <Power className={className} />;
    case 'power-off': return <PowerOff className={className} />;
    case 'toggle': return <RefreshCw className={className} />;
    case 'open': return <ChevronDown className={`${className ?? ''} -rotate-180`} />;
    case 'close': return <ChevronDown className={className} />;
    case 'thermometer': return <Thermometer className={className} />;
    case 'sun': return <Sun className={className} />;
    case 'wind': return <Wind className={className} />;
    case 'mode': return <Settings2 className={className} />;
    case 'scene': return <Play className={className} />;
    case 'set': return <SlidersHorizontal className={className} />;
    default: return <CircleHelp className={className} />;
  }
}

/** zx_20261101_2 M2: 台账行 + main 现算的影子（`devices:list` 回包）。 */
type DeviceRowModel = AnsDevice & { shadow?: DeviceShadow };

function DeviceRow({ dev, onChanged, locked, selected, onToggleSelect }: {
  dev: DeviceRowModel;
  onChanged: () => void;
  locked: boolean;
  /** zx_20261029_2 M5: 多选批量指派房间——选择态由页面持有，行内只上报。 */
  selected: boolean;
  onToggleSelect: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [aliasDraft, setAliasDraft] = useState('');
  const [editingRoom, setEditingRoom] = useState(false);
  const [roomDraft, setRoomDraft] = useState('');
  const [testResult, setTestResult] = useState<DeviceTestResult | null>(null);
  // zx_20261208_1 S2: 需参数的动作（调温/亮度/风速/模式）不能一键下发——点开后**内联填参数**再发，
  //   替用户瞎填一个默认值等于替他做了决定（P1 如实不猜）。
  const [argFor, setArgFor] = useState<DeviceActionOption | null>(null);
  const [argValue, setArgValue] = useState('');
  const status = dev.status as { last_action?: string; last_ok?: boolean; last_result?: string; at?: string; live?: unknown } | null;
  // zx_20261022_3 批三: 上行实时态与"上次控制快照"**分名两行**（投影取零依赖真源，与 `device_status` 同一份）。
  const live = liveStateOf(dev.status as Record<string, unknown> | null);
  // "我们叫它什么"——别名优先、回退设备自述名（与 main 侧同一份实现）。
  const callName = deviceCallName(dev) || dev.address;
  // zx_20261029_2 M5: 派生品类（人话）。优先读 main 回包的 `kind_class`；旧行缺列时按自述现算——
  //   判据与 main 同一份 `deviceKindClassOf`，不在渲染层另定一套。
  const kindClass = deviceKindClassOf(dev);

  /** 逐设备 HTTP 探活（只有 http 设备有这一问；结果如实上屏，含超时/状态码）。 */
  async function testHttp() {
    setBusy('test'); setMsg(null); setTestResult(null);
    try {
      setTestResult(await devicesApi.test('http', dev.id));
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '探活失败' });
    } finally { setBusy(null); }
  }

  // zx_20261014_1 批二: 改名——写"我叫它什么"（本地别名，非设备自述名）。⚠ **不经 Team 档软闸**：
  //   改名不触网/不下发/不改设备状态，M22 的软闸只管动作出口（discover/authorize/control）。
  async function saveAlias() {
    setBusy('rename'); setMsg(null);
    try {
      await devicesApi.rename(dev.id, aliasDraft);
      setRenaming(false);
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '改名失败' });
    } finally { setBusy(null); }
  }

  // zx_20261018_1 批三: 指派房间——写 `wa_devices.room`（人的显式数据，非发现猜测）。
  //   ⚠ 同改名：本地元数据，**不经** Team 档软闸；空串=清除（回到"未分配"）。
  async function saveRoom() {
    setBusy('room'); setMsg(null);
    try {
      await devicesApi.setRoom(dev.id, roomDraft);
      setEditingRoom(false);
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '房间保存失败' });
    } finally { setBusy(null); }
  }

  async function toggleAuth(next: boolean) {
    setBusy('auth'); setMsg(null);
    try {
      await devicesApi.authorize(dev.id, next);
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '授权失败' });
    } finally { setBusy(null); }
  }

  async function control(action: string, args?: Record<string, unknown>) {
    setBusy(action); setMsg(null);
    try {
      const out: DeviceControlOutcome = await devicesApi.control(dev.id, action, args);
      // 被拒时把服务端的"为什么 + 如何授权"**原样**上屏（不自造第二份文案）。
      // zx_20261217_4 S3：失败收口后把唯一话术真源给的 `next`（下一步）一并上屏；重试过就如实说。
      setMsg(out.ok
        ? { ok: true, text: `已下发 ${action}${args ? ` ${JSON.stringify(args)}` : ''}${out.retried ? '（首次失败，已重试 1 次）' : ''}：${out.result}` }
        : ('denied' in out
          ? { ok: false, text: `${out.error} ${out.how_to_authorize}` }
          : { ok: false, text: out.next ? `${out.result}｜下一步：${out.next}` : out.result }));
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '控制失败' });
    } finally { setBusy(null); }
  }

  /**
   * zx_20261208_1 S2: 下发一条**需参数**的动作。参数名取目录条目（`argKey`，与适配层 `args.<key>` 对齐）；
   *   数字能解析就发数字、否则原样发字符串（不在渲染层给参数编范围——范围校验在适配层/工具层）。
   */
  async function submitArg() {
    if (!argFor) return;
    const raw = argValue.trim();
    if (!raw) { setMsg({ ok: false, text: `请先填 ${argFor.argKey ?? 'value'} 再下发` }); return; }
    const num = Number(raw);
    const value: string | number = Number.isFinite(num) ? num : raw;
    const { action, argKey } = argFor;
    setArgFor(null); setArgValue('');
    await control(action, { [argKey ?? 'value']: value });
  }

  return (
    <Section padded={false} className="p-3">
      <div className="flex items-center gap-2 flex-wrap">
        {/* zx_20261029_2 M5: 多选批量指派房间——行内只上报，写口仍只走 `devices:set_room`。 */}
        <input type="checkbox" checked={selected} onChange={onToggleSelect}
          className="accent-[var(--color-accent)]" title="选中后可批量指派房间" />
        <Router className="w-4 h-4 text-ink-mute" />
        <span className="font-medium text-sm text-ink">{callName}</span>
        {/* 别名在场时附一枚"自述名"小字——两件事并陈，读的人分得清哪个是设备自称、哪个是我们的叫法。 */}
        {dev.alias && dev.name && <span className="text-micro text-ink-mute" title={`设备自述名：${dev.name}`}>自述：{dev.name}</span>}
        <button aria-label="编辑" onClick={() => { setAliasDraft(dev.alias ?? ''); setRenaming(v => !v); }} disabled={busy != null}
          className="p-0.5 rounded text-ink-mute hover:text-ink-soft hover:bg-paper disabled:opacity-40"
          title={dev.alias ? `重命名（当前别名：${dev.alias}）` : '给这台设备起个名字（后续人工/AI 按此名控制）'}>
          <Pencil className="w-3 h-3" />
        </button>
        {/* zx_20261029_2 M5: 三件事各占一处——**品类（人话）** / **自述 kind（原文）** / **判定来源**。
            品类是派生列（不覆盖设备自述）；自述是设备原话；来源说明这条品类依据哪条协议元数据。 */}
        <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-soft"
          title={`品类：${kindClassLabel(kindClass)}（由协议自述归一，不覆盖设备自述 kind）`}>
          {kindClassLabel(kindClass)}
        </span>
        <span className="text-micro text-ink-mute" title={`设备自述 kind（原文）：${dev.kind || '（空）'}`}>自述：{dev.kind || '—'}</span>
        <span className="text-micro text-ink-mute" title={`品类判定依据：${deviceSourceLabel(dev)}`}>来源：{deviceSourceLabel(dev)}</span>
        {/* zx_20261018_1 批三: 房间是**人指派的显式数据**；空 ⇒ 「未分配」，不显示发现提示冒充。 */}
        <button onClick={() => { setRoomDraft(dev.room ?? ''); setEditingRoom(v => !v); }} disabled={busy != null}
          className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent hover:bg-accent-soft inline-flex items-center gap-0.5 disabled:opacity-40"
          title={dev.room ? `房间：${dev.room}（点击修改）` : '未分配房间——点击指派（发现提示只填空、不覆盖人设的值）'}>
          <Home className="w-3 h-3" />{dev.room || '未分配'}
        </button>
        <span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent">{PROTOCOL_LABEL[dev.protocol] ?? dev.protocol}</span>
        <span className="text-mini text-ink-mute font-mono">{dev.address}{dev.port ? `:${dev.port}` : ''}</span>
        {/* 自述能力提示（如实呈现字段，非裁决）：可控 / 已授权。 */}
        <span className={`text-micro px-1.5 py-0.5 rounded inline-flex items-center gap-0.5 ${dev.controllable ? 'bg-ok-soft text-ok' : 'bg-paper text-ink-mute'}`}>
          {dev.controllable ? <><ShieldCheck className="w-3 h-3" />自述可控</> : <><ShieldOff className="w-3 h-3" />仅只读</>}
        </span>
        <span className={`text-micro px-1.5 py-0.5 rounded ${dev.authorized ? 'bg-accent-soft text-accent' : 'bg-paper text-ink-mute'}`}>{dev.authorized ? '已授权控制' : '未授权'}</span>
        {/* zx_20261112_2 B3：**本机有没有可用传动**与"自述可控"是两件事——没有传动就明说仅发现。 */}
        {(() => {
          const ch = deviceControlChannel(dev);
          return (
            <span
              className={`text-micro px-1.5 py-0.5 rounded ${ch === 'none' ? 'bg-warn-soft text-warn' : 'bg-paper text-ink-mute'}`}
              title="本机对这台设备的可用传动（只看协议；与授权/在线是两件事）"
            >
              {ch === 'none' ? '仅发现' : `传动：${DEVICE_CONTROL_CHANNEL_LABEL[ch]}`}
            </span>
          );
        })()}
        <OnlineBadge online={dev.online} />
        <span className="text-mini text-ink-mute ml-auto">最近见到 {formatDbTime(dev.last_seen)}</span>
      </div>

      {renaming && (
        <div className="mt-1.5 flex items-center gap-2 flex-wrap">
          <input autoFocus value={aliasDraft} onChange={e => setAliasDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') void saveAlias();
              else if (e.key === 'Escape') setRenaming(false);
            }}
            placeholder="给这台设备起个名字（留空 = 清除，回到自述名）"
            className="text-xs px-2 py-1 rounded border border-line-strong w-[16rem]" />
          <button onClick={() => void saveAlias()} disabled={busy === 'rename'}
            className="text-mini px-2 py-0.5 bg-sidebar text-sidebar-ink rounded hover:bg-sidebar disabled:opacity-50">
            {busy === 'rename' ? '保存中…' : '保存'}
          </button>
          <button onClick={() => setRenaming(false)} disabled={busy === 'rename'}
            className="text-mini px-2 py-0.5 border border-line-strong rounded hover:bg-paper disabled:opacity-50">取消</button>
          <span className="text-micro text-ink-mute">回车保存 · Esc 取消；后续人工/AI 任务按此名使唤（发现不会覆写它）</span>
        </div>
      )}

      {editingRoom && (
        <div className="mt-1.5 flex items-center gap-2 flex-wrap">
          <input autoFocus value={roomDraft} onChange={e => setRoomDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') void saveRoom();
              else if (e.key === 'Escape') setEditingRoom(false);
            }}
            placeholder="房间名（如 客厅；留空 = 清除，回到未分配）"
            className="text-xs px-2 py-1 rounded border border-line-strong w-[16rem]" />
          <button onClick={() => void saveRoom()} disabled={busy === 'room'}
            className="text-mini px-2 py-0.5 bg-sidebar text-sidebar-ink rounded hover:bg-sidebar disabled:opacity-50">
            {busy === 'room' ? '保存中…' : '保存'}
          </button>
          <button onClick={() => setEditingRoom(false)} disabled={busy === 'room'}
            className="text-mini px-2 py-0.5 border border-line-strong rounded hover:bg-paper disabled:opacity-50">取消</button>
          <span className="text-micro text-ink-mute">回车保存 · Esc 取消；房间按名称精确匹配，发现提示不会覆盖你设的值</span>
        </div>
      )}

      {dev.capabilities.length > 0 && (
        <div className="mt-1.5 text-mini text-ink-mute truncate" title={dev.capabilities.join(' · ')}>自述能力：{dev.capabilities.join(' · ')}</div>
      )}

      {/* zx_20261022_3 批三: 设备**此刻说自己是什么状态**（上行原文 + 采集时刻 + 来源），
          「最近动作」是**指令留下**的快照——两件事分名两行，不让读的人把旧快照当实时态。 */}
      {live
        ? (
          <div className="mt-1.5 text-mini text-ink-soft">
            <span className="text-micro px-1.5 py-0.5 rounded bg-ok-soft text-ok mr-1">实时</span>
            {liveStateSummary(live)}
            <span className="text-ink-mute ml-2">{liveSourceLabel(live.source)}{live.at ? ` · 采集于 ${formatDbTime(live.at)}` : ''}</span>
          </div>
        )
        : (
          <div className="mt-1.5 text-mini text-ink-mute" title="没有收到过设备上行消息（state/jattr 主题）——「最近动作」只是我们下过命令留下的快照。">
            未收到设备上行状态——只有最近一次控制快照（若有）。
          </div>
        )}

      {status && (
        <div className="mt-1.5 text-mini text-ink-mute">
          最近动作 <span className="font-mono">{status.last_action ?? '—'}</span>
          {status.last_ok != null && <ResultBadge result={status.last_ok ? 'ok' : 'error'} />}
          {status.at && <span className="text-ink-mute ml-2">@{formatDbTime(status.at)}</span>}
          {status.last_result && <div className="text-ink-mute truncate mt-0.5" title={status.last_result}>{status.last_result}</div>}
        </div>
      )}

      {/* zx_20261101_2 M2: **设备影子**——「我下了什么」与「它此刻是什么」分开如实呈现。
          判「相符/未跟到/未核验」由 main 的 `deviceShadow` 现算（本页不另判一套），
          这里只按它给的三态上屏：true=对上了 / false=实况没跟上 / null=没得比（如实说不比）。 */}
      {dev.shadow?.desired && (
        <div className="mt-1.5 text-mini text-ink-soft">
          {(() => {
            const d = dev.shadow!.desired!;
            const [cls, label] = dev.shadow!.match === true ? ['bg-ok-soft text-ok', '实况相符']
              : dev.shadow!.match === false ? ['bg-warn-soft text-warn', '实况未跟到']
              : ['bg-paper text-ink-mute', '已下发·实况未核验'];
            const why = dev.shadow!.match === false
              ? `实况（${formatDbTime(dev.shadow!.reportedAt ?? '') || '未知时刻'}）不是期望态`
              : dev.shadow!.match === null && d.verify_error ? d.verify_error
              : dev.shadow!.match === null && !dev.shadow!.reportedAt ? '尚未回读到实况'
              : dev.shadow!.match === null ? '实况与动作无法直接比对（这个动作没有可比的状态词）' : '';
            return (
              <>
                <span className={`text-micro px-1.5 py-0.5 rounded mr-1 ${cls}`}>{label}</span>
                期望 <span className="font-mono">{d.action}</span>
                <span className="text-ink-mute ml-2">@{formatDbTime(d.at)}</span>
                {why && <span className="text-ink-mute block mt-0.5">{why}</span>}
              </>
            );
          })()}
          <details className="mt-1">
            <summary className="cursor-pointer text-micro text-ink-mute">查看原始 期望/实况</summary>
            <div className="mt-1 rounded bg-paper px-2 py-1 font-mono text-micro text-ink-mute break-all whitespace-pre-wrap">
              期望：{JSON.stringify(dev.shadow.desired)}
              {'\n'}实况：{JSON.stringify(live ?? null)}
            </div>
          </details>
        </div>
      )}

      <div className="mt-2 pt-2 border-t flex items-center gap-3 flex-wrap">
        <label className="text-mini text-ink-mute inline-flex items-center gap-1 cursor-pointer">
          <input type="checkbox" checked={dev.authorized} disabled={busy === 'auth' || locked} onChange={e => void toggleAuth(e.target.checked)} />
          允许控制
        </label>
        {/* zx_20261208_1 S2「能力驱动」：动作按钮**由设备自述能力派生**（目录真源：core/devices/action-catalog.ts）——
            高频动作露在外面、其余折叠进「更多」；表外能力如实标「能力未识别」，**不回落**成开/关。
            ⚠ 本处只决定"显示哪个按钮"；能不能下发仍由服务端授权闸（`deviceControlVerdict`）裁定。 */}
        {(() => {
          const { primary, more, unknown } = splitRowActions(dev.capabilities);
          const btnClass = (o: DeviceActionOption, isFirst: boolean) => o.needsArg || !isFirst
            ? 'border border-line-strong text-ink-soft hover:bg-paper'
            : 'bg-ok text-paper hover:bg-ok';
          const actionBtn = (o: DeviceActionOption, isFirst: boolean) => (
            <button key={o.action}
              onClick={() => { if (o.needsArg) { setArgFor(o); setArgValue(''); } else void control(o.action); }}
              disabled={busy != null || locked}
              title={o.needsArg
                ? `${o.label}（${o.action}）：需填 ${o.argKey ?? 'value'} 后再下发`
                : `下发 ${o.action}（设备自述能力）`}
              className={`inline-flex items-center gap-1 text-mini px-2 py-0.5 rounded disabled:opacity-50 ${btnClass(o, isFirst)}`}>
              <ActionIcon icon={o.icon} className="w-3 h-3" />
              {busy === o.action ? '下发中…' : o.label}
              {o.needsArg && <span className="text-micro text-ink-mute">…</span>}
            </button>
          );
          return (
            <>
              {primary.map((o, i) => actionBtn(o, i === 0))}
              {more.length > 0 && (
                <details className="inline-block">
                  <summary className="inline-flex items-center gap-1 text-mini px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper cursor-pointer list-none">
                    更多（{more.length}）<ChevronDown className="w-3 h-3" />
                  </summary>
                  <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                    {more.map(o => actionBtn(o, false))}
                  </div>
                </details>
              )}
              {unknown.length > 0 && (
                <span className="text-micro text-warn"
                  title={`设备自述了这些词，但动作目录不认识：${unknown.map(o => o.action).join(' · ')}——按原词手工下发，不替它猜成开/关`}>
                  能力未识别：{unknown.map(o => o.action).join(' · ')}
                </span>
              )}
              {primary.length === 0 && more.length === 0 && unknown.length === 0 && (
                <span className="text-micro text-warn"
                  title="设备未自述任何能力：面板不生成动作按钮（不替设备猜开/关）；可在下方联动规则里手工输入动作词">
                  能力未识别（设备未自述能力）
                </span>
              )}
            </>
          );
        })()}
        {/* S2：需参数的动作点开后内联填参数（不在列表行替他瞎填默认值）。 */}
        {argFor && (
          <div className="w-full mt-1 flex items-center gap-2 flex-wrap">
            <span className="text-mini text-ink-mute">{argFor.label}（{argFor.action}）参数 {argFor.argKey ?? 'value'}：</span>
            <input autoFocus value={argValue} onChange={e => setArgValue(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') void submitArg();
                else if (e.key === 'Escape') { setArgFor(null); setArgValue(''); }
              }}
              placeholder={argFor.argKey === 'temperature' ? '如 26' : '数值或文本'}
              className="text-xs px-2 py-1 rounded border border-line-strong w-24" />
            <button onClick={() => void submitArg()} disabled={busy != null || locked}
              className="text-mini px-2 py-0.5 bg-sidebar text-sidebar-ink rounded hover:bg-sidebar disabled:opacity-50">下发</button>
            <button onClick={() => { setArgFor(null); setArgValue(''); }}
              className="text-mini px-2 py-0.5 border border-line-strong rounded hover:bg-paper">取消</button>
            <span className="text-micro text-ink-mute">回车下发 · Esc 取消；参数原样透传，范围由适配层校验</span>
          </div>
        )}
        {/* zx_20261022_3 批三: 逐设备探活（只有 http 设备有这一问；诊断不是控制，不受授权闸约束）。 */}
        {dev.protocol === 'http' && (
          <button onClick={() => void testHttp()} disabled={busy != null}
            className="inline-flex items-center gap-1 text-mini px-2 py-0.5 border border-line-strong rounded hover:bg-paper disabled:opacity-50"
            title="对该设备的 HTTP 端点发一次有界 GET，看它答不答、答什么状态码">
            <Radio className="w-3 h-3" />{busy === 'test' ? '测试中…' : '测试连接'}
          </button>
        )}
        <span className="text-micro text-ink-mute">能否下发由服务端授权闸裁定；门锁/安防类本轮不开放写操作</span>
      </div>
      <TestResultLine r={testResult} />
      {msg && <div className={`mt-1.5 text-mini ${msg.ok ? 'text-ok' : 'text-warn'}`}>{msg.text}</div>}
    </Section>
  );
}

/**
 * zx_20261016_2 批三（维特根斯坦·意义即用法）: 留痕行**前置「来源」标签**——一行先答"谁按的"，再答"按了什么"。
 *
 * 来源一律取 `actor_kind`（本轮新增的**唯一**身份列，**写入时定**，**不在读时猜**）：
 *   · `task`     ⇒ 任务「标题」· 项目「名」（`taskRefs` 读时现查；查无 ⇒ 回退 id 前缀）
 *   · `external` ⇒ 外部终端「名」（`terminalRefs` 读时现查；查无 ⇒ 回退 id 前缀）
 *   · `panel`    ⇒ 面板手动（本地按钮，无外部引用）
 *   · `rule`     ⇒ 本机联动规则（`actor_ref` = 规则 id）
 *   · `''`       ⇒ **整段不渲染**（本轮之前的历史行没有身份列——"认不出"就不假装认得出；
 *                    `database.ts` 已按**事实**把 `task_id != ''` 的旧行回填成 `task`：那时只有任务路带 id）
 * ⚠ 与设备列**同一把尺**：存 id、名字读时现查（名字会变，快照即失真）；查无即如实回退 8 位前缀。
 */
function SourceChip({ a, taskRef, terminalName }: { a: DeviceActionRow; taskRef?: TaskRef; terminalName?: string }) {
  if (a.actor_kind === 'panel') {
    return <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-mute shrink-0">面板手动</span>;
  }
  if (a.actor_kind === 'external') {
    return (
      <span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent shrink-0 inline-flex items-center">
        {terminalName !== undefined
          ? <span className="truncate max-w-[14rem]" title={`终端 id：${a.actor_ref}`}>外部终端「{terminalName}」</span>
          : <span className="font-mono truncate max-w-[8rem]" title={`终端已不在库：${a.actor_ref}`}>外部终端 {a.actor_ref.slice(0, 8)}</span>}
      </span>
    );
  }
  if (a.actor_kind === 'rule') {
    return <span className="text-micro px-1.5 py-0.5 rounded bg-ok-soft text-ok shrink-0" title={`规则 id：${a.actor_ref}`}>联动规则</span>;
  }
  if (a.actor_kind === 'task') {
    return (
      <span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent shrink-0 inline-flex items-center">
        {taskRef
          ? <span className="truncate max-w-[16rem]" title={`任务 id：${a.actor_ref}`}>任务「{taskRef.title}」{taskRef.projectName ? ` · 项目「${taskRef.projectName}」` : ''}</span>
          : <span className="font-mono truncate max-w-[8rem]" title={`任务已不在库：${a.actor_ref}`}>任务 {a.actor_ref.slice(0, 8)}</span>}
      </span>
    );
  }
  return null;
}

/**
 * zx_20261014_1 批一（道德经·名可名非常名）: 留痕**显名**——`alias || name`（取**当前**台账值）。
 *   `dev` 由页面按 `device_id` 从台账现查（不把名字冗余存进 `wa_device_actions`：名字会变，
 *   冗余存的是"当时的名字"，与"我们此刻叫它什么"是两件事——留痕记的是**动作**，不是名字的快照）。
 * ⚠ **设备已不在台账**时**回退**印 id 前 8 位（不假装它还在，也不凭空造名）。
 *
 * zx_20261014_3 批一（维特根斯坦·意义即用法 / 罗尔斯·同一把尺）: 任务列用同一条规则（现查、查无回退前缀）。
 * zx_20261016_2 批三: 任务列**前移为行首来源标签**（与外部终端/面板同处一列）——"谁在按"是**第一问**。
 */
function AuditRow({ a, dev, taskRef, terminalName }: { a: DeviceActionRow; dev?: AnsDevice; taskRef?: TaskRef; terminalName?: string }) {
  return (
    <div className="flex items-center gap-2 text-mini text-ink-mute py-1 border-b border-line last:border-0">
      <SourceChip a={a} taskRef={taskRef} terminalName={terminalName} />
      <ResultBadge result={a.result} />
      <span className="font-mono text-ink-soft">{a.action}</span>
      {dev
        ? <span className="text-ink-soft truncate max-w-[12rem]" title={`${deviceCallName(dev)}（设备 id：${a.device_id}）`}>{deviceCallName(dev)}</span>
        : <span className="text-ink-mute font-mono truncate max-w-[10rem]" title={`设备已不在台账：${a.device_id}`}>{a.device_id.slice(0, 8)}</span>}
      <span className="ml-auto text-ink-mute">{formatDbTime(a.created_at)}</span>
    </div>
  );
}

/**
 * zx_20261013_1 批五: **MQTT 接入配置**（适配层首切片的入口）。
 *
 * ⚠ 界面**不自写判据**（承 M10-H）：能否连接/是否装了客户端一律取 main 侧 `devices:mqtt_status` 的如实回包。
 * ⚠ **默认关**：连 broker 是可被察觉的网络行为，须人开（康德·自由以他人自由为界）。
 */
function MqttConfigBlock({ locked }: { locked: boolean }) {
  const [status, setStatus] = useState<MqttStatusPayload | null>(null);
  const [broker, setBroker] = useState('');
  const [topic, setTopic] = useState('');
  const [enabled, setEnabled] = useState(false);
  // zx_20261022_3 批三: 认证与 TLS——密码**只写不读**（输入框留空=不修改；回包只说"已配/未配"）。
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [tls, setTls] = useState(false);
  const [rejectUnauthorized, setRejectUnauthorized] = useState(true);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<DeviceTestResult | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await devicesApi.mqttStatus();
      setStatus(s);
      setBroker(s.broker ?? '');
      setTopic(s.discoveryTopic);
      setEnabled(s.enabled);
      setUsername(s.username);
      setTls(s.tls);
      setRejectUnauthorized(s.rejectUnauthorized);
    } catch (e) {
      setMsg((e as Error)?.message || '读取 MQTT 配置失败');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    setBusy('save'); setMsg(null);
    try {
      await invoke('settings:set', 'device.mqtt.broker', broker.trim());
      await invoke('settings:set', 'device.mqtt.discovery_topic', topic.trim());
      await invoke('settings:set', 'device.mqtt.enabled', enabled ? '1' : '0');
      await invoke('settings:set', 'device.mqtt.username', username.trim());
      await invoke('settings:set', 'device.mqtt.tls', tls ? '1' : '0');
      await invoke('settings:set', 'device.mqtt.reject_unauthorized', rejectUnauthorized ? '1' : '0');
      // 密码留空 = 保持原值（与三方云 Secret 同一约定）——不拿空串抹掉已配的密码。
      if (password !== '') await invoke('settings:set', 'device.mqtt.password', password);
      setPassword('');
      await load();
      setMsg('已保存。若「发现」已在跑，请先「停止发现」再「开始发现」，MQTT 才会接入。');
    } catch (e) {
      setMsg((e as Error)?.message || '保存失败');
    } finally { setBusy(null); }
  }

  /** 用**当前已保存**的配置测一次（不含未保存的输入——否则测的不是将生效的那份）。 */
  async function test() {
    setBusy('test'); setMsg(null); setTestResult(null);
    try {
      setTestResult(await devicesApi.test('mqtt'));
    } catch (e) {
      setMsg((e as Error)?.message || '测试失败');
    } finally { setBusy(null); }
  }

  /** zx_20261104_3 M5: 清空渠道配置**永远允许**（不受档位闸）——历史残留必须清得掉。 */
  async function clearAll() {
    setBusy('save'); setMsg(null);
    try {
      const pairs: Array<[string, string]> = [
        ['device.mqtt.broker', ''], ['device.mqtt.discovery_topic', ''],
        ['device.mqtt.username', ''], ['device.mqtt.enabled', '0'], ['device.mqtt.tls', '0'],
      ];
      for (const [k, v] of pairs) await invoke('settings:set', k, v);
      setPassword('');
      await load();
      setMsg('已清空 MQTT 配置。');
    } catch (e) {
      setMsg((e as Error)?.message || '清空失败');
    } finally { setBusy(null); }
  }

  return (
    <div className="mb-4 rounded-control border border-line bg-paper px-4 py-3">
      <div className="flex items-center gap-2 mb-1.5">
        <Radio className="w-4 h-4 text-ink-mute" />
        <span className="text-sm font-medium text-ink">MQTT 设备接入</span>
        <span className="text-micro px-1.5 py-0.5 rounded bg-line text-ink-soft">Beta</span>
        {status && (
          <span className={`text-micro px-1.5 py-0.5 rounded ${status.clientAvailable ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}>
            {status.clientAvailable ? 'MQTT 客户端已安装' : 'MQTT 客户端未安装'}
          </span>
        )}
      </div>
      <p className="text-mini text-ink-mute mb-2">
        连上局域网 MQTT broker 后，设备在「发现主题」上**保留发布**自述 JSON，即可被本机发现、授权与控制。
        <b>默认关闭</b>——连 broker 是可被察觉的网络行为；设备能力一律取它自述，发现不等于授权。
      </p>
      {locked && (
        <p className="text-mini text-warn bg-warn-soft border border-warn/30 rounded px-2 py-1 mb-2">
          当前档位不可保存渠道配置（「设备发现」归专业版）。**清空仍可用**——避免历史残留清不掉。
        </p>
      )}
      <div className="flex items-center gap-2 flex-wrap mb-1.5">
        <input value={broker} onChange={e => setBroker(e.target.value)} placeholder="192.168.1.9:1883"
          className="text-xs px-2 py-1 rounded border border-line-strong w-52 font-mono" />
        <input value={topic} onChange={e => setTopic(e.target.value)} placeholder="workerant/discovery/#"
          className="text-xs px-2 py-1 rounded border border-line-strong w-[14rem] font-mono" />
        <label className="text-mini text-ink-soft inline-flex items-center gap-1 cursor-pointer">
          <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
          启用 MQTT 发现
        </label>
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <input value={username} onChange={e => setUsername(e.target.value)} placeholder="用户名（可选）" autoComplete="off"
          className="text-xs px-2 py-1 rounded border border-line-strong w-40 font-mono" />
        <input type="password" value={password} onChange={e => setPassword(e.target.value)}
          placeholder={status?.passwordSet ? '密码已配置（留空不修改）' : '密码（可选）'}
          className="text-xs px-2 py-1 rounded border border-line-strong w-48 font-mono" autoComplete="new-password" />
        <label className="text-mini text-ink-soft inline-flex items-center gap-1 cursor-pointer" title="broker 走 TLS（mqtts://；缺端口时用 8883）">
          <input type="checkbox" checked={tls} onChange={e => setTls(e.target.checked)} />
          TLS
        </label>
        <label className={`text-mini inline-flex items-center gap-1 ${tls ? 'text-ink-soft cursor-pointer' : 'text-ink-mute'}`}
          title="TLS 下是否校验 broker 证书；缺省校验，关掉须你显式勾选（自签名证书才需要）">
          <input type="checkbox" checked={rejectUnauthorized} disabled={!tls}
            onChange={e => setRejectUnauthorized(e.target.checked)} />
          校验证书
        </label>
        <button onClick={() => void save()} disabled={busy != null || locked}
          title={locked ? '专业版能力：当前档位不可保存渠道配置（清空仍可用）' : '保存 MQTT 配置'}
          className="text-mini px-2.5 py-1 rounded bg-sidebar text-sidebar-ink hover:bg-sidebar disabled:opacity-50">
          {busy === 'save' ? '保存中…' : '保存'}
        </button>
        <button onClick={() => void clearAll()} disabled={busy != null}
          title="清空 MQTT 渠道配置（清空不受档位限制）"
          className="text-mini px-2.5 py-1 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50">
          清空
        </button>
        <button onClick={() => void test()} disabled={busy != null || locked || status?.broker == null}
          className="text-mini px-2.5 py-1 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50"
          title={locked ? '专业版能力：当前档位不可测试渠道' : status?.broker == null ? '请先填写 broker 并保存' : '用已保存的配置连一次 broker（不产生设备改动）'}>
          {busy === 'test' ? '测试中…' : '测试连接'}
        </button>
      </div>
      <TestResultLine r={testResult} />
      {msg && <div className="mt-1.5 text-mini text-ink-soft">{msg}</div>}
    </div>
  );
}

/**
 * zx_20261015_3 批二/批四（道德经·不出户知天下）: **Home Assistant 标准桥**配置。
 *
 * ⚠ broker **与上面的 MQTT 卡共用**（HA 的 Mosquitto add-on 就是那个 broker）——此处只配开关与前缀。
 * ⚠ **默认关**（承 MQTT 卡同理）：连 broker 是可被察觉的网络行为，须人开。
 * ⚠ 界面**不自写判据**：接没接上、前缀是什么一律取 `devices:mqtt_status` 的如实回包。
 */
function HaConfigBlock({ locked }: { locked: boolean }) {
  const [prefix, setPrefix] = useState('homeassistant');
  const [enabled, setEnabled] = useState(false);
  const [broker, setBroker] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<DeviceTestResult | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await devicesApi.mqttStatus();
      setPrefix(s.ha.prefix);
      setEnabled(s.ha.enabled);
      setBroker(s.broker);
    } catch (e) {
      setMsg((e as Error)?.message || '读取 HA 桥配置失败');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    setBusy('save'); setMsg(null);
    try {
      await invoke('settings:set', 'device.ha.prefix', prefix.trim());
      await invoke('settings:set', 'device.ha.enabled', enabled ? '1' : '0');
      await load();
      setMsg('已保存。若「发现」已在跑，请先「停止发现」再「开始发现」，HA 桥才会接入。');
    } catch (e) {
      setMsg((e as Error)?.message || '保存失败');
    } finally { setBusy(null); }
  }

  /** 用与 MQTT 卡**共用**的 broker 测一次（订阅 `<prefix>/#`，数一下现有保留消息）。 */
  async function test() {
    setBusy('test'); setMsg(null); setTestResult(null);
    try {
      setTestResult(await devicesApi.test('ha'));
    } catch (e) {
      setMsg((e as Error)?.message || '测试失败');
    } finally { setBusy(null); }
  }

  /** zx_20261104_3 M5: 清空/停用 HA 桥**永远允许**（空值不过档位闸）。 */
  async function clearAll() {
    setBusy('save'); setMsg(null);
    try {
      await invoke('settings:set', 'device.ha.prefix', '');
      await invoke('settings:set', 'device.ha.enabled', '0');
      await load();
      setMsg('已清空并停用 HA 桥配置。');
    } catch (e) {
      setMsg((e as Error)?.message || '清空失败');
    } finally { setBusy(null); }
  }

  return (
    <div className="mb-4 rounded-control border border-ok/30 bg-ok-soft px-4 py-3">
      <div className="flex items-center gap-2 mb-1.5">
        <Home className="w-4 h-4 text-ok" />
        <span className="text-sm font-medium text-ink">Home Assistant 标准桥</span>
        <span className="text-micro px-1.5 py-0.5 rounded bg-ok-soft text-ok">HA</span>
        {broker == null && <span className="text-micro px-1.5 py-0.5 rounded bg-warn-soft text-warn">未配置 broker（须先在上方 MQTT 卡填写）</span>}
      </div>
      <p className="text-mini text-ok mb-2">
        连上**用户自己的** Home Assistant（MQTT Discovery 标准协议）后，HA 已接入的**数百品牌**设备自动出现在台账——
        一条缝，零厂商对接。前缀缺省 <code className="font-mono">homeassistant</code>。
        <b>默认关闭</b>，broker 与上方 MQTT 卡共用；在线态只由设备可用性事件（LWT）回填，**不**从发现载荷推断。
      </p>
      {locked && (
        <p className="text-mini text-warn bg-warn-soft border border-warn/30 rounded px-2 py-1 mb-2">
          当前档位不可保存渠道配置（「设备发现」归专业版）。**清空/停用仍可用**。
        </p>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        <input value={prefix} onChange={e => setPrefix(e.target.value)} placeholder="homeassistant"
          className="text-xs px-2 py-1 rounded border border-line-strong w-48 font-mono" />
        <label className="text-mini text-ink-soft inline-flex items-center gap-1 cursor-pointer">
          <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
          启用 HA 桥
        </label>
        <button onClick={() => void save()} disabled={busy != null || locked}
          title={locked ? '专业版能力：当前档位不可保存渠道配置（清空仍可用）' : '保存 HA 桥配置'}
          className="text-mini px-2.5 py-1 rounded bg-ok text-paper hover:bg-ok disabled:opacity-50">
          {busy === 'save' ? '保存中…' : '保存'}
        </button>
        <button onClick={() => void clearAll()} disabled={busy != null}
          title="清空并停用 HA 桥配置（清空不受档位限制）"
          className="text-mini px-2.5 py-1 rounded border border-ok/30 text-ok hover:bg-ok-soft disabled:opacity-50">
          清空
        </button>
        <button onClick={() => void test()} disabled={busy != null || locked || broker == null}
          className="text-mini px-2.5 py-1 rounded border border-ok/30 text-ok hover:bg-ok-soft disabled:opacity-50"
          title={locked ? '专业版能力：当前档位不可测试渠道' : broker == null ? '请先在上方 MQTT 卡填写 broker' : '用共用 broker 连一次并订阅 HA 发现主题'}>
          {busy === 'test' ? '测试中…' : '测试连接'}
        </button>
      </div>
      <TestResultLine r={testResult} />
      {msg && <div className="mt-1.5 text-mini text-ok">{msg}</div>}
    </div>
  );
}

/**
 * zx_20261018_1 批五「落」（王阳明·知行合一 / 道德经·图难于其易）: **意图演练**——先说"哪个房间、什么感受"，
 * 看见**排好的下一步**（步骤 + 理由 + 被略过的设备及原因），再决定执不执行。
 *
 * ⚠ 预览**不碰设备**：只落一条计划（服务端 `devices:intent_preview`，零设备动作）。
 * ⚠ 执行**认领那份固定计划**（不重规划、只执行一次、120 秒内有效）——预览后被取消授权的设备
 *   仍会走到 K-6：该步如实失败并留 `denied` 审计行，而不是被悄悄滤掉。
 * ⚠ "能不能做"由服务端判据（K-6 + Team 闸）定；界面只呈现回包，不自写第二份判据。
 */
const FEELING_OPTIONS: Array<{ value: 'hot' | 'cold' | 'dark' | 'bright'; label: string }> = [
  { value: 'hot', label: '有点热' },
  { value: 'cold', label: '有点冷' },
  { value: 'dark', label: '太暗了' },
  { value: 'bright', label: '想更亮' },
];

/**
 * zx_20261104_3 M4「离家」：两类场景共用同一块面板——切换只换意图名与参数字段，
 * 预览/执行两跳仍走 `devices:intent_preview` / `devices:intent_execute`（判据全在 main）。
 */
const INTENT_SCENES: Array<{ id: 'home.comfort' | 'home.away' | 'home.ask'; label: string }> = [
  { id: 'home.comfort', label: '居家舒适' },
  { id: 'home.away', label: '离家' },
  // zx_20261129_4 甲：自由文本——说一句人话，由本机规则优先、模型兜底解析成计划。
  { id: 'home.ask', label: '说一句' },
];

function IntentSceneBlock({ devices, locked }: { devices: AnsDevice[]; locked: boolean }) {
  const [scene, setScene] = useState<'home.comfort' | 'home.away' | 'home.ask'>('home.comfort');
  const [room, setRoom] = useState('');
  const [text, setText] = useState('');
  const [feeling, setFeeling] = useState<'hot' | 'cold' | 'dark' | 'bright'>('hot');
  const [busy, setBusy] = useState<'preview' | 'execute' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [plan, setPlan] = useState<{ planId: string; expiresIn: number; steps: Array<{ call_name: string; action: string; args?: Record<string, unknown>; reason?: string }>; skipped: Array<{ call_name: string; reason: string }>; source?: 'rule' | 'model'; sourceLabel?: string } | null>(null);
  // zx_20261029_2 M2：「模型辅助解析」开关（缺省开）——规则排不出时才让模型补一份计划；
  //   写 `device.intent_model_fallback`，main 侧 settings:changed 广播回本页，即时生效。
  const settings = useSettings();
  const modelFallbackOn = boolSetting(settings['device.intent_model_fallback']);
  async function toggleModelFallback() {
    try {
      await invoke('settings:set', 'device.intent_model_fallback', modelFallbackOn ? 'false' : 'true');
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '开关保存失败' });
    }
  }
  // zx_20261029_2 M5: 失败时的**下一步**——直接呈现 main 给的 `message`（已含"去授权/去分房间/品类未识别"），
  //   渲染层**不另造**第二份失败文案表；只在 main 明确给出三类可行动原因码时才单独点亮。
  const [planNext, setPlanNext] = useState<string | null>(null);
  const [results, setResults] = useState<Array<{ call_name: string; action: string; ok: boolean; result?: string; error?: string }> | null>(null);
  // 房间名从台账里**人指派的**房间去重取得（不是发现提示、也不猜别的房间）。
  const rooms = Array.from(new Set(devices.map(d => (d.room ?? '').trim()).filter(Boolean)));

  function switchScene(next: 'home.comfort' | 'home.away' | 'home.ask') {
    setScene(next);
    setPlan(null); setPlanNext(null); setResults(null); setMsg(null);
  }

  async function preview() {
    const r = room.trim();
    // 舒适必须给房间；离家房间可空＝全屋；说一句可以只给句子（房间可留空，由 main 从句子推断）。
    if (scene === 'home.comfort' && !r) { setMsg({ ok: false, text: '先填写或选择房间名' }); return; }
    if (scene === 'home.ask' && !text.trim()) { setMsg({ ok: false, text: '先说一句要做什么' }); return; }
    setBusy('preview'); setMsg(null); setPlan(null); setPlanNext(null); setResults(null);
    try {
      const p = scene === 'home.comfort'
        ? await devicesApi.intentPreview({ intent: scene, params: { room: r, feeling } })
        : scene === 'home.away'
          ? await devicesApi.intentPreview({ intent: scene, params: r ? { room: r } : {} })
          : await devicesApi.intentPreview({ intent: scene, params: { text: text.trim(), ...(r ? { room: r } : {}) } });
      setPlan(p);
    } catch (e) {
      const text2 = (e as Error)?.message || '预览失败';
      // 可行动失败码由 main 定义（与门外/工具同一条解析链）——原样显示它给的下一步说明。
      const code = e instanceof IpcError ? e.code : '';
      if (code === 'ROOM_UNASSIGNED' || code === 'NO_RECOGNIZED_KIND' || code === 'NO_CONTROLLABLE_DEVICE' || code === 'NO_DEVICES'
        || code === 'ROOM_REQUIRED' || code === 'NO_RULE_MATCH') {
        setPlanNext(text2);
      } else {
        setMsg({ ok: false, text: text2 });
      }
    } finally { setBusy(null); }
  }

  async function execute() {
    if (!plan) return;
    setBusy('execute'); setMsg(null);
    try {
      const r = await devicesApi.intentExecute(plan.planId);
      setResults(r.steps);
      const failed = r.steps.filter(s => !s.ok).length;
      setMsg(r.status === 'executed'
        ? { ok: true, text: '全部步骤执行成功。' }
        : { ok: false, text: `${failed} 步未成功——结果如实记录，已执行的步骤不回滚。` });
      // 计划只执行一次：跑完（无论成败）即清掉，重来须重新预览。
      setPlan(null);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '执行失败' });
      setPlan(null);
    } finally { setBusy(null); }
  }

  return (
    <div className="mb-4 rounded-control border border-plum/30 bg-plum-soft px-4 py-3">
      <div className="flex items-center gap-2 mb-1.5 flex-wrap">
        <Home className="w-4 h-4 text-plum" />
        <span className="text-sm font-medium text-ink">意图演练</span>
        {INTENT_SCENES.map(s => (
          <button key={s.id} onClick={() => switchScene(s.id)} disabled={busy != null}
            className={`text-micro px-2 py-0.5 rounded border ${scene === s.id
              ? 'border-plum/30 bg-plum text-paper'
              : 'border-plum/30 bg-surface text-plum hover:bg-plum-soft'}`}>
            {s.label}
          </button>
        ))}
        <span className="text-micro px-1.5 py-0.5 rounded bg-plum-soft text-plum">{scene}</span>
        {scene !== 'home.away' ? (
          <button onClick={() => void toggleModelFallback()}
            className={`ml-auto text-micro px-2 py-0.5 rounded border ${modelFallbackOn ? 'border-plum/30 text-plum bg-surface' : 'border-line-strong text-ink-mute bg-paper'}`}
            title="规则排不出、且房间里有可担保的设备时，让模型补一份计划（仍逐个过安全闸）；关掉则只用规则表">
            模型辅助解析：{modelFallbackOn ? '开' : '关'}
          </button>
        ) : (
          <span className="ml-auto text-micro px-2 py-0.5 rounded border border-line-strong text-ink-mute bg-paper"
            title="离家是安全动作：只按确定性规则表执行，不交给模型自由发挥">
            离家只走规则
          </span>
        )}
      </div>
      <p className="text-mini text-plum mb-2">
        {scene === 'home.comfort'
          ? '说一句"哪个房间、什么感受"，先看**排好的步骤与理由**，再决定执行。只动**同房间**且**已授权**的设备；其余设备如实列在「已略过」里。'
          : scene === 'home.away'
            ? '离家：关灯 → 关空调 → 关风扇 → 关窗帘；**不动开关/插座**（避免误关冰箱等）。房间留空＝全屋。'
            : '把一句话交给本机解析（规则优先、模型兜底）：如「客厅有点热」「把客厅灯关了」「我出门了」。先看步骤与理由，再决定执行；房间可留空，由句子推断。'}
        预览不碰设备，计划 120 秒内有效、只执行一次。
      </p>
      <div className="flex items-center gap-2 flex-wrap">
        {scene === 'home.ask' && (
          <input value={text} onChange={e => setText(e.target.value)} maxLength={500}
            placeholder="说一句，如：客厅有点热"
            className="text-xs px-2 py-1 rounded border border-line-strong flex-1 min-w-48" />
        )}
        <input value={room} onChange={e => setRoom(e.target.value)} list="intent-room-options"
          placeholder={scene === 'home.comfort' ? '房间（如 客厅）' : scene === 'home.ask' ? '房间（可留空）' : '房间（留空＝全屋）'}
          className="text-xs px-2 py-1 rounded border border-line-strong w-40" />
        <datalist id="intent-room-options">
          {rooms.map(r => <option key={r} value={r} />)}
        </datalist>
        {scene === 'home.comfort' && (
          <select value={feeling} onChange={e => setFeeling(e.target.value as typeof feeling)}
            className="text-xs px-2 py-1 rounded border border-line-strong bg-surface">
            {FEELING_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        )}
        <button onClick={() => void preview()} disabled={busy != null}
          className="text-mini px-2.5 py-1 rounded bg-plum text-paper hover:bg-plum disabled:opacity-50">
          {busy === 'preview' ? '规划中…' : '预览计划'}
        </button>
        <button onClick={() => void execute()} disabled={busy != null || locked || !plan}
          className="text-mini px-2.5 py-1 rounded border border-plum/30 text-plum hover:bg-plum-soft disabled:opacity-50"
          title={locked ? '团队版能力：当前档位不可执行' : plan ? '执行这份计划（只执行一次）' : '先预览取得计划'}>
          {busy === 'execute' ? '执行中…' : '执行计划'}
        </button>
      </div>

      {plan && (
        <div className="mt-2 rounded border border-plum/30 bg-surface px-3 py-2">
          <div className="text-mini text-ink-mute mb-1">
            命中 {plan.steps.length} 台设备，将按下列顺序执行（计划 {plan.expiresIn} 秒内有效）
            {/* zx_20261029_2 M2/M5: 计划由谁排出，标注取 main 回包的 `sourceLabel`（本页不另造词表）。
                模型兜底时这里显示「模型辅助解析」；模型排出的步骤仍逐个过安全闸。 */}
            {plan.sourceLabel && (
              <span className="ml-1 text-plum"
                title="计划由规则表或模型辅助解析给出；模型排出的步骤仍逐个过设备安全闸">
                · {plan.sourceLabel}
              </span>
            )}
          </div>
          <ol className="list-decimal pl-5 space-y-0.5">
            {plan.steps.map((s, i) => (
              <li key={`${s.call_name}-${i}`} className="text-mini text-ink-soft">
                <span className="font-medium">{s.call_name}</span>
                <span className="font-mono text-ink-mute ml-1">{s.action}</span>
                {s.args && <span className="text-ink-mute ml-1">{JSON.stringify(s.args)}</span>}
                {s.reason && <div className="text-ink-mute">{s.reason}</div>}
              </li>
            ))}
          </ol>
          {plan.skipped.length > 0 && (
            <div className="mt-1.5 text-mini text-warn">
              已略过：{plan.skipped.map((s, i) => <div key={`${s.call_name}-${i}`}>· {s.call_name}：{s.reason}</div>)}
            </div>
          )}
        </div>
      )}

      {planNext && (
        <div className="mt-2 rounded border border-warn/30 bg-warn-soft px-3 py-2 text-mini text-warn">
          <div className="font-medium mb-0.5">这次没能排出计划 · 下一步</div>
          <div>{planNext}</div>
        </div>
      )}

      {results && (
        <div className="mt-2 rounded border border-line bg-surface px-3 py-2">
          <div className="text-mini text-ink-mute mb-1">执行结果（逐步如实）</div>
          {results.map((r, i) => (
            <div key={`${r.call_name}-${i}`} className="text-mini flex items-center gap-2">
              <ResultBadge result={r.ok ? 'ok' : 'error'} />
              <span className="font-medium">{r.call_name}</span>
              <span className="font-mono text-ink-mute">{r.action}</span>
              <span className="text-ink-mute truncate" title={r.result ?? r.error ?? ''}>{r.result ?? r.error ?? ''}</span>
            </div>
          ))}
        </div>
      )}

      {msg && <div className={`mt-1.5 text-mini ${msg.ok ? 'text-ok' : 'text-warn'}`}>{msg.text}</div>}
    </div>
  );
}

/** zx_20261121_2 M6：设备联动规则（本机用户资产；Team `device_control` 闸）。 */
function DeviceRulesSection({ devices, locked }: { devices: AnsDevice[]; locked: boolean }) {
  const [rules, setRules] = useState<DeviceRule[]>([]);
  const [runs, setRuns] = useState<RuleRunRow[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'device_state' | 'time'>('device_state');
  const [triggerId, setTriggerId] = useState(devices[0]?.id ?? '');
  const [attrKey, setAttrKey] = useState('state');
  const [op, setOp] = useState<'eq' | 'ne' | 'gt' | 'lt' | 'contains'>('eq');
  const [value, setValue] = useState('');
  const [at, setAt] = useState('08:00');
  const [days, setDays] = useState('');
  const [actionId, setActionId] = useState(devices.find(d => d.authorized && d.controllable)?.id ?? devices[0]?.id ?? '');
  const [action, setAction] = useState('');
  const [cooldown, setCooldown] = useState('60');
  const [preview, setPreview] = useState<RulePreview | null>(null);

  const load = useCallback(async () => {
    try { const d = await devicesApi.rulesList(); setRules(d.rules); setRuns(d.runs); setErr(''); }
    catch (e) { setErr((e as Error)?.message || String(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const actionDev = devices.find(d => d.id === actionId);
  // zx_20261208_1 S2: **复用同一份动作目录**（与列表行动作按钮同一真源 `deviceActionOptions`）——
  //   抽屉不再自己取 `capabilities` 原文当选项，让两处显示同一套标签（否则抽屉说 set_temperature、列表行说「调温」）。
  const actionOptions = deviceActionOptions(actionDev?.capabilities ?? []);
  const unknownActionWords = actionOptions.filter(o => !o.known).map(o => o.action);
  const deviceName = (id: string) => devices.find(d => d.id === id)?.name || id.slice(0, 8);

  function ruleInput(): Record<string, unknown> {
    return {
      name: name.trim() || '未命名规则',
      trigger: kind === 'time'
        ? { type: 'time', at, ...(days.trim() ? { days: days.split(/[，,]/).map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n >= 0 && n <= 6) } : {}) }
        : { type: 'device_state', deviceId: triggerId, key: attrKey || 'state', op, value },
      action: { type: 'device', deviceId: actionId, action: action.trim() },
      cooldownSec: Number(cooldown) || 60,
    };
  }

  async function create(): Promise<void> {
    setBusy(true); setErr('');
    try { await devicesApi.ruleCreate(ruleInput()); await load(); setOpen(false); setName(''); setValue(''); }
    catch (e) { setErr((e as Error)?.message || String(e)); }
    finally { setBusy(false); }
  }
  async function test(): Promise<void> {
    setBusy(true); setErr(''); setPreview(null);
    try { const r = await devicesApi.rulePreview({ input: ruleInput() }); setPreview(r.preview); }
    catch (e) { setErr((e as Error)?.message || String(e)); }
    finally { setBusy(false); }
  }
  async function toggle(r: DeviceRule): Promise<void> {
    try { await devicesApi.ruleToggle(r.id, !r.enabled); await load(); }
    catch (e) { setErr((e as Error)?.message || String(e)); }
  }
  async function remove(r: DeviceRule): Promise<void> {
    if (!(await confirmDialog({ title: `删除联动规则「${r.name}」？` }))) return;
    try { await devicesApi.ruleDelete(r.id); await load(); }
    catch (e) { setErr((e as Error)?.message || String(e)); }
  }

  const triggerText = (r: DeviceRule) => r.trigger.type === 'time'
    ? `每天 ${r.trigger.at}${r.trigger.days?.length ? `（周${r.trigger.days.join('/')}）` : ''}`
    : `${deviceName(r.trigger.deviceId)} ${r.trigger.key || 'state'} ${r.trigger.op} ${r.trigger.value}`;

  return (
    <Section padded={false} className="p-4">
      <div className="flex items-center justify-between mb-2">
        <h3 className="font-semibold flex items-center gap-2"><Router className="w-4 h-4 text-ok"/>联动规则 <span className="text-xs font-normal text-ink-mute">（{rules.filter(r => r.enabled).length}/{rules.length} 启用）</span></h3>
        <button type="button" onClick={() => setOpen(v => !v)} disabled={locked} className="text-xs px-2 py-1 rounded bg-ok-soft text-ok hover:bg-ok-soft disabled:opacity-50">{open ? '收起' : '新建规则'}</button>
      </div>
      <p className="text-mini text-ink-mute mb-2">状态/属性变化或每天定时 → 控制一台设备。动作仍走设备控制闸（未授权/高危/离线会被拒并留痕）；冷却内不重复执行。</p>
      {locked && <p className="text-mini text-warn mb-2">团队版能力：升级后可启用联动规则。</p>}
      {err && <p className="text-mini text-bad mb-2">{err}</p>}

      {open && !locked && (
        <div className="mb-3 rounded border border-ok/30 bg-ok-soft/40 p-2.5 space-y-1.5 text-mini">
          <div className="flex items-center gap-2"><label className="w-12 text-ink-mute">名称</label><input value={name} onChange={e => setName(e.target.value)} placeholder="如：热了开空调" className="flex-1 border rounded px-1.5 py-0.5" /></div>
          <div className="flex items-center gap-2 flex-wrap">
            <label className="w-12 text-ink-mute">触发</label>
            <label className="inline-flex items-center gap-1"><input type="radio" checked={kind === 'device_state'} onChange={() => setKind('device_state')} />设备状态</label>
            <label className="inline-flex items-center gap-1"><input type="radio" checked={kind === 'time'} onChange={() => setKind('time')} />每天时刻</label>
          </div>
          {kind === 'device_state' ? (
            <div className="flex items-center gap-2 flex-wrap">
              <select value={triggerId} onChange={e => setTriggerId(e.target.value)} className="border rounded px-1.5 py-0.5">
                {devices.map(d => <option key={d.id} value={d.id}>{d.name}{d.room ? `（${d.room}）` : ''}</option>)}
              </select>
              <input value={attrKey} onChange={e => setAttrKey(e.target.value)} placeholder="state 或属性名" className="w-28 border rounded px-1.5 py-0.5" />
              <select value={op} onChange={e => setOp(e.target.value as typeof op)} className="border rounded px-1.5 py-0.5">
                <option value="eq">=</option><option value="ne">≠</option><option value="gt">&gt;</option><option value="lt">&lt;</option><option value="contains">包含</option>
              </select>
              <input value={value} onChange={e => setValue(e.target.value)} placeholder="值" className="w-24 border rounded px-1.5 py-0.5" />
            </div>
          ) : (
            <div className="flex items-center gap-2 flex-wrap">
              <input type="time" value={at} onChange={e => setAt(e.target.value)} className="border rounded px-1.5 py-0.5" />
              <input value={days} onChange={e => setDays(e.target.value)} placeholder="星期 0=周日，逗号分隔（空=每天）" className="w-[14rem] border rounded px-1.5 py-0.5" />
            </div>
          )}
          <div className="flex items-center gap-2 flex-wrap">
            <label className="w-12 text-ink-mute">动作</label>
            <select value={actionId} onChange={e => { setActionId(e.target.value); setAction(''); }} className="border rounded px-1.5 py-0.5">
              {devices.map(d => <option key={d.id} value={d.id}>{d.name}{d.room ? `（${d.room}）` : ''}{d.authorized ? '' : ' · 未授权'}</option>)}
            </select>
            {actionOptions.length > 0 ? (
              <select value={action} onChange={e => setAction(e.target.value)} className="border rounded px-1.5 py-0.5">
                <option value="">选择动作</option>
                {/* 选项文案取目录标签（含下发用词），与列表行按钮同一份；需参数者如实标注。 */}
                {actionOptions.map(o => (
                  <option key={o.action} value={o.action}>
                    {o.known ? `${o.label}（${o.action}${o.needsArg ? `，需填 ${o.argKey ?? 'value'}` : ''}）` : `${o.action}（未识别，按原词下发）`}
                  </option>
                ))}
              </select>
            ) : (
              <input value={action} onChange={e => setAction(e.target.value)} placeholder="动作名（设备未自述能力——能力未识别，手工输入）" className="w-40 border rounded px-1.5 py-0.5" />
            )}
            {unknownActionWords.length > 0 && (
              <span className="text-micro text-warn" title="设备自述了这些词，但动作目录不认识：按原词下发，不替它猜成开/关">
                能力未识别：{unknownActionWords.join(' · ')}
              </span>
            )}
            <label className="text-ink-mute">冷却</label>
            <input value={cooldown} onChange={e => setCooldown(e.target.value)} className="w-16 border rounded px-1.5 py-0.5" />秒
          </div>
          {preview && (
            <p className={`rounded px-2 py-1 ${preview.wouldRun ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}>
              试运行：{preview.wouldRun ? '会触发' : '不会触发'} — {preview.reason}
              {preview.wouldRun && preview.deviceName ? `；目标「${preview.deviceName}」 ${preview.action}（${preview.verdict}）` : ''}
            </p>
          )}
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void test()} disabled={busy} className="px-2.5 py-0.5 border rounded text-ink-soft hover:bg-surface disabled:opacity-50">试运行（不写库）</button>
            <button type="button" onClick={() => void create()} disabled={busy || !actionId || !action.trim()} className="px-2.5 py-0.5 bg-ok text-paper rounded hover:bg-ok disabled:opacity-50">{busy ? '保存中…' : '保存规则'}</button>
            <button type="button" onClick={() => { setOpen(false); setPreview(null); }} className="px-2.5 py-0.5 border rounded text-ink-soft hover:bg-surface">取消</button>
          </div>
        </div>
      )}

      {rules.length === 0 ? (
        <p className="text-xs text-ink-mute py-1">{locked ? '升级后可建规则。' : '暂无联动规则——点「新建规则」写第一条。'}</p>
      ) : (
        <div className="space-y-1.5">
          {rules.map(r => (
            <div key={r.id} className="rounded border bg-paper px-2.5 py-1.5 flex items-center gap-2 flex-wrap text-mini">
              <label className="inline-flex items-center gap-1">
                <input type="checkbox" checked={r.enabled} onChange={() => void toggle(r)} disabled={locked} />
                <span className="font-medium text-ink">{r.name}</span>
              </label>
              <span className="text-ink-mute">当 {triggerText(r)}</span>
              <span className="text-ink-mute">→ {deviceName(r.action.deviceId)} {r.action.action}</span>
              <span className="text-ink-mute">冷却 {r.cooldownSec}s</span>
              <span className="text-ink-mute ml-auto">{r.lastRunAt ? `上次 ${formatDbTime(r.lastRunAt)}` : '未运行'}</span>
              <button type="button" onClick={() => void remove(r)} disabled={locked} className="text-bad hover:underline disabled:opacity-50">删除</button>
            </div>
          ))}
        </div>
      )}

      {runs.length > 0 && (
        <div className="mt-2 pt-2 border-t border-line">
          <p className="text-micro text-ink-mute mb-1">最近运行</p>
          <div className="space-y-0.5 max-h-32 overflow-y-auto">
            {runs.slice(0, 12).map(run => (
              <div key={run.id} className="flex items-center gap-2 text-micro">
                <span className={`px-1 rounded ${run.result === 'ok' ? 'bg-ok-soft text-ok' : run.result === 'skipped' ? 'bg-paper text-ink-mute' : 'bg-bad-soft text-bad'}`}>{run.result}</span>
                <span className="text-ink-mute">{String(run.detail.reason || '')}</span>
                <span className="text-ink-mute ml-auto">{formatDbTime(run.createdAt)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Section>
  );
}

export default function DevicesPage() {
  // liveTypes 是**刷新触发**，不是数据源：两类设备事件都只让本页重新读台账（数据仍只有本地库一个来源）。
  const q = useLiveQuery<DevicesListPayload>(async () => devicesApi.list(), [], {
    liveTypes: ['device.discovered', 'device.status_changed'],
    debounceMs: 700,
  });
  const data = q.data;
  const [discovering, setDiscovering] = useState(false);
  // zx_20261022_3 批三: 发现回包里的 `mqttErrors` **不再丢弃**——条数如实、去重后逐条可展开。
  const [discoveryErrors, setDiscoveryErrors] = useState<string[]>([]);
  // zx_20261023_5 批三: 统一接入向导（显式打开；完成/关闭都让页面重读台账）。
  const [wizardOpen, setWizardOpen] = useState(false);
  // zx_20261029_2 M5: 「未分配房间」筛选 + 多选批量指派房间。
  //   写口**仍只走**既有 `devices:set_room`（→ main `setDeviceRoom`），此处不另开写路径。
  const [roomView, setRoomView] = useState<'all' | 'unassigned'>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchRoom, setBatchRoom] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchMsg, setBatchMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // zx_20261115_2: 失败要上屏——此前 `q.error` 从未被读、发现/直查的 catch 把原因吞掉。
  //   两者**分名**：`q.error` = 台账**读**失败；`opError` = 用户动作（发现/直查）失败。不混作一句。
  const [opError, setOpError] = useState<{ kind: 'discover' | 'refresh' | 'poll'; text: string; detail: string[] } | null>(null);
  // zx_20261115_2: 台账搜索 + 状态筛选（与既有房间筛选**并存可组合**；只做展示筛选，不发请求）。
  const [search, setSearch] = useState('');
  const [statusView, setStatusView] = useState<'all' | 'online' | 'offline' | 'unauthorized'>('all');

  // zx_20261027_3 M1b: 云 Provider / miIO **没有实时订阅**——页面**可见时**每 30s 直查一次，
  //   隐藏即停（不留后台网络活动）。查到的状态由 main 以 `source='provider'` 写回 `live`
  //   并发 `device.status_changed` ⇒ 这里的 `useLiveQuery` 自动重读台账，无需另存一份数据。
  //
  // zx_20261115_2: 回包不再整包丢弃——逐台的 `ok/error`、`unsupported`、`skipped` 汇总成人话上屏；
  //   轮询失败也走同一条通道（此前是空 catch，直查挂了页面上一个字都没有）。
  const refreshStatesNow = useCallback(async (source: 'manual' | 'poll') => {
    const kind: 'refresh' | 'poll' = source === 'manual' ? 'refresh' : 'poll';
    try {
      const r = await devicesApi.refreshStates();
      // 只有 `ok:false` 才是「这轮没刷到」。⚠ 不把 `skipped` 计入告警：那是**按设计**跳过的设备
      //   （mqtt/ha/http 有实时订阅，不在直查目标里）——拿它报警会让有 HA 设备的页每 30 秒常亮红条。
      const notOk = r.refreshed.filter(x => !x.ok);
      const unsupported = notOk.filter(x => x.unsupported === true);
      const errored = notOk.filter(x => x.unsupported !== true);
      if (errored.length > 0) {
        setOpError({
          kind,
          text: `${errored.length} 台刷新失败${unsupported.length > 0 ? `（另有 ${unsupported.length} 台该协议不支持直查）` : ''}`,
          detail: [
            ...errored.map(f => `${f.name || f.deviceId}（${f.protocol}）：${f.error ?? '未说明原因'}`),
            ...unsupported.map(u => `${u.name || u.deviceId}（${u.protocol}）：该协议不支持直查`),
          ],
        });
      } else {
        // 本轮没有失败：只清掉上一次的直查/轮询告警，不抹掉「发现失败」那条（那是另一件事）。
        setOpError(prev => (prev != null && prev.kind !== 'discover' ? null : prev));
      }
    } catch (e) {
      setOpError({ kind, text: `状态直查失败：${(e as Error)?.message || '未知原因'}`, detail: [] });
    }
    await q.reload();
  }, [q.reload]);

  /**
   * S6（方案 §4.3.4「迁移顺序：… → Devices → …」，"每迁一处，删一处 setInterval，不并存"）：
   * 原实现是 30s `setInterval` 直查设备状态（可见时才跑）。现在改两条：
   *   · 快路径：订阅 `devices` 键（`device.discovered` / `device.status_changed` 都归 `device.state` 类）；
   *   · 兜底：登记进全局唯一 60s 刷新（`useAppEventRefresher`），不再由本页自开时钟。
   * 可见性判据保留：页面不可见时不打 IPC（后台空转无意义），与原有 `visibilitychange` 语义一致。
   */
  useAppEvent('devices', () => {
    if (document.visibilityState === 'visible') void refreshStatesNow('poll');
  });
  useAppEventRefresher(() => {
    if (document.visibilityState === 'visible') void refreshStatesNow('poll');
  });

  async function toggleDiscovery() {
    if (!data) return;
    const wasRunning = data.discoveryRunning;
    setDiscovering(true);
    setOpError(null);
    try {
      if (wasRunning) {
        await devicesApi.stop();
        setDiscoveryErrors([]);
      } else {
        const r = await devicesApi.discover();
        setDiscoveryErrors(r.mqttErrors ?? []);
      }
      await q.reload();
    } catch (e) {
      // zx_20261115_2: 此前只有 try/finally——起/停失败静默无声（按钮弹回原样，用户以为没点着）。
      setOpError({
        kind: 'discover',
        text: `${wasRunning ? '停止发现' : '开始发现'}失败：${(e as Error)?.message || '未知原因'}`,
        detail: [],
      });
    } finally { setDiscovering(false); }
  }

  /** zx_20261115_2: opError 的重试入口——按失败来源回到对应动作（发现 / 直查）。 */
  function retryOpError() {
    if (!opError) return;
    const kind = opError.kind;
    setOpError(null);
    if (kind === 'discover') void toggleDiscovery();
    else void refreshStatesNow('manual');
  }

  function toggleSelected(id: string) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  /**
   * zx_20261029_2 M5: 批量指派房间——逐台走既有 `devices:set_room`（`setDeviceRoom` 是唯一写点）。
   * 成功的计数、失败的逐条**如实记账**，不因一台失败就假装全成或悄悄回滚。
   */
  async function batchAssignRoom() {
    if (selectedIds.size === 0) return;
    const room = batchRoom.trim();
    if (!room) { setBatchMsg({ ok: false, text: '先填写房间名（批量指派不支持清空房间）' }); return; }
    setBatchBusy(true); setBatchMsg(null);
    let ok = 0;
    const failed: string[] = [];
    for (const id of Array.from(selectedIds)) {
      try {
        await devicesApi.setRoom(id, room);
        ok += 1;
      } catch (e) {
        failed.push(`${id.slice(0, 8)}：${(e as Error)?.message || '失败'}`);
      }
    }
    setBatchBusy(false);
    setBatchMsg(failed.length > 0
      ? { ok: false, text: `已指派 ${ok} 台；${failed.length} 台失败（${failed.join('；')}）` }
      : { ok: true, text: `已把 ${ok} 台设备指派到「${room}」。` });
    // 全部成功才清选择（有失败时留着，方便重试）；无论如何都重读台账。
    if (failed.length === 0) { setSelectedIds(new Set()); setBatchRoom(''); }
    await q.reload();
  }

  const discoveryErr = aggregateDiscoveryErrors(discoveryErrors);

  if (q.loading && q.data == null) return (
    <div>
      <PageHeader eyebrow="设备" title="设备" claim="正在读取设备台账…" />
      <div className="space-y-2" role="status" aria-live="polite">
        <span className="sr-only">载入中…</span>
        {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-[92px]" />)}
      </div>
    </div>
  );

  // zx_20261115_2（维特根斯坦·不要想而要看）: 首读失败 **不是**「台账为空」。
  //   此前 `q.error` 从未被读 ⇒ `devices:list` 一失败，页面就印「台账暂空——点右上「开始发现」」，
  //   把"读不到"说成"一台都没有"。读不到就如实说读不到，并给一条重试路。
  if (data == null && q.error) {
    return (
      <div>
        <PageHeader eyebrow="设备" title="设备" claim="设备台账没读到——原因与重试见下方" actions={<FreshnessPill q={q} />} />
        <ErrorState title="设备台账没读到——这不是「一台设备都没有」" reason={q.error} onRetry={() => void q.reload()} />
      </div>
    );
  }

  const devices = data?.devices ?? [];
  const actions = data?.actions ?? [];
  // zx_20261029_2 M5: 「未分配房间」= `room` 为空（与 main 侧 `normalizeRoomName` 同义；发现提示只填空、不覆盖）。
  const unassignedDevices = devices.filter(d => !d.room.trim());
  // zx_20261115_2: 台账标题行的四个数**全部派生自本页已读到的行**（不另调接口、不猜）。
  //   「在线」只认 `online === true`：`null`=未知，既不算在线也不算离线（知止不殆）。
  const onlineDevices = devices.filter(d => d.online === true);
  const offlineDevices = devices.filter(d => d.online === false);
  const authorizedDevices = devices.filter(d => d.authorized);
  const unauthorizedDevices = devices.filter(d => !d.authorized);
  // 搜索：名称 / 别名 / 房间 / 地址，大小写不敏感的子串匹配（只做展示筛选，不发请求）。
  const keyword = search.trim().toLowerCase();
  const matchesKeyword = (d: AnsDevice): boolean => keyword === ''
    || [d.name, d.alias, d.room, d.address].some(s => (s ?? '').toLowerCase().includes(keyword));
  // 房间筛选（roomView）+ 状态筛选（statusView）+ 搜索**可组合**：三段各自收窄，互不覆盖。
  const visibleDevices = devices.filter(d => {
    if (roomView === 'unassigned' && d.room.trim() !== '') return false;
    if (statusView === 'online' && d.online !== true) return false;
    if (statusView === 'offline' && d.online !== false) return false;
    if (statusView === 'unauthorized' && d.authorized) return false;
    return matchesKeyword(d);
  });

  function resetFilters() {
    setRoomView('all');
    setStatusView('all');
    setSearch('');
  }

  /** 筛选 chip 的统一外观（选中/未选两种，沿用本页既有的灰色系，不做视觉重设计）。 */
  const chipClass = (active: boolean): string => `text-mini px-2 py-0.5 rounded-full border ${active
    ? 'border-line-strong bg-paper text-ink-soft'
    : 'border-line text-ink-mute hover:bg-paper'}`;
  // 留痕按 `device_id` 现查台账取名（zx_20261014_1 批一）——名字来自**当前**台账，非冗余快照。
  const deviceById = new Map(devices.map(d => [d.id, d]));
  // 留痕按 `task_id` 现查任务引用（zx_20261014_3 批一）——标题/项目名由 main 读时查，同样非快照。
  const taskRefs = data?.taskRefs ?? {};
  // zx_20261016_2 批三: 外部终端路来的留痕按 `actor_ref` 现查终端名（同样读时查，非快照）。
  const terminalRefs = data?.terminalRefs ?? {};
  // zx_20261005 M22（Team 档软闸）：锁定即显示升级提示并禁用发现/授权/控制动作；台账仍可见（只读无害）。
  const gate = data?.gate ?? null;
  // zx_20261029_2 M6「阶梯」：**发现/渠道接入归 Pro**（`discoveryLocked`），**控制归 Team**（`locked`）。
  //   两档各读各的闸——不要用一句"设备能力"把看和动混成一格。
  const locked = gate != null && !gate.unlocked;
  const discoveryGate = data?.discoveryGate ?? null;
  const discoveryLocked = discoveryGate != null && !discoveryGate.unlocked;

  return (
    <div>
      <PageHeader
        eyebrow="设备"
        title="设备"
        claim={`设备 ${devices.length} 台 · 在线 ${onlineDevices.length} · 已授权 ${authorizedDevices.length}`}
        actions={<>
          <FreshnessPill q={q} />
          {/* 向导对锁定档也开放：进去会如实说明「为什么没有可选渠道」（M6 起渠道归 Pro，提示会说专业版）。 */}
          <Button size="sm" variant="secondary" onClick={() => setWizardOpen(true)} icon={<Plus className="w-3.5 h-3.5" />}>接入设备</Button>
          {/* 「刷新状态」= 立刻直查云/miIO 一次（与 30s 轮询同一入口）；台账刷新仍走右侧按钮/实时事件。 */}
          <Button size="sm" variant="ghost" onClick={() => void refreshStatesNow('manual')}
            title="立即直查云 Provider / miIO 设备状态（MQTT/HA 有实时订阅，不在此列）；逐台结果如实汇总，失败可展开">刷新状态</Button>
          <Button size="sm" variant="ghost" onClick={() => void q.reload()} icon={<RefreshCw className="w-3.5 h-3.5" />} aria-label="刷新台账">刷新</Button>
        </>}
        primaryAction={<Button variant="primary" size="sm" onClick={() => void toggleDiscovery()} disabled={discovering || discoveryLocked}
          icon={data?.discoveryRunning ? <PowerOff className="w-3.5 h-3.5" /> : <Radar className="w-3.5 h-3.5" />}>
          {data?.discoveryRunning ? '停止发现' : '开始发现'}
        </Button>}
      />

      {(discoveryLocked || locked) && (
        <div className="mb-4 rounded-control border border-accent/25 bg-accent-soft px-4 py-3 space-y-1">
          {discoveryLocked && (
            <>
              <div className="text-sm font-medium text-accent">「设备发现」属于专业版能力</div>
              <div className="text-xs text-accent">{discoveryGate!.detail}</div>
            </>
          )}
          {locked && (
            <>
              <div className="text-sm font-medium text-accent">「设备控制」属于团队版能力</div>
              <div className="text-xs text-accent">{gate!.detail}</div>
            </>
          )}
        </div>
      )}

      {/* zx_20261030_1 M5「限」：容量只拦**新登记**——已用/上限/被挡数如实分开说，旧台账一条不动。 */}
      {data?.capacity && (
        <div className="mb-2 text-mini text-ink-mute tnum">
          设备登记：已用 {data.capacity.used}/{data.capacity.limit === 0 ? '不限' : data.capacity.limit} 台
          {data.capacityRefusals && data.capacityRefusals.count > 0 && (
            /* zx_20261115_2：`lastAt` 是 main 侧的 UTC 串（不带 `Z`），此处并入 `formatDbTime` 统一转本地时间；
               不再"本地 + UTC"混标（同页一种口径）。 */
            <> · 因上限未登记 {data.capacityRefusals.count} 台（最近 {formatDbTime(data.capacityRefusals.lastAt) || '—'}）</>
          )}
        </div>
      )}

      {/* 把"发现是显式动作 + 未授权只读"如实声明——不让用户误以为设备已被自动纳管/已可随意控制。
          zx_20261219_1 S4：常驻提示收成一行可展开摘要（默认折叠长解释，不删任何边界句）。 */}
      <details className="mb-3 rounded-control border border-line bg-paper px-3 py-1.5 text-xs text-ink-soft">
        <summary className="cursor-pointer text-mini text-ink-soft">发现 ≠ 授权：发现后须逐设备打开「允许控制」；门锁/安防只读（点开看扫描方式）</summary>
        <p className="mt-1 text-ink-mute">
          「开始发现」才会在**局域网**内扫描（mDNS + SSDP + 米家 miIO + 已配置的 MQTT）；发现**不等于授权**——须逐设备打开「允许控制」才能真正下发命令。
          门锁/安防类高危设备本轮**不开放写操作**（只读状态）。
        </p>
      </details>

      {/* zx_20261022_3 批三: 发现过程的 MQTT 告警——一条汇总 + 可展开的去重明细（不吞第一条也不刷屏）。 */}
      {discoveryErr.count > 0 && (
        <div className="mb-4 rounded-control border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
          <div>{discoveryErr.summary}</div>
          <details className="mt-1">
            <summary className="cursor-pointer text-mini text-warn">查看明细（{discoveryErr.unique.length} 类）</summary>
            <ul className="mt-1 space-y-0.5 pl-4 list-disc">
              {discoveryErr.unique.map((e, i) => <li key={i} className="font-mono break-all">{e}</li>)}
            </ul>
          </details>
          <div className="mt-1 text-micro text-warn">发现仍在进行；以上告警只说明某一路（MQTT/HA 订阅）没接上，mDNS/SSDP 结果照常。</div>
        </div>
      )}

      {/* zx_20261115_2: 失败如实上屏——台账**读**失败（有旧数据时的增量刷新失败）与**动作**失败分两处说。 */}
      {q.error && data != null && (
        <div className="mb-3 text-mini text-warn">
          最近一次刷新台账失败：<span className="font-mono break-all">{q.error}</span>（下方是上一次读到的内容，可能已过期）
          <button onClick={() => void q.reload()} className="ml-1 underline hover:text-warn">重试</button>
        </div>
      )}
      {opError && (
        <div className="mb-4 rounded-control border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-medium">{opError.text}</span>
            <div className="ml-auto flex items-center gap-1.5">
              <button onClick={retryOpError}
                className="text-mini px-2 py-0.5 rounded border border-bad/30 text-bad hover:bg-bad-soft">重试</button>
              <button onClick={() => setOpError(null)}
                className="text-mini px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-surface">关闭</button>
            </div>
          </div>
          {opError.kind === 'poll' && (
            <div className="mt-0.5 text-micro text-bad">（每 30 秒自动重试一次；页面不可见时暂停）</div>
          )}
          {opError.detail.length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-mini text-bad">逐台明细（{opError.detail.length} 条）</summary>
              <ul className="mt-1 space-y-0.5 pl-4 list-disc">
                {opError.detail.map((d, i) => <li key={i} className="font-mono break-all">{d}</li>)}
              </ul>
            </details>
          )}
        </div>
      )}

      {data?.discoveryRunning && (
        <div className="mb-3 text-mini text-ok inline-flex items-center gap-1"><Radar className="w-3.5 h-3.5 animate-pulse" />正在发现中…（新设备会实时出现在下方）</div>
      )}

      {/* zx_20261115_2: **台账是第一眼**——标题行直接给四个真数（全部派生自本页已读到的行，不另调接口）。 */}
      <div className="mb-1.5 flex items-center gap-2 flex-wrap">
        <span className="text-sm font-semibold text-ink-soft">设备台账</span>
        <Pill tone="neutral">设备 <span className="tnum">{devices.length}</span></Pill>
        <Pill tone="ok" title="只算设备明确上报「在」的；未上报可用性的算未知，不并入。">在线 <span className="tnum">{onlineDevices.length}</span></Pill>
        <Pill tone="accent" title="已打开「允许控制」的设备数">已授权 <span className="tnum">{authorizedDevices.length}</span></Pill>
        <Pill tone="warn" title="尚未指派房间——按房间的意图无法命中它们">未分房间 <span className="tnum">{unassignedDevices.length}</span></Pill>
      </div>

      {/* zx_20261029_2 M5 + zx_20261115_2: 房间筛选 / 状态筛选 / 搜索**三者并存可组合**；
          多选批量指派写口仍只走 `devices:set_room`。 */}
      {devices.length > 0 && (
        <div className="mb-2 space-y-1.5">
          <div className="flex items-center gap-2 flex-wrap">
            <Search className="w-3.5 h-3.5 text-ink-mute" />
            <input value={search} onChange={e => setSearch(e.target.value)}
              placeholder="搜索名称 / 别名 / 房间 / 地址"
              className="text-xs px-2 py-1 rounded border border-line-strong w-[16rem]" />
            {search !== '' && (
              <button onClick={() => setSearch('')}
                className="text-mini px-2 py-0.5 border border-line-strong rounded hover:bg-paper">清除搜索</button>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-mini text-ink-mute">筛选</span>
            <button onClick={() => { setRoomView('all'); setStatusView('all'); }}
              className={chipClass(roomView === 'all' && statusView === 'all')}>
              全部（{devices.length}）
            </button>
            <button onClick={() => setStatusView(prev => prev === 'online' ? 'all' : 'online')}
              className={chipClass(statusView === 'online')}
              title="只算设备明确上报「在」的；在线态未知的不算。">
              在线（{onlineDevices.length}）
            </button>
            <button onClick={() => setStatusView(prev => prev === 'offline' ? 'all' : 'offline')}
              className={chipClass(statusView === 'offline')}
              title="只算设备明确上报「不在」的；在线态未知的不算离线。">
              离线（{offlineDevices.length}）
            </button>
            <button onClick={() => setStatusView(prev => prev === 'unauthorized' ? 'all' : 'unauthorized')}
              className={chipClass(statusView === 'unauthorized')}
              title="未打开「允许控制」的设备——只读，不能被下发命令。">
              未授权（{unauthorizedDevices.length}）
            </button>
            <button onClick={() => setRoomView(prev => prev === 'unassigned' ? 'all' : 'unassigned')}
              className={chipClass(roomView === 'unassigned')}
              title="只看尚未指派房间的设备——按房间的意图无法命中它们">
              未分房间（{unassignedDevices.length}）
            </button>
            {roomView === 'unassigned' && visibleDevices.length > 0 && (
              <button onClick={() => setSelectedIds(new Set(visibleDevices.map(d => d.id)))} disabled={batchBusy}
                className="text-mini px-2 py-0.5 rounded border border-line-strong text-ink-soft hover:bg-paper disabled:opacity-50"
                title="把当前筛选下看得见的设备全部选中（再按需批量指派房间）">
                全选当前可见
              </button>
            )}
            {selectedIds.size > 0 && (
              <div className="ml-auto flex items-center gap-2 flex-wrap">
                <span className="text-mini text-ink-mute tnum">已选 {selectedIds.size} 台</span>
                <input value={batchRoom} onChange={e => setBatchRoom(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') void batchAssignRoom(); }}
                  placeholder="批量指派到房间（如 客厅）"
                  className="text-xs px-2 py-1 rounded border border-line-strong w-48" />
                <button onClick={() => void batchAssignRoom()} disabled={batchBusy}
                  className="text-mini px-2.5 py-1 rounded bg-accent text-paper hover:bg-accent/90 disabled:opacity-50">
                  {batchBusy ? '指派中…' : '批量设房间'}
                </button>
                <button onClick={() => setSelectedIds(new Set())} disabled={batchBusy}
                  className="text-mini px-2 py-0.5 border border-line-strong rounded hover:bg-paper disabled:opacity-50">清除选择</button>
              </div>
            )}
          </div>
        </div>
      )}
      {batchMsg && <div className={`mb-2 text-mini ${batchMsg.ok ? 'text-ok' : 'text-warn'}`}>{batchMsg.text}</div>}

      {/* zx_20261115_2: 空态分三种，不混为一谈——读失败已在上面单独成块；
          这里只区分「真的一台都没有」与「筛选后没有匹配」。 */}
      {devices.length === 0
        ? <EmptyState
            title="台账暂空"
            description="点「开始发现」扫描局域网设备，发现后自动落台账。"
            action={<Button variant="primary" size="sm" onClick={() => void toggleDiscovery()} disabled={discovering || discoveryLocked}
              disabledReason={discoveryLocked ? '发现功能需 Pro 档，先到「许可与系统」升级' : discovering ? '正在发现中，请稍候' : undefined}>开始发现</Button>}
          />
        : visibleDevices.length === 0
          ? (
            <EmptyState
              title={`当前筛选下没有匹配的设备（台账里共 ${devices.length} 台）。`}
              action={<Button variant="secondary" size="sm" onClick={resetFilters}>清除筛选</Button>}
            />
          )
          : <div className="space-y-2 mb-6">{visibleDevices.map(d => (
            <DeviceRow key={d.id} dev={d} onChanged={() => void q.reload()} locked={locked}
              selected={selectedIds.has(d.id)} onToggleSelect={() => toggleSelected(d.id)} />
          ))}</div>}

      <div>
        <p className="text-mini font-semibold text-ink-mute uppercase tracking-wider mb-1.5 inline-flex items-center gap-1 tnum"><Lock className="w-3 h-3" />控制留痕（最近 {actions.length} 条）</p>
        {actions.length === 0
          ? <p className="text-ink-mute text-xs py-2">尚无控制记录。每次控制（**含被拒**）都会留一行。</p>
          : <Section padded={false} className="px-3 py-1">{actions.map(a => <AuditRow key={a.id} a={a} dev={deviceById.get(a.device_id)} taskRef={taskRefs[a.task_id]} terminalName={a.actor_kind === 'external' ? terminalRefs[a.actor_ref] : undefined} />)}</Section>}
      </div>

      {/* zx_20261115_2: 接入与渠道**默认折叠**——台账是第一眼，配置只在"控不了 / 没接上"时才要找。
          四块配置 + 局域网说明 + 意图演练整体收进来（顺序与内容原样保留）。 */}
      <details className="mt-6 rounded-control border bg-surface px-3 py-2" data-devices-advanced>
        <summary className="cursor-pointer text-sm font-medium text-ink-soft">
          高级接入与自动化
          <span className="ml-2 text-mini font-normal text-ink-mute">控不了 / 没接上时在这里配（MQTT、Home Assistant、设备云账号、局域网直连、意图演练、联动规则）</span>
        </summary>
        <div className="mt-3">
          <MqttConfigBlock locked={discoveryLocked} />

          <HaConfigBlock locked={discoveryLocked} />

          <CloudConfigBlock locked={discoveryLocked} />

          <CloudProviderCatalogBlock />

          <Section padded={false} className="mb-3 px-3 py-2 text-mini text-ink-soft">
            <b>局域网直连</b>：发现会浏览 mDNS（http / hap / esphomelib / home-assistant）并解析 SSDP 描述；
            设备自述可控且已授权后，控制经私网 HTTP JSON 或米家 miIO 下发。只向私网地址出站，不触公网。
          </Section>

          <IntentSceneBlock devices={devices} locked={locked} />

          <DeviceRulesSection devices={devices} locked={locked} />
        </div>
      </details>

      {wizardOpen && (
        <DeviceOnboardingWizard
          devices={devices}
          onClose={() => setWizardOpen(false)}
          onDone={() => void q.reload()}
        />
      )}
    </div>
  );
}

/**
 * zx_20261208_1 S6「口径上屏」（维特根斯坦·意义即用法 / P1 诚实 / P8 不写第二份文案）:
 * **厂商目录三态**——把 `provider-catalog.ts` / `provider-descriptors.ts` 注释里的诚实口径**原样**搬到界面：
 *
 *   ① **已适配**（实心）：描述符齐全，可建账号并同步；
 *   ② **已适配 · 待真账号验证**（描边 + 警示色）：描述符 `note` 带 `[需真账号验证]` 的厂商——
 *      尚未用真账号联调，**不得只写"已适配"**（P1）；判据取描述符原文，界面**不另抄**"哪家待验证"的名单；
 *   ③ **未适配**（描边 + 灰）：只在登记表里（**登记 ≠ 适配**），旁挂「申请适配」→ **落成 Inbox 待办**
 *      （G8 的真实缺口：不是弹一个 toast 就消失）。
 *
 * 未适配那一句人话**直接复用** `unsupportedProviderResult(id).result`（P8：同一句文案只有一处真源）；
 * 机器可读码 `E_PROVIDER_UNSUPPORTED` 与 main 是**同一个常量**（不在渲染层新造词）。
 */
const PROVIDER_STATE_LABEL = {
  supported: '已适配',
  'pending-verify': '已适配 · 待真账号验证',
  unsupported: '未适配',
} as const;
type ProviderState = keyof typeof PROVIDER_STATE_LABEL;

/** 三态判据**只有这一处**：登记表 `status='unsupported'` ⇒ 未适配；已适配再看 note 是否带验证标记。 */
function providerStateOf(entry: ProviderCatalogEntry): ProviderState {
  if (entry.status === 'unsupported') return 'unsupported';
  return entry.note.includes('[需真账号验证]') ? 'pending-verify' : 'supported';
}

/** 厂商目录三态面板 + 「申请适配」落待办（数据全来自 main 的目录/答复，本组件不生产文案）。 */
function CloudProviderCatalogBlock() {
  const [catalog, setCatalog] = useState<ProviderCatalogEntry[]>([]);
  const [requests, setRequests] = useState<ProviderRequestsPayload | null>(null);
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [payload, req] = await Promise.all([
        devicesApi.cloudAccounts(),
        // 读不到申请记录**不冒充"没有申请"**：把 error 原样留给下面那一行渲染。
        devicesApi.providerRequests(50).catch((e: unknown): ProviderRequestsPayload => (
          { status: 'error', error: (e as Error)?.message || String(e) }
        )),
      ]);
      setCatalog(payload.catalog ?? []);
      setRequests(req);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error)?.message || '读取厂商目录失败' });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const requested = new Set(requests?.status === 'ok' ? requests.items.map((r) => r.providerId) : []);

  /** 申请适配：成功即落库（待办页可见）；失败把 main 的错误码与答复**原样**上屏。 */
  async function requestAdapt(providerId: string): Promise<void> {
    setBusy(providerId);
    setMsg(null);
    try {
      const r = await devicesApi.providerRequest(providerId);
      setMsg({
        ok: true,
        text: r.created
          ? `已记入待办：${r.request.providerLabel} 申请适配（待办页 ›「申请适配」）。`
          : `已在待办里：${r.request.providerLabel}（重复点击不会记两条）。`,
      });
      await load();
    } catch (e) {
      const err = e as { code?: string; message?: string };
      const code = err?.code ?? '';
      // 未适配/未识别的答复文案由 main 的 `unsupportedProviderResult()` 给出（P8）；这里只补机器可读码。
      const tag = code === E_PROVIDER_UNSUPPORTED ? `[${E_PROVIDER_UNSUPPORTED}] ` : (code ? `[${code}] ` : '');
      setMsg({ ok: false, text: `${tag}${err?.message || '申请失败'}` });
    } finally {
      setBusy(null);
    }
  }

  const verified = catalog.filter((e) => providerStateOf(e) !== 'unsupported');
  const unsupported = catalog.filter((e) => providerStateOf(e) === 'unsupported');

  return (
    <Section padded={false} className="mb-3 px-3 py-2">
      <div className="flex items-center gap-2 mb-1.5 flex-wrap">
        <CircleHelp className="w-4 h-4 text-ink-mute" />
        <span className="text-sm font-medium text-ink">厂商目录（三态）</span>
        <span className="text-micro px-1.5 py-0.5 rounded bg-accent-soft text-accent tnum">已适配 {verified.length}</span>
        <span className="text-micro px-1.5 py-0.5 rounded bg-paper text-ink-mute tnum">未适配 {unsupported.length}</span>
        {requests?.status === 'ok' && requests.count > 0 && (
          <span className="text-micro px-1.5 py-0.5 rounded bg-warn-soft text-warn tnum">已申请适配 {requests.count}</span>
        )}
      </div>
      <p className="text-mini text-ink-mute mb-2">
        三态取自厂商目录与描述符原文：<b>已适配</b>可直接建账号；<b>已适配 · 待真账号验证</b>指描述符标注
        「需真账号验证」、尚未用真账号联调者——<b>不宣称已支持</b>；<b>未适配</b>只是登记在册（<b>登记 ≠ 适配</b>），
        可点「申请适配」落成待办，<b>不承诺工期</b>。
      </p>
      <div className="flex flex-wrap gap-1.5">
        {verified.map((e) => {
          const state = providerStateOf(e);
          return (
            <span
              key={e.id}
              title={e.note}
              className={state === 'supported'
                ? 'text-mini px-2 py-1 rounded border border-accent/40 bg-accent-soft text-accent'
                : 'text-mini px-2 py-1 rounded border border-warn/40 bg-surface text-warn'}
            >
              {e.label}
              <span className="ml-1 text-micro opacity-80">{PROVIDER_STATE_LABEL[state]}</span>
            </span>
          );
        })}
      </div>
      <details className="mt-2">
        <summary className="cursor-pointer text-mini text-ink-soft">
          未适配厂商（{unsupported.length}）——登记 ≠ 适配；点「申请适配」落成待办
        </summary>
        <p className="mt-1 text-micro text-ink-mute">
          未适配调用返回错误码 <span className="font-mono">{E_PROVIDER_UNSUPPORTED}</span>；
          答复文案由 main 的 <span className="font-mono">unsupportedProviderResult()</span> 给出（界面不写第二份）。
        </p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {unsupported.map((e) => {
            const done = requested.has(e.id);
            // 未适配的**唯一答复原文**（main 构造；含"可申请适配、不承诺工期、未发任何网络请求"）。
            const why = unsupportedProviderResult(e.id).result;
            return (
              <span
                key={e.id}
                title={why}
                className="inline-flex items-center gap-1 text-mini px-2 py-1 rounded border border-line-strong bg-paper text-ink-mute"
              >
                <span className="opacity-90">{e.label}</span>
                <span className="text-micro opacity-70">{PROVIDER_STATE_LABEL.unsupported}</span>
                {done ? (
                  <span className="text-micro text-accent">已申请</span>
                ) : (
                  <button
                    onClick={() => void requestAdapt(e.id)}
                    disabled={busy != null}
                    title={why}
                    className="text-micro px-1.5 py-0.5 rounded border border-accent/40 text-accent hover:bg-accent-soft disabled:opacity-50"
                  >
                    {busy === e.id ? '提交中…' : '申请适配'}
                  </button>
                )}
              </span>
            );
          })}
        </div>
      </details>
      <div className="mt-2 flex items-center gap-1.5 flex-wrap">
        <input
          value={custom}
          onChange={(ev) => setCustom(ev.target.value)}
          placeholder="目录里没有这家？填厂商名申请适配"
          aria-label="申请适配的厂商名"
          className="text-xs px-2 py-1 rounded border border-line-strong w-full sm:max-w-xs"
        />
        <button
          onClick={() => { const v = custom.trim(); if (v) { setCustom(''); void requestAdapt(v); } }}
          disabled={busy != null || !custom.trim()}
          className="text-mini px-2.5 py-1 rounded border border-accent/30 text-accent hover:bg-accent-soft disabled:opacity-50"
        >
          申请适配
        </button>
      </div>
      {requests?.status === 'error' && (
        <div className="mt-1 text-mini text-bad">读取申请记录失败：{requests.error}（不当作「没有申请」）</div>
      )}
      {msg && <div className={`mt-1.5 text-mini ${msg.ok ? 'text-accent' : 'text-warn'}`}>{msg.text}</div>}
    </Section>
  );
}
