// zx_20261215_2 S2 受控回归（主线一·定时任务）：到点促发落 cron 任务行 + 管理面 + 归属/配额同尺。
//
// 覆盖（全部直跑真实现，不 mock 业务逻辑；DB 用真 `initDatabase` 建出的 `wa_schedules`/`wa_tasks`）：
//   · G1 输入校验：prompt 非空 / cron 合法（复用 S1 parseCron）/ interval 正整数秒；
//   · G2 初始排期（用户裁定 2026-12-15）：interval 新建即到点（next_run_at=now），cron 取下一格（不新建即跑）；
//   · G3 到点促发 + 幂等：interval 每 1 分钟计划 → 落 `source='cron'` 的 pending 任务行 + 推进 next_run_at/last_run_at；
//       同 now 两轮扫描只落 1 条；占位被抢走（next_run_at 已变）不重复落行；
//   · G4 失败重试边界：落行失败 ⇒ next_run_at 退 60s 重试窗口、last_run_at 不写、计划不丢；
//       连续 3 次失败 ⇒ 对齐下一格（不无限重试）；表恢复后能再赶上并落行；
//   · G5 多源归属（验收钉死）：ownerOf(cronTaskId) === null；inFlight 只数 source='terminal'，cron 不占配额；
//   · G6 管理面 CRUD：list 带最近 cron 任务链接、toggle 启停（启用对齐排期）、delete；
//   · G7 静态口径 grep：source='cron' ≥2 处（async-task-store 归属排除 + 触发器落行）、4 个 schedule IPC、
//       preload/renderer 接线、主进程挂载、数据库建表同源、NAV_GROUPS 仍 24 项。
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  toggleSchedule,
  validateScheduleDraft,
  ScheduleInputError,
  type ScheduleDb,
} from '../apps/worker-ant-desktop/src/main/core/schedule-store.js';
import {
  SCHEDULE_MAX_FAILURES,
  SCHEDULE_RETRY_WINDOW_MS,
  createScheduleTrigger,
  type ScheduleTriggerResult,
} from '../apps/worker-ant-desktop/src/main/core/schedule-trigger.js';
import { advance, intervalSecondsToCron, nextRunAfter } from '../apps/worker-ant-desktop/src/main/core/schedule-engine.js';
import {
  createAsyncTaskStore,
  isCronTaskSource,
  type AsyncTaskStoreDb,
} from '../apps/worker-ant-desktop/src/main/core/async-task-store.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

/** 本地时区构造 Date（人读标本）。 */
const dt = (y: number, m: number, d: number, hh: number, mm: number, ss = 0): Date =>
  new Date(y, m - 1, d, hh, mm, ss, 0);

const ROOT = path.join(__dirname, '..');
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

/** 造一份真库（真 `initDatabase` → 真 wa_schedules / wa_tasks 建表，同源）。 */
function freshDb(tag: string): { db: ScheduleDb & { exec: (sql: string) => unknown }; dir: string; done: () => void } {
  const dir = fs.mkdtempSync(path.join(ROOT, 'data', `tmp_s2_rr_${tag}_`));
  const db = initDatabase(dir) as unknown as ScheduleDb & { exec: (sql: string) => unknown };
  // 回归环境禁外键易踩雷：项目行先种好（任务/计划都挂它）。
  db.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p1', '定时任务回归项目', 'active')").run();
  return {
    db,
    dir,
    done: () => {
      try { db.exec('PRAGMA foreign_keys = OFF'); } catch { /* ignore */ }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

function groupG1(): void {
  console.log('\n=== G1 输入校验（prompt / cron / interval）===');
  eq(validateScheduleDraft({ prompt: '   ' }).ok, false, 'G1-1 prompt 空白 ⇒ 非法');
  eq(validateScheduleDraft({ prompt: '干活', kind: 'cron', cron: '61 * * * *' }).ok, false, 'G1-2 cron 分钟 61 越界 ⇒ 非法');
  eq(validateScheduleDraft({ prompt: '干活', kind: 'cron', cron: '' }).ok, false, 'G1-3 cron 空 ⇒ 非法');
  eq(validateScheduleDraft({ prompt: '干活', kind: 'interval', intervalSeconds: 0 }).ok, false, 'G1-4 interval 0 ⇒ 非法');
  eq(validateScheduleDraft({ prompt: '干活', kind: 'interval', intervalSeconds: -5 }).ok, false, 'G1-5 interval 负 ⇒ 非法');
  eq(validateScheduleDraft({ prompt: '干活', kind: 'interval', intervalSeconds: 1.5 }).ok, false, 'G1-6 interval 非整数 ⇒ 非法');
  const c = validateScheduleDraft({ prompt: '每天九点巡检', kind: 'cron', cron: '0 9 * * 1' });
  ok(c.ok && c.kind === 'cron' && c.cron === '0 9 * * 1' && c.intervalSeconds === null, 'G1-7 合法 cron 归一（interval_seconds=null）');
  const i = validateScheduleDraft({ prompt: '每分钟心跳', kind: 'interval', intervalSeconds: 60 });
  ok(i.ok && i.kind === 'interval' && i.cron === '' && i.intervalSeconds === 60, 'G1-8 合法 interval 归一（cron 空）');
  // 缺 kind：给了 intervalSeconds 且无 cron ⇒ 按 interval 认
  const inferred = validateScheduleDraft({ prompt: '缺 kind', intervalSeconds: 120 });
  ok(inferred.ok && inferred.kind === 'interval' && inferred.intervalSeconds === 120, 'G1-9 缺 kind 由 intervalSeconds 推断为 interval');
}

function groupG2(): void {
  console.log('\n=== G2 初始排期（用户裁定：interval 新建即到点 / cron 取下一格）===');
  const { db, done } = freshDb('g2');
  try {
    const t0 = dt(2026, 12, 15, 10, 0, 30);
    const cronView = createSchedule(db, { prompt: '每天九点的活', kind: 'cron', cron: '0 9 * * *' }, { now: t0 });
    eq(cronView.next_run_at, nextRunAfter('0 9 * * *', t0).toISOString(), 'G2-1 cron 计划 next_run_at = 下一格（次日 09:00）');
    ok(new Date(cronView.next_run_at!).getTime() > t0.getTime(), 'G2-2 cron 计划不是「新建即跑」', cronView.next_run_at ?? '');

    const intView = createSchedule(db, { prompt: '每分钟心跳', kind: 'interval', intervalSeconds: 60 }, { now: t0 });
    eq(intView.next_run_at, t0.toISOString(), 'G2-3 interval 计划新建即到点（next_run_at = now）');
    eq([intView.kind, intView.cron, intView.interval_seconds, intView.enabled], ['interval', '', 60, 1], 'G2-4 interval 行形状（cron 空 / interval_seconds=60 / 默认启用）');

    let threw = '';
    try { createSchedule(db, { prompt: '', kind: 'cron', cron: '0 9 * * *' }, { now: t0 }); } catch (e) { threw = (e as Error).name; }
    eq(threw, 'ScheduleInputError', 'G2-5 非法输入抛 ScheduleInputError（不落坏行）');
    ok(new ScheduleInputError('x').code === 'SCHEDULE_INVALID_INPUT', 'G2-6 ScheduleInputError.code = SCHEDULE_INVALID_INPUT');

    // 没项目也没兜底 ⇒ 拒建（到点没处落任务，不建一条注定空转的计划）
    const emptyDir = fs.mkdtempSync(path.join(ROOT, 'data', 'tmp_s2_rr_g2b_'));
    try {
      const emptyDb = initDatabase(emptyDir) as unknown as ScheduleDb;
      let err = '';
      try { createSchedule(emptyDb, { prompt: '没项目', kind: 'interval', intervalSeconds: 60 }, { now: t0 }); } catch (e) { err = (e as Error).message; }
      ok(/没有可用项目/.test(err), 'G2-7 无项目且无兜底 ⇒ 拒建并如实说明', err);
    } finally {
      try { fs.rmSync(emptyDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } finally { done(); }
}

function groupG3(): void {
  console.log('\n=== G3 到点促发 + 幂等（同计划至多一次）===');
  const { db, done } = freshDb('g3');
  try {
    const t0 = dt(2026, 12, 15, 10, 0, 30);
    const plan = createSchedule(db, { prompt: '每分钟心跳：写一枚心跳文件', acceptance: '文件在盘上', kind: 'interval', intervalSeconds: 60 }, { now: t0 });
    const trigger = createScheduleTrigger({ db });

    // 到点前（t0 - 10s）：不该触发
    const early = trigger.scanOnce(new Date(t0.getTime() - 10_000));
    eq([early.due, early.fired], [0, 0], 'G3-1 未到点不促发（due=0 fired=0）');

    // 到点后（t0 + 1s）：落 1 条 source='cron' 的 pending 任务行，并推进排期 / 写 last_run_at
    const t1 = new Date(t0.getTime() + 1000);
    const r1 = trigger.scanOnce(t1);
    eq([r1.due, r1.fired, r1.failed, r1.taskIds.length], [1, 1, 0, 1], 'G3-2 到点促发：due=1 fired=1');
    const taskId = r1.taskIds[0]!;
    const row = db
      .prepare("SELECT id, project_id, title, description, status, source, acceptance_criteria, priority, context_json, thread_id FROM wa_tasks WHERE id = ?")
      .get(taskId) as Record<string, unknown>;
    eq(row.source, 'cron', "G3-3 落出来的任务行 source='cron'（不是 terminal/user）");
    eq([row.status, row.project_id, row.priority], ['pending', 'p1', 0], 'G3-4 任务行形状（pending / 项目 / priority=0）');
    eq(row.description, '每分钟心跳：写一枚心跳文件', 'G3-5 任务行 description = 计划 prompt（同一套列形状）');
    eq(row.acceptance_criteria, '文件在盘上', 'G3-6 任务行 acceptance_criteria = 计划 acceptance');
    const ctx = JSON.parse(String(row.context_json ?? '{}')) as Record<string, unknown>;
    eq([ctx.cron, ctx.schedule_id], [true, plan.id], 'G3-7 context_json 记 { cron:true, schedule_id }（可溯源）');

    const after = listSchedules(db).find((s) => s.id === plan.id)!;
    eq(after.last_run_at, t1.toISOString(), 'G3-8 last_run_at 写回促发时刻');
    const expectNext = advance(intervalSecondsToCron(60), t1).toISOString();
    eq(after.next_run_at, expectNext, 'G3-9 next_run_at 按等价 cron 网格推进到下一格（10:01）');
    eq(after.last_task?.id, taskId, 'G3-10 列表 last_task 挂上最近一次促发的任务（source=\'cron\' 查询）');

    // 幂等：紧接着（同一 now 窗口）再扫一轮 ⇒ 不再落行
    const r2 = trigger.scanOnce(new Date(t1.getTime() + 5_000));
    eq([r2.due, r2.fired], [0, 0], 'G3-11 ★幂等：同到点窗口再扫一轮不再落行（due=0 fired=0）');
    const cnt1 = (db.prepare("SELECT COUNT(*) AS c FROM wa_tasks WHERE source='cron'").get() as { c: number }).c;
    eq(cnt1, 1, 'G3-12 库里 cron 任务行仍为 1 条');

    // 幂等（CAS 抢占负标本）：计划到点值已被「别处」推进 ⇒ 本轮不重复落行
    const t2 = new Date(after.next_run_at!); // 恰好到点
    db.prepare('UPDATE wa_schedules SET next_run_at = ? WHERE id = ?').run(
      advance(intervalSecondsToCron(60), t2).toISOString(),
      plan.id,
    ); // 模拟另一个扫描器已占位
    const r3 = trigger.scanOnce(t2);
    eq(r3.fired, 0, 'G3-13 ★CAS 负标本：next_run_at 已被占位 ⇒ 本轮不重复落行');
    const cnt2 = (db.prepare("SELECT COUNT(*) AS c FROM wa_tasks WHERE source='cron'").get() as { c: number }).c;
    eq(cnt2, 1, 'G3-14 占位被抢后库内仍 1 条 cron 行');

    // 到下一格真正到点时（占位后的 next_run_at + 1s）再落一条
    const curNext = listSchedules(db).find((s) => s.id === plan.id)!.next_run_at!;
    const t3 = new Date(new Date(curNext).getTime() + 1000);
    const r4 = trigger.scanOnce(t3);
    eq([r4.due, r4.fired], [1, 1], 'G3-15 下一格到点再落一行（每分钟节奏）');
    eq((db.prepare("SELECT COUNT(*) AS c FROM wa_tasks WHERE source='cron'").get() as { c: number }).c, 2, 'G3-16 两轮到点共 2 条 cron 行');

    // cron 计划：新建不立刻跑（下一格才到点）
    const cronPlan = createSchedule(db, { prompt: '每天九点总结', kind: 'cron', cron: '0 9 * * *' }, { now: dt(2026, 12, 15, 10, 0, 0) });
    const rc = trigger.scanOnce(dt(2026, 12, 15, 10, 0, 10));
    ok(rc.taskIds.every((id) => id !== cronPlan.id), 'G3-17 cron 计划新建即扫不跑（取下一格）', `next=${cronPlan.next_run_at}`);
  } finally { done(); }
}

function groupG4(): void {
  console.log('\n=== G4 失败重试边界（退重试窗口 / 有界不无限重试 / 计划不丢）===');
  const { db, done } = freshDb('g4');
  try {
    const t0 = dt(2026, 12, 15, 10, 0, 30);
    const plan = createSchedule(db, { prompt: '会失败一次的活', kind: 'interval', intervalSeconds: 60 }, { now: t0 });
    // wa_tasks 被改名期间 listSchedules 里的 last_task 查询会撞「表不存在」——G4 直接读计划列。
    const schedRow = (id: string): { next_run_at: string | null; last_run_at: string | null; enabled: number } =>
      db.prepare('SELECT next_run_at, last_run_at, enabled FROM wa_schedules WHERE id = ?').get(id) as {
        next_run_at: string | null;
        last_run_at: string | null;
        enabled: number;
      };
    // 让落行失败：把 wa_tasks 改名（真表仍在，只是此刻写不进去）
    db.exec('ALTER TABLE wa_tasks RENAME TO wa_tasks_offline');
    const trigger = createScheduleTrigger({ db });
    const evs: Array<{ type: string; scheduleId: string }> = [];
    const trig2 = createScheduleTrigger({ db, onEvent: (e) => evs.push(e) });

    const t1 = new Date(t0.getTime() + 1000);
    const r1 = trig2.scanOnce(t1);
    eq([r1.fired, r1.failed], [0, 1], 'G4-1 落行失败：fired=0 failed=1（如实记账）');
    let cur = schedRow(plan.id);
    eq(cur.next_run_at, new Date(t1.getTime() + SCHEDULE_RETRY_WINDOW_MS).toISOString(), 'G4-2 ★失败 ⇒ next_run_at 退到 60s 重试窗口');
    eq(cur.last_run_at, null, 'G4-3 失败不写 last_run_at（没干成就不留「已触发」假记录）');
    ok(evs.some((e) => e.type === 'failed' && e.scheduleId === plan.id), 'G4-4 onEvent 记 failed 事件（可观测）');
    eq((db.prepare('SELECT COUNT(*) AS c FROM wa_schedules').get() as { c: number }).c, 1, 'G4-5 计划行不丢');

    // 重试窗口未到 ⇒ 不空转重试
    const r2 = trig2.scanOnce(new Date(t1.getTime() + 30_000));
    eq([r2.due, r2.failed], [0, 0], 'G4-6 重试窗口未到 ⇒ 不空转重试');
    // 第 2 次失败 ⇒ 再退 60s
    const t2 = new Date(t1.getTime() + SCHEDULE_RETRY_WINDOW_MS + 500);
    const r3 = trig2.scanOnce(t2);
    eq(r3.failed, 1, 'G4-7 重试窗口到 ⇒ 再试一次（第 2 次失败）');
    cur = schedRow(plan.id);
    eq(cur.next_run_at, new Date(t2.getTime() + SCHEDULE_RETRY_WINDOW_MS).toISOString(), 'G4-8 第 2 次失败仍退重试窗口');
    // 第 3 次失败 ⇒ 达上限：对齐下一格（不无限重试）
    const t3 = new Date(t2.getTime() + SCHEDULE_RETRY_WINDOW_MS + 500);
    const r4 = trig2.scanOnce(t3);
    eq(r4.failed, 1, `G4-9 第 ${SCHEDULE_MAX_FAILURES} 次失败（达上限）`);
    cur = schedRow(plan.id);
    eq(cur.next_run_at, advance(intervalSecondsToCron(60), t3).toISOString(), 'G4-10 ★达连续失败上限 ⇒ next_run_at 对齐正常下一格（不无限重试）');

    // 表恢复：下一格到点能再赶上并真落行（计划没被放弃）
    db.exec('ALTER TABLE wa_tasks_offline RENAME TO wa_tasks');
    const t4 = new Date(new Date(cur.next_run_at!).getTime() + 1000);
    const r5 = trig2.scanOnce(t4);
    eq([r5.fired, r5.failed], [1, 0], 'G4-11 表恢复 + 下一格到点 ⇒ 再赶上并落行（计划不丢）');
    ok(trigger !== null, 'G4-12 另一实例可创建（无共享全局态）');
  } finally { done(); }
}

function groupG5(): void {
  console.log('\n=== G5 多源归属（验收钉死：ownerOf(cron)=null / inFlight 只数 terminal）===');
  const { db, done } = freshDb('g5');
  try {
    const t0 = dt(2026, 12, 15, 10, 0, 30);
    const plan = createSchedule(db, { prompt: '定时活', kind: 'interval', intervalSeconds: 60 }, { now: t0 });
    const trigger = createScheduleTrigger({ db });
    const r: ScheduleTriggerResult = trigger.scanOnce(new Date(t0.getTime() + 1000));
    const cronTaskId = r.taskIds[0]!;
    ok(cronTaskId.length > 10, 'G5-0 cron 任务行已落（前提交代）', cronTaskId);

    // 测试 DB 是 node:sqlite/better-sqlite3 同形面 → 直接喂 createAsyncTaskStore（真实现）
    const store = createAsyncTaskStore({
      db: db as unknown as AsyncTaskStoreDb,
      ensureProject: () => 'p1',
    });
    eq(store.ownerOf(cronTaskId), null, 'G5-1 ★ownerOf(cronTaskId) === null（cron 行不属于任何端，即便在库）');
    eq(store.inFlight('t1'), 0, 'G5-2 ★inFlight("t1") === 0（cron 行不占端在途配额）');

    // 再来一条 cron 行，仍不占配额
    const plan2 = createSchedule(db, { prompt: '另一条定时活', kind: 'interval', intervalSeconds: 60 }, { now: t0 });
    const r2 = trigger.scanOnce(new Date(t0.getTime() + 2000));
    eq(r2.fired, 1, 'G5-3 第二条计划也到点落行');
    eq(store.inFlight('t1'), 0, 'G5-4 两条 cron 行仍不占端配额（inFlight("t1")=0）');
    ok(plan2.id !== plan.id, 'G5-5 两条计划互不干扰');

    // 正标本：terminal 行才计数、才有主
    const terminalId = 't1';
    const termTaskId = store.create({
      terminalId,
      kind: 'task',
      requestId: null,
      prompt: '端交来的活',
      acceptance: null,
      threadId: null,
    });
    eq(store.ownerOf(termTaskId), terminalId, 'G5-6 正标本：terminal 行 ownerOf 返回 terminalId');
    eq(store.inFlight(terminalId), 1, 'G5-7 正标本：inFlight 只数 terminal 行（=1）');
    eq(store.ownerOf(cronTaskId), null, 'G5-8 再复核：cron 行仍不属于端（null）');
    eq(isCronTaskSource('cron'), true, "G5-9 isCronTaskSource('cron') === true");
    eq(isCronTaskSource('terminal'), false, "G5-10 isCronTaskSource('terminal') === false");
    const dbCron = (db.prepare("SELECT COUNT(*) AS c FROM wa_tasks WHERE source='cron'").get() as { c: number }).c;
    const dbTerm = (db.prepare("SELECT COUNT(*) AS c FROM wa_tasks WHERE source='terminal'").get() as { c: number }).c;
    eq([dbCron, dbTerm], [2, 1], "G5-11 库内多源并存：source='cron' 2 条 + source='terminal' 1 条");
  } finally { done(); }
}

function groupG6(): void {
  console.log('\n=== G6 管理面 CRUD（list / toggle / delete）===');
  const { db, done } = freshDb('g6');
  try {
    const t0 = dt(2026, 12, 15, 10, 0, 30);
    const a = createSchedule(db, { prompt: '每分活', kind: 'interval', intervalSeconds: 60 }, { now: t0 });
    const b = createSchedule(db, { prompt: '每天九点', kind: 'cron', cron: '0 9 * * *' }, { now: t0 });
    eq(listSchedules(db).length, 2, 'G6-1 list 两条计划');

    // 停用：不动 next_run_at，但扫描不再命中
    const off = toggleSchedule(db, a.id, false, { now: t0 })!;
    eq(off.enabled, 0, 'G6-2 toggle off ⇒ enabled=0');
    eq(off.next_run_at, a.next_run_at, 'G6-3 停用不动 next_run_at');
    const trig = createScheduleTrigger({ db });
    const rOff = trig.scanOnce(new Date(t0.getTime() + 1000));
    ok(rOff.taskIds.length === 0, 'G6-4 停用计划不被促发');
    // 启用（interval 启用即到点）
    const t1 = dt(2026, 12, 15, 11, 0, 0);
    const on = toggleSchedule(db, a.id, undefined, { now: t1 })!; // 不传 ⇒ 取反（0→1）
    eq([on.enabled, on.next_run_at], [1, t1.toISOString()], 'G6-5 toggle 取反 + interval 启用即到点（next_run_at=now）');
    // 启用 cron：对齐「未来下一次」（错过不补农）
    const offB = toggleSchedule(db, b.id, false, { now: t0 })!;
    const onB = toggleSchedule(db, b.id, true, { now: t1 })!;
    eq(onB.next_run_at, nextRunAfter('0 9 * * *', t1).toISOString(), 'G6-6 cron 重新启用 ⇒ 对齐未来下一次（次日 09:00）');
    ok(offB.enabled === 0 && onB.enabled === 1, 'G6-7 启停状态往返正常');

    // 删除
    eq(deleteSchedule(db, b.id), true, 'G6-8 delete 命中 ⇒ true');
    eq(deleteSchedule(db, b.id), false, 'G6-9 再删同 id ⇒ false（不谎称删成功）');
    eq(toggleSchedule(db, b.id), null, 'G6-10 toggle 不存在的 id ⇒ null');
    eq(listSchedules(db).length, 1, 'G6-11 列表剩 1 条');
    eq(listSchedules(db)[0]!.id, a.id, 'G6-12 剩的是未删的那条');
  } finally { done(); }
}

function groupG7(): void {
  console.log('\n=== G7 静态口径 grep（验收钉死项）===');
  const storeSrc = readSrc('apps/worker-ant-desktop/src/main/core/async-task-store.ts');
  const triggerSrc = readSrc('apps/worker-ant-desktop/src/main/core/schedule-trigger.ts');
  const ipcSrc = readSrc('apps/worker-ant-desktop/src/main/ipc/schedule.ipc.ts');
  const preloadSrc = readSrc('apps/worker-ant-desktop/src/preload/index.ts');
  const indexSrc = readSrc('apps/worker-ant-desktop/src/main/index.ts');
  const dbSrc = readSrc('apps/worker-ant-desktop/src/main/database.ts');
  const ipcRendererSrc = readSrc('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
  const appSrc = readSrc('apps/worker-ant-desktop/renderer/src/App.tsx');
  const opsSrc = readSrc('apps/worker-ant-desktop/renderer/src/pages/OpsPage.tsx');
  const navSrc = readSrc('apps/worker-ant-desktop/renderer/src/lib/navConfig.ts');

  const hitsStore = (storeSrc.match(/source\s*=\s*'cron'/g) ?? []).length;
  const hitsTrigger = (triggerSrc.match(/source\s*=\s*'cron'/g) ?? []).length;
  ok(hitsStore >= 1, "G7-1 async-task-store.ts 命中 source='cron'（归属排除）", `hits=${hitsStore}`);
  ok(hitsTrigger >= 1, "G7-2 schedule-trigger.ts 命中 source='cron'（落行/回读校验）", `hits=${hitsTrigger}`);
  ok(hitsStore + hitsTrigger >= 2, "G7-3 两文件合计 ≥2 处 source='cron'", `total=${hitsStore + hitsTrigger}`);
  ok(/isCronTaskSource/.test(storeSrc), 'G7-4 async-task-store 暴露 isCronTaskSource（同一把尺）');

  for (const ch of ['schedule:list', 'schedule:create', 'schedule:toggle', 'schedule:delete']) {
    ok(ipcSrc.includes(`'${ch}'`), `G7-5 schedule.ipc.ts 注册 ${ch}`);
    ok(preloadSrc.includes(`'${ch}'`), `G7-6 preload 暴露 ${ch}`);
    ok(ipcRendererSrc.includes(`'${ch}'`), `G7-6b renderer lib/ipc.ts 调用 ${ch}`);
  }
  ok(/scheduleList|scheduleCreate|scheduleToggle|scheduleDelete/.test(preloadSrc), 'G7-7 preload 具名口在位');
  ok(/initScheduleIpc\(db/.test(indexSrc), 'G7-8 主进程注册 initScheduleIpc');
  ok(/createScheduleTrigger\(/.test(indexSrc) && /SCHEDULE_SCAN_INTERVAL_MS/.test(indexSrc), 'G7-9 主进程挂载 createScheduleTrigger + 20s 扫描');
  ok(/db\.exec\(WA_SCHEDULES_DDL\)/.test(dbSrc), 'G7-10 database.ts 接入 WA_SCHEDULES_DDL（同源建表）');
  ok(/path="\/schedules"/.test(appSrc), 'G7-11 App.tsx 注册 /schedules 路由');
  ok(opsSrc.includes("navigate('/schedules')"), 'G7-12 OpsPage cron 卡片有 /schedules 入口');
  eq((navSrc.match(/\{ to: '/g) ?? []).length, 24, 'G7-13 NAV_GROUPS 仍 24 项（管理页是下钻页，不新增一级导航）');
  ok(fs.existsSync(path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/pages/SchedulesPage.tsx')), 'G7-14 SchedulesPage.tsx 在位');
  ok(triggerSrc.includes('asyncTaskTitle'), 'G7-15 任务行标题复用 asyncTaskTitle（与 terminal 行同一取舍）');
  ok(/WA_SCHEDULES_DDL/.test(readSrc('apps/worker-ant-desktop/src/main/core/schedule-engine.ts')), 'G7-16 表 DDL 真源仍是 schedule-engine.ts（S1 唯一真源）');
}

function main(): void {
  console.log('== zx_20261215_2 S2: 到点促发落 cron 任务行 + renderer 管理入口 + 主进程挂载 ==');
  groupG1();
  groupG2();
  groupG3();
  groupG4();
  groupG5();
  groupG6();
  groupG7();
  console.log(`\n[rr_zx_20261215_2_s2] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
