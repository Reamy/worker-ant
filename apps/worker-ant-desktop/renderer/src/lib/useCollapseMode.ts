/**
 * zx_20261208_4 S6：**两档展开的 React 外壳**——只管「读一次、改时写回」，判据全在 `lib/collapse-mode.ts`。
 *
 * 为什么把 hook 与纯函数分开：纯函数层可单测穷举（`collapse-mode.test.ts`），
 * 而 React 侧的职责只有一句「`useState` 初值读快照、`setter` 写回快照」。
 * 页面因此不再自己拼 `localStorage.getItem(...)` 的字符串（键名由 `collapseModeStorageKey` 一处给）。
 *
 * 纪律：
 *   · **不进 DB**：档位只是这一台机器上「这个页面怎么展开」的显示偏好（承 `lib/theme.ts` 的快照思路）；
 *   · `null` 是合法值 —— 表示「没选过 / 已取消接管」，此时页面按状态机默认展开（行为与改造前一致）。
 */
import { useCallback, useState } from 'react';
import { readCollapseMode, writeCollapseMode, type CollapseMode } from './collapse-mode';

export interface UseCollapseModeResult {
  /** 当前档位；`null` = 用户没选过（页面回落到状态机默认展开）。 */
  collapseMode: CollapseMode | null;
  /** 切档；传 `null` = 取消接管（删键，回到状态机）。 */
  setCollapseMode: (next: CollapseMode | null) => void;
}

/**
 * 按页面取「两档展开」的当前值。
 * @param pageKey 页面稳定键（如 `'TaskDetailPage'`），拼接成 `wa.collapseMode.<pageKey>`。
 */
export function useCollapseMode(pageKey: string): UseCollapseModeResult {
  const [collapseMode, setMode] = useState<CollapseMode | null>(() => readCollapseMode(pageKey));
  const setCollapseMode = useCallback(
    (next: CollapseMode | null): void => {
      setMode(next);
      writeCollapseMode(pageKey, next);
    },
    [pageKey],
  );
  return { collapseMode, setCollapseMode };
}

export default useCollapseMode;
