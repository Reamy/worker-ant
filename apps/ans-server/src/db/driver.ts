/**
 * zx_20261217_5 B3（M-14）：ANS 开库的**驱动解耦**（仿桌面 `apps/worker-ant-desktop/src/main/database.ts`）。
 *
 * 病根：`schema.ts` 顶层 `import Database from 'better-sqlite3'` —— 桌面 dev 运行期共享包为 Electron ABI
 *   （NODE_MODULE_VERSION 130）而系统 node 为 127 ⇒ ANS 的 rr / vitest 直跑报 `ERR_DLOPEN_FAILED`，
 *   只能绕闸重建原生件。现改为惰性加载：
 *   · `WA_DB_DRIVER=node-sqlite` 或 better-sqlite3 加载报**ABI 不符** ⇒ 退到 Node 内建 `node:sqlite`；
 *   · 其它加载失败（缺包/编译坏/权限）一律原样抛出（不掩盖真包装问题）；
 *   · 用 `withTransaction` 补 `node:sqlite` 缺的 `.transaction()`（与桌面 `core/db-compat.ts` 同语义），
 *     并补 `name` 属性（`index.ts` 启动日志读 `db.name`）。
 * 生产（Node 服务 / tsx）ABI 相符 ⇒ 默认仍走 better-sqlite3，行为不变。
 */
import type Database from 'better-sqlite3';
import { createRequire } from 'node:module';

let cachedCtor: unknown = null;

interface TxWrapper {
  (...args: unknown[]): unknown;
  deferred: TxWrapper;
  immediate: TxWrapper;
  exclusive: TxWrapper;
}

/** 给 node:sqlite DatabaseSync 挂 `.transaction(fn)`（BEGIN/COMMIT/ROLLBACK + 嵌套 SAVEPOINT）。 */
function withTransaction<T>(db: T & { exec(sql: string): unknown }): T {
  if (typeof (db as unknown as { transaction?: unknown }).transaction === 'function') return db;
  let depth = 0;
  const wrapped = ((fn: (...a: unknown[]) => unknown) =>
    (...args: unknown[]) => {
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
        try {
          db.exec(sp ? `ROLLBACK TO ${sp}` : 'ROLLBACK');
        } catch {
          /* 回滚失败保留原异常 */
        }
        throw e;
      }
    }) as TxWrapper;
  wrapped.deferred = wrapped;
  wrapped.immediate = wrapped;
  wrapped.exclusive = wrapped;
  (db as unknown as { transaction: unknown }).transaction = wrapped;
  return db;
}

function openNodeSqlite(file: string): Database.Database {
  const req = createRequire(import.meta.url);
  const { DatabaseSync } = req('node:sqlite') as { DatabaseSync: new (f: string) => unknown };
  const db = new DatabaseSync(file) as unknown as Database.Database & { exec(sql: string): unknown; name?: string };
  // node:sqlite DatabaseSync 无 `.name`（index.ts 启动日志读它）——补只读同值属性。
  if (typeof (db as unknown as { name?: unknown }).name !== 'string') {
    try {
      Object.defineProperty(db, 'name', { value: file, enumerable: false, configurable: true });
    } catch {
      /* 冻结对象/不可扩展时忽略（日志会显示 undefined，不阻断开库） */
    }
  }
  return withTransaction(db) as unknown as Database.Database;
}

export type AnsDbDriverChoice = 'auto' | 'node-sqlite' | 'better-sqlite3';

/** 仅 ABI 不符才回退（其它加载错误照抛；纯函数供受控回归两只标本）。 */
export function isAbiMismatchError(message: unknown): boolean {
  return /NODE_MODULE_VERSION|was compiled against a different Node\.js version/i.test(String(message ?? ''));
}

/**
 * 打开 ANS 库的**唯一入口**。`choice` 供受控回归分别钉两条驱动分支；生产调用缺省 `auto`。
 */
export function openAnsDatabase(file: string, choice: AnsDbDriverChoice = 'auto'): Database.Database {
  const envChoice = process.env.WA_DB_DRIVER === 'node-sqlite' ? 'node-sqlite' : null;
  if (choice === 'node-sqlite' || (choice === 'auto' && envChoice === 'node-sqlite')) return openNodeSqlite(file);
  if (choice === 'auto' && cachedCtor) return new (cachedCtor as new (f: string) => Database.Database)(file);
  try {
    const req = createRequire(import.meta.url);
    const m = req('better-sqlite3') as { default?: unknown };
    const Ctor = (m.default ?? m) as new (f: string) => Database.Database;
    const db = new Ctor(file);
    cachedCtor = Ctor;
    return db;
  } catch (e) {
    if (choice === 'better-sqlite3') throw e;
    const msg = String((e as Error)?.message ?? e);
    if (!isAbiMismatchError(msg)) throw e;
    // ABI 不符（桌面 dev 运行期常见）：仅本进程退到 node:sqlite，不改磁盘 .node 文件。
    console.warn('[ANS] better-sqlite3 与本进程 ABI 不符，本次改用 node:sqlite 打开数据库。');
    return openNodeSqlite(file);
  }
}
