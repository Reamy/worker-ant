/**
 * zx_20261220_4 S3：桌面界面懒加载 chunk 失效自恢复（零 React、可注入 storage/reload/时钟，rr 直跑）。
 *
 * 病根：Vite 按内容 hash 产出懒加载页面 chunk，每次构建/更新后旧 chunk 文件不在；仍留在旧 index 的
 * 窗口切到未访问过的懒路由 ⇒ `Failed to fetch dynamically imported module`（真库 `wa_renderer_errors`
 * 121 行里 113 行是它，覆盖 24 个路由），当前只有 ErrorBoundary 红字 + 手动 Reload。
 *
 * 策略：识别 chunk 加载失败后，同会话冷却窗内（60s）允许自动重载一次把用户带回新 index；
 * 冷却内再次失败不再自动刷新（避免坏 chunk 造成刷新死循环），由 ErrorBoundary 展示友好错误页。
 */

export const CHUNK_RECOVERY_COOLDOWN_MS = 60_000;
export const CHUNK_RECOVERY_STORAGE_KEY = 'wa.chunk_recovery_at';

const CHUNK_LOAD_PATTERNS: readonly RegExp[] = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
];

/** 是否为「动态导入/预加载分块取不到」类错误（字符串或 Error；只认已知措辞，不吞普通错误）。 */
export function isChunkLoadError(input: unknown): boolean {
  if (input == null) return false;
  const msg = typeof input === 'string'
    ? input
    : (typeof input === 'object' && typeof (input as { message?: unknown }).message === 'string'
      ? String((input as { message?: string }).message)
      : String(input));
  return CHUNK_LOAD_PATTERNS.some((re) => re.test(msg));
}

export type ChunkRecoveryVerdict = 'reload' | 'suppressed';

export interface ChunkRecoveryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ClassifyChunkRecoveryInput {
  /** 触发恢复的原始错误；给了且不是 chunk 类错误 ⇒ 一律 suppressed。 */
  error?: unknown;
  /** 注入的存储；缺省按运行环境取 sessionStorage；传 null 强制走内存兜底。 */
  storage?: ChunkRecoveryStorage | null;
  /** 可注入时钟（毫秒）；缺省 Date.now。 */
  now?: () => number;
}

/** storage 不可用/读写异常时的页内兜底标记（重置后同页最多自动重载一次）。 */
let memoryLastReloadAt = 0;

function useMemory(nowMs: number): ChunkRecoveryVerdict {
  if (nowMs - memoryLastReloadAt < CHUNK_RECOVERY_COOLDOWN_MS) return 'suppressed';
  memoryLastReloadAt = nowMs;
  return 'reload';
}

function defaultStorage(): ChunkRecoveryStorage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

/**
 * 冷却判据：冷启动/超冷却窗 ⇒ 记下时刻并返回 `'reload'`；冷却窗内 ⇒ `'suppressed'`。
 * 非 chunk 错误 / storage 异常退回内存标记（同页尽力只自动重载一次，不循环）。
 */
export function classifyChunkRecovery(input: ClassifyChunkRecoveryInput = {}): ChunkRecoveryVerdict {
  if (input.error !== undefined && !isChunkLoadError(input.error)) return 'suppressed';
  const nowMs = (input.now ?? Date.now)();
  const storage = input.storage === undefined ? defaultStorage() : input.storage;
  if (!storage) return useMemory(nowMs);
  let raw: string | null;
  try {
    raw = storage.getItem(CHUNK_RECOVERY_STORAGE_KEY);
  } catch {
    return useMemory(nowMs);
  }
  const stored = Number(raw || '0') || 0;
  if (nowMs - Math.max(stored, memoryLastReloadAt) < CHUNK_RECOVERY_COOLDOWN_MS) return 'suppressed';
  try {
    storage.setItem(CHUNK_RECOVERY_STORAGE_KEY, String(nowMs));
  } catch {
    memoryLastReloadAt = nowMs; // 写不进存储：用内存标记兜底，防同页重复重载
    return 'reload';
  }
  return 'reload';
}

/** 安装恢复监听的窗口窄面（rr 可注入假 win；生产传真实 window）。 */
export interface ChunkRecoveryWindow {
  location?: { hash?: string; reload?: () => void };
  addEventListener(type: string, listener: (ev: unknown) => void): void;
  removeEventListener(type: string, listener: (ev: unknown) => void): void;
  electronAPI?: { invoke?: (channel: string, payload: unknown) => Promise<unknown> };
}

/**
 * 装恢复监听：`vite:preloadError` 与 `unhandledrejection` 的 chunk 错误走同一冷却判据；
 * `reload` 调 `location.reload()`；两种结果都经既有 `diag:renderError` 上报（同字段形状）。
 * 返回卸载函数（测试用）。
 */
export function installChunkRecovery(win: ChunkRecoveryWindow | null = typeof window !== 'undefined' ? (window as unknown as ChunkRecoveryWindow) : null): () => void {
  if (!win) return () => {};
  const attempt = (err: unknown): void => {
    if (!isChunkLoadError(err)) return;
    const verdict = classifyChunkRecovery({ error: err });
    try {
      const e = err as { message?: string; stack?: string } | string;
      const message = typeof e === 'string' ? e : String(e?.message ?? err);
      const stack = typeof e === 'string' ? '' : String(e?.stack ?? '');
      const payload = { url: win.location?.hash || '', message: `[chunk-recovery:${verdict}] ${message}`, stack };
      void win.electronAPI?.invoke?.('diag:renderError', payload)?.catch?.(() => {});
    } catch { /* 上报失败不影响恢复 */ }
    if (verdict === 'reload') {
      try { win.location?.reload?.(); } catch { /* 忽略 */ }
    }
  };
  const onPreloadError = (ev: unknown): void => {
    const e = ev as { preventDefault?: () => void; detail?: unknown };
    try { e.preventDefault?.(); } catch { /* 忽略 */ }
    attempt(e?.detail ?? ev);
  };
  const onUnhandledRejection = (ev: unknown): void => {
    attempt((ev as { reason?: unknown })?.reason);
  };
  win.addEventListener('vite:preloadError', onPreloadError);
  win.addEventListener('unhandledrejection', onUnhandledRejection);
  return () => {
    win.removeEventListener('vite:preloadError', onPreloadError);
    win.removeEventListener('unhandledrejection', onUnhandledRejection);
  };
}
