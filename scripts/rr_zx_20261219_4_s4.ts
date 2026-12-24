/**
 * zx_20261219_4 S4 受控回归 —— 步级浪费账与上屏（方案 §四 S4）。
 *
 * 覆盖（真源直引）：
 *   A `buildStepWaste` 纯函数：四类互斥（denied > tool_error > build_failed > repeat）、重复口径、cap、空账、脏输入；
 *   B `wasteCheckLine`：全 0/0 步不出行；有账出单行含计数与占比；
 *   C `wasteForTask` + 端到端 finalize：finalize_checks 含「浪费步」行；recordCompletionEfficiency 后
 *       `completion_efficiency.waste` 落盘且计数精确（拒绝 1 / 工具错误 1 / 构建失败 1 / 重复 1）；
 *   D 上屏：`efficiencyTextOf` 有新 waste / 旧任务无 waste / 无 stepsUsed 三态；TaskCompletionDigest 渲染行；
 *   E 静态接线：两收口出口都调 wasteCheckLine；executor run_close 传 wasteForTask；行数棘轮保持。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { buildTools } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import { buildStepWaste, wasteCheckLine, wasteForTask } from '../apps/worker-ant-desktop/src/main/core/step-waste.js';
import { recordCompletionEfficiency } from '../apps/worker-ant-desktop/src/main/core/completion-efficiency.js';
import { efficiencyTextOf } from '../apps/worker-ant-desktop/renderer/src/components/task/TaskCompletionDigest.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261219-4-s4-'));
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

async function main(): Promise<void> {
  console.log('\n【A】buildStepWaste 纯函数');
  {
    const w = buildStepWaste({
      stepsUsed: 10,
      denials: { total: 2, byKind: { illegal_char: 1, not_in_whitelist: 1 }, calls: 5, ok: 3 },
      commandFailures: { total: 1, byKind: { test: 1 }, samples: [] },
      toolRows: [
        '[read_file] {"error":"文件不存在或不可读"}',            // tool_error
        '[read_file] # notes line',                              // 正常
        '[read_file] # notes line',                              // repeat_call
        '[bash] {"error":"x","deny_kind":"illegal_char"}',       // 对话里的拒绝行不计（denied 以 runtime 单源）
        '[bash] {"error":"Command failed: pnpm test"}',          // shell 错误归 build_failed 单源，不在此计
        '[ask_user] {"error":"用户已批准你的请求"}',              // ask_user 批准载荷不是错误
      ],
    });
    eq({ denied: w.denied, tool_error: w.tool_error, build_failed: w.build_failed, repeat_call: w.repeat_call }, { denied: 2, tool_error: 1, build_failed: 1, repeat_call: 1 }, 'A-1 四类互斥计数精确');
    eq(w.byKind, { illegal_char: 1, not_in_whitelist: 1 }, 'A-2 byKind 透传');
    eq({ wastedSteps: w.wastedSteps, wastedRate: w.wastedRate }, { wastedSteps: 5, wastedRate: 0.5 }, 'A-3 wastedSteps=5 / rate=0.5');
    const dupErr = buildStepWaste({ stepsUsed: 5, toolRows: ['[edit_file] {"error":"old_string未在文件中找到"}', '[edit_file] {"error":"old_string未在文件中找到"}'] });
    eq({ tool_error: dupErr.tool_error, repeat_call: dupErr.repeat_call }, { tool_error: 2, repeat_call: 0 }, 'A-4 错误行重复只归 tool_error（不重复计 repeat）');
    const cap = buildStepWaste({ stepsUsed: 2, denials: { total: 3, byKind: { a: 3 }, calls: 3, ok: 0 } });
    eq({ wastedSteps: cap.wastedSteps, wastedRate: cap.wastedRate }, { wastedSteps: 2, wastedRate: 1 }, 'A-5 wastedSteps 不超过实际步数');
    const empty = buildStepWaste({ stepsUsed: 0 });
    eq([empty.wastedSteps, empty.wastedRate], [0, null], 'A-6 stepsUsed=0 ⇒ wastedRate null（不编 0）');
    const bad = buildStepWaste({ stepsUsed: 3, toolRows: ['[read_file] {bad json', 'garbage', '', '[bash] {"error":"x"}'] as string[] });
    eq([bad.tool_error, bad.repeat_call], [0, 0], 'A-7 脏行/坏 JSON/无关文本不抛、不误计');
  }

  console.log('\n【B】wasteCheckLine 收口行');
  const line = wasteCheckLine({ stepsUsed: 10, denied: 2, tool_error: 1, build_failed: 1, repeat_call: 1, wastedSteps: 5, wastedRate: 0.5, byKind: {} });
  ok(line.includes('浪费步') && line.includes('拒绝 2') && line.includes('工具错误 1') && line.includes('构建/测试失败 1') && line.includes('重复结果 1') && line.includes('合计 5 步') && line.includes('占 50%'), 'B-1 单行含全部计数与占比', line);
  eq(wasteCheckLine(buildStepWaste({ stepsUsed: 10 })), '', 'B-2 无浪费 ⇒ 空串不出行');
  eq(wasteCheckLine(null), '', 'B-3 null ⇒ 空串');

  console.log('\n【C】wasteForTask + 端到端 finalize + completion_efficiency.waste 落盘');
  {
    const db = mkdb();
    const work = fs.mkdtempSync(path.join(tmpRoot, 'wd-'));
    const out = path.join(work, 'out.md');
    fs.writeFileSync(out, '# out\n' + 'w'.repeat(1200));
    db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p-w', 'P', ?) ON CONFLICT(id) DO UPDATE SET working_dir = excluded.working_dir").run(work);
    const ctx = { archetype: 'code', steps_total: 10, execution_metrics: { stepsUsed: 10, totalTokens: 5000 }, tokens_used: 5000, budget_max_tokens: 100000, max_steps: 50, task_estimate: { steps: 6 } };
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, status, context_json) VALUES ('w1', 'p-w', '最终任务', 'd', 'executing', ?)").run(JSON.stringify(ctx));
    for (let i = 0; i < 3; i++) db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES (?, 'w1', 'assistant', '完成', 0)").run(`w-a${i}`);
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('w-t0', 'w1', 'tool', '[write_file] {\"ok\":true,\"path\":\"out.md\"}', 0)").run();
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('w-t1', 'w1', 'tool', '[read_file] {\"error\":\"文件不存在或不可读: x\"}', 0)").run();
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('w-t2', 'w1', 'tool', '[list_files] [\"a\",\"b\"]', 0)").run();
    db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content, token_count) VALUES ('w-t3', 'w1', 'tool', '[list_files] [\"a\",\"b\"]', 0)").run();
    db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, status, file_path) VALUES ('w-d1', 'p-w', 'w1', 'doc', 'out', 'completed', ?)").run(out);
    // 拒绝 1（runtime_evidence）+ 构建失败 1（execute_command ok=0 deny null，command=pnpm test）
    db.prepare("INSERT INTO wa_task_runtime_evidence (id, task_id, tool, command, ok, exit_code, deny_reason, created_at) VALUES ('w-ev1', 'w1', 'bash', 'for x', 0, 1, 'deny_kind=illegal_char; x', datetime('now'))").run();
    db.prepare("INSERT INTO wa_task_runtime_evidence (id, task_id, tool, command, ok, exit_code, deny_reason, created_at) VALUES ('w-ev2', 'w1', 'execute_command', 'pnpm test', 0, 1, NULL, datetime('now'))").run();
    const w = wasteForTask(db as never, 'w1');
    eq({ denied: w.denied, tool_error: w.tool_error, build_failed: w.build_failed, repeat_call: w.repeat_call, stepsUsed: w.stepsUsed }, { denied: 1, tool_error: 1, build_failed: 1, repeat_call: 1, stepsUsed: 10 }, 'C-1 wasteForTask 四项各 1、步数 10');
    const tools = buildTools({ db, dataDir: path.join(tmpRoot, 'data') } as never, 'w1', 'p-w', work) as unknown as Record<string, { execute: (a: unknown) => Promise<string> }>;
    const resp = JSON.parse(await tools.finalize_task!.execute({ summary: '完成并验证', quality: 'excellent' })) as { error?: string };
    ok(!resp.error, 'C-2 finalize_task 无错误', resp.error ?? '');
    const c = ctxOf(db, 'w1');
    const checks = (c.finalize_checks ?? []) as string[];
    ok(checks.some((l) => l.includes('浪费步') && l.includes('拒绝 1') && l.includes('重复结果 1')), 'C-3 finalize_checks 含浪费步行', String(checks.find((l) => l.includes('浪费步')) ?? ''));
    recordCompletionEfficiency(db as never, 'w1', { stepsUsed: 10, estimateSteps: 6 });
    const c2 = ctxOf(db, 'w1');
    const cw = c2.completion_efficiency?.waste;
    eq({ denied: cw?.denied, tool_error: cw?.tool_error, build_failed: cw?.build_failed, repeat_call: cw?.repeat_call, wastedSteps: cw?.wastedSteps }, { denied: 1, tool_error: 1, build_failed: 1, repeat_call: 1, wastedSteps: 4 }, 'C-4 completion_efficiency.waste 落盘计数精确');
    eq(c2.completion_efficiency?.toolDenials, 1, 'C-5 S3 的 toolDenials 仍为 1');
    ok(c2.tool_denials != null && c2.steps_ledger != null && c2.engine_quality != null, 'C-6 兄弟键（S1/S2/S3 账）仍在');
  }

  console.log('\n【D】上屏 efficiencyTextOf');
  const t1 = efficiencyTextOf({ stepsUsed: 107, estimateSteps: 55, ratio: 1.95, toolDenials: 5, waste: { denied: 5, tool_error: 0, build_failed: 0, repeat_call: 0, wastedSteps: 5 } });
  ok(!!t1 && t1.includes('步数 107/55（1.95×）') && t1.includes('撞墙 5 步') && t1.includes('拒绝 5'), 'D-1 新任务含步数/倍率/撞墙', t1 ?? '');
  const t2 = efficiencyTextOf({ stepsUsed: 10, estimateSteps: 5, ratio: 2, toolDenials: 3 });
  ok(!!t2 && t2.includes('工具拒绝 3') && !t2.includes('撞墙'), 'D-2 旧任务无 waste 键：只写步数 + 工具拒绝（不编 0）', t2 ?? '');
  eq(efficiencyTextOf({}), null, 'D-3 无 stepsUsed ⇒ null 不显示');
  eq(efficiencyTextOf(null), null, 'D-4 null ⇒ null');
  const digestSrc = readSrc('apps/worker-ant-desktop/renderer/src/components/task/TaskCompletionDigest.tsx');
  const detailSrc = readSrc('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  ok(digestSrc.includes('completion-efficiency-line') && digestSrc.includes('efficiencyTextOf'), 'D-5 完成摘要渲染效率行');
  ok(detailSrc.includes('completionEfficiency: (ctx as { completion_efficiency?: unknown }).completion_efficiency'), 'D-6 任务详情页传 completion_efficiency');
  ok(detailSrc.split('\n').length - 1 <= 2777, 'D-7 TaskDetailPage 行数 ≤2777', String(detailSrc.split('\n').length - 1));

  console.log('\n【E】静态接线与行数');
  const cf = readSrc('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
  const ef = readSrc('apps/worker-ant-desktop/src/main/core/exec-finalize.ts');
  const ae = readSrc('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  const ce = readSrc('apps/worker-ant-desktop/src/main/core/completion-efficiency.ts');
  ok(cf.includes('wasteCheckLine(wasteForTask(db, taskId, ctxJson))'), 'E-1 finalize 出口加浪费步行');
  ok(ef.includes('wasteCheckLine(wasteForTask(db, taskId))'), 'E-2 run_close 出口同尺');
  ok(ce.includes('input.waste') && ce.includes('wasteForTask'), 'E-3 completion-efficiency 写 waste 并导出 wasteForTask');
  ok(ae.includes('waste: wasteForTask(db, taskId, ctxJson)'), 'E-4 executor run_close 传 waste');
  ok(ae.split('\n').length - 1 <= 3998, 'E-5 agent-executor 行数未增（≤3998）', String(ae.split('\n').length - 1));

  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
