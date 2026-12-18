/**
 * zx_20261110_2 B1「恒」——执行体**无进展看门狗**：零依赖纯状态机（`now()` 由调用方注入）。
 *
 * ## 病根（真标本：任务 339ef167，2026-11-10）
 *
 * 整轮只有一条 600s **绝对**超时（`agent-executor.ts` 的 `setTimeout(() => controller.abort(...))`）。
 * 那一次的链条是：模型调用 hang → 600s 到点 abort 发出 → `streamText` **不兑现** →
 * 执行体永不返回 → 调度器 `inflight` 键永不释放 → 同任务后续三条恢复作业全被静默跳过
 * ⇒ 用户按「暂停/恢复」都不发生任何事，界面仍显示"在跑"，冻结 **73 分钟**直到进程重启。
 *
 * 两处缺口：
 *   ① **"多久没动静"根本不是判据**——绝对时长量不出"还在动"与"已经死了"的区别；
 *   ② **abort 发出 ≠ abort 被看到**——`controller.abort()` 只是喊了一声，没有任何账记"没人理这声喊"。
 *
 * ## 本模块的两条判据（都只看状态，不碰 IO）
 *
 *   · `idleMs = now - max(lastActivityAt, lastStepAt)`，超过 `idleMs` 阈值 ⇒ `abort`
 *     （"还在动"由每步 / 每工具开始与结束的 `touchActivity` 兑现——长工具 60s 不会被 180s 阈值误杀）；
 *   · `abort` 发出后 `orphanMs` 内**仍未观测到**（`noteAbortObserved` 没被调过）⇒ `orphan`
 *     （"喊了没人应"必须能被判出来，否则调度侧永远不知道该释放哪把钥匙）。
 *
 * 纯函数 + 注入时钟 ⇒ rr 可用假时钟直跑，不依赖真实墙钟（承 auto-memory
 * `feedback_criteria_must_not_depend_on_wallclock`）。
 */

/** 看门狗裁决。`orphan` 不改进程、不杀句柄——只让上层**注销**该 run 的登记，交给调度对账释放键。 */
export type WatchdogAction = 'none' | 'abort' | 'orphan';

export interface WatchdogConfig {
  /** 无进展多久判失联（缺省 180s）。 */
  idleMs: number;
  /**
   * 模型调用在飞、**尚未收到首个流式分片**时的宽限（缺省 2×`idleMs`＝360s）。
   *
   * zx_20261209_2 S4「恒」：大输入下端点首包 ~186s 曾被 `idleMs=180s` 误判为卡死——
   * 首包前的**真空窗**是模型端在算，不是"流中途卡死"；两者给同一阈值必然二选一错。
   * 首 token 到达后立即回落到 `idleMs`，真卡死的判定强度不变。
   */
  firstTokenMs: number;
  /** abort 发出后多久没被观测到就判孤儿（缺省 60s，见 `DEFAULT_WATCHDOG`）。 */
  orphanMs: number;
  /** `setInterval` 取 verdict 的周期（缺省 15s）。 */
  pollMs: number;
}

// zx_20261214_1 B7（M12）：abort 后的收尾观察窗 30s → 60s——S2 真标本在 30s 就被判
//   `ai_sdk_unavailable`（“看门狗中止发出后 30s 未被观测”），而执行体随后仍能收尾/恢复；
//   60s 仍是有界（不会无限等），但给长调用退避重试留出正常的收尾时间。
export const DEFAULT_WATCHDOG: WatchdogConfig = { idleMs: 180_000, firstTokenMs: 360_000, orphanMs: 60_000, pollMs: 15_000 };

/**
 * zx_20261213_1 F28：大上下文任务按体量放大 idle/首包阈值（有界 3×，≤540s/1080s）。
 *   180s 固定阈值对 20K+ token 的 prompt 偏紧，正常长调用会被误判 `watchdog_idle_timeout`。
 *   纯函数、无 IO；orphan/poll 不放大。
 *
 * zx_20261213_4 B3（F3）：起算点由 **200K chars** 改为 **80K chars（≈20K tokens）**——与上一行
 *   注释的本意对齐（"20K+ token 偏紧"）。真标本：2026-12-13 规划任务在第 14 步（上下文约 130K chars）
 *   首包后静默 184.8s 被杀（`watchdog_idle_timeout`），整轮重跑。旧公式要到 200K chars 才放大，
 *   130K 仍是 1×；新公式 ⇒ 2×（idle 360s）。上限 3× 不变，最坏等待与旧上限一致。
 */
export function scaleWatchdogForContext(cfg: WatchdogConfig, ctxChars: number): WatchdogConfig {
  // 80K chars ≈ 20K tokens（4 chars/token 的保守换算，与上下文水位口径同族）。
  const chars = Math.max(0, Number(ctxChars) || 0);
  const factor = Math.min(3, Math.max(1, Math.ceil(chars / 80_000)));
  if (factor === 1) return cfg;
  return { ...cfg, idleMs: cfg.idleMs * factor, firstTokenMs: cfg.firstTokenMs * factor };
}

export interface WatchdogState {
  /** run 起跑时刻。 */
  startedAt: number;
  /** 最近一次"有动静"（步完成 / 工具开始 / 工具结束）。 */
  lastActivityAt: number;
  /** 最近一次**步**完成时刻（null＝还没走完一步）。 */
  lastStepAt: number | null;
  /** 当前模型调用开始时刻（null＝不在模型调用中）。 */
  modelCallStartedAt: number | null;
  /** 本次模型调用首个流式分片到达时刻（null＝还没收到首包）。 */
  firstTokenAt: number | null;
  /** 最近一次 abort 发出时刻（null＝没发过）。 */
  lastAbortAt: number | null;
  /** abort 被观测到（执行体 `finally` 走到）的时刻。 */
  abortObservedAt: number | null;
  /** 判为孤儿的时刻。 */
  orphanedAt: number | null;
  /** abort **发出**次数（"发了"与"真停了"分开记账，发几次就记几次）。 */
  abortsSent: number;
}

export interface WatchdogVerdict {
  action: WatchdogAction;
  /** 稳定可读因由（进事件 payload / 日志）；`none` 时为空串。 */
  reason: string;
  idleMs: number;
}

export function createWatchdogState(now: number): WatchdogState {
  return {
    startedAt: now,
    lastActivityAt: now,
    lastStepAt: null,
    modelCallStartedAt: null,
    firstTokenAt: null,
    lastAbortAt: null,
    abortObservedAt: null,
    orphanedAt: null,
    abortsSent: 0,
  };
}

/** 记一次"有动静"。返回是否真的推进了（便于断言"touch 生效"）。 */
export function touchActivity(s: WatchdogState, now: number): boolean {
  if (!Number.isFinite(now)) return false;
  if (now <= s.lastActivityAt) return false;
  s.lastActivityAt = now;
  return true;
}

/** 记一步完成（同时推进活动时刻与步时刻）。 */
export function touchStep(s: WatchdogState, now: number): void {
  touchActivity(s, now);
  s.lastStepAt = now;
}

/**
 * 模型调用开始：进入「首包等待」态（此间用 `firstTokenMs` 宽限），并推一次活动时刻。
 * 每次调用都重置——上一次调用留下的 `firstTokenAt` 不得冒充本次已收到首包。
 */
export function noteModelCallStart(s: WatchdogState, now: number): void {
  s.modelCallStartedAt = now;
  s.firstTokenAt = null;
  touchActivity(s, now);
}

/** 首个流式分片到达：宽限结束，此后按 `idleMs` 判。**只认第一次**（后续分片不改写）。 */
export function noteFirstToken(s: WatchdogState, now: number): void {
  if (s.firstTokenAt === null) s.firstTokenAt = now;
  touchActivity(s, now);
}

/** 模型调用结束/异常：退出首包等待态（两字段都清），恢复 `idleMs` 判据。 */
export function noteModelCallEnd(s: WatchdogState): void {
  s.modelCallStartedAt = null;
  s.firstTokenAt = null;
}

/**
 * 把一次模型调用包进「首包等待 → 调用结束」的记账窗口（两条执行分支共用）。
 * 记账失败绝不影响调用本身；`finally` 保证异常/中止也会退出首包态。
 */
export async function withWatchdogModelCall<T>(s: WatchdogState, fn: () => Promise<T>): Promise<T> {
  try { noteModelCallStart(s, Date.now()); } catch { /* 记账失败不影响执行 */ }
  try {
    return await fn();
  } finally {
    try { noteModelCallEnd(s); } catch { /* 记账失败不影响执行 */ }
  }
}

/** abort 发出：记账（幂等推进：同一时刻重复调用只算一次）。 */
export function noteAbortSent(s: WatchdogState, now: number): void {
  s.lastAbortAt = now;
  s.abortsSent += 1;
}

/** abort 被观测到（执行体收尾走到）。**只认第一次**——后续不再改写。 */
export function noteAbortObserved(s: WatchdogState, now: number): void {
  if (s.abortObservedAt === null) s.abortObservedAt = now;
}

/** 判为孤儿（注销句柄的凭据）。 */
export function noteOrphaned(s: WatchdogState, now: number): void {
  if (s.orphanedAt === null) s.orphanedAt = now;
}

/**
 * 取裁决（纯函数）。
 *
 * 次序即语义：
 *   1. 已观测到 abort 收尾 ⇒ `none`（喊了、也应了，事已了）；
 *   2. 已判孤儿 ⇒ `none`（不重复记账）；
 *   3. 发过 abort 但没观测到：满 `orphanMs` ⇒ `orphan`，否则 `none`（**给执行体收尾的窗口**，
 *      这段时间内既不再 abort 一次、也不判死——避免"喊话连发"淹没真因）；
 *   4. 否则看阈值是否到 ⇒ `abort` / `none`：
 *      模型调用在飞且尚未收到首 token ⇒ `firstTokenMs`（首包慢 ≠ 流中途卡死）；
 *      其余一律 `idleMs`（首包到达后 / 无模型调用时，真卡死的判定强度不变）。
 */
export function watchdogVerdict(
  s: WatchdogState,
  now: number,
  cfg: WatchdogConfig = DEFAULT_WATCHDOG,
  opts: { hasLiveBackgroundJob?: boolean } = {},
): WatchdogVerdict {
  const last = Math.max(s.lastActivityAt, s.lastStepAt ?? 0);
  const idleMs = Math.max(0, now - last);
  if (s.abortObservedAt !== null) return { action: 'none', reason: '', idleMs };
  if (s.orphanedAt !== null) return { action: 'none', reason: '', idleMs };
  if (s.lastAbortAt !== null) {
    if (now - s.lastAbortAt >= cfg.orphanMs) {
      return { action: 'orphan', reason: 'abort_not_observed', idleMs };
    }
    return { action: 'none', reason: '', idleMs };
  }
  // zx_20261209_2 S4：首包前的真空窗用 `firstTokenMs` 宽限；收到首 token 后回 `idleMs`。
  //   注意 `idleMs`（返回值）始终报真实空闲毫秒，不因阈值切换而变。
  const awaitingFirstToken = s.modelCallStartedAt !== null && s.firstTokenAt === null;
  const thresholdMs = awaitingFirstToken ? cfg.firstTokenMs : cfg.idleMs;
  // zx_20261208_6 S3-2：任务在等**仍活的后台作业**（rr:all 约 9 分钟）时，无 step 是正常的——
  //   不得按 idle 判 abort。作业退出后 hasLiveBackgroundJob 变 false，恢复原判据。
  if (idleMs >= thresholdMs) {
    if (opts.hasLiveBackgroundJob) return { action: 'none', reason: 'live_background_job', idleMs };
    return { action: 'abort', reason: 'watchdog_idle_timeout', idleMs };
  }
  return { action: 'none', reason: '', idleMs };
}

/**
 * zx_20261210_5 S3「可言明」：abort/orphan 时的**只读状态快照**。
 *
 * 病根：`run.abort_sent` 只带 `idleMs`，事后分不清「首包还没到（该给 360s）」还是
 * 「首包到了、流停住了（180s 语义正确）」——2026-12-10 标本 `idleMs=189485` 就卡在这团雾里。
 * 本函数只派生、不判定，把解读所需的全部字段一次摆出来。
 */
export interface WatchdogSnapshot {
  /** 触发判定时是否仍处「模型调用在飞、尚未收到首包」。 */
  awaitingFirstToken: boolean;
  /** 本次实际取的阈值（360000 首包宽限 / 180000 idle）。 */
  chosenThresholdMs: number;
  /** 距本次模型调用开始多少 ms（null＝当前不在模型调用中）。 */
  sinceModelCallStartMs: number | null;
  /** 距首个流式分片多少 ms（null＝本次尚未收到首包）。 */
  sinceFirstTokenMs: number | null;
  /** 距最近一次「有动静」多少 ms（首包后流停时即「首包后已静默多久」）。 */
  lastActivityAgoMs: number;
}

export function watchdogSnapshot(
  s: WatchdogState,
  now: number,
  cfg: WatchdogConfig = DEFAULT_WATCHDOG,
): WatchdogSnapshot {
  const last = Math.max(s.lastActivityAt, s.lastStepAt ?? 0);
  const awaitingFirstToken = s.modelCallStartedAt !== null && s.firstTokenAt === null;
  return {
    awaitingFirstToken,
    chosenThresholdMs: awaitingFirstToken ? cfg.firstTokenMs : cfg.idleMs,
    sinceModelCallStartMs: s.modelCallStartedAt === null ? null : Math.max(0, now - s.modelCallStartedAt),
    sinceFirstTokenMs: s.firstTokenAt === null ? null : Math.max(0, now - s.firstTokenAt),
    lastActivityAgoMs: Math.max(0, now - last),
  };
}

/**
 * zx_20261210_5 S3：一次「中止发出」的记账 + 快照合并成一行调用。
 *
 * 把 `noteAbortSent` 与 `watchdogSnapshot` 收进一处，执行体只剩一行调用（R-75a 行数棘轮净增 0 行），
 * 快照随后并入 `run.abort_sent` 事件——事后能判「首包还没到」还是「首包到了、流停住了」。
 */
export function noteWatchdogAbort(
  s: WatchdogState,
  now: number,
  cfg: WatchdogConfig = DEFAULT_WATCHDOG,
): WatchdogSnapshot {
  noteAbortSent(s, now);
  return watchdogSnapshot(s, now, cfg);
}

/**
 * 运行模式：`enforce`（缺省）真 abort；`log` 只记录不 abort（影子跑一轮用）。
 * 环境变量 `WATCHDOG_MODE=log` 可降级——**降级不改判定，只改动作**（判出来的照样记账）。
 */
export function watchdogMode(env: NodeJS.ProcessEnv = process.env): 'log' | 'enforce' {
  return String(env.WATCHDOG_MODE ?? '').trim().toLowerCase() === 'log' ? 'log' : 'enforce';
}

/** 阈值（可被环境变量覆盖，值为秒；非法/非正一律回落缺省，不猜）。 */
export function watchdogConfig(env: NodeJS.ProcessEnv = process.env): WatchdogConfig {
  const sec = (k: string, def: number): number => {
    const n = Number(String(env[k] ?? '').trim());
    return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : def;
  };
  // 首包宽限未显式设置时**随解析后的 idle 派生**（idle 被覆盖成 60s ⇒ 首包 120s），
  //   不得写死 360 而忽略 idle 覆盖——否则两类阈值会脱钩。
  const idleMs = sec('WATCHDOG_IDLE_SEC', DEFAULT_WATCHDOG.idleMs);
  return {
    idleMs,
    firstTokenMs: sec('WATCHDOG_FIRST_TOKEN_SEC', idleMs * 2),
    orphanMs: sec('WATCHDOG_ORPHAN_SEC', DEFAULT_WATCHDOG.orphanMs),
    pollMs: sec('WATCHDOG_POLL_SEC', DEFAULT_WATCHDOG.pollMs),
  };
}
