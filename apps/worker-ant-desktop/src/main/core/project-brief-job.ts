/**
 * zx_20261029_1 「知」——项目须知的后台生成作业（唯一调 LLM 的那一段）。
 *
 * 分工：`project-brief.ts` 负责零 LLM 的采样/提示词/解析/渲染/落库；
 *   本模块只做"取模型 → 一次有界 generateText → 解析 → 落账"。
 *   生成器可注入（rr 用假生成器直跑真实现；生产缺省 `createSafeProvider + generateText`）。
 *
 * ⚠ 一次生成一次调用：输入 ≤ `BRIEF_INPUT_MAX_CHARS`，输出 ≤ ANS 报的 `max_output_tokens`
 *   （未报则 `BRIEF_MAX_OUTPUT_TOKENS` 兜底）；超时 `BRIEF_GENERATE_TIMEOUT_MS`；
 *   失败写人话原因，且**不清空上一份成功须知**（`saveBriefFailed` 的语义）。
 * ⚠ 单飞：同一项目并发入队只跑一次（进程内锁；跨进程锁不在本轮范围）。
 */
import type Database from 'better-sqlite3';
import type { AnsClient } from '@worker-ant/ans-client';
import { createLogger } from './logger.js';
import { auxModelRequest } from './model-request.js';
import { estimateTokensFromChars } from './token-estimate.js';
// zx_20261204_1 S5「账」: 辅助 LLM 调用统一记入 ANS。
import { reportAuxLlmResult, auxPricingFromOptimal } from './aux-llm-usage.js';
import {
  BRIEF_INPUT_MAX_CHARS, PROJECT_BRIEF_MAX_TOKENS, composeBriefSourceHash,
  buildProjectBriefPrompt, collectProjectBriefInputs, decideAutoInit, loadProjectBrief,
  markBriefRunning, parseProjectBrief, saveBriefFailed, saveBriefReady,
} from './project-brief.js';

const logger = createLogger('project-brief');

/**
 * 模型输出 token 的**兜底**上界（ANS 未报 `max_output_tokens` 时才用它）。
 * ⚠ 这份预算**思维链也吃**：实测 `qwen3.5:9b`（ANS 选出的 balanced 档）1500 全花在思考上、
 *   `finish=length` 且正文为空 ⇒ 须知恒失败。故**优先照 ANS 报的上限**（与仓内其它辅助路
 *   `m.max_output_tokens || 4096` 同一口径），不在本处再往下压——压下去就是把思考模型饿死。
 *   另：ANS 可能把 thinking 模型也发下来（能力标签不拦人），不能假定拿到的一定是非思考模型。
 */
export const BRIEF_MAX_OUTPUT_TOKENS = 4096;
/**
 * 单次生成超时。**须 ≤ 详情页的跟进窗口**（renderer：1.5s 首跳 + 59×3s = 178.5s）：
 *   否则作业还在跑、界面已经放弃跟进，用户看到"生成中…"消失却既无结果也无原因。
 *   给足是因为本地思考模型冷启时一次要 100s+（实测 113s / 3537 tokens）。
 */
export const BRIEF_GENERATE_TIMEOUT_MS = 170_000;

export interface BriefGenerateInput {
  baseURL: string;
  apiKey: string;
  model: string;
  prompt: string;
  signal: AbortSignal;
  maxTokens: number;
}

export interface BriefGenerateResult {
  text: string;
  usage?: { promptTokens?: number; completionTokens?: number; outputTokens?: number; inputTokens?: number };
  /** 厂商给的结束原因（`stop`/`length`…）；空正文时据此说清"是截断还是模型没说话"。 */
  finishReason?: string;
}

export type BriefGenerateFn = (input: BriefGenerateInput) => Promise<BriefGenerateResult>;

/** 生产缺省：AI SDK v4 `generateText` + 唯一 provider 工厂（动态 import，避免 rr 拉进 provider）。 */
const defaultGenerate: BriefGenerateFn = async (input) => {
  const [{ generateText }, { createSafeProvider }] = await Promise.all([
    import('ai'),
    import('./ai-provider.js'),
  ]);
  const provider = createSafeProvider({ baseURL: input.baseURL, apiKey: input.apiKey });
  const r = await generateText({
    model: provider(input.model),
    prompt: input.prompt,
    temperature: 0.1,
    maxTokens: input.maxTokens,
    abortSignal: input.signal,
  });
  return { text: r.text ?? '', usage: r.usage as BriefGenerateResult['usage'], finishReason: r.finishReason };
};

const running = new Set<string>();

export interface RunProjectBriefInitDeps {
  db: Database.Database;
  ansClient: AnsClient;
  projectId: string;
  trigger: string;
  generate?: BriefGenerateFn;
}

export interface RunProjectBriefInitResult {
  ok: boolean;
  /** 已有同项目生成在跑 ⇒ 本次未执行（不是失败）。 */
  skipped?: boolean;
  reason?: string;
  tokensIn?: number;
  tokensOut?: number;
}

/** 超时判据（`AbortSignal.timeout` 在本作业里是唯一的 abort 来源）。 */
function isTimeoutError(err: unknown): boolean {
  const e = err as { name?: string; message?: string } | undefined;
  return /timeout|timed out|aborted/i.test(`${e?.name ?? ''} ${e?.message ?? ''}`);
}

/** 本次是否落在本机端点（只用于失败时多说一句，不改变选型）。 */
function localEndpointHint(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0') {
      return ' 本次选中的是本地模型，可在 ANS 调整端点优先级。';
    }
  } catch { /* 非法 URL ⇒ 不多说 */ }
  return '';
}

/** 从 usage 读真值；缺席则按字符估并如实返回。 */
function readUsage(
  usage: BriefGenerateResult['usage'] | undefined,
  promptChars: number,
  outChars: number,
): { tokensIn: number; tokensOut: number } {
  const inTok = usage?.promptTokens ?? usage?.inputTokens ?? 0;
  const outTok = usage?.completionTokens ?? usage?.outputTokens ?? 0;
  return {
    tokensIn: inTok > 0 ? inTok : estimateTokensFromChars(promptChars),
    tokensOut: outTok > 0 ? outTok : estimateTokensFromChars(outChars),
  };
}

/** zx_20261218_5：单次须知生成最多尝试的模型端点数量（主选 + 至多 2 个排除失败 URL 的候选）。 */
export const BRIEF_MAX_MODEL_ATTEMPTS = 3;

export interface BriefErrorInfo {
  kind: 'timeout' | 'quota' | 'auth' | 'rate_limit' | 'server' | 'network' | 'other';
  /** 是否值得换一个模型端点再试（超时/未知错不换）。 */
  failover: boolean;
  /** 配额错误原文里的重置时刻（如 `2026-12-21 00:00:00 +0800 CST`）。 */
  resetAt?: string;
  detail: string;
}

/**
 * zx_20261218_5（M-27）：项目须知生成失败分类。
 * 真事故（2026-12-18 12:48）：`deepseek-v4-pro`（Volcengine Ark 端点）返回
 *   `You have exceeded the weekly usage quota. It will reset at 2026-12-21 00:00:00 +0800 CST`
 *   ——旧实现直接透传英文且不换端点。
 */
export function classifyBriefError(err: unknown): BriefErrorInfo {
  const e = err as { name?: unknown; message?: unknown } | null;
  const name = String(e?.name ?? '');
  const detail = String(e?.message ?? err ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
  if (/timeout|timed out|aborted/i.test(`${name} ${detail}`)) return { kind: 'timeout', failover: false, detail };
  if (/usage quota|quota[^.]*exceed|exceeded[^.]*quota|insufficient[_\s-]?quota|weekly usage|配额已用尽|配额用尽/i.test(detail)) {
    const m = /reset at\s+(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\s*[+-]\d{4})?(?:\s*[A-Za-z]{2,6})?)/i.exec(detail);
    return { kind: 'quota', failover: true, ...(m?.[1] ? { resetAt: m[1].trim() } : {}), detail };
  }
  if (/\b401\b|\b403\b|unauthori|invalid api key|authentication|permission denied/i.test(detail)) return { kind: 'auth', failover: true, detail };
  if (/\b429\b|rate limit|too many requests|overloaded/i.test(detail)) return { kind: 'rate_limit', failover: true, detail };
  if (/\b5\d\d\b|service unavailable|internal server error|bad gateway/i.test(detail)) return { kind: 'server', failover: true, detail };
  if (/fetch failed|network|econn\w*|etimedout|eai_again|enotfound|socket|hang up/i.test(detail)) return { kind: 'network', failover: true, detail };
  return { kind: 'other', failover: false, detail };
}

/**
 * 跑一次项目须知生成。**永不抛出**：所有失败都落 `saveBriefFailed` 并返回 `{ok:false, reason}`。
 */
export async function runProjectBriefInit(deps: RunProjectBriefInitDeps): Promise<RunProjectBriefInitResult> {
  const { db, ansClient, projectId, trigger } = deps;
  if (!projectId) return { ok: false, reason: '缺少项目 id' };
  if (running.has(projectId)) return { ok: true, skipped: true, reason: '同一项目的须知正在生成' };
  running.add(projectId);
  // 本次尝试实际选中的模型/端点：失败时如实入账（选型前失败则留空，不拿上次的值冒充）。
  let attemptedModel = '';
  let attemptedUrl = '';
  // zx_20261218_5：本轮实际尝试过的模型与端点（失败换候选/落账用）。
  const triedModels: string[] = [];
  const triedUrls: string[] = [];
  // zx_20261111_1 B2: ANS 只在请求了 preferRemote 时带本键；缺键＝旧 ANS 或未请求，按"未知"处理。
  let usedLocalFallback: boolean | undefined;

  try {
    const proj = db.prepare('SELECT name, description, working_dir FROM wa_projects WHERE id = ?')
      .get(projectId) as { name?: string; description?: string; working_dir?: string } | undefined;
    if (!proj) return { ok: false, reason: '项目不存在' };

    const workingDir = String(proj.working_dir ?? '');
    const description = String(proj.description ?? '');
    const hasDescription = description.trim().length > 0;
    const auto = decideAutoInit(workingDir);
    // zx_20261111_2：描述是用户亲手写的优先事实源——目录不可用/为空但描述非空时仍可生成。
    if (!auto.run && auto.reason !== '工作目录为空' && !hasDescription) {
      // 两样来源都不可用：原因把"目录不可用 + 描述为空"一起说清，别让人猜缺哪样。
      saveBriefFailed(db, projectId, `无法读取工作目录：${auto.reason}，项目描述也为空`, trigger);
      return { ok: false, reason: auto.reason };
    }

    markBriefRunning(db, projectId, trigger);

    const inputs = await collectProjectBriefInputs(workingDir);
    if (inputs.files.length === 0 && inputs.tree.length === 0 && !hasDescription) {
      const reason = auto.reason === '工作目录为空'
        ? '工作目录为空，没有可读的资料'
        : (auto.run ? '工作目录中未读到可用资料，项目描述也为空' : `${auto.reason}，项目描述也为空`);
      saveBriefFailed(db, projectId, reason, trigger);
      return { ok: false, reason };
    }

    // 辅助路缺省排除 reasoning（防思考吃光输出预算），但池中只剩思考模型时不应直接失败：
    //   先按缺省口径选一次，选不到再放宽一次（zx_20261111_2 追加；缺省口径本身未变）。
    const pickModel = async (allowReasoning: boolean, excludeUrls: string[] = []) => {
      try {
        const base = auxModelRequest({ strategy: 'balanced', allowReasoning });
        return await ansClient.getOptimalModel(excludeUrls.length > 0 ? { ...base, excludeUrls } : base);
      } catch {
        return undefined;
      }
    };
    let m = await pickModel(false);
    if (!m?.url || !m?.api_key || !m?.model_name) {
      m = await pickModel(true);
      if (m?.url && m?.api_key && m?.model_name) {
        logger.warn(
          { projectId: projectId.slice(0, 8), model: m.model_name },
          'project-brief: 池中无非思考 chat 模型，本轮放宽为思考模型',
        );
      }
    }
    if (!m?.url || !m?.api_key || !m?.model_name) {
      const reason = '无可用 chat 模型（已尝试非思考与思考模型；ANS 未连接或无可用模型）';
      saveBriefFailed(db, projectId, reason, trigger);
      return { ok: false, reason };
    }
    const prompt = buildProjectBriefPrompt(inputs, String(proj.name ?? ''), description);
    if (prompt.length > BRIEF_INPUT_MAX_CHARS * 2) {
      // 防御：提示词主体受采样预算约束，超出的只可能是包装文本；仍以采样上限为准
      logger.warn({ projectId: projectId.slice(0, 8), chars: prompt.length }, 'project-brief: 提示词异常偏长');
    }

    const generate = deps.generate ?? defaultGenerate;
    let current = m;
    let result: BriefGenerateResult | undefined;
    let lastErr: unknown;
    while (current?.url && current?.api_key && current?.model_name && triedModels.length < BRIEF_MAX_MODEL_ATTEMPTS) {
      if (triedUrls.includes(current.url)) break;
      attemptedModel = current.model_name;
      attemptedUrl = current.url;
      usedLocalFallback = (current as { usedLocalFallback?: unknown }).usedLocalFallback === true;
      if (usedLocalFallback) {
        logger.warn({ projectId: projectId.slice(0, 8), model: current.model_name }, 'project-brief: 无远端候选，本轮回退本地模型');
      }
      triedModels.push(current.model_name);
      triedUrls.push(current.url);
      try {
        result = await generate({
          baseURL: current.url,
          apiKey: current.api_key,
          model: current.model_name,
          prompt,
          signal: AbortSignal.timeout(BRIEF_GENERATE_TIMEOUT_MS),
          maxTokens: current.max_output_tokens || BRIEF_MAX_OUTPUT_TOKENS,
        });
        lastErr = undefined;
        break;
      } catch (err) {
        lastErr = err;
        const info = classifyBriefError(err);
        if (!info.failover) throw err;
        logger.warn(
          { projectId: projectId.slice(0, 8), model: current.model_name, kind: info.kind, errMsg: info.detail.slice(0, 200) },
          'project-brief: 模型调用失败，尝试其他模型端点',
        );
        let next = await pickModel(false, triedUrls);
        if (!next?.url || !next?.api_key || !next?.model_name) next = await pickModel(true, triedUrls);
        if (!next?.url || !next?.api_key || !next?.model_name) break;
        current = next;
      }
    }
    if (!result) throw lastErr ?? new Error('模型未返回结果');
    const usedModel = current?.model_name || attemptedModel;

    const brief = parseProjectBrief(result.text || '');
    if (!brief) {
      const preview = String(result.text || '').replace(/\s+/g, ' ').slice(0, 200);
      // 空正文 + `finish=length` ⇒ 预算被思考吃光（见 BRIEF_MAX_OUTPUT_TOKENS 注）。说清病根，
      //   别让人对着"响应开头：空"猜是模型坏了还是没配额。
      const exhausted = !preview && result.finishReason === 'length';
      const reason = exhausted
        ? `模型未产出正文：输出预算（${BRIEF_MAX_OUTPUT_TOKENS} tokens）在思考阶段用尽（finish=length），可换非思考模型或调高预算`
        : `模型未返回可解析的须知 JSON（响应开头：${preview || '空'}）`;
      saveBriefFailed(db, projectId, reason, trigger, attemptedModel);
      return { ok: false, reason };
    }

    // zx_20261204_1 S5「账」: 有真 usage 才报（`readUsage` 的估算不进 ANS 账——不把「不知道」伪装成「知道」）。
    reportAuxLlmResult(ansClient, usedModel, result, projectId, auxPricingFromOptimal(current));
    const { tokensIn, tokensOut } = readUsage(result.usage, prompt.length, String(result.text || '').length);
    saveBriefReady(db, projectId, {
      brief,
      sourceHash: composeBriefSourceHash(inputs.fingerprint, description),
      model: usedModel,
      tokensIn,
      tokensOut,
      trigger,
    });
    logger.info(
      {
        projectId: projectId.slice(0, 8), files: inputs.files.length, tree: inputs.tree.length,
        descChars: description.trim().length, tokensIn, tokensOut,
      },
      'project-brief: 生成完成',
    );
    return { ok: true, tokensIn, tokensOut };
  } catch (err) {
    const msg = (err as Error)?.message || String(err);
    const info = classifyBriefError(err);
    const attemptedLabel = triedModels.length > 0 ? triedModels.join('、') : attemptedModel;
    // 超时要把"是谁没在时限内返回、旧须知还在不在"说清，别让界面只显示英文 abort 文本。
    let reason = `生成失败：${msg}`;
    if (info.kind === 'timeout' || isTimeoutError(err)) {
      const kept = (() => {
        try { return loadProjectBrief(db, projectId)?.brief ? '；已保留上一份成功须知' : ''; } catch { return ''; }
      })();
      reason = `生成超时（${Math.round(BRIEF_GENERATE_TIMEOUT_MS / 1000)} 秒）：本轮模型「${attemptedModel || '未选型'}」未在时限内返回${kept}。${localEndpointHint(attemptedUrl)}`.trim();
    } else if (info.kind === 'quota') {
      const kept = (() => {
        try { return loadProjectBrief(db, projectId)?.brief ? '；已保留上一份成功须知' : ''; } catch { return ''; }
      })();
      const reset = info.resetAt ? `，预计 ${info.resetAt} 重置` : '';
      const tried = triedModels.length > 1 ? `；已尝试模型：${triedModels.join('、')}` : '';
      reason = `生成失败：模型「${attemptedModel || '未选型'}」配额已用尽${reset}${tried}${kept}。可在 ANS 更换可用模型或稍后重试`;
    } else if (info.kind === 'auth') {
      reason = `生成失败：模型「${attemptedModel || '未选型'}」鉴权失败（API Key/权限不可用）。请在 ANS 检查该模型端点凭据`;
    } else if (info.kind === 'rate_limit') {
      reason = `生成失败：模型「${attemptedModel || '未选型'}」触发限流（请求过多）。请稍后重试或在 ANS 更换模型`;
    }
    try { saveBriefFailed(db, projectId, reason, trigger, attemptedLabel); } catch { /* 落账失败不吞掉原始错误 */ }
    logger.warn({ projectId: projectId.slice(0, 8), errMsg: msg, attemptedModel: attemptedLabel, errorKind: info.kind }, 'project-brief: 生成失败');
    return { ok: false, reason };
  } finally {
    running.delete(projectId);
  }
}

/** rr / 自检用：是否仍有同项目生成在跑（只读观测）。 */
export function isProjectBriefRunning(projectId: string): boolean {
  return running.has(projectId);
}

/** 渲染须知时也受同一 token 上界（此处重导出，免消费侧再引一个常量来源）。 */
export { PROJECT_BRIEF_MAX_TOKENS };
