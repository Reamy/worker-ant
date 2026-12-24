/**
 * rr_zx_20261221_1_s2 —— 里程碑 S2「执行期误判与在场可见性修复」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261221_1.md` §4 S2（目标 / 设计 1–5 / 验收判据 1–4）。
 *
 * 目标偏离三侧（**真实现 + 桩判定器**：桩只替「判定器的模型文本」，prompt 组装/JSON 解析/理由截断/
 * 调用侧判定全走真实现 `evaluateGoalDeviationStep` + `checkGoalDeviation`）：
 *   D-正  `archetype=document`、`hasRealDeliverable=false`、近期工具无写类、35/60 步、近 3 条 assistant 为
 *         本任务同型调研叙述 ⇒ 判据豁免、软重启不允许、`goal_deviation_restarts` 不增、会话无 `[目标偏离提醒]`
 *   D-反  非调研形态（code）偏离、剩余步数充足 ⇒ 仍 abort 且 restart 计数 +1；已写入产物（文档件真在盘上）
 *         ⇒ 既有产出豁免仍生效（`exemptBy='artifact'`），调研豁免不越权
 *   D-边界 非豁免且 `maxSteps-stepCount=5` ⇒ 不 abort、仅 1 次提醒（同一步重复评不写第二行）
 * 另钉：到上限（restarts=2）仍**恒发 abort** 且不再自增（既有不变量）。
 *
 * 在场三侧（`collectPresenceTasks` / `collectPresenceSnapshot` 真实现，临时内存库）：
 *   P-1 `wa_tasks.status='executing'` 且 `wa_jobs` 无对应行（auto-pull 首跑形态）⇒ 在场且字段齐全（7 字段同形）
 *   P-2 同时存在 `resume-ai-task` running 行 ⇒ 同 taskId 只 1 条（union 去重），且有作业行时沿用作业行 `started_at`
 *   P-3 任务转 `completed` / `paused` 且无作业行 ⇒ 返回空（主循环据此发一次 `{ tasks: [] }` 清场）
 *   P-4 起跑回落：无基线 ⇒ 取最近一次进入执行态的 `task.status_changed.occurred_at`；全无 ⇒ `elapsedSec=0`（不编）
 *
 * 静态断言（判据 3 / 4）：
 *   S-1 `main/index.ts` 在场扫描不再仅以 `wa_jobs` 为真源（引用 `collectPresenceSnapshot` / `wa_tasks` 执行态）
 *   S-2 `presence.update` 转发与 `presenceHadTasks` 清场逻辑在案；`PresenceBar.tsx` 消费未退化
 *   S-3 `exec-step.ts` 调研期豁免接线在案、`if (!deviationExempt) {` 四处同判仍在、abort 恒发仍在
 *   S-4 `buildDeviationPrompt` 含「调研/写入前」阶段约束句（marker 钉住）+ phase 行三态（尚未写入/已写入/缺省）
 *
 * ⚠ 不打开真库、不碰生产行为；`__setGoalDeviationJudgeForTest(null)` 在每个用例后复位。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  researchPhaseDeviationExempt,
  goalDeviationSoftRestartAllowed,
  GOAL_DEVIATION_FINAL_REMAINING_STEPS,
  RESEARCH_PHASE_ARCHETYPES,
} from '../apps/worker-ant-desktop/src/main/core/goal-deviation-guard.js';
import { goalDeviationExempt } from '../apps/worker-ant-desktop/src/main/core/readonly-evidence.js';
import { evaluateGoalDeviationStep } from '../apps/worker-ant-desktop/src/main/core/exec-step.js';
import { __setGoalDeviationJudgeForTest, buildDeviationPrompt } from '../apps/worker-ant-desktop/src/main/core/exec-deviation.js';
import { eventBus } from '../apps/worker-ant-desktop/src/main/core/event-bus.js';
import {
  collectPresenceTasks,
  collectPresenceSnapshot,
  PRESENCE_TASK_STATUSES,
} from '../apps/worker-ant-desktop/src/main/core/presence-snapshot.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (a: unknown, b: unknown, label: string): void =>
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);

type AnyDb = {
  prepare: (sql: string) => { get: (...a: unknown[]) => unknown; run: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[] };
  exec: (s: string) => void;
};
const ROOT = path.join(__dirname, '..');
const rd = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

/** 夹具 schema（逐列照 `apps/worker-ant-desktop/src/main/database.ts` DDL 摘取，NOT NULL 照抄）。 */
const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '');
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL DEFAULT '',
  status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', parent_task_id TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL DEFAULT '',
  content TEXT DEFAULT '', token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, type TEXT DEFAULT '',
  name TEXT DEFAULT '', description TEXT DEFAULT '', file_path TEXT, status TEXT DEFAULT 'draft',
  updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL,
  event_type TEXT NOT NULL, aggregate_type TEXT NOT NULL DEFAULT 'task', aggregate_id TEXT NOT NULL,
  aggregate_version INTEGER NOT NULL DEFAULT 1, payload TEXT NOT NULL DEFAULT '{}', metadata TEXT DEFAULT '{}',
  occurred_at TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT DEFAULT '{}', status TEXT DEFAULT 'pending',
  retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3, scheduled_at TEXT, started_at TEXT,
  completed_at TEXT, error TEXT, created_at TEXT DEFAULT (datetime('now')));
`;

const newDb = (): AnyDb => {
  const d = new DatabaseSync(':memory:') as unknown as AnyDb;
  d.exec(SCHEMA);
  return d;
};

let seq = 0;
const addTask = (db: AnyDb, id: string, status: string, ctx: Record<string, unknown> = {}, o: { project?: string; title?: string; updatedAt?: string } = {}): void => {
  db.prepare('INSERT INTO wa_tasks (id, project_id, title, status, context_json, updated_at) VALUES (?,?,?,?,?,?)')
    .run(id, o.project ?? 'p1', o.title ?? `任务 ${id}`, status, JSON.stringify(ctx), o.updatedAt ?? '2026-12-21 03:59:00');
};
const addConv = (db: AnyDb, taskId: string, role: string, content: string, tokens = 0, at = '2026-12-21 03:59:00'): void => {
  db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?,?,?,?,?,?)')
    .run(`c${++seq}`, taskId, role, content, tokens, at);
};
const addTool = (db: AnyDb, taskId: string, name: string): void => addConv(db, taskId, 'tool', `[${name}]\n{"ok":true}`);
const ctxOf = (db: AnyDb, id: string): Record<string, unknown> =>
  JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(id) as { context_json: string }).context_json) as Record<string, unknown>;
const reminderRows = (db: AnyDb, id: string): Array<{ content: string }> =>
  db.prepare("SELECT content FROM wa_task_conversations WHERE task_id = ? AND content LIKE '%[目标偏离提醒]%'").all(id) as Array<{ content: string }>;

/** 本任务同型调研叙述（真标本 9b198186 的近 3 条 assistant 形状）。 */
const RESEARCH_NARRATION = [
  '已读 plans/improve/zx_20261221_1.md §1 与 core/exec-step.ts 的偏离判定段，核对 goalDeviationExempt 的既有判据。',
  '实测本地任务库近 24 小时任务步数分布与缓存命中率，确认调研期尚无产物写入。',
  '正在核对 task-accounting.ts 的 GOAL_DEVIATION_MAX_RESTARTS 与 goal_deviation_restarts 的读写点，稍后写方案。',
];

/** 目标偏离夹具：装一份「调研叙述 + 只读工具行」的上下文，返回 d（喂给真实现 `evaluateGoalDeviationStep`）。 */
function devScope(db: AnyDb, o: {
  id: string;
  archetype: string;
  stepCount: number;
  maxSteps: number;
  ctx?: Record<string, unknown>;
  goal?: string;
}): { d: Record<string, unknown>; controller: AbortController; taskGoal: { goal: string; success_criteria: string } } {
  const taskGoal = { goal: o.goal ?? '出一份新一轮功能优化规划方案（纯规划，不改代码）', success_criteria: '三份里程碑 + 收口里程碑齐备' };
  addTask(db, o.id, 'executing', o.ctx ?? {});
  for (const t of RESEARCH_NARRATION) addConv(db, o.id, 'assistant', t);
  addTool(db, o.id, 'read_file');
  addTool(db, o.id, 'search_content');
  addTool(db, o.id, 'execute_command');
  const controller = new AbortController();
  const d = {
    db, taskId: o.id, projectId: 'p1', archetype: o.archetype,
    stepCount: o.stepCount, maxSteps: o.maxSteps, taskGoal,
    ansClient: null, ctx: undefined, controller,
  };
  return { d, controller, taskGoal };
}

/** 让 eventBus 的 async 派发走完（事件只是内存订阅，无 eventStore 即不落库）。 */
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

async function groupDeviation(): Promise<void> {
  console.log('\n--- D · 目标偏离三侧（真实现 + 桩判定器）---');
  const prompts: string[] = [];
  const stub = (text: string) => (prompt: string): string => { prompts.push(prompt); return text; };
  const DEVIATED_JSON = JSON.stringify({ deviated: true, reason: '最近进展集中在调研与真库实测，未涉及产出纯规划文档' });

  // ══ D-正：调研期豁免（真标本 9b198186 形状）══
  {
    const db = newDb();
    const { d, controller } = devScope(db, { id: 't-doc', archetype: 'document', stepCount: 35, maxSteps: 60 });
    const events: string[] = [];
    const h = (e: { type: string }): void => { events.push(e.type); };
    eventBus.on('task.goal_deviation', h);
    __setGoalDeviationJudgeForTest(stub(DEVIATED_JSON));
    const out = await evaluateGoalDeviationStep(d as never);
    await tick();
    eventBus.off('task.goal_deviation', h);
    __setGoalDeviationJudgeForTest(null);

    eq(out.evaluated, true, 'D-正：判定真的跑了（非「门槛未过」的空转）');
    eq(out.deviated, true, 'D-正：桩判定器给出 deviated=true（非「判定器没返回」）');
    eq(out.exempt, true, 'D-正：命中豁免（既有产出豁免 ∨ 本轮调研期豁免）');
    eq(out.exemptBy, 'research', 'D-正：豁免来源是**调研期豁免**（不是既有产出豁免）');
    eq(out.aborted, false, 'D-正：不 abort（不软重启）');
    eq(out.restarted, false, 'D-正：不自增 goal_deviation_restarts');
    eq(out.reminded, false, 'D-正：不写 [目标偏离提醒] 行');
    eq(controller.signal.aborted, false, 'D-正：controller 未被 abort');
    eq(Number(ctxOf(db, 't-doc').goal_deviation_restarts) || 0, 0, 'D-正：context_json.goal_deviation_restarts 保持 0（不增）');
    eq(reminderRows(db, 't-doc').length, 0, 'D-正：会话无新增 [目标偏离提醒] 行');
    eq(events, [], 'D-正：未发 task.goal_deviation 事件（四处同免）');
    // 判定器输入确实带了「调研阶段」事实（不是只在代码里写了句文案）
    const p = prompts[prompts.length - 1] ?? '';
    ok(p.includes('第 35/60 步') && p.includes('尚未写入'), 'D-正：判定器 prompt 含阶段事实（第 35/60 步 · 尚未写入）');
    ok(p.includes('写入前的调研/读取/实测阶段属正常'), 'D-正：判定器 prompt 含「写入前属正常」约束句');
    // 纯判据正面
    eq(researchPhaseDeviationExempt({ archetype: 'document', hasRealDeliverable: false, recentToolNames: ['read_file', 'bash'], stepCount: 35, maxSteps: 60 }), true, 'D-正纯判据：document 调研期 ⇒ 豁免');
    eq(researchPhaseDeviationExempt({ archetype: 'analysis', hasRealDeliverable: false, recentToolNames: [], stepCount: 10, maxSteps: 60 }), true, 'D-正纯判据：analysis 调研期 ⇒ 豁免');
    eq(researchPhaseDeviationExempt({ archetype: 'research', hasRealDeliverable: false, recentToolNames: [], stepCount: 10, maxSteps: 60 }), true, 'D-正纯判据：research 调研期 ⇒ 豁免');
    eq(goalDeviationSoftRestartAllowed({ deviated: true, exempt: true, stepCount: 35, maxSteps: 60, restarts: 0 }), false, 'D-正：豁免 ⇒ 软重启不允许');
    db.close();
  }

  // ══ D-反：非调研形态偏离、剩余步数充足 ⇒ 仍 abort 且 restart 计数 +1（钉住既有行为）══
  {
    const db = newDb();
    const { d, controller } = devScope(db, { id: 't-code', archetype: 'code', stepCount: 35, maxSteps: 60 });
    const events: string[] = [];
    const h = (e: { type: string }): void => { events.push(e.type); };
    eventBus.on('task.goal_deviation', h);
    __setGoalDeviationJudgeForTest(stub(DEVIATED_JSON));
    const out = await evaluateGoalDeviationStep(d as never);
    await tick();
    eventBus.off('task.goal_deviation', h);
    __setGoalDeviationJudgeForTest(null);

    eq(out.deviated, true, 'D-反：判定给出 deviated=true');
    eq(out.exempt, false, 'D-反：非调研形态 ⇒ 不豁免');
    eq(out.aborted, true, 'D-反：仍 abort（既有行为一字未改）');
    eq(out.restarted, true, 'D-反：restart 计数 +1');
    eq(out.reminded, true, 'D-反：仍写 [目标偏离提醒] 行');
    eq(controller.signal.aborted, true, 'D-反：controller 已 abort');
    eq((controller.signal.reason as Error | undefined)?.message, 'goal_deviation_restart', 'D-反：abort 理由仍是 goal_deviation_restart');
    eq(Number(ctxOf(db, 't-code').goal_deviation_restarts), 1, 'D-反：goal_deviation_restarts 0 → 1（真涨了）');
    eq(reminderRows(db, 't-code').length, 1, 'D-反：提醒行恰 1 条');
    eq(events, ['task.goal_deviation'], 'D-反：task.goal_deviation 事件恰 1 次');
    eq(researchPhaseDeviationExempt({ archetype: 'code', hasRealDeliverable: false, recentToolNames: [], stepCount: 35, maxSteps: 60 }), false, 'D-反纯判据：code ⇒ 不豁免');
    db.close();
  }

  // ══ D-反（已写入产物后）：文档件真在盘上 ⇒ 调研豁免不越权；既有产出豁免仍生效 ══
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr_20261221_1_s2_'));
    const docPath = path.join(dir, 'zx_20261221_1.md');
    fs.writeFileSync(docPath, '# 方案\n\n三份里程碑。\n', 'utf-8');
    const db = newDb();
    const { d, controller } = devScope(db, { id: 't-doc-written', archetype: 'document', stepCount: 35, maxSteps: 60 });
    db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, file_path, status) VALUES (?,?,?,?,?,?,?)")
      .run('dv1', 'p1', 't-doc-written', 'doc', 'zx_20261221_1', docPath, 'draft');
    __setGoalDeviationJudgeForTest(stub(DEVIATED_JSON));
    const out = await evaluateGoalDeviationStep(d as never);
    __setGoalDeviationJudgeForTest(null);

    eq(researchPhaseDeviationExempt({ archetype: 'document', hasRealDeliverable: true, recentToolNames: [], stepCount: 35, maxSteps: 60 }), false,
      'D-反（已写入产物）：researchPhaseDeviationExempt 不成立（有实产物即回落）');
    eq(researchPhaseDeviationExempt({ archetype: 'document', hasRealDeliverable: false, recentToolNames: ['write_file'], stepCount: 35, maxSteps: 60 }), false,
      'D-反（近期有写类工具）：researchPhaseDeviationExempt 不成立');
    eq(researchPhaseDeviationExempt({ archetype: 'document', hasRealDeliverable: false, recentToolNames: [], stepCount: 60, maxSteps: 60 }), false,
      'D-反（已到步数上限）：researchPhaseDeviationExempt 不成立（步数仍受 max_steps 约束）');
    eq(out.exemptBy, 'artifact', 'D-反（已写入产物）：豁免来自**既有产出豁免**（调研豁免不越权）');
    eq(out.aborted, false, 'D-反（已写入产物）：既有豁免仍不免 abort（逐字沿用既有裁定）');
    eq(controller.signal.aborted, false, 'D-反（已写入产物）：未 abort');
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ══ D-边界：非豁免且 maxSteps-stepCount=5 ⇒ 不 abort、仅 1 次提醒 ══
  {
    const db = newDb();
    const { d, controller } = devScope(db, { id: 't-final', archetype: 'code', stepCount: 55, maxSteps: 60 });
    eq(60 - 55, GOAL_DEVIATION_FINAL_REMAINING_STEPS, 'D-边界前置：剩余步数恰等于终局线（5）');
    eq(goalDeviationSoftRestartAllowed({ deviated: true, exempt: false, stepCount: 55, maxSteps: 60, restarts: 0 }), false, 'D-边界纯判据：剩余 5 步 ⇒ 软重启不允许');
    eq(goalDeviationSoftRestartAllowed({ deviated: true, exempt: false, stepCount: 50, maxSteps: 60, restarts: 0 }), true, 'D-边界纯判据：剩余 10 步 ⇒ 软重启允许');
    eq(goalDeviationSoftRestartAllowed({ deviated: true, exempt: false, stepCount: 50, maxSteps: 60, restarts: 2 }), false, 'D-边界纯判据：restarts 到上限 ⇒ 不再允许自增');

    const events: string[] = [];
    const h = (e: { type: string }): void => { events.push(e.type); };
    eventBus.on('task.goal_deviation', h);
    __setGoalDeviationJudgeForTest(stub(DEVIATED_JSON));
    const out = await evaluateGoalDeviationStep(d as never);
    const out2 = await evaluateGoalDeviationStep(d as never); // 同一步重复评：不写第二行
    await tick();
    eventBus.off('task.goal_deviation', h);
    __setGoalDeviationJudgeForTest(null);

    eq(out.deviated, true, 'D-边界：判定给出 deviated=true');
    eq(out.finalPhaseOnly, true, 'D-边界：走「终局只提醒」分支');
    eq(out.aborted, false, 'D-边界：不 abort');
    eq(out.restarted, false, 'D-边界：不自增 goal_deviation_restarts');
    eq(out.reminded, true, 'D-边界：写了提醒');
    eq(out2.reminded, false, 'D-边界：同一步重复评 ⇒ 不写第二行（幂等）');
    eq(controller.signal.aborted, false, 'D-边界：controller 未 abort');
    eq(Number(ctxOf(db, 't-final').goal_deviation_restarts) || 0, 0, 'D-边界：goal_deviation_restarts 保持 0');
    const rows = reminderRows(db, 't-final');
    eq(rows.length, 1, 'D-边界：会话里 [目标偏离提醒] 恰 1 条（两次评也只 1 条）');
    ok((rows[0]?.content ?? '').includes('只提醒、不再重启'), 'D-边界：提醒文案写明「只提醒、不再重启」', rows[0]?.content?.slice(-40));
    eq(events, [], 'D-边界：终局只提醒不发 task.goal_deviation（与「不 abort」同向）');
    db.close();
  }

  // ══ D-上限：restarts 已到 cap ⇒ 仍恒发 abort（到上限必交人工），且不自增 ══
  {
    const db = newDb();
    const { d, controller } = devScope(db, { id: 't-cap', archetype: 'code', stepCount: 35, maxSteps: 60, ctx: { goal_deviation_restarts: 2 } });
    __setGoalDeviationJudgeForTest(stub(DEVIATED_JSON));
    const out = await evaluateGoalDeviationStep(d as never);
    __setGoalDeviationJudgeForTest(null);

    eq(out.exempt, false, 'D-上限：未免');
    eq(out.finalPhaseOnly, false, 'D-上限：到上限不算终局分支（终局分支只在未到上限时只提醒）');
    eq(out.aborted, true, 'D-上限：仍恒发 abort（到上限必交人工的既有不变量）');
    eq(out.restarted, false, 'D-上限：不再自增');
    eq(Number(ctxOf(db, 't-cap').goal_deviation_restarts), 2, 'D-上限：goal_deviation_restarts 停在 2');
    eq(controller.signal.aborted, true, 'D-上限：controller 已 abort');
    db.close();
  }
}

async function groupPresence(): Promise<void> {
  console.log('\n--- P · 在场三侧（collectPresenceTasks 真实现）---');
  const NOW = Date.parse('2026-12-21T04:00:00Z');
  const EXPECTED_KEYS = ['elapsedSec', 'projectId', 'staleSec', 'taskId', 'title', 'tokens', 'updatedAt'];

  // ══ P-1 auto-pull 首跑形态：wa_tasks executing，wa_jobs 无对应行 ══
  {
    const db = newDb();
    addTask(db, 't-auto', 'executing', { run_start_baseline: { runId: 'r1', at: '2026-12-21T03:50:00Z', untracked: [], modified: [] } }, { project: 'p1', title: '规划任务（自动拉起）', updatedAt: '2026-12-21 03:59:00' });
    addConv(db, 't-auto', 'assistant', 'x'.repeat(30), 100);
    addConv(db, 't-auto', 'tool', '[read_file]', 50);
    eq((db.prepare('SELECT COUNT(*) AS c FROM wa_jobs').get() as { c: number }).c, 0, 'P-1 前置：wa_jobs **0 行**（auto-pull 首跑形态）');

    const tasks = collectPresenceTasks(db as never, NOW);
    eq(tasks.length, 1, 'P-1 在场恰 1 项');
    const t = tasks[0]!;
    eq(t.taskId, 't-auto', 'P-1 在场含该 taskId（无作业行也进场）');
    eq(t.projectId, 'p1', 'P-1 projectId 取任务行');
    eq(t.title, '规划任务（自动拉起）', 'P-1 title 取任务行');
    eq(t.tokens, 150, 'P-1 tokens 为 wa_task_conversations 求和');
    eq(t.elapsedSec, 600, 'P-1 elapsedSec 取 run_start_baseline.at（03:50:00Z → 600s）');
    eq(t.staleSec, 60, 'P-1 staleSec 以 updated_at 为心跳锚（03:59:00 → 60s）');
    eq(t.updatedAt, '2026-12-21 03:59:00', 'P-1 updatedAt 取任务行');
    eq(Object.keys(t).sort(), EXPECTED_KEYS, 'P-1 字段与既有 PresenceTask 完全同形（7 键，不多不少）');
    db.close();
  }

  // ══ P-2 union 去重：同 taskId 同时有 running 作业行 ⇒ 只 1 条（沿用作业行 started_at）══
  {
    const db = newDb();
    addTask(db, 't-both', 'executing', { run_start_baseline: { at: '2026-12-21T03:50:00Z' } }, { title: '有作业行', updatedAt: '2026-12-21 03:59:30' });
    db.prepare('INSERT INTO wa_jobs (id, type, payload, status, started_at) VALUES (?,?,?,?,?)')
      .run('j1', 'resume-ai-task', JSON.stringify({ taskId: 't-both', projectId: 'p1' }), 'running', '2026-12-21 03:49:00');

    const tasks = collectPresenceTasks(db as never, NOW);
    const same = tasks.filter((x) => x.taskId === 't-both');
    eq(same.length, 1, 'P-2 union 去重：同 taskId 只 1 条（作业行 ∪ 任务行 不重复）');
    eq(same[0]!.elapsedSec, 660, 'P-2 有作业行时沿用作业行 started_at（03:49:00 → 660s，既有口径）');

    // 再去掉作业行：只剩任务行 ⇒ 仍 1 条（回落 run_start_baseline.at → 600s）
    db.prepare("UPDATE wa_jobs SET status = 'completed' WHERE id = 'j1'").run();
    const after = collectPresenceTasks(db as never, NOW).filter((x) => x.taskId === 't-both');
    eq(after.length, 1, 'P-2 作业行转 completed 后任务行仍进场（不会再掉出去）');
    eq(after[0]!.elapsedSec, 600, 'P-2 无作业行 ⇒ 回落 run_start_baseline.at（600s）');
    db.close();
  }

  // ══ P-3 转 completed / paused 且无作业行 ⇒ 返回空（主循环发一次清场）══
  {
    const db = newDb();
    addTask(db, 't-done', 'executing', { run_start_baseline: { at: '2026-12-21T03:50:00Z' } });
    eq(collectPresenceTasks(db as never, NOW).length, 1, 'P-3 前置：executing 时确在场');
    db.prepare("UPDATE wa_tasks SET status = 'completed' WHERE id = 't-done'").run();
    eq(collectPresenceTasks(db as never, NOW), [], 'P-3 任务转 completed 且无作业行 ⇒ 返回空（主循环发一次 { tasks: [] } 清场）');
    db.prepare("UPDATE wa_tasks SET status = 'paused' WHERE id = 't-done'").run();
    eq(collectPresenceTasks(db as never, NOW), [], 'P-3 任务转 paused 且无作业行 ⇒ 返回空');
    db.close();
  }

  // ══ P-4 起跑回落链：status_changed 事件 → 全无 ⇒ elapsedSec 0（不编）══
  {
    const db = newDb();
    addTask(db, 't-evt', 'executing', {}, { updatedAt: '2026-12-21 03:59:00' });
    db.prepare('INSERT INTO wa_event_log (event_id, event_type, aggregate_id, payload, occurred_at) VALUES (?,?,?,?,?)')
      .run('e1', 'task.status_changed', 't-evt', JSON.stringify({ newStatus: 'executing' }), '2026-12-21 03:45:00');
    let t = collectPresenceTasks(db as never, NOW).find((x) => x.taskId === 't-evt')!;
    eq(t.elapsedSec, 900, 'P-4 无基线 ⇒ 回落最近一次进入执行态的 task.status_changed.occurred_at（03:45:00 → 900s）');

    addTask(db, 't-nostamp', 'executing', {}, { updatedAt: '' });
    t = collectPresenceTasks(db as never, NOW).find((x) => x.taskId === 't-nostamp')!;
    eq(t.elapsedSec, 0, 'P-4 三支全取不到 ⇒ elapsedSec=0（不编假时长），仍如实列在场');

    // 状态集与实现同源
    eq(PRESENCE_TASK_STATUSES, ['planning', 'preparing', 'executing', 'running'], 'P-4 执行态集合 = planning/preparing/executing/running');
    const snap = collectPresenceSnapshot(db as never, NOW);
    eq(snap.tasks.length, snap.runKeys.length, 'P-4 snapshot.runKeys 与 tasks 对齐');
    db.close();
  }
}

function groupStatic(): void {
  console.log('\n--- S · 静态断言（判据 3 / 4）---');
  const idx = rd('apps/worker-ant-desktop/src/main/index.ts');
  const pres = rd('apps/worker-ant-desktop/src/main/core/presence-snapshot.ts');
  const step = rd('apps/worker-ant-desktop/src/main/core/exec-step.ts');
  const dev = rd('apps/worker-ant-desktop/src/main/core/exec-deviation.ts');
  const pb = rd('apps/worker-ant-desktop/renderer/src/components/PresenceBar.tsx');
  const app = rd('apps/worker-ant-desktop/renderer/src/components/AppLayout.tsx');

  // S-1 main/index.ts 换真源
  ok(idx.includes("from './core/presence-snapshot.js'") && idx.includes('collectPresenceSnapshot(db, now)'),
    'S-1 main/index.ts 在场扫描改调 collectPresenceSnapshot（真源已抽出）');
  ok(!idx.includes("SELECT payload, started_at FROM wa_jobs WHERE status = 'running'"), 'S-1 旧的「仅 wa_jobs running」单行取数已不在 index.ts');
  ok(pres.includes("'planning'") && pres.includes("'preparing'") && pres.includes("'executing'") && pres.includes("'running'") && pres.includes('FROM wa_tasks WHERE status IN'),
    'S-1 presence-snapshot 以 wa_tasks 执行态为真源之一');
  ok(pres.includes('FROM wa_jobs WHERE status') && pres.includes('PRESENCE_JOB_TYPES'), 'S-1 作业行真源仍在（union 两路）');
  ok(pres.includes('const seen = new Set<string>()') && pres.includes('if (!tid || seen.has(tid)) continue'), 'S-1 按 taskId union 去重');

  // S-2 presence.update 转发与清场、PresenceBar 消费未退化
  ok(idx.includes("eventBus.emitTransient('presence.update'"), 'S-2 每 20s 广播 presence.update 仍在');
  ok(idx.includes("eventBus.on('presence.update'") && idx.includes("forwardToRenderer('presence.update'"), 'S-2 presence.update 转发注册在案');
  ok(idx.includes('presenceHadTasks') && idx.includes('{ tasks: [] }'), 'S-2 清场逻辑（presenceHadTasks → 发一次空列表）在案');
  ok(idx.includes('presenceTasks') && idx.includes('staleSec'), 'S-2 presenceTasks / staleSec 仍在 index.ts（窗口标题/托盘消费点未动）');
  ok(idx.includes("key = 'ui.presence_minimize'") && idx.includes("key = 'ui.tray_presence_menu'"), 'S-2 在场开关读点未动');
  ok(pb.includes('presence.update') && pb.includes('staleSec') && pb.includes('执行中'), 'S-2 PresenceBar 消费未退化');
  ok(app.includes('<PresenceBar />'), 'S-2 AppLayout 仍挂载 PresenceBar');

  // S-3 exex-step.ts 调研期豁免接线 + 四处同判断 + abort 恒发
  ok(step.includes('researchPhaseDeviationExempt(') && step.includes('goalDeviationSoftRestartAllowed(') && step.includes('goalDeviationFinalPhaseSuffix('),
    'S-3 exec-step.ts 已接入调研期豁免 / 终局保护 / 终局提醒尾注');
  ok(step.includes('const deviationExempt = artifactExempt || researchExempt') && step.includes('if (!deviationExempt) {'),
    'S-3 豁免 = 既有产出豁免 ∨ 调研期豁免，且仍以 if (!deviationExempt) { 为守卫');
  const gi = step.indexOf('if (!deviationExempt) {');
  // 按**配对括号**切出守卫块（不按固定字符窗——窗口长度是位置，会漂）
  let gseg = '';
  if (gi >= 0) {
    let depth = 0;
    for (let j = gi; j < step.length; j++) {
      if (step[j] === '{') depth++;
      else if (step[j] === '}') { depth--; if (depth === 0) { gseg = step.slice(gi, j + 1); break; } }
    }
  }
  ok(gseg.length > 0 && gseg.includes('目标偏离提醒') && gseg.includes("eventBus.emit('task.goal_deviation'") && gseg.includes('goal_deviation_restarts = restarts + 1') && gseg.includes("controller.abort(new Error('goal_deviation_restart'))"),
    'S-3 守卫内四处同判仍在（会话行 / 事件 / 自增 / abort）', `守卫块 ${gseg.length} 字符`);
  ok(step.includes('if (!goalDeviationCapReached(restarts)) {') && step.includes("d.controller.abort(new Error('goal_deviation_restart'))"),
    'S-3 到上限仍恒发 abort（自增受 cap 守卫，abort 不被关进守卫）');
  ok(step.includes('evaluateGoalDeviationStep(d)'), 'S-3 步回调仍调用同一份 evaluateGoalDeviationStep（真源一处）');

  // S-4 buildDeviationPrompt 的 stage 约束句 / phase 行（运行时三态 + 静态签名）
  const pBare = buildDeviationPrompt({ goal: 'g', recentText: 'x' });
  ok(pBare.includes('写入前的调研'), 'S-4 prompt 含「写入前的调研…」约束句（marker 钉住）');
  ok(pBare.includes('不得仅因尚未写入产物或未提及产出判偏离'), 'S-4 约束句全文在场');
  ok(!pBare.includes('产出性写入'), 'S-4 反证：无写类工具且无产物时仍不出现「产出性写入」免责句（旧反例不破）');
  ok(!pBare.includes('**当前阶段**'), 'S-4 phase 缺省 ⇒ 不出现阶段行（旧调用点逐字不变）');
  const pNoWrite = buildDeviationPrompt({ goal: 'g', recentText: 'x', phase: { stepCount: 35, maxSteps: 60, hasWritten: false } });
  ok(pNoWrite.includes('**当前阶段**：第 35/60 步 · 尚未写入'), 'S-4 阶段行：第 N/M 步 · 尚未写入');
  ok(!pNoWrite.includes('本任务已有产物'), 'S-4 尚未写入 ⇒ 不出现「已有产物」免责句');
  const pWritten = buildDeviationPrompt({ goal: 'g', recentText: 'x', phase: { stepCount: 35, maxSteps: 60, hasWritten: true } });
  ok(pWritten.includes('**当前阶段**：第 35/60 步 · 已写入') && pWritten.includes('本任务已有产物（已写入）'),
    'S-4 writeNote 判据已扩为「近期有写类工具 ∨ 已有产物」（hasWritten ⇒ 免责句出现）');
  ok(buildDeviationPrompt({ goal: 'g', recentText: 'x', toolNames: ['write_file'] }).includes('产出性写入（write_file）'),
    'S-4 既有写类工具分支未被改坏');
  ok(/phase\?: \{ stepCount: number; maxSteps: number; hasWritten: boolean \}/.test(dev),
    'S-4 buildDeviationPrompt / checkGoalDeviation 签名含 phase 尾参');
  ok(dev.includes('__setGoalDeviationJudgeForTest'), 'S-4 判定器文本出口接缝在案（rr 用真实现 + 桩判定器）');

  // 既有豁免语义未被顶掉
  eq(goalDeviationExempt({ fullDeviationInput: true, recentToolNames: ['bash'], hasRealDeliverable: false }), false,
    'S-3 既有 goalDeviationExempt 语义未改（无写入无产物 ⇒ 不免）');
  eq(RESEARCH_PHASE_ARCHETYPES, ['document', 'analysis', 'research'], 'S-3 调研期豁免形态表 = document/analysis/research');
}

async function main(): Promise<void> {
  console.log('\n########## zx_20261221_1 S2 · 执行期误判与在场可见性修复 ##########');
  await groupDeviation();
  await groupPresence();
  groupStatic();
  __setGoalDeviationJudgeForTest(null);
}

main().then(() => {
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261221_1_s2: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}).catch((e) => {
  console.error('rr_zx_20261221_1_s2 异常：', e);
  process.exit(1);
});
