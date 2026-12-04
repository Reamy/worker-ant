/**
 * zx_20261202_6 S2 受控回归 —— 「裁量 · 核验」。
 *
 * 覆盖三组（对应方案 §4 S2）：
 *   A 压缩不变量：`buildTaskInvariantBlock` 把“用户最新裁定”写进块并标明优先；
 *     `readLatestUserDecisions` 从 `task.answer_recorded` 取原文、按时间升序、空值跳过；
 *     压缩提示词改为“以用户最新裁定为准”，不再写旧的“以不变量为准”。
 *   B finalize 假告警：`aiOutputCheckLine` 在 assistant 行未落库时按收口摘要兜底；
 *     摘要为空才 WARN（两向）。
 *   C 汇总核验深度：强制收口提示要求完整读最终交付物，不再写“只需要整合已有成果并finalize”。
 *
 * 纪律：直引生产真实现；断言文案不含失败字形；不新增 build 钉字面量；`checkBuildPins(ok)` 不传 distDir。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  buildTaskInvariantBlock,
  readLatestUserDecisions,
  readTaskInvariantBlock,
} from '../apps/worker-ant-desktop/src/main/core/context-compaction-run.js';
import { aiOutputCheckLine } from '../apps/worker-ant-desktop/src/main/core/tools/control-finalize.js';

type AnyDb = import('better-sqlite3').Database;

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

const SCHEMA = `
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, acceptance_criteria TEXT DEFAULT '', status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}');
CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT, type TEXT, file_path TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL,
  event_type TEXT NOT NULL, aggregate_type TEXT NOT NULL, aggregate_id TEXT NOT NULL,
  aggregate_version INTEGER NOT NULL DEFAULT 1, payload TEXT NOT NULL DEFAULT '{}',
  metadata TEXT DEFAULT '{}', occurred_at TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
`;

function mkdb(): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  return d as unknown as AnyDb;
}

function addAnswer(db: AnyDb, id: string, value: string, askedAt: string, occurredAt: string): void {
  db.prepare('INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, payload, occurred_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, 'task.answer_recorded', 'task', 't1', JSON.stringify({ value, asked_at: askedAt }), occurredAt);
}

function main(): void {
  console.log('\n=== zx_20261202_6 S2 压缩不变量：用户最新裁定优先 ===');
  {
    const db = mkdb();
    db.prepare('INSERT INTO wa_tasks (id, acceptance_criteria, status, context_json) VALUES (?, ?, ?, ?)')
      .run('t1', '只出方案不动代码', 'executing', JSON.stringify({ task_goal: { goal: '按 S1–S4 出方案' } }));
    db.prepare("INSERT INTO wa_deliverables (id, task_id, type, file_path) VALUES ('d1', 't1', 'doc', '/tmp/plan.md')").run();
    addAnswer(db, 'e1', 'A：S0–S5 六段式 + 日历日期', '2026-12-02T07:08:33.905Z', '2026-12-02T07:08:33.905Z');
    addAnswer(db, 'e2', '初始费率 0 + S2 切 PAYEE', '2026-12-02T07:11:45.532Z', '2026-12-02T07:11:45.532Z');
    addAnswer(db, 'e3', '   ', '2026-12-02T07:12:00.000Z', '2026-12-02T07:12:00.000Z');

    const decisions = readLatestUserDecisions(db, 't1');
    eq(decisions.length, 2, 'A1 空 value 被跳过（只留 2 条真答复）');
    ok(decisions[0]!.includes('S0–S5') && decisions[1]!.includes('PAYEE'), 'A2 按时间升序返回', decisions.join(' | '));
    eq(readLatestUserDecisions(db, 't1', 1).length, 1, 'A3 limit 生效');
    eq(readLatestUserDecisions(db, 'missing'), [], 'A4 未知任务返回空数组（不抛）');

    const block = readTaskInvariantBlock(db, 't1');
    ok(block.includes('[任务不变量]'), 'A5 块带标记');
    ok(block.includes('按 S1–S4 出方案'), 'A6 保留原始目标（不抹旧账）');
    ok(block.includes('用户最新裁定（优先于原始题面）'), 'A7 明确写出优先级');
    ok(block.includes('S0–S5 六段式') && block.includes('PAYEE'), 'A8 最新裁定原文入块');

    const bounded = buildTaskInvariantBlock({
      goal: '目标',
      acceptance: '验收',
      latestDecisions: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'],
    });
    ok(bounded.includes('D6') && !bounded.includes('D1'), 'A9 只保留最近 5 条裁定（D1 被挤出）');
    ok(bounded.length <= 1450, 'A10 块有界（≤1450 字符）', `${bounded.length} chars`);

    const src = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/context-compaction-run.ts'), 'utf-8');
    ok(src.includes('用户最新裁定') && src.includes('不得静默取旧值'), 'A11 压缩提示词写明最新裁定优先');
    ok(!src.includes('若对话与之冲突，以不变量为准'), 'A12 反证：旧的“以不变量为准”单句已移除');
  }

  console.log('\n=== zx_20261202_6 S2 finalize 假告警两向 ===');
  {
    eq(aiOutputCheckLine(0, '有正文'), '[PASS] 收口摘要非空（当前回合正文未落库，按收口摘要计）', 'B1 当前回合正文未落库 ⇒ 按摘要 PASS');
    ok(aiOutputCheckLine(0, '').includes('[WARN]'), 'B2 摘要也为空 ⇒ 仍 WARN（反例）');
    eq(aiOutputCheckLine(2, ''), '[PASS] AI已产出 2 条回复', 'B3 已落库 assistant 行 ⇒ 按行数 PASS');
    const src = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts'), 'utf-8');
    ok(src.includes('aiOutputCheckLine(assistantMsgs.count, args.summary)'), 'B4 检查 3 真接线到摘要兜底');
  }

  console.log('\n=== zx_20261202_6 S2 强制收口要求完整读交付物 ===');
  {
    const src = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/jobs/ai-task.ts'), 'utf-8');
    ok(src.includes('完整读一遍最终交付物'), 'C1 强制收口提示要求完整读最终交付物');
    ok(src.includes('不要只读标题') && src.includes('逐条对应验收标准'), 'C2 明确禁止只读片段并要求对应验收');
    ok(!src.includes('只需要整合已有成果并finalize'), 'C3 反证：旧的“只需整合并finalize”已移除');
  }

  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
