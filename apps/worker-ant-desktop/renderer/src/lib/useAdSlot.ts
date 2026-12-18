/**
 * zx_20261218_14 S3：**广告位状态机**（渲染层）。
 *
 * 节拍与约束：
 *   · 监听文档级活动事件（`passive`，mousemove 300ms 节流）更新 `lastActivityAtMs`；
 *   · 启动 60 秒后开始，每 30 秒问一次 main `ads.tick`（**是否展示由 main 唯一判据决定**）；
 *   · 展示中：30 秒自动收起；空闲触发态用户一有操作 3 秒后收起；
 *   · 关闭/不再显示/点击 CTA 分别走 `ads.dismiss(close|mute)` / `ads.open`；
 *   · 任何请求失败一律静默——广告故障不得打断任何界面流程。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ads, type AdCampaign } from './ipc';
import {
  AD_AUTO_HIDE_MS,
  AD_FIRST_TICK_DELAY_MS,
  AD_IDLE_RETURN_HIDE_MS,
  AD_TICK_INTERVAL_MS,
  isAdActivityEvent,
  isSuppressedAdRoute,
  routePathOf,
  shouldThrottleMousemove,
} from './ad-trigger';

export interface AdCardState {
  campaign: AdCampaign;
  trigger: 'idle' | 'long_task';
  surface: string;
}

const LISTEN_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'mousemove'] as const;

export function useAdSlot() {
  const [card, setCard] = useState<AdCardState | null>(null);
  const cardRef = useRef<AdCardState | null>(null);
  cardRef.current = card;
  const lastActivityRef = useRef<number>(Date.now());
  const lastMoveRef = useRef<number>(Number.NEGATIVE_INFINITY);
  const autoHideRef = useRef<number | null>(null);
  const idleHideRef = useRef<number | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    const onActivity = (ev: Event): void => {
      if (!isAdActivityEvent(ev.type)) return;
      const now = Date.now();
      if (ev.type === 'mousemove') {
        if (shouldThrottleMousemove(now, lastMoveRef.current)) return;
        lastMoveRef.current = now;
      }
      lastActivityRef.current = now;
      const cur = cardRef.current;
      if (cur && cur.trigger === 'idle') {
        if (idleHideRef.current !== null) window.clearTimeout(idleHideRef.current);
        idleHideRef.current = window.setTimeout(() => {
          if (aliveRef.current) setCard(null);
          idleHideRef.current = null;
        }, AD_IDLE_RETURN_HIDE_MS);
      }
    };
    for (const type of LISTEN_EVENTS) document.addEventListener(type, onActivity, { passive: true, capture: true });

    // 用 setTimeout 链节拍（不用 setInterval）：既有守卫 `rr_zx_20261202_4_s6` G4 钉住
    //   「renderer setInterval ≤ 2 处且都在唯一真源」；本 hook 不成为第三个定时器来源。
    let nextTimer: number | null = null;
    const scheduleNext = (): void => {
      nextTimer = window.setTimeout(() => { void runTick(); }, AD_TICK_INTERVAL_MS);
    };
    const runTick = async (): Promise<void> => {
      if (!aliveRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') { scheduleNext(); return; }
      const hash = typeof window !== 'undefined' ? window.location.hash : '';
      if (isSuppressedAdRoute(routePathOf(hash))) { scheduleNext(); return; }
      try {
        const r = await ads.tick({ visible: true, lastActivityAtMs: lastActivityRef.current });
        if (!aliveRef.current) return;
        if (r.show && r.campaign && r.trigger) {
          setCard({ campaign: r.campaign, trigger: r.trigger, surface: r.surface ?? '' });
          if (autoHideRef.current !== null) window.clearTimeout(autoHideRef.current);
          autoHideRef.current = window.setTimeout(() => {
            if (aliveRef.current) setCard(null);
            autoHideRef.current = null;
          }, AD_AUTO_HIDE_MS);
        }
      } catch { /* 广告失败静默 */ } finally {
        if (aliveRef.current) scheduleNext();
      }
    };
    const firstTimer = window.setTimeout(() => { void runTick(); }, AD_FIRST_TICK_DELAY_MS);

    return () => {
      aliveRef.current = false;
      window.clearTimeout(firstTimer);
      if (nextTimer !== null) window.clearTimeout(nextTimer);
      if (autoHideRef.current !== null) window.clearTimeout(autoHideRef.current);
      if (idleHideRef.current !== null) window.clearTimeout(idleHideRef.current);
      autoHideRef.current = null;
      idleHideRef.current = null;
      for (const type of LISTEN_EVENTS) document.removeEventListener(type, onActivity, { capture: true } as EventListenerOptions);
    };
  }, []);

  const close = useCallback(() => {
    const cur = cardRef.current;
    if (!cur) return;
    setCard(null);
    void ads.dismiss(cur.campaign.id, 'close').catch(() => { /* 静默 */ });
  }, []);

  const mute = useCallback(() => {
    const cur = cardRef.current;
    if (!cur) return;
    setCard(null);
    void ads.dismiss(cur.campaign.id, 'mute').catch(() => { /* 静默 */ });
  }, []);

  const open = useCallback(() => {
    const cur = cardRef.current;
    if (!cur) return;
    void ads.open(cur.campaign.id).catch(() => { /* 静默 */ });
  }, []);

  return { card, open, close, mute };
}
