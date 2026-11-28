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
