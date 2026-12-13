/**
 * zx_20261208_1 缺陷 D2 受控回归：人工「标记完成」必须**同时落 `task.completed`**。
 *
 * 病根：`task:updateStatus`（GUI 人工「标记完成」）此前只发 `task.status_changed`、**不发 `task.completed`**。
 *   · 触发架构不变量 `task-completion-audit`（已完成任务必须有 `task.completed`）；
 *   · 下游 `notification-core` / `task-followup` 只按 `task.completed` 消费 ⇒ 人工完成对它们不存在。
 *
 * 治法：在 `ipc/project.ipc.ts` 的 completed 分支，`status_changed` 之后补发一次同形状 `task.completed`
 *   （`buildTaskOutcome` + `readAcceptanceCheck`，与工具路 `update_task_status` / finalize / run_close 同一构造器），
 *   发前用 `hasCompletionEvent` 查一次、已有则跳过（幂等，免与引擎出口/重复点击重复写）。
 *
 * 本套件守四件事：
 *   A 源码形状：completed 分支补发 `task.completed`，且带 `buildTaskOutcome`/`readAcceptanceCheck`/幂等查询；
 *   B 端到端（可跑的真机制）：eventBus.emit('task.completed', …) 真落 `wa_event_log`，载荷带 taskId/task_id/projectId；
 *   C 幂等：`hasCompletionEvent` 门第二次不放行，事件条数恒为 1；
 *   D 不变量：人工完成的 completed 任务违规为 0；缺事件的存量例经 `repairInvariant` **真回填**后归零。
 *
 * 为什么「人工完成写口」不做整段端到端：`task:updateStatus` 在 `ipc/project.ipc.ts` 里，模块顶层 `import electron`，
 *   rr 进程无 Electron 运行时 ⇒ 不可 import 该 handler。故本套件把该路径**拆成可测的两跳**：
 *   ① 源码形状（补发语句在册、同形、幂等）；② 真发射机制（eventBus+EventStore 落库）与不变量/回填真跑。
 *   整跳端到端留给桌面重启后由人复核（真库 5 例由运维看板「补全完成事件」清）。
 *
 * 纪律：断言文案不含失败字形；真实现/真文件；夹具按生产初始化顺序（先 initDatabase，再插数据行）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';

// rr 一律走 node:sqlite（与是否开着 dev 桌面解耦）；须在 initDatabase 调用前设好。
process.env.WA_DB_DRIVER = 'node-sqlite';

import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { eventBus } from '../apps/worker-ant-desktop/src/main/core/event-bus.js';
import { EventStore } from '../apps/worker-ant-desktop/src/main/core/event-store.js';
import { buildTaskOutcome, hasCompletionEvent } from '../apps/worker-ant-desktop/src/main/core/task-outcome.js';
import { readAcceptanceCheck } from '../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js';
import { runAllInvariants, repairInvariant } from '../apps/worker-ant-desktop/src/main/core/architectural-invariants.js';
import { stripKeepingLines } from './lib/rr-pins.js';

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
const READ = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261208-1-fix-d2-'));
let dbSeq = 0;
function mkdb(): Database.Database {
  const db = initDatabase(path.join(tmpRoot, `db-${++dbSeq}`));
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p', 'P', ?)").run(tmpRoot);
  return db;
}
function addTask(db: Database.Database, id: string, status = 'completed'): void {
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, aggregate_version) VALUES (?, 'p', 't', ?, 0)").run(id, status);
}
function completedEventCount(db: Database.Database, id: string): number {
  return (db.prepare("SELECT COUNT(*) AS c FROM wa_event_log WHERE aggregate_id = ? AND event_type = 'task.completed'").get(id) as { c: number }).c;
}

/**
 * 与 `project.ipc.ts` completed 分支**同一语句形状**的模拟：发前查一次、已有则跳过。
 * （生产里这段位于 `status_changed` emit 之后；此处只复刻"发/不发"这一跳。）
 */
async function emitManualCompletion(db: Database.Database, id: string, projectId: string): Promise<boolean> {
  if (hasCompletionEvent(db, id)) return false;
  await eventBus.emit('task.completed', {
    taskId: id,
    task_id: id,
    projectId,
    ...buildTaskOutcome(db, id),
    acceptance: readAcceptanceCheck(db, id) ?? undefined,
  });
  return true;
}

async function main(): Promise<void> {
  console.log('\n=== A 源码形状：completed 分支补发 task.completed（同形 + 幂等） ===');
  {
    const code = stripKeepingLines(READ('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts')).join('\n');
    const iStatusChanged = code.indexOf("eventBus.emit('task.status_changed'");
    const iCompleted = code.indexOf("eventBus.emit('task.completed'");
    ok(iStatusChanged >= 0 && iCompleted >= 0, 'A1 project.ipc.ts 同时发 status_changed 与 task.completed');
    ok(iStatusChanged >= 0 && iCompleted > iStatusChanged, 'A2 task.completed 补发在 status_changed 之后（同一次置完成的收尾）');
    // 补发语句块：从 emit 往前 400 字符内应见幂等判据与 completed 限定。
    const around = code.slice(Math.max(0, iCompleted - 400), iCompleted + 400);
    ok(/status === 'completed'/.test(around), 'A3 补发语句限定在 completed 状态');
    ok(/!hasCompletionEvent\(db, id\)/.test(around), 'A4 发前用 hasCompletionEvent 查一次（幂等门）');
    ok(/buildTaskOutcome\(db, id\)/.test(around), 'A5 载荷带 buildTaskOutcome（与工具/finalize 出口同一构造器）');
    ok(/readAcceptanceCheck\(db, id\)/.test(around), 'A6 载荷带 readAcceptanceCheck（与 update_task_status 同形）');
    // 反证：不得出现第二个手写的"直接 INSERT task.completed"（形状必须走构造器/事件总线）。
    ok(!/INSERT INTO wa_event_log[^;]{0,200}task\.completed/.test(code), 'A7 不在 handler 里手写 INSERT task.completed');

    // 存量 5 例回填能力：repair 分支真 INSERT task.completed（不是只 WARN）。
    const inv = stripKeepingLines(READ('apps/worker-ant-desktop/src/main/core/architectural-invariants.ts')).join('\n');
    ok(/task\.completed/.test(inv) && /INSERT INTO wa_event_log/.test(inv), 'A8 不变量 repair 分支真写 wa_event_log');
  }

  console.log('\n=== B 端到端（真机制）：eventBus + EventStore 落 task.completed ===');
  const db = mkdb();
  eventBus.setEventStore(new EventStore(db as never));
  {
    const id = crypto.randomUUID();
    addTask(db, id);
    ok(hasCompletionEvent(db, id) === false, 'B1 发前无 task.completed（0→1 的起点）');
    const emitted = await emitManualCompletion(db, id, 'p');
    ok(emitted === true, 'B2 首次判定放行并发射');
    eq(completedEventCount(db, id), 1, 'B3 事件表恰落 1 条 task.completed（值从 0 变 1）');
    ok(hasCompletionEvent(db, id) === true, 'B4 hasCompletionEvent 现为 true');
    const row = db.prepare("SELECT payload, aggregate_id FROM wa_event_log WHERE aggregate_id = ? AND event_type = 'task.completed' ORDER BY id DESC LIMIT 1").get(id) as { payload: string; aggregate_id: string };
    const payload = JSON.parse(row.payload) as Record<string, unknown>;
    eq(row.aggregate_id, id, 'B5 aggregate_id 即任务 id（不变量按 aggregate_id 判）');
    eq(payload.taskId, id, 'B6 载荷 taskId 与任务一致');
    eq(payload.task_id, id, 'B7 载荷 task_id 与任务一致（双键同形）');
    eq(payload.projectId, 'p', 'B8 载荷带 projectId');
    ok('quality' in payload && 'deliverables' in payload, 'B9 载荷带「果」（quality/deliverables 来自 buildTaskOutcome）');
  }

  console.log('\n=== C 幂等：重复触发不写第二条 ===');
  {
    const id = crypto.randomUUID();
    addTask(db, id);
    await emitManualCompletion(db, id, 'p');
    await emitManualCompletion(db, id, 'p');
    ok(hasCompletionEvent(db, id) === true, 'C1 事件仍在');
    eq(completedEventCount(db, id), 1, 'C2 第二次被幂等门挡下（条数仍为 1）');
  }

  console.log('\n=== D 不变量：人工完成违规为 0；存量例 repair 真回填 ===');
  {
    const done = crypto.randomUUID();
    addTask(db, done);
    await emitManualCompletion(db, done, 'p');
    const inv = () => runAllInvariants(db).find((r) => r.name === 'task-completion-audit')!;
    const afterManual = inv();
    const refIds = afterManual.violations.map((v) => v.refId);
    ok(!refIds.includes(done), 'D1 人工完成（有 task.completed）不计违规');
    ok(afterManual.passed === true, 'D2 当前库 completion-audit 全过（违规 0）');

    // 存量 5 例的形状：completed 但缺 task.completed（此处造 2 例）。
    const legacy = [crypto.randomUUID(), crypto.randomUUID()];
    for (const id of legacy) addTask(db, id);
    const before = inv();
    eq(before.violations.map((v) => v.refId).sort(), [...legacy].sort(), 'D3 缺事件的存量例被判违规（2 例）');

    const r = repairInvariant(db, 'task-completion-audit');
    eq(r.repaired, 2, 'D4 repair 真回填 2 条（不是只 WARN）');
    ok(inv().passed === true, 'D5 回填后 completion-audit 归零');
    for (const id of legacy) ok(hasCompletionEvent(db, id) === true, `D6 存量例 ${id.slice(0, 8)} 现具备 task.completed`);
    const meta = db.prepare("SELECT metadata FROM wa_event_log WHERE aggregate_id = ? AND event_type = 'task.completed' ORDER BY id DESC LIMIT 1").get(legacy[0]!) as { metadata: string };
    ok(meta.metadata.includes('audit-backfill'), 'D7 回填事件带 audit-backfill 标记（可溯源）');
    const once = repairInvariant(db, 'task-completion-audit');
    eq(once.repaired, 0, 'D8 再修一次无可回填（repair 幂等）');
  }

  db.close();
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error('D2 回归异常：', (err as Error)?.stack ?? err);
  process.exit(1);
});
