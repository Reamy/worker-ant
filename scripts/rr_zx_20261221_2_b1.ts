/**
 * rr_zx_20261221_2_b1 —— 修复轮 B1「单步输出截断不应当最终答复 + 文档类完成门」（M-12 / M-20）受控回归。
 *
 * 分组：
 *   A  `runSteppedLoop`（真实现）：
 *      正——首步 finishReason='length' 无可工具调用 → 不结束循环、追加续步提示、第二步 stop 后结束（steps=2、truncatedSteps=1）；
 *      反——finishReason='stop' 无工具 → 仍一步收口（旧行为不破）；
 *      边界——连续 length 直到 maxSteps → 不超步数上限、truncatedSteps=maxSteps、有界结束；
 *      compact 仍被调用（length 续步前调用 compact，之后才追加提示；最终答复后不压）。
 *   B  `documentDeliverableGate`（真实现 + 真 initDatabase 临时库）：
 *      夹具 A archetype=document 仅有 code 交付物 → ok=false；夹具 B 有 doc 交付物 → ok=true；
 *      archetype=code → 恒 ok=true（不涉文档门）。
 *   C  静态接线：run-stream-sdk/exec-step 的 [输出截断] 提示仍保留；exec-finalize 在标 completed 前调用
 *      `documentDeliverableGate(db, taskId, archetype)` 且不通过时置 goal_achieved=false 并暂停。
 */
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { runSteppedLoop, LENGTH_TRUNCATION_CONTINUE_PROMPT } from '../apps/worker-ant-desktop/src/main/core/run-step-loop.js';
import { documentDeliverableGate } from '../apps/worker-ant-desktop/src/main/core/document-deliverable-gate.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (a: unknown, b: unknown, label: string): void =>
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
const ROOT = path.join(__dirname, '..');
const rd = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

async function groupA(): Promise<void> {
  console.log('\n【A】runSteppedLoop length 续步');
  let calls = 0; let compactions = 0; let sawPrompt = false;
  const r = await runSteppedLoop({
    messages: [{ role: 'user', content: 'go' }] as never,
    maxSteps: 4,
    runStep: async (msgs) => {
      calls += 1;
      if (calls === 1) {
        return { newMessages: [{ role: 'assistant', content: '截断文本' }] as never, text: '截断文本', usage: { promptTokens: 10, completionTokens: 8 }, finishReason: 'length' };
      }
      if (calls === 2) {
        sawPrompt = msgs.some((m: { role?: string; content?: unknown }) => m.role === 'user' && String(m.content).includes(LENGTH_TRUNCATION_CONTINUE_PROMPT.slice(0, 12)));
        return { newMessages: [{ role: 'assistant', content: 'final' }] as never, text: 'final', usage: { promptTokens: 10, completionTokens: 2 }, finishReason: 'stop' };
      }
      return { newMessages: [], text: '', finishReason: 'stop' };
    },
    compact: (msgs) => { compactions += 1; return msgs; },
  });
  eq(calls, 2, 'A-1 length 无工具步不终止循环：第二步 stop 后才结束（calls=2）');
  ok(sawPrompt, 'A-2 第二步 messages 含续步提示（要求分段 write_file）');
  ok(LENGTH_TRUNCATION_CONTINUE_PROMPT.includes('write_file') && LENGTH_TRUNCATION_CONTINUE_PROMPT.includes('截断'), 'A-3 续步提示文案含「截断」「write_file」');
  eq(r.steps, 2, 'A-4 steps=2');
  eq(r.truncatedSteps, 1, 'A-5 truncatedSteps=1');
  eq(r.lastText, 'final', 'A-6 lastText 取最后一步');
  eq(compactions, 1, 'A-7 length 续步前调 compact 1 次（最终 stop 后不压）');
  ok(r.text.includes('截断文本') && r.text.includes('final'), 'A-8 text 含两步文本拼接');

  // 反：正常 stop 仍一步收口
  let stopCalls = 0;
  const stopRun = await runSteppedLoop({
    messages: [] as never, maxSteps: 10,
    runStep: async () => { stopCalls += 1; return { newMessages: [{ role: 'assistant', content: 'final' }] as never, text: 'final', finishReason: 'stop' }; },
  });
  ok(stopCalls === 1 && stopRun.steps === 1 && stopRun.truncatedSteps === 0, 'A-9 finishReason=stop 仍一步收口（旧行为不破）');

  // 边界：连续 length 至 maxSteps 有界结束
  let lenCalls = 0;
  const capped = await runSteppedLoop({
    messages: [] as never, maxSteps: 3,
    runStep: async () => { lenCalls += 1; return { newMessages: [{ role: 'assistant', content: 'x' }] as never, text: 'x', finishReason: 'length' }; },
  });
  ok(lenCalls === 3 && capped.steps === 3 && capped.truncatedSteps === 3, 'A-10 连续 length 到 maxSteps 有界结束（不超上限）', `calls=${lenCalls} steps=${capped.steps} trunc=${capped.truncatedSteps}`);
}

function groupB(): void {
  console.log('\n【B】documentDeliverableGate 文档类完成门');
  const dir = fs.mkdtempSync(path.join(ROOT, 'data', 'tmp_b1_rr_'));
  const db = initDatabase(dir) as unknown as {
    prepare: (sql: string) => { get: (...a: unknown[]) => unknown; run: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[] };
    exec: (sql: string) => unknown;
  };
  try {
    db.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p-b1', 'B1 项目', 'active')").run();
    const mk = (id: string) => db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json, parent_task_id, depends_on, priority) VALUES (?,?,?,?,?,?,?,?)").run(id, 'p-b1', id, 'executing', '{}', '', '', 0);
    mk('T-DOC-CODEONLY'); mk('T-DOC-WITH-DOC'); mk('T-CODE');
    const del = (id: string, taskId: string, type: string, status = 'completed') =>
      db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, name, type, file_path, status) VALUES (?,?,?,?,?,?,?)").run(id, 'p-b1', taskId, id, type, `/tmp/${id}`, status);
    del('D1', 'T-DOC-CODEONLY', 'code');
    del('D2', 'T-DOC-CODEONLY', 'code');
    del('D3', 'T-DOC-WITH-DOC', 'doc');
    del('D4', 'T-CODE', 'code');

    const gA = documentDeliverableGate(db as never, 'T-DOC-CODEONLY', 'document');
    ok(gA.ok === false && typeof gA.reason === 'string', 'B-1 document + 仅 code 交付物 ⇒ ok=false', JSON.stringify(gA));
    const gB = documentDeliverableGate(db as never, 'T-DOC-WITH-DOC', 'document');
    ok(gB.ok === true, 'B-2 document + 有 doc 交付物 ⇒ ok=true', JSON.stringify(gB));
    const gC = documentDeliverableGate(db as never, 'T-CODE', 'code');
    ok(gC.ok === true, 'B-3 archetype=code ⇒ 恒 ok=true（不涉文档门）', JSON.stringify(gC));
    // 边界：doc 交付物已 retired 不算在册交付
    db.prepare("UPDATE wa_deliverables SET status = 'retired' WHERE id = 'D3'").run();
    const gD = documentDeliverableGate(db as never, 'T-DOC-WITH-DOC', 'document');
    ok(gD.ok === false, 'B-4 doc 交付物全部 retired ⇒ ok=false（不计在册）', JSON.stringify(gD));
  } finally {
    try { db.exec('PRAGMA foreign_keys = OFF'); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function groupC(): void {
  console.log('\n【C】静态接线');
  const ef = rd('apps/worker-ant-desktop/src/main/core/exec-finalize.ts');
  const gateAt = ef.indexOf('documentDeliverableGate(db, taskId, archetype)');
  const compAt = ef.indexOf("UPDATE wa_tasks SET status = 'completed'");
  ok(gateAt > 0, 'C-1 exec-finalize 调用 documentDeliverableGate(db, taskId, archetype)');
  ok(gateAt > 0 && compAt > 0 && gateAt < compAt, 'C-2 文档门位于 UPDATE status=completed 之前');
  ok(/documentDeliverableGate[\s\S]{0,900}markGoalNotAchieved\(gCtx\)/.test(ef.slice(Math.max(0, gateAt - 200))), 'C-3 文档门不通过时经 markGoalNotAchieved 置 goal_achieved=false（同一写口）');
  ok(/documentDeliverableGate[\s\S]{0,1600}PAUSE_REASON_QUALITY_BELOW_BAR/.test(ef.slice(Math.max(0, gateAt - 200))), 'C-4 文档门不通过时走既有暂停口（PAUSE_REASON_QUALITY_BELOW_BAR）');
  const sdk = rd('apps/worker-ant-desktop/src/main/core/exec-step.ts');
  ok(sdk.includes('[输出截断] 本步输出达到单步上限'), 'C-5 [输出截断] 会话提示仍保留');
  const loop = rd('apps/worker-ant-desktop/src/main/core/run-step-loop.ts');
  ok(loop.includes("=== 'length'") && loop.includes('LENGTH_TRUNCATION_CONTINUE_PROMPT'), 'C-6 run-step-loop 识别 length 并追加续步提示');
}

async function main(): Promise<void> {
  console.log('\n########## zx_20261221_2 B1 · 截断步不终局 + 文档类完成门 ##########');
  await groupA();
  groupB();
  groupC();
}
main().then(() => {
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261221_2_b1: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}).catch((e) => { console.error('rr_zx_20261221_2_b1 异常：', e); process.exit(1); });
