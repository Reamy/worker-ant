/**
 * zx_20261128_1 §33「驱」（用户 2026-11-28 点名：让真库套件不依赖原生模块）：
 * `node:sqlite` 与 `better-sqlite3` 的**库面差异**只在这里补，别处一律按同一个接口写。
 *
 * 已实测引擎对 better-sqlite3 的专有面只用了 `.transaction()`（12 处）；`pragma/pluck/raw/iterate/
 * backup/columns/serialize` 零使用（`db.pragma` 的两处是注释）。故本模块只补一枚 transaction，
 * 且**语义等价**（外层 BEGIN/COMMIT/ROLLBACK，嵌套走 SAVEPOINT——better-sqlite3 亦如此）。
 *
 * 零依赖：不引 electron / better-sqlite3 / logger ⇒ rr 可直引。
 */
export interface TxWrapper {
  (...args: unknown[]): unknown;
  deferred: TxWrapper;
  immediate: TxWrapper;
  exclusive: TxWrapper;
}

/** 给一个 `node:sqlite` 的 DatabaseSync 挂上 `db.transaction(fn)`（含 deferred/immediate/exclusive 三个同义别名）。 */
export function withTransaction<T>(db: T & { exec(sql: string): unknown }): T {
  if (typeof (db as unknown as { transaction?: unknown }).transaction === 'function') return db;
  let depth = 0;
  const wrapped = ((fn: (...a: unknown[]) => unknown) => (...args: unknown[]) => {
    const sp = depth > 0 ? `sp_${depth}` : null;
    db.exec(sp ? `SAVEPOINT ${sp}` : 'BEGIN');
    depth += 1;
    try {
      const out = fn(...args);
      depth -= 1;
      db.exec(sp ? `RELEASE ${sp}` : 'COMMIT');
      return out;
    } catch (e) {
      depth -= 1;
      try { db.exec(sp ? `ROLLBACK TO ${sp}` : 'ROLLBACK'); } catch { /* 回滚失败时保留原始异常 */ }
      throw e;
    }
  }) as TxWrapper;
  wrapped.deferred = wrapped;
  wrapped.immediate = wrapped;
  wrapped.exclusive = wrapped;
  (db as unknown as { transaction: unknown }).transaction = wrapped;
  return db;
}

/**
 * zx_20261202_2 O5（管子·度量衡）：把 ISO 时刻写成 SQLite 口径 `'YYYY-MM-DD HH:MM:SS'`（保留到秒）。
 *
 * 病根：事件投影器用 `event.timestamp`（ISO）写 `wa_tasks.updated_at`，其余写点用 `datetime('now')`
 * （空格）⇒ 同一列两种格式。JS 侧 `dbTimeMs()` 两种都能解析，但**原生 SQL `ORDER BY updated_at`**
 * 会把 ISO 排在空格之后（`'T' > ' '`），列表排序可能错位。
 */
export function toSqlTs(iso: string): string {
  const s = String(iso ?? '').trim();
  if (!s) return s;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/);
  return m ? `${m[1]} ${m[2]}` : s;
}

interface SqlTsDb {
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): unknown;
  };
}

/**
 * zx_20261202_2 O5：幂等归一——只把带 `'T'` 的 `updated_at` 改成 SQL 格式，**不动时刻**。
 * 返回改动行数。表/列不存在时跳过（老库/测试库）。
 */
export function normalizeSqlTimestamps(db: SqlTsDb): number {
  let n = 0;
  for (const table of ['wa_tasks', 'wa_projects']) {
    try {
      const c = (db.prepare(`SELECT count(*) AS c FROM ${table} WHERE updated_at LIKE '%T%'`).get() as { c?: number } | undefined)?.c ?? 0;
      if (c > 0) {
        db.prepare(`UPDATE ${table} SET updated_at = replace(substr(updated_at, 1, 19), 'T', ' ') WHERE updated_at LIKE '%T%'`).run();
        n += c;
      }
    } catch { /* 表不存在/无该列 ⇒ 跳过 */ }
  }
  return n;
}
