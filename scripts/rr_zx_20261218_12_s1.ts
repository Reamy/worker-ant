/**
 * rr_zx_20261218_12_s1 —— 里程碑 S1「任务记忆回执：收口那一刻问一句」的受控回归。
 *
 * 依据：`plans/improve/zx_20261218_12.md` §4（S1）。守五件事：
 *   A 单一读口 `listTaskInjectedMemories`：3 条 source='memory' 注入（est_tokens 不等）+
 *     对应 `wa_memories` ⇒ 按 est_tokens 降序返回 Top N、excerpt ≤60 字、total=3（全量）、
 *     source 非 memory 不计、limit 生效、不改库（前后快照逐行相同）；
 *   B 既有回执语义不动：提交一次「误导了」⇒ `wa_memory_feedback` 增 1 行（verdict=misled）
 *     且 `memoryFeedbackStats` 计数 +1；词表外 verdict ⇒ 拒且不落库；常量（两值词表 / 24h / 3 次）未改；
 *   C 回执姿态纯判据：completed/failed ⇒ true；run_in_progress/running/executing/paused/pending/
 *     空/未定义 ⇒ false（不打扰）；无注入记录 ⇒ items=[]、total=0 且界面文案含「本任务未注入记忆」；
 *   D 旧库缺表：无 `wa_context_injections` / `wa_memories` 表 ⇒ `readable:false` 不抛、不显示 0 条；
 *   E IM 收口通知：completed 正文含「本次注入记忆 3 条」且不含按钮文案；readable:false ⇒ 不出现该句；
 *   S 静态接线：卡片仍调既有 `memory:feedback` 且只用 helped/misled 两键（无第三词表）、
 *     `listTaskInjectedMemories` 被 IPC 与组件（纯判据）引用、`task-notice.ts` 引用该读口
 *     （不是 notification-service.ts）。
 *
 * 纪律：真源直 import（改签名即编译期红）；不删旧断言；断言文案不含通过/失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  listTaskInjectedMemories,
  isTaskMemoryReceiptStatus,
  INJECTED_MEMORY_EXCERPT_MAX,
} from '../apps/worker-ant-desktop/src/main/core/memory-injection-stats.js';
import {
  MEMORY_FEEDBACK_VERDICTS, FEEDBACK_COOLDOWN_HOURS, FEEDBACK_GATE_STREAK,
  recordMemoryFeedback, memoryFeedbackStats,
} from '../apps/worker-ant-desktop/src/main/core/memory-feedback.js';
import { buildTaskNotice } from '../apps/worker-ant-desktop/src/main/core/task-notice.js';
import { isTaskMemoryReceiptStatus as pureReceiptStatus } from '../apps/worker-ant-desktop/src/main/core/memory-receipt.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const code = (rel: string): string => stripKeepingLines(read(rel)).join('\n');

/** 内联最小库：只建本里程碑用到的 4 张表（+ wa_tasks 供 task-notice）。 */
function newDb(opts: { withInjectionTables?: boolean } = {}): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT, parent_task_id TEXT,
      title TEXT, status TEXT, context_json TEXT
    );
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
  `);
  if (opts.withInjectionTables !== false) {
    db.exec(`
      CREATE TABLE wa_context_injections (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL, source TEXT NOT NULL, ref_id TEXT NOT NULL,
        chars INTEGER NOT NULL DEFAULT 0, est_tokens INTEGER NOT NULL DEFAULT 0,
        outcome TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE UNIQUE INDEX idx_wa_context_injections_key ON wa_context_injections(task_id, source, ref_id);
      CREATE TABLE wa_memories (
        id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, content TEXT NOT NULL,
        memory_type TEXT DEFAULT 'episodic', importance REAL DEFAULT 0.5, reasoning TEXT DEFAULT '',
        source TEXT DEFAULT 'agent_execution', user_id TEXT DEFAULT '', valence TEXT DEFAULT 'neutral',
        context_json TEXT DEFAULT '{}', is_exemplar INTEGER DEFAULT 0, exemplar_type TEXT,
        exemplar_context TEXT, updated_at TEXT, created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE wa_memory_feedback (
        id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, task_id TEXT NOT NULL,
        verdict TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE wa_event_log (
        id TEXT PRIMARY KEY, aggregate_id TEXT, event_type TEXT, payload TEXT
      );
    `);
  }
  return db;
}

/** 造 3 条 memory 注入（est_tokens 不等）+ 1 条非 memory 行 + 对应 wa_memories。 */
function seedInjections(db: DatabaseSync): void {
  const insMem = db.prepare('INSERT INTO wa_memories (id, project_id, task_id, content) VALUES (?, ?, ?, ?)');
  insMem.run('m-a', 'p1', 't1', '短记忆：任务收口时确认下一步。');
  insMem.run('m-b', 'p1', 't1', `长记忆：${'这是一段用于验证正文截断口径的较长记忆正文内容，'.repeat(8)}结尾`);
  insMem.run('m-c', 'p1', 't1', '中等长度记忆：偏好用两键回执表达有没有用。');
  const insInj = db.prepare(
    'INSERT INTO wa_context_injections (id, task_id, source, ref_id, chars, est_tokens, outcome) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  insInj.run('i-1', 't1', 'memory', 'm-a', 14, 10, 'pending');
  insInj.run('i-2', 't1', 'memory', 'm-b', 200, 90, 'pending');
  insInj.run('i-3', 't1', 'memory', 'm-c', 22, 50, 'pending');
  // 非 memory 来源：不应进「本次注入记忆」（只看 source='memory'）。
  insInj.run('i-4', 't1', 'knowledge', 'sec-1', 88, 120, 'pending');
  db.prepare(
    "INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES ('t1', 'p1', '记忆回执任务', 'completed', '{}')",
  ).run();
}

// ── A 单一读口：降序 / 截断 / total / 只读 ────────────────────────────────────
function sectionA(): void {
  console.log('\n【A】listTaskInjectedMemories：Top N 降序 + 截断 + total + 只读');
  const db = newDb();
  seedInjections(db);
  const before = JSON.stringify(db.prepare('SELECT * FROM wa_context_injections ORDER BY id').all());

  const r = listTaskInjectedMemories(db as never, 't1');
  ok(r.readable === true, 'A1 正常库 readable=true');
  eq(r.items.map((i) => i.memoryId), ['m-b', 'm-c', 'm-a'], 'A2 est_tokens 降序（90 → 50 → 10）且非 memory 行不计');
  eq(r.total, 3, 'A3 total=3（全量注入条数，非只 Top N）');
  ok(r.items.every((i) => i.excerpt.length <= INJECTED_MEMORY_EXCERPT_MAX), 'A4 每条 excerpt ≤60 字',
    r.items.map((i) => i.excerpt.length).join('/'));
  ok(r.items[0]!.excerpt.endsWith('…') && r.items[0]!.excerpt.length === 60, 'A5 超长正文截到 60 字并带省略号',
    r.items[0]!.excerpt);
  eq(r.items.map((i) => i.estTokens), [90, 50, 10], 'A6 estTokens 原样带出');

  const top2 = listTaskInjectedMemories(db as never, 't1', 2);
  eq(top2.items.map((i) => i.memoryId), ['m-b', 'm-c'], 'A7 limit=2 只取 Top 2');
  eq(top2.total, 3, 'A8 limit 不改 total（仍为全量 3）');

  const none = listTaskInjectedMemories(db as never, 'no-such-task');
  eq(none, { readable: true, total: 0, items: [] }, 'A9 无注入记录 ⇒ items=[]、total=0（真 0）');

  const after = JSON.stringify(db.prepare('SELECT * FROM wa_context_injections ORDER BY id').all());
  ok(before === after, 'A10 只读：调用前后注入账逐行相同（不改库）');
  ok(Number((db.prepare('SELECT COUNT(*) AS c FROM wa_context_injections').get() as { c: number }).c) === 4,
    'A11 注入行数仍为 4（未被写口碰）');
  db.close();
}

// ── B 既有回执语义不动 ───────────────────────────────────────────────────────
function sectionB(): void {
  console.log('\n【B】既有回执语义不动：两键词表 / 落库 / 拒词表外 / 常量未改');
  const db = newDb();
  seedInjections(db);
  const before = memoryFeedbackStats(db as never, { taskId: 't1' });
  eq(before.total, 0, 'B1 初始回执计数 0');

  const r = recordMemoryFeedback(db as never, { memoryId: 'm-b', taskId: 't1', verdict: 'misled' });
  ok(r.ok === true, 'B2 提交「误导了」成功落库', JSON.stringify(r));
  const rows = db.prepare('SELECT memory_id, task_id, verdict FROM wa_memory_feedback').all() as
    Array<{ memory_id: string; task_id: string; verdict: string }>;
  eq(rows, [{ memory_id: 'm-b', task_id: 't1', verdict: 'misled' }], 'B3 wa_memory_feedback 增 1 行（verdict=misled）');
  const after = memoryFeedbackStats(db as never, { taskId: 't1' });
  eq(after, { total: 1, helped: 0, misled: 1 }, 'B4 memoryFeedbackStats 计数 +1（total/misled 各 +1）');

  const bad = recordMemoryFeedback(db as never, { memoryId: 'm-b', taskId: 't1', verdict: 'neutral' });
  ok(bad.ok === false && bad.code === 'BAD_REQUEST', 'B5 词表外 verdict ⇒ 拒且返回 BAD_REQUEST', JSON.stringify(bad));
  eq(Number((db.prepare('SELECT COUNT(*) AS c FROM wa_memory_feedback').get() as { c: number }).c), 1,
    'B6 拒后不落库（表内仍 1 行）');

  eq([...MEMORY_FEEDBACK_VERDICTS], ['helped', 'misled'], 'B7 词表仍只有两值 helped/misled（不新增第三键）');
  eq(FEEDBACK_COOLDOWN_HOURS, 24, 'B8 冷静期仍为 24h（未改判据）');
  eq(FEEDBACK_GATE_STREAK, 3, 'B9 硬闸连续次数仍为 3（未改判据）');
  db.close();
}

// ── C 回执姿态纯判据 + 界面文案 ────────────────────────────────────────────────
function sectionC(): void {
  console.log('\n【C】回执姿态纯判据：终态才 true，其余不打扰');
  ok(isTaskMemoryReceiptStatus('completed') === true, 'C1 completed ⇒ true');
  ok(isTaskMemoryReceiptStatus('failed') === true, 'C2 failed ⇒ true');
  for (const s of ['run_in_progress', 'running', 'executing', 'paused', 'pending', 'preparing', 'archived', '', null, undefined]) {
    ok(pureReceiptStatus(s) === false, `C3 非回执态 ${String(s)} ⇒ false`, `got ${String(pureReceiptStatus(s))}`);
  }
  ok(isTaskMemoryReceiptStatus === pureReceiptStatus, 'C4 main 读口与零依赖模块共用同一判据引用');

  const tsx = code(`${A}/renderer/src/components/task/TaskInjectionBillCard.tsx`);
  ok(tsx.includes('isTaskMemoryReceiptStatus'), 'C5 卡片引用纯判据 isTaskMemoryReceiptStatus（不另写状态比较）');
  ok(tsx.includes('本任务未注入记忆'), 'C6 无注入记录时界面文案含「本任务未注入记忆」（不编数）');
  ok(tsx.includes("data.readable && data.items.length === 0"), 'C7 只有 readable=true 且 items 为空才说「未注入」');
  ok(tsx.includes('不当作 0 条'), 'C8 readable:false 明说读不到、不当作 0 条');
  const ledger = code(`${A}/renderer/src/components/task/TaskContextLedger.tsx`);
  ok(ledger.includes('isTaskMemoryReceiptStatus(taskStatus)'), 'C9 总账卡按同一判据终态自动展开（非终态不打扰）');
  ok(ledger.includes('taskStatus={taskStatus}'), 'C10 总账卡把 taskStatus 透传给 InjectionBillBody');
  const page = code(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  ok(page.includes('taskStatus={task.status}'), 'C11 任务详情把 task.status 传给 TaskContextLedger');
}

// ── D 旧库缺表：readable:false 不抛不编 0 ─────────────────────────────────────
function sectionD(): void {
  console.log('\n【D】旧库缺表：readable:false 不抛、不显示 0 条');
  const old = newDb({ withInjectionTables: false });
  let threw = false;
  let res: ReturnType<typeof listTaskInjectedMemories> | null = null;
  try {
    res = listTaskInjectedMemories(old as never, 't1');
  } catch {
    threw = true;
  }
  ok(!threw, 'D1 旧库缺 wa_context_injections/wa_memories 表：不抛');
  ok(!!res && res.readable === false, 'D2 读口如实返回 readable:false（不把读不到当 0 条）');
  eq(res?.items, [], 'D3 items 为空占位但 readable=false（调用方须先看 readable）');
  const tsx = code(`${A}/renderer/src/components/task/TaskInjectionBillCard.tsx`);
  ok(tsx.includes('!data.readable'), 'D4 卡片对 readable:false 单独走「读不到」分支（不落进「未注入」分支）');
  old.close();
}

// ── E IM 收口通知：一行「本次注入记忆 N 条」 ───────────────────────────────────
function sectionE(): void {
  console.log('\n【E】IM 收口通知：正文含「本次注入记忆 N 条」，无按钮文案；不可读不出现该句');
  const db = newDb();
  seedInjections(db);
  const notice = buildTaskNotice(db as never, 't1', 'completed');
  ok(notice.body.includes('本次注入记忆 3 条'), 'E1 完成通知正文含「本次注入记忆 3 条」（取 total，非 Top 5）', notice.body.split('\n').join(' | '));
  ok(!notice.body.includes('帮上了') && !notice.body.includes('误导了'), 'E2 通知正文不含按钮文案（不加按钮）');
  ok(notice.message.includes('本次注入记忆 3 条'), 'E3 IM 单串同样含该句');

  // 置 24 条注入（3 条已有 + 追加 21 条）→ N 应取全量 24 而不是 Top 5
  const insInj = db.prepare(
    'INSERT INTO wa_context_injections (id, task_id, source, ref_id, chars, est_tokens, outcome) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  for (let i = 0; i < 21; i += 1) insInj.run(`x-${i}`, 't1', 'memory', `x-m-${i}`, 20, 5 + i, 'pending');
  const full = buildTaskNotice(db as never, 't1', 'completed');
  ok(full.body.includes('本次注入记忆 24 条'), 'E4 N 取全量 total=24（不只 Top 5）', full.body.split('\n').join(' | '));
  db.close();

  // 旧库（无注入表）：readable:false ⇒ 不出现该句、不编 0
  const old = newDb({ withInjectionTables: false });
  old.prepare(
    "INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES ('t2', 'p1', '旧库任务', 'completed', '{}')",
  ).run();
  const oldNotice = buildTaskNotice(old as never, 't2', 'completed');
  ok(!oldNotice.body.includes('本次注入记忆'), 'E5 readable:false ⇒ 通知不出现「本次注入记忆」句（不编 0）',
    oldNotice.body.split('\n').join(' | '));
  old.close();
}

// ── S 静态接线 ───────────────────────────────────────────────────────────────
function sectionS(): void {
  console.log('\n【S】静态接线：既有 memory:feedback 两键 / IPC 与组件引用 / task-notice 引用读口');
  const tsx = code(`${A}/renderer/src/components/task/TaskInjectionBillCard.tsx`);
  ok(tsx.includes("'memory:feedback'"), 'S1 卡片仍走既有 memory:feedback 通道（通道名不改）');
  const sends = (tsx.match(/send\('([a-z]+)'\)/g) || []).sort();
  eq(sends, ["send('helped')", "send('misled')"], 'S2 只用 helped/misled 两键（无第三词表）');
  eq((tsx.match(/>\s*帮上了\s*</g) || []).length, 1, 'S3 「帮上了」按钮只有一处（复用 MemoryFeedbackCell，不另写一套）');
  eq((tsx.match(/>\s*误导了\s*</g) || []).length, 1, 'S4 「误导了」按钮只有一处（复用，不另写一套）');
  ok(tsx.includes('MemoryFeedbackCell'), 'S5 回执区复用既有 MemoryFeedbackCell');
  ok(tsx.includes("'memory:taskInjectedMemories'"), 'S6 卡片消费 memory:taskInjectedMemories 读口');
  ok(tsx.includes("'memory:feedbackStats'"), 'S7 已回执计数读 memory:feedbackStats 同源（不另算 map）');

  const ipc = code(`${A}/src/main/ipc/admin.ipc.ts`);
  ok(ipc.includes("ipcMain.handle('memory:taskInjectedMemories'"), 'S8 IPC 注册 memory:taskInjectedMemories');
  ok(ipc.includes('listTaskInjectedMemories('), 'S9 IPC handler 调 listTaskInjectedMemories');

  const stats = code(`${A}/src/main/core/memory-injection-stats.ts`);
  ok(/export function listTaskInjectedMemories\(/.test(stats), 'S10 单一读口定义在 core/memory-injection-stats.ts');

  const notice = code(`${A}/src/main/core/task-notice.ts`);
  ok(notice.includes('listTaskInjectedMemories'), 'S11 task-notice.ts 引用该读口（不是 notification-service.ts）');
  ok(notice.includes('本次注入记忆'), 'S12 task-notice.ts 文案含「本次注入记忆」');

  const ns = read(`${A}/src/main/core/notification-service.ts`);
  ok(!ns.includes('本次注入记忆') && !ns.includes('listTaskInjectedMemories'),
    'S13 notification-service.ts 不落该逻辑（落点在 task-notice.ts）');

  // 零依赖纯判据模块：不得有 import（renderer 直接运行期引它的前提）
  const receiptSrc = code(`${A}/src/main/core/memory-receipt.ts`);
  ok(!/^\s*import\s/m.test(receiptSrc), 'S14 memory-receipt.ts 零 import（renderer 可直引）');
  ok(receiptSrc.includes('export function isTaskMemoryReceiptStatus'), 'S15 纯判据导出 isTaskMemoryReceiptStatus');
  ok(receiptSrc.includes('INJECTED_MEMORY_EXCERPT_MAX = 60'), 'S16 摘要上限常量 = 60 字');

  // 判据/词表一字不动（在 memory-feedback.ts 原地）
  const mf = code(`${A}/src/main/core/memory-feedback.ts`);
  ok(mf.includes("export const MEMORY_FEEDBACK_VERDICTS = ['helped', 'misled'] as const"), 'S17 MEMORY_FEEDBACK_VERDICTS 未改');
  ok(mf.includes('export const FEEDBACK_COOLDOWN_HOURS = 24;'), 'S18 FEEDBACK_COOLDOWN_HOURS = 24 未改');
  ok(mf.includes('export const FEEDBACK_GATE_STREAK = 3;'), 'S19 FEEDBACK_GATE_STREAK = 3 未改');
}

function main(): void {
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionS();
  console.log('\n=== build pins ===');
  checkBuildPins(ok);
  console.log(`\n[rr_zx_20261218_12_s1] ${pass} passed, ${fail} failed`);
  process.exitCode = fail === 0 ? 0 : 1;
}

main();
