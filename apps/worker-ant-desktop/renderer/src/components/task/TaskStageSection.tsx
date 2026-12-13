/**
 * zx_20261206_1 S11「四段分组容器」：
 *   任务详情页 26 块平铺的根因不是样式乱（折叠形状早已统一），是**没有"段"这一层**。
 *   本组件提供**唯一一种段容器**：`<details>` + `<summary>` 内复用 `FoldHead`，
 *   段头固定三段信息 —— `▸ [图标] 段名  N 块 · 一句摘要`（亚里士多德四因 + 米勒 7±2 的"先给粒度"）。
 *
 * 纪律（承方案 §3.2/§3.3、丹托"艺术惯例"）：
 *   ① **不得新增第二种折叠头**：箭头与标题行一律走 `FoldHead` / `FOLD_*` 常量，
 *      这里不写第二套 `<summary>` 样式类（形状交给唯一实现）。
 *   ② 沿用既有"墨与纸" token：段间 `mb-6`、块间 `space-y-3`（≈12px）、圆角两档、零新增色/阴影/字体。
 *   ③ 默认展开态由**状态机**决定并作为 `defaultOpen` 传入，不读历史展开记忆（罗尔斯无知之幕）。
 *   ④ `id` 供 `TaskStageNav` 页内跳转使用（锚点仍在本页）。
 */
import { Children, type ReactNode } from 'react';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from './FoldHead';
import { FoldScope } from './FoldScope';

export interface TaskStageSectionProps {
  /** 段锚点 id（`TaskStageNav` 跳转用）。 */
  id: string;
  /** 段名——固定四词之一：结论 / 过程 / 证据 / 收尾（禁"收口/概览/小结"作段名）。 */
  title: string;
  /** 段头图标（沿用 lucide-react 既有图标集，由调用方传入，不新增图标依赖）。 */
  icon: ReactNode;
  /** 一句摘要（四因之一：这是什么 / 怎么来的 / 凭什么算完成 / 为什么关）。 */
  summary: string;
  /** 默认是否展开（由调用方的状态机决定）。 */
  defaultOpen: boolean;
  /**
   * zx_20261208_4 S6：展开档的**重挂载键**。
   *   `<details open>` 是 React 只管「属性」、浏览器只管「用户点过的开合」的两头账：
   *   用户点开一段后 DOM 变了，但 React 的 prop 没变；此时切「展开档」若只是改 `defaultOpen`，
   *   React 认为值没变化就不再写属性，段落会停在用户手上的旧状态。
   *   给 `<details>` 一个随档位变化的 `key`，切档即重建——`open` 一定按新档位生效。
   *   不传（如独立渲染/单测）时行为与改造前完全一致。
   */
  openKey?: string;
  children: ReactNode;
}

export function TaskStageSection({ id, title, icon, summary, defaultOpen, openKey, children }: TaskStageSectionProps): ReactNode {
  // S2（方案 §5 S2，反例 2-2「段头说假话」/ L3 数字同源）：段头「N 块」**由真实子块数派生**，
  //   不再由调用方手写常量。
  //   ① `Children.toArray` 会把数组摊平，并剔掉 `null/undefined/boolean`（条件渲染没渲染的块不计入）；
  //   ② `.filter(Boolean)` 是第二道保险：即便上面某天换了实现，假值也进不了计数。
  //   段内直接子块纪律：≤7（米勒 7±2 的"先给粒度"），超 7 须拆段或段内二级折叠。
  const blockCount = Children.toArray(children).filter(Boolean).length;
  return (
    <details id={id} key={openKey} open={defaultOpen} className={`${FOLD_DETAILS_CLASS} mb-6`} tabIndex={-1}>
      <summary className={FOLD_SUMMARY_CLASS}>
        {/* 摘要走共用折叠头（S6 判据 1）：段头永远是「N 块 · 一句摘要」，收起态也看得见。 */}
        <FoldHead summary={`${blockCount} 块 · ${summary}`}>
          {icon}
          <span className="text-ink">{title}</span>
        </FoldHead>
      </summary>
      {/* zx_20261208_4 S6：段 = 第 1 层折叠；`FoldScope` 让子孙知道自己已在 depth=1，
          「超过两层一律改同级分区」的降级判据（`MAX_FOLD_DEPTH`）就靠这个数。 */}
      <FoldScope>
        <div className="px-4 pb-4 space-y-3">{children}</div>
      </FoldScope>
    </details>
  );
}

export default TaskStageSection;
