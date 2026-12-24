/**
 * zx_20261216_4 S6 多选 ask_user 全链路修复（修 M-05）受控回归。
 *
 * 目标（方案 §S6）：`ask_user({multiSelect:true})` 的标记从暂停咽喉一路透传——
 *   落库 `context_json.awaiting_input.multiSelect` + `task.awaiting_input` 事件顶层字段 →
 *   renderer 类型 → 任务详情复选框 +「确认所选」组合回复 + 回复弹窗预填（可手改）。
 *   不改单选既有行为与问答语义。
 *
 * 覆盖（真调生产 `buildTools` + 真 `ask_user.execute` + 内存真库夹具，零网络零 LLM）：
 *   A 多选正面断言（先无后有）：调用前 `awaiting_input` 不存在、事件 0 条；
 *     调用后落库 `multiSelect === true`、事件顶层 `multiSelect === true`、`asked_at` 同源、
 *     `json_extract` 直查为 1、状态仍 paused、回执仍为 paused。
 *   B 单选默认 false（不改既有语义）：不传 `multiSelect` ⇒ 落库/事件均 false；显式 false 同。
 *   C 门禁路径直调 `persistAwaitingInput`：缺省 normalized 为 false；显式 true 原样透传。
 *   D 源码/类型/UI 静态断言：control 默认 false、executor 两处透传、pause-task 归一化、
 *     electron.d.ts 类型、任务详情复选框 +「确认所选」+ `A + B + …` 组合 + 弹窗预填、单支路保留。
 *   E 棘轮：agent-executor < 4000 行（R-75a）、TaskDetailPage ≤ 2777 行（页面棘轮）。
 *
 * 纪律：判据文案不含失败字形（全量汇总按字形计失败数）；夹具表结构照生产列，不走真实模型。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { stripKeepingLines } from './lib/rr-pins.js';
import { buildTools } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import { persistAwaitingInput } from '../apps/worker-ant-desktop/src/main/core/pause-task.js';
import { eventBus } from '../apps/worker-ant-desktop/src/main/core/event-bus.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

type AnyDb = import('better-sqlite3').Database;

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
const readFile = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const readCode = (rel: string): string => stripKeepingLines(readFile(rel)).join('\n');
const countOf = (s: string, sub: string): number => s.split(sub).length - 1;

/** 夹具库：列照生产 DDL（pauseForDecision 只写 wa_tasks / wa_task_conversations）。 */
const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '');
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT 'p', parent_task_id TEXT DEFAULT '',
  title TEXT DEFAULT '', description TEXT DEFAULT '', status TEXT DEFAULT 'pending', priority INTEGER DEFAULT 0,
  context_json TEXT DEFAULT '{}', depends_on TEXT DEFAULT '', source TEXT DEFAULT 'test',
  acceptance_criteria TEXT DEFAULT '', permission_scope TEXT, quality_score REAL, aggregate_version INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL,
  content TEXT DEFAULT '', tool_calls TEXT, token_count INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_im_notify_log (id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', task_id TEXT DEFAULT '',
  kind TEXT NOT NULL, suppressed INTEGER DEFAULT 0, outcome TEXT DEFAULT '', detail TEXT DEFAULT '', at INTEGER NOT NULL);
`;
const mkdb = (): AnyDb => { const d = new DatabaseSync(':memory:'); d.exec(SCHEMA); return d as unknown as AnyDb; };
const addTask = (db: AnyDb, id: string, status: string, ctx: Record<string, unknown> = {}): void => {
  db.prepare(`INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES (?, 'p1', ?, ?, ?)`)
    .run(id, id, status, JSON.stringify(ctx));
};
const ctxOf = (db: AnyDb, id: string): Record<string, unknown> =>
  JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(id) as { context_json: string }).context_json || '{}') as Record<string, unknown>;
const statusOf = (db: AnyDb, id: string): string =>
  (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(id) as { status: string }).status;

type AskTool = { ask_user: { execute: (a: Record<string, unknown>) => Promise<string> } };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-s6-'));

async function main(): Promise<void> {
  // ═══ A｜多选 ask_user 真调用（先无后有正面断言）═════════════════════════════
  console.log('\n【A】多选 ask_user 真调用：落库 + 事件顶层同传 multiSelect=true');
  {
    const db = mkdb();
    addTask(db, 't-multi', 'executing');
    const events: Array<Record<string, unknown>> = [];
    const h = (e: { data: Record<string, unknown> }) => { events.push(e.data); };
    eventBus.on('task.awaiting_input', h);

    eq(ctxOf(db, 't-multi').awaiting_input, undefined, 'A1 调用前落库无 awaiting_input（先无）');
    eq(events.length, 0, 'A2 调用前事件 0 条（先无）');

    const tools = buildTools({ db } as never, 't-multi', 'p1', dir) as unknown as AskTool;
    const res = await tools.ask_user.execute({
      question: '选哪些主线？（可多选）',
      options: ['A 主线一', 'B 主线二', 'C 主线三'],
      recommendation: '选 A + B：改动面可控',
      multiSelect: true,
    });
    await Promise.resolve();
    eventBus.off('task.awaiting_input', h);

    const ai = ctxOf(db, 't-multi').awaiting_input as Record<string, unknown> | undefined;
    ok(ai !== undefined, 'A3 调用后落库出现 awaiting_input（后有）');
    eq(ai?.multiSelect, true, 'A4 ★ 落库 context_json.awaiting_input.multiSelect === true');
    eq(events.length, 1, 'A5 事件 0→1（task.awaiting_input 恰 1 条）');
    eq(events[0]?.multiSelect, true, 'A6 ★ 事件顶层 multiSelect === true');
    eq(events[0]?.asked_at, ai?.asked_at, 'A7 事件 asked_at 与落库同源（同值，不重算）');
    eq(events[0]?.decision_type, 'ask_user', 'A8 事件 decision_type 语义不变');
    eq(ai?.options, ['A 主线一', 'B 主线二', 'C 主线三'], 'A9 选项原样落库（未被 multiSelect 改动）');
    eq(statusOf(db, 't-multi'), 'paused', 'A10 任务仍落 paused');
    ok(res.includes('"status":"paused"'), 'A11 工具回执仍为 paused（问答语义不变）');
    const jq = db.prepare("SELECT json_extract(context_json, '$.awaiting_input.multiSelect') AS m FROM wa_tasks WHERE id = 't-multi'").get() as { m: number };
    eq(jq.m, 1, 'A12 json_extract 直查 $.awaiting_input.multiSelect === 1');
  }

  // ═══ B｜单选默认 false（既有行为不变）════════════════════════════════════════
  console.log('\n【B】单选默认 false（不传 multiSelect 与显式 false 同）');
  {
    const db = mkdb();
    addTask(db, 't-single', 'executing');
    const events: Array<Record<string, unknown>> = [];
    const h = (e: { data: Record<string, unknown> }) => { events.push(e.data); };
    eventBus.on('task.awaiting_input', h);
    const tools = buildTools({ db } as never, 't-single', 'p1', dir) as unknown as AskTool;
    // zx_20261223_1 S3（计划外夹具修正）：`engine.ask_gate` 缺省开后 `ask_user` 必带建议（trim ≥4 字）；
    //   本组只钉 multiSelect 归一，故按其新前置条件补上 recommendation。
    await tools.ask_user.execute({ question: '选哪项？', options: ['甲', '乙'], recommendation: '选甲：代价最小' });
    await Promise.resolve();

    const ai = ctxOf(db, 't-single').awaiting_input as Record<string, unknown>;
    eq(ai.multiSelect, false, 'B1 ★ 单选未传 multiSelect ⇒ 落库 multiSelect === false');
    eq(events.length, 1, 'B2 单选仍发 1 条 awaiting_input 事件');
    eq(events[0]?.multiSelect, false, 'B3 单选事件顶层 multiSelect === false（不臆造 true）');
    eq(ai.question, '选哪项？', 'B4 单选问题原文不变');
    eq(ai.options, ['甲', '乙'], 'B5 单选选项不变');
    eq(ai.decision_type, 'ask_user', 'B6 单选 decision_type 不变');
    eq(statusOf(db, 't-single'), 'paused', 'B7 单选状态仍为 paused');

    // 显式 false 与缺省同形（同一把尺）
    addTask(db, 't-false', 'executing');
    events.length = 0;
    const tools2 = buildTools({ db } as never, 't-false', 'p1', dir) as unknown as AskTool;
    await tools2.ask_user.execute({ question: '单选项？', options: ['A', 'B'], multiSelect: false, recommendation: '选 A：改动面最小' });
    await Promise.resolve();
    eventBus.off('task.awaiting_input', h);
    eq((ctxOf(db, 't-false').awaiting_input as Record<string, unknown>).multiSelect, false, 'B8 显式 false ⇒ 落库 false');
    eq(events[0]?.multiSelect, false, 'B9 显式 false ⇒ 事件顶层 false');
  }

  // ═══ C｜门禁路径直调 persistAwaitingInput：缺省归一为 false ════════════════
  console.log('\n【C】persistAwaitingInput 归一化（门禁路径缺省 false / 显式 true 透传）');
  {
    const db = mkdb();
    addTask(db, 't-gate', 'paused');
    persistAwaitingInput(db, 't-gate', { question: 'Q', options: ['A'], decision_type: 'path_approval' });
    const ai1 = ctxOf(db, 't-gate').awaiting_input as Record<string, unknown>;
    eq(ai1.multiSelect, false, 'C1 ★ 门禁路径不传 multiSelect ⇒ 落库归一为 false');
    ok(typeof ai1.asked_at === 'string' && ai1.asked_at.length > 0, 'C2 asked_at 仍写入');

    persistAwaitingInput(db, 't-gate', { question: 'Q2', options: ['A', 'B'], decision_type: 'ask_user', multiSelect: true });
    const ai2 = ctxOf(db, 't-gate').awaiting_input as Record<string, unknown>;
    eq(ai2.multiSelect, true, 'C3 ★ 显式 multiSelect=true ⇒ 原样透传入库');
    eq(ai2.question, 'Q2', 'C4 覆盖语义不变（整体覆盖）');
  }

  // ═══ D｜源码 / 类型 / UI 静态断言 ═══════════════════════════════════════════
  console.log('\n【D】源码 / 类型 / UI 静态断言');
  {
    const ctrl = readCode(`${A}/src/main/core/tools/control.ts`);
    ok(ctrl.includes('multiSelect: { type: \'boolean\', description: \'是否允许多选（可选，默认false）\' }'),
      'D1 ask_user schema 的 multiSelect 仍声明「默认false」');
    ok(ctrl.includes('{ multiSelect: args.multiSelect ?? false }'),
      'D2 ask_user 仍以 args.multiSelect ?? false 下传暂停咽喉（单选默认 false）');

    const exec = readCode(`${A}/src/main/core/agent-executor.ts`);
    eq(countOf(exec, 'multiSelect: context.multiSelect === true'), 2,
      'D3 ★ pauseForDecision 两处透传：persistAwaitingInput + task.awaiting_input 事件顶层');
    ok(/persistAwaitingInput\(db, taskId, \{[^\n]*decision_type: decisionType,[^\n]*multiSelect: context\.multiSelect === true/.test(exec),
      'D4 multiSelect 在 persistAwaitingInput 载荷对象内');
    ok(/eventBus\.emit\('task\.awaiting_input',[^\n]*multiSelect: context\.multiSelect === true/.test(exec),
      'D5 multiSelect 在 task.awaiting_input 事件顶层字段');
    ok(exec.includes('（可多选）'), 'D6 IM 待回复提示附「（可多选）」（context.multiSelect === true 时）');
    ok(exec.includes('const pauseForDecision = (decisionType: string, question: string, options: string[] | null, context: Record<string, unknown>, recommendation?: string | null): string =>'),
      'D7 pauseForDecision 签名不变（其他调用方零影响）');

    const pr = readCode(`${A}/src/main/core/pause-task.ts`);
    ok(/input: \{ question: string; options: string\[\]; decision_type: string; recommendation\?: string; multiSelect\?: boolean \}/.test(pr),
      'D8 persistAwaitingInput 载荷类型补 multiSelect?: boolean');
    ok(pr.includes('const payload = { ...input, multiSelect: input.multiSelect === true };')
      && pr.includes('actx.awaiting_input = { ...payload, asked_at: askedAt };'),
      'D9 ★ 落库统一归一为布尔（缺省 false；整体覆盖行原样保留，旧同源断言不裂）');

    const dts = readFile(`${A}/renderer/src/types/electron.d.ts`);
    ok(/multiSelect\?: boolean;/.test(dts), 'D10 electron.d.ts 事件类型补 multiSelect?: boolean');
    const taskEventIdx = dts.indexOf('interface TaskEvent');
    ok(taskEventIdx >= 0 && dts.indexOf('multiSelect?: boolean;', taskEventIdx) > taskEventIdx,
      'D11 multiSelect 位于 TaskEvent 接口内（事件层类型）');

    const page = readFile(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
    ok(page.includes("const awaitMulti = (ctx as { awaiting_input?: { multiSelect?: boolean } }).awaiting_input?.multiSelect === true;"),
      'D12 页面读 awaiting_input.multiSelect 派生 awaitMulti（缺省 false）');
    ok(page.includes('data-await-multi-option') && page.includes('type="checkbox"'),
      'D13 ★ multiSelect 为真时选项渲染为 checkbox（复选）');
    ok(page.includes('data-await-multi-confirm') && page.includes('确认所选（'),
      'D14 ★ 提供「确认所选」组合回复按钮');
    eq(countOf(page, "join(' + ')"), 2,
      'D15 ★ 选中项按 A + B + … 文本组合（确认所选 + 回复并恢复两处预填）');
    ok(page.includes('（多选：已勾选组合已预填，可手改）') && page.includes('已按勾选组合预填（A + B），可手改后点「回复并恢复」'),
      'D16 ★ 回复弹窗标明预填且保留可手改（textarea 绑 replyText）');
    ok(page.includes('onClick={() => { setReplyText(o); setShowReply(true); }}'),
      'D17 单选分支原样保留（点选项直接预填单项，语义不变）');
    ok(page.includes('awaiting_input?: { question?: string; options?: string[]; decision_type?: string; recommendation?: string }'),
      'D18 既有 awaiting_input 内联类型原样保留（前序断言不裂）');
    ok(page.includes('setAwaitPicked([])'), 'D19 回复成功后清空已勾选项');
  }

  // ═══ E｜棘轮 ═════════════════════════════════════════════════════════════════
  console.log('\n【E】行数棘轮');
  {
    const execLines = readFile(`${A}/src/main/core/agent-executor.ts`).split('\n').length;
    ok(execLines < 4000, 'E1 agent-executor 行数仍守 R-75a < 4000', `lines=${execLines}`);
    const pageLines = readFile(`${A}/renderer/src/pages/TaskDetailPage.tsx`).split('\n').length - 1;
    ok(pageLines <= 2777, 'E2 TaskDetailPage 行数不超页面棘轮（≤2777）', `lines=${pageLines}`);
  }

  console.log(`\n[rr_zx_20261216_4_s6] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
