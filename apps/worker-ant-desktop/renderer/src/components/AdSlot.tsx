/**
 * zx_20261218_14 S3：**广告位挂载点**（`AppLayout` 只此一处渲染）。
 * 读 `useAdSlot` 的状态；无卡时返回 `null`（不占位、不改变任何布局）。
 */
import AdCard from './AdCard';
import { useAdSlot } from '../lib/useAdSlot';

export default function AdSlot() {
  const { card, open, close, mute } = useAdSlot();
  if (!card) return null;
  return <AdCard campaign={card.campaign} trigger={card.trigger} onOpen={open} onClose={close} onMute={mute} />;
}
