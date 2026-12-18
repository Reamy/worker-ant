/**
 * zx_20261218_1 S1 受控回归 —— 在途作业对账收口（修活体判定、禁并发重跑、守终态）。
 *
 * 病根（logs 2026-12-18 L9/L40/L70/L100 + `wa_jobs` 实证）：`consolidate-memories`（无 taskId）
 *   handler 实跑 13–16 分钟，未声明 `orphanGraceMs` ⇒ 走无 taskId 保守缺省 10 分钟；
 *   10 分钟一到周期对账按「`hasTaskRun`（无 taskId 恒 false）+ 龄」误判「无真实执行体」
 *   ⇒ 释放并重排同一 job 行 ⇒ 同 key 并发跑第二份 handler ⇒ 到顶置 `failed`
 *   （`stalled_after_requeue`）后原 handler 收尾又把行无守卫覆写为 `done`。
 *
 * 覆盖（直引真实现 `TaskScheduler` + 假时钟注入，不依赖真实墙钟）：
 *   K  构建钉（`checkBuildPins`）；
 *   A  活体判定（正反两侧）：无 taskId 长跑 handler（await 未 settle）推进 15 分钟（> 10 分钟宽限）
 *      ⇒ `reconcileInflight()` 返回 0、`wa_jobs` 行仍 running、不重排、并发计数恒为 1（0→1 正面）；
 *      `processPending` 再遇同 key 活体同样让位；正常收尾仍如实记 done；
 *      反侧：没有 await 活体的陈旧条目 15 分钟照旧收尸（值 1，非无差别关闸）；
 *   B  活体超声明上限仍不释放 + 告警一次 + 终态守卫（zx_20261218_2 B1 新语义：活体永不按龄释放）：
 *      声明 `orphanGraceMs=60s` 且 handler 永不返回（仍在 await）⇒ 61s/122s 对账仍 0、不重排、
 *      并发计数恒 1、告警记账恰一次（`_staleWarned` 同 runToken）、行仍 running；
 *      `processPending` 遇同 key 活体同样让位；行被置 failed 后晚到 handler 收尾不得覆写为 done；
 *      另侧标本：无 awaiting token 的非活体陈旧条目超界照旧有界重排 2 次、到顶置 failed +
 *      `error='stalled_after_requeue'` 一次并带可读原因/下一步（`job.requeue_exhausted` 载荷含人话）；
 *   C  静态接线：活体账登记/移除、两处守卫无条件豁免活体（不再受 declaredGraceExceeded 短路）、
 *      超声明上限告警一次、完成/重试/失败/重排写点全带状态守卫、
 *      `orphanMsOf` 仍只两处（不造第二把尺）、`consolidate-memories` / `embed-memory` 声明上界。
 *
 * 纪律：真源直 import（改签名即编译期红）；计数器断言有 0→1 正面；轮次标识由载体自身派生。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { TaskScheduler } from '../apps/worker-ant-desktop/src/main/core/task-scheduler.js';
import { eventBus } from '../apps/worker-ant-desktop/src/main/core/event-bus.js';

type AnyDb = import('better-sqlite3').Database;

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

const SCHEMA = `
CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT DEFAULT 'active',
  working_dir TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, description TEXT DEFAULT '',
  status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', priority INTEGER DEFAULT 0,
  depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '', source TEXT DEFAULT 'user',
  acceptance_criteria TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT DEFAULT '{}',
  status TEXT DEFAULT 'pending', retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3,
  scheduled_at TEXT, started_at TEXT, completed_at TEXT, error TEXT, created_at TEXT DEFAULT (datetime('now')));
`;

function mkdb(): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  return d as unknown as AnyDb;
}

type InflightLike = {
  taskId: string; jobId?: string; type: string; payload: Record<string, unknown>;
  startedAt: number; runToken: string; requeues: number;
};
type SchedInternals = {
  pending: Map<string, { type: string; payload: Record<string, unknown>; jobId?: string }>;
  inflight: Map<string, InflightLike>;
  awaitingRuns: Set<string>;
  _staleWarned: Set<string>;
  processPending(): Promise<void>;
  reconcileInflight(): number;
};

const jobRow = (db: AnyDb, id: string): { status: string; error: string | null } =>
  db.prepare('SELECT status, error FROM wa_jobs WHERE id = ?').get(id) as { status: string; error: string | null };
const tick = () => new Promise<void>((r) => setTimeout(r, 10));
const flushEvents = () => new Promise<void>((r) => setTimeout(r, 0));

async function main(): Promise<void> {
  // ═══ K｜构建钉 ═══════════════════════════════════════════════════════════
  console.log('\n【K】构建钉');
  checkBuildPins(ok);

  // ═══ A｜活体判定（正反两侧） ══════════════════════════════════════════════
  console.log('\n【A】无 taskId 长跑 handler（await 未 settle）15 分钟后不得被误判孤儿');
  {
    const db = mkdb();
    const sch = new TaskScheduler(db as never);
    const inside = sch as unknown as SchedInternals;
    let now = 1_000_000;
    sch.setClock(() => now);

    let calls = 0;
    let conc = 0;
    let maxConc = 0;
    const gates: Array<() => void> = [];
    // 未声明 orphanGraceMs 的无 taskId 长跑类型（与 consolidate-memories 同类路径）
    sch.register('long-bg-job', async () => {
      calls++;
      conc++;
      maxConc = Math.max(maxConc, conc);
      await new Promise<void>((r) => gates.push(r));
      conc--;
    });

    let requeuedEvents = 0;
    let releasedEvents = 0;
    eventBus.on('job.inflight_requeued', () => { requeuedEvents++; });
    eventBus.on('job.inflight_released', () => { releasedEvents++; });

    const jid = await sch.enqueue('long-bg-job', { source: 'rr' });
    const p1 = inside.processPending();
    await tick();
    eq(calls, 1, 'A-1 长跑 handler 已起跑（0→1）');
    eq(conc, 1, 'A-2 并发计数 0→1');
    ok(inside.inflight.has(jid), 'A-3 在途键在册（无 taskId ⇒ 键＝jobId）');
    eq(jobRow(db, jid).status, 'running', 'A-4 作业行 running');

    // 假时钟推进 15 分钟（> 无 taskId 保守缺省 10 分钟）
    now += 15 * 60_000;
    eq(inside.reconcileInflight(), 0, 'A-5 ★15 分钟对账释放数 0（活体不被误判为无真实执行体）');
    eq(jobRow(db, jid).status, 'running', 'A-6 作业行仍 running（未释放/未重排）');
    ok(inside.inflight.has(jid), 'A-7 在途键仍在册');
    eq(inside.pending.size, 0, 'A-8 未塞回内存队列（不重排）');
    eq(conc, 1, 'A-9 并发计数仍 1');
    eq(maxConc, 1, 'A-10 ★最大并发恒为 1（从未起过第二份 handler）');
    await flushEvents();
    eq(requeuedEvents, 0, 'A-11 重排事件 0 次');
    eq(releasedEvents, 0, 'A-12 释放事件 0 次');

    // processPending 再遇同 key 有活体（模拟重排条目回到队列）⇒ 必须让位
    inside.pending.set(jid, { type: 'long-bg-job', payload: { source: 'rr' }, jobId: jid });
    const p2 = inside.processPending();
    await tick();
    eq(calls, 1, 'A-13 ★processPending 遇同 key 活体让位（未起第二份 handler）');
    eq(maxConc, 1, 'A-14 最大并发仍 1');
    ok(inside.pending.has(jid), 'A-15 该条目留在 pending（下一跳再看）');
    inside.pending.delete(jid);

    // 长跑正常结束：如实收尾为 done（两侧标本的「正常那一侧」）
    gates[0]!();
    await p1; await p2; await tick();
    eq(jobRow(db, jid).status, 'done', 'A-16 长跑正常结束 ⇒ 行如实 done');
    eq(jobRow(db, jid).error, null, 'A-17 正常结束不带错误码');
    ok(!inside.inflight.has(jid), 'A-18 键已释放');
    eq(conc, 0, 'A-19 并发计数回落 0');
    sch.stop();
  }
  {
    // 反侧：没有 await 活体的陈旧在途条目（无 taskId）⇒ 15 分钟照旧收尸（值 1，非无差别关闸）
    const db = mkdb();
    const sch = new TaskScheduler(db as never);
    const inside = sch as unknown as SchedInternals;
    let now = 2_000_000;
    sch.setClock(() => now);
    sch.register('long-bg-job', async () => { /* 占位 */ });

    const payload = { source: 'rr' };
    db.prepare("INSERT INTO wa_jobs (id, type, payload, status) VALUES ('o1','long-bg-job',?,'running')")
      .run(JSON.stringify(payload));
    inside.inflight.set('o1', {
      taskId: '', jobId: 'o1', type: 'long-bg-job', payload,
      startedAt: now, runToken: 'stale-token', requeues: 0,
    });
    now += 15 * 60_000;
    eq(inside.reconcileInflight(), 1, 'A-20 ★反侧：无 await 活体的条目 15 分钟照旧收尸（值 1）');
    eq(jobRow(db, 'o1').status, 'pending', 'A-21 被放回 pending 等重跑');
    eq(jobRow(db, 'o1').error, 'inflight_orphan_reconcile', 'A-22 带既有因由 inflight_orphan_reconcile');
    ok(!inside.inflight.has('o1'), 'A-23 在途键已释放');
    sch.stop();
  }

  // ═══ B｜活体超声明上限不重排 + 告警一次；非活体陈旧条目照旧重排到顶 ══════
  console.log('\n【B】活体超声明上界仍不释放/重排（告警一次）；无 await 活体的陈旧条目照旧收尸到顶');
  {
    const db = mkdb();
    const sch = new TaskScheduler(db as never);
    const inside = sch as unknown as SchedInternals;
    let now = 3_000_000;
    sch.setClock(() => now);

    const gates: Array<() => void> = [];
    let calls = 0;
    let conc = 0;
    let maxConc = 0;
    // 声明运行上界 60s（与全局 60s 取较大者 = 60s）——超限仅告警，不释放活体
    sch.register('stall-bg', async () => {
      calls++;
      conc++;
      maxConc = Math.max(maxConc, conc);
      await new Promise<void>((r) => gates.push(r));
      conc--;
    }, { orphanGraceMs: 60_000 });

    let jid = '';
    let requeuedEvents = 0;
    let releasedEvents = 0;
    let exhaustedEvents = 0;
    eventBus.on('job.inflight_requeued', (e) => {
      if (String((e.data as { jobId?: unknown }).jobId ?? '') === jid) requeuedEvents++;
    });
    eventBus.on('job.inflight_released', (e) => {
      if (String((e.data as { jobId?: unknown }).jobId ?? '') === jid) releasedEvents++;
    });
    eventBus.on('job.requeue_exhausted', (e) => {
      if (String((e.data as { jobId?: unknown }).jobId ?? '') === jid) exhaustedEvents++;
    });

    jid = await sch.enqueue('stall-bg', { source: 'rr' });
    const p1 = inside.processPending();
    await tick();
    eq(calls, 1, 'B-1 第一条 handler 起跑');
    eq(jobRow(db, jid).status, 'running', 'B-2 作业行 running');
    const liveToken = inside.inflight.get(jid)?.runToken ?? '';

    // 声明宽限内（30s < 60s）：活体不动
    now += 30_000;
    eq(inside.reconcileInflight(), 0, 'B-3 声明宽限内（30s）⇒ 不释放');

    // 超声明上限（61s）：活体仍不释放/不重排，只告警一次（zx_20261218_2 B1 新语义）
    now += 31_000;
    eq(inside.reconcileInflight(), 0, 'B-4 ★超声明上限（61s）且 handler 仍在 await ⇒ 不释放/不重排（值 0）');
    eq(jobRow(db, jid).status, 'running', 'B-5 作业行仍 running（不改行状态）');
    ok(inside.inflight.has(jid), 'B-6 在途键仍在册');
    eq(inside.pending.size, 0, 'B-7 未塞回内存队列（不重排）');
    eq(calls, 1, 'B-8 未起第二份 handler（调用计数仍 1）');
    eq(conc, 1, 'B-9 并发计数仍 1');
    eq(maxConc, 1, 'B-10 ★最大并发恒 1');
    eq(inside._staleWarned.has(liveToken), true, 'B-11 ★超声明预算告警已登记（_staleWarned 记该 runToken）');
    eq(inside._staleWarned.size, 1, 'B-12 告警记账恰 1 条');

    // 再推 61s：仍不释放、仍只告警一次
    now += 61_000;
    eq(inside.reconcileInflight(), 0, 'B-13 总计 122s 再对账仍 0（活体永不按龄释放）');
    eq(inside._staleWarned.size, 1, 'B-14 ★告警不重复刷屏（仍 1 条）');
    eq(calls, 1, 'B-15 调用计数仍 1');
    eq(maxConc, 1, 'B-16 最大并发仍 1');

    // processPending 遇同 key 活体（超声明上限）同样无条件让位
    inside.pending.set(jid, { type: 'stall-bg', payload: { source: 'rr' }, jobId: jid });
    const p2 = inside.processPending();
    await tick();
    eq(calls, 1, 'B-17 ★processPending 超声明上限仍让位（未起第二份 handler）');
    eq(maxConc, 1, 'B-18 最大并发仍 1');
    ok(inside.pending.has(jid), 'B-19 条目留在 pending（下一跳再看）');
    inside.pending.delete(jid);
    await p2;

    await flushEvents();
    eq(requeuedEvents, 0, 'B-20 活体重排事件 0 次');
    eq(releasedEvents, 0, 'B-21 活体释放事件 0 次');
    eq(exhaustedEvents, 0, 'B-22 活体到顶事件 0 次（从未释放）');

    // 终态守卫仍生效：行被其他路径置 failed 后，晚到 handler 收尾不得覆写为 done
    db.prepare("UPDATE wa_jobs SET status='failed', error='stalled_after_requeue' WHERE id = ?").run(jid);
    gates[0]!();
    await p1; await tick();
    eq(jobRow(db, jid).status, 'failed', 'B-23 ★终态守卫：行已 failed 时晚到 handler 收尾不得覆写为 done');
    eq(jobRow(db, jid).error, 'stalled_after_requeue', 'B-24 原 error 原样保留');
    eq(conc, 0, 'B-25 收尾后并发计数回落 0');
    ok(!inside.inflight.has(jid), 'B-26 收尾后键已释放');
    sch.stop();
  }
  {
    // 非活体（无 awaiting token）的陈旧条目：仍按 orphanMsOf 宽限有界重排，到顶置 failed 一次
    const db = mkdb();
    const sch = new TaskScheduler(db as never);
    const inside = sch as unknown as SchedInternals;
    let now = 4_000_000;
    sch.setClock(() => now);
    sch.register('orphan-bg', async () => { /* 占位（本段不执行 handler，只测无活体兜底） */ },
      { orphanGraceMs: 60_000 });

    const payload = { source: 'rr' };
    const jid = 's1';
    db.prepare("INSERT INTO wa_jobs (id, type, payload, status) VALUES (?, 'orphan-bg', ?, 'running')")
      .run(jid, JSON.stringify(payload));
    const requeuedIds: string[] = [];
    const exhausted: Array<Record<string, unknown>> = [];
    eventBus.on('job.inflight_requeued', (e) => {
      if (String((e.data as { jobId?: unknown }).jobId ?? '') === jid) requeuedIds.push(jid);
    });
    eventBus.on('job.requeue_exhausted', (e) => {
      const d = e.data as Record<string, unknown>;
      if (String(d.jobId ?? '') === jid) exhausted.push(d);
    });

    // 第 1 轮：runToken 不在 awaitingRuns（非活体）且超声明宽限 61s ⇒ 释放并重排
    inside.inflight.set(jid, {
      taskId: '', jobId: jid, type: 'orphan-bg', payload, startedAt: now, runToken: 'stale-1', requeues: 0,
    });
    now += 61_000;
    eq(inside.reconcileInflight(), 1, 'B-27 ★非活体陈旧条目超界仍收尸重排（值 1）');
    eq(jobRow(db, jid).status, 'pending', 'B-28 行放回 pending');
    eq(jobRow(db, jid).error, 'inflight_orphan_reconcile', 'B-29 带既有因由 inflight_orphan_reconcile');
    ok(!inside.inflight.has(jid) && inside.pending.has(jid), 'B-30 键释放且条目回到内存队列');

    // 第 2 轮
    inside.pending.delete(jid);
    db.prepare("UPDATE wa_jobs SET status='running' WHERE id = ?").run(jid);
    inside.inflight.set(jid, {
      taskId: '', jobId: jid, type: 'orphan-bg', payload, startedAt: now, runToken: 'stale-2', requeues: 1,
    });
    now += 61_000;
    eq(inside.reconcileInflight(), 1, 'B-31 第 2 轮重排（值 1）');

    // 第 3 轮：到顶（INFLIGHT_MAX_REQUEUES=2）⇒ failed 一次，不再重排
    inside.pending.delete(jid);
    db.prepare("UPDATE wa_jobs SET status='running' WHERE id = ?").run(jid);
    inside.inflight.set(jid, {
      taskId: '', jobId: jid, type: 'orphan-bg', payload, startedAt: now, runToken: 'stale-3', requeues: 2,
    });
    now += 61_000;
    eq(inside.reconcileInflight(), 1, 'B-32 ★到顶：如实置 failed（本轮处理值 1）');
    const rb = jobRow(db, jid);
    eq(rb.status, 'failed', 'B-33 ★到顶 ⇒ 行 failed');
    eq(rb.error, 'stalled_after_requeue', 'B-34 机器码保留 stalled_after_requeue');
    eq(inside.pending.size, 0, 'B-35 不再塞回内存队列（不再重排）');
    eq(inside.reconcileInflight(), 0, 'B-36 已收口 ⇒ 再对账 0');
    await flushEvents();
    eq(requeuedIds.length, 2, 'B-37 到顶前恰重排 2 次（有界）');
    eq(exhausted.length, 1, 'B-38 ★同一 key 到顶只报一次（job.requeue_exhausted 恰 1 条）');
    const ex = exhausted[0] ?? {};
    ok(typeof ex.message === 'string' && ex.message.includes('超过') && ex.message.includes('下次定时触发'),
      'B-39 ★载荷含可读原因与下一步（人话）', String(ex.message ?? ''));
    ok(typeof ex.next === 'string' && ex.next.length > 0, 'B-40 载荷含下一步动作', String(ex.next ?? ''));
    eq(ex.error, 'stalled_after_requeue', 'B-41 载荷带机器码同源');
    eq(ex.requeues, 2, 'B-42 载荷如实记到顶时的重排次数');
    eq(ex.type, 'orphan-bg', 'B-43 载荷带作业类型（可查）');
    sch.stop();
  }

  // ═══ C｜静态接线 ════════════════════════════════════════════════════════
  console.log('\n【C】活体判定/终态守卫/声明口真被接线（闸门与口径只在 task-scheduler.ts 一处）');
  {
    const sched = CODE(`${A}/src/main/core/task-scheduler.ts`);
    ok(/private awaitingRuns = new Set<string>\(\);/.test(sched), 'C-1 活体账在位（awaitingRuns）');
    ok(/this\.awaitingRuns\.add\(runToken\);/.test(sched), 'C-2 await 前登记本次 runToken');
    ok(/this\.awaitingRuns\.delete\(runToken\);/.test(sched), 'C-3 finally 移除本次 runToken');
    ok(/if \(!e\.taskId && this\.isAwaitingLive\(e\)\) \{/.test(sched) &&
       !/isAwaitingLive\(e\)\)\s*&&\s*!this\.declaredGraceExceeded/.test(sched) &&
       /if \(!e\.taskId && this\.isAwaitingLive\(e\)\) \{[\s\S]{0,900}?continue;\n\s*\}/.test(sched),
      'C-4a ★reconcileInflight 对无 taskId 活体无条件跳过（不受 declaredGraceExceeded 短路）');
    ok(/private _staleWarned = new Set<string>\(\);/.test(sched) &&
       /this\.declaredGraceExceeded\(e\.type, age\)[\s\S]{0,120}?!this\._staleWarned\.has\(e\.runToken\)[\s\S]{0,500}?this\._staleWarned\.add\(e\.runToken\)[\s\S]{0,500}?logger\.warn\([\s\S]{0,400}?不重排，避免并发复制/.test(sched),
      'C-4b ★超声明上限只告警一次（同 runToken 记账），不重排/不改行状态');
    ok(/if \(!existing\.taskId && this\.isAwaitingLive\(existing\)\) return;/.test(sched) &&
       !/isAwaitingLive\(existing\)\)\s*&&\s*!this\.declaredGraceExceeded/.test(sched),
      'C-5 ★processPending 对同 key 活体无条件让位（禁同 key 并发重跑，超声明上限也不释放）');
    eq((sched.match(/this\.orphanMsOf\(/g) ?? []).length, 2,
      'C-6 ★超龄尺仍只有两处 orphanMsOf（不造第二把尺）');
    ok(/private declaredGraceExceeded\(type: string, ageMs: number\): boolean \{[\s\S]{0,220}?const declared = this\.orphanGrace\.get\(type\) \?\? 0;[\s\S]{0,160}?Math\.max\(inflightOrphanMs\(\), declared\)/.test(sched),
      'C-7 声明口仍与全局宽限取较大者（declaredGraceExceeded 改作超预算告警判据）');
    ok(/WHERE id = \? AND status = 'running'"\)\.run\('done', jobId\)/.test(sched),
      'C-8 ★完成写带状态守卫（晚到 handler 不得把 failed 覆写为 done）');
    ok(/UPDATE wa_jobs SET status = \?, retry_count = \?, error = \? WHERE id = \? AND status = 'running'/.test(sched),
      'C-9 重试写带状态守卫');
    ok(/UPDATE wa_jobs SET status = \?, error = \? WHERE id = \? AND status = 'running'/.test(sched),
      'C-10 失败写带状态守卫');
    ok((sched.match(/AND status IN \('running','pending'\)/g) ?? []).length >= 2,
      'C-11 ★重排/到顶两笔下账带状态守卫（已终态的行不动）');
    ok(/message: human/.test(sched) && /next: '无需手动清理/.test(sched),
      'C-12 到顶载荷带可读原因与下一步（复用既有 job.requeue_exhausted 通道）');
    ok(/changed = Number\(r\.changes \?\? 0\);/.test(sched) && /if \(changed > 0\)/.test(sched),
      'C-13 ★到顶事件按 changes>0 才报（同一 key 只报一次）');
    ok(/this\.ownsInflight\(key, runToken\)/.test(sched), 'C-14 完成/重试认账按 runToken 等价 CAS（旧 run 不替新 run 认账）');

    const jobs = CODE(`${A}/src/main/core/jobs/index.ts`);
    ok(/CONSOLIDATE_MEMORIES_ORPHAN_GRACE_MS = 30 \* 60_000/.test(jobs),
      'C-15 ★consolidate-memories 声明上界 30 分钟（B1 起仅作超预算告警门槛，不释放活体）');
    ok(/EMBED_MEMORY_ORPHAN_GRACE_MS = 20 \* 30_000 \+ 60_000/.test(jobs),
      'C-16 ★embed-memory 声明宽限 11 分钟（20 条 × 30s 超时 + 60s 余量派生）');
    ok(jobs.includes("scheduler.register('consolidate-memories'") &&
       /, \{ orphanGraceMs: CONSOLIDATE_MEMORIES_ORPHAN_GRACE_MS \}\);/.test(jobs),
      'C-17 consolidate-memories 注册处真传声明');
    ok(jobs.includes("scheduler.register('embed-memory'") &&
       /, \{ orphanGraceMs: EMBED_MEMORY_ORPHAN_GRACE_MS \}\);/.test(jobs),
      'C-18 embed-memory 注册处真传声明');
  }

  console.log(`\n[rr_zx_20261218_1_s1] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error('rr 自身异常', e);
  process.exit(1);
});
