/**
 * zx_20261205_2「账」— 目标偏离判定器（从 `agent-executor.ts` 抽出，压回 R-75a < 4000 行）。
 *
 * 行为逐字沿用：`buildDeviationPrompt` 纯函数、`checkGoalDeviation` 走辅助模型 15s 超时、
 * 旁路 usage 记入 `addSideUsage`。调用点仍在 `exec-step.ts`；执行体只保留同名再导出。
 */
import { createSafeProvider } from './ai-provider.js';
import { resolveModelTemperature } from './model-temperature.js';
import { auxModelRequest } from './model-request.js';
import { reportAuxLlmResult, auxPricingFromOptimal, auxCostFromUsage } from './aux-llm-usage.js';
import { ARTIFACT_WRITE_TOOLS } from './readonly-evidence.js';
import { addSideUsage, usagePairOf, type SideUsage } from './usage-accounting.js';

export const GOAL_DEVIATION_REASON_LIMIT = 100;

export function truncateGoalDeviationReason(rawReason: string): string {
  return rawReason.length > GOAL_DEVIATION_REASON_LIMIT
    ? `${rawReason.slice(0, GOAL_DEVIATION_REASON_LIMIT)}…（理由已截断，共 ${rawReason.length} 字）`
    : rawReason;
}

/**
 * 目标偏离判定提示词（纯函数，rr 可直跑）。
 *
 * zx_20261221_1 S2（M-02）：补两样「阶段事实」——
 *   · `phase`：当前阶段（第 N/M 步 · 尚未写入 / 已写入）入 prompt；`writeNote` 的判据扩为
 *     「近期有写类工具 ∨ 已有产物（`phase.hasWritten`）」——此前只在近期工具含写类时才出现。
 *   · 固定约束句：「写入前的调研/读取/实测阶段属正常，不得仅因尚未写入产物或未提及产出判偏离」
 *     （判定器此前看不见「还没到写的时候」这条事实，把正常调研读成偏离）。
 * ⚠ 两句都不含既有关键词（`产出性写入`/`验收标准`/`硬门禁拦截` 等），旧断言与旧判定输入零漂移。
 */
export function buildDeviationPrompt(o: {
  goal: string;
  successCriteria?: string;
  recentText: string;
  toolNames?: readonly string[];
  blockers?: string;
  completedItems?: string;
  userDirective?: string;
  /** zx_20261221_1 S2（M-02）：阶段事实——第 N/M 步 · 尚未写入/已写入。缺省不出现（旧调用点逐字不变）。 */
  phase?: { stepCount: number; maxSteps: number; hasWritten: boolean };
}): string {
  const blockerNote = o.blockers && o.blockers.trim()
    ? `\n注意：当前存在硬门禁拦截（${o.blockers.trim()}）。执行体正在处理门禁属正常，不得仅因此判为偏离核心目标；只有确实转去做与目标无关的事才判偏离。\n`
    : '';
  const writes = (o.toolNames ?? []).filter((n) => ARTIFACT_WRITE_TOOLS.includes(n));
  // zx_20261221_1 S2（M-02）：writeNote 判据扩为「近期有写类工具 ∨ 已有产物」。
  const writeNote = writes.length > 0
    ? `\n注意：最近的工具调用中存在产出性写入（${writes.join('、')}）。执行体正在落产出属正常，不得仅因此判为偏离核心目标；只有确实转去做与目标无关的事才判偏离。\n`
    : (o.phase?.hasWritten
      ? `\n注意：本任务已有产物（已写入）。执行体正在落产出/自证属正常，不得仅因此判为偏离核心目标；只有确实转去做与目标无关的事才判偏离。\n`
      : '');
  // zx_20261221_1 S2（M-02）：阶段事实行 + 「写入前属正常」约束句（`phase` 缺省时阶段行为空，约束句恒在）。
  const phaseLine = o.phase
    ? `\n**当前阶段**：第 ${o.phase.stepCount}/${o.phase.maxSteps} 步 · ${o.phase.hasWritten ? '已写入' : '尚未写入'}`
    : '';
  const researchNote = '\n约束：写入前的调研/读取/实测阶段属正常，不得仅因尚未写入产物或未提及产出判偏离；只有确实转去做与目标无关的事才判偏离。\n';
  const successNote = o.successCriteria && o.successCriteria.trim()
    ? `\n**成功标准**：${o.successCriteria.trim()}`
    : '';
  const completedNote = o.completedItems && o.completedItems.trim() ? o.completedItems : '';
  const directiveNote = o.userDirective && o.userDirective.trim() ? o.userDirective : '';
  return `以下是工蚁系统一个任务的「核心目标」与「最近执行进展」。请判断进展是否明显偏离核心目标。\n${blockerNote}${writeNote}${researchNote}${phaseLine}${completedNote}${directiveNote}\n核心目标：${o.goal}${successNote}\n\n最近进展：\n${o.recentText}\n\n输出 JSON：{"deviated": true/false, "reason": "偏离说明，未偏离则为空字符串"}。简洁中文。`;
}

/**
 * 受控回归接缝（zx_20261221_1 S2）：把 `checkGoalDeviation` 的**模型文本出口**可替换
 * （缺省 `null` ⇒ 走真 `generateText`）。只替换「模型那一步」——prompt 组装、JSON 解析、
 * 理由截断、调用侧判定全走真实现（rr 不打真实 LLM、也不复刻一份判定器）。
 * 生产永不调用本 setter（同 `__reset*ForTest` 家族）。
 */
export type GoalDeviationJudgeStub = (prompt: string) => string | null;
let goalDeviationJudgeStub: GoalDeviationJudgeStub | null = null;

/** 安装/清除判定器文本出口桩（`null` ⇒ 恢复真 `generateText`）。 */
export function __setGoalDeviationJudgeForTest(stub: GoalDeviationJudgeStub | null): void {
  goalDeviationJudgeStub = stub;
}

/** 判定器 JSON 文本 → `{ deviated, reason }`（唯一解析点：真路径与桩路径同源，不抄第二份）。 */
function parseGoalDeviationText(text: string): { deviated: boolean; reason: string } | null {
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return null;
  const parsed = JSON.parse(jsonMatch[0]) as { deviated?: boolean; reason?: string };
  return { deviated: !!parsed.deviated, reason: truncateGoalDeviationReason(parsed.reason || '') };
}

/** LLM 比对「核心目标 vs 最近进展」；旁路 usage 记入传入的执行期账本。 */
export async function checkGoalDeviation(
  ansClient: unknown,
  goal: string,
  successCriteria: string,
  recentText: string,
  acc?: { sideTokens?: number; sideUsage?: SideUsage },
  blockers?: string,
  toolNames?: readonly string[],
  completedItems?: string,
  userDirective?: string,
  phase?: { stepCount: number; maxSteps: number; hasWritten: boolean },
): Promise<{ deviated: boolean; reason: string } | null> {
  try {
    // zx_20261221_1 S2：受控回归接缝（桩只替模型文本；prompt/解析/截断仍走真实现）。
    if (goalDeviationJudgeStub) {
      const stubPrompt = buildDeviationPrompt({ goal, successCriteria, recentText, toolNames, blockers, completedItems, userDirective, phase });
      const stubText = goalDeviationJudgeStub(stubPrompt);
      const stubVerdict = parseGoalDeviationText(stubText || '');
      if (stubVerdict) return stubVerdict;
      return null;
    }
    const m = await (ansClient as {
      getOptimalModel: (o: { capabilities: string[]; strategy: string; excludeCapabilities?: string[] }) => Promise<{ url?: string; api_key?: string; model_name?: string; max_output_tokens?: number }>;
    }).getOptimalModel(auxModelRequest());
    if (!m?.url || !m?.api_key || !m?.model_name) return null;
    const { generateText } = await import('ai');
    const provider = createSafeProvider({ apiKey: m.api_key, baseURL: m.url });
    const prompt = buildDeviationPrompt({ goal, successCriteria, recentText, toolNames, blockers, completedItems, userDirective, phase });
    const result = await generateText({
      model: provider.chat(m.model_name),
      temperature: resolveModelTemperature(m.model_name, 0.1) ?? 0.1,
      maxTokens: m.max_output_tokens || 4096,
      abortSignal: AbortSignal.timeout(15_000),
      prompt,
    });
    const devPricing = auxPricingFromOptimal(m);
    reportAuxLlmResult(ansClient as { post(p: string, b: unknown): Promise<unknown> }, m.model_name, result, undefined, devPricing);
    const text = result.text || '';
    addSideUsage(acc, usagePairOf(result as unknown as { usage?: { promptTokens?: number; completionTokens?: number; outputTokens?: number }; text?: string }, prompt), auxCostFromUsage(result.usage, devPricing, m.model_name));
    return parseGoalDeviationText(text);
  } catch { return null; }
}
