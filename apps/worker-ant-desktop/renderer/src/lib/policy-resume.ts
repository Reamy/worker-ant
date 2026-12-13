/**
 * zx_20261205_3「停」：策略暂停后的**恢复判据**（纯函数，renderer 可直引）。
 *
 * 病根（S1 `661b4022`）：已用 3.06M / 上限 3M，用户点「恢复」会带着同一基线再跑一步、
 * 立刻再次暂停；界面既不说原因，也不给「先调上限」的出口。
 *
 * 语义：已用 ≥ 上限 ⇒ `blocked`，并给出一个**高于已用值**的建议上限；
 * 读不到已用/上限 ⇒ `null`（fail-open，不阻断普通恢复）。
 */
export interface PolicyResumeView {
  blocked: true;
  used: number;
  limit: number;
  ratio: number;
  suggestedLimit: number;
}

export function policyResumeView(
  used: number | undefined | null,
  limit: number | undefined | null,
): PolicyResumeView | null {
  const u = Number(used);
  const l = Number(limit);
  if (!Number.isFinite(u) || !Number.isFinite(l) || u <= 0 || l <= 0) return null;
  if (u < l) return null;
  // 至少 +1M，且为 10 万的整数倍；保证严格大于已用值，避免"调了上限仍立即再停"。
  const suggestedLimit = Math.max(
    l + 1_000_000,
    Math.ceil((u * 1.25) / 100_000) * 100_000,
  );
  return { blocked: true, used: u, limit: l, ratio: u / l, suggestedLimit };
}
