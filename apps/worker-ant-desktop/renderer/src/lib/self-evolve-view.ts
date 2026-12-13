/**
 * zx_20261208_4 S4「自进化退役终态」：提案状态的展示词表。
 *
 * D-c-2 纪律（rr_zx_20260930）：状态词表只落 `lib/` 一处、页面里零处——
 *   故从 `pages/SelfEvolvePage.tsx` 下沉到本文件；页面只 import 引用、不本地定义。
 */
export const STATUS_LABEL: Record<string, string> = {
  pending: '待批',
  approved: '已批未生效',
  rejected: '已拒绝',
  applied: '已生效',
  unverified: '未验证',
  quarantined: '已隔离',
  rolled_back: '已回滚',
  retired: '已退役',
};
