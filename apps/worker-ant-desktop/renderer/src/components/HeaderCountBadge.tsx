/**
 * zx_20261128_3 P4b：顶部两个「红点」的**唯一画法**。
 *
 * 用户裁定（2026-11-28）：通知中心与「需处理」只统一样式，**计数口径各自独立**
 *   （通知=未读通知数；需处理=任务类+知识类待办数）——不把两个不同的数混成一个。
 * 样式与行为只此一处：尺寸/颜色/圆角/字号/99+ 截断/为 0 时不渲染。
 */

export default function HeaderCountBadge({ count, className, title }: { count: number; className?: string; title?: string }) {
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (n <= 0) return null;
  // ⚠ 不用 `cx`/twMerge：它把自定义字号 `text-micro` 误判成文字色，与 `text-paper` 冲突后丢掉颜色。
  // zx_20261211_5 S8：同一枚数字徽标在侧栏（AppLayout.tsx）里是 `min-w-[18px]`，此处原是 17px——
  // 同形状两处取值漂移 1px，统一到 18px（不改侧栏，故以本组件对齐侧栏取值）。仍是两档之一的全圆角丸。
  return (
    <span
      className={`min-w-[18px] h-4 px-1 rounded-full bg-cinnabar text-paper text-micro leading-4 font-medium text-center tnum${className ? ` ${className}` : ''}`}
      title={title ?? `${n} 件`}
    >
      {n > 99 ? '99+' : n}
    </span>
  );
}
