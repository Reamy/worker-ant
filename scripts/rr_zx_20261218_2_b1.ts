/**
 * zx_20261218_2 B1（M-17）受控回归 —— 活体 handler 永不按龄释放；超声明上限只告警一次。
 *
 * 病根（M-17 / `zx_20261218_1_monitor_findings.md`）：S1 的活体豁免仍有 30 分钟上界
 *   （`declaredGraceExceeded`）；`consolidate-memories` 历史 40 条中 21 条 >30 分钟（最长 846 分钟），
 *   到点仍把正在 await 的 handler 释放重排 ⇒ 重排不能杀掉旧 Promise，只会并发复制第二份 handler。
 *
 * 覆盖（真实现 `TaskScheduler` + 假时钟注入）：
 *   A 活体（`awaitingRuns` 在册）假时钟推进 60 分钟（> 声明 30 分钟）⇒ `reconcileInflight()` 恒 0、
 *     不重排、作业行仍 running、并发调用计数恒 1；`processPending` 遇同 key 活体也无条件让位；
 *     超声明预算告警**恰一次**（真实 pino 输出捕获：msg/字段/同 runToken 不重复），随后正常收尾 done；
 *   B 非活体（无 awaiting token）陈旧条目超声明宽限 ⇒ 照旧有界重排 2 次、到顶置 failed +
 *     `error='stalled_after_requeue'` 一次（既有真挂死兜底不回退）；
 *   C 静态接线：无条件跳过活体、`_staleWarned` 同 runToken 告警一次、`declaredGraceExceeded` 仍在、
 *     `orphanMsOf` 仍只 2 处、`jobs/index.ts` 注释改为告警上界语义且常量值未变。
 *
 * 纪律：真源直 import（动态 import 以便先挂钩 pino 捕获真实 warn）；计数器断言有 0→1 正面；
 *       无轮次字面量；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import pino from 'pino';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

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

const WARN_MSG = '后台作业运行时长超过声明上限，但 handler 仍在运行（不重排，避免并发复制）';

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

/** 捕获 pino 真实输出（在 logger.ts 模块求值前挂钩 `pino.multistream`）。 */
const captured: Array<Record<string, unknown>> = [];
function installPinoCapture(): void {
  const mod = pino as unknown as { multistream: (streams: unknown, opts?: unknown) => unknown };
  const orig = mod.multistream.bind(pino);
  mod.multistream = (streams: unknown, opts?: unknown) => {
    const s = orig(streams, opts) as { write?: (chunk: unknown, enc?: unknown, cb?: unknown) => unknown; end?: (...a: unknown[]) => unknown; flushSync?: () => unknown; on?: (...a: unknown[]) => unknown };
    return {
      write(chunk: unknown, enc?: unknown, cb?: unknown) {
        try {
          for (const line of String(chunk).split('\n')) {
            if (!line.trim()) continue;
            try { captured.push(JSON.parse(line) as Record<string, unknown>); }
            catch { captured.push({ raw: line }); }
          }
        } catch { /* 捕获失败不影响被测实现 */ }
        return s.write ? s.write(chunk, enc, cb) : undefined;
      },
      end(...a: unknown[]) { return s.end?.(...a); },
      flushSync() { return s.flushSync?.(); },
      on(...a: unknown[]) { return s.on?.(...a); },
    };
  };
}

async function main(): Promise<void> {
  // 先挂钩 pino，再动态 import 生产模块（logger 的 createLogger 在模块求值期执行）。
  installPinoCapture();
  const { TaskScheduler } = await import('../apps/worker-ant-desktop/src/main/core/task-scheduler.js');
  const { eventBus } = await import('../apps/worker-ant-desktop/src/main/core/event-bus.js');

  // ═══ K｜构建钉 ═══════════════════════════════════════════════════════════
  console.log('\n【K】构建钉');
  checkBuildPins(ok);

  // ═══ A｜活体 60 分钟仍不释放/重排 + 超声明预算告警恰一次 ═══════════════════
  console.log('\n【A】活体 handler await 中推进 60 分钟（>30min 声明上界）仍不释放/不重排，告警恰一次');
  {
    const db = mkdb();
    const sch = new TaskScheduler(db as never);
    const inside = sch as unknown as SchedInternals;
    let now = 1_000_000;
    sch.setClock(() => now);

    const gates: Array<() => void> = [];
    let calls = 0;
    let conc = 0;
    let maxConc = 0;
    const DECLARED = 30 * 60_000;
    sch.register('long-live-bg', async () => {
      calls++;
      conc++;
      maxConc = Math.max(maxConc, conc);
      await new Promise<void>((r) => gates.push(r));
      conc--;
    }, { orphanGraceMs: DECLARED });

    let requeuedEvents = 0;
    let releasedEvents = 0;
    let exhaustedEvents = 0;
    eventBus.on('job.inflight_requeued', () => { requeuedEvents++; });
    eventBus.on('job.inflight_released', () => { releasedEvents++; });
    eventBus.on('job.requeue_exhausted', () => { exhaustedEvents++; });

    const jid = await sch.enqueue('long-live-bg', { source: 'rr' });
    const p1 = inside.processPending();
    await tick();
    eq(calls, 1, 'A-1 长跑 handler 已起跑（0→1）');
    eq(conc, 1, 'A-2 并发计数 0→1');
    ok(inside.inflight.has(jid), 'A-3 在途键在册（无 taskId ⇒ 键＝jobId）');
    eq(jobRow(db, jid).status, 'running', 'A-4 作业行 running');
    const liveToken = inside.inflight.get(jid)?.runToken ?? '';
    ok(liveToken.length > 0, 'A-5 在途条目持 runToken');

    const staleWarnings = () => captured.filter((r) => r.msg === WARN_MSG);
    eq(staleWarnings().length, 0, 'A-6 推进前无超声明预算告警（0）');
    eq(inside._staleWarned.size, 0, 'A-7 推进前告警记账为空（0）');

    // 假时钟推进 60 分钟（> 声明 30 分钟，也 > 无 taskId 10 分钟缺省）
    now += 60 * 60_000;
    eq(inside.reconcileInflight(), 0, 'A-8 ★60 分钟对账释放数 0（活体永不按龄释放）');
    eq(jobRow(db, jid).status, 'running', 'A-9 作业行仍 running（不改行状态）');
    ok(inside.inflight.has(jid), 'A-10 在途键仍在册');
    eq(inside.pending.size, 0, 'A-11 未塞回内存队列（不重排）');
    eq(calls, 1, 'A-12 未起第二份 handler（调用计数仍 1）');
    eq(conc, 1, 'A-13 并发计数仍 1');
    eq(maxConc, 1, 'A-14 ★最大并发恒为 1');
    await flushEvents();
    eq(requeuedEvents, 0, 'A-15 重排事件 0 次');
    eq(releasedEvents, 0, 'A-16 释放事件 0 次');
    eq(exhaustedEvents, 0, 'A-17 到顶事件 0 次');

    // 告警恰一次（真实 pino 输出捕获 + 同 runToken 记账）
    const w = staleWarnings();
    eq(w.length, 1, 'A-18 ★超声明预算告警恰一次（真实 logger.warn 捕获 1 条）');
    eq(w[0]?.level, 40, 'A-19 告警级别 warn（40）');
    eq(w[0]?.key, jid, 'A-20 告警载荷带 key');
    eq(w[0]?.jobId, jid, 'A-21 告警载荷带 jobId');
    eq(w[0]?.type, 'long-live-bg', 'A-22 告警载荷带 type');
    eq(w[0]?.ageMs, 60 * 60_000, 'A-23 告警载荷带 ageMs（60 分钟）');
    eq(w[0]?.declaredMs, DECLARED, 'A-24 告警载荷带 declaredMs（max(全局, 声明)=30 分钟）');
    ok(inside._staleWarned.has(liveToken), 'A-25 告警记账记该 runToken');
    eq(inside._staleWarned.size, 1, 'A-26 告警记账恰 1 条');

    // 再推 60 分钟：不重复告知、仍不释放/重排
    now += 60 * 60_000;
    eq(inside.reconcileInflight(), 0, 'A-27 总计 120 分钟再对账仍 0');
    eq(staleWarnings().length, 1, 'A-28 ★同 runToken 不重复告警（仍 1 条）');
    eq(inside._staleWarned.size, 1, 'A-29 告警记账仍 1 条');

    // processPending 遇同 key 活体（超声明上界）无条件让位
    inside.pending.set(jid, { type: 'long-live-bg', payload: { source: 'rr' }, jobId: jid });
    const p2 = inside.processPending();
    await tick();
    eq(calls, 1, 'A-30 ★processPending 超声明上限仍让位（未起第二份 handler）');
    eq(maxConc, 1, 'A-31 最大并发仍 1');
    ok(inside.pending.has(jid), 'A-32 该条目留在 pending（下一跳再看）');
    inside.pending.delete(jid);
    await p2;

    // 正常结束：如实收尾 done（活体两侧标本的正常一侧）
    gates[0]!();
    await p1; await tick();
    eq(jobRow(db, jid).status, 'done', 'A-33 长跑正常结束 ⇒ 行如实 done');
    eq(jobRow(db, jid).error, null, 'A-34 正常结束不带错误码');
    ok(!inside.inflight.has(jid), 'A-35 键已释放');
    eq(conc, 0, 'A-36 并发计数回落 0');
    sch.stop();
  }

  // ═══ B｜非活体陈旧条目：超界仍收尸重排到顶（既有兜底不回退） ═══════════════
  console.log('\n【B】无 awaiting token 的陈旧条目超界仍被释放/重排到顶置 failed 一次');
  {
    const db = mkdb();
    const sch = new TaskScheduler(db as never);
    const inside = sch as unknown as SchedInternals;
    let now = 2_000_000;
    sch.setClock(() => now);
    sch.register('stale-bg', async () => { /* 占位：本段只测无活体兜底，不执行 handler */ },
      { orphanGraceMs: 60_000 });

    const payload = { source: 'rr' };
    const jid = 'stale-1-job';
    db.prepare("INSERT INTO wa_jobs (id, type, payload, status) VALUES (?, 'stale-bg', ?, 'running')")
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

    // 第 1 轮：runToken 不在 awaitingRuns 且超声明宽限 61s ⇒ 释放并重排
    inside.inflight.set(jid, {
      taskId: '', jobId: jid, type: 'stale-bg', payload, startedAt: now, runToken: 'stale-tok-1', requeues: 0,
    });
    now += 61_000;
    eq(inside.reconcileInflight(), 1, 'B-1 ★非活体陈旧条目超界仍收尸重排（值 1）');
    eq(jobRow(db, jid).status, 'pending', 'B-2 行放回 pending');
    eq(jobRow(db, jid).error, 'inflight_orphan_reconcile', 'B-3 带既有因由 inflight_orphan_reconcile');
    ok(!inside.inflight.has(jid) && inside.pending.has(jid), 'B-4 键释放且条目回到内存队列');

    // 第 2 轮
    inside.pending.delete(jid);
    db.prepare("UPDATE wa_jobs SET status='running' WHERE id = ?").run(jid);
    inside.inflight.set(jid, {
      taskId: '', jobId: jid, type: 'stale-bg', payload, startedAt: now, runToken: 'stale-tok-2', requeues: 1,
    });
    now += 61_000;
    eq(inside.reconcileInflight(), 1, 'B-5 第 2 轮重排（值 1）');

    // 第 3 轮：到顶（INFLIGHT_MAX_REQUEUES=2）⇒ 置 failed 一次，不再重排
    inside.pending.delete(jid);
    db.prepare("UPDATE wa_jobs SET status='running' WHERE id = ?").run(jid);
    inside.inflight.set(jid, {
      taskId: '', jobId: jid, type: 'stale-bg', payload, startedAt: now, runToken: 'stale-tok-3', requeues: 2,
    });
    now += 61_000;
    eq(inside.reconcileInflight(), 1, 'B-6 ★到顶：如实置 failed（本轮处理值 1）');
    const rb = jobRow(db, jid);
    eq(rb.status, 'failed', 'B-7 ★到顶 ⇒ 行 failed');
    eq(rb.error, 'stalled_after_requeue', 'B-8 机器码保留 stalled_after_requeue');
    eq(inside.pending.size, 0, 'B-9 不再塞回内存队列（不再重排）');
    eq(inside.reconcileInflight(), 0, 'B-10 已收口 ⇒ 再对账 0');
    await flushEvents();
    eq(requeuedIds.length, 2, 'B-11 到顶前恰重排 2 次（有界）');
    eq(exhausted.length, 1, 'B-12 ★同一 key 到顶只报一次（job.requeue_exhausted 恰 1 条）');
    const ex = exhausted[0] ?? {};
    ok(typeof ex.message === 'string' && ex.message.includes('超过') && ex.message.includes('下次定时触发'),
      'B-13 ★载荷含可读原因与下一步（人话）', String(ex.message ?? ''));
    ok(typeof ex.next === 'string' && ex.next.length > 0, 'B-14 载荷含下一步动作', String(ex.next ?? ''));
    eq(ex.error, 'stalled_after_requeue', 'B-15 载荷带机器码同源');
    eq(ex.requeues, 2, 'B-16 载荷如实记到顶时的重排次数');
    eq(ex.type, 'stale-bg', 'B-17 载荷带作业类型（可查）');
    eq(inside._staleWarned.size, 0, 'B-18 非活体收尸不触发活体超预算告警');
    sch.stop();
  }

  // ═══ C｜静态接线 ════════════════════════════════════════════════════════
  console.log('\n【C】静态接线：活体无条件豁免 + 告警一次 + orphanMsOf 仍两处 + 注释语义订正');
  {
    const sched = CODE(`${A}/src/main/core/task-scheduler.ts`);
    ok(/private _staleWarned = new Set<string>\(\);/.test(sched), 'C-1 告警记账集在位（_staleWarned）');
    ok(/if \(!e\.taskId && this\.isAwaitingLive\(e\)\) \{/.test(sched) &&
       !/isAwaitingLive\(e\)\)\s*&&\s*!this\.declaredGraceExceeded/.test(sched),
      'C-2 ★reconcileInflight 活体守卫不再受 declaredGraceExceeded 短路');
    ok(/if \(!existing\.taskId && this\.isAwaitingLive\(existing\)\) return;/.test(sched) &&
       !/isAwaitingLive\(existing\)\)\s*&&\s*!this\.declaredGraceExceeded/.test(sched),
      'C-3 ★processPending 活体守卫不再受 declaredGraceExceeded 短路');
    ok(/this\.declaredGraceExceeded\(e\.type, age\)[\s\S]{0,160}?!this\._staleWarned\.has\(e\.runToken\)[\s\S]{0,500}?this\._staleWarned\.add\(e\.runToken\)[\s\S]{0,500}?logger\.warn\([\s\S]{0,400}?不重排，避免并发复制/.test(sched),
      'C-4 ★超声明上限只告警一次（同 runToken）且不重排、不改行状态');
    ok(!/this\.isAwaitingLive\([^)]*\)\s*&&\s*!this\.declaredGraceExceeded/.test(sched),
      'C-5 全文件不存在「活体 && 未超声明上限」的旧短路条件');
    eq((sched.match(/this\.orphanMsOf\(/g) ?? []).length, 2,
      'C-6 ★超龄尺仍只有两处 orphanMsOf（不造第二把尺）');
    ok(/private declaredGraceExceeded\(type: string, ageMs: number\): boolean \{[\s\S]{0,220}?const declared = this\.orphanGrace\.get\(type\) \?\? 0;[\s\S]{0,160}?Math\.max\(inflightOrphanMs\(\), declared\)/.test(sched),
      'C-7 declaredGraceExceeded 保留并仍取 max(全局宽限, 声明值)');

    const jobsRaw = fs.readFileSync(path.join(ROOT, `${A}/src/main/core/jobs/index.ts`), 'utf-8');
    const jobs = CODE(`${A}/src/main/core/jobs/index.ts`);
    ok(/告警上界/.test(jobsRaw) && /仅作告警判据/.test(jobsRaw) && /不重排/.test(jobsRaw),
      'C-8 jobs/index.ts 注释已订正为「超声明预算告警上界，活体不重排」语义');
    ok(/CONSOLIDATE_MEMORIES_ORPHAN_GRACE_MS = 30 \* 60_000/.test(jobs),
      'C-9 consolidate-memories 常量名与值未变（30 分钟）');
    ok(/EMBED_MEMORY_ORPHAN_GRACE_MS = 20 \* 30_000 \+ 60_000/.test(jobs),
      'C-10 embed-memory 常量名与值未变（11 分钟）');
  }

  console.log(`\n[rr_zx_20261218_2_b1] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error('rr 自身异常', e);
  process.exit(1);
});
