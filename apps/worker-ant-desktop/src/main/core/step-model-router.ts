/**
 * zx_20261209_1 S4「步级模型路由」——同任务内分步分级（事项二 · 调度侧）。
 *
 * 理论落点（方案 §二事项二 / §5 S4）：
 *   · 泰勒「用测量取代经验」——每步的模型选择与成本落账可回查，不靠感觉说省没省；
 *   · 毛泽东「集中优势兵力」——算力向难点集中：机械步（读文件/格式化/汇总）走 flash 级，
 *     难步（拆解/方案/编码/裁决）走 pro 级；孙子「以镒称铢」——预算不对称分配。
 *
 * 设计（方案 §5 S4，四条硬边界）：
 *   · **两档起步**：flash（轻算力）/ pro（强算力）。不预设三档以上（不为假设需求提前抽象）；
 *   · **独立模块**：不混入任务粒度选型——本模块不 import `model-selection.ts`、不碰 ANS 注册表；
 *     flash/pro 两档由接线处解析好注入进来，路由逻辑只做「哪一步走哪档」的决策；
 *   · **失败重试自动升档**：AI SDK 对同一 prompt 的再次 `doStream` 调用即「重试」（attempt ≥ 2）
 *     ⇒ 档位升到 `RETRY_UPGRADE[基档]`——映射表按构造单调（升档后恒 ≥ 原步档位），单测钉住；
 *   · **只路由不落账＝没做**：每步一条 `StepRouteRecord` 挂 `wa_tasks.context_json.step_models`
 *     （与 S3 的 `injection_slots` **同列同源**：同一 context_json 列、同一 json_set 纪律、不新建表），
 *     并以 `task.step_model` 事件进不可变事件流（`wa_event_log`，供事件流回查），收口再落一行汇总。
 *
 * 接入方式（`agent-executor.ts`，接入点最小化）：
 *   把主模型（`provider.chat(modelName)`）包成 `createStepRoutedModel(...)` 返回的 LanguageModel，
 *   再原位传给 `runLegacyStream` / `runSteppedBranch`。AI SDK 每步恰好调用一次 `doStream`
 *   （两分支同构：legacy 的 SDK 内部多步循环与 stepped 的外层逐步循环，每步都是一次模型调用），
 *   故在 doStream 处路由＝真正的步级路由；`run-stream-sdk.ts` / `exec-step.ts` 零改动。
 *
 * 机械/难步的判别（可复算、不猜语义）：
 *   看本步 prompt 里**最后一条带 tool-call 的 assistant 消息**——它的工具调用就是「刚做完的事」，
 *   决定下一步的难度倾向：刚做完的全是只读白名单工具（读文件/检索/汇总）⇒ 下一步大概率是
 *   机械续链（再读一层、汇总成文）⇒ flash；出现任何写/执行/编排工具，或全无工具史（首步＝拆解/方案）
 *   ⇒ 难步 ⇒ pro。fail-safe：判不出的都按难步（宁可贵，不可弱）。
 *
 * 边界（如实声明，不装看不见）：
 *   · ANS 侧计费（exec-step 的 billing/quality 上报）仍按**任务粒度**模型记——步级成本以本账
 *     `context_json.step_models` 为准（按档位价格另算），两本账口径不同、互不覆盖；
 *   · flash 档模型不可得（ANS 零命中/网络失败）⇒ 该步回落 pro 执行：`tier` 记实际执行的
 *     'pro'、`fellBack: true` 如实记，不编一个没发生的 flash；
 *   · 步没走到 finish（中止/看门狗掐断）⇒ 用量未知，**不入账**（不补 0——与
 *     `provider_usage_raw`「读不到字段就写 null、绝不补 0」同一条尺）；
 *   · 任务级重试（ai-task 重排队）沿用既有「本次重试不换模型」口径（zx_20260922_1 M4），本模块只管步级。
 */
import type { LanguageModel, LanguageModelV1CallOptions, LanguageModelV1Prompt, LanguageModelV1StreamPart } from 'ai';
import type Database from 'better-sqlite3';

// ── 两档起步：档位词表（真源在此，全仓只此一份）────────────────────────────────────────────

/** 档位：flash＝轻算力（机械步），pro＝强算力（难步）。**两档起步**，不预设三档以上。 */
export const STEP_TIERS = ['flash', 'pro'] as const;
export type StepTier = (typeof STEP_TIERS)[number];

/** 档位序（判单调用）：flash < pro。新增档位必须在此登记序值，否则重试升档的单调性无从判。 */
export const STEP_TIER_RANK: Readonly<Record<StepTier, number>> = { flash: 0, pro: 1 };

/**
 * 重试升档规则（**可机检常量**，方案 §5 S4 判据 2）：
 * 失败重试步的档位 = `RETRY_UPGRADE[原步档位]`。按构造单调——值恒 ≥ 键的序值
 * （flash → pro；pro → pro 封顶），故「重试档位不低于原步」不需要额外代码去保证，
 * 映射表本身就是证明（rr 单测对每个档位断言 `STEP_TIER_RANK[RETRY_UPGRADE[t]] >= STEP_TIER_RANK[t]`）。
 */
export const RETRY_UPGRADE: Readonly<Record<StepTier, StepTier>> = { flash: 'pro', pro: 'pro' };

// ── 机械步白名单：只读工具集（判「机械」的唯一依据；与 tools/readonly.ts 等的只读语义同源）────
/**
 * 只读工具（读文件/检索/汇总/内省）：上一步**全部**工具调用都落在这个集合里 ⇒ 下一步按机械步路由。
 * ⚠ fail-safe 缺省：不在集合里的工具（写/执行/编排/问询）一律按难步处理——宁可贵，不可弱。
 * ⚠ `bash`/`execute_command` **刻意不进**白名单：它能写文件、跑构建、提交 git——是「编码/裁决」的
 *   载体，不是机械步（同一把尺下宁可让真正的机械 bash 步多花一点，也不让写文件步溜进 flash）。
 */
export const MECHANICAL_TOOLS: ReadonlySet<string> = new Set<string>([
  // 只读文件/目录（tools/readonly.ts）
  'read_file', 'search_content', 'list_files', 'file_retrieval',
  // 媒体/文档读取（tools/media.ts）与句柄回读（tools/tool-output.ts）
  'view_image', 'read_document', 'retrieve_tool_output',
  // 项目/任务内省（tools/readonly.ts）
  'get_current_time', 'list_project_tasks', 'get_project_info', 'task_get', 'list_agents',
  'list_my_preferences',
  // 记忆只读内省（tools/memory.ts）
  'search_project_memory', 'list_intents', 'list_unknowns', 'list_negatives', 'list_skill_drafts',
  'search_knowledge_graph',
  // 资源只读（tools/resource.ts）
  'find_best_model', 'find_mcp_service', 'list_skills', 'search_web', 'read_web',
  // 浏览器/设备只读（tools/browser.ts / tools/device.ts）
  'browser_status', 'browser_read', 'browser_screenshot', 'list_devices', 'device_status',
]);

// ── 路由决策（纯函数）───────────────────────────────────────────────────────────────────────

export type StepRouteReason = 'hard_default' | 'mechanical' | 'retry_upgrade' | 'first_step';

export interface StepRouteInput {
  /** 本步是否机械步（接线处用 `classifyStepKind(prompt)` 判定后传入；rr 直跑真实现）。 */
  mechanical: boolean;
  /** 本步第几次模型调用：1＝首试；≥2＝SDK 层重试（同一 prompt 再次 doStream）。 */
  attempt: number;
}

export interface StepRouteDecision {
  /** 请求档位（flash/pro）。执行档位还要过「flash 不可得回落 pro」这道闸（在包装器里落）。 */
  tier: StepTier;
  /** 相对首试基档是否升了档（只有重试升档为 true）。 */
  upgraded: boolean;
  reason: StepRouteReason;
}

/**
 * 步级路由（纯函数，S4 的决策唯一真源）：
 *   · 首试：机械步 → flash；难步（含首步拆解/方案）→ pro（hard_default）；
 *   · 重试（attempt ≥ 2）：`RETRY_UPGRADE[基档]`——档位恒不低于原步（映射表单调，构造保证）。
 */
export function routeStepModel(input: StepRouteInput): StepRouteDecision {
  const base: StepTier = input.mechanical ? 'flash' : 'pro';
  if (Math.floor(Number(input.attempt) || 1) >= 2) {
    const upgradedTier = RETRY_UPGRADE[base];
    return { tier: upgradedTier, upgraded: upgradedTier !== base, reason: 'retry_upgrade' };
  }
  return input.mechanical
    ? { tier: 'flash', upgraded: false, reason: 'mechanical' }
    : { tier: 'pro', upgraded: false, reason: 'hard_default' };
}

// ── 步分类（从 prompt 结构判机械/难，可 rr 直跑）────────────────────────────────────────────

/** prompt 里的 tool-call 消息形状（结构最小面，不引 provider 包）。 */
interface PromptToolCallPart {
  type: 'tool-call';
  toolName?: unknown;
}

/**
 * 从本步 prompt 判「上一步刚做完的事」：
 *   · 找最后一条带 tool-call 的 assistant 消息——那些工具调用就是刚做完的动作；
 *   · 全部 ∈ `MECHANICAL_TOOLS` ⇒ mechanical（机械续链：flash）；
 *   · 出现任意白名单外工具 ⇒ hard（写/执行/编排：pro）；
 *   · 全无工具史 ⇒ 首步（拆解/方案起步）⇒ hard。
 */
export function classifyStepKind(prompt: LanguageModelV1Prompt): {
  mechanical: boolean;
  /** 判据信号（落日志可核）：工具名逗号串，或 'first_step'。 */
  signal: string;
} {
  if (!Array.isArray(prompt)) return { mechanical: false, signal: 'first_step' };
  for (let i = prompt.length - 1; i >= 0; i--) {
    const m = prompt[i] as { role?: unknown; content?: unknown } | undefined;
    if (!m || m.role !== 'assistant') continue;
    const parts = Array.isArray(m.content) ? (m.content as unknown[]) : [];
    const names = parts
      .filter((p): p is PromptToolCallPart => !!p && typeof p === 'object' && (p as PromptToolCallPart).type === 'tool-call')
      .map((p) => String(p.toolName ?? ''))
      .filter((n) => n.length > 0);
    if (names.length === 0) continue;
    const mechanical = names.every((n) => MECHANICAL_TOOLS.has(n));
    return { mechanical, signal: names.join(',') };
  }
  return { mechanical: false, signal: 'first_step' };
}

// ── 落账形状（与 S3 injection_slots 同列同源：挂 wa_tasks.context_json，不新建表）─────────────

/** 每步一条的落账记录（事件流 `task.step_model` 的 payload 与此处逐字同构）。 */
export interface StepRouteRecord {
  /** 本 run 内步号（1 起，每完成一步 +1；同一步的重试不占新步号，attempt 区分）。 */
  step: number;
  /** 本步第几次模型调用（1＝首试；≥2＝SDK 重试——重试档位按 `RETRY_UPGRADE` 升）。 */
  attempt: number;
  /** **实际执行**本步的档位（flash 无模型回落 pro 时如实记 'pro'，意图在 `reason` 里）。 */
  tier: StepTier;
  /** 实际执行本步的模型名（落账对得上账单，不写「请求了谁」）。 */
  model: string;
  /** 路由理由：hard_default / mechanical / retry_upgrade（fellBack 时意图与实行的差异看 fellBack）。 */
  reason: StepRouteReason;
  /** true ＝ 想走 flash 但 flash 档不可得，实际走了 pro。 */
  fellBack: boolean;
  /** 相对首试基档是否升了档（重试升档步为 true）。 */
  upgraded: boolean;
  /** 本步输入 token（finish part 给出才记；未走到 finish ⇒ null，不补 0）。 */
  promptTokens: number | null;
  /** 本步输出 token（同上）。 */
  completionTokens: number | null;
  /** 本步成本（CNY：`(pt/1000)×in + (ct/1000)×out` × `cnyFactor`；价格或用量缺 ⇒ null，不编数）。 */
  cost: number | null;
  /** 落账时刻（ISO）。 */
  at: string;
  /** run 标识（接线处补；续跑/重排队时区分是哪一次 run 的账）。 */
  runId?: string;
}

/** `context_json.step_models` 的整体形状（S3 同纪律：明细为真源，统计现算不入库，防双账分家）。 */
export interface StepModelsRecord {
  /** 最近一笔落账时刻（ISO）。 */
  at: string;
  /** flash 档模型名（null ＝ 本 run 未解析到 flash 档——回落可从这个字段核）。 */
  flashModel: string | null;
  /** 两档起步的档位数（落账可核，不必回读常量）。 */
  tiers: number;
  /** 每步一条（含重试的同步多条，attempt 区分）。 */
  steps: StepRouteRecord[];
}

/** 读 `context_json.step_models`（无记录 ⇒ `null`；不编空账——与 readInjectionSlotsRecord 同尺）。 */
export function readStepModelsRecord(db: Database.Database, taskId: string): StepModelsRecord | null {
  try {
    const row = db.prepare('SELECT json_extract(context_json, \'$.step_models\') AS rec FROM wa_tasks WHERE id = ?').get(taskId) as
      | { rec?: string | null }
      | undefined;
    if (!row?.rec) return null;
    const parsed = JSON.parse(String(row.rec)) as StepModelsRecord;
    return parsed && Array.isArray(parsed.steps) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 追加一步的落账（best-effort：账写失败不影响执行——记账是副产品，不是前置）。
 * 读-改-写回 `context_json.step_models`（json_set，与 writeInjectionSlotsRecord 同一把 json_set 纪律）；
 * 首笔时可带 `meta` 落 flash 档模型名与档位数（后续追加不改写头部，防双账分家）。
 */
export function appendStepModelRecord(
  db: Database.Database,
  taskId: string,
  rec: StepRouteRecord,
  meta?: { flashModel: string | null },
): void {
  try {
    const cur = readStepModelsRecord(db, taskId);
    const next: StepModelsRecord = cur
      ? { ...cur, at: rec.at, steps: [...cur.steps, rec] }
      : { at: rec.at, flashModel: meta?.flashModel ?? null, tiers: STEP_TIERS.length, steps: [rec] };
    db.prepare("UPDATE wa_tasks SET context_json = json_set(context_json, '$.step_models', json(?)) WHERE id = ?")
      .run(JSON.stringify(next), taskId);
  } catch {
    /* 账写失败不阻断执行 */
  }
}

/** 步成本（CNY）：用量或价格缺 ⇒ null（不编数）。round 到 6 位（与 legacyCostUsed 同尺）。 */
export function stepCostCny(
  usage: { promptTokens: number | null; completionTokens: number | null },
  price: { input: number | null; output: number | null },
  cnyFactorOf: (modelName: string) => number,
  modelName: string,
): number | null {
  const { promptTokens: pt, completionTokens: ct } = usage;
  if (pt === null || ct === null || price.input === null || price.output === null) return null;
  const usd = (pt / 1000) * price.input + (ct / 1000) * price.output;
  return Math.round(usd * cnyFactorOf(modelName) * 1_000_000) / 1_000_000;
}

// ── 既有账 SQL 复算（判据 4 的**查询命令本身**；S6 复算引用同一条 SQL，一处真源）─────────────
/**
 * 「同任务 ≥2 档模型」的任务占比：按**实际执行档位**（`tier`）计 distinct——
 * flash 档不可得而回落 pro 的步不虚增档位（fellBack 步 tier='pro'）。
 * 返回列：`tasks_with_steps`（有步级账的任务数）/ `tasks_multi_tier`（其中 ≥2 档的任务数）。
 * 占比 = tasks_multi_tier / tasks_with_steps（分母 0 时占比不可算，如实不报 0%）。
 */
export const STEP_MODELS_MULTI_TIER_SQL =
  "SELECT COUNT(*) AS tasks_with_steps, SUM(has_multi_tier) AS tasks_multi_tier FROM ("
  + "SELECT t.id, CASE WHEN (SELECT COUNT(DISTINCT json_extract(s.value, '$.tier'))"
  + " FROM json_each(json_extract(t.context_json, '$.step_models.steps')) s) >= 2 THEN 1 ELSE 0 END AS has_multi_tier"
  + " FROM wa_tasks t WHERE json_extract(t.context_json, '$.step_models.steps') IS NOT NULL)";

/**
 * 事件流查询（判据 3 的**查询命令本身**）：每步模型选择与成本在不可变事件日志里逐笔可查。
 * 用法：`aggregate_id` 换成任务 id。payload 与 `StepRouteRecord` 逐字同构。
 */
export const STEP_MODELS_EVENT_SQL =
  "SELECT event_type, json_extract(payload, '$.step') AS step, json_extract(payload, '$.attempt') AS attempt,"
  + " json_extract(payload, '$.tier') AS tier, json_extract(payload, '$.model') AS model,"
  + " json_extract(payload, '$.reason') AS reason, json_extract(payload, '$.cost') AS cost, occurred_at"
  + " FROM wa_event_log WHERE event_type = 'task.step_model' AND aggregate_id = ? ORDER BY id ASC";

// ── 收口行（与 roiBudgetCheckLine / injectionHitRateCheckLine 同列同源，落 finalize_checks）──
/**
 * 收口账的一行：步级模型分布（无步级记录 ⇒ `null` 不出行；不编「flash 0 / pro 0」）。
 * 形状：`[INFO] 步级模型：flash 2 / pro 5（模型 2 种；重试升档 1 步；步成本合计 ¥0.078900）`。
 * 步成本有未知价步 ⇒ 如实说「有步未知价」，不把 null 当 0 求和。
 */
export function stepModelCheckLine(db: Database.Database, taskId: string): string | null {
  const rec = readStepModelsRecord(db, taskId);
  if (!rec || rec.steps.length === 0) return null;
  const tiers: Record<StepTier, number> = { flash: 0, pro: 0 };
  const models = new Set<string>();
  let retryUpgrades = 0;
  let costSum: number | null = null;
  let costUnknown = false;
  for (const s of rec.steps) {
    tiers[s.tier] += 1;
    models.add(s.model);
    if (s.reason === 'retry_upgrade') retryUpgrades += 1;
    if (s.cost === null || !Number.isFinite(s.cost)) costUnknown = true;
    else costSum = (costSum ?? 0) + s.cost;
  }
  const costPart = costUnknown && costSum === null
    ? '步成本：有步未知价（不补 0）'
    : `步成本合计 ¥${(costSum ?? 0).toFixed(6)}${costUnknown ? '（另有未知价步未计入）' : ''}`;
  return `[INFO] 步级模型：flash ${tiers.flash} / pro ${tiers.pro}`
    + `（模型 ${models.size} 种；重试升档 ${retryUpgrades} 步；${costPart}）`;
}

// ── 包装器：步级路由的 LanguageModel（接线处唯一改动点）──────────────────────────────────────

export interface StepTierModelSpec {
  /** 该档 LanguageModel（flash 档不可得时传 null——包装器回落 pro）。 */
  model: LanguageModel | null;
  /** 模型名（落账用）。 */
  name: string | null;
  /** 价格（USD/1k，与既有 input_price_per_1k 同口径）；未知 ⇒ null（成本记 null，不编 0）。 */
  price: { input: number | null; output: number | null } | null;
}

export interface StepRoutedModelOpts {
  /** pro 档＝任务选定的主模型（接线处 `provider.chat(modelName)`），模型名必给（落账对得上账单）。 */
  pro: StepTierModelSpec & { model: LanguageModel; name: string };
  /** flash 档（ANS 解析的便宜档）；解析失败传 `{ model: null, name: null, price: null }`。 */
  flash: StepTierModelSpec;
  /** 汇率因子（注入既有 `cnyFactor`，本模块不自带汇率表）。 */
  cnyFactorOf?: (modelName: string) => number;
  /** 每步结算回调（接线处：落 context_json + 发 task.step_model 事件）。 */
  onDecision?: (rec: StepRouteRecord) => void;
  /**
   * zx_20261210_4 S1：**每次**模型调用的边界回调（接线处＝看门狗记账）。
   * 病根：默认 legacy 分支只在 run 开头记一次 `noteModelCallStart`，首包宽限（360s）对第 2 步起失效，
   *   后续步等首包 180s 即被 abort（真库 14 天 33/34 条 abort 落在 180s 档）。
   * 包装器的每个 `doStream`/`doGenerate` 就是一次真实模型调用，故在此记 start / 首分片 / end。
   */
  onCallStart?: () => void;
  onFirstChunk?: () => void;
  onCallEnd?: () => void;
  /** 时刻源（可注入，rr 定账用；缺省 ISO now）。 */
  now?: () => string;
}

export interface StepRoutedModelHandle {
  /** 交给 `runLegacyStream` / `runSteppedBranch` 的路由模型（原位替换 `provider.chat(modelName)`）。 */
  model: LanguageModel;
  /** 本 run 的步级账（内存侧镜像；持久账以 context_json.step_models 为准）。 */
  ledger: StepRouteRecord[];
  /** 复位 attempt/步号（同一 LanguageModel 复用于多次 run 时由接线处调用；本仓现状一 run 一实例，防御性保留）。 */
  reset: () => void;
}

/** 同一模型调用的签名：同签名再次 doStream ＝ SDK 层重试（attempt + 1）。 */
function stepSignature(prompt: LanguageModelV1Prompt): string {
  if (!Array.isArray(prompt)) return `n0:${String(prompt).slice(0, 64)}`;
  const roles = prompt.map((m) => String((m as { role?: unknown }).role ?? '?')).join(',');
  const last = prompt[prompt.length - 1] as { content?: unknown } | undefined;
  const lastLen = JSON.stringify(last?.content ?? '').length;
  const lastHead = JSON.stringify(last?.content ?? '').slice(0, 64);
  return `${prompt.length}|${roles}|${lastLen}|${lastHead}`;
}

function finiteOr(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * 把主模型包成步级路由模型。语义：
 *   · 每次 `doStream` ＝ 一步模型调用：先 `classifyStepKind` → `routeStepModel` 决策，再委派；
 *   · 同签名再次 doStream ＝ SDK 重试 ⇒ attempt+1 ⇒ 按重试规则升档（恒不低于原步）；
 *   · flash 请求但 flash 档无模型 ⇒ 落到 pro 执行，`fellBack: true`（tier 记实际执行的 'pro'）；
 *   · 透传 stream 分片，观测 `finish` 分片结算用量与成本 → `onDecision`（无 finish ＝ 未入账，不补 0）；
 *   · `doGenerate` 同一套路由（主链路不用它，仅为 LanguageModel 接口完整性而委派）。
 */
export function createStepRoutedModel(opts: StepRoutedModelOpts): StepRoutedModelHandle {
  const cnyFactorOf = opts.cnyFactorOf ?? (() => 1);
  const now = opts.now ?? (() => new Date().toISOString());
  const ledger: StepRouteRecord[] = [];
  let step = 0;
  let attempt = 0;
  let lastSig = '';

  /** 决策 + 选实际执行目标（含 flash 回落闸）。 */
  const decide = (prompt: LanguageModelV1Prompt, attemptNow: number): {
    tier: StepTier; target: LanguageModel; modelName: string;
    price: { input: number | null; output: number | null } | null;
    reason: StepRouteReason; fellBack: boolean; upgraded: boolean;
  } => {
    const kind = classifyStepKind(prompt);
    const decision = routeStepModel({ mechanical: kind.mechanical, attempt: attemptNow });
    const flashReady = opts.flash.model != null && opts.flash.name != null;
    if (decision.tier === 'flash' && flashReady) {
      return {
        tier: 'flash', target: opts.flash.model as LanguageModel, modelName: String(opts.flash.name),
        price: opts.flash.price, reason: decision.reason, fellBack: false, upgraded: decision.upgraded,
      };
    }
    return {
      tier: 'pro', target: opts.pro.model, modelName: opts.pro.name,
      price: opts.pro.price,
      reason: decision.reason, fellBack: decision.tier === 'flash', upgraded: decision.upgraded,
    };
  };

  const settle = (
    prompt: LanguageModelV1Prompt, attemptNow: number,
    usage: { promptTokens: number | null; completionTokens: number | null },
  ): StepRouteRecord => {
    // 结算时用「这笔调用当时的签名对应的尝试号」重放决策——与 doStream 时刻同一输入，同一决策（纯函数保证）。
    const d = decide(prompt, attemptNow);
    const rec: StepRouteRecord = {
      step, attempt: attemptNow, tier: d.tier, model: d.modelName, reason: d.reason,
      fellBack: d.fellBack, upgraded: d.upgraded,
      promptTokens: usage.promptTokens, completionTokens: usage.completionTokens,
      cost: stepCostCny(usage, d.price ?? { input: null, output: null }, cnyFactorOf, d.modelName),
      at: now(),
    };
    ledger.push(rec);
    try { opts.onDecision?.(rec); } catch { /* 落账回调失败不影响执行 */ }
    return rec;
  };

  const model: LanguageModel = {
    provider: 'worker-ant.step-model-router',
    modelId: `step-router(pro=${opts.pro.name ?? '?'};flash=${opts.flash.name ?? 'none'})`,
    specificationVersion: 'v1',
    // 结构化对象的生成模式透传 pro 档模型（路由只换档，不改对象生成语义）。
    defaultObjectGenerationMode: opts.pro.model.defaultObjectGenerationMode,
    doStream: async (options: LanguageModelV1CallOptions) => {
      const sig = stepSignature(options.prompt);
      // 同签名再次调用 ＝ SDK 对同一步的重试 ⇒ attempt+1；新签名 ＝ 新步（步号 +1，首试）。
      // ⚠ 状态在**决策时刻**推进（而非 settle）：doStream 抛错时 settle 不执行，
      //   SDK 的下次重试才能凭同签名对上「这一步的第 2 次尝试」——漏了这步，重试会被误判成新步。
      if (sig === lastSig && attempt >= 1) attempt += 1;
      else { step += 1; attempt = 1; }
      lastSig = sig;
      const attemptNow = attempt;
      const d = decide(options.prompt, attemptNow);
      // zx_20261210_4 S1：本步（本次模型调用）的首包窗口从这里重新起算。
      try { opts.onCallStart?.(); } catch { /* 记账失败不影响执行 */ }
      let res: Awaited<ReturnType<typeof d.target.doStream>>;
      try {
        res = await d.target.doStream(options);
      } catch (e) {
        try { opts.onCallEnd?.(); } catch { /* 记账失败不影响执行 */ }
        throw e;
      }
      let settled = false;
      let sawFirst = false;
      const stream = res.stream.pipeThrough(new TransformStream<LanguageModelV1StreamPart, LanguageModelV1StreamPart>({
        transform: (chunk, controller) => {
          if (!sawFirst) {
            sawFirst = true;
            try { opts.onFirstChunk?.(); } catch { /* 记账失败不影响流 */ }
          }
          controller.enqueue(chunk);
          if (!settled && chunk.type === 'finish') {
            settled = true;
            const u = (chunk as { usage?: { promptTokens?: unknown; completionTokens?: unknown } }).usage;
            settle(
              options.prompt, attemptNow,
              { promptTokens: finiteOr(u?.promptTokens), completionTokens: finiteOr(u?.completionTokens) },
            );
          }
        },
        flush: () => { try { opts.onCallEnd?.(); } catch { /* 记账失败不影响流 */ } },
      }));
      return { ...res, stream };
    },
    doGenerate: async (options: LanguageModelV1CallOptions) => {
      const sig = stepSignature(options.prompt);
      if (sig === lastSig && attempt >= 1) attempt += 1;
      else { step += 1; attempt = 1; }
      lastSig = sig;
      const attemptNow = attempt;
      const d = decide(options.prompt, attemptNow);
      try { opts.onCallStart?.(); } catch { /* 记账失败不影响执行 */ }
      try {
        const res = await d.target.doGenerate(options);
        try { opts.onFirstChunk?.(); } catch { /* 记账失败不影响执行 */ }
        const u = (res as { usage?: { promptTokens?: unknown; completionTokens?: unknown } }).usage;
        settle(
          options.prompt, attemptNow,
          { promptTokens: finiteOr(u?.promptTokens), completionTokens: finiteOr(u?.completionTokens) },
        );
        return res;
      } finally {
        try { opts.onCallEnd?.(); } catch { /* 记账失败不影响执行 */ }
      }
    },
  };

  return {
    model,
    ledger,
    reset: () => { step = 0; attempt = 0; lastSig = ''; ledger.length = 0; },
  };
}
