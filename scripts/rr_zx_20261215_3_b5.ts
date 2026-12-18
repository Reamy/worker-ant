/**
 * zx_20261215_3 B5 受控回归：边界确权与定时机制共存（M-03 / M-06）。
 *
 * 覆盖（全部直跑真实现 / 读去注释源代码，不手抄等价物）：
 *   A `wa_schedules` 触发落 `source='cron'` 任务行且 `source_ref` 留空——同一计划连续两轮到点各落一行，
 *     真 `idx_wa_tasks_source_ref` 唯一索引不冲突（M-03 两侧：留空可两行；若填同值会撞唯一索引的负标本）。
 *   B 共存边界声明在位：`schedule-trigger.ts` 头注释写明与既有项目级 cron / 岗位例行 / `wa_jobs.scheduled_at`
 *     各自一本账（M-06）；既有注册点仍在（`main/index.ts` 的 registerCronJob / registerRoutineJob 未被删）。
 *   C 静态：`insertCronTask` 的 INSERT 不写 `source_ref`。
 *
 * 纪律：断言文案不含失败字形；夹具用真 `WA_SCHEDULES_DDL` 与真唯一索引；零网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { WA_SCHEDULES_DDL } from '../apps/worker-ant-desktop/src/main/core/schedule-engine.js';
import { createScheduleTrigger } from '../apps/worker-ant-desktop/src/main/core/schedule-trigger.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const readCode = (rel: string): string => stripKeepingLines(read(rel)).join('\n');

/** 夹具：真 WA_SCHEDULES_DDL + `wa_tasks` 最小列集 + 真唯一索引（与 database.ts 同形）。 */
function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(WA_SCHEDULES_DDL);
  db.exec(`
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      status TEXT DEFAULT 'pending',
      source TEXT DEFAULT 'user',
      position_id TEXT NOT NULL DEFAULT '',
      acceptance_criteria TEXT DEFAULT '',
      priority INTEGER DEFAULT 0,
      context_json TEXT DEFAULT '{}',
      thread_id TEXT NOT NULL DEFAULT '',
      source_ref TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX idx_wa_tasks_source_ref
      ON wa_tasks(project_id, source, source_ref) WHERE source_ref <> '';
  `);
  return db;
}

function insertSchedule(db: DatabaseSync): string {
  const id = 'sched-1';
  db.prepare(
    `INSERT INTO wa_schedules (id, project_id, cron, interval_seconds, kind, prompt, acceptance, enabled, next_run_at)
     VALUES (?, ?, '', 60, 'interval', 'B5 共存边界测试计划', '', 1, ?)`,
  ).run(id, 'proj-b5', '2026-12-15T00:00:00.000Z');
  return id;
}

function sectionA(): void {
  console.log('\n【A】cron 落行 source_ref 留空 + 连续两轮不撞唯一索引（M-03）');
  const db = makeDb();
  const sid = insertSchedule(db);
  const trig = createScheduleTrigger({ db: db as never, ensureProject: () => 'proj-b5' });
  const t1 = new Date('2026-12-15T00:00:30.000Z');
  const r1 = trig.scanOnce(t1);
  eq([r1.due, r1.fired, r1.failed], [1, 1, 0], 'A1 第一轮到点：due=1 fired=1 failed=0');
  const rows1 = db.prepare("SELECT id, source, source_ref, context_json FROM wa_tasks WHERE source='cron'").all() as Array<{ id: string; source: string; source_ref: string; context_json: string }>;
  eq(rows1.length, 1, 'A2 第一轮落 1 条 source=cron 行');
  eq(rows1[0]?.source_ref, '', 'A3 cron 行 source_ref 留空（不填 schedule_id）');
  const ctx1 = JSON.parse(rows1[0]?.context_json ?? '{}') as { cron?: boolean; schedule_id?: string };
  ok(ctx1.cron === true && ctx1.schedule_id === sid, 'A4 context_json 记 { cron:true, schedule_id }', JSON.stringify(ctx1));

  // 第二轮（下一格）：同计划再落一行；source_ref 留空 ⇒ 唯一索引不拦（若误填 schedule_id 这里会抛 UNIQUE）。
  const r2 = trig.scanOnce(new Date('2026-12-15T00:01:30.000Z'));
  eq([r2.due, r2.fired, r2.failed], [1, 1, 0], 'A5 第二轮到点：due=1 fired=1 failed=0（不撞唯一索引）');
  const n = Number((db.prepare("SELECT COUNT(*) AS c FROM wa_tasks WHERE source='cron'").get() as { c: number }).c);
  eq(n, 2, 'A6 两轮共 2 条 cron 行（源 ref 留空下唯一索引未冲突）');

  // 负标本：若人为填同值 source_ref，真唯一索引会抛 UNIQUE（证明 A6 的零冲突不是索引没生效）。
  let uniqErr = '';
  try {
    db.prepare(
      `INSERT INTO wa_tasks (id, project_id, title, source, source_ref) VALUES ('dup-1', 'proj-b5', 'x', 'cron', ?)`,
    ).run(sid);
    db.prepare(
      `INSERT INTO wa_tasks (id, project_id, title, source, source_ref) VALUES ('dup-2', 'proj-b5', 'x', 'cron', ?)`,
    ).run(sid);
  } catch (e) {
    uniqErr = (e as Error).message;
  }
  ok(/UNIQUE/i.test(uniqErr), 'A7 负标本：同 project+source+同非空 source_ref 撞真唯一索引', uniqErr.slice(0, 80));
  db.close();
}

function sectionB(): void {
  // zx_20261215_4 S2（M-06）：三类定时机制（通用计划/项目 cron/岗位例行）已合并为统一 wa_schedules + 单触发引擎；
  // 原「共存边界」判据按新真源重定向为更强形状：旧 node-cron 双注册已撤、统一迁移/同步接线在位。
  console.log('\n【B】统一调度真源与旧双注册撤除（M-06 合并后）');
  const triggerSrc = read('apps/worker-ant-desktop/src/main/core/schedule-trigger.ts');
  ok(triggerSrc.includes('统一调度') && triggerSrc.includes('唯一触发器'), 'B1 schedule-trigger 头注释声明统一调度与唯一触发器');
  ok(triggerSrc.includes('项目级 cron') && triggerSrc.includes('岗位例行') && triggerSrc.includes('wa_jobs.scheduled_at'),
    'B2 声明点名三类计划（通用/项目级 cron/岗位例行）及 wa_jobs.scheduled_at 边界');
  const syncSrc = read('apps/worker-ant-desktop/src/main/core/schedule-sync.ts');
  ok(syncSrc.includes('唯一计划真源') && syncSrc.includes('syncProjectCronSchedules') && syncSrc.includes('migrateLegacySchedules'),
    'B3 统一同步/迁移模块在位（wa_schedules 为唯一计划真源）');
  const mainSrc = readCode('apps/worker-ant-desktop/src/main/index.ts');
  ok(!mainSrc.includes('registerCronJob(') && !mainSrc.includes('registerRoutineJob('),
    'B4 主进程不再双注册 node-cron（项目/例行统一由 wa_schedules 20s 扫描驱动）');
  ok(mainSrc.includes('createScheduleTrigger(') && mainSrc.includes('runProjectCommand') && mainSrc.includes('resolveProjectPosition'),
    'B5 主进程统一扫描器注入三类动作依赖（project_command/position/emit）');
  ok(fs.existsSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/position-routines.ts')) &&
    fs.existsSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/schedule-sync.ts')),
    'B6 岗位例行适配模块与统一同步模块在位');
  const triggerCode = readCode('apps/worker-ant-desktop/src/main/core/schedule-trigger.ts');
  ok(triggerCode.includes("source='cron'") && triggerCode.includes('schedule_id'), 'B7 触发器落行口径仍是 source=cron 且 context_json 记 schedule_id');
  ok(syncSrc.includes('routine_kind') || syncSrc.includes("'routine'"), 'B8 旧岗位例行已迁入统一表（owner_kind routine 路径在位）');
}

function sectionC(): void {
  console.log('\n【C】静态：insertCronTask 不写 source_ref');
  const src = readCode('apps/worker-ant-desktop/src/main/core/schedule-trigger.ts');
  const idx = src.indexOf('INSERT INTO wa_tasks');
  ok(idx > 0, 'C1 找到 insertCronTask 的 INSERT SQL');
  const sql = src.slice(idx, idx + 320);
  ok(!/source_ref/.test(sql), 'C2 INSERT 列清单不含 source_ref（走默认空串）', sql.slice(0, 120).replace(/\s+/g, ' '));
  ok(/VALUES \(\?, \?, \?, \?, 'pending', 'cron'/.test(sql), 'C3 INSERT 仍以 source=\'cron\' 落 pending 行');
}

function main(): void {
  checkBuildPins(ok);
  sectionA();
  sectionB();
  sectionC();
  console.log(`\n[rr_zx_20261215_3_b5] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
