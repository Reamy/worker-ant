/**
 * zx_20261209_1 S4「步级模型路由」的**接线层**（从 `agent-executor.ts` 抽出）。
 *
 * 为何抽出来：执行体有硬棘轮 `R-75a：agent-executor < 4000 行`（「执行体只保留编排」）。
 *   S4 的路由接线（flash 档解析 + provider 包装 + 每步落账 + 收口行）约 70 行，留在执行体里
 *   会把它推过 4000（实测 4057）。本模块承接这三件事，执行体只留一句调用。
 *
 * 边界：只做「接线」——路由判据/落账形状仍在 `step-model-router.ts`（S4 真源），
 *   provider 工厂仍在 `ai-provider.ts`，本模块不另立第二份。
 */
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type { LanguageModelV1 } from 'ai';
import { createLogger } from './logger.js';
import { createSafeProvider } from './ai-provider.js';
import { auxModelRequest } from './model-request.js';
import { eventBus } from './event-bus.js';
import { mergeFinalizeChecks } from './run-trace.js';
import { appendStepModelRecord, createStepRoutedModel, stepModelCheckLine, STREAM_MAX_RETRIES } from './step-model-router.js';

/** flash 档端点（ANS 解析结果的最小子集；价格缺 ⇒ null，不编 0）。 */
export interface FlashTierEndpoint {
  url: string;
  apiKey: string;
  name: string;
  price: { input: number | null; output: number | null; cacheRead?: number | null };
}

/**
 * zx_20261210_8「同类 · 不混」：flash 档是否与主(pro)模型**思考同类**、可安全混跑。
 *
 * 病根（真标本 b25f02bb 2026-12-10）：`deepseek-flash`(thinking) 的 API 要求历史里每条 tool-call
 * assistant 都带 `reasoning_content`；而 flash 档是**有意"不思考"的便宜模型**（`resolveFlashTier`
 * 用 `auxModelRequest()`，`excludeCapabilities:['reasoning']`），产出的消息天生没有 reasoning。
 * 二者混进同一会话 ⇒ 任何 pro 请求回放这些 flash 消息就回 `400 reasoning_content must be passed back`。
 *
 * 判据：pro 能力含 `reasoning` ⇒ **不可混**（本 run 禁用 flash 降档，全走 pro）；
 * 其余（pro 非 thinking / 能力不可知）⇒ 可混（pro/flash 同为非 thinking，无 reasoning 需求）。
 */
export function flashCompatibleWithPro(proCapabilities: unknown): boolean {
  return !(Array.isArray(proCapabilities) && proCapabilities.includes('reasoning'));
}

/**
 * zx_20261216_4 S4：flash 档不可用的**可读原因**（落 step_model 账 `fallbackReason`，不编原因）。
 *
 * 一句可读原因回答「为什么这一步没有走 flash」：
 *   · flash 档已解析且可用 ⇒ null（无回落）；
 *   · 主模型能力含 `reasoning` ⇒ 明说「禁 flash 混跑（防 reasoning_content 回放 400）」——这是设计边界，
 *     不是故障，且**不得**为了省 token 强行混跑（用户裁定「不伪造降档」）；
 *   · 否则 ⇒ ANS 辅助路选型（`auxModelRequest`: chat + cost-optimal + exclude reasoning + preferRemote）
 *     零命中或解析失败——如实说缺口，不编一个没拿到的 flash 模型。
 *
 * 注：调用方（agent-executor）在 pro 含 reasoning 时已按 C-4b 判据传 `flashTier: null`，
 *   故本函数只看 `flashTier` 是否为空 + `proCapabilities` 判词；判据本身仍唯一在 `flashCompatibleWithPro`。
 */
export function describeFlashUnavailable(
  proCapabilities: unknown,
  flashTier: FlashTierEndpoint | null,
): string | null {
  if (flashTier) return null;
  if (!flashCompatibleWithPro(proCapabilities)) {
    const caps = Array.isArray(proCapabilities) ? proCapabilities.map(String).join(',') : '';
    return `主模型能力含 reasoning（${caps || 'reasoning'}）：禁 flash 降档以防 reasoning_content 回放 400，全步走 pro`;
  }
  return 'ANS 未返回可用的无 reasoning 便宜档（auxModelRequest: chat + cost-optimal + exclude reasoning + preferRemote 零命中或解析失败）';
}

/**
 * zx_20261221_1 S3：**步级账头的 flash 未启用原因**（`step_models.flashUnavailableReason` 的唯一来源）。
 *
 * 与 `describeFlashUnavailable` 同源（不另立第二套 reason 判据）：flash 档在位 ⇒ 原因 null（不写该键）；
 * 不在位 ⇒ 一句可读原因（pro 含 reasoning 禁混跑 / ANS 未返回无 reasoning 便宜档）。
 * **仅解释、不改决策**：本函数不碰 `tier` / `fallbackReason`。
 */
export function stepModelRecordMeta(opts: {
  flashTier: FlashTierEndpoint | null;
  proCapabilities?: unknown;
}): { flashModel: string | null; flashUnavailableReason: string | null } {
  return {
    flashModel: opts.flashTier?.name ?? null,
    flashUnavailableReason: describeFlashUnavailable(opts.proCapabilities, opts.flashTier),
  };
}

const stepCallLogger = createLogger('step-model-router');

/**
 * 向 ANS 要一档「便宜、不思考」的辅助模型（与辅助路同一口径 `auxModelRequest`）。
 * 失败/零命中 ⇒ null：flash 档回落 pro 执行，账上 fellBack 如实记。
 * 请求内永不 reject（内部全 catch）——早启无未处理拒绝风险。
 * zx_20261216_4 S4：取档失败也落一条 warn 日志（「为何取不到 flash 档」可查，不只靠 return null）。
 */
export async function resolveFlashTier(ansClient: {
  getOptimalModel: (o: { capabilities: string[]; strategy: string; excludeCapabilities?: string[] }) => Promise<{
    url?: string; api_key?: string; model_name?: string;
    input_price_per_1k?: number; output_price_per_1k?: number;
    cache_read_price_per_1k?: number | null;
  }>;
}): Promise<FlashTierEndpoint | null> {
  try {
    const m = await ansClient.getOptimalModel(auxModelRequest());
    if (!m?.url || !m?.api_key || !m?.model_name) {
      stepCallLogger.warn(
        { hasUrl: !!m?.url, hasApiKey: !!m?.api_key, modelName: m?.model_name ?? null },
        'flash 档解析为空：ANS 辅助路选型（auxModelRequest，排除 reasoning）未返回可用端点，机械步回落 pro',
      );
      return null;
    }
    const pin = (v: unknown): number | null => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : null; };
    return {
      url: String(m.url),
      apiKey: String(m.api_key),
      name: String(m.model_name),
      price: { input: pin(m.input_price_per_1k), output: pin(m.output_price_per_1k), cacheRead: pin(m.cache_read_price_per_1k) },
    };
  } catch (e) {
    stepCallLogger.warn(
      { err: e instanceof Error ? e.message : String(e) },
      'flash 档解析异常（ANS 辅助路选型失败），机械步回落 pro',
    );
    return null;
  }
}

export interface WireStepRoutingOpts {
  db: Database.Database;
  taskId: string;
  projectId: string;
  runId: string;
  /** 主 provider（`provider.chat(name)` 拿主档模型）。 */
  provider: { chat: (name: string) => LanguageModelV1 };
  /** 主档模型名（pro）。 */
  modelName: string;
  inputPricePer1k: number | null;
  outputPricePer1k: number | null;
  /** zx_20261219_3 S3：主模型输入缓存命中价（每 1k，同 input_price 币种；缺省/null ⇒ 全价）。 */
  cacheReadPricePer1k?: number | null;
  cnyFactorOf: (modelName: string) => number;
  flashTier: FlashTierEndpoint | null;
  /**
   * zx_20261216_4 S4：主模型能力清单（执行体已在 C-4b 判据处用同一值决定 flashTier 是否传 null；
   * 这里再收一份只为把「为何禁 flash」写成可读原因落账 `fallbackReason`）。缺省 ⇒ 按不可知处理（可混）。
   * zx_20261221_1 S3：同一份能力清单也经 `stepModelRecordMeta` 落到步级账头
   * `step_models.flashUnavailableReason`（同一原因，不再算第二份）。
   */
  proCapabilities?: unknown;
  /** 思考过程上屏（与主链路同一回调）。 */
  onReasoningDelta?: (text: string) => void;
  /** zx_20261210_4 S1：每次模型调用的边界（看门狗首包宽限按次起算）。 */
  onCallStart?: () => void;
  onFirstChunk?: () => void;
  onCallEnd?: () => void;
  /** zx_20261214_1 B7（M2）：失败尝试的观测回调（接线处落「重试」会话行）。 */
  onCallError?: (info: { step: number; attempt: number; error: string }) => void;
  /** zx_20261214_3 B2（M10）：累计步基线（跨 resume 续号；缺省 0）。 */
  stepOffset?: number;
}

/**
 * 把主模型包成步级路由模型（原位替换 `provider.chat(modelName)`）。
 * flash provider 与主 provider 同款工厂（CoT 上屏口径一致）；flash 不可得 ⇒ 该步回落 pro。
 */

/**
 * zx_20261214_1 B7（M2）：失败尝试的观测器（从执行体抽出，守 R-75a 行数棘轮）。
 *   落日志 + 用户可见的「重试」会话行；不阻断 SDK 的退避重试/升档。
 */
export function makeStepCallErrorNotifier(
  db: Database.Database,
  taskId: string,
): (info: { step: number; attempt: number; error: string }) => void {
  return (info) => {
    stepCallLogger.warn({ taskId: taskId.slice(0, 8), step: info.step, attempt: info.attempt, err: info.error.slice(0, 200) }, '模型调用失败，SDK 将退避重试/升档');
    try {
      db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
        .run(crypto.randomUUID(), taskId, `[重试] 第 ${info.step} 步第 ${info.attempt} 次尝试失败：${info.error.slice(0, 120)}。SDK 将按退避重试（至多 ${STREAM_MAX_RETRIES} 次重试，共至多 ${STREAM_MAX_RETRIES + 1} 次尝试；第 2 次尝试起升档：flash→pro，已是 pro 则原档退避重试）。`);
    } catch { /* 上屏失败不阻断重试 */ }
  };
}

export function wireStepRoutedModel(opts: WireStepRoutingOpts): LanguageModelV1 {
  const flashProvider = opts.flashTier
    ? createSafeProvider({ apiKey: opts.flashTier.apiKey, baseURL: opts.flashTier.url, onReasoningDelta: opts.onReasoningDelta })
    : null;
  const routed = createStepRoutedModel({
    pro: {
      model: opts.provider.chat(opts.modelName),
      name: opts.modelName,
      price: { input: opts.inputPricePer1k, output: opts.outputPricePer1k, cacheRead: opts.cacheReadPricePer1k ?? null },
    },
    flash: opts.flashTier && flashProvider
      ? { model: flashProvider(opts.flashTier.name), name: opts.flashTier.name, price: { ...opts.flashTier.price, cacheRead: opts.flashTier.price.cacheRead ?? null } }
      : { model: null, name: null, price: null, unavailableReason: describeFlashUnavailable(opts.proCapabilities, opts.flashTier) },
    cnyFactorOf: opts.cnyFactorOf,
    onCallStart: opts.onCallStart,
    onFirstChunk: opts.onFirstChunk,
    onCallEnd: opts.onCallEnd,
    onCallError: opts.onCallError,
    stepOffset: opts.stepOffset,
    stickyTier: true,
    onDecision: (rec) => {
      const withRun = { ...rec, runId: opts.runId };
      try {
        appendStepModelRecord(opts.db, opts.taskId, withRun, stepModelRecordMeta(opts));
      } catch { /* 账写失败不阻断执行 */ }
      void eventBus.emit('task.step_model', { taskId: opts.taskId, task_id: opts.taskId, projectId: opts.projectId, ...withRun }).catch(() => {});
    },
  });
  return routed.model;
}

/**
 * 步级模型分布收口行（与 S3 注入分槽行同列同源——同落 `context_json.finalize_checks` 的 `[INFO]` 行；
 * 无步级记录不出行）。落点在 finalize 出口；`stepModelCheckLine` 仍是行体唯一实现。
 */
export function recordStepModelFinalizeCheck(db: Database.Database, taskId: string, runId: string): void {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string } | undefined;
    const ctx = JSON.parse(row?.context_json || '{}') as { finalize_checks?: unknown };
    const stepLine = stepModelCheckLine(db, taskId);
    if (stepLine) {
      ctx.finalize_checks = mergeFinalizeChecks(ctx.finalize_checks, [stepLine], runId);
      db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
    }
  } catch { /* 收口行 best-effort，不阻断收口 */ }
}
