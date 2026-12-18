/**
 * rr_zx_20261218_13_b7 —— 修复轮 B7（M-26 / M-27）：
 *   A runCloseWillComplete：验收 unjudged/failed 即使分≥60 也不算会完成；passed/not_checked + 有产出 + 分≥60 才 true；
 *     无产出/分<60/子任务 pending/unmet ⇒ false（两侧）。
 *   B detectZeroFeedback 同周去重：pending 之后用户拒绝/隔离/回滚，同周再扫仍不重发（already_proposed）；
 *     次周（窗口内）可再发；hasAnyProposalFor 导出。
 *   C 静态接线：exec-close 用 runCloseWillComplete + closeVerdict；step-budget 导出；scan 引 hasAnyProposalFor。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { runCloseWillComplete, closeReviewAutoResumeHint } from '../apps/worker-ant-desktop/src/main/core/step-budget.js';
import { detectZeroFeedback, ZERO_FEEDBACK_WINDOW_DAYS_KEY } from '../apps/worker-ant-desktop/src/main/core/self-evolve-scan.js';
import { hasAnyProposalFor } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';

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
const code = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf8')).join('\n');

function groupA(): void {
  console.log('\n【A】runCloseWillComplete 两侧');
  ok(!runCloseWillComplete({ hasRunOutput: true, qualityScore: 60, closeVerdict: 'unjudged' }),
    'A1 ★unjudged（封顶恰 60）+ 有产出 ⇒ 不算会完成（旧公式误判 true）');
  ok(!runCloseWillComplete({ hasRunOutput: true, qualityScore: 60, closeVerdict: 'failed' }),
    'A2 failed 即便分 60 ⇒ 不算会完成');
  ok(runCloseWillComplete({ hasRunOutput: true, qualityScore: 80, closeVerdict: 'passed' }),
    'A3 passed + 有产出 + 分≥60 ⇒ 会完成');
  ok(runCloseWillComplete({ hasRunOutput: true, qualityScore: 80, closeVerdict: 'not_checked' }),
    'A4 not_checked（无判据）⇒ 会完成（与 finalizeRunClose 同尺）');
  ok(!runCloseWillComplete({ hasRunOutput: false, qualityScore: 80, closeVerdict: 'passed' }), 'A5 无产出 ⇒ false');
  ok(!runCloseWillComplete({ hasRunOutput: true, qualityScore: 59, closeVerdict: 'passed' }), 'A6 分<60 ⇒ false');
  ok(!runCloseWillComplete({ hasRunOutput: true, qualityScore: 80, closeVerdict: 'passed', childrenPending: true }),
    'A7 子任务 pending ⇒ false');
  ok(!runCloseWillComplete({ hasRunOutput: true, qualityScore: 80, closeVerdict: 'passed', unmetChildren: true }),
    'A8 未达子任务 ⇒ false');
  // 联动：不会完成 ⇒ 收口复核不得说「按完成收口」且 autoResumeDue 时应带续跑提示
  ok(closeReviewAutoResumeHint({ autoResumeDue: true, willCompleteByRunClose: false }).includes('系统将自动续跑'),
    'A9 不会完成 + 应续跑 ⇒ 带自动续跑提示');
  eq(closeReviewAutoResumeHint({ autoResumeDue: true, willCompleteByRunClose: true }), '',
    'A10 真完成 ⇒ 不带自动续跑提示');
}

function utcText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function newDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
  db.exec('CREATE TABLE wa_memory_feedback (id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, task_id TEXT NOT NULL, verdict TEXT NOT NULL, created_at TEXT NOT NULL)');
  db.exec(`CREATE TABLE wa_context_injections (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, source TEXT NOT NULL, ref_id TEXT NOT NULL,
    chars INTEGER NOT NULL DEFAULT 0, est_tokens INTEGER NOT NULL DEFAULT 0,
    outcome TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
  )`);
  const ins = db.prepare("INSERT INTO wa_context_injections (id, task_id, source, ref_id, chars, est_tokens, outcome, created_at) VALUES (?, 't', 'memory', 'm', 20, 10, 'pending', ?)");
  for (let i = 0; i < 120; i++) ins.run(`inj-${i}`, utcText(NOW - 2 * HOUR));
  db.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)').run(ZERO_FEEDBACK_WINDOW_DAYS_KEY, '30');
  return db;
}

function groupB(): void {
  console.log('\n【B】detectZeroFeedback 同周去重（任意终态）');
  for (const status of ['rejected', 'quarantined', 'rolled_back']) {
    const db = newDb();
    const r1 = detectZeroFeedback(db as never, { now: NOW });
    eq(r1.created.length, 1, `B-${status} 首次产 1 条`);
    const prop = db.prepare('SELECT id, target FROM wa_self_evolve_proposals ORDER BY created_at DESC LIMIT 1').get() as { id: string; target: string };
    ok(hasAnyProposalFor(db as never, prop.target), `B-${status} hasAnyProposalFor 为真`);
    db.prepare('UPDATE wa_self_evolve_proposals SET status = ? WHERE id = ?').run(status, prop.id);
    const r2 = detectZeroFeedback(db as never, { now: NOW + DAY });
    eq(r2.created.length, 0, `B-${status} ★同周（提案 ${status}）不重发`);
    ok(r2.skipped.some((s) => s.reason === 'already_proposed'), `B-${status} skip 原因 already_proposed`, JSON.stringify(r2.skipped));
    // 次周（窗口 30 天内仍计数）⇒ 新 weekKey target ⇒ 可再提醒
    const rNext = detectZeroFeedback(db as never, { now: NOW + 7 * DAY });
    eq(rNext.created.length, 1, `B-${status} 次周可再产 1 条（新周键）`);
    db.close();
  }
}

function groupC(): void {
  console.log('\n【C】静态接线');
  const ec = code(`${A}/src/main/core/exec-close.ts`);
  ok(ec.includes('const willCompleteByRunClose = runCloseWillComplete({') &&
     ec.includes('closeVerdict,') && ec.includes('unmetChildren:') && ec.includes('unmetCompletedChildren'),
    'C1 exec-close 用同源纯判据（含 closeVerdict 与未达子任务）');
  const sb = code(`${A}/src/main/core/step-budget.ts`);
  ok(sb.includes('export function runCloseWillComplete('), 'C2 step-budget 导出 runCloseWillComplete');
  const scan = code(`${A}/src/main/core/self-evolve-scan.ts`);
  ok(scan.includes('hasAnyProposalFor') && scan.includes("reason: 'already_proposed'"), 'C3 scan 同周任意终态去重接线在册');
  const se = code(`${A}/src/main/core/self-evolve.ts`);
  ok(se.includes('export function hasAnyProposalFor('), 'C4 self-evolve 导出 hasAnyProposalFor');
}

function main(): void {
  console.log('== zx_20261218_13 B7: 收口判定同源 + 零回执同周去重 ==');
  checkBuildPins(ok);
  groupA();
  groupB();
  groupC();
  console.log(`\n[rr_zx_20261218_13_b7] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
