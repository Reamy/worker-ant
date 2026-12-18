/**
 * zx_20261213_3 S2「任务详情各状态核心信息一屏直达」——六态「关键几项」首屏卡组件。
 *
 * 只画 `lib/state-core-info.ts::buildStateCoreInfo` 的答案（页面算好事实、组件只摆），
 * 与 `FirstScreenBar` 收 `decideFirstScreen`、`StateMatrixCard` 收 `decideStateMatrix` 同一范式：
 * 「页面算好、组件只摆」。本组件只渲染**当前状态**列出的那几项（首屏只渲染该态清单，其余归段），
 * 不做 per-state 布局分叉（孙过庭·违而不犯——六态零条件分支，桶只作 `data-state-core-info` 标记）。
 *
 * 视觉纪律（承 §2 P2 / §3.3）：沿用墨与纸 token，零新增色/阴影/字体；复用与首屏条同一栅格
 * `grid-cols-[96px_1fr]` 与标签列宽；未采集值弱化为 `text-ink-mute`（只降墨，不成新色）。
 */
import type { ReactNode } from 'react';
import { buildStateCoreInfo, type CoreAction, type CoreInfoFacts, type CoreStateKey } from '../../lib/state-core-info';

/** 组件入参：页面算好 `stateKey`（六态键或 null）与 `facts`（值已是可读文本），组件只摆。 */
export interface StateCoreInfoProps {
  stateKey: CoreStateKey | null;
  facts: CoreInfoFacts;
  /** 状态徽标词——页面从既有 `statusView.label` 取（状态词表真源不在本组件）。 */
  statusLabel: string;
  /** 状态徽标色调类——页面从既有 `statusView.tone` 取（既有 token，零新增色；本卡唯一着色处）。 */
  statusToneClass: string;
  /**
   * zx_20261214_2 S2「项 → 动作」：页面把**既有动作的派发函数**传进来（`handleResume` / 锚点滚动），
   * 组件只把动作名回交给它再渲染一个可点入口——动作实现不在本组件，不新造第二套动作逻辑。
   * 缺省（未传）⇒ 「下一步」仍按纯文字渲染，与改造前逐字一致。
   */
  onCoreAction?: (action: CoreAction) => void;
}

export function StateCoreInfo({ stateKey, facts, statusLabel, statusToneClass, onCoreAction }: StateCoreInfoProps): ReactNode {
  if (!stateKey) return null;
  const fields = buildStateCoreInfo(stateKey, facts);
  if (fields.length === 0) return null;
  return (
    <div className="mb-3 bg-surface border border-line rounded-control px-4 py-2" data-state-core-info={stateKey}>
      <div className="flex items-center gap-2">
        <span data-state-core-badge className={`text-xs px-2 py-hair rounded-full font-medium ${statusToneClass}`}>
          {statusLabel}
        </span>
        <span className="text-micro text-ink-mute">此刻关键几项</span>
      </div>
      <div className="mt-1 space-y-0.5">
        {fields.map((field) => (
          <div key={field.key} data-state-core-field={field.key} className="grid grid-cols-[96px_1fr] gap-x-3 items-baseline">
            <span className="font-display text-mini leading-tight text-ink-mute whitespace-nowrap">{field.label}</span>
            <span className={`min-w-0 text-sub leading-tight line-clamp-2 break-words ${field.known ? 'text-ink' : 'text-ink-mute'}`}>
              {field.text}
              {/* zx_20261214_2 S2：「下一步」不再只是文字——挂上该态对应的**直达入口**（`data-action` 是其锚点）。
                  点击只把动作名回交页面 `onCoreAction`，由页面转调既有 `handleResume` / 锚点滚动，
                  本组件不做任何副作用；未传 `onCoreAction` 时整段不渲染（退为纯文字，行为与改造前一致）。
                  着色只用既有 token（`text-ink-soft`→hover `text-accent`），不新增色。 */}
              {field.action && onCoreAction ? (
                <button
                  type="button"
                  data-action={field.action.id}
                  onClick={() => onCoreAction(field.action!.id)}
                  title={`直达：${field.action.label}（复用本页既有动作）`}
                  className="ml-1 underline decoration-dotted text-micro text-ink-soft hover:text-accent align-baseline"
                >
                  {field.action.label} →
                </button>
              ) : null}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default StateCoreInfo;