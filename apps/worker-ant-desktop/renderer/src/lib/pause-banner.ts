/**
 * zx_20261113_2 M14——暂停横幅的**标题与下一步**（零依赖纯模块，renderer 可直引）。
 *
 * 病根（2026-11-13 真标本）：任务停在 `acceptance_failed`，横幅却只说「执行已挂起，可恢复继续」——
 *   用户看不到「1 条验收未达」，也不知道下一步是看验收块还是重跑。验收块在页面下方，横幅没指过去。
 *
 * 口径：`acceptance_failed` 必须报**未达条数/总条数**并指向验收块；`awaiting_input` 说在等回复；
 *   其余因由走 `pauseReasonLabel` 的人话名（空串则如实说「因未记录」，不编原因）。
 */
import { PAUSE_REASON_ACCEPTANCE_FAILED, PAUSE_REASON_AWAITING_INPUT, PAUSE_REASON_CHILDREN_UNMET, PAUSE_REASON_NO_OUTPUT, PAUSE_REASON_RELAY_TREE_EXPIRED, PAUSE_REASON_RUN_TIMEOUT, PAUSE_REASON_WAITING_BACKGROUND_JOB, pauseReasonLabel } from '../../../src/main/core/pause-reason.js';

/**
 * zx_20261120_2 M1「明」：横幅可选的「自动续跑」投影（`task:get.autoResume` 原样传入）。
 * 形状与 `core/auto-resume-view.ts` 的 `AutoResumeView` 相同——渲染层不直引 main 模块，故在此并列声明。
 */
export interface AutoResumeBannerView {
  due: boolean;
  reason: string;
  grants: number;
  limit: number;
  resumeBonus: number;
}

export function pausedBannerHeadline(input: {
  reason: string; reasonLabel?: string; failed?: number; total?: number; autoResume?: AutoResumeBannerView | null;
}): string {
  // 撞顶会自动续跑时，先说清"它会自己继续"——旧文案「可恢复继续」会让用户以为在等自己点。
  // `due=false` 或未传时逐字节回到下面的旧文案。
  if (input.autoResume?.due) {
    return `已暂停：撞步数上限，系统将自动续跑（第 ${input.autoResume.grants}/${input.autoResume.limit} 次）`;
  }
  if (input.reason === PAUSE_REASON_ACCEPTANCE_FAILED) {
    const failed = Math.max(0, Number(input.failed) || 0);
    const total = Math.max(0, Number(input.total) || 0);
    return `已暂停：验收未通过（${failed} 条未达 / 共 ${total} 条）`;
  }
  if (input.reason === PAUSE_REASON_AWAITING_INPUT) return '已暂停：等待你的回复';
  if (input.reason === PAUSE_REASON_RUN_TIMEOUT) return '已暂停：单轮执行超时（已保留进度）';
  if (input.reason === PAUSE_REASON_WAITING_BACKGROUND_JOB) return '已暂停：等待后台作业退出（会自动恢复）';
  if (input.reason === PAUSE_REASON_NO_OUTPUT) return '未达交付（无产出证据）';
  if (input.reason === PAUSE_REASON_CHILDREN_UNMET) return '已暂停：有子任务已完成但验收未达';
  const label = (input.reasonLabel ?? '').trim() || pauseReasonLabel(input.reason);
  return label ? `已暂停：${label}` : '已暂停（因未记录）';
}

export function pausedBannerHint(reason: string, autoResume?: AutoResumeBannerView | null): string {
  // due=true：明说「无需手动点」以及「手动点会接管、作废本次自动续跑」——把两条路的结果都摆出来。
  if (autoResume?.due) {
    return `无需手动点「恢复」；点「恢复」会作废本次自动续跑（接管）。本次将获 ${autoResume.resumeBonus} 步续额。`;
  }
  if (reason === PAUSE_REASON_ACCEPTANCE_FAILED) {
    // zx_20261124_3 批3「豁」：用户可以直接用聊天回复说「跳过」，这条也会落成 `acceptance_waiver` 账
    //   （与上方「验收标准核对」块的豁免按钮同一写口），不必非去找按钮。
    return '交付了但判卷未过——先看下方「验收标准核对」的未达理由，修完再「恢复」；确认无需返工可「标记完成」。你也可以直接回复「跳过」并说明理由。';
  }
  if (reason === PAUSE_REASON_AWAITING_INPUT) return '在等你回复/执行；回复后点「恢复」。';
  if (reason === PAUSE_REASON_RUN_TIMEOUT) {
    return '单轮执行时长上限已到——已保留本轮进度，不是 AI 引擎故障。点「恢复」按原目标继续；若反复到点，请拆成更小的任务，或在「设置 → 执行时限」调大单轮时限。';
  }
  if (reason === PAUSE_REASON_WAITING_BACKGROUND_JOB) {
    return '长命令已交给后台作业，本轮先让出。作业退出后会自动恢复；无需手动点「恢复」（手动点会提前接管）。具体命令/状态/jobId 见下方「后台作业」卡；leftover 表示进程组仍在跑，需在卡里停止或继续等。';
  }
  if (reason === PAUSE_REASON_NO_OUTPUT) {
    return '收口时未发现任何真实产出证据（无落盘成果、无交付物登记、无写入类工具调用）——已暂停而非标完成。若确有产出，请核验后「恢复」；若确认无需产出，可点「完成」。';
  }
  if (reason === PAUSE_REASON_CHILDREN_UNMET) {
    return '打开下方子任务详情，逐条豁免或补做后再点「恢复」；系统不会自动把“已完成但验收未达”静默收口。';
  }
  if (reason === PAUSE_REASON_RELAY_TREE_EXPIRED) {
    return '本次派单的任务树总时窗已用尽——已完成的部分产出保留；不会自动延长时间。如需继续，请由派活方重新发起，或在本机核实后手动恢复。';
  }
  return '执行已挂起，可恢复继续。';
}
