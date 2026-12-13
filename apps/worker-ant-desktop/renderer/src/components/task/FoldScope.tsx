/**
 * zx_20261208_4 S6「层级上限 ≤2」——折叠**层级计数**的唯一装置。
 *
 * 病根（用户实感）：任务详情页最深三层折叠（段 → 段内分组 → 组内卡片），
 * 「折叠省了空间，却增加了到达成本」——想看清某条证据要连点三下。
 *
 * 治法（判据 3）：**超过两层的一律改为同级分区**。要让「一律」可执行，就得有一处
 * 知道「我现在在第几层」。本文件只做这件事：
 *   · `FoldScope` —— 里面的子孙多了一层折叠（`<details>`）；
 *   · `useFoldDepth()` —— 某个折叠组件读自己**当前所在层数**（0 = 页面根，尚未进任何折叠）；
 *   · `MAX_FOLD_DEPTH = 2` —— 硬上限（判据 3 的常数）。
 *
 * 分工（谁在什么时候降级为分区）：
 *   · `TaskStageSection`（段）= 第 1 层，进入即 `FoldScope`（子块看到 depth=1）；
 *   · `TaskArchiveFold`（结论段档案）= 第 2 层；若它出现在 depth ≥2 的位置（不该有），
 *     自动降级为**同级分区**（内容照旧全在，只是不再套一层 `<details>`）；
 *   · `TaskSubFold` 自 S6 起**本身就是分区**（不再占一层）——这是「过程 / 收尾」两段
 *     由三层压到两层的那一刀（原第 2 层分组改同级分区，组内卡片回到第 2 层）。
 *
 * 零新增 token：分区头沿用 `text-micro / text-ink-mute / px-4 py-2` 既有档位。
 */
import { createContext, useContext, type ReactNode } from 'react';

/** 折叠层级硬上限：段(1) + 段内折叠卡(2)；第 3 层及以下一律改同级分区。 */
export const MAX_FOLD_DEPTH = 2;

/** 当前所在折叠层数（0 = 尚未进入任何折叠）。默认 0 让组件脱离 Provider 也能独立渲染（单测/预览安全）。 */
const FoldDepthContext = createContext<number>(0);

/** 读当前折叠层数。 */
export function useFoldDepth(): number {
  return useContext(FoldDepthContext);
}

/** 把子树标记为「又深了一层」（只由真正渲染 `<details>` 的折叠组件调用）。 */
export function FoldScope({ children }: { children: ReactNode }): ReactNode {
  const depth = useContext(FoldDepthContext);
  return <FoldDepthContext.Provider value={depth + 1}>{children}</FoldDepthContext.Provider>;
}

/** 这一层还允许再套一个 `<details>` 吗？（`depth` 是**即将新建**的那一层之上已有的层数） */
export function canNestFold(depth: number): boolean {
  return depth + 1 <= MAX_FOLD_DEPTH;
}
