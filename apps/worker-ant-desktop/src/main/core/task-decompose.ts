/**
 * zx_20260921 M6（D3「拆解器在册、真库零产出」）：把拆解器从"一条窄路上的内联逻辑"
 * 变成**可注入依赖、可直跑的件**，好让它接进引擎的 planning 出口。
 *
 * 病根不是"没有拆解器"——`task-archetype.ts` 里那个 LLM 拆解器一直写着，prompt 也一直对；
 * 是它**只长在 IM 入站那一条路上**（触发条件还是"消息 ≥100 字或命中关键词"），
 * 而引擎自己的 planning 出口（`enter_plan_mode`）只回一句"请用 create_task 分解"，**从不自己拆**。
 * 真库 `source` 分布里既无 `auto-decompose` 也无 `template`——上游做出来了，下游的插头没插。
 *
 * 本模块做三件事，各自可单独被判据驱动：
 *   ① `decomposeTask(text, { deps })`：拆解（取模型 + 发对话两件事由 `deps` 注入，
 *      故受控回归能**跑真实现、喂桩依赖**，不必照抄一份等价物——承本轮 §7 头号风险"判据自我印证"）；
 *   ② `parseDecomposition`：模型回话 → 模板（纯函数，无 IO）；
 *   ③ `planSubtasksFromTemplate`：模板 → `wa_tasks` 行（深度闸/广度闸/自环过滤三件都在这里，
 *      且**复用既有真源**：`MAX_TASK_DEPTH` / `childBreadthRefusalFor` / `resolveIndexDeps`）。
 *
 * ⚠ **零 electron、零 better-sqlite3**（库面直接复用 `task-accounting.ts` 的 `AccountingDb` 结构类型
 *   ——不另定义一个同形的第二份）——
 *   故本模块与 `audio-transcribe.ts` / `task-accounting.ts` 同属"受控回归可直跑真实现"那一类。
 *
 * ⚠ **端点 url 拼接归一处真源**（zx_20260921_1 M3）：走 `@worker-ant/ans-client` 的
 *   `resolveChatCompletionsUrl`。本模块原先**刻意**逐字拼 `${url}/chat/completions`（理由是与
 *   `createOpenAI({baseURL})` 的 SDK 约定一致），但那样对"已含路径段"的库内 url 是错的——
 *   库里 `ans_model_endpoints.url` 有纯主机 / `/v1` / `/v1beta` / `/api/v3` / `/api/paas/v4` /
 *   全路径多种形态，逐字追加只在部分形态上恰好对。两套归一并存已被判定为病根本身，故收敛。
 *   主聊天路（AI SDK）**不在**这条真源的管辖内——那是 SDK 自己的约定，如实记在方案 §5。
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveChatCompletionsUrl } from '@worker-ant/ans-client';
import { createLogger } from './logger.js';
import { parseDepIds, resolveIndexDeps } from './dep-graph.js';
// zx_20261204_9 S4：方案文档硬规则（本段与收口 lint 共用 `isPlanDocTaskText` 唯一判据）。
import { planDocRuleOf } from './plan-doc-lint.js';
import { MAX_TASK_DEPTH, MAX_CHILD_BREADTH, childBreadthRefusalFor, countActiveChildren, decomposePriority, alreadyDecomposed, buildChildContext, milestoneOwnLabel, milestonePrefixOf, ownMilestoneOfTask, milestoneRefsIn, milestoneTitledRefsIn, resolvePlanDocRows, type AccountingDb } from './task-accounting.js';
import { relayTreeRefusal } from './relay-tree.js';
import { readBoolSetting, type BoolSettingDb } from './settings-bool.js';
import { acceptancePreflight, formatAcceptanceFactsForPrompt, readAcceptanceFacts } from './acceptance-preflight.js';
// zx_20261016_3 M32: 完成分带阈值取**一处真源**（`quality-gate.ts` 零 import，可安全直引）——低分族的降权判据不在本文件另写一份。
import { QUALITY_BANDS } from './quality-gate.js';
// zx_20261016_3 M33-b: 目的因的**判据**取一处真源（`four-causes.ts` 零 import）——解析口与提示词同引，不各写一份。
import { hasFinalCause } from './four-causes.js';
// zx_20261120_3 M1「职·全」：模板拆解子任务继承父岗位并落来源（与其它建单路径同一把尺）。
import { chooseAutoMatchPosition, chooseFormFallbackPosition, resolveDispatchPosition, positionContextFields, suggestPositionsForTask, type PositionSuggestion } from './positions.js';
import { auxModelRequest } from './model-request.js';
import { reportAuxLlmUsage, type AuxPricing, type BillingPostClient } from './aux-llm-usage.js';
import { ansSignedRequest, ansFailureNote, type AnsCreds } from './ans-signed-request.js';
import { extractExpectedOutputPaths, normalizeOutputPath } from './output-paths.js';
import { describeExecutionError } from './exec-error.js';
// zx_20261106_3 B1：能力词校验与需求派生复用**一处真源**（三份既有词表在 task-capability 内）。
import { deriveTaskRequirements, requirementsFromCapabilityWords, type DispatchPreflightRecord, type DispatchRequirements } from './task-capability.js';
// zx_20261107_1 B5：拆解预检（纯判据 + 取数口同在一处；落行前先问"跑不跑得了"）。
import { collectPreflightContext, runPreflight, toPreflightRecord, type PreflightContext } from './task-preflight.js';
// zx_20261109_1 G9：项目须知（仅 ready 且有内容时才注入拆解提示词）。
import { loadProjectBrief, renderProjectBrief } from './project-brief.js';
// zx_20261118_2 M4「拆」：版本控制边界（实测）——"哪目录真受 git 管理"由一处探测、一处渲染（零依赖模块）。
import { collectRepoBoundary, formatRepoBoundary } from './repo-boundary.js';

const logger = createLogger('decompose');

/**
 * 子任务模板。`dependsOn` 是**同批序号**（1-based，指向本数组内其它元素）——
 * 用序号而非 id 是因为拆解时 id 尚不存在；落库前由 `resolveIndexDeps` 映射为真实任务 id。
 *
 * zx_20261016_3 M33-b（四因·目的因）：`purpose`＝该子任务**服务于父目标的哪一点**，
 *   **必填**（解析口与 `buildDecomposePrompt` 同引 `hasFinalCause`）——它在模型回话里缺席即被拒。
 *   质料因（执行者/模型档）**不写进本模板**：那是运行期派生的事（见 `four-causes.ts`）。
 */
/**
 * zx_20261106_1 M3（维特根斯坦·意义即用法 / 毛选·实事求是）：验收判据的**来源**。
 *
 * 病根：自动拆解出的子任务可以带一条空判据落库，事后无人知道"它没有判据"，
 * 收口时既无法验收、也看不出为什么没验收。来源随子任务 `context_json.acceptance_source` 落库：
 *   - `model` / `model_repaired`：模型原样给出 / 补写一次后给出（可判、可机检）；
 *   - `derived_parent` / `derived_generic`：模型没给，按父判据 / 自动派生（如实标"派生"，不当模型产物）；
 *   - `missing`：调用方显式留空、本就不派生（`create_task` 尊重调用方选择）；
 *   - `intentional_empty`：本就不走验收（辩论/角色子任务，其结论由父任务裁定）。
 */
export type AcceptanceSource = 'model' | 'model_repaired' | 'derived_parent' | 'derived_generic' | 'missing' | 'intentional_empty';

export interface DecompositionTemplate {
  title: string;
  description: string;
  acceptance_criteria: string;
  purpose?: string;
  dependsOn?: number[];
  /**
   * zx_20261106_3 B1：模型声明的能力词（类目/意图/设备品类三面合一）。
   * **已过三份既有词表校验**才留在模板上；非法整块丢弃（⇒ 落库时回退规则派生）。
   */
  capabilities?: string[];
  /** 判据来源（落进子任务 `context_json.acceptance_source`）；缺省不落键（GUI/内置模板路）。 */
  acceptance_source?: AcceptanceSource;
}

/** 一条由引擎**推断**出来的前置边（模型没声明，但语义上不可能并行）。 */
export interface InferredDep {
  /** 1-based 模板序号（依赖方） */
  index: number;
  /** 1-based 模板序号（被依赖方） */
  onIndex: number;
  /** `same_output` = 写同一个文件；`finalize_phase` = 定稿/归档类必须等前序 */
  reason: 'same_output' | 'finalize_phase';
  /** 同产出时被共享的路径（归一后） */
  output?: string;
}

/**
 * zx_20261021_4 批一：**模型没说、但语义上不许并行**的前置边。
 *
 * 真库标本 `d480e2ce`：父任务只要一份排期方案，拆出的四个子任务 `depends_on` 全空，
 * 「接口与页面规划」与「排期方案制定」同秒开跑、同改 `plans/backend/*`；而「方案确认归档」
 * 与「排期方案制定」之间本就有先后（不定稿，归档什么？）。
 *
 * 只做两条**可机械判定**的推断，不猜语义：
 *   ① 两条子任务声明写**同一个产出路径** ⇒ 后者依赖前者（同一文件不能两边并发改）；
 *   ② 后者文本含「定稿/归档/评审确认/终版」且模型没给任何前置 ⇒ 依赖它前面最近的一条非定稿任务。
 * 推断结果如实回传（调用方可落 `context_json`），不冒充模型声明。
 */
/** 无具体文件名的方案类子任务共用的**哨兵产出**——只用于拆解期串行推断，不落盘、不冒充真实路径。 */
export const UNNAMED_PLAN_OUTPUT = 'plans/__unnamed_plan__.md';

/** `plans/…​.md` 宽提取：不要求产出动词（本处只用于“谁和谁在动同一份方案”，不用于“产出未落盘”闸）。 */
const PLAN_PATH_ANY_RE = /(plans\/[^\s，。；、:：!！?？「」『』【】()（）`'"<>]*?\.(?:md|txt))/g;

/** 泛称方案产出：`plans/`、方案文件、方案文档。 */
const GENERIC_PLAN_ARTIFACT_RE = /plans\/|方案文件|方案文档/;

function uniq(xs: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of xs) {
    if (!x || seen.has(x)) continue;
    seen.add(x);
    out.push(x);
  }
  return out;
}

/**
 * zx_20261125_4 批四「序」：一批子任务的“可能产出路径”。
 *
 * 病根（真标本：怡寿里任务树 `4cfb120b`）：四个兄弟子任务都写“plans/ 方案文件”，但只有一条
 *   描述里出现了具体文件名；`extractExpectedOutputPaths` 要求“产出动词 + 扩展名”，于是
 *   **三条都提取为空**，`same_output` 推断看不见共享产出，四个兄弟同秒开跑、三只手同改一份文件。
 *
 * 口径（只影响拆解期依赖，**不**改执行器 `expectedOutputMiss` 的严判）：
 *   ① 先取显式 `plans/*.md`（宽匹配，不要求动词）；
 *   ② 若整批**只有一个**显式方案路径，则泛称“plans/ 方案文件”的子任务都归到它；
 *   ③ 否则泛称子任务归到哨兵 `plans/__unnamed_plan__.md`，彼此串行、不与显式路径混。
 *   这样至少保证“写同一份无名方案”的兄弟不会并发；显式不同文件仍按各自的路径比较。
 */
export function planOutputsOfBatch(templates: readonly DecompositionTemplate[]): string[][] {
  const texts = templates.map((t) => `${t.title}\n${t.description}`);
  const explicit = texts.map((text) => uniq([...text.matchAll(PLAN_PATH_ANY_RE)].map((m) => normalizeOutputPath(m[1] ?? ''))));
  const explicitUnion = uniq(explicit.flat());
  const canonical = explicitUnion.length === 1 ? explicitUnion[0]! : '';
  return texts.map((text, i) => {
    const strict = extractExpectedOutputPaths(text).map(normalizeOutputPath);
    if (strict.length > 0) return strict;
    if (explicit[i]!.length > 0) return explicit[i]!;
    if (GENERIC_PLAN_ARTIFACT_RE.test(text)) return [canonical || UNNAMED_PLAN_OUTPUT];
    return [];
  });
}

export function inferSubtaskDeps(templates: readonly DecompositionTemplate[]): { templates: DecompositionTemplate[]; inferred: InferredDep[] } {
  const out = templates.map((t) => ({ ...t, ...(t.dependsOn ? { dependsOn: [...t.dependsOn] } : {}) }));
  const inferred: InferredDep[] = [];
  const outputs = planOutputsOfBatch(out);
  const deps = out.map((t) => new Set<number>(
    (t.dependsOn ?? []).filter((n) => Number.isInteger(n) && n >= 1 && n <= out.length),
  ));
  for (let i = 0; i < out.length; i++) {
    for (let j = 0; j < i; j++) {
      const shared = outputs[i]!.find((p) => outputs[j]!.includes(p));
      if (!shared || deps[i]!.has(j + 1)) continue;
      deps[i]!.add(j + 1);
      inferred.push({ index: i + 1, onIndex: j + 1, reason: 'same_output', output: shared });
    }
    const text = `${out[i]!.title} ${out[i]!.description}`;
    if (deps[i]!.size === 0 && i > 0 && FINALIZE_PHASE_RE.test(text)) {
      let k = i - 1;
      while (k > 0 && FINALIZE_PHASE_RE.test(`${out[k]!.title} ${out[k]!.description}`)) k--;
      deps[i]!.add(k + 1);
      inferred.push({ index: i + 1, onIndex: k + 1, reason: 'finalize_phase' });
    }
    if (deps[i]!.size > 0) out[i]!.dependsOn = [...deps[i]!].sort((a, b) => a - b);
  }
  return { templates: out, inferred };
}

/** 「这一步是在收口/定稿，而不是在产出」的判词。只收明确动词，避免把「评审会材料」这类产出误判。 */
const FINALIZE_PHASE_RE = /定稿|归档|评审确认|最终确认|终版|签字确认/;

/**
 * zx_20261127_4 B5-d「位」：**"这个子任务产出的是汇总件"** 的判词（父任务恢复时用）。
 *
 * 与 `FINALIZE_PHASE_RE` **不同问法**：那个问"这一步是不是定稿动作"（用于依赖推断，收得很窄），
 * 这个问"这一步交回来的是不是一份汇总/总方案"（用于父任务决定"要不要自己再写一遍"）。
 * 刻意分成两个常量而不是把它合并加宽：加宽会让依赖推断把更多子任务串成一条链。
 */
export const AGGREGATE_CHILD_RE = /总方案|汇总方案|最终方案|总结方案|定稿|终版/;

/** ANS 选出的一个可用端点 */
export interface DecomposeEndpoint {
  url: string;
  api_key: string;
  model_name?: string;
  /** zx_20261220_3 S1：回包价格（每 1k tokens）；缺省不编价（成本记 0）。 */
  input_price_per_1k?: number;
  output_price_per_1k?: number;
  cache_read_price_per_1k?: number | null;
}

/** 端点价格 → 统一 AuxPricing（缺 in/out 价 ⇒ undefined）。 */
export function auxPricingOfDecomposeEndpoint(ep: DecomposeEndpoint): AuxPricing | undefined {
  const input = Number(ep.input_price_per_1k);
  const output = Number(ep.output_price_per_1k);
  if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return undefined;
  const cacheRaw = ep.cache_read_price_per_1k;
  const cache = cacheRaw !== null && cacheRaw !== undefined && Number.isFinite(Number(cacheRaw)) && Number(cacheRaw) >= 0 ? Number(cacheRaw) : null;
  return { inputPricePer1k: input, outputPricePer1k: output, cacheReadPricePer1k: cache, ...(ep.model_name ? { modelName: ep.model_name } : {}) };
}

/**
 * 拆解所需的两件外部事——**只有这两件**，故判据可以把它们全换成桩。
 *
 * `chat` 的返回是 `{ok} | {ok:false}` 而非"抛不抛"：调用方在执行循环里，
 * 抛出去顶掉的是整轮执行，代价远大于"这一次没拆成"（同 `transcribeAudio` 的既有形状）。
 */
export interface DecomposeDeps {
  /** 取一个能干 chat 的模型端点；取不到返回 null（**这是如实结论而非异常**） */
  resolveModel(): Promise<DecomposeEndpoint | null>;
  chat(
    endpoint: DecomposeEndpoint,
    prompt: string,
    timeoutMs: number,
  ): Promise<{ ok: true; text: string; usage?: unknown } | { ok: false; detail: string }>;
  /** zx_20261220_3 S1：每次 chat 成功回包后上报 usage（可选；缺省不报，旧依赖零改动）。 */
  reportUsage?(endpoint: DecomposeEndpoint, usage: unknown): void;
}

export const DECOMPOSE_MODEL_TIMEOUT_MS = 5_000;
// zx_20261216_1 B3（M-01）：15s/20s 在共享平台端点首次加载模型时偏短（A_20261215_1 规划任务 07:27:26
//   两次拆解均 timeout ⇒ 降级单任务；上一轮 zx_20261214_4 M-01 同型近月 8 次）→ 放宽到 30s/40s。
export const DECOMPOSE_CHAT_TIMEOUT_MS = 30_000;
/** zx_20261201_2 B6：超时/网络错误的一次有界重试超时。 */
export const DECOMPOSE_RETRY_TIMEOUT_MS = 40_000;

/** 只有超时/网络类失败值得重试；无端点/鉴权类重试只会拖慢。 */
export function isRetryableDecomposeFailure(detail: string): boolean {
  return /timeout|timed out|aborted|ETIMEDOUT|ECONNRESET|fetch failed|network/i.test(String(detail ?? ''));
}
export const DECOMPOSE_MAX_TOKENS = 2_000;
export const DECOMPOSE_TEMPERATURE = 0.3;
export const DECOMPOSE_DEFAULT_MODEL = 'qwen2.5:3b';

/** 拆解粒度下界——"拆出 1 个等于没拆"（与 `parseDecomposition` 的拒收阈值同源，勿各写一遍）。 */
export const DECOMPOSE_MIN_SUBTASKS = 2;
/**
 * 拆解粒度上界——**由引擎广度闸派生**（`MAX_CHILD_BREADTH`），不另写一个数。
 * 病根：提示词原写死 `2-6`，而广度闸只放 5 个在途子任务 ⇒ 提示词要 6、闸只给 5，
 * 同一个"最多几个"有两个答案（超出的会被 `childBreadthRefusal` 拒、如实报未建满）。
 */
export const DECOMPOSE_MAX_SUBTASKS = MAX_CHILD_BREADTH;

/**
 * zx_20261130_4 S2「容量」：拆解粒度上界**由里程碑数派生**，但不改全局广度闸。
 *
 * 病根（真标本 20261130-2）：方案 8 个 S 里程碑，提示词却写死「2–5 个子任务」，
 * 与同一段里的「一里程碑一子任务、不得合并」自相矛盾 ⇒ 模型只能合并/自造 M1/M2/M3。
 * 本函数只回答"提示词允许模型列几条"；真正落库仍由 `planSubtasksFromTemplate` 的
 * 槽位闸与 `decomposition_deferred.remaining` 滚动续拆决定。
 */
export function decomposeSubtaskRange(milestoneLabels: readonly string[]): { min: number; max: number } {
  const n = Array.isArray(milestoneLabels) ? milestoneLabels.length : 0;
  return { min: DECOMPOSE_MIN_SUBTASKS, max: Math.max(DECOMPOSE_MAX_SUBTASKS, n) };
}

/**
 * 拆解请求的能力串与策略——取模型那一步用。
 *
 * zx_20260924 M6-d: **不再手写这一份**，改由 `auxModelRequest()`（辅助路能力档的唯一真源）派生——
 * 拆解是辅助路（要 `chat`、排除 `reasoning`），它"该要什么"没有理由与另外 18 处辅助路各写一份。
 * ⚠ `rr_zx_20260921.ts` 按 `JSON.stringify` 与本常量逐字比对实际发出的请求，键序须与档一致
 * （`capabilities, strategy, excludeCapabilities`）——故此处**不加键、不改序**。
 */
export const DECOMPOSE_MODEL_REQUEST: Record<string, unknown> = auxModelRequest();

/**
 * 拆解提示词。**逐字搬自 `task-archetype.ts` 的原实现**（搬迁纪律：语义一字不变）。
 *
 * 第 5 条要求（"若原始任务已经很简单（3步内完成），返回空数组[]"）是"任务较大"这件事的**唯一判据**——
 * 本轮**不再**另造一套启发式（字数/关键词）：那正是 IM 那条窄路"只看消息长度"的病根。
 * "要不要拆"由**能读懂任务的那个模型**答，不由字符串长度答。
 *
 * zx_20261012_2 批四（拆解随本相）：粒度上下界**不再写死**，改用 `DECOMPOSE_MIN_SUBTASKS` /
 *   `DECOMPOSE_MAX_SUBTASKS`（后者由引擎广度闸派生）——原先与广度闸是两个数、两个答案。
 *
 * `milestoneHint`：目标文本点名了 `plans/` 下的 `.md` 方案文件时，由 `milestoneHintOf` 取出其中的
 *   里程碑（zx_20261015_2 D3 起为「M 号 + 方案里的标题」，取不到标题者仅 M 号）。非空即追加**硬规则**
 *   "一里程碑一子任务"——否则拆出来的子任务
 *   不承接任何 M 号，里程碑板留下未承接项（`unclaimedMilestones` 恒非空）。空串时**不加这一句**
 *   （保持原提示词逐字不变，不污染既有夹具）。
 *
 * `repoBoundaryText`（zx_20261118_2 M4）：`formatRepoBoundary(...)` 的实测事实 + **提交类判据硬规则**。
 *   为什么**单独一个形参**、不并进 `projectBriefText`：并进去就只能靠字串嗅探才知道"边界段在不在"，
 *   而这条硬规则必须**仅在边界段存在时**追加（否则会凭空要求一个没被告知过的仓库清单）。
 *   空串/未传 ⇒ 本段一个字都不加——既有夹具的提示词逐字节不变。
 */
/**
 * zx_20261210_2 S2（I6）：从题面派生**方案轮次号**——`plans/(improve|project)/zx_YYYYMMDD_N.md`
 * 优先（终稿路径是权威真源），否则取首个 `zx_YYYYMMDD(_N)`。取不到 ⇒ null（不猜、不回落当天日期）。
 */
export function deriveRoundTag(text: string | null | undefined): string | null {
  const s = String(text ?? '');
  const doc = /plans\/(?:improve|project)\/(zx_\d{8}(?:_\d+)?)\.md/.exec(s);
  if (doc) return doc[1]!;
  const any = /zx_\d{8}(?:_\d+)?/.exec(s);
  return any?.[0] ?? null;
}

export function buildDecomposePrompt(taskDescription: string, decompositionPatterns?: string, milestoneHint?: string, parentAcceptance?: string, projectBriefText?: string, repoBoundaryText?: string, acceptanceFactsText?: string): string {
  const patternHint = decompositionPatterns
    ? `\n\n历史拆解模式参考（同类任务的典型子任务数，供参考而非强制）：\n${decompositionPatterns}`
    : '';
  // zx_20261130_4 S1/S2：标签逐字来自 hint（S1 名字、M2 名字…），不再硬编码 M<i>；
  //   提示词允许的条数由标签数派生，超过广度闸时明说"列全、引擎分批建"。
  const milestoneLabels = milestoneHint
    ? milestoneHint.split('、').map((s) => s.trim()).filter(Boolean)
    : [];
  const range = decomposeSubtaskRange(milestoneLabels);
  const overflowRule = milestoneLabels.length > DECOMPOSE_MAX_SUBTASKS
    ? `\n\n**容量说明**：本方案有 ${milestoneLabels.length} 个里程碑，多于当前可并发槽位 ${DECOMPOSE_MAX_SUBTASKS} 个。请**列全**所有里程碑（不得合并），引擎会按槽位分批建；本次未建的会登记为余量，槽位释放后自动续拆。`
    : '';
  const milestoneRule = milestoneHint
    ? `\n\n**必须**按下列里程碑一一对应切片（**一里程碑一子任务**，不得合并相邻里程碑；子任务标题**即该里程碑的名字**——逐字用给定标签开头（如「S1 名字」），不得另起通用词）：${milestoneHint}${overflowRule}`
    : '';
  // zx_20261106_1 M3：父任务已设判据时**追加一段**（空则逐字不加——既有夹具的提示词逐字节不变）。
  const parentRule = parentAcceptance
    ? `\n\n父任务已设定的验收标准（子任务判据须能支撑它，不得与之冲突）：\n${parentAcceptance}`
    : '';
  // zx_20261109_1 G9：项目须知（ready 时的有界事实）——空串时**逐字节不变**。
  const briefRule = projectBriefText
    ? `\n\n${projectBriefText}\n\n**硬规则**：子任务描述里点名的文件、端点、命令，必须出现在上面的项目资料或仓库目录中；不确定就改写成「在 <目录职能> 内实现 X，并以 <可执行命令> 核实」。**不得**按框架习惯补上仓库里不存在的文件名。`
    : '';
  // zx_20261118_2 M4：边界段非空才追加——空时提示词与旧版**逐字节一致**（保既有夹具）。
  //   这条硬规则与上面 briefRule 的"不得虚构文件名"同源：不生成环境上无法满足的判据。
  const repoBoundaryRule = repoBoundaryText
    ? `\n\n${repoBoundaryText}\n\n**硬规则**：若子任务要求「提交 / commit / git add / push」，其涉及的文件必须落在上述受控仓库内；否则不要生成该子任务，或把验收写成「不涉及提交」。`
    : '';
  // zx_20261125_2 B4「界」：项目验收事实非空才追加——空时提示词与旧版**逐字节一致**（保既有夹具）。
  const acceptanceFactsRule = acceptanceFactsText ? `\n\n${acceptanceFactsText}` : '';
  // zx_20261127_4 B2-a「闸」：目标文本点名了**日期命名规则**时，把"今天是哪天"交给拆解器。
  //   病根（真标本 `5816c0c7`）：父任务写明"命名规则 zx_4位年2位月2位日_当日方案序号"，模型却按
  //   上一轮遗留的 `zx_20261126_*` 起名（当天是 11-27），四个子任务的产出路径全部落在**昨天**的编号段，
  //   与本仓既有轮次文档撞名。提示词里此前**没有任何日期基准**。
  //   ⚠ 只在点名命名规则时才追加：未点名的任务提示词**逐字节不变**（保既有夹具）。
  // zx_20261210_2 S2（I6）：题面若已点名**方案自身编号**（如 `plans/improve/zx_20261209_1.md`），
  //   必须优先用该编号，**不得再用当天日期**——否则父方案是 zx_20261209_1，子任务题面却被起成
  //   zx_20261210_1（真标本：S_final 自动拆解子任务）。
  const planTag = deriveRoundTag(taskDescription);
  const dateRule = planTag
    ? `\n\n**方案编号基准**：本任务属方案 ${planTag}。子任务标题/描述/产出路径若需要方案编号，必须使用 ${planTag}，**不得使用当天日期**（避免与既有轮次文档撞名）。`
    : (/命名规则|命名规范|命名格式|zx_\d{8}/.test(taskDescription)
      ? `\n\n**日期基准**：今天是 ${localDateStamp()}（本地时区）。产出文件名若按日期编号，必须用这个日期；且**不得与已有文件重名**（同名即覆盖别人的文档）。`
      : '');
  // zx_20261204_9 S4「规」：题面点名方案落点/命名规则时才追加——未命中返回空串，
  //   任务描述后**一个字节也不加**（与上面各条件段同形，保既有夹具）。
  const planDocRule = planDocRuleOf(taskDescription);
  return `你是一个任务拆解专家。请将以下任务拆解为${range.min}-${range.max}个子任务，每个子任务应该是独立可执行的。

任务描述：${taskDescription}${patternHint}${milestoneRule}${parentRule}${briefRule}${repoBoundaryRule}${acceptanceFactsRule}${dateRule}${planDocRule}

请以JSON数组格式返回，每个元素包含：
- title: 子任务标题（简洁，10字以内）
- description: 子任务描述（**可判定**：写清改哪些文件/端点、依赖什么、产出落在哪个路径，以及可供机检的完成证据）
- acceptance_criteria: 验收标准（**逐条可判定、可机检**：每条写"做什么 + 怎么核"；禁止"完成即可"这类空话）
- dependsOn: 前置子任务的序号数组（1-based，指向本数组内的其它元素；无前置则省略此字段）
- purpose: 该子任务服务于父目标的哪一点（必填，一句话）
- capabilities: 该子任务需要的能力（可选；数组，元素只能取以下三者之一：类目 text/code/research/media/device/project_task；意图 id；设备品类 curtain/aircon/light/fan/switch/sensor/lock/camera/speaker/display/vacuum/other。不确定就省略整个字段，不得自造词）

要求：
1. 子任务按执行顺序排列（先准备后执行）
2. 每个子任务应该有明确的产出或可验证的结果
3. 避免过于细碎（每个子任务至少需要3-5步才能完成）
4. 如果原始任务已经很简单（3步内可完成），返回空数组[]
5. 若某子任务必须在另一个子任务完成后才能开始（流水线：先克隆再安装再启动），**必须**用 dependsOn 声明其前置序号；彼此独立的子任务则不要声明，以允许并行
6. 每个子任务**必须**写 purpose，且须落在父目标之内（写清"做完它对父目标贡献了什么"）；**缺 purpose 的子任务不会被创建**
7. **不得虚构**原始任务未提及的外部角色、组织、评审、签字或审批。每个子任务都必须能由你**独立执行**完成；需要人拍板时应在执行中调用 ask_user，而不是拆出一个"找人评审/等外部确认"的子任务
8. 若两个子任务会写入**同一个产出文件**，后者必须用 dependsOn 声明前者；定稿/归档类子任务必须声明其前序。**方案/文档类子任务必须在 description 里写出唯一产出文件路径**（如 \`plans/xxx.md\`）；只写“plans/ 方案文件”而不写文件名的，视为不合格——没有唯一路径就必然出现多个子任务并发改同一份文件（真事故 2026-11-25）
9. description 与 acceptance_criteria 要写到**别人拿着它就能核对**：description 缺"改哪里/产出在哪"，或 acceptance 只有"完成即可/已实现"这类无法判定的空话，均视为不合格——子任务建出来就得能被执行与验收，不能靠事后返工补全
10. 总量断言（所有/全部/均/逐项/每一项）必须给出**可执行命令与期望计数**（如 grep -c "✅" <文件> = <N>）；没有计数的总量断言视为不可机检，不得写入 acceptance_criteria

只返回JSON数组，不要其他文字。`;
}

/**
 * 模型回话 → 模板。**纯函数**（无 IO、无 logger），故判据可以直接喂串试它。
 *
 * 四道门一条都不能少：① 正文里得有 JSON 数组（模型爱在数组前后加话）；
 * ② `title` 得有（没标题的子任务建出来在界面上就是一行空白）；③ **至少 2 个**——
 * 拆出 1 个等于没拆，却会多建一个子任务、多一层父子关系；
 * ④ zx_20261016_3 M33-b：**`purpose` 得有**（含空白一律不算）——无目的因的子任务
 *    "做完了也不知道为什么有它"，与父目标脱钩（正标本/反标本见 `rr_zx_20261016_3` D 组）。
 *
 * ⚠ **被滤掉的是条目本身，不是整条拆解**：滤到不足 `DECOMPOSE_MIN_SUBTASKS` 才走既有 `[]` 路
 *   （单任务照跑、不阻断）——"少建"与"不建"是两件事，不合并。
 * ⚠ 因此**最终报数**（会话流那行 `[智能拆解]`、`autoDecomposed.created`）报的是**实建数**，
 *   不是模型回话里的条目数（模型写了 3 条、只有 2 条带 purpose ⇒ 报 2）。
 */
export function parseDecomposition(content: string, taskDescription: string): DecompositionTemplate[] {
  const jsonMatch = content.match(/\[[\s\S]*\]/);
  if (!jsonMatch) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(jsonMatch[0]); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const valid = (parsed as Array<{ title?: unknown; description?: unknown; acceptance_criteria?: unknown; purpose?: unknown; dependsOn?: unknown; capabilities?: unknown }>)
    .filter((t) => typeof t?.title === 'string' && t.title.length > 1 && hasFinalCause(t));
  if (valid.length < DECOMPOSE_MIN_SUBTASKS) return [];
  return valid.map((t) => {
    // zx_20261106_3 B1：能力词整块校验——任一词非法即整块丢弃（回退规则派生），不挑着用。
    //   缺字段 / 空数组都按"模型没声明"处理（不把空声明当 0.85 置信度）。
    const caps = Array.isArray(t.capabilities) && t.capabilities.length > 0
      ? requirementsFromCapabilityWords(t.capabilities)
      : null;
    return {
      title: (t.title as string).slice(0, 50),
      description: typeof t.description === 'string' && t.description ? t.description : taskDescription,
      acceptance_criteria: typeof t.acceptance_criteria === 'string' ? t.acceptance_criteria : '',
      purpose: (t.purpose as string).trim().slice(0, 200),
      // 越界/非法序号由落库侧的 `resolveIndexDeps` 如实丢弃（宁少不滥，不猜模型意图）
      ...(Array.isArray(t.dependsOn) && t.dependsOn.length > 0 ? { dependsOn: t.dependsOn as number[] } : {}),
      ...(caps ? { capabilities: [...new Set(t.capabilities as string[])] } : {}),
    };
  });
}

/**
 * zx_20261106_1 M3：判据缺口的**有界补写**提示词（一次、只列缺失条目）。
 *
 * 为什么补写而不是直接派生：模型明明能写「做什么 + 怎么核」，缺的往往只是某一条漏字段；
 * 先给它一次机会，比把全部缺口都降级成派生判据更贴近实情。补写**只补空条目**，
 * 回话按 `title` 精确匹配合入，已有判据一个字都不回写。
 */
export function buildAcceptanceRepairPrompt(items: ReadonlyArray<{ title: string; description: string }>): string {
  const list = items.map((t, i) => `${i + 1}. 标题：${t.title}\n   描述：${t.description}`).join('\n');
  return `下面这些子任务缺少验收标准，请逐条补写 acceptance_criteria。

${list}

要求：每条写「做什么 + 怎么核」，可机检；禁止「完成即可/已实现」这类无法判定的空话。
只返回JSON数组，每项形如 {"title":"<与上面逐字一致的标题>","acceptance_criteria":"<验收标准>"}，不要其他文字。`;
}

/** 把补写回话并入模板：**按 title 精确匹配、只补空条目**（回写已有判据即篡改模型产物）。 */
export function mergeRepairedAcceptance(templates: readonly DecompositionTemplate[], content: string): DecompositionTemplate[] {
  const jsonMatch = content.match(/\[[\s\S]*\]/);
  if (!jsonMatch) return [...templates];
  let parsed: unknown;
  try { parsed = JSON.parse(jsonMatch[0]); } catch { return [...templates]; }
  if (!Array.isArray(parsed)) return [...templates];
  const byTitle = new Map<string, string>();
  for (const it of parsed as Array<{ title?: unknown; acceptance_criteria?: unknown }>) {
    if (typeof it?.title === 'string' && typeof it?.acceptance_criteria === 'string' && it.acceptance_criteria.trim()) {
      byTitle.set(it.title, it.acceptance_criteria.trim());
    }
  }
  if (byTitle.size === 0) return [...templates];
  return templates.map((t) => {
    if ((t.acceptance_criteria || '').trim()) return t;
    const repaired = byTitle.get(t.title);
    return repaired ? { ...t, acceptance_criteria: repaired, acceptance_source: 'model_repaired' as const } : t;
  });
}

/**
 * zx_20261106_1 M3：判据**派生**（补写仍空时的最后一格，纯函数）。
 *
 * 派生的判据必须**能判**：两路都写死「核对方式」这四个字，并要求「留下可回读证据（文件路径或命令输出）」，
 * 不允许退化成「完成即可」。`source` 如实区分父任务派生与自动派生——收口时按来源说话，不冒称模型写的。
 */
export function deriveAcceptanceFallback(
  item: { title: string; description: string },
  parentCriteria?: string | null,
): { text: string; source: 'derived_parent' | 'derived_generic' } {
  const parent = (parentCriteria || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (parent) {
    return {
      text: `验收（派生自父任务）：核对方式——对照父任务判据「${parent}」，确认本子任务「${item.title}」的产出可回读（文件路径或命令输出）`,
      source: 'derived_parent',
    };
  }
  const desc = (item.description || item.title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return {
    text: `验收（自动派生）：核对方式——按说明完成「${desc}」，并留下可回读证据（文件路径或命令输出）`,
    source: 'derived_generic',
  };
}

/**
 * 判据来源并入子任务上下文。
 *
 * 三条落库路径都是**新建行**（ctx 从零构造、随后 `INSERT`），故这里不需要 `mergeTaskContext`
 * 那套"读旧账再合并"——首写即带键，不存在可被覆盖的兄弟键。`source` 缺省时**不落键**
 * （GUI/内置模板路没有可说的来源，不编一个）。
 */
export function withAcceptanceSource(
  ctx: Record<string, unknown>,
  source: AcceptanceSource | undefined,
): Record<string, unknown> {
  return source ? { ...ctx, acceptance_source: source } : ctx;
}

/** zx_20261106_3 B1：模板 → 外派需求；模型声明合法者用声明的，否则规则派生（不猜）。 */
export function requirementsForTemplate(t: DecompositionTemplate): DispatchRequirements {
  return (t.capabilities ? requirementsFromCapabilityWords(t.capabilities) : null)
    ?? deriveTaskRequirements({ title: t.title, description: t.description });
}

/** 「其中 N 条为派生、M 条未设判据」——只报派生/缺失两类，**都为零时整句不出现**（不刷存在感）。 */
export function acceptanceSourcesNotice(derived: number, missing: number): string {
  if (derived <= 0 && missing <= 0) return '';
  return `（其中 ${derived} 条判据为派生（无模型判据，按父任务/自动生成）、${missing} 条未设判据——收口时按「未验收」如实记账）`;
}

/**
 * 拆解。**永不抛**——失败一律返回 `[]`（调用方据此走"单任务照跑"的既有路，不阻断、不编造）。
 *
 * `onFailure`（zx_20261018_3 批二）：**真失败**（取不到端点 / 调用失败 / 抛错）时回调一次，
 *   供调用方落一行如实的「未能拆解」。**模型答"任务很简单、返回 []"不算失败**——那是正常结论，
 *   不回调（否则每件小任务都会多一行噪音，D-19 那条"不假装拆过"也就无从分辨）。
 *
 * `parentAcceptance`（zx_20261106_1 M3）：父任务已设的判据——进提示词让子任务判据能支撑它；
 *   子任务判据缺口时，也作为派生判据的来源。
 */
export async function decomposeTask(
  taskDescription: string,
  opts: { deps: DecomposeDeps; patterns?: string; milestoneHint?: string; parentAcceptance?: string; projectBriefText?: string; repoBoundaryText?: string; acceptanceFactsText?: string; onFailure?: (reason: string) => void },
): Promise<DecompositionTemplate[]> {
  const prompt = buildDecomposePrompt(taskDescription, opts.patterns, opts.milestoneHint, opts.parentAcceptance, opts.projectBriefText, opts.repoBoundaryText, opts.acceptanceFactsText);
  const failed = (reason: string): DecompositionTemplate[] => {
    // 留痕失败不影响拆解结论（回调是旁路，不是判据）。
    try { opts.onFailure?.(reason); } catch { /* ignore */ }
    return [];
  };
  try {
    const model = await opts.deps.resolveModel();
    if (!model?.url || !model?.api_key) return failed('未取到可用的 chat 模型端点');
    const reportUsage = (usage: unknown) => { try { opts.deps.reportUsage?.(model, usage); } catch { /* 记账失败不阻断拆解 */ } };
    let r = await opts.deps.chat(model, prompt, DECOMPOSE_CHAT_TIMEOUT_MS);
    // zx_20261201_2 B6：超时/网络错误**只重试一次**；无端点/鉴权类立即按单任务。
    let retried = false;
    if (!r.ok && isRetryableDecomposeFailure(r.detail)) {
      retried = true;
      r = await opts.deps.chat(model, prompt, DECOMPOSE_RETRY_TIMEOUT_MS);
    }
    if (!r.ok) return failed(`${retried ? '重试一次后仍失败：' : ''}模型调用失败：${r.detail}`);
    reportUsage(r.usage);
    let template = parseDecomposition(r.text, taskDescription);
    if (template.length >= 2) {
      // ① 有界补写一次：只补空判据条目；失败/超时不阻断拆解（补不上就走派生）。
      const missing = template.filter((t) => !(t.acceptance_criteria || '').trim());
      if (missing.length > 0) {
        try {
          const rr = await opts.deps.chat(
            model,
            buildAcceptanceRepairPrompt(missing.map((t) => ({ title: t.title, description: t.description }))),
            DECOMPOSE_CHAT_TIMEOUT_MS,
          );
          if (rr.ok) { reportUsage(rr.usage); template = mergeRepairedAcceptance(template, rr.text); }
        } catch { /* 补写失败不阻断：走派生 */ }
      }
      // ② 仍空 ⇒ 派生并**如实标来源**；模型给出的标 `model`。
      template = template.map((t) => {
        if ((t.acceptance_criteria || '').trim()) {
          return { ...t, acceptance_source: t.acceptance_source ?? ('model' as const) };
        }
        const fb = deriveAcceptanceFallback(t, opts.parentAcceptance);
        return { ...t, acceptance_criteria: fb.text, acceptance_source: fb.source };
      });
      logger.info({ taskDescription: taskDescription.slice(0, 80), subTaskCount: template.length }, 'LLM智能拆解成功');
    }
    return template;
  } catch (err) {
    logger.warn({ err: (err as Error).message, taskDescription: taskDescription.slice(0, 80) }, 'LLM拆解失败');
    return failed(`拆解异常：${(err as Error)?.message || String(err)}`);
  }
}

/** 缺省提交口：端点的 OpenAI 兼容 chat/completions。失败一律 `{ok:false}`，绝不外抛。 */
export async function postDecomposeChat(
  endpoint: DecomposeEndpoint,
  prompt: string,
  timeoutMs: number,
): Promise<{ ok: true; text: string; usage?: unknown } | { ok: false; detail: string }> {
  try {
    const res = await fetch(resolveChatCompletionsUrl(endpoint.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${endpoint.api_key}` },
      body: JSON.stringify({
        model: endpoint.model_name || DECOMPOSE_DEFAULT_MODEL,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: DECOMPOSE_MAX_TOKENS,
        temperature: DECOMPOSE_TEMPERATURE,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
    const data = await res.json() as { choices?: Array<{ message?: { content?: string } }>; usage?: unknown };
    return { ok: true, text: data.choices?.[0]?.message?.content?.trim() || '', ...(data.usage !== undefined ? { usage: data.usage } : {}) };
  } catch (e) {
    return { ok: false, detail: (e as Error)?.message || String(e) };
  }
}

/**
 * 生产依赖① —— **IM 路的历史形状**。
 *
 * 它直连 `{ansUrl}/api/v1/models/optimal`，与 `agent-executor` 经 `ansClient` 取模型那条路
 * **不是同一条**（两条并存属既成事实，如实记在方案 §5）——本轮**仍不并这两条**。
 *
 * zx_20260930 M9（**换的是请求形状，不是语义**）：取模型这个动作、`capabilities`/`strategy`、
 * 超时、默认模型都一字未改；改的只有"怎么发这个请求"——
 *   此前只发 `x-api-key`（ANS 要三头齐备 ⇒ **恒 401**），且 401 走 `if (!resp.ok) return null`
 *   这条**静默**路（401 不抛，调用方连 warn 都收不到）；
 *   现改走 `ansSignedRequest`（三头齐备、4xx 不重试、失败带 status 留痕）。
 * 形参由"无"改为 `creds: AnsCreds`：**签名要 secret，而 secret 只能由调用方给**
 *   （桌面 main 不加载 `.env`，本模块自己 `process.env` 读不到它）。
 */
export function makeEnvDecomposeDeps(creds: AnsCreds): DecomposeDeps {
  return {
    async resolveModel() {
      // 注：`creds` 在**调用时**由调用方现取（不是模块加载时定）——与原实现"调用时才读 env"同一时机。
      const r = await ansSignedRequest(creds, '/api/v1/models/optimal', {
        method: 'POST',
        body: auxModelRequest(),
        timeoutMs: DECOMPOSE_MODEL_TIMEOUT_MS,
      });
      if (!r.ok) {
        logger.warn({ detail: ansFailureNote(r) }, '取模型失败（ANS）— 拆解退回规则路');
        return null;
      }
      const modelData = await r.response!.json() as { url?: string; api_key?: string; model_name?: string; input_price_per_1k?: number; output_price_per_1k?: number; cache_read_price_per_1k?: number | null };
      if (!modelData.url || !modelData.api_key) return null;
      return {
        url: modelData.url, api_key: modelData.api_key, model_name: modelData.model_name,
        input_price_per_1k: modelData.input_price_per_1k, output_price_per_1k: modelData.output_price_per_1k,
        cache_read_price_per_1k: modelData.cache_read_price_per_1k,
      };
    },
    reportUsage(endpoint, usage) {
      const client: BillingPostClient = {
        post: (path, body) => ansSignedRequest(creds, path, { method: 'POST', body, timeoutMs: DECOMPOSE_MODEL_TIMEOUT_MS }).then((rr) => {
          if (!rr.ok) logger.warn({ detail: ansFailureNote(rr) }, '辅助记账上报失败（ANS）');
          return {};
        }),
      };
      reportAuxLlmUsage(client, endpoint.model_name || DECOMPOSE_DEFAULT_MODEL, usage, undefined, auxPricingOfDecomposeEndpoint(endpoint));
    },
    chat: postDecomposeChat,
  };
}

/** 生产传进来的选型口形状（`ansClient.getOptimalModel`）——只取这一个方法，不把整个客户端拖进来 */
export interface OptimalModelClient {
  getOptimalModel(params: Record<string, unknown>): Promise<Record<string, unknown>>;
  post?(path: string, body: unknown): Promise<unknown>;
}

/**
 * 生产依赖② —— **引擎内的形状**：走 `ansClient`，与引擎其它"顺手问一次模型"的地方同形
 * （`agent-executor.ts:3642` 的验收/偏离取模型处）。
 */
export function makeAnsDecomposeDeps(ansClient: OptimalModelClient): DecomposeDeps {
  return {
    async resolveModel() {
      const m = await ansClient.getOptimalModel(DECOMPOSE_MODEL_REQUEST) as Record<string, unknown>;
      const url = typeof m?.url === 'string' ? m.url : '';
      const api_key = typeof m?.api_key === 'string' ? m.api_key : '';
      const model_name = typeof m?.model_name === 'string' ? m.model_name : '';
      if (!url || !api_key) return null;
      return {
        url, api_key, model_name,
        input_price_per_1k: typeof m.input_price_per_1k === 'number' ? m.input_price_per_1k : undefined,
        output_price_per_1k: typeof m.output_price_per_1k === 'number' ? m.output_price_per_1k : undefined,
        cache_read_price_per_1k: typeof m.cache_read_price_per_1k === 'number' ? m.cache_read_price_per_1k : null,
      };
    },
    reportUsage(endpoint, usage) {
      if (typeof ansClient.post !== 'function') return;
      reportAuxLlmUsage(ansClient as BillingPostClient, endpoint.model_name || DECOMPOSE_DEFAULT_MODEL, usage, undefined, auxPricingOfDecomposeEndpoint(endpoint));
    },
    chat: postDecomposeChat,
  };
}

// ==================== 模板 → `wa_tasks` 行 ====================

export interface PlanSubtasksOptions {
  parentTaskId: string;
  projectId: string;
  template: readonly DecompositionTemplate[];
  /** **父任务**当前深度；子任务深度 = `depth + 1` */
  depth: number;
  /** `wa_tasks.source` 列取值 */
  source: string;
  /** 追加进每个子任务 `context_json` 的自有键（引擎路无额外键，IM 路带 channel/externalUser） */
  contextExtra?: Record<string, unknown>;
  /**
   * zx_20261023_2 批四：每格**已解析**的前置 id（与 `template` 序对齐）。
   * 用于**滚动续拆**——续建批里的子任务可依赖前一批已建出的行；批外边不可能成环，
   * 本批内仍照常走序号解析与兄弟环检测。
   */
  extraDepIds?: ReadonlyArray<readonly string[]>;
  /**
   * zx_20261107_1 B5：落库前的拆解预检环境（本机/对端画像 + 项目预算）。
   * 由调用方用 `collectPreflightContext` 取好传入；缺省 ⇒ 不预检（保持旧行为，续拆路不阻断）。
   * `subtasks` 不在此给——预检对象一律由**模板**现场派生（本批要判的正是这份模板，含未建满的余量）。
   */
  preflight?: PreflightContext;
}

export interface PlanSubtasksResult {
  /** 实际建出的行数（**报数只许用这个**，不许用 `template.length`） */
  created: number;
  /** 模板声明的行数 */
  planned: number;
  childIds: string[];
  /** 其中无前置、可立即执行的个数 */
  noDepCount: number;
  /** 未建满的真因（深度闸/广度闸/事务回滚）；建满则为 null */
  refusal: string | null;
  /**
   * 因**会成环**而被丢掉的兄弟依赖边数（zx_20261018_3 批二）。
   * A→B、B→A 这类互锁：后加的那条边被丢（A→B 留下则 B 先跑），本任务仍是有效 DAG。
   * 0 表示模板里的依赖边全部落库（含向后引用）。
   */
  droppedDeps: number;
  /** 被丢的边**点名**（如 `「B」的前置「A」`）——文案由 `droppedDepsNotice` 一处拼。 */
  droppedDepNotes: string[];
  /** 引擎推断出的前置边（模型未声明）——如实回传，不冒充模型声明。 */
  inferredDeps: InferredDep[];
  /** zx_20261107_1 B5：预检结论（未预检时为 `null`）；非 `ok` 时 `created===0` 且 `refusal` 即其理由。 */
  preflight: DispatchPreflightRecord | null;
  /** zx_20261125_1 批1：按内容自动配岗的条数。 */
  autoMatched: number;
  /** zx_20261125_1 批1：逐子匹配证据（`index` 为模板 1 基序号）——只列**自动匹配成功**的，不替未匹配项编数。 */
  positionMatches: Array<{ index: number; positionId: string; name: string; score: number; matched: string[] }>;
}

/** savepoint 名——事务边界只此一处（拆解落行要么全成、要么零残留）。 */
const PLAN_SAVEPOINT = 'plan_subtasks';

/**
 * 模板 → `wa_tasks` 行。**只负责把行写对**，"什么时候该拆"不在这里。
 *
 * zx_20261018_3 批二（管子·度量衡 / 康德·自律）——**先备齐 id，再解析依赖**：
 *   · 旧实现逐个 push id 后立刻 `resolveIndexDeps`，于是模板第 1 个写"依赖第 3 个"（向后引用）
 *     时 `childIds.length` 还不够 3 ⇒ 被当成越界序号**静默丢弃**。模型/模板天然会先写前置准备项、
 *     再写后续项，向后引用并不罕见 ⇒ "模板说依赖"与"库里真依赖"两件事分家。
 *   · 现在按**能建出的行数**（深度/广度闸预判后）一次备齐 id，序号映射在完整数组上做 ⇒ 向后引用
 *     落到真实 id。
 *   · **兄弟环**（A→B ∧ B→A）在写库前按边逐条检：加一条边若会让已有依赖链回到自己，则**丢这条边**
 *     （`droppedDeps` 计数，调用方如实点出），不让环落库成"两边互等、永不执行"的互锁行。
 *   · 整个落行段在 **savepoint** 内：中途任何失败一律回滚（`created=0`，零残留），不留半批。
 *
 * 三件守卫**全部复用既有真源**（不新造第二套尺）：
 *  - 深度：`MAX_TASK_DEPTH`（`task-accounting.ts`）
 *  - 广度：`countActiveChildren` + `childBreadthRefusalFor`（同一处；只数**在途**子任务）
 *  - 自环：`resolveIndexDeps` 的 `selfId` 形参——模型把某子任务的前置写成**它自己**时丢弃。
 *
 * ⚠ 广度预判必须在生成 id 之前（否则"已备 id 但建不出"的 id 会参与依赖解析 ⇒ 悬空前置）。
 */
/** zx_20261127_4 B2：本地日期戳 `YYYYMMDD`（拆解命名与"今天"同源；不取 UTC，与用户看到的日历一致）。 */
export function localDateStamp(d: Date = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

/** 一次"路径被占用 ⇒ 改名"的事实（写进父任务 `context_json.decompose_path_renamed`）。 */
export interface PathRename { from: string; to: string }

/**
 * zx_20261127_4 B2-b「闸」：**落行前查路径占用**。
 *
 * 病根（真标本 `5816c0c7` → 子任务 `9a15ffa4`）：拆解器给子任务分配的产出路径
 * `plans/improve/zx_20261126_1.md` **在仓库里已经存在**（上一轮「更·源·签·验」的实施计划），
 * 而 `planOutputsOfBatch` 只比较**兄弟之间**是否同产出，从不看盘上已有什么 ⇒ 子任务照写，
 * 225 行的历史文档被整篇换成分号报告。
 *
 * 口径（只做最小的那次改名，不猜模型意图）：
 *   · 只认文本里**显式点名的 `plans/*.md|txt`**（宽匹配，与 `planOutputsOfBatch` 同一族正则）；
 *   · 盘上已存在 ⇒ 改名：`zx_YYYYMMDD_N.md` 形 ⇒ 换到**当天日期**并顺延到该日最大序号 +1；
 *     其它文档 ⇒ 追加 `-2`/`-3` 直到空位；
 *   · 描述与判据里的旧路径**同步替换**（否则判据还指着被改掉的名字，收口必红）。
 * 纯 IO 可注入：`exists` / `listNames` 缺省走真实文件系统，受控回归可给假实现。
 */
export function renameOccupiedOutputs<T extends { title: string; description: string; acceptance_criteria?: string }>(
  t: T,
  opts: RenameOccupiedOpts,
): { template: T; renames: PathRename[] } {
  const r = renameOccupiedOutputsBatch([t], opts);
  return { template: r.templates[0]!, renames: r.renames[0]?.renames ?? [] };
}

export interface RenameOccupiedOpts {
  workingDir: string;
  today: string;
  exists?: (abs: string) => boolean;
  listNames?: (dir: string) => string[];
}

const OCCUPIED_PATH_REFS = (t: { title: string; description: string; acceptance_criteria?: string }): string[] =>
  uniq([...`${t.title}\n${t.description}\n${t.acceptance_criteria ?? ''}`.matchAll(PLAN_PATH_ANY_RE)]
    .map((m) => normalizeOutputPath(m[1] ?? '')));

/**
 * zx_20261127_4 B2-b（**整批版**，2026-11-27 当日回归修复）：把"盘上已被占用的产出路径"改名，
 * 且**同批内彼此避让**。
 *
 * 病根（真标本 `56224de3` 树）：旧实现逐子任务调用、计数器只看盘上有没有 ⇒ 四个子任务原本各写
 * `zx_…_1..4.md`（都被历史轮次占用），被**全部改到同一个** `zx_…_5.md`——四个子任务并发写一份文件，
 * 其中两个当场撞上覆盖闸，一个用 `edit_file` 追加进了别人的正文。
 *
 * 避让集 = **盘上已存在** ∪ **本批其它子任务请求但盘上不存在的名字** ∪ **本批已分配出去的改名结果**。
 * 这样"本来就该写同一份文件"的子任务（多个模板请求同一个空闲名）**保持同名**，交由
 * `inferSubtaskDeps` 的 `same_output` 串行；而"各写各的"的子任务一定拿到互不相同的名字。
 */
export function renameOccupiedOutputsBatch<T extends { title: string; description: string; acceptance_criteria?: string }>(
  templates: readonly T[],
  opts: RenameOccupiedOpts,
): { templates: T[]; renames: Array<{ index: number; renames: PathRename[] }> } {
  const workingDir = String(opts.workingDir ?? '').trim();
  if (!workingDir || templates.length === 0) return { templates: [...templates], renames: [] };
  const exists = opts.exists ?? ((abs: string): boolean => { try { return fs.existsSync(abs); } catch { return false; } });
  const listNames = opts.listNames ?? ((dir: string): string[] => { try { return fs.readdirSync(dir); } catch { return []; } });
  const absOf = (rel: string): string => (path.isAbsolute(rel) ? rel : path.join(workingDir, rel));
  const relOf = (abs: string): string => {
    const r = path.isAbsolute(abs) ? (path.relative(workingDir, abs) || abs) : abs;
    return r.replace(/\\/g, '/');
  };
  // zx_20261206_4 S1「同号」：同一 `zx_YYYYMMDD_N` stem 的终稿（`_N.md`）与中间稿（`_N/**`）
  //   必须**一起**改名。旧实现只看盘上已存在的 `plans/*.md`；最终稿 `_1.md` 被占 ⇒ 改成 `_2.md`，
  //   而当时还不存在的 `_1/research.md` 等中间稿路径没被改 ⇒ 同一轮方案被拆成 `_1/` + `_2.md`。
  //   这里先按 stem 分组：终稿或目录任一被占 ⇒ 整组顺延到同一个新 N；再跑原有的逐文件避让。
  const stemGroups = new Map<string, { dir: string; stem: string; occupied: boolean }>();
  for (const refs of templates.map(OCCUPIED_PATH_REFS)) {
    for (const ref of refs) {
      const abs = absOf(ref);
      const m = /^(.*\/)(zx_\d{8}_\d+)(?=\.md$|\/)/.exec(abs);
      if (!m) continue;
      const dir = m[1]!;
      const stem = m[2]!;
      const key = dir + stem;
      let g = stemGroups.get(key);
      if (!g) { g = { dir, stem, occupied: false }; stemGroups.set(key, g); }
      if (exists(abs) || exists(path.join(dir, `${stem}.md`)) || exists(path.join(dir, stem))) g.occupied = true;
    }
  }
  const requestedStems = new Set([...stemGroups.values()].map((g) => path.join(g.dir, g.stem)));
  const allocatedStems = new Set<string>();
  const stemMap = new Map<string, string>();
  const todayStemRe = new RegExp(`^zx_${opts.today}_(\\d+)(?:\\.md)?$`);
  for (const g of stemGroups.values()) {
    if (!g.occupied) continue;
    const oldStemAbs = path.join(g.dir, g.stem);
    let maxN = 0;
    for (const n of listNames(g.dir)) { const mm = todayStemRe.exec(n); if (mm) maxN = Math.max(maxN, Number(mm[1])); }
    let n = maxN + 1;
    const freeStem = (x: string): boolean =>
      !exists(x) && !exists(`${x}.md`) && !requestedStems.has(x) && !allocatedStems.has(x);
    let cand = path.join(g.dir, `zx_${opts.today}_${n}`);
    while (!freeStem(cand)) { n++; cand = path.join(g.dir, `zx_${opts.today}_${n}`); }
    allocatedStems.add(cand);
    stemMap.set(oldStemAbs, cand);
  }
  const stemRenames: Array<{ index: number; renames: PathRename[] }> = [];
  const workTemplates = templates.map((t, i) => {
    const myRefs = OCCUPIED_PATH_REFS(t);
    const list: PathRename[] = [];
    const replStem = (s: string | undefined): string => {
      let out = String(s ?? '');
      for (const [oldAbs, newAbs] of stemMap) {
        const oldBase = path.basename(oldAbs);
        if (!out.includes(oldBase)) continue;
        out = out.split(oldBase).join(path.basename(newAbs));
      }
      return out;
    };
    // 改名账逐**引用**记（终稿 `_N.md` 与中间稿 `_N/**` 各一条），保住旧 `from/to` 必须是完整文件路径的形状。
    for (const ref of myRefs) {
      const abs = absOf(ref);
      for (const [oldAbs, newAbs] of stemMap) {
        if (!abs.startsWith(oldAbs + '.md') && !abs.startsWith(oldAbs + '/')) continue;
        list.push({ from: relOf(abs), to: relOf(abs.replace(oldAbs, newAbs)) });
      }
    }
    if (list.length > 0) stemRenames.push({ index: i + 1, renames: list });
    const d = replStem(t.description);
    const a = t.acceptance_criteria !== undefined ? replStem(t.acceptance_criteria) : undefined;
    if (d === t.description && a === t.acceptance_criteria) return t;
    return { ...t, description: d, ...(a !== undefined ? { acceptance_criteria: a } : {}) };
  });
  const allRefs = workTemplates.map(OCCUPIED_PATH_REFS);
  // 本批请求、且盘上还不存在的名字：改名时必须绕开（否则会把两个子任务挤到同一个新名字上）。
  const requestedFree = new Set<string>();
  for (const refs of allRefs) for (const r of refs) { const a = absOf(r); if (!exists(a)) requestedFree.add(a); }
  const used = new Set<string>();
  /**
   * **同一个原路径 ⇒ 同一个新名字**（跨子任务一致）。
   *
   * 病根（真标本 `2bc104a4` 树，2026-11-27 当日第二次实测）：改名"各自为政"时，兄弟 A 的产出
   * `_1.md` 被改成 `_6`，而汇总任务里"基于 `_1.md`"这句**引用**被改成 `_9` —— 汇总去读 `_9`，
   * 那份文件不存在、也没人会创建它。同一份文件在同一批里必须只有一个新名字。
   */
  const map = new Map<string, string>();
  workTemplates.forEach((_, i) => {
    for (const ref of allRefs[i]!) {
      const abs = absOf(ref);
      if (!exists(abs)) { used.add(abs); continue; }
      if (map.has(abs)) continue; // 同一原路径复用首次分配的改名
      const nextAbs = nextFreePath(abs, opts.today, (x) => exists(x) || requestedFree.has(x) || used.has(x), listNames);
      used.add(nextAbs);
      map.set(abs, nextAbs);
    }
  });
  const esc = (x: string): string => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const out: T[] = [];
  const renames: Array<{ index: number; renames: PathRename[] }> = [];
  workTemplates.forEach((t, i) => {
    // 逐模板收集要替换的映射：**含全路径** 或 **含裸文件名** 两种写法都算（真标本里汇总只写裸名）。
    const text = `${t.title}\n${t.description}\n${t.acceptance_criteria ?? ''}`;
    const list: PathRename[] = [];
    for (const [abs, nextAbs] of map) {
      const from = relOf(abs);
      const to = relOf(nextAbs);
      const bare = path.basename(from);
      if (!text.includes(from) && !text.includes(bare)) continue;
      if (!list.some((x) => x.from === from)) list.push({ from, to });
    }
    if (list.length === 0) { out.push(t); return; }
    /**
     * 替换**两种写法**：全路径（`plans/improve/x.md`）与**裸文件名**（`x.md`）。
     * 真标本里汇总任务写的是「基于 `_1.md`、`_2.md`、`_3.md`」——只有第一个带目录前缀；
     * 只替全路径会留下指向**历史轮次**的裸文件名，汇总就会去读上一轮的文档。
     */
    const repl = (s: string | undefined): string => {
      let r2 = String(s ?? '');
      for (const x of list) {
        r2 = r2.split(x.from).join(x.to);
        const fb = path.basename(x.from);
        const tb = path.basename(x.to);
        if (fb !== tb) r2 = r2.replace(new RegExp(`(?<![/\\w-])${esc(fb)}`, 'g'), tb);
      }
      return r2;
    };
    out.push({
      ...t,
      description: repl(t.description),
      ...(t.acceptance_criteria !== undefined ? { acceptance_criteria: repl(t.acceptance_criteria) } : {}),
    });
    renames.push({ index: i + 1, renames: list });
  });
  // 把 stem 级改名与逐文件改名合并（同一模板两条都命中时并列给出）。
  const merged = new Map<number, PathRename[]>();
  for (const r of stemRenames) merged.set(r.index, [...(merged.get(r.index) ?? []), ...r.renames]);
  for (const r of renames) merged.set(r.index, [...(merged.get(r.index) ?? []), ...r.renames]);
  return { templates: out, renames: [...merged.entries()].map(([index, list]) => ({ index, renames: list })) };
}

/** 被占用的绝对路径 ⇒ 一个空位（`zx_YYYYMMDD_N` 走当日编号；其它走 `-2`/`-3` 后缀）。 */
function nextFreePath(
  abs: string,
  today: string,
  exists: (abs: string) => boolean,
  listNames: (dir: string) => string[],
): string {
  const dir = path.dirname(abs);
  const base = path.basename(abs);
  const m = /^zx_(\d{8})_(\d+)\.md$/.exec(base);
  if (m) {
    const re = new RegExp(`^zx_${today}_(\\d+)\\.md$`);
    let maxN = 0;
    for (const n of listNames(dir)) {
      const mm = re.exec(n);
      if (mm) maxN = Math.max(maxN, Number(mm[1]));
    }
    let n = maxN + 1;
    let cand = path.join(dir, `zx_${today}_${n}.md`);
    while (exists(cand)) { n++; cand = path.join(dir, `zx_${today}_${n}.md`); }
    return cand;
  }
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let i = 2;
  let cand = path.join(dir, `${stem}-${i}${ext}`);
  while (exists(cand)) { i++; cand = path.join(dir, `${stem}-${i}${ext}`); }
  return cand;
}

export function planSubtasksFromTemplate(db: AccountingDb, opts: PlanSubtasksOptions): PlanSubtasksResult {
  // zx_20261127_4 B2-b（回归修复，2026-11-27 当日发现）：**先按整批改名，再推断依赖**。
  //   原实现逐子任务改名、且计数器不看同批已分配的名单 ⇒ 四个原本各不相同的目标名
  //   （`zx_…_1..4.md` 都被历史轮次占用）被**全部改成同一个** `zx_…_5.md`，
  //   于是四个子任务并发写同一份文件（真标本 `56224de3` 树：两个子任务当场撞上覆盖闸）。
  //   现在：整批一次算完、改名目标避开「盘上已存在 ∪ 本批其它子任务请求的名字」；
  //   改完再跑 `inferSubtaskDeps`，让"确实同写一份文件"的子任务按 `same_output` 串行。
  const pathsWorkingDir = (() => {
    try { return readProjectWorkingDir(db, opts.projectId); } catch { return ''; }
  })();
  const occupancy = renameOccupiedOutputsBatch(opts.template, { workingDir: pathsWorkingDir, today: localDateStamp() });
  const pathRenames = occupancy.renames;
  // zx_20261021_4 批一: 先补「模型没说但不许并行」的边，再走既有的序号解析/环检测（同一把尺，不另起一套）。
  const inferred = inferSubtaskDeps(occupancy.templates);
  const template = inferred.templates;
  const planned = template.length;
  const childDepth = opts.depth + 1;
  /**
   * zx_20261115_1 M6（真标本：跨机 E2E 首次跑到自动拆解）：
   * **父任务"不可交互"必须传给子任务**。父任务由外部终端/对端派来（`no_interaction=true`），
   * 拆出来的小孩却按"可交互"跑 ⇒ 一旦命中路径审批/提问就停在 `paused`，而远端根本没有人能批，
   * 整条链就此卡死（真机上观察到的就是子任务 `pause_reason=awaiting_input`）。
   * 只读一次父行；读不到 ⇒ false（**不因读不到而误抑制**）。
   */
  let parentCtx: Record<string, unknown> = {};
  try {
    const prow = db.prepare('SELECT context_json, position_id FROM wa_tasks WHERE id = ?').get(opts.parentTaskId) as
      | { context_json?: string | null; position_id?: string | null }
      | undefined;
    parentCtx = JSON.parse(prow?.context_json || '{}') as Record<string, unknown>;
  } catch { parentCtx = {}; }
  // zx_20261120_3 M1：父岗位停用/未绑定 ⇒ none（不“带病继承”）；来源随子任务落库。
  const derivedPosition = resolveDispatchPosition(db, { projectId: opts.projectId, parentTaskId: opts.parentTaskId });
  const empty = { created: 0, planned, childIds: [] as string[], noDepCount: 0, droppedDeps: 0, droppedDepNotes: [] as string[], inferredDeps: inferred.inferred, preflight: null as DispatchPreflightRecord | null, autoMatched: 0, positionMatches: [] as Array<{ index: number; positionId: string; name: string; score: number; matched: string[] }> };
  if (childDepth > MAX_TASK_DEPTH) {
    return { ...empty, refusal: `子任务嵌套深度 ${childDepth} 超过上限 ${MAX_TASK_DEPTH}（父任务已在第 ${opts.depth} 层）` };
  }
  // zx_20261115_2 M1：中继派单的任务树另有**相对深度 / 总任务数 / 总时窗**三道界——
  //   与全局 MAX_TASK_DEPTH 是两把尺（后者管所有任务，前者只管派来的活），判据只在 relay-tree 一处。
  const treeRefusal = relayTreeRefusal(db, parentCtx, childDepth);
  if (treeRefusal) return { ...empty, refusal: treeRefusal };
  const active = countActiveChildren(db, opts.parentTaskId);
  const creatable = Math.min(planned, Math.max(0, MAX_CHILD_BREADTH - active));
  if (creatable === 0) {
    return { ...empty, refusal: childBreadthRefusalFor(active) };
  }

  // ① 先备齐 id（只备**真能建出**的行数）——向后引用因此能映射到真实 id。
  const childIds: string[] = Array.from({ length: creatable }, () => randomUUID());
  // ② 依赖解析 + 兄弟环检测（依赖边方向：child → dep；成环 = dep 沿已接纳的边能回到 child）。
  const depsById: string[] = [];
  const accepted: number[][] = Array.from({ length: creatable }, () => []);
  const reaches = (start: number, target: number): boolean => {
    const stack = [start];
    const seen = new Set<number>();
    while (stack.length > 0) {
      const cur = stack.pop() as number;
      if (cur === target) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const nx of accepted[cur]!) stack.push(nx);
    }
    return false;
  };
  let droppedDeps = 0;
  const droppedDepNotes: string[] = [];
  let noDepCount = 0;
  const externalKnown = new Set<string>();
  for (let i = 0; i < creatable; i++) {
    const selfId = childIds[i]!;
    const kept: string[] = [];
    const addDep = (depId: string): void => {
      if (!depId || depId === selfId || kept.includes(depId)) return;
      const d = childIds.indexOf(depId);
      if (d < 0) {
        // zx_20261023_2 批四：批外前置（前一批已建出的行）——保留为真实 id。
        //   ⚠ 只认**在册**的行：若库里没有这个 id，写进 depends_on 就成了"永远等一个不存在的行"，
        //   任务永不启动。宁少一条边（如实丢），不造悬空前置。
        if (!externalKnown.has(depId)) {
          const exists = db.prepare('SELECT 1 AS x FROM wa_tasks WHERE id = ?').get(depId) !== undefined;
          if (!exists) return;
          externalKnown.add(depId);
        }
        kept.push(depId);
        return;
      }
      if (reaches(d, i)) {
        droppedDeps++;
        droppedDepNotes.push(`「${template[i]!.title}」的前置「${template[d]!.title}」`);
        return;
      }
      accepted[i]!.push(d);
      kept.push(depId);
    };
    for (const depId of parseDepIds(resolveIndexDeps(template[i]!.dependsOn, childIds, selfId))) addDep(depId);
    for (const depId of opts.extraDepIds?.[i] ?? []) addDep(depId);
    depsById.push(kept.join(','));
    if (!kept.length) noDepCount++;
  }

  // ③ 预检（zx_20261107_1 B5）：能力/预算/节点可用三关，**在落行之前**判——不过即零残留。
  //   对象一律取**整份模板**（含本批建不下的余量）：余量将来由续拆路落库，此刻就该一次判清。
  //   依赖环不在此判：上面已按边丢掉成环边（更强且可自动化解的行为，旧断言钉着，不改成整批拒绝）。
  let preflightRecord: DispatchPreflightRecord | null = null;
  if (opts.preflight) {
    const pre = runPreflight({
      ...opts.preflight,
      subtasks: template.map((t, i) => ({ index: i + 1, title: t.title, requirements: requirementsForTemplate(t) })),
    });
    if (pre.verdict !== 'ok') {
      return { ...empty, droppedDeps, droppedDepNotes, refusal: pre.reason ?? '拆解预检未通过', preflight: toPreflightRecord(pre) };
    }
    preflightRecord = toPreflightRecord(pre);
  }

  // ④ 单事务落行：要么全成，要么零残留。
  // zx_20261125_1 批1：拆解时逐子按内容匹配岗位——高置信才覆盖父/默认；低置信逐字回旧行为。
  const autoMatchOn = (() => {
    try { return readBoolSetting(db, 'position.auto_match_on'); } catch { return true; }
  })();
  const positionMatches: Array<{ index: number; positionId: string; name: string; score: number; matched: string[] }> = [];
  // zx_20261125_2 B4「界」：项目验收事实读一次，逐子任务跑预检；只写提示，不改验收原文。
  const acceptanceFacts = readAcceptanceFacts(db, opts.projectId);
  db.prepare(`SAVEPOINT ${PLAN_SAVEPOINT}`).run();
  try {
    for (let i = 0; i < creatable; i++) {
      // 改已在函数开头**按整批**做完（见 `renameOccupiedOutputsBatch`）；此处直接用最终模板。
      const t = template[i]!;
      const requirements = requirementsForTemplate(t);
      const accPre = acceptancePreflight({ acceptance: t.acceptance_criteria || '', facts: acceptanceFacts });
      const accPreCtx = accPre.level === 'warn'
        ? { acceptance_preflight: { ...accPre, acceptance: t.acceptance_criteria || '', checkedAt: new Date().toISOString() } }
        : {};
      // zx_20261127_10 DSP-1 第三步：**建议与采纳分离**，统一走 `resolveDispatchPosition`。
      //   `position.auto_match_on` 关 ⇒ 不算建议（逐字回旧行为）；
      //   `position.auto_apply_top` 关（**缺省**）⇒ 只写建议面，`position_id` 仍是继承/默认岗位。
      const resolvedPos = autoMatchOn
        ? resolveDispatchPosition(db, {
            projectId: opts.projectId,
            parentTaskId: opts.parentTaskId,
            text: `${t.title} ${t.description}`,
          })
        : derivedPosition;
      const childPosition = resolvedPos;
      if (resolvedPos.applied && resolvedPos.suggested) {
        positionMatches.push({ index: i + 1, positionId: resolvedPos.suggested.positionId, name: resolvedPos.suggested.name, score: resolvedPos.suggested.score, matched: resolvedPos.suggested.matched });
      }
      // zx_20261127_10 DSP-7：**子岗 ≠ 父岗**是有规矩的常态，不是异常——
      //   以子任务自身文本为准（上面已按 title+description 派生），不一致**不阻断**，
      //   但要在账上留下"与父不同"的证据（`parent_diff` + 父岗 id），供复盘。
      // zx_20261128_2 B4：`auto_apply_top` 缺省关时 `positionId` 仍继承父岗 ⇒ 旧写法下 `parent_diff` 恒 false，
      //   DSP-7 在默认配置里等于不存在。现分两态：
      //     · `parent_diff`：**建议**与父岗不同（含待采纳）——默认就能落账；
      //     · `parent_diff_applied`：实际岗位已与父岗不同（采纳/开闸后为 true）。
      const actualParentDiff = !!resolvedPos.positionId && !!derivedPosition.positionId && resolvedPos.positionId !== derivedPosition.positionId;
      const suggestedParentDiff = !!resolvedPos.suggested && !!derivedPosition.positionId && resolvedPos.suggested.positionId !== derivedPosition.positionId;
      const parentDiff = actualParentDiff || suggestedParentDiff;
      const parentDiffCtx = parentDiff
        ? {
            parent_diff: true,
            parent_position_id: derivedPosition.positionId,
            parent_diff_applied: actualParentDiff,
            ...(suggestedParentDiff && !actualParentDiff ? { parent_suggested_position_id: resolvedPos.suggested!.positionId } : {}),
          }
        : {};
      const positionMatchCtx = resolvedPos.suggested
        ? {
            position_match: {
              ...parentDiffCtx,
              ...(resolvedPos.applied ? {} : {
                applied: false,
                suggested: resolvedPos.suggested.positionId,
                // DSP-3：有建议但没采纳，也要写「为什么」——否则界面只能说"未采纳"却说不出原因。
                ...(resolvedPos.fallback ? { reason: resolvedPos.fallback.reason } : {}),
              }),
              source: resolvedPos.suggested.from === 'form' ? 'form_fallback' : 'keyword',
              score: resolvedPos.suggested.score,
              matched: resolvedPos.suggested.matched.slice(0, 5),
              // zx_20261128_2 B2：DSP-2 判据②——可靠性随任务账落库，事后可复盘「为什么是它」。
              ...(resolvedPos.suggested.reliability ? { reliability: resolvedPos.suggested.reliability } : {}),
            },
          }
        // DSP-3「落因由」：**没采纳就写为什么**——回落父岗位/项目默认也要留下可读的一句。
        : resolvedPos.fallback
          ? { position_match: { ...parentDiffCtx, source: resolvedPos.fallback.source, reason: resolvedPos.fallback.reason } }
          : (parentDiff ? { position_match: { ...parentDiffCtx, source: 'parent' } } : {});
      const ctx = withAcceptanceSource({
        // zx_20261130_5 S1：与 create_task/spawn_subagent 同一继承口——父确有 scheme_ref 才复制，
        //   不再只继承约束键（此前自动拆解子任务在创建那一刻丢掉方案关联）。
        ...buildChildContext(parentCtx, childDepth),
        auto_decomposed: true,
        parent_task_id: opts.parentTaskId,
        // zx_20261016_3 M33-b: 目的因落进子任务 context（详情页读 `$.purpose` 显示）。
        //   ⚠ **有才写**：模板没带 purpose（GUI 模板路 / 内置模板 / 人手写的模板）时不写这个键——
        //   不编一个空串冒充"目的已标注"（缺键 ≠ 坏值）。
        ...(template[i]!.purpose ? { purpose: template[i]!.purpose } : {}),
        // zx_20261106_3 B1：外派需求随子任务落库（读不到/坏值 ⇒ 派发时规则派生，向后兼容）。
        // zx_20261107_1 B5：预检结论随需求一并落库（"凭什么说它能派"可当场核对）。
        dispatch_requirements: preflightRecord ? { ...requirements, preflight: preflightRecord } : requirements,
        // zx_20261115_1 M6：父任务不可交互 ⇒ 子任务同样不可交互。
        // zx_20261115_2 M2：再随树带上 node_archetype / dispatch_position / relay_tree（显式 contextExtra 仍可覆盖）。
        // zx_20261130_5 S1：约束与 scheme_ref 已由上面的 buildChildContext 一并带入，不在此重复。
        ...positionContextFields(childPosition),
        ...positionMatchCtx,
        ...accPreCtx,
        ...(opts.contextExtra ?? {}),
      }, t.acceptance_source);
      db.prepare(
        'INSERT INTO wa_tasks (id, project_id, title, description, status, priority, context_json, parent_task_id, source, acceptance_criteria, depends_on, position_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        childIds[i]!, opts.projectId, t.title, t.description,
        // zx_20260924_1 M3-a（J-6）：priority 这一格装的是**拆解序号**（模板序），不是紧要度——
        //   写 `decomposePriority(planned, i)`（3 个子任务 ⇒ 3/2/1），与 `ORDER BY priority DESC` 的两处读点
        //   （`task-scheduler.getReadyTasks` / `control.exit_plan_mode`）同一口径 ⇒ 模板第 1 个最先起跑。
        //   改前写裸 `i` ⇒ 同批无前置子任务里**最后一个反而最先起跑**。换算只此一处（勿在别处重写算式）。
        'pending', decomposePriority(planned, i), JSON.stringify(ctx), opts.parentTaskId, opts.source,
        t.acceptance_criteria || '', depsById[i]!, childPosition.positionId,
      );
      if (accPre.level === 'warn') {
        try {
          db.prepare(
            "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))",
          ).run(randomUUID(), childIds[i]!, `[验收预检] ${accPre.reason}`);
        } catch { /* 会话表缺失不阻断建子任务 */ }
      }
    }
    db.prepare(`RELEASE ${PLAN_SAVEPOINT}`).run();
  } catch (err) {
    try { db.prepare(`ROLLBACK TO ${PLAN_SAVEPOINT}`).run(); } catch { /* 回滚失败仍尝试释放 */ }
    try { db.prepare(`RELEASE ${PLAN_SAVEPOINT}`).run(); } catch { /* 无外层事务可释放 */ }
    return { ...empty, droppedDeps, droppedDepNotes, refusal: `建子任务事务失败，已回滚：${(err as Error).message}`, preflight: preflightRecord };
  }

  // zx_20261127_4 B2-b：改名事实记进父任务上下文（`json_set` 只补一格，不整份覆写兄弟键）+ 一行会话留痕。
  //   失败不阻断拆解：改名本身已经生效在子任务行上，这条只是"为什么不是模型给的那个名字"的底账。
  if (pathRenames.length > 0) {
    try {
      db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json,'{}'), '$.decompose_path_renamed', json(?)) WHERE id = ?")
        .run(JSON.stringify(pathRenames), opts.parentTaskId);
      const lines = pathRenames.map((r) => `「${template[r.index - 1]?.title ?? `#${r.index}`}」${r.renames.map((x) => `${x.from} → ${x.to}`).join('；')}`);
      db.prepare(
        "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))",
      ).run(randomUUID(), opts.parentTaskId, `[智能拆解] 产出路径与仓库既有文件重名，已改名避免覆盖：${lines.join(' / ')}`);
      logger.info({ parent: opts.parentTaskId.slice(0, 8), renamed: pathRenames.length }, '拆解产出路径与既有文件重名，已改名');
    } catch { /* 留痕失败不阻断 */ }
  }

  // 截断真因与 `childBreadthRefusal` 同一句（填满后 active = MAX_CHILD_BREADTH）。
  const refusal = creatable < planned ? childBreadthRefusalFor(MAX_CHILD_BREADTH) : null;
  return { created: childIds.length, planned, childIds, noDepCount, refusal, droppedDeps, droppedDepNotes, inferredDeps: inferred.inferred, preflight: preflightRecord, autoMatched: positionMatches.length, positionMatches };
}

/**
 * 「丢掉了几条会成环的前置边」这句人话——**唯一一份**（引擎/启动路与 IM 路同引）。
 * 无丢边返回空串（两只标本：该报的报、不该报的不报）。
 *
 * 逐条点名是哪一对（`「B」的前置「A」`）——只报个数等于没说"哪条被丢"，
 * 用户无从核对模板与库里的依赖是否还一致。
 */
export function droppedDepsNotice(notes: readonly string[]): string {
  if (notes.length === 0) return '';
  return `（模板中 ${notes.join('、')} 会构成互锁回路，已丢弃该边、未落库——相关子任务按可执行顺序启动）`;
}

// ==================== 历史拆解模式（三路共用一份取法） ====================

/**
 * zx_20261002 M6（「同一件事，才叫重复」）：`wa_projects.context_json.decomposition_patterns`
 * → 拆解 prompt 里那句「历史拆解模式参考」的**唯一取法与唯一写法**。
 *
 * 此前只有 IM 路会读它（`im-router.ts` 内联三行：SELECT → `Object.entries` → 拼串）；
 * 引擎路（`enter_plan_mode`）每次冷启动、不参考任何历史 ⇒ 同一项目里两路拆出来的粒度不一致。
 * 取法与拼串**各只此一处**，三路（引擎/IM/启动）同取。
 *
 * 读失败按"无历史模式"（不因读不到参考就整条拆解失败——同 IM 路旧口径）。
 */
export function loadDecompositionPatterns(db: BoolSettingDb, projectId: string | null | undefined): string | undefined {
  if (!projectId) return undefined;
  try {
    const proj = db.prepare('SELECT context_json FROM wa_projects WHERE id = ?').get(projectId) as
      | { context_json?: string | null }
      | undefined;
    const patterns = (JSON.parse(proj?.context_json || '{}') as {
      decomposition_patterns?: Record<string, number | { n?: number; avgQuality?: number | null }>;
    }).decomposition_patterns;
    if (!patterns || Object.keys(patterns).length === 0) return undefined;
    // zx_20261016_3 M32（质量分入闸·拆解侧）: 形状由裸数升级为 `{n, avgQuality}`（写侧 `jobs/index.ts`）；
    //   旧项目 `context_json` 里仍是裸数 ⇒ **两种形状都认**（裸数=只知粒度、不知质量，照旧不作注）。
    //   低分族（`avgQuality < 中带下沿`）如实加注「近期完成分偏低，仅供参考」——参考仍在，但不再与高分族同权。
    const parts: string[] = [];
    for (const [a, v] of Object.entries(patterns)) {
      const n = typeof v === 'number' ? v : v?.n;
      if (typeof n !== 'number') continue;
      const q = typeof v === 'number' ? undefined : (typeof v?.avgQuality === 'number' ? v.avgQuality : undefined);
      const lowNote = q !== undefined && q < QUALITY_BANDS.mid ? `（近期完成分偏低 ${q}，仅供参考）` : '';
      parts.push(`${a}类: 约${n}个子任务${lowNote}`);
    }
    if (parts.length === 0) return undefined;
    return parts.join('、');
  } catch {
    return undefined;
  }
}

/**
 * zx_20261012_2 批四（拆解随本相）: 从拆解依据文本里提取「里程碑提示」——
 * **只在目标文本点名了 `plans/` 下的 `.md` 方案文件时**才去读它。
 *
 * 为什么：目标说"按 plans/x.md 的 M1–M4 实施"时，拆解器此前**看不见**那些里程碑 ⇒ 拆出来的子任务
 * 不承接任何 M 号 ⇒ 里程碑板留下未承接项（`unclaimedMilestones` 恒非空）。本函数把该文件里的 M 号
 * 去重后交出，供提示词强制"一里程碑一子任务"。
 *
 * **有界且如实降级**：路径以**项目工作目录**解析（目标里的路径是工作区内相对路径；只有
 * `wa_projects.working_dir` 能定位它）；读失败 / 文件超 `MILESTONE_HINT_MAX_BYTES` 一律返回空串
 * （不因读不到参考就阻断拆解——与 `loadDecompositionPatterns` 同一条口径）。
 * 不足 2 个里程碑也返回空串（1 个不构成"按里程碑切片"的约束，且避免污染既有夹具的提示词）。
 * **不新造里程碑正则**：提取一律走 `milestoneRefsIn`（既有真源）。
 */
export const MILESTONE_HINT_MAX_BYTES = 256 * 1024;
/** 多份方案文档合计读取上限（主方案 + 分册；只用于提示词，不落库）。 */
export const MILESTONE_HINT_TOTAL_MAX_BYTES = 512 * 1024;

/**
 * 从**一段已读入的文本**里提取里程碑提示（纯函数，不碰磁盘）。
 * 与 `milestoneHintOf` 同一份逻辑；拆出来是为了让 `milestoneHintFromDocs`（scheme_ref 路）
 * 与文件路共用，不各写一套。
 */
function milestoneHintFromText(content: string): string {
  const refs = [...milestoneRefsIn(content)].sort();
  // zx_20261015_2 D3: 带上方案里写着的**名字**（`M0 口径与前置确认`），不是光一个编号——
  //   否则提示词约束不出真名，拆出的子任务名字对不上方案（见 `milestoneTitledRefsIn` 头注释）。
  //   取不到标题的号逐字回退为"仅号"（如实降级）——故 M 号版方案的交出**逐字不变**。
  const titled = milestoneTitledRefsIn(content);
  const ms = refs.map((m) => { const t = titled.get(m); return t ? `${m} ${t}` : m; });
  if (ms.length >= 2) return ms.join('、');
  // zx_20261116_3 M5「拆」：T/B 编号的排期（真标本：怡寿里方案 §10.3 `T01~T18`）——
  //   与 M 号同族的「表行/标题行」两形态；不足 2 条才回空（不拿 1 条冒充“按里程碑切片”）。
  // 优先 T（任务级单元）；T 不足 2 条再退 B（批次级）。B0/B2 这类批次号不该与 T 号混进同一份切片清单。
  const gather = (prefix: 'T' | 'B'): string[] =>
    [...new Set([...content.matchAll(new RegExp(String.raw`\b(${prefix}\d+(?:\.\d+)?)\b`, 'g'))].map((m) => m[1]!))].sort();
  const tRefs = gather('T');
  const unitRefs = tRefs.length >= 2 ? tRefs : gather('B');
  if (unitRefs.length >= 2) {
    const unitTitled = new Map<string, string>();
    for (const line of content.split('\n')) {
      // 两种表行：`| T01 标题 |`（M 号旧形）与 `| **T01** | 标题 |`（T 号常用形）。
      const row = /^\s*\|\s*\*{0,2}([TB]\d+(?:\.\d+)?)\*{0,2}\s*\|\s*([^|]+?)\s*\|/.exec(line)
        || /^\s*\|\s*\*{0,2}([TB]\d+(?:\.\d+)?)\*{0,2}\s+([^|]+?)\s*\|/.exec(line);
      if (row && !unitTitled.has(row[1]!)) unitTitled.set(row[1]!, row[2]!.trim());
      const head = /^\s*#{1,6}\s+([TB]\d+(?:\.\d+)?)\s+([^（(]+)/.exec(line);
      if (head && !unitTitled.has(head[1]!)) unitTitled.set(head[1]!, head[2]!.trim());
    }
    return unitRefs.map((u) => { const t = unitTitled.get(u); return t ? `${u} ${t}` : u; }).join('、');
  }
  return '';
}

/**
 * zx_20261130_4 S1「读方案」：从**已读到的多份文档文本**取里程碑提示。
 * 调用方负责读盘（`resolvePlanDocRows` + 有界读取）；本函数只做拼接与取号，纯函数可 rr。
 */
export function milestoneHintFromDocs(texts: readonly string[]): string {
  const parts: string[] = [];
  let total = 0;
  for (const t of texts) {
    if (!t) continue;
    const chunk = t.length > MILESTONE_HINT_MAX_BYTES ? t.slice(0, MILESTONE_HINT_MAX_BYTES) : t;
    if (total + chunk.length > MILESTONE_HINT_TOTAL_MAX_BYTES) break;
    parts.push(chunk);
    total += chunk.length;
  }
  return milestoneHintFromText(parts.join('\n\n'));
}

export function milestoneHintOf(db: BoolSettingDb, goal: string, projectId: string | null | undefined): string {
  // ① 目标文本里点名了 plans 下的方案路径吗？——**允许不写 `.md`**（真库描述常写目录名/去扩展名）。
  const m = /(?:^|[\s"'（(])((?:[\w.-]+\/)*plans\/[\w./-]+)(?=[\s"'）).,，。；;:：]|$)/.exec(goal);
  if (!m) return '';
  const rel = m[1] as string;
  try {
    // ② 以项目工作目录为根解析（取法与边界探测同一处：`readProjectWorkingDir`）
    const root = readProjectWorkingDir(db, projectId);
    const candidates = rel.toLowerCase().endsWith('.md') ? [rel] : [rel, `${rel}.md`];
    for (const candidate of candidates) {
      const abs = path.isAbsolute(candidate) ? candidate : path.join(root, candidate);
      try {
        const st = fs.statSync(abs);
        if (!st.isFile() || st.size > MILESTONE_HINT_MAX_BYTES) continue;
        return milestoneHintFromText(fs.readFileSync(abs, 'utf-8'));
      } catch { /* 试下一个候选 */ }
    }
    return '';
  } catch {
    return '';
  }
}

/** 板上里程碑行的最小形状（拆解过滤只需要号 + 状态）。 */
export interface DecomposeMilestoneBoardRow {
  milestone: string;
  status?: string | null;
}

/**
 * zx_20261203_5 S2「拆」：plan 级任务的里程碑 hint 过滤——**已完成/可选**的标签不再自动建子任务。
 *
 * 病根（2026-12-03 复盘）：`milestoneHintOf` 从整份方案取全部 S0–S5，其中 S0/S1 早已完成、
 * S5 标着「（可选）」；拆解器仍按「一里程碑一子任务」把它们建了一遍，用户要逐条归档。
 *
 * 只做三件事（纯函数，不读库）：
 *   ① 按 `、` 拆标签；前缀从**板上行 + 标签本身**推断（板上有 S 就认 S 号）；
 *   ② 命中板上 `status='done'` 的标签丢弃；
 *   ③ 标签含 `（可选）`/`(可选)`/`可选` 且**不是自身里程碑**的丢弃。
 * 过滤后不足 2 个标签 ⇒ `hint=''`（1 个不构成「按里程碑切片」的约束，逐字回旧行为）。
 * `skipped` 如实交出被丢弃的标签（调用方据此留痕，不静默）。
 */
export function filterDecomposeMilestoneHint(
  hint: string,
  board: readonly DecomposeMilestoneBoardRow[],
  own: string | null,
): { hint: string; skipped: string[] } {
  const raw = String(hint ?? '').trim();
  if (!raw) return { hint: '', skipped: [] };
  const labels = raw.split('、').map((s) => s.trim()).filter(Boolean);
  const prefixes = new Set<string>([...milestonePrefixOf(board.map((b) => b.milestone))]);
  for (const label of labels) for (const p of milestonePrefixOf([label])) prefixes.add(p);
  const allowed = [...prefixes];
  const done = new Set(board.filter((b) => b.status === 'done').map((b) => b.milestone));
  const kept: string[] = [];
  const skipped: string[] = [];
  for (const label of labels) {
    const ms = milestoneOwnLabel(label, allowed);
    if (ms && done.has(ms)) { skipped.push(label); continue; }
    const optional = /（可选）|\(可选\)|可选/.test(label);
    if (optional && (!ms || ms !== own)) { skipped.push(label); continue; }
    kept.push(label);
  }
  return { hint: kept.length >= 2 ? kept.join('、') : '', skipped };
}

/**
 * zx_20261013_2 批三（空性·缘起 / 道德经「知不知上」）：拆不完时**如实说**——且要说成**人听得懂的样子**。
 *
 * 此前两路**都报数**，但皆是「槽位满了」的**拒绝口吻**：引擎路那段话**写给模型**（"此刻可走的路：①…②…③…"，
 * 是操作指引不是告知），IM 路只落一句「其余未建」——**死路**，没说"还能怎么补"。而创始人诉求是
 * "一里程碑一子任务"，他要知道的是"**哪些里程碑没拆、为什么、之后怎么办**"，不是"槽位已满"。
 *
 * 本函数把"没拆完"这一事实收成一句**给人看的话**（一处实现，引擎路/IM 路共用——不各写一份）：
 *   · **在册的**：规划几个、实建几个、余几个未建；
 *   · **未建的**：明写"**未建、亦未自动排期**——须由人工补齐，或待前批完成、槽位释放后择机再拆"（不当死路）；
 *   · 若拆解时**点名过里程碑**（`milestoneHint`），把方案里的 M 号一并写上——数目才落得到具体的东西上（维特根斯坦：意义即用法）。
 *
 * ⚠ **只描述、不承诺**：本函数**不做**滚动拆解（那是择机的下一步，见方案 §2 批三 (a)）——故措辞**不得**写成
 *   "会自动续拆"（那是系统眼下**不保证**的事，正是本轮反复点名的"名实不符"）。`created >= planned` 一律返回空串
 *   （**建满不得误报**——承 `feedback_predicate_needs_both_sides_specimen`：两只标本，该报的报、不该报的不报）。
 */
export function shortfallNotice(
  planned: number,
  created: number,
  milestoneHint?: string,
  opts?: { deferred?: boolean },
): string {
  if (created >= planned) return '';
  const missing = planned - created;
  const labels = (milestoneHint || '').split('、').map((s) => s.trim()).filter(Boolean);
  const msNote = labels.length > 0 ? `本方案点名 ${labels.length} 个里程碑（${labels.join('、')}），` : '';
  // zx_20261023_2 批四：**只有余量真落了库**才说"会自动续建"（`deferred` 由调用方按事实传）。
  //   缺省仍逐字是旧文案——不许对没登记的东西做承诺（名实相符）。
  // zx_20261028_1 M3（维特根斯坦·意义即用法）：触发条件如实写成"全部在途子任务定局"，
  //   并**补上它失效的那一格**——子任务若全部卡住，不会再有"定局"事件 ⇒ 续建不会发生。
  //   「已登记」「自动续建」两个词保留（既有判据按词识别），改的是**语义边界**。
  const tail = opts?.deferred
    ? `余下 ${missing} 个已登记：待全部在途子任务定局（完成/失败/归档/暂停）后**自动续建**；若它们卡住不动，续建不会发生，需人工处置。`
    : `余下 ${missing} 个本轮**未建、亦未自动排期**——须由人工补齐，或待前批完成、槽位释放后择机再拆。`;
  return `${msNote}本轮规划 ${planned} 个子任务、实建 ${created} 个，余 ${missing} 个未建`
    + '（触发原因为槽位上限闸，非拆解失败）。'
    + tail;
}

// ==================== 「到点即拆」的执行体（唯一一处） ====================

/**
 * 父任务已设的验收标准（读不到/为空 ⇒ 空串）。
 *
 * 只读 `acceptance_criteria` 一列——那是判卷的唯一事实源；不拿 `context_json` 里的历史副本
 * 冒充"父任务判据"（同一件事两处取值，正是本仓反复治过的病）。
 */
function readParentAcceptance(db: AccountingDb, taskId: string): string {
  try {
    const row = db.prepare('SELECT acceptance_criteria FROM wa_tasks WHERE id = ?').get(taskId) as
      | { acceptance_criteria?: string | null }
      | undefined;
    return String(row?.acceptance_criteria ?? '').trim();
  } catch {
    return '';
  }
}

/**
 * 项目工作目录的**唯一取法**（本文件内两处共用：`milestoneHintOf` 的路径解析、
 * `autoDecomposeForTask` 的版本控制边界探测）。**原样返回**（不 trim）：里程碑那一路历来如此，
 * 边界那一路自行 trim——两处语义各自保留，只把"查哪一列"收成一处。
 * 读不到 / 坏账 ⇒ 空串（两处都按"没有工作目录"如实降级，不阻断拆解）。
 */
function readProjectWorkingDir(db: BoolSettingDb, projectId: string | null | undefined): string {
  if (!projectId) return '';
  try {
    const row = db.prepare('SELECT working_dir FROM wa_projects WHERE id = ?').get(projectId) as
      | { working_dir?: string | null }
      | undefined;
    return String(row?.working_dir ?? '');
  } catch {
    return '';
  }
}

export interface AutoDecomposeOptions {
  db: AccountingDb;
  /** 待拆的**父**任务 id */
  taskId: string;
  projectId: string;
  /** 拆解依据文本（引擎路 = `goal_summary`；启动路 = 标题 + 描述） */
  goal: string;
  /** **父任务**当前深度（子任务深度 = 本值 + 1） */
  depth: number;
  /**
   * **惰性**取拆解依赖——门未全过时一次都不调用。
   *
   * 「开关关 ⇒ 逐字回旧行为」这条如实性要求**落在这里**：若改成提前 `await` 取依赖，
   * 开关关着也会多打一次"问模型端点"的 HTTP（既有判据 `fetches() === before` 随即失守）。
   */
  getDeps: () => Promise<DecomposeDeps>;
  /** 见 `loadDecompositionPatterns`；无历史模式则省略 */
  patterns?: string;
  /** 会话流那句 `[智能拆解] …` 的**来源词**（`计划模式`/`任务启动`）——各路口径不同，由调用方给 */
  label: string;
  /** 无前置者的启动时机说明（计划模式 = "退出计划模式后立即启动"；启动路 = "立即启动"） */
  noDepWhen: string;
  /** 追加进每个子任务 `context_json` 的自有键（IM 路带 channel/externalUser；引擎/启动路无） */
  contextExtra?: Record<string, unknown>;
}

export interface AutoDecomposeResult {
  created: number;
  planned: number;
  noDepCount: number;
  /** 本次**实建**子任务的 id（模板序）——`enter_plan_mode` 据此把 id 如实交给模型，
   *  让它能**原地**补契约，而不是归档后重建（zx_20261022_2 批四）。 */
  childIds: string[];
  refusal: string | null;
  /** 引擎推断出的前置边（模型未声明）——由各路如实记入父任务 `context_json.decompose_inferred_deps`。 */
  inferredDeps: InferredDep[];
  /** zx_20261106_1 M3：实建子任务里，判据为派生 / 未设的条数（计划模式回话与 `[智能拆解]` 行据此说实情）。 */
  derivedAcceptance: number;
  missingAcceptance: number;
}

/**
 * zx_20261021_4 批一：把推断的前置边记进父任务上下文——**三路共用这一处**（引擎路/启动路/IM 路）。
 *
 * 用 `json_set` 只补一个键，**不整份覆写** `context_json`（整份覆写会静默抹掉兄弟键——本仓已有
 * 三次同形的教训）。无推断 ⇒ 不写（不落空数组冒充"引擎看过"）。
 * 调用位置纪律：必须压在各路自己的 `context_json` 覆写**之后**，否则被那份快照写回冲掉。
 */
export function recordInferredDeps(db: AccountingDb, taskId: string, inferred: readonly InferredDep[]): void {
  if (inferred.length === 0) return;
  try {
    db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json,'{}'), '$.decompose_inferred_deps', json(?)), updated_at = datetime('now') WHERE id = ?")
      .run(JSON.stringify(inferred), taskId);
  } catch { /* 留痕失败不阻断拆解 */ }
}

// ─────────────────────────────────────────────────────────────────────────────
// zx_20261023_2 批四：**滚动续拆**——槽位满了不等于规划作废。

/** 一条"本轮没建、已登记待建"的子任务。`index` 是**原模板 1-based 序号**（不重编号）。 */
export interface DeferredItem {
  index: number;
  title: string;
  description: string;
  acceptance_criteria: string;
  purpose?: string;
  /** 原模板序号（可能指向已建出的行，也可能指向本批其它待建项） */
  dependsOn?: number[];
  /** zx_20261106_1 M3：判据来源随余量一起留下——续建时照旧归因（派生/模型写的不因跨批而丢失）。 */
  acceptance_source?: AcceptanceSource;
}

/** 父任务 `context_json.decomposition_deferred` 的形状。 */
export interface DeferredState {
  planned: number;
  created: number;
  /** 原模板序号 → 已建出的真实任务 id（续拆时把跨批依赖解析成 id） */
  createdRefs: Array<{ index: number; title: string; id: string }>;
  remaining: DeferredItem[];
}

/** 读父任务的待建余量；没有/坏账返回 null。 */
export function deferredStateOf(db: AccountingDb, taskId: string): DeferredState | null {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
    const st = (JSON.parse(row?.context_json || '{}') as { decomposition_deferred?: DeferredState }).decomposition_deferred;
    if (!st || !Array.isArray(st.remaining) || !Array.isArray(st.createdRefs)) return null;
    return st;
  } catch {
    return null;
  }
}

/**
 * 写/清待建余量。**只用 `json_set`/`json_remove` 单键**——整份覆写 `context_json` 会静默抹掉兄弟键
 * （本仓已三次同形教训）。余量为空 ⇒ 删键，不留一个空壳冒充"还有待办"。
 */
function writeDeferredState(db: AccountingDb, taskId: string, state: DeferredState | null): void {
  try {
    if (!state || state.remaining.length === 0) {
      db.prepare("UPDATE wa_tasks SET context_json = json_remove(COALESCE(context_json,'{}'), '$.decomposition_deferred'), updated_at = datetime('now') WHERE id = ?").run(taskId);
      return;
    }
    db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json,'{}'), '$.decomposition_deferred', json(?)), updated_at = datetime('now') WHERE id = ?")
      .run(JSON.stringify(state), taskId);
  } catch { /* 留痕失败不阻断：本批已建出的行照常执行 */ }
}

// ─────────────────────────────────────────────────────────────────────────────
// zx_20261028_1 M2：**拆解占位**——闸门与落标记之间隔着一个 `await`，两条派发只要同时越过闸③
// 就必然各拆一遍（真实标本：一次 GUI 重试，两条 `[智能拆解] 任务启动`、两套同名子任务）。
// 占位键 `$.auto_decompose_claim`：先到者写时刻、后到者读到时未过期即退让；进程半途被杀则
// 15 分钟后视为残留可重占（有界代价：宁可 15 分钟后可重试，也不让一次崩溃永久锁死拆解）。

export const AUTO_DECOMPOSE_CLAIM_TTL_MS = 15 * 60_000;

/**
 * 抢占拆解权。`true` = 本方可以拆；`false` = 别人正在拆（或任务不存在/坏账）。
 * 旧值超过 TTL ⇒ 视为崩溃残留，允许覆盖（仍走 CAS：带着旧值做条件更新，输者得 0 行）。
 */
export function claimAutoDecompose(db: AccountingDb, taskId: string, nowIso?: string): boolean {
  const nowMs = Date.parse(nowIso ?? new Date().toISOString());
  const stamp = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
  let old: string | null = null;
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
    if (!row) return false;
    const v = (JSON.parse(row.context_json || '{}') as { auto_decompose_claim?: unknown }).auto_decompose_claim;
    if (typeof v === 'string' && v) old = v;
  } catch { return false; }
  if (old) {
    const t = Date.parse(old);
    if (Number.isFinite(t) && Date.parse(stamp) - t < AUTO_DECOMPOSE_CLAIM_TTL_MS) return false;
  }
  try {
    const res = old
      ? db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json,'{}'), '$.auto_decompose_claim', json_quote(?)), updated_at = datetime('now') WHERE id = ? AND json_extract(context_json, '$.auto_decompose_claim') = ?")
        .run(stamp, taskId, old)
      : db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json,'{}'), '$.auto_decompose_claim', json_quote(?)), updated_at = datetime('now') WHERE id = ? AND json_extract(context_json, '$.auto_decompose_claim') IS NULL")
        .run(stamp, taskId);
    return res.changes === 1;
  } catch { return false; }
}

/** 释放拆解权（成功与失败都调）。失败也不阻断——残留由 TTL 兜底。 */
export function releaseAutoDecomposeClaim(db: AccountingDb, taskId: string): void {
  try {
    db.prepare("UPDATE wa_tasks SET context_json = json_remove(COALESCE(context_json,'{}'), '$.auto_decompose_claim') WHERE id = ?").run(taskId);
  } catch { /* TTL 兜底 */ }
}

/**
 * zx_20261028_1 M3「同」：同名不重造。
 *
 * 真实标本：余量账里写着 `{index:3,title:'验证修复结果'}`，而同名子任务**早已存在**——
 * 续拆一触发就会建出第三个同名行（D3）。判据按**规范化标题**（空白折叠）对既有子任务比，
 * 命中即视为"这一个已经在了"，只把序号映射到既有 id，不建新行。
 *
 * `archived` 不参与：归档 = 放弃；同名的新活允许重开，不并入已放弃的行。
 */
export function normalizeSubtaskTitle(title: string): string {
  return (title || '').replace(/\s+/g, ' ').trim();
}

/** 父任务名下**未归档**子任务的 标题(规范化) → id；同名的取最早一行（`created_at` 升序）。 */
export function existingChildTitles(db: AccountingDb, parentTaskId: string): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const rows = db.prepare(
      "SELECT id, title FROM wa_tasks WHERE parent_task_id = ? AND status != 'archived' ORDER BY created_at ASC",
    ).all(parentTaskId) as Array<{ id: string; title: string | null }>;
    for (const r of rows) {
      const key = normalizeSubtaskTitle(r.title || '');
      if (key && !out.has(key)) out.set(key, r.id);
    }
  } catch { /* 读不到就不去重（保持旧行为，不阻断续拆） */ }
  return out;
}

export interface CreateDeferredResult {
  created: number;
  /** 续拆后仍待建的条数 */
  remaining: number;
}

/**
 * 槽位释放后**续建**上一轮没建成的子任务（zx_20261023_2 批四）。
 *
 * 触发点：`checkParentTaskAfterChildDone` 在"已无在途子"且无失败子时，**先续拆、再唤醒父**——
 * 续出新的 pending 子任务就继续跑；一条都续不出才把父唤醒收口。
 *
 * 依赖还原：`remaining[].dependsOn` 存的是**原模板序号**。
 *   · 指向本批 remaining 的 ⇒ 换算成本批 1-based 序号（走既有 `resolveIndexDeps`）；
 *   · 指向 `createdRefs`（前一批已建出的行）的 ⇒ 解析成真实 id 经 `extraDepIds` 并入。
 *
 * 父已终态 ⇒ 一律不造子（"了结了"的事不再派生）。
 */
export function createDeferredSubtasks(
  db: AccountingDb,
  opts: { parentTaskId: string; projectId: string },
): CreateDeferredResult {
  const { parentTaskId, projectId } = opts;
  const state = deferredStateOf(db, parentTaskId);
  if (!state || state.remaining.length === 0) return { created: 0, remaining: 0 };
  const row = db.prepare('SELECT status, context_json FROM wa_tasks WHERE id = ?').get(parentTaskId) as
    { status?: string; context_json?: string | null } | undefined;
  if (!row || isTerminalStatusLike(row.status)) return { created: 0, remaining: state.remaining.length };

  let depth = 0;
  try { depth = Number((JSON.parse(row.context_json || '{}') as { depth?: unknown }).depth) || 0; } catch { /* 坏账按顶层 */ }

  // zx_20261028_1 M3：先把 `remaining` 按规范化标题对一遍既有子任务——命中即"已经在"，
  //   不建行，只把这个原序号映射到既有 id（依赖边因此仍解析得到真实前置）。
  const remaining = state.remaining;
  const existing = existingChildTitles(db, parentTaskId);
  const merged: DeferredItem[] = remaining.filter((it) => existing.has(normalizeSubtaskTitle(it.title)));
  const remainingTodo = remaining.filter((it) => !existing.has(normalizeSubtaskTitle(it.title)));
  if (merged.length > 0 && remainingTodo.length === 0) {
    // 全是同名旧账：清空余量账（remaining 归零 ⇒ 父按既有路径被唤醒，不再每轮重试）+ 留一行会话。
    writeDeferredState(db, parentTaskId, null);
    db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, ?, ?, ?)').run(
      randomUUID(), parentTaskId, 'system',
      `[续拆] 余下 ${merged.length} 个与既有子任务同名，已并入，不重复建`,
    );
    logger.info({ taskId: parentTaskId.slice(0, 8), merged: merged.length }, '续拆余量与既有子任务同名，已并入');
    return { created: 0, remaining: 0 };
  }

  const localOf = new Map<number, number>(); // 原序号 → 本批 1-based 序号（只含真要建的）
  remainingTodo.forEach((it, i) => localOf.set(it.index, i + 1));
  const idOf = new Map<number, string>(); // 原序号 → 真实 id（前批已建 + 本次并入的既有行）
  for (const ref of state.createdRefs) if (ref?.id) idOf.set(ref.index, ref.id);
  for (const it of merged) idOf.set(it.index, existing.get(normalizeSubtaskTitle(it.title))!);

  const templateExtra: string[][] = [];
  const template: DecompositionTemplate[] = remainingTodo.map((it) => {
    const numeric: number[] = [];
    const externalIds: string[] = [];
    for (const d of it.dependsOn ?? []) {
      const local = localOf.get(d);
      if (local) { numeric.push(local); continue; }
      const id = idOf.get(d);
      if (id) externalIds.push(id);
      // 既不在本批也不在已建册：这条边无处可指，丢弃（不造假前置）。
    }
    const t: DecompositionTemplate = {
      title: it.title,
      description: it.description,
      acceptance_criteria: it.acceptance_criteria,
      ...(it.purpose ? { purpose: it.purpose } : {}),
      ...(numeric.length ? { dependsOn: numeric } : {}),
      ...(it.acceptance_source ? { acceptance_source: it.acceptance_source } : {}),
    };
    templateExtra.push(externalIds);
    return t;
  });

  const r = planSubtasksFromTemplate(db, {
    parentTaskId, projectId, template, depth, source: 'auto-decompose-roll',
    extraDepIds: templateExtra,
  });
  if (r.created === 0) {
    // 不写会话行：同一情形会在每次子结束时复现，重复的 system 行只会刷屏（如实记日志即可）。
    logger.info({ taskId: parentTaskId.slice(0, 8), remaining: state.remaining.length, refusal: r.refusal }, '续拆未建出（槽位仍未释放）');
    return { created: 0, remaining: state.remaining.length };
  }

  const built = remainingTodo.slice(0, r.created);
  const nextRemaining = remainingTodo.slice(r.created);
  const nextState: DeferredState = {
    planned: state.planned,
    created: state.created + r.created,
    createdRefs: [
      ...state.createdRefs,
      // 本次并入的既有行也要进册：后续批次的依赖边可能指向它们（映射成真实 id 才有边可指）。
      ...merged.map((it) => ({ index: it.index, title: it.title, id: existing.get(normalizeSubtaskTitle(it.title))! })),
      ...built.map((it, k) => ({ index: it.index, title: it.title, id: r.childIds[k]! })),
    ],
    remaining: nextRemaining,
  };
  writeDeferredState(db, parentTaskId, nextState);

  db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, ?, ?, ?)').run(
    randomUUID(), parentTaskId, 'system',
    `[续拆] 槽位释放，本轮续建 ${r.created} 个子任务（状态 pending；${r.noDepCount} 个无前置，立即启动，其余待前置完成）`
    + (merged.length > 0 ? `\n（其中 ${merged.length} 个与既有子任务同名，已并入，不重复建。）` : '')
    + (nextRemaining.length > 0 ? `\n（仍未建：余 ${nextRemaining.length} 个已登记，待下一批槽位释放后继续续建。）` : '')
    + (r.refusal ? `\n（闸的真因：${r.refusal}）` : '')
    + droppedDepsNotice(r.droppedDepNotes),
  );
  logger.info({ taskId: parentTaskId.slice(0, 8), created: r.created, remaining: nextRemaining.length }, '滚动续拆已建子任务');
  return { created: r.created, remaining: nextRemaining.length };
}

/** 终态判断的本地薄封装——避免 `task-decompose` 为一个字符串比较多引一个模块。 */
function isTerminalStatusLike(status: string | undefined): boolean {
  return status === 'completed' || status === 'failed' || status === 'archived';
}

/**
 * zx_20261130_4 S1「读关联方案」：父任务若显式关联了方案任务（`scheme_ref.plan_task_id`），
 * 拆解时就该读那块板的方案文档——而不是只靠目标文本里有没有 `.md` 路径。
 * 读不到/坏 JSON ⇒ 空串（回落 `milestoneHintOf` 的路径解析，不阻断拆解）。
 */
function readSchemePlanTaskId(db: AccountingDb, taskId: string): string {
  try {
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as { context_json?: string | null } | undefined;
    const ctx = JSON.parse(String(row?.context_json ?? '{}')) as { scheme_ref?: { plan_task_id?: unknown } };
    const id = ctx.scheme_ref?.plan_task_id;
    return typeof id === 'string' ? id.trim() : '';
  } catch {
    return '';
  }
}

/** 读方案板上的里程碑行（号 + 状态）；读不到 / 无板 ⇒ 空数组（如实降级，不猜号段）。 */
function readBoardMilestones(db: AccountingDb, planTaskId: string): DecomposeMilestoneBoardRow[] {
  try {
    return db.prepare('SELECT milestone, status FROM wa_plan_milestones WHERE plan_task_id = ?').all(planTaskId) as DecomposeMilestoneBoardRow[];
  } catch {
    return [];
  }
}

/** 读方案任务的 doc 交付物（经 `resolvePlanDocRows`，与回填同一取文档口）；有界、读不到跳过。 */
function readPlanDocsText(db: AccountingDb, planTaskId: string): string[] {
  const out: string[] = [];
  let total = 0;
  for (const row of resolvePlanDocRows(db, planTaskId)) {
    const p = String(row.file_path ?? '').trim();
    if (!p) continue;
    try {
      const st = fs.statSync(p);
      if (!st.isFile() || st.size > MILESTONE_HINT_MAX_BYTES) continue;
      if (total + st.size > MILESTONE_HINT_TOTAL_MAX_BYTES) break;
      out.push(fs.readFileSync(p, 'utf-8'));
      total += st.size;
    } catch { /* 单份读不到不阻断 */ }
  }
  return out;
}

/**
 * zx_20261002 M5（「意义即用法」）：把"到点即拆"的**门 + 拆 + 落行 + 留痕**收成**一处实现**。
 *
 * 此前这四件事内联在 `enter_plan_mode` 工具里（`control.ts`）——**只有模型主动调这个工具**才会走到
 * ⇒ 真库 `auto_decomposed` 恒零行。现抽成本函数，两路共用同一份：
 *   ① 引擎路（`enter_plan_mode`，模型显式进入计划模式）；
 *   ② 启动路（`ai-task` 处理器，**到点即拆**，不依赖模型自觉）。
 *
 * 门（两道，皆既有真源）：
 *   - `engine.plan_auto_decompose` 开关（**缺省即开**）关 ⇒ 直接 null，逐字回旧行为；
 *   - `alreadyDecomposed`（在途子数 > 0）⇒ null，**不覆盖**模型/前序已经开始的规划。
 *
 * **失败即如实**：拆不出（模板 < 2）或一行都没建（`created === 0`，如深度/广度闸拒）⇒ 返回 null，
 * 由调用方按各路的旧行为继续（单任务照跑）——**绝不**为"让数字好看"而空建子任务。
 *
 * ⚠ 本函数**不写**父任务状态、**不写** `$.auto_decomposed` 标记：两者都随路而异
 *   （计划模式写 `planning` + 标记；启动路写 `paused` + 标记——且标记必须压在各自的
 *   `context_json` 覆写**之后**，否则被覆写冲掉）。
 */
export async function autoDecomposeForTask(opts: AutoDecomposeOptions): Promise<AutoDecomposeResult | null> {
  if (!readBoolSetting(opts.db, 'engine.plan_auto_decompose')) return null;
  if (alreadyDecomposed(opts.db, opts.taskId)) return null;
  try {
    // 里程碑提示：先看父任务显式关联的方案（scheme_ref），再回落目标文本里点名的方案文件；
    //   两路都读不到 ⇒ 空串（如实降级，不猜号段）。
    const planTaskId = readSchemePlanTaskId(opts.db, opts.taskId);
    const fromDocs = planTaskId ? milestoneHintFromDocs(readPlanDocsText(opts.db, planTaskId)) : '';
    const rawMilestoneHint = fromDocs || milestoneHintOf(opts.db, opts.goal, opts.projectId);
    // zx_20261203_5 S2「拆」：先判「本任务自己就是某枚里程碑的实施任务」——是则**不整案重拆**。
    //   号段前缀只从板上取（无板再从 hint 标签取；都没有则回落 M），引擎不猜。
    const board = planTaskId ? readBoardMilestones(opts.db, planTaskId) : [];
    const allowed = board.length > 0
      ? [...milestonePrefixOf(board.map((b) => b.milestone))]
      : [...milestonePrefixOf(rawMilestoneHint.split('、'))];
    const selfRow = opts.db.prepare('SELECT title, description FROM wa_tasks WHERE id = ?').get(opts.taskId) as
      { title?: string | null; description?: string | null } | undefined;
    const own = ownMilestoneOfTask(selfRow?.title, selfRow?.description, allowed);
    if (own) {
      // 真标本 S4 `222771ab`：用户只建了 S4，旧路按整份方案建出 S0–S5 再复核一遍。
      //   里程碑任务要做子步骤时由模型显式 `create_task`，不再由引擎整案重拆。
      opts.db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, ?, ?, ?)').run(
        randomUUID(), opts.taskId, 'system',
        `[智能拆解] 里程碑实施任务（${own}）不再自动整案拆解。`,
      );
      logger.info({ taskId: opts.taskId.slice(0, 8), own }, '里程碑实施任务不自动整案拆解');
      return null;
    }
    // plan 级任务：板上已完成的里程碑与「可选」项不再自动建子任务（有跳过就如实留痕）。
    const filtered = filterDecomposeMilestoneHint(rawMilestoneHint, board, own);
    const milestoneHint = filtered.hint;
    if (filtered.skipped.length > 0) {
      const doneSkipped = filtered.skipped.filter((label) => {
        const ms = milestoneOwnLabel(label, allowed);
        return !!ms && board.some((b) => b.milestone === ms && b.status === 'done');
      });
      const optionalSkipped = filtered.skipped.filter((label) => !doneSkipped.includes(label));
      const notes: string[] = [];
      if (doneSkipped.length > 0) notes.push(`已跳过板上已完成：${doneSkipped.join('、')}`);
      if (optionalSkipped.length > 0) notes.push(`可选未自动建：${optionalSkipped.join('、')}`);
      logger.info({ taskId: opts.taskId.slice(0, 8), skipped: filtered.skipped.length }, `[智能拆解] ${notes.join('；')}`);
    }
    // 拆解依赖**惰性**取：自身里程碑在上一段已返回 ⇒ 此处分母为 0 时一次都不问模型端点。
    const deps = await opts.getDeps();
    // zx_20261106_1 M3：父任务已设的判据传给拆解器——子任务判据须能支撑它；缺口时也作为派生来源。
    const parentAcceptance = readParentAcceptance(opts.db, opts.taskId);
    // zx_20261109_1 G9（判据读项目真身）：按**内容**判——解析出须知就注入；
    //   zx_20261111_1：`status` 已改为"最近一次尝试的结局"，失败重跑时旧 `brief` 仍可用，
    //   故这里不再看 `status`（否则一次失败会让拆解静默丢掉已有认知）。
    let projectBriefText = '';
    try {
      // `AccountingDb` 的 `run` 返回值比 `BriefDb` 宽（只读口，不改宽全局类型）。
      const stored = loadProjectBrief(opts.db as unknown as Parameters<typeof loadProjectBrief>[0], opts.projectId);
      if (stored?.brief) {
        projectBriefText = renderProjectBrief(stored.brief, stored.generatedAt || stored.updatedAt);
      }
    } catch { /* 读须知失败不阻断拆解 */ }
    // zx_20261118_2 M4「拆」：把"哪目录真受 git 管理"的**实测事实**交给拆解器——
    //   否则它会许下「提交包含 backend/ 修复代码与方案文件变更」这类执行环境上永远无法满足的判据
    //   （S3 真标本 `a7fbd7e0`：项目根不是仓、plans/ 不在任何仓内 ⇒ 4 次 awaiting_input、45 分）。
    //   工作目录取项目行：本函数的两路调用方（引擎 `enter_plan_mode` / 启动路 `tryAutoDecomposeAtStart`）
    //   都只传 `projectId`，不为此改签名；
    //   ⚠ IM 路（`im-router.ts` 直调 `decomposeTask`）**不在本批**——它另有一条呼叫面，待后续轮接入；
    //   读不到 ⇒ 空串 ⇒ 边界段不注入（提示词逐字回到旧版，既有夹具不受影响）。
    const boundaryFacts = collectRepoBoundary(readProjectWorkingDir(opts.db, opts.projectId));
    if (boundaryFacts.probeError) {
      logger.warn({ projectId: opts.projectId, err: boundaryFacts.probeError }, '版本控制边界探测不完整（提示词按已探到的事实注入）');
    }
    const repoBoundaryText = formatRepoBoundary(boundaryFacts);
    const acceptanceFactsText = formatAcceptanceFactsForPrompt(readAcceptanceFacts(opts.db, opts.projectId));
    const template = await decomposeTask(opts.goal, {
      deps,
      ...(opts.patterns ? { patterns: opts.patterns } : {}),
      ...(milestoneHint ? { milestoneHint } : {}),
      ...(parentAcceptance ? { parentAcceptance } : {}),
      ...(projectBriefText ? { projectBriefText } : {}),
      ...(repoBoundaryText ? { repoBoundaryText } : {}),
      ...(acceptanceFactsText ? { acceptanceFactsText } : {}),
      // zx_20261018_3 批二: 真失败要留痕（会话行 0→1）——此前拆解失败**无声**，用户只看到"任务没拆"，
      //   无从分辨是"任务本来就简单"还是"模型端点不通"。回调只画"失败"这一格，正常空答不画。
      onFailure: (reason) => {
        opts.db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, ?, ?, ?)').run(
          randomUUID(), opts.taskId, 'system',
          // zx_20261028_1 M4：拆解失败同样说清怎么办（`fetch failed` ⇒ 先启 ANS）；非已知故障逐字不变。
          `[智能拆解] ${opts.label}：未能拆解（${describeExecutionError(reason)}），本任务按单任务执行。`,
        );
        // zx_20261201_2 B6：结构化因由落任务账（与会话行分开：GUI/审计可读，不靠解析文本）。
        try {
          opts.db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json,'{}'), '$.decompose_failed', json(?)), updated_at = datetime('now') WHERE id = ?")
            .run(JSON.stringify({ at: new Date().toISOString(), reason, attempts: /重试/.test(reason) ? 2 : 1 }), opts.taskId);
        } catch { /* 结构化因由 best-effort，不阻断单任务执行 */ }
      },
    });
    if (template.length < 2) return null;
    // zx_20261107_1 B5：落行前取预检环境（本机/对端画像 + 项目预算）。取不到 ⇒ 不预检（旧行为）。
    //   注意此处在**模板已拆出之后**才取：拆解本身没成功时不必为一个不会落行的模板多打一次节点台账。
    const preflight = await collectPreflightContext(opts.db, { projectId: opts.projectId });
    const r = planSubtasksFromTemplate(opts.db, {
      parentTaskId: opts.taskId, projectId: opts.projectId, template, depth: opts.depth, source: 'auto-decompose',
      ...(opts.contextExtra ? { contextExtra: opts.contextExtra } : {}),
      ...(preflight ? { preflight } : {}),
    });
    if (r.created === 0) {
      // zx_20261107_1 B5：预检不过要**说清为什么**（旧路只有静默返回 null）。
      //   "不落半成品"与"不说原因"是两件事——后者会让用户只看到"任务没拆"却无从下手。
      if (r.preflight && r.preflight.verdict !== 'ok') {
        opts.db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, ?, ?, ?)').run(
          randomUUID(), opts.taskId, 'system',
          `[智能拆解] ${opts.label}：拆解预检未通过（${r.preflight.reason ?? r.preflight.verdict}），未建子任务，本任务按单任务执行。`,
        );
        logger.info({ taskId: opts.taskId.slice(0, 8), verdict: r.preflight.verdict }, '拆解预检未通过，不落子任务');
      }
      return null;
    }
    // zx_20261106_1 M3：实建那几条的判据来源——回话要说实话（派生/未设各有几条）。
    const builtTemplate = template.slice(0, r.created);
    const derivedAcceptance = builtTemplate.filter((t) => t.acceptance_source === 'derived_parent' || t.acceptance_source === 'derived_generic').length;
    const missingAcceptance = builtTemplate.filter((t) => t.acceptance_source === 'missing').length;
    // zx_20261023_2 批四：没建满的余量**登记下来**（不是承诺，是账）。此后每个子任务终态、
    //   槽位释放时由 `createDeferredSubtasks` 续建——M2.5/M3 那种"永远没被创建"的饿死不再发生。
    let deferredPersisted = false;
    if (r.created < r.planned) {
      // zx_20261028_1 M3：已有**非空**余量账 ⇒ 不覆写——旧账才是"还没建的东西"的真账，
      //   用本轮的新模板盖掉它，等于把已登记待建项静默丢弃（标本里那条 `验证修复结果` 就是这么留下的）。
      const prior = deferredStateOf(opts.db, opts.taskId);
      if (prior && prior.remaining.length > 0) {
        deferredPersisted = true;
        logger.info({ taskId: opts.taskId.slice(0, 8), remaining: prior.remaining.length }, '既有未建余量账仍在，本轮不覆写');
      } else {
        // 用**推断后**的模板（与落库那批同形）：推断出的跨批前置边也要随余量一起带走。
        const inferredTemplates = inferSubtaskDeps(template).templates;
        const deferred: DeferredState = {
          planned: r.planned,
          created: r.created,
          createdRefs: inferredTemplates.slice(0, r.created).map((t, i) => ({ index: i + 1, title: t.title, id: r.childIds[i]! })),
          remaining: inferredTemplates.slice(r.created).map((t, i) => ({
            index: r.created + i + 1,
            title: t.title,
            description: t.description,
            acceptance_criteria: t.acceptance_criteria,
            ...(t.purpose ? { purpose: t.purpose } : {}),
            ...(t.dependsOn ? { dependsOn: [...t.dependsOn] } : {}),
            ...(t.acceptance_source ? { acceptance_source: t.acceptance_source } : {}),
          })),
        };
        writeDeferredState(opts.db, opts.taskId, deferred);
        deferredPersisted = deferred.remaining.length > 0;
      }
    }
    // zx_20261013_2 批三: 没拆满时**明说**（给人看的那句由 `shortfallNotice` 一处产出，不在本处另写）；
    //   紧跟一行「闸的真因」保留原有那句**面向模型**的操作指引（含"此刻可走的路"），信息不丢。
    const shortfall = shortfallNotice(r.planned, r.created, milestoneHint, deferredPersisted ? { deferred: true } : undefined);
    opts.db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, ?, ?, ?)').run(
      randomUUID(), opts.taskId, 'system',
      `[智能拆解] ${opts.label}：目标已自动拆分为${r.created}个子任务（状态 pending；${r.noDepCount} 个无前置，${opts.noDepWhen}，其余待前置完成）`
      + (shortfall ? `\n（未建满：${shortfall}）\n（闸的真因：${r.refusal ?? ''}）` : '')
      // zx_20261018_3 批二: 丢边也要**点名**（不静默——模板说依赖、库里没有，是最难查的一类"名实不符"）。
      + droppedDepsNotice(r.droppedDepNotes)
      // zx_20261106_1 M3：判据有派生/缺失时如实报数（都为零则整句不出现）。
      + acceptanceSourcesNotice(derivedAcceptance, missingAcceptance),
    );
    logger.info({ taskId: opts.taskId.slice(0, 8), created: r.created, planned: r.planned, label: opts.label }, '自动拆解已建子任务');
    return {
      created: r.created, planned: r.planned, noDepCount: r.noDepCount, childIds: r.childIds,
      refusal: r.refusal, inferredDeps: r.inferredDeps, derivedAcceptance, missingAcceptance,
    };
  } catch (e) {
    // 拆解失败**不阻断**：调用方按各路旧行为继续（这正是改前的全部行为）。
    logger.warn({ taskId: opts.taskId.slice(0, 8), err: (e as Error)?.message }, '自动拆解失败，按单任务执行');
    return null;
  }
}
