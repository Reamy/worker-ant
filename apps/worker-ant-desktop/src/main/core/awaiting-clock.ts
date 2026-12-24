/**
 * zx_20261223_1 S1「等待可见与轻提醒」——**人机等待这一段的时间口径唯一真源**（纯函数、零 IO）。
 *
 * 病根（实读）：
 *   ① 列表页 `renderer/src/lib/task-badges.ts` 的 `awaitingAgeOf` 自有一套「已等 N 分钟 / 小时 / 天」格式，
 *      任务详情页 `pages/task-detail/DetailAction.tsx` 的等待区块只有「等待你的回复」——**等了多久看不见**；
 *      若详情页另写一套格式，就成第二份真源（同一条规则写两处必然分家）。
 *   ② `self-healing-monitor.ts` 的 `AWAIT_REMIND_AFTER_MS` 是写死的 4 小时，只在 ≥4 小时后发一次提醒；
 *      长等待（≥30 分钟）在 4 小时前没有任何轻提醒。
 *
 * 本模块把两件事收成一份**零依赖**（不引 electron / better-sqlite3 / node:*，同 `settings-bool.ts` 范式）：
 *   - `awaitingWaitingText(askedAt, nowMs)`：**唯一的「已等多久」格式化入口**（列表/详情同引）；
 *   - `awaitRemindTierOf({ askedAt, nowMs, notifiedTier })`：**唯一的「到哪一档了」判据**（到档才升档、不回退）。
 * 零依赖 ⇒ 可被渲染层跨 root 直接引（两侧消费同一份代码），也可被受控回归直跑真实现。
 *
 * ⚠ 本模块**不取墙钟**：`nowMs` 一律由调用方传入（rr 不依赖真实时间）。
 */

/** 首档（轻提醒）：等满 30 分钟，先轻声说一句「有一条在等你」。 */
export const AWAIT_REMIND_FIRST_MS = 30 * 60_000;

/** 二档（沿用旧 4 小时阈）：与 `self-healing-monitor.ts` 的 `AWAIT_REMIND_AFTER_MS` 同值。 */
export const AWAIT_REMIND_SECOND_MS = 4 * 60 * 60_000;

/** 提醒档位：0 = 未到档；1 = 首档（30 分钟）；2 = 二档（4 小时）。 */
export type AwaitRemindTier = 0 | 1 | 2;

/**
 * 解析 `context_json.awaiting_input.asked_at`（ISO 串）→ epoch ms。
 * 空值 / 读不出 / 非有限 ⇒ `null`（调用方据此「不渲染、不提醒」，不编一个时间）。
 */
export function parseAskedAtMs(askedAt: string | null | undefined): number | null {
  const s = String(askedAt ?? '').trim();
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/**
 * 「已等多久」的**唯一格式化入口**（列表徽标 `awaitingAgeOf` 与详情等待区块同引）。
 *
 * 定点（写在判据里，逐字可检）：
 *   - 8 分钟          ⇒ `已等 8 分钟`
 *   - 3 小时 12 分    ⇒ `已等 3 小时 12 分`
 *   - 整 5 小时       ⇒ `已等 5 小时`（整小时不带「0 分」）
 *   - 不足 1 分钟 / now 早于 askedAt ⇒ `已等不足 1 分钟`
 *   - `askedAt` 非法  ⇒ `''`（界面不渲染）
 *
 * ≥48 小时沿用旧列表口径的「天」（`已等 N 天`）——不把列表现有读数改坏。
 * ⚠ 「<10 分钟不显示」是**列表**的降噪策略，留在 `task-badges.ts` 的 `awaitingAgeOf`，不在本函数里。
 */
export function awaitingWaitingText(askedAt: string, nowMs: number): string {
  const t = parseAskedAtMs(askedAt);
  if (t === null || !Number.isFinite(nowMs)) return '';
  const elapsed = nowMs - t;
  if (!(elapsed >= 60_000)) return '已等不足 1 分钟';
  const mins = Math.floor(elapsed / 60_000);
  if (mins < 60) return `已等 ${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  if (hours >= 48) return `已等 ${Math.floor(hours / 24)} 天`;
  const restMin = mins % 60;
  return restMin === 0 ? `已等 ${hours} 小时` : `已等 ${hours} 小时 ${restMin} 分`;
}

/**
 * 「这一笔等待**该到哪一档**」的唯一判据。
 *
 * 语义：**到档才升档、不回退** —— 返回 `max(已到档, 已提醒过的档)`。
 *   调用方拿返回值与 `notifiedTier` 比较：`due > notifiedTier` 才是「该发一条新提醒」。
 *   - `asked_at` 非法 ⇒ 无档可到（原样返回 `notifiedTier`，即「不提醒」）。
 *   - `notifiedTier` 由调用方按**同一 `asked_at`** 的幂等键读入；换 `asked_at`（新的一笔等待）⇒ 传 0 重新计档。
 */
export function awaitRemindTierOf(input: {
  askedAt?: string | null;
  nowMs: number;
  notifiedTier?: number | null;
}): AwaitRemindTier {
  const rawNotified = Number(input.notifiedTier);
  const notified: AwaitRemindTier = rawNotified >= 2 ? 2 : rawNotified >= 1 ? 1 : 0;
  const t = parseAskedAtMs(input.askedAt);
  if (t === null || !Number.isFinite(input.nowMs)) return notified;
  const elapsed = input.nowMs - t;
  const due: AwaitRemindTier = elapsed >= AWAIT_REMIND_SECOND_MS ? 2 : elapsed >= AWAIT_REMIND_FIRST_MS ? 1 : 0;
  return due > notified ? due : notified;
}
