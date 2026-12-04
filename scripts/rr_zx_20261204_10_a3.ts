/**
 * rr_zx_20261204_10_a3 —— S3「提前收口写 execution_metrics」+ S4「提前收口如实标注」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261204_10.md` §5 S3/S4。
 * 基线：S4/S7/S8/S9（run_close 截断收口）的 context_json **完全没有 execution_metrics**；
 *   S1/S2/S3/S5/S6 有（finalize 路）。根因：run_close 段用收口前那份内存 `ctxJson` 整份回写，
 *   抹掉了先前合并写入的 `execution_metrics`（与 `feedback_json_column_overwrite_wipes_siblings` 同族）。
 *
 * 本套件守四件事：
 *   A 合并写：保留兄弟键；tool_fold 0→1 的正面断言
 *   B 接线：run_close 的 closePromise settle 后再合并一次（唯一写口，幂等）
 *   C 收口原因：completion_quality 带 close_reason（step_cap/budget_cap/finalize/run_close）
 *   D 界面：任务头/里程碑能显示「步数截断收口」「未达成收口」
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { writeExecutionMetrics } from '../apps/worker-ant-desktop/src/main/core/exec-metrics.js';
import { buildCompletionAccount } from '../apps/worker-ant-desktop/src/main/core/task-outcome.js';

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
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');

function makeDb(): { db: any; id: string } {
  const db = new DatabaseSync(':memory:') as unknown as { prepare(sql: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): unknown }; exec(sql: string): void };
  db.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT)');
  const id = 't1';
  db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run(id, JSON.stringify({ keep_me: 'sibling' }));
  return { db, id };
}
function ctxOf(db: any, id: string): Record<string, unknown> {
  return JSON.parse(String((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(id) as { context_json: string }).context_json));
}

function groupA(): void {
  const { db, id } = makeDb();
  writeExecutionMetrics(db, id, {
    archetype: 'code',
    stepsUsed: 7,
    totalTokens: 1234,
    hasDeliverable: true,
    toolFold: { mode: 'shadow', calls: 1, foldedCalls: 1, rawChars: 5000, foldedChars: 2000, storeEntries: 0, storeBytes: 0, evicted: 0 },
  });
  const ctx = ctxOf(db, id);
  eq(ctx.keep_me, 'sibling', 'A1 合并写保留兄弟键');
  ok(!!(ctx.execution_metrics as Record<string, unknown>)?.tool_fold, 'A2 tool_fold 已落账');
  eq((ctx.execution_metrics as any)?.tool_fold?.calls, 1, 'A3 tool_fold.calls 0→1（正面断言）');
  eq((ctx.execution_metrics as any)?.tool_fold?.mode, 'shadow', 'A4 mode 必须一起落账');

  // 模拟 run_close 段用旧内存对象整份回写（抹掉 metrics），再执行收口后的合并写。
  db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify({ keep_me: 'sibling', completion_quality: { via: 'run_close' } }), id);
  ok(!(ctxOf(db, id).execution_metrics), 'A5 旧对象整份回写确实会抹掉 metrics（复现病根）');
  writeExecutionMetrics(db, id, { archetype: 'code', stepsUsed: 7, totalTokens: 1234, hasDeliverable: true, toolFold: { mode: 'shadow', calls: 1, foldedCalls: 1, rawChars: 5000, foldedChars: 2000 } });
  const after = ctxOf(db, id);
  ok(!!after.execution_metrics && !!after.completion_quality, 'A6 收口后再合并：metrics 与 completion_quality 同时在');
}

function groupB(): void {
  const src = read('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  const thenAt = src.indexOf('const closePromise = runCloseSection(');
  ok(thenAt >= 0, 'B1 找到 runCloseSection 调用点');
  const tail = src.slice(thenAt, thenAt + 1600);
  ok(tail.includes('writeRunCloseMetrics('), 'B2 closePromise settle 后再合并 metrics（run_close 路）');
  ok(tail.includes('toolFold: toolFoldStatsOf(tools)'), 'B3 收口合并也带 toolFold（有账可查）');
  ok(/\(e\)\s*=>\s*\{[^}]*mergeCloseMetrics\(\)[^}]*runWorldAudit/.test(tail), 'B5 异常路也合并 metrics（收口 reject 不丢账）');
  const metricsSrc = read('apps/worker-ant-desktop/src/main/core/exec-metrics.ts');
  eq((metricsSrc.match(/export function writeExecutionMetrics\b/g) ?? []).length, 1, 'B4 execution_metrics 只有一处写实现');
}

function groupC(): void {
  const acct = buildCompletionAccount({
    score: 80,
    goalAchieved: false,
    via: 'run_close',
    feedback: 'x',
    evidence: 'score_only',
    premature: true,
    closeReason: 'step_cap',
  } as never) as Record<string, unknown>;
  eq(acct.close_reason, 'step_cap', 'C1 completion_quality 带 close_reason=step_cap');
  eq(acct.premature, true, 'C2 premature 仍保留');

  const close = read('apps/worker-ant-desktop/src/main/core/exec-close.ts');
  ok(/closeReason:\s*prematureEnd\s*\?\s*\(budgetCapReached\(ctxJson\)\s*\?\s*'budget_cap'\s*:\s*'step_cap'\)\s*:\s*'run_close'/.test(close),
    'C3 exec-close 按撞顶类型分别落 step_cap/budget_cap/run_close');
  const fin = read('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
  ok(/closeReason:\s*'finalize'/.test(fin), 'C4 finalize_task 路标 close_reason=finalize（四值齐）');
}

function groupD(): void {
  const strip = read('apps/worker-ant-desktop/renderer/src/components/task/TaskMetaStrip.tsx');
  ok(strip.includes('步数截断收口'), 'D1 任务头有「步数截断收口」文案');
  ok(strip.includes('预算截断收口'), 'D2 任务头有「预算截断收口」文案');
  const admin = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  ok(admin.includes('close_reason') && admin.includes('goal_achieved'), 'D3 里程碑读模型带出 close_reason/goal_achieved');
  const ms = read('apps/worker-ant-desktop/renderer/src/components/task/TaskMilestones.tsx');
  ok(ms.includes('未达成收口'), 'D4 里程碑行有「未达成收口」提示');
}

function main(): void {
  console.log('\n=== zx_20261204_10 S3/S4 · 提前收口写 metrics + 如实标注 ===');
  groupA();
  groupB();
  groupC();
  groupD();
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261204_10_a3: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
