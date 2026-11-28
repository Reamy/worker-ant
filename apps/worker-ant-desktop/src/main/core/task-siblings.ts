/**
 * zx_20261116_1 M6「序」：同父**在途**兄弟——派生修复任务的串行边界。
 *
 * 病根（真事故 2026-11-16）：报告子任务 `7e60cf1c` 收口时派生的修复任务 `9e1e31f5` 只把“报告任务”
 * 当前置；同父的另一个子任务 `72319f17` 当时仍在跑（09:17:19–09:22:50），二者可同时改同一份方案文档。
 * 本次未实际冲突（时间上错开），但风险真实存在。
 *
 * 口径（窄版，刻意不扩大）：
 *   · 只串**在途**兄弟：`executing/preparing/planning/running/stabilizing`——它们才可能正在动手；
 *   · `paused/failed/archived` 已在等人处置，不纳入（否则派生任务可能被永久拖住）；
 *   · 无父（根任务）或读库失败 ⇒ 空数组（回旧行为，不因一次读失败把修复任务永久卡住）。
 *
 * zx_20261124_3 批5「序」（道德经·为道日损）：**同批 pending 兄弟也进串行 fence**。
 * 病根（真标本 2026-11-24）：修复任务 `73312451` 落行时，同父 `df2e96e5` 还是 `pending`，
 * 调度器 10 秒后就把它拉起，两者并发改同一份方案文件（08:25:08–08:28）。
 * 只纳入**同一拆解批**的 pending（`context_json.auto_decomposed=1`，或与本任务 `created_at`
 * 相差 ≤ {@link SAME_DECOMPOSITION_BATCH_WINDOW_SECONDS} 秒）——普通待办不在同批，不拖住修复任务。
 * 判定本体抽成纯函数 {@link sameDecompositionBatch}，rr 与生产跑同一份。
 *
 * 零 electron 依赖；rr 可直引。
 */

export interface SiblingDb {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
}

/** “在途”状态集：可能正在改同一棵工作树。与 `task-chain.CHAIN_BUSY_STATUSES` 同源语义，另加稳定观察态。 */
export const IN_FLIGHT_SIBLING_STATUSES = ['executing', 'preparing', 'planning', 'running', 'stabilizing'] as const;

/**
 * 同批窗口（秒）。同一轮拆解的子任务在**同一时刻**落行（`created_at` 由 `datetime('now')` 填，
 * UTC、秒级），两行相差极小；300s 是“同一批”的宽限，不是“同一分钟”的硬判据。
 */
export const SAME_DECOMPOSITION_BATCH_WINDOW_SECONDS = 300;

/** 参与同批判定的最小形状（DB 行或纯对象均可传）。 */
export interface DecompositionBatchTask {
  /** `wa_tasks.created_at`（`YYYY-MM-DD HH:MM:SS`，UTC，无时区标记）。 */
  created_at?: string | null;
  /** `context_json.auto_decomposed`：拆解落行时写 `true`（真库存整数 1）。 */
  auto_decomposed?: unknown;
}

function isAutoDecomposed(v: unknown): boolean {
  return v === true || v === 1 || v === '1' || v === 'true';
}

/**
 * `datetime('now')` 的字符串 → unix 秒；解析不了 ⇒ `null`。
 *
 * 刻意用 `Date.UTC` 按**同一基准**解析两侧：库内时刻是 UTC，`Date.parse` 对无时区标记的
 * 字符串按**本机时区**解释（东八区会整体偏移 8h），差值虽不变但基准不清——本函数只做**相对比较**，
 * 仍以显式 UTC 解析为准，避免“换台机器结论变”。
 */
function parseSqliteUtcSeconds(s: unknown): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/.exec(String(s ?? '').trim());
  if (!m) return null;
  const frac = m[7] ? Math.floor(Number(`0.${m[7]}`) * 1000) : 0;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), frac);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

/**
 * 候选兄弟 `candidate` 是否与当前任务 `anchor` 属于**同一拆解批**（rr 直测）：
 *   · `candidate` 自带 `auto_decomposed` 标记 ⇒ 是（拆解落行时每个子任务都会带这个标记）；
 *     标记**只认候选行自身**——当前任务是拆解出来的，不代表同父下陈旧的普通待办也属这批；
 *   · 否则看两者 `created_at` 是否相差 ≤ {@link SAME_DECOMPOSITION_BATCH_WINDOW_SECONDS} 秒；
 *   · 时刻缺失/解析不了 ⇒ `false`（**不猜**：宁可少串，不把普通待办误纳入）。
 */
export function sameDecompositionBatch(
  anchor: DecompositionBatchTask | null | undefined,
  candidate: DecompositionBatchTask | null | undefined,
): boolean {
  if (!anchor || !candidate) return false;
  if (isAutoDecomposed(candidate.auto_decomposed)) return true;
  const ta = parseSqliteUtcSeconds(anchor.created_at);
  const tb = parseSqliteUtcSeconds(candidate.created_at);
  if (ta === null || tb === null) return false;
  return Math.abs(ta - tb) <= SAME_DECOMPOSITION_BATCH_WINDOW_SECONDS;
}

interface SiblingRow {
  id?: unknown;
  status?: unknown;
  created_at?: unknown;
  auto_decomposed?: unknown;
}

export function inFlightSiblingIds(db: SiblingDb, taskId: string): string[] {
  try {
    // `json_valid` 先挡坏 JSON：`json_extract` 对坏串会抛错，整条查询失败会让 fence 静默失效。
    const autoOf = "CASE WHEN json_valid(context_json) THEN json_extract(context_json,'$.auto_decomposed') ELSE NULL END";
    const self = db.prepare(
      `SELECT parent_task_id, created_at, ${autoOf} AS auto_decomposed FROM wa_tasks WHERE id = ?`,
    ).get(taskId) as (SiblingRow & { parent_task_id?: string | null }) | undefined;
    const pid = self?.parent_task_id;
    if (!pid) return [];
    const rows = db.prepare(
      `SELECT id, status, created_at, ${autoOf} AS auto_decomposed FROM wa_tasks
       WHERE parent_task_id = ? AND id != ? ORDER BY created_at ASC`,
    ).all(pid, taskId) as SiblingRow[];
    const inFlight = new Set<string>(IN_FLIGHT_SIBLING_STATUSES);
    const selfShape: DecompositionBatchTask = { created_at: self?.created_at as string | null, auto_decomposed: self?.auto_decomposed };
    return rows
      .filter((r) => {
        const status = String(r.status ?? '');
        if (inFlight.has(status)) return true;
        if (status !== 'pending') return false; // paused/failed/archived 已在等人处置，不纳入
        return sameDecompositionBatch(selfShape, { created_at: r.created_at as string | null, auto_decomposed: r.auto_decomposed });
      })
      .map((r) => String(r.id ?? ''))
      .filter(Boolean);
  } catch {
    return [];
  }
}
