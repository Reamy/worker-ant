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
