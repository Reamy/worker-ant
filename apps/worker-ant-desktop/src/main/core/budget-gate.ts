import { BUDGET_HARD_PAUSE_RATIO_DEFAULT, BUDGET_HARD_PAUSE_RATIO_MAX } from './settings-keys.js';
/**
 * zx_20261205_3「真·停」：策略硬闸的**门值选择**——一处真源。
 *
 * 病根（S1 `661b4022`）：`zx_20261205_2` 把 token 记成真累计后，`exec-step` 仍把
 * `totalTokensUsed`（真值 3.06M）直接喂给 `evaluateBudgetPolicies`，而同一任务的
 * band/预算闸按 `legacy*`（134K）判。迁移宽限只覆盖了 band，没覆盖策略 ⇒ S1 在任务
 * 预算 76.6% 处被 3M 策略硬停，band 4/5 的体面收尾没机会触发。
 *
 * 语义（与 `zx_20261205_2` A5 同向）：
 *   · `tokenGateOnReal=false`：**所有**硬闸（band + 策略）都按 legacy 判；真值只用于展示/账单，
 *     真值已超而门值未超时写一条迁移告警，提醒用户复核预算后再切真实硬闸。
 *   · `tokenGateOnReal=true`：统一按真值判。
 *
 * 本模块零依赖、纯函数，供 exec-step 与受控回归直跑。
 */
export interface BudgetGateInput {
  totalTokens: number;
  totalCost: number;
  legacyTokens: number;
  legacyCost: number;
  tokenGateOnReal: boolean;
}

export interface BudgetGateMetrics {
  taskTokens: number;
  taskCost: number;
}

/** 策略/band 共用的门值：未切真值时一律 legacy，切了才用真值。 */
export function selectBudgetGateMetrics(input: BudgetGateInput): BudgetGateMetrics {
  if (input.tokenGateOnReal) {
    return { taskTokens: input.totalTokens, taskCost: input.totalCost };
  }
  return { taskTokens: input.legacyTokens, taskCost: input.legacyCost };
}

/** 是否需要写「真值已超、门值未超」的迁移告警（只在旧口径闸 + 真值触发时写）。 */
export function shouldWarnBudgetMigration(input: {
  tokenGateOnReal: boolean;
  realTriggered: boolean;
  gateTriggered: boolean;
}): boolean {
  return !input.tokenGateOnReal && input.realTriggered && !input.gateTriggered;
}

/**
 * zx_20261205_3 A1 补：**费用侧**的迁移告警。
 *
 * 病根（S2 `23b08224`）：真实费用 ¥2.4988 / 项目上限 ¥2（125%），但
 * `token_gate_on_real_usage=false` 时费用闸按 legacy（10.4%）判 ⇒ 没有硬停；
 * 而 A1 的 `[预算迁移]` 只看了 token 阈值（30.6% < 3M），费用超支**无人告知**。
 *
 * 判据：旧口径 + 费用闸启用 + 有正上限 + 真实费用已达/超上限 ⇒ 写一条费用迁移告警（不硬停）。
 */
export function shouldWarnCostMigration(input: {
  tokenGateOnReal: boolean;
  costGateActive: boolean;
  costUsed: number;
  maxCost: number;
}): boolean {
  return !input.tokenGateOnReal
    && input.costGateActive
    && Number.isFinite(input.maxCost) && input.maxCost > 0
    && Number.isFinite(input.costUsed) && input.costUsed >= input.maxCost;
}

/** zx_20261210_2 S5：预算硬闸倍数的归一（空/非法/越界 ⇒ 缺省 2；0 合法=关闭）。 */
export function resolveBudgetHardPauseRatio(raw: unknown): number {
  const s = raw == null ? '' : String(raw).trim();
  if (s === '') return BUDGET_HARD_PAUSE_RATIO_DEFAULT;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > BUDGET_HARD_PAUSE_RATIO_MAX) return BUDGET_HARD_PAUSE_RATIO_DEFAULT;
  return n;
}

/** 是否触发预算硬暂停（token/费用取严后的 ratio 对阈值）。0=关；阈值/比值非有限数 ⇒ 不触发。 */
export function shouldHardPauseBudget(overRatio: number, rawSetting: unknown): { pause: boolean; threshold: number } {
  const threshold = resolveBudgetHardPauseRatio(rawSetting);
  const r = Number(overRatio);
  return { pause: threshold > 0 && Number.isFinite(r) && r >= threshold, threshold };
}
