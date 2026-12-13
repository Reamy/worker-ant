/**
 * zx_20261209_2 S5「址」（F5）：任务 ID 抄错一位 / 只给 8 位短 id 时，给出**可自纠**的回执。
 *
 * 病根（`zx_20261209_1_monitor_findings.md` F5）：模型手抄 UUID 错一位，工具只回一句
 * 「任务不存在」——父任务既无法确认是"真没有"还是"抄错了"，只能升级人工。
 *
 * 纪律：
 *   1. **只建议，不改写**。本条模块不做任何状态变更；是否按建议重试由调用方（模型）决定。
 *   2. **不跨项目猜**。给了 `projectId` 时候选集只取本项目行（含 8 位前缀命中）。
 *   3. **两位两侧标本**：8 位前缀**唯一**才视为命中；命中多条一律回候选（歧义），绝不取第一条。
 *   4. 零重量依赖：只声明 `prepare(sql).all/get` 的最小 DB 面，rr 可用 `node:sqlite` 内存库直跑。
 */
export interface TaskIdCandidate {
  id: string;
  title: string;
  status: string;
}

export type TaskIdResolution =
  | { id: string; suggestions?: undefined }
  | { id?: undefined; error: 'task_not_found'; suggestions: TaskIdCandidate[] };

/** 最小 DB 面：better-sqlite3 与 `node:sqlite` 的 `DatabaseSync` 都满足。 */
export interface TaskIdDb {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
  };
}

const SHORT_PREFIX_RE = /^[0-9a-f]{8}$/i;
/** 候选窗口：最近 500 条（方案 §七 的默认值）。 */
const CANDIDATE_POOL = 500;
/** 编辑距离容差与候选上限（方案 §七）。 */
const MAX_DISTANCE = 2;
const MAX_SUGGESTIONS = 3;

function toCandidate(row: unknown): TaskIdCandidate {
  const r = (row ?? {}) as Record<string, unknown>;
  return {
    id: String(r.id ?? ''),
    title: String(r.title ?? ''),
    status: String(r.status ?? ''),
  };
}

/** 标准 Levenshtein 编辑距离（两行滚动 DP；纯函数，便于 rr 直接断边界）。 */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = new Array<number>(b.length + 1);
  let cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[b.length];
}

/**
 * 解析一个模型给出的任务 id：
 *   1. 去空白、大小写不敏感**精确命中** → 直接返回（含库里 id 的真实大小写）；
 *   2. 恰为 8 位十六进制且前缀**唯一**命中 → 视为命中；命中多条 → 回候选（歧义）；
 *   3. 否则在同项目（缺省全库最近 500 条）中按编辑距离 ≤2 取最近 3 条候选。
 * 解析不到时返回 `{ error: 'task_not_found', suggestions }`——`suggestions` 为空即"真没有"。
 */
export function resolveTaskId(
  db: TaskIdDb,
  rawId: string,
  opts: { projectId?: string | null; excludeId?: string } = {},
): TaskIdResolution {
  const raw = String(rawId ?? '').trim();
  const projectId = opts.projectId ?? null;
  const excludeId = opts.excludeId;
  if (!raw) return { error: 'task_not_found', suggestions: [] };

  // ── 1. 精确命中 ──
  //   1a. 主键直取（常态路径，走 PK 索引；`update_task_status`/`task_get` 是高频工具，
  //       不能为"抄错"这一个场景让每次正常调用都全表扫 `lower(id)`）。
  const pk = db
    .prepare('SELECT id, title, status FROM wa_tasks WHERE id = ?')
    .get(raw) as unknown;
  if (pk) {
    const hit = toCandidate(pk);
    if (!excludeId || hit.id !== excludeId) return { id: hit.id };
  }
  //   1b. 大小写不敏感命中（主键未中时兜底；库里 id 原样返回）。
  const exact = db
    .prepare('SELECT id, title, status FROM wa_tasks WHERE lower(id) = lower(?)')
    .all(raw)
    .map(toCandidate)
    .filter((c) => !excludeId || c.id !== excludeId);
  if (exact.length === 1) return { id: exact[0].id };
  if (exact.length > 1) return { error: 'task_not_found', suggestions: exact.slice(0, MAX_SUGGESTIONS) };

  // ── 2. 8 位十六进制前缀（唯一命中才算数）──
  if (SHORT_PREFIX_RE.test(raw)) {
    const prefix = `${raw.toLowerCase()}%`;
    const rows = (projectId
      ? db.prepare('SELECT id, title, status FROM wa_tasks WHERE project_id = ? AND lower(id) LIKE ? ORDER BY created_at DESC LIMIT 10').all(projectId, prefix)
      : db.prepare('SELECT id, title, status FROM wa_tasks WHERE lower(id) LIKE ? ORDER BY created_at DESC LIMIT 10').all(prefix)
    )
      .map(toCandidate)
      .filter((c) => !excludeId || c.id !== excludeId);
    if (rows.length === 1) return { id: rows[0].id };
    if (rows.length > 1) return { error: 'task_not_found', suggestions: rows.slice(0, MAX_SUGGESTIONS) };
    // 无前缀命中 ⇒ 落到编辑距离（模型可能把前 8 位也抄错了）。
  }

  // ── 3. 编辑距离候选（同项目优先；无 projectId 才看全库）──
  const pool = (projectId
    ? db.prepare('SELECT id, title, status FROM wa_tasks WHERE project_id = ? ORDER BY created_at DESC LIMIT ?').all(projectId, CANDIDATE_POOL)
    : db.prepare('SELECT id, title, status FROM wa_tasks ORDER BY created_at DESC LIMIT ?').all(CANDIDATE_POOL)
  )
    .map(toCandidate)
    .filter((c) => (!excludeId || c.id !== excludeId))
    .map((c) => ({ c, d: editDistance(raw.toLowerCase(), c.id.toLowerCase()) }))
    .filter((x) => x.d <= MAX_DISTANCE)
    // 距离相同按 id 升序稳定排序，结果只取决于数据、不取决于扫描顺序。
    .sort((x, y) => x.d - y.d || x.c.id.localeCompare(y.c.id))
    .slice(0, MAX_SUGGESTIONS)
    .map((x) => x.c);

  return { error: 'task_not_found', suggestions: pool };
}
