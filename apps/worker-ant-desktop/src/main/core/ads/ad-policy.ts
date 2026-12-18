/**
 * zx_20261218_14 S2（老子·知止不殆 / 管子·度量衡 / 霍普金斯《科学的广告》）：
 * **桌面广告的唯一判据**——纯函数、零 IO、零依赖，rr 可直跑生产同一份。
 *
 * 四条纪律：
 *   ① **档位先否决**：只有 `community`（免费档）可能看到；`pro`/`team`/试用（视同 team）一律不许。
 *   ② **先否决后触发**：开关 / kill switch / 无可用 campaign / 启动预热 / 不可见 / 最小间隔 /
 *      会话与日上限逐条否决；都不否决才看「空闲 ≥5 分钟」或「长后台任务 ≥3 分钟」两个触发。
 *   ③ **不连续同条**：`pickAdCampaign` 排除上一条；按 weight 加权，权重用确定性 `seed`（可注入）以便复核。
 *   ④ **外链只管 https**：`isSafeAdUrl` 与 ANS 侧 `routes/ads.ts` 同口径（拒 http/javascript/file/data/带凭据）。
 */

export const AD_SURFACES = ['idle_card', 'long_task_card'] as const;
export type AdSurface = (typeof AD_SURFACES)[number];

export const AD_IDLE_MINUTES = 5;
export const AD_LONG_TASK_MINUTES = 3;
export const AD_MIN_INTERVAL_MS = 10 * 60_000;
export const AD_MAX_PER_SESSION = 8;
export const AD_MAX_PER_DAY = 20;
export const AD_FIRST_DELAY_MS = 60_000;
export const AD_DISMISS_SUPPRESS_MS = 24 * 60 * 60_000;

export const AD_URL_MAX_LEN = 500;

export interface AdCampaign {
  id: string;
  title: string;
  body: string;
  cta_label: string;
  target_url: string;
  weight: number;
  /** zx_20261218_15：位限制（逗号分隔；空/缺省 = 全部位）。静态 JSON 用；ANS feed 已在服务端过滤。 */
  surfaces?: string;
  /** zx_20261218_15：投放开始（ISO；缺省/空 = 不限）。 */
  starts_at?: string | null;
  /** zx_20261218_15：投放结束（ISO；缺省/空 = 不限；到点即失效）。 */
  ends_at?: string | null;
}

/**
 * zx_20261218_15：一条 campaign 在某时刻/某位是否有效（静态 feed 的客户端过滤，ANS feed 同样兼容）。
 * 坏时间串 ⇒ 视为无效（不让脏数据无限投放）；`surface` 缺省（不判位）时只看时间窗。
 */
export function isCampaignActiveAt(c: AdCampaign | null | undefined, nowMs: number, surface?: string | null): boolean {
  if (!c) return false;
  if (c.starts_at) {
    const s = Date.parse(c.starts_at);
    if (!Number.isFinite(s) || s > nowMs) return false;
  }
  if (c.ends_at) {
    const e = Date.parse(c.ends_at);
    if (!Number.isFinite(e) || e <= nowMs) return false;
  }
  if (surface) {
    const list = String(c.surfaces ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    if (list.length > 0 && !list.includes(surface)) return false;
  }
  return true;
}

export interface AdShowVerdictInput {
  /** 当前生效档位（`resolveLicenseTier` 的结果）；仅 `'community'` 允许。 */
  tier: string;
  /** 用户开关 `ads.enabled`（缺省开）。 */
  enabled: boolean;
  /** ANS feed 全局总开关（kill switch）。 */
  feedEnabled: boolean;
  /** 当前窗口是否可见（renderer 可见性 ∧ BrowserWindow 可见）。 */
  visible: boolean;
  nowMs: number;
  appStartedAtMs: number;
  /** 最近一次用户活动时刻（ms）；未知/无活动传 `appStartedAtMs`。 */
  lastUserActivityAtMs: number;
  /** 长后台任务开始时刻（ms）；无长任务传 `null`。 */
  longRunningSinceMs: number | null;
  /** 上一次已展示时刻（ms）；从未展示传 `null`。 */
  lastShownAtMs: number | null;
  sessionShownCount: number;
  dayShownCount: number;
  availableCampaignCount: number;
}

export interface AdShowVerdict {
  show: boolean;
  trigger: 'idle' | 'long_task' | null;
  surface: AdSurface | null;
  reason: string;
}

/** 判定顺序即纪律顺序；任何一步否决即返回（reason 供调试与 rr 断言，不上屏）。 */
export function adShowVerdict(i: AdShowVerdictInput): AdShowVerdict {
  const no = (reason: string): AdShowVerdict => ({ show: false, trigger: null, surface: null, reason });
  if (String(i.tier) !== 'community') return no('tier');
  if (!i.enabled) return no('disabled');
  if (!i.feedEnabled) return no('kill_switch');
  if (!(i.availableCampaignCount > 0)) return no('no_campaign');
  if (!Number.isFinite(i.appStartedAtMs) || i.nowMs - i.appStartedAtMs < AD_FIRST_DELAY_MS) return no('warmup');
  if (!i.visible) return no('hidden');
  if (i.lastShownAtMs !== null && i.nowMs - i.lastShownAtMs < AD_MIN_INTERVAL_MS) return no('min_interval');
  if (i.sessionShownCount >= AD_MAX_PER_SESSION) return no('cap_session');
  if (i.dayShownCount >= AD_MAX_PER_DAY) return no('cap_day');
  const idleMs = i.nowMs - (Number.isFinite(i.lastUserActivityAtMs) ? i.lastUserActivityAtMs : i.appStartedAtMs);
  if (idleMs >= AD_IDLE_MINUTES * 60_000) {
    return { show: true, trigger: 'idle', surface: 'idle_card', reason: 'idle' };
  }
  if (i.longRunningSinceMs !== null && Number.isFinite(i.longRunningSinceMs)
    && i.nowMs - i.longRunningSinceMs >= AD_LONG_TASK_MINUTES * 60_000) {
    return { show: true, trigger: 'long_task', surface: 'long_task_card', reason: 'long_task' };
  }
  return no('not_triggered');
}

export interface PickAdOpts {
  /** 当前触发位（只作记录；campaign 的位过滤已由 ANS feed 完成）。 */
  surface: AdSurface;
  lastCampaignId?: string | null;
  suppressedIds?: ReadonlyArray<string> | ReadonlySet<string>;
  /** 确定性种子（非负整数）；生产用时间/随机派生，rr 注入固定值。 */
  seed: number;
}

/**
 * 按 weight 加权选一条；排除 24h 抑制 id 与上一条（若只剩上一条可选，仍允许它以免永远空卡）。
 * 无候选 ⇒ `null`（不编一条假广告）。确定性：同 campaigns/seed/last ⇒ 同结果。
 */
export function pickAdCampaign(campaigns: ReadonlyArray<AdCampaign>, opts: PickAdOpts): AdCampaign | null {
  if (!Array.isArray(campaigns) || campaigns.length === 0) return null;
  const suppressed = opts.suppressedIds instanceof Set ? opts.suppressedIds : new Set<string>(opts.suppressedIds ?? []);
  const base = campaigns.filter((c) => c && typeof c.id === 'string' && c.id && !suppressed.has(c.id));
  if (base.length === 0) return null;
  let pool = base.filter((c) => c.id !== opts.lastCampaignId);
  if (pool.length === 0) pool = base;
  const weights = pool.map((c) => {
    const w = Number(c.weight);
    return Number.isFinite(w) && w >= 1 ? Math.floor(w) : 1;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  const rawSeed = Number.isFinite(opts.seed) ? Math.floor(Math.abs(opts.seed)) : 0;
  let r = rawSeed % total;
  for (let idx = 0; idx < pool.length; idx++) {
    if (r < weights[idx]!) return pool[idx]!;
    r -= weights[idx]!;
  }
  return pool[pool.length - 1]!;
}

/** 外链白名单（与 ANS `routes/ads.ts` 的 `isSafeAdTargetUrl` 同口径）：仅 https、无凭据、有界。 */
export function isSafeAdUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s || s.length > AD_URL_MAX_LEN) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    if (!u.hostname) return false;
    if (u.username || u.password) return false;
    return true;
  } catch {
    return false;
  }
}
