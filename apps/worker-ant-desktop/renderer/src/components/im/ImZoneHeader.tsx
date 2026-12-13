/**
 * IM 子区页头（S7「一屏一事」）
 *
 * 四个子区（渠道 / 会话 / 出站 / 通知账）各自带一个标准 `PageHeader`：
 *   · eyebrow —— 固定「协作」，与页面级页头同一层级语义；
 *   · title   —— 子区名（渠道 / 会话 / 出站 / 通知账）；
 *   · claim   —— 一句主张：**此刻是什么 + 凭什么**（S4 文案规约，不准只写模块名）；
 *   · next    —— 下一步（可选，一句话说清「接下来该做什么」）；
 *   · actions —— 子区自己的次级动作（主行动至多一个，走 `primaryAction`）。
 *
 * 为什么单独抽一层：四个子区页头结构一致，抽成一处可保证文案规约（主张 + 下一步）
 * 在四个子区**同一口径**落地，避免各写各的又漂回「只写模块名」。
 */
import type { ReactNode } from 'react';
import { PageHeader } from '../ui';

export interface ImZoneHeaderProps {
  /** 子区名（渠道 / 会话 / 出站 / 通知账） */
  title: string;
  /** 一句主张：此刻是什么 + 凭什么（必填） */
  claim: ReactNode;
  /** 下一步（可选）：一句话说清接下来该做什么 */
  next?: ReactNode;
  /** 次级动作（可选） */
  actions?: ReactNode;
  /** 主行动（可选，至多一个） */
  primaryAction?: ReactNode;
}

export function ImZoneHeader({ title, claim, next, actions, primaryAction }: ImZoneHeaderProps) {
  return (
    <PageHeader
      eyebrow="协作"
      title={title}
      claim={claim}
      next={next}
      actions={actions}
      primaryAction={primaryAction}
      className="mb-4"
    />
  );
}
