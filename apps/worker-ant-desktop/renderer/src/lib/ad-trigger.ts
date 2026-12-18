/**
 * zx_20261218_14 S3：广告位的**纯助手**（零 DOM 依赖，rr 可直跑）。
 * 判据真源在 main 的 `core/ads/ad-policy.ts`；这里只做「什么时候问一次」「哪些事件算活动」
 * 「哪些路由不展示」这类渲染层节拍/路由判断，不重复任何展示策略。
 */

export const AD_ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'mousemove'] as const;
export type AdActivityEvent = (typeof AD_ACTIVITY_EVENTS)[number];

export const AD_MOUSEMOVE_THROTTLE_MS = 300;
export const AD_TICK_INTERVAL_MS = 30_000;
/** 首启 60 秒内不问（与 main `AD_FIRST_DELAY_MS` 同值）；首次 tick 在 60s 后。 */
export const AD_FIRST_TICK_DELAY_MS = 60_000;
export const AD_AUTO_HIDE_MS = 30_000;
export const AD_IDLE_RETURN_HIDE_MS = 3_000;

/** 不展示广告的路由（登录/首启引导/偏好向导）。 */
export const AD_SUPPRESSED_ROUTES = ['/login', '/onboarding', '/setup', '/preferences-wizard'] as const;

export function isAdActivityEvent(type: string): boolean {
  return (AD_ACTIVITY_EVENTS as readonly string[]).includes(type);
}

/** 距上一次 tick 是否已到 30 秒节拍（`lastTickAtMs` 非有限数 ⇒ 立即允许）。 */
export function shouldTick(nowMs: number, lastTickAtMs: number): boolean {
  if (!Number.isFinite(lastTickAtMs)) return true;
  return nowMs - lastTickAtMs >= AD_TICK_INTERVAL_MS;
}

/** mousemove 节流：距上次记录 <300ms 则忽略（其它活动事件不节流）。 */
export function shouldThrottleMousemove(nowMs: number, lastMoveAtMs: number): boolean {
  if (!Number.isFinite(lastMoveAtMs)) return false;
  return nowMs - lastMoveAtMs < AD_MOUSEMOVE_THROTTLE_MS;
}

/** 从 hash 取路由路径（`#/tasks/1?x=1` ⇒ `/tasks/1`；空/无斜杠 ⇒ `/`）。 */
export function routePathOf(hash: string): string {
  const raw = String(hash ?? '').replace(/^#/, '');
  const noQuery = raw.split('?')[0] ?? '';
  const noTrail = noQuery.replace(/\/+$/, '');
  if (!noTrail) return '/';
  return noTrail.startsWith('/') ? noTrail : `/${noTrail}`;
}

export function isSuppressedAdRoute(pathname: string): boolean {
  const p = routePathOf(pathname.startsWith('#') ? pathname : `#${pathname}`);
  return (AD_SUPPRESSED_ROUTES as readonly string[]).includes(p);
}
