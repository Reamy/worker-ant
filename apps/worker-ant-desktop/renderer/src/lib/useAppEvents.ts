/**
 * S6 · React 侧的事件订阅 hooks（方案 `plans/improve/zx_20261202_1.md` §4.3.4）
 *
 * 把 `lib/appEvents.ts`（纯 store）包成三个 hook，页面只写一行即可：
 *   · `useAppEvent(key, cb)`       —— 订阅某 key（100ms 合并由 store 负责）
 *   · `useAppEvents(keys, cb)`     —— 一次订阅多个 key（如协同页同时关心 nodes + devices）
 *   · `useAppEventRefresher(fn)`   —— 把页面 reload 登记进全局 60s 兜底
 *
 * 为什么要 hook 而不是让页面直接 `subscribe`：退订必须绑在组件生命周期上，
 *   否则页面切走后旧闭包还在被兜底/事件唤醒（迁移前 21 处轮询的清理全靠各页自觉）。
 */

import { useEffect, useRef } from 'react';
import {
  registerAppEventRefresher,
  subscribe,
  type AppEventEnvelope,
  type AppEventKey,
} from './appEvents';

/**
 * 订阅单个 key。
 *
 * @param key     订阅键（tasks / nodes / deliverables / approvals / devices）
 * @param cb      收到事件时调用（同 key 在 100ms 内多次只调一次，载荷为最后一次）
 * @param enabled false 时不订阅（默认 true）
 */
export function useAppEvent(
  key: AppEventKey,
  cb: (env: AppEventEnvelope) => void,
  enabled = true,
): void {
  // 闭包经 ref 取最新：cb 每次渲染都是新函数，不该因此重订阅
  const cbRef = useRef(cb);
  cbRef.current = cb;
  useEffect(() => {
    if (!enabled) return undefined;
    return subscribe(key, (env) => cbRef.current(env));
  }, [key, enabled]);
}

/**
 * 同时订阅多个 key（共用回调；任何一个 key 有变化都会触发，调用方按 `env.key` 分辨）。
 *
 * @param keys    订阅键数组
 * @param cb      收到任一 key 的事件时调用
 * @param enabled false 时不订阅
 */
export function useAppEvents(
  keys: readonly AppEventKey[],
  cb: (env: AppEventEnvelope) => void,
  enabled = true,
): void {
  const cbRef = useRef(cb);
  cbRef.current = cb;
  const keySig = keys.join(',');
  useEffect(() => {
    if (!enabled) return undefined;
    const unsubs = keySig
      .split(',')
      .filter((k): k is AppEventKey => k.length > 0)
      .map((k) => subscribe(k, (env) => cbRef.current(env)));
    return () => { for (const u of unsubs) u(); };
  }, [keySig, enabled]);
}

/**
 * 把"全量刷新动作"登记进全局 60s 兜底（方案 §4.3.4「断线兜底：60s 全量刷新（只保留 1 处）」）。
 *
 * 用法：把原来的 `setInterval(reload, 30_000)` 换成这一行 + 上面的 `useAppEvent`。
 * 定时器全局只有 store 里那一个，页面不再各自开表。
 */
export function useAppEventRefresher(fn: () => void, enabled = true): void {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (!enabled) return undefined;
    return registerAppEventRefresher(() => fnRef.current());
  }, [enabled]);
}
