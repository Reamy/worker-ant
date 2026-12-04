/**
 * zx_20261202_1 S7（方案 §4.4 承接 D）: **美的云（Midea Cloud）适配层**——首批 2 家之一。
 *
 * 本文件只做四件事（与 `tuya-cloud.ts` 同构，**不新立范式**）：
 *   ① 常量：**官方固定域名** + 分页/超时上限（不接受运行时任意 URL）；
 *   ② 纯函数：请求构造（`buildMideaTokenRequest` / `buildMideaListRequest` / `buildMideaStateRequest` /
 *      `buildMideaCommand`）与响应解析（`parseMideaEnvelope` / `parseMideaDevices` / `parseMideaState`）——
 *      固定输入 ⇒ 固定输出，rr 可直测，**零网络**；
 *   ③ 传输：`MideaTransport` **可注入**（回归注入假传输）；真 fetch 只在 `defaultMideaTransport` 一处；
 *   ④ Provider：`createMideaProvider({ transport, tokenProvider, baseUrl? })` 返回 `DeviceProvider`。
 *
 * ## 四条纪律（**全部来自方案 §4.4，本轮不新立**）
 * 1. **只允许官方固定域名**：`MIDEA_API_HOSTS` 是唯一真源；`resolveMideaBaseUrl()` 对传入 `baseUrl`
 *    做白名单比对，不在表内**当场抛错**（不是静默回退到默认域名——静默回退会让"配错了"看起来像"通了"）。
 * 2. **凭据只从 `secret_ref` 解析，明文只在内存流转**：本模块**不 import 任何设置模块**、不读 settings、
 *    不碰 safeStorage。明文只经工厂注入的 `tokenProvider()` 拿一次（调用方从 `secret_ref` 解出来注入）。
 * 3. **未适配厂商 ⇒ 明确错误码**：本文件只负责美的；"别家厂商"的口径在
 *    `providers/provider-catalog.ts`（`E_PROVIDER_UNSUPPORTED` + "可申请适配"）。
 * 4. **翻不出动作 ⇒ 明确拒，不猜**：`mideaCommandParams()` 只认 `turn_on` / `turn_off` /
 *    `set_temperature` 与显式 `args.raw` 透传；其余一律 `{ error }`，**绝不**编一个数据点发出去。
 *    （方案 §4.4 第 4 条后半句"权限/状态/联动/审计四关"不在这里——它们在既有 `runDeviceControl` 链路，
 *      `controlCloudDevice` 只是四关之后的传动，本文件不另起第二套安全通路。）
 *
 * ⚠ **协议细节 [时间敏感·需验证]**：美的云的端点路径、鉴权字段名、数据点命名**无法在本环境联网核验**。
 *   本文件交付的是 **SPI 契约 + 可注入传输 + 纯函数映射**；真账号联调时若字段名不同，**只改本文件的纯函数**
 *   （注册表 / 台账 / 脱敏口径一律不动）。
 * ⚠ Provider 不碰台账 / 授权 / 审计（那些在 `device-registry` + `runDeviceControl`，语义不搬家）。
 */
import { kindClassOf } from '../device-kind.js';
import type {
  DeviceProvider,
  ProviderControlResult,
  ProviderDevice,
  ProviderStateResult,
} from '../device-provider.js';

// ==================== 常量（固定域名是唯一真源，纪律 1） ====================

/** Provider id（地址约定 `<providerId>:<deviceId>`，见 `device-provider.ts` 的 `cloudAddress`）。 */
export const MIDEA_PROVIDER_ID = 'midea';

/**
 * 美的云**官方固定域名**（常量表；**不要**从设置里读 URL——那会让适配层变成任意出站通道）。
 * [时间敏感·需验证] 目前只登记中国大陆区；其它区若官方给出独立域名，在此**追加一行**即可，调用方无需改。
 */
export const MIDEA_API_HOSTS = {
  cn: 'https://api.smartmidea.net',
} as const;

export type MideaRegion = keyof typeof MIDEA_API_HOSTS;

/** 缺省区域（表里只有 `cn` 时它就是唯一解，不猜不存在的东西）。 */
export const MIDEA_DEFAULT_REGION: MideaRegion = 'cn';

/** 设备列表分页（翻页上限防"永不结束的 hasMore"把同步拖死，同涂鸦的写法）。 */
export const MIDEA_PAGE_SIZE = 50;
export const MIDEA_MAX_PAGES = 20;
export const MIDEA_TIMEOUT_MS = 10_000;

/**
 * 解析 baseUrl：空 ⇒ 默认官方域名；非空 ⇒ 必须在 `MIDEA_API_HOSTS` 白名单里（**当场抛错**）。
 * 末尾斜杠归一，避免拼出 `//v1/...`。
 */
export function resolveMideaBaseUrl(raw?: string | null): string {
  const v = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!v) return MIDEA_API_HOSTS[MIDEA_DEFAULT_REGION];
  const allowed = Object.values(MIDEA_API_HOSTS) as readonly string[];
  if (!allowed.includes(v)) {
    throw new Error(`美的云只允许官方固定域名（${allowed.join(' / ')}），拒绝「${v}」——适配层不是任意出站通道。`);
  }
  return v;
}

// ==================== 传输（可注入；真网络只有一处） ====================

/** 一次出站请求（只含必要四件，便于假传输逐字段断言）。 */
export interface MideaRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

export interface MideaResponse {
  status: number;
  body: string;
}

/** 真网络唯一落点（rr 注入假 `MideaTransport` ⇒ 零真实网络请求）。 */
export type MideaTransport = (req: MideaRequest) => Promise<MideaResponse>;

export async function defaultMideaTransport(req: MideaRequest): Promise<MideaResponse> {
  const res = await fetch(req.url, {
    method: req.method,
    headers: req.headers,
    body: req.body,
    signal: AbortSignal.timeout(MIDEA_TIMEOUT_MS),
  });
  const text = await res.text();
  return { status: res.status, body: text.slice(0, 200_000) };
}

/** 带令牌的公共头（**只放令牌，不放 appSecret**）。 */
function mideaHeaders(accessToken: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(accessToken ? { accessToken } : {}),
  };
}

// ==================== 响应包络（纯函数） ====================

/**
 * 解包美的云统一包络 `{ code: 0, message, data }`。
 * [时间敏感·需验证] `code === 0` 视为成功；非 0 一律如实失败（**不**把"有 data 就当成功"——那是猜）。
 */
export function parseMideaEnvelope(raw: string): { ok: true; data: unknown } | { ok: false; error: string } {
  let json: { code?: unknown; message?: unknown; msg?: unknown; data?: unknown };
  try {
    json = JSON.parse(raw) as typeof json;
  } catch {
    return { ok: false, error: `返回非 JSON：${raw.slice(0, 160) || '（空体）'}` };
  }
  const code = json?.code;
  if (!(code === 0 || code === '0')) {
    return {
      ok: false,
      error: `美的云返回失败：code=${String(code ?? '?')} message=${String(json?.message ?? json?.msg ?? '')}`,
    };
  }
  return { ok: true, data: json?.data };
}

// ==================== 令牌（纯函数；appKey/appSecret 由注入层持有） ====================

/**
 * 构造"用 appKey + appSecret 换 accessToken"的请求。
 * ⚠ 本函数**只构造请求**，不自己读凭据——凭据从 `secret_ref` 解出后由调用方传入（纪律 2）。
 */
export function buildMideaTokenRequest(input: { baseUrl: string; appKey: string; appSecret: string }): MideaRequest {
  return {
    url: `${input.baseUrl}/v1/oauth/token`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appKey: input.appKey, appSecret: input.appSecret }),
  };
}

/** 从令牌响应里取 `accessToken`（两种常见命名都认；都没有 ⇒ 如实失败，不补空串）。 */
export function parseMideaTokenResponse(raw: string): { ok: true; accessToken: string } | { ok: false; error: string } {
  const env = parseMideaEnvelope(raw);
  if (!env.ok) return { ok: false, error: env.error };
  const data = env.data as { accessToken?: unknown; access_token?: unknown };
  const token = typeof data?.accessToken === 'string'
    ? data.accessToken
    : typeof data?.access_token === 'string' ? data.access_token : '';
  if (!token) return { ok: false, error: '令牌响应中无 accessToken' };
  return { ok: true, accessToken: token };
}

// ==================== 设备列表（纯函数） ====================

/**
 * 构造设备列表请求（`GET /v1/device/list`）。
 * [时间敏感·需验证] 端点与查询参数名以官方文档为准；本实现按公开通识形态写，替换面仅限本函数。
 */
export function buildMideaListRequest(input: {
  baseUrl: string;
  accessToken: string;
  page?: number;
  pageSize?: number;
}): MideaRequest {
  const page = Math.max(1, Math.trunc(input.page ?? 1));
  const pageSize = Math.max(1, Math.trunc(input.pageSize ?? MIDEA_PAGE_SIZE));
  const url = `${input.baseUrl}/v1/device/list?pageNo=${page}&pageSize=${pageSize}`;
  return { url, method: 'GET', headers: mideaHeaders(input.accessToken) };
}

interface MideaDeviceRow {
  applianceId?: unknown;
  id?: unknown;
  name?: unknown;
  applianceType?: unknown;
  type?: unknown;
  category?: unknown;
  capabilities?: unknown;
}

/** 单台设备的厂商报文 → Provider 候选（`id` 空 ⇒ `null`，不造行）。 */
function mapMideaDevice(raw: MideaDeviceRow): ProviderDevice | null {
  const id = typeof raw?.applianceId === 'string' && raw.applianceId.trim()
    ? raw.applianceId.trim()
    : typeof raw?.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
  const kindRaw = typeof raw.applianceType === 'string' && raw.applianceType.trim()
    ? raw.applianceType.trim()
    : typeof raw.type === 'string' && raw.type.trim()
      ? raw.type.trim()
      : typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim() : 'unknown';
  // 能力**取设备自述**（厂商给的能力/属性清单），没有就不谎称可控。
  const caps = Array.isArray(raw.capabilities)
    ? raw.capabilities
      .map((c) => (typeof c === 'string' ? c.trim() : ''))
      .filter((c) => c !== '')
      .slice(0, 50)
    : [];
  const kindClass = kindClassOf({ kind: kindRaw, protocol: 'cloud', provider: MIDEA_PROVIDER_ID, capabilities: caps });
  return { id, name, kind: kindRaw, kindClass, capabilities: caps, controllable: caps.length > 0 };
}

/**
 * 解析设备列表响应（`{code:0,data:{list|devices:[...]}}`）。
 * 失败**抛**（由 `listDevices` 冒泡给同步层，界面显示"空态 + 原因"，不假装同步成功）。
 */
export function parseMideaDevices(raw: string): ProviderDevice[] {
  const env = parseMideaEnvelope(raw);
  if (!env.ok) throw new Error(`美的云设备列表解析失败：${env.error}`);
  const data = env.data as { list?: unknown; devices?: unknown };
  const rows = Array.isArray(data?.list)
    ? (data.list as MideaDeviceRow[])
    : Array.isArray(data?.devices) ? (data.devices as MideaDeviceRow[]) : [];
  return rows.map(mapMideaDevice).filter((d): d is ProviderDevice => d !== null);
}

// ==================== 状态查询（纯函数） ====================

/** 构造状态查询请求（`GET /v1/device/state?applianceId=`）。[时间敏感·需验证] */
export function buildMideaStateRequest(input: { baseUrl: string; accessToken: string; deviceId: string }): MideaRequest {
  const url = `${input.baseUrl}/v1/device/state?applianceId=${encodeURIComponent(input.deviceId)}`;
  return { url, method: 'GET', headers: mideaHeaders(input.accessToken) };
}

/**
 * 解析状态响应。
 * ⚠ `online` **只在厂商明确给出布尔值时**才带（`null` = 平台没说 ≠ 离线，与 `device-provider.ts` 同一口径）。
 */
export function parseMideaState(raw: string): ProviderStateResult {
  const env = parseMideaEnvelope(raw);
  if (!env.ok) return { ok: false, error: `美的云状态查询失败：${env.error}` };
  const data = env.data as { attributes?: unknown; status?: unknown; online?: unknown };
  const attributes = data?.attributes != null && typeof data.attributes === 'object'
    ? (data.attributes as Record<string, unknown>)
    : data?.status != null && typeof data.status === 'object'
      ? (data.status as Record<string, unknown>)
      : {};
  return {
    ok: true,
    state: { attributes },
    ...(typeof data?.online === 'boolean' ? { online: data.online } : {}),
  };
}

// ==================== 命令映射（纯函数；翻不出就如实拒，纪律 4） ====================

/** 一条美的云控制参数（`{ name, value }`；[时间敏感·需验证] 数据点命名以官方文档为准）。 */
export interface MideaParam {
  name: string;
  value: unknown;
}

export type MideaParamsPlan = { params: MideaParam[] } | { error: string };

/**
 * 通用 action → 美的云控制参数。
 *   · `turn_on` / `turn_off`：电源点 `power`（`on` / `off`）；
 *   · `set_temperature`：须给数值 `args.temperature`（或 `args.value`）；
 *   · 其余动作：仅当给了 `args.raw`（对象或数组）时**原样透传**；
 *   · 都给不出 ⇒ `{ error }`——**明确拒，不猜数据点**。
 */
export function mideaCommandParams(action: string, args: Record<string, unknown>): MideaParamsPlan {
  const name = String(action ?? '').trim();
  if (name === 'turn_on' || name === 'turn_off') {
    return { params: [{ name: 'power', value: name === 'turn_on' ? 'on' : 'off' }] };
  }
  if (name === 'set_temperature') {
    const rawValue = args.temperature ?? args.value;
    const num = typeof rawValue === 'number' ? rawValue : Number(rawValue);
    if (!Number.isFinite(num)) {
      return { error: '动作「set_temperature」缺少数值参数 temperature（或 value），拒绝下发。' };
    }
    return { params: [{ name: 'temperature', value: num }] };
  }
  if (Array.isArray(args.raw)) {
    return { params: args.raw as MideaParam[] };
  }
  if (args.raw != null && typeof args.raw === 'object') {
    return { params: [args.raw as MideaParam] };
  }
  return {
    error: `不支持的动作「${name || '（空）'}」：美的云适配层不认识它，也没给 args.raw 透传参数，拒绝猜测。`,
  };
}

export type MideaCommandPlan = { ok: true; request: MideaRequest } | { ok: false; error: string };

/**
 * 构造控制请求（`POST /v1/device/control`，体 `{ applianceId, params }`）。
 * 翻不出动作 ⇒ `{ ok:false, error }`（不造请求 = 不会误发）。
 */
export function buildMideaCommand(input: {
  baseUrl: string;
  accessToken: string;
  deviceId: string;
  action: string;
  args: Record<string, unknown>;
}): MideaCommandPlan {
  const deviceId = String(input.deviceId ?? '').trim();
  if (!deviceId) return { ok: false, error: '美的云控制缺少设备 id，拒绝下发。' };
  const plan = mideaCommandParams(input.action, input.args);
  if ('error' in plan) return { ok: false, error: plan.error };
  return {
    ok: true,
    request: {
      url: `${input.baseUrl}/v1/device/control`,
      method: 'POST',
      headers: mideaHeaders(input.accessToken),
      body: JSON.stringify({ applianceId: deviceId, params: plan.params }),
    },
  };
}

// ==================== Provider（工厂；凭据由注入层从 secret_ref 解析） ====================

export interface MideaProviderDeps {
  /** 可注入传输（回归喂假、不触网）。 */
  transport: MideaTransport;
  /**
   * 取一次明文 `accessToken`（**由调用方从 `secret_ref` 解析后注入**；本模块不读设置、不落盘）。
   * 返回空串 / 抛错 ⇒ 视为"凭据未配置"，如实拒。
   */
  tokenProvider: () => string | Promise<string>;
  /** 可选：区域域名（须命中 `MIDEA_API_HOSTS` 白名单；缺省 `cn`）。 */
  baseUrl?: string;
  /** 注入时刻（rr 用；生产不传 ⇒ 真实时刻）。目前仅用于日志/未来签名，保持可注入以免将来改签名口径再动工厂。 */
  now?: () => Date;
}

/**
 * 建一个美的云 Provider（实例级无令牌缓存——`tokenProvider` 由调用方负责缓存与刷新）。
 * 失败口径：`listDevices` **抛**（同步层收成"空态 + 原因"）；`control` / `getState` 回 `{ok:false}`（传动失败是结果，不是崩溃）。
 */
export function createMideaProvider(deps: MideaProviderDeps): DeviceProvider {
  const transport = deps.transport;
  // 纪律 1：baseUrl 必须在白名单内——不在就**当场抛**（构造期拦下，不留到派发期）。
  const baseUrl = resolveMideaBaseUrl(deps.baseUrl);

  async function accessToken(): Promise<string> {
    const token = String((await deps.tokenProvider()) ?? '').trim();
    if (!token) throw new Error('美的云凭据未配置（accessToken 为空）');
    return token;
  }

  return {
    id: MIDEA_PROVIDER_ID,
    label: '美的',

    async listDevices(): Promise<ProviderDevice[]> {
      const token = await accessToken();
      const out: ProviderDevice[] = [];
      for (let page = 1; page <= MIDEA_MAX_PAGES; page += 1) {
        const req = buildMideaListRequest({ baseUrl, accessToken: token, page });
        const res = await transport(req);
        if (res.status < 200 || res.status >= 300) {
          throw new Error(`美的云设备列表拉取失败：HTTP ${res.status} ${res.body.slice(0, 160)}`);
        }
        const rows = parseMideaDevices(res.body);
        out.push(...rows);
        // 不满一页 ⇒ 已是最后一页（不再多发一枪空请求）。
        if (rows.length < MIDEA_PAGE_SIZE) break;
      }
      return out;
    },

    async control(deviceId: string, action: string, args: Record<string, unknown>): Promise<ProviderControlResult> {
      // 纪律 4：先做**纯映射**——翻不出动作就直接拒，连令牌都不去取（不浪费一次往返，也不误发）。
      const plan = mideaCommandParams(action, args);
      if ('error' in plan) return { ok: false, result: plan.error };
      let token: string;
      try {
        token = await accessToken();
      } catch (e) {
        return { ok: false, result: `${(e as Error)?.message || String(e)}，拒绝下发。` };
      }
      const built = buildMideaCommand({ baseUrl, accessToken: token, deviceId, action, args });
      if (!built.ok) return { ok: false, result: built.error };
      try {
        const res = await transport(built.request);
        if (res.status < 200 || res.status >= 300) {
          return { ok: false, result: `美的云下发失败：HTTP ${res.status} ${res.body.slice(0, 160)}` };
        }
        const env = parseMideaEnvelope(res.body);
        if (!env.ok) return { ok: false, result: `美的云下发失败：${env.error}` };
        return { ok: true, result: `美的云已受理 ${action}` };
      } catch (e) {
        return { ok: false, result: `美的云下发失败：${(e as Error)?.message || String(e)}` };
      }
    },

    async getState(deviceId: string): Promise<ProviderStateResult> {
      try {
        const token = await accessToken();
        const res = await transport(buildMideaStateRequest({ baseUrl, accessToken: token, deviceId }));
        if (res.status < 200 || res.status >= 300) {
          return { ok: false, error: `美的云状态查询失败：HTTP ${res.status} ${res.body.slice(0, 160)}` };
        }
        return parseMideaState(res.body);
      } catch (e) {
        return { ok: false, error: `美的云状态查询失败：${(e as Error)?.message || String(e)}` };
      }
    },
  };
}
