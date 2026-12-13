/**
 * zx_20261206_2 §5 S2（H4 / I2）：结论段段尾的**唯一**档案折叠组「档案 · 本次口径与上下文」。
 *
 * 为什么需要它（反例 2-3）：结论段此前把「需求理解卡 / 建议下一步 / 子任务目的」与
 * 「完成摘要 / 任务目标」**平铺同层**，档案与判断混在一起 —— 读者分不清"这是结论"还是"这是底账"。
 * 现在这三类**档案性**（回看用、判读时不必先看）内容收进**一个**默认折叠组；
 * 「完成摘要（TaskCompletionDigest）」与「任务目标（TaskGoalCard）」留在段内可见（判断先于底账）。
 *
 * 形状纪律（反例 2-5 / I2）：
 *   - 折叠头一律走 `FoldHead` + `FOLD_DETAILS_CLASS` / `FOLD_SUMMARY_CLASS`，
 *     页面里**不再有第二套自写 `<summary>` + 自转箭头**（`group-open:rotate-90` 只在 FoldHead 内出现一次）。
 *   - 零新增 token：色/字号/圆角/阴影全部沿用既有墨与纸；组内 `space-y-2`（8pt 档）。
 *
 * 内容由调用方作为 `children` 传入：本组件只负责"折起来的形状"，不替调用方决定摆哪些块。
 */
import type { ReactNode } from 'react';
import { FoldHead, FOLD_DETAILS_CLASS, FOLD_SUMMARY_CLASS } from './FoldHead';
import { FoldScope, MAX_FOLD_DEPTH, useFoldDepth } from './FoldScope';

export interface TaskArchiveFoldProps {
  /**
   * 关键值摘要（S6 判据 1「折叠标题即摘要」）：收起态标题后必须带一行，说明里面有什么。
   * 不传就用默认的「回看用，判断不必先看」——档案组的定性说明。
   */
  summary?: string | undefined;
  /** 档案组内容（需求理解卡 / 建议下一步 / 子任务目的等回看用块）。 */
  children: ReactNode;
}

const ARCHIVE_DEFAULT_SUMMARY = '（回看用，判断不必先看）';

/**
 * 结论段段尾单一档案折叠组（默认折叠）。
 * 不传 `count`：档案组不参与"段内并列块 ≤2"的计数，它就是那"一份底账"。
 *
 * S6 层级纪律：本组是**第 2 层**。若（不该发生的）出现时它已在第 2 层之下，
 * 自动降级为**同级分区**——内容照旧全在，只是不再套 `<details>`（判据 3「超过两层一律改同级分区」）。
 */
export function TaskArchiveFold({ summary, children }: TaskArchiveFoldProps): ReactNode {
  const depth = useFoldDepth();
  const summaryText = summary ?? ARCHIVE_DEFAULT_SUMMARY;
  if (depth >= MAX_FOLD_DEPTH) {
    return (
      <section className="rounded-control border bg-surface/60" aria-label="档案 · 本次口径与上下文（同级分区）">
        <div className="px-4 py-2 flex flex-wrap items-center gap-1 text-sm font-medium">
          <span className="text-ink">档案 · 本次口径与上下文</span>
          <span className="text-micro font-normal text-ink-mute">{summaryText}</span>
        </div>
        <div className="px-4 pb-4 space-y-2">{children}</div>
      </section>
    );
  }
  return (
    <details className={FOLD_DETAILS_CLASS}>
      <summary className={FOLD_SUMMARY_CLASS}>
        <FoldHead summary={summaryText}>
          <span className="text-ink">档案 · 本次口径与上下文</span>
        </FoldHead>
      </summary>
      <FoldScope>
        <div className="px-4 pb-4 space-y-2">{children}</div>
      </FoldScope>
    </details>
  );
}

export default TaskArchiveFold;
