/**
 * zx_20261216_4 S2 拆解预算与在途宽限对齐（B / 修 M-02、M-03）受控回归。
 *
 * 病根（M-02/M-03）：`ai-task` 处理器在 `executeTask` **之前**先 await 启动路自动拆解
 *   （首试 30s + 一次有界重试 40s = 70s，zx_20261216_1 B3 放宽，本轮**不下调**）。
 *   这段里任务还没有真实 run（`hasTaskRun=false`）⇒ 调度器 `reconcileInflight` 拿 60s 全局
 *   在途宽限这把尺，在拆解还在等时把在途键**释放并重排**（`inflight_orphan_reconcile`）
 *   ⇒ 原派发继续单任务执行 + 又排起一条同任务作业 = 同任务双派发（创建 → executing ≈80s）。
 *
 * 治法（二选一取「声明宽限」）：给 `ai-task` 声明覆盖拆解预算的 `orphanGraceMs`
 *   （= DECOMPOSE_CHAT_TIMEOUT_MS + DECOMPOSE_RETRY_TIMEOUT_MS + 30s 余量 = 100s，与全局取较大者），
 *   超龄尺仍只由 `orphanMsOf` 一处裁决；不另在 `reconcileInflight` 加第二把「新鲜 claim」尺
 *   （claim TTL 15min 若用来判活，崩溃残留下来的孤儿收尸也会被拖到 15 分钟）。
 *
 * 覆盖（真源直 import + 假时钟注入，不依赖真实墙钟）：
 *   G1 静态与常量：宽限 100s、拆解超时仍 30s/40s（不下调）、注册处带宽限、判据单一真源
 *      （task-scheduler 不认 auto_decompose_claim）、失败后 `tryAutoDecomposeAtStart` 之后
 *      紧接 `executeTask`（无等待宽限的 setTimeout）。
 *   G2 慢拆解保护（假时钟注入 ≥60s 慢拆解）：60s / 68s / 72s / 92s 对账释放数均 0，
 *      在途键仍在册、作业行仍 running、重排事件 0；随后 run 起来（hasTaskRun）到 130s 仍 0。
 *   G3 孤儿反证：超宽限（101s）且无真实 run 的 ai-task 孤儿**仍释放（值 1）** +
 *      带 `inflight_orphan_reconcile` 因由；未声明的 `resume-ai-task` 61s 仍按旧 60s 尺释放（值 1）。
 *   G4 超时失败：真 `tryAutoDecomposeAtStart` 跑真 `decomposeTask`（fetch 桩抛超时）⇒ 试两次；
 *      `decompose_failed.attempts=2` + 会话留痕 0→1 + claim 在 finally 释放 + 无子任务
 *      + 返回 false（按单任务继续）；反例：不可重试失败（HTTP 500）只试一次 attempts=1。
 *   G5 端到端组合（慢拆解 → 超时失败 → 同一条派发单任务续跑）：全窗释放 0 / 重排 0 /
 *      待办队列空 / 同任务作业行恰 1 条（无同任务双派发）。
 *
 * 纪律：判据文案不含失败字形（全量汇总按字形计失败数）；轮次标识由载体自身派生。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stripKeepingLines } from './lib/rr-pins.js';
import { TaskScheduler } from '../apps/worker-ant-desktop/src/main/core/task-scheduler.js';
import { eventBus } from '../apps/worker-ant-desktop/src/main/core/event-bus.js';
import { registerTaskRun, unregisterTaskRun } from '../apps/worker-ant-desktop/src/main/core/task-run-registry.js';
import {
  DECOMPOSE_CHAT_TIMEOUT_MS,
  DECOMPOSE_MODEL_TIMEOUT_MS,
  DECOMPOSE_RETRY_TIMEOUT_MS,
} from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';
import {
  AI_TASK_ORPHAN_GRACE_MS,
  registerAiTaskHandlers,
  tryAutoDecomposeAtStart,
} from '../apps/worker-ant-desktop/src/main/core/jobs/ai-task.js';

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
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const readCode = (rel: string): string => stripKeepingLines(readSrc(rel)).join('\n');

/** 夹具库：与生产同形的列（对齐 tryAutoDecomposeAtStart / autoDecomposeForTask / 调度器的读写面）。 */
const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '',
  status TEXT DEFAULT 'active', cron_schedule TEXT, working_dir TEXT DEFAULT '',
  context_json TEXT DEFAULT '{}', sandbox_mode TEXT DEFAULT 'workspace',
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, description TEXT DEFAULT '',
  status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', priority INTEGER DEFAULT 0,
  depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '', source TEXT DEFAULT 'user',
  acceptance_criteria TEXT DEFAULT '', position_id TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL,
  content TEXT DEFAULT '', token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT DEFAULT '{}',
  status TEXT DEFAULT 'pending', retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3,
  scheduled_at TEXT, started_at TEXT, completed_at TEXT, error TEXT,
  created_at TEXT DEFAULT (datetime('now')));
`;

function mkdb(): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  return d as unknown as AnyDb;
}

function addProject(db: AnyDb, id: string): void {
  db.prepare('INSERT INTO wa_projects (id, name, status) VALUES (?, ?, ?)').run(id, id, 'active');
}

function addTask(db: AnyDb, o: {
  id: string; project?: string; title?: string; description?: string; status?: string;
  ctx?: Record<string, unknown>;
}): void {
  db.prepare(`INSERT INTO wa_tasks (id, project_id, title, description, status, context_json)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .run(o.id, o.project ?? 'proj', o.title ?? `T-${o.id}`, o.description ?? '',
      o.status ?? 'pending', JSON.stringify(o.ctx ?? {}));
}

function addRunning(db: AnyDb, id: string, type: string, payload: Record<string, unknown>): void {
  db.prepare('INSERT INTO wa_jobs (id, type, payload, status) VALUES (?, ?, ?, ?)')
    .run(id, type, JSON.stringify(payload), 'running');
}

const ctxOf = (db: AnyDb, id: string): Record<string, unknown> =>
  JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(id) as { context_json: string }).context_json || '{}') as Record<string, unknown>;
const statusOf = (db: AnyDb, id: string): string =>
  (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(id) as { status: string }).status;
const childCount = (db: AnyDb, parent: string): number =>
  (db.prepare('SELECT COUNT(*) AS c FROM wa_tasks WHERE parent_task_id = ?').get(parent) as { c: number }).c;
const convsOf = (db: AnyDb, id: string): string[] =>
  (db.prepare('SELECT content FROM wa_task_conversations WHERE task_id = ? ORDER BY rowid').all(id) as Array<{ content: string }>)
    .map((r) => r.content);
const jobRow = (db: AnyDb, id: string): { status: string; error: string | null } =>
  db.prepare('SELECT status, error FROM wa_jobs WHERE id = ?').get(id) as { status: string; error: string | null };
const jobsOfTask = (db: AnyDb, taskId: string, type: string): number =>
  (db.prepare('SELECT COUNT(*) AS c FROM wa_jobs WHERE type = ? AND payload LIKE ?')
    .get(type, `%"taskId":"${taskId}"%`) as { c: number }).c;

type InflightLike = {
  taskId: string; jobId?: string; type: string; payload: Record<string, unknown>;
  startedAt: number; runToken: string; requeues: number;
};
type SchedInternals = {
  pending: Map<string, { type: string; payload: Record<string, unknown>; jobId?: string }>;
  inflight: Map<string, InflightLike>;
  orphanGrace: Map<string, number>;
  reconcileInflight(): number;
};

/** 造一台已按生产注册路径装好 `ai-task` 的调度器（宽限值来自真注册，不是夹具自填）。 */
function mkScheduler(db: AnyDb, startNow: number): {
  sch: TaskScheduler; inside: SchedInternals; nowRef: { now: number };
} {
  const sch = new TaskScheduler(db as never);
  const inside = sch as unknown as SchedInternals;
  const nowRef = { now: startNow };
  sch.setClock(() => nowRef.now);
  registerAiTaskHandlers({
    db: db as never,
    getAnsClient: async () => ({ getOptimalModel: async () => ({}) }),
    dataDir: '',
  } as never, sch as never);
  return { sch, inside, nowRef };
}

/** 事件总线的内存订阅者循环是 `await handler(...)`（遇到异步订阅者即让出）——计数前先把微任务/定时器冲一遍。 */
const flushEvents = (): Promise<void> => new Promise<void>((r) => setTimeout(r, 0));

async function main(): Promise<void> {
  // ═══ G1｜静态与常量：宽限覆盖拆解预算、超时不下调、判据单一真源 ═════════════
  console.log('\n【G1】静态与常量：宽限 = 拆解预算 + 余量；拆解超时不下调');
  eq(DECOMPOSE_CHAT_TIMEOUT_MS, 30_000, 'G1-1 拆解首试超时仍 30s（zx_20261216_1 B3 不下调）');
  eq(DECOMPOSE_RETRY_TIMEOUT_MS, 40_000, 'G1-2 拆解重试超时仍 40s（不下调）');
  eq(DECOMPOSE_MODEL_TIMEOUT_MS, 5_000, 'G1-3 取模型超时保持 5s（未改动）');
  eq(AI_TASK_ORPHAN_GRACE_MS, 100_000, 'G1-4 ★ai-task 在途宽限 = 30s + 40s + 30s 余量 = 100s');
  ok(AI_TASK_ORPHAN_GRACE_MS > DECOMPOSE_CHAT_TIMEOUT_MS + DECOMPOSE_RETRY_TIMEOUT_MS,
    'G1-5 宽限严格大于拆解预算（30s+40s）', `${AI_TASK_ORPHAN_GRACE_MS} vs ${DECOMPOSE_CHAT_TIMEOUT_MS + DECOMPOSE_RETRY_TIMEOUT_MS}`);
  ok(AI_TASK_ORPHAN_GRACE_MS > 60_000, 'G1-6 宽限覆盖全局 60s 在途尺（orphanMsOf 取较大者）');

  const aiSrc = readCode(`${A}/src/main/core/jobs/ai-task.ts`);
  const schedSrc = readCode(`${A}/src/main/core/task-scheduler.ts`);
  const decSrc = readCode(`${A}/src/main/core/task-decompose.ts`);

  ok(/DECOMPOSE_CHAT_TIMEOUT_MS\s*\+\s*DECOMPOSE_RETRY_TIMEOUT_MS\s*\+\s*30_000/.test(aiSrc),
    'G1-7 宽限由作业自身超时常量派生（不拍脑袋的数字）');
  ok(aiSrc.includes("scheduler.register('ai-task'"), 'G1-8 注册处存在（ai-task）');
  ok(aiSrc.includes('}, { orphanGraceMs: AI_TASK_ORPHAN_GRACE_MS });'),
    'G1-9 ★ai-task 注册时声明 orphanGraceMs');
  ok(/finally\s*\{[\s\S]{0,120}releaseAutoDecomposeClaim\(db,\s*opts\.taskId\);/.test(aiSrc),
    'G1-10 ★失败/成功都经 finally 释放 auto_decompose_claim');
  ok(!/auto_decompose_claim/.test(schedSrc),
    'G1-11 二选一取证：task-scheduler 不认 auto_decompose_claim（判据仍只有 orphanMsOf 一处）');
  ok(/if \(now - e\.startedAt < this\.orphanMsOf\(e\.type, !!e\.taskId\)\) continue;/.test(schedSrc),
    'G1-12 reconcileInflight 仍走 orphanMsOf（单一超龄尺）');
  ok(/const graceMs = this\.orphanMsOf\(existing\.type, !!taskIdOfJob\);/.test(schedSrc),
    'G1-13 processPending 守卫与对账同一把尺');

  // 失败即续跑：tryAutoDecomposeAtStart 之后紧接执行体，中间没有任何等待宽限的 setTimeout
  const segStart = aiSrc.indexOf('await tryAutoDecomposeAtStart(');
  const segEnd = aiSrc.indexOf('executeTask({ ...ctx', segStart);
  ok(segStart >= 0 && segEnd > segStart, 'G1-14 ai-task 处理器内先拆解、后执行（顺序未变）');
  const between = segStart >= 0 && segEnd > segStart ? aiSrc.slice(segStart, segEnd) : '';
  ok(!/setTimeout|sleep\(|等待宽限|await new Promise/.test(between),
    'G1-15 ★失败后单任务续跑无等待宽限插帧（创建→executing 不追加延迟）');
  ok(/DECOMPOSE_CHAT_TIMEOUT_MS = 30_000/.test(decSrc) && /DECOMPOSE_RETRY_TIMEOUT_MS = 40_000/.test(decSrc),
    'G1-16 task-decompose 源码字面 30s/40s 未下调');

  // ═══ G2｜慢拆解保护（假时钟注入 ≥60s 慢拆解） ═══════════════════════════════
  console.log('\n【G2】慢拆解保护：60s→92s 对账释放数 0；run 起来后 130s 仍 0');
  {
    const db = mkdb();
    addProject(db, 'p2');
    addTask(db, { id: 'T2', project: 'p2', title: '优化方案设计', description: '给这条链路出一个优化方案', ctx: { depth: 0 } });
    const { sch, inside, nowRef } = mkScheduler(db, 5_000_000);
    eq(inside.orphanGrace.get('ai-task'), AI_TASK_ORPHAN_GRACE_MS, 'G2-1 ★真注册路径把宽限装进调度器（ai-task=100s）');

    let requeued = 0; let releasedEv = 0;
    eventBus.on('job.inflight_requeued', (e) => {
      if (String((e.data as { jobId?: unknown }).jobId ?? '') === 'j2') requeued++;
    });
    eventBus.on('job.inflight_released', (e) => {
      if (String((e.data as { jobId?: unknown }).jobId ?? '') === 'j2') releasedEv++;
    });

    const payload = { taskId: 'T2', projectId: 'p2', source: 'user' };
    addRunning(db, 'j2', 'ai-task', payload);
    inside.inflight.set('T2', {
      taskId: 'T2', jobId: 'j2', type: 'ai-task', payload,
      startedAt: nowRef.now, runToken: 'tk2', requeues: 0,
    });

    nowRef.now += 60_000; // 旧全局 60s 尺正点
    eq(inside.reconcileInflight(), 0, 'G2-2 ★60s（旧宽限正点）⇒ 释放数 0（旧实现此处即释放重排）');
    nowRef.now += 8_000; // 68s：仍在 30s+40s 拆解预算内
    eq(inside.reconcileInflight(), 0, 'G2-3 ★68s（拆解重试中）⇒ 释放数 0');
    nowRef.now += 4_000; // 72s：拆解预算耗尽、executeTask 起 run 前的零头
    eq(inside.reconcileInflight(), 0, 'G2-4 ★72s（超拆解预算、余量内）⇒ 释放数 0');
    nowRef.now += 20_000; // 92s：仍在 100s 宽限内
    eq(inside.reconcileInflight(), 0, 'G2-5 92s（宽限内）⇒ 释放数 0');
    ok(inside.inflight.has('T2'), 'G2-6 在途键仍在册（等待期不被误杀）');
    eq(jobRow(db, 'j2').status, 'running', 'G2-7 作业行仍 running');
    await flushEvents(); // 事件总线订阅者是异步循环派发（有 await 即让出），先冲一遍再计
    eq(requeued, 0, 'G2-8 重排事件 0 次');
    eq(releasedEv, 0, 'G2-9 释放事件 0 次');
    eq(jobsOfTask(db, 'T2', 'ai-task'), 1, 'G2-10 同任务仍只 1 条作业行（未产生第二派发）');

    // 拆解失败后同一条派发继续 executeTask：run 起来了，再久也不释放
    const ctrl = new AbortController();
    registerTaskRun('T2', ctrl);
    nowRef.now += 38_000; // 130s（远超 100s 宽限）
    eq(inside.reconcileInflight(), 0, 'G2-11 ★run 已起（hasTaskRun）⇒ 130s 仍释放数 0');
    unregisterTaskRun('T2', ctrl);
    inside.inflight.delete('T2');
    sch.stop();
  }

  // ═══ G3｜孤儿反证：超宽限 / 未声明类型仍照旧收尸（值 1） ═══════════════════════
  console.log('\n【G3】孤儿反证：超宽限无 run 的 ai-task 孤儿仍释放（值 1）+ 未声明类型旧尺保留');
  {
    const db = mkdb();
    addProject(db, 'p3');
    addTask(db, { id: 'T3', project: 'p3', status: 'pending' });
    const { sch, inside, nowRef } = mkScheduler(db, 7_000_000);
    let requeued = 0;
    eventBus.on('job.inflight_requeued', (e) => {
      if (String((e.data as { jobId?: unknown }).jobId ?? '') === 'j3') requeued++;
    });
    const payload = { taskId: 'T3', projectId: 'p3', source: 'user' };
    addRunning(db, 'j3', 'ai-task', payload);
    inside.inflight.set('T3', {
      taskId: 'T3', jobId: 'j3', type: 'ai-task', payload,
      startedAt: nowRef.now, runToken: 'tk3', requeues: 0,
    });

    nowRef.now += AI_TASK_ORPHAN_GRACE_MS - 1_000; // 99s：宽限内
    eq(inside.reconcileInflight(), 0, 'G3-1 99s（宽限内）⇒ 不释放');
    nowRef.now += 2_000; // 101s：超宽限
    eq(inside.reconcileInflight(), 1, 'G3-2 ★101s 超宽限且无 run ⇒ 孤儿照旧释放（值 1，非无差别关闸）');
    eq(jobRow(db, 'j3').status, 'pending', 'G3-3 被放回 pending 等重跑');
    eq(jobRow(db, 'j3').error, 'inflight_orphan_reconcile', 'G3-4 带因由 inflight_orphan_reconcile');
    ok(!inside.inflight.has('T3'), 'G3-5 在途键已释放');
    await flushEvents();
    eq(requeued, 1, 'G3-6 ★重排事件 0→1');
    sch.stop();
  }
  {
    // 未声明宽限的 resume-ai-task：旧 60s 尺逐字保留（改动不外溢）
    const db = mkdb();
    addProject(db, 'p3b');
    addTask(db, { id: 'T3b', project: 'p3b', status: 'pending' });
    const sch = new TaskScheduler(db as never);
    const inside = sch as unknown as SchedInternals;
    let now = 8_000_000;
    sch.setClock(() => now);
    sch.register('resume-ai-task', async () => { /* 占位 */ });
    const payload = { taskId: 'T3b', projectId: 'p3b' };
    addRunning(db, 'j3b', 'resume-ai-task', payload);
    inside.inflight.set('T3b', {
      taskId: 'T3b', jobId: 'j3b', type: 'resume-ai-task', payload,
      startedAt: now, runToken: 'tk3b', requeues: 0,
    });
    now += 59_000;
    eq(inside.reconcileInflight(), 0, 'G3-7 resume-ai-task 59s ⇒ 不释放');
    now += 2_000;
    eq(inside.reconcileInflight(), 1, 'G3-8 ★resume-ai-task 61s ⇒ 按旧 60s 尺释放（值 1）');
    sch.stop();
  }

  // ═══ G4｜超时失败：attempts=2 + claim 释放 + 单任务继续 ═════════════════════════
  console.log('\n【G4】拆解超时失败：试两次、decompose_failed.attempts=2、claim 释放、按单任务继续');
  {
    const db = mkdb();
    addProject(db, 'p4');
    addTask(db, { id: 'T4', project: 'p4', title: '优化方案设计', description: '给这条链路出一个优化方案', ctx: { depth: 0 } });
    const origFetch = globalThis.fetch;
    let fetches = 0;
    globalThis.fetch = (async () => {
      fetches++;
      throw new Error('The operation was aborted due to timeout');
    }) as unknown as typeof fetch;
    let r = true;
    try {
      r = await tryAutoDecomposeAtStart(db as never, {
        taskId: 'T4', projectId: 'p4',
        getAnsClient: async () => ({ getOptimalModel: async () => ({ url: 'http://ans.local/v1', api_key: 'k', model_name: 'm' }) }),
      });
    } finally {
      globalThis.fetch = origFetch;
    }
    eq(r, false, 'G4-1 ★超时失败 ⇒ 返回 false（同一条派发按单任务继续，不重排）');
    eq(fetches, 2, 'G4-2 ★首试 + 一次有界重试 = 恰两次模型调用');
    const df = ctxOf(db, 'T4').decompose_failed as { attempts?: number; reason?: string; at?: string } | undefined;
    eq(df?.attempts, 2, 'G4-3 ★decompose_failed.attempts=2（结构化留痕）');
    ok(typeof df?.reason === 'string' && df.reason.includes('重试'), 'G4-4 因由含「重试」（attempts 判定同源）', String(df?.reason ?? ''));
    eq(ctxOf(db, 'T4').auto_decompose_claim, undefined, 'G4-5 ★claim 已经 finally 释放（不锁 15 分钟）');
    eq(statusOf(db, 'T4'), 'pending', 'G4-6 任务仍 pending（本次按单任务执行）');
    eq(childCount(db, 'T4'), 0, 'G4-7 未建子任务（失败不空建）');
    ok(convsOf(db, 'T4').some((c) => c.includes('未能拆解')), 'G4-8 失败留痕会话 0→1');
  }
  {
    // 反例：不可重试失败（HTTP 500）只试一次 ⇒ attempts=1
    const db = mkdb();
    addProject(db, 'p4b');
    addTask(db, { id: 'T4b', project: 'p4b', title: '优化方案设计', description: '给这条链路出一个优化方案', ctx: { depth: 0 } });
    const origFetch = globalThis.fetch;
    let fetches = 0;
    globalThis.fetch = (async () => {
      fetches++;
      return { ok: false, status: 500, json: async () => ({}) };
    }) as unknown as typeof fetch;
    let r = true;
    try {
      r = await tryAutoDecomposeAtStart(db as never, {
        taskId: 'T4b', projectId: 'p4b',
        getAnsClient: async () => ({ getOptimalModel: async () => ({ url: 'http://ans.local/v1', api_key: 'k', model_name: 'm' }) }),
      });
    } finally {
      globalThis.fetch = origFetch;
    }
    eq(r, false, 'G4-9 反例 HTTP 500 ⇒ 按单任务继续');
    eq(fetches, 1, 'G4-10 反例不可重试 ⇒ 只问一次（不冤枉重试）');
    const df = ctxOf(db, 'T4b').decompose_failed as { attempts?: number } | undefined;
    eq(df?.attempts, 1, 'G4-11 反例 attempts=1（与超时标本两侧）');
  }

  // ═══ G5｜端到端组合：慢拆解 → 超时失败 → 同一条派发单任务续跑 ═══════════════
  console.log('\n【G5】端到端：慢拆解窗口内超时失败并续跑，全程释放 0 / 重排 0 / 同任务作业行 1');
  {
    const db = mkdb();
    addProject(db, 'p5');
    addTask(db, { id: 'T5', project: 'p5', title: '优化方案设计', description: '给这条链路出一个优化方案', ctx: { depth: 0 } });
    const { sch, inside, nowRef } = mkScheduler(db, 9_000_000);
    let requeued = 0; let releasedEv = 0;
    eventBus.on('job.inflight_requeued', (e) => {
      if (String((e.data as { jobId?: unknown }).jobId ?? '') === 'j5') requeued++;
    });
    eventBus.on('job.inflight_released', (e) => {
      if (String((e.data as { jobId?: unknown }).jobId ?? '') === 'j5') releasedEv++;
    });
    const payload = { taskId: 'T5', projectId: 'p5', source: 'user' };
    addRunning(db, 'j5', 'ai-task', payload);
    inside.inflight.set('T5', {
      taskId: 'T5', jobId: 'j5', type: 'ai-task', payload,
      startedAt: nowRef.now, runToken: 'tk5', requeues: 0,
    });

    nowRef.now += 65_000; // 慢拆解：假时钟走到 65s（已超旧 60s 尺）
    eq(inside.reconcileInflight(), 0, 'G5-1 ★慢拆解 65s 对账释放数 0');
    ok(inside.inflight.has('T5'), 'G5-2 在途键仍在册');

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error('The operation was aborted due to timeout'); }) as unknown as typeof fetch;
    let r = true;
    try {
      r = await tryAutoDecomposeAtStart(db as never, {
        taskId: 'T5', projectId: 'p5',
        getAnsClient: async () => ({ getOptimalModel: async () => ({ url: 'http://ans.local/v1', api_key: 'k', model_name: 'm' }) }),
      });
    } finally {
      globalThis.fetch = origFetch;
    }
    eq(r, false, 'G5-3 拆解超时失败 ⇒ 按单任务继续');
    const df = ctxOf(db, 'T5').decompose_failed as { attempts?: number } | undefined;
    eq(df?.attempts, 2, 'G5-4 decompose_failed.attempts=2');
    eq(ctxOf(db, 'T5').auto_decompose_claim, undefined, 'G5-5 claim 已释放');

    // 同一条派发立刻起 run（此刻 = nowRef.now，无任何等待宽限追加）
    const ctrl = new AbortController();
    registerTaskRun('T5', ctrl);
    eq(inside.reconcileInflight(), 0, 'G5-6 run 已起后再对账 ⇒ 释放数 0');
    nowRef.now += 60_000;
    eq(inside.reconcileInflight(), 0, 'G5-7 执行中（跨旧 60s 尺）⇒ 释放数 0');

    unregisterTaskRun('T5', ctrl);
    inside.inflight.delete('T5'); // 处理器收尾（真实路径为 finally 的 releaseInflightToken）
    await flushEvents();
    eq(requeued, 0, 'G5-8 ★全程重排事件 0 次');
    eq(releasedEv, 0, 'G5-9 ★全程释放事件 0 次');
    eq(inside.pending.size, 0, 'G5-10 未产生重复待办条目');
    eq(jobsOfTask(db, 'T5', 'ai-task'), 1, 'G5-11 ★同任务恰 1 条作业行（无同任务双派发）');
    eq(childCount(db, 'T5'), 0, 'G5-12 未建子任务');
    sch.stop();
  }

  console.log(`\n[rr_zx_20261216_4_s2] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
