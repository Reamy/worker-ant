/**
 * zx_20261128_1 §14 第 2 步：验收态派生视图 `useAcceptanceView`。
 *
 * 三个输入（`ctx` / `snapshotActive` / `archivedSnap`）全部由调用方传入，hook 内**零 state**；
 * 表达式与原有注释**原样搬自** `TaskDetailPage.tsx`，不改逻辑。
 * 返回键名与页面原本的局部名逐个相同 ⇒ 解构后下游 JSX 零改动。
 */
import { acceptanceAcceptedByUser, type AcceptanceCheckLike } from '../../../src/main/core/acceptance-check.js';

export interface AcceptanceViewInputs {
  ctx: Record<string, unknown> | null;
  snapshotActive: boolean;
  archivedSnap: { acceptance_check?: AcceptanceCheckLike } | null;
}

export interface AcceptanceView {
  acceptanceCheck: AcceptanceCheckLike | undefined;
  acceptanceFromSnapshot: boolean;
  acceptanceVisible: boolean;
  waiverByCriterion: Map<string, { criterion?: string; reason?: string }>;
  acceptanceWaivedCount: number;
  acceptanceFailed: boolean;
  /** zx_20261221_2 B8（M-28）：用户已明确接受本轮验收（未判成/已判未达）⇒ 读侧不误报失败。 */
  acceptanceUserAccepted: boolean;
}

export function useAcceptanceView(i: AcceptanceViewInputs): AcceptanceView {
  const { ctx, snapshotActive, archivedSnap } = i;
  // zx_20261105_1 M3: 归档态优先读快照里的验收账（现账已清），并在标题注明「归档时快照」。
  const liveAcceptanceCheck = ctx?.acceptance_check as AcceptanceCheckLike | undefined;
  const acceptanceCheck = (snapshotActive && archivedSnap?.acceptance_check)
    ? archivedSnap.acceptance_check
    : liveAcceptanceCheck;
  const acceptanceFromSnapshot = !!(snapshotActive && archivedSnap?.acceptance_check);
  // 有无可展示的验收账——两处（验收块 / 归档无账提示）共用同一判据，避免"块没渲染、提示也没渲染"的空白。
  const acceptanceVisible = !!acceptanceCheck && ((acceptanceCheck.criteria_total ?? 0) > 0 || acceptanceCheck.verified === false);
  // zx_20261118_2 M5：用户逐条豁免的清单与理由（写口 `task:waiveAcceptance`，落 ctx.acceptance_waiver）。
  //   「未达」计数只数**未被豁免**的条目；已豁免项单独显示，不并入红字。
  const acceptanceWaivers = (() => {
    const raw = (ctx as { acceptance_waiver?: { items?: Array<{ criterion?: string; reason?: string }> } })?.acceptance_waiver;
    return Array.isArray(raw?.items)
      ? raw!.items!.filter((x): x is { criterion: string; reason?: string } => !!x && typeof x.criterion === 'string')
      : [];
  })();
  const waiverByCriterion = new Map(acceptanceWaivers.map((w) => [String(w.criterion).trim(), w]));
  const acceptanceWaivedCount = (acceptanceCheck?.failed ?? []).filter((f) => (f as { waived?: boolean }).waived === true).length;
  // zx_20260916 M1：只有"已核验且确有未达项"才算验收未通过（`verified !== false` 且 `failed` 非空）。
  // zx_20261221_2 B8（M-28）：用户已明确接受（completion_override）⇒ 不误报 acceptanceFailed；
  //   并暴露 acceptanceUserAccepted 供展示层如实标注。
  const acceptanceUserAccepted = acceptanceAcceptedByUser((ctx as { completion_override?: unknown } | null)?.completion_override);
  const acceptanceFailed = !acceptanceUserAccepted && !!acceptanceCheck && acceptanceCheck.verified !== false && (acceptanceCheck.failed ?? []).some((f) => (f as { waived?: boolean }).waived !== true);
  return { acceptanceCheck, acceptanceFromSnapshot, acceptanceVisible, waiverByCriterion, acceptanceWaivedCount, acceptanceFailed, acceptanceUserAccepted };
}
