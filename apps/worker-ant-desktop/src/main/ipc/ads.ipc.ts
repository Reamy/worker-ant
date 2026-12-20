/**
 * zx_20261218_14 S2/S3：**桌面广告 IPC**（`ads:*`）——main 侧是唯一放行口。
 *
 * 职责：
 *   · `ads:tick`：渲染层定期（30s）上报「可见 + 最近活动时刻」；main 汇合档位/开关/feed/长任务/
 *     本地账，用 `adShowVerdict` 唯一判据决定 `show`，`pickAdCampaign` 选一条，记本地 impression。
 *   · `ads:open`：只认**已下发过的** campaign id，URL 经 `isSafeAdUrl` 校验后 `shell.openExternal`，记 click，
 *     并**立即 flush**（zx_20261219_1 S1：点击不再等下一次曝光/刷新才上报）。
 *   · `ads:dismiss`：记 dismiss（`close` 仅隐藏本次、`mute` 24h 抑制该条）并立即 flush。
 *   · `ads:getState` / `ads:setEnabled`：设置页开关与状态（只对 community 档有意义；付费档永不展示）。
 *   · 周期补报（zx_20261219_1 S1）：`ads:tick` 在档位/开关早退**之前**检查本地待报事件并补 flush，
 *     断网/503 遗留的曝光/点击/关闭在应用可见时每 30s 有一次重试机会；停用广告或换档也不吞已发生的事件。
 * 纪律：任何异常都折成 `{ show:false }` / `{ ok:false, reason }`，广告故障绝不打断界面与任务。
 */
import { ipcMain, shell, BrowserWindow } from 'electron';
import type Database from 'better-sqlite3';
import { resolveLicenseTier, type LicenseSettingDb } from '../core/license.js';
import {
  AD_IDLE_MINUTES,
  AD_LONG_TASK_MINUTES,
  adShowVerdict,
  isCampaignActiveAt,
  isSafeAdUrl,
  pickAdCampaign,
  type AdCampaign,
} from '../core/ads/ad-policy.js';
import {
  adDayCount,
  adSuppressedCampaignIds,
  adsEnabled,
  recordLocalAdEvent,
  setAdsEnabled,
  undeliveredAdEvents,
} from '../core/ads/ad-store.js';
import { flushAdEvents, getCachedAdFeed, refreshAdFeed, type AdDb } from '../core/ads/ad-feed.js';
import { localDayStartMs, longRunningSinceMs } from '../core/ads/ad-runtime.js';

/** 当前是否有任何可见窗口（main 侧第二道可见性判据；renderer 的 visibilityState 是第一道）。 */
function anyWindowVisible(): boolean {
  try {
    return BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isVisible());
  } catch {
    return false;
  }
}

export function initAdsIpc(db: Database.Database): void {
  const adDb = db as unknown as AdDb;
  const licDb = db as unknown as LicenseSettingDb;
  const appStartedAtMs = Date.now();
  let lastShownAtMs: number | null = null;
  let sessionShownCount = 0;
  let lastCampaign: AdCampaign | null = null;
  let refreshInFlight = false;
  let flushInFlight = false;
  /** 已下发给渲染层的 campaign（id → 对象 + 当时触发位）；`ads:open` 只认这里面的 id。 */
  const issued = new Map<string, { campaign: AdCampaign; surface: string }>();

  const rememberIssued = (c: AdCampaign, surface: string): void => {
    issued.set(c.id, { campaign: c, surface });
    while (issued.size > 8) {
      const first = issued.keys().next().value;
      if (first === undefined) break;
      issued.delete(first);
    }
  };
  const maybeRefresh = (): void => {
    if (refreshInFlight) return;
    refreshInFlight = true;
    void refreshAdFeed(adDb).catch(() => { /* 静默：下次 tick 再试 */ }).finally(() => { refreshInFlight = false; });
  };
  const maybeFlush = (): void => {
    if (flushInFlight) return;
    flushInFlight = true;
    void flushAdEvents(adDb).catch(() => { /* 静默 */ }).finally(() => { flushInFlight = false; });
  };

  // 启动后预热一次 feed（不阻塞 IPC 注册；失败安静）。
  maybeRefresh();

  ipcMain.handle('ads:tick', (_event, input?: { visible?: unknown; lastActivityAtMs?: unknown }) => {
    try {
      // zx_20261219_1 S1：遗留待报事件在**任何** tick 上都有机会补报（即使随后因档位/开关早退）。
      try {
        if (undeliveredAdEvents(adDb, 1).length > 0) maybeFlush();
      } catch { /* 读待报失败不影响展示判定 */ }
      const nowMs = Date.now();
      const tier = resolveLicenseTier(licDb);
      if (tier !== 'community') return { data: { show: false, reason: 'tier' } };
      if (!adsEnabled(adDb)) return { data: { show: false, reason: 'disabled' } };
      const view = getCachedAdFeed(adDb, nowMs);
      if (view.stale) maybeRefresh();
      const rendererVisible = input?.visible === true;
      const visible = rendererVisible && anyWindowVisible();
      const rawAct = Number(input?.lastActivityAtMs);
      const lastUserActivityAtMs = Number.isFinite(rawAct) && rawAct <= nowMs ? rawAct : nowMs;
      const verdict = adShowVerdict({
        tier,
        enabled: true,
        feedEnabled: view.enabled,
        visible,
        nowMs,
        appStartedAtMs,
        lastUserActivityAtMs,
        longRunningSinceMs: longRunningSinceMs(db, nowMs),
        lastShownAtMs,
        sessionShownCount,
        dayShownCount: adDayCount(adDb, localDayStartMs(nowMs)),
        availableCampaignCount: view.campaigns.length,
      });
      if (!verdict.show || !verdict.surface) {
        return { data: { show: false, reason: verdict.reason } };
      }
      // zx_20261218_15：静态 feed 的位/时间窗在客户端过滤（ANS feed 已在服务端过滤，再判一次无害）。
      const eligible = view.campaigns.filter((c) => isCampaignActiveAt(c, nowMs, verdict.surface));
      if (eligible.length === 0) return { data: { show: false, reason: 'no_campaign' } };
      const picked = pickAdCampaign(eligible, {
        surface: verdict.surface,
        lastCampaignId: lastCampaign?.id ?? null,
        suppressedIds: adSuppressedCampaignIds(adDb, nowMs),
        seed: Math.floor(Math.random() * 1_000_000_000),
      });
      if (!picked) return { data: { show: false, reason: 'no_campaign' } };
      recordLocalAdEvent(adDb, { campaignId: picked.id, surface: verdict.surface, kind: 'impression', atMs: nowMs });
      lastShownAtMs = nowMs;
      sessionShownCount++;
      lastCampaign = picked;
      rememberIssued(picked, verdict.surface);
      maybeFlush();
      return { data: { show: true, trigger: verdict.trigger, surface: verdict.surface, campaign: picked } };
    } catch {
      return { data: { show: false, reason: 'error' } };
    }
  });

  ipcMain.handle('ads:open', async (_event, input?: { campaignId?: unknown }) => {
    try {
      const campaignId = typeof input?.campaignId === 'string' ? input.campaignId : '';
      const entry = issued.get(campaignId);
      if (!entry) return { data: { ok: false, reason: 'unknown_campaign' } };
      if (!isSafeAdUrl(entry.campaign.target_url)) return { data: { ok: false, reason: 'unsafe_url' } };
      await shell.openExternal(entry.campaign.target_url);
      recordLocalAdEvent(adDb, { campaignId: entry.campaign.id, surface: entry.surface, kind: 'click', atMs: Date.now() });
      // zx_20261219_1 S1：点击必须即时上报（此前只落本地，等下一次曝光/刷新才顺带 flush；点完关应用即永久丢失）。
      maybeFlush();
      return { data: { ok: true } };
    } catch (e) {
      return { data: { ok: false, reason: (e as Error)?.message || 'open_failed' } };
    }
  });

  ipcMain.handle('ads:dismiss', (_event, input?: { campaignId?: unknown; mode?: unknown }) => {
    try {
      const campaignId = typeof input?.campaignId === 'string' ? input.campaignId.trim() : '';
      if (!campaignId) return { data: { ok: false, reason: 'bad_campaign_id' } };
      const mode = input?.mode === 'mute' ? 'mute' : 'close';
      recordLocalAdEvent(adDb, { campaignId, surface: '', kind: 'dismiss', mode, atMs: Date.now() });
      maybeFlush();
      return { data: { ok: true } };
    } catch {
      return { data: { ok: false, reason: 'record_failed' } };
    }
  });

  ipcMain.handle('ads:getState', () => {
    try {
      const nowMs = Date.now();
      const tier = resolveLicenseTier(licDb);
      const adsRelevant = tier === 'community';
      const enabled = adsEnabled(adDb);
      const view = adsRelevant ? getCachedAdFeed(adDb, nowMs) : null;
      return {
        data: {
          tier,
          adsRelevant,
          enabled,
          feed: view
            ? { available: view.campaigns.length > 0, stale: view.stale, campaignCount: view.campaigns.length, fetchedAt: view.fetchedAt }
            : { available: false, stale: false, campaignCount: 0, fetchedAt: null },
        },
      };
    } catch {
      return { data: { tier: 'community', adsRelevant: false, enabled: false, feed: { available: false, stale: false, campaignCount: 0, fetchedAt: null } } };
    }
  });

  ipcMain.handle('ads:setEnabled', (_event, input?: { enabled?: unknown }) => {
    try {
      const enabled = input?.enabled === true;
      const ok = setAdsEnabled(adDb, enabled);
      return { data: { ok, enabled } };
    } catch {
      return { data: { ok: false, enabled: false } };
    }
  });
}

/** 供面板/测试读的阈值常量（一处真源 `ad-policy.ts` 的再导出）。 */
export const ADS_POLICY_THRESHOLDS = {
  idleMinutes: AD_IDLE_MINUTES,
  longTaskMinutes: AD_LONG_TASK_MINUTES,
} as const;
