/**
 * zx_20261210_4 S2「工具执行期心跳」——给每个带 `execute` 的工具包一层，执行期间按固定间隔推一次活动时刻。
 *
 * 病根：看门狗按「多久没动静」判死（`exec-watchdog.ts`，缺省 180s），而工具执行期间**没有任何**
 *   `touchActivity`——`bash` 工具自身超时上限 300s > 180s ⇒ 一条 3 分钟的正常构建/测试会被判成
 *   「无进展」并 abort。真库标本 `d965f601`「跑类型检查与全量回归」一天内 8 次 abort。
 *
 * 边界（如实声明）：
 *   · 心跳只证明「工具仍在执行」，**不**证明「有进展」；真正的上界仍是工具自身的 timeout
 *     （bash 5–300s、execute_command 自带），本模块不新增执行阈值、不改任何工具的语义；
 *   · **有心跳上限**（缺省 15 分钟）：到上限即停止 touch，让看门狗按 180s 规则收掉——
 *     没有自带 timeout 的工具（浏览器/设备/远程调用）不会因本心跳变成永不判死；
 *   · 只包 `execute` 是函数的工具；工具对象原地替换（AI SDK 读取的是同一对象引用）；
 *   · 任何一次 touch 抛错都不影响工具调用本身（与执行体其它记账点同尺）。
 *
 * 零依赖（不 import 执行体/看门狗），rr 可用短间隔与假时钟直跑真实现。
 */

export interface HeartbeatTimerHost {
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (h: unknown) => void;
}

export interface ToolHeartbeatOpts {
  /** 执行期间的心跳间隔（缺省 30s）。 */
  intervalMs?: number;
  /** 心跳最长维持时间（缺省 15 分钟）；到点停止 touch，交还看门狗判死。 */
  maxMs?: number;
  /** 定时器宿主（缺省全局；rr 可注假定时器）。 */
  host?: HeartbeatTimerHost;
  /** 时钟源（缺省 `Date.now`；rr 可注入）。 */
  now?: () => number;
}

const DEFAULT_INTERVAL_MS = 30_000;
const DEFAULT_MAX_MS = 15 * 60_000;

/**
 * 就地包装 `tools` 中所有带 `execute` 的工具。返回被包装的条数（供日志/断言）。
 *
 * @param touch 推一次活动时刻（接线处＝看门狗的 `touchActivity`）
 */
export function installToolHeartbeat(
  tools: Record<string, unknown>,
  touch: () => void,
  opts: ToolHeartbeatOpts = {},
): number {
  const safeTouch = (): void => { try { touch(); } catch { /* 记账失败不影响执行 */ } };
  const every = Number.isFinite(opts.intervalMs) && (opts.intervalMs as number) > 0 ? Math.floor(opts.intervalMs as number) : DEFAULT_INTERVAL_MS;
  const maxMs = Number.isFinite(opts.maxMs) && (opts.maxMs as number) > 0 ? Math.floor(opts.maxMs as number) : DEFAULT_MAX_MS;
  const host: HeartbeatTimerHost = opts.host ?? {
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  };
  const now = opts.now ?? (() => Date.now());
  let wrapped = 0;
  for (const name of Object.keys(tools)) {
    const tool = tools[name] as { execute?: unknown } | null | undefined;
    if (!tool || typeof tool.execute !== 'function') continue;
    const original = (tool.execute as (...args: unknown[]) => unknown).bind(tool);
    tool.execute = async (...args: unknown[]): Promise<unknown> => {
      safeTouch();
      const startedAt = now();
      const timer = host.setInterval(() => {
        if (now() - startedAt >= maxMs) { host.clearInterval(timer); return; }
        safeTouch();
      }, every);
      try {
        return await original(...args);
      } finally {
        host.clearInterval(timer);
        safeTouch();
      }
    };
    wrapped++;
  }
  return wrapped;
}
