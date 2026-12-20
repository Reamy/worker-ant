/**
 * zx_20261219_4 S3 受控回归 —— 效率/拒绝账保真（方案 §四 S3）。
 *
 * 覆盖（真源直引；夹具按生产初始化顺序）：
 *   A `buildToolDenialLedger` / `readStepsLedger`：一次计算给「文案行 + tool_denials + steps_ledger」；
 *       stepsUsed 缺时回落 steps_total（不编）；无拒绝不产 tool_denials（不编 0）；
 *   B 端到端：经 buildTools 真跑 finalize_task + runtime_evidence 3 条拒绝 ⇒
 *       ctxJson 同时保留 acceptance_check / tool_denials / steps_ledger / engine_quality；
 *       finalize_checks 含「工具拒绝 3 次」；recordCompletionEfficiency 后 completion_efficiency.toolDenials=3（0→3 正面断言）；
 *   C `applyCompletionEfficiency` 纯函数：顶层 tool_denials 真源、旧回落、advisory denials>=3 回升；
 *   D 静态接线：finalize 用 buildToolDenialLedger 并合入 ctxJson；run_close 仍 recordToolDenialLedger；
 *       completion-efficiency 读顶层 ctx.tool_denials。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { buildTools } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import {
  buildToolDenialLedger,
  readStepsLedger,
  recordToolDenialLedger,
} from '../apps/worker-ant-desktop/src/main/core/tool-denials.js';
import {
  applyCompletionEfficiency,
  recordCompletionEfficiency,
  buildCompletionEfficiency,
  efficiencyAdvisory,
} from '../apps/worker-ant-desktop/src/main/core/completion-efficiency.js';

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
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261219-4-s3-'));
let seq = 0;
function mkdb() {
  const db = initDatabase(path.join(tmpRoot, `db-${++seq}`));
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p', 'P', ?)").run(tmpRoot);
  return db as unknown as { prepare: (sql: string) => { run: (...a: unknown[]) => unknown; get: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[] }; exec: (s: string) => unknown };
}
function ctxOf(db: ReturnType<typeof mkdb>, id: string): Record<string, any> {
  const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(id) as { context_json?: string } | undefined;
  try { return JSON.parse(row?.context_json || '{}'); } catch { return {}; }
}
function addEv(db: ReturnType<typeof mkdb>, taskId: string, okFlag: number, denyReason: string | null, command = 'grep x f'): void {
  db.prepare("INSERT INTO wa_task_runtime_evidence (id, task_id, tool, command, ok, exit_code, deny_reason, created_at) VALUES (?, ?, 'bash', ?, ?, 1, ?, datetime('now'))")
    .run(`ev-${taskId}-${Math.random().toString(36).slice(2)}`, taskId, command, okFlag, denyReason);
}

async function main(): Promise<void> {
  console.log('\n【A】buildToolDenialLedger / readStepsLedger');
  {
    const db = mkdb();
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('a1', 'p', 't', 'd', 'completed', ?)")
      .run(JSON.stringify({ steps_total: 12, task_estimate: { steps: 10 }, step_cap_grants: 1 }));
    addEv(db, 'a1', 0, 'deny_kind=not_in_whitelist; while x');
    addEv(db, 'a1', 0, 'deny_kind=illegal_char; \\n');
    addEv(db, 'a1', 0, null, 'pnpm test'); // 真失败（非拒绝）不进 denial
    addEv(db, 'a1', 1, null, 'git status');
    const b = buildToolDenialLedger(db as never, 'a1');
    eq(b.tool_denials?.total, 2, 'A-1 只数 deny_reason 非空（2 条拒绝）');
    eq(b.tool_denials?.byKind, { not_in_whitelist: 1, illegal_char: 1 }, 'A-2 byKind 精确');
    eq(b.steps_ledger, { used: 12, estimate: 10, grants: 1 }, 'A-3 stepsUsed 缺 ⇒ 回落 steps_total（12/10/1）');
    ok(!!b.line && b.line.includes('工具拒绝 2 次') && b.line.includes('步数 12/10'), 'A-4 收口行同时含拒绝次数与步数', b.line ?? '');
    // 无拒绝无步数 ⇒ 三件皆 null（不编 0）
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('a2', 'p', 't', 'd', 'completed', '{}')").run();
    const b2 = buildToolDenialLedger(db as never, 'a2');
    eq([b2.line, b2.tool_denials, b2.steps_ledger], [null, null, null], 'A-5 空账 ⇒ line/tool_denials/steps_ledger 皆 null');
    // recordToolDenialLedger 仍是同一算法（run_close 用）
    const line = recordToolDenialLedger(db as never, 'a1');
    ok(!!line && line.includes('工具拒绝 2 次'), 'A-6 recordToolDenialLedger 返回同形行');
    const ctx = ctxOf(db, 'a1');
    eq(ctx.tool_denials?.total, 2, 'A-7 recordToolDenialLedger 写 tool_denials');
    eq(ctx.steps_ledger, { used: 12, estimate: 10, grants: 1 }, 'A-8 recordToolDenialLedger 写 steps_ledger');
    eq(readStepsLedger({ execution_metrics: { stepsUsed: 9 }, steps_total: 12 }), { used: 9, estimate: 0, grants: 0 }, 'A-9 execution_metrics 优先于 steps_total');
  }

  console.log('\n【B】端到端 finalize_task：拒绝/步数账不被整列覆写抹掉');
  {
    const db = mkdb();
    const work = fs.mkdtempSync(path.join(tmpRoot, 'wd-'));
    const out = path.join(work, 'out.md');
    fs.writeFileSync(out, '# out\n' + 'q'.repeat(1200));
    db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p-f', 'P', ?) ON CONFLICT(id) DO UPDATE SET working_dir = excluded.working_dir").run(work);
    const ctx = { archetype: 'code', steps_total: 8, execution_metrics: { stepsUsed: 8, totalTokens: 5000 }, tokens_used: 5000, budget_max_tokens: 100000, max_steps: 50, task_estimate: { steps: 6, tokens: 100000, basedOn: 3 } };
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('f1', 'p-f', '最终任务', 'd', 'executing', ?)").run(JSON.stringify(ctx));
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('f-c1', 'f1', 'assistant', '完成', 0)").run();
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('f-c2', 'f1', 'assistant', '完成2', 0)").run();
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('f-c3', 'f1', 'assistant', '完成3', 0)").run();
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('f-c4', 'f1', 'tool', ?, 0)").run('[write_file] {"ok":true,"path":"out.md"}');
    db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, status, file_path) VALUES ('f-d1', 'p-f', 'f1', 'doc', 'out', 'completed', ?)").run(out);
    addEv(db, 'f1', 0, 'deny_kind=not_in_whitelist; for x');
    addEv(db, 'f1', 0, 'deny_kind=illegal_char; pipe');
    addEv(db, 'f1', 0, 'deny_kind=exploration_limit; grep');
    const tools = buildTools({ db, dataDir: path.join(tmpRoot, 'data') } as never, 'f1', 'p-f', work) as unknown as Record<string, { execute: (a: unknown) => Promise<string> }>;
    const resp = JSON.parse(await tools.finalize_task!.execute({ summary: '完成并验证', quality: 'excellent' })) as { status?: string; error?: string };
    ok(!resp.error, 'B-1 finalize_task 无错误', resp.error ?? '');
    const c = ctxOf(db, 'f1');
    eq(c.tool_denials?.total, 3, 'B-2 finalize 后 $.tool_denials.total=3（未被整列覆写抹掉）');
    eq(c.tool_denials?.byKind, { not_in_whitelist: 1, illegal_char: 1, exploration_limit: 1 }, 'B-3 byKind 精确');
    eq(c.steps_ledger?.used, 8, 'B-4 $.steps_ledger.used=8');
    eq(c.steps_ledger?.estimate, 6, 'B-5 $.steps_ledger.estimate=6');
    ok(c.acceptance_check != null, 'B-6 acceptance_check 未被覆写（兄弟键保留）');
    ok(c.engine_quality != null && c.quality_rubric != null, 'B-7 S1/S2 的 engine_quality 与 quality_rubric 也未丢');
    const checks = (c.finalize_checks ?? []) as string[];
    ok(Array.isArray(checks) && checks.some((l) => l.includes('工具拒绝 3 次')), 'B-8 finalize_checks 含「工具拒绝 3 次」');
    ok(checks.some((l) => l.includes('步数 8/6')), 'B-9 finalize_checks 行含步数 8/6', String(checks.find((l) => l.includes('工具拒绝')) ?? ''));
    // 收口后执行体写 completion_efficiency：读顶层真源 ⇒ toolDenials=3（此前恒 0）
    recordCompletionEfficiency(db as never, 'f1', { stepsUsed: 8, estimateSteps: 6 });
    const c2 = ctxOf(db, 'f1');
    eq(c2.completion_efficiency?.toolDenials, 3, 'B-10 completion_efficiency.toolDenials 由 0 变 3（正面断言）');
    eq(c2.completion_efficiency?.ratio, 1.33, 'B-11 ratio=8/6=1.33');
    ok(String(c2.completion_quality?.feedback ?? '').includes('工具拒绝 3 次'), 'B-12 efficiency advisory 写进 completion_quality.feedback 含 3 次拒绝', String(c2.completion_quality?.feedback ?? '').slice(-120));
  }

  console.log('\n【C】applyCompletionEfficiency / advisory 纯函数');
  {
    const withTop = { tool_denials: { total: 5, byKind: { illegal_char: 5 } } } as Record<string, unknown>;
    applyCompletionEfficiency(withTop as never, { stepsUsed: 10, estimateSteps: 5 });
    eq((withTop as any).completion_efficiency.toolDenials, 5, 'C-1 顶层 tool_denials=5 ⇒ toolDenials=5');
    const noTop = {} as Record<string, unknown>;
    applyCompletionEfficiency(noTop as never, { stepsUsed: 10, estimateSteps: 5 });
    eq((noTop as any).completion_efficiency.toolDenials, 0, 'C-2 无账 ⇒ 0（不编）');
    const legacy = { completion_quality: { tool_denials: { total: 2 } } } as Record<string, unknown>;
    applyCompletionEfficiency(legacy as never, { stepsUsed: 10, estimateSteps: 5 });
    eq((legacy as any).completion_efficiency.toolDenials, 2, 'C-3 旧账回落 completion_quality.tool_denials');
    const adv = efficiencyAdvisory(buildCompletionEfficiency({ stepsUsed: 10, estimateSteps: 5, toolDenials: 3 }));
    ok(adv.includes('工具拒绝 3 次'), 'C-4 拒绝≥3 ⇒ 效率参考行出现', adv);
    eq(efficiencyAdvisory(buildCompletionEfficiency({ stepsUsed: 5, estimateSteps: 5, toolDenials: 0 })), '', 'C-5 正常范围不刷提示');
  }

  console.log('\n【D】静态接线');
  const cf = readSrc('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
  const ef = readSrc('apps/worker-ant-desktop/src/main/core/exec-finalize.ts');
  const ce = readSrc('apps/worker-ant-desktop/src/main/core/completion-efficiency.ts');
  ok(cf.includes('buildToolDenialLedger(db, taskId, { premature })'), 'D-1 finalize 调 buildToolDenialLedger');
  ok(cf.includes('ctxJson.tool_denials = denialLedger.tool_denials') && cf.includes('ctxJson.steps_ledger = denialLedger.steps_ledger'), 'D-2 两键合入 ctxJson 随最终写回');
  ok(cf.indexOf('ctxJson.tool_denials = denialLedger.tool_denials') < cf.lastIndexOf('UPDATE wa_tasks SET context_json = ?'), 'D-3 合并在最终整列写库之前');
  ok(ef.includes('recordToolDenialLedger(db, taskId)'), 'D-4 run_close 出口仍走 recordToolDenialLedger（同一算法）');
  ok(ce.includes('ctx.tool_denials?.total ?? ctx.completion_quality?.tool_denials?.total'), 'D-5 completion-efficiency 读顶层真源（旧账回落）');

  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
