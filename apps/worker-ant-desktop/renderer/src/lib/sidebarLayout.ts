/**
 * zx_20261204_8 S2「左栏两态」——侧栏两态的**纯派生**（无 React、无 IPC，可被受控回归直接 import）。
 *
 * 为什么单独一个文件：方案 §三执行纪律要求「先加测试再改实现（`lib/` 纯函数优先，先红后绿）」。
 *   把「条目标题怎么拼」「文字节点显不显示」「aside 用哪套宽度」这类**可判定**的规则从 JSX 里抽出来，
 *   受控回归 `scripts/rr_zx_20261204_8_s2.ts` 就能**直接 import 真值**断言两态各 24 项可达，
 *   而不必渲染 DOM，也不必猜源码文本。
 *
 * 不变量（方案 §1.3）：
 *   · **入口数量在两种状态下恒等**——收起态只隐藏文字节点，**不删条目**（可达性天然满足）；
 *   · 名称补偿 = `title` 与 `aria-label` 同文，格式为「组名 · 条目名」，`label` 仍是唯一真源；
 *   · 状态真源与持久化**不在这里**——那是 `settingsStore.ts` 的单一 key（本文件只做表现派生）。
 */
import { NAV_GROUPS } from './navConfig';

/** 侧栏 `<nav>` 的稳定 id：切换按钮 `aria-controls` 指向它（键盘/读屏可达性的锚点）。 */
export const SIDEBAR_NAV_ID = 'app-sidebar-nav';

/** 侧栏一个条目在两态下的表现视图（一项对一 `NavLink`，收起态也不省条目）。 */
export interface SidebarItemView {
  /** 所属组名（「下达 / 旁观 / 验收 / 资源 / 我的」之一，来自 `NAV_GROUPS` 唯一真源）。 */
  group: string;
  /** 路由（`NavLink to`）。 */
  to: string;
  /** 条目名（`label` 逐字，唯一真源）。 */
  label: string;
  /** `title` 与 `aria-label` 的同文补偿：「组名 · 条目名」。 */
  name: string;
  /** 是否显示文字节点：展开 `true` / 收起 `false`——**只隐藏文字，不删条目**。 */
  showText: boolean;
}

/**
 * 「组名 · 条目名」——收起态的名称补偿（`title` + `aria-label` 共用这一份格式）。
 * 格式只在本函数一处生成：侧栏渲染与受控回归断言的是同一句话。
 */
export function sidebarItemName(groupLabel: string, itemLabel: string): string {
  return `${groupLabel} · ${itemLabel}`;
}

/**
 * 两态的条目视图（**顺序即导航顺序**，与 `NAV_GROUPS` 逐项对应）。
 * 收起/展开只改 `showText`，**条数恒等**（恒为 24）——这是「两态 24 项可达」的可判定锚。
 */
export function sidebarItemViews(collapsed: boolean): SidebarItemView[] {
  const out: SidebarItemView[] = [];
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      out.push({
        group: group.label,
        to: item.to,
        label: item.label,
        name: sidebarItemName(group.label, item.label),
        showText: !collapsed,
      });
    }
  }
  return out;
}

/** aside 的两套宽度：展开 `w-56`（原值不动）、收起 `w-14`（图标宽量级）。 */
export function sidebarAsideClass(collapsed: boolean): string {
  return collapsed ? 'w-14' : 'w-56';
}

/** 切换按钮的可读名（`aria-label` 与 `title` 同文）：收起态 = 「展开导航」，展开态 = 「收起导航」。 */
export function sidebarToggleLabel(collapsed: boolean): string {
  return collapsed ? '展开导航' : '收起导航';
}
