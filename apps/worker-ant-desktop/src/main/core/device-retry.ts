/**
 * zx_20261217_4 S3（《管子》·度量衡 / 大野耐一·自働化）: 设备控制失败的**唯一判据 + 唯一话术真源**。
 *
 * 病根：`runDeviceControl` 的失败此前只是「一句记账」（`recordDeviceAction` 落 `error`）——
 *   无归类、无有界重试、无不重试的降级口径、无通知。
 *
 * 本模块**零 IO、零 electron**（可受控回归直跑），只做四件纯事：
 *   ① `classifyControlFailure`：把传动返回的失败文本归成三档——
 *        · `transient`  —— 超时 / 连接失败 / 设备忙 / HTTP 5xx：**只重试 1 次、退避 300ms**；
 *        · `permanent`  —— 未授权被拒 / 不可控 / 设备不存在 / 非局域网地址 / HTTP 4xx / 缺配置：
 *                          **重试改不了授权或参数，一次也不重试**；
 *        · `unknown`    —— 文本认不出：**不重试**（宁可少发一次，不双控；不猜——庄子·不预设）。
 *   ② `controlFailureView`：失败回执的**唯一话术真源**（`reason` 说是什么、`next` 说下一步做什么）。
 *        `detail` **原样**保留传动返回的结果文本，不重写（维特根斯坦·意义即用法：就说那句话本身）。
 *   ③ `readbackConfirmsApplied`：重试前「回读确认是否已生效」的判据（只对 cloud/miio 用——它们有状态查询入口；
 *        mqtt/ha 无直查，不猜）。
 *   ④ `shouldNotifyControlFailure`：失败通知的**同设备 5 分钟冷却**判据（不刷屏；抽纯函数，回归可直测）。
 *
 * ⚠ 拒因（未授权/高危/不可控/离线）仍由 `device-registry.deviceControlVerdict` 的 `reason`/`how` 说了算——
 *   本模块**不另写一套**拒因话术（那一支在 `runDeviceControl` 里照旧早退，不进本模块的失败归类）。
 */

/** 控制失败的三档归类。 */
export type ControlFailureKind = 'transient' | 'permanent' | 'unknown';

/** 归类的入参：传动结果（`{ok, result}` 或带 `error` 的失败形状都吃）。 */
export interface ControlFailureInput {
  ok?: boolean;
  result?: string;
  error?: string;
}

/** 归类结论（`rule` 是命中的判据名，供溯源与断言）。 */
export interface ControlFailureClassification {
  kind: ControlFailureKind;
  retryable: boolean;
  backoffMs: number | null;
  rule: string;
}

/** 有界重试：**只重试 1 次**（不是"无限重试"，自働化 = 异常到线即停）。 */
export const CONTROL_RETRY_MAX = 1;

/** 重试前的退避（ms）：给设备一点喘息，不连打两次。 */
export const CONTROL_RETRY_BACKOFF_MS = 300;

/** 失败通知冷却：同一设备 5 分钟内至多一条（不刷屏）。 */
export const DEVICE_CONTROL_FAILURE_NOTIFY_COOLDOWN_MS = 5 * 60_000;

/**
 * 永久失败判据（**先判**——"被拒"的文本里也可能带着"失败"二字，若先跑 transient 判据会被误归成可重试）。
 * 顺序即优先级。
 */
const PERMANENT_RULES: ReadonlyArray<{ rule: string; re: RegExp }> = [
  // 授权/闸口/高危/不可控 —— 重试改不了授权。
  { rule: 'denied', re: /拒绝下发|被拒|拒绝执行|未授权|未开通(授权)?|不允许|禁止|无权|不开放写操作|拒绝出站/ },
  { rule: 'not_controllable', re: /不具备可控|不可控|只读设备/ },
  { rule: 'not_found', re: /设备不存在|不在台账|未找到(该)?设备|unknown device|not found/i },
  // SSRF 围栏：地址不是私网/链路本地/.local（重试同一地址永远一样）。
  { rule: 'non_lan_address', re: /非局域网地址|云元数据端点|只发往局域网|不是私网|只允许私网/ },
  { rule: 'http_4xx', re: /HTTP 4\d\d\b/ },
  // 缺配置：端口/凭据/账号/Provider 未注册/MQTT 客户端未安装——重试也还是缺。
  { rule: 'missing_config', re: /未自述控制端口|缺少(设备\s*id|Provider\s*前缀|地址|访问令牌|访问令牌或地址)|未注册|未安装 MQTT 客户端|未提供状态查询|不合法|格式不符/ },
];

/** 临时（transient）失败判据——可重试（但**只 1 次**）。 */
const TRANSIENT_RULES: ReadonlyArray<{ rule: string; re: RegExp }> = [
  { rule: 'timeout', re: /超时|timeout|timed out|ETIMEDOUT|AbortError/i },
  {
    rule: 'conn_failed',
    re: /ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|socket hang up|fetch failed|请求失败|连接.*(失败|断开)|网络.*(失败|不可达|错误)/i,
  },
  { rule: 'device_busy', re: /设备忙|设备繁忙|\bbusy\b/i },
  { rule: 'http_5xx', re: /HTTP 5\d\d\b/ },
];

/**
 * 把传动失败归成三档。
 *
 * ⚠ 顺序：permanent → transient → unknown。同一条文本两边都沾（如「拒绝下发（不会退回 HTTP 误发）」）
 *   时按 **permanent** 收（重试换不来授权）；一字都不认 ⇒ `unknown`（`retryable:false`，不重试）。
 */
export function classifyControlFailure(result: ControlFailureInput): ControlFailureClassification {
  const text = `${result?.result ?? ''} ${result?.error ?? ''}`.trim();
  if (!text) return { kind: 'unknown', retryable: false, backoffMs: null, rule: 'empty' };
  for (const r of PERMANENT_RULES) {
    if (r.re.test(text)) return { kind: 'permanent', retryable: false, backoffMs: null, rule: r.rule };
  }
  for (const r of TRANSIENT_RULES) {
    if (r.re.test(text)) return { kind: 'transient', retryable: true, backoffMs: CONTROL_RETRY_BACKOFF_MS, rule: r.rule };
  }
  return { kind: 'unknown', retryable: false, backoffMs: null, rule: 'unrecognized' };
}

/** 失败回执的**唯一话术真源**（`detail` 原样保留传动返回文本，不重写）。 */
export interface ControlFailureView {
  ok: false;
  /** 是否发生过有界重试（transient 走完那次重试仍失败 ⇒ true；permanent/unknown ⇒ false）。 */
  retried: boolean;
  /** 是什么（一句人话，含判据名）。 */
  reason: string;
  /** 下一步能做什么（可行动，不是"失败"两字了事）。 */
  next: string;
  /** 传动原样返回的结果文本。 */
  detail: string;
}

/** 每檔的「是什么」（不含判据名，判据名由调用处并入）。 */
const REASON_BY_KIND: Record<ControlFailureKind, string> = {
  transient: '控制未成功：设备暂时无响应或临时故障（已重试 1 次仍失败）',
  permanent: '控制被设备/配置拒绝（重试改不了授权或参数，未再重试）',
  unknown: '控制结果无法判定（认不出失败类型，未再重发——宁可少发一次不双控）',
};

/** 每条判据的「下一步」。缺省回「去面板刷新状态核对实况」。 */
const NEXT_BY_RULE: Record<string, string> = {
  denied: '请在「设备」面板核对该设备的「允许控制」开关与可控状态，按提示处理后重试。',
  not_controllable: '该设备自述只读、不能下发控制——如需操作请到设备本体或厂商 App 进行。',
  not_found: '请先到「设备」面板发现/登记它，再用台账里的设备 id 重试。',
  non_lan_address: '控制只发往局域网地址（私网/链路本地/.local）——请确认设备地址，或改用该设备的云/厂商通道。',
  http_4xx: '设备侧拒收或参数不合（4xx）——请核对动作与参数后再试；原样重试仍会被拒。',
  missing_config: '设备缺可执行配置（端口/凭据/账号/Provider 未注册）——请到「设备」面板补齐后再试。',
  timeout: '设备未在时限内应答——请确认供电与网络后重试。',
  conn_failed: '连不上设备——请确认它与本机在同一局域网且供电正常后再试。',
  device_busy: '设备正忙——稍等片刻再试。',
  http_5xx: '设备侧临时故障（HTTP 5xx）——稍后重试。',
  unrecognized: '请到「设备」面板刷新状态核对实况，再决定要不要点第二次。',
  empty: '传动没有给出失败缘由——请到「设备」面板刷新状态核对实况。',
};

/**
 * 失败回执话术（**唯一真源**）：
 *   `reason` = 什么（按 kind）+ 判据名；`next` = 下一步；`detail` = 传动原文（不重写）。
 * `opts.retried` 缺省按「transient ⇒ 走完那次重试」推导（唯一编排里也显式传）。
 */
export function controlFailureView(
  classified: ControlFailureClassification,
  rawResult: ControlFailureInput,
  opts: { retried?: boolean } = {},
): ControlFailureView {
  const retried = opts.retried ?? (classified.kind === 'transient' && classified.retryable);
  const detail = String(rawResult?.result ?? rawResult?.error ?? '').trim();
  const base = REASON_BY_KIND[classified.kind];
  const withRule = classified.rule && classified.rule !== 'unrecognized' && classified.rule !== 'empty';
  const reason = withRule ? `${base}（${classified.rule}）` : base;
  const next = NEXT_BY_RULE[classified.rule] ?? NEXT_BY_RULE.unrecognized;
  return { ok: false, retried, reason, next, detail };
}

// ─────────────────── 回读确认「是否已生效」（重试前的那一眼） ───────────────────

/** 回读结论的最小形状（与 `device-readback.ReadbackOutcome` 同形，避免反向依赖）。 */
export interface ReadbackLike {
  ok: boolean;
  state?: Record<string, unknown>;
  error?: string;
}

/** 「开」的取值词表（归一后比较，大小写不敏感）。 */
const ON_TOKENS: ReadonlySet<string> = new Set(['on', 'true', '1', 'open', 'opened', 'active', 'running', 'enabled']);
/** 「关」的取值词表。 */
const OFF_TOKENS: ReadonlySet<string> = new Set(['off', 'false', '0', 'close', 'closed', 'inactive', 'stopped', 'disabled']);

/** 各家状态里表示「开关态」的键名（小写）。认不出就不猜（返回 null）。 */
const POWER_KEYS: ReadonlySet<string> = new Set([
  'state', 'power', 'power_state', 'powerstate', 'switch', 'switch_1', 'switchstate', 'switch_state',
  'on', 'onoff', 'on_off', 'relay', 'light',
]);

/** 动作 → 目标极性（开/关）；认不出 ⇒ null（不猜）。 */
const ON_ACTIONS: ReadonlySet<string> = new Set(['turn_on', 'on', 'open', 'start', 'enable']);
const OFF_ACTIONS: ReadonlySet<string> = new Set(['turn_off', 'off', 'close', 'stop', 'disable']);

/** 值 → 开/关（布尔、0/1、常见词表；其余 null）。 */
function polarityOfValue(v: unknown): 'on' | 'off' | null {
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (typeof v === 'number') return v === 1 ? 'on' : v === 0 ? 'off' : null;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (ON_TOKENS.has(s)) return 'on';
    if (OFF_TOKENS.has(s)) return 'off';
  }
  return null;
}

/**
 * 这一跳动作想要的极性：`turn_on`/`open`/`start`/`enable` ⇒ on；`turn_off`/`close`/`stop`/`disable` ⇒ off；
 * 其余（如 `set`）看参数里有没有开关键（`{ state: 'on' }`）——认不出 ⇒ null（判不了，不当已生效）。
 */
function desiredPolarity(action: string, args?: Record<string, unknown>): 'on' | 'off' | null {
  const a = String(action ?? '').trim().toLowerCase();
  if (ON_ACTIONS.has(a)) return 'on';
  if (OFF_ACTIONS.has(a)) return 'off';
  if (args && typeof args === 'object') {
    for (const [k, v] of Object.entries(args)) {
      if (!POWER_KEYS.has(k.toLowerCase())) continue;
      const p = polarityOfValue(v);
      if (p) return p;
    }
  }
  return null;
}

/** 在回读 state 里找「开关态」（只看顶层与其下一层对象；数组/miio 的 `result` 不猜）。 */
function findPowerPolarity(state: Record<string, unknown>): 'on' | 'off' | null {
  const containers: Array<Record<string, unknown>> = [state];
  for (const v of Object.values(state)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) containers.push(v as Record<string, unknown>);
  }
  for (const box of containers) {
    for (const [k, v] of Object.entries(box)) {
      if (!POWER_KEYS.has(k.toLowerCase())) continue;
      const p = polarityOfValue(v);
      if (p) return p;
    }
  }
  return null;
}

/**
 * 「回读确认已生效」判据（重试前用）：回读成功 **且** 读到的开关态 == 这次动作想要的极性。
 *
 * 三条纪律：
 *   ① 只认真实读到的状态（`rb.ok === true` 且 `state` 是对象）；
 *   ② 读不出明确极性 ⇒ **false**（判不了 ≠ 已生效——不猜）；
 *   ③ 只在 `STATE_READBACK_PROTOCOLS`（cloud/miio）的协议上被调用（mqtt/ha 有上行订阅，不问）。
 */
export function readbackConfirmsApplied(
  rb: ReadbackLike | null | undefined,
  action: string,
  args?: Record<string, unknown>,
): boolean {
  if (!rb || rb.ok !== true) return false;
  const state = rb.state;
  if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
  const want = desiredPolarity(action, args);
  if (!want) return false;
  return findPowerPolarity(state as Record<string, unknown>) === want;
}

// ─────────────────── 失败通知冷却（同设备 5 分钟至多一条） ───────────────────

/**
 * 该不该给这台设备发失败通知：上一次通知距今 ≥ `cooldownMs`（缺省 5 分钟）⇒ 发；否则不再发。
 * `lastNotifiedAt` 为空 / 非法 ⇒ 发（第一次失败总要说）。`now` 由调用方注入（回归不靠真墙钟）。
 */
export function shouldNotifyControlFailure(
  lastNotifiedAt: number | null | undefined,
  now: number,
  cooldownMs: number = DEVICE_CONTROL_FAILURE_NOTIFY_COOLDOWN_MS,
): boolean {
  if (lastNotifiedAt == null || !Number.isFinite(lastNotifiedAt)) return true;
  return now - lastNotifiedAt >= Math.max(0, cooldownMs);
}
