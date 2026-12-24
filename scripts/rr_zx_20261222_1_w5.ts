/**
 * rr_zx_20261222_1_w5 —— 修复轮 W5「任务详情页 task:get 热点查询走既有索引」（M-30）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const ROOT = path.join(__dirname, '..');
const rd = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function main(): void {
  console.log('\n########## zx_20261222_1 W5 · task:get 事件查询走索引 ##########');
  // 真 schema 索引：idx_event_aggregate(aggregate_type, aggregate_id)
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY, aggregate_type TEXT, aggregate_id TEXT, event_type TEXT, occurred_at TEXT, payload TEXT);");
  db.exec("CREATE INDEX idx_event_aggregate ON wa_event_log(aggregate_type, aggregate_id);");
  db.exec("CREATE INDEX idx_event_type_time ON wa_event_log(event_type, occurred_at);");
  const plan = (sql: string): string => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail?: string }>).map((r) => r.detail || '').join(' | ');
  const pOld = plan("SELECT MAX(occurred_at) AS t FROM wa_event_log WHERE aggregate_id = 'x'");
  const pNew = plan("SELECT MAX(occurred_at) AS t FROM wa_event_log WHERE aggregate_type = 'task' AND aggregate_id = 'x'");
  ok(pNew.includes('idx_event_aggregate'), 'W5-1 修后 SQL 使用 idx_event_aggregate', pNew);
  ok(!pOld.includes('idx_event_aggregate'), 'W5-2 修前 SQL 无法使用该索引（真缺口）', pOld);
  // 结果等价（两向）
  db.prepare("INSERT INTO wa_event_log (aggregate_type,aggregate_id,event_type,occurred_at,payload) VALUES ('task','x','task.step_finished','2026-12-21 01:00:00','{}')").run();
  db.prepare("INSERT INTO wa_event_log (aggregate_type,aggregate_id,event_type,occurred_at,payload) VALUES ('other','x','other.thing','2026-12-21 02:00:00','{}')").run();
  db.prepare("INSERT INTO wa_event_log (aggregate_type,aggregate_id,event_type,occurred_at,payload) VALUES ('task','y','task.step_finished','2026-12-21 03:00:00','{}')").run();
  const n = db.prepare("SELECT COUNT(*) AS c FROM wa_event_log WHERE aggregate_type = 'task' AND aggregate_id = 'x'").get() as { c: number };
  ok(n.c === 1, 'W5-3 含前导列谓词结果集正确（仅 task/x 一行）', String(n.c));

  const prog = rd('apps/worker-ant-desktop/src/main/core/task-progress.ts');
  ok(prog.includes("aggregate_type = 'task' AND aggregate_id = ?"), 'W5-4 task-progress 补 aggregate_type 谓词');
  const ipc = rd('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
  const hits = (ipc.match(/aggregate_type = 'task' AND aggregate_id/g) || []).length;
  ok(hits >= 4, 'W5-5 project.ipc task:get/task:events 4 处热查询均补谓词', `hits=${hits}`);
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261222_1_w5: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}
main();
