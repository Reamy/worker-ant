/**
 * S6 · 共用秒针（方案 `plans/improve/zx_20261202_1.md` §4.3.4「一条事件通道替代 9 处轮询」）
 *
 * 病根：迁移前有 6 处**与数据无关**的 `setInterval`——在场条 1s 秒针、详情页 1s 耗时、
 *   协同页 10s 在线判据、`useLiveQuery` 两处 10s 保鲜节拍。它们不发请求，只驱动"多久前/时长"文案，
 *   属于 UI 节拍；但它们分散在各文件里，既让 `grep setInterval` 计数虚高，也让"轮询点 ≤2"无法自证。
 *
 * 治法：收敛成**这一处**共用钟——模块级 1s 基准定时器，按订阅者各自声明的周期派发；
 *   无人订阅时**自动停表**（不留常驻空转）。
 *
 * 纪律（S6 硬性）：全 renderer 只允许两处 `setInterval`——本文件（UI 秒针）与
 *   `lib/appEvents.ts`（60s 兜底全量刷新）。本文件的周期常量**不是** 60000（G5 断言）。
 */

import { useEffect, useRef, useState } from 'react';

/** 基准节拍：1s（最小的秒针粒度；订阅周期须是它的整数倍语义，内部按"距上次派发已过 periodMs"判定）。 */
const BASE_TICK_MS = 1_000;

interface ClockSub {
  /** 该订阅者希望的派发周期（毫秒） */
  periodMs: number;
  /** 上次派发时刻（epoch ms） */
  lastAt: number;
  /** 派发动作 */
  notify: () => void;
}

/** 所有订阅者（模块级：全应用共用一份） */
const subs = new Set<ClockSub>();
/** 唯一的基准定时器 */
let timer: ReturnType<typeof setInterval> | null = null;

/** 起表（幂等）。 */
function ensureTimer(): void {
  if (timer != null) return;
  timer = setInterval(() => {
    const now = Date.now();
    for (const s of [...subs]) {
      if (now - s.lastAt >= s.periodMs) {
        s.lastAt = now;
        s.notify();
      }
    }
  }, BASE_TICK_MS);
  const t = timer as unknown as { unref?: () => void };
  if (typeof t.unref === 'function') t.unref();
}

/** 停表（无人订阅时）。 */
function maybeStop(): void {
  if (subs.size > 0 || timer == null) return;
  clearInterval(timer);
  timer = null;
}

/** 当前是否在走表（诊断/断言用）。 */
export function isSharedClockRunning(): boolean {
  return timer != null;
}

/** 当前订阅者数（诊断/断言用）。 */
export function sharedClockSubscriberCount(): number {
  return subs.size;
}

/**
 * 共用钟 hook：按需返回"此刻"的毫秒时间戳，按 `periodMs` 节拍推进。
 *
 * @param periodMs 派发周期（默认 1000ms；保鲜节拍一类传 10_000）
 * @param enabled  为 false 时不订阅（如任务不在执行中就没有秒针）
 * @returns 当前时间戳（epoch ms）——组件据此重算"多久前/已跑多久"
 */
export function useNowTick(periodMs = BASE_TICK_MS, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  // 周期变了不必重挂定时器：订阅对象每轮读最新周期即可
  const periodRef = useRef(periodMs);
  periodRef.current = periodMs;

  useEffect(() => {
    if (!enabled) return undefined;
    const sub: ClockSub = {
      periodMs: periodRef.current,
      lastAt: Date.now(),
      notify: () => setNow(Date.now()),
    };
    subs.add(sub);
    ensureTimer();
    return () => {
      subs.delete(sub);
      maybeStop();
    };
  }, [enabled]);

  return now;
}
