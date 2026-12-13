import type { ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from './Button';
import { cx } from './cx';

/**
 * ErrorState「一处形状」—— 错态 = 发生了什么 + 影响什么 + 下一步。
 *
 * 纪律（zx_20261211_5 S4「下一步」文案规约）：
 *   · **读不到 ≠ 0**：错误绝不渲染成空态，`reason` 必须是真原因（接口/异常原文），不编。
 *   · 三段式：`title`（发生了什么）+ `reason`（真原因）+ `next`（影响什么 / 下一步做什么）。
 *     重试按钮只是「下一步」的一种；当重试不足以解决（缺权限、缺配置、数据本身不存在）时，
 *     用 `next` 说清用户该去做什么，而不是只给一个点了还会失败的「重试」。
 *   · 与 EmptyState / Skeleton 同位置、同尺寸、同语气（三态同形）。
 *   · 重试走统一 Button（secondary / sm），点击即禁用 + 转圈，按钮词保持「重试」不变
 *     （同一个词全局同一个词；「处理中…」留给真正会改世界的动作）。
 */
export interface ErrorStateProps {
  /** 错在哪件事上，默认「读取失败」 */
  title?: ReactNode;
  /** 真原因（来自接口/异常） */
  reason: ReactNode;
  /** 下一步：影响什么 + 用户该做什么（S4 新增；重试之外的第二条出路） */
  next?: ReactNode;
  onRetry?: () => void;
  retryLabel?: ReactNode;
  busy?: boolean;
  compact?: boolean;
  className?: string;
}

export function ErrorState({
  title = '读取失败',
  reason,
  next,
  onRetry,
  retryLabel = '重试',
  busy = false,
  compact = false,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      data-state="error"
      className={cx(
        'rounded-card border border-bad/20 bg-bad-soft',
        compact ? 'px-3 py-2.5' : 'px-4 py-3.5',
        className,
      )}
    >
      <p className="flex items-start gap-2 text-sm font-medium text-bad">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0">
          {title}
          <span className="font-normal text-ink-soft">：{reason}</span>
        </span>
      </p>
      {next && (
        <p className="mt-1.5 pl-6 text-xs leading-relaxed text-ink-soft">
          <span className="font-medium text-ink">下一步：</span>
          {next}
        </p>
      )}
      {onRetry && (
        <div className="mt-2.5 pl-6">
          <Button
            size="sm"
            variant="secondary"
            onClick={onRetry}
            loading={busy}
            loadingText={retryLabel}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            {retryLabel}
          </Button>
        </div>
      )}
    </div>
  );
}
