/**
 * zx_20261127_2 B4「豁」：**人工「标记完成」前的收口护栏**（纯判据，零 electron）。
 *
 * 病根（真标本 `39827145`）：GUI 行内绿色 ✔ 直接 `task:updateStatus('completed')`，
 * 不写豁免；`goal_achieved=0` 与未达验收留在账上，父任务被 `children-gate` 的
 * `isUnmetCompleted` 挡住，用户却以为"已经完成了"。
 *
 * 边界：只回答"要不要先问人"；不替用户改判、不写账。`confirmUnmet:true` 表示人已确认，
 * 后续 `finalizeTaskByHuman` 仍按 `acceptance_check` 如实落 `acceptance_failed`。
 */
import { unwaivedFailedCriteria } from './acceptance-waiver.js';

export interface HumanCompleteGateResult {
  allow: boolean;
  code?: 'ACCEPTANCE_UNMET';
  failures: string[];
  message?: string;
}

/**
 * zx_20261214_1 B6（A1b）：人工「标记完成」前**要不要再跑一次验收判卷**。
 *
 * 病根（2026-12-14 真标本）：第一判返回未达 → 弹「仍要标记完成吗」→ 用户确认 →
 * 第二次 IPC 带 `confirmUnmet:true`，但旧实现只看 `verified !== true`，又在 gate 之前
 * 重跑整段验收（多等 29s + 双倍 token）。人已确认未达时，**复用刚落的账**，不再二次判卷。
 */
export function shouldRunAcceptanceBeforeHumanComplete(input: {
  criteria: string;
  verified: boolean;
  confirmUnmet?: boolean;
}): boolean {
  if (!String(input.criteria ?? '').trim()) return false;
  if (input.verified) return false;
  if (input.confirmUnmet === true) return false;
  return true;
}

export function humanCompleteGate(
  ctx: Record<string, unknown> | null | undefined,
  opts?: { confirmUnmet?: boolean },
): HumanCompleteGateResult {
  const failures = unwaivedFailedCriteria(ctx);
  if (failures.length === 0) return { allow: true, failures: [] };
  if (opts?.confirmUnmet === true) return { allow: true, failures };
  const shown = failures.slice(0, 5).map((c) => {
    const text = c || '（未命名判据）';
    return text.length > 120 ? `${text.slice(0, 120)}…` : text;
  });
  const more = failures.length > shown.length ? `（另 ${failures.length - shown.length} 条略）` : '';
  return {
    allow: false,
    code: 'ACCEPTANCE_UNMET',
    failures,
    message: `验收还有 ${failures.length} 条未达且未豁免：${shown.join('；')}${more}。`
      + '建议到任务详情「验收」块逐条「豁免并收口」；确认仍要完成请输入确认（父任务不会因此收口）。',
  };
}
