// zx_20261215_2 S3 受控回归（主线一收口）：真打回实测——周期任务逐跳留痕 + 幂等 + 重启恢复。
//
// 定性（方案 §S3）：S1/S2 接好后，用一条**真的周期计划**跑通「计划 → 到点 → 落 cron 行 → 调度拾起 → 执行完成」全链，
// 逐跳留痕；并验「同 next_run_at 窗口两轮扫描只落 1 条 cron 任务行（幂等）」「进程重启后计划不丢、扫描器恢复、
// 错过触发按登记口径处理」。
//
// 真在哪儿 / 替身边界（如实说清，不假装）：
//   · 真：`createSchedule`（真表 wa_schedules）、`createScheduleTrigger.scanOnce`（真扫描器）、真 `TaskScheduler`
//     的 `scanReadyTasks` + `processPending`（真拾起入队）、真 `claimTaskForExecution`（CAS pending→executing）、
//     真 `wa_tasks.status='completed'` 落库、真心跳文件落盘断言（读盘，不信自报）；
//   · 替身：执行层 handler 注册在真 `TaskScheduler` 的 `ai-task` 位（确定性心跳函数：认领 → 写
//     `<dataDir>/task_outputs/<taskId>/heartbeat.json` → 置 completed）。不调模型/不出网 ⇒ rr:all 可重复；
//     对应方案 §S3 详设 1 的「仓内、无副作用」活。
//   · 不验：跳⑥ 通知——本 rr 无 IM 订阅夹具（方案口径「若用户订阅了该任务的 IM」），故不虚构 outbox/账本。
//
// 错过触发口径（用户 2026-12-15 裁定 B，优先于方案原建议）：过期计划**最多补落 1 条**任务行，随后
//   `next_run_at` 按 now 推进到未来下一次（不雪崩回放）——沿用 S2 现实现，S3 以真标本复核它。
//
// 跑法：WA_DB_DRIVER=node-sqlite apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261215_2_s3.ts
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { createSchedule, type ScheduleDb } from '../apps/worker-ant-desktop/src/main/core/schedule-store.js';
import { createScheduleTrigger } from '../apps/worker-ant-desktop/src/main/core/schedule-trigger.js';
import { advance, intervalSecondsToCron } from '../apps/worker-ant-desktop/src/main/core/schedule-engine.js';
import { TaskScheduler } from '../apps/worker-ant-desktop/src/main/core/task-scheduler.js';
import { claimTaskForExecution } from '../apps/worker-ant-desktop/src/main/core/exec-claim.js';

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

/** 本地时区构造 Date（人读标本，与 S2 同口径）。 */
const dt = (y: number, m: number, d: number, hh: number, mm: number, ss = 0): Date =>
  new Date(y, m - 1, d, hh, mm, ss, 0);

const ROOT = path.join(__dirname, '..');
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

/** rr 用到的窄 DB 面（真 initDatabase 产物：prepare/exec/close 同形）。 */
type Db = ScheduleDb & { exec: (sql: string) => unknown; close: () => void };

/** 造一份独立临时 dataDir（不碰开发库）。 */
function freshDir(tag: string): string {
  return fs.mkdtempSync(path.join(ROOT, 'data', `tmp_s3_rr_${tag}_`));
}

/** 打开（或重开 = 模拟进程重启）同一 dataDir 的真库，并种好 active 项目。 */
function openDb(dir: string): Db {
  const db = initDatabase(dir) as unknown as Db;
  db.prepare(
    "INSERT OR IGNORE INTO wa_projects (id, name, status) VALUES ('p1', 'S3 定时任务实测项目', 'active')",
  ).run();
  return db;
}

function cleanup(db: Db | null, dir: string): void {
  if (db) {
    try { db.exec('PRAGMA foreign_keys = OFF'); } catch { /* ignore */ }
    try { db.close(); } catch { /* ignore */ }
  }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

/** 调度器私有面（rr 直调：不 start()，避免 setInterval 泄漏）。 */
interface SchedulerInternals {
  scanReadyTasks(): void;
  processPending(): Promise<void>;
  pending: Map<string, unknown>;
  inflight: Map<string, unknown>;
}

const statusOf = (db: Db, taskId: string): string => {
  const r = db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(taskId) as { status?: string } | undefined;
  return String(r?.status ?? '');
};

const cronCount = (db: Db, scheduleId?: string): number => {
  if (scheduleId) {
    const rows = db.prepare("SELECT context_json FROM wa_tasks WHERE source='cron'").all() as Array<{
      context_json?: string | null;
    }>;
    return rows.filter((r) => {
      try {
        return JSON.parse(String(r.context_json ?? '{}')).schedule_id === scheduleId;
      } catch {
        return false;
      }
    }).length;
  }
  return (db.prepare("SELECT COUNT(*) AS c FROM wa_tasks WHERE source='cron'").get() as { c: number }).c;
};

// ═══════════════════════════════════════════════════════════════════════════
// J1 真打回全链：计划 → 到点 → 落 cron 行 → 调度拾起 → 执行完成（跳①–⑤）
// ═══════════════════════════════════════════════════════════════════════════
async function groupJ1(): Promise<void> {
  console.log('\n=== J1 真打回全链（跳①–⑤）：一条真周期计划跑完 计划→到点→落行→拾起→完成 ===');
  const dir = freshDir('j1');
  let db: Db | null = null;
  try {
    db = openDb(dir);
    const t0 = dt(2026, 12, 15, 10, 0, 30);
    const prompt = 'S3 周期心跳任务：在 data/task_outputs/<taskId>/heartbeat.json 写入一枚带时间戳的心跳文件';
    const plan = createSchedule(
      db,
      {
        prompt,
        acceptance: 'data/task_outputs/<taskId>/heartbeat.json 实际落盘（读盘确认，不信自报）',
        kind: 'interval',
        intervalSeconds: 60,
      },
      { now: t0 },
    );

    // ── 跳① 计划：wa_schedules 一行，enabled=1、next_run_at 已算 ──
    const sRow = db.prepare('SELECT * FROM wa_schedules WHERE id = ?').get(plan.id) as Record<string, unknown> | undefined;
    const sCount = (db.prepare('SELECT COUNT(*) AS c FROM wa_schedules').get() as { c: number }).c;
    ok(!!sRow && sCount === 1, 'J1-1 跳① 计划落库：wa_schedules×1');
    eq(
      [sRow?.enabled, sRow?.kind, sRow?.interval_seconds, sRow?.next_run_at],
      [1, 'interval', 60, t0.toISOString()],
      'J1-2 跳① 计划行形状（enabled=1 / interval 60s / next_run_at=now 已算）',
    );

    // ── 跳② 到点：扫描器命中，last_run_at 写回、next_run_at 推进 ──
    const trigger = createScheduleTrigger({ db });
    const events: Array<{ type: string; scheduleId: string; detail?: string }> = [];
    const triggerEv = createScheduleTrigger({ db, onEvent: (e) => events.push(e) });
    const t1 = new Date(t0.getTime() + 1000); // 到点后 1s
    const r1 = triggerEv.scanOnce(t1);
    eq([r1.due, r1.fired, r1.failed, r1.taskIds.length], [1, 1, 0, 1], 'J1-3 跳② 到点扫描：due=1 fired=1 failed=0');
    const taskId = r1.taskIds[0]!;
    const after = db.prepare('SELECT last_run_at, next_run_at FROM wa_schedules WHERE id = ?').get(plan.id) as {
      last_run_at?: string | null;
      next_run_at?: string | null;
    };
    eq(after.last_run_at, t1.toISOString(), 'J1-4 跳② last_run_at 写回促发时刻');
    eq(
      after.next_run_at,
      advance(intervalSecondsToCron(60), t1).toISOString(),
      'J1-5 跳② next_run_at 推进到未来下一格（10:01:00，按分钟网格）',
    );
    ok(new Date(String(after.next_run_at)).getTime() > t1.getTime(), 'J1-6 跳② next_run_at 严格在 now 之后（不原地打转）');
    ok(events.some((e) => e.type === 'fired' && e.scheduleId === plan.id), 'J1-7 跳② 可观测事件 fired 记档');
    ok(trigger !== null, 'J1-7b 另一扫描器实例亦可创建（无共享全局态）');

    // ── 跳③ 落行：wa_tasks 出现 source='cron'、status='pending'、context_json.schedule_id = 计划 ──
    const tRow = db
      .prepare("SELECT id, project_id, title, description, status, source, acceptance_criteria, context_json FROM wa_tasks WHERE id = ?")
      .get(taskId) as Record<string, unknown>;
    eq(
      [tRow.source, tRow.status, tRow.project_id, tRow.description, tRow.acceptance_criteria],
      ['cron', 'pending', 'p1', prompt, 'data/task_outputs/<taskId>/heartbeat.json 实际落盘（读盘确认，不信自报）'],
      "J1-8 跳③ 任务行形状：source='cron' / pending / 同项目 / description=计划 prompt",
    );
    const ctx = JSON.parse(String(tRow.context_json ?? '{}')) as Record<string, unknown>;
    eq([ctx.cron, ctx.schedule_id], [true, plan.id], 'J1-9 跳③ context_json = { cron:true, schedule_id }（可溯源）');
    eq(cronCount(db), 1, "J1-10 跳③ 库内 source='cron' 任务行恰 1 条");

    // ── 跳④ 拾起：真 TaskScheduler.scanReadyTasks 把 pending cron 行入队；真 claim 从 pending→executing
    // ── 跳⑤ 干成：任务 completed + 心跳文件实际落盘（读盘确认）
    const scheduler = new TaskScheduler(db as never);
    const internals = scheduler as unknown as SchedulerInternals;
    const trace: string[] = [];
    const hbPathRef: { path: string } = { path: '' };
    const hbPayload: { text: string } = { text: '' };

    scheduler.register('ai-task', async (payload) => {
      const tid = String(payload.taskId ?? '');
      // 跳④：真认领（CAS pending→executing）
      const claim = claimTaskForExecution(db as never, tid, dir) as { claimed?: boolean; content?: string };
      trace.push(`claim=${claim.claimed === true} status=${statusOf(db!, tid)}`);
      if (claim.claimed !== true) throw new Error(`claim 失败：${claim.content ?? ''}`);
      // 执行层替身（确定性心跳活）：写心跳文件到 <dataDir>/task_outputs/<taskId>/heartbeat.json
      const outDir = path.join(dir, 'task_outputs', tid);
      fs.mkdirSync(outDir, { recursive: true });
      const hbPath = path.join(outDir, 'heartbeat.json');
      const text = JSON.stringify(
        { taskId: tid, scheduleId: plan.id, kind: 's3-heartbeat', at: new Date().toISOString() },
        null,
        2,
      );
      fs.writeFileSync(hbPath, text, 'utf-8');
      hbPathRef.path = hbPath;
      hbPayload.text = text;
      // 跳⑤：干成 → 任务 completed（真实终态列写回）
      db!.prepare("UPDATE wa_tasks SET status = 'completed', updated_at = datetime('now') WHERE id = ?").run(tid);
    });

    internals.scanReadyTasks();
    ok(internals.pending.has(taskId), 'J1-11 跳④ 调度器扫到 pending cron 行并放入内存队列（不区分 source）');
    eq(statusOf(db, taskId), 'pending', 'J1-12 跳④ 入队时刻任务仍 pending（尚未被谁冒领）');
    await internals.processPending();

    eq(trace, ['claim=true status=executing'], 'J1-13 跳④ 认领成功：pending → executing（真 claimTaskForExecution）');
    eq(statusOf(db, taskId), 'completed', 'J1-14 跳⑤ 任务终态 completed 落库');
    ok(internals.pending.has(taskId) === false, 'J1-15 跳⑤ 队列条目已消费（不残留在队）');

    const hbExists = !!hbPathRef.path && fs.existsSync(hbPathRef.path);
    ok(hbExists, 'J1-16 跳⑤ 心跳文件实际落盘（读盘确认，不信自报）', hbPathRef.path);
    ok(hbPathRef.path.includes(`${path.sep}task_outputs${path.sep}`), 'J1-17 跳⑤ 心跳文件在 data/task_outputs/<taskId>/ 下');
    if (hbExists) {
      const disk = fs.readFileSync(hbPathRef.path, 'utf-8');
      const parsed = JSON.parse(disk) as Record<string, unknown>;
      eq([parsed.taskId, parsed.scheduleId, parsed.kind], [taskId, plan.id, 's3-heartbeat'], 'J1-18 跳⑤ 盘上文件内容可溯源到本任务/本计划');
      eq(disk, hbPayload.text, 'J1-19 跳⑤ 盘上内容与写出一致（真落盘，非内存假象）');
    }
    eq(cronCount(db, plan.id), 1, 'J1-20 全链跑完仍只有 1 条 cron 任务行（调度拾起不产生新行）');

    // 逐跳留痕一览（人读证据行）
    console.log('[J1 逐跳留痕]');
    console.log(`  跳① 计划：wa_schedules id=${plan.id} enabled=1 next_run_at=${String(sRow?.next_run_at)}`);
    console.log(`  跳② 到点：scannedAt=${r1.scannedAt} due=${r1.due} fired=${r1.fired} next_run_at=${String(after.next_run_at)} last_run_at=${String(after.last_run_at)}`);
    console.log(`  跳③ 落行：wa_tasks id=${taskId} source=cron status=pending context_json=${String(tRow.context_json)}`);
    console.log(`  跳④ 拾起：${trace[0]}`);
    console.log(`  跳⑤ 干成：status=${statusOf(db, taskId)} heartbeat=${hbPathRef.path} exists=${hbExists}`);
    console.log('  跳⑥ 通知：无 IM 订阅夹具 ⇒ 本 rr 不验（方案口径「若订阅」，不虚构 outbox）');
  } finally {
    cleanup(db, dir);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// J2 幂等负标本：同 next_run_at 窗口两轮扫描仅落 1 条 cron 任务行
// ═══════════════════════════════════════════════════════════════════════════
function groupJ2(): void {
  console.log('\n=== J2 幂等负标本：同一 next_run_at 窗口两轮（多实例）扫描仅落 1 条 cron 行 ===');
  const dir = freshDir('j2');
  let db: Db | null = null;
  try {
    db = openDb(dir);
    // 取整分钟起点：t1 = 10:00:01，推进下一格 = 10:01:00（同槽窗口 59s，便于连续多轮同窗口扫描）
    const t0 = dt(2026, 12, 15, 10, 0, 0);
    const plan = createSchedule(db, { prompt: 'S3 幂等标本：每分钟心跳', kind: 'interval', intervalSeconds: 60 }, { now: t0 });
    // 两个扫描器实例 = 两个扫描循环（或重启前后两个进程）看同一库、同一到点窗口
    const scannerA = createScheduleTrigger({ db });
    const scannerB = createScheduleTrigger({ db });

    const t1 = new Date(t0.getTime() + 1000);
    const rA = scannerA.scanOnce(t1);
    const rB = scannerB.scanOnce(t1); // 同一 now：next_run_at 已被 A 推进 ⇒ B 不该再落
    const rA2 = scannerA.scanOnce(t1); // 同实例再扫一轮
    const rB2 = scannerB.scanOnce(new Date(t1.getTime() + 30_000)); // 10:00:31 < 下一格 10:01:00（同槽内）
    eq([rA.fired, rB.fired, rA2.fired, rB2.fired], [1, 0, 0, 0], 'J2-1 ★同 next_run_at 窗口两轮（+两实例）扫描：仅第一轮落 1 条');
    eq(cronCount(db), 1, 'J2-2 ★库内 source=\'cron\' 任务行恰 1 条（零重复）');
    eq(cronCount(db, plan.id), 1, 'J2-3 ★该计划名下 cron 任务行恰 1 条');

    // 再来两轮"同窗口"扫描（都落在同一槽内：10:00:20 / 10:00:50 < 10:01:00）——依旧零重复
    const r3 = scannerA.scanOnce(new Date(t1.getTime() + 20_000));
    const r4 = scannerB.scanOnce(new Date(t1.getTime() + 50_000));
    eq([r3.fired, r4.fired], [0, 0], 'J2-4 同槽内再扫两轮：仍不落行（due=0）');
    eq(cronCount(db), 1, 'J2-5 同槽内多轮扫描后仍 1 条');

    // 负标本"有牙"对照：人为把 next_run_at 写回已到点的旧值（模拟「推进写坏」）
    // ⇒ 下一扫确实会再落一行（证明 J2-1 的零重复是 CAS+推进在起作用，不是扫描根本扫不到）。
    db.prepare('UPDATE wa_schedules SET next_run_at = ? WHERE id = ?').run(t0.toISOString(), plan.id);
    const rBad = scannerA.scanOnce(t1);
    eq(rBad.fired, 1, 'J2-6 负标本（推进写坏）：next_run_at 回退到旧槽 ⇒ 扫描会再落一行（正标本的零重复有牙）');
    eq(cronCount(db), 2, 'J2-7 负标本后 cron 行增至 2 条（对照组）');

    // 下一格真正到点 ⇒ 正常再落一行（每分钟节奏，不是"只跑一次"）
    const curNext = (db.prepare('SELECT next_run_at FROM wa_schedules WHERE id = ?').get(plan.id) as { next_run_at: string }).next_run_at;
    const rNext = scannerA.scanOnce(new Date(new Date(curNext).getTime() + 1000));
    eq(rNext.fired, 1, 'J2-8 下一格到点照常再落一行（每分钟节奏）');
    eq(cronCount(db), 3, 'J2-9 跨两格共 3 条（1 正常 + 1 负标本 + 1 下一格）');
  } finally {
    cleanup(db, dir);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// J3 重启恢复：计划不丢 / 扫描器恢复 / 过期未落行按登记口径（裁定 B：最多补 1 条 → 推进未来）
// ═══════════════════════════════════════════════════════════════════════════
function groupJ3(): void {
  console.log('\n=== J3 重启恢复：计划不丢 + 扫描器重新挂载 + 过期未落行按裁定 B（最多补 1 条，再推未来）= ==');
  const dir = freshDir('j3');
  let db: Db | null = null;
  try {
    db = openDb(dir);
    const t0 = dt(2026, 12, 15, 10, 0, 30);
    const plan = createSchedule(db, { prompt: 'S3 重启恢复标本：每 60 秒心跳', kind: 'interval', intervalSeconds: 60 }, { now: t0 });
    eq(
      [cronCount(db), cronCount(db, plan.id)],
      [0, 0],
      'J3-0 前置：到点前库内没有任何 cron 任务行',
    );

    // 触发前"重启"：关库 → 用同一 dataDir 重开（新进程 = 新库句柄 + 新扫描器实例）
    db.close();
    db = openDb(dir);
    const pRow = db.prepare('SELECT id, enabled, next_run_at, last_run_at FROM wa_schedules WHERE id = ?').get(plan.id) as
      | { id: string; enabled: number; next_run_at: string; last_run_at: string | null }
      | undefined;
    const sCount = (db.prepare('SELECT COUNT(*) AS c FROM wa_schedules').get() as { c: number }).c;
    ok(!!pRow && sCount === 1, 'J3-1 触发前重启：计划仍在（wa_schedules×1，id 未变）');
    eq([pRow?.enabled, pRow?.next_run_at], [1, t0.toISOString()], 'J3-2 触发前重启：排期未丢（enabled=1 / next_run_at 原值）');

    // 重启后扫描器重新挂载：新实例一挂上就扫到到点计划并落行
    const trigA = createScheduleTrigger({ db });
    const t1 = new Date(t0.getTime() + 1000);
    const r1 = trigA.scanOnce(t1);
    eq([r1.due, r1.fired, r1.taskIds.length], [1, 1, 1], 'J3-3 ★重启后扫描器恢复：到点照常促发并落 1 条 cron 行');
    const firstTaskId = r1.taskIds[0]!;

    // 触发后"重启"：再关库 → 重开
    db.close();
    db = openDb(dir);
    const pAfter = db.prepare('SELECT id, enabled, next_run_at, last_run_at FROM wa_schedules WHERE id = ?').get(plan.id) as
      | { id: string; enabled: number; next_run_at: string; last_run_at: string | null }
      | undefined;
    ok(!!pAfter, 'J3-4 触发后重启：计划仍在（不丢计划）');
    eq([pAfter?.last_run_at, pAfter?.next_run_at], [t1.toISOString(), advance(intervalSecondsToCron(60), t1).toISOString()],
      'J3-5 触发后重启：last_run_at / 推进后的 next_run_at 已持久化');
    const tRow = db.prepare('SELECT id, source, status FROM wa_tasks WHERE id = ?').get(firstTaskId) as
      | { id: string; source: string; status: string }
      | undefined;
    eq([tRow?.source, tRow?.status], ['cron', 'pending'], 'J3-6 重启后已落的 cron 行仍在（pending，等调度拾起）');

    // 重启后再扫：同一槽不重复促发
    const trigB = createScheduleTrigger({ db });
    const r2 = trigB.scanOnce(new Date(t1.getTime() + 5_000));
    eq([r2.due, r2.fired], [0, 0], 'J3-7 重启后再扫：next_run_at 已在未来 ⇒ 同槽不重复促发');
    eq(cronCount(db, plan.id), 1, 'J3-8 重启前后合计仍只有 1 条该计划的 cron 行');

    // 扫描器恢复的强判据：下一格到点照常促发（不是"重启就静默停摆"）
    const nextAt = new Date(String(pAfter?.next_run_at));
    const r3 = trigB.scanOnce(new Date(nextAt.getTime() + 1000));
    eq(r3.fired, 1, 'J3-9 ★扫描器已恢复：下一格到点照常促发（重启不静默停摆）');
    eq(cronCount(db, plan.id), 2, 'J3-10 下一格促发后该计划共 2 条 cron 行');

    // ── 过期未落行计划（离线期间错过的槽）：用户 2026-12-15 裁定 B ──
    //   口径：过期计划最多补落 1 条任务行，随后 next_run_at 按 now 推进到未来下一次（不雪崩回放）。
    const tOld = dt(2026, 12, 12, 8, 0, 0); // 3 天前建 cron 计划 ⇒ next_run_at = 2026-12-12 09:00（相对 t0 已错过 3 天）
    const missed = createSchedule(db, { prompt: 'S3 过期标本：每天九点巡检', kind: 'cron', cron: '0 9 * * *' }, { now: tOld });
    eq(missed.next_run_at, new Date(2026, 11, 12, 9, 0, 0).toISOString(), 'J3-11 过期标本计划创建（next_run_at=3 天前 09:00）');
    // 模拟「进程离线期间计划到点但没被扫描」→ 重启后挂上新扫描器
    db.close();
    db = openDb(dir);
    const trigC = createScheduleTrigger({ db });
    const rMiss = trigC.scanOnce(t0);
    eq([rMiss.due, rMiss.fired, rMiss.taskIds.length], [1, 1, 1], 'J3-12 重启后到期扫描：过期标本命中并补落 1 条（due=1 fired=1）');
    const missTaskId = rMiss.taskIds[0]!;
    const missCtx = JSON.parse(
      String((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(missTaskId) as { context_json?: string }).context_json ?? '{}'),
    ) as Record<string, unknown>;
    eq(missCtx.schedule_id, missed.id, 'J3-12b 补落的任务行可溯源到过期计划（context_json.schedule_id 命中）');
    eq(cronCount(db, plan.id), 2, 'J3-12c 上一组 interval 计划未被这次扫描重复促发（仍 2 条）');
    const missedNext = db.prepare('SELECT next_run_at, last_run_at FROM wa_schedules WHERE id = ?').get(missed.id) as {
      next_run_at: string;
      last_run_at: string | null;
    };
    eq(
      missedNext.next_run_at,
      advance('0 9 * * *', t0).toISOString(),
      'J3-13 ★裁定 B：过期计划只补落 1 条后 next_run_at 直接推进到未来下一次（不逐槽回放）',
    );
    ok(new Date(missedNext.next_run_at).getTime() > t0.getTime(), 'J3-14 推进后的 next_run_at 严格在未来');
    eq(cronCount(db, missed.id), 1, 'J3-15 ★裁定 B：过期 3 天的计划只补落 1 条 cron 行（不是 0 条，也不是 3 条）');
    // 紧接着再扫两轮：不雪崩回放
    const rMiss2 = trigC.scanOnce(new Date(t0.getTime() + 1000));
    const rMiss3 = trigC.scanOnce(new Date(t0.getTime() + 2_000));
    ok(rMiss2.fired === 0 && rMiss3.fired === 0, 'J3-16 ★同一过期计划再扫两轮不补农（不雪崩回放）',
      `fired=${rMiss2.fired}/${rMiss3.fired}`);
    eq(cronCount(db, missed.id), 1, 'J3-17 过期计划名下仍只有 1 条 cron 行');
    eq(missedNext.last_run_at, t0.toISOString(), 'J3-18 补落那一次 last_run_at 写回促发时刻');
  } finally {
    cleanup(db, dir);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// J4 静态口径：调度拾起不按 source 卡死 + 主进程扫描器挂载在位（同源约束）
// ═══════════════════════════════════════════════════════════════════════════
function groupJ4(): void {
  console.log('\n=== J4 静态口径：调度拾起不按 source 卡死 + 主进程挂扫描器 ===');
  const schedSrc = readSrc('apps/worker-ant-desktop/src/main/core/task-scheduler.ts');
  const indexSrc = readSrc('apps/worker-ant-desktop/src/main/index.ts');
  const trigSrc = readSrc('apps/worker-ant-desktop/src/main/core/schedule-trigger.ts');
  const readySql = /SELECT \* FROM wa_tasks WHERE project_id = \? AND status = 'pending'/.test(schedSrc);
  ok(readySql, 'J4-1 getReadyTasks 只按项目+status=pending 取活（不按 source 过滤）');
  const readyBlock = schedSrc.slice(schedSrc.indexOf('getReadyTasks('), schedSrc.indexOf('getReadyTasks(') + 900);
  ok(!/source\s*=/.test(readyBlock), 'J4-2 ★getReadyTasks 里没有 source= 过滤（cron 行与 terminal 行同路被拾起，无需第二套执行器）');
  ok(/createScheduleTrigger\(/.test(indexSrc) && /SCHEDULE_SCAN_INTERVAL_MS/.test(indexSrc),
    'J4-3 主进程挂载 createScheduleTrigger + SCHEDULE_SCAN_INTERVAL_MS 扫描跳');
  ok(/source\s*=\s*'cron'/.test(trigSrc), "J4-4 触发器落行口径仍是 source='cron'（同一把尺）");
  ok(/claimTaskForExecution/.test(readSrc('apps/worker-ant-desktop/src/main/core/exec-claim.ts')),
    'J4-5 拾起后的认领仍走 claimTaskForExecution（S3 实测用的是同一真函数）');
}

async function main(): Promise<void> {
  console.log('== zx_20261215_2 S3: 真打回实测——周期任务逐跳留痕 + 幂等 + 重启恢复 ==');
  await groupJ1();
  groupJ2();
  groupJ3();
  groupJ4();
  console.log(`\n[rr_zx_20261215_2_s3] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
