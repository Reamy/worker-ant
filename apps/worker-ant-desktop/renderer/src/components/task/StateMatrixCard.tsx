/**
 * zx_20261209_1 S1「任务详情五状态卡」——五状态**共用**一个组件（方案 §5 S1，孙过庭·违而不犯、和而不同）。
 *
 * 同构异彩：五状态共用同一栅格（承首屏条 `grid-cols-[96px_1fr]` 与标签列宽），差异只走
 * tone（当前状态徽标的色调类，由页面从既有 `statusView.tone` 取——**组件零硬编码颜色**）
 * 与字段集（由 main 纯函数 `core/state-matrix.ts::decideStateMatrix` 的答案给出——
 * **组件零自拼状态文案**，label 与句式词表全在 main 一处真源）。
 *
 * 四条红线（方案 §5 S1，逐条可机检）：
 *   ① 字段数 ≤7（米勒 7±2）：`MAX_FIELDS_PER_STATE = 7` 在本文件导出；模块加载即断言
 *      `STATE_FIELD_KEYS` 每桶 ≤ 上限——词表若被改超，此处抛错回炉（宁红勿瞒）。
 *   ② 文案一处真源（维特根斯坦）：本组件不写任何状态字段文案常量，只摆 main 词表的答案；
 *      状态徽标的词也由页面从既有 `statusView.label` 传入，不自建第二份状态词表。
 *   ③ 视觉零新增（贡布里希）：全卡沿用墨与纸 token，**唯一着色处＝当前状态徽标**
 *      （承「同屏 accent ≤1」——徽标色只走既有 status tone，不用 accent 档）；未采集值弱化为
 *      `text-ink-mute`，只降墨不成新色。
 *   ④ 不做 per-state 布局分叉（孙过庭）：五状态零条件分支、零 per-state JSX——桶只作
 *      `data-state-matrix` 标记与 `null` 判定（状态不认识 ⇒ 整卡不渲染，不猜）。
 *
 * 组件只摆不判：入参 `view` 是页面调 `decideStateMatrix` 的答案（页面算好事实喂纯函数，
 * 与 `FirstScreenBar` 收 `decideFirstScreen` 答案同一范式——「页面算好、组件只摆」）。
 */
import type { ReactNode } from 'react';
import { STATE_FIELD_KEYS, type StateMatrixView } from '../../../../src/main/core/state-matrix.js';

/** 状态卡每状态字段数硬上限（米勒 7±2；首屏三问 3 + 三实 4 已到边界，状态卡只补不重）。 */
export const MAX_FIELDS_PER_STATE = 7;

/**
 * 五状态字段数组长度 ≤ 上限的硬断言（验收判据 2 的机检落点）。
 * 字段集在 main 的 `STATE_FIELD_KEYS`（渲染输出恒 ⊆ 该表——条件字段不满足时少、不会多），
 * 故锁住词表即锁住渲染；超限＝词表被人改超，模块加载即抛错——不静默截断、不悄悄超载。
 */
function assertFieldCap(): void {
  const entries = Object.entries(STATE_FIELD_KEYS) as Array<[string, readonly string[]]>;
  for (const [bucket, keys] of entries) {
    if (keys.length > MAX_FIELDS_PER_STATE) {
      throw new Error(
        `StateMatrixCard: state-matrix bucket "${bucket}" has ${keys.length} fields, exceeds MAX_FIELDS_PER_STATE (${MAX_FIELDS_PER_STATE})`,
      );
    }
  }
}
assertFieldCap();

export interface StateMatrixCardProps {
  /** `decideStateMatrix` 的答案（页面算好，组件只摆）；`null`（状态不认识）⇒ 整卡不渲染，不猜。 */
  view: StateMatrixView | null;
  /** 状态徽标词——页面从既有 `statusView.label` 取（状态词表真源不在本组件，不自拼）。 */
  statusLabel: string;
  /** 状态徽标色调类——页面从既有 `statusView.tone` 取（既有 token，零新增色；全卡唯一着色处）。 */
  statusToneClass: string;
}

export function StateMatrixCard({ view, statusLabel, statusToneClass }: StateMatrixCardProps): ReactNode {
  if (!view || view.fields.length === 0) return null;
  return (
    <div className="mb-3 bg-surface border border-line rounded-control px-4 py-2" data-state-matrix={view.bucket}>
      {/* 当前状态徽标：全卡唯一着色处（色类由页面传入，承既有 status tone）；词同源 statusView.label。 */}
      <div className="flex items-center gap-2">
        <span data-state-matrix-badge className={`text-xs px-2 py-hair rounded-full font-medium ${statusToneClass}`}>
          {statusLabel}
        </span>
      </div>
      {/* 字段行：与首屏条同一栅格（grid-cols-[96px_1fr]）与标签列宽——差异只走字段集，不走布局。 */}
      <div className="mt-1 space-y-0.5">
        {view.fields.map((field) => (
          <div
            key={field.key}
            data-state-matrix-field={field.key}
            className="grid grid-cols-[96px_1fr] gap-x-3 items-baseline"
          >
            <span className="font-display text-mini leading-tight text-ink-mute whitespace-nowrap">{field.label}</span>
            <span
              className={`min-w-0 text-sub leading-tight line-clamp-2 break-words ${field.known ? 'text-ink' : 'text-ink-mute'}`}
            >
              {field.text}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default StateMatrixCard;
