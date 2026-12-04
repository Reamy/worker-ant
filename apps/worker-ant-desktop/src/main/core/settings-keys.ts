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
