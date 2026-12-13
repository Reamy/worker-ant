/**
 * zx_20261205_2 C1「见」— `finalize_checks` 的**读侧纯函数**（零依赖，可被 renderer 直接引）。
 *
 * 背景：`run-trace.ts` 的合并策略是"旧条目原样保留、新条目加 `[run xxxxxxxx]`"——
 *   历史必须留，但 UI 一锅端会把旧 run 的 WARN 显示得像当前的（真标本 d592b71b：36 条，
 *   旧 24 + 新 12）。本函数只做分组：默认展开当前 run，其余折叠为"历史轮次"。
 *
 * 纪律：无 run 前缀的行（旧任务/非 finalize 行）进 `current`——保持旧任务渲染逐字不变。
 */

const RUN_TAG_RE = /^\[(?:PASS|WARN|FAIL|INFO)\]\s+\[run ([0-9a-z]{1,8})\]/;

export interface RunGroupedChecks {
  /** 当前 run 的行（无前缀行也归此）。 */
  current: string[];
  /** 历史 run 的行（按出现顺序）。 */
  history: string[];
  /** 当前 run 的短标识；全无前缀 ⇒ null。 */
  currentRunId: string | null;
}

export function groupChecksByRun(checks: unknown): RunGroupedChecks {
  const list = Array.isArray(checks) ? checks.map((x) => String(x ?? '')).filter((x) => x.length > 0) : [];
  let currentRunId: string | null = null;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = RUN_TAG_RE.exec(list[i]!);
    if (m) { currentRunId = m[1]!; break; }
  }
  if (!currentRunId) return { current: list, history: [], currentRunId: null };
  const current: string[] = [];
  const history: string[] = [];
  for (const line of list) {
    const m = RUN_TAG_RE.exec(line);
    if (!m || m[1] === currentRunId) current.push(line);
    else history.push(line);
  }
  return { current, history, currentRunId };
}
