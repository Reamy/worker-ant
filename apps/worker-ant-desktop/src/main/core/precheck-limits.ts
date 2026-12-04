/**
 * zx_20261204_11 A「放」：首屏三行预检所需的**本机生效口径**（唯一读口）。
 *
 * 病根：`machine_max_concurrency` / `engine.run_timeout_ms` 在全新安装上都没落库，
 *   `dispatch-precheck` 只能读到 `null`，第三行恒红 ⇒ 首屏「一句话下达」永远禁用。
 *   但引擎自己并不会因此停摆：并发按 CPU 派生、时限按 10 分钟缺省——**引擎有缺省，界面却把缺省说成读不到**。
 *
 * 做法：由 main 用**引擎同一份**读口生成生效值，经只读 IPC 下发给首屏；
 *   设置页里的显式值优先（`source='setting'`），未落库的显式标 `source='derived'/'default'`，
 *   界面据此印「缺省口径」——不把缺省伪装成用户配置，也不在 renderer 另抄一份派生规则。
 *
 * 依赖说明：本模块引 `task-accounting`（引擎并发真源）与 `settings-number`（时限读口），
 *   两者都是 main 侧既有真源；renderer 只做**类型引用**（`import type`），打包期擦除。
 */
import { resolveMachineConcurrencyLimit, type AccountingDb } from './task-accounting.js';
import {
  RUN_TIMEOUT_DEFAULT_MS,
  RUN_TIMEOUT_MAX_MS,
  RUN_TIMEOUT_MIN_MS,
  RUN_TIMEOUT_SETTING_KEY,
} from './settings-keys.js';
import { readNumberSettingWithSource } from './settings-number.js';

/** 首屏预检的本机生效口径（IPC `engine:precheckLimits` 的返回体）。 */
export interface PrecheckLimits {
  /** 生效并发上限（显式配置或 CPU 派生）。 */
  maxConcurrent: number;
  /** `setting` = 用户显式配置；`derived` = 未配置/非法，按 CPU 派生。 */
  maxConcurrentSource: 'setting' | 'derived';
  /** 配置存在但非法（非数/≤0）⇒ 已退回派生值。 */
  maxConcurrentInvalid: boolean;
  /** 生效单轮时限（毫秒）。 */
  runTimeoutMs: number;
  /** `setting` = 用户显式配置；`default` = 未配置/非法，按 10 分钟缺省。 */
  runTimeoutSource: 'setting' | 'default';
}

export interface ResolvePrecheckLimitsOpts {
  /** 仅测试注入：CPU 核数（缺省取真机）。 */
  cpus?: number;
}

/**
 * 读一次本机生效口径。**永不抛**：读失败按缺省返（与引擎一致），不阻断首屏渲染。
 */
export function resolvePrecheckLimits(
  db: AccountingDb,
  opts: ResolvePrecheckLimitsOpts = {},
): PrecheckLimits {
  let concurrency = resolveMachineConcurrencyLimit(db, opts.cpus !== undefined ? { cpus: opts.cpus } : {});
  if (!Number.isFinite(concurrency.limit) || concurrency.limit < 1) {
    // 防御：真源本身不会回非法值（parse 已夹取），这里只是不让坏库把界面带崩。
    concurrency = { limit: 1, derived: 1, raw: null, source: 'derived', invalid: true };
  }
  const timeout = readNumberSettingWithSource(db, RUN_TIMEOUT_SETTING_KEY, RUN_TIMEOUT_DEFAULT_MS, {
    min: RUN_TIMEOUT_MIN_MS,
    max: RUN_TIMEOUT_MAX_MS,
  });
  return {
    maxConcurrent: Math.floor(concurrency.limit),
    maxConcurrentSource: concurrency.source === 'setting' ? 'setting' : 'derived',
    maxConcurrentInvalid: concurrency.invalid === true,
    runTimeoutMs: timeout.value,
    runTimeoutSource: timeout.source,
  };
}
