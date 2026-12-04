/**
 * zx_20261202_1 S7（方案 §4.4 承接 D）: **小米 miot 云适配层**——首批 2 家之二。
 *
 * ⚠ **协议细节 [时间敏感·需验证]**：miot 云的端点路径、签名算法参数序、属性命名**无法在本环境联网核验**。
 *   本实现交付的是 **SPI 契约 + 可注入传输 + 纯函数映射**，**未做真账号联调**；真账号联调时若口径不同，
 *   替换面**只在本文件的纯函数**（注册表 / 台账 / 脱敏口径一律不动）。
 *
 * ## miot ≠ miio（必须先分清，别混）
 * · `providers/mijia-miio.ts` 是**局域网私有二进制协议**（UDP 54321 / 0x2131 魔数 / AES-128-CBC），
 *   它**不是** `DeviceProvider` 实现（导出的是发现器与单机控制函数）。
 * · 本文件是**账号云**（HTTPS + serviceToken/ssecurity 签名）。两者并存、互不复用。
 *
 * ## 四条纪律（**全部来自方案 §4.4，本轮不新立**）
 * 1. **只允许官方固定域名**：`MIOT_API_HOSTS` 是唯一真源；`resolveMiotBaseUrl()` 白名单比对，不在表内**当场抛错**。
 * 2. **凭据只从 `secret_ref` 解析，明文只在内存流转**：本模块不 import 设置模块、不读写 settings；
 *    明文经工厂注入的 `tokenProvider()` 取（调用方从 `secret_ref` 解出 `serviceToken` 与 `ssecurity`）。
 * 3. **未适配厂商 ⇒ 明确错误码**：口径在 `providers/provider-catalog.ts`（`E_PROVIDER_UNSUPPORTED`）。
 * 4. **翻不出动作 ⇒ 明确拒，不猜**：本适配层**不内置任何 siid/piid 表**（MIoT 规格随型号变，内置即"猜"）；
 *    只接受显式属性写（`args.siid` / `args.piid` / `value`），给不出就 `{ok:false}`。
 *
 * ⚠ Provider 不碰台账 / 授权 / 审计（语义在 `device-registry` + `runDeviceControl`）。
 * ⚠ 本 Provider **不提供 `getState`**：miot 的属性读需要具体 siid/piid 清单，没有清单就编不出状态——
 *   故按 SPI 的"未实现 ⇒ 如实 `unsupported`"处理（`cloudDeviceState` 的既有分支），**不伪造状态**。
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { kindClassOf } from '../device-kind.js';
import type {
  DeviceProvider,
  ProviderControlResult,
  ProviderDevice,
} from '../device-provider.js';

// ==================== 常量（固定域名是唯一真源，纪律 1） ====================

/** Provider id（地址约定 `<providerId>:<deviceId>`）。 */
export const MIOT_PROVIDER_ID = 'miot';

/**
 * miot 云**官方固定域名**（常量表；不从设置读 URL）。
 * [时间敏感·需验证] 目前只登记中国大陆区；其它区若官方给出独立域名，在此**追加一行**即可。
 */
export const MIOT_API_HOSTS = {
  cn: 'https://api.io.mi.com',
} as const;

export type MiotRegion = keyof typeof MIOT_API_HOSTS;

export const MIOT_DEFAULT_REGION: MiotRegion = 'cn';
export const MIOT_TIMEOUT_MS = 10_000;

/** 设备列表单页上限（miot 的 `device_list` 一次给全量；保留上限只为防超大账号把同步拖死）。 */
export const MIOT_MAX_DEVICES = 500;

/** 解析 baseUrl：空 ⇒ 默认官方域名；非空 ⇒ 必须命中白名单（**当场抛错**）。 */
export function resolveMiotBaseUrl(raw?: string | null): string {
  const v = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!v) return MIOT_API_HOSTS[MIOT_DEFAULT_REGION];
  const allowed = Object.values(MIOT_API_HOSTS) as readonly string[];
  if (!allowed.includes(v)) {
    throw new Error(`小米 miot 只允许官方固定域名（${allowed.join(' / ')}），拒绝「${v}」——适配层不是任意出站通道。`);
  }
  return v;
}

// ==================== 传输（可注入；真网络只有一处） ====================

export interface MiotRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

export interface MiotResponse {
  status: number;
  body: string;
}

/** 真网络唯一落点（rr 注入假 `MiotTransport` ⇒ 零真实网络请求）。 */
export type MiotTransport = (req: MiotRequest) => Promise<MiotResponse>;

export async function defaultMiotTransport(req: MiotRequest): Promise<MiotResponse> {
  const res = await fetch(req.url, {
    method: req.method,
    headers: req.headers,
    body: req.body,
    signal: AbortSignal.timeout(MIOT_TIMEOUT_MS),
  });
  const text = await res.text();
  return { status: res.status, body: text.slice(0, 200_000) };
}

// ==================== 签名（纯函数；[时间敏感·需验证]） ====================

/** 一份 miot 云凭据（明文只在内存流转；模块自身不持有）。 */
export interface MiotAuth {
  /** 登录后拿到的 `serviceToken`（请求时放 Cookie）。 */
  serviceToken: string;
  /** 账号级 `ssecurity`（签名的密钥材料）。 */
  ssecurity: string;
}

/** 一次性随机串 `_nonce`（base64；rr 可注入固定值，故真实随机只在此处）。 */
export function newMiotNonce(): string {
  return randomBytes(8).toString('base64');
}

/**
 * `signedNonce` = base64(SHA1( ssecurity_bytes ‖ nonce_bytes ))。
 * [时间敏感·需验证] 这是公开资料里的通识形态；若与官方不一致，只改本函数。
 */
export function miotSignedNonce(ssecurity: string, nonce: string): string {
  return createHash('sha1')
    .update(Buffer.concat([Buffer.from(ssecurity, 'utf8'), Buffer.from(nonce, 'utf8')]))
    .digest('base64');
}

/**
 * `signature` = base64(HMAC-SHA256(key = signedNonce, msg = `${method}\n${path}\n${data}`))。
 * [时间敏感·需验证] 同上——替换面仅此一处。
 */
export function buildMiotSignature(input: {
  ssecurity: string;
  nonce: string;
  method: string;
  path: string;
  data: string;
}): string {
  const key = miotSignedNonce(input.ssecurity, input.nonce);
  const msg = `${input.method.toUpperCase()}\n${input.path}\n${input.data}`;
  return createHmac('sha256', key).update(msg, 'utf8').digest('base64');
}

/**
 * 构造一次签名请求（`POST`，体为表单 `data=<json>&signature=<sig>`，Cookie 带 `serviceToken`）。
 * ⚠ `nonce` **显式传入**（rr 钉固定向量；生产由 `newMiotNonce()` 给）。
 */
export function buildMiotRequest(input: {
  baseUrl: string;
  path: string;
  auth: MiotAuth;
  data: Record<string, unknown>;
  nonce: string;
}): MiotRequest {
  const json = JSON.stringify(input.data);
  const signature = buildMiotSignature({
    ssecurity: input.auth.ssecurity,
    nonce: input.nonce,
    method: 'POST',
    path: input.path,
    data: json,
  });
  const body = `data=${encodeURIComponent(json)}&signature=${encodeURIComponent(signature)}`;
  return {
    url: `${input.baseUrl}${input.path}`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: `serviceToken=${input.auth.serviceToken}`,
    },
    body,
  };
}

// ==================== 响应包络（纯函数） ====================

/**
 * 解包 miot 统一包络 `{ code: 0, message, result }`。
 * `code === 0` 视为成功；非 0 如实失败（不把"有 result 就当成功"——那是猜）。
 */
export function parseMiotEnvelope(raw: string): { ok: true; result: unknown } | { ok: false; error: string } {
  let json: { code?: unknown; message?: unknown; msg?: unknown; result?: unknown };
  try {
    json = JSON.parse(raw) as typeof json;
  } catch {
    return { ok: false, error: `返回非 JSON：${raw.slice(0, 160) || '（空体）'}` };
  }
  const code = json?.code;
  if (!(code === 0 || code === '0')) {
    return {
      ok: false,
      error: `miot 云返回失败：code=${String(code ?? '?')} message=${String(json?.message ?? json?.msg ?? '')}`,
    };
  }
  return { ok: true, result: json?.result };
}

// ==================== 设备列表（纯函数） ====================

/** 构造设备列表请求（`POST /app/home/device_list`）。[时间敏感·需验证] */
export function buildMiotListRequest(input: {
  baseUrl: string;
  auth: MiotAuth;
  nonce: string;
}): MiotRequest {
  return buildMiotRequest({
    baseUrl: input.baseUrl,
    path: '/app/home/device_list',
    auth: input.auth,
    data: { getVirtualModel: true, getHuamiDevices: 0 },
    nonce: input.nonce,
  });
}

interface MiotDeviceRow {
  did?: unknown;
  name?: unknown;
  model?: unknown;
  category?: unknown;
}

/** 单台设备报文 → Provider 候选（`did` 空 ⇒ `null`，不造行）。 */
function mapMiotDevice(raw: MiotDeviceRow): ProviderDevice | null {
  const id = typeof raw?.did === 'string' && raw.did.trim()
    ? raw.did.trim()
    : typeof raw?.did === 'number' ? String(raw.did) : '';
  if (!id) return null;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
  // kind 取设备自述的 `model`（miot 的型号名，如 `zhimi.airpurifier.m1`）；没有就 `unknown`，不按名字猜品类。
  const kind = typeof raw.model === 'string' && raw.model.trim()
    ? raw.model.trim()
    : typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim() : 'unknown';
  const kindClass = kindClassOf({ kind, protocol: 'cloud', provider: MIOT_PROVIDER_ID, capabilities: [] });
  // miot 的 list 响应**不含**属性清单 ⇒ 能力留空，`controllable` 如实为 false（"能控 ≠ 已知能控"）。
  return { id, name, kind, kindClass, capabilities: [], controllable: false };
}

/** 解析设备列表响应（`{code:0,result:{list:[...]}}`）；失败**抛**给同步层（空态 + 原因）。 */
export function parseMiotDevices(raw: string): ProviderDevice[] {
  const env = parseMiotEnvelope(raw);
  if (!env.ok) throw new Error(`miot 设备列表解析失败：${env.error}`);
  const result = env.result as { list?: unknown };
  const rows = Array.isArray(result?.list) ? (result.list as MiotDeviceRow[]) : [];
  return rows
    .slice(0, MIOT_MAX_DEVICES)
    .map(mapMiotDevice)
    .filter((d): d is ProviderDevice => d !== null);
}

// ==================== 命令映射（纯函数；翻不出就如实拒，纪律 4） ====================

/** MIoT 属性写的一条参数（`{did, siid, piid, value}`）。[时间敏感·需验证] */
export interface MiotPropertyWrite {
  did: string;
  siid: number;
  piid: number;
  value: unknown;
}

export type MiotCommandPlan = { ok: true; request: MiotRequest } | { ok: false; error: string };

/**
 * 通用 action → miot RPC 控制请求（`POST /app/home/rpc/{did}`，体 `{method:'set_properties', params:[...]}`）。
 *
 * 映射规则（**不内置数据点表**，纪律 4）：
 *   · `siid` / `piid` 必须由调用方给出（数字）——MIoT 规格随型号变，内置即猜；
 *   · `value` 取显式 `args.value`；缺省时 `turn_on ⇒ true` / `turn_off ⇒ false`；
 *   · 其它动作 / 缺 siid/piid ⇒ `{ ok:false, error }`，文案含「不支持」。
 */
export function buildMiotCommand(input: {
  baseUrl: string;
  auth: MiotAuth;
  deviceId: string;
  action: string;
  args: Record<string, unknown>;
  nonce: string;
}): MiotCommandPlan {
  const deviceId = String(input.deviceId ?? '').trim();
  if (!deviceId) return { ok: false, error: 'miot 控制缺少设备 id，拒绝下发。' };
  const action = String(input.action ?? '').trim();

  const siid = typeof input.args.siid === 'number' ? input.args.siid : Number(input.args.siid);
  const piid = typeof input.args.piid === 'number' ? input.args.piid : Number(input.args.piid);
  const hasSiid = Number.isFinite(siid) && siid >= 0;
  const hasPiid = Number.isFinite(piid) && piid >= 0;

  let value = input.args.value;
  if (!('value' in input.args)) {
    if (action === 'turn_on') value = true;
    else if (action === 'turn_off') value = false;
  }
  if (!hasSiid || !hasPiid || !('value' in input.args || action === 'turn_on' || action === 'turn_off')) {
    return {
      ok: false,
      error: `不支持的动作「${action || '（空）'}」：miot 适配层不内置数据点表，须在参数里显式给 siid/piid/value，拒绝猜测。`,
    };
  }

  const write: MiotPropertyWrite = { did: deviceId, siid, piid, value };
  return {
    ok: true,
    request: buildMiotRequest({
      baseUrl: input.baseUrl,
      path: `/app/home/rpc/${encodeURIComponent(deviceId)}`,
      auth: input.auth,
      data: { method: 'set_properties', params: [write] },
      nonce: input.nonce,
    }),
  };
}

// ==================== Provider（工厂；凭据由注入层从 secret_ref 解析） ====================

export interface MiotProviderDeps {
  /** 可注入传输（回归喂假、不触网）。 */
  transport: MiotTransport;
  /**
   * 取一次明文 `accessToken` 形态的凭据对（**由调用方从 `secret_ref` 解析后注入**）。
   * 返回空 `serviceToken` / 空 `ssecurity` ⇒ 视为"凭据未配置"，如实拒。
   */
  tokenProvider: () => MiotAuth | Promise<MiotAuth>;
  /** 可选：区域域名（须命中 `MIOT_API_HOSTS` 白名单；缺省 `cn`）。 */
  baseUrl?: string;
}

/**
 * 建一个 miot 云 Provider。
 * 失败口径：`listDevices` **抛**（同步层收成"空态 + 原因"）；`control` 回 `{ok:false}`（传动失败是结果，不是崩溃）。
 */
export function createMiotProvider(deps: MiotProviderDeps): DeviceProvider {
  const transport = deps.transport;
  // 纪律 1：baseUrl 必须在白名单内——不在就**当场抛**（构造期拦下）。
  const baseUrl = resolveMiotBaseUrl(deps.baseUrl);

  async function auth(): Promise<MiotAuth> {
    const raw = await deps.tokenProvider();
    const serviceToken = String(raw?.serviceToken ?? '').trim();
    const ssecurity = String(raw?.ssecurity ?? '').trim();
    if (!serviceToken || !ssecurity) throw new Error('小米 miot 云凭据未配置（serviceToken / ssecurity 缺失）');
    return { serviceToken, ssecurity };
  }

  return {
    id: MIOT_PROVIDER_ID,
    label: '小米(miot)',

    async listDevices(): Promise<ProviderDevice[]> {
      const a = await auth();
      const res = await transport(buildMiotListRequest({ baseUrl, auth: a, nonce: newMiotNonce() }));
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`miot 设备列表拉取失败：HTTP ${res.status} ${res.body.slice(0, 160)}`);
      }
      return parseMiotDevices(res.body);
    },

    async control(deviceId: string, action: string, args: Record<string, unknown>): Promise<ProviderControlResult> {
      let a: MiotAuth;
      try {
        a = await auth();
      } catch (e) {
        return { ok: false, result: `${(e as Error)?.message || String(e)}，拒绝下发。` };
      }
      const plan = buildMiotCommand({ baseUrl, auth: a, deviceId, action, args, nonce: newMiotNonce() });
      if (!plan.ok) return { ok: false, result: plan.error };
      try {
        const res = await transport(plan.request);
        if (res.status < 200 || res.status >= 300) {
          return { ok: false, result: `miot 下发失败：HTTP ${res.status} ${res.body.slice(0, 160)}` };
        }
        const env = parseMiotEnvelope(res.body);
        if (!env.ok) return { ok: false, result: `miot 下发失败：${env.error}` };
        return { ok: true, result: `miot 云已受理 ${action}` };
      } catch (e) {
        return { ok: false, result: `miot 下发失败：${(e as Error)?.message || String(e)}` };
      }
    },
    // getState 故意不实现：见文件头（没有 siid/piid 清单就编不出状态 ⇒ 如实 unsupported）。
  };
}
