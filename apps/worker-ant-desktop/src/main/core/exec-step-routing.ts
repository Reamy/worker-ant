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
import type Database from 'better-sqlite3';
import type { LanguageModelV1 } from 'ai';
import { createSafeProvider } from './ai-provider.js';
import { auxModelRequest } from './model-request.js';
import { eventBus } from './event-bus.js';
import { mergeFinalizeChecks } from './run-trace.js';
import { appendStepModelRecord, createStepRoutedModel, stepModelCheckLine } from './step-model-router.js';

/** flash 档端点（ANS 解析结果的最小子集；价格缺 ⇒ null，不编 0）。 */
export interface FlashTierEndpoint {
  url: string;
  apiKey: string;
  name: string;
  price: { input: number | null; output: number | null };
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
 * 向 ANS 要一档「便宜、不思考」的辅助模型（与辅助路同一口径 `auxModelRequest`）。
 * 失败/零命中 ⇒ null：flash 档回落 pro 执行，账上 fellBack 如实记。
 * 请求内永不 reject（内部全 catch）——早启无未处理拒绝风险。
 */
export async function resolveFlashTier(ansClient: {
  getOptimalModel: (o: { capabilities: string[]; strategy: string; excludeCapabilities?: string[] }) => Promise<{
    url?: string; api_key?: string; model_name?: string;
    input_price_per_1k?: number; output_price_per_1k?: number;
  }>;
}): Promise<FlashTierEndpoint | null> {
  try {
    const m = await ansClient.getOptimalModel(auxModelRequest());
    if (!m?.url || !m?.api_key || !m?.model_name) return null;
    const pin = (v: unknown): number | null => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : null; };
    return {
      url: String(m.url),
      apiKey: String(m.api_key),
      name: String(m.model_name),
      price: { input: pin(m.input_price_per_1k), output: pin(m.output_price_per_1k) },
    };
  } catch { return null; }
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
  cnyFactorOf: (modelName: string) => number;
  flashTier: FlashTierEndpoint | null;
  /** 思考过程上屏（与主链路同一回调）。 */
  onReasoningDelta?: (text: string) => void;
  /** zx_20261210_4 S1：每次模型调用的边界（看门狗首包宽限按次起算）。 */
  onCallStart?: () => void;
  onFirstChunk?: () => void;
  onCallEnd?: () => void;
}

/**
 * 把主模型包成步级路由模型（原位替换 `provider.chat(modelName)`）。
 * flash provider 与主 provider 同款工厂（CoT 上屏口径一致）；flash 不可得 ⇒ 该步回落 pro。
 */
export function wireStepRoutedModel(opts: WireStepRoutingOpts): LanguageModelV1 {
  const flashProvider = opts.flashTier
    ? createSafeProvider({ apiKey: opts.flashTier.apiKey, baseURL: opts.flashTier.url, onReasoningDelta: opts.onReasoningDelta })
    : null;
  const routed = createStepRoutedModel({
    pro: {
      model: opts.provider.chat(opts.modelName),
      name: opts.modelName,
      price: { input: opts.inputPricePer1k, output: opts.outputPricePer1k },
    },
    flash: opts.flashTier && flashProvider
      ? { model: flashProvider(opts.flashTier.name), name: opts.flashTier.name, price: opts.flashTier.price }
      : { model: null, name: null, price: null },
    cnyFactorOf: opts.cnyFactorOf,
    onCallStart: opts.onCallStart,
    onFirstChunk: opts.onFirstChunk,
    onCallEnd: opts.onCallEnd,
    onDecision: (rec) => {
      const withRun = { ...rec, runId: opts.runId };
      try {
        appendStepModelRecord(opts.db, opts.taskId, withRun, { flashModel: opts.flashTier?.name ?? null });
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
