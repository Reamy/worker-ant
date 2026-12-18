/**
 * 步数预算：上限怎么定、撞顶怎么算、撞顶了怎么说——**一处真源**（zx_20260916_1 M4 / #5）。
 *
 * 为什么单独成模块：这三条原先是**内联**在 agent-executor 的巨型函数里（`maxSteps` 公式）或
 * 干脆不存在（撞顶判定与告知）。内联的判据 rr 碰不到，只能自造等价入参去断言——那样的断言
 * 是在自我印证，不是在验生产。抽成纯函数（零 electron / 零 DB / 零 IO）后，rr 跑的就是
 * 生产同一份实现。
 *
 * ## 两把尺**刻意不同，勿合并**（下轮若想"归一"，先读这段）
 *
 * - `stepsCapReached`（本模块）：`stepCount >= maxSteps`。语义是**已经**被上限所截——用于**交付文本里的断言**，
 *   必须为真才准写。
 * - `agent-executor` 里的 `prematureEnd` / `wasPremature`：`stepCount >= maxSteps - 2`。语义是**可能**被截
 *   （留 2 步给收尾），是**闸门/标记**用的缓冲，件件都要求"铁证"会把两件确有其事的截断漏掉。
 *
 * 合并二者只有两条路：把"可能"写成"已"（交付文本变假），或把闸门收窄到 `>= maxSteps`（改语义、放松了拦截）。
 * 两条都不取。故并列实现，各自命名把语义写进方法名。
 */

import { PAUSE_REASON_QUALITY_BELOW_BAR, pauseReasonLabel } from './pause-reason.js';

/** 步数上限：基准步数 × 项目规模系数，与估时步数的 1.5 倍**取大**。
 *
 * 取大的理由（承 A2）：`base` 是原型/学习策略的**经验值**，`sizeMultiplier` 只看文件数；
 * 而 `task_estimate.steps` 是**本任务同类历史样本**的加权平均步数（`:3014` 写入）。三者都不代表本任务上限，
 * 取大是"至少给足历史同类所需的 1.5 倍"——宁可多给步数让模型自己停，也不要因上限把任务腰斩
 * （与 `:2767` 既有注释"历史平均步数不代表上限"同尺）。
 *
 * `estSteps <= 0`（无历史样本 / 缺 `task_estimate`）⇒ 右项为 0，`max` 落回 `round(base × mult)` 原值。
 * **不给缺失估时兜底一个默认步数**——没有许诺者的数字不得凭空造出（承 zx_20260910_6 口径）。
 *
 * zx_20261021_4 批四：「恢复续额」`bonusSteps` 加在取大结果**之上**（不复与它取大）——
 * 续额的语义是"在上一轮实际用尽的上限之外，再加这么多步"，不是"换一个更宽松的公式再算一遍"。
 * 真库标本 `03c71f39`：估算 40 步、实跑 90 步撞顶；用户恢复一次、原样再撞一次——上限成了天花板而非预算。 */
/** zx_20261201_2 B2：把本次步数上限落账（收口判"探索是否撞顶"用；不在 finalize 重算公式）。 */
export function recordMaxSteps(
  db: { prepare(sql: string): { run(...args: unknown[]): unknown } },
  taskId: string,
  maxSteps: number,
  grantLimit?: number,
): void {
  try {
    if (typeof grantLimit === 'number' && Number.isFinite(grantLimit)) {
      // zx_20261212_1 P2（A-F18）：顺带把「续额上限」写进 ctx（设置驱动），供 grant/autoResume 纯函数读取。
      db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json,'{}'), '$.max_steps', ?, '$.step_cap_grant_limit', ?) WHERE id = ?").run(maxSteps, grantLimit, taskId);
      return;
    }
    db.prepare("UPDATE wa_tasks SET context_json = json_set(COALESCE(context_json,'{}'), '$.max_steps', ?) WHERE id = ?").run(maxSteps, taskId);
  } catch { /* 落账 best-effort */ }
}

/** zx_20261201_2 B1：规划子档的 base/封顶（纯函数，执行体只调这两句）。 */
export function planProfileBaseMaxSteps(planProfile: boolean, adaptiveMaxSteps: number): number {
  return planProfile ? Math.max(40, adaptiveMaxSteps) : adaptiveMaxSteps;
}
export function capPlanProfileMaxSteps(planProfile: boolean, maxSteps: number): number {
  return planProfile ? Math.min(60, maxSteps) : maxSteps;
}

export function resolveMaxSteps(baseMaxSteps: number, sizeMultiplier: number, estSteps: number, bonusSteps = 0, milestoneCount = 0): number {
  const base = Math.max(Math.round(baseMaxSteps * sizeMultiplier), estSteps > 0 ? Math.ceil(estSteps * 1.5) : 0);
  const bonus = Number.isFinite(bonusSteps) && bonusSteps > 0 ? Math.ceil(bonusSteps) : 0;
  // zx_20261130_5 S6：一个任务覆盖多个里程碑时（真标本 M3 = S2+S3+S7），每个额外里程碑 +20 步，
  //   上限 5 个额外（+100）——只做有界补偿，不把全局上限抬成无限；单里程碑/旧调用（0）逐字不变。
  const extra = Number.isFinite(milestoneCount) && milestoneCount > 1
    ? Math.min(5, Math.floor(milestoneCount) - 1) * 20
    : 0;
  return base + bonus + extra;
}

/**
 * zx_20261104_1 M4（G4 · 管子·权修「取于民有度」）: **探索配额按总步数派生**，让"改+验"有位置。
 *
 * 病根：探索配额写死 soft 12 / hard 20（`tool-registry.ts` 的 `SHELL_EXPLORE_QUOTA`），而 `analysis`
 * 原型的总步数只有 18、`conversation` 只有 10——**配额比总步数还大**，等于没设上限；探路可以吃掉
 * 大半预算，留给收尾（写产出+验证）的步数极少。
 *
 * 比例按原型取（读活更费步：research 最宽）。
 * 软线比硬线**再多留一档**（`hard-1`），避免同一步里软告警与硬拦同时触发、模型没有缓冲。
 *
 * zx_20261124_3 批5「器」（维特根斯坦·家族相似）：**硬线上限按原型分档**，不再对所有形态一律 20。
 * 病根（真标本 2026-11-24）：71 步的 `code` 修复任务撞满固定 `hard=20`（`exploration_limit` 6 次），
 * 而改动+验证类任务本来就需要更多次读文件/搜索。分档只抬高 `code`/`configuration`（30），
 * 其它形态仍是 20——`analysis`/`conversation` 这类小步数原型的边界**逐值不变**。
 * 注意：`steps < 40` 时两种原型的派生值都到不了 20 以上，故小步数边界与旧式逐项相同。
 */
export const EXPLORATION_QUOTA_RATIO: Record<string, number> = {
  code: 0.5, analysis: 0.5, configuration: 0.5, conversation: 0.5,
  document: 0.6, research: 0.8,
  // zx_20261201_2 B2：规划子档（不是 archetype，仅作为配额派生键）——大仓盘点比单篇文档更费探索。
  plan_profile: 0.8,
  // zx_20261213_3 S3：界面交互与编码同档（要跨多个组件/样式文件读数）；视觉设计比文档宽一点
  //   （要对照多屏截图与规范原文）。两者都不抬硬线上限——有界补偿，不是无限配额。
  ui: 0.5,
  design: 0.6,
};

/** 探索硬线的**原型上限表**（唯一真源）；表外原型走 {@link EXPLORATION_HARD_CAP_DEFAULT}。 */
export const EXPLORATION_HARD_CAP: Record<string, number> = {
  // zx_20261203_6 S2-B「度」：30 → 40。真标本（怡寿里 S6，130 步、5 仓）：首轮把 30 用光后，
  //   续跑轮次仍被拒 11 次（其中 4–5 次是判据误判，已在 S2-A 修）。多仓 code 任务确实需要更多次
  //   只读盘点；40 仍受 ratio=0.5 × 步数派生约束，不抬成无限，小步数原型逐值不变。
  // zx_20261218_13 B6（M-20）：40 → 48。S2（code，估 87 步）约 90 秒打满 40 次；ratio=0.5×87=44
  //   被 cap 40 压住。抬到 48 让 87/96 步 code 按比例（44/48）拿到，40 步仍 20、80 步仍 40（不变）。
  code: 48,
  configuration: 30,
  // zx_20261127_4 B3-a「度」：`research` 的 ratio 是**最高一档**（0.8），可上限一直卡在 20 ⇒ 对 ≥25 步的
  //   研究类任务，比例**从未生效**（`min(20, ceil(25×0.8)) = 20`）。真标本 `06f9ecf0`：29 页界面盘点，
  //   12 次就被软告警"立即停止探索"，最终只抽查了 3 处标题写法。抬到 30 与 code 同档，让 0.8 真正起作用。
  // zx_20261204_9 S9「度」：30 → 36，与 `plan_profile` 同档。41 步研究任务 `ceil(41×0.8)=33` 此前被
  //   cap=30 压住；抬到 36 后 41 步拿到 33、45 步拿到 36（45×0.8=36）。小步数（≤37）派生值仍 <30，
  //   逐值不变；仍受 ratio 约束，不是无限配额。
  research: 36,
  // zx_20261201_2 B2：规划子档上限 36（40 步派生 32、60 步派生 36）；仍是有界补偿，不是无限配额。
  // zx_20261218_12 S7（M-03）：36 → 48。真标本（zx_20261218_12 规划任务，60 步）91 秒打满 36 次探索，
  //   而 ratio=0.8 本该派生出 48——上限把比例压住了。抬到 48 后：60 步拿到 48（比例首次生效）、
  //   40 步仍 32、45 步仍 36（45×0.8=36）；仍是 ratio×步数 的有界派生，不是无限配额。
  plan_profile: 48,
  // zx_20261213_3 S3：界面交互的硬线抬到 30（与 configuration 同档）——真标本里改一处交互常要
  //   串好几处组件/样式/文案；仍受 ratio=0.5 × 步数派生约束（30 步 ⇒ 15，远未触顶）。
  ui: 30,
};

/** 表外原型的硬线上限（与分档前的固定值相同：不是"没给上限"，是这一类只给 20）。 */
export const EXPLORATION_HARD_CAP_DEFAULT = 20;

/** 按**自有键**查表（`archetype` 来自任务账，`constructor` 这类原型键不得冒充表项）。 */
function tableNumber(table: Record<string, number>, key: string | undefined, fallback: number): number {
  return key && Object.prototype.hasOwnProperty.call(table, key) ? table[key]! : fallback;
}

export function resolveExplorationQuota(maxSteps: number, archetype?: string): { soft: number; hard: number } {
  const steps = Math.max(0, Math.floor(Number(maxSteps)) || 0);
  const ratio = tableNumber(EXPLORATION_QUOTA_RATIO, archetype, 0.5);
  const cap = tableNumber(EXPLORATION_HARD_CAP, archetype, EXPLORATION_HARD_CAP_DEFAULT);
  const hard = Math.min(cap, Math.max(6, Math.ceil(steps * ratio)));
  const soft = Math.min(12, hard - 1, Math.max(4, Math.floor(steps * ratio * 0.6)));
  return { soft, hard };
}

/**
 * zx_20261204_9 S9「度」：探索配额的**派生键**由一处决定（供 `exec-step` 的两处调用共用）。
 *
 * 病根：规划父任务拆出的子任务是 `research`/`code` 等普通形态，它们只认自己的 `archetype`，
 * 拿不到规划档更宽的探索预算；同一个 41 步研究子任务无论是不是在写方案，都按 `research`
 * 的 30（旧值）封顶。于是"写方案"这类需要多轮盘点大仓的活，被普通研究任务的边界卡住。
 *
 * 判定顺序（**父任务只读查询一次**）：
 *   1. 本任务自身 `planProfile` ⇒ `'plan_profile'`；
 *   2. 无父任务 / 父行不存在 / 读失败 ⇒ 非规划，回 `archetype`（**不阻断执行**）；
 *   3. 父 `context_json.plan_profile === true` ⇒ `'plan_profile'`；
 *   4. 父 `description` 命中方案命名规则（`plans/improve` / `命名规则` / `实施方案计划`）⇒ `'plan_profile'`。
 *
 * 只读、零副作用；`db` 用结构型，rr 可直接喂 `node:sqlite` 或 better-sqlite3。
 */
export interface QuotaKeyDb {
  prepare(sql: string): { get(...args: unknown[]): unknown };
}

const PLAN_PARENT_DESC_RE = /plans\/improve|命名规则|实施方案计划/;

export function quotaKeyOfTask(
  db: QuotaKeyDb,
  taskId: string,
  planProfile: boolean | undefined,
  archetype: string,
): string {
  if (planProfile) return 'plan_profile';
  try {
    const row = db.prepare('SELECT parent_task_id FROM wa_tasks WHERE id = ?').get(taskId) as
      | { parent_task_id?: unknown }
      | undefined;
    const parentId = String(row?.parent_task_id ?? '').trim();
    if (!parentId) return archetype;
    const parent = db.prepare('SELECT description, context_json FROM wa_tasks WHERE id = ?').get(parentId) as
      | { description?: unknown; context_json?: unknown }
      | undefined;
    if (!parent) return archetype;
    let ctx: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(String(parent.context_json ?? '{}'));
      ctx = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
    } catch {
      ctx = null;
    }
    if (ctx?.plan_profile === true) return 'plan_profile';
    if (PLAN_PARENT_DESC_RE.test(String(parent.description ?? ''))) return 'plan_profile';
    return archetype;
  } catch {
    // 读父行失败按非规划处理，绝不阻断执行。
    return archetype;
  }
}

/**
 * zx_20261021_4 批四：撞顶时**发一次续额**——把本次上限计入 `step_budget_bonus`，至多 {@link STEP_CAP_GRANT_LIMIT} 次。
 *
 * 有界是硬约束：无界续额等于"上限不存在"，一次模型死循环就能把 token 烧穿。
 * 三次封顶后 `granted=false`，恢复仍是原上限——此时人该做的是核验产出或拆小任务，不是再点一次恢复。
 *
 * zx_20261120_2 M4「度」：第二个参数是**基础上限**（不含已经累计的 `step_budget_bonus`），
 *   不是当前有效上限。此前调用方传的是 `resolveMaxSteps(...)` 的结果（已含续额）⇒
 *   74 → 148 → 296 复利增长，标本两次就拿到 225 步、估时只有 49 步。传基础值后
 *   三次续额累计至多 3×基础，与"至多 3 次"一起构成真正的有界。
 *
 * 直接改传入的 `ctxJson`（调用方负责落库），返回本次结果供文案与账目使用。 */
export const STEP_CAP_GRANT_LIMIT = 3;

/**
 * zx_20261212_1 P2（A-F18）：续额次数上限**可配**——读任务 ctx 顶层 `step_cap_grant_limit`（0..9，缺省 {@link STEP_CAP_GRANT_LIMIT}）。
 *   `recordMaxSteps` 在 run 初把设置值写进 ctx；纯函数从 ctx 读，保持零 DB 依赖。
 */
export function resolveGrantLimit(ctxJson: unknown): number {
  const raw = ctxJson && typeof ctxJson === 'object' ? (ctxJson as Record<string, unknown>).step_cap_grant_limit : undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return STEP_CAP_GRANT_LIMIT;
  return Math.min(9, Math.floor(n));
}

export interface StepCapGrantResult {
  /** 累计续额（步） */
  bonus: number;
  /** 本次新增的续额（未发为 0） */
  grantedSteps: number;
  granted: boolean;
  /** 含本次在内的续额次数 */
  grants: number;
  limit: number;
}

export function grantStepBudgetOnCapHit(ctxJson: unknown, baseMaxSteps: number): StepCapGrantResult {
  const o = ctxJson && typeof ctxJson === 'object' ? ctxJson as Record<string, unknown> : null;
  const grants = Math.max(0, Math.floor(Number(o?.step_cap_grants) || 0));
  const bonus = Math.max(0, Math.floor(Number(o?.step_budget_bonus) || 0));
  const limit = resolveGrantLimit(o);
  if (!o || !(baseMaxSteps > 0) || !Number.isFinite(baseMaxSteps)) {
    return { bonus, grantedSteps: 0, granted: false, grants, limit };
  }
  if (grants >= limit) return { bonus, grantedSteps: 0, granted: false, grants, limit };
  const grantedSteps = Math.ceil(baseMaxSteps);
  const nextBonus = bonus + grantedSteps;
  const nextGrants = grants + 1;
  o.step_budget_bonus = nextBonus;
  o.step_cap_grants = nextGrants;
  return { bonus: nextBonus, grantedSteps, granted: true, grants: nextGrants, limit };
}

export interface StepCapHitInput {
  maxSteps: number;
  stepCount: number;
  /** 本次 run 开始时从 context 读到的已累计续额（用于反推基础上限）。 */
  stepBudgetBonus: number;
}

export interface StepCapHitResult {
  grant: StepCapGrantResult;
  continuation: StepCapContinuation | null;
  baseForGrant: number;
}

/**
 * 撞顶当刻的**唯一落账口**（zx_20261120_2 M4「度」）：按基础上限发续额并写 `step_cap_hit`。
 * 首次基础 = 当前上限 － 已累计续额；后续沿用首次记下的 `base_max_steps`（不随复利抬高）。
 */
export function recordStepCapHit(ctxJson: Record<string, unknown>, input: StepCapHitInput): StepCapHitResult {
  const prevHit = (ctxJson.step_cap_hit ?? {}) as { base_max_steps?: unknown };
  const prevBase = Number(prevHit.base_max_steps);
  const baseForGrant = Number.isFinite(prevBase) && prevBase > 0
    ? prevBase
    : Math.max(0, input.maxSteps - input.stepBudgetBonus);
  const grant = grantStepBudgetOnCapHit(ctxJson, baseForGrant);
  ctxJson.step_cap_hit = {
    count: grant.grants,
    steps: input.stepCount,
    max_steps: input.maxSteps,
    base_max_steps: baseForGrant,
    resume_bonus: grant.granted ? grant.grantedSteps : null,
    at: new Date().toISOString(),
  };
  return { grant, continuation: stepCapContinuationOf(ctxJson), baseForGrant };
}

/** 上一次撞顶留下的续额账（`ctx.step_cap_hit`）；没撞过顶 ⇒ `null`。 */
export interface StepCapContinuation {
  grantedSteps: number;
  granted: boolean;
  grants: number;
  limit: number;
}

export function stepCapContinuationOf(ctxJson: unknown): StepCapContinuation | null {
  const hit = (ctxJson as { step_cap_hit?: Record<string, unknown> } | null | undefined)?.step_cap_hit;
  if (!hit || typeof hit !== 'object') return null;
  const grantedSteps = Math.max(0, Math.floor(Number(hit.resume_bonus) || 0));
  const grants = Math.max(0, Math.floor(Number(hit.count) || 0));
  return { grantedSteps, granted: grantedSteps > 0, grants, limit: resolveGrantLimit(ctxJson) };
}

/** 撞顶续额的如实告知：**发没发、发多少、还能不能发**，三者都要说出来。 */
export function buildStepContinuationNote(c: StepCapContinuation): string {
  return c.granted
    ? `[步数续额] 本次上限已计入续额：恢复后将获 ${c.grantedSteps} 步续额（第 ${c.grants}/${c.limit} 次），可点「恢复继续」按原目标接着做。`
    : `[步数续额已用尽] 续额已用满 ${c.limit} 次，恢复不会再增加步数上限——请核验已产出的内容后人工收口，或把剩余工作拆成更小的任务。`;
}

/**
 * zx_20261217_5 B1（M-16）：撞步数上限暂停时的**收口指导语唯一真源**。
 *
 * 病根（S1 真标本）：`exec-close` 先写「已暂停待人工：请核验产出后"恢复继续"」，6 秒后调度器
 * 又按 `shouldAutoResumeOnStepCap` 自动续跑——同一件事两句话互相否认。
 * 故：当自动续跑确实会发生时，明示「系统将自动续跑（第 n/limit 次，续额 N 步）——无需人工点恢复」；
 * 否则保持既有「已暂停待人工：请核验产出后"恢复继续"或"标记完成"」+ 续额说明。
 */
export function prematurePauseGuidance(autoResumeDue: boolean, c: StepCapContinuation | null): string {
  if (autoResumeDue && c?.granted) {
    return `已按未达标准暂停；系统将自动续跑（第 ${c.grants}/${c.limit} 次，续额 ${c.grantedSteps} 步）——无需人工点恢复，续跑后请按原目标完成并收口。`;
  }
  const contNote = c ? ` ${buildStepContinuationNote(c)}` : '';
  return `已暂停待人工：请核验产出后"恢复继续"或"标记完成"。${contNote}`;
}

/**
 * zx_20261218_12 S7（M-12）：`[收口复核]` 行是否该宣告「（系统将自动续跑，无需人工恢复）」。
 *
 * 病根：收口复核行在**任何** prematureEnd 下都按 `autoResumeDue` 追加这句——而按完成收口
 * （`willCompleteByRunClose=true`，任务已被标 completed）时调度器**不会**再来续跑。同一屏
 * 上「已完成」与「系统将自动续跑」并存 = 假话。
 *
 * 判据同源：`autoResumeDue` 仍取自 `shouldAutoResumeOnStepCap`（与调度器同一真源）；
 *   此处只加一条——**只有会走 暂停 + 自动续跑 分支时才宣告**。空串 = 不追加（按完成收口）。
 */
export function closeReviewAutoResumeHint(o: {
  autoResumeDue: boolean;
  willCompleteByRunClose: boolean;
}): string {
  return o.autoResumeDue && !o.willCompleteByRunClose ? '（系统将自动续跑，无需人工恢复）' : '';
}

/**
 * zx_20261218_13 B7（M-27）：**本 run 最终是否会按完成收口**的唯一纯判据。
 *
 * 病根：S7 的 `willCompleteByRunClose = hasRunOutput && score>=60` 未计入 `finalizeRunClose` 的验收闸——
 *   验收 unjudged 完成分封顶恰为 **60**（`ACCEPTANCE_UNJUDGED_SCORE_CAP`），随后仍会因「验收未判成」暂停，
 *   而 `[收口复核]` 已写「按完成收口」且省掉自动续跑提示。现把验收 verdict 与子任务闸并入同一判据，
 *   供 exec-close 与测试同读。
 *   口径：有本轮产出 ∧ 分≥60 ∧ 无待处置子任务（失败/未完成/未达）∧ closeVerdict 不是 unjudged/failed
 *   ⇒ 才会走到 completed。`not_checked`（无题目/无判据）不阻断（与 finalizeRunClose 同尺）。
 */
export function runCloseWillComplete(o: {
  hasRunOutput: boolean;
  qualityScore: number;
  closeVerdict: string;
  childrenPending?: boolean;
  unmetChildren?: boolean;
}): boolean {
  if (!o.hasRunOutput) return false;
  if (!(Number(o.qualityScore) >= 60)) return false;
  if (o.childrenPending === true || o.unmetChildren === true) return false;
  if (o.closeVerdict === 'unjudged' || o.closeVerdict === 'failed') return false;
  return true;
}

/**
 * zx_20261218_12 S7（M-12）：被迫收尾但本轮已有产出时的**如实注记**（唯一文案真源）。
 *
 * 病根：验收 passed（如 6/6）却与「[已完成·未经验收]」并存——账上明明判过且通过。
 *   · 验收 `passed` ⇒ `[已完成·验收通过·被迫收尾] …（验收 passed（N/N）…）`；
 *   · 无验收 / 未判 / 未通过 ⇒ 保留既有 `[已完成·未经验收]`（不把没判过的说成通过）。
 * 两条都带「目标达成因被迫收尾不宣告」——分数够也不替人宣告“达成”。
 */
export function buildPrematureCloseNote(o: { verdict: string; passedN: number; total: number }): string {
  if (o.verdict === 'passed') {
    return `[已完成·验收通过·被迫收尾] 预算/步数已到顶但本轮已有产出，按完成收口（验收 passed（${o.passedN}/${o.total}）；目标达成因被迫收尾不宣告）。`;
  }
  return '[已完成·未经验收] 预算/步数已到顶但本轮已有产出，按完成收口（目标达成因被迫收尾不宣告）。';
}

/**
 * zx_20261022_3 批十二（毛选·实事求是）：**撞顶续额是否该自动续跑**。
 *
 * 病根（真标本 1ec0a89a）：引擎撞顶当刻已发续额（`step_budget_bonus=86`），任务却停在 paused
 * 等人工点「恢复继续」——续额发了不用，等于没发。本判据只认"**引擎自己发过的那一笔**"：
 * `step_cap_hit.resume_bonus > 0` ∧ 未标记 `auto_resumed` ∧ 次数未到上限。
 * 三条任一不成立即 `due=false`，绝不把"续额用尽/从未撞顶"的任务偷偷拉起。
 *
 * zx_20261104_1 M9（G9 · 人的决定，不能被「续额」替人取消）：**停因白名单**。
 * 只有引擎因撞顶而停的那一次（`pause_reason='quality_below_bar'`，原标本 `1ec0a89a` 实测即此值）
 * 才可能自动续跑；用户中止、等输入、等确认、等子、策略暂停等**一律不替人重启**——
 * 续额账还在，但不替用户做"继续"的决定。人一接管（`settlePause(clear=true)` / `resumeWithQuota`）
 * 即作废这笔自动续跑许诺（`voidStepCapAutoResume`），此后旧账不再拉起。
 */
export function shouldAutoResumeOnStepCap(ctxJson: unknown): { due: boolean; reason: string; grants: number; limit: number } {
  const o = ctxJson && typeof ctxJson === 'object' ? ctxJson as Record<string, unknown> : null;
  const hit = o?.step_cap_hit as Record<string, unknown> | undefined;
  const grants = Math.max(0, Math.floor(Number(o?.step_cap_grants) || 0));
  const limit = resolveGrantLimit(o);
  if (!hit || typeof hit !== 'object') return { due: false, reason: '本轮无撞顶账', grants, limit };
  if (hit.auto_resumed) return { due: false, reason: '本次撞顶已自动续跑过', grants, limit };
  const resumeBonus = Math.max(0, Math.floor(Number(hit.resume_bonus) || 0));
  if (resumeBonus <= 0) return { due: false, reason: '续额已用尽（未发新额度）', grants, limit };
  if (grants > limit) return { due: false, reason: `续额次数 ${grants} 已超上限 ${limit}`, grants, limit };
  const pauseReason = typeof o?.pause_reason === 'string' ? o.pause_reason.trim() : '';
  if (pauseReason !== PAUSE_REASON_QUALITY_BELOW_BAR) {
    const why = pauseReason ? pauseReasonLabel(pauseReason) : '未记录';
    return { due: false, reason: `停因是${why}，不自动续跑`, grants, limit };
  }
  return { due: true, reason: `已发 ${resumeBonus} 步续额（第 ${grants}/${limit} 次），自动续跑`, grants, limit };
}

/** 步数**确实**撞顶：本步执行到上限即止（`stepCount` 计的是已完成步数，故"用满"即 `>= maxSteps`）。
 *
 * 只用于"可以对外断言"的场合（交付文本）。闸门/标记的"可能撞顶"请用 agent-executor 里的 `maxSteps - 2` 那把尺。 */
export function stepsCapReached(maxSteps: number, stepCount: number): boolean {
  return maxSteps > 0 && stepCount >= maxSteps;
}

/**
 * zx_20260922_1 M6（F8）· 「预算到没到顶」的**唯一判据**——放行侧与禁用侧读的是**同一个 `band`**。
 *
 * **病根**（真库标本 `a290ae2b`）：同一句"预算爆没爆"，两处读不同的表。
 * 禁用侧按 `max(tokenBand, costBand)` **双尺取严**（费用尺爆表即禁工具），
 * 而放行侧（`tools/control.ts` 的 `forcedByBudget`、本文件消费者 `prematureEnd`）只读 **Token 尺**的
 * `budget_usage_ratio` ⇒ 费用尺 109% 把 `bash`/`read_file`/`edit_file` 全禁光的同时，
 * 闸门判"没到顶（14%）"照常拦收口 —— **干不了活 + 不许收口** 同时成立 = 夹死。
 *
 * **真源**是 `context_json.budget_warn_band`（`agent-executor.ts` 预算追踪段**一处**算出并写回）。
 * 取 `>= 4`：band 4 = 95% 档，正是系统**首次宣告「预算超限」**、开始禁探索类工具的那一档；
 * band 5 = 98% 档（硬上限，连 read/execute 一并禁）。判据取**首次宣告**那一档，
 * 因为"放行"是为了解开死结、不是为了等到更晚。
 *
 * **兼容性**：此式是旧式 `budget_usage_ratio >= 0.95` 的**严格超集**——
 * 旧式 ⟺ `tokenBand >= 4`，而 `max(tokenBand, costBand) >= 4` 在 `tokenBand >= 4` 时必然成立。
 * ⇒ **没有任何一处原先放行的收口现在会变得不放行**；新增放行的恰是"费用尺到顶而 Token 尺未到"这一病态情形。
 */
export const BUDGET_BAND_CAP = 4;

export function budgetCapReached(ctxJson: unknown): boolean {
  const band = Number((ctxJson as { budget_warn_band?: unknown } | null | undefined)?.budget_warn_band) || 0;
  return band >= BUDGET_BAND_CAP;
}

/**
 * zx_20261130_4 S5「知足」：步数撞顶时的**剩余工作**取哪一段。
 *
 * 病根（真标本 M1 `89e0ccd5`）：旧接线把 `ctxJson.task_goal.goal` **整段**当"剩余工作"，
 * 而 M1 的产出已在盘上——提示却说"整个 M1 还没做"，既误导执行体也误导用户。
 *
 * 优先级：working_memory（本任务当前进度）→ history_summary（压缩后的进度）→ last_step（本轮末步文本）。
 * **刻意不回退 goal**——goal 是"要做什么"，不是"还剩什么"；没有进度就如实说"请核验已产出内容"。
 */
export interface StepCapProgress {
  goal?: string;
  workingMemory?: string;
  historySummary?: string;
  lastStep?: string;
}

export function stepCapRemainingText(progress: StepCapProgress): string {
  const pick = [progress.workingMemory, progress.historySummary, progress.lastStep]
    .map((v) => String(v ?? '').trim())
    .find((v) => v.length > 0);
  return pick ? pick.replace(/\s+/g, ' ').slice(0, 500) : '';
}

/** 从任务上下文取进度（调用方只传 ctx + 本轮末步；取哪几格只在此一处）。 */
export function stepCapRemainingFromCtx(ctxJson: Record<string, unknown>, lastStep: string): string {
  return stepCapRemainingText({
    goal: String((ctxJson.task_goal as { goal?: string } | undefined)?.goal || ''),
    workingMemory: typeof ctxJson.working_memory === 'string' ? ctxJson.working_memory : '',
    historySummary: typeof ctxJson.history_summary === 'string' ? ctxJson.history_summary : '',
    lastStep,
  });
}

/**
 * zx_20261213_3 S5「早点收口」：**「是否该收口」判定的唯一一处**（承接 zx_20261213_1 F24）。
 *
 * 病根（治 T5）：连续只读步的触发阈值原先硬写在 `exec-step.ts` 里（`readOnlySteps === 20`），
 *   一处数字既当判据又当文案参数——用户改不了，rr 也只能按字面 grep 钉住。
 * 现在把阈值（缺省 20，可经 setting `engine.conclude_readonly_steps` 覆盖）、
 *   触发判据、提示文案**三件都收在本模块**（纯函数，零 DB / 零 IO，rr 直跑生产同一份）。
 *
 * 语义：连续只读探索步（`readOnlySteps`，写入类工具/收尾步归零）**达到或超过**阈值即该提示收口。
 *   「超过」也算——注入方负责只注入一次（用 `concludeHintDue` 的等值语义或自带 fired 标记），
 *   本函数只回答「按阈值算，此刻是不是到了该收口的水位」。
 */
export const CONCLUDE_READONLY_STEPS_DEFAULT = 20;
/** 允许的最小阈值（低于 3 步会把「先看一眼」都算成应该收口，反而逼迫模型瞎写）。 */
export const CONCLUDE_READONLY_STEPS_MIN = 3;
/** 允许的最大阈值（上限对齐探索硬上限的量级，再大就等于永不开腔）。 */
export const CONCLUDE_READONLY_STEPS_MAX = 200;

/** 阈值解析：缺省 20；setting 里的值非法（非数/越界）一律回落缺省，**不把脏值当阈值**。 */
export function resolveConcludeReadOnlySteps(raw?: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return CONCLUDE_READONLY_STEPS_DEFAULT;
  const v = Math.floor(n);
  if (v < CONCLUDE_READONLY_STEPS_MIN || v > CONCLUDE_READONLY_STEPS_MAX) return CONCLUDE_READONLY_STEPS_DEFAULT;
  return v;
}

/** 「连续只读步到阈值了」——本判定只此一处（≥ 阈值即到）。 */
export function shouldInjectConcludeHint(readOnlySteps: number, threshold: number): boolean {
  const steps = Number(readOnlySteps);
  const limit = resolveConcludeReadOnlySteps(threshold);
  return Number.isFinite(steps) && steps > 0 && steps >= limit;
}

/** 收口提示的文案（与「是否该收口」同模块，改口径不必两处找）。 */
export function buildConcludeHintText(readOnlySteps: number, threshold?: number): string {
  const limit = resolveConcludeReadOnlySteps(threshold);
  return `[只读提示] 已连续 ${readOnlySteps} 步只读探索且未写入（阈值 ${limit} 步）；请直接用 write_file 写出产出/改动，或按现有信息收口，不要等步数触顶。`;
}

/**
 * zx_20261218_3 S1「零产出只读链升级闸」：连续只读提示的**三级升级**（纯函数，零 DB / 零 IO）。
 *
 * 病根（M-03 · 真事故 `fc4e262d`）：20 步时 `[只读提示]` 只响 1 次，之后 40 步仍纯只读，
 *   直到 `max_steps=60` 撞顶、零产出（5,770,942 tokens / ¥11.66）；一次提示不带剩余步数、也不再升级。
 *
 * 三级梯度（T = 阈值，缺省 20）：
 *   L1（≥ T）   —— 与现状 `buildConcludeHintText` **逐字一致**；
 *   L2（≥ 2T）  —— 仍未写入，带「已用 X/Y 步（剩 R 步）」；
 *   L3（≥ 3T 或 stepsUsed ≥ 0.9 × maxSteps）—— 收口窗口，步数即将触顶。
 * `maxSteps` 未设（0 / 缺省）⇒ 不写步数、不编「剩 R 步」。
 * 「每级只响一次」由注入方按单调级别 `concludeHintLevel` 判（本函数只回答「此刻是哪一级」）。
 * 不改步数上限、不自动暂停——本函数只出文案，不做任何处置。
 */
export interface ConcludeHintCtx {
  /** 本轮已用步数（当前 attempt 的 stepCount；与 maxSteps 同尺）。 */
  stepsUsed?: number;
  /** 本轮步数上限；未设（0 / undefined）⇒ 不编步数。 */
  maxSteps?: number;
}

export interface ConcludeHintEscalation {
  /** 0 = 未到阈值（不注入）；1/2/3 = 对应升级级别。 */
  level: 0 | 1 | 2 | 3;
  /** 注入文案；level=0 时为空串。 */
  text: string;
}

export function buildConcludeHintEscalation(
  readOnlySteps: number,
  threshold?: number,
  ctx?: ConcludeHintCtx,
): ConcludeHintEscalation {
  const steps = Number(readOnlySteps);
  const limit = resolveConcludeReadOnlySteps(threshold);
  if (!shouldInjectConcludeHint(steps, limit)) return { level: 0, text: '' };
  const used = Math.max(0, Math.floor(Number(ctx?.stepsUsed) || 0));
  const maxRaw = Number(ctx?.maxSteps);
  const hasMax = Number.isFinite(maxRaw) && maxRaw > 0;
  const maxSteps = hasMax ? Math.floor(maxRaw) : 0;
  // L3：≥ 3T 或 已用 ≥ 0.9×上限（即将触顶）——两者任一即到收口窗口。
  if (steps >= 3 * limit || (hasMax && used > 0 && used >= 0.9 * maxSteps)) {
    const usedPhrase = hasMax ? `，步数即将触顶（已用 ${used}/${maxSteps}）` : '，步数即将触顶';
    return {
      level: 3,
      text: `[只读提示·收口窗口] 已连续 ${steps} 步只读且零写入${usedPhrase}。下一步必须是 write_file（最小可交付）或收口，否则触顶后本轮产出不视为完整交付。`,
    };
  }
  // L2：≥ 2T 且仍未写入——带上已用/剩余步数（maxSteps 未设则不编数）。
  if (steps >= 2 * limit) {
    if (hasMax) {
      const remaining = Math.max(0, maxSteps - used);
      return {
        level: 2,
        text: `[只读提示·仍未写入] 已连续 ${steps} 步只读且零写入，已用 ${used}/${maxSteps} 步（剩 ${remaining} 步）。下一步请先 write_file 落最小可交付（或明确收口）；继续只读会在上限 ${maxSteps} 被截断。`,
      };
    }
    return {
      level: 2,
      text: `[只读提示·仍未写入] 已连续 ${steps} 步只读且零写入。下一步请先 write_file 落最小可交付（或明确收口）；不要继续只读。`,
    };
  }
  // L1：与现状逐字一致（复用 buildConcludeHintText，不造第二份文案）。
  return { level: 1, text: buildConcludeHintText(steps, limit) };
}

/** 撞顶时用来判「已提示 M 次仍零写入」的提示账（取自 `context_json.conclude_hint`）。 */
export interface StepCapConcludeHint {
  level?: number;
  /** 实际注入次数（缺省回落到 level：每级各响一次 ⇒ 次数 = 级别）。 */
  hintCount?: number;
  /** zx_20261218_4 B7：写账时的 runId（撞顶 note 只认本 run 的提示账，防跨 resume 残留误报）。 */
  runId?: string;
}

/** zx_20261218_4 B7（M-22）：取本 run 的 conclude_hint；runId 不符（上一 run 残留）⇒ undefined。 */
export function stepCapHintForRun(ctxJson: unknown, runId: string): StepCapConcludeHint | undefined {
  const h = (ctxJson && typeof ctxJson === 'object' ? (ctxJson as { conclude_hint?: unknown }).conclude_hint : undefined) as StepCapConcludeHint | undefined;
  if (!h || typeof h !== 'object') return undefined;
  if (String(h.runId ?? '') !== String(runId ?? '')) return undefined;
  return h;
}

/** 撞顶的如实告知——注入最终交付文本。
 *
 * 治的病（§1.5）：模型在步数用尽时被 SDK 截停，收尾文本只剩一句拼接的"开始 M0…开始 M2"，
 * 用户无从判断任务其实**没做完**，只当它做完了。故把"未完成、仅为上限所截"这句**事实**写进交付文本，
 * 并带上**进度里还没做完的部分**（由 `stepCapRemainingText` 派生，不是整段 goal），供人接手。
 *
 * `remaining` 为空则如实只说截断、不编"剩余工作"。
 *
 * zx_20261218_3 S1「撞顶如实」：可选第三参 `hint` 取自 `context_json.conclude_hint`——
 *   `level ≥ 2`（已提示过 L2 以上）且 `remaining` 为空时追加「本轮此前已提示 M 次仍零写入」；
 *   缺省 / `level < 2` / 有剩余工作时**逐字不变**（保既有 rr 的文案钉）。该句只在本处造，不另写第二份。 */
export function buildStepCapNote(maxSteps: number, remaining: string, hint?: StepCapConcludeHint): string {
  const rest = (remaining || '').trim();
  // A_20261205_5 F：不再断言「任务未完成」——本轮被截断是事实，但**任务是否完成以收口验收账为准**。
  //   真事故：S2 最后一条消息写「任务未完成」，收口却按 4/4 验收标了 completed，同一屏两句话打架。
  const baseNote = `[步数上限已到] 步数上限（${maxSteps}）已到：本轮被上限截断，**本轮产出不视为完整交付**。`
    + (rest ? `剩余工作：${rest}` : '请核验已产出的内容并决定是否恢复继续；完成与否以收口验收账为准。');
  const level = Math.floor(Number(hint?.level) || 0);
  if (level < 2 || rest) return baseNote;
  const times = Math.max(1, Math.floor(Number(hint?.hintCount) || level));
  return `${baseNote}本轮此前已提示 ${times} 次仍零写入。`;
}
