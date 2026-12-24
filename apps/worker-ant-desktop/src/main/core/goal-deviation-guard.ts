/**
 * zx_20261221_1 S2（M-02）：「目标偏离判定在**调研期误报**」的两条纯判据 + 终局提醒文案。
 *
 * 病根（真标本 9b198186 · `plans/improve/zx_20261221_1.md` §1.1 G2）：
 *   方案/文档/分析类任务在「尚无产物写入的调研期」天然满足不了既有 `goalDeviationExempt`
 *   （它只在「近 5 次工具含写类写入 ∨ 已有真产出物」时为真）⇒ 判定器一句「最近进展未涉及产出文档」
 *   就写 `[目标偏离提醒]` + `abort('goal_deviation_restart')` → 软重启，消耗 `goal_deviation_restarts`
 *   1/2 额度（35/60 步被打断，只剩 25 步）+ 一次重新选型/预读。
 *
 * 治法（两条判据都做成**零 electron / 零 DB** 的纯函数，rr 可直跑真实现）：
 *   · `researchPhaseDeviationExempt` —— **调研期豁免**：方案/文档/分析/调研四类形态 × 尚无实产物
 *     × 近期无写类工具 × 仍在步数上限内；命中则「不 abort、不自增、不写提醒」（静默忽略，步数仍受 max_steps 约束）。
 *   · `goalDeviationSoftRestartAllowed` —— **终局保护**：只有 `deviated ∧ ¬exempt ∧ 剩余步数 > 5 ∧ restarts < cap`
 *     才允许软重启；剩余步数 ≤ 5 时「只提醒不 abort」（到上限仍由调用侧恒发 abort 交人工——既有不变量不动）。
 *
 * ⚠ 不改 `GOAL_DEVIATION_MAX_RESTARTS` 与 `goalDeviationCapReached` 的语义（同源直调，不另抄上限）。
 */

import { hasArtifactWrite } from './readonly-evidence.js';
import { goalDeviationCapReached } from './task-accounting.js';

/** 调研期豁免的对象形态：文档/方案（document）、数据分析（analysis）、技术调研（research）。 */
export const RESEARCH_PHASE_ARCHETYPES: readonly string[] = ['document', 'analysis', 'research'];

/** 终局保护线：剩余步数 ≤ 此值时「只提醒、不软重启」（不再烧重启额度）。 */
export const GOAL_DEVIATION_FINAL_REMAINING_STEPS = 5;

/**
 * **调研期豁免**（纯函数）：`archetype ∈ {document, analysis, research}` ∧ 无实产物 ∧
 * 近期无写类工具 ∧ `stepCount < maxSteps` ⇒ true。
 *
 * - 「无实产物」= `hasRealDeliverable=false`（产出物此刻不在磁盘上，也没登记过在的）；
 * - 「近期无写类工具」= 近 5 次工具调用名里无 `ARTIFACT_WRITE_TOOLS`（与既有写豁免同源，不抄第二份名单）；
 * - `stepCount < maxSteps`：豁免只在「未到上限」时成立 —— 步数仍受 `max_steps` 约束，不是无限空转。
 *
 * ⚠ 这是「免于误报软重启」的判据，不是「放宽偏离检测」：一旦已有产物/已写入/非调研形态，
 *   立即回落既有判定（反例由 rr 钉住）。
 */
export function researchPhaseDeviationExempt(input: {
  archetype: string;
  hasRealDeliverable: boolean;
  recentToolNames: readonly string[];
  stepCount: number;
  maxSteps: number;
}): boolean {
  if (!RESEARCH_PHASE_ARCHETYPES.includes(String(input.archetype || ''))) return false;
  if (input.hasRealDeliverable) return false;
  if (hasArtifactWrite(input.recentToolNames)) return false;
  if (!(Number(input.stepCount) < Number(input.maxSteps))) return false;
  return true;
}

/** 剩余步数（`maxSteps - stepCount`，下限 0；脏值按 0 不编）。 */
export function goalDeviationRemainingSteps(stepCount: unknown, maxSteps: unknown): number {
  const s = Number(stepCount);
  const m = Number(maxSteps);
  if (!Number.isFinite(s) || !Number.isFinite(m)) return 0;
  return Math.max(0, Math.floor(m) - Math.floor(s));
}

/**
 * **软重启是否允许**（纯函数）：`deviated ∧ ¬exempt ∧ 剩余步数 > 5 ∧ restarts < cap`。
 *
 * 返回 false 的三种情形各有其理：
 *   · 未免且已到终局（剩余 ≤ 5）⇒ 只写提醒、不 abort（本函数 false，调用侧仍写提醒行）；
 *   · `restarts` 已达上限（`goalDeviationCapReached`，与上限常量同源）⇒ 不允许「再自增」；
 *     ⚠ 注意：**到上限时调用侧仍恒发 abort 交人工**（既有不变量：不押在 8 个恢复入口的完整性上）——
 *     本判据只答「这次算不算一次可用的软重启」，不答「要不要 abort」。
 *   · 未偏离 / 已豁免 ⇒ 当然不重启。
 */
export function goalDeviationSoftRestartAllowed(input: {
  deviated: boolean;
  exempt: boolean;
  stepCount: number;
  maxSteps: number;
  restarts: number;
}): boolean {
  if (!input.deviated) return false;
  if (input.exempt) return false;
  if (goalDeviationRemainingSteps(input.stepCount, input.maxSteps) <= GOAL_DEVIATION_FINAL_REMAINING_STEPS) return false;
  if (goalDeviationCapReached(input.restarts)) return false;
  return true;
}

/**
 * 终局提醒的尾注（纯函数）：进入「剩余步数 ≤ 5」的只提醒分支时附在 `[目标偏离提醒]` 行尾，
 * 让会话里读得出「这次为什么没重启」。非终局返回空串（提醒文案逐字不变）。
 */
export function goalDeviationFinalPhaseSuffix(finalPhaseOnly: boolean): string {
  return finalPhaseOnly
    ? `（已进入收尾阶段：剩余步数 ≤ ${GOAL_DEVIATION_FINAL_REMAINING_STEPS}，只提醒、不再重启）`
    : '';
}
