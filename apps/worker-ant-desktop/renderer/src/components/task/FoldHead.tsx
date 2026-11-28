/**
 * zx_20261128_1 §31（用户 2026-11-28 点名「三种折叠方式统一」）：
 * 任务详情页所有**可选折叠卡的标题行**共用这一个形状 ——
 *
 *     ▸/▾  [图标]  标题  （副标/计数）
 *
 * 统一前页面上并存三种：① `<details>` 原生三角 + `<h4>` + 图标（任务复盘）；
 * ② `<details>` 原生三角 + 纯文字（本次扬弃小结）；③ `<button>` 自绘箭头 + 图标（岗位注入）。
 * 现在一律走这里：原生三角由 `list-none`/`[&::-webkit-details-marker]:hidden` 关掉，
 * 自绘箭头用 `group-open:rotate-90` 随 `<details>` 展开态旋转（`<details>` 上须带 `group`）。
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
  children: ReactNode;
}

export function FoldHead({ open, children }: FoldHeadProps): ReactNode {
  return (
    <h4 className="font-medium text-sm flex items-center gap-1">
      <ChevronRight
        aria-hidden
        className={`w-4 h-4 text-ink-mute shrink-0 transition-transform${open === undefined ? ' group-open:rotate-90' : open ? ' rotate-90' : ''}`}
      />
      {children}
    </h4>
  );
}

/** `<details>` 形的折叠卡：`group` 供 `group-open:rotate-90` 用。 */
export const FOLD_DETAILS_CLASS = 'group bg-surface rounded-control border';
/** `<summary>` 统一形状：去掉浏览器原生三角，形状交给 `FoldHead`。 */
export const FOLD_SUMMARY_CLASS = 'px-4 py-3 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden';
