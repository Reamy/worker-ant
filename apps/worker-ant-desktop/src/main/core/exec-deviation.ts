/**
 * zx_20261205_2「账」— 目标偏离判定器（从 `agent-executor.ts` 抽出，压回 R-75a < 4000 行）。
 *
 * 行为逐字沿用：`buildDeviationPrompt` 纯函数、`checkGoalDeviation` 走辅助模型 15s 超时、
 * 旁路 usage 记入 `addSideUsage`。调用点仍在 `exec-step.ts`；执行体只保留同名再导出。
 */
import { createSafeProvider } from './ai-provider.js';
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

/** 偏离判定提示词（纯函数，rr 可直跑）。 */
export function buildDeviationPrompt(o: {
  goal: string;
  successCriteria?: string;
  recentText: string;
  toolNames?: readonly string[];
  blockers?: string;
  completedItems?: string;
  userDirective?: string;
}): string {
  const blockerNote = o.blockers && o.blockers.trim()
    ? `\n注意：当前存在硬门禁拦截（${o.blockers.trim()}）。执行体正在处理门禁属正常，不得仅因此判为偏离核心目标；只有确实转去做与目标无关的事才判偏离。\n`
    : '';
  const writes = (o.toolNames ?? []).filter((n) => ARTIFACT_WRITE_TOOLS.includes(n));
  const writeNote = writes.length > 0
    ? `\n注意：最近的工具调用中存在产出性写入（${writes.join('、')}）。执行体正在落产出属正常，不得仅因此判为偏离核心目标；只有确实转去做与目标无关的事才判偏离。\n`
    : '';
  const successNote = o.successCriteria && o.successCriteria.trim()
    ? `\n**成功标准**：${o.successCriteria.trim()}`
    : '';
  const completedNote = o.completedItems && o.completedItems.trim() ? o.completedItems : '';
  const directiveNote = o.userDirective && o.userDirective.trim() ? o.userDirective : '';
  return `以下是工蚁系统一个任务的「核心目标」与「最近执行进展」。请判断进展是否明显偏离核心目标。\n${blockerNote}${writeNote}${completedNote}${directiveNote}\n核心目标：${o.goal}${successNote}\n\n最近进展：\n${o.recentText}\n\n输出 JSON：{"deviated": true/false, "reason": "偏离说明，未偏离则为空字符串"}。简洁中文。`;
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
): Promise<{ deviated: boolean; reason: string } | null> {
  try {
    const m = await (ansClient as {
      getOptimalModel: (o: { capabilities: string[]; strategy: string; excludeCapabilities?: string[] }) => Promise<{ url?: string; api_key?: string; model_name?: string; max_output_tokens?: number }>;
    }).getOptimalModel(auxModelRequest());
    if (!m?.url || !m?.api_key || !m?.model_name) return null;
    const { generateText } = await import('ai');
    const provider = createSafeProvider({ apiKey: m.api_key, baseURL: m.url });
    const prompt = buildDeviationPrompt({ goal, successCriteria, recentText, toolNames, blockers, completedItems, userDirective });
    const result = await generateText({
      model: provider.chat(m.model_name),
      temperature: 0.1,
      maxTokens: m.max_output_tokens || 4096,
      abortSignal: AbortSignal.timeout(15_000),
      prompt,
    });
    const devPricing = auxPricingFromOptimal(m);
    reportAuxLlmResult(ansClient as { post(p: string, b: unknown): Promise<unknown> }, m.model_name, result, undefined, devPricing);
    const text = result.text || '';
    addSideUsage(acc, usagePairOf(result as unknown as { usage?: { promptTokens?: number; completionTokens?: number; outputTokens?: number }; text?: string }, prompt), auxCostFromUsage(result.usage, devPricing, m.model_name));
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]) as { deviated?: boolean; reason?: string };
    return { deviated: !!parsed.deviated, reason: truncateGoalDeviationReason(parsed.reason || '') };
  } catch { return null; }
}
