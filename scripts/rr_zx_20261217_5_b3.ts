/**
 * zx_20261217_5 B3 受控回归：ANS 开库驱动解耦（M-14）。
 *
 * 覆盖（直跑真实现）：
 *   A `WA_DB_DRIVER=node-sqlite` 下 `initDatabase(':memory:')` 建全表可跑（`ans_nodes` 含 `reach_addr`）；
 *     `db.transaction` 提交/回滚语义（node:sqlite 无 `.transaction()`，由 driver 薄 compat 补）；
 *     `db.name` 可读（index.ts 启动日志用；node:sqlite 无该属性，由 driver 补）。
 *   B 驱动判据纯函数：ABI 不符消息才回退，其它加载错误不回退（两只标本）。
 *   C 源码：`schema.ts` 无顶层 better-sqlite3 import、无 `.pragma(`、走 `openAnsDatabase`；
 *     `driver.ts` 认 `WA_DB_DRIVER=node-sqlite` + ABI 不符回退 + 不改磁盘。
 *
 * 纪律：零网络 / 零 electron；不以真实墙钟为判据；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { initDatabase } from '../apps/ans-server/src/db/schema.js';
import { isAbiMismatchError } from '../apps/ans-server/src/db/driver.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(actual: T, expected: T, label: string): void {
  ok(actual === expected, label, `actual=${String(actual)} expected=${String(expected)}`);
}
const ROOT = path.join(__dirname, '..');
const CODE = (rel: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

function sectionA(): void {
  console.log('\n【A】WA_DB_DRIVER=node-sqlite 下 initDatabase 真跑');
  const prev = process.env.WA_DB_DRIVER;
  process.env.WA_DB_DRIVER = 'node-sqlite';
  let db: ReturnType<typeof initDatabase> | null = null;
  try {
    db = initDatabase(':memory:');
    ok(!!db, 'A1 initDatabase(node-sqlite) 成功开库');
    eq(db.name, ':memory:', 'A2 db.name 可读（补 name 属性，护 index.ts 启动日志）');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>;
    const names = new Set(tables.map((t) => String(t.name)));
    ok(names.has('ans_nodes') && names.has('ans_ai_models') && names.has('ans_mcp_servers') && names.has('ans_billing_records'),
      'A3 核心表已建（ans_nodes / ans_ai_models / ans_mcp_servers / ans_billing_records）');
    const nodeCols = (db.prepare('PRAGMA table_info(ans_nodes)').all() as Array<{ name: string }>).map((c) => c.name);
    ok(nodeCols.includes('reach_addr'), 'A4 ans_nodes 含 reach_addr 列（S1 迁移保留）');
    // transaction：提交路径 + 回滚路径（node:sqlite 本身没有 .transaction，靠 driver 补）
    db.exec('CREATE TABLE tmp_tx_probe (v TEXT)');
    db.transaction(() => {
      db!.prepare('INSERT INTO tmp_tx_probe (v) VALUES (?)').run('committed');
    })();
    let rolledBack = false;
    try {
      db.transaction(() => {
        db!.prepare('INSERT INTO tmp_tx_probe (v) VALUES (?)').run('will_rollback');
        throw new Error('force rollback');
      })();
    } catch { rolledBack = true; }
    const rows = db.prepare('SELECT v FROM tmp_tx_probe ORDER BY v').all() as Array<{ v: string }>;
    eq(rows.map((r) => r.v).join(','), 'committed', 'A5 transaction：提交生效、抛错回滚（无 will_rollback）');
    ok(rolledBack, 'A6 transaction 回滚时原异常继续抛出');
    // 简单写入/查询往返（真实参数绑定）
    db.prepare("INSERT INTO ans_ai_providers (id, name) VALUES (?, ?)").run('probe-provider', 'Probe');
    const p = db.prepare('SELECT name FROM ans_ai_providers WHERE id = ?').get('probe-provider') as { name?: string } | undefined;
    eq(p?.name, 'Probe', 'A7 prepare/run/get 参数绑定往返一致');
  } finally {
    try { (db as unknown as { close?: () => void } | null)?.close?.(); } catch { /* 断开内存库失败不阻断 */ }
    if (prev === undefined) delete process.env.WA_DB_DRIVER; else process.env.WA_DB_DRIVER = prev;
  }
}

function sectionB(): void {
  console.log('\n【B】ABI 不符回退判据（两只标本）');
  ok(isAbiMismatchError('Error: The module was compiled against a different Node.js version using NODE_MODULE_VERSION 130. This version of Node.js requires NODE_MODULE_VERSION 127.'),
    'B1 NODE_MODULE_VERSION 不符消息 ⇒ 真（回退 node:sqlite）');
  ok(isAbiMismatchError('was compiled against a different Node.js version'), 'B2 英文 ABI 提示 ⇒ 真');
  ok(!isAbiMismatchError('Cannot find module better-sqlite3'), 'B3 缺包错误 ⇒ 假（照抛不掩盖）');
  ok(!isAbiMismatchError(''), 'B4 空消息 ⇒ 假');
}

function sectionC(): void {
  console.log('\n【C】源码接线');
  const schema = CODE('apps/ans-server/src/db/schema.ts');
  ok(!/^import Database from 'better-sqlite3';/m.test(schema), 'C1 schema.ts 无顶层值 import better-sqlite3');
  ok(schema.includes("import type Database from 'better-sqlite3'"), 'C2 仅保留 type import');
  ok(schema.includes('openAnsDatabase(target)'), 'C3 initDatabase 走 openAnsDatabase');
  ok(!/\.pragma\(/.test(schema), 'C4 schema.ts 无 .pragma( 专有调用（改 exec PRAGMA 通吃两驱动）');
  const drv = CODE('apps/ans-server/src/db/driver.ts');
  ok(drv.includes("process.env.WA_DB_DRIVER === 'node-sqlite'"), 'C5 driver 认 WA_DB_DRIVER=node-sqlite');
  ok(drv.includes('isAbiMismatchError') && drv.includes('NODE_MODULE_VERSION'), 'C6 ABI 不符才回退');
  ok(drv.includes('withTransaction(') && drv.includes("Object.defineProperty(db, 'name'"), 'C7 薄 compat 补 transaction 与 name');
  ok(drv.includes("req('node:sqlite')"), 'C8 用 Node 内建 node:sqlite');
}

function main(): void {
  console.log('== zx_20261217_5 B3: ANS 驱动解耦 ==');
  checkBuildPins(ok);
  sectionA();
  sectionB();
  sectionC();
  console.log(`\n[rr_zx_20261217_5_b3] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
