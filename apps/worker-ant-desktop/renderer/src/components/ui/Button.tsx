import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { cx } from './cx';

/**
 * Button「一处形状」—— 全局只有这一种按钮形。
 *
 * 语义（颜色只表达语义，页面不手写 bg-/text- 色值）：
 *   · primary   主行动（每屏至多一个）—— 主色墨蓝；
 *   · secondary 次行动 —— 白面 + 1px 线；
 *   · ghost     弱化动作（关闭、清空、行内轻操作）—— 无底无边；
 *   · danger    危险 / 不可逆 —— 朱砂，且只在这里出现。
 *
 * 异步纪律：`loading` 时立即禁用并改成「处理中…」，给即时反馈；成功与否由调用方按真实结果渲染。
 */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** 载入中的文案，默认「处理中…」 */
  loadingText?: ReactNode;
  /** 文字前的图标（可选；纯图标按钮请补 aria-label） */
  icon?: ReactNode;
  /**
   * 禁用原因（zx_20261211_5 S4：禁用必须说明为什么不能点）。
   * 传了 `disabled` 就应同时传 `disabledReason`——它同时进 `title` 与 `aria-describedby`，
   * 鼠标悬停与读屏都能读到「为什么不能点、要怎样才能点」。
   */
  disabledReason?: string;
}

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'border border-transparent bg-accent text-paper hover:bg-accent/90',
  secondary: 'border border-line-strong bg-surface text-ink hover:bg-paper',
  ghost: 'border border-transparent bg-transparent text-ink-soft hover:bg-paper hover:text-ink',
  danger: 'border border-transparent bg-cinnabar text-paper hover:bg-cinnabar/90',
};

const SIZE: Record<ButtonSize, string> = {
  sm: 'h-8 gap-1.5 px-3 text-xs',
  md: 'h-10 gap-2 px-4 text-sm',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    loadingText = '处理中…',
    icon,
    className,
    disabled,
    disabledReason,
    type = 'button',
    children,
    ...rest
  },
  ref,
) {
  // S4：禁用时把原因挂到 title（悬停可见）与 aria-describedby（读屏可读）。
  // 只在真禁用时生效；loading 由 aria-busy 表达，不重复说原因。
  const isDisabled = Boolean(disabled) || loading;
  const reasonId = disabledReason && disabled && !loading ? 'btn-disabled-reason' : undefined;
  return (
    <button
      ref={ref}
      type={type}
      disabled={isDisabled}
      title={disabled && !loading && disabledReason ? disabledReason : rest.title}
      aria-describedby={reasonId}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex select-none items-center justify-center whitespace-nowrap rounded-control font-medium',
        'transition-colors disabled:pointer-events-none disabled:opacity-50',
        SIZE[size],
        VARIANT[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : icon}
      {loading ? loadingText : children}
      {reasonId && (
        <span id={reasonId} className="sr-only">
          {disabledReason}
        </span>
      )}
    </button>
  );
});
