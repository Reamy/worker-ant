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

/**
 * zx_20261209_1 S2「导航组级折叠」——5 组（下达/旁观/验收/资源/我的）各自独立收起/展开的
 * 真源键**构造器**（模式：`ui.sidebar.group.<组名>.collapsed`，组名 = `NAV_GROUPS` 各组 `label`
 * 字面值——由调用方传进来，本处只做拼接：NAV_GROUPS 改名/加减组，key 跟着派生，不落第二份词表）。
 *
 * 语义与 `SIDEBAR_COLLAPSED_KEY` 逐字同构：
 *  · 取值只有 `'1'`（收起）/`'0'`（展开）两种合法形态；
 *  · key 缺失或非法（`''`/`'true'`/`'2'`…）⇒ **默认展开**（承缺省语义——「下达」组首屏展开
 *    由此天然满足：不写 key 即展开，无需为它特判一行代码）；
 *  · 写入口 = `invoke('settings:set', …)`（落 `wa_settings`），读取 = `useSettings()`（本 store
 *    缓存，main 的 `settings:changed` 推送后其它窗口同步）——**单真源**，不写 localStorage、
 *    不建第二个 store（里斯：心智分组的默认态各自持久化，一组一 key 互不挤占）。
 *  · 组级折叠与整栏两态（`ui.sidebar.collapsed`）相互独立：整栏收窄不抹各组折叠记忆，反之亦然。
 */
export function sidebarGroupCollapsedKey(groupLabel: string): string {
  return `ui.sidebar.group.${groupLabel}.collapsed`;
}

/**
 * 判据（纯函数，可被受控回归直接引）：只有字面 `'1'` 算收起。
 * key 缺失、`''`、`'true'`、`'2'` 等一律视为**展开**（与 `isSidebarCollapsed` 同一缺省语义：
 * 缺失/非法即默认展开，不把用户没表达过的收纳强加回去）。
 */
export function isNavGroupCollapsed(settings: Record<string, string>, groupLabel: string): boolean {
  return settings[sidebarGroupCollapsedKey(groupLabel)] === '1';
}

/**
 * 用户点组头「收起/展开」：先本地热更（`useSettings()` 消费方**即时**重渲染），再落 DB。
 * 落库失败**如实抛出**（同 `setSidebarCollapsed` 的取舍：界面已按新态渲染，不吞用户的选择）；
 * 布尔→落库值复用 `sidebarCollapsedValue`（合法取值仍只在那一处生成，不向调用方散落 `'0'/'1'` 字面量）。
 */
export async function setNavGroupCollapsed(groupLabel: string, collapsed: boolean): Promise<void> {
  const key = sidebarGroupCollapsedKey(groupLabel);
  const value = sidebarCollapsedValue(collapsed);
  patchSetting(key, value);
  await invoke('settings:set', key, value);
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
