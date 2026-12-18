/**
 * zx_20261218_14 S3：**非侵入赞助卡**（右下角小卡，不挡操作、不抢焦点、只用既有 `@theme` token）。
 *
 * 约束（方案 §2.4 / §7）：
 *   · 纯文本：无图片、无远程脚本、无 `dangerouslySetInnerHTML`；
 *   · 明确标注「赞助」（`aria-label="赞助内容"`），一个 CTA、一个关闭（带可读 `aria-label`）；
 *   · 关闭与 CTA 同等可点；不写裸十六进制色；动画只有 opacity 且尊重 `prefers-reduced-motion`。
 */
import type { AdCampaign } from '../lib/ipc';

export interface AdCardProps {
  campaign: AdCampaign;
  trigger: 'idle' | 'long_task';
  onOpen: () => void;
  onClose: () => void;
  onMute: () => void;
}

export default function AdCard({ campaign, trigger, onOpen, onClose, onMute }: AdCardProps) {
  const contextLine = trigger === 'long_task' ? '后台任务运行中' : '工蚁已空闲';
  return (
    <aside
      role="complementary"
      aria-label="赞助内容"
      className="fixed bottom-4 right-4 z-30 w-[280px] max-w-[calc(100vw-2rem)] rounded-card border border-line bg-surface p-3 shadow-card text-left transition-opacity duration-200 motion-reduce:transition-none"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-micro tracking-wider text-ink-mute">{contextLine} · 赞助</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭赞助内容"
          title="关闭赞助内容"
          className="inline-flex h-7 w-7 items-center justify-center rounded-control text-ink-mute hover:text-ink hover:bg-paper transition-colors"
        >
          ✕
        </button>
      </div>
      <p className="mt-1 text-sm font-medium text-ink line-clamp-1">{campaign.title}</p>
      {campaign.body && <p className="mt-0.5 text-xs text-ink-soft line-clamp-2 break-words">{campaign.body}</p>}
      <div className="mt-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onOpen}
          className="rounded-control bg-accent px-3 py-1 text-xs font-medium text-paper hover:opacity-90 transition-opacity motion-reduce:transition-none"
        >
          {campaign.cta_label}
        </button>
        <button
          type="button"
          onClick={onMute}
          className="text-mini text-ink-mute hover:text-ink-soft underline underline-offset-2"
        >
          不再显示
        </button>
      </div>
    </aside>
  );
}
