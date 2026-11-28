/**
 * zx_20261128_3 P4（UI-7）：任务详情的四段「时间轴」导航。
 *
 * 结构目标（`_10` UI-7）：按「执行 → 等待 → 验收 → 收口」排成可跳转的段。
 * 本组件只做**页内跳转**（不新增状态、不改数据）；目标锚点由页面/组件提供：
 *   `stage-exec` / `stage-wait` / `stage-accept` / `stage-close`。
 */
import { Activity, Clock, ClipboardCheck, Flag } from 'lucide-react';

const STAGES = [
  { id: 'stage-exec', label: '执行', Icon: Activity },
  { id: 'stage-wait', label: '等待', Icon: Clock },
  { id: 'stage-accept', label: '验收', Icon: ClipboardCheck },
  { id: 'stage-close', label: '收口', Icon: Flag },
] as const;

export default function TaskStageNav() {
  return (
    <nav aria-label="任务阶段导航" className="mb-3 flex flex-wrap items-center gap-1.5 text-mini">
      <span className="text-ink-mute mr-1">阶段</span>
      {STAGES.map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          onClick={() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-1 text-ink-soft hover:border-accent/40 hover:text-accent"
        >
          <Icon className="w-3 h-3" aria-hidden="true" />
          {label}
        </button>
      ))}
    </nav>
  );
}
