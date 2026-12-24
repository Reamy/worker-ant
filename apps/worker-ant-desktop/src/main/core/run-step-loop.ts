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
  /** zx_20261219_3 S1：本步输入缓存命中 tokens（provider 给出才在场）。 */
  cacheReadTokens?: number | null;
  /** 本步缓存写/未命中 tokens（provider 给出才在场）。 */
  cacheWriteTokens?: number | null;
  /** 本步推理输出 tokens（provider 给出才在场）。 */
  reasoningTokens?: number | null;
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
  /** 步间压缩；返回新数组（不修改入参）。第二参＝刚完成那一步的 usage（zx_20261219_3 S2：缓存保护判据用）。 */
  compact?: (messages: CoreMessage[], lastStepUsage?: StepUsage) => CoreMessage[];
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
  usage: {
    promptTokens: number; completionTokens: number;
    cacheReadTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number;
  };
  steps: number;
  aborted: boolean;
  /** zx_20261219_3 S4：finishReason='length' 的步数（0 也如实给出）。 */
  truncatedSteps: number;
}

function usageNumber(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ── zx_20261215_1 B3：空模型响应（无文本、无工具调用、usage 0）的显式识别与重试口径 ─────────────
//   病根（zx_20261214_4 M-10）：S1 第二轮第 117 步模型返回空响应（0/0 tokens、text 空、无工具调用），
//   旧实现把它当正常最终答复收口 → 走 run_close → 验收判 0 改动 → 判「验收未通过」暂停。
//   判定/重试策略的纯函数放这里（零 SDK 依赖，rr 可直跑）；接线在 run-stream-sdk 的 runStep。
/**
 * zx_20261221_2 B1（M-12 / M-20）：单步输出触顶（`finishReason==='length'`）且本步无工具调用时，
 * 不再把它当「最终答复」收口——向会话追加此续步提示后继续下一步（仍受 maxSteps/预算约束）。
 */
export const LENGTH_TRUNCATION_CONTINUE_PROMPT = '上一步输出达到单步上限并被截断（finishReason=length）。请继续未完成的工作；需要落盘的长内容必须用 write_file 分段写入（不要一次性作为回复文本输出），完成后按正常流程收口。';

export const EMPTY_MODEL_RESPONSE_MAX_RETRIES = 1;
export const EMPTY_MODEL_RESPONSE_RETRY_DELAY_MS = 500;

/** 本步新增消息里工具调用的个数（assistant 的 tool-call part 或 tool 结果消息）。 */
export function countToolCallsInMessages(messages: readonly unknown[] | undefined | null): number {
  let n = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== 'object') continue;
    const o = m as { role?: unknown; content?: unknown };
    if (o.role === 'tool') { n += 1; continue; }
    if (Array.isArray(o.content)) {
      for (const p of o.content) {
        if (p && typeof p === 'object' && (p as { type?: unknown }).type === 'tool-call') n += 1;
      }
    }
  }
  return n;
}

/**
 * 本步是否是「空模型响应」：未中止、无文本、无工具调用、且 provider 上报 usage 0/0。
 * 三者缺一即不算空（有文本的最终答复、有工具调用的步、aborted 都按正常处理——两侧标本不误伤）。
 */
export function isEmptyModelStep(input: {
  text?: unknown;
  toolCallCount?: unknown;
  promptTokens?: unknown;
  completionTokens?: unknown;
  aborted?: unknown;
}): boolean {
  if (input.aborted === true) return false;
  if (String(input.text ?? '').trim().length > 0) return false;
  if ((Number(input.toolCallCount) || 0) > 0) return false;
  return (Number(input.promptTokens) || 0) === 0 && (Number(input.completionTokens) || 0) === 0;
}

export function emptyModelResponseError(retries: number): Error {
  return new Error(
    `empty_model_response: 模型返回空响应（无文本、无工具调用、usage=0），已重试 ${retries} 次仍为空——可能是端点/上游瞬时异常，请稍后「恢复继续」。`,
  );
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
  let cacheReadTokens: number | null = null;
  let cacheWriteTokens: number | null = null;
  let reasoningTokens: number | null = null;
  let steps = 0;
  let aborted = false;
  let truncatedSteps = 0;
  const maxSteps = Math.max(1, Math.floor(Number(input.maxSteps) || 1));

  while (steps < maxSteps) {
    const r = await input.runStep(messages);
    steps += 1;
    const finishReasonText = String(r.finishReason ?? '').trim();
    if (finishReasonText === 'length') truncatedSteps += 1;
    messages = [...messages, ...(r.newMessages ?? [])];
    text += r.text || '';
    lastText = r.text || '';
    promptTokens += usageNumber(r.usage?.promptTokens);
    completionTokens += usageNumber(r.usage?.completionTokens);
    // zx_20261219_3 S1：缓存/推理读数有才累加（缺省/非法不置 0，保持「没有这个数」与 0 可分）。
    const cr = r.usage?.cacheReadTokens;
    if (typeof cr === 'number' && Number.isFinite(cr) && cr >= 0) cacheReadTokens = (cacheReadTokens ?? 0) + cr;
    const cw = r.usage?.cacheWriteTokens;
    if (typeof cw === 'number' && Number.isFinite(cw) && cw >= 0) cacheWriteTokens = (cacheWriteTokens ?? 0) + cw;
    const rt = r.usage?.reasoningTokens;
    if (typeof rt === 'number' && Number.isFinite(rt) && rt >= 0) reasoningTokens = (reasoningTokens ?? 0) + rt;
    if (input.onStep) await input.onStep(steps);
    if (r.aborted || input.shouldStop?.()) {
      aborted = true;
      break;
    }
    if (steps >= maxSteps) break;
    // 无工具调用 ⇒ 本步是最终答复，收口；不要为了“跑满 maxSteps”再问一遍。
    //   有 finishReason 用它；缺省回退到“本步是否新增了 tool 消息”。
    const stepHasTool = (r.newMessages ?? []).some((m) => (m as { role?: string }).role === 'tool');
    // zx_20261221_2 B1（M-12 / M-20）：`finishReason==='length'`（输出被单步上限截断）不是最终答复——
    //   继续循环并把截断续步提示注入下一步（无工具调用时）；仍受 maxSteps 上限约束，防死循环。
    if (finishReasonText === 'length') {
      if (input.compact) messages = input.compact(messages, r.usage);
      if (!stepHasTool) messages = [...messages, { role: 'user', content: LENGTH_TRUNCATION_CONTINUE_PROMPT } as CoreMessage];
      continue;
    }
    if (r.finishReason ? r.finishReason !== 'tool-calls' : !stepHasTool) break;
    if (input.compact) messages = input.compact(messages, r.usage);
  }

  const usageOut: SteppedLoopResult['usage'] = {
    promptTokens, completionTokens,
    ...(cacheReadTokens !== null ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== null ? { cacheWriteTokens } : {}),
    ...(reasoningTokens !== null ? { reasoningTokens } : {}),
  };
  return { messages, text, lastText, usage: usageOut, steps, aborted, truncatedSteps };
}
