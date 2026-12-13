/**
 * zx_20261205_4 A0「省」：**外层逐步循环**的纯编排器。
 *
 * 为什么需要它：AI SDK 4.3.19 的 `experimental_prepareStep` 只在 `generateText` 有，
 *   `streamText` 没有；要在 run 内每步前压缩 messages，只能把“一次多步”拆成
 *   “外层循环 + 每次 `streamText({maxSteps:1, messages})`”。本模块只管循环/追加/压缩/
 *   步数与 usage 求和，不碰 SDK、不碰 Electron —— 便于受控回归直跑。
 *
 * 生产适配器负责把 `runStep` 接到 `streamText`，并保留 fullStream 实时推送；
 * 本模块只保证：消息按步追加、步间调用 compact、maxSteps/abort 正确、usage 求和。
 */
import type { CoreMessage } from 'ai';

export interface StepUsage {
  promptTokens?: number;
  completionTokens?: number;
}

export interface StepRunResult {
  /** 本步新增的消息（assistant 的 tool_call + tool 结果等）；由生产适配器从 result.response.messages 取。 */
  newMessages: CoreMessage[];
  /** 本步文本（可空）。 */
  text: string;
  /** 本步 usage（可缺；缺则不计入）。 */
  usage?: StepUsage;
  /**
   * 本步 finishReason（AI SDK：'stop' / 'tool-calls' / 'length' …）。
   * 有工具调用的步通常是 'tool-calls'，此时才继续下一步；最终答复（'stop'）必须收口，
   * 否则外层循环会把最终答案再发一遍（A0 spike 实测：3 步、文本重复）。
   */
  finishReason?: string;
  /** 本步触发中止（例如 onStepFinish 里 finalize/暂停/硬停）。 */
  aborted?: boolean;
}

export interface SteppedLoopInput {
  messages: CoreMessage[];
  maxSteps: number;
  runStep: (messages: CoreMessage[]) => Promise<StepRunResult>;
  /** 步间压缩；返回新数组（不修改入参）。 */
  compact?: (messages: CoreMessage[]) => CoreMessage[];
  /** 每步完成后回调（步骤号从 1 开始）。 */
  onStep?: (step: number) => void | Promise<void>;
  /** 外部中止判据（每步后检查）。 */
  shouldStop?: () => boolean;
}

export interface SteppedLoopResult {
  messages: CoreMessage[];
  /** 各步文本拼接（诊断/测试用）。 */
  text: string;
  /** 最后一步文本（与旧 `result.text` 同义，生产收口用它）。 */
  lastText: string;
  usage: { promptTokens: number; completionTokens: number };
  steps: number;
  aborted: boolean;
}

function usageNumber(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * 逐步运行。顺序不可换：先追加本步消息、累计文本/usage，再判断停，最后压缩给下一步。
 */
export async function runSteppedLoop(input: SteppedLoopInput): Promise<SteppedLoopResult> {
  let messages = input.messages.map((m) => ({ ...m })) as CoreMessage[];
  let text = '';
  let lastText = '';
  let promptTokens = 0;
  let completionTokens = 0;
  let steps = 0;
  let aborted = false;
  const maxSteps = Math.max(1, Math.floor(Number(input.maxSteps) || 1));

  while (steps < maxSteps) {
    const r = await input.runStep(messages);
    steps += 1;
    messages = [...messages, ...(r.newMessages ?? [])];
    text += r.text || '';
    lastText = r.text || '';
    promptTokens += usageNumber(r.usage?.promptTokens);
    completionTokens += usageNumber(r.usage?.completionTokens);
    if (input.onStep) await input.onStep(steps);
    if (r.aborted || input.shouldStop?.()) {
      aborted = true;
      break;
    }
    if (steps >= maxSteps) break;
    // 无工具调用 ⇒ 本步是最终答复，收口；不要为了“跑满 maxSteps”再问一遍。
    //   有 finishReason 用它；缺省回退到“本步是否新增了 tool 消息”。
    const stepHasTool = (r.newMessages ?? []).some((m) => (m as { role?: string }).role === 'tool');
    if (r.finishReason ? r.finishReason !== 'tool-calls' : !stepHasTool) break;
    if (input.compact) messages = input.compact(messages);
  }

  return { messages, text, lastText, usage: { promptTokens, completionTokens }, steps, aborted };
}
