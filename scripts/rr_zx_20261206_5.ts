/**
 * zx_20261206_5「同父续写」受控回归。
 *
 * A 同父兄弟可续写：同父非空 ⇒ 放行；不同父/父为空/父关系查不到 ⇒ 仍拒（fail-closed）。
 * B 代码文件记 changed_by：write_file/edit_file 共用 isVersionSnapshotPath；otherWriters 能从
 *   .tsx 版本行看到“还有谁写过”；快照截断仍生效。
 * C build pins。
 *
 * 纪律：断言文案不含失败字形；真实现/真文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { crossTaskDeliverableRefusal } from '../apps/worker-ant-desktop/src/main/core/tools/write.js';
import { otherWriters } from '../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js';
import { snapshotForVersion, VERSION_SNAPSHOT_LIMIT } from '../apps/worker-ant-desktop/src/main/core/deliverable-types.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const FP = '/wd/plans/shared.tsx';

type AnyDb = import('better-sqlite3').Database;
function mkdb(opts: { withTasks?: boolean } = {}): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, type TEXT, name TEXT, description TEXT, file_path TEXT, status TEXT, is_primary INTEGER DEFAULT 0, updated_at TEXT, created_at TEXT);
    CREATE TABLE wa_deliverable_versions (id TEXT PRIMARY KEY, deliverable_id TEXT NOT NULL, file_path TEXT NOT NULL, content_snapshot TEXT, size INTEGER, version INTEGER, changed_by TEXT, created_at TEXT DEFAULT (datetime('now')));
  `);
  if (opts.withTasks) {
    // zx_20261207_2 S5（I1）：跨任务闸现在还要读 status/context_json（旧 owner 已完成 + scheme_ref 续写）；
    //   夹具补列，避免“列缺失 ⇒ fail-closed”把同父放行也一并拒掉。
    d.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, title TEXT, parent_task_id TEXT, status TEXT, context_json TEXT)');
  }
  return d as unknown as AnyDb;
}
const insDeliv = (d: AnyDb, id: string, taskId: string, fp = FP): void => {
  (d as unknown as { prepare: (s: string) => { run: (...a: unknown[]) => unknown } })
    .prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, file_path, status) VALUES (?, 'p1', ?, 'code', 'shared', ?, 'completed')")
    .run(id, taskId, fp);
};
const insTask = (d: AnyDb, id: string, parent: string): void => {
  (d as unknown as { prepare: (s: string) => { run: (...a: unknown[]) => unknown } })
    .prepare('INSERT INTO wa_tasks (id, title, parent_task_id) VALUES (?, ?, ?)').run(id, `T-${id}`, parent);
};

function groupA(): void {
  console.log('\n【A】同父兄弟可续写');
  // 同父：s1 拥有，s2 续写 ⇒ 放行
  {
    const db = mkdb({ withTasks: true });
    insTask(db, 's1', 'plan'); insTask(db, 's2', 'plan');
    insDeliv(db, 'd1', 's1');
    eq(crossTaskDeliverableRefusal(db, 'p1', FP, 's2'), null, 'A1 同父兄弟 ⇒ 放行');
    eq(crossTaskDeliverableRefusal(db, 'p1', FP, 's1'), null, 'A2 同一任务 ⇒ 放行');
  }
  // 不同父 ⇒ 仍拒
  {
    const db = mkdb({ withTasks: true });
    insTask(db, 'owner', 'p1'); insTask(db, 'other', 'p2');
    insDeliv(db, 'd1', 'owner');
    const r = crossTaskDeliverableRefusal(db, 'p1', FP, 'other');
    ok(!!r && r.ownerTaskId === 'owner' && /跨任务覆盖已被拒绝/.test(r.error), 'A3 不同父 ⇒ 仍拒并带 ownerTaskId', JSON.stringify(r));
  }
  // 同父但父为空 ⇒ 仍拒
  {
    const db = mkdb({ withTasks: true });
    insTask(db, 'a', ''); insTask(db, 'b', '');
    insDeliv(db, 'd1', 'a');
    ok(!!crossTaskDeliverableRefusal(db, 'p1', FP, 'b'), 'A4 父为空 ⇒ 仍拒（不把“都是空”当同父）');
  }
  // 父关系表缺失 ⇒ 仍拒（旧 rr 夹具）
  {
    const db = mkdb();
    insDeliv(db, 'd1', 'owner');
    ok(!!crossTaskDeliverableRefusal(db, 'p1', FP, 'child'), 'A5 父关系查不到 ⇒ 仍拒（fail-closed）');
  }
  // 无属主（项目级成果）⇒ 放行
  {
    const db = mkdb();
    insDeliv(db, 'd1', '');
    eq(crossTaskDeliverableRefusal(db, 'p1', FP, 'anyone'), null, 'A6 无属主 ⇒ 放行');
  }
}

function groupB(): void {
  console.log('\n【B】代码文件记 changed_by');
  const src = read(`${A}/src/main/core/tools/write.ts`);
  const code = stripKeepingLines(src).join('\n');
  ok(code.includes('isVersionSnapshotPath'), 'B1 写口有 isVersionSnapshotPath（定义/接线）');
  ok(/isUpdate\s*=\s*isVersionSnapshotPath\(fp\)/.test(code), 'B2 write_file 的 isUpdate 走统一判据');
  ok(/newContent\s*!==\s*content\s*&&\s*isVersionSnapshotPath\(fp\)/.test(code), 'B3 edit_file 的快照条件走统一判据');
  ok(!/isUpdate\s*=\s*fp\.endsWith\('\.md'\)/.test(code), 'B4 write_file 不再只认 .md（旧条件已收口）');

  // 读口：.tsx 版本行 changed_by=S2 ⇒ otherWriters 回 S2
  {
    const db = mkdb({ withTasks: true });
    insTask(db, 's1', 'plan'); insTask(db, 's2', 'plan');
    insDeliv(db, 'd1', 's1');
    (db as unknown as { prepare: (s: string) => { run: (...a: unknown[]) => unknown } })
      .prepare("INSERT INTO wa_deliverable_versions (id, deliverable_id, file_path, content_snapshot, size, version, changed_by) VALUES ('v2','d1',?, '', 12, 2, 's2')")
      .run(FP);
    const m = otherWriters(db as unknown as Parameters<typeof otherWriters>[0], [{ id: 'd1', task_id: 's1' }]);
    eq(m.get('d1'), [{ id: 's2', title: 'T-s2' }], 'B5 otherWriters 从 .tsx 版本行看到续写者 S2');
  }

  // 快照截断仍生效
  {
    const small = snapshotForVersion('x'.repeat(100));
    ok(!small.truncated && small.text.length === 100, 'B6 ≤50KB 原样');
    const big = snapshotForVersion('x'.repeat(VERSION_SNAPSHOT_LIMIT + 1000));
    ok(big.truncated && big.text.length < VERSION_SNAPSHOT_LIMIT + 1000, 'B7 >50KB 截断（保留头尾）');
  }
}

function main(): void {
  groupA();
  groupB();
  console.log('\n【C】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, A, 'dist') });
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
