import { useSyncExternalStore } from 'react';
import { invoke } from './ipc';

/**
 * C1 (2026-09-04_2): 设置响应式 store —— 免打扰/声音等规则运行中即时生效（不重启）。
 * 初始化读取 wa_settings 全量，随后：
 *  - main `settings:set` 广播 `settings:changed` → 合并更新；
 *  - 页面主动改后亦可调 `refreshSettings()` 全量回读兜底。
 * 无常·知止：规则不再"挂载时读一次"，改即热更，toast/声音即时按新矩阵决策。
 */

let cache: Record<string, string> = {};
const listeners = new Set<() => void>();

function emit(): void { listeners.forEach((l) => { try { l(); } catch { /* ignore */ } }); }

export async function refreshSettings(): Promise<Record<string, string>> {
  try {
    const all = await invoke<Record<string, string>>('settings:getAll');
    cache = all || {};
  } catch { /* 读取失败保留旧值 */ }
  emit();
  return cache;
}

export function patchSetting(key: string, value: string): void {
  cache = { ...cache, [key]: value };
  emit();
}

/**
 * zx_20261204_8 S2「左栏两态」——左侧导航展开/收起的**唯一真源键**（方案 §1.3）。
 *
 * 取值只有两种合法形态：`'1'` = 收起、`'0'` = 展开；**不**跟窗口宽度自适应。
 * 裁定 Q8：key 缺失或非法 ⇒ **默认展开**；**不加** `Ctrl/Cmd+B`（本轮不做快捷键）。
 * 写入口 = `invoke('settings:set', …)`（落 `wa_settings`），读取 = `useSettings()`（本 store 缓存，
 * main 的 `settings:changed` 推送后其它窗口同步）——**不新建 store**，复用本文件的通道。
 */
export const SIDEBAR_COLLAPSED_KEY = 'ui.sidebar.collapsed';

/**
 * 判据（纯函数，可被受控回归直接引）：只有字面 `'1'` 算收起。
 * key 缺失、`''`、`'true'`、`'2'` 等一律视为**展开**（裁定 Q8：缺失即默认展开）。
 */
export function isSidebarCollapsed(settings: Record<string, string>): boolean {
  return settings[SIDEBAR_COLLAPSED_KEY] === '1';
}

/** 布尔 → 落库值（纯函数）：合法取值只在本函数一处生成，不向调用方散落 `'0'/'1'` 字面量。 */
export function sidebarCollapsedValue(collapsed: boolean): '0' | '1' {
  return collapsed ? '1' : '0';
}

/**
 * 用户点「收起/展开」：先本地热更（`useSettings()` 消费方**即时**重渲染），再落 DB。
 *
 * 落库失败**如实抛出**（同 `theme.setTheme` 的取舍）：界面已按新态渲染，不因写库失败把用户的选择吞掉；
 * 调用方负责决定是否提示。重建组件后是否恢复上次状态，取决于 `settings:set` 是否写成功——
 * 这正是 S2 判据「重建组件后仍为上次状态」要守的那条路。
 */
export async function setSidebarCollapsed(collapsed: boolean): Promise<void> {
  const value = sidebarCollapsedValue(collapsed);
  patchSetting(SIDEBAR_COLLAPSED_KEY, value);
  await invoke('settings:set', SIDEBAR_COLLAPSED_KEY, value);
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

function getSnapshot(): Record<string, string> { return cache; }

function getServerSnapshot(): Record<string, string> { return {}; }

/** React hook：返回当前设置 map；main 推送/refresh 后触发重渲染 */
export function useSettings(): Record<string, string> {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** 免打扰时段判定（可跨午夜；空值=未启用）——用最新设置，运行时即时 */
export function isQuietTimeActive(settings: Record<string, string>): boolean {
  const start = settings.notify_quiet_start?.trim() || '';
  const end = settings.notify_quiet_end?.trim() || '';
  if (!start || !end) return false;
  const toMin = (hh: string): number | null => { const m = /^(\d{1,2}):(\d{2})$/.exec(hh); if (!m) return null; return Number(m[1]) * 60 + Number(m[2]); };
  const a = toMin(start); const b = toMin(end);
  if (a == null || b == null) return false;
  const now = new Date();
  const n = now.getHours() * 60 + now.getMinutes();
  return a <= b ? n >= a && n < b : n >= a || n < b;
}

// 模块初始化：非浏览器环境注册设置变更订阅并回读一次
if (typeof window !== 'undefined') {
  const api = window.electronAPI;
  if (api && typeof api.onSettingsChanged === 'function') {
    api.onSettingsChanged(({ key, value }) => patchSetting(key, value));
  }
  void refreshSettings();
}
