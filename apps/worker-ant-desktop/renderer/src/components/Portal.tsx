import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';

/**
 * zx_20261125_1 补「屏」：全屏/抽屉层挂到 document.body。
 * 病根：页面内容位于 `overflow-auto` 的 main 内，顶层通知条/Toast 又在其它 stacking context；
 *   只调 z-index 仍可能被内容容器的层级裁住/盖住。Portal 把浮层移到根节点，配合 z-[100] 才真正全屏。
 */
export default function Portal({ children }: { children: ReactNode }) {
  return createPortal(children, document.body);
}
