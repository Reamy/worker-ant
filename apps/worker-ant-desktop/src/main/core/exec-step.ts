/**
 * zx_20260929 M9（重构·只动形不动义）: `executeTask` 的**步回调**——`streamText({ onStepFinish })` 的箭头体，整段外移。
 *
 * 搬迁来源：`core/agent-executor.ts` 的 `onStepFinish: async (event) => { … }`（原 `:2132`–`:2728`），**逐字搬运**。
 *   唯一的机械改写：段内对 `executeTask` 的 53 个绑定统一前置 `d.`（原名与 `d.<名>` 一一对应）。
 *   改名按**符号身份**作（`checker.getSymbolAtLocation`），不按字面——同名的全局名（`Array`/`Math`）、
 *   属性名、局部名一概不受影响（实测同名不同符号冲突 0 处）。
 *
 * 为什么单独成模块：这段回调占 `executeTask` 约三分之一，且是**每步都走一遍**的热路径。它对外层
 *   没有"工作变量"式的依赖——唯一的局部量（`ctxJson`/`stepTokens`/`toolCalls` 等）都在段内自声明；
 *   对外的通道全在 53 个既有绑定上。
 *
 * ⚠ 接口成员**刻意用访问器**（`get`/`set`），**不用值快照**：本段对其中 23 个绑定是**写回**语义
 *   （`d.stepCount++`、`d.degradationLevel = …`、`d.loopRun = …`）。值快照会把每步的计数/水位/降级档
 *   丢在模块内层，执行体此后读到的还是旧值——**静默的行为改变**。访问器让读写仍是**同一处绑定**，
 *   语义与搬迁前逐字相同。只读的其余成员只给 `get`：**写不进去由类型层拦下**（比注释可靠）。
 *
 * ⚠ 运行时 `import` 回 `./agent-executor.js`（上述诸函数的真源**仍在执行体一处**，此处**未复制第二份**）——
 *   与 `exec-claim` / `exec-close` / `exec-budget` / `exec-context` / `exec-finalize` 同形：这些绑定
 *   只在函数体内读，不在模块顶层求值 ⇒ ESM 循环引用不触发 TDZ。
 *   跨文件的（`eventBus`/`pauseTask`/…）一律从**各自真源模块**取，不经执行体转手。
 *
 * ⚠ 本模块**运行时**在 `streamText` 的每步被调用；rr 回归无模型 ⇒ 跑不到这里。等价性由三条静态证据兜：
 *   ① 搬迁前后**归一化逐字节相等**（去 `d.` + 统一缩进后 diff 为空）；
 *   ② `tsc --strict` ——漏改一个名字即 "Cannot find name"，写错的成员即类型不匹配；
 *   ③ `tsup` + 全量 rr 无回归（覆盖所有**从执行体读这段**的静态判据）。
 */
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { eventBus } from './event-bus.js';
import { toolRegistry, SHELL_EXPLORE_QUOTA_KEY, deriveShellExploreQuota, type ExploreQuotaLedger } from './tool-registry.js';
import { costGateReasonOf } from './exec-budget.js';
import { stepCapRemainingText, quotaKeyOfTask, resolveConcludeReadOnlySteps, shouldInjectConcludeHint, buildConcludeHintText, buildConcludeHintEscalation } from './step-budget.js';
// zx_20261127_4 B3-b：新代码直连新模块（不经执行体转手，见 agent-executor 的搬迁注记）。
import { isExplicitSingleFileRead } from './exec-strategy.js';
import { isHardCapGitClosingCommand, isStepCapClosingCommand } from './tool-guards.js';
import { pauseTask } from './pause-task.js';
import { BUDGET_HARD_PAUSE_RATIO_KEY, CONCLUDE_READONLY_STEPS_SETTING_KEY } from './settings-keys.js';
import { PAUSE_REASON_NO_PROGRESS, PAUSE_REASON_POLICY_PAUSED, PAUSE_REASON_TOOL_LOOP } from './pause-reason.js';
// zx_20261108_1 B5：预算策略在**执行中**按真实累计评估（成本条件此前只在 `taskTokens: 0` 处评 ⇒ 永不触发）。
import { evaluateBudgetPolicies } from './policy-engine.js';
import { loadPolicies } from './policy-config.js';
// zx_20261205_3「真·停」：策略硬闸与 band 共用同一把门值；真值/旧口径只在这里选一次。
import { selectBudgetGateMetrics, shouldWarnBudgetMigration, shouldWarnCostMigration, shouldHardPauseBudget } from './budget-gate.js';
import { BUDGET_GRACE_CTX_KEY, shouldGraceFinalize } from './budget-grace.js';
// zx_20261205_3 D2：用户附言恢复的探索补额（每次 +12、累计 ≤24）。
import { readExplorationGrant } from './exploration-grant.js';
import { pushImNotify } from './im/im-notify.js';
import { stepStopVerdict } from './stop-signals.js';
import { recordToolUsage, type ProjectThresholds } from './feedback-engine.js';
import { logStepExecution, stepEventToolLabel } from './observability.js';
import { reassessComplexityDuringExecution, type ComplexityLevel, type TaskArchetype } from './task-archetype.js';
// zx_20261105_1 M1：工具**抛出的**异常入运行证据。shell 类工具走/被拒/失败由 `tools/shell.ts`
//   自己记账（那里才有退出码与输出尾），此处只补"工具整个没跑成"这一支，避免同一次调用记两条。
import { recordRuntimeEvidence } from './runtime-evidence.js';
import { readBoolSetting, readBoolSettingDefaultOff } from './settings-bool.js';
// zx_20261205_4 B2/C1：分段检查点（达阈值先收口，不一次跑满 max_steps）。
import { segmentCheckpointVerdict } from './segment-checkpoint.js';
// zx_20261120_2 M2「通」：逐调用探索拒绝的人话与 A3/D3 两处共用同一纯函数（只改怎么说，不改判据）。
import { explorationDenialReason } from './tool-guards.js';
import { countActiveChildren, MAX_CHILD_BREADTH, goalDeviationCapReached } from './task-accounting.js';
// zx_20260930 M9: 记账上报**本就走签名路**（`AnsClient.post`），但失败被 `.catch(() => {})` 咽掉；
//   留痕需要有 logger（本文件此前没有——同族 exec-*.ts 都是这个形状）。
import { createLogger } from './logger.js';
// zx_20261116_3 M1「限」：计费/质量账改走批量队列（429 时保留重试，不永丢）。
import { enqueueBilling } from './billing-reporter.js';
// zx_20261012_3 批二（「算得真」）：本步 token 增量的**唯一**口径（真值差分 or usage 缺席时的字符估）。
import { stepTokenDelta, estimateTokensFromChars } from './token-estimate.js';
import { suggestBudgetRaise } from './effective-budget.js';
import { clearModelAvoidForTask } from './model-avoid.js';
import { contextWaterOf } from './usage-accounting.js';
// zx_20261216_4 S3「步级上下文瘦身」：步级归因——五源占比 + 折叠命中，落**既有** `injection_bill.step_attribution`。
import { recordStepAttribution } from './injection-bill.js';
import type { StepContextSummary } from './step-context-ledger.js';
import { readingsFromProviderMetadata } from './provider-usage.js';
import { stepCostWithCache } from './model-cost.js';
import { isOutputTruncated } from './output-budget.js';
// zx_20261219_4 S5：同参只读重复提示 + 步数节奏提示（两条有界软提示，不改上限/不暂停）。
import { observeRepeatRead, repeatReadRunKey, repeatReadNote, fingerprintOfCall } from './repeat-read.js';
import { stepPaceVerdict, stepReserveStepsOf, type StepPaceState } from './step-pace.js';
// zx_20261222_2 S1：执行期同因拒绝熔断与出路提示 + 进行中浪费快照。
import { denialAdviceVerdict, DenialAdviceLedger, DENIAL_ADVICE_SETTING_KEY } from './denial-advice.js';
import { buildStepWaste } from './step-waste.js';
import { summarizeToolDenials } from './tool-denials.js';
import { stepFoldSnapshotOf } from './tool-result-fold-wire.js';
import {
  BUDGET_HARD_STOP_TOOLS,
  BUDGET_WARN_TOOLS,
  D3_GATE_TOOLS,
  MIXED_SHELL_TOOLS,
  advanceLoopRun,
  assessFailureRisk,
  budgetBandOf,
  buildCompletedItemsBlock,
  buildDeviationContextBlock,
  buildUserDirectiveBlock,
  checkGoalDeviation,
  checkSufficiency,
  cnyFactor,
  collectWrittenFiles,
  countsTowardToolQuota,
  describeToolCall,
  evaluateFlowMode,
  generateSufficiencyHint,
  goalDeviationExempt,
  hasRealDeliverable,
  isExplorationCall,
  isExplorationToolAlways,
  makeNonExplorationCappedTool,
  readRecentToolNames,
  readRecentUserDirectives,
  realDeliverables,
  realOutputEvidence,
  toolCallFingerprint,
  type AgentContext,
  type FlowModeState,
  type LoopRun,
  type ToolStubLike,
} from './agent-executor.js';
// zx_20261221_1 S2（M-02）：调研期偏离豁免 / 终局保护 / 终局提醒尾注（零 electron 纯判据，rr 直跑真实现）；
// 写类工具名单仍取 `readonly-evidence.ts` 那一份（`hasArtifactWrite`，不抄第二份）。
import { hasArtifactWrite } from './readonly-evidence.js';
import { researchPhaseDeviationExempt, goalDeviationSoftRestartAllowed, goalDeviationFinalPhaseSuffix } from './goal-deviation-guard.js';

const logger = createLogger('exec-step');

/**
 * zx_20261215_1 B2（M-09）→ zx_20261217_3 B2（M-30/M-31）→ zx_20261218_12 S7（M-11）：末步强制产出**保留集**。
 * 提升到模块级导出：提示文案、禁用循环与 rr 同读这一份名单（不抄第二份）。
 */
export const OUTPUT_ONLY_TOOLS = new Set(['write_file', 'edit_file', 'create_deliverable', 'register_deliverable', 'finalize_task', 'ask_user', 'execute_command']);

/**
 * zx_20261218_12 S7（M-11）：末步强制产出提示里的「已禁用」集合 = **当前真实被禁用的非保留工具集合**。
 *
 * 病根：旧提示只报「本轮新增 `removed`」——第二次注入时 `removed` 已空，提示写「已禁用: 无」，
 *   而 `read_file` 仍被 `disabledTools` 拒（真标本：模型在提示后照旧连发 `read_file`）。现在按
 *   `disabledTools` 的真实集合 × 排除 7 件保留工具派生名单——与真实拒绝一致；保留工具永不误列。
 */
export function stepCapDisabledTools(input: {
  toolMap: Record<string, unknown>;
  disabledTools: ReadonlySet<string>;
}): string[] {
  return Object.keys(input.toolMap).filter((k) => !OUTPUT_ONLY_TOOLS.has(k) && input.disabledTools.has(k));
}

/** zx_20261218_12 S7（M-11）：提示里的「已禁用: …」一行文本——**空集合才允许写「无」**。 */
export function stepCapDisabledLine(disabledNow: readonly string[]): string {
  return `已禁用: ${disabledNow.join(', ') || '无'}`;
}

/**
 * zx_20261218_12 S7（M-11）：末步强制产出 —— 把非保留工具逐个加入禁用集（返回本轮新增）。
 * 从内联循环抽出的纯函数（零 DB 依赖）：rr 可直接喂工具表复现「首次触发 / 第二次注入」两态。
 */
export function disableStepCapExploreTools(input: {
  toolMap: Record<string, unknown>;
  disabledTools: Set<string>;
  disableToolGracefully: (toolName: string, reason: string) => void;
}): string[] {
  const removed: string[] = [];
  for (const key of Object.keys(input.toolMap)) {
    if (!OUTPUT_ONLY_TOOLS.has(key) && !input.disabledTools.has(key)) {
      input.disabledTools.add(key);
      input.disableToolGracefully(key, `工具 ${key} 已禁用，请立即用 write_file 产出文件并 finalize_task 结束任务。`);
      removed.push(key);
    }
  }
  return removed;
}

/**
 * zx_20261213_3 S5：读一条 setting 的**原始值**（读不到 / 读失败 ⇒ `undefined`）。
 * 只给「本模块自己会做值域校验」的键用（如收口阈值由 `resolveConcludeReadOnlySteps` 兜），
 * 免得多引一层数值读口；**不在这里做合法性判断**（判据只在其所属的纯函数里一份）。
 */
function readRawSetting(db: Database.Database, key: string): string | undefined {
  try {
    const r = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(key) as { value?: string } | undefined;
    return r?.value;
  } catch { return undefined; }
}

/**
 * zx_20261218_3 S1：本步是否「纯只读步」——`toolCalls` 非空且**每一条**都是只读探索
 * （判据只用既有 `isExplorationCall`，不另开第二把尺）。空工具步（纯文本/收尾）不算只读 ⇒ 归零。
 */
export function classifyReadOnlyStep(toolCalls: Array<{ toolName: string; args?: unknown }>): boolean {
  return toolCalls.length > 0 && toolCalls.every((tc) => isExplorationCall(tc.toolName, tc.args));
}

/**
 * zx_20261218_3 S1：**只读提示三级升级闸的唯一注入实现**（`createStepHandler` 每步调它一次；
 * 受控回归用最小 DB 直跑同一份实现，不另抄逻辑）。
 *
 * 语义：
 *  · 非只读步（写入类工具 / 收尾步 / 纯文本步）⇒ `readOnlySteps` 与 `concludeHintLevel` 归零，
 *    并清掉 `context_json.conclude_hint`（上一段只读的提示账不再代表「本轮仍零写入」）。
 *  · 只读步 ⇒ `readOnlySteps++`，到阈值后由 `buildConcludeHintEscalation` 给出当前级别；
 *    只有**级别高于已提示级别**才注入（每级各响一次，同级不重复；幂等）。
 *  · 每次注入只写 `context_json.conclude_hint = { level, atReadOnlySteps, atStepsUsed, remainingSteps, hintCount }`，
 *    **不写 `wa_task_runtime_evidence`**（该表被拒绝率/只读证据/执行证据多处读取，写入非工具行会污染统计）。
 * 不抬步数上限、不自动暂停——只注入一句话 + 落账。
 */
export interface ConcludeHintStepScope {
  db: Database.Database;
  taskId: string;
  stepCount: number;
  maxSteps: number;
  readOnlySteps?: number;
  concludeHintLevel?: number;
  readOnlyStepsAtLastHint?: number;
  concludeHintCount?: number;
  /** zx_20261218_4 B7：本 run 身份（写进 conclude_hint.runId；跨 run 旧账不沿用）。 */
  runId?: string;
  concludeHintStaleChecked?: boolean;
}

export function applyConcludeHintEscalation(d: ConcludeHintStepScope, readOnlyNow: boolean): void {
  const curRunId = String(d.runId ?? '');
  if (!readOnlyNow) {
    const had = (Number(d.readOnlySteps) || 0) > 0 || (Number(d.concludeHintLevel) || 0) > 0;
    d.readOnlySteps = 0;
    d.concludeHintLevel = 0;
    d.readOnlyStepsAtLastHint = 0;
    d.concludeHintCount = 0;
    // zx_20261218_4 B7（M-22）：本段只读被打断 ⇒ 清账；另本 run 首次非只读步也查一次旧账
    //   （上一 run 残留的 conclude_hint 与本 run runId 不符 ⇒ 清掉，防撞顶 note 误报「已提示仍零写入」）。
    if (had || !d.concludeHintStaleChecked) {
      d.concludeHintStaleChecked = true;
      try {
        const row = d.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(d.taskId) as { context_json?: string } | undefined;
        const c = JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
        const oldHint = c.conclude_hint as { runId?: unknown } | undefined;
        if (oldHint && (had || String(oldHint.runId ?? '') !== curRunId)) {
          delete c.conclude_hint;
          d.db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(c), d.taskId);
        }
      } catch { /* 清账失败不阻断；下个非只读步再试 */ }
    }
    return;
  }
  d.readOnlySteps = (Number(d.readOnlySteps) || 0) + 1;
  const concludeThreshold = resolveConcludeReadOnlySteps(readRawSetting(d.db, CONCLUDE_READONLY_STEPS_SETTING_KEY));
  const curLevel = Number(d.concludeHintLevel) || 0;
  if (!shouldInjectConcludeHint(Number(d.readOnlySteps), concludeThreshold)) return;
  const esc = buildConcludeHintEscalation(Number(d.readOnlySteps), concludeThreshold, { stepsUsed: d.stepCount, maxSteps: d.maxSteps });
  if (esc.level <= curLevel || esc.level === 0) return; // 同级/更低不再响（每级一次，幂等）
  const hintText = esc.level === 1 ? buildConcludeHintText(Number(d.readOnlySteps), concludeThreshold) : esc.text;
  d.concludeHintLevel = esc.level;
  d.readOnlyStepsAtLastHint = Number(d.readOnlySteps);
  d.concludeHintCount = (Number(d.concludeHintCount) || 0) + 1;
  d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
    .run(crypto.randomUUID(), d.taskId, hintText);
  try {
    const row = d.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(d.taskId) as { context_json?: string } | undefined;
    const c = JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
    const maxSteps = Number(d.maxSteps) || 0;
    const stepsUsed = Number(d.stepCount) || 0;
    c.conclude_hint = {
      level: esc.level,
      atReadOnlySteps: Number(d.readOnlySteps),
      atStepsUsed: stepsUsed,
      remainingSteps: maxSteps > 0 ? Math.max(0, maxSteps - stepsUsed) : null,
      hintCount: Number(d.concludeHintCount) || 1,
      runId: curRunId,
    };
    d.db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(c), d.taskId);
  } catch { /* 落账失败不阻断提示注入 */ }
}

/**
 * zx_20261212_2 B1（F18）：看门狗 abort 的调用可能已被 provider 计费，但不会产生 step_finished。
 * 单独记一笔**估算**（不混进 tokens_used、不冒充实测），供与控制台对账时解释差额。
 */
export function noteAbortedCallEstimated(db: Database.Database, taskId: string, promptChars: number): void {
  try {
    const c = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined)?.context_json || '{}') as Record<string, unknown>;
    c.tokens_aborted_est = (Number(c.tokens_aborted_est) || 0) + estimateTokensFromChars(promptChars);
    c.aborted_calls = (Number(c.aborted_calls) || 0) + 1;
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(c), taskId);
  } catch { /* 记账失败不阻断中止 */ }
}

/**
 * `onStepFinish` 载荷的**最小结构面**——本段只读 `text` 与 `usage` 两个字段，其余一概不用。
 * 刻意不引 `ai` 的内部类型（`StepResult` 未导出）：结构上 `ai` 的 `StepResult` 可赋给本型，
 * 而本模块不必随 SDK 类型改名而改。
 */
interface StepFinishEvent {
  readonly text?: string;
  readonly usage?: { promptTokens?: number; completionTokens?: number; outputTokens?: number };
  /** zx_20261219_2 S4：run-stream-sdk 挂在步事件上的本步上下文来源快照（legacy 分支无此键）。 */
  readonly __ctxSnapshot?: StepContextSummary;
  /** zx_20261219_3 S1/S3：SDK StepResult 的 providerMetadata（取本步 cacheReadTokens 用于缓存折扣计价）。 */
  readonly providerMetadata?: unknown;
  /** zx_20261219_3 S4：SDK StepResult 的 finishReason（'length' ⇒ 输出截断）。 */
  readonly finishReason?: unknown;
}

/**
 * 步回调对 `executeTask` 全部依赖的**显式面**（照 `exec-claim`/`exec-close` 的 `deps` 对象先例）。
 * 改名语义见文件头"访问器"一条。
 */
export interface StepScope {
  /** zx_20261110_2 B1/B5：步完成即"还在动"——看门狗的活动时刻由此推（可选，缺省=不推）。 */
  onStepTick?: () => void;
  get ctx(): AgentContext;
  get taskId(): string;
  get db(): Database.Database;
  get projectId(): string;
  get archetype(): TaskArchetype;
  /** zx_20261201_2 B1：规划子档（可选；旧夹具不建该属性时按普通形态走）。 */
  planProfile?: boolean;
  get complexityLevel(): ComplexityLevel;
  get ansClient(): { getOptimalModel: (params: Record<string, unknown>) => Promise<Record<string, unknown>>; };
  get modelName(): string;
  /** zx_20261212_2 B9（F26）：ANS 模型行 UUID（缺省/旧夹具 ⇒ 记账回退模型名）。 */
  readonly modelId?: string;
  get inputPricePer1k(): number;
  get outputPricePer1k(): number;
  /** zx_20261219_3 S3：输入缓存命中价（每 1k，同 input_price 币种；缺省/null ⇒ 全价）。 */
  readonly cacheReadPricePer1k?: number | null;
  get ctxWindowForWater(): number;
  get taskGoal(): { goal: string; success_criteria: string; investigate: string[]; } | null;
  get maxTokens(): number;
  get costGateActive(): boolean;
  get maxCost(): number;
  get costSrc(): "task" | "project" | "none";
  get ctxAssembledChars(): number;
  /** zx_20261213_2 B3（F9）：本 run 的模型端点 baseUrl（成功一步即解除避让）。 */
  readonly modelBaseUrl?: string;
  /** zx_20261213_1 F24：连续只读探索步数（写入类工具/收尾步归零）。 */
  readOnlySteps?: number;
  /** zx_20261218_3 S1：已注入的只读提示级别（0–3 单调递进；非只读步归零）。 */
  concludeHintLevel?: number;
  /** zx_20261218_3 S1：最近一次注入提示时的连续只读步数（落账/复核用）。 */
  readOnlyStepsAtLastHint?: number;
  /** zx_20261218_3 S1：本段连续只读已注入的提示次数（撞顶「已提示 M 次仍零写入」的 M）。 */
  concludeHintCount?: number;
  /** zx_20261218_4 B7：本 run 身份与旧账清理标记（跨 resume 不沿用上一 run 的 conclude_hint）。 */
  runId?: string;
  concludeHintStaleChecked?: boolean;
  /** zx_20261222_2 S1：执行期拒绝账本（每 run 新建；懒建在 exec-step 内，跨 resume 新 run 从 0 起）。 */
  denialAdviceLedger?: DenialAdviceLedger;
  /** zx_20261212_2 B1（F18）：本 run 新增消息的字符量——估算基数随对话增长，不再恒用开局快照。 */
  addAssembledChars?: (n: number) => void;
  /**
   * zx_20261214_1 B2（M9）：本步模型调用的 prompt token 数（per-step usage）。
   * 看门狗阈值按**真实 prompt 体量**放大；缺省/旧夹具不推 ⇒ 维持开局配置（行为不变）。
   */
  onStepPromptTokens?: (promptTokens: number) => void;
  get estTokens(): number;
  get toolMap(): Record<string, unknown>;
  get savedTools(): Record<string, unknown>;
  get maxSteps(): number;
  get stepCount(): number;
  set stepCount(v: number);
  /**
   * zx_20261214_3 B2（M10）：本 run 起跑前的累计步数基线（`context_json.steps_total`）。
   * 只用于**显示/落账/事件**的累计步号；`maxSteps`/步数闸仍只看当前 attempt 的 `stepCount`。
   */
  get stepsTotalBase(): number;
  get totalTokensUsed(): number;
  set totalTokensUsed(v: number);
  get totalCostUsed(): number;
  set totalCostUsed(v: number);
  get askUserCalled(): boolean;
  set askUserCalled(v: boolean);
  get finalizeCompleted(): boolean;
  set finalizeCompleted(v: boolean);
  get consecutiveErrors(): number;
  set consecutiveErrors(v: number);
  get noProgressSteps(): number;
  set noProgressSteps(v: number);
  get toolErrorCount(): number;
  set toolErrorCount(v: number);
  get toolCallCount(): number;
  set toolCallCount(v: number);
  get writeTools(): Set<string>;
  get writeToolCount(): number;
  set writeToolCount(v: number);
  get fileMutationCount(): number;
  set fileMutationCount(v: number);
  get recentToolNames(): string[];
  get quotaLedger(): ExploreQuotaLedger;
  get exploreCmdN(): number;
  set exploreCmdN(v: number);
  get loopRun(): LoopRun;
  set loopRun(v: LoopRun);
  get degradationLevel(): number;
  set degradationLevel(v: number);
  get complexityUpgraded(): boolean;
  set complexityUpgraded(v: boolean);
  get sufficiencyHintFired(): boolean;
  set sufficiencyHintFired(v: boolean);
  get flowState(): FlowModeState;
  get projectThresholds(): ProjectThresholds;
  get disabledTools(): Set<string>;
  get cappedTools(): Set<string>;
  get disableToolGracefully(): (toolName: string, reason: string) => void;
  get lastReadFileKey(): string;
  set lastReadFileKey(v: string);
  get sameFileReads(): string[];
  set sameFileReads(v: string[]);
  get totalPromptTokens(): number;
  set totalPromptTokens(v: number);
  get totalCompletionTokens(): number;
  set totalCompletionTokens(v: number);
  // zx_20261205_2 A5：旧口径计数器（只供迁移宽限期的闸；展示/账单用真值）。
  get legacyPromptTokens(): number;
  set legacyPromptTokens(v: number);
  get legacyCompletionTokens(): number;
  set legacyCompletionTokens(v: number);
  get legacyTokensUsed(): number;
  set legacyTokensUsed(v: number);
  get legacyCostUsed(): number;
  set legacyCostUsed(v: number);
  get usageAccountingV2(): boolean;
  get tokenGateOnReal(): boolean;
  get prevPrompt(): number;
  set prevPrompt(v: number);
  get prevComp(): number;
  set prevComp(v: number);
  get controller(): AbortController;
  get lastStepTs(): number;
  set lastStepTs(v: number);
  /** zx_20261030_2 M5：本次已逐步写入的全部正文（收口算增量的唯一依据）。 */
  get textWritten(): string;
  set textWritten(v: string);
}

/**
 * 造步回调。执行体在 `streamText({ onStepFinish: … })` 处以 `createStepHandler(stepScope)` 接入；
 * `stepScope` 是一组**活访问器**（读写落到 `executeTask` 的那些绑定本身），不是快照。
 */
/**
 * zx_20261205_3 A3：把「只留产出/收尾工具」的禁用逻辑收成一处——band 5 与预算宽限共用。
 * 这样生产只有**一份** `new Set<string>(BUDGET_HARD_STOP_TOOLS)`，静态接线判据仍只认导出的真名单。
 */
const HARD_CAP_GIT_GUARD = Symbol('worker-ant.hard-cap-git-guard');
// zx_20261217_3 B2（M-30/M-31）：末步预留的 execute_command 收尾白名单窄口（与预算硬上限窄口独立分层）。
const STEP_CAP_EXEC_GUARD = Symbol('worker-ant.step-cap-exec-guard');

function disableToHardStopTools(d: StepScope): { removed: string[]; outputOnly: Set<string> } {
  const outputOnly = new Set<string>(BUDGET_HARD_STOP_TOOLS);
  const removed: string[] = [];
  for (const key of Object.keys(d.toolMap)) {
    if (!outputOnly.has(key) && !d.disabledTools.has(key)) {
      d.disabledTools.add(key);
      d.disableToolGracefully(key, `工具 ${key} 已禁用，请立即 finalize_task 结束任务。`);
      removed.push(key);
    }
  }
  // zx_20261217_1 B2（修 M-19）：98% 硬上限保留 `execute_command` 的**仅收尾提交**窄口——
  //   只放行单条 `git add -- <路径>` / `git commit -m "…" -- <路径>`；其它命令照拒（不取消预算闸）。
  //   幂等：同一 toolMap 已包过则不再套第二层（避免拒绝文案递归/重复）。
  const execStub = d.toolMap['execute_command'] as (ToolStubLike & { [HARD_CAP_GIT_GUARD]?: boolean }) | undefined;
  if (execStub && typeof execStub.execute === 'function' && !execStub[HARD_CAP_GIT_GUARD]) {
    const inner = execStub;
    const wrapped = {
      ...inner,
      execute: async (args: unknown, opts?: unknown) => {
        const rawCmd = (args as { command?: unknown } | undefined)?.command;
        const cmd = typeof rawCmd === 'string' ? rawCmd : '';
        if (!isHardCapGitClosingCommand(cmd)) {
          return JSON.stringify({
            error: '[预算硬上限] 仅放行收尾提交：git add -- <路径> / git commit -m "<说明>" -- <路径>（不得 --amend / -A / 组合命令）；其它命令已禁用，请 edit_file / write_file / finalize_task 收尾。',
            deny_kind: 'budget_hard_cap',
          });
        }
        return inner.execute(args, opts);
      },
      [HARD_CAP_GIT_GUARD]: true,
    };
    d.toolMap['execute_command'] = wrapped;
  }
  return { removed, outputOnly };
}

/** 载荷的字符量（估算 token 用）；非串/循环引用 ⇒ 退回 0，**不抛**（估算不该弄崩执行）。 */
function safeJsonLen(v: unknown): number {
  if (v == null) return 0;
  try { return JSON.stringify(v)?.length ?? 0; } catch { return 0; }
}

/**
 * zx_20261214_1 B3（M10）：本轮应从第几步续起——**跨看门狗/后台等待的重启累计步号**，
 * 但用户「重试/打回」把任务置回 `pending` 时清零（那是新的一次尝试，不继承旧账）。
 *
 * 口径：统计最近一次 `task.status_changed.newStatus='pending'` 之后的 `task.step_finished` 条数；
 * 无 pending 记录（首次运行）则统计全部。读失败返回 0（不阻断起跑）。
 */
export function countStepsSinceLastPending(db: Database.Database, taskId: string): number {
  try {
    const row = db.prepare(
      `SELECT COUNT(*) AS c FROM wa_event_log e
        WHERE e.aggregate_id = ? AND e.event_type = 'task.step_finished'
          AND e.id > COALESCE((
            SELECT MAX(id) FROM wa_event_log
             WHERE aggregate_id = ? AND event_type = 'task.status_changed'
               AND json_extract(payload, '$.newStatus') = 'pending'
          ), 0)`,
    ).get(taskId, taskId) as { c?: number } | undefined;
    return Math.max(0, Number(row?.c) || 0);
  } catch {
    return 0;
  }
}

/**
 * zx_20261214_3 B2（M10）：**累计步数**的唯一纯算式 = 跨 run 基线 + 当前 attempt 步数。
 *
 * 为什么不把 `stepCount` 直接当累计：`stepCount` 同时喂着 `maxSteps`/末步预留/撞顶判据，
 * 一旦喂入跨 run 累计（S_final 262 步 > maxSteps 73）会当场误触发步数闸。故两本账分开：
 *   · 当前 attempt 的 `stepCount` —— 所有闸仍只认它；
 *   · 累计 = 基线（`context_json.steps_total`，随 pause/resume 保留、真 retry 由 carryRetryContext 丢弃）+ attempt ——
 *     只用于 `task.step_finished.step`、`context_json.steps_total`、`execution_metrics.stepsUsed` 与 completion_efficiency。
 * 非法/负数按 0 处理（不编假数）。
 */
export function computeStepsTotal(base: unknown, attempt: unknown): number {
  const b = Number(base);
  const a = Number(attempt);
  const baseN = Number.isFinite(b) && b > 0 ? Math.floor(b) : 0;
  const attemptN = Number.isFinite(a) && a > 0 ? Math.floor(a) : 0;
  return baseN + attemptN;
}

/**
 * zx_20261214_3 B_final（M10 边界修正）：把「任务累计步」换算成**本 run 的偏移量**。
 *
 * 为什么不能直接把 `context_json.steps_total` 当基线相加：
 *   · GUI/看门狗恢复会广播 `status_changed(pending)` ⇒ `countStepsSinceLastPending` 归零，基线应等于 prior；
 *   · **后台作业让位恢复不写 pending**（`task-scheduler.watchBackgroundJobs` 直接入队 resume）⇒
 *     `countStepsSinceLastPending` 返回的已是"自上次 pending 以来的全部步"（含上一 run），
 *     若再叠加 `steps_total` 就会把历史步算两遍。
 * 统一算式：`offset = max(0, priorTotal − countAtRunStart)`，之后 `累计 = offset + stepCount`：
 *   · pending 恢复：countAtRunStart=0 ⇒ offset=prior（续号）；
 *   · 让位恢复：countAtRunStart=prior ⇒ offset=0（不双计）；
 *   · 真 retry：prior=0、countAtRunStart=0 ⇒ offset=0（归零）。
 */
export function computeStepsOffset(priorTotal: unknown, countAtRunStart: unknown): number {
  const p = Number(priorTotal);
  const c = Number(countAtRunStart);
  const priorN = Number.isFinite(p) && p > 0 ? Math.floor(p) : 0;
  const startN = Number.isFinite(c) && c > 0 ? Math.floor(c) : 0;
  return Math.max(0, priorN - startN);
}

/**
 * zx_20261214_3 B2（M18）：工具**公共安全网**——任意工具 `execute` 抛出的异常都转成
 * `JSON.stringify({ error })` 工具结果，保证 SDK 始终拿到 tool-result（不会出现 assistant `tool_calls`
 * 后缺 tool 消息的历史失衡 → 下一轮 HTTP 400）。
 *
 * 只包带 `execute` 函数的工具，原地替换（AI SDK 读同一对象引用）；不改变正常返回值。
 */
export function guardToolExecutes(tools: Record<string, unknown>): number {
  let wrapped = 0;
  for (const name of Object.keys(tools)) {
    const tool = tools[name] as { execute?: unknown } | null | undefined;
    if (!tool || typeof tool.execute !== 'function') continue;
    const original = (tool.execute as (...a: unknown[]) => unknown).bind(tool);
    tool.execute = async (...args: unknown[]): Promise<unknown> => {
      try {
        return await original(...args);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e ?? '未知错误');
        logger.warn({ tool: name, err: msg }, '工具执行抛出异常，已转为工具结果错误（避免 tool_calls 失配）');
        return JSON.stringify({ error: `工具 ${name} 执行异常：${msg}` });
      }
    };
    wrapped++;
  }
  return wrapped;
}

/**
 * zx_20261221_1 S2（M-02）：目标偏离判定在步回调里的**调用侧整段**（判定 → 豁免 → 终局提醒 / 软重启）。
 *
 * 为什么外移：这段要能被受控回归**用真实现直跑**（喂 in-memory 库 + 桩判定器，断言
 *   `goal_deviation_restarts` 增/不增、`[目标偏离提醒]` 行写/不写、controller 是否 abort）。
 *   只在 `createStepHandler` 里内联，则「调研期豁免」只能靠静态字面量自证。
 *
 * 语义（逐条对上 `plans/improve/zx_20261221_1.md` §4 S2 设计 1–2，既有行为一字不动的那几条标「既有」）：
 *   ① `deviationExempt = goalDeviationExempt(既有) ∨ researchPhaseDeviationExempt(本轮新增)`
 *   ② 豁免 ⇒ **静默忽略**：不写提醒、不发事件、不自增、不 abort（步数仍受 max_steps 约束）
 *   ③ 非豁免 ∧ 终局（剩余步数 ≤ 5）⇒ **只写一次提醒**（同一步幂等），不 abort、不自增
 *   ④ 非豁免 ∧ 未到终局 ∧ restarts < cap ⇒ 既有软重启：提醒 + 事件 + 自增 + abort
 *   ⑤ 非豁免 ∧ restarts 已到 cap ⇒ 既有裁定逐字保留：提醒 + 事件 +（不自增）+ **恒发 abort**（交人工）
 *   ⑥ 判定器输入补阶段事实 `phase`（第 N/M 步 · 尚未写入 / 已写入，同受 `engine.deviation_full_input` 门控）
 */
export interface GoalDeviationOutcome {
  /** 本步是否真跑了判定（步号/消息长度门槛未过 ⇒ false）。 */
  evaluated: boolean;
  /** 判定器是否给出 `deviated=true`。 */
  deviated: boolean;
  /** 判定器给的理由（deviated 时非空）。 */
  reason: string;
  /** 是否命中豁免（既有产出豁免 ∨ 调研期豁免）。 */
  exempt: boolean;
  /** 豁免来源。 */
  exemptBy: '' | 'artifact' | 'research';
  /** 是否发起了 abort（软重启，或到上限恒发交人工）。 */
  aborted: boolean;
  /** 是否自增了 `goal_deviation_restarts`。 */
  restarted: boolean;
  /** 是否写了 `[目标偏离提醒]` 会话行。 */
  reminded: boolean;
  /** 是否走「终局只提醒」分支（剩余步数 ≤ 5、未免、未到上限）。 */
  finalPhaseOnly: boolean;
}

/** `evaluateGoalDeviationStep` 只认这几个面（`StepScope` 结构上满足；rr 可喂最小对象）。 */
export interface GoalDeviationStepScope {
  db: Database.Database;
  taskId: string;
  projectId: string;
  archetype: TaskArchetype | string;
  stepCount: number;
  maxSteps: number;
  taskGoal: { goal: string; success_criteria?: string } | null;
  ansClient: unknown;
  ctx?: Parameters<typeof checkGoalDeviation>[4];
  controller: AbortController;
}

export async function evaluateGoalDeviationStep(d: GoalDeviationStepScope): Promise<GoalDeviationOutcome> {
  const none: GoalDeviationOutcome = {
    evaluated: false, deviated: false, reason: '', exempt: false, exemptBy: '',
    aborted: false, restarted: false, reminded: false, finalPhaseOnly: false,
  };
  try {
    // 步号门槛（原内联块的外层条件，一字未改；rr 直调本函数时亦由这里兜）。
    if (!d.taskGoal?.goal) return none;
    if (!(d.stepCount > 0) || d.stepCount % 5 !== 0 || d.stepCount >= d.maxSteps) return none;
    // zx_20260915 M4/P0-6(e): 开关 `engine.deviation_full_input` **在调用侧读**（关 ⇒ 三个新事实全空，
    // 逐字回到本轮前行为：只喂 goal、3×200、无写豁免）。函数内读 setting 就是判据的第二份实现。
    const fullDeviationInput = readBoolSetting(d.db, 'engine.deviation_full_input');
    const recentConvs = d.db.prepare(
      "SELECT content FROM wa_task_conversations WHERE task_id = ? AND role = 'assistant' ORDER BY created_at DESC LIMIT 3"
    ).all(d.taskId) as Array<{ content: string }>;
    const recentText = recentConvs.map(c => (c.content || '').slice(0, fullDeviationInput ? 400 : 200)).join('\n');
    if (recentText.length <= 20) return none;
    // zx_20260911_1 M3: 让判定器看见"被闸卡着"这一事实（原输入只有最近 3 条 assistant 消息，
    // 门禁把模型逼进"修门禁"循环后自然读作"围绕门禁打转"）。读当前 ctxJson 的未满足产出明细——
    // finalize 门禁刚写入的 output_validations 在此已落库，取的是最新事实。
    const gateCtx = JSON.parse((d.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(d.taskId) as { context_json: string } | undefined)?.context_json || '{}');
    // zx_20260916_3 M1: 槽位事实由**调用方**查好注入（buildDeviationContextBlock 保持纯函数，可被 rr 直跑真实现）。
    // 不注入则判定器看不见"是引擎拦的"——把执行体反复尝试建子任务读作偏离并加码（同 zx_20260911_1 M3 的病）。
    gateCtx.child_slots = { active: countActiveChildren(d.db, d.taskId), max: MAX_CHILD_BREADTH };
    // zx_20260915 M4/P0-6(e): 同一次查询取最近 5 次工具调用名——**一次取数喂两用**
    // （加宽输入 + 写豁免），输入与判据因此不可能分家。
    const recentToolNames = readRecentToolNames(d.db, d.taskId, 5);
    // zx_20260917 M5c（失明⑥⑦）: **两路**新事实，同受 `fullDeviationInput` 门控、同在调用侧读
    // （关 ⇒ 两路皆空 ⇒ 判定器输入逐字回到本轮前）。
    //  ⑥ 已完成项账本：落盘文件+**时刻序**（"顺序"的证据本身）+ 已登记且真在的产出物
    //     ——治「未提及被读作未做」；⚠ 与下面第 6 参（门禁事实）同法：**查库由调用方做**
    //     （`buildCompletedItemsBlock` 保持纯函数，rr 才能直跑这份真实现）。
    //  ⑦ 用户/系统最近指令——治「取数硬编码 role='assistant' ⇒ 用户改了重点判分器看不见」。
    //     ⚠ **新增一路**，不是放宽原 assistant 查询（那 3 条 400 字是既有裁定，不得被挤掉）。
    const completedItems = fullDeviationInput
      ? buildCompletedItemsBlock({ files: collectWrittenFiles(d.db, d.taskId), deliverables: realDeliverables(d.db, d.taskId) })
      : '';
    const userDirective = fullDeviationInput
      ? buildUserDirectiveBlock(readRecentUserDirectives(d.db, d.taskId))
      : '';
    // zx_20261221_1 S2（M-02）：**阶段事实**——第 N/M 步 · 尚未写入/已写入（同受 `fullDeviationInput` 门控：
    //   开关关 ⇒ 不传 ⇒ 判定器输入逐字回到本轮前）。
    const hasDeliverable = hasRealDeliverable(d.db, d.taskId);
    const phase = fullDeviationInput
      ? { stepCount: d.stepCount, maxSteps: d.maxSteps, hasWritten: hasDeliverable || hasArtifactWrite(recentToolNames) }
      : undefined;
    const dev = await checkGoalDeviation(
      d.ansClient, d.taskGoal.goal,
      fullDeviationInput ? (d.taskGoal.success_criteria || '') : '',
      recentText, d.ctx, buildDeviationContextBlock(gateCtx),
      fullDeviationInput ? recentToolNames : [],
      completedItems, userDirective, phase,
    );
    if (!dev?.deviated || !dev.reason) return { ...none, evaluated: true };
    const outcome: GoalDeviationOutcome = { ...none, evaluated: true, deviated: true, reason: dev.reason };
    let reminded = false;
    // zx_20260917 M5b·病根⑤: **判定侧**收窄——"已经交出过东西"的任务不再被判为偏离。
    // 四处后果（①会话行 ②事件⇒通知 ③自增 ④abort）**同一判据**，缺一处即是半修：
    //   zx_20260915 只免了"不打断"（④），提醒/通知/自增照旧 ⇒ 用户照样收到"任务偏离目标"，
    //   且计数爬到上限后由 `ai-task.goalRestartExceeded` **照样硬停**——豁免被削弱成"只是没立刻打断"。
    // 理由：落产出是"在干活"的强信号；而判定器的输入面（近 3 条 assistant + 近 5 次工具名）在
    //   目标达成后必然把**自证动作**（跑测试/回填/提交/复核）读作"偏离"——第二只标本即如此被误报。
    const artifactExempt = goalDeviationExempt({
      fullDeviationInput,
      recentToolNames,
      hasRealDeliverable: hasDeliverable,
    });
    // zx_20261221_1 S2（M-02）：**调研期豁免**——方案/文档/分析/调研类任务在「尚无产物写入的调研期」，
    //   既有豁免天然为假（它只在有写入或有产出物时为真）⇒ 正常调研被误判偏离并软重启（真标本 9b198186）。
    const researchExempt = researchPhaseDeviationExempt({
      archetype: d.archetype,
      hasRealDeliverable: hasDeliverable,
      recentToolNames,
      stepCount: d.stepCount,
      maxSteps: d.maxSteps,
    });
    const deviationExempt = artifactExempt || researchExempt;
    // ⚠ 与下面「abort 恒发」的既有裁定**不冲突**：那条裁定的目的是"使『到上限必交人工』不依赖 8 个恢复入口的完整性"，
    //    改的是**判定侧**（这次到底算不算偏离）而非**中断侧**；一旦判为偏离，abort 的恒发规则一字未改。
    if (!deviationExempt) {
      const gctx = JSON.parse((d.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(d.taskId) as { context_json: string } | undefined)?.context_json || '{}') as Record<string, unknown>;
      const restarts = Number(gctx.goal_deviation_restarts) || 0;
      const capReached = goalDeviationCapReached(restarts);
      // zx_20261221_1 S2（M-02）：终局保护——剩余步数 ≤ 5 时「只提醒不重启」；到上限（cap）时仍由下方恒发 abort 交人工。
      const softRestartAllowed = goalDeviationSoftRestartAllowed({ deviated: true, exempt: false, stepCount: d.stepCount, maxSteps: d.maxSteps, restarts });
      const finalPhaseOnly = !capReached && !softRestartAllowed;
      // 同一步的终局提醒幂等（复评/重放不写第二行）
      const alreadyFinalReminded = finalPhaseOnly && Number(gctx.goal_deviation_final_remind_step) === d.stepCount;
      if (!alreadyFinalReminded) {
        // A1 (2026-08-31): 偏离提醒作 user 消息写入（规避恢复时 system 行跳过），并软中断重启回流纠偏
        d.db.prepare(
          "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'user', ?, 0, datetime('now'))"
        ).run(crypto.randomUUID(), d.taskId, `[目标偏离提醒] ${dev.reason}。核心目标是「${d.taskGoal.goal}」，请回正聚焦。${goalDeviationFinalPhaseSuffix(finalPhaseOnly)}`);
        reminded = true;
        if (finalPhaseOnly) {
          gctx.goal_deviation_final_remind_step = d.stepCount;
          d.db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(gctx), d.taskId);
        }
      }
      if (!finalPhaseOnly) {
        // Phase B (2026-08-28 zx_1): 目标偏离实时透出（省察克治——偏离即纠，界面实时可见）
        try { eventBus.emit('task.goal_deviation', { taskId: d.taskId, task_id: d.taskId, projectId: d.projectId, goal: d.taskGoal.goal, reason: dev.reason }).catch(() => {}); } catch { /* 推送失败不影响执行 */ }
        // A1 (2026-08-31): 软中断重启回流（防持续偏离导致的死循环）
        // zx_20260910_3 M2c: 自增受 GOAL_DEVIATION_MAX_RESTARTS 约束（不再有"递增了却注定暂停"的增量）；
        // abort 恒发——由 ai-task 用**同一个**判据决定"重启(未达上限)还是交人工(已达上限)"。
        // 若把 abort 也关在守卫里，则"到上限必交人工"这条不变量就只押在"每个恢复入口都返还了额度"上，
        // 而恢复入口有 8 处（GUI 2 + IM 6）；恒发 abort 使该不变量不依赖入口的完整性。
        try {
          if (!goalDeviationCapReached(restarts)) {
            gctx.goal_deviation_restarts = restarts + 1;
            d.db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(gctx), d.taskId);
          }
          d.controller.abort(new Error('goal_deviation_restart'));
        } catch {}
      }
      return {
        ...outcome, exempt: false, exemptBy: '',
        aborted: !finalPhaseOnly, restarted: !finalPhaseOnly && !capReached, reminded, finalPhaseOnly,
      };
    }
    return { ...outcome, exempt: true, exemptBy: artifactExempt ? 'artifact' : 'research', reminded: false };
  } catch {
    return none;
  }
}

export function createStepHandler(d: StepScope) {
  return async (event: StepFinishEvent): Promise<void> => {
    // zx_20261110_2 B1：步完成是"还在动"的**最强**证据（比流式分片强：分片可能是同一步的重复）。
    //   挂在这里而不是在执行体的接线处包一层，是为了让"步逻辑"仍然只有一个落点
    //   （M9 的抽取不被 B1 的看门狗接线反向打散）；记账失败绝不阻断步回调。
    try { d.onStepTick?.(); } catch { /* 记账失败不阻断步回调 */ }
    // zx_20261012_3 批二：本步 token 是否含"估"——写进 ctxJson 指标，供事后辨明账里有多少推算。
    let estimatedStep = false;
    d.stepCount++;
    // 配置任务Step1完成后→恢复完整工具集
    if (d.stepCount === 1 && d.archetype === 'configuration' && Object.keys(d.savedTools).length > 0) {
      for (const key of Object.keys(d.savedTools)) { if (!(key in d.toolMap)) d.toolMap[key] = d.savedTools[key]!; delete d.savedTools[key]; }
      d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
        .run(crypto.randomUUID(), d.taskId, '[Step 1完成] ask_user已执行，完整工具集已恢复。请继续按流程执行任务。');
    }
    // R3: 心跳——每步刷新 updated_at，防止长任务被超时检测误杀
    try { d.db.prepare("UPDATE wa_tasks SET updated_at = datetime('now') WHERE id = ?").run(d.taskId); } catch {}
    // zx_20261205_2「账」：`ai` SDK v4 的 `onStepFinish` usage 是**本步**用量，不是累计；
    //   旧实现按 `cur − prev` 求增量，等价于把累计输入压成"最后一步的 prompt"（实测少报 10–30 倍，
    //   预算/费用闸因此失效）。现改为**逐字采用本步值**（`stepTokenDelta` 一处真源）；
    //   `prevPrompt/prevComp` 只保留给水位/诊断，不再参与差值。
    // zx_20261012_3 批二（「算得真」）：usage **缺席** ⇒ 仍按字符估（字÷4，与 prelude_usage／旁路／
    //   output-validator 同一分度），并标 `estimated`，不冒充真值。
    const curPrompt = (event.usage as { promptTokens?: number } | undefined)?.promptTokens ?? 0;
    const curComp = (event.usage as { completionTokens?: number; outputTokens?: number } | undefined)?.completionTokens ?? (event.usage as { outputTokens?: number } | undefined)?.outputTokens ?? 0;
    const evLoad = event as { text?: string; toolCalls?: unknown[]; toolResults?: unknown[] };
    const outChars = (evLoad.text?.length ?? 0)
      + safeJsonLen(evLoad.toolCalls) + safeJsonLen(evLoad.toolResults);
    // zx_20261205_2 A5：旧口径（cur−prev；usage 缺席则字符估）——只供 `token_gate_on_real_usage=false`
    //   的迁移宽限期闸；展示/账单/`cost_estimate` 用下面的真值。
    const hasUsageNow = curPrompt > 0 || curComp > 0;
    const legacyPrompt = hasUsageNow ? Math.max(0, curPrompt - d.prevPrompt) : estimateTokensFromChars(d.ctxAssembledChars);
    const legacyComp = hasUsageNow ? Math.max(0, curComp - d.prevComp) : estimateTokensFromChars(outChars);
    d.legacyPromptTokens += legacyPrompt;
    d.legacyCompletionTokens += legacyComp;
    d.legacyTokensUsed += legacyPrompt + legacyComp;
    const stepDelta = stepTokenDelta({
      usage: event.usage, prevPrompt: d.prevPrompt, prevComp: d.prevComp,
      inChars: d.ctxAssembledChars, outChars,
    });
    d.prevPrompt = curPrompt; d.prevComp = curComp;
    // zx_20261212_2 B1（F18）：把本步新增的 assistant/tool 内容计入下一步的上下文估算基数。
    //   必须放在 stepDelta 之后——本步估算用的是"送入本步的 prompt"，不含本步自己的产出。
    try { d.addAssembledChars?.(outChars); } catch { /* 估算失败不阻断执行 */ }
    // zx_20261205_2 A5：`usage_accounting_v2=false` ⇒ 真回旧口径（total* 也用 legacy，续跑不混两套尺）。
    const stepPrompt = d.usageAccountingV2 ? stepDelta.prompt : legacyPrompt;
    const stepComp = d.usageAccountingV2 ? stepDelta.completion : legacyComp;
    const stepTokens = stepPrompt + stepComp;
    if (stepDelta.estimated) estimatedStep = true;
    d.totalTokensUsed += stepTokens;
    d.totalPromptTokens += stepPrompt;
    // zx_20261214_1 B2（M9）：把本步真实 prompt 体量推给看门狗——150K token 的慢调用不再按
    //   开局 60K chars 的 180s 阈值误杀。缺省不推（旧夹具行为零变）。
    try { d.onStepPromptTokens?.(stepPrompt); } catch { /* 记账失败不阻断步回调 */ }
    d.totalCompletionTokens += stepComp;
    // zx_20261216_4 S3「步级上下文瘦身」：步级归因——本步 promptTokens + 五源（tools/history/memory/knowledge/output）
    //   占比 + 折叠命中，落既有 `context_json.injection_bill.step_attribution`（同账单键的兄弟字段，不新建表）。
    //   装配期七源账由 `recordStepAttribution` 从 `context_watermark.token_breakdown.chars` 读（同口径，不另算）。
    //   best-effort：归因账失败不得阻断步回调（与其它记账同纪律）。
    try {
      recordStepAttribution({
        db: d.db, taskId: d.taskId,
        step: computeStepsTotal(d.stepsTotalBase ?? 0, d.stepCount),
        promptTokens: stepPrompt, promptEstimated: stepDelta.estimated,
        ctxChars: d.ctxAssembledChars, completionTokens: d.totalCompletionTokens,
        foldTotal: stepFoldSnapshotOf(d.toolMap),
        sources: event.__ctxSnapshot ?? null,
        outputTruncated: isOutputTruncated(event.finishReason),
      });
    } catch { /* 步级归因 best-effort，不阻断步回调 */ }
    // zx_20261219_3 S4：输出被 length 截断 —— 如实落一行会话提示（不静默当正常结束；不改循环/步数语义）。
    if (isOutputTruncated(event.finishReason)) {
      try {
        d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
          .run(crypto.randomUUID(), d.taskId, '[输出截断] 本步输出达到单步上限（finishReason=length，可能不完整）；请核对产出后继续或收口。');
      } catch { /* 记不上不阻断执行 */ }
    }
    const hasToolsNow = ((event as { toolCalls?: Array<unknown> }).toolCalls?.length || 0) > 0;
    // zx_20260904_7 统一记账 (2026-09-04): 每步调用增量写入 ANS billing（与"按模型/趋势"同源；异步失败不阻塞）
    if (stepTokens > 0) {
      try {
        // zx_20261219_3 S3：有真实缓存读数与缓存价时按缓存折扣计价（否则逐字旧公式）；与 step-model-router 共用 model-cost 一处实现。
        const stepCacheReadings = readingsFromProviderMetadata(event.providerMetadata);
        const stepCostCny = stepCostWithCache(
          { promptTokens: stepPrompt, completionTokens: stepComp, cacheReadTokens: stepCacheReadings.cacheReadTokens },
          { input: d.inputPricePer1k, output: d.outputPricePer1k, cacheRead: d.cacheReadPricePer1k ?? null },
          cnyFactor, d.modelName,
        ) ?? 0;
        // zx_20260910_5 M1: 费用闸累计——复用与 ANS 记账完全相同的折算与舍入，保证闸内累计与账单账实相符
        d.totalCostUsed += stepCostCny;
        // zx_20261205_2 A5：旧口径费用（与旧 token 同一差分尺），只供宽限期闸。
        const legacyStepCost = (legacyPrompt / 1000) * d.inputPricePer1k + (legacyComp / 1000) * d.outputPricePer1k;
        d.legacyCostUsed += Math.round(legacyStepCost * cnyFactor(d.modelName) * 1_000_000) / 1_000_000;
        // zx_20261212_2 B9（F26）：优先按 ANS 模型行 UUID 归因；旧路径无 UUID 才回退模型名。
        const rec = { endpoint_id: 'agent-step', model_id: d.modelId || d.modelName, project_id: d.projectId, tokens_in: stepPrompt, tokens_out: stepComp, cost: stepCostCny, currency: 'CNY' };
        const ac = (await d.ctx.getAnsClient()) as { post?: (p: string, b: unknown) => Promise<unknown> };
        // zx_20261116_3 M1「限」：入批量队列（key 含 task/run/step，同一步只报一次）。
        //   429 由 `AnsClient` 按 Retry-After 重试；仍失败则留在队列等下一轮，最多 5 次后如实丢弃。
        if (ac.post) {
          enqueueBilling({
            path: '/api/v1/billing/records',
            body: rec,
            key: `${d.taskId}:${String(d.ctx.runId ?? 'no-run')}:${d.stepCount}:billing`,
            post: ac.post.bind(ac),
          });
        }
      } catch { /* ANS 记账失败不阻塞执行 */ }
      // zx_20261112_2 B4：同时报**质量账**——`ans_model_quality_logs` 是选型（可靠性/成功率）的原料。
      //   归档前的老服务每步都报，现桌面只报计费 ⇒ 本地模型的成败从未回馈选型。与计费同口径：
      //   异步、失败只记日志、不阻塞执行。空 token 的步不报。
      try {
        const latency = d.lastStepTs > 0 ? Math.max(0, Date.now() - d.lastStepTs) : undefined;
        const tokenEff = stepTokens > 0 ? Math.min(1, Math.max(0, stepComp / stepTokens)) : undefined;
        const qualityRec = {
          model_id: d.modelName,
          project_id: d.projectId,
          task_type: d.archetype,
          capability: 'chat',
          success: true,
          output_accepted: true,
          ...(tokenEff !== undefined ? { token_efficiency: tokenEff } : {}),
          ...(latency !== undefined ? { latency_ms: latency } : {}),
        };
        const acQ = (await d.ctx.getAnsClient()) as { post?: (p: string, b: unknown) => Promise<unknown> };
        if (acQ.post) {
          enqueueBilling({
            path: '/api/v1/billing/quality',
            body: qualityRec,
            key: `${d.taskId}:${String(d.ctx.runId ?? 'no-run')}:${d.stepCount}:quality`,
            post: acQ.post.bind(acQ),
          });
        }
      } catch { /* 质量账失败不阻塞执行 */ }
    }
    // zx_20261108_1 B5（名实相符）：Token/费用预算**在执行中逐拍评估**。
    //   病根：执行前的策略闸只能拿 `taskTokens: 0` 评——那时还没跑，成本条件的度量本就未产生，
    //   于是 `budget_hard_limit` **永不触发**，而设置页把它写成「上限」。现在成本条件只在**能拿到
    //   真实累计**的地方评：每步累加后（`totalTokensUsed`/`totalCostUsed` 已含本步）在此处判。
    //   项目历史失败率仍是另一条轴，执行前按条件自己的窗口取数（`exec-model-select.ts`）。
    //   `engine.policy_check` 关 ⇒ 不评估（一键回退到"无策略检查"的旧行为，非删代码）。
    if (stepTokens > 0 && !d.controller.signal.aborted && readBoolSetting(d.db, 'engine.policy_check')) {
      try {
        const policies = loadPolicies(d.db);
        // zx_20261205_3 A1：策略硬闸与 band 用**同一把门值**——未切真值时一律 legacy。
        const gate = selectBudgetGateMetrics({
          totalTokens: d.totalTokensUsed,
          totalCost: d.totalCostUsed,
          legacyTokens: d.legacyTokensUsed,
          legacyCost: d.legacyCostUsed,
          tokenGateOnReal: d.tokenGateOnReal,
        });
        const budget = evaluateBudgetPolicies(gate, policies);
        const tokenThreshold = policies
          .flatMap((p) => p.conditions)
          .find((c) => c.type === 'cost' && c.metric === 'tokens')?.threshold;
        // 真值已超、门值未超 ⇒ 只写一条迁移告警（每任务一次），提醒复核预算后再切真实硬闸。
        //   这里只做阈值比较，不再二次调用 `evaluateBudgetPolicies`（成本条件只保留执行循环一处评估）。
        if (shouldWarnBudgetMigration({
          tokenGateOnReal: d.tokenGateOnReal,
          realTriggered: tokenThreshold != null && d.totalTokensUsed >= tokenThreshold,
          gateTriggered: budget.triggered,
        })) {
          const seen = d.db.prepare(
            "SELECT 1 AS x FROM wa_task_conversations WHERE task_id = ? AND role = 'system' AND content LIKE '[预算迁移]%' LIMIT 1",
          ).get(d.taskId);
          if (!seen) {
            const line = `[预算迁移] 真实口径已用 ${d.totalTokensUsed.toLocaleString()}（旧口径 ${d.legacyTokensUsed.toLocaleString()}），已达策略上限；当前 engine.token_gate_on_real_usage=false，按迁移宽限未硬停。请复核预算后决定是否开启真实硬闸。`;
            try {
              d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
                .run(crypto.randomUUID(), d.taskId, line);
            } catch { /* 记不上不阻断执行 */ }
            logger.warn({ taskId: d.taskId.slice(0, 8), real: d.totalTokensUsed, legacy: d.legacyTokensUsed }, line);
          }
        }
        // zx_20261205_3 A1 补：费用侧也写迁移告警——S2 真实费用 125% 预算但旧口径只 10.4%，此前静默。
        if (shouldWarnCostMigration({
          tokenGateOnReal: d.tokenGateOnReal,
          costGateActive: d.costGateActive,
          costUsed: d.totalCostUsed,
          maxCost: d.maxCost,
        })) {
          const seenCost = d.db.prepare(
            "SELECT 1 AS x FROM wa_task_conversations WHERE task_id = ? AND role = 'system' AND content LIKE '[预算迁移·费用]%' LIMIT 1",
          ).get(d.taskId);
          if (!seenCost) {
            const pct = Math.round((d.totalCostUsed / d.maxCost) * 100);
            const oldPct = Math.round((d.legacyCostUsed / d.maxCost) * 100);
            const line = `[预算迁移·费用] 真实费用已用 ¥${d.totalCostUsed.toFixed(4)} / 上限 ¥${d.maxCost.toFixed(2)}（${pct}%；旧口径 ¥${d.legacyCostUsed.toFixed(4)}，${oldPct}%）；当前 engine.token_gate_on_real_usage=false，按迁移宽限未硬停。请复核预算后决定是否开启真实硬闸。`;
            try {
              d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
                .run(crypto.randomUUID(), d.taskId, line);
            } catch { /* 记不上不阻断执行 */ }
            logger.warn({ taskId: d.taskId.slice(0, 8), cost: d.totalCostUsed, legacyCost: d.legacyCostUsed, maxCost: d.maxCost }, line);
          }
        }
        for (const action of budget.actions) {
          if (action.type === 'pause_task') {
            // zx_20261205_3 A3：有产出时先给**一步** finalize-only 收尾（只一次），无产出照旧直接停。
            let graceCtx: Record<string, unknown> | null = null;
            try {
              graceCtx = JSON.parse((d.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(d.taskId) as { context_json?: string } | undefined)?.context_json || '{}') as Record<string, unknown>;
            } catch { graceCtx = null; }
            const graceUsed = graceCtx?.[BUDGET_GRACE_CTX_KEY] === true;
            const hasOutputs = d.writeToolCount > 0;
            if (graceCtx && shouldGraceFinalize({
              enabled: readBoolSetting(d.db, 'engine.budget_grace_finalize'),
              graceUsed,
              hasOutputs,
            })) {
              const { removed, outputOnly } = disableToHardStopTools(d);
              graceCtx[BUDGET_GRACE_CTX_KEY] = true;
              d.db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(graceCtx), d.taskId);
              const line = `[预算收尾] ${action.message || '预算触发'}（已用 ${gate.taskTokens.toLocaleString()} / 上限 ${tokenThreshold?.toLocaleString() ?? '未知'}，口径 ${d.tokenGateOnReal ? '真值' : '旧口径'}）。已禁用: ${removed.join(', ') || '无'}。保留仅: ${[...outputOnly].join(', ')}。请立即 write_file 产出结果并 finalize_task 收尾；下一步仍超预算将暂停。`;
              try {
                d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
                  .run(crypto.randomUUID(), d.taskId, line);
              } catch { /* 记不上不阻断收尾 */ }
              logger.warn({ taskId: d.taskId.slice(0, 8), gateTokens: gate.taskTokens, legacy: d.legacyTokensUsed }, line);
              break;
            }
            const note = `${action.message || '策略触发，任务暂停'}（已用 ${gate.taskTokens.toLocaleString()} / 上限 ${tokenThreshold?.toLocaleString() ?? '未知'}，口径 ${d.tokenGateOnReal ? '真值' : '旧口径'}）`;
            const line = `[策略] ${note}`;
            try {
              d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
                .run(crypto.randomUUID(), d.taskId, line);
            } catch { /* 记不上不阻断暂停 */ }
            logger.warn({ taskId: d.taskId.slice(0, 8), gateTokens: gate.taskTokens, real: d.totalTokensUsed, legacy: d.legacyTokensUsed }, line);
            pauseTask(d.db, { taskId: d.taskId, reason: PAUSE_REASON_POLICY_PAUSED, note: note });
            try { d.controller.abort(new Error('策略暂停')); } catch {}
            break;
          }
          if (action.type === 'notify_admin') {
            const line = `[策略通知] ${action.message}`;
            try {
              d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
                .run(crypto.randomUUID(), d.taskId, line);
            } catch { /* 记不上不阻断执行 */ }
            logger.warn({ taskId: d.taskId.slice(0, 8), gateTokens: gate.taskTokens, real: d.totalTokensUsed }, line);
            void pushImNotify(d.db, d.taskId, line, 'admin_notify');
          }
        }
      } catch { /* 策略评估 best-effort，不弄崩执行 */ }
    }
    if (event.text) {
      // zx_20261030_2 M5（「一段话只说一遍」）：只累计**真正写入**的字符（与落库同一截断口径），
      //   供收口处算增量——收口行不再把已写过的正文再写一遍。
      const writtenText = event.text.slice(0, 50_000);
      d.db.prepare(
        "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'assistant', ?, ?, datetime('now'))"
      ).run(crypto.randomUUID(), d.taskId, writtenText, hasToolsNow ? 0 : stepTokens); // 归一到一行：纯文本步记 assistant，工具步记工具行
      d.textWritten += writtenText;
    }
    // 工具调用日志（诊断用：记录每步调用哪些工具）
    const toolCalls = (event as { toolCalls?: Array<{ toolName: string; args?: unknown; toolCallId?: string }> }).toolCalls || [];
    const toolResults = (event as { toolResults?: Array<{ error?: unknown; result?: unknown }> }).toolResults || [];
    // Phase F (2026-08-28 zx_4): finalize 成功 → 立即终止循环（功成身退，避免恋栈空转导致超时误判失败）
    const finalizeIdx = toolCalls.findIndex(tc => tc.toolName === 'finalize_task');
    if (finalizeIdx >= 0) {
      const fr = toolResults[finalizeIdx];
      const fres = fr?.error == null ? String(fr?.result ?? '') : '';
      // zx_20260928 M2（「完成出口同一把尺」）: 低分收口（工具串含 `paused_partial`，工具内已 `pauseTask`
      //   落因+告知）→ **同样 abort**，只是理由可辨识（`finalize_paused`），由 catch 干净返回、不标完成。
      //   放在 `finalized` 判定**之前**：工具的 `checks` 明细里理论上可能含 `finalized` 子串。
      //   顺带关掉一个存量洞：`控制.ts` 那处「预算强制收尾 + partial」暂停此前只置状态、**不 abort**，
      //   循环继续后会被 run_close 段改写回 completed（"停"被静默撤销）；本 marker 让两支同走 abort。
      if (fres.includes('paused_partial')) {
        try { d.controller.abort(new Error('finalize_paused')); } catch {}
      } else if (fres.includes('finalized')) {
        d.finalizeCompleted = true;
        try { d.controller.abort(new Error('finalize_completed')); } catch {}
      }
    }
    if (toolCalls.length > 0) {
      const toolSummary = toolCalls.map(tc => `${tc.toolName}(${JSON.stringify(tc.args ?? {}).slice(0, 200)})`).join('; ');
      d.db.prepare(
        "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, ?, datetime('now'))"
      ).run(crypto.randomUUID(), d.taskId, `[工具调用] ${toolSummary.slice(0, 500)}`, stepTokens);
      // 工具结果落库（resume 时模型可见之前工具返回了什么）
      for (let i = 0; i < toolCalls.length; i++) {
        const tc = toolCalls[i]!;
        const tr = toolResults[i];
        // zx_20261214_3 B2（M18）：缺 tool 结果 ≠ 成功（AI SDK 对抛错工具可能不发 tool-result）。
        const missingResult = tr === undefined;
        const errText = missingResult ? '工具未返回结果（已补记错误占位）' : (tr?.error != null ? String(tr.error) : '');
        if (errText) {
          recordRuntimeEvidence(d.db, { taskId: d.taskId, tool: tc.toolName, ok: false, denyReason: errText });
        }
        // zx_20261222_2 S1：执行期同因拒绝熔断与出路提示 + 进行中浪费快照。
        //   与运行证据 `deny_reason` **同源**取拒绝类别：shell 被拒时工具以 JSON 返回（`deny_kind` 在结果里）、
        //   抛错时以 `tr.error` 归类（`denialKindOf` 只认一处真源，不另写类别正则）。`exploration_limit` 不入
        //   `DENIAL_ADVICE` 表 ⇒ 即便被计到也不会触发（它已有自己的探索配额熔断，避免双喊）。
        try {
          const dLedger = (d.denialAdviceLedger ??= new DenialAdviceLedger());
          let denialReason: string | null = null;
          try {
            const pr = JSON.parse(String(tr?.result ?? ''));
            if (pr && typeof pr.deny_kind === 'string' && String(pr.deny_kind).trim()) {
              denialReason = `deny_kind=${String(pr.deny_kind).trim()}; ${String(pr.error ?? pr.message ?? '')}`;
            }
          } catch { /* 非 JSON 结果：非拒绝路径 */ }
          if (!denialReason && errText) denialReason = errText;
          if (denialReason) {
            dLedger.noteDenial(denialReason);
            // 出路提示：达阈值且该类别未触发 ⇒ 注入一条系统提示、状态落 context_json.denial_advice（json_set 单格）。
            if (readBoolSetting(d.db, DENIAL_ADVICE_SETTING_KEY)) {
              const verdict = denialAdviceVerdict({ counts: dLedger.countsObject(), fired: dLedger.firedObject() });
              if (verdict) {
                dLedger.markFired(verdict.kind);
                d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
                  .run(crypto.randomUUID(), d.taskId, verdict.text);
                d.db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json, '{}'), '$.denial_advice', json(?)) WHERE id = ?")
                  .run(JSON.stringify({ counts: dLedger.countsObject(), fired: dLedger.firedObject() }), d.taskId);
              }
            }
            // 进行中浪费快照：每次拒绝都随既有 task.execution_signal 带出（不新建事件类型，只新增 signalType）。
            try {
              const waste = buildStepWaste({
                stepsUsed: computeStepsTotal(d.stepsTotalBase ?? 0, d.stepCount),
                denials: summarizeToolDenials(d.db, d.taskId),
                commandFailures: null,
                toolRows: null,
              });
              eventBus.emit('task.execution_signal', {
                taskId: d.taskId, task_id: d.taskId, projectId: d.projectId,
                signalType: 'denial_waste',
                message: `浪费 ${waste.wastedSteps} 步`,
                denied: waste.denied, wastedSteps: waste.wastedSteps, wastedRate: waste.wastedRate,
              }).catch(() => {});
            } catch { /* 浪费快照 best-effort */ }
          }
        } catch { /* 出路提示与快照 best-effort，不阻断执行 */ }
        let rawResult = errText ? `[错误] ${errText}` : String(tr?.result ?? '');
        let resultStr = rawResult.slice(0, 500);
        // 工具结果超长落盘：>4096 字写入磁盘，DB 只存路径引用（防上下文溢出）
        if (rawResult.length > 4096) {
          try {
            const outDir = path.join(d.ctx.dataDir, 'task_outputs', d.taskId);
            // zx_20260916_2 M2: 这一步**每步都可能走到**（工具结果 >4096 字即落盘，read_file/bash 的大回话几乎必然命中），
            //   同步写盘等于把"最大的一笔回话"钉在事件循环上。落盘失败仍走同一 `catch` 降级（行为不变）。
            await fsp.mkdir(outDir, { recursive: true });
            const fname = `${tc.toolName}_${Date.now()}.json`;
            const fpath = path.join(outDir, fname);
            await fsp.writeFile(fpath, rawResult);
            resultStr = JSON.stringify({ stream: rawResult.length > 100_000, path: fpath, size: rawResult.length, preview: rawResult.slice(0, 500) });
          } catch { resultStr = rawResult.slice(0, 800); }
        }
        if (resultStr) {
          d.db.prepare(
            "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'tool', ?, 0, datetime('now'))"
          ).run(crypto.randomUUID(), d.taskId, `[${tc.toolName}] ${resultStr.slice(0, 800)}`);
        }
      }
    }
    // Phase A (2026-08-28) 意义即使用：逐步执行流实时推送（让执行过程公开可验证，摆脱黑盒）
    // D2: 步骤详情扩展——耗时/本步token增量/工具成败，供前端「思考中」指示与步骤流展示
    let stepDurationMs = 0;
    try {
      const now = Date.now();
      stepDurationMs = Math.max(0, now - d.lastStepTs);
      const stepToolSummary = toolCalls.map(tc => `${tc.toolName}(${JSON.stringify(tc.args ?? {}).slice(0, 120)})`).join('; ');
      // zx_20261214_3 B2（M18）：有工具调用时 toolResults 必须与 toolCalls 一一对应；缺结果判失败（不冒充成功）。
      const toolOk = toolCalls.length === 0 ? true : (toolResults.length === toolCalls.length && toolResults.every(tr => tr?.error == null));
      // E1 (2026-09-04_2): 附累计预算 band（跨 resume 累计口径）——前端预算带随步进实时判 band，band 越界即"质变点"脉冲
      // zx_20260910_5 M1b (X5): 单计数器（totalTokensUsed 恢复时已含历史），band 改用单一真源 budgetBandOf
      const budgetRatioCum = d.maxTokens > 0 ? d.totalTokensUsed / d.maxTokens : 0;
      const budgetBandNow = budgetBandOf(budgetRatioCum);
      // zx_20261205_2 A5：闸比例/档位单列（迁移宽限期可能仍按旧口径；展示用真值）。
      const gateRatioCum = d.maxTokens > 0 ? (d.tokenGateOnReal ? d.totalTokensUsed : d.legacyTokensUsed) / d.maxTokens : 0;
      // zx_20261205_2 A4「衡」：水位 = **最后一步的 promptTokens**（provider 实测整段 prompt）；
      //   usage 缺席才回退开局消息字符÷4。旧式「初始快照 + 累计 token」在累计修好后会重复相加。
      const water = contextWaterOf({ lastPromptTokens: d.prevPrompt, initialChars: d.ctxAssembledChars, windowTokens: d.ctxWindowForWater });
      const liveApproxTokens = water.tokens;
      const contextWaterPct = water.pct;
      eventBus.emit('task.step_finished', {
        taskId: d.taskId, task_id: d.taskId, projectId: d.projectId,
        step: computeStepsTotal(d.stepsTotalBase ?? 0, d.stepCount),
        duration_ms: stepDurationMs,
        text: (event.text ?? '').slice(0, 2000),
        toolCalls: stepToolSummary.slice(0, 500),
        tokens: stepTokens,
        token_delta: stepTokens,
        // zx_20261012_3 批二（「算得真」）：本步数字是否为"估"——前端/账本据此标注，不把推算当真值显示。
        tokensEstimated: stepDelta.estimated,
        toolOk,
        totalTokens: d.totalTokensUsed,
        budgetRatio: Number(budgetRatioCum.toFixed(4)),
        budgetBand: budgetBandNow,
        // zx_20261205_2 A5：闸实际所用的比例/档位（宽限期=legacy；展示仍看上面真值）。
        budgetGateRatio: Number(gateRatioCum.toFixed(4)),
        budgetGateBand: budgetBandOf(gateRatioCum),
        budgetGateMode: d.tokenGateOnReal ? 'real' : 'legacy',
        budgetMaxTokens: d.maxTokens,
        contextWaterPct,
        // zx_20261205_2 A4：水位来源（prompt=provider 实测 / estimate=usage 缺席时字符估）。
        contextWaterSource: water.source,
        // zx_20260904_7 I1 (2026-09-04): 实际 vs 预估 token 偏差%（跨 resume 累计，与预算 ratio 同源；无预估则空）
        estBiasPct: d.estTokens > 0 ? Math.round((d.totalTokensUsed / d.estTokens - 1) * 100) : undefined,
      }).catch(() => {});
      d.lastStepTs = now;
    } catch { /* 实时推送失败不影响执行主流程 */ }
    // zx_20261213_2 B3（F9）：本步模型调用成功（响应已到）⇒ 立即解除该端点的避让。
    try { if (d.modelBaseUrl) clearModelAvoidForTask(d.db, d.taskId, d.modelBaseUrl); } catch { /* 清理失败不阻断 */ }

    // 「令」的每步判据（zx_20261023_3 批一）：`ask_user` 软收尾；`paused` / 终态 ⇒ **真中止**。
    //   zx_20261021_2 D1 只认终态；`paused` 此前仅置 `askUserCalled` 旗标，要等整个多步循环结束才消费——
    //   实测暂停后仍跑 23 步。判据收在 `stop-signals.ts` 一处（与起跑前判据同源）。
    const curStatus = (d.db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(d.taskId) as { status: string } | undefined)?.status;
    const stop = stepStopVerdict(toolCalls.map((tc: { toolName: string }) => tc.toolName), curStatus);
    if (stop.askUser) d.askUserCalled = true;
    if (stop.abortReason) {
      try { d.controller.abort(new Error(stop.abortReason)); } catch {}
    }

    // 知足者富：追踪写入类工具调用
    for (const tc of toolCalls) {
      if (d.writeTools.has(tc.toolName)) d.writeToolCount++;
    }
    // zx_20260915 P0-1(d)：**本轮**文件改动次数（只数 write_file/edit_file，不含 finalize_task——
    // 后者是收口动作而非产出）。**非判据**，判据只有 realOutputEvidence 一把尺；
    // 记它只为复盘时区分"本轮全只读"与"本轮写了但文件被删"（`1113e215` 事后无法区分）。
    for (const tc of toolCalls) {
      if (tc.toolName === 'write_file' || tc.toolName === 'edit_file') d.fileMutationCount++;
    }

    // A1/A4: 工具循环检测 + A3 渐进降级
    let pushedThisStep = false;
    // zx_20260922 M2: **本步**非探索调用的指纹（去重交给 `advanceLoopRun`，此处不预判）。
    const stepFps: string[] = [];
    // zx_20261219_4 S5：探索类只读调用的完整指纹（仅用于同参重复提示，不入 A3 游程/配额）。
    const exploreFps: string[] = [];
    for (const tc of toolCalls) {
      if (d.disabledTools.has(tc.toolName)) continue;
      // 只读探索工具(含只读型 bash)不参与"同工具循环"检测（连续读不同文件属正常探索）
      if (!isExplorationCall(tc.toolName, tc.args)) {
        // zx_20260922 M1: 旧账记**工具名**（供 `failure_record`，含窗口/复位语义**逐字保留**）；
        //   新账记**完整调用身份**（供循环判据）。两本账问的不是同一件事，见声明处注释。
        d.recentToolNames.push(tc.toolName);
        pushedThisStep = true;
        if (d.recentToolNames.length > 8) d.recentToolNames.shift();
        stepFps.push(toolCallFingerprint(tc.toolName, tc.args));
      } else {
        exploreFps.push(fingerprintOfCall(tc.toolName, tc.args));
      }
      // zx_20260909 #7a: D3 闸的输入（判据 `isExplorationCall`，与上面配额账的尺同向不同源，见声明处注释）
      // zx_20260917 M5b·病根④: 工具的"混合类"由 `MIXED_SHELL_TOOLS` 出——**不再手写字面量**。
      //   本行是【尺一：计数】，`D3_GATE_TOOLS` 处是【尺二：处置】；两尺自此读同一份常量，不会再分家。
      if (MIXED_SHELL_TOOLS.has(tc.toolName) && isExplorationCall(tc.toolName, tc.args)) d.exploreCmdN++;
      // zx_20260916_1 M2: **A3 配额账**——收尾命令不吃额度，只读探索才吃（判据见 `countsTowardToolQuota`）。
      // 原 D2 (2026-09-03_1) 的"只读 bash 软配额"已删除：它在**同一个**计数点（`bcount>=20`）上另写
      //   一句"不会被硬禁用"，而 A3 在该点上**真硬禁用**——同一件事两处落点、其中一处文案是假的。
      //   文案现只在 `tool-registry.ts` 的 `quota.softMsg/hardMsg` 一处定义，且只描述闸门会做什么。
      // zx_20260916_3 M5（O-H）：计入的是**该工具所属的那本账**（`quotaKey`），不是工具自己——
      //   `bash` 与 `execute_command` 因此落到同一个计数器上。
      if (countsTowardToolQuota(tc.toolName, tc.args, { fileReadsExempt: readBoolSetting(d.db, 'engine.explore_quota_file_reads') })) {
        d.quotaLedger.add(toolRegistry.quotaKeyOf(tc.toolName));
      }

      // zx_20260922 M3: 原 A1 的「同参数去重」段已删——它在此处（每次调用）另算一本账，与下方
      //   A3 阶梯（每步一本账）判同一件事。合并后**唯一出闸口**在阶梯，文案取 A1 那句更可操作的。

      // A4: 重复读文件检测（连续读同一文件同一位置未写入→提示停止读取；不同 offset 分块读大文件属正常探索，不计数）
      if (tc.toolName === 'read_file') {
        const ra = tc.args as { filePath?: string; offset?: number };
        const fp2 = ra.filePath || '';
        const readKey = `${fp2}#${ra.offset ?? 0}`;
        if (readKey === d.lastReadFileKey) {
          d.sameFileReads.push(fp2);
          if (d.sameFileReads.length >= 3) {
            d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
              .run(crypto.randomUUID(), d.taskId, `[重复读取警告] 已连续${d.sameFileReads.length}次读取同一文件"${fp2.split('/').pop()}"的同一位置但尚未写入。请停止读取，用 write_file 将分析结论写入产出文件。`);
          }
        } else { d.lastReadFileKey = readKey; d.sameFileReads = [fp2]; }
      }
      // 写入类工具重置重复读计数
      if (d.writeTools.has(tc.toolName)) { d.sameFileReads = []; d.lastReadFileKey = ''; }
    }
    // 当前步未产生非探索调用（纯只读探索/写文件等）→ 连续性被打断，重置序列，避免旧序列残留反复触发降级告警
    if (!pushedThisStep) d.recentToolNames.length = 0;
    // zx_20260922 M2: 游程按**步**推进——一步一次，本步内并行了几条都只算一步；窗口由阈值派生，
    //   此处**无上限**（旧实现硬编码 8，见 `advanceLoopRun` 的 ⚠）。
    d.loopRun = advanceLoopRun(stepFps, d.loopRun);
    // zx_20261219_4 S5：同参只读重复提示（不改 A3 游程/配额、不暂停；每指纹一次）。
    try {
      const repeatHit = observeRepeatRead(repeatReadRunKey(d.taskId, d.runId), d.stepCount, exploreFps);
      if (repeatHit) {
        d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
          .run(crypto.randomUUID(), d.taskId, repeatReadNote(repeatHit));
        const rrow = d.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(d.taskId) as { context_json?: string } | undefined;
        const rctx = JSON.parse(rrow?.context_json || '{}') as { repeat_read_notes?: unknown };
        const prevNotes = Array.isArray(rctx.repeat_read_notes) ? rctx.repeat_read_notes : [];
        const nextNotes = [...prevNotes, { step: repeatHit.step, firstStep: repeatHit.firstStep, call: repeatHit.fp.slice(0, 160) }].slice(-8);
        d.db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json, '{}'), '$.repeat_read_notes', json(?)) WHERE id = ?")
          .run(JSON.stringify(nextNotes), d.taskId);
      }
    } catch { /* 重复只读提示 best-effort */ }
    const continuousSame = d.loopRun.len;
    const toolLoopWarn = d.projectThresholds.toolLoopWarn;
    const toolLoopHard = d.projectThresholds.toolLoopHard;
    if (continuousSame >= toolLoopWarn) {
      // zx_20260922 M4: 三处文案一律带**命中的那个指纹**（`describeToolCall` 出可读形）——
      //   旧文案只有工具名（"连续6次调用bash"），误报时判读者无从复核；带上指纹后可一眼证伪。
      const hitCall = describeToolCall(d.loopRun.fp);
      // 级别1: 软警告（warn~hard之间）——流模式下跳过软干预
      // zx_20260922 M3: 文案取原 A1 那句（"结果不会改变…"比"请改变策略"更能让模型立刻换个做法）；
      //   计量单位随之由「次（调用）」改为「步」——与梯子同源（一步一次，见 `advanceLoopRun`）。
      if (continuousSame < toolLoopHard) {
        if (!d.flowState.inFlow) {
          d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
            .run(crypto.randomUUID(), d.taskId, `[A3降级·级别1] 已连续${continuousSame}步重复同一调用(${hitCall})。结果不会改变，请改用其他策略或直接产出（可改用 read_file/search_content，或改写命令）。`);
        }
      }
      // 级别2: 安全暂停（≥hard）——硬暂停不受流模式影响
      else {
        d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
          .run(crypto.randomUUID(), d.taskId, `[A3降级·级别2] 连续${continuousSame}步重复同一调用(${hitCall})，任务已暂停等待人工介入。`);
        d.degradationLevel = 3;
        // zx_20260909_1 M1(A1 空性·如实/王阳明·该说必说到): 需人工介入暂停→通知创建人(im.notify_pause_needed 门控; 用户主动暂停不经此)。
        //   zx_20260917 M1: 状态/因/事件/告知由 `pauseTask` 一次写全，`note` 即原告知文案。
        pauseTask(d.db, { taskId: d.taskId, reason: PAUSE_REASON_TOOL_LOOP, note: `连续${continuousSame}步重复同一调用(${hitCall})，疑似工具循环；请改用 read_file/search_content 或改写命令，不要重复同一调用` });
        // 真正中止运行中的 generateText（复用 interrupt 的 AbortController 链路）
        try { d.controller.abort(new Error('工具循环硬暂停')); } catch {}
      }
    } else if (continuousSame === 0) {
      d.degradationLevel = 0;
    }

    // zx_20261213_1 F24 / zx_20261213_3 S5「早点收口」+ zx_20261218_3 S1「三级升级 + 落账」：
    //   连续只读探索步——到阈值提示落笔（L1 文案仍由 `buildConcludeHintText` 出，与现状逐字一致；
    //   L2/L3 由 `buildConcludeHintEscalation` 出），每级只响一次、非只读步归零、触发事实落
    //   `context_json.conclude_hint`。判据与文案**只在** `step-budget`
    //   （`shouldInjectConcludeHint` / `buildConcludeHintText` / `buildConcludeHintEscalation`）；
    //   阈值可配（setting `engine.conclude_readonly_steps`，缺省 20）。本处只调唯一注入实现。
    const readOnlyNow = classifyReadOnlyStep(toolCalls);
    applyConcludeHintEscalation(d, readOnlyNow);
    // zx_20261105_1 M6：探索配额/收敛闸的**逐调用拒绝**发生在工具桩内、不经过 `tools/shell.ts`，
    //   故在这里补一条运行证据（`ok:0` + `deny_kind=exploration_limit`）。判据与桩同源
    //   （`isExplorationCall`），工具回给模型的 JSON 仍由桩产出、逐字节不变。
    // zx_20261127_4 B3-b：单文件自检的豁免开关与计数尺**同一处取值**（`engine.explore_quota_file_reads`），
    //   两处各读一次也只是读同一个键；此处读一次传下去，避免桩内再判一遍语义。
    const fileReadsExempt = (() => { try { return readBoolSetting(d.db, 'engine.explore_quota_file_reads'); } catch { return false; } })();
    const capNonExploration = (k: string, reason: string): void => {
      const inner = makeNonExplorationCappedTool(k, d.toolMap[k] as ToolStubLike, reason, { fileReadsExempt });
      d.toolMap[k] = {
        ...inner,
        execute: async (args: unknown, opts?: unknown) => {
          const out = await inner.execute(args, opts);
          // 放行了的"单文件自检"不是拒绝，不得记 `deny_kind=exploration_limit`（否则运行证据里凭空多一笔拒绝）。
          if (isExplorationCall(k, args) && !(fileReadsExempt && isExplicitSingleFileRead(args))) {
            const cmd = (args as { command?: unknown } | undefined)?.command;
            recordRuntimeEvidence(d.db, {
              taskId: d.taskId, tool: k,
              command: typeof cmd === 'string' ? cmd : undefined,
              ok: false, denyReason: reason, denyKind: 'exploration_limit',
            });
            // zx_20261207_2 S3「闸」：探索配额耗尽后模型仍反复 grep（S6 254 步 / S7 102 步空转）。
            //   同一 run 内第 5 次探索拒绝 ⇒ 暂停并 abort，避免继续烧步数/token；新 run 从 0 起。
            //   不抬配额、不改预算默认值；只把“已经证明无效的继续试”停掉。
            //   计数在 `ExploreQuotaLedger`（实例每 run 新建；额度续算、拒绝计数不续）——执行体不增行。
            if (d.quotaLedger.noteDenial() === 5) {
              // zx_20261217_1 B2（修 M-23）：熔断**不再暂停任务**（真标本 S6 被配额熔断 paused，靠人工恢复）。
              //   改为：落一条明确限流提示，探索类调用继续按配额拒绝（同一把尺），任务保持运行以便用
              //   write_file / edit_file / finalize_task 等非探索工具收尾。
              try {
                d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
                  .run(crypto.randomUUID(), d.taskId, '[配额熔断] 本 run 已连续 5 次探索配额拒绝（grep/ls 等探索类调用）。探索类调用已限流（继续按配额拒绝）；请改用 read_file / search_content / list_files 或 write_file / edit_file 收尾，任务继续运行。');
              } catch { /* 留痕失败不阻断 */ }
            }
          }
          return out;
        },
      };
    };

    // A3: 工具配额限制（软警告 + 硬限制禁用）
    // zx_20260916_3 M5（O-H · D4）: 判定（软只响一次 / 到硬线）由真账本 `ExploreQuotaLedger.gate` 出——
    //   本处只落动作。到硬线时按**同账工具一并禁用**（`quotaKeyPeers`）：只禁被调用的那一个，
    //   同账的另一半（bash ↔ execute_command）仍能继续吃这本账 ⇒ 账没归成一本。
    // zx_20261204_9 S9「度」：探索配额派生键由**一处**决定（规划父任务的子任务按 `plan_profile` 派生）。
    //   本步所有工具共用同一键，避免 574/622 两处各写一份判定；父任务只读一次。
    const exploreQuotaKey = quotaKeyOfTask(d.db, d.taskId, d.planProfile, d.archetype);
    // zx_20261205_3 D2：附言恢复补额（只读 context，不写；写口在 task:resume）。
    const exploreGrant = (() => {
      try {
        const row = d.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(d.taskId) as { context_json?: string } | undefined;
        return readExplorationGrant(JSON.parse(row?.context_json || '{}'));
      } catch { return 0; }
    })();
    // zx_20261213_1 F22：探索硬上限可配（engine.exploration_hard_cap；0/缺省 = 按步数派生）。
    const exploreHardCap = (() => {
      try {
        const r = d.db.prepare("SELECT value FROM wa_settings WHERE key = 'engine.exploration_hard_cap'").get() as { value?: string } | undefined;
        return Math.max(0, Math.floor(Number(r?.value) || 0));
      } catch { return 0; }
    })();
    for (const tc of toolCalls) {
      const baseLimit = toolRegistry.getQuota(tc.toolName);
      if (!baseLimit) continue;
      // zx_20261104_1 M4（G4 取于民有度）：探索配额**按本次总步数派生**，不再读静态 12/20——
      //   唯一派生口在 tool-registry（比例表在 step-budget 纯函数）。其余工具照旧读 meta 配额。
      const limit = toolRegistry.quotaKeyOf(tc.toolName) === SHELL_EXPLORE_QUOTA_KEY
        ? deriveShellExploreQuota(d.maxSteps, d.archetype, exploreQuotaKey, exploreGrant, exploreHardCap)
        : baseLimit;
      const action = d.quotaLedger.gate(toolRegistry.quotaKeyOf(tc.toolName), limit);
      if (action.softMsg) {
        d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
          .run(crypto.randomUUID(), d.taskId, action.softMsg);
      }
      if (action.hard) {
        // zx_20260922_1 M1（F3）: 处置**按 D3 的同一把尺分流**——混合类 shell（`MIXED_SHELL_TOOLS`）
        //   同一工具既能探索也能收尾，整工具拉黑会把跑测试/构建/`git commit` 一并弹回（第二只标本的
        //   6 次收尾命令正是这样被误伤的）；只有"每一次调用都是探索"的工具才整工具拉黑。
        //   至此 A3 与 D3 对**同一本账**说同一句话（此前 A3 说"两者一并禁用"、D3 说"收尾照常放行"）。
        const peers = toolRegistry.quotaKeyPeers(tc.toolName).filter((k) => d.toolMap[k] && !d.disabledTools.has(k) && !d.cappedTools.has(k));
        if (peers.length > 0) {
          const purePeers = peers.filter((k) => !MIXED_SHELL_TOOLS.has(k));
          const mixedPeers = peers.filter((k) => MIXED_SHELL_TOOLS.has(k));
          for (const k of purePeers) {
            d.disabledTools.add(k);
            // 替换为"已禁用"桩而非删除，避免模型继续调用时 AI SDK 抛 "unavailable tool" 硬错误
            d.disableToolGracefully(k, `工具 ${k} 已因配额耗尽被禁用，请改用其他可用工具或直接产出结果。`);
          }
          for (const k of mixedPeers) {
            // ⚠ 记进 `cappedTools` 而**非** `disabledTools`：该工具仍然可用（见其声明处注释）
            d.cappedTools.add(k);
            capNonExploration(k, explorationDenialReason(k, limit.hard, 'quota'));
          }
          const parts: string[] = [];
          if (purePeers.length > 0) parts.push(`已禁用 ${purePeers.join('、')}`);
          if (mixedPeers.length > 0) parts.push(`${mixedPeers.join('、')} 收窄为「只拒探索类调用（ls/cat/find 等），收尾命令照常」`);
          if (parts.length > 0) {
            d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
              .run(crypto.randomUUID(), d.taskId, `${limit.hardMsg}\n${parts.join('；')}`);
          }
        }
      }
    }

    // zx_20260904_5 D3 (2026-09-04): 命令/搜索高频探索 → 硬禁用 search/execute/bash（保留 read_file 与产出/收尾；消息与硬行为一致）
    // zx_20260909 #7a 修: 阈值只计"探索类"命令——跑测试/py_compile/git 提交等合法收尾命令此前也累计
    //   把 execute_command/bash 一起硬停, 致 M2 子 agent 在收尾需 git add/commit 时被误伤卡住。现跑测试/git 不再触发。
    // zx_20260916_1 M2: 闸值口径不变（`isExplorationCall`，zx_20260909 #7a 已定的尺），本轮不动 D3。
    // zx_20260917 M5b·病根④: **处置按同类分两路**（原为整片 `killKeys` 拉黑——两把尺正是在此分家）：
    //   纯探索工具（`search_content`/`search_web`）——每一次调用都是探索 ⇒ 整工具禁用与逐调用拒**同义**，保持拉黑；
    //   混合类 shell 工具（`bash`/`execute_command`）——同一工具既能探索也能收尾 ⇒ **只能逐调用拒**。
    //   原写法把两者一起拉黑，收尾命令（跑测试/`git commit`）也一并弹回：第二只标本上 6 次收尾命令全被拒，
    //   只能 `ask_user` 请"特权执行"——38 秒往返，且须人在电脑前（§1.4-Ⅱ）。
    const cmdN = d.exploreCmdN;
    // zx_20261113_2 M10：D3 硬线与 A3 配额**同源派生**——不再手写 15，避免「软 12 / 硬 15 / A3 硬 20」三本账。
    const convergeHard = deriveShellExploreQuota(d.maxSteps, d.archetype, exploreQuotaKey, exploreGrant, exploreHardCap).hard;
    if (cmdN >= convergeHard) {
      const pureKeys = D3_GATE_TOOLS.filter((k) => d.toolMap[k] && isExplorationToolAlways(k) && !d.disabledTools.has(k));
      const cappedKeys = D3_GATE_TOOLS.filter((k) => d.toolMap[k] && !isExplorationToolAlways(k) && !d.cappedTools.has(k));
      for (const k of pureKeys) {
        d.disabledTools.add(k);
        d.disableToolGracefully(k, `工具 ${k} 已因命令高频探索(≥${convergeHard}次)硬禁用；请聚焦产出（write_file/finalize），确需读取用 read_file。`);
      }
      for (const k of cappedKeys) {
        d.cappedTools.add(k);
        capNonExploration(k, explorationDenialReason(k, convergeHard, 'converge'));
      }
      const parts: string[] = [];
      if (pureKeys.length > 0) parts.push(`已禁用 ${pureKeys.join('、')}`);
      if (cappedKeys.length > 0) parts.push(`${cappedKeys.join('、')} 收窄为「只拒探索类调用（ls/cat/find 等），收尾命令照常」`);
      if (parts.length > 0) {
        d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
          .run(crypto.randomUUID(), d.taskId, `[探索收敛] 探索类调用已 ≥${convergeHard} 次：${parts.join('；')}。请立即聚焦 write_file 产出并 finalize。（不占探索配额的出路仍可用：read_file / search_content / list_files）`);
      }
    }

    // 失败风险追踪（为之于未有）：连续错误/无进展/工具错误率
    const hasOutput = !!event.text || toolCalls.length > 0;
    if (!hasOutput) d.noProgressSteps++;
    else d.noProgressSteps = 0;

    // 无为而治：流模式进展评估（每步结束后，进展=有文本输出或写入类工具）
    d.flowState.hadProgressThisStep = !!event.text || toolCalls.some(tc => d.writeTools.has(tc.toolName));
    evaluateFlowMode(d.flowState);

    // A4: 无进展硬暂停——连续 N 步无任何输出/工具调用→暂停止损（项目级自适应阈值 noProgressHard）
    if (d.noProgressSteps >= d.projectThresholds.noProgressHard) {
      d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
        .run(crypto.randomUUID(), d.taskId, `[无进展暂停] 连续${d.noProgressSteps}步无任何输出或工具调用，任务已暂停。请在恢复后检查执行策略，避免继续空转。`);
      d.degradationLevel = 3;
      // zx_20260909_1 M1(A1): 无进展硬暂停→通知创建人（zx_20260917 M1：同经 `pauseTask` 一次写全）
      pauseTask(d.db, { taskId: d.taskId, reason: PAUSE_REASON_NO_PROGRESS, note: `连续${d.noProgressSteps}步无任何输出或工具调用，疑似空转` });
      try { d.controller.abort(new Error('无进展硬暂停')); } catch {}
    }

    // zx_20261214_3 B2（M18）：缺 tool 结果也计入失败（与 toolOk 同尺）。
    const missingToolResultCount = Math.max(0, toolCalls.length - toolResults.length);
    const stepErrors = toolResults.filter(r => r.error != null).length + missingToolResultCount;
    d.toolErrorCount += stepErrors;
    d.toolCallCount += toolCalls.length;
    if (stepErrors > 0) d.consecutiveErrors++;
    else d.consecutiveErrors = 0;

    // 意义即使用：记录每个工具调用的成功/失败（供自适应描述）——这一层**仍是逐调用**
    const stepToolNames: Array<{ toolName: string }> = [];
    for (let i = 0; i < toolCalls.length; i++) {
      const tc = toolCalls[i]!;
      const tr = toolResults[i];
      const hasError = tr === undefined || tr.error != null;
      stepToolNames.push({ toolName: tc.toolName });
      try { recordToolUsage(d.db, d.projectId, d.archetype, tc.toolName, !hasError); } catch {}
    }
    // C2.1 · zx_20261021_4 批六：执行追踪事件**每步一条**。旧写法在工具循环里逐调用写，
    //   且每次都带**整步** `stepTokens` ⇒ 一个 5 工具步聚合后 token 虚高 5 倍，追踪里"步"也退化成"工具调用"。
    //   工具名经 `stepEventToolLabel` 去重合并（纯文本步如实标「（无工具）」），token 只记一次。
    // zx_20261214_3 B2（M4）：补真实 duration / toolCallId（此前恒 0 / ''）；纯文本步 toolCallId 如实为空。
    const stepToolCallIds = toolCalls.map(tc => tc.toolCallId).filter((id): id is string => typeof id === 'string' && id.length > 0).join(',');
    try { logStepExecution(d.db, d.taskId, d.projectId, { toolName: stepEventToolLabel(stepToolNames), tokens: stepTokens, duration: stepDurationMs, toolCallId: stepToolCallIds }); } catch {}

    // 每5步评估失败风险，中高风险注入预警
    if (d.stepCount % 5 === 0 && d.stepCount > 0) {
      const risk = assessFailureRisk({
        consecutiveErrors: d.consecutiveErrors, noProgressSteps: d.noProgressSteps,
        tokenBurnRate: stepTokens,
        toolErrorRate: d.toolCallCount > 0 ? d.toolErrorCount / d.toolCallCount : 0,
        stepsRemaining: d.maxSteps - d.stepCount,
      });
      if (risk.level === 'high') {
        d.db.prepare(
          "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
        ).run(crypto.randomUUID(), d.taskId, `[失败风险: ${risk.level}] ${risk.factors.join('; ')}。请检查执行策略，避免继续无效尝试。`);
        // Phase B (2026-08-28 zx_1): 失败风险实时透出（为之于未有——风险萌芽即提示）
        try { eventBus.emit('task.execution_signal', { taskId: d.taskId, task_id: d.taskId, projectId: d.projectId, signalType: 'risk', level: risk.level, message: risk.factors.join('; ') }).catch(() => {}); } catch {}
      } else if (risk.level === 'medium' && !d.flowState.inFlow) {
        d.db.prepare(
          "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
        ).run(crypto.randomUUID(), d.taskId, `[风险提示: ${risk.level}] ${risk.factors.join('; ')}`);
        // Phase B (2026-08-28 zx_1): 失败风险实时透出（为之于未有——风险萌芽即提示）
        try { eventBus.emit('task.execution_signal', { taskId: d.taskId, task_id: d.taskId, projectId: d.projectId, signalType: 'risk', level: risk.level, message: risk.factors.join('; ') }).catch(() => {}); } catch {}
      }
    }

    // 合抱之木：动态复杂度升级（任务比预期难时提示，只提示一次）
    if (!d.complexityUpgraded && d.stepCount % 5 === 0 && d.stepCount > 0) {
      const upgrade = reassessComplexityDuringExecution({
        originalLevel: d.complexityLevel,
        currentSteps: d.stepCount,
        cumulativeTokens: d.totalTokensUsed,
        envErrors: d.toolErrorCount,
        // zx_20261222_1 W4（M-01）：阈值参照任务自身估算（估 1.88M 的任务不在 1.36M 报「超预期」）。
        estimatedTokens: d.estTokens,
      });
      if (upgrade) {
        d.complexityUpgraded = true;
        d.db.prepare(
          "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
        ).run(crypto.randomUUID(), d.taskId, `[复杂度升级] ${upgrade.reason}，升级为${upgrade.newLevel}任务（当前已 ${d.stepCount} 步；这不是步数上限，必要时拆子任务）。可继续深入执行。`);
        // Phase B (2026-08-28 zx_1): 复杂度升级实时透出（合抱之木——任务比预期难时提示）
        try { eventBus.emit('task.execution_signal', { taskId: d.taskId, task_id: d.taskId, projectId: d.projectId, signalType: 'complexity', message: `${upgrade.reason}，升级为${upgrade.newLevel}任务（当前已 ${d.stepCount} 步；这不是步数上限，必要时拆子任务）` }).catch(() => {}); } catch {}
      }
    }

    // 省察克治：每5步检测目标偏离（王阳明·省察克治——时时反省，偏离即纠）
    // zx_20261221_1 S2（M-02）：整段（判定 → 豁免 → 终局提醒/软重启）外移为 `evaluateGoalDeviationStep`，
    //   可由受控回归用真实现直跑；此处只置步号门槛（与原先的外层条件逐字同形）。
    if (d.taskGoal?.goal && d.stepCount % 5 === 0 && d.stepCount > 0 && d.stepCount < d.maxSteps) {
      try { await evaluateGoalDeviationStep(d); } catch {}
    }

    // 知足者富：每3步检查是否已充分完成，引导早停（每任务只提示一次）
    if (!d.sufficiencyHintFired && d.stepCount % 3 === 0 && d.stepCount > 0 && d.writeToolCount > 0) {
      const delivCount = (d.db.prepare('SELECT COUNT(*) as c FROM wa_deliverables WHERE task_id = ?').get(d.taskId) as { c: number }).c;
      const hasDeliverable = realOutputEvidence(d.db, d.taskId);
      const sufficiency = checkSufficiency({
        stepIndex: d.stepCount,
        maxSteps: d.maxSteps,
        hasDeliverable,
        writeToolCount: d.writeToolCount,
      });
      if (sufficiency.isSufficient) {
        d.sufficiencyHintFired = true;
        d.db.prepare(
          "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
        ).run(crypto.randomUUID(), d.taskId, generateSufficiencyHint(sufficiency));
        // Phase B (2026-08-28 zx_1): 充分性早停实时透出（知足者富——已充分完成时提示收尾）
        try { eventBus.emit('task.execution_signal', { taskId: d.taskId, task_id: d.taskId, projectId: d.projectId, signalType: 'sufficiency', message: generateSufficiencyHint(sufficiency) }).catch(() => {}); } catch {}
      }
    }
    // A7: 末步强制产出——剩余步数≤预留线且无产出物时，真正移除探索类工具，强制产出
    // zx_20261104_1 M4：固定 3 步对 60+ 步预算太薄（收尾可能要跑测试/补产出），改按上限派生
    //   `max(3, ceil(maxSteps*0.1))`；10 步以内仍为 3，与旧行为一致。
    // zx_20261223_1 S4：把末步强制产出守卫的表达式抽成**同源**判定 `forceOutputWillFire`——
    //   既用于此处守卫，也传给下方 `stepPaceVerdict({ ..., forceOutputActive })`：守卫不会触发
    //   （如写探针使 `writeToolCount > 0`）时，step-pace 不得在末步预留区静默，避免「双沉默」到撞顶。
    //   守卫条件本身不变（只看「无交付物且无写工具」，不误伤已写代码的普通任务）。
    const reserveSteps = stepReserveStepsOf(d.maxSteps);
    const inReserveZone = d.maxSteps - d.stepCount <= reserveSteps && d.stepCount > 0;
    // zx_20261223_2 B3（M-18）：`delivCount` 查询只在末步预留区执行（`wa_deliverables` 无 task_id 索引，3,540 行，
    //   旧版每步无条件 COUNT 全表扫）；区间外 `forceOutputWillFire` 恒 true（step-pace 只在预留区读它，行为逐位不变）。
    const delivCount = inReserveZone
      ? (d.db.prepare('SELECT COUNT(*) as c FROM wa_deliverables WHERE task_id = ?').get(d.taskId) as { c: number }).c
      : -1;
    const forceOutputWillFire = inReserveZone ? (delivCount === 0 && d.writeToolCount === 0) : true;
    if (inReserveZone) {
      if (forceOutputWillFire) {
        // zx_20261215_1 B2（M-09）：末步强制产出只保留**产出/收尾类**工具——去掉 `read_file` 与 `execute_command`
        //   （旧名单保留它们，真标本 cdc12813 里模型在末步提示后仍连发 read_file 直至用尽步数，强制产出落空）。
        // zx_20261217_3 B2（M-30/M-31）：`execute_command` 保留但收窄为**收尾白名单**（git add/commit、typecheck/build、
        //   rr 测试、轻量只读）；否则 S6 式任务在末步预留里连构建/提交都做不了，只能写 handoff+ask_user 求续跑。
        // （保留集 `OUTPUT_ONLY_TOOLS` 已提升到模块级导出——提示、禁用循环与 rr 同读一份名单）
        // zx_20261218_12 S7（M-11）：「已禁用」名单改为**当前真实被禁用的非保留工具集合**——
        //   旧提示只报本轮新增 `removed`，第二次注入时它就是空的 ⇒ 写「已禁用: 无」而 read_file 仍被拒。
        disableStepCapExploreTools({ toolMap: d.toolMap, disabledTools: d.disabledTools, disableToolGracefully: d.disableToolGracefully });
        const disabledNow = stepCapDisabledTools({ toolMap: d.toolMap, disabledTools: d.disabledTools });
        const execStub = d.toolMap['execute_command'] as (ToolStubLike & { [STEP_CAP_EXEC_GUARD]?: boolean; [HARD_CAP_GIT_GUARD]?: boolean }) | undefined;
        if (execStub && typeof execStub.execute === 'function' && !execStub[STEP_CAP_EXEC_GUARD] && !execStub[HARD_CAP_GIT_GUARD]) {
          const inner = execStub;
          d.toolMap['execute_command'] = {
            ...inner,
            execute: async (args: unknown, opts?: unknown) => {
              const rawCmd = (args as { command?: unknown } | undefined)?.command;
              const cmd = typeof rawCmd === 'string' ? rawCmd : '';
              if (!isStepCapClosingCommand(cmd)) {
                return JSON.stringify({
                  error: '[末步预留] 仅放行收尾命令：git add -- <路径> / git commit -m "<说明>" -- <路径>、typecheck/build、rr 测试与轻量只读；其它命令已禁用，请 edit_file/write_file/finalize_task 收尾。',
                  deny_kind: 'step_cap_tool',
                });
              }
              return inner.execute(args, opts);
            },
            [STEP_CAP_EXEC_GUARD]: true,
          };
        }
        // zx_20261130_4 S5：剩余工作取**进度**（working_memory → history_summary → 本轮末步），
        //   不把整段 task_goal.goal 当"还没做"。
        let progressText = '';
        try {
          const c = JSON.parse(String((d.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(d.taskId) as { context_json?: string } | undefined)?.context_json || '{}')) as Record<string, unknown>;
          progressText = stepCapRemainingText({
            workingMemory: typeof c.working_memory === 'string' ? c.working_memory : '',
            historySummary: typeof c.history_summary === 'string' ? c.history_summary : '',
            lastStep: d.textWritten.slice(-300),
          });
        } catch { /* 读不到进度 ⇒ 不编剩余 */ }
        d.db.prepare(
          "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
        // zx_20260916_1 M4 (#5): 撞顶须如实告知。原文案只说"剩余步数不足3步"（事实），
        //   却不说"没做完"这一后果——模型据此收尾时会把半成品当交付，用户也从交付文本里看不出来。
        //   措辞为**条件式**：此刻尚未被截（可能还剩 1-3 步就完成），写死"已被截"即预言；
        //   真正"已被截"的断言在收口处按实际步数判定（step-budget.stepsCapReached）后进交付文本。
        ).run(crypto.randomUUID(), d.taskId, `[末步强制产出] 已进入末步预留（剩余 ${d.maxSteps - d.stepCount} 步 ≤ 预留 ${reserveSteps} 步；步数上限 ${d.maxSteps}，已用 ${d.stepCount}）且尚未产出。${stepCapDisabledLine(disabledNow)}。保留: ${[...OUTPUT_ONLY_TOOLS].join(', ')}。请立即用 write_file 写入产出文件，然后 finalize_task 结束任务。**若目标未能全部完成，本次执行即是被上限所截**——须在收尾回复中如实说明未完成部分，勿视为交付完成。[收口提醒] 若产出已齐，先 finalize_task；不要重新探索。${progressText ? `剩余工作：${progressText.slice(0, 200)}` : ''}`);
      }
    }
    // 预算追踪 + 强制执行
    try {
      const ctxJson = JSON.parse((d.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(d.taskId) as { context_json: string })?.context_json || '{}');
      // zx_20261205_2 A5：展示/账单用真值（`usage_accounting_v2` 缺省开）；关闭时回旧口径。
      //   旧口径另落 `legacy_usage`，供续跑宽限期闸恢复（不参与展示）。
      const accTokens = d.usageAccountingV2 ? d.totalTokensUsed : d.legacyTokensUsed;
      const accPrompt = d.usageAccountingV2 ? d.totalPromptTokens : d.legacyPromptTokens;
      const accComp = d.usageAccountingV2 ? d.totalCompletionTokens : d.legacyCompletionTokens;
      const accCost = d.usageAccountingV2 ? d.totalCostUsed : d.legacyCostUsed;
      ctxJson.tokens_used = accTokens;
      // zx_20261214_3 B2（M10）：累计步数基线随任务走——pause/resume/让位保留（续号），真 retry 由 carryRetryContext 丢弃。
      ctxJson.steps_total = computeStepsTotal(d.stepsTotalBase ?? 0, d.stepCount);
      ctxJson.legacy_usage = { prompt: d.legacyPromptTokens, completion: d.legacyCompletionTokens, tokens: d.legacyTokensUsed, cost: d.legacyCostUsed };
      // zx_20261012_3 批二（「算得真」）：若本步数字是"估"的（provider 未回 usage），累计一步计数——
      //   事后据 `tokens_estimated_steps` 即可辨"这笔 tokens_used 里有多少是推算，而非测量"（只增，不覆盖）。
      if (estimatedStep) ctxJson.tokens_estimated_steps = (Number(ctxJson.tokens_estimated_steps) || 0) + 1;
      // Phase (2026-08-28 zx_4 修复): 每步写回 input/output token，跨执行累计正确（避免超时失败后 cost_estimate 丢失 input/output token 导致成本低估）
      if (!ctxJson.cost_estimate) ctxJson.cost_estimate = {};
      ctxJson.cost_estimate.inputTokens = accPrompt;
      ctxJson.cost_estimate.outputTokens = accComp;
      // D1 (2026-09-04) → zx_20260910_5 M1b (X5) 订正：累计口径改为**单计数器**。
      // 原实现 `budgetAccumStart(← budget_accum 历史) + totalTokensUsed(恢复时已含历史)` 跨 resume 双计，
      // 真库实测 budget_usage_ratio 最高 20.96（2096%），令恢复过的任务开头即可能落 band 5 被禁工具
      // （疑为「反复恢复反复暂停」的成因之一）。现 totalTokensUsed 即唯一累计源，与费用侧同口径。
      // zx_20261205_2 A5：闸按 `token_gate_on_real_usage` 选值（缺省关 ⇒ 仍按旧口径，迁移宽限）；
      //   展示/落账的 `budget_usage_ratio` / `cost_usage_ratio` 始终是真值。
      const gateOnReal = d.tokenGateOnReal;
      const cumUsed = gateOnReal ? d.totalTokensUsed : d.legacyTokensUsed;
      const realUsed = d.totalTokensUsed;
      const ratio = d.maxTokens > 0 ? (cumUsed / d.maxTokens) : 0;
      const realRatio = d.maxTokens > 0 ? (realUsed / d.maxTokens) : 0;
      ctxJson.budget_usage_ratio = realRatio;
      ctxJson.budget_gate_ratio = ratio;
      ctxJson.budget_gate_mode = gateOnReal ? 'real' : 'legacy';
      // budget_accum 保留写回（下游 legacy 版本探测仍在读），语义为「本次执行累计（真值）」。
      ctxJson.budget_accum = realUsed;
      // zx_20260910_5 M1: 费用累计——同一开关选真值/旧值；`cost_used` 始终写真值。
      const cumCost = gateOnReal ? d.totalCostUsed : d.legacyCostUsed;
      const realCost = d.totalCostUsed;
      const costRatio = d.costGateActive && d.maxCost > 0 ? (cumCost / d.maxCost) : 0;
      const realCostRatio = d.costGateActive && d.maxCost > 0 ? (realCost / d.maxCost) : 0;
      ctxJson.cost_usage_ratio = realCostRatio;
      ctxJson.cost_gate_ratio = costRatio;
      ctxJson.cost_used = realCost;
      ctxJson.cost_gate_active = d.costGateActive;
      // zx_20260910_6 M1: 来源随步进一并回写（M1 起 GUI 三分支判据之一）
      ctxJson.cost_budget_src = d.costSrc;
      // zx_20261104_1 M6: 三态原因与布尔**同处落库**——GUI 只读这一个值就能说清「有效 / 没设上限 / 设了但没单价」，
      // 不必再从 cost_gate_active + cost_budget_src 两个字段各自猜（旧任务无此字段时 GUI 仍按两字段回退）。
      ctxJson.cost_gate_reason = costGateReasonOf(d.costSrc, d.costGateActive);
      d.db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctxJson), d.taskId);

      // E3 (2026-09-03): 成本闸前置 + 预算策略收敛（知止不殆）
      //  - 60%/75% 两档提前收敛（每档只提示一次，band 变化才触发，避免每步刷屏）
      //  - 95% 不禁 edit_file 一刀切：允许完成「当前进行中的原子改动」再收尾（防中途实现被卡）
      //  - 98% 硬上限：真正禁用 edit_file 并强制产出
      // zx_20260910_5 M1: Token 与费用双闸——各算各的 band，取较严者（任一先到即触发），共用同一 band/gate；
      // 触发源(bandSrc)如实标注，防消息把费用触发说成 Token 触发（名实相符）
      const prevBand = Number(ctxJson.budget_warn_band) || 1;
      const tokenBand = budgetBandOf(ratio);
      const costBand = budgetBandOf(costRatio);
      const band = Math.max(tokenBand, costBand);
      const bandSrc = costBand > tokenBand ? '费用' : costBand < tokenBand ? 'Token' : 'Token/费用';
      const bandPct = band >= 5 ? '98%以上' : band >= 4 ? '95%' : band >= 3 ? '75%' : '60%';
      // zx_20260922_1 M6（F8）: `budget_warn_band` 是**「预算到没到顶」的唯一真源**——
      //   禁用侧（下方 band>=4/band>=5 分支）与放行侧（`tools/control.ts` 的 `forcedByBudget`、
      //   本文件收口段的 `prematureEnd`）**读的都是这一个值**，谁都不许拿 `budget_usage_ratio`
      //   或 `cost_usage_ratio` 单独再判一次。病根：此前放行侧只读 Token 尺，而禁用侧读双尺取严
      //   ⇒ 费用尺爆表把工具禁光的同时，闸门判"没到顶"照常拦收口 = 夹死（真库标本 `a290ae2b`）。
      //   语义：band 4 = 95% 档（系统首次宣告"预算超限"），band 5 = 98% 档（硬上限）。
      ctxJson.budget_warn_band = band;
      const insertBudgetMsg = (text: string) => {
        d.db.prepare(
          "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
        ).run(crypto.randomUUID(), d.taskId, text);
      };

      // zx_20261210_2 S5（毛选·知止）：可配置预算硬闸——token/费用取严后超过阈值即**真暂停**
      //   （既有 band 4/5 只禁工具不停止运行，真库曾出现 4M 预算跑到 9.45M/236%）。0=关。
      // zx_20261210_3 S2（同一把尺）：硬闸输入取**真实用量**（`realRatio/realCostRatio`），
      //   不再用迁移宽限的 legacy 口径（`ratio/costRatio`）。病根：`engine.token_gate_on_real_usage=false`
      //   时两者可差两个数量级（真库 `71615725` 真实 ¥20.02/¥20（100%）、旧口径 3%），
      //   而本闸的语义是「真实用量知止」——`zx_20261210_1` 登记的 9.45M/4M（236%）标本
      //   正是被旧口径放过的那一类。band/工具禁用的迁移宽限**不动**（那是另一件事）。
      //   ⚠ 如实：`71615725` 的 token 暴涨主因是暂停后作业自启（S1 修），不是本闸在该时刻该停——
      //     它到 100% 时本就未到 2 倍阈值；本条修的是「真值 236% 时闸仍按 3% 判」这一口径错位。
      try {
        const rawHard = (d.db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(BUDGET_HARD_PAUSE_RATIO_KEY) as { value?: string } | undefined)?.value;
        const overRatio = Math.max(realRatio, realCostRatio);
        // 文案的来源与用量同取真值——判据用什么口径，话就说什么口径（不把 Token 触发说成费用）。
        const hardSrc = realCostRatio > realRatio ? '费用' : realRatio > realCostRatio ? 'Token' : 'Token/费用';
        const hard = shouldHardPauseBudget(overRatio, rawHard);
        if (hard.pause) {
          const usageBits = [`真实 token ${realUsed}/${d.maxTokens}`];
          if (d.costGateActive) usageBits.push(`真实费用 ¥${realCost.toFixed(2)}/${d.maxCost}`);
          const line = `[预算硬闸] ${hardSrc}已用 ${Math.round(overRatio * 100)}%（阈值 ${Math.round(hard.threshold * 100)}%；${usageBits.join('，')}）。任务已暂停；调整预算或恢复后可续跑。`;
          insertBudgetMsg(line);
          pauseTask(d.db, { taskId: d.taskId, reason: PAUSE_REASON_POLICY_PAUSED, note: line });
          // zx_20261213_2 B2（F34）：留建议值，首屏可「抬到建议值并恢复」（只建议，不自动改）。
          try {
            const row = d.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(d.taskId) as { context_json?: string } | undefined;
            const c = JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
            c.budget_pause = { used: Math.round(realUsed), max: Math.round(d.maxTokens), suggested: suggestBudgetRaise(realUsed, d.maxTokens), at: new Date().toISOString() };
            d.db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(c), d.taskId);
          } catch { /* 建议值写失败不阻断暂停 */ }
          try { d.controller.abort(new Error('budget_hard_pause')); } catch { /* 无可中止句柄 */ }
          return;
        }
      } catch { /* 硬闸读取/落暂停失败不阻断本步 */ }
      if (band >= 5 && prevBand < 5) {
        // B2 (2026-09-03_3): 硬上限仅保留产出/收尾工具——禁 read/execute(避免大输出回传继续膨胀 context)，强制 write_file+finalize
        // zx_20260922_1 M6（F10）: 名单见 `BUDGET_HARD_STOP_TOOLS`（`escalate_to_human` 已补入）。
        // zx_20261205_3 A3：与预算宽限共用唯一禁用实现（生产仍只有一份 new Set）。
        const { removed, outputOnly } = disableToHardStopTools(d);
        // zx_20260922_1 M6（挂账 G）/ zx_20261216_1 B2（M-15）：edit_file 已进 BUDGET_HARD_STOP_TOOLS 保留名单，
        //   不再手工补进 removed（旧写法会在文案里谎称它被禁用）。
        insertBudgetMsg(`[预算超限] ${bandSrc}已用${bandPct}(硬上限)。已禁用: ${removed.join(', ') || '无'}。保留仅: ${[...outputOnly].join(', ')}。请立即 edit_file 完成当前原子改动并 write_file/finalize_task 收尾（不再允许读取/执行回传大上下文；execute_command 仅放行 git add / git commit 收尾提交）。`);
      } else if (band >= 4 && prevBand < 4) {
        const OUTPUT_ONLY_TOOLS = new Set<string>(BUDGET_WARN_TOOLS);
        const removed: string[] = [];
        for (const key of Object.keys(d.toolMap)) {
          if (!OUTPUT_ONLY_TOOLS.has(key) && !d.disabledTools.has(key)) {
            d.disabledTools.add(key);
            d.disableToolGracefully(key, `工具 ${key} 已禁用，请收尾。`);
            removed.push(key);
          }
        }
        // zx_20260923 M4-b: 文案与名单同源——`edit_file` 之外 `create_task` 也仍在册
        //   （"把剩下的活派给子任务"是这一档仍该允许的动作），一并说给用户听。
        insertBudgetMsg(`[预算超限] ${bandSrc}已用${bandPct}。已禁用探索/改造类工具: ${removed.join(', ') || '无'}。edit_file 与 create_task 仍可用——请仅完成当前进行中的原子改动，完成后立即 write_file/finalize 收尾（如需把剩余工作拆给子任务，用 create_task）。`);
      } else if (band >= 3 && prevBand < 3) {
        // zx_20260904_6 D3 (2026-09-04): research/文档类 75% 档即禁搜索，强制"先 write_file 落产出再探索"（避免 98% 才被迫 partial）
        if (d.archetype === 'research' || d.archetype === 'document' || d.archetype === 'analysis') {
          const killKeys = ['search_content', 'search_web'].filter((k) => d.toolMap[k] && !d.disabledTools.has(k));
          for (const k of killKeys) { d.disabledTools.add(k); d.disableToolGracefully(k, `工具 ${k} 已因 75% 档(研究/文档类)硬禁用——请先用 write_file 落当前产出再收尾。`); }
          insertBudgetMsg(`[预算预警] ${bandSrc}已用${bandPct}（研究/文档类）：已禁用搜索${killKeys.length ? ': ' + killKeys.join(', ') : ''}。请立即用 write_file 落当前产出文件后再考虑是否继续；完成后 finalize。`);
        } else {
          insertBudgetMsg(`[预算预警] ${bandSrc}已用${bandPct}。请停止无关探索与反复改造，聚焦完成核心目标；进行中的文件改动完成当前原子改动后即收尾。`);
        }
      } else if (band >= 2 && prevBand < 2) {
        insertBudgetMsg(`[预算预警] ${bandSrc}已用${bandPct}。请压缩对既有步骤的理解、聚焦核心产出，避免继续无界探索。`);
      }
      // zx_20261205_4 B2/C1：分段检查点（缺省关）。到阈值 ⇒ 只留产出/收尾工具 + 一句收口提示；
      //   模型下一步会 finalize 本段，剩余工作按里程碑/子任务继续，而不是一次跑满 max_steps。
      try {
        const verdict = segmentCheckpointVerdict({
          enabled: readBoolSettingDefaultOff(d.db, 'engine.segment_checkpoint'),
          planProfile: d.planProfile === true,
          stepCount: d.stepCount,
          maxSteps: d.maxSteps,
          tokensUsed: d.totalTokensUsed,
          maxTokens: d.maxTokens,
          alreadyAdvised: ctxJson.segment_checkpoint_advised === true,
        });
        if (verdict.hit) {
          const { removed } = disableToHardStopTools(d);
          ctxJson.segment_checkpoint_advised = true;
          ctxJson.segment = { reason: verdict.reason, at: new Date().toISOString(), step: d.stepCount, tokens: d.totalTokensUsed, threshold: verdict.label };
          insertBudgetMsg(`[分段检查点] 本 run 已用 ${d.stepCount} 步 / ${d.totalTokensUsed.toLocaleString()} token（${verdict.label}）。已禁用: ${removed.join(', ') || '无'}；请先把当前原子目标收口并 finalize_task，剩余工作按里程碑/子任务继续，不要一次跑满 ${d.maxSteps} 步。`);
        }
      } catch { /* 分段提示 best-effort，不阻断执行 */ }
      // zx_20261219_4 S5：步数节奏提示（按开工估算 1.0×/1.5× 各一次；只提示不改上限不暂停；开关缺省开）。
      try {
        if (readBoolSetting(d.db, 'engine.step_pace_advice')) {
          const estSteps = Number((ctxJson.task_estimate as { steps?: unknown } | undefined)?.steps) || 0;
          const pv = stepPaceVerdict({
            stepCount: d.stepCount, estimateSteps: estSteps, maxSteps: d.maxSteps,
            state: (ctxJson.step_pace as StepPaceState | undefined) ?? null,
            // zx_20261223_1 S4：与末步强制产出守卫**同源**——守卫不会触发时预留区照常提示收口。
            forceOutputActive: forceOutputWillFire,
          });
          if (pv.hit) {
            ctxJson.step_pace = pv.nextState;
            d.db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
              .run(crypto.randomUUID(), d.taskId, pv.text);
          }
        }
      } catch { /* 步数节奏提示 best-effort，不阻断执行 */ }
      d.db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctxJson), d.taskId);
    } catch {}
  };
}
