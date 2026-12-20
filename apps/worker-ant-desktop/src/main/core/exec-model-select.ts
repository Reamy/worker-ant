/**
 * zx_20260921 M8（重构·只动形不动义）: `executeTask` 的**模型选型段**——能力派生 → 向 ANS 要模型 →
 * 三级降级链 → context 窗口兜底 → 执行前策略闸。
 *
 * 搬迁来源：`core/agent-executor.ts` 的 `executeTask` 原选型段，**逐字搬运**，只加函数包裹层、
 * 把外部读值提成参数（`taskCtxJson` / `ansClient` / `archetype` / `modelStrategy` / `db`·`taskId`·`projectId`），
 * 并把**一处** `return { content, steps: 0 }`（策略引擎判暂停）形态化为 `return { stopped: { content } }`。
 *
 * **为什么单独成模块**：这一段是"输入几个读值 + 1 个已建好的 `ansClient`、输出 1 个 `modelResult`"的**单向段**，
 * 中间不写任何跨段累加量，是整条 `executeTask` 里第二好切的一刀（仅次于入口段）。
 * 段内诸局部量凡**下游还要读**的一律随结果回传（`hasMedia`、`sdkRetryCtx`），免得调用方去猜。
 *
 * **在册的两处刻意保留**（勿"顺手统一"）：
 *  · `hasMedia` 与 `needsVision` **不是同一个闸门**——前者"有件（决定要不要装配）"，后者"有**图片族**
 *    （决定要不要向 ANS 要 `vision`）"。M1 起附件可以是音频/PDF，拿"有件"去要 `vision` 是参数对不上。
 *  · `modelCaps` / `maxCostPer1k` 只在本段的两处"如实告知"里用（选型失败文案 + 日志），**不外传**。
 *
 * 返回 `hasMedia` 供下游装配附件内联用（调用方 `if (hasMedia) {...}` 那一段）。
 */
import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { buildModelRequest, compareModelCapabilities, isCheaperFullMatch, deriveMinContextWindow, deriveModelCapabilities, matchFailureSummary, readMaxCostPer1k, taskHasMedia, attachmentsNeedVision, assessCapabilityGate, capabilityGateMessage, fallbackCapabilityShortfall, hardCapabilityDegradeNote } from './model-request.js';
// zx_20261003 M3: 选型期判族的**嗅探口**——与装配层（`attachment-inline.ts` 的 `defaultIo.readHead`）
//   共用同一实现，两处对同一件东西必得同族（详见 `file-head.ts` 头注释）。
import { readHeadFromFile } from './file-head.js';
import { evaluateFailurePolicies } from './policy-engine.js';
// zx_20261012_2 批一（策略可配）: 阈值/窗口读库真源 + 窗内失败数唯一取数实现。
import { countRecentFailures, loadPolicies } from './policy-config.js';
// zx_20261012_2 批一: 策略闸总开关（缺省即开）——关 ⇒ 连取数都不取，逐字回旧行为。
import { readBoolSetting, readBoolSettingDefaultOff } from './settings-bool.js';
import { pauseTask } from './pause-task.js';
import { PAUSE_REASON_POLICY_PAUSED } from './pause-reason.js';
// zx_20261012_2 批五 M5: `notify_admin` 策略动作须**真的通知到人**（此前只写会话行，名实不符）。
import { pushImNotify } from './im/im-notify.js';
import type { TaskArchetype } from './task-archetype.js';
import { categoryStrengthOf, normalizeModelKey, TASK_FIT_CATEGORY_LABEL, type TaskFitCategory } from '@worker-ant/shared-types';
import { taskCategoryOf } from './model-category-fit.js';
// zx_20261107_1 B6：选型五要素的**结构化载体**（行体由它派生，落 `context_json.model_selection`）。
import { formatModelSelectionReason, degradeNoticeText, persistModelSelection, type ModelSelection, type ModelSelectionPinned } from './model-selection.js';
import { resolvePinnedModel } from './model-preference.js';
import { readModelAvoid } from './model-avoid.js';
import { createLogger } from './logger.js';
// zx_20261214_4 S1: `chat/completions` 全路径的唯一真源（`packages/ans-client/src/chat-url.ts`），
//   桌面探活复核不另手拼一份（`/v1`、`/v1beta` 等 URL 形态由它按 url 自身结构处理）。
import { resolveChatCompletionsUrl } from '@worker-ant/ans-client';

const logger = createLogger('exec-model-select');

// ── zx_20261214_4 S1: 探活「同一把尺」与「同 URL 不算降级」的零依赖纯函数 ─────────────────────
//   · 状态码集合与 ANS `apps/ans-server/src/routes/models.ts:62` 同尺，不另立第二份口径；
//     `/models` 回这些码常是网关特性（真标本：火山方舟 Agent Plan 网关对 Bearer Key 的 /models
//     回 401，而同一把 Key 的 chat/completions 正常 200），不代表 Key 坏、更不代表端点死。
//   · 判「同 URL」前做规范化（trim / 去尾斜杠 / 忽略 query·hash / host 大小写不敏感），
//     免得 `https://A.example/v1/` 与 `https://a.example/v1` 被当成两个端点，
//     把「其实没换」放大成「已切换」。
export const CHAT_FALLBACK_STATUSES: ReadonlySet<number> = new Set([401, 403, 404, 405]);

/** `GET /models` 非 2xx 且状态码落 `CHAT_FALLBACK_STATUSES` ⇒ 该用 `POST /chat/completions` 复核；500 等真故障照实报。 */
export function shouldChatProbeFallback(status: number, ok: boolean): boolean {
  return !ok && CHAT_FALLBACK_STATUSES.has(status);
}

/** 规范化端点 URL 以便「同否」比较：trim、忽略 query/hash、host 小写（`new URL` 负责）、去尾斜杠。 */
export function normalizeUrl(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    u.hash = '';
    u.search = '';
    u.pathname = u.pathname.replace(/\/+$/, '');
    return u.toString().replace(/\/+$/, '');
  } catch {
    // 解析不出（无 scheme 等）——退化为 trim + 去尾斜杠 + 小写比较，不编一个更长的 URL。
    return s.replace(/\/+$/, '').toLowerCase();
  }
}

/** 两个端点 URL 是否同一个（规范化后相等）；任一为空 ⇒ `false`（无从判定不当作同）。 */
export function isSameEndpointUrl(a: unknown, b: unknown): boolean {
  const na = normalizeUrl(a);
  if (!na) return false;
  return na === normalizeUrl(b);
}

// ── zx_20261214_4 S2: 探活结论按规范化 URL 短窗复用（进程内） ─────────────────────
//   · 为什么：候选端点常常同一 URL（DB 实测三端点 url 一字不差），一次选型里
//     `checkHealth(mr.url)` 与 `checkHealth(tier2.url)` 打的是同一条 `/models`；
//     跨任务、跨恢复重跑也各自重测。短窗复用把同 URL 的第二次探活短路掉。
//   · 键 = `normalizeUrl(url)`（与 S1 同一归一函数，**键不含 api_key**，防泄密）；
//     纯内存 Map，进程重启即清（不做持久化）。
//   · TTL 取短（基于实测 ~90ms/次探活的真实量级，不是「5s 超时」）：
//     `ok=true` 45s（避免把短暂抖动恢复的端点长期误判为死）；
//     `ok=false` 15s（更短：缓存错误「不可用」结论收益极小、风险是被缓存结论压过实时恢复；
//     命中缓存的 `ok=false` 仍只是「探活未过 ≠ 端点已死」，判据语义不变）。
export const HEALTH_PROBE_TTL_OK_MS = 45_000;
export const HEALTH_PROBE_TTL_FAIL_MS = 15_000;
/** 短窗复用缓存：键 = 规范化 URL（不含 api_key），值 = 真探结论与写入时刻。 */
const healthProbeCache: Map<string, { ok: boolean; at: number }> = new Map();
/** 可注入时钟（受控回归跨 TTL 用）；缺省 `Date.now`。 */
let healthProbeNow: () => number = () => Date.now();
/** 注入时钟（测试替换）；传回 `() => Date.now()` 即还原。 */
export function setHealthProbeClock(now: () => number): void { healthProbeNow = now; }
/** 清空探活缓存（进程内所有 URL 的短窗结论）。 */
export function clearHealthProbeCache(): void { healthProbeCache.clear(); }
/** 读探活缓存：命中且未过 TTL ⇒ 返回结论；过期/无键/空 URL ⇒ `null`（该真探）。 */
export function readHealthProbeCache(url: unknown): boolean | null {
  const key = normalizeUrl(url);
  if (!key) return null;
  const hit = healthProbeCache.get(key);
  if (!hit) return null;
  const ttl = hit.ok ? HEALTH_PROBE_TTL_OK_MS : HEALTH_PROBE_TTL_FAIL_MS;
  if (healthProbeNow() - hit.at >= ttl) { healthProbeCache.delete(key); return null; }
  return hit.ok;
}
/** 写探活缓存（真探结论 + 时刻）；空 URL 不写（无从归一，不跟别处串）。 */
export function writeHealthProbeCache(url: unknown, ok: boolean): void {
  const key = normalizeUrl(url);
  if (!key) return;
  healthProbeCache.set(key, { ok, at: healthProbeNow() });
}

/** 与 `AgentContext.getAnsClient` 的返回**同形**（只取本段用到的那一个方法，避免把整个 ctx 类型拖进来）。 */
export interface AnsClientLike {
  getOptimalModel: (params: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

/**
 * zx_20261012_3 批三（「明处」· 选得明）: 这个模型**跑在哪**——`本机` / `局域网` / `云端` / `未知`。
 *
 * 「为什么这次用的是 qwen3.5:9b 而不是 DeepSeek」这类问题的答案，一半在**策略**、另一半在
 * **端点的归属**：本地自建端点天然更便宜、更可能被 `balanced` 策略选中。选型留痕必须说得出这一格。
 *
 * ⚠ 与 `ans-supervisor.ts` 的 `isLocalUrl` **刻意不是一把尺**，勿"顺手统一"：
 *   · `isLocalUrl` 答的是「**可否由桌面端代起**」——探到 LAN 上**别的机器**时绝不代起，故 LAN ⇒ `false`
 *     （该语义被 `rr_zx_20261005_ans.ts` M21-3b 钉死，点名 `10.0.0.5 ⇒ false`）；
 *   · 本函数答的是「**这个模型跑在哪**」——LAN 自建（另一台机器上的 Ollama）本就是"不在公网上"，
 *     故 LAN ⇒ `局域网`。两问不同，同一个 url 得不同答案**是对的**，不是 bug。
 * 非 URL / 主机名认不出 ⇒ `未知`（如实少说，不替它编一个 `云端`）。
 */
export function endpointScope(raw: string): '本机' | '局域网' | '云端' | '未知' {
  let host: string;
  try {
    host = new URL(raw).hostname;
  } catch {
    return '未知';
  }
  if (!host) return '未知';
  // 环回 + 通配绑定地址（`0.0.0.0` 只会指向"本机上跑的那个"）
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host === '0.0.0.0') return '本机';
  // RFC1918 私网 + 链路本地（169.254/16）+ mDNS 的 `.local`——自建端点最常见的三种形态
  if (
    /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || /^169\.254\./.test(host)
    || host.endsWith('.local')
  ) return '局域网';
  return '云端';
}

/**
 * zx_20261012_3 批三: 能力匹配的**如实**标签。
 *
 * 优先采信 ANS 自陈的 `capabilityMatch`（`'full' | 'partial'`，zx_20261002 M14 起随包返回）；
 * 该键缺席（旧 ANS / 旧账）则**现算**（`finalCaps`，与装配图片闸同一把尺）；两处都取不到 ⇒ `未知`
 * ——**不许**在这里默认成 `full`：那是替一个我们并不知道的事实签字（与"不编『不符』"同一条尺）。
 */
export function capabilityMatchLabel(
  modelResult: Record<string, unknown>,
  finalCaps: { got: string[]; missing: string[] } | null,
): string {
  const declared = modelResult.capabilityMatch;
  if (declared === 'full' || declared === 'partial') return declared;
  if (finalCaps) return finalCaps.missing.length === 0 ? 'full' : `缺${finalCaps.missing.length}项`;
  return '未知';
}

/**
 * 降级链上的一跳 / `sdk_fallback` 的存档形状。
 *
 * zx_20260929 M6-1c: 此前三处（`tier2`/`tier3`/`sdk_fallback`）各写一份**同形的内联字面量类型**，
 * 且都**没有** `capabilities`——于是本文件里所有换路点都拿不到"换过去的那个模型具不具备能力"。
 * 收成一处类型，并补上 `capabilities`（ANS 侧 M6-1a 起已随每一跳返回）。
 * ⚠ `capabilities` 声明为 `unknown`：值可能是**键缺席**（旧 ANS / 旧账）、数组、或脏数据，
 *   一律交 `compareModelCapabilities` 按"是不是数组"判（不在这里就地假定它是数组）。
 */
interface EndpointHop {
  url?: string;
  api_key?: string;
  model_name?: string;
  capabilities?: unknown;
  context_window?: unknown;
  // zx_20261107_1 B6：降级/沿用换路时，费用与供应商身份必须**随跳走**——否则账上仍按上一跳的价归因。
  input_price_per_1k?: unknown;
  output_price_per_1k?: unknown;
  /** zx_20261219_3 S3：缓存命中价随跳走（换路后仍按真实缓存价计费）。 */
  cache_read_price_per_1k?: unknown;
  provider_id?: unknown;
  provider_currency?: unknown;
}

/** 策略引擎在执行前闸口判了暂停 ⇒ 本段就此收尾，调用方须立刻 `return { content, steps: 0 }`。 */
export interface ModelSelectStopped {
  stopped: { content: string };
}

/** 选型完成。 */
export interface ModelSelectPicked {
  /** 最终选中的模型端点（已含三级降级 / context 窗口兜底的结果）。 */
  modelResult: Record<string, unknown>;
  /** 任务是否**带件**（决定下游是否装配附件内联）——注意它**不是** `needsVision`。 */
  hasMedia: boolean;
  /**
   * 任务 `context_json` 的解析结果。原段内是局部量，因**下游两处仍要读**才随结果回传：
   * 装配附件内联要 `sdkRetryCtx.attachments`（`buildAttachmentParts` 的输入）。
   */
  sdkRetryCtx: Record<string, unknown>;
  /**
   * zx_20260930 M10: **实际在用的那个模型**（换路之后）自陈具备的能力清单，原样回传供调用方
   * 传给 `buildAttachmentParts`——由**那一层**去判"这些图片该不该送出去"。
   *
   * 为什么回传**清单**而不是回传一个算好的布尔：装配层的接口要的就是清单（`BuildAttachmentPartsOptions`），
   *   若这里改成布尔，调用方就得**合成**一个 `[]`/`['vision']` 去喂——那是在一个有名有姓的值里编造内容，
   *   而真清单此刻**就在手边**（`finalCaps.got`）。回传原值既有真源、又少一层转译。
   *
   * `null` = 回包没带能力清单（`compareModelCapabilities` 返回 `null`）⇒ 下游**不设闸**：
   *   那是"无从比对"，不是"不具备"（见 `BuildAttachmentPartsOptions` 的同一条尺）。
   */
  modelCapabilities: string[] | null;
  /**
   * zx_20261107_1 B6: 本次选型的**结构化记录**（与落账的选型行同源）。
   * 调用方不再需要解析中文行；GUI 的「为什么选它」直接读它（落库副本在 `context_json.model_selection`）。
   */
  modelSelection: ModelSelection;
}

export type ModelSelectResult = ModelSelectStopped | ModelSelectPicked;

/**
 * zx_20261214_3 B3（M1/M23）：相同系统通知**只落一条**（按 `task_id + role='system' + content` 精确判重）。
 *
 * 病根（真标本）：任务每次恢复都会重跑选型段，同一事实的 `[降级通知]` / `[选型·指定]` / `[选型·沿用]`
 *   被一字不差地再写一遍（06:26 与 06:35 两条同文），会话流被复读噪声淹没。
 * 口径：**同文幂等、变文重发**——事实变了（换到别的模型/端点/成因）文案自然不同 ⇒ 照常落新行；
 *   判重失败或写失败一律不阻断选型（best-effort）。`[选型·指定/沿用]` 与 `context_json.model_selection`
 *   仍每次尝试落库（写口不变），这里只抑制重复的**会话行**。
 */
export function insertSystemNoticeOnce(db: Database.Database, taskId: string, content: string): boolean {
  try {
    const hit = db.prepare(
      "SELECT 1 AS hit FROM wa_task_conversations WHERE task_id = ? AND role = 'system' AND content = ? LIMIT 1",
    ).get(taskId, content) as { hit?: number } | undefined;
    if (hit) return false;
    db.prepare(
      "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))",
    ).run(crypto.randomUUID(), taskId, content);
    return true;
  } catch {
    return false;
  }
}

export async function selectModelForTask(o: {
  db: Database.Database;
  taskId: string;
  projectId: string;
  /** 任务 `context_json` 原文（本段内部自行 `JSON.parse`，与搬迁前一致）。 */
  taskCtxJson: string;
  ansClient: AnsClientLike;
  archetype: TaskArchetype;
  modelStrategy: string;
  /**
   * zx_20261012_3 批三: 本任务用的策略**从哪来**（`natural` 自然涌现 > `learned` 已学习 > `default` 硬编码）。
   *
   * 声明为**可选**：本段的既有调用面不止生产那一处——四支 rr 套件也直接调它（`rr_zx_20260929` /
   * `rr_zx_20260921` / `rr_zx_20260921_1` / `rr_zx_20261012_2`），它们不关心策略来源。做成必填
   * 会逼那些调用方**编一个值**喂进来——那是为过编译而在有名有姓的字段里填假话（同
   * `execution_mode` 那条尺）。缺席 ⇒ 留痕写 `未知`（如实少说），**不**默认成 `default`。
   */
  strategySource?: string;
  /**
   * zx_20261018_3 批四「度」: 本任务体的字符量（标题 + 描述 + 验收 + 附件折算），用于派生
   * **请求侧最小上下文窗口**。可选——不传 ⇒ 该键不出现（既有调用面/四支 rr 不关心体量）。
   */
  taskChars?: number;
  /**
   * zx_20261104_1 M5（G5 · 恢复不是重开一局）：**恢复路**重选型时希望沿用的上次模型。
   * 只在恢复路传（首跑不传 ⇒ 本段整段不生效，行为零变）；详见下方"沿用"段。
   */
  preferredModel?: string;
  /** zx_20261219_2 S2：规划子档（true ⇒ 任务类别按 planning 取该类别强模型；缺省 false 行为不变）。 */
  planProfile?: boolean;
}): Promise<ModelSelectResult> {
  const { db, taskId, projectId, taskCtxJson, ansClient, archetype, modelStrategy, strategySource, taskChars, preferredModel, planProfile } = o;
  // zx_20261219_2 S2：指定模型必须在向 ANS 请求**之前**就作为偏好进池——否则「pinned 事后只认三跳池」
  //   会在成本护栏/三跳次序下把用户指定的模型丢掉（真库 56 例 applied=0，其中 51 例 default）。
  const pinned = resolvePinnedModel(db, projectId, preferredModel, taskId);
  const taskCategory: TaskFitCategory | null = taskCategoryOf({ archetype, planProfile });
  // P2修③ (2026-09-01): 失败重试不再排除 reasoning——原先的硬排除会误伤智谱 glm-5.2(128K max_output)、deepseek-v4-pro 等
  // 稳定大云模型，导致降级候选只剩本地 Ollama(GPU OOM)；改由 ANS 跨provider备用的云端优先选型 + context 门槛兜底。
  let sdkRetryCtx: Record<string, unknown> = {};
  try { sdkRetryCtx = JSON.parse(taskCtxJson || '{}'); } catch { /* 忽略 */ }
  // zx_20260920_1 M4（墨子·摹略万物之然）: 能力**不再写死**——由形态派生（含媒体则加 `vision`）。
  //   此前六档形态要的是同一样东西（`['chat','function-calling']`），"写代码"与"闲聊"的入围条件一模一样。
  //   成本上限**未配置则该键不出现**（"没这笔账"≠"账上是 0"——0 在 ANS 侧是"只要免费模型"的合法上限）。
  const hasMedia = taskHasMedia(sdkRetryCtx);
  // zx_20260921 M2: **两个闸门不是同一个**——`hasMedia`（有件，决定要不要装配）与
  //   `needsVision`（有**图片族**，决定要不要向 ANS 要 `vision`）。M1 起附件可以是音频/PDF，
  //   拿"有件"去要 `vision` 是**参数对不上**：MP3 不会因为选了个收图模型就听得懂。
  // zx_20261003 M3: 注入**真读头**（`readHeadFromFile`）⇒ 判族与装配层同尺（魔数优先）——
  //   一件改名 `.bin` 的视频在这里就能被认出是 video（而非 `binary`），`vision` 才要得到。
  const needsVision = attachmentsNeedVision(sdkRetryCtx.attachments, readHeadFromFile);
  const modelCaps = deriveModelCapabilities(archetype, { hasMedia: needsVision });
  const maxCostPer1k = readMaxCostPer1k(db);
  // ★ zx_20260920_1 M9-fix：请求体**只经 `buildModelRequest` 一处构造**。
  //   此前这里把它的函数体**内联**了一份，于是"未配置则该键不出现"这条保证落在**函数**上、
  //   而生产走的是**内联那份**——函数只有 rr 在调（判据跑的是生产绕开的实现），与本轮病根同形。
  //   两处仍各自持有 `modelCaps`/`maxCostPer1k` 局部量，只为下方"选型失败"如实告知用。
  const modelReq = buildModelRequest({
    archetype,
    strategy: modelStrategy,
    hasMedia: needsVision,
    maxCostPer1k,
    taskChars,
    taskCategory,
    preferredModels: pinned?.requested ? [pinned.requested] : undefined,
  });
  // zx_20261018_3 批四「度」: 封顶是**诚实的损耗**——任务体量派生的门槛撞到上限时如实留痕，
  //   不假装"这个任务只需 256K"。未给 taskChars ⇒ 不记（没这回事，不是 0）。
  if (taskChars !== undefined && Number.isFinite(Number(taskChars))) {
    const derived = deriveMinContextWindow(Number(taskChars));
    if (derived.capped) {
      logger.info({ taskId: taskId.slice(0, 8), taskChars: Number(taskChars), minContextWindow: derived.minContextWindow }, '任务体量派生的上下文门槛撞上限→封顶');
    }
  }
  // zx_20261213_2 B3（F9）：带上次挂起端点的冷却避让（未过期的才带；过期条目 readModelAvoid 会滤掉）。
  try {
    const prev = JSON.parse(taskCtxJson || '{}') as Record<string, unknown>;
    const avoid = readModelAvoid(prev, Date.now());
    if (avoid.length > 0) (modelReq as Record<string, unknown>).excludeUrls = avoid;
  } catch { /* 坏 ctx 不带避让 */ }
  const modelResult = await ansClient.getOptimalModel(modelReq as Parameters<typeof ansClient.getOptimalModel>[0]) as Record<string, unknown>;
  // zx_20261212_2 B12（F9/F32）：辅助路排除 reasoning 后零命中，ANS 会放宽回退；如实留 WARN。
  if (modelResult.capabilityFallback === 'exclude') {
    logger.warn({ taskId: taskId.slice(0, 8), model: String(modelResult.model_name ?? '') }, '辅助选型：排除 reasoning 后零命中，已回退到 reasoning 模型（capabilityFallback=exclude）');
  }

  /**
   * 把模型**换成**这一跳，并把账一起带走。
   *
   * zx_20260929 M6-1c: 此前三处换路各写四行（url/model_name/api_key 各赋一次）而**都不动
   * `capabilities`** ⇒ 换完之后回包仍替**旧模型**声称能力。收成一处，`capabilities` 跟着换。
   *
   * zx_20260930 M10: **四个换路点现在共用这一处**（`sdk_fallback` 也并进来）。此前 `sdk_fallback`
   *   自己写一份、本函数供其余三处，两份**唯一**的差别是"这一跳没给钥匙时怎么办"，而那个差别
   *   **一句注释都没有**——靠"两份相似代码的偶然不一致"承载一条真结论，读的人看不出哪个是有意的。
   *   现在把它提成**必填参数**：差别本身是对的（见下），但不许再以隐式形态存在。
   *
   * @param apiKeyPolicy 这一跳**没带** `api_key` 时怎么办：
   *  · `'drop'` —— **不沿用旧钥匙**，写成空串。`sdk_fallback` 走这条：它换的是**另一家**
   *    provider（账户级故障触发的），旧钥匙属于那个**坏账户**，带过去只会再失败一次；
   *    写空串 ⇒ 显式失败，好过拿错钥匙去撞（zx_20260929 §4-17 的结论）。
   *  · `'reuse'` —— 沿用旧钥匙。`tier2`/`tier3`/context 升级走这条：它们是"主端点**探活没过**"的
   *    **可用性**备用，同族端点常同钥匙。
   *    ⚠ 如实登记（zx_20260930 §2.9-M10）：`tier3` 按上面的道理是**跨** provider、与 `sdk_fallback`
   *    同类，却走 `'reuse'`。这一格**当前取不到标本**——ANS 侧 `decryptEndpoint` 恒把
   *    `api_key: decryptApiKey(e.api_key_ref)` 填进每一跳（解不开则整跳为 `null`、那一支根本不进），
   *    故"跳在场而钥匙缺席"在现网不可能发生。差异**在册、当前不可达**，本轮只做显式化，不改行为。
   *
   * ── zx_20261002 M13 **裁定：「可用性备用不回验」**（已定案，勿再当缺陷复述）────────────────────
   * 本函数在 `tier2`/`tier3` 这两跳上**不做能力回验**，理由是**回验在此取不到可行动作**：
   *   · `tier2`/`tier3` 是"主模型**探活没过**"时的**可用性**备用——目的就是**让任务能开工**；
   *   · 判"不符"若**抛** ⇒ 把任务判死（原地只剩一个探活不过的原端点），与"备用"的存在意义相反；
   *   · 判"不符"若**换别的** ⇒ 没有别的：回包里能救场的就这一两跳，且原端点已知探活不过。
   *   ⇒ 验了也**不能改结果**，故**不验**。替代物是**如实告知**：换路时能力清单随跳带走，
   *     三处调用点各记 `tier`/`provider` 供事后核对；装配层再按**实际在用**的清单判图片能力闸
   *     （见 `needsVision` 那段）。一个**能开工但降级**的模型，好过一个**开了工却判死**的任务。
   *
   * ⚠ 与下方 `sdk_fallback` 支的**已回验 + 如实抛出**刻意**不是一把尺**（用户 2026-09-29「分路处理」裁定）：
   *   那支是**账户级故障的降级路**，备用也不合格＝"没有可用模型"，该抛；本处是"主端点已死、备用来救场"，
   *   两情形不同，故处置不同——**别把两处"统一"起来**（那是把一条真结论抹平成一句口号）。
   */
  const applySwap = (hop: EndpointHop, apiKeyPolicy: 'reuse' | 'drop') => {
    modelResult.url = hop.url || modelResult.url;
    modelResult.model_name = hop.model_name || modelResult.model_name;
    modelResult.api_key = hop.api_key || (apiKeyPolicy === 'reuse' ? modelResult.api_key : '') || '';
    if (Array.isArray(hop.capabilities)) modelResult.capabilities = hop.capabilities;
    else delete modelResult.capabilities;
    // zx_20261107_1 B6：费用与供应商身份随跳走（旧 ANS 缺席时保持前值——"没有这个数"不改写已有真值）。
    for (const k of ['input_price_per_1k', 'output_price_per_1k', 'cache_read_price_per_1k', 'provider_id', 'provider_currency'] as const) {
      if (hop[k] !== undefined) modelResult[k] = hop[k];
    }
  };

  // zx_20261211_2 ③ 同能力成本护栏：主选非 cost-optimal 时，再按「同能力 + 最便宜」问一次；
  //   仅当候选**完全满足**本任务能力（missing=[]）且更便宜才换用。fail-open，绝不降能力（用户原则：正确优先）。
  // zx_20261219_2 S2：护栏不得越权——① 主选就是用户指定模型 ⇒ 不换（skipped_pinned）；
  //   ② 四类任务主选有类别强度且候选更弱/未评估 ⇒ 不换（skipped_weaker_category）。其余路径逐字旧行为。
  let costGuardrailSwapped = false;
  let costGuardrail: 'swapped' | 'skipped_pinned' | 'skipped_weaker_category' | 'not_needed' = 'not_needed';
  if (modelStrategy !== 'cost-optimal') {
    try {
      const cheaper = await ansClient.getOptimalModel({ ...modelReq, strategy: 'cost-optimal' } as Parameters<typeof ansClient.getOptimalModel>[0]) as Record<string, unknown>;
      if (String(cheaper?.model_name) !== String(modelResult.model_name)
        && isCheaperFullMatch({ demandCaps: modelCaps, primaryInputPrice: modelResult.input_price_per_1k as number, candidate: cheaper })) {
        const primaryKey = String(modelResult.model_name ?? '');
        const cheaperKey = String(cheaper?.model_name ?? '');
        const pinnedPrimary = !!pinned?.requested && normalizeModelKey(pinned.requested) === normalizeModelKey(primaryKey);
        const pinnedCheaper = !!pinned?.requested && normalizeModelKey(pinned.requested) === normalizeModelKey(cheaperKey);
        const primaryStrength = taskCategory ? categoryStrengthOf(primaryKey, taskCategory) : null;
        const cheaperStrength = taskCategory ? categoryStrengthOf(cheaperKey, taskCategory) : null;
        if (pinnedPrimary) {
          costGuardrail = 'skipped_pinned';
          logger.info({ taskId: taskId.slice(0, 8), from: primaryKey, skipped: cheaperKey, strategy: modelStrategy }, '选型成本护栏：主选为用户指定模型，保持不换');
        } else if (!pinnedCheaper && taskCategory && primaryStrength !== null && (cheaperStrength === null || cheaperStrength < primaryStrength)) {
          costGuardrail = 'skipped_weaker_category';
          logger.info({ taskId: taskId.slice(0, 8), from: primaryKey, skipped: cheaperKey, strength: primaryStrength, candidateStrength: cheaperStrength, category: taskCategory }, '选型成本护栏：更便宜候选的类别强度更低/未评估，保持不换');
        } else {
          applySwap({
            url: String(cheaper.url), model_name: String(cheaper.model_name), api_key: cheaper.api_key as string | undefined,
            capabilities: cheaper.capabilities, input_price_per_1k: cheaper.input_price_per_1k, output_price_per_1k: cheaper.output_price_per_1k,
            provider_id: cheaper.provider_id, provider_currency: cheaper.provider_currency,
          }, 'reuse');
          // zx_20261212_2 B9（F26）：换到更便宜的模型时，模型行 id 也要跟着换。
          if (cheaper.model_id) modelResult.model_id = cheaper.model_id;
          costGuardrailSwapped = true;
          costGuardrail = 'swapped';
          logger.info({ taskId: taskId.slice(0, 8), from: String(modelResult.model_name), to: String(cheaper.model_name), strategy: modelStrategy }, '选型成本护栏：同能力更便宜的模型被采用');
        }
      }
    } catch { /* fail-open：护栏失败不影响主选 */ }
  }

  // zx_20260924 M6-a（毛选·实事求是）: **回验 ANS 给的模型到底带不带本任务要的能力**。
  //   ⚠ 比对点必须在**换路之前**（下方 sdk_fallback 会把它换成另一家 provider 的模型）——
  //     换完之后回包里的 `capabilities` 已不是**实际在用**的那个模型，那时再比就是拿旧模型的答案评新模型。
  //   ⚠ 回包不带 `capabilities` ⇒ `compareModelCapabilities` 返回 `null`（**无从比对，不编"不符"**）。
  //   ⚠ 不符 ⇒ **告警而不阻断**：仍用这个模型跑（"重选"是另一件事，须另立裁定），但账上要留痕。
  if (modelResult.id) {
    const cmp = compareModelCapabilities(modelCaps, modelResult);
    if (cmp && cmp.missing.length > 0) {
      // zx_20261002 M14: 同一句"缺能力"的**成因**分开说。ANS 两段式选型在全中池为空时会**主动**
      //   带 `capabilityMatch:'partial'` 告知"这是环境所迫的降级"；没有这个信号才是寻常的「不符」。
      //   ⚠ 旧 ANS 不带本键 ⇒ `undefined` ⇒ 落到「不符」（与改动前逐字一致）。
      //   缺**哪几项**仍由 `compareModelCapabilities` 现算（不另立第二份缺口账）。
      const degraded = modelResult.capabilityMatch === 'partial';
      const line = `${degraded ? '[降级选型]' : '[能力不符]'} 本任务需 [${modelCaps.join(',')}]，实得 [${cmp.got.join(',')}]（缺 ${cmp.missing.join(',')}）`
        + (degraded ? '；ANS 无全中模型，已按部分命中降级' : '');
      try {
        db.prepare(
          "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
        ).run(crypto.randomUUID(), taskId, line);
      } catch { /* 记不上不阻断执行 */ }
      logger.warn({ taskId: taskId.slice(0, 8), model: modelResult.model_name, demand: modelCaps, got: cmp.got, missing: cmp.missing }, line);
    }
  }

  // A3 (2026-08-31): 账户级故障已记录备用 provider（跨 provider 切换）→ 本次直接使用备用，不再用同一故障账户
  const sdkFallbackCfg = sdkRetryCtx.sdk_fallback as EndpointHop | undefined;
  if (sdkFallbackCfg?.url && sdkFallbackCfg.model_name) {
    // zx_20260929 M6-1c①（**降级路**，用户裁定 2026-09-29「分路处理」）：**换完再回验**。
    //   此前能力回验只在换路**之前**对 ANS 首选做过一次（上方那段），而这条支路会把模型换成
    //   另一家 provider 的端点且**从不回验** ⇒ 账上那句"已回验"与实际在用的模型**可能不是同一个**
    //   （本轮病根：在册≠在路）。
    //   · 备用清单**键缺席**（旧 ANS / 旧账写的 `sdk_fallback`）⇒ `compareModelCapabilities` 返回 `null`
    //     = 无从比对，**不编"不符"**，行为与改动前逐字一致（存量任务的旧账不会因本批突然失败）。
    //   · 判"不符" ⇒ **如实抛出**：这支本就在"账户级故障"的降级路上，备用也不合格=没有可用模型，
    //     与下方"零命中即抛"同一把尺（不静默降级成不满足要求的模型）。
    const fbCmp = compareModelCapabilities(modelCaps, sdkFallbackCfg);
    if (fbCmp && fbCmp.missing.length > 0) {
      const why = `备用 provider 模型 ${sdkFallbackCfg.model_name} 缺本任务所需能力 [${fbCmp.missing.join(', ')}]`
        + `（需 [${modelCaps.join(', ')}]，其能力清单为 [${fbCmp.got.join(', ')}]）`;
      try {
        db.prepare(
          "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
        ).run(crypto.randomUUID(), taskId, `[选型失败] ${why}`);
      } catch { /* 记不上不阻断抛出 */ }
      logger.warn({ taskId: taskId.slice(0, 8), model: sdkFallbackCfg.model_name, demand: modelCaps, got: fbCmp.got, missing: fbCmp.missing }, why);
      throw new Error(why);
    }
    // zx_20260930 M10: 换路写法**收进 `applySwap` 一处**（此前这里自己写四行）。
    //   `'drop'` = **不沿用旧钥匙**：这一跳是**另一家** provider，旧钥匙属于那个触发账户级故障的
    //   坏账户（zx_20260929 §4-17）。`capabilities` 随跳走，由 `applySwap` 一并处理（M6-1c）。
    applySwap(sdkFallbackCfg, 'drop');
    logger.warn({ taskId: taskId.slice(0, 8), provider: sdkFallbackCfg.url, model: sdkFallbackCfg.model_name }, '账户级故障→切换到备用 provider');
    insertSystemNoticeOnce(
      db, taskId,
      `[降级通知] 检测到 AI 供应商账户级故障，已自动切换到备用 provider: ${sdkFallbackCfg.model_name}`,
    );
  }

  // zx_20260920_1 M4（五-13「要了没人给」）: 如实说出**要的是什么能力**。
  //   原文案 `No AI model available` 说不清是"池子空了"还是"这个形态要的能力没人具备"——
  //   后者正是本轮把能力派生出去之后**新可能**出现的情形（如某形态要 `code`，
  //   而 `code` 能力被配额/余额挡到只剩不具备它的模型）。
  //   **不静默去掉刚加的能力再要一次**——那正是"降级成不满足要求"，本轮明令禁止。
  if (!modelResult.id && !sdkFallbackCfg?.url) {
    // zx_20260924 M6-e②（管子·度量衡）: ANS 的 `explainMatchFailure` 早就算好了"卡在第几道闸"
    //   （`error.diagnostics.summary`），而这里此前**直接丢弃**——用户永远只看到"没有模型"，
    //   看不到是被能力闸、成本闸还是资源组闸挡住的。现把它接进**同一条如实出口**（会话行 + 日志）。
    //   ⚠ 取法归一处（ans-client 的 `matchFailureSummary`）；取不到就**如实少说**，不替 ANS 编一句。
    const ansDiag = matchFailureSummary(modelResult);
    const why = `无模型满足本任务所需能力 [${modelCaps.join(', ')}]（形态：${archetype}${maxCostPer1k !== undefined ? ` · 成本上限 ${maxCostPer1k}/1k` : ''}）`
      + (ansDiag ? `；ANS 诊断：${ansDiag}` : '');
    try {
      db.prepare(
        "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
      ).run(crypto.randomUUID(), taskId, `[选型失败] ${why}`);
    } catch { /* 记不上不阻断抛出 */ }
    logger.warn({ taskId: taskId.slice(0, 8), capabilities: modelCaps, archetype, maxCostPer1k }, why);
    throw new Error(why);
  }

  // 8.4: 三级降级链 — 首选→同provider备用→跨provider备用（含健康检查）
  const mr = modelResult as Record<string, unknown>;
  const tier2 = mr.sameProviderFallback as EndpointHop | undefined;
  // zx_20260929 M6-1c ★就地订正: 原代码在此处**还**认第四跳 `mr.fallback`，并给它单开一支
  //   （"tier2 缺席、tier3 缺席、只有 fallback"）。那一支**不可达**——ANS 侧
  //   `optimal-model.ts` 写的是 `fallback: decryptEndpoint(result.crossProviderFallback)`，
  //   即 `fallback` 与 `crossProviderFallback` 是**同一次调用的同一个值**：`mr.fallback?.url`
  //   与 `tier3?.url` 恒同真同假（"在册≠在路"：那一支写着、永远走不到，却让读的人以为有第四层降级）。
  //   此处按事实并成三跳；`fallback` 字段仍是 ANS 回包的**兼容别名**，桌面侧不再单独认它。
  const tier3 = mr.crossProviderFallback as EndpointHop | undefined;

  /**
   * zx_20261104_1 M5（G5 · 恢复不是重开一局）：**恢复路沿用上次模型**。
   *
   * "可用"的判据 = ANS 本次回包里**在场的端点**（首选 + 同/跨 provider 备用）——这是本进程
   *   唯一能拿到的"本次可用的模型清单"。上次模型不在其中 ⇒ **不硬塞**（拿一个本次池子外的名字
   *   去赌连通性，是把"沿用"变成"赌运气"）；照常选型，末段如实说明换成了谁。
   * 命中**备用端点**时提升为首选：把该模型自己的名字/钥匙/价格/窗口/输出上限/能力**一起**搬过来——
   *   只搬 `model_name` 会留下上一个模型的价格与窗口，成本账与上下文水位就和实际在用的模型脱节。
   */
  // zx_20261107_1 B6：指定（恢复路 > 任务级 > 项目级 > 全局默认）由 `resolvePinnedModel` **一处**裁定。
  //   恢复路仍是第一优先 ⇒ 既有恢复行为逐字不变；zx_20261217_2 S5 起传入 `taskId` 读任务级覆盖
  //   （第三级覆盖：任务 > 项目 > 全局；池外不硬塞，照下方既有回落路径如实回落）。
  const wantedModel = pinned?.requested ?? '';
  // zx_20261214_1 B8（M1）：降级通知判「同名」的基准是**用户指定/固定**的模型（pinned.requested），
  //   不是 ANS 首跳返回的名字——首跳可能已被换过，拿它比会把「同名换端点」误报成「换了模型」。
  const primaryModelName = String(pinned?.requested || modelResult.model_name || '未知');
  // zx_20261217_1 B1（修 M-22）：保留 pin 提升前的 ANS 端点快照——若 pinned 把选型换成一个缺硬需能力的模型，
  //   降级选型前可回找「能力满足的端点」，不再让全局默认静默覆盖出 0 步 failed。
  const prePinSnap = {
    url: modelResult.url, model_name: modelResult.model_name, api_key: modelResult.api_key,
    capabilities: modelResult.capabilities,
    input_price_per_1k: modelResult.input_price_per_1k, output_price_per_1k: modelResult.output_price_per_1k,
    provider_id: modelResult.provider_id, provider_currency: modelResult.provider_currency,
    model_id: modelResult.model_id,
  };
  let preferredInPool = false;
  if (wantedModel) {
    const sameHop = mr.sameProviderFallback as Record<string, unknown> | undefined;
    const crossHop = mr.crossProviderFallback as Record<string, unknown> | undefined;
    const pool: Array<{ ep: Record<string, unknown>; how: string }> = [{ ep: mr, how: '首选' }];
    if (sameHop?.model_name) pool.push({ ep: sameHop, how: '同provider备用' });
    if (crossHop?.model_name) pool.push({ ep: crossHop, how: '跨provider备用' });
    const hit = pool.find((x) => String(x.ep.model_name ?? '') === wantedModel);
    preferredInPool = !!hit;
    if (hit && hit.ep !== mr) {
      for (const k of ['model_id', 'model_name', 'url', 'api_key', 'max_output_tokens', 'context_window', 'input_price_per_1k', 'output_price_per_1k', 'cache_read_price_per_1k', 'provider_id', 'provider_currency', 'capabilities'] as const) {
        if (hit.ep[k] !== undefined) mr[k] = hit.ep[k];
      }
      if (hit.ep.model_id !== undefined) mr.id = hit.ep.model_id;
      // ANS 自陈的 `capabilityMatch` 是**对它首选**的判定；换了端点后必须作废，末段按 finalCaps 现算。
      delete mr.capabilityMatch;
      logger.info({ taskId: taskId.slice(0, 8), model: wantedModel, from: hit.how }, '恢复沿用上次模型（提升该端点为本次在用）');
    }
  }

  const checkHealth = async (url: string, apiKeyStr: string, modelName = '') => {
    // zx_20261214_4 S2（短窗复用）：同一规范化 URL 在 TTL 内直接返回上次真探结论，不再打网络。
    //   判据语义不变：仍只回布尔；命中缓存的 `ok=false` 也只是「探活未过」，不等于端点已死。
    const cachedHit = readHealthProbeCache(url);
    if (cachedHit !== null) return cachedHit;
    try {
      const r = await fetch(url.replace(/\/$/, '') + '/models', {
        headers: { Authorization: `Bearer ${apiKeyStr}` },
        signal: AbortSignal.timeout(5_000),
      });
      if (r.ok) { writeHealthProbeCache(url, true); return true; }
      // zx_20261214_4 S1（与 ANS 同一把尺）：`GET /models` 非 2xx 且状态码 ∈ CHAT_FALLBACK_STATUSES 时，
      //   按 ANS `buildChatProbeRequest` 的语义，用**产品真实调用路径** `POST {base}/chat/completions`
      //   （最小 1 token 空样请求）复核一次，以复核结果为准。
      //   ⚠ 500 等真网关故障不在集合内 ⇒ 照实报，不拿兜底掩盖。
      if (!shouldChatProbeFallback(r.status, r.ok)) { writeHealthProbeCache(url, false); return false; }
      const cr = await fetch(resolveChatCompletionsUrl(url), {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKeyStr}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelName, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false }),
        signal: AbortSignal.timeout(5_000),
      });
      writeHealthProbeCache(url, cr.ok);
      return cr.ok;
    } catch { writeHealthProbeCache(url, false); return false; }
  };
  let swapped = false;
  /** zx_20261022_3 批六: 换到的那一跳与层级——降级可见化要**按实际在用的那个**成文。 */
  let swappedHop: EndpointHop | null = null;
  let swappedTier: 2 | 3 | 0 = 0;
  /** 探活没过又**无处可换**时的真因（M6-2）；空串=没这回事。 */
  let noSwapReason = '';
  if (!(await checkHealth((mr.url as string) || '', (mr.api_key as string) || '', String(mr.model_name ?? '')))) {
    // zx_20261022_3 批六（称器于事 / 知行合一）: **备用里先挑能力齐的**。
    //   已定案（2026-10-02）「可用性备用不回验」**不推翻**——仍不因缺能力而拒（strict 模式除外，见下），
    //   但若候选里**恰好有一跳**带齐硬需，就没有理由还按"tier2 优先"的偶然次序把它跳过。
    //   判据复用 `assessCapabilityGate`（与选型定稿后那道硬需闸同一把尺，不另立第二份缺口账）；
    //   清单**缺席**（旧 ANS / 旧账）⇒ 两 missing 皆空 ⇒ 视为"无从比对"，不因此降级排序（fail-open）。
    const cands: Array<{ hop: EndpointHop; tier: 2 | 3 }> = [];
    const tier2Ok = tier2?.url ? await checkHealth(tier2.url, tier2.api_key || '', String(tier2.model_name ?? '')) : false;
    if (tier2Ok) cands.push({ hop: tier2!, tier: 2 });
    // tier3 沿用既有兜底语义：不探活也进候选（它是"同族也救不了"时的最后一跳）。
    if (tier3?.url) cands.push({ hop: tier3, tier: 3 });
    // zx_20261214_4 S1：**同 URL 不算降级**——备用与当前端点规范化后是同一个 URL 时，切过去等于没切
    //   （pinned 提升后 tier3 兜底恰是同一端点就是此情形），不置 `swapped=true`、不设 `swappedHop`、
    //   不产出「已切换」文案；改记一条 INFO 日志并如实保留原端点续跑。
    //   做法：把同 URL 的候选从候选池剔出（留档在 `sameUrlCands` 供「实无切换」分支如实说明）。
    const sameUrlCands = cands.filter((c) => isSameEndpointUrl(c.hop.url, mr.url));
    for (let i = cands.length - 1; i >= 0; i--) {
      if (isSameEndpointUrl(cands[i].hop.url, mr.url)) cands.splice(i, 1);
    }
    const capable = cands.find((c) => assessCapabilityGate(modelCaps, c.hop).hardMissing.length === 0);
    const chosen = capable ?? cands[0];
    if (chosen) {
      applySwap(chosen.hop, 'reuse');
      swapped = true;
      swappedHop = chosen.hop;
      swappedTier = chosen.tier;
      logger.warn(
        { taskId: taskId.slice(0, 8), tier: chosen.tier, capabilityPreferred: !!capable },
        `主模型不可用→${chosen.tier === 2 ? '同provider备用' : '跨provider备用'}${capable ? '（能力齐全优先）' : ''}`,
      );
    } else if (sameUrlCands.length > 0) {
      // 有备选，但都在**同一个 URL** 上：探活没过 ≠ 端点已死，原端点续跑；不说「已切换」。
      noSwapReason = '主模型探活未通过，备选与当前同 URL（实无切换）';
      logger.info(
        { taskId: taskId.slice(0, 8), url: mr.url, model: mr.model_name, tiers: sameUrlCands.map((c) => c.tier) },
        '探活未通过但备选与当前同 URL，实无切换',
      );
    } else {
      // zx_20260929 M6-2（实事求是）: **探活没过、且一处备用都没有**——此前这里 `degraded` 保持 `false`，
      //   于是通知一句不发、日志一句不打，**静默**拿一个"探活没过"的端点继续跑，与上面"没有模型即
      //   如实抛出 + 说清成因"的处置**不是一把尺**。
      //   把话说准：探活打的是 `<url>/models`，**探活未通过 ≠ 端点已死**（不少网关不实现该路径），
      //   故文案说"探活未通过"，不说"模型不可用"——不替它把话说大。
      noSwapReason = '主模型探活未通过，且无可用备用';
      logger.warn({ taskId: taskId.slice(0, 8), url: mr.url }, noSwapReason + '（仍按原端点继续）');
    }
  }

  // zx_20261022_3 批六（维特根斯坦·意义即用法 / 王阳明·知行合一）: **降级不藏**。
  //   换到的那一跳若缺硬需能力，旧行为只有一句 `[降级通知] 已切换至 X`——用户无从知道这个 X
  //   缺了 `vision`/`function-calling`，直到交付结果时才发现"图没看见 / 工具没调"。
  //   现按**实际在用的那一跳**成文，写清：主模型怎么了 / 缺哪项 / 这单会怎样降级。
  //   ⚠ 与 2026-10-02 裁定一致：缺能力**默认仍继续**（可用性优先，`swapped` 旗标照旧豁免下方硬需闸）；
  //     `engine.capability_strict_fallback`（缺省 **false**）才是"缺硬需就如实拒"的可选严格模式。
  if (swapped && swappedHop) {
    const hopGate = assessCapabilityGate(modelCaps, swappedHop);
    if (hopGate.hardMissing.length > 0) {
      const hopName = String(swappedHop.model_name ?? '未知');
      const why = `主模型探活未通过，${fallbackCapabilityShortfall({
        modelName: hopName, demand: modelCaps, got: hopGate.got, hardMissing: hopGate.hardMissing,
      })}`;
      // ⚠ 本键缺省关 ⇒ 必须走 `readBoolSettingDefaultOff`；用 `readBoolSetting` 会把"没设过"读成"已开"。
      if (readBoolSettingDefaultOff(db, 'engine.capability_strict_fallback')) {
        const line = `[选型失败] ${why}；已开启「严格备用」——不静默降级`;
        try {
          db.prepare(
            "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
          ).run(crypto.randomUUID(), taskId, line);
        } catch { /* 记不上不阻断抛出 */ }
        logger.warn({ taskId: taskId.slice(0, 8), model: hopName, demand: modelCaps, hardMissing: hopGate.hardMissing }, line);
        throw new Error(line);
      }
      const line = `[降级选型] ${why}；本任务将降级继续：${hardCapabilityDegradeNote(hopGate.hardMissing)}`
        + `（可在设置页开启「严格备用」改为如实拒）。`;
      try {
        db.prepare(
          "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
        ).run(crypto.randomUUID(), taskId, line);
      } catch { /* 记不上不阻断执行 */ }
      logger.warn({ taskId: taskId.slice(0, 8), tier: swappedTier, model: hopName, demand: modelCaps, hardMissing: hopGate.hardMissing }, line);
      // 可交互任务经既有 IM 通知通道送达（`pushImNotify` 自身不抛；未绑渠道则无处可去——如实不假装）。
      void pushImNotify(db, taskId, line, 'model_degrade');
    }
  }

  // 能力门槛：主模型context<64K时自动升级到更大窗口的备用模型
  const ctxWindow = (mr.context_window as number) || 0;
  if (ctxWindow > 0 && ctxWindow < 64_000) {
    // ⚠ `tier3 || mr.fallback` 里的 `mr.fallback` 是**恒等于 tier3** 的兼容别名（见上方就地订正），
    //   保留它只为"万一哪天别名真分了家"，不额外成一支。
    const upgradeTarget = (tier3 || (mr.fallback as EndpointHop | undefined)) as EndpointHop | undefined;
    const upCtx = (upgradeTarget?.context_window as number) || 0;
    if (upgradeTarget?.url && upCtx > ctxWindow) {
      // zx_20260929 M6-1c③（**纯优化支**，用户裁定 2026-09-29「分路处理」）：换之前先回验能力；
      //   不合格就**不升、不抛**——主模型此刻已通过回验、可用，这条升级只是"窗口更大更好"，
      //   没有理由把一次可选优化升级成整轮失败（与 `sdk_fallback` 支的"如实抛出"不同，那支在降级路上）。
      //   "换之前验"与"换之后验"结论相同（不合格就不换），但省掉一次无谓探活。
      const upCmp = compareModelCapabilities(modelCaps, upgradeTarget);
      if (upCmp && upCmp.missing.length > 0) {
        const line = `[升级放弃] 备用模型 ${upgradeTarget.model_name} 缺本任务所需能力 [${upCmp.missing.join(', ')}]，`
          + `保留窗口较小的 ${modelResult.model_name}（需 [${modelCaps.join(', ')}]，其能力清单为 [${upCmp.got.join(', ')}]）`;
        try {
          db.prepare(
            "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
          ).run(crypto.randomUUID(), taskId, line);
        } catch { /* 记不上不阻断 */ }
        logger.warn({ taskId: taskId.slice(0, 8), ctxWindow, upCtx, model: upgradeTarget.model_name, missing: upCmp.missing }, line);
      } else if (await checkHealth(upgradeTarget.url, upgradeTarget.api_key || '', String(upgradeTarget.model_name ?? ''))) {
        applySwap(upgradeTarget, 'reuse');
        logger.warn({ taskId: taskId.slice(0, 8), ctxWindow, upCtx }, '主模型context窗口过小→自动升级');
      }
    }
  }
  // zx_20261217_1 B1（修 M-22）：**硬需能力纠偏**——当前在用模型（可能是 pinned 提升后的全局默认）缺硬需能力时，
  //   先在同 provider 备用 / 跨 provider 备用 / pin 提升前的 ANS 首选里找「硬需能力满足」的一跳并换过去；
  //   不因一个缺 vision 的默认模型把整单判死，也不静默（落 `[选型·纠偏]` 系统行；pinnedSelection 随后按最终模型记 applied=false）。
  try {
    const preGate = assessCapabilityGate(modelCaps, modelResult);
    if (preGate.hardMissing.length > 0 && !swapped) {
      const curName = String(modelResult.model_name ?? '');
      const pool: Array<Record<string, unknown>> = [];
      if (String(prePinSnap.model_name ?? '') !== curName && prePinSnap.url) pool.push(prePinSnap as Record<string, unknown>);
      if (tier2?.url) pool.push(tier2 as unknown as Record<string, unknown>);
      if (tier3?.url) pool.push(tier3 as unknown as Record<string, unknown>);
      const capable = pool.find((c) => assessCapabilityGate(modelCaps, c).hardMissing.length === 0);
      if (capable) {
        applySwap(capable as unknown as EndpointHop, 'reuse');
        if (capable.model_id) modelResult.model_id = capable.model_id;
        const line = `[选型·纠偏] 在用模型 ${curName || '未知'} 缺硬需能力 [${preGate.hardMissing.join(', ')}]，已改用能力满足的 ${String(capable.model_name ?? '未知')}`;
        insertSystemNoticeOnce(db, taskId, line);
        logger.warn({ taskId: taskId.slice(0, 8), from: curName, to: String(capable.model_name ?? ''), hardMissing: preGate.hardMissing }, line);
      }
    }
  } catch { /* 能力纠偏失败不阻断：下方硬需闸照常裁决 */ }

  // zx_20260929 M6-2: 降级通知**带真因**。两种情形不是一回事，文案分开说：
  //   ① 真换了端点 —— 「主模型不可用，已切换至 X」；
  //   ② 探活没过又无处可换 —— 仍在**原**端点跑，故不许说"已切换"，也不许把"探活没通过"说成"模型不可用"。
  if (swapped || noSwapReason) {
    // zx_20261213_4 B3（F4）：换了**同名模型**（不同供应商/端点）时，旧文案「已切换至 <同名>」
    //   用户读不出发生了什么。说清"同模型、换了哪家/哪个端点"；换了不同名的模型则补供应商与端点主机。
    const hostOf = (u: unknown): string => {
      try { return new URL(String(u || '')).host || ''; } catch { return ''; }
    };
    const providerLabel = String(modelResult.provider_name || modelResult.provider_id || '').trim();
    const where = [providerLabel, hostOf(modelResult.url)].filter(Boolean).join(' · ');
    const sameModelSwap = swapped && String(modelResult.model_name ?? '') === primaryModelName;
    const line = degradeNoticeText({
      swapped,
      sameModel: sameModelSwap,
      modelName: String(modelResult.model_name ?? '未知'),
      where,
      noSwapReason,
      probedUrl: String(mr.url || ''),
    });
    insertSystemNoticeOnce(db, taskId, line);
  }

  // zx_20261104_1 M5 / zx_20261107_1 B6：指定结果按**最终在用**的模型成文——中间换过路（探活/上下文升级）
  //   再写"已沿用"就是假话。前缀用 `[选型·沿用]`（恢复路，文案逐字保留）或 `[选型·指定]`（项目级/全局默认）；
  //   两者都**不含** `[选型]` 子串（`]` 前是 `·`），选型四要素那本账仍全仓恰一处。
  let pinnedSelection: ModelSelectionPinned | null = null;
  if (pinned) {
    const finalName = String(modelResult.model_name ?? '未知');
    const applied = finalName === wantedModel;
    pinnedSelection = { source: pinned.source, requested: wantedModel, applied };
    const sourceLabel = pinned.source === 'task' ? '任务级指定' : pinned.source === 'project' ? '项目级设置' : '全局默认';
    // zx_20261216_1 B2（M-13）：降档原因分型说准——「同能力成本护栏换用更便宜」与「指定模型未出现在
    //   本次 ANS 选型返回的端点池」不是一回事，二者都不是「端点不可用」的断言（S1 真标本：pro 端点 active
    //   却被说成「不在本次可用端点中」）。
    const notAppliedWhy = costGuardrailSwapped
      ? `已由同能力成本护栏换用更便宜的 ${finalName}（非端点不可用）`
      : !preferredInPool
        ? `未出现在本次 ANS 选型返回的端点池中，已自动选型为 ${finalName}`
        : `本次未能沿用（最终为 ${finalName}），已自动选型`;
    const line = pinned.source === 'resume'
      ? (applied
        ? `[选型·沿用] 恢复沿用上次模型 ${wantedModel}`
        : costGuardrailSwapped
          ? `[选型·沿用] 上次模型 ${wantedModel} 已由同能力成本护栏换用更便宜的 ${finalName}（非端点不可用）`
          : !preferredInPool
            ? `[选型·沿用] 上次模型 ${wantedModel} 未出现在本次 ANS 选型返回的端点池中，已重新选型为 ${finalName}`
            : `[选型·沿用] 上次模型 ${wantedModel} 本次未能沿用（最终为 ${finalName}），已重新选型`)
      : (applied
        ? `[选型·指定] 已按${sourceLabel}使用模型 ${wantedModel}`
        : `[选型·指定] 指定模型 ${wantedModel} ${notAppliedWhy}`);
    insertSystemNoticeOnce(db, taskId, line);
  }

  // zx_20260930 M10（维特根斯坦·意义即使用）: **图片能力闸用"实际在用的那个模型"判**。
  //   读点刻意在**所有换路之后**：`applySwap` 起 `capabilities` 就随跳走（见其注释），
  //   故这里读到的就是最终模型的自陈清单——而"要不要把图送出去"问的正是**它**，不是 ANS 首选。
  //   （上方 M6-a 那段"换路之前比对"讲的是"ANS 首选符不符"，是另一件事，两者都要在。）
  //   清单里缺 `vision` ⇒ 调用方把它传给 `buildAttachmentParts`，图片族逐件记
  //   `omitted(model_lacks_vision)` 并如实告知——否则就是"非视觉模型收到 `image_url`"：
  //   要么 400 整轮白跑，要么白烧 token 还什么都没看见（§1.5 行 4）。
  //   ⚠ 判闸的**位置**在装配层、判据在**清单本身**：这里只负责把清单原样回传。
  //     清单**缺席**（`compareModelCapabilities` 返回 `null`）是"无从比对"、不是"不具备"——
  //     替它断言一句我们并不知道的话，与"不编『不符』"是同一条尺的反面。
  const finalCaps = compareModelCapabilities(modelCaps, modelResult);

  // zx_20261012_3 批三（「明处」· 选得明）: **选型留痕一处**——所有换路走完之后落**一条** system 会话行。
  //   起因：某项目那轮任务用的是 `qwen3.5:9b`（本地端点），而用户问「为什么不用 DeepSeek」时
  //   账上**没有任何一处**说得出这次选型的四要素（策略来源/策略/端点归属/能力匹配），只能靠事后反推。
  //   本行把四格一次说全，用户可直接在任务详情页读到。
  //
  //   ⚠ 写点在这里而**不是**更早：本段上方每一跳（sdk_fallback / tier2 / tier3 / context 升级）都可能
  //     把 `modelResult` 换成**另一个**模型，那时落账会记下一个**最终没在用**的模型（"在册≠在路"）。
  //     `finalCaps` 之后、策略闸之前 = 选型**已定稿**而任务尚未被闸拦下，正是"选型收尾"这一刻。
  //   ⚠ 全文只此一处写 `[选型]` 前缀——多了就是第二本账，两边迟早分家（rr 有反证断言钉死"恰一条"）。
  const selection: ModelSelection = {
    strategySource: strategySource || '未知',
    strategy: modelStrategy,
    model: String(modelResult.model_name ?? '未知'),
    endpoint: endpointScope(String(mr.url || '')),
    // zx_20261212_2 B9（F26）：带上 ANS 模型行 UUID，记账按行归因（不再按模型名）。
    modelId: String(modelResult.model_id ?? ''),
    // zx_20261212_2 B10（F19）：供应商标识，首屏「当前模型」显示「哪家 / 哪个」。
    providerId: String(modelResult.provider_id ?? ''),
    // zx_20261213_4 B2（F1）：供应商人话名（ANS 目录派生；旧 ANS 无此键 ⇒ 空串，渲染层回落 id）。
    providerName: String(modelResult.provider_name ?? ''),
    capabilityMatch: capabilityMatchLabel(modelResult, finalCaps),
    reason: '',
    inputPricePer1k: typeof modelResult.input_price_per_1k === 'number' && Number.isFinite(modelResult.input_price_per_1k)
      ? modelResult.input_price_per_1k
      : null,
    outputPricePer1k: typeof modelResult.output_price_per_1k === 'number' && Number.isFinite(modelResult.output_price_per_1k)
      ? modelResult.output_price_per_1k
      : null,
    currency: typeof modelResult.provider_currency === 'string' && modelResult.provider_currency
      ? modelResult.provider_currency
      : null,
    pinned: pinnedSelection,
    ...(taskCategory ? {
      categoryFit: {
        category: taskCategory,
        strength: categoryStrengthOf(String(modelResult.model_name ?? ''), taskCategory),
        preferred: !!pinned?.requested && normalizeModelKey(pinned.requested) === normalizeModelKey(modelResult.model_name),
      },
    } : {}),
    ...(modelStrategy !== 'cost-optimal' ? { cost_guardrail: costGuardrail } : {}),
  };
  selection.reason = formatModelSelectionReason(selection);
  const selectLine = `[选型] ${selection.reason}`;
  try {
    db.prepare(
      "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
    ).run(crypto.randomUUID(), taskId, selectLine);
    if (taskCategory && selection.categoryFit) {
      const cf = selection.categoryFit;
      const src = cf.preferred ? '指定优先' : cf.strength !== null ? `强度 ${cf.strength}` : '未评估';
      db.prepare(
        "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
      ).run(crypto.randomUUID(), taskId, `[类别契合] ${taskCategory}（${TASK_FIT_CATEGORY_LABEL[taskCategory]}）→ ${selection.model}（${src}）`);
    }
  } catch { /* 记不上不阻断执行 */ }
  // zx_20261107_1 B6：结构化副本落 `context_json.model_selection`——**只 `json_set` 一个键**，
  //   绝不整份覆写（`context_json` 的兄弟键：附件/目标/方案…不能被这一笔抹掉）。
  //   写失败不阻断执行（与上方会话行同一立场）。
  // zx_20261214_2 S3（腿一·换路留痕）：写点收成 `persistModelSelection` **一处**（同键、同形状、同纪律）。
  //   ⚠ 位置仍是**全部换路之后**：走到这里 `modelResult` 已是最终在用的那一跳（`tier2`/`tier3`/
  //     `sdk_fallback`/上下文升级都在这段上方换完，`selection` 也由它派生），故落库的 `model` 与执行期
  //     真实在用的 `modelResult.model_name` 一致——「换路留痕」靠的正是**写点靠后**这一条，
  //     而不是执行中再补写第二次（那会变成第二套选型账）。
  persistModelSelection(db, taskId, selection);

  // zx_20261013_1 批一（称器于事 · 毛选「主要矛盾」）: **硬需能力缺 ⇒ 如实拒，不静默跑**。
  //   分档真源见 `CAPABILITY_DEMAND`（`vision`/`chat`/`function-calling` 为硬需；`code`/`reasoning` 为软需）。
  //   本闸判的是**最终在用**的模型（`modelResult`，已含 sdk_fallback / 上下文升级的换路）：它缺硬需能力，
  //   任务就成了"开了工却残废"——要 `vision` 却看不见图、要工具却调不动。旧行为是让装配层逐件 omit 图片
  //   **掩盖**过去（任务照判"成功"），正本轮要治的"名实不符"。
  //   ⚠ 唯一豁免是 `swapped` 为真（走了 `tier2`/`tier3`）：那两支是"主模型探活没过"时的**可用性**降级，
  //     2026-10-02 已裁定「可用性备用不回验」——在那里拦会把一个**能开工但降级**的任务判死
  //     （见 `applySwap` 上方那段裁定注释）。
  //   ⚠ 判据**不**依赖探活结果（`noSwapReason`）：探活打的是 `<url>/models`，不少网关根本不实现该路径、
  //     "探活未过 ≠ 端点已死"——若把"探活通过"设为开火前提，本闸在生产里将**几乎永不触发**（正是 P5 要防的
  //     "断言在册、生产不在路"）。能力是否够，看的是 ANS 回包自陈的 `capabilities`，与探活是**两条轴**。
  //   ⚠ 缺软需能力**不在此拦**：上方那段已如实记一行 `[能力不符]`/`[降级选型]`（GUI 可见），续跑即可。
  //   ⚠ `engine.model_capability_gate` 关（`readBoolSetting`）⇒ 逐字回本批前的"只记不拦"旧行为（一键回退）。
  const capGate = assessCapabilityGate(modelCaps, modelResult);
  if (capGate.hardMissing.length > 0 && !swapped && readBoolSetting(db, 'engine.model_capability_gate')) {
    // 措辞归 `capabilityGateMessage`（零依赖纯函数，rr 逐字钉）——此处只管**落账 + 抛**。
    const why = capabilityGateMessage({
      demand: modelCaps, got: capGate.got, hardMissing: capGate.hardMissing, modelName: modelResult.model_name,
    });
    try {
      db.prepare(
        "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))"
      ).run(crypto.randomUUID(), taskId, `[选型失败] ${why}`);
    } catch { /* 记不上不阻断抛出 */ }
    logger.warn({ taskId: taskId.slice(0, 8), model: modelResult.model_name, demand: modelCaps, got: capGate.got, hardMissing: capGate.hardMissing }, why);
    // zx_20261217_1 B1（修 M-22）：给用户可行动的下一步（保持抛出的 why 与 capabilityGateMessage 逐字同源）。
    try {
      insertSystemNoticeOnce(
        db, taskId,
        `[选型建议] 硬需能力 [${capGate.hardMissing.join(', ')}] 无可用模型；可改任务执行形态（任务详情「执行形态（覆盖）」）、或在「模型管理」补齐模型能力/取消或更换全局默认模型后重试。`,
      );
    } catch { /* 建议行写失败不阻断抛出 */ }
    throw new Error(why);
  }

  // 10.1: 策略引擎检查（执行前评估成本/错误率策略）
  // zx_20261012_2 批一（「名各有主」）三处订正：
  //   ① 口径归位——失败数改由 `countRecentFailures` **按条件给的窗口**取（旧码 `COUNT(*)…LIMIT 10`
  //      里 `LIMIT` 空转，数的是**全时段**失败数，致新任务开跑 1 秒即被误熔断，§1.1）；
  //   ② 可配——策略由 `loadPolicies(db)` 现读库（缺省回落内置），阈值/窗口用户可在设置页调；
  //   ③ 开关——`engine.policy_check` 关 ⇒ **连取数都不取**，逐字回"无策略检查"旧行为（一键回退）。
  if (readBoolSetting(db, 'engine.policy_check')) {
    try {
      // zx_20261108_1 B5：此处**只评项目历史失败率**（成本条件的度量此刻还是 0，
      //   在这里评等于永远不触发）；Token/费用预算由执行循环每步累加后评估（`exec-step.ts`）。
      const policyResult = evaluateFailurePolicies(
        { projectRecentFailures: (w) => countRecentFailures(db, projectId, w) },
        loadPolicies(db),
      );
      if (policyResult.triggered) {
        for (const action of policyResult.actions) {
          if (action.type === 'pause_task') {
            db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
              .run(crypto.randomUUID(), taskId, `[策略] ${action.message || '策略触发，任务暂停'}`);
            pauseTask(db, { taskId, reason: PAUSE_REASON_POLICY_PAUSED });
            return { stopped: { content: `任务被策略暂停: ${action.message}` } };
          }
          if (action.type === 'notify_admin') {
            // 批五 M5: 「通知管理员」此前**只写一条会话行**——会话行不是通知（名实不符，维特根斯坦：
            //   说成它真做的样子）。现**同时**经 `pushImNotify` 真发出（`kind='admin_notify'`），
            //   会话行保留（它是任务详情页上那句"发生了什么"的在场证据）。
            const adminLine = `[策略通知] ${action.message}`;
            db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))")
              .run(crypto.randomUUID(), taskId, adminLine);
            void pushImNotify(db, taskId, adminLine, 'admin_notify');
          }
        }
      }
    } catch { /* policy check best-effort */ }
  }
  return { modelResult, hasMedia, sdkRetryCtx, modelCapabilities: finalCaps?.got ?? null, modelSelection: selection };
}
