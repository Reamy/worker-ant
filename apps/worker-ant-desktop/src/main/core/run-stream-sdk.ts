/**
 * zx_20261205_4 A0/A3：把「外层逐步循环 + run 内压缩」接到 AI SDK 的**唯一适配器**。
 *
 * 为什么不改 SDK：AI SDK 4.3.19 的 `experimental_prepareStep` 只在 `generateText` 有，
 *   `streamText` 没有；故用「每次 `streamText({maxSteps:1})` + 外层 `runSteppedLoop`」。
 *
 * 只做接线，不做判据：
 *   · 每步消费 `fullStream`（`onChunk` / `onTextDelta` 交给执行体做实时推送与看门狗）；
 *   · 每步取 `result.response.messages` 作为新增消息；
 *   · 每步取 `result.usage` 求和；
 *   · 步间用 `compactRunHistory` 压缩（`shadow` 不替换，`on` 替换）。
 */
import { streamText, ToolExecutionError, type CoreMessage, type LanguageModel, type StepResult, type Tool } from 'ai';
import { isTemperatureConstraintError } from './model-temperature.js';
import { STREAM_MAX_RETRIES } from './step-model-router.js';
import { compactRunHistory, type RunCompactMode, type RunCompactStats, type RunCompactStore } from './run-compact.js';
import { runSteppedLoop, countToolCallsInMessages, isEmptyModelStep, emptyModelResponseError, EMPTY_MODEL_RESPONSE_MAX_RETRIES, EMPTY_MODEL_RESPONSE_RETRY_DELAY_MS, type StepRunResult } from './run-step-loop.js';
import { getToolFoldRun } from './tool-result-fold-wire.js';
// zx_20261206_2 S7：每一步的 provider usage 喂给入口折叠器（折前算账）+ 落 `provider_usage_raw` 供收口读 cache 三字段。
import { noteEntryFoldUsage } from './entry-fold-run.js';
import { ToolOutputStore } from './tool-output-store.js';
import { summarizeStepMessages } from './step-context-ledger.js';
import { readingsFromProviderMetadata, emptyAccumulatedUsage, mergeUsagePart, usagePartOf, toProviderUsageRaw, mergeProviderUsageRaw } from './provider-usage.js';
import { evaluateCacheProtect } from './cache-fold-policy.js';
import { makeRetrieveTool } from './tools/tool-output.js';

export interface SteppedStreamInput {
  mode: Exclude<RunCompactMode, 'off'>;
  model: LanguageModel;
  messages: CoreMessage[];
  tools: Record<string, Tool>;
  maxSteps: number;
  temperature: number;
  maxOutputTokens: number;
  abortSignal: AbortSignal;
  onStepFinish: (step: StepResult<Record<string, Tool>>) => void | Promise<void>;
  onChunk: (type: string) => void;
  onTextDelta: (delta: string) => void;
  /** zx_20261211_1 S1：工具调用增量（生成中"正在调用 <tool>"上屏）；不传则行为不变。 */
  onToolDelta?: (toolName: string, argsDelta: string) => void;
  onStepEnd: () => void;
  /**
   * zx_20261209_2 S4「恒」：**逐步**模型调用的首包窗口回调（每步各一对，finally 保证结束）。
   * 不传则行为与旧版逐字相同。
   */
  onModelCallStart?: () => void;
  onModelCallFirstToken?: () => void;
  onModelCallEnd?: () => void;
  store?: RunCompactStore;
  handle: (seq: number) => string;
  keepToolMessages?: number;
  minChars?: number;
  maxReplace?: number;
  /** zx_20261211_2 ②：旧历史用「一行摘要+句柄」的激折叠（温和窗口，保留最近 keep 条完整）。 */
  aggressive?: boolean;
  /** zx_20261219_2 S4：稳定前缀结束下标（供步级上下文来源账把 system 分 prefix/dynamic；缺省 ⇒ 全记 dynamic）。 */
  stablePrefixEnd?: number;
  /** zx_20261219_3 S2：模型上下文窗口 tokens（缓存保护判据的安全阈值用；缺省 ⇒ 不保护）。 */
  contextWindowTokens?: number;
}

export interface SteppedStreamResult {
  text: string;
  lastText: string;
  usage: { promptTokens: number; completionTokens: number };
  messages: CoreMessage[];
  stats: RunCompactStats;
  steps: number;
  aborted: boolean;
  /** zx_20261219_3 S4：finishReason='length' 步数。 */
  truncatedSteps: number;
}

function emptyStats(mode: Exclude<RunCompactMode, 'off'>): RunCompactStats {
  return {
    mode, messages: 0, toolMessages: 0, protectedToolMessages: 0,
    eligible: 0, compressed: 0, applied: 0, rawChars: 0, foldedChars: 0, storeEntries: 0,
    evidenceFolded: 0, argsFolded: 0, dedupeFolded: 0, foldedArgsChars: 0, evidenceSkippedRecent: 0,
    cacheProtectedSkips: 0,
  };
}

function acc(dst: RunCompactStats, src: RunCompactStats): void {
  dst.messages = Math.max(dst.messages, src.messages);
  dst.toolMessages += src.toolMessages;
  dst.protectedToolMessages += src.protectedToolMessages;
  dst.eligible += src.eligible;
  dst.compressed += src.compressed;
  dst.applied += src.applied;
  dst.rawChars += src.rawChars;
  dst.foldedChars += src.foldedChars;
  dst.storeEntries += src.storeEntries;
  dst.evidenceFolded += src.evidenceFolded;
  dst.argsFolded += src.argsFolded;
  dst.dedupeFolded += src.dedupeFolded;
  dst.foldedArgsChars += src.foldedArgsChars;
  dst.evidenceSkippedRecent += src.evidenceSkippedRecent;
  dst.cacheProtectedSkips += src.cacheProtectedSkips;
  if (src.skippedReason) dst.skippedReason = src.skippedReason;
  // zx_20261212_1 P1-d（A-F3）：skippedReason 与 compressed 同真源派生——只要本轮真折过（dst.compressed>0），
  //   就不再保留早期步"无候选(below_min_chars)"的粘滞理由；否则出现「compressed:83 却 below_min_chars」的误导。
  if (dst.compressed > 0) dst.skippedReason = undefined;
}

export async function runSteppedStream(input: SteppedStreamInput): Promise<SteppedStreamResult> {
  const stats = emptyStats(input.mode);
  let seq = 0;
  const compact = (messages: CoreMessage[], lastUsage?: { promptTokens?: number; cacheReadTokens?: number | null }): CoreMessage[] => {
    // zx_20261219_3 S2：上一步有真实缓存命中且上下文未逼近窗口 ⇒ 保护旧消息不改写（前缀缓存持续命中）。
    const estimatedPromptTokens = summarizeStepMessages(messages, { stablePrefixEnd: input.stablePrefixEnd }).totalTokens;
    const cacheDecision = evaluateCacheProtect({
      prevCacheReadTokens: lastUsage?.cacheReadTokens ?? null,
      prevPromptTokens: lastUsage?.promptTokens ?? null,
      estimatedPromptTokens,
      contextWindowTokens: input.contextWindowTokens ?? null,
    });
    const r = compactRunHistory(messages, {
      mode: input.mode,
      keepToolMessages: input.keepToolMessages,
      minChars: input.minChars,
      maxReplace: input.maxReplace,
      aggressive: input.aggressive,
      store: input.mode === 'on' ? input.store : undefined,
      handle: (n) => input.handle(++seq || n),
      cacheProtect: cacheDecision.protect,
    });
    acc(stats, r.stats);
    return r.messages;
  };

  const loop = await runSteppedLoop({
    messages: input.messages,
    maxSteps: input.maxSteps,
    shouldStop: () => input.abortSignal.aborted,
    compact,
    runStep: async (messages) => {
      // zx_20261219_2 S4：本步将发送的 messages 按来源统计（挂在步事件 `__ctxSnapshot` 供 exec-step 记账；不改 messages）。
      const ctxSnapshot = summarizeStepMessages(messages, { stablePrefixEnd: input.stablePrefixEnd });
      const finishWithSnapshot = (step: StepResult<Record<string, Tool>>) => {
        try { (step as unknown as Record<string, unknown>).__ctxSnapshot = ctxSnapshot; } catch { /* 记不上仍回调 */ }
        return input.onStepFinish(step);
      };
      // zx_20261215_1 B3：空模型响应显式处置——不当作正常最终答复收口；重试 1 次仍为空则抛出明确错误。
      // zx_20261221_2 B3（M-18）：供应商报「temperature 只许 1」时兜底改 1 重试一次（不计空响应次数）。
      let modelTemperature = input.temperature;
      let tempRetried = false;
      for (let emptyRetry = 0; ; emptyRetry++) {
        // zx_20261209_2 S4「恒」：**每步**各起一次首包窗口——首包宽限按本次调用算，不只看整 run 第一次。
        try { input.onModelCallStart?.(); } catch { /* 记账失败不影响执行 */ }
        let out: StepRunResult;
        try {
          const result = await streamText({
            model: input.model,
            messages,
            tools: input.tools,
            maxSteps: 1,
            temperature: modelTemperature,
            maxTokens: input.maxOutputTokens,
            maxRetries: STREAM_MAX_RETRIES,
            abortSignal: input.abortSignal,
            onStepFinish: finishWithSnapshot,
          });
          let firstChunk = true;
          let streamError: unknown = null;
          // zx_20261219_3 S1：捕获本步 `step-finish`/`finish` 分片的 providerMetadata（缓存命中/推理 tokens）。
          let metaFromStepFinish: unknown = undefined;
          let metaFromFinish: unknown = undefined;
          for await (const chunk of result.fullStream) {
            // zx_20261217_3 B1（M-01/M-22）：AI SDK 把重试耗尽后的模型调用错误放进 fullStream 的
            //   `{type:'error'}` 分片（而非抛异常）；旧循环忽略它 ⇒ 错误被吞、任务静默 executing 等超时回收。
            //   这里捕获并在消费后抛出（工具执行错误仍按既有忽略口径，不改变工具层行为）。
            if (chunk.type === 'error') { streamError = chunk.error; continue; }
            if (chunk.type === 'step-finish') {
              metaFromStepFinish = (chunk as { providerMetadata?: unknown }).providerMetadata;
            } else if (chunk.type === 'finish') {
              metaFromFinish = (chunk as { providerMetadata?: unknown }).providerMetadata;
            }
            if (firstChunk) {
              firstChunk = false;
              try { input.onModelCallFirstToken?.(); } catch { /* 记账失败不影响执行 */ }
            }
            input.onChunk(chunk.type);
            if (chunk.type === 'text-delta' && chunk.textDelta) input.onTextDelta(chunk.textDelta);
            // zx_20261211_1 S1：工具调用增量上屏（生成中即可见"正在调用 <tool>"）。
            else if (chunk.type === 'tool-call-streaming-start') input.onToolDelta?.(chunk.toolName, '');
            else if (chunk.type === 'tool-call-delta') input.onToolDelta?.(chunk.toolName, chunk.argsTextDelta);
            else if (chunk.type === 'tool-call') input.onToolDelta?.(chunk.toolName, '');
          }
          if (streamError && !ToolExecutionError.isInstance(streamError)) throw streamError;
          input.onStepEnd();
          const response = await result.response;
          const text = await result.text;
          const usage = await result.usage;
          const finishReason = await result.finishReason;
          const cr = readingsFromProviderMetadata(metaFromStepFinish !== undefined ? metaFromStepFinish : metaFromFinish);
          out = {
            newMessages: (response.messages ?? []) as CoreMessage[],
            text: text ?? '',
            usage: {
              promptTokens: Number(usage?.promptTokens) || 0,
              completionTokens: Number(usage?.completionTokens) || 0,
              ...(cr.cacheReadTokens !== null ? { cacheReadTokens: cr.cacheReadTokens } : {}),
              ...(cr.cacheWriteTokens !== null ? { cacheWriteTokens: cr.cacheWriteTokens } : {}),
              ...(cr.reasoningTokens !== null ? { reasoningTokens: cr.reasoningTokens } : {}),
            },
            finishReason: String(finishReason ?? ''),
            aborted: input.abortSignal.aborted,
          };
          // zx_20261219_3 S1/S2：每步把 usage（含真实 cache 读数）喂给入口折叠器，折前算账即时生效。
          try { noteEntryFoldUsage(input.tools, out.usage); } catch { /* 记账失败不影响执行 */ }
        } catch (err) {
          // zx_20261221_2 B3（M-18）：温度约束兜底——第一次遇到该错改用 1 再试一次；其余错误原样抛出。
          const errMsg = (err as { message?: unknown } | null)?.message ?? err;
          if (!tempRetried && modelTemperature !== 1 && isTemperatureConstraintError(errMsg)) {
            tempRetried = true;
            modelTemperature = 1;
            emptyRetry -= 1;
            continue;
          }
          throw err;
        } finally {
          try { input.onModelCallEnd?.(); } catch { /* 记账失败不影响执行 */ }
        }
        const empty = isEmptyModelStep({
          text: out.text,
          toolCallCount: countToolCallsInMessages(out.newMessages),
          promptTokens: out.usage?.promptTokens,
          completionTokens: out.usage?.completionTokens,
          aborted: out.aborted,
        });
        if (!empty) return out;
        if (emptyRetry >= EMPTY_MODEL_RESPONSE_MAX_RETRIES) throw emptyModelResponseError(emptyRetry);
        await new Promise((resolve) => setTimeout(resolve, EMPTY_MODEL_RESPONSE_RETRY_DELAY_MS));
      }
    },
  });

  return {
    text: loop.text,
    lastText: loop.lastText,
    usage: loop.usage,
    messages: loop.messages,
    stats,
    steps: loop.steps,
    aborted: loop.aborted,
    truncatedSteps: loop.truncatedSteps,
  };
}

export interface StreamCallbacks {
  onChunk: () => void;
  onTextDelta: (delta: string) => void;
  /** zx_20261211_1 S1：工具调用增量（已节流）。 */
  onToolDelta: (toolName: string, argsDelta: string) => void;
  onStepEnd: () => void;
}

/**
 * 实时推送的 ~80ms 合帧缓冲（从执行体搬出，过 R-75a 行数棘轮）。
 * `emit` 的异常由调用方自行 catch（与旧 `flushStepStream` 的 `.catch(()=>{})` 同口径）。
 */
export function makeStreamCallbacks(opts: {
  touchWd: () => void;
  emit: (delta: string) => void;
  /** zx_20261211_1 S1：工具调用增量（生成中"正在调用 <tool>"上屏，已节流）；不传则行为不变。 */
  emitTool?: (toolName: string, argsDelta: string) => void;
  throttleMs?: number;
  /**
   * zx_20261209_2 S4：首个流式分片到达时回调**一次**（看门狗据此结束首包宽限）。
   * 不传则行为与旧版逐字相同。
   */
  onFirstToken?: () => void;
}): StreamCallbacks {
  let buf = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  let toolBuf = '';
  let toolName = '';
  let toolTimer: ReturnType<typeof setTimeout> | null = null;
  let sawFirstChunk = false;
  const noteFirstChunk = (): void => {
    if (sawFirstChunk) return;
    sawFirstChunk = true;
    try { opts.onFirstToken?.(); } catch { /* 记账失败不影响流 */ }
  };
  const flush = (): void => {
    if (!buf) return;
    const delta = buf;
    buf = '';
    opts.emit(delta);
  };
  const flushTool = (): void => {
    toolTimer = null;
    if (!toolName) return;
    const args = toolBuf;
    toolBuf = '';
    opts.emitTool?.(toolName, args);
  };
  const throttle = Math.max(0, Math.floor(Number(opts.throttleMs ?? 80) || 0));
  return {
    onChunk: () => {
      opts.touchWd();
      noteFirstChunk();
    },
    onTextDelta: (delta: string) => {
      buf += delta;
      if (!timer) timer = setTimeout(() => { timer = null; flush(); }, throttle);
    },
    onToolDelta: (name: string, argsDelta: string) => {
      toolName = name;
      toolBuf = (toolBuf + argsDelta).slice(-400);
      if (!toolTimer) toolTimer = setTimeout(flushTool, throttle);
    },
    onStepEnd: () => {
      if (timer) { clearTimeout(timer); timer = null; }
      flush();
      if (toolTimer) { clearTimeout(toolTimer); toolTimer = null; }
      toolBuf = '';
    },
  };
}

export interface LegacyStreamInput {
  model: LanguageModel;
  messages: CoreMessage[];
  tools: Record<string, Tool>;
  maxSteps: number;
  temperature: number;
  maxOutputTokens: number;
  abortSignal: AbortSignal;
  onStepFinish: (step: StepResult<Record<string, Tool>>) => void | Promise<void>;
  onChunk: () => void;
  onTextDelta: (delta: string) => void;
  /** zx_20261211_1 S1：工具调用增量（生成中"正在调用 <tool>"上屏）。 */
  onToolDelta?: (toolName: string, argsDelta: string) => void;
  onStepEnd: () => void;
}

/** 旧单次 `streamText({maxSteps})` 分支（搬出执行体，行为逐字不变）。 */
export async function runLegacyStream(input: LegacyStreamInput): Promise<{
  finalContent: string;
  officialUsage: { promptTokens?: number; completionTokens?: number } | undefined;
  aborted: boolean;
  /** zx_20261219_3 S1：本 run 归一后的 usage（含 provider 返回的 cache/reasoning 读数；无读数仅两键）。 */
  providerUsageRaw?: Record<string, unknown>;
  truncatedSteps?: number;
}> {
  const result = await streamText({
    model: input.model,
    messages: input.messages,
    tools: input.tools,
    maxSteps: input.maxSteps,
    temperature: input.temperature,
    maxTokens: input.maxOutputTokens,
    maxRetries: STREAM_MAX_RETRIES,
    abortSignal: input.abortSignal,
    onStepFinish: input.onStepFinish,
  });
  let streamError: unknown = null;
  let usageAcc = emptyAccumulatedUsage();
  let legacyTruncatedSteps = 0;
  for await (const chunk of result.fullStream) {
    // zx_20261217_3 B1（M-01/M-22）：捕获 `{type:'error'}` 分片（同 stepped 分支），非工具错误在消费后抛出。
    if (chunk.type === 'error') { streamError = chunk.error; continue; }
    if (chunk.type === 'step-finish') {
      const c = chunk as { providerMetadata?: unknown; usage?: { promptTokens?: unknown; completionTokens?: unknown }; finishReason?: unknown };
      if (String(c.finishReason ?? '').trim() === 'length') legacyTruncatedSteps += 1;
      const cr = readingsFromProviderMetadata(c.providerMetadata);
      usageAcc = mergeUsagePart(usageAcc, {
        promptTokens: Number(c.usage?.promptTokens) || 0,
        completionTokens: Number(c.usage?.completionTokens) || 0,
        cacheReadTokens: cr.cacheReadTokens,
        cacheWriteTokens: cr.cacheWriteTokens,
        reasoningTokens: cr.reasoningTokens,
      });
    }
    input.onChunk();
    if (chunk.type === 'text-delta' && chunk.textDelta) input.onTextDelta(chunk.textDelta);
    // zx_20261211_1 S1：工具调用增量上屏（生成中即可见"正在调用 <tool>"）。
    else if (chunk.type === 'tool-call-streaming-start') input.onToolDelta?.(chunk.toolName, '');
    else if (chunk.type === 'tool-call-delta') input.onToolDelta?.(chunk.toolName, chunk.argsTextDelta);
    else if (chunk.type === 'tool-call') input.onToolDelta?.(chunk.toolName, '');
  }
  if (streamError && !ToolExecutionError.isInstance(streamError)) throw streamError;
  input.onStepEnd();
  const finalContent = await result.text;
  const usage = await result.usage;
  // zx_20261206_2 S7：本步 usage 喂给入口折叠器（`cache_read_tokens` = 会被折叠失效的稳定前缀规模），
  //   原文留到 `context_json.provider_usage_raw` 供收口落 cache 三字段（不可得 ⇒ null，不补 0）。
  // zx_20261219_3 S1：同时喂真实 cache 读数（S1 起 providerMetadata 已收集）。
  const foldUsage = {
    ...(usage as Record<string, unknown> | undefined),
    ...(usageAcc.cacheReadTokens !== null ? { cacheReadTokens: usageAcc.cacheReadTokens } : {}),
    ...(usageAcc.reasoningTokens !== null ? { reasoningTokens: usageAcc.reasoningTokens } : {}),
  };
  noteEntryFoldUsage(input.tools, foldUsage);
  return {
    finalContent,
    officialUsage: usage as { promptTokens?: number; completionTokens?: number } | undefined,
    aborted: input.abortSignal.aborted,
    truncatedSteps: legacyTruncatedSteps,
    providerUsageRaw: toProviderUsageRaw({
      ...usageAcc,
      promptTokens: usageAcc.promptTokens || (Number(usage?.promptTokens) || 0),
      completionTokens: usageAcc.completionTokens || (Number(usage?.completionTokens) || 0),
    }),
  };
}

/** 只读结构型 DB 接口：本模块不必拉 better-sqlite3 类型。 */
export interface SteppedBranchDb {
  prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): unknown };
}

export interface SteppedBranchInput {
  mode: Exclude<RunCompactMode, 'off'>;
  db: SteppedBranchDb;
  taskId: string;
  model: LanguageModel;
  messages: CoreMessage[];
  tools: Record<string, Tool>;
  maxSteps: number;
  temperature: number;
  maxOutputTokens: number;
  abortSignal: AbortSignal;
  onStepFinish: (step: StepResult<Record<string, Tool>>) => void | Promise<void>;
  onChunk: () => void;
  onTextDelta: (delta: string) => void;
  /** zx_20261211_1 S1：工具调用增量（原样转发给 `runSteppedStream`）。 */
  onToolDelta?: (toolName: string, argsDelta: string) => void;
  onStepEnd: () => void;
  /** zx_20261209_2 S4：逐步模型调用的首包窗口（原样转发给 `runSteppedStream`）。 */
  onModelCallStart?: () => void;
  onModelCallFirstToken?: () => void;
  onModelCallEnd?: () => void;
  /** zx_20261219_2 S4：稳定前缀结束下标（原样转发给 `runSteppedStream`）。 */
  stablePrefixEnd?: number;
  /** zx_20261219_3 S2：模型上下文窗口 tokens（原样转发给 `runSteppedStream`）。 */
  contextWindowTokens?: number;
}

/**
 * A3 的执行体分支（搬出 `agent-executor`，过 R-75a 行数棘轮）：
 * 取 fold 仓/补 retrieve_tool_output、跑 stepped、写 `run_compact` 账。
 * 返回官方 usage 与最后一步文本；中止/异常仍由调用方统一 catch。
 */
export async function runSteppedBranch(input: SteppedBranchInput): Promise<{
  officialUsage: { promptTokens: number; completionTokens: number };
  finalContent: string;
  aborted: boolean;
}> {
  const foldRun = getToolFoldRun(input.tools as Record<string, unknown>);
  let store = foldRun?.store;
  if (input.mode === 'on') {
    if (!store) store = new ToolOutputStore();
    if (!input.tools.retrieve_tool_output) input.tools.retrieve_tool_output = makeRetrieveTool(store);
  }
  const stepped = await runSteppedStream({
    mode: input.mode,
    model: input.model,
    messages: input.messages,
    tools: input.tools,
    maxSteps: input.maxSteps,
    temperature: input.temperature,
    maxOutputTokens: input.maxOutputTokens,
    abortSignal: input.abortSignal,
    onStepFinish: input.onStepFinish,
    onChunk: input.onChunk,
    onTextDelta: input.onTextDelta,
    onToolDelta: input.onToolDelta,
    onStepEnd: input.onStepEnd,
    onModelCallStart: input.onModelCallStart,
    onModelCallFirstToken: input.onModelCallFirstToken,
    onModelCallEnd: input.onModelCallEnd,
    store: input.mode === 'on' ? store : undefined,
    // zx_20261215 热修 M-12：handle 只给核心 id；默认 handleLabel='h-' 拼成展示形 `h-run-<task8>-<seq>`，
    //   与 store 键（compactRunHistory 按展示形 put）一致，retrieve_tool_output 才能取回原文。
    handle: (seq) => `run-${input.taskId.slice(0, 8)}-${seq}`,
    keepToolMessages: 6,
    minChars: 400,
    maxReplace: 12,
    aggressive: true,
    stablePrefixEnd: input.stablePrefixEnd,
    contextWindowTokens: input.contextWindowTokens,
  });
  try {
    const row = input.db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(input.taskId) as { context_json?: string } | undefined;
    const cctx = JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
    cctx.run_compact = { ...stepped.stats, steps: stepped.steps };
    // zx_20261206_2 S7：provider 原始 usage 留痕（收口 `persistMainUsage` 据此落 cache 三字段；
    //   读不到字段就写 null + 标注，绝不补 0）。同时喂给入口折叠器做"折前算账"。
    // zx_20261219_3 S1：逐 step 汇总的缓存/推理读数归一写入（有读数才加键，旧两键形状零回归）。
    // zx_20261221_2 B7（M-23）：跨轮累计（与前轮合并，不再每轮覆盖写只剩最后一轮 cache 读数）。
    cctx.provider_usage_raw = mergeProviderUsageRaw(cctx.provider_usage_raw, stepped.usage);
    input.db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(cctx), input.taskId);
  } catch { /* 账写失败不阻断执行 */ }
  noteEntryFoldUsage(input.tools, stepped.usage);
  return { officialUsage: stepped.usage, finalContent: stepped.lastText, aborted: stepped.aborted };
}
