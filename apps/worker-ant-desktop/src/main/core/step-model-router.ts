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
 *     'pro'、`fellBack: true` 如实记，不编一个没发生的 flash；若 pro 模型本身即 flash 族
 *     （如 `deepseek-v4-flash`），实际执行仍是 flash 族 ⇒ `fellBack: false`（zx_20261214_3 B3 M2′）；
 *   · 步没走到 finish（中止/看门狗掐断）⇒ 用量未知，**不入账**（不补 0——与
 *     `provider_usage_raw`「读不到字段就写 null、绝不补 0」同一条尺）；
 *   · 任务级重试（ai-task 重排队）沿用既有「本次重试不换模型」口径（zx_20260922_1 M4），本模块只管步级。
 */
import type { LanguageModel, LanguageModelV1CallOptions, LanguageModelV1Prompt, LanguageModelV1StreamPart } from 'ai';
import { readingsFromProviderMetadata } from './provider-usage.js';
import { stepCostWithCache } from './model-cost.js';
import type Database from 'better-sqlite3';
import { isQuotaExhaustedError } from './exec-error.js';

/**
 * zx_20261217_3 B1（M-01/M-22）：AI SDK `streamText` 的最大重试次数——**唯一真源**。
 *   SDK 语义：首次调用 + 至多 `maxRetries` 次退避重试（共至多 1+N 次尝试）；
 *   文案/落账/升档说明均由此派生，不再手抄「至多 3 次」与实现背离（旧实现 4 次尝试/文案 3 次）。
 */
export const STREAM_MAX_RETRIES = 3;

// ── 两档起步：档位词表（真源在此，全仓只此一份）────────────────────────────────────────────

/** 档位：flash＝轻算力（机械步），pro＝强算力（难步）。**两档起步**，不预设三档以上。 */
export const STEP_TIERS = ['flash', 'pro'] as const;
export type StepTier = (typeof STEP_TIERS)[number];

/** 档位序（判单调用）：flash < pro。新增档位必须在此登记序值，否则重试升档的单调性无从判。 */
export const STEP_TIER_RANK: Readonly<Record<StepTier, number>> = { flash: 0, pro: 1 };

/**
 * zx_20261214_3 B3（M2′）：**模型名是否 flash 族**（纯函数，零依赖）。
 *
 * 病根（S_final 262 次调用）：任务主模型本身就是 `deepseek-v4-flash`、flash 槽 null ⇒ 每个机械步
 *   都走"flash 不可得回落 pro"分支，被记成 `fellBack=true`、收口行打印 `flash 0 / pro 262`；
 *   实际执行模型与计费都是 flash。这里按**名字分词**判族（不靠模型名包含子串——`flashlight` 不算），
 *   供回落判定与收口行统计使用：
 *   · `deepseek-v4-flash` / `gemini-2.5-flash` / `flash-lite` / `deepseek-flash:free` ⇒ true；
 *   · `deepseek-v4-pro` / `glm-5.3-pro` / `flashlight` / 空串 ⇒ false。
 */
export function isFlashModelName(name: unknown): boolean {
  const s = String(name ?? '').trim();
  if (!s) return false;
  return s.split(/[^A-Za-z0-9]+/).some((tok) => /^flash\d*$/i.test(tok));
}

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

export type StepRouteReason = 'hard_default' | 'mechanical' | 'retry_upgrade' | 'first_step' | 'sticky_keep' | 'flash_keep' | 'mechanical_downgrade';

/** zx_20261220_3 S2：降档 flash 所需连续机械步数（含当前步；先验 streak + 1）。 */
export const STICKY_DOWNGRADE_MIN_CONSECUTIVE_MECHANICAL = 2;

export interface StepRouteInput {
  /** 本步是否机械步（接线处用 `classifyStepKind(prompt)` 判定后传入；rr 直跑真实现）。 */
  mechanical: boolean;
  /** 本步第几次模型调用：1＝首试；≥2＝SDK 层重试（同一 prompt 再次 doStream）。 */
  attempt: number;
  /** zx_20261220_3 S2：粘滞路由状态（缺省 ⇒ 旧逐步裁决逐字不变）。上一步实际执行档位。 */
  prevTier?: StepTier;
  /** 先验连续已结算机械步数（不含当前步）。 */
  mechanicalStreak?: number;
  /** 上一步输入缓存命中 tokens（null/缺省/0 ⇒ 无暖缓存证据，可降档）。 */
  prevCacheReadTokens?: number | null;
}

export interface StepRouteDecision {
  /** 请求档位（flash/pro）。执行档位还要过「flash 不可得回落 pro」这道闸（在包装器里落）。 */
  tier: StepTier;
  /** 相对首试基档是否升了档（只有重试升档为 true）。 */
  upgraded: boolean;
  reason: StepRouteReason;
  /** 粘滞模式下：实际档位相对上一步是否切换（旧调用不传状态 ⇒ 本键不出现）。 */
  switched?: boolean;
}

/**
 * 步级路由（纯函数，S4 的决策唯一真源）：
 *   · 首试：机械步 → flash；难步（含首步拆解/方案）→ pro（hard_default）；
 *   · 重试（attempt ≥ 2）：`RETRY_UPGRADE[基档]`——档位恒不低于原步（映射表单调，构造保证）。
 *   · zx_20261220_3 S2（粘滞，仅当传入 `prevTier` 时生效）：当前 pro 且机械 → 需
 *     `先验机械步数 + 1 >= 2` 且上一步无缓存命中才降 flash（避免单步来回切破坏前缀缓存）；
 *     已在 flash 且机械 → 保持；难步随时回 pro。
 */
export function routeStepModel(input: StepRouteInput): StepRouteDecision {
  const attempt = Math.floor(Number(input.attempt) || 1);
  const hasState = input.prevTier !== undefined || input.mechanicalStreak !== undefined || input.prevCacheReadTokens !== undefined;
  if (!hasState) {
    const base: StepTier = input.mechanical ? 'flash' : 'pro';
    if (attempt >= 2) {
      const upgradedTier = RETRY_UPGRADE[base];
      return { tier: upgradedTier, upgraded: upgradedTier !== base, reason: 'retry_upgrade' };
    }
    return input.mechanical
      ? { tier: 'flash', upgraded: false, reason: 'mechanical' }
      : { tier: 'pro', upgraded: false, reason: 'hard_default' };
  }
  const prev = input.prevTier;
  if (attempt >= 2) {
    const base: StepTier = prev ?? (input.mechanical ? 'flash' : 'pro');
    const upgradedTier = RETRY_UPGRADE[base];
    return {
      tier: upgradedTier,
      upgraded: upgradedTier !== base,
      reason: 'retry_upgrade',
      ...(prev !== undefined ? { switched: upgradedTier !== prev } : {}),
    };
  }
  if (!input.mechanical) {
    return { tier: 'pro', upgraded: false, reason: 'hard_default', ...(prev !== undefined ? { switched: prev !== 'pro' } : {}) };
  }
  if (prev === 'flash') {
    return { tier: 'flash', upgraded: false, reason: 'flash_keep', switched: false };
  }
  if (prev === 'pro') {
    const currentStreak = (Math.max(0, Math.floor(Number(input.mechanicalStreak) || 0))) + 1;
    const warmCache = Number(input.prevCacheReadTokens) > 0;
    if (currentStreak >= STICKY_DOWNGRADE_MIN_CONSECUTIVE_MECHANICAL && !warmCache) {
      return { tier: 'flash', upgraded: false, reason: 'mechanical_downgrade', switched: true };
    }
    return { tier: 'pro', upgraded: false, reason: 'sticky_keep', switched: false };
  }
  // prevTier 未知（仅 streak 在场）：机械步从 pro 起步更稳（不单步切）
  return { tier: 'flash', upgraded: false, reason: 'mechanical' };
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
  /**
   * **实际执行槽位**（flash 无模型回落 pro 时如实记 'pro'，意图在 `reason` 里）。
   * zx_20261214_3 B3（M2′）：pro 槽位模型本身可能是 flash 族（如 deepseek-v4-flash），此时仍记
   * 槽位 'pro'（SQL 多档占比语义不变）；展示分布由 `stepModelCheckLine` 按模型族统计。
   */
  tier: StepTier;
  /** 实际执行本步的模型名（落账对得上账单，不写「请求了谁」）。 */
  model: string;
  /** 路由理由：hard_default / mechanical / retry_upgrade / sticky_keep / flash_keep / mechanical_downgrade（fellBack 时意图与实行的差异看 fellBack）。 */
  reason: StepRouteReason;
  /** zx_20261220_3 S2：粘滞模式下本步实际档位相对上一步是否切换（旧调用/旧账无此键）。 */
  switched?: boolean;
  /** 同 `reason`（只读别名，便于对账按名字取）。 */
  switchReason?: StepRouteReason;
  /** true ＝ 想走 flash 但 flash 档不可得，实际换到非 flash 族的 pro 模型执行（pro 本身即 flash 族时不算回落）。 */
  fellBack: boolean;
  /**
   * zx_20261216_4 S4：**可读的回落原因**（请求 flash 档却没走 flash 时为什么）。
   *   · 真走了 flash / 非机械步 / 重试升档 ⇒ null（本来就没往 flash 落）；
   *   · flash 档不可得（主模型含 reasoning 禁混跑 / ANS 未返回无 reasoning 便宜档）⇒ 一句可读原因；
   *   · pro 本身即 flash 族（`fellBack=false`）时仍记录原因（请求档位没走成），便于对账可读。
   * 旧记录无此键 ⇒ 读侧按 null/undefined 处理（不补造）。
   */
  fallbackReason?: string | null;
  /** 相对首试基档是否升了档（重试升档步为 true）。 */
  upgraded: boolean;
  /** 本步输入 token（finish part 给出才记；未走到 finish ⇒ null，不补 0）。 */
  promptTokens: number | null;
  /** 本步输出 token（同上）。 */
  completionTokens: number | null;
  /** zx_20261219_3 S1：本步输入缓存命中 tokens（provider 返回 `cached_tokens` 才在场；旧记录无此键）。 */
  cacheReadTokens?: number | null;
  /** zx_20261219_3 S1：本步未命中输入 tokens（= prompt − cacheRead；派生，两者有效才在场）。 */
  cacheMissTokens?: number | null;
  /** zx_20261219_3 S1：本步推理输出 tokens（provider 返回 reasoning_tokens 才在场）。 */
  reasoningTokens?: number | null;
  /** zx_20261219_3 S4：本步因输出上限被 `length` 截断（true 才在场；旧记录缺键=未截断）。 */
  outputTruncated?: boolean;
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
  /**
   * zx_20261221_1 S3：**flash 档未启用的可读原因**（账头一句解释：为什么本 run 没走 flash）。
   *   · 仅非 null 时写（flash 可用 ⇒ 该键不出现；旧记录无此键 ⇒ 读侧按 null 处理，不补造）；
   *   · 由接线层 `describeFlashUnavailable(proCapabilities, flashTier)` 给出（唯一真源）；
   *   · **仅解释、不改决策**：`tier` 仍由 `routeStepModel` 决定，`fallbackReason` 仍按步落。
   */
  flashUnavailableReason?: string | null;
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
  meta?: { flashModel: string | null; flashUnavailableReason?: string | null },
): void {
  try {
    const cur = readStepModelsRecord(db, taskId);
    // zx_20261221_1 S3：flash 未启用原因只在**非 null**时写（可用 ⇒ 不写该键，不编空串原因）。
    const rawReason = meta?.flashUnavailableReason;
    const reason = typeof rawReason === 'string' && rawReason.trim() !== '' ? rawReason : null;
    // 已有原因的旧账不动（不覆盖）；旧账缺原因、本次有 ⇒ 续写补上（只补不算新决策）。
    const curHasReason = typeof cur?.flashUnavailableReason === 'string' && cur.flashUnavailableReason.trim() !== '';
    const next: StepModelsRecord = cur
      ? {
          ...cur, at: rec.at, steps: [...cur.steps, rec],
          ...(!curHasReason && reason ? { flashUnavailableReason: reason } : {}),
        }
      : {
          at: rec.at, flashModel: meta?.flashModel ?? null, tiers: STEP_TIERS.length,
          ...(reason ? { flashUnavailableReason: reason } : {}),
          steps: [rec],
        };
    db.prepare("UPDATE wa_tasks SET context_json = json_set(context_json, '$.step_models', json(?)) WHERE id = ?")
      .run(JSON.stringify(next), taskId);
  } catch {
    /* 账写失败不阻断执行 */
  }
}

/**
 * 步成本（CNY）：用量或价格缺 ⇒ null（不编数）。round 到 6 位（与 legacyCostUsed 同尺）。
 * zx_20261219_3 S3：委托 `model-cost.stepCostWithCache`（有缓存读数 + 缓存价时按折扣计价；否则逐字旧公式）。
 */
export function stepCostCny(
  usage: { promptTokens: number | null; completionTokens: number | null; cacheReadTokens?: number | null },
  price: { input: number | null; output: number | null; cacheRead?: number | null },
  cnyFactorOf: (modelName: string) => number,
  modelName: string,
): number | null {
  return stepCostWithCache(usage, { input: price.input, output: price.output, cacheRead: price.cacheRead ?? null }, cnyFactorOf, modelName);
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
  + " json_extract(payload, '$.reason') AS reason, json_extract(payload, '$.fellBack') AS fell_back,"
  + " json_extract(payload, '$.fallbackReason') AS fallback_reason, json_extract(payload, '$.cost') AS cost, occurred_at"
  + " FROM wa_event_log WHERE event_type = 'task.step_model' AND aggregate_id = ? ORDER BY id ASC";

// ── 收口行（与 roiBudgetCheckLine / injectionHitRateCheckLine 同列同源，落 finalize_checks）──
/**
 * 收口账的一行：步级模型分布（无步级记录 ⇒ `null` 不出行；不编「flash 0 / pro 0」）。
 * 形状：`[INFO] 步级模型：flash 2 / pro 5（模型 2 种；重试升档 1 步；步成本合计 ¥0.078900）`。
 * 步成本有未知价步 ⇒ 如实说「有步未知价」，不把 null 当 0 求和。
 *
 * zx_20261214_3 B3（M2′）：计数按**实际执行模型族**（`isFlashModelName(s.model)`）而非槽位 `tier`——
 *   主模型本身是 flash 族时，落账 `tier` 仍是执行槽位 'pro'（SQL 多档占比语义不变），但收口行必须
 *   说"实际跑的是 flash 族"，不再打印 `flash 0 / pro 262` 误导。非 flash 名（如 glm-5.3-pro）仍计 pro。
 */
export function stepModelCheckLine(db: Database.Database, taskId: string): string | null {
  const rec = readStepModelsRecord(db, taskId);
  if (!rec || rec.steps.length === 0) return null;
  const tiers: Record<StepTier, number> = { flash: 0, pro: 0 };
  const models = new Set<string>();
  let retryUpgrades = 0;
  let costSum: number | null = null;
  let costUnknown = false;
  let promptSum = 0; let cacheReadSum = 0; let cacheSeen = false; let truncatedSteps = 0;
  for (const s of rec.steps) {
    const family: StepTier = isFlashModelName(s.model) ? 'flash' : 'pro';
    tiers[family] += 1;
    models.add(s.model);
    if (s.reason === 'retry_upgrade') retryUpgrades += 1;
    if (s.cost === null || !Number.isFinite(s.cost)) costUnknown = true;
    else costSum = (costSum ?? 0) + s.cost;
    if (typeof s.promptTokens === 'number' && Number.isFinite(s.promptTokens) && s.promptTokens > 0) promptSum += s.promptTokens;
    if (typeof s.cacheReadTokens === 'number' && Number.isFinite(s.cacheReadTokens) && s.cacheReadTokens >= 0) {
      cacheReadSum += s.cacheReadTokens; cacheSeen = true;
    }
    if (s.outputTruncated === true) truncatedSteps += 1;
  }
  const costPart = costUnknown && costSum === null
    ? '步成本：有步未知价（不补 0）'
    : `步成本合计 ¥${(costSum ?? 0).toFixed(6)}${costUnknown ? '（另有未知价步未计入）' : ''}`;
  // zx_20261219_3 S3/S4/S5：有读数才追加缓存命中/截断句（无读数 ⇒ 旧行逐字不变）。
  const fmt = (n: number): string => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}K` : String(Math.round(n));
  const cachePart = cacheSeen && promptSum > 0
    ? `；缓存命中 ${fmt(cacheReadSum)}/${fmt(promptSum)}（${((cacheReadSum / promptSum) * 100).toFixed(1)}%）` : '';
  const truncPart = truncatedSteps > 0 ? `；输出截断 ${truncatedSteps} 步` : '';
  return `[INFO] 步级模型：flash ${tiers.flash} / pro ${tiers.pro}`
    + `（模型 ${models.size} 种；重试升档 ${retryUpgrades} 步；${costPart}${cachePart}${truncPart}）`;
}

// ── 包装器：步级路由的 LanguageModel（接线处唯一改动点）──────────────────────────────────────

export interface StepTierModelSpec {
  /** 该档 LanguageModel（flash 档不可得时传 null——包装器回落 pro）。 */
  model: LanguageModel | null;
  /** 模型名（落账用）。 */
  name: string | null;
  /** 价格（每 1k，与既有 input_price_per_1k 同口径）；`cacheRead` 为缓存命中价（S3，缺省⇒全价）；未知 ⇒ null，成本记 null。 */
  price: { input: number | null; output: number | null; cacheRead?: number | null } | null;
  /**
   * zx_20261216_4 S4：flash 档不可用的**可读原因**（接线层 `describeFlashUnavailable` 给出；可用/缺省 ⇒ null）。
   * 仅当本步请求 flash 而 flash 档没有模型时，写进落账 `fallbackReason`。
   */
  unavailableReason?: string | null;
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
  /**
   * zx_20261214_1 B7（M2）：一次模型调用失败（SDK 即将退避重试/升档）时回调。
   * 旧实现失败尝试无事件/无日志，用户只看到“卡住 5 分钟然后突然继续”；接线处据此落
   * `[重试] 第 N 步第 X 次尝试失败…` 会话行。
   */
  onCallError?: (info: { step: number; attempt: number; error: string }) => void;
  /** 时刻源（可注入，rr 定账用；缺省 ISO now）。 */
  now?: () => string;
  /** zx_20261220_3 S2：启用粘滞路由（状态在场才改判据；缺省 false ⇒ 旧调用/旧 rr 逐字不变）。 */
  stickyTier?: boolean;
  /**
   * zx_20261214_3 B2（M10）：本 run 起跑前的累计步数基线（跨 resume 续号）。
   * 缺省 0 ⇒ 步号从 1 起（旧行为逐字不变）；`reset()` 也回到该基线。
   */
  stepOffset?: number;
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
  // ⚠ Number(null) === 0：null/undefined/空串是「没有这个数」，不是 0（zx_20261219_3 S1 就正撞上）。
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * 把主模型包成步级路由模型。语义：
 *   · 每次 `doStream` ＝ 一步模型调用：先 `classifyStepKind` → `routeStepModel` 决策，再委派；
 *   · 同签名再次 doStream ＝ SDK 重试 ⇒ attempt+1 ⇒ 按重试规则升档（恒不低于原步）；
 *   · flash 请求但 flash 档无模型 ⇒ 落到 pro 执行，`fellBack: true`（tier 记实际执行的 'pro'；
 *     pro 模型本身即 flash 族时不算回落，`fellBack: false`）；
 *   · 透传 stream 分片，观测 `finish` 分片结算用量与成本 → `onDecision`（无 finish ＝ 未入账，不补 0）；
 *   · `doGenerate` 同一套路由（主链路不用它，仅为 LanguageModel 接口完整性而委派）。
 */
export function createStepRoutedModel(opts: StepRoutedModelOpts): StepRoutedModelHandle {
  const cnyFactorOf = opts.cnyFactorOf ?? (() => 1);
  const now = opts.now ?? (() => new Date().toISOString());
  const ledger: StepRouteRecord[] = [];
  // zx_20261214_3 B2（M10）：续跑接着累计步号（缺省/非法/负数 ⇒ 0，保持旧行为）。
  const stepOffset = Number.isFinite(Number(opts.stepOffset)) && Number(opts.stepOffset) > 0 ? Math.floor(Number(opts.stepOffset)) : 0;
  let step = stepOffset;
  let attempt = 0;
  let lastSig = '';
  // zx_20261220_3 S2：粘滞状态（仅 stickyTier；在 settle 后推进，故 doStream 与 settle 重放同一决策）。
  let stickyPrevTier: StepTier | null = null;
  let stickyMechStreak = 0;
  let stickyLastCacheRead: number | null = null;

  /** 决策 + 选实际执行目标（含 flash 回落闸）。 */
  const decide = (prompt: LanguageModelV1Prompt, attemptNow: number): {
    tier: StepTier; target: LanguageModel; modelName: string;
    price: { input: number | null; output: number | null; cacheRead?: number | null } | null;
    reason: StepRouteReason; fellBack: boolean; fallbackReason: string | null; upgraded: boolean;
    switched?: boolean;
  } => {
    const kind = classifyStepKind(prompt);
    const decision = opts.stickyTier
      ? routeStepModel({
          mechanical: kind.mechanical,
          attempt: attemptNow,
          ...(stickyPrevTier !== null ? { prevTier: stickyPrevTier } : {}),
          mechanicalStreak: stickyMechStreak,
          prevCacheReadTokens: stickyLastCacheRead,
        })
      : routeStepModel({ mechanical: kind.mechanical, attempt: attemptNow });
    const flashReady = opts.flash.model != null && opts.flash.name != null;
    // zx_20261216_4 S4：请求 flash 却走不了 flash 时，落**可读原因**（接线层由 pro 能力/ANS 取档结果给出）；
    //   真走 flash、非机械步、重试升档（请求档位本就是 pro）都不是回落 ⇒ null。
    const flashFallbackReason = decision.tier === 'flash' && !flashReady
      ? (opts.flash.unavailableReason
          ?? `flash 档未配置可用模型（${opts.flash.name ? `模型 ${opts.flash.name} 无 LanguageModel` : 'ANS 未解析到 flash 档'}）`)
      : null;
    if (decision.tier === 'flash' && flashReady) {
      return {
        tier: 'flash', target: opts.flash.model as LanguageModel, modelName: String(opts.flash.name),
        price: opts.flash.price, reason: decision.reason, fellBack: false, fallbackReason: null, upgraded: decision.upgraded,
        ...(decision.switched !== undefined ? { switched: decision.switched } : {}),
      };
    }
    // zx_20261214_3 B3（M2′）：主模型本身即 flash 族（如 deepseek-v4-flash）时，虽走了 pro 槽位，
    //   实际执行与计费仍是 flash 族 ⇒ **不算回落**（fellBack=false），避免收口误报与 UI 无谓补读。
    //   pro 模型是非 flash 名（glm-5.3-pro 等）才是真回落，fellBack 保持 true。
    return {
      tier: 'pro', target: opts.pro.model, modelName: opts.pro.name,
      price: opts.pro.price,
      reason: decision.reason,
      fellBack: decision.tier === 'flash' && !isFlashModelName(String(opts.pro.name ?? '')),
      fallbackReason: flashFallbackReason,
      upgraded: decision.upgraded,
      ...(decision.switched !== undefined ? { switched: decision.switched } : {}),
    };
  };

  const settle = (
    prompt: LanguageModelV1Prompt, attemptNow: number,
    usage: {
      promptTokens: number | null; completionTokens: number | null;
      cacheReadTokens?: number | null; reasoningTokens?: number | null;
    },
    outputTruncated?: boolean,
  ): StepRouteRecord => {
    // 结算时用「这笔调用当时的签名对应的尝试号」重放决策——与 doStream 时刻同一输入，同一决策（纯函数保证）。
    const d = decide(prompt, attemptNow);
    const cacheRead = finiteOr(usage.cacheReadTokens);
    const cacheMiss = cacheRead !== null && usage.promptTokens !== null && cacheRead <= usage.promptTokens
      ? usage.promptTokens - cacheRead : null;
    const reasoning = finiteOr(usage.reasoningTokens);
    const rec: StepRouteRecord = {
      step, attempt: attemptNow, tier: d.tier, model: d.modelName, reason: d.reason,
      ...(opts.stickyTier ? { switched: d.switched === true, switchReason: d.reason } : {}),
      fellBack: d.fellBack, fallbackReason: d.fallbackReason, upgraded: d.upgraded,
      promptTokens: usage.promptTokens, completionTokens: usage.completionTokens,
      ...(cacheRead !== null ? { cacheReadTokens: cacheRead } : {}),
      ...(cacheMiss !== null ? { cacheMissTokens: cacheMiss } : {}),
      ...(reasoning !== null ? { reasoningTokens: reasoning } : {}),
      ...(outputTruncated === true ? { outputTruncated: true } : {}),
      cost: stepCostCny(usage, d.price ?? { input: null, output: null }, cnyFactorOf, d.modelName),
      at: now(),
    };
    ledger.push(rec);
    if (opts.stickyTier) {
      stickyPrevTier = d.tier;
      stickyMechStreak = classifyStepKind(prompt).mechanical ? stickyMechStreak + 1 : 0;
      stickyLastCacheRead = cacheRead;
    }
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
        try { opts.onCallError?.({ step, attempt: attemptNow, error: e instanceof Error ? e.message : String(e) }); } catch { /* 观测失败不影响重试 */ }
        // zx_20261217_3 B1（M-22）：额度/配额耗尽属不可重试——抛**普通 Error**（非 APICallError）让 AI SDK
        //   的 retryWithExponentialBackoff 在 tryNumber=1 时直接抛出，不再空转 4 次；外层按账户级故障切换备用/暂停。
        if (isQuotaExhaustedError(e)) {
          const err = new Error(e instanceof Error ? e.message : String(e));
          err.name = 'QuotaExhaustedError';
          throw err;
        }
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
            const meta = (chunk as { providerMetadata?: unknown }).providerMetadata;
            const cr = readingsFromProviderMetadata(meta);
            const finishReason = (chunk as { finishReason?: unknown }).finishReason;
            settle(
              options.prompt, attemptNow,
              {
                promptTokens: finiteOr(u?.promptTokens), completionTokens: finiteOr(u?.completionTokens),
                cacheReadTokens: cr.cacheReadTokens, reasoningTokens: cr.reasoningTokens,
              },
              String(finishReason ?? '').trim() === 'length',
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
        const cr = readingsFromProviderMetadata((res as { providerMetadata?: unknown }).providerMetadata);
        const finishReason = (res as { finishReason?: unknown }).finishReason;
        settle(
          options.prompt, attemptNow,
          {
            promptTokens: finiteOr(u?.promptTokens), completionTokens: finiteOr(u?.completionTokens),
            cacheReadTokens: cr.cacheReadTokens, reasoningTokens: cr.reasoningTokens,
          },
          String(finishReason ?? '').trim() === 'length',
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
    reset: () => { step = stepOffset; attempt = 0; lastSig = ''; stickyPrevTier = null; stickyMechStreak = 0; stickyLastCacheRead = null; ledger.length = 0; },
  };
}
