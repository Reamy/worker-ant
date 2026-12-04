/**
 * S6 · renderer 侧的**一个 store**（方案 `plans/improve/zx_20261202_1.md` §4.3.4）
 *
 * 方案原句：「… → renderer 一个 store（按 key 订阅）；节流：100ms 合并；断线兜底：60s 全量刷新（只保留 1 处）」
 *
 * 职责边界（只做三件事，不做请求）：
 *   ① 按 key 订阅：`subscribe(key, cb)` / `getSnapshot(key)`；
 *   ② 100ms 合并：同一 key 在窗口内的多条事件**合并成一次通知**（取最后一条载荷）——避免
 *      "一次任务完成带出 5 个事件把页面重取 5 遍"；
 *   ③ 60s 兜底：全局**唯一**一个 60s 定时器，调 `refreshAll()` → 依次调用已登记的 refresher
 *      （页面把自己的 reload 注册进来；store 不认识任何页面，避免循环依赖）。
 *
 * 为什么 store 不发请求：方案 §4.3.4 只要求"一条通道"，取数口径仍归各页（reload/loader），
 *   否则 store 会变成第二个"数据层真源"，与既有 `useLiveQuery` 的分工冲突。
 *
 * 纪律（S6 硬性）：本文件是**唯一**允许出现 60s `setInterval` 的地方（G5 断言其余文件 0 处）。
 */

/** 订阅键：与 main 侧 `app-event-channel.ts` 的 `KEY_OF` 一一对应（5 类事件 → 5 个键）。 */
export type AppEventKey = 'tasks' | 'nodes' | 'deliverables' | 'approvals' | 'devices';

/** 白名单类别（与 main 侧 `APP_EVENT_WHITELIST` 同值；renderer 侧不据此判"要不要处理"，只做文档与类型）。 */
export type AppEventClass =
  | 'task.updated'
  | 'node.presence'
  | 'deliverable.created'
  | 'approval.needed'
  | 'device.state';

/** 信封：main 侧 `toAppEvent()` 产出，preload `onAppEvent` 原样透传。 */
export interface AppEventEnvelope {
  /** 白名单类别 */
  type: AppEventClass | string;
  /** 订阅键 */
  key: AppEventKey | string;
  /** 原始事件体（含原始 `type`/`taskId`/`taskTitle`…） */
  payload: { type?: string; [key: string]: unknown };
  /** 事件时刻（ISO） */
  at: string;
}

/** 兜底刷新周期：方案 §4.3.4「断线兜底：60s 全量刷新（只保留 1 处）」——就这一处。 */
export const APP_EVENT_FALLBACK_MS = 60_000;

/** 合并窗口：方案 §4.3.4「节流：100ms 合并」。 */
export const APP_EVENT_MERGE_MS = 100;

type Listener = (env: AppEventEnvelope) => void;

/**
 * 事件 store（纯类，可直接 `new` 出来做断言——rr G3 就是这么用的）。
 *
 * 线程模型：全部同步（渲染进程单线程），`dispatch` 只登记 + 起一次 `setTimeout`，
 * 真正的通知在窗口结束后的 `flush()` 里做——这就是"同 key 多次只通知一次"的实现。
 */
export class AppEventStore {
  /** 每个 key 的最后一条信封（`getSnapshot` 的返回值） */
  private snapshots = new Map<string, AppEventEnvelope>();
  /** 每个 key 的订阅者集合 */
  private listeners = new Map<string, Set<Listener>>();
  /** 待冲刷的合并批次：key → 最后一条信封 */
  private pending = new Map<string, AppEventEnvelope>();
  /** 合并窗口的定时器（同一时刻至多一个：多 key 共用一次 flush） */
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** 兜底全量刷新的登记口（页面 reload） */
  private refreshers = new Set<() => void>();
  /** 全局唯一的 60s 兜底定时器 */
  private fallbackTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly mergeWindowMs: number = APP_EVENT_MERGE_MS) {}

  /** 订阅某 key；返回退订函数（退订后不再收到该 key 的通知）。 */
  subscribe(key: AppEventKey | string, cb: Listener): () => void {
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    set.add(cb);
    return () => {
      const cur = this.listeners.get(key);
      if (!cur) return;
      cur.delete(cb);
      if (cur.size === 0) this.listeners.delete(key);
    };
  }

  /** 读某 key 的最后一条信封（未收到过 ⇒ null，不伪造空对象）。 */
  getSnapshot(key: AppEventKey | string): AppEventEnvelope | null {
    return this.snapshots.get(key) ?? null;
  }

  /**
   * 投递一条事件。
   *
   * 两件事同时发生：
   *   · `snapshots` **立即**更新（`getSnapshot` 读到的永远是最新一条）；
   *   · 通知按 key 合并到 100ms 窗口后统一发（同 key 多条 → 一次）。
   */
  dispatch(env: AppEventEnvelope): void {
    if (!env || typeof env.key !== 'string' || !env.key) return;
    this.snapshots.set(env.key, env);
    this.pending.set(env.key, env);
    if (this.flushTimer == null) {
      this.flushTimer = setTimeout(() => this.flush(), this.mergeWindowMs);
    }
  }

  /** 立即冲刷合并批次（测试/断线恢复后立刻对齐时用；正常运行时由 100ms 窗口自动触发）。 */
  flushNow(): void {
    this.flush();
  }

  /** 是否还有未冲刷的事件（诊断/断言用）。 */
  pendingCount(): number {
    return this.pending.size;
  }

  /** 某 key 当前订阅者数（断言退订是否真的生效）。 */
  listenerCount(key: AppEventKey | string): number {
    return this.listeners.get(key)?.size ?? 0;
  }

  /** 登记兜底刷新动作（页面 reload）；返回注销函数。 */
  registerRefresher(fn: () => void): () => void {
    this.refreshers.add(fn);
    return () => { this.refreshers.delete(fn); };
  }

  /** 已登记的兜底刷新动作数（断言用）。 */
  refresherCount(): number {
    return this.refreshers.size;
  }

  /**
   * 起全局 60s 兜底（**幂等**：重复调用不会起第二个定时器）。
   *
   * 方案 §4.3.4「断线兜底：60s 全量刷新（只保留 1 处）」——丢事件/窗口挂起/通道断掉时，
   * 最迟 60s 把所有已登记页面拉回全量真值。
   */
  startFallback(periodMs: number = APP_EVENT_FALLBACK_MS): void {
    if (this.fallbackTimer != null) return;
    this.fallbackTimer = setInterval(() => this.refreshAll(), periodMs);
    // 兜底定时器不该阻止 Electron 渲染进程退出（Node 语义下 unref）
    const t = this.fallbackTimer as unknown as { unref?: () => void };
    if (typeof t.unref === 'function') t.unref();
  }

  /** 停兜底定时器（应用卸载/测试收尾）。 */
  stopFallback(): void {
    if (this.fallbackTimer == null) return;
    clearInterval(this.fallbackTimer);
    this.fallbackTimer = null;
  }

  /** 兜底是否在跑（断言用）。 */
  isFallbackRunning(): boolean {
    return this.fallbackTimer != null;
  }

  /** 全量刷新：依次调用所有已登记 refresher；单个抛错不影响其余（兜底本身不能成为故障源）。 */
  refreshAll(): void {
    for (const fn of [...this.refreshers]) {
      try { fn(); } catch { /* 单个页面刷新失败不阻断其它页面 */ }
    }
  }

  /** 复位（测试用）：清快照/订阅/待冲刷/兜底与登记。 */
  reset(): void {
    if (this.flushTimer != null) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    this.stopFallback();
    this.snapshots.clear();
    this.listeners.clear();
    this.pending.clear();
    this.refreshers.clear();
  }

  /** 合并窗口结束：逐 key 各通知一次（同一 key 只通知一次，载荷为该 key 的最后一条）。 */
  private flush(): void {
    this.flushTimer = null;
    if (this.pending.size === 0) return;
    const batch = this.pending;
    this.pending = new Map();
    for (const [key, env] of batch) {
      const set = this.listeners.get(key);
      if (!set) continue;
      for (const cb of [...set]) {
        try { cb(env); } catch { /* 单个订阅者异常不影响其余（同 activity.tsx 的纪律） */ }
      }
    }
  }
}

/**
 * 全局唯一实例。
 *
 * 100ms 窗口与 main 侧事件面无关——它只决定"通知节奏"，不影响 `getSnapshot` 的即时性。
 */
export const appEvents = new AppEventStore(APP_EVENT_MERGE_MS);

/** 便捷函数：订阅全局 store（页面统一从这里 import，不要自己 new）。 */
export function subscribe(key: AppEventKey | string, cb: Listener): () => void {
  return appEvents.subscribe(key, cb);
}

/** 便捷函数：读快照。 */
export function getSnapshot(key: AppEventKey | string): AppEventEnvelope | null {
  return appEvents.getSnapshot(key);
}

/** 便捷函数：投递（preload 桥、测试、以及 main 事件转发之外的内部事件都走它）。 */
export function dispatchAppEvent(env: AppEventEnvelope): void {
  appEvents.dispatch(env);
}

/** 便捷函数：登记 60s 兜底时要做的事（页面 reload）。 */
export function registerAppEventRefresher(fn: () => void): () => void {
  return appEvents.registerRefresher(fn);
}

/**
 * 装桥：把 preload 的 `onAppEvent` 接到 store，并起唯一 60s 兜底。
 *
 * **只调用一次**（`main.tsx` 模块级调用）。返回卸载函数（应用热重载/测试收尾用）。
 */
export function installAppEventBridge(): () => void {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  const unsubscribe =
    api && typeof api.onAppEvent === 'function'
      ? api.onAppEvent((env) => appEvents.dispatch(env as AppEventEnvelope))
      : () => { /* 非 Electron 环境（浏览器调试）：没有主进程事件，只有兜底与手动 dispatch */ };
  appEvents.startFallback();
  return () => {
    unsubscribe();
    appEvents.stopFallback();
  };
}
