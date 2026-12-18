/**
 * zx_20261214_2 S2「降档显著徽标」——把已算好的 `modelDowngradeView` 结果**真渲染**到首屏。
 *
 * 病根（方案 §1.2 G1）：`modelDowngradeView`（zx_20261209_2 S2 造的口径真源）算出来了，
 *   但页面上唯一出现的地方是结论段「证据」区标题行里的一枚 chip——首屏（三问条 + 状态核心信息）
 *   看不见「我要的模型没跑成」。用户读到「做完了」才发现模型被换过。
 *
 * 治法：本组件只摆**页面算好的那个视图**（页面算、组件只摆，与 `FirstScreenBar` / `StateCoreInfo` 同范式）：
 *   · `view === null` ⇒ **不渲染任何东西**（正常指定 / applied=true / requested===actual 三种都不是降档，
 *     不拿空对象冒充「已记录」——这正是 `modelDowngradeView` 的同一判据，本组件不另立第二套判断）；
 *   · `view !== null` ⇒ 渲染带 `data-model-downgrade` 锚点的显著徽标，`label` 逐字取
 *     `modelDowngradeView().label`（当前为「指定模型未采用」），不在这里另拼措辞。
 *
 * 视觉纪律（方案 §3.3）：只用既有 warn 档 token（`border-warn/30` / `bg-warn-soft` / `text-warn`），
 * 零新增色、零新增字体/阴影；高度按一行 chip 计（≈24px），不把首屏挤走。
 */
import type { ReactNode } from 'react';
import type { ModelDowngradeView } from '../../../../src/main/core/model-selection.js';

export interface ModelDowngradeBadgeProps {
  /** 页面用 `modelDowngradeView(modelSelection)` 算好的视图；`null` = 本次不是降档（整块不渲染）。 */
  view: ModelDowngradeView | null;
}

export function ModelDowngradeBadge({ view }: ModelDowngradeBadgeProps): ReactNode {
  // 同一判据：`modelDowngradeView` 返回 null 的那些情形，这里一律不渲染（两侧标本都受这一行约束）。
  if (!view) return null;
  return (
    <div
      data-model-downgrade={`${view.requested}→${view.actual}`}
      title={view.title}
      className="mb-3 flex items-center gap-2 px-3 py-1 border border-warn/30 bg-warn-soft rounded-control text-mini text-warn"
    >
      <span aria-hidden="true">⚠</span>
      <span className="font-medium">{view.label}</span>
      <span className="min-w-0 truncate tnum">{view.requested} → {view.actual}</span>
    </div>
  );
}

export default ModelDowngradeBadge;
