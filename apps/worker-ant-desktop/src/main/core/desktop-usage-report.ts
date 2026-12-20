/**
 * zx_20261219_1 S2：**桌面端基本信息匿名上报**（Cloudflare D1 `desktop_installs` / `desktop_usage_days`）。
 *
 * 目的：让所有者能在 Cloudflare 看到工蚁桌面端**真实启动使用的匿名安装实例**数量、许可档位分布、
 * 版本/平台分布与最近一次使用时间。
 *
 * 边界（老子·知止 / 康德·边界 / 罗尔斯·正义）：
 *   · 请求体**只含 5 个白名单字段**：`install_id / app_version / platform / arch / license_tier`；
 *   · `install_id` 是本机随机 UUID v4（绝不取主机名/MAC/设备指纹/许可主体/账号）；
 *   · 不发 hostname、node_id、许可文本、任务、文件内容；无 Cookie、无凭据头；
 *   · 可在设置页关闭（`usage_report.enabled`，缺省开）；仅打包版由 main 启动调度（dev 不上报）；
 *   · 5s 超时、失败安静返回原因、不抛、不阻断启动；不新增 DB 表（`wa_settings` 足够）。
 *
 * 零 electron 依赖：db/fetch/clock/timer/platform/appVersion 全部注入 ⇒ rr 直跑真实现。
 */
import { randomUUID } from 'node:crypto';
import { readBoolSetting, readSettingRaw } from './settings-bool.js';
import { resolveLicenseTier, type LicenseSettingDb } from './license.js';

export const DESKTOP_USAGE_ENDPOINT = 'https://workerant.cn/api/desktop/usage';
export const DESKTOP_USAGE_TIMEOUT_MS = 5000;
export const DESKTOP_USAGE_INITIAL_DELAY_MS = 8000;
export const DESKTOP_USAGE_INTERVAL_MS = 6 * 60 * 60_000;

export const DESKTOP_USAGE_SETTING_KEYS = {
  enabled: 'usage_report.enabled',
  installId: 'usage_report.install_id',
  lastReportedAt: 'usage_report.last_success_at',
} as const;

export const USAGE_PLATFORMS = ['darwin', 'win32', 'linux'] as const;
export type UsagePlatform = (typeof USAGE_PLATFORMS)[number];
export const USAGE_ARCHS = ['x64', 'arm64', 'ia32', 'arm'] as const;
export type UsageArch = (typeof USAGE_ARCHS)[number];
export const USAGE_TIERS = ['community', 'pro', 'team'] as const;
export type UsageTier = (typeof USAGE_TIERS)[number];

/** 白名单字段（唯一一份；rr 将其与请求体键集合做字典序比对）。 */
export const USAGE_PAYLOAD_KEYS = ['app_version', 'arch', 'install_id', 'license_tier', 'platform'] as const;

const INSTALL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const APP_VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]{1,20})?$/;

export interface UsageDb {
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
}

export interface UsageReportPayload {
  install_id: string;
  app_version: string;
  platform: UsagePlatform;
  arch: UsageArch;
  license_tier: UsageTier;
}

export function isValidUsageInstallId(value: unknown): value is string {
  return typeof value === 'string' && INSTALL_ID_RE.test(value);
}

export function isValidAppVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32 && APP_VERSION_RE.test(value);
}

export function normalizeUsagePlatform(value: unknown): UsagePlatform | null {
  return typeof value === 'string' && (USAGE_PLATFORMS as readonly string[]).includes(value)
    ? (value as UsagePlatform)
    : null;
}

export function normalizeUsageArch(value: unknown): UsageArch | null {
  return typeof value === 'string' && (USAGE_ARCHS as readonly string[]).includes(value)
    ? (value as UsageArch)
    : null;
}

export function normalizeUsageTier(value: unknown): UsageTier {
  return typeof value === 'string' && (USAGE_TIERS as readonly string[]).includes(value)
    ? (value as UsageTier)
    : 'community';
}

function isValidHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s || s.length > 500) return false;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** 上报端点（生产常量；rr 可注入覆盖，仅接受 https 无凭据 URL）。 */
export function resolveUsageEndpoint(override?: string): string | null {
  if (override !== undefined) return isValidHttpsUrl(override) ? override.trim() : null;
  return DESKTOP_USAGE_ENDPOINT;
}

/**
 * 读/生成本机匿名安装 ID（UUID v4）并持久化。写库失败返回 `null`（本次不上报——不每次现编导致实例数虚增）。
 * 已有合法值原样返回；已有脏值则重生成覆盖。
 */
export function resolveDesktopInstallId(db: UsageDb, generate: () => string = randomUUID): string | null {
  try {
    const raw = readSettingRaw(db, DESKTOP_USAGE_SETTING_KEYS.installId);
    if (isValidUsageInstallId(raw)) return raw.toLowerCase();
    const made = generate();
    if (!isValidUsageInstallId(made)) return null;
    const id = made.toLowerCase();
    db.prepare(
      `INSERT INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(DESKTOP_USAGE_SETTING_KEYS.installId, id);
    return id;
  } catch {
    return null;
  }
}

/** 构造上报载荷；任一字段非法返回 `null`（不编默认值）。 */
export function buildUsagePayload(input: {
  installId: unknown;
  appVersion: unknown;
  platform: unknown;
  arch: unknown;
  licenseTier: unknown;
}): UsageReportPayload | null {
  const installId = typeof input.installId === 'string' ? input.installId.trim().toLowerCase() : '';
  if (!isValidUsageInstallId(installId)) return null;
  if (!isValidAppVersion(input.appVersion)) return null;
  const platform = normalizeUsagePlatform(input.platform);
  const arch = normalizeUsageArch(input.arch);
  if (!platform || !arch) return null;
  const licenseTier = normalizeUsageTier(input.licenseTier);
  return {
    install_id: installId,
    app_version: input.appVersion,
    platform,
    arch,
    license_tier: licenseTier,
  };
}

export interface ReportDesktopUsageDeps {
  db: UsageDb & LicenseSettingDb;
  appVersion: string;
  platform?: string;
  arch?: string;
  fetchImpl?: typeof fetch;
  endpoint?: string;
  timeoutMs?: number;
  generateInstallId?: () => string;
  log?: (event: string, detail?: Record<string, unknown>) => void;
}

export interface ReportDesktopUsageResult {
  ok: boolean;
  skipped?: 'disabled' | 'no_install_id' | 'invalid_payload' | 'invalid_endpoint';
  reason?: string;
  payload?: UsageReportPayload;
}

/**
 * 报一次匿名使用信息。永不抛。
 *   · `usage_report.enabled` 关闭 ⇒ `{ ok:false, skipped:'disabled' }`，不发任何请求；
 *   · 请求体恰 5 个白名单字段；POST 5s 超时、无 Cookie/无凭据头；
 *   · 成功写 `usage_report.last_success_at`；失败如实返回原因、不写成功时间。
 */
export async function reportDesktopUsage(deps: ReportDesktopUsageDeps): Promise<ReportDesktopUsageResult> {
  try {
    if (!readBoolSetting(deps.db, DESKTOP_USAGE_SETTING_KEYS.enabled)) {
      return { ok: false, skipped: 'disabled' };
    }
    const installId = resolveDesktopInstallId(deps.db, deps.generateInstallId);
    if (!installId) return { ok: false, skipped: 'no_install_id' };
    let tier: UsageTier = 'community';
    try {
      tier = normalizeUsageTier(resolveLicenseTier(deps.db));
    } catch {
      tier = 'community';
    }
    const payload = buildUsagePayload({
      installId,
      appVersion: deps.appVersion,
      platform: deps.platform ?? process.platform,
      arch: deps.arch ?? process.arch,
      licenseTier: tier,
    });
    if (!payload) return { ok: false, skipped: 'invalid_payload' };
    const endpoint = resolveUsageEndpoint(deps.endpoint);
    if (!endpoint) return { ok: false, skipped: 'invalid_endpoint' };
    const doFetch = deps.fetchImpl ?? fetch;
    let resp: Response;
    try {
      resp = await doFetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(deps.timeoutMs ?? DESKTOP_USAGE_TIMEOUT_MS),
      });
    } catch (e) {
      const msg = (e as Error)?.message || String(e);
      const reason = (e as Error)?.name === 'TimeoutError' || /abort|timeout/i.test(msg) ? 'timeout' : msg;
      deps.log?.('desktop_usage_report', { outcome: 'error', reason });
      return { ok: false, reason };
    }
    if (!resp.ok) {
      deps.log?.('desktop_usage_report', { outcome: 'error', reason: `HTTP ${resp.status}` });
      return { ok: false, reason: `HTTP ${resp.status}` };
    }
    try {
      dbRunSuccess(deps.db, new Date().toISOString());
    } catch { /* 写成功时间失败不影响本次上报已成功 */ }
    deps.log?.('desktop_usage_report', { outcome: 'ok' });
    return { ok: true, payload };
  } catch (e) {
    return { ok: false, reason: (e as Error)?.message || String(e) };
  }
}

function dbRunSuccess(db: UsageDb, iso: string): void {
  db.prepare(
    `INSERT INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(DESKTOP_USAGE_SETTING_KEYS.lastReportedAt, iso);
}

export interface UsageTimerHandle {
  unref?: () => void;
  cancel?: () => void;
}

export interface StartDesktopUsageDeps extends ReportDesktopUsageDeps {
  initialDelayMs?: number;
  intervalMs?: number;
  setTimeoutFn?: (fn: () => void, ms: number) => UsageTimerHandle;
  setIntervalFn?: (fn: () => void, ms: number) => UsageTimerHandle;
}

/**
 * 启动上报调度：延迟 `initialDelayMs` 首次上报，此后每 `intervalMs` 一次；timer `unref`；
 * 返回 `{ stop() }`（幂等，停后不再触发）。由 main 仅在 `app.isPackaged` 且未设 `WA_USAGE_REPORT=0` 时调用。
 */
export function startDesktopUsageReporting(deps: StartDesktopUsageDeps): { stop(): void } {
  const initialDelayMs = deps.initialDelayMs ?? DESKTOP_USAGE_INITIAL_DELAY_MS;
  const intervalMs = deps.intervalMs ?? DESKTOP_USAGE_INTERVAL_MS;
  const setTimeoutFn =
    deps.setTimeoutFn ??
    ((fn: () => void, ms: number): UsageTimerHandle => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return { cancel: () => clearTimeout(t) };
    });
  const setIntervalFn =
    deps.setIntervalFn ??
    ((fn: () => void, ms: number): UsageTimerHandle => {
      const t = setInterval(fn, ms);
      t.unref?.();
      return { cancel: () => clearInterval(t) };
    });
  let stopped = false;
  let intervalHandle: UsageTimerHandle | null = null;
  const firstHandle = setTimeoutFn(() => {
    if (stopped) return;
    void reportDesktopUsage(deps);
    intervalHandle = setIntervalFn(() => {
      if (stopped) return;
      void reportDesktopUsage(deps);
    }, intervalMs);
  }, initialDelayMs);
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      try { firstHandle.cancel?.(); } catch { /* ignore */ }
      try { intervalHandle?.cancel?.(); } catch { /* ignore */ }
      intervalHandle = null;
    },
  };
}
