/**
 * S_final 旧断言重定向（zx_20261211_5）
 *
 * 背景：S7 把 IM 管理页从单文件 `pages/IMPage.tsx` 拆为「页面 + `components/im/*` 子区」
 * （ChannelList / ConversationPanel / ImZoneHeader / IntentAuditLedger / NotifyLedger /
 *   OutboxLedger / im-shared）。早期 rr 脚本仍按「一个 IMPage.tsx 就是整页」写断言，
 * 拆分后这些断言扫描面变空，于是假红。
 *
 * 处置（用户裁定 A）：只做**机械重定向**——读「IM 页源码」时把子区拼回去，
 * 让旧断言仍落在同一份页面源码上（只搬不改，不为了让绿灯而放宽判据）。
 */
import fs from 'node:fs';
import path from 'node:path';

const IM_DIR = path.resolve(
  __dirname,
  '../../apps/worker-ant-desktop/renderer/src/components/im',
);

/** 返回 IM 页子区（components/im/*.ts(x)）源码拼接串；目录不存在时返回空串。 */
export function imSubareasText(): string {
  let extra = '';
  try {
    const names = fs
      .readdirSync(IM_DIR)
      .filter((f) => /\.(tsx|ts)$/.test(f))
      .sort();
    for (const f of names) {
      extra += '\n' + fs.readFileSync(path.join(IM_DIR, f), 'utf-8');
    }
  } catch {
    /* 子区目录不存在时退回原文件（保持旧行为） */
  }
  return extra;
}

/** 把一段「IMPage.tsx 原文」补成「页面 + 子区」。 */
export function withImSubareas(imPageText: string): string {
  return imPageText + imSubareasText();
}
