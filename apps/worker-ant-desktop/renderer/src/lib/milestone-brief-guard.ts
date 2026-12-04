/**
 * zx_20261204_10 S2：里程碑「一键建实施任务」的**唯一拒绝判据**。
 *
 * 背景：`plan:milestoneBrief` 在方案没给可机检判据时返回 `acceptance=""`；旧实现用
 *   `brief.acceptance || undefined` 建单，于是建出来的任务没有验收标准（S1–S9 九单全中）。
 * 判据放在 renderer 纯函数里：hook 只消费，rr 可直接 import，不渲染 DOM、不连 IPC。
 */
export function implBriefRefusal(acceptance?: string | null): string {
  const text = String(acceptance ?? '').trim();
  if (text) return '';
  return '方案未给出可机检的完成判据：请先在方案 §三「完成判据」列补齐，或用「任务 → 新建任务」手写验收标准。';
}
