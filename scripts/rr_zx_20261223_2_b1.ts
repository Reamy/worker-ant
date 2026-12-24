/**
 * zx_20261223_2 B1 受控回归 —— 追问指纹 IM 复位（M-17）。
 *
 * 覆盖（对应方案 §B1）：
 *   A 行为（真 `resumeWithQuota` / `settlePause` / `clearTerminalPauseKeys`，内存库）：
 *     (正) 任务带 `ask_gate` + `awaiting_input`，IM 答复（`resumeWithQuota(..., { answer })`）⇒ `ask_gate` 被清、
 *           `pause_response` 写入、status 置 pending、`task.answer_recorded` 发出（注入桩）；
 *     (反) 无 answer 的启动类恢复（`resumeWithQuota(db, id)`）⇒ `ask_gate` 保留、不发答复事件；
 *     (边界) `settlePause(clear=true)` 清 `ask_gate`；`clear=false` 保留；`clearTerminalPauseKeys` 清；
 *   B 静态接线：`resumeWithQuota` 内 `delete ctx.ask_gate` 受 `if (a)` 守卫（answer 判据），
 *     且 `applyAnswerTo` 在前；`settlePause` 的 clear 支清理仍在。
 *   Z build pins。
 *
 * 纪律：直引真实现；只用内存 SQLite；零网络 / 零 electron；不依赖真实墙钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  clearTerminalPauseKeys,
  resumeWithQuota,
  setAnswerEmitter,
  setStatusEmitter,
  settlePause,
} from '../apps/worker-ant-desktop/src/main/core/pause-settlement.js';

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
const PS_PATH = path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/pause-settlement.ts');

type AnyDb = import('better-sqlite3').Database;

const SCHEMA = `
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT 'p', title TEXT DEFAULT '',
  status TEXT DEFAULT 'paused', context_json TEXT DEFAULT '{}', updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL,
  content TEXT DEFAULT '', token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
`;

function mkdb(): AnyDb {
  const db = new DatabaseSync(':memory:') as unknown as AnyDb;
  db.exec(SCHEMA);
  return db;
}

function ctxOf(db: AnyDb, id: string): Record<string, unknown> {
  const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(id) as { context_json?: string } | undefined;
  return JSON.parse(String(row?.context_json ?? '{}')) as Record<string, unknown>;
}

const TASK = 't-1';
const FP = 'q1-abcdef01';
const ASKED = '2026-12-23T10:00:00.000Z';

function seedPaused(db: AnyDb, id: string, extra: Record<string, unknown> = {}): void {
  const ctx = {
    pause_reason: 'awaiting_input',
    awaiting_input: { question: '选 A 还是 B？', asked_at: ASKED },
    ask_gate: { fingerprints: [FP] },
    ...extra,
  };
  db.prepare("INSERT INTO wa_tasks (id, project_id, status, context_json) VALUES (?, 'p', 'paused', ?)").run(id, JSON.stringify(ctx));
  db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?, ?, 'system', '[等待用户输入] 选 A 还是 B？')").run(`c-${id}`, id);
}

function sectionA(): void {
  console.log('\n【A】resumeWithQuota / settlePause 的 ask_gate 复位');
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  setAnswerEmitter((type, data) => { events.push({ type, data: data as Record<string, unknown> }); return true; });
  setStatusEmitter(() => true);
  try {
    // A-1 IM 答复（answer 在）⇒ ask_gate 清
    {
      const db = mkdb();
      seedPaused(db, TASK);
      resumeWithQuota(db, TASK, { answer: { source: 'im', decision: 'confirm' } });
      const ctx = ctxOf(db, TASK);
      const st = (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(TASK) as { status: string }).status;
      ok(!('ask_gate' in ctx), 'A-1 IM 答复后 ask_gate 被清');
      ok(ctx.pause_response && (ctx.pause_response as { decision?: string }).decision === 'confirm', 'A-2 pause_response 已写入');
      eq(ctx.answer_source, 'im', 'A-3 answer_source=im');
      eq(st, 'pending', 'A-4 状态置 pending');
      ok(events.some((e) => e.type === 'task.answer_recorded'), 'A-5 发出 task.answer_recorded');
      db.close();
    }
    // A-6 无 answer 的启动类恢复 ⇒ ask_gate 保留
    {
      events.length = 0;
      const db = mkdb();
      seedPaused(db, TASK);
      resumeWithQuota(db, TASK);
      const ctx = ctxOf(db, TASK);
      ok(JSON.stringify(ctx.ask_gate) === JSON.stringify({ fingerprints: [FP] }), 'A-6 启动类恢复保留 ask_gate');
      ok(!events.some((e) => e.type === 'task.answer_recorded'), 'A-7 启动类恢复不发答复事件');
      db.close();
    }
    // A-8 settlePause(clear=true) 清；clear=false 保留
    {
      const db = mkdb();
      seedPaused(db, TASK);
      settlePause(db, TASK, ctxOf(db, TASK), 'deny', '再改改', false, 'gui');
      ok(JSON.stringify(ctxOf(db, TASK).ask_gate) === JSON.stringify({ fingerprints: [FP] }), 'A-8 clear=false 保留 ask_gate');
      settlePause(db, TASK, ctxOf(db, TASK), 'resume', '按 A 做', true, 'gui');
      ok(!('ask_gate' in ctxOf(db, TASK)), 'A-9 clear=true 清 ask_gate');
      db.close();
    }
    // A-10 clearTerminalPauseKeys 清
    {
      const ctx: Record<string, unknown> = { ask_gate: { fingerprints: [FP] }, awaiting_input: { asked_at: ASKED } };
      clearTerminalPauseKeys(ctx);
      ok(!('ask_gate' in ctx), 'A-10 clearTerminalPauseKeys 清 ask_gate');
    }
  } finally {
    setAnswerEmitter(null);
    setStatusEmitter(null);
  }
}

function sectionB(): void {
  console.log('\n【B】静态接线');
  const lines = stripKeepingLines(fs.readFileSync(PS_PATH, 'utf-8'));
  const code = lines.join('\n');
  const fnStart = code.indexOf('export function resumeWithQuota(');
  const fnEnd = code.indexOf('\n}', fnStart);
  const fnBody = fnStart >= 0 && fnEnd > fnStart ? code.slice(fnStart, fnEnd) : '';
  const ansPos = fnBody.indexOf('applyAnswerTo(ctx, a)');
  const gatePos = fnBody.indexOf('if (a) delete ctx.ask_gate;');
  ok(ansPos >= 0 && gatePos > ansPos, 'B-1 resumeWithQuota 内 applyAnswerTo 之后有 if (a) delete ctx.ask_gate');
  ok(!/delete ctx\.ask_gate;/.test(fnBody.slice(0, gatePos)) || gatePos === fnBody.indexOf('delete ctx.ask_gate;'), 'B-2 ask_gate 清理行只有受守卫的一处');
  const settleStart = code.indexOf('export function settlePause(');
  const settleEnd = code.indexOf('\n}', settleStart);
  const settleBody = settleStart >= 0 && settleEnd > settleStart ? code.slice(settleStart, settleEnd) : '';
  ok(/if \(clear\) \{[\s\S]*?delete ctx\.awaiting_input;[\s\S]*?delete ctx\.ask_gate;/.test(settleBody), 'B-3 settlePause clear 支仍清 ask_gate');
}

function main(): void {
  sectionA();
  sectionB();
  console.log('\n【Z】build pins');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
