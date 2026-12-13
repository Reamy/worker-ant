/**
 * zx_20261208_4 S6「折叠层级可控」——段内的**同级分区**（自 S6 起不再折叠）。
 *
 * 由来：zx_20261207_3 S1 曾把这里做成**二级折叠**（段 → 本组 → 组内卡片 = 三层），
 * 目的是让 `TaskStageSection` 的顶层子块回到 ≤7（米勒 7±2 的"先给粒度"）。
 * 但用户 2026-12-08 的实感是：**折叠省了空间，却增加了到达成本**——想看清某条证据要连点三下。
 *
 * S6 的这一刀（判据 3「层级上限 ≤2」）：
 *   · 本组件从 `<details>` 降为**同级分区**（`<section>` + 一行分区头），不再占一层折叠；
 *   · 段仍是第 1 层（`TaskStageSection` 的 `<details>`），组内的卡片回到第 2 层 ⇒ **全页最深两层**；
 *   · 子块数仍然 ≤7 的读法不变（在段头「N 块」里计数），**内容一个不少**（只改呈现方式）。
 *
 * 判据 1「折叠标题即摘要」：分区头永远带着一句 `hint` + 一行关键值 `summary`
 * （不传 `summary` 就按**真实子项数**派生「N 项」），一眼知道里面是什么。
 *
 * 与 `TaskArchiveFold` 的分工不变：那个是结论段唯一的"档案 · 本次口径与上下文"（仍是第 2 层折叠，
 * 因为结论段默认展开、档案是回看用，折起来更省首屏）；本组件是**通用**段内分组。
 */
import { Children, type ReactNode } from 'react';
import { Layers } from 'lucide-react';
import { FoldHead } from './FoldHead';
import { MAX_FOLD_DEPTH, useFoldDepth } from './FoldScope';

export interface TaskSubFoldProps {
  /** 分区名（如「执行明细」「收尾底账」）。 */
  title: string;
  /** 一句话说明这一组收的是什么（灰色小字，紧跟分区名后）。 */
  hint?: string;
  /** 关键值摘要——收起态也能一眼知道里面是什么（S6 判据 1）；空串/不传则按真实子项数派生「N 项」。 */
  summary?: string | undefined;
  children: ReactNode;
}

export function TaskSubFold({ title, hint, summary, children }: TaskSubFoldProps): ReactNode {
  const depth = useFoldDepth();
  // 关键值摘要：不传也给——用**真实子项数**派生（`Children.toArray` 会摊平数组并剔掉 null/boolean，
  // 条件渲染没渲染的块不计入），页面上因此不会出现「手工写的 N」与真实内容不符（L3 数字同源）。
  const count = Children.toArray(children).filter(Boolean).length;
  const summaryText = summary ?? (count > 0 ? `${count} 项` : '');
  return (
    <section
      className="rounded-control border bg-surface/60"
      aria-label={`${title}（同级分区）`}
      data-fold-partition={depth >= MAX_FOLD_DEPTH ? 'capped' : 'flat'}
    >
      <div className="px-4 py-2">
        {/* 复用共用折叠头（形状只有一份），但不画箭头：分区不可折叠，画箭头会在说假话。 */}
        <FoldHead arrow={false} summary={summaryText}>
          <Layers aria-hidden className="w-4 h-4 text-ink-mute shrink-0" />
          <span className="text-ink">{title}</span>
          {hint ? <span className="text-micro font-normal text-ink-mute">{hint}</span> : null}
        </FoldHead>
      </div>
      <div className="px-4 pb-4 space-y-2">{children}</div>
    </section>
  );
}

export default TaskSubFold;
