/**
 * zx_20261218_4 B7 受控回归 —— M-22 conclude_hint 跨 resume 清理 / 本 run 归属。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { applyConcludeHintEscalation } from '../apps/worker-ant-desktop/src/main/core/exec-step.js';
import { buildStepCapNote, stepCapHintForRun, type StepCapConcludeHint } from '../apps/worker-ant-desktop/src/main/core/step-budget.js';

type AnyDb = import('better-sqlite3').Database;

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);
}

const SCHEMA = `
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}');
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL,
  content TEXT NOT NULL, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
`;
function mkdb(): AnyDb {
  const db = new DatabaseSync(':memory:') as unknown as AnyDb;
  (db as unknown as { exec: (s: string) => void }).exec(SCHEMA);
  return db;
}
function ctxOf(db: AnyDb, id: string): Record<string, unknown> {
  const row = (db as unknown as { prepare: (s: string) => { get: (...a: unknown[]) => { context_json?: string } } })
    .prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(id);
  return JSON.parse(row?.context_json || '{}') as Record<string, unknown>;
}
function mkScope(db: AnyDb, taskId: string, runId: string, readOnly = true) {
  return {
    db, taskId, stepCount: 0, maxSteps: 60, runId,
    readOnlySteps: 0, concludeHintLevel: 0, readOnlyStepsAtLastHint: 0, concludeHintCount: 0,
    concludeHintStaleChecked: false,
  };
}

function main(): void {
  console.log('== zx_20261218_4 B7: conclude_hint 跨 resume 清理 ==');
  checkBuildPins(ok);
  {
    const db = mkdb();
    db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('T1', JSON.stringify({
      conclude_hint: { level: 3, runId: 'old-run', hintCount: 3, atReadOnlySteps: 60 },
    }));
    const d = mkScope(db, 'T1', 'new-run');
    applyConcludeHintEscalation(d as never, false); // 新 run 第一个写步：清掉旧 run 残留
    const c = ctxOf(db, 'T1');
    ok(!('conclude_hint' in c), 'A1 新 run 首个非只读步清掉上一 run 残留 conclude_hint');
    const oldCtx = { conclude_hint: { level: 3, runId: 'old-run', hintCount: 3 } };
    eq(stepCapHintForRun(oldCtx, 'new-run'), undefined, 'A2 旧 run 提示账不被本 run 采用（runId 不符 ⇒ undefined）');
    ok(!buildStepCapNote(60, '', stepCapHintForRun(oldCtx, 'new-run')).includes('已提示'),
      'A3 撞顶 note 不拿旧 run 提示误报「已提示仍零写入」');
  }
  {
    const db = mkdb();
    db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('T2', '{}');
    const d = mkScope(db, 'T2', 'r1');
    for (let s = 1; s <= 40; s++) {
      d.stepCount = s;
      applyConcludeHintEscalation(d as never, true);
    }
    const c = ctxOf(db, 'T2');
    const h = c.conclude_hint as { level?: number; runId?: string; hintCount?: number } | undefined;
    ok(h?.level === 2 && h?.runId === 'r1' && h?.hintCount === 2, 'A4 同 run 40 步只读后 conclude_hint 带本 run runId 且 level=2', JSON.stringify(h));
    const same = stepCapHintForRun(c, 'r1');
    ok(!!same && buildStepCapNote(60, '', same as StepCapConcludeHint).includes('已提示 2 次仍零写入'),
      'A5 同 run 撞顶 note 仍如实含「已提示 2 次仍零写入」');
    eq(stepCapHintForRun(c, 'r2'), undefined, 'A6 换 runId ⇒ 不采用（两侧标本）');
  }
  {
    const db = mkdb();
    db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('T3', JSON.stringify({ conclude_hint: { level: 2 } }));
    const d = mkScope(db, 'T3', 'r1');
    applyConcludeHintEscalation(d as never, false);
    ok(!('conclude_hint' in ctxOf(db, 'T3')), 'A7 老格式（无 runId）旧账同样被清');
  }
  const ae = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/agent-executor.ts'), 'utf-8');
  ok(ae.includes("stepCapHintForRun(ctxJson, String(ctx.runId ?? ''))") && ae.includes("runId: String(ctx.runId ?? '')"),
    'A8 接线：执行体初始化 runId、撞顶只取本 run 提示账');
  const es = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/exec-step.ts'), 'utf-8');
  ok(es.includes('runId: curRunId') && es.includes('concludeHintStaleChecked'), 'A9 写账记 runId + 旧账检查标记');
  console.log(`\n[rr_zx_20261218_4_b7] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
