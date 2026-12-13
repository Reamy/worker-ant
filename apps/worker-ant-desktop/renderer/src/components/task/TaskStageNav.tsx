/**
 * 任务详情的段内导航（zx_20261128_3 P4 起；zx_20261206_2 §5 S2 改 5 枚 + 可达性）。
 *
 * 名实纪律（S2 H2，反例 2-1）：导航文字与段名**逐字一致**，段名是唯一真源 ——
 *   `动手 / 结论 / 过程 / 证据 / 收尾`。
 *   第 1 枚「动手」锚到 `stage-wait`：它是**动作条容器（不是段）**，回答首屏第三问
 *   「要不要你动手」（此前没有指向页内动作区的入口，点遍 4 枚回不到"现在该干嘛"）。
 *   其后 4 枚与四段一一对应：`stage-conclusion` / `stage-exec` / `stage-accept` / `stage-close`。
 *
 * 可达性（S2 I1，反例 2-4）：
 *   - `IntersectionObserver` 标出当前在视的段，按钮写 `aria-current="true"`（键盘/读屏知道"我在哪"）；
 *   - 点击后把焦点交给目标段容器（段容器带 `tabIndex={-1}`，见 `TaskStageSection` / `stage-wait`），
 *     焦点跟随跳转，而不是停在按钮上、让人自己摸位置。
 * 本组件仍只做**页内跳转**：不新增数据、不改任务状态。
 */
import { useEffect, useState } from 'react';
import { Activity, Archive, Check, Gauge, History, Target, Flag, Package as PackageIcon } from 'lucide-react';

/**
 * 导航项：id 为页面锚点（由页内 `TaskStageSection` / 动作条容器提供），
 * label 必须与段名**逐字**一致（段名固定四词：结论 / 过程 / 证据 / 收尾）。
 */
const STAGES = [
  { id: 'stage-budget', label: '预算', Icon: Gauge },
  { id: 'stage-wait', label: '动手', Icon: Activity },
  { id: 'stage-conclusion', label: '结论', Icon: Target },
  { id: 'stage-milestones', label: '里程碑', Icon: Flag },
  { id: 'stage-artifacts', label: '产出物', Icon: PackageIcon },
  { id: 'stage-exec', label: '过程', Icon: History },
  { id: 'stage-accept', label: '证据', Icon: Check },
  { id: 'stage-close', label: '收尾', Icon: Archive },
] as const;

export default function TaskStageNav() {
  // 当前在视的段（`aria-current` 的唯一取值来源）。初始 null＝尚未观测到，不谎报"当前段"。
  const [activeId, setActiveId] = useState<string | null>(null);

  // 页内跳转：滚到锚点，并把**焦点**交给目标容器（容器 `tabIndex={-1}`），键盘/读屏跟随焦点。
  const jumpTo = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    // 段容器（`<details>` 或动作条 `<div>`）不是天然可聚焦元素；`focus({preventScroll})` 不让滚动再跳一次。
    if (typeof (el as HTMLElement).focus === 'function') (el as HTMLElement).focus({ preventScroll: true });
    setActiveId(id);
  };

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const targets = STAGES.map((s) => document.getElementById(s.id)).filter((el): el is HTMLElement => el !== null);
    if (targets.length === 0) return;
    // 取"在视比例最大"的段为当前段；`rootMargin` 让视口上沿 15% 与下沿 55% 之间成为判定带
    // （标题条附近的段优先），避免两个段同时露一点时来回跳。
    const ratios = new Map<string, number>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) ratios.set((e.target as HTMLElement).id, e.isIntersecting ? e.intersectionRatio : 0);
        let best: string | null = null;
        let bestRatio = 0;
        for (const [id, ratio] of ratios) {
          if (ratio > bestRatio) {
            best = id;
            bestRatio = ratio;
          }
        }
        if (best) setActiveId(best);
      },
      { rootMargin: '-15% 0px -55% 0px', threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    for (const t of targets) io.observe(t);
    return () => io.disconnect();
  }, []);

  return (
    <nav aria-label="任务阶段导航" className="mb-3 flex flex-wrap items-center gap-2 text-mini">
      <span className="text-ink-mute mr-1">阶段</span>
      {STAGES.map(({ id, label, Icon }) => {
        const isCurrent = activeId === id;
        return (
          <button
            key={id}
            type="button"
            aria-current={isCurrent ? 'true' : undefined}
            onClick={() => jumpTo(id)}
            className={`inline-flex items-center gap-1 rounded-full border bg-surface px-2 py-1 ${isCurrent ? 'border-accent/40 text-accent' : 'border-line text-ink-soft hover:border-accent/40 hover:text-accent'}`}
          >
            <Icon className="w-3 h-3" aria-hidden="true" />
            {label}
          </button>
        );
      })}
    </nav>
  );
}
