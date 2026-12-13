import type { ReactNode } from 'react';
import { cx } from './cx';

/**
 * PageHeader「一处形状」—— 每页第一屏只此一个页头。
 *
 * 三段式（潘诺夫斯基：标题先回答「这是哪」，再回答「看什么」）：
 *   · eyebrow  眉题：所处域 / 位置（小号、字距拉开，用标题宋体）
 *   · title    标题：这一页叫什么（宋体 + 大字重，和正文明显分层）
 *   · claim    一句主张：**此刻是什么 + 凭什么**（必填，不准只写模块名；栏宽 ≤ 42em）
 *   · next     下一步：**此刻该做什么**（S4 新增；可选，一句话说清下一步点哪个）
 *
 * 纪律（zx_20261211_5 S4「下一步」文案规约）：
 *   · 页头主张 = 此刻是什么 + 凭什么 + 下一步，不准只写模块名。
 *   · 主行动至多一个（`primaryAction`）；其余动作一律 `actions`（secondary/ghost）。
 *   · 本组件只管排版与四至，不判据、不发请求。
 */
export interface PageHeaderProps {
  /** 眉题：这一页属于哪个域 */
  eyebrow?: ReactNode;
  /** 页标题 */
  title: ReactNode;
  /** 一句主张（必填）：此刻是什么、凭什么、下一步 */
  claim: ReactNode;
  /** 下一步（S4 新增）：此刻该做什么，一句话说清点哪个 */
  next?: ReactNode;
  /** 次行动：secondary / ghost，可多个 */
  actions?: ReactNode;
  /** 主行动：至多一个，调用方用 <Button variant="primary"> */
  primaryAction?: ReactNode;
  className?: string;
}

export function PageHeader({ eyebrow, title, claim, next, actions, primaryAction, className }: PageHeaderProps) {
  return (
    <header data-page-header className={cx('mb-5 flex items-start justify-between gap-3 sm:gap-4', className)}>
      <div className="min-w-0">
        {eyebrow && (
          <p className="font-display text-mini tracking-[0.18em] text-ink-mute">{eyebrow}</p>
        )}
        {/* zx_20261202_1 S5：任意值 22px 归到方案 §4.3.1 的 20 档（Tailwind 默认 text-xl），
            页标题仍是全页最大一号，不与正文小字 token 混台。 */}
        <h1 className="mt-1 font-display text-xl font-semibold leading-tight text-ink">{title}</h1>
        <p className="measure mt-1.5 text-sm leading-relaxed text-ink-soft">{claim}</p>
        {next && (
          <p className="measure mt-1 text-xs leading-relaxed text-ink-mute">
            <span className="font-medium text-ink-soft">下一步：</span>
            {next}
          </p>
        )}
      </div>
      {(actions || primaryAction) && (
        <div className="flex shrink-0 items-center gap-2 pt-1">
          {actions}
          {primaryAction}
        </div>
      )}
    </header>
  );
}
