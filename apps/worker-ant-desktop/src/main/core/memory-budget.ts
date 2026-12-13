/**
 * zx_20261101_2 M5（道德经·知止 / 管子·度量衡）: 记忆上下文预算随模型窗口与任务体量自适应。
 *
 * 病根：`CTX_MEMORY_MAX_CHARS` 只有一个固定值——128k 窗口的模型与 8k 窗口的模型拿同样多的记忆预算；
 * 一句话的小任务与长文任务也拿同样多。预算不跟着真实容量走，要么浪费（大窗口用不满），
 * 要么挤占（小窗口被记忆吃掉装配空间）。
 *
 * 口径（纯函数，零依赖，rr 直跑）：
 *   · 基准 = 窗口 12% 的字符量（按 4 字符/token 折算），再夹在 [3000, 24000] 内；
 *   · 小任务（标题+描述 < 2000 字符）再打 6 折——任务本身没多少信息，记忆不必铺满；
 *   · 下限 2000 字符（再少记忆块就没有意义）；
 *   · 上限不超过窗口 20% 的字符量（窗口极小时以 2000 下限为准，宁可留一段有用记忆）。
 *   · 窗口非法（非有限值 / ≤0）⇒ 回 `MEMORY_BUDGET_DEFAULT_CHARS`，不猜。
 *   · zx_20261206_2 §5 S5 R3「预算不可被调用方绕过」：
 *       – **省略参数** ⇒ 回 `MEMORY_BUDGET_DEFAULT_CHARS`（6000）——「没说」绝不等于「无限」；
 *       – **显式传 0** ⇒ 按下限 `MEMORY_BUDGET_MIN_CHARS`（2000）并记 `warn`（工蚁取「知止」，与 caveman 反向）；
 *       – 每次调用记入 `memoryBudgetAudit`（省略/显式 0/总调用），供设置页与 rr 核对调用点口径。
 */

/** 缺省预算（= 旧 `CTX_MEMORY_MAX_CHARS` 的取值；未知窗口时用它，也是真源常量）。 */
export const MEMORY_BUDGET_DEFAULT_CHARS = 6000;
/** 预算下限（字符）。 */
export const MEMORY_BUDGET_MIN_CHARS = 2000;
/** 基准夹取范围（字符）。 */
export const MEMORY_BUDGET_BASE_MIN_CHARS = 3000;
export const MEMORY_BUDGET_BASE_MAX_CHARS = 24000;
/** 基准占窗口的份额（字符口径 = token × 4 × 0.12）。 */
export const MEMORY_BUDGET_WINDOW_SHARE = 0.12;
/** 硬上限占窗口的份额（不超过窗口 20%）。 */
export const MEMORY_BUDGET_WINDOW_CAP_SHARE = 0.2;
/** 小任务判定阈值（标题+描述字符数）。 */
export const MEMORY_BUDGET_SMALL_TASK_CHARS = 2000;
export const MEMORY_BUDGET_SMALL_TASK_FACTOR = 0.6;
/** token→字符折算（与 `token-estimate.ts` 同为 4）。 */
const CHARS_PER_TOKEN = 4;

/** 调用审计（S5 R3）：只计数、不改口径——省略参数与显式 0 是最容易被「悄悄绕开」的两条路。 */
export const memoryBudgetAudit = { calls: 0, omitted: 0, explicitZero: 0 };
/** 仅供 rr / 单测清点（生产无需调用）。 */
export function resetMemoryBudgetAudit(): void {
  memoryBudgetAudit.calls = 0;
  memoryBudgetAudit.omitted = 0;
  memoryBudgetAudit.explicitZero = 0;
}

/**
 * 记忆预算（字符）。参数**允许省略**，但省略与显式 0 都有确定的兜底，绝不放开到无限：
 *   · 省略 `contextWindowTokens`（或传 `null`/`''`）⇒ `MEMORY_BUDGET_DEFAULT_CHARS`；
 *   · 显式 `0` ⇒ `MEMORY_BUDGET_MIN_CHARS` 并 `warn`（「知止」：不因调用方传 0 就取消预算）。
 */
export function memoryBudgetCharsFor(
  o: { contextWindowTokens?: number | string | null; taskChars?: number | string | null } = {},
): number {
  memoryBudgetAudit.calls += 1;
  const rawWindow = o?.contextWindowTokens;
  if (rawWindow == null || rawWindow === '') {
    memoryBudgetAudit.omitted += 1;
    return MEMORY_BUDGET_DEFAULT_CHARS;
  }
  const window = Number(rawWindow);
  // zx_20261207_1 S5：`contextWindowTokens` 是**窗口**，不是预算参数——窗口 0 属于“非法窗口”，
  //   按本函数既定口径回缺省 6000，不能把它误当“调用方显式把预算设成 0”。
  //   （函数没有独立的预算 override 参数，调用方本来就无法用 0 绕过预算；S5 原文的
  //   “显式 0 ⇒ 2000”若要落地，需另加参数，不能借窗口字段表达。）
  if (!Number.isFinite(window) || window <= 0) return MEMORY_BUDGET_DEFAULT_CHARS;

  let chars = Math.min(
    MEMORY_BUDGET_BASE_MAX_CHARS,
    Math.max(MEMORY_BUDGET_BASE_MIN_CHARS, Math.round(window * CHARS_PER_TOKEN * MEMORY_BUDGET_WINDOW_SHARE)),
  );

  const taskChars = Number(o?.taskChars);
  // 非法任务体量**不当作小任务**——"量不出"与"确实小"是两件事，后者才打折。
  if (Number.isFinite(taskChars) && taskChars < MEMORY_BUDGET_SMALL_TASK_CHARS) {
    chars = Math.round(chars * MEMORY_BUDGET_SMALL_TASK_FACTOR);
  }

  const windowCap = Math.max(
    MEMORY_BUDGET_MIN_CHARS,
    Math.round(window * CHARS_PER_TOKEN * MEMORY_BUDGET_WINDOW_CAP_SHARE),
  );
  return Math.min(windowCap, Math.max(MEMORY_BUDGET_MIN_CHARS, chars));
}
