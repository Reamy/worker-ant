/**
 * zx_20261018_3 批四「度」: 引了原生/日志依赖的模块里那些**设置键**的零依赖落点。
 *
 * 为什么单列一个文件：同一个键要被**两处**读写——
 *   · 引擎读口 `task-accounting.resolveMachineConcurrencyLimit`（main，引 `node:os` 与 pino logger）
 *   · 设置页写口 `SettingsPage`（renderer，不能拖进 `node:os`/pino）
 * 把字面量放这里，两侧同引一份；否则又是"同一个键两处各抄一遍"，改一处漏一处。
 */
export const MACHINE_CONCURRENCY_SETTING_KEY = 'machine_max_concurrency';

/**
 * zx_20261204_11 A「放」：单轮执行时限的设置键与口径常量。
 *
 * 真值读口在 `core/exec-stop-branches.ts`（经 `settings-number.readNumberSetting`）；
 * 三处消费方（引擎读口 / 设置页写口 / 首屏预检）同引这一份，不再各抄一个字面量：
 *   · 引擎：`runTimeoutMsOf` 用它取毫秒；
 *   · 设置页：按分钟展示、按毫秒落库；
 *   · 首屏预检：缺省时显示「时限 10m（缺省口径）」，而不是把未落库说成「读不到」。
 */
export const RUN_TIMEOUT_SETTING_KEY = 'engine.run_timeout_ms';
/** 缺省单轮时限：10 分钟（与 `exec-stop-branches` 的既有缺省同值）。 */
export const RUN_TIMEOUT_DEFAULT_MS = 600_000;
/** 可配置下限：1 分钟。 */
export const RUN_TIMEOUT_MIN_MS = 60_000;
/** 可配置上限：6 小时。 */
export const RUN_TIMEOUT_MAX_MS = 6 * 60 * 60 * 1000;

/**
 * zx_20261213_3 S5「早点收口」：连续只读步的收口提示阈值（缺省 20，可 3–200）。
 * 判据与文案同在 `core/step-budget.ts`（`resolveConcludeReadOnlySteps` /
 * `shouldInjectConcludeHint` / `buildConcludeHintText`），引擎读口在 `core/exec-step.ts`。
 * 字面量放这里：引擎读口与设置页写口同引一份，避免同一个键两处各抄一遍。
 */
export const CONCLUDE_READONLY_STEPS_SETTING_KEY = 'engine.conclude_readonly_steps';

/**
 * zx_20261210_2 S5：预算硬闸倍数（相对任务 token/费用预算，取严；0 = 关闭）。
 * 缺省 2.0（200%）：既有 band 4/5 只禁工具，不真正暂停；本闸在超 2 倍时落 `policy_paused`。
 */
export const BUDGET_HARD_PAUSE_RATIO_KEY = 'engine.budget_hard_pause_ratio';
export const BUDGET_HARD_PAUSE_RATIO_DEFAULT = 2;
export const BUDGET_HARD_PAUSE_RATIO_MAX = 10;

/**
 * zx_20261212_1 P0「度」：AI 辅助调用（验收核对 / 目标偏离检查）的超时设置键与口径常量。
 *
 * 病根：验收核对写死 `AbortSignal.timeout(60_000)`——慢端点/大证据体 60s 不够，超时会被如实落成
 *   `verified:false/reason:'error'`（真通过被判 error），并进一步让 finalize 判 `ai_provider_failed` 暂停。
 * 真值读口：`settings-number.readNumberSetting`。缺省 600s，可 30s–30min 调整（0 非法、回落缺省）。
 * zx_20261216_1 B2（M-09/M-12）：缺省 180s → 600s——实测 A股任务 41KB 方案+大证据体验收 LLM 需约 200s+
 *   （ANS aux-llm 15991/8388 tokens），180s 连超两次把真通过判成 timeout 并暂停；600s 一次过。
 */
export const ACCEPTANCE_TIMEOUT_SETTING_KEY = 'engine.acceptance_timeout_ms';
export const ACCEPTANCE_TIMEOUT_DEFAULT_MS = 600_000;
export const ACCEPTANCE_TIMEOUT_MIN_MS = 30_000;
export const ACCEPTANCE_TIMEOUT_MAX_MS = 30 * 60_000;

/**
 * zx_20261212_1 P2（A-F18）：撞顶**续额次数上限**可配（缺省 3；0 = 不自动续额，最多 9）。
 *   值在 run 初由 `step-budget.recordMaxSteps` 写进任务 ctx 顶层 `step_cap_grant_limit`，
 *   供 grant / autoResume 纯函数读取（保持零 DB 依赖）。UI 经 autoResumeView 的 grants/limit 已可见。
 */
export const STEP_CAP_GRANT_LIMIT_SETTING_KEY = 'engine.step_cap_grant_limit';
export const STEP_CAP_GRANT_LIMIT_MIN = 0;
export const STEP_CAP_GRANT_LIMIT_MAX = 9;


/**
 * zx_20261220_3 S2/S_final 补：后台记忆巩固每轮 LLM 调用上限（0 = 纯规则不调 LLM；缺省 12）。
 * 真源读口 `memory-llm-budget.readMemoryConsolidationMaxCalls`；设置页写口同引本键。
 */
export const MEMORY_CONSOLIDATION_MAX_CALLS_KEY = 'memory.consolidation_llm_max_calls';
export const MEMORY_CONSOLIDATION_MAX_CALLS_DEFAULT = 12;
export const MEMORY_CONSOLIDATION_MAX_CALLS_MIN = 0;
export const MEMORY_CONSOLIDATION_MAX_CALLS_MAX = 50;

/**
 * 记忆巩固 LLM 上限的统一解析/校验（设置页写口与引擎读口同引；纯函数零依赖）：
 *   空 / 非数字 / 越界（<0 或 >50）⇒ 回落缺省 12；0 合法（纯规则不调 LLM）；小数向下取整。
 */
export function parseMemoryConsolidationMaxCallsSetting(raw: unknown): number {
  const s = typeof raw === 'string' ? raw.trim() : raw == null ? '' : String(raw).trim();
  if (s === '') return MEMORY_CONSOLIDATION_MAX_CALLS_DEFAULT;
  const n = Number(s);
  if (!Number.isFinite(n) || n < MEMORY_CONSOLIDATION_MAX_CALLS_MIN || n > MEMORY_CONSOLIDATION_MAX_CALLS_MAX) {
    return MEMORY_CONSOLIDATION_MAX_CALLS_DEFAULT;
  }
  return Math.floor(n);
}
