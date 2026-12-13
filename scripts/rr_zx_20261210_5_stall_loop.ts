/**
 * zx_20261210_5 复跑 —— 「断环 · 收尾 · 可诊」执行体卡死修复轮。
 *
 * 真标本：任务 b25f02bb（分析A股智能投顾代码）2026-12-10 实跑——
 *   第 19 步模型调用挂起 → 看门狗 idle≈189s 中止 → `abort_not_observed` 判孤儿并暂停
 *   （`ai_sdk_unavailable`）→ 9s 后 `inflight_orphan_reconcile` 把它重排 → 自动重启 → 循环。
 *
 * 三组判据（全部真源直 import、假时钟/假 fetch，不依赖真实墙钟与网络）：
 *   X-1 断环：任务 `paused`/`completed` ⇒ 孤儿在途键**不重排**（作业如实 done，带因由）；
 *        任务 `executing` ⇒ 照旧重排（两只标本，防止把合法恢复一并掐死）。
 *   X-2 收尾：自定义 fetch 的 body 在「吐一帧后永不结束」时，abort ⇒ 流在短时限内收束
 *        （`reader.cancel` 0→1 正面断言）；不 abort ⇒ 流确实挂住（反证）。
 *   X-3 可诊：`watchdogSnapshot` 两只标本——首包未到 ⇒ `awaitingFirstToken=true/阈值360000`；
 *        首包已到 ⇒ `awaitingFirstToken=false/阈值180000`，且字段如实。
 *
 * 纪律（承 auto-memory）：
 *   G-1 真源直 import（改签名即编译期红）；
 *   G-2 两只标本（该动的动了 / 不该动的没动）；
 *   G-4 计数器断言必有 0→1 正面；
 *   G-6 无轮次字面量（轮次由 `path.basename(__filename)` 派生，只做方向性比较）；
 *   ⚠ 判据文案不得含失败字形（全量汇总按字形计失败数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines, buildNotOlderThan } from './lib/rr-pins.js';
import { TaskScheduler } from '../apps/worker-ant-desktop/src/main/core/task-scheduler.js';
import { createReasoningAwareFetch, backfillReasoningContent } from '../apps/worker-ant-desktop/src/main/core/ai-reasoning.js';
import {
  DEFAULT_WATCHDOG,
  createWatchdogState,
  noteModelCallStart,
  noteFirstToken,
  watchdogSnapshot,
} from '../apps/worker-ant-desktop/src/main/core/exec-watchdog.js';

type AnyDb = import('better-sqlite3').Database;

let pass = 0; let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
/** G-6：轮次由**载体自身**派生。 */
const SELF_ROUND = /^(zx_\d{8}(?:_\d+)?)/.exec(path.basename(__filename).replace(/^rr_/, '').replace(/\.ts$/, ''))?.[1] ?? '';
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string) => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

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

type SchedInternals = {
  pending: Map<string, { type: string; payload: Record<string, unknown>; jobId?: string }>;
  inflight: Map<string, { taskId: string; jobId?: string; startedAt: number; runToken: string; requeues: number }>;
  processPending(): Promise<void>;
  reconcileInflight(): number;
};

const jobRow = (db: AnyDb, id: string): { status: string; error: string | null } =>
  db.prepare('SELECT status, error FROM wa_jobs WHERE id = ?').get(id) as { status: string; error: string | null };

const tick = () => new Promise<void>((r) => setTimeout(r, 10));

/** 起一条「永不返回」的 resume 作业，制造一条无真实 run 的在途键。 */
function armOrphanInflight(db: AnyDb, taskId: string, jobId: string, sch: TaskScheduler, clock: () => number): void {
  const inside = sch as unknown as SchedInternals;
  sch.setClock(clock);
  sch.register('resume-ai-task', async () => { await new Promise<void>(() => { /* 永挂，模拟模型调用挂起 */ }); });
  const payload = { taskId, projectId: 'p' };
  db.prepare("INSERT INTO wa_jobs (id, type, payload, status) VALUES (?, 'resume-ai-task', ?, 'pending')").run(jobId, JSON.stringify(payload));
  inside.pending.set(taskId, { type: 'resume-ai-task', payload, jobId });
  void inside.processPending();
}

async function main(): Promise<void> {
  // ═══ K｜构建钉 ═══════════════════════════════════════════════════════════
  console.log(`\n【K】构建钉（${SELF_ROUND}）`);
  checkBuildPins(ok, { distDir: path.join(A, 'dist') });
  const src = fs.readFileSync(path.join(root, `${A}/src/main/core/agent-executor.ts`), 'utf-8');
  const tag = /build:\s*'(zx_[0-9_]+)'/.exec(stripKeepingLines(src).join('\n'))?.[1] ?? '';
  ok(!!tag && buildNotOlderThan(tag, SELF_ROUND), '当前 build 快照不早于本脚本轮次（方向性比较）', `${tag} vs ${SELF_ROUND}`);

  // ═══ X-1｜断环：暂停/终态不被重排 ═══════════════════════════════════════
  console.log('\n【X-1】孤儿在途键按任务状态定去留（断「暂停→重排→重启」环）');
  {
    const db = mkdb();
    const sch = new TaskScheduler(db as never);
    const inside = sch as unknown as SchedInternals;
    let now = 9_000_000;
    db.prepare("INSERT INTO wa_tasks (id, title, status) VALUES ('TP', 't', 'paused')").run();
    armOrphanInflight(db, 'TP', 'p1', sch, () => now);
    await tick();
    ok(inside.inflight.has('TP'), 'X-1a 在途键已登记（前提成立）');
    now += 3_600_000; // 远超宽限
    const rel = inside.reconcileInflight();
    eq(rel, 1, 'X-1b ★超限的对账处理了该键（计数 0→1 正面）');
    eq(jobRow(db, 'p1').status, 'done', 'X-1c ★暂停任务的孤儿作业**如实收尾为 done**（不再放回 pending）');
    eq(jobRow(db, 'p1').error, 'skip_requeue_task_not_running', 'X-1d 收尾带因由可查');
    const st = (db.prepare("SELECT status FROM wa_tasks WHERE id='TP'").get() as { status: string }).status;
    eq(st, 'paused', 'X-1e ★任务仍是 paused（没被重排拉起）');
    ok(!inside.pending.has('TP'), 'X-1f 内存队列未塞回同键（不会下一秒又被取起来）');
    sch.stop();
  }
  {
    // 终态标本：completed 同样不重排
    const db = mkdb();
    const sch = new TaskScheduler(db as never);
    const inside = sch as unknown as SchedInternals;
    let now = 9_500_000;
    db.prepare("INSERT INTO wa_tasks (id, title, status) VALUES ('TC', 't', 'completed')").run();
    armOrphanInflight(db, 'TC', 'p2', sch, () => now);
    await tick();
    now += 3_600_000;
    inside.reconcileInflight();
    eq(jobRow(db, 'p2').status, 'done', 'X-1g 终态任务同样不重排（如实收尾）');
    sch.stop();
  }
  {
    // 反证标本：executing 照旧重排（合法恢复不得被掐死）
    const db = mkdb();
    const sch = new TaskScheduler(db as never);
    const inside = sch as unknown as SchedInternals;
    let now = 10_000_000;
    db.prepare("INSERT INTO wa_tasks (id, title, status) VALUES ('TE', 't', 'executing')").run();
    armOrphanInflight(db, 'TE', 'p3', sch, () => now);
    await tick();
    now += 3_600_000;
    const rel = inside.reconcileInflight();
    eq(rel, 1, 'X-1h 处理计数仍为 1');
    eq(jobRow(db, 'p3').status, 'pending', 'X-1i ★执行态任务的孤儿作业仍被重排（放回 pending）');
    eq(jobRow(db, 'p3').error, 'inflight_orphan_reconcile', 'X-1j 因由仍是既有的重排因由');
    sch.stop();
  }

  // ═══ X-2｜收尾：abort 传到 body ═════════════════════════════════════════
  console.log('\n【X-2】body「吐一帧后不动」时 abort ⇒ 流收束（不再永挂）');
  {
    let upstreamCancels = 0;
    const enc = new TextEncoder();
    const hangingBody = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"h"}}]}\n\n')); /* 之后永不 close */ },
      cancel() { upstreamCancels++; },
    });
    const mockFetch = (async () => new Response(hangingBody, { status: 200 })) as unknown as typeof fetch;
    const ac = new AbortController();
    const wrapped = createReasoningAwareFetch({ baseFetch: mockFetch });
    const resp = await wrapped('http://example.test/v1/chat/completions', {
      method: 'POST', body: JSON.stringify({ model: 'm' }), signal: ac.signal,
    });
    const rd = resp.body!.getReader();
    const first = await rd.read();
    ok(!first.done && first.value!.length > 0, 'X-2a 首帧可达（连通后的正常数据）');
    const startedCancel = upstreamCancels;
    ac.abort();
    const raced = await Promise.race([
      rd.read().then((r) => (r.done ? 'done' : 'more')),
      new Promise<string>((r) => setTimeout(() => r('timeout'), 800)),
    ]);
    eq(raced, 'done', 'X-2b ★abort 后下游读在 800ms 内收束为 done（旧实现在此永挂）');
    ok(upstreamCancels > startedCancel, 'X-2c ★底层 body 的 cancel 0→1（abort 真传到了 reader）');
  }
  {
    // 反证标本：不 abort ⇒ 确实挂住（证明上面的收束来自 abort，而非 mock 自己结束）
    const enc = new TextEncoder();
    const hookBody = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(enc.encode('data: {}\n\n')); /* 永不 close */ },
    });
    const mockFetch = (async () => new Response(hookBody, { status: 200 })) as unknown as typeof fetch;
    const wrapped = createReasoningAwareFetch({ baseFetch: mockFetch });
    const resp = await wrapped('http://example.test/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'm' }) });
    const rd = resp.body!.getReader();
    await rd.read();
    const raced = await Promise.race([
      rd.read().then((r) => (r.done ? 'done' : 'more')),
      new Promise<string>((r) => setTimeout(() => r('timeout'), 300)),
    ]);
    eq(raced, 'timeout', 'X-2d 反证：不 abort 则第二帧确实不来（挂住），收束来自 abort');
  }

  // ═══ X-3｜可诊：看门狗快照 ══════════════════════════════════════════════
  console.log('\n【X-3】watchdogSnapshot：分清「首包未到」与「首包后流停」');
  {
    const s = createWatchdogState(1_000);
    noteModelCallStart(s, 2_000);
    const snap = watchdogSnapshot(s, 182_000, DEFAULT_WATCHDOG);
    ok(snap.awaitingFirstToken === true, 'X-3a 首包未到 ⇒ awaitingFirstToken=true');
    eq(snap.chosenThresholdMs, DEFAULT_WATCHDOG.firstTokenMs, 'X-3b 阈值取首包宽限（360000）');
    eq(snap.sinceModelCallStartMs, 180_000, 'X-3c 距模型调用开始如实');
    eq(snap.sinceFirstTokenMs, null, 'X-3d 未收到首包 ⇒ sinceFirstTokenMs=null（不补 0）');

    noteFirstToken(s, 3_000);
    const snap2 = watchdogSnapshot(s, 183_000, DEFAULT_WATCHDOG);
    ok(snap2.awaitingFirstToken === false, 'X-3e 首包已到 ⇒ awaitingFirstToken=false');
    eq(snap2.chosenThresholdMs, DEFAULT_WATCHDOG.idleMs, 'X-3f 阈值回落 idle（180000）');
    eq(snap2.sinceFirstTokenMs, 180_000, 'X-3g 首包后已静默如实（首包后流停即可看到这一档）');
  }

  // ═══ X-5｜回填一致性闸门（zx_20261210_6：补不全就一条都不补） ═══════════════
  console.log('\n【X-5】reasoning_content 回填：一致才补，补不全一条都不补（杜绝部分注入 400）');
  {
    // 混合/续跑标本：4 条 assistant，仅 1 回合（turns.length≠asst.length）⇒ 一律不回填。
    const body = {
      messages: [
        { role: 'system', content: 'S' },
        { role: 'user', content: 'U' },
        { role: 'assistant', content: 'old1' },
        { role: 'tool', content: 'r1' },
        { role: 'assistant', content: 'old2', tool_calls: [{ id: 'a' }] },
        { role: 'tool', content: 'r2' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b' }] }, // 本轮新消息（最后）
      ],
    } as { messages: Array<Record<string, unknown>> };
    const changed = backfillReasoningContent(body, [{ text: '', reasoning: 'NEW' }]);
    ok(changed === false, 'X-5a ★混合/续跑（回合数≠assistant 数）⇒ 完全不回填（返回 false）');
    eq(body.messages[2]!.reasoning_content, undefined, 'X-5b 历史 assistant 不被写入');
    eq(body.messages[4]!.reasoning_content, undefined, 'X-5c 历史 tool-call assistant 也不被写');
    eq(body.messages[6]!.reasoning_content, undefined, 'X-5d ★本轮最后一条也**不**被写（旧"尾部对齐"会错填 1 条 ⇒ 部分 round-trip ⇒ 400）');

    // 纯单模标本：asst==turns（如首次之后的逐步请求）⇒ 完整按序回填。
    const b2 = {
      messages: [
        { role: 'user', content: 'U' },
        { role: 'assistant', content: 'A1', tool_calls: [{ id: 't' }] },
        { role: 'tool', content: 'R1' },
        { role: 'assistant', content: 'A2' },
      ],
    } as { messages: Array<Record<string, unknown>> };
    const changed2 = backfillReasoningContent(b2, [{ text: 'A1', reasoning: 'T1' }, { text: 'A2', reasoning: 'T2' }]);
    ok(changed2 === true, 'X-5e 纯单模（回合数==assistant 数）⇒ 回填命中');
    eq(b2.messages[1]!.reasoning_content, 'T1', 'X-5f 第 1 回合落第 1 条 assistant');
    eq(b2.messages[3]!.reasoning_content, 'T2', 'X-5g 第 2 回合落第 2 条 assistant');

    // 探针形状标本：19 条 assistant、turns=1（复刻 b25f02bb 400 前形状）⇒ 一条都不写。
    const msgs: Array<Record<string, unknown>> = [{ role: 'system', content: 'S' }];
    for (let i = 0; i < 19; i++) msgs.push({ role: 'assistant', content: '', tool_calls: [{ id: `t${i}` }] });
    backfillReasoningContent({ messages: msgs }, [{ text: '', reasoning: 'R' }]);
    const written = msgs.filter((m) => m.reasoning_content !== undefined).length;
    eq(written, 0, 'X-5h ★19 条 assistant + 1 回合 ⇒ 0 条被写（复刻曾 400 的形状：不制造部分 round-trip）');
  }

  // ═══ X-4｜接线在册 ══════════════════════════════════════════════════════
  console.log('\n【X-4】三处改动真被接线');
  {
    const sched = CODE(`${A}/src/main/core/task-scheduler.ts`);
    ok(/taskNotRunnable\(e\.taskId\)/.test(sched) && /skip_requeue_task_not_running/.test(sched),
      'X-4a 对账在册：暂停/终态走「不重排」分支');
    const reasoning = CODE(`${A}/src/main/core/ai-reasoning.ts`);
    ok(/addEventListener\('abort',\s*cancelReader/.test(reasoning) && /reader\.cancel\(\)/.test(reasoning),
      'X-4b 收尾在册：signal.abort 接到 reader.cancel');
    ok(/if \(turns\.length !== asst\.length\) return false/.test(reasoning),
      'X-4b2 一致性闸门在册（zx_20261210_6：补不全一条都不补）');
    const watchdog = CODE(`${A}/src/main/core/exec-watchdog.ts`);
    ok(/export function watchdogSnapshot/.test(watchdog), 'X-4c 快照在册：watchdogSnapshot 已导出');
    const exec = CODE(`${A}/src/main/core/agent-executor.ts`);
    ok(/noteWatchdogAbort\(wdLocal/.test(exec) && /\.\.\.wdSnap/.test(exec),
      'X-4d 中止事件已并入快照（可事后判因）');
    ok(/export function noteWatchdogAbort/.test(watchdog),
      'X-4e 记账+快照助手已导出（执行体净增 0 行，过 R-75a 棘轮）');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e: unknown) => { console.error(e); process.exit(1); });
