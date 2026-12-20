/**
 * zx_20261220_1 S2：桌面端「订单号 → 云许可取件 → 本地验签激活」纯逻辑（零 electron、可注入 fetch）。
 *
 * 边界（K-2）：Cloudflare 只做已签好文本的取件柜；本模块拿到文本后**仍然调用本地 `activateLicense`**
 * （内嵌公钥验签 + 到期 + 设备绑定），验签不过绝不落库。无许可仍 fail-open 到 community，联网失败不抛。
 */
import { activateLicense, deviceFingerprint, deviceFingerprints, type LicenseSettingWriteDb, type LicenseState, type ResolveLicenseOpts } from './license.js';

export const DEFAULT_LICENSE_CLAIM_BASE = 'https://workerant.cn';
export const LICENSE_CLAIM_TIMEOUT_MS = 30_000;

export type LicenseClaimStatus = 'pending' | 'issued' | 'rejected' | 'revoked' | 'error';

export interface LicenseClaimResult {
  ok: boolean;
  status: LicenseClaimStatus;
  message: string;
  orderNo: string;
  claimId?: number;
  tier?: string | null;
  expiresAt?: string | null;
  licenseText?: string;
}

export interface LicenseClaimActionResult extends LicenseClaimResult {
  activated: boolean;
  licenseState?: LicenseState;
}

export interface SubmitLicenseClaimOpts {
  baseUrl?: string;
  orderNo: string;
  fingerprint: string;
  sku?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface ClaimAndActivateOpts extends Omit<SubmitLicenseClaimOpts, 'fingerprint'> {
  /** 缺省由 core 取本机主指纹（与 license.ts 同一真源；IPC 壳不自算） */
  fingerprint?: string;
  verify?: ResolveLicenseOpts;
}

const ORDER_NO_RE = /^[A-Za-z0-9_-]{4,64}$/;

/** 订单号归一：去掉首尾与内部空白；形状与云端口径一致（4–64 位 [A-Za-z0-9_-]）。 */
export function normalizeOrderNo(raw: unknown): { ok: true; value: string } | { ok: false; message: string } {
  const v = typeof raw === 'string' ? raw.replace(/\s+/g, '') : '';
  if (!v) return { ok: false, message: '请填写面包多订单号' };
  if (!ORDER_NO_RE.test(v)) return { ok: false, message: '订单号格式不正确（应为 4–64 位字母/数字/下划线/连字符）' };
  return { ok: true, value: v };
}

export function claimEndpointOf(baseUrl?: string): string {
  const base = String(baseUrl ?? DEFAULT_LICENSE_CLAIM_BASE).trim().replace(/\/+$/, '') || DEFAULT_LICENSE_CLAIM_BASE;
  if (base.endsWith('/api/license/claim')) return base;
  return `${base}/api/license/claim`;
}

function messageOfError(body: unknown, fallback: string): string {
  const b = body && typeof body === 'object' ? (body as { error?: { code?: unknown; message?: unknown } }).error : null;
  const msg = typeof b?.message === 'string' && b.message.trim() ? b.message.trim() : '';
  return msg || fallback;
}

function statusOfError(res: number, body: unknown): string {
  const code = body && typeof body === 'object' ? String((body as { error?: { code?: unknown } }).error?.code ?? '') : '';
  const msg = messageOfError(body, '');
  if (res === 429 || code === 'TOO_MANY_CLAIMS') return '提交过于频繁，请 1 分钟后再试';
  if (code === 'LICENSE_DB_UNBOUND') return '云端许可服务尚未初始化（请联系所有者完成建表/绑定后重试）';
  if (res === 400 || code === 'INVALID_REQUEST') return `请求参数不合法${msg ? `：${msg}` : ''}`;
  if (res === 503) return `云端许可服务暂不可用${msg ? `：${msg}` : ''}`;
  return `云端许可服务返回异常（${res}${msg ? `：${msg}` : ''}）`;
}

/** 提交/查询一次取件（幂等）。永不 throw；任何失败都以 `{ok:false,status:'error',message}` 表示。 */
export async function submitLicenseClaim(opts: SubmitLicenseClaimOpts): Promise<LicenseClaimResult> {
  const norm = normalizeOrderNo(opts.orderNo);
  if (!norm.ok) return { ok: false, status: 'error', message: norm.message, orderNo: String(opts.orderNo ?? '') };
  const orderNo = norm.value;
  const fp = String(opts.fingerprint ?? '').trim().toUpperCase();
  if (!fp) return { ok: false, status: 'error', message: '缺少本机指纹', orderNo };
  const sku = typeof opts.sku === 'string' && opts.sku.trim() ? opts.sku.trim() : undefined;
  const timeoutMs = Number.isFinite(opts.timeoutMs) && Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : LICENSE_CLAIM_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') (timer as unknown as { unref: () => void }).unref();
  let res: Response;
  try {
    res = await fetchImpl(claimEndpointOf(opts.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ order_no: orderNo, fingerprint: fp, ...(sku ? { sku } : {}) }),
      signal: ctrl.signal,
    });
  } catch (e) {
    const aborted = ctrl.signal.aborted || (e as Error)?.name === 'AbortError';
    const message = aborted
      ? `请求超时（${Math.round(timeoutMs / 1000)} 秒），请检查网络后重试`
      : `网络不可用：${(e as Error)?.message || String(e)}`;
    return { ok: false, status: 'error', message, orderNo };
  } finally {
    clearTimeout(timer);
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status !== 200) {
    return { ok: false, status: 'error', message: statusOfError(res.status, body), orderNo };
  }
  const data = body && typeof body === 'object' ? (body as { data?: Record<string, unknown> }).data : null;
  const rawStatus = typeof data?.status === 'string' ? data.status : '';
  const base: Partial<LicenseClaimResult> = {
    orderNo,
    claimId: typeof data?.claim_id === 'number' ? data.claim_id : undefined,
    tier: typeof data?.tier === 'string' ? data.tier : null,
    expiresAt: typeof data?.expires_at === 'string' ? data.expires_at : null,
  };
  if (rawStatus === 'pending') {
    return { ok: true, status: 'pending', message: '已提交取件，等待签发中…', ...base } as LicenseClaimResult;
  }
  if (rawStatus === 'rejected') {
    return { ok: false, status: 'rejected', message: '签发被拒绝：该订单未通过核验，请核对订单号后重试或联系所有者', ...base } as LicenseClaimResult;
  }
  if (rawStatus === 'revoked') {
    return { ok: false, status: 'revoked', message: '该取件已被吊销（只停云端取件，不远程作废已激活的离线许可）', ...base } as LicenseClaimResult;
  }
  if (rawStatus === 'issued') {
    const text = typeof data?.license_text === 'string' ? data.license_text : '';
    if (!text) return { ok: false, status: 'error', message: '云端返回已签发但缺少许可文本，请联系所有者重新签发', ...base, orderNo };
    return { ok: true, status: 'issued', message: '已取得许可文本', ...base, orderNo, licenseText: text } as LicenseClaimResult;
  }
  return { ok: false, status: 'error', message: '云端返回无法识别的取件状态', orderNo };
}

/**
 * 取件 + 本地验签激活。只有 `issued` 且 `verifyLicense` 通过才写库；其余状态不碰数据库。
 * 验签失败 / 写库失败一律如实返回原因（不返回假成功）。
 */
export async function claimAndActivate(db: LicenseSettingWriteDb, opts: ClaimAndActivateOpts): Promise<LicenseClaimActionResult> {
  const fp = String(opts.fingerprint ?? '').trim().toUpperCase() || deviceFingerprint();
  const claim = await submitLicenseClaim({ ...opts, fingerprint: fp });
  if (!claim.ok || claim.status !== 'issued' || !claim.licenseText) {
    return { ...claim, activated: false };
  }
  const act = activateLicense(db, claim.licenseText, opts.verify ?? { fingerprints: deviceFingerprints() });
  if (!act.ok) {
    return {
      ...claim,
      ok: false,
      status: 'error',
      message: `许可文本校验失败：${act.detail}`,
      activated: false,
    };
  }
  return {
    ...claim,
    ok: true,
    status: 'issued',
    message: `已激活：${act.state.tierLabel}`,
    activated: true,
    licenseState: act.state,
  };
}
