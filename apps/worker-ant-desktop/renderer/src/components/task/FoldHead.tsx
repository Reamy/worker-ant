/**
 * zx_20261128_1 §31（用户 2026-11-28 点名「三种折叠方式统一」）：
 * 任务详情页所有**可选折叠卡的标题行**共用这一个形状 ——
 *
 *     ▸/▾  [图标]  标题  （副标/计数）
 *
 * 统一前页面上并存三种：① `<details>` 原生三角 + `<h4>` + 图标（任务复盘）；
 * ② `<details>` 原生三角 + 纯文字（本次扬弃小结）；③ `<button>` 自绘箭头 + 图标（岗位注入）。
 * 现在一律走这里：原生三角由 `list-none`/`[&::-webkit-details-marker]:hidden` 关掉，
 * 自绘箭头用 `fold-arrow` + `index.css` 的 `details[open] > summary .fold-arrow` 随**本** `<details>` 展开态旋转。
 *
 * zx_20261207_2 S1（A3）：此前用裸 `group-open`——它是“任意祖先 `.group[open]`”的变体；
 *   `关联方案(规划)` 等内层折叠头嵌在默认展开的段 `<details class="group">` 里时，被外层
 *   `[open]` 命中而旋转成向下，实际却是折叠态。当时改命名 group 只隔离了“异名嵌套”。
 *
 * zx_20261207_4 S1（A3 续）：命名 group 解决不了**同名嵌套**——`zx_20261207_3` 引入的二级
 *   `TaskSubFold` 与一级段同用 `group/fold`，编译后选择器是 `:where(.group\/fold)[open] *`，
 *   仍会命中任意祖先后代（外层段默认展开 ⇒ 二级箭头恒亮）。故箭头改为按**本 details 的直接
 *   summary 子树**锚定（`details[open] > summary .fold-arrow`），嵌套互不影响。
 *
 * 标题内容**原样作为 children 传入**（图标 + 文案 + 灰色副标都由调用方写），
 * 这样搬来的文案一字不改，只统一"箭头从哪来、排在哪"。
 */
import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

export interface FoldHeadProps {
  /**
   * 只在 **`<button>` 形的折叠头**里传：当前是否展开（决定箭头是否旋转）。
   * `<details>` 形的折叠头不要传——展开态由 `group-open` 从 `<details>` 上取。
   */
  open?: boolean;
  /**
   * 是否画折叠箭头（默认画）。
   * `false` 用于**同级分区**（`TaskSubFold`）：分区不折叠，画个箭头就是在说假话
   * （李格尔「触觉 vs 视觉」：可点即看起来可点，不可点就别摆成可点）。
   */
  arrow?: boolean | undefined;
  /**
   * zx_20261208_4 S6「折叠标题即摘要」：紧跟标题的一行**关键值**（灰字、等宽数字）。
   * 为什么放在共用折叠头而不是各个调用方自己拼：判据 1 要求「每类卡片都带」——
   * 形状只在这里定义一次，各卡片只负责把「里面有几件、几件已验」这类**真实值**传进来。
   */
  summary?: string | undefined;
  children: ReactNode;
}

export function FoldHead({ open, arrow = true, summary, children }: FoldHeadProps): ReactNode {
  return (
    <h4 className="font-medium text-sm flex items-center gap-1">
      {arrow ? (
        <ChevronRight
          aria-hidden
          className={`w-4 h-4 text-ink-mute shrink-0 transition-transform${open === undefined ? ' fold-arrow' : open ? ' rotate-90' : ''}`}
        />
      ) : null}
      {children}
      {summary ? <span className="text-micro font-normal text-ink-mute tnum">{summary}</span> : null}
    </h4>
  );
}

/**
 * `<details>` 形的折叠卡。`group/fold` 仅作 fold 语义标记（保留既有类名与断言）；
 * 箭头旋转已改由 `index.css` 的直接子级选择器驱动（见上）。
 */
export const FOLD_DETAILS_CLASS = 'group/fold bg-surface rounded-control border';
/** `<summary>` 统一形状：去掉浏览器原生三角，形状交给 `FoldHead`。 */
export const FOLD_SUMMARY_CLASS = 'px-4 py-3 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden';
