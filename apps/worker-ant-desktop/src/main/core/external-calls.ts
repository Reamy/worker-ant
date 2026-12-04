/**
 * zx_20261014_4 批三（罗尔斯·无知之幕 / 维特根斯坦·意义即用法 / 管子·度量衡）:
 * 「门」的**能力面 + 留痕 + 软闸**——外部 AI 终端**进门之后**，能看什么、能做什么、做过什么。
 *
 * 病根：批一开了门、批二发了凭据，但凭据到手之后门内是**空的**——`/api/v1/*` 认证过了也只会
 *   回 404。一台拿了凭据却什么也问不出、什么也做不了的终端，等于没有进门。
 *
 * 三条纪律：
 *   ① **门外看不全**（罗尔斯·无知之幕）：`capabilities` 只回**脱敏**设备行——`call_name` / `kind` /
 *      `actions` 三样，**不给** `address` / `port` / `protocol` / `status_json` / `authorized`。
 *      知道"这里有一台叫客厅台灯的灯、它支持 turn_on"就够用了；网络坐标与授权态是门内之物。
 *   ② **能力的双重许可**：一次 `invoke` 要同时满足「在门的能力白名单内」**且**「用户批准这台终端时勾了它」
 *      （`capabilities_json`）。两者各是一把尺——白名单是**我们能开什么**，批准是**我们准它用什么**。
 *   ③ **被拒也留痕**（管子·度量衡：量过就得记数）：白名单外、未获许可、执行失败——**每一类都落一行**
 *      `wa_external_calls`，`result` 记 `ok`/`denied`/`error`。留痕里**不写**"失败"两个字了事，`reason` 记判据档位。
 *
 * ⚠ **零 electron / 零 better-sqlite3 / 零网络**（只用 `node:crypto` + 最小库接口）⇒ rr 直引跑真实现。
 *   真正"控设备"那一跳**由调用方注入**（`ExternalCapabilityDeps.controlDevice`）——本模块不引
 *   `tools/device.ts`（那会拉进 `ai`/`eventBus`/`device-mqtt`）。接线在 `main/index.ts`（装配面）。
 * ⚠ 端口接口定义在此（**生产者侧**），门模块只按结构消费（`import type`），不反向依赖——同 `PairingPort` 范式。
 */
import { randomUUID } from 'node:crypto';
import { normalizeRoomName, type AnsDevice, type DeviceControlOutcome } from './device-registry.js';
import { deviceCallName } from './device-name.js';
import { teamFeatureRefusal } from './team-gate.js';
import type { LicenseSettingDb } from './license.js';
// zx_20261018_1 批二「意」：意图协议（词表/校验）+ 计划账（resolve 与 execute 之间的那本账）。
import { HOME_ASK_INTENT, INTENT_CAPABILITY, publicIntents, validateIntent } from './intent-protocol.js';
// zx_20261201_1 §19 D 批（S7 一句话编译）：`task.*` 意图走任务面；给全可逆性时才编译成草稿态。
import { TASK_CANCEL_INTENT, TASK_STATUS_INTENT, isTaskIntent, validateTaskIntent } from './intent-protocol.js';
import { compileDeliverable } from './deliverable-shape.js';
import type { AsyncTaskPort } from './async-tasks.js';
import { deviceKindClassOf, type DeviceKindClass } from './device-kind.js';
// zx_20261202_1 S7：`device_list` 的**唯一脱敏投影**（4 键：name/room/kind/online；白名单挑字段）。
import { toTerminalDeviceCard } from './device-list-view.js';
// zx_20261121_2 M2「授·行」：门内执行点的三把尺（范围/频率/联动）。
import { defaultGrant, rateLimitVerdict, scopeAllowsDevice, type TerminalGrant } from './external-grant.js';
import {
  approveIntentPlan,
  claimIntentPlan,
  createIntentPlan,
  executeClaimedIntentPlan,
  findIntentPlanByRequestId,
  finishIntentPlan,
  generateApprovalCode,
  getIntentPlan,
  parsePlanJson,
  reclaimExpiredApprovals,
  INTENT_APPROVAL_TTL_SEC,
  INTENT_PLAN_TTL_SEC,
  type IntentPlanRow,
  type IntentStep,
  type IntentSkip,
  type IntentPlanDb,
} from './intent-plans.js';
// zx_20261129_4 甲：高风险计划的"此刻问一声"——风险判据与分析都在一处（`intent-risk.ts`）。
import { classifyIntentRisk, describeIntentRisk, type IntentRisk } from './intent-risk.js';

/** 读/写留痕表的最小库接口（与 `DeviceDb`/`TerminalDb` 同形）——使本模块可脱 better-sqlite3。 */
export interface ExternalCallDb {
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
}

/**
 * 能力白名单——**唯一定义处**。
 * 三项，**安全语义不同**（zx_20261018_1 批一「通」；zx_20261027_3 M5b 增任务请求）：
 *   · `device_control` ——**原始动作**（turn_on/set…），由终端自己决定按哪个动作、哪台设备。
 *   · `intent_control` ——**自然语言意图**（"把客厅灯打开"），由本机解析成计划再执行。
 *   · `task_request`   ——**一整件任务**（一段任务描述 + 验收标准），交本机任务引擎排队执行、回摘要。
 * 故 **IM 审批默认只给 `intent_control`**（见 `DEFAULT_TERMINAL_CAPABILITIES`）：一句话的意图经过本机解析，
 * 比让终端直发原始动作更可控；原始动作与任务请求须用户在桌面闸里**显式勾选**（承 zx_20261018_1 D-2）。
 * 新增一项须**穷举两侧读点**：白名单（这里）∩ 用户批准（`capabilities_json`）——二者都过才放行。
 */
export const EXTERNAL_CAPABILITIES = [
  'device_control',
  'intent_control',
  'task_request',
  /**
   * zx_20261201_1 S2（F3 感官上行）：端把采集到的音频/画面**回传**给本机。
   *
   * 为什么它必须是**单独一项能力**而不是塞进 `task_request`：感知是**隐私最高危**的那类动作
   *   （麦克风/摄像头），用户批准一台"只用来交任务"的耳机时，不该顺带把它的麦克风也打开。
   *   **默认不授**（`DEFAULT_TERMINAL_CAPABILITIES` 不含它）——这与"默认关"的纪律一致。
   */
  'sense_uplink',
  /**
   * zx_20261201_3 C5（F12）：端接轻活（记录/查询/确认）。
   *   **默认不授**；端动作只落 `wa_end_actions`，不建子任务、不进 ANS 台账。
   */
  'end_action',
  /**
   * zx_20261202_1 S7（方案 §4.4「AI 终端」段）：**只读设备目录**。
   *
   * 为什么单列一项：读目录与控设备是**两件事**——用户可能愿意"让它看看家里有什么"，
   *   但不愿意"让它能按开关"。混进 `device_control` 就等于用一次显式授权换走了两次。
   * **默认不授**（`DEFAULT_TERMINAL_CAPABILITIES` 不含它，既有不变量不动）；
   * 载荷**已脱敏**（`device-list-view.ts` 的唯一投影：设备名/房间/类目/在线态，不含 id/地址/IP/凭据）。
   */
  'device_list',
] as const;
export type ExternalCapability = (typeof EXTERNAL_CAPABILITIES)[number];

/** 人话能力名（面板/回执直接上屏用；键类型取 `ExternalCapability` ⇒ 漏一项是编译期错）。 */
export const EXTERNAL_CAPABILITY_LABEL: Record<ExternalCapability, string> = {
  device_control: '设备控制',
  intent_control: '意图控制',
  task_request: '任务请求',
  sense_uplink: '感官回传',
  end_action: '端接活',
  device_list: '设备目录',
};

/** 人话风险说明（审批面板逐项上屏；**与 label 同源同表**，不另立一份词表）。 */
export const EXTERNAL_CAPABILITY_NOTE: Record<ExternalCapability, string> = {
  device_control: '原始动作：终端自己决定对哪台设备下发什么动作。默认不给，须在此显式勾选。',
  intent_control: '自然语言意图：终端说一句要做什么，由本机解析成计划再执行。默认授予。',
  task_request: '交一整件任务给本机排队执行（占用本机算力与任务队列）。默认不给，须在此显式勾选；在途配额按形制派生（手机 3 / 耳机 1 / 戒指 1）。',
  sense_uplink: '感官回传：终端把麦克风/相机的采集件送回本机（默认关；开启后仍受每分钟帧数/音频秒数与每日字节预算约束，原始件只落 data/sense/ 并在 24 小时后清理）。',
  end_action: '接轻活：把「记一下 / 查一下 / 确认一下」这类小动作派给最近的端（60 秒内不接即回落桌面；不建子任务、不进节点台账）。默认不给。',
  device_list: '读设备目录：终端可读到**脱敏后**的设备名 / 房间 / 类目 / 在线态（不含设备 id、内部地址、IP 与任何凭据）。只读、不控。默认不给，须在此显式勾选。',
};

export function isExternalCapability(cap: string): cap is ExternalCapability {
  return (EXTERNAL_CAPABILITIES as readonly string[]).includes(cap);
}

/** 门牌上对外自述的一条能力（zx_20261021_3 批四）——**类目级**，不含"批给谁/用了哪台设备"。 */
export interface OfferedCapability {
  key: ExternalCapability;
  label: string;
  /** 恒为 true：两类能力都必须经**配对 + 用户勾选**才生效（不是一见面就能用）。 */
  requires_approval: true;
}

/**
 * 门牌的能力自述（**唯一组装处**）。门牌与 rr 判据同引此函数，不在门里另拼一份。
 * ⚠ 这里答的是"本机**能开**什么类的能力"，不是"**已批**给谁"——后者在凭据里，门内 `/capabilities` 才看得到。
 */
export function offeredCapabilities(): OfferedCapability[] {
  return EXTERNAL_CAPABILITIES.map((key) => ({
    key,
    label: EXTERNAL_CAPABILITY_LABEL[key],
    requires_approval: true as const,
  }));
}

/**
 * **`/invoke` 可原始调用的能力**（zx_20261018_1 批一 D-2）——刻意**窄于** `EXTERNAL_CAPABILITIES`：
 * `intent_control` 是"把一句话交给本机解析"，不是"让终端直接下命令"；它**不可**经 `/invoke` 直调，
 * 否则"默认授予的意图能力"就成了绕过原始动作显式授权（`device_control` 须桌面勾选）的后门。
 * `task_request`（M5b）可直调：它本就是"交一整件任务"的入口，与意图协议不是同一条路。
 * 本项须与 `EXTERNAL_CAPABILITIES` 分开，不靠注释约定（维特根斯坦·意义即用法：词怎么被用，才是它的意思）。
 *
 * zx_20261202_1 S7：`device_list` 加进来——它是**只读**能力（不碰设备、不落副作用），
 *   且载荷由 `device-list-view.ts` 唯一脱敏投影给出；直调它不构成"绕过原始动作授权"的后门
 *   （与 `intent_control` 相反：后者会触发本机解析与执行）。它**仍然默认不授**，闸序不变。
 */
export const INVOKE_CAPABILITIES = ['device_control', 'task_request', 'device_list'] as const;
export type InvokeCapability = (typeof INVOKE_CAPABILITIES)[number];

export function isInvocableCapability(cap: string): cap is InvokeCapability {
  return (INVOKE_CAPABILITIES as readonly string[]).includes(cap);
}

/**
 * **批准时默认授予**的能力面——IM 审批（用户只回一句话，看不到勾选框）走这一份；
 * 桌面闸的勾选框初值也取这一份（`external.ipc.ts` 回给渲染层）。
 * 只含 `intent_control`：意图受本机解析与安全闸约束，原始动作须显式勾选（见上）。
 */
export const DEFAULT_TERMINAL_CAPABILITIES: readonly ExternalCapability[] = ['intent_control'];

/** 留痕结果三态——**被拒同样留痕**（`denied`），执行不成功记 `error`。 */
export type ExternalCallResult = 'ok' | 'denied' | 'error';

/** 一条外部调用留痕（`wa_external_calls` 的投影）。 */
export interface ExternalCallRow {
  id: string;
  terminal_id: string;
  capability: string;
  args: Record<string, unknown>;
  result: string;
  /** 机器可读的判据档位（`capability_not_allowed` / `not_authorized` / …）；成功为空串。 */
  reason: string;
  remote_addr: string;
  created_at: string;
}

/** 写库时刻（DB 格式 UTC 串）——与库内 `datetime('now')` 同基准同格式（同 `device-registry.ts`）。 */
function dbUtcAt(at: Date): string {
  return at.toISOString().slice(0, 19).replace('T', ' ');
}
function dbNowUtc(): string {
  return dbUtcAt(new Date());
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw.length === 0) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

/** 落一条外部调用留痕，返回其 id。**被拒/出错也须经过这里**（"被拒也留痕"的唯一写口）。 */
export function recordExternalCall(
  db: ExternalCallDb,
  entry: {
    terminalId: string;
    capability: string;
    args?: Record<string, unknown>;
    result: ExternalCallResult;
    reason?: string;
    remoteAddr?: string;
  },
  now?: string,
): string {
  const id = randomUUID();
  db.prepare(
    'INSERT INTO wa_external_calls (id, terminal_id, capability, args_json, result, reason, remote_addr, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    entry.terminalId,
    entry.capability,
    JSON.stringify(entry.args ?? {}),
    entry.result,
    entry.reason ?? '',
    entry.remoteAddr ?? '',
    now ?? dbNowUtc(),
  );
  return id;
}

/** 外部调用留痕（最近在前）。 */
export function listExternalCalls(db: ExternalCallDb, limit = 50): ExternalCallRow[] {
  const rows = db.prepare(
    'SELECT id, terminal_id, capability, args_json, result, reason, remote_addr, created_at FROM wa_external_calls ORDER BY created_at DESC LIMIT ?',
  ).all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    terminal_id: String(r.terminal_id),
    capability: String(r.capability),
    args: parseJson<Record<string, unknown>>(r.args_json, {}),
    result: String(r.result ?? ''),
    reason: String(r.reason ?? ''),
    remote_addr: String(r.remote_addr ?? ''),
    created_at: String(r.created_at ?? ''),
  }));
}

/* ── 能力面（门外看什么 / 门外能做什么）────────────────────────────────────── */

/**
 * 脱敏设备行（罗尔斯·无知之幕）——**只此五样**：叫什么 / 自述 kind / 归一类目 / 房间 / 能做什么。
 *
 * zx_20261029_2 M3：加 `kind_class` 与 `room`。二者只在**配对后**的 `/capabilities` 出现
 * （门外门牌只有类目计数，没有实例）——终端据此把自己的话落到"哪间屋、哪类设备"，
 * 不必认识每个协议的原始词；`kind` 仍原样保留（自述是设备说的话，不改写）。
 */
export interface RedactedDevice {
  /** "我们叫它什么"（别名优先，回退自述名）——与面板/工具**同一把尺**（`device-name.ts`）。 */
  call_name: string;
  kind: string;
  /** 归一类目（`kind_class`，真源 `device-kind.ts`；旧行缺列时现算）。 */
  kind_class: DeviceKindClass;
  /** 用户指派的房间名（未指派 ⇒ 空串）。 */
  room: string;
  /** 设备自述的能力清单（service type / TXT 键派生；不自造）。 */
  actions: string[];
}

/**
 * 台账 → 脱敏清单。⚠ 这里**刻意只挑五样**：`address` / `port` / `protocol` / `status_json` /
 *   `authorized` / `controllable` **一律不出门**（网络坐标与授权态是门内之物）。
 *   要新增对外字段，须先在**无知之幕**下问一句"门外的人真的需要它吗"，再改这里（唯一出入口）。
 */
export function redactedDevices(devices: AnsDevice[]): RedactedDevice[] {
  return devices.map((d) => ({
    call_name: deviceCallName(d),
    kind: d.kind,
    kind_class: deviceKindClassOf(d),
    room: d.room ?? '',
    actions: [...d.capabilities],
  }));
}

export interface ExternalCapabilitiesPayload {
  terminal_id: string;
  /** **白名单 ∩ 该终端获批**的能力（未被批准的不列——不提示"你可以申请更多"，那会变成推销面）。 */
  capabilities: ExternalCapability[];
  /** 可用的意图协议（id/label/参数名——**只有词**，没有任何设备坐标）。 */
  intents: ReturnType<typeof publicIntents>;
  /** 已登记的房间名（非空、去重；批三接真源，此前由装配层给空表）。 */
  rooms: string[];
  devices: RedactedDevice[];
  /** zx_20261121_2 M2：这台终端被限制在什么范围（脱敏，只回范围本身）。 */
  scope?: TerminalGrant['scope'];
}

/** 计划由谁排出（zx_20261029_2 M2）：规则表优先，规则排不出才请模型补一步棋。 */
export type IntentPlanSource = 'rule' | 'model';

/**
 * 意图规划结果——解析器（`home-intent.ts`，批五接上）与本模块之间的**唯一形状**。
 * `source` / `message`（zx_20261029_2 M2）为**可选**：老路径（`planHomeComfort` 直返）不带，
 * 只有 `resolveComfortIntent` 才补——失败时给一句**可行动**的下一步，成功时如实标"谁排的"。
 */
export type IntentResolveOutcome =
  | { ok: true; steps: IntentStep[]; skipped: IntentSkip[]; source?: IntentPlanSource }
  | { ok: false; reason: 'needs_clarification'; candidates: string[]; skipped?: IntentSkip[]; source?: IntentPlanSource; message?: string }
  | { ok: false; reason: string; skipped?: IntentSkip[]; source?: IntentPlanSource; message?: string };

export interface IntentResolveInput {
  intent: string;
  params: Record<string, unknown>;
}

/** 门端点回包（形状与 `inbound-gate.InboundResult` **同形**：`{status, body}`）。 */
export interface ExternalCapabilityResult { status: number; body: unknown }

/** zx_20261027_3 M5b：「任务请求」的入参上限（与审批面板/文档同一口径）。 */
export const TASK_REQUEST_MAX_PROMPT = 4000;
export const TASK_REQUEST_MAX_ACCEPTANCE = 2000;

export interface TaskRequestInput {
  prompt: string;
  acceptanceCriteria: string;
  /** 发起者身份——装配层可据此把任务记到"外部终端"名下。 */
  terminalId: string;
}

/** 一件外部任务请求的结局——**失败也回 `taskId`**（便于追责，不交白卷）。 */
export type TaskRequestOutcome =
  | { ok: true; taskId: string; taskStatus: string; summary: string }
  | { ok: false; taskId?: string; taskStatus?: string; summary?: string; error: string };

/** "控一台设备"那一跳的注入面——真实现由 `main/index.ts` 装配（本模块不引 `tools/device.ts`）。 */
export interface ExternalCapabilityDeps {
  listDevices(): AnsDevice[];
  /** zx_20261121_2 M2：该终端的授权边界；缺省（旧装配/测试）⇒ 全部/不限/允许。 */
  getGrant?(terminalId: string): TerminalGrant;
  /** zx_20261121_2 M2：按 id/名解析设备（与门内 `controlDevice` 同一把解析尺）；缺省 ⇒ 不做范围复核。 */
  resolveDevice?(ref: { deviceId?: string; name?: string }): AnsDevice | null;
  /**
   * 执行一次 `device_control`。返回体取 `device-registry.DeviceControlOutcome`（工具/面板/门**同形**）。
   * 传进来的已是终端报的**原始内层参数**（`{deviceId|name, action, args}`）——"按名解析成哪台设备"由装配层
   * 决定（复用 `resolveDeviceByName`），本模块不掺和台账语义。
   * `terminalId`（zx_20261016_2）＝**发起者身份**：装配层据此把控制审计的 `actor` 记成
   * `external:<terminalId>`（"这次是谁按的"）——本模块只**如实转交**，不解析。
   */
  controlDevice(inner: { deviceId?: string; name?: string; action: string; args?: Record<string, unknown>; terminalId?: string; planId?: string }): Promise<DeviceControlOutcome>;
  /** 已登记房间（`/capabilities.rooms` 的唯一来源）；未装配 ⇒ 空表（如实，不猜）。 */
  listRooms?(): string[];
  /**
   * 意图 → 计划步骤（确定性规则表在 `home-intent.ts`，批五接上）。
   * 未装配 ⇒ resolve 如实回 503 `intent_resolver_unavailable`（不编空计划）。
   * ⚠ 入参**只有** `intent` 与校验后的 `params`——`utterance` 不进来（R-20）。
   * zx_20261029_2 M2：允许异步——模型兜底是一次真网络调用，同步解析器照旧直接返回。
   */
  resolveIntentSteps?(input: IntentResolveInput): IntentResolveOutcome | Promise<IntentResolveOutcome>;
  /**
   * zx_20261027_3 M5b：执行一次 `task_request`——交本机任务引擎跑（生产接线＝`makeRelayRunner`：
   * 「建任务 → 入队 → 等终态 → 回摘要」）。未装配 ⇒ **503 `task_runner_unavailable`**（不假装跑过）。
   */
  runTask?(input: TaskRequestInput): Promise<TaskRequestOutcome>;
  /**
   * zx_20261201_1 §19 D 批（S7）：`task.*` 短意图走这里（与 `/api/v1/tasks` **同一端口**）。
   * 未装配 ⇒ resolve 如实回 503 `task_surface_unavailable`（不假装受理）。
   */
  tasks?: AsyncTaskPort;
  /** 注入时刻（rr 用；生产不传 ⇒ 真实时刻）。 */
  now?(): Date;
  /**
   * zx_20261129_4 甲：高风险计划落 `awaiting_approval` 后的**旁挂通知**（生产＝推 IM + 发瞬态事件）。
   * 本模块保持零 electron/零 IM 依赖；通知失败不影响已落库的计划（机器人可轮询/面板可批）。
   */
  onApprovalRequired?(entry: { terminalId: string; plan: IntentPlanRow; risk: IntentRisk }): void;
  /**
   * zx_20261018_2 批六：「一次调用落账」的**观察面**——本模块保持零 electron/零 eventBus，
   * 由装配层（`main/index.ts`）把它接到瞬态事件 `external.call_recorded`。
   * 观察者异常**不打断**调用（留痕已落库，广播只是让 GUI 不必再猜）。
   */
  onCallRecorded?(entry: { terminalId: string; capability: string; result: ExternalCallResult; reason?: string }): void;
  /**
   * zx_20261201_3 C3：任务提交成功后的旁挂（生产＝把被采用的 sense 件复制/登记到任务）。
   * 只在**真的提交成功**时调用；幂等重放不调用（避免重复挂件）。异常不打断提交。
   */
  onTaskSubmitted?(entry: { terminalId: string; taskId: string; senseFile?: string }): void;
}

/**
 * 能力面**端口**——`inbound-gate.handleInboundRequest` 消费的窄面（`PairingPort` 同范式）。
 * `invoke` 是**唯一异步跳**（真控设备），故返回 `T | Promise<T>`；`capabilities` 纯读，恒同步。
 */
export interface ExternalCapabilityPort {
  capabilities(terminalId: string, allowed: string[]): ExternalCapabilityResult;
  invoke(terminalId: string, allowed: string[], body: unknown, remoteAddr?: string): ExternalCapabilityResult | Promise<ExternalCapabilityResult>;
  /** 意图两跳（zx_20261018_1 批二）：resolve 零副作用落计划；execute 取计划逐步执行（单次）。 */
  resolveIntent(terminalId: string, allowed: string[], body: unknown, remoteAddr?: string): ExternalCapabilityResult | Promise<ExternalCapabilityResult>;
  executeIntent(terminalId: string, allowed: string[], body: unknown, remoteAddr?: string): ExternalCapabilityResult | Promise<ExternalCapabilityResult>;
  /**
   * zx_20261201_3 C1：确认一条 `awaiting_approval` 计划（`{planId, code}`）。
   *   · `capability='task_request'` 的计划 ⇒ **批准即提交任务**（不可逆任务不再“只回草稿、无人执行”）；
   *   · 设备计划 ⇒ 只批准、不执行，端再走 `/intent/execute`（老语义不变）。
   */
  approveIntent(terminalId: string, allowed: string[], body: unknown, remoteAddr?: string): ExternalCapabilityResult | Promise<ExternalCapabilityResult>;
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * 把能力面绑到某个 db + 装配好的设备传动上，供门模块注入（rr 传内存库 + 假传动，生产传主库 + 真编排）。
 *
 * 次序（每一步都**先问再动**，且**被拒也留痕**）：
 *   ① Team 软闸（"外部终端接入"属 Team 档）——锁定即 403 且留痕（`team_required`）；
 *   ② 能力白名单——不在 `EXTERNAL_CAPABILITIES` 内即 403 且留痕（`capability_not_allowed`）；
 *   ③ **可原始调用**——`intent_control` 只受"意图协议"路径服务，**不可**经 `/invoke` 直调 ⇒
 *      403 且留痕（`capability_not_invocable`）；
 *   ④ 该终端获批——用户批准时**没勾**这项即 403 且留痕（`capability_not_granted`）；
 *   ⑤ 执行 → 留痕（`ok` / `denied` / `error`）。
 *   `task_request` 另加**单终端同时 1 件**的在途闸（超 ⇒ 429 `busy`，同样留痕）——防一个终端把本机任务队列打满；
 *   其载荷校验（空 prompt / 超长）在闸后 ⇒ 400 且**不**留痕（烂请求不污染账）。
 * ⚠ 缺 `capability` 字段 ⇒ 400 且**不**留痕（那不是一次"能力调用尝试"，是一条烂请求——别污染账）。
 */
export function createExternalCapabilityPort(
  db: ExternalCallDb & LicenseSettingDb & IntentPlanDb,
  deps: ExternalCapabilityDeps,
): ExternalCapabilityPort {
  const refusal = () => teamFeatureRefusal(db, 'external_terminal');
  /** M5b：每个终端**同时 1 件**任务请求在途（进程内即可——重启后无在途任务，如实不 pretend）。 */
  const taskInFlight = new Set<string>();
  /** 留痕唯一写口的**旁挂观察**（zx_20261018_2 批六）——先落库，再通知；观察者异常不打断调用。 */
  const record = (entry: Parameters<typeof recordExternalCall>[1]): string => {
    const id = recordExternalCall(db, entry);
    try {
      deps.onCallRecorded?.({
        terminalId: entry.terminalId,
        capability: entry.capability,
        result: entry.result,
        reason: entry.reason,
      });
    } catch { /* 观察者异常不打断调用（真相已落库） */ }
    return id;
  };

  /** 授权边界（缺省全部/不限/允许——旧装配与测试不传也能跑）。 */
  const grantOf = (terminalId: string): TerminalGrant => {
    try { return deps.getGrant?.(terminalId) ?? defaultGrant(); } catch { return defaultGrant(); }
  };

  /** 范围复核：解析不到设备 ⇒ 交给门内控制闸（不在这里猜“查无此设备”）。 */
  const outOfScope = (terminalId: string, ref: { deviceId?: string; name?: string }): AnsDevice | null => {
    if (!deps.resolveDevice) return null;
    try {
      const dev = deps.resolveDevice(ref);
      if (!dev) return null;
      return scopeAllowsDevice(grantOf(terminalId).scope, dev) ? null : dev;
    } catch { return null; }
  };

  /** 频率闸：查该终端近 24h 的调用时刻，按滚动窗口判。 */
  const rateRefusal = (terminalId: string): { window: string; limit: number; used: number } | null => {
    try {
      const limits = grantOf(terminalId).rate;
      if (!limits.perMinute && !limits.perHour && !limits.perDay) return null;
      // resolve 零副作用、不计频；execute 的 args 只有 `planId`，resolve 的 args 带 `intent`。
      const rows = db.prepare(
        "SELECT created_at FROM wa_external_calls WHERE terminal_id = ? AND created_at >= datetime('now','-1 day') AND NOT (capability = 'intent_control' AND args_json LIKE '%\"intent\"%')",
      ).all(terminalId) as Array<{ created_at?: string }>;
      const times = rows
        .map((r) => Date.parse(String(r.created_at ?? '').replace(' ', 'T') + 'Z'))
        .filter((t) => Number.isFinite(t));
      const v = rateLimitVerdict(limits, times, Date.now());
      return v.ok ? null : { window: v.window, limit: v.limit, used: v.used };
    } catch { return null; }
  };

  /** 意图计划的联动许可：多步或涉多台设备才要求。 */
  const linkageRefusal = (terminalId: string, steps: Array<{ call_name: string }>): boolean => {
    if (grantOf(terminalId).linkageAllowed) return false;
    const names = new Set(steps.map((s) => String(s.call_name ?? '').trim()).filter(Boolean));
    return steps.length > 1 || names.size > 1;
  };

  /**
   * `task_request` 的执行路（M5b）——闸序的前四步已由 `invoke` 走过，这里只做**载荷校验 → 在途闸 → 执行 → 留痕**。
   * 请求过了闸但执行没成 ⇒ **200 + `ok:false`**（与设备传动失败同形，不当协议错误），`taskId` 照回。
   */
  const runTaskRequest = async (
    terminalId: string,
    inner: Record<string, unknown>,
    remoteAddr?: string,
  ): Promise<ExternalCapabilityResult> => {
    const capability = 'task_request';
    const prompt = typeof inner.prompt === 'string' ? inner.prompt.trim() : '';
    const acceptance = typeof inner.acceptance_criteria === 'string' ? inner.acceptance_criteria.trim() : '';
    // 烂请求不落账（与缺 `capability` 同族）：先校验，再谈在途闸/执行/留痕。
    if (!prompt) return { status: 400, body: { error: 'prompt_required' } };
    if (prompt.length > TASK_REQUEST_MAX_PROMPT) {
      return { status: 400, body: { error: 'prompt_too_long', limit: TASK_REQUEST_MAX_PROMPT } };
    }
    if (acceptance.length > TASK_REQUEST_MAX_ACCEPTANCE) {
      return { status: 400, body: { error: 'acceptance_criteria_too_long', limit: TASK_REQUEST_MAX_ACCEPTANCE } };
    }
    // 留痕只存**截断摘要**（账本不该变成终端任务的全文堆放处）；全文已在任务描述里。
    const traceArgs = { prompt: prompt.slice(0, 500), acceptance_criteria: acceptance.slice(0, 500) };
    if (taskInFlight.has(terminalId)) {
      record({ terminalId, capability, args: traceArgs, result: 'denied', reason: 'busy', remoteAddr });
      return { status: 429, body: { error: 'busy', detail: '同一终端同时只允许 1 件任务请求在途' } };
    }
    const runner = deps.runTask;
    if (!runner) {
      record({ terminalId, capability, args: traceArgs, result: 'error', reason: 'task_runner_unavailable', remoteAddr });
      return { status: 503, body: { error: 'task_runner_unavailable' } };
    }
    taskInFlight.add(terminalId);
    try {
      let outcome: TaskRequestOutcome;
      try {
        outcome = await runner({ prompt, acceptanceCriteria: acceptance, terminalId });
      } catch (e) {
        record({ terminalId, capability, args: traceArgs, result: 'error', reason: 'task_runner_failed', remoteAddr });
        return { status: 502, body: { error: 'task_runner_failed', message: (e as Error)?.message || String(e) } };
      }
      if (outcome.ok) {
        record({ terminalId, capability, args: traceArgs, result: 'ok', remoteAddr });
        return { status: 200, body: { ok: true, taskId: outcome.taskId, taskStatus: outcome.taskStatus, summary: outcome.summary } };
      }
      record({
        terminalId, capability, args: traceArgs, result: 'error',
        reason: `task_${outcome.taskStatus || 'failed'}`, remoteAddr,
      });
      return {
        status: 200,
        body: {
          ok: false,
          taskId: outcome.taskId ?? '',
          taskStatus: outcome.taskStatus ?? '',
          summary: outcome.summary ?? '',
          error: outcome.error,
        },
      };
    } finally {
      taskInFlight.delete(terminalId);
    }
  };

  return {
    capabilities(terminalId, allowed) {
      const locked = refusal();
      if (locked) return { status: 403, body: { error: 'team_required', message: locked } };
      const caps = EXTERNAL_CAPABILITIES.filter((c) => allowed.includes(c));
      const grant = grantOf(terminalId);
      const inScope = deps.listDevices().filter((d) => scopeAllowsDevice(grant.scope, d));
      // rooms 仍以装配层 `listRooms` 为真源（R-25）；范围收窄时只保留范围内的房间。
      const scopedRooms = new Set(inScope.map((d) => normalizeRoomName(String(d.room ?? '')).toLowerCase()).filter(Boolean));
      const scopeRooms = new Set(grant.scope.rooms.map((r) => normalizeRoomName(r).toLowerCase()));
      const rooms = [...new Set((deps.listRooms?.() ?? [...scopedRooms]).map((r) => r.trim()).filter(Boolean))]
        .filter((r) => grant.scope.mode === 'all' || scopedRooms.has(normalizeRoomName(r).toLowerCase()) || scopeRooms.has(normalizeRoomName(r).toLowerCase()))
        .sort();
      const payload: ExternalCapabilitiesPayload = {
        terminal_id: terminalId,
        capabilities: caps,
        intents: publicIntents(),
        rooms,
        devices: redactedDevices(inScope),
        scope: grant.scope,
      };
      return { status: 200, body: payload };
    },

    async invoke(terminalId, allowed, body, remoteAddr) {
      const b = asRecord(body);
      const capability = typeof b.capability === 'string' ? b.capability : '';
      if (!capability) return { status: 400, body: { error: 'capability_required' } };
      const inner = asRecord(b.args);

      const locked = refusal();
      if (locked) {
        record({ terminalId, capability, args: inner, result: 'denied', reason: 'team_required', remoteAddr });
        return { status: 403, body: { error: 'team_required', message: locked } };
      }
      if (!isExternalCapability(capability)) {
        record({ terminalId, capability, args: inner, result: 'denied', reason: 'capability_not_allowed', remoteAddr });
        return { status: 403, body: { error: 'capability_not_allowed', capability } };
      }
      if (!isInvocableCapability(capability)) {
        record({ terminalId, capability, args: inner, result: 'denied', reason: 'capability_not_invocable', remoteAddr });
        return { status: 403, body: { error: 'capability_not_invocable', capability } };
      }
      if (!allowed.includes(capability)) {
        record({ terminalId, capability, args: inner, result: 'denied', reason: 'capability_not_granted', remoteAddr });
        return { status: 403, body: { error: 'capability_not_granted', capability } };
      }
      // zx_20261121_2 M2：频率闸（设备控制与任务请求都算真副作用；resolve 不计）。
      const rate = rateRefusal(terminalId);
      if (rate) {
        record({ terminalId, capability, args: inner, result: 'denied', reason: 'rate_limited', remoteAddr });
        return { status: 429, body: { error: 'rate_limited', window: rate.window, limit: rate.limit, used: rate.used } };
      }
      // zx_20261121_2 M2：设备范围闸（只对设备控制；任务请求不走设备）。
      if (capability === 'device_control') {
        const dev = outOfScope(terminalId, {
          deviceId: typeof inner.deviceId === 'string' ? inner.deviceId : undefined,
          name: typeof inner.name === 'string' ? inner.name : undefined,
        });
        if (dev) {
          record({ terminalId, capability, args: inner, result: 'denied', reason: 'out_of_scope', remoteAddr });
          return { status: 403, body: { error: 'out_of_scope', device: dev.name, scope: grantOf(terminalId).scope } };
        }
      }

      // zx_20261202_1 S7：`device_list` 是**只读**能力——闸序①②③④与频率闸**全部沿用上面的既有代码**
      //   （未获批 ⇒ 已经在④回了 403 `capability_not_granted` 并留痕，这里不另写一套拒绝逻辑）；
      //   执行体只有一件：把台账设备过唯一脱敏投影（`toTerminalDeviceCard`）。不碰设备、不落副作用。
      //   范围（`grant.scope`）照既有规矩收窄——"看不见的房间"也不该出现在目录里。
      if (capability === 'device_list') {
        const grant = grantOf(terminalId);
        const devices = deps.listDevices()
          .filter((d) => scopeAllowsDevice(grant.scope, d))
          .map((d) => toTerminalDeviceCard(d));
        record({ terminalId, capability, args: inner, result: 'ok', remoteAddr });
        return { status: 200, body: { ok: true, capability, devices } };
      }

      // M5b：任务请求是**另一条执行路**（交本机任务引擎跑），前四道闸与设备控制同族，之后各走各的。
      if (capability === 'task_request') {
        return runTaskRequest(terminalId, inner, remoteAddr);
      }

      const action = typeof inner.action === 'string' ? inner.action : '';
      const outcome = await deps.controlDevice({
        deviceId: typeof inner.deviceId === 'string' ? inner.deviceId : undefined,
        name: typeof inner.name === 'string' ? inner.name : undefined,
        action,
        args: asRecord(inner.args),
        // 发起者身份（zx_20261016_2）——装配层据此把控制审计记成 `external:<id>`。
        terminalId,
      });
      if (outcome.ok) {
        record({ terminalId, capability, args: inner, result: 'ok', remoteAddr });
        return { status: 200, body: { ok: true, capability, result: outcome.result } };
      }
      // 拒绝（安全闸 K-6：未授权/高危/不可控/查无此设备）⇒ 403 + `how_to_authorize`（可行动的下一步）。
      if ('denied' in outcome) {
        const reason = 'reason' in outcome ? String(outcome.reason) : 'denied';
        const how = 'how_to_authorize' in outcome ? String(outcome.how_to_authorize) : '';
        record({ terminalId, capability, args: inner, result: 'denied', reason, remoteAddr });
        return { status: 403, body: { ok: false, capability, error: reason, how_to_authorize: how } };
      }
      // 传动失败（设备没答理）——请求本身过了闸，是执行没成 ⇒ 200 + `ok:false`（与工具返回同形，不当成协议错误）。
      record({ terminalId, capability, args: inner, result: 'error', remoteAddr });
      return { status: 200, body: { ok: false, capability, result: 'result' in outcome ? String(outcome.result) : '' } };
    },

    /**
     * 第一跳：把一句意图落成**计划**（R-14：零副作用——不碰设备，只写 `wa_intent_plans`）。
     * 闸序与 `/invoke` 同族：① Team ② 该终端获批 `intent_control`；随后校验词表/参数（R-13）。
     * `utterance` 只落留痕账，**不进**解析器（R-20）。
     */
    async resolveIntent(terminalId, allowed, body, remoteAddr) {
      const capability = INTENT_CAPABILITY;
      const locked = refusal();
      if (locked) {
        record({ terminalId, capability, args: asRecord(body), result: 'denied', reason: 'team_required', remoteAddr });
        return { status: 403, body: { error: 'team_required', message: locked } };
      }
      // zx_20261201_1 §19 D 批（S7）：`task.*` 是**任务面**短意图（交办/问进度/叫停），
      //   与设备意图 `home.*` 是两条路（本文件头 §S3 已裁定）。它只要求 `task_request` 能力，
      //   故**先于**下面的 `intent_control` 闸分流；设备计划/审批链与 `/invoke` 一行不动。
      //   给全可逆性且不可逆 ⇒ 只回草稿态、不提交（用户裁定 A：不阻断简单交办）。
      {
        const tb = asRecord(body);
        const rawIntent = typeof tb.intent === 'string' ? tb.intent.trim() : '';
        if (isTaskIntent(rawIntent)) {
          const taskCap = 'task_request';
          if (!allowed.includes(taskCap)) {
            record({ terminalId, capability: taskCap, args: { intent: rawIntent }, result: 'denied', reason: 'capability_not_granted', remoteAddr });
            return { status: 403, body: { error: 'capability_not_granted', capability: taskCap } };
          }
          const tv = validateTaskIntent({ intent: tb.intent, params: tb.params });
          if (!tv.ok) {
            record({ terminalId, capability: taskCap, args: tb, result: 'denied', reason: tv.body.error, remoteAddr });
            return { status: tv.status, body: tv.body };
          }
          const tasks = deps.tasks;
          if (!tasks) {
            record({ terminalId, capability: taskCap, args: { intent: tv.intent }, result: 'error', reason: 'task_surface_unavailable', remoteAddr });
            return { status: 503, body: { error: 'task_surface_unavailable' } };
          }
          if (tv.intent === TASK_STATUS_INTENT) {
            return tasks.status(terminalId, allowed, String(tv.params.task_id ?? ''));
          }
          if (tv.intent === TASK_CANCEL_INTENT) {
            return tasks.cancel(terminalId, allowed, { task_id: tv.params.task_id });
          }
          const prompt = String(tv.params.prompt ?? '');
          const acceptance = typeof tv.params.acceptance === 'string' ? tv.params.acceptance : '';
          const rev = typeof tv.params.reversibility === 'string' ? tv.params.reversibility : '';
          if (rev && rev !== 'reversible') {
            const compiled = compileDeliverable({ utterance: prompt, acceptance, carrier: tv.params.carrier, reversibility: rev });
            if (compiled.ok && compiled.draft_state) {
              // zx_20261201_3 C1：不可逆任务**落计划**（带批准码），批准时才提交——不再“只回草稿、无人执行”。
              const now = deps.now?.() ?? new Date();
              const approvalCode = generateApprovalCode();
              const created = createIntentPlan(db, {
                terminalId,
                capability: taskCap,
                params: {
                  intent: 'task.start', prompt, acceptance,
                  ...(typeof tv.params.carrier === 'string' ? { carrier: tv.params.carrier } : {}),
                  reversibility: rev,
                  ...(typeof tv.params.request_id === 'string' ? { request_id: tv.params.request_id } : {}),
                  ...(typeof tb.thread_id === 'string' ? { thread_id: tb.thread_id } : {}),
                },
                steps: [],
                skipped: [],
                status: 'awaiting_approval',
                approvalCode,
                approvalExpiresAt: dbUtcAt(new Date(now.getTime() + INTENT_APPROVAL_TTL_SEC * 1000)),
                ...(typeof tv.params.request_id === 'string' ? { requestId: tv.params.request_id } : {}),
                risk: { level: 'high', reasons: [] },
                now,
              });
              record({ terminalId, capability: taskCap, args: { intent: tv.intent, planId: created.id }, result: 'ok', reason: 'draft_state', remoteAddr });
              return {
                status: 202,
                body: {
                  approvalRequired: true, draft_state: true, planId: created.id,
                  approvalCode, expiresIn: created.expiresIn,
                  draft: compiled.draft, message: compiled.summary,
                },
              };
            }
            if (!compiled.ok) {
              // 缺验收/承载端等：**点名缺什么**，不替用户编，也不提交。
              record({ terminalId, capability: taskCap, args: { intent: tv.intent }, result: 'denied', reason: 'need_acceptance', remoteAddr });
              return {
                status: 202,
                body: {
                  approvalRequired: true, reason: 'need_acceptance',
                  missing: compiled.missing, message: compiled.message,
                },
              };
            }
          }
          return tasks.submit(terminalId, allowed, {
            prompt,
            ...(acceptance ? { acceptance } : {}),
            ...(typeof tv.params.request_id === 'string' ? { request_id: tv.params.request_id } : {}),
            ...(typeof tb.thread_id === 'string' ? { thread_id: tb.thread_id } : {}),
          });
        }
      }
      if (!allowed.includes(capability)) {
        record({ terminalId, capability, args: asRecord(body), result: 'denied', reason: 'capability_not_granted', remoteAddr });
        return { status: 403, body: { error: 'capability_not_granted', capability } };
      }
      const b = asRecord(body);
      const v = validateIntent({ intent: b.intent, params: b.params });
      if (!v.ok) {
        record({
          terminalId, capability, args: asRecord(body), result: 'denied',
          reason: v.body.error, remoteAddr,
        });
        return { status: v.status, body: v.body };
      }
      // zx_20261129_4 甲：幂等——同终端同 `request_id` 直接回既有计划（不重复解析、不重复问）。
      const requestId = typeof v.params.request_id === 'string' ? v.params.request_id.trim() : '';
      if (requestId) {
        const existing = findIntentPlanByRequestId(db, terminalId, requestId);
        if (existing) {
          const planned = parsePlanJson(existing);
          record({ terminalId, capability, args: { intent: v.intent, requestId, planId: existing.id }, result: 'ok', reason: 'idempotent_replay', remoteAddr });
          return {
            status: 200,
            body: {
              planId: existing.id, expiresIn: INTENT_PLAN_TTL_SEC,
              steps: planned.steps, skipped: planned.skipped,
              source: existing.source, idempotent: true,
              approvalRequired: existing.status === 'awaiting_approval',
              ...(existing.status === 'awaiting_approval' ? { approvalCode: existing.approval_code } : {}),
              status: existing.status,
            },
          };
        }
      }

      const planner = deps.resolveIntentSteps;
      if (!planner) {
        record({ terminalId, capability, args: asRecord(body), result: 'error', reason: 'intent_resolver_unavailable', remoteAddr });
        return { status: 503, body: { error: 'intent_resolver_unavailable' } };
      }
      let outcome: IntentResolveOutcome;
      try {
        // ⚠ 只传 intent + 校验后的 params；`utterance` 不进来（R-20）。
        outcome = await planner({ intent: v.intent, params: v.params });
      } catch (e) {
        record({ terminalId, capability, args: asRecord(body), result: 'error', reason: 'intent_resolver_failed', remoteAddr });
        return { status: 500, body: { error: 'intent_resolver_failed', message: (e as Error)?.message || String(e) } };
      }
      if (!outcome.ok) {
        const reason = outcome.reason;
        record({
          terminalId, capability, args: asRecord(body), result: 'denied', reason, remoteAddr,
        });
        // 被略过的设备照实带回（"为什么没做它"——与成功回包同一字段名，不静默丢）。
        // zx_20261029_2 M2：`message` 是给门外看的**可行动**下一步（不再只回一个机器码）。
        const skipped = outcome.skipped ?? [];
        const message = outcome.message ? { message: outcome.message } : {};
        if (reason === 'needs_clarification' && 'candidates' in outcome) {
          return { status: 409, body: { error: 'needs_clarification', candidates: outcome.candidates, skipped, ...message } };
        }
        return { status: 409, body: { error: reason, skipped, ...message } };
      }
      // zx_20261121_2 M2：联动许可（多步/多设备）与设备范围（逐步解析）在**建计划前**复核。
      if (linkageRefusal(terminalId, outcome.steps)) {
        record({ terminalId, capability, args: asRecord(body), result: 'denied', reason: 'linkage_not_allowed', remoteAddr });
        return { status: 403, body: { error: 'linkage_not_allowed', message: '该终端未被允许联动（多步/多设备）；请在「协同 → 门」开启，或改用单设备意图。' } };
      }
      const outside = outcome.steps
        .filter((s) => !!outOfScope(terminalId, { name: s.call_name }))
        .map((s) => s.call_name);
      if (outside.length > 0) {
        record({ terminalId, capability, args: asRecord(body), result: 'denied', reason: 'out_of_scope', remoteAddr });
        return { status: 403, body: { error: 'out_of_scope', devices: outside } };
      }
      const now = deps.now?.() ?? new Date();
      // 惰性收口：过期未答的审批窗在本轮顺手结清（无定时器、可测）。
      reclaimExpiredApprovals(db, now);
      // zx_20261129_4 甲：风险分级**只作用于新的自由文本路径 `home.ask`**。
      //   既有的 `home.comfort` / `home.away` 是确定性、有界的结构化意图，保持原行为（不打断旧终端）；
      //   自由文本可能被模型排得更宽，才需要"此刻问一声"。这是刻意收窄作用面，不是漏做。
      const risk = v.intent === HOME_ASK_INTENT
        ? classifyIntentRisk(outcome.steps, deps.listDevices())
        : ({ level: 'low', reasons: [] } as IntentRisk);
      if (risk.level === 'high') {
        const approvalCode = generateApprovalCode();
        const approvalExpiresAt = new Date(now.getTime() + INTENT_APPROVAL_TTL_SEC * 1000).toISOString().slice(0, 19).replace('T', ' ');
        const plan = createIntentPlan(db, {
          terminalId, capability, params: v.params,
          steps: outcome.steps, skipped: outcome.skipped,
          source: outcome.source ?? 'rule', now,
          status: 'awaiting_approval', approvalCode, approvalExpiresAt, requestId, risk,
        });
        record({
          terminalId, capability,
          args: {
            intent: v.intent, params: v.params, planId: plan.id, approvalRequired: true,
            risk: { level: risk.level, reasons: risk.reasons },
            utterance: typeof b.utterance === 'string' ? b.utterance.slice(0, 500) : '',
          },
          result: 'ok', remoteAddr,
        });
        // 旁挂通知失败不影响已落库的计划（面板仍可批、终端仍可轮询）。
        try { deps.onApprovalRequired?.({ terminalId, plan: getIntentPlan(db, plan.id)!, risk }); } catch { /* 旁挂不阻断 */ }
        return {
          status: 202,
          body: {
            planId: plan.id, approvalRequired: true, approvalCode,
            expiresIn: INTENT_APPROVAL_TTL_SEC,
            risk: { level: risk.level, reasons: risk.reasons, message: describeIntentRisk(risk) },
            steps: outcome.steps, skipped: outcome.skipped,
            source: outcome.source ?? 'rule',
          },
        };
      }
      const plan = createIntentPlan(db, {
        terminalId, capability, params: v.params,
        steps: outcome.steps, skipped: outcome.skipped,
        source: outcome.source ?? 'rule', now, requestId, risk,
      });
      record({
        terminalId, capability,
        args: { intent: v.intent, params: v.params, utterance: typeof b.utterance === 'string' ? b.utterance.slice(0, 500) : '', planId: plan.id },
        result: 'ok', remoteAddr,
      });
      return {
        status: 200,
        body: {
          planId: plan.id, expiresIn: INTENT_PLAN_TTL_SEC,
          steps: outcome.steps, skipped: outcome.skipped,
          source: outcome.source ?? 'rule',
        },
      };
    },

    /**
     * 第二跳：认领并执行计划（R-15 过期 409 / R-16 只执行一次 / R-17 逐步结果与顺序）。
     * 步骤只经 `deps.controlDevice`（生产＝`runDeviceControl`，审计与 K-6 同一把尺）。
     */
    async executeIntent(terminalId, allowed, body, remoteAddr) {
      const capability = INTENT_CAPABILITY;
      const b = asRecord(body);
      const planId = typeof b.planId === 'string' ? b.planId.trim() : '';
      if (!planId) return { status: 400, body: { error: 'plan_id_required' } };
      // 过期未答的审批窗先结清（否则 claim 会一直停在 awaiting_approval）。
      reclaimExpiredApprovals(db, deps.now?.() ?? new Date());
      const locked = refusal();
      if (locked) {
        record({ terminalId, capability, args: { planId }, result: 'denied', reason: 'team_required', remoteAddr });
        return { status: 403, body: { error: 'team_required', message: locked } };
      }
      if (!allowed.includes(capability)) {
        record({ terminalId, capability, args: { planId }, result: 'denied', reason: 'capability_not_granted', remoteAddr });
        return { status: 403, body: { error: 'capability_not_granted', capability } };
      }
      // zx_20261121_2 M2：执行前频率闸（真副作用才计）。
      const rate = rateRefusal(terminalId);
      if (rate) {
        record({ terminalId, capability, args: { planId }, result: 'denied', reason: 'rate_limited', remoteAddr });
        return { status: 429, body: { error: 'rate_limited', window: rate.window, limit: rate.limit, used: rate.used } };
      }
      const existing = getIntentPlan(db, planId);
      if (!existing) {
        record({ terminalId, capability, args: { planId }, result: 'denied', reason: 'plan_not_found', remoteAddr });
        return { status: 409, body: { error: 'plan_not_found' } };
      }
      // **别人的计划不能拿**——认领之前先认主（不猜、不代执行）。
      if (existing.terminal_id !== terminalId) {
        record({ terminalId, capability, args: { planId }, result: 'denied', reason: 'plan_not_yours', remoteAddr });
        return { status: 403, body: { error: 'plan_not_yours' } };
      }
      // zx_20261121_2 M2：计划建后授权可能被收窄——执行前按**当前**grant 复核，不执行旧边界下的计划。
      const planned = parsePlanJson(existing).steps;
      if (linkageRefusal(terminalId, planned)) {
        record({ terminalId, capability, args: { planId }, result: 'denied', reason: 'linkage_not_allowed', remoteAddr });
        return { status: 403, body: { error: 'linkage_not_allowed', message: '该终端未被允许联动（多步/多设备）。' } };
      }
      const outside = planned.filter((s) => !!outOfScope(terminalId, { name: s.call_name })).map((s) => s.call_name);
      if (outside.length > 0) {
        record({ terminalId, capability, args: { planId }, result: 'denied', reason: 'out_of_scope', remoteAddr });
        return { status: 403, body: { error: 'out_of_scope', devices: outside } };
      }
      const now = deps.now?.() ?? new Date();
      const claim = claimIntentPlan(db, planId, now);
      if (!claim.ok) {
        record({ terminalId, capability, args: { planId }, result: 'denied', reason: claim.reason, remoteAddr });
        return { status: 409, body: { error: claim.reason } };
      }
      // 逐步执行与收口走**共享执行器**（门外/本地工具/面板三路同一份次序；see `intent-plans.ts`）。
      const { status, steps: results } = await executeClaimedIntentPlan(db, claim.plan, async (step) => {
        // 逐步骤再核一次范围（grant 可能在认领与执行之间被收窄）。
        if (outOfScope(terminalId, { name: step.call_name })) {
          return { ok: false, denied: true, reason: 'out_of_scope' };
        }
        const outcome = await deps.controlDevice({
          name: step.call_name,
          action: step.action,
          args: asRecord(step.args),
          terminalId,
          planId,
        });
        if ('denied' in outcome) return { ok: false, denied: true, reason: outcome.reason };
        return { ok: outcome.ok, result: outcome.result, reason: outcome.ok ? undefined : outcome.result };
      }, now);
      const allOk = status === 'executed';
      record({
        terminalId, capability, args: { planId },
        result: allOk ? 'ok' : 'error', remoteAddr,
      });
      return { status: 200, body: { planId, status, steps: results } };
    },

    /**
     * zx_20261201_3 C1：确认一条 `awaiting_approval` 计划。
     *   · `task_request` 计划 ⇒ 批准即认领并**提交任务**（一次确认，之后不可重复执行）；
     *   · 设备计划 ⇒ 只批准（`planned`），端随后走既有 `/intent/execute`。
     * 归属/能力/码/过期全部先问再动；被拒也留痕。
     */
    async approveIntent(terminalId, allowed, body, remoteAddr) {
      const b = asRecord(body);
      const planId = typeof b.planId === 'string' ? b.planId.trim() : '';
      const code = typeof b.code === 'string' ? b.code.trim() : '';
      if (!planId) return { status: 400, body: { error: 'plan_id_required' } };
      const locked = refusal();
      if (locked) {
        record({ terminalId, capability: 'task_request', args: { planId }, result: 'denied', reason: 'team_required', remoteAddr });
        return { status: 403, body: { error: 'team_required', message: locked } };
      }
      reclaimExpiredApprovals(db, deps.now?.() ?? new Date());
      const existing = getIntentPlan(db, planId);
      if (!existing) {
        record({ terminalId, capability: 'task_request', args: { planId }, result: 'denied', reason: 'plan_not_found', remoteAddr });
        return { status: 409, body: { error: 'plan_not_found' } };
      }
      if (existing.terminal_id !== terminalId) {
        record({ terminalId, capability: existing.capability, args: { planId }, result: 'denied', reason: 'plan_not_yours', remoteAddr });
        return { status: 403, body: { error: 'plan_not_yours' } };
      }
      if (!allowed.includes(existing.capability)) {
        record({ terminalId, capability: existing.capability, args: { planId }, result: 'denied', reason: 'capability_not_granted', remoteAddr });
        return { status: 403, body: { error: 'capability_not_granted', capability: existing.capability } };
      }
      const now = deps.now?.() ?? new Date();
      const approved = approveIntentPlan(db, planId, code, now);
      if (!approved.ok) {
        const status = approved.reason === 'bad_code' ? 403 : 409;
        record({ terminalId, capability: existing.capability, args: { planId }, result: 'denied', reason: approved.reason, remoteAddr });
        return { status, body: { error: approved.reason } };
      }
      if (approved.plan.capability !== 'task_request') {
        record({ terminalId, capability: approved.plan.capability, args: { planId }, result: 'ok', reason: 'approved', remoteAddr });
        return { status: 200, body: { planId, status: 'planned', executeRequired: true } };
      }
      const tasks = deps.tasks;
      if (!tasks) {
        record({ terminalId, capability: 'task_request', args: { planId }, result: 'error', reason: 'task_surface_unavailable', remoteAddr });
        return { status: 503, body: { error: 'task_surface_unavailable' } };
      }
      const claim = claimIntentPlan(db, planId, now);
      if (!claim.ok) {
        record({ terminalId, capability: 'task_request', args: { planId }, result: 'denied', reason: claim.reason, remoteAddr });
        return { status: 409, body: { error: claim.reason } };
      }
      let params: Record<string, unknown> = {};
      try { params = JSON.parse(claim.plan.params_json) as Record<string, unknown>; } catch { params = {}; }
      const prompt = String(params.prompt ?? '').trim();
      const acceptance = typeof params.acceptance === 'string' ? params.acceptance : '';
      const out = await tasks.submit(terminalId, allowed, {
        prompt,
        ...(acceptance ? { acceptance } : {}),
        ...(typeof params.request_id === 'string' ? { request_id: params.request_id } : {}),
        ...(typeof params.thread_id === 'string' ? { thread_id: params.thread_id } : {}),
      });
      const submitted = out.status < 400;
      if (submitted) {
        const taskId = String(asRecord(out.body).task_id ?? '');
        if (taskId) {
          try {
            deps.onTaskSubmitted?.({
              terminalId, taskId,
              ...(typeof params.request_id === 'string' ? { senseFile: params.request_id } : {}),
            });
          } catch { /* 挂件失败不影响已提交的任务 */ }
        }
      }
      const finished = finishIntentPlan(db, planId, [
        { call_name: 'task.start', action: 'task.start', ok: submitted, result: JSON.stringify(out.body) },
      ], now);
      record({ terminalId, capability: 'task_request', args: { planId }, result: submitted ? 'ok' : 'error', reason: 'approved_task_plan', remoteAddr });
      return { status: out.status, body: { ...asRecord(out.body), planId, planStatus: finished } };
    },
  };
}
