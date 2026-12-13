/**
 * zx_20261208_4 S6「折叠层级可控」—— **两档展开 + 按页面持久化**的纯函数层。
 *
 * 为什么单独成文件（零 React / 零 IPC / 零 DOM）：
 *   ① 「记住上次选择」这件事的**判据**只有两条——读出的档位怎么归一、某一档下某一段该不该开；
 *      这两条写成纯函数才能被单测穷举（`collapse-mode.test.ts`），不必挂个 React 渲染器；
 *   ② 页面（`TaskDetailPage.tsx`）与 hook（`lib/useCollapseMode.ts`）**共用这一份**，
 *      不出现第二套「两档」说法（P1 唯一真源）。
 *
 * 两档（用户 2026-12-08 点名的原话是「能收起，也要能一眼看全」）：
 *   · `conclusion`「仅看结论」—— 只把「结论段」摊开，其余三段收起，页面回到一屏一事的读法；
 *   · `all`「展开全部」—— 四段全开，逐层看细节。
 *
 * ⚠ 与「状态机默认展开」的关系（这一步决定本改动**不越权**）：
 *   用户**从未选过档**时，`readCollapseMode` 返回 `null`，页面照旧用状态机算出的 `defaultOpen`
 *   （`stageOpenFor(null, …, fallback)` 原样返回 `fallback`）。也就是说：
 *   **没选过 = 行为与改造前逐字一致**；选了才接管。再点一次当前档位 = 取消接管（回到状态机）。
 *   这不是「新增状态」——档位只存在渲染层 `localStorage` 快照里（承 `lib/theme.ts` 的做法），
 *   不进 DB、不进任务状态机（方案全局边界 2）。
 *
 * 持久化键：`wa.collapseMode.<pageKey>`（`pageKey` 由页面自己给，稳定字符串，如 `TaskDetailPage`）。
 *   **按页面**而不是全局：任务详情与（将来的）其它长页各自记各自的档，互不串味。
 */

/** 两档展开：仅看结论 / 展开全部。 */
export type CollapseMode = 'conclusion' | 'all';

/** `localStorage` 键前缀（`wa.` 段与 `wa.theme` 同族：渲染层快照，不进 DB）。 */
export const COLLAPSE_MODE_STORAGE_PREFIX = 'wa.collapseMode.';

/** 两档的**唯一**词表（按钮文案与提示都由它派生，页面上不另写一套字面量）。 */
export const COLLAPSE_MODE_OPTIONS: ReadonlyArray<{ mode: CollapseMode; label: string; hint: string }> = [
  { mode: 'conclusion', label: '仅看结论', hint: '只摊开结论段；过程 / 证据 / 收尾收起（想看再点段头）' },
  { mode: 'all', label: '展开全部', hint: '四段全开——逐层看细节' },
];

/** 存储键：`wa.collapseMode.<pageKey>`。 */
export function collapseModeStorageKey(pageKey: string): string {
  return `${COLLAPSE_MODE_STORAGE_PREFIX}${pageKey}`;
}

/**
 * 归一一个读到的字符串：只认 `'conclusion'` / `'all'`，其余（含空、坏值、旧版残留）一律 `null`
 * —— `null` 的语义是「用户没选过，按状态机」。**不猜**：坏值不偷偷折成某档。
 */
export function normalizeCollapseMode(raw: string | null | undefined): CollapseMode | null {
  return raw === 'conclusion' || raw === 'all' ? raw : null;
}

/** 可注入的最小存储面（单测传假实现；真实渲染层用 `localStorage`）。 */
export interface CollapseModeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** 取 `localStorage`；不存在（SSR / 测试 / 隐私模式抛错）就返回 `null`，不抛。 */
function defaultStorage(): CollapseModeStorage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** 读某页面的档位；没选过或读不到 = `null`（调用方回落到状态机默认）。 */
export function readCollapseMode(pageKey: string, storage: CollapseModeStorage | null = defaultStorage()): CollapseMode | null {
  if (!storage) return null;
  try {
    return normalizeCollapseMode(storage.getItem(collapseModeStorageKey(pageKey)));
  } catch {
    return null;
  }
}

/** 写某页面的档位；`null` = 取消接管（删键，回到状态机），写不进去就静默（存不了不该让页面红）。 */
export function writeCollapseMode(
  pageKey: string,
  mode: CollapseMode | null,
  storage: CollapseModeStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    if (mode === null) storage.removeItem(collapseModeStorageKey(pageKey));
    else storage.setItem(collapseModeStorageKey(pageKey), mode);
  } catch {
    /* 存不了就不记（与 `theme.ts` / `PreferencesPage` 的取舍一致） */
  }
}

/**
 * 某一档下**某一段**该不该展开。
 *   · `null`（没选过）→ 原样返回状态机给的 `stateMachineFallback`（改造前行为，逐字不变）；
 *   · `'all'` → 一律展开；
 *   · `'conclusion'` → 只展开结论段（`stage-conclusion`），其余收起。
 */
export function stageOpenFor(
  mode: CollapseMode | null,
  stageId: string,
  stateMachineFallback: boolean,
): boolean {
  if (mode === null) return stateMachineFallback;
  if (mode === 'all') return true;
  return stageId === 'stage-conclusion';
}

/** 档位按钮的 `aria-pressed`：`null` 时两档都不亮（表示「跟随状态」）。 */
export function isModePressed(mode: CollapseMode | null, target: CollapseMode): boolean {
  return mode === target;
}
