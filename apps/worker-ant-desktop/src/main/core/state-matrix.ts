/**
 * zx_20261209_1 S1「任务详情五状态卡」——**状态词表 + 纯函数**（方案 §5 S1，定稿裁定 C3）。
 *
 * 使命：任一状态（pending / running / paused / completed / failed）打开任务详情，
 *   首屏不滚动、不 hover、不猜，即见该状态最要紧的信息全集。状态卡只摆
 *   「三问+三实」**未覆盖**的该状态特有字段——首屏条已有的标题 / 子任务计数 /
 *   最后进展时刻 / 耗时 / 成本 / 产出件数 / 改动件数一律不重复摆（设计红线「只补不重」）。
 *
 * 三条纪律（逐字承 `task-first-screen.ts` 的零 IO 纯函数模式，同词同义）：
 *   ① **纯函数、零 IO**：不读库、不读时钟、不引 electron/better-sqlite3；同一入参恒得同一答案。
 *      入参是页面已经算好的事实（goalInfo / depInfo / stepsLedger / …），本函数只格式化、不取数。
 *   ② **取不到就说取到位**：任一字段没有真值 ⇒ `text='未采集'`——`UNCOLLECTED_TEXT`
 *      **import 自 `task-first-screen.ts` 的同一常量**（不重抄，同词同义由模块引用保证）。
 *   ③ **文案一处真源**：五状态字段的 label 词表与固定句式只在本模块；renderer（StateMatrixCard）
 *      零自拼——它只把本函数的答案摆上屏（维特根斯坦·语言游戏：同一游戏内同词须同义）。
 *
 * 五状态字段集（字段数硬上限 7，米勒 7±2——常量 `MAX_FIELDS_PER_STATE` 在组件侧导出并断言）：
 *   · pending ＝ 目标 / 前置依赖 / 预算；
 *   · running ＝ 进度 / 在途子任务 / 注入预算 / 预算水位；
 *   · paused ＝ 暂停因由 /（附注）/（自动恢复）/ 恢复入口；
 *   · completed ＝ 完成质量（自评·复算双栏）/ 产出物 /（覆盖完成）/ 目标达成；
 *   · failed ＝ 失败原因 / 重试路径。
 *   括号内为**条件字段**——条件不满足时不占槽位，字段只少不多。
 *
 * 状态归桶（`wa_tasks.status` 的 11 个取值 → 5 个桶，本表只是**归桶判据**，不抄状态词表——
 *   状态徽标的词与色调由页面从既有 `statusView`（lib/task-status-presentation）取）：
 *   `pending`→pending；`planning/preparing/investigating/executing/running`→running（机器在动）；
 *   `paused/stabilizing`→paused；`completed/archived`→completed（已了结、回看口径）；`failed`→failed。
 *   **不认识的状态 ⇒ 返回 `null`（整卡不渲染，不猜——承首屏三问「状态取不到就明说」的同一条纪律）。**
 *
 * 与既有真源的关系（只取不写，不另立第二份）：
 *   · 暂停成因人话：`core/pause-reason.ts::pauseReasonLabel`（与首屏三问同一份）；
 *   · 质量双栏：`core/quality-recompute.ts::deriveQualityPair` + `core/quality-label.ts::qualityPairLabel`
 *     （与通知 / 列表徽标 / 详情页同一份——本模块只取不写，不自己判 via、不自己算差值）；
 *   · 注入来源人话：`core/injection-sources.ts::injectionSourceLabel`（与上下文总账卡同一份）；
 *   · 「未采集」：`core/task-first-screen.ts::UNCOLLECTED_TEXT`（import 同一常量）。
 */

import { UNCOLLECTED_TEXT } from './task-first-screen.js';
import { PAUSE_REASON_POLICY_PAUSED, pauseReasonLabel } from './pause-reason.js';
import { injectionSourceLabel } from './injection-sources.js';
import { deriveQualityPair } from './quality-recompute.js';
import { qualityPairLabel } from './quality-label.js';

/** 五个状态桶（状态卡的存在单位；桶名只用于归桶与 data 标记，不是用户可见词）。 */
export type StateBucket = 'pending' | 'running' | 'paused' | 'completed' | 'failed';

/** 五状态全部字段的稳定键（渲染序由 `STATE_FIELD_KEYS` 定，此处只穷举取值域）。 */
export type StateFieldKey =
  | 'goal'
  | 'deps'
  | 'budget'
  | 'steps'
  | 'runningChildren'
  | 'injectionBudget'
  | 'budgetWater'
  | 'pauseReason'
  | 'pauseNote'
  | 'autoResume'
  | 'resumeEntry'
  | 'quality'
  | 'deliverable'
  | 'override'
  | 'goalVerdict'
  | 'failureReason'
  | 'retryPath';

/** 字段 label 词表（唯一真源——renderer 不得自拼，新增键漏译 ⇒ 编译期报错）。 */
const FIELD_LABEL: Record<StateFieldKey, string> = {
  goal: '目标',
  deps: '前置依赖',
  budget: '预算',
  steps: '进度',
  runningChildren: '在途子任务',
  injectionBudget: '注入预算',
  budgetWater: '预算水位',
  pauseReason: '暂停因由',
  pauseNote: '暂停附注',
  autoResume: '自动恢复',
  resumeEntry: '恢复入口',
  quality: '完成质量',
  deliverable: '产出物',
  override: '覆盖完成',
  goalVerdict: '目标达成',
  failureReason: '失败原因',
  retryPath: '重试路径',
};

/**
 * 五状态字段集（顺序即渲染序）。
 * ⚠ 每桶长度即该状态卡的**最大字段数**——组件侧 `MAX_FIELDS_PER_STATE = 7` 在模块加载时断言
 *   每桶 ≤7（米勒 7±2：首屏三问 3 + 三实 4 已到边界，状态卡只补不重）。
 *   条件字段（pauseNote / autoResume / override / goalVerdict 三态）不满足时**不出现**，字段只少不多。
 */
export const STATE_FIELD_KEYS: Record<StateBucket, readonly StateFieldKey[]> = {
  pending: ['goal', 'deps', 'budget'],
  running: ['steps', 'runningChildren', 'injectionBudget', 'budgetWater'],
  paused: ['pauseReason', 'pauseNote', 'autoResume', 'resumeEntry'],
  completed: ['quality', 'deliverable', 'override', 'goalVerdict'],
  failed: ['failureReason', 'retryPath'],
};

/** 状态 → 桶（归桶判据一处；未知取值不在表内 ⇒ null ⇒ 整卡不渲染）。 */
const BUCKET_OF_STATUS: Record<string, StateBucket> = {
  pending: 'pending',
  planning: 'running',
  preparing: 'running',
  investigating: 'running',
  executing: 'running',
  running: 'running',
  paused: 'paused',
  stabilizing: 'paused',
  completed: 'completed',
  archived: 'completed',
  failed: 'failed',
};

/** 前置依赖读数（页面按 `core/dep-graph.ts::depBlockInfo` 算好喂入；本函数不查库）。 */
export interface StateMatrixDepFacts {
  /** `depBlockInfo.state`：`met | waiting | dead | unresolved`；无前置由调用方传 `met`。 */
  state?: string | null;
  /** 前置总数（含查不到者）；`null` = 未取得（⇒ 未采集，不编 0）。 */
  total?: number | null;
  /** 仍未完成的前置数（`waiting` 时的口径）。 */
  remaining?: number | null;
}

/**
 * 五状态卡的入参——**页面已经算好的事实**（与 `decideFirstScreen` 同源：status / goalInfo /
 * depInfo / effBudgetTok / taskEstimate / stepsLedger / liveStatus / familyChildren /
 * injectionSummary / curRatio / pauseReasonCode / pauseNote / awaitingInput / task.autoResume /
 * completionQuality / completionOverride / delivs / ctx.failure_reason；零新增 IPC）。
 * 缺省 / `null` / 空串一律按「未采集」处理（缺数据不填 0、不编文案）。
 */
export interface StateMatrixInput {
  /** 任务状态词（`wa_tasks.status`）。 */
  status?: string | null;
  // ── pending 桶 ────────────────────────────────────────────────────────────
  /** 一句话目标（`goalInfo.goal`）；首屏条的 what 是任务标题，目标是另一件事，不重复。 */
  goal?: string | null;
  /** 前置依赖读数（见 `StateMatrixDepFacts`）。 */
  dep?: StateMatrixDepFacts | null;
  /** token 预算上限（`effBudgetTok`）；>0 才算采集到。 */
  budgetLimitTokens?: number | null;
  /** 引擎预估（`taskEstimate`；`basedOn > 0` 才算真估，样本不足照实标）。 */
  estimate?: { tokens?: number | null; steps?: number | null; basedOn?: number | null } | null;
  // ── running 桶 ────────────────────────────────────────────────────────────
  /** 步数读数：liveStatus.step（第 N 步）/ steps_ledger.used（本轮已走）/ estimate（估算）。 */
  progress?: { liveStep?: number | null; used?: number | null; estimate?: number | null } | null;
  /** 在跑子任务的**标题**（首屏条 where 证据只报计数 N/M，名字是新事实）。 */
  runningChildrenTitles?: readonly string[] | null;
  /** 子任务总数（`familyChildren.length`）。 */
  childrenTotal?: number | null;
  /** 注入账（`task:get` 的 injectionSummary 同源；按 tokens 降序传入）。 */
  injections?: ReadonlyArray<{ source: string; tokens: number }> | null;
  /** 预算水位（curRatio：liveBudgetRatio ?? budgetUsage ?? tokens/limit）。 */
  budgetWaterRatio?: number | null;
  // ── paused 桶 ─────────────────────────────────────────────────────────────
  /** 暂停读数（因由原文码 / 附注 / 是否在等用户回复 / 自动续跑投影）。 */
  pause?: {
    /** `context_json.pause_reason` 原文码（如 `children_incomplete`）。 */
    code?: string | null;
    /** `$.pause_note` 附注原文。 */
    note?: string | null;
    /** 球在用户这边（`awaitingInput`）⇒ 恢复入口指向等待横幅。 */
    awaitingInput?: boolean | null;
    /** `task.autoResume` 投影（撞步数上限的自愈路径）；`due !== true` 不占槽位。 */
    autoResume?: { due?: boolean | null; grants?: number | null; limit?: number | null } | null;
  } | null;
  // ── completed 桶 ──────────────────────────────────────────────────────────
  /** 完成读数（质量双栏 / 主要产出物 / 覆盖完成 / 目标达成）。 */
  completion?: {
    /** `context_json.completion_quality`（score/via 喂 `deriveQualityPair`，口径唯一真源）。 */
    quality?: { score?: unknown; via?: unknown } | null;
    /** zx_20261219_4 S2：`context_json.engine_quality`（引擎复算读数；缺 ⇒ null 走既有「复算未采集」）。 */
    engine?: { score?: unknown; via?: unknown } | null;
    /** 主要产出物名（is_primary 优先，缺省取第一件）；`null` ⇒ 未采集。 */
    primaryDeliverable?: string | null;
    /** 主要产出物是否已验收（`acceptance_verified`）；`null` = 无印记（不猜）。 */
    primaryVerified?: boolean | null;
    /** 覆盖完成底账（`completion_override`）；`null` ⇒ 非覆盖路径，不占槽位。 */
    override?: {
      reason?: string | null;
      previousAcceptance?: { passedTotal?: number | null; criteriaTotal?: number | null } | null;
    } | null;
    /** `goal_achieved`（完成 ≠ 达成）；`null` ⇒ 未判定。 */
    goalAchieved?: boolean | null;
    /** `premature`（被迫收尾标记）。 */
    premature?: boolean | null;
    /** `goal_evidence`（达成凭据四态之一）。 */
    goalEvidence?: string | null;
  } | null;
  // ── failed 桶 ─────────────────────────────────────────────────────────────
  /** 账上的失败真因原文（`context_json.failure_reason`，自愈/执行体写入）。 */
  failureReason?: string | null;
}

/** 单个状态卡字段（label 词表在本模块；renderer 只摆）。 */
export interface StateMatrixField {
  key: StateFieldKey;
  label: string;
  /** 已内建「未采集」兜底：`known=false` ⇒ 恒为 `UNCOLLECTED_TEXT`。 */
  text: string;
  /** `false` ⇒ 未采集（缺数据不填 0、不编文案）；组件据此弱化着色，不改文案。 */
  known: boolean;
}

/** `decideStateMatrix` 的答案（页面算好喂组件；组件只摆，不自己判状态）。 */
export interface StateMatrixView {
  bucket: StateBucket;
  /**
   * 该状态的字段列表——**恒 ⊆ `STATE_FIELD_KEYS[bucket]`**（条件字段不满足时少、不会多），
   * 故字段数上限由词表一处锁定（组件断言 ≤ `MAX_FIELDS_PER_STATE`）。
   */
  fields: StateMatrixField[];
}

/** 非负整数；NaN/负数/非数 ⇒ 0（与 `task-first-screen.ts` 的 `n` 同一口径）。 */
function n(v: unknown): number {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0;
}

/** 正整数才认（>0 才算采集到，0 与缺省同为「未采集」——避免「没跑」被冒充成「跑了 0 步」）。 */
function posInt(v: unknown): number | null {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? Math.floor(x) : null;
}

/** 有限非负数（预算水位可 >1——超限本身就是事实，照实显示 >100%）。 */
function nonNegNum(v: unknown): number | null {
  const x = Number(v);
  return Number.isFinite(x) && x >= 0 ? x : null;
}

/** 千分位整型（与 `task-first-screen.ts` 的 costText 同一格式化口径）。 */
function fmtInt(v: number): string {
  return Math.floor(v).toLocaleString('en-US');
}

/** 截断长文（尾部省略号；原文可在各既有明细块看全，首屏只摆摘要）。 */
function clip(s: string, max: number): string {
  const t = s.trim();
  return t.length <= max ? t : `${t.slice(0, max)}…`;
}

/** 拼装句（各段取不到就不出现；全空 ⇒ null ⇒ 该字段未采集）。 */
function joinParts(parts: ReadonlyArray<string | null | undefined>): string | null {
  const kept = parts.filter((p): p is string => !!p && p.trim() !== '');
  return kept.length > 0 ? kept.join(' · ') : null;
}

/**
 * 五状态卡的唯一决策函数：状态归桶 → 按桶的字段集逐项构建。
 *
 * 同一入参恒得同一答案（零 IO、零时钟、不抛错）；**不认识的状态返回 `null`**
 * （调用方据此整卡不渲染——不猜，与首屏三问「状态取不到就明说」同一条纪律）。
 */
export function decideStateMatrix(input: StateMatrixInput): StateMatrixView | null {
  const status = String(input.status ?? '').trim();
  const bucket = BUCKET_OF_STATUS[status];
  if (!bucket) return null;

  const fields: StateMatrixField[] = [];
  const push = (key: StateFieldKey, text: string, known: boolean): void => {
    fields.push({ key, label: FIELD_LABEL[key], text: known ? text : UNCOLLECTED_TEXT, known });
  };

  // ── pending：还没轮到它跑——看「要干什么、被谁挡着、给多少额度」 ───────────────
  if (bucket === 'pending') {
    // 目标（一句话）；首屏条 what 是标题，目标是另一件事，不重复。
    const goal = String(input.goal ?? '').trim();
    push('goal', clip(goal, 60), goal.length > 0);

    // 前置依赖：只报计数与可解性（逐个人话细节在首屏条 needYou 的注意行已摆，此处不重复）。
    const dep = input.dep ?? null;
    if (dep && dep.total != null) {
      const state = String(dep.state ?? '');
      if (dep.total === 0 || state === 'met') {
        push('deps', '无未完成前置——可直接执行', true);
      } else if (state === 'waiting') {
        push('deps', `未完成 ${n(dep.remaining)}/${n(dep.total)}——满足后自动出发`, true);
      } else if (state === 'dead') {
        push('deps', `有永不可满足的前置（未完成 ${n(dep.remaining)}/${n(dep.total)}）——须人工处置或解除依赖`, true);
      } else if (state === 'unresolved') {
        push('deps', `有前置在库中查不到（共 ${n(dep.total)}）——不阻塞调度，请核对 id`, true);
      } else {
        push('deps', `前置 ${n(dep.total)} 项（未完成 ${n(dep.remaining)}）`, true);
      }
    } else {
      push('deps', '', false);
    }

    // 预算：上限 + 预估（首屏条成本槽报「已花」，此处报「上限/预估」，互补不重复）。
    const limit = posInt(input.budgetLimitTokens);
    const est = input.estimate ?? null;
    const estKnown = n(est?.basedOn) > 0;
    const budgetText = joinParts([
      limit != null ? `上限 ${fmtInt(limit)} token` : null,
      estKnown ? `预估 ${fmtInt(n(est?.tokens))} token · ${n(est?.steps)} 步（基于 ${n(est?.basedOn)} 单）` : null,
    ]);
    push('budget', budgetText ?? '', budgetText != null);
  }

  // ── running：机器在动——看「走到哪、谁在跑、注入了多少、额度还剩多少」 ───────────
  else if (bucket === 'running') {
    // 进度：步数账（首屏条 where 只报子任务计数与最后进展时刻，步数是新事实）。
    const prog = input.progress ?? null;
    const stepsText = joinParts([
      posInt(prog?.liveStep) != null ? `第 ${posInt(prog?.liveStep)} 步` : null,
      posInt(prog?.used) != null ? `本轮已走 ${posInt(prog?.used)} 步` : null,
      posInt(prog?.estimate) != null ? `估算 ${posInt(prog?.estimate)} 步` : null,
    ]);
    push('steps', stepsText ?? '', stepsText != null);

    // 在途子任务：报**名字**（首屏条 where 证据报的是计数 N/M，名字是新事实）。
    const titles = (input.runningChildrenTitles ?? [])
      .map((t) => String(t ?? '').trim())
      .filter((t) => t !== '');
    const childrenTotal = input.childrenTotal;
    if (titles.length > 0) {
      const head = titles.slice(0, 2).map((t) => `「${clip(t, 12)}」`).join('');
      push('runningChildren', titles.length > 2 ? `${head}等 ${titles.length} 个在跑` : `${head}在跑`, true);
    } else if (childrenTotal != null) {
      push('runningChildren', childrenTotal > 0 ? `共 ${n(childrenTotal)} 个子任务，当前无一在跑` : '无子任务', true);
    } else {
      push('runningChildren', '', false);
    }

    // 注入预算：本次往上下文里注入了什么（wa_context_injections 同源账；来源词表同一份）。
    const injections = (input.injections ?? []).filter((r) => !!r && typeof r.source === 'string');
    const injTotal = injections.reduce((sum, r) => sum + n(r.tokens), 0);
    if (injTotal > 0) {
      const top = injections.slice(0, 3).map((r) => `${injectionSourceLabel(r.source)} ${fmtInt(n(r.tokens))}`);
      push('injectionBudget', `合计 ${fmtInt(injTotal)} token · ${top.join(' · ')}`, true);
    } else {
      push('injectionBudget', '', false);
    }

    // 预算水位：还剩多少额度（首屏条成本槽报「已花多少」，此处报水位与上限，互补）。
    const limit = posInt(input.budgetLimitTokens);
    const ratio = nonNegNum(input.budgetWaterRatio);
    const waterText = joinParts([
      ratio != null ? `已用 ${Math.round(ratio * 100)}%` : null,
      limit != null ? `上限 ${fmtInt(limit)} token` : null,
    ]);
    push('budgetWater', waterText ?? '', waterText != null);
  }

  // ── paused：球在用户这边——看「为什么停、附注说什么、会不会自愈、怎么恢复」 ──────
  else if (bucket === 'paused') {
    const pause = input.pause ?? null;

    // 暂停因由：人话 + 原文码（人话词表与首屏三问同一份 pauseReasonLabel；原文码供查证）。
    const code = String(pause?.code ?? '').trim();
    if (code) {
      push('pauseReason', `${pauseReasonLabel(code)}（原文 ${code}）`, true);
    } else {
      // 账上未记因由（M1 收口前的存量直写点）——如实说「因未记录」，不静默留白、不编原因。
      push('pauseReason', '因未记录', true);
    }

    // 暂停附注（条件字段）：处置指引原文，截 80 字（全文在暂停横幅）。
    const note = String(pause?.note ?? '').trim();
    if (note) {
      push('pauseNote', clip(note, 80), true);
    }

    // 自动恢复（条件字段）：撞步数上限的自愈路径——明说「手动恢复即接管」，两条路的结果都摆出来。
    const autoResume = pause?.autoResume ?? null;
    if (autoResume && autoResume.due === true) {
      push(
        'autoResume',
        `撞步数上限，将自动续跑（第 ${n(autoResume.grants)}/${n(autoResume.limit)} 次）——手动「恢复」会接管并作废本次续跑`,
        true,
      );
    }

    // 恢复入口：球在哪、怎么交回（只指路，不新增交互——按钮本就在暂停横幅/等待横幅上）。
    if (pause?.awaitingInput === true) {
      push('resumeEntry', '回复本页下方「等待你的回复」横幅即恢复', true);
    } else if (code === PAUSE_REASON_POLICY_PAUSED) {
      push('resumeEntry', '顶部暂停横幅「提高上限并恢复」', true);
    } else {
      push('resumeEntry', '顶部暂停横幅「恢复 / 附言并恢复」', true);
    }
  }

  // ── completed：已了结——看「质量两把尺、留下哪件、覆盖没有、达成没有」 ──────────
  else if (bucket === 'completed') {
    const completion = input.completion ?? null;

    // 完成质量（双栏）：自评 / 引擎复算并排——口径与措辞都取 quality-recompute / quality-label 同一份。
    if (completion && completion.quality != null) {
      push('quality', qualityPairLabel(deriveQualityPair(completion.quality, completion.engine ?? null)), true);
    } else {
      push('quality', '', false);
    }

    // 产出物：主要成果名 + 验收印记（首屏条产出槽报件数，此处报「哪一件、验没验」，互补）。
    const primary = String(completion?.primaryDeliverable ?? '').trim();
    if (primary) {
      const verified = completion?.primaryVerified ?? null;
      push(
        'deliverable',
        `主要成果「${clip(primary, 24)}」${verified === true ? '（已验收）' : verified === false ? '（未验收）' : ''}`,
        true,
      );
    } else {
      push('deliverable', '', false);
    }

    // 覆盖完成（条件字段）：只如实展示，不新增交互（方案 §5 S1 红线）。
    const override = completion?.override ?? null;
    if (override) {
      const prev = override.previousAcceptance ?? null;
      const reason = String(override.reason ?? '').trim() || '未填覆盖原因';
      push('override', `${reason}（原验收 ${n(prev?.passedTotal)}/${n(prev?.criteriaTotal)}，未重判）`, true);
    }

    // 目标达成：完成 ≠ 达成（premature / goal_achieved 既有口径，如实分说，不猜）。
    const achieved = completion?.goalAchieved ?? null;
    const premature = completion?.premature === true;
    const goalEvidence = String(completion?.goalEvidence ?? '');
    if (achieved === true) {
      push('goalVerdict', '已达成', true);
    } else if (achieved === false) {
      push(
        'goalVerdict',
        premature && (goalEvidence === 'acceptance_passed' || goalEvidence === 'acceptance_passed_with_waivers')
          ? '验收已过·被迫收尾'
          : '未达成',
        true,
      );
    } else if (premature) {
      push('goalVerdict', '被迫收尾（达成未判定）', true);
    } else {
      push('goalVerdict', '', false);
    }
  }

  // ── failed：失败了——看「真因原文、两条重试路」 ──────────────────────────────
  else {
    // 失败原因：账上的失败真因原文（context_json.failure_reason；截 100 字，全文在事件时间线）。
    const reason = String(input.failureReason ?? '').trim();
    push('failureReason', clip(reason, 100), reason.length > 0);

    // 重试路径：两条路的结果都摆出来（按钮本就在操作栏/档案组建议卡，只指路不新增交互）。
    push('retryPath', '「恢复（保留对话）」继续跑 · 「重试（清空重跑）」从零再来（本页操作栏）', true);
  }

  // 出口不变量：字段恒 ⊆ STATE_FIELD_KEYS[bucket]（条件字段不满足时少、不会多），
  // 故字段数上限由词表一处锁定（组件模块加载时断言每桶 ≤ MAX_FIELDS_PER_STATE）。
  return { bucket, fields };
}
