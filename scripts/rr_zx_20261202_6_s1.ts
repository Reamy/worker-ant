/**
 * zx_20261202_6 S1 受控回归 —— 「父账 · 停摆」。
 *
 * 覆盖两组（对应方案 §4 S1）：
 *   A 父任务收口：父任务只读不写、四个子任务各交 1 件 doc ⇒ “自身 ∪ 后代”产出计数 > 0；
 *     `completionCapFloors` 的 document 类封顶不再误压 45；无子/无产出的反例仍压 45；
 *     有子任务时的“本轮零写入”封顶同样豁免。
 *   B 停摆说明：父 `children_incomplete` + 子 `awaiting_input` ⇒ 不写停摆说明（等用户答复不是“子树全停”）；
 *     子 `quality_below_bar` ⇒ 仍写停摆说明；`stallNoticeText` 对真停子任务仍说“不会自动恢复”。
 *
 * 纪律：直引生产真实现；断言文案不含失败字形；不新增 build 钉字面量；`checkBuildPins(ok)` 不传 distDir。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { taskOwnTreeDeliverableCount } from '../apps/worker-ant-desktop/src/main/core/deliverable-attribution.js';
import { completionCapFloors } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import {
  noticeStalledWaitingParents,
  stallNoticeText,
  SELF_HEALING_LOGS_DDL,
} from '../apps/worker-ant-desktop/src/main/core/self-healing-monitor.js';
import { recordedPauseNote, PAUSE_REASON_CHILDREN_INCOMPLETE, PAUSE_REASON_AWAITING_INPUT, PAUSE_REASON_QUALITY_BELOW_BAR } from '../apps/worker-ant-desktop/src/main/core/pause-reason.js';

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
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT DEFAULT '', description TEXT DEFAULT '',
  status TEXT DEFAULT 'pending', context_json TEXT DEFAULT '{}', priority INTEGER DEFAULT 0,
  depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '', source TEXT DEFAULT 'test',
  acceptance_criteria TEXT DEFAULT '', position_id TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, type TEXT NOT NULL,
  name TEXT DEFAULT '', description TEXT DEFAULT '', file_path TEXT, registry_id TEXT,
  status TEXT DEFAULT 'draft', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT,
  is_primary INTEGER DEFAULT 0, acceptance_verified INTEGER DEFAULT 0, verified_via TEXT);
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL,
  content TEXT DEFAULT '', tool_calls TEXT, token_count INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL,
  event_type TEXT NOT NULL, aggregate_type TEXT NOT NULL, aggregate_id TEXT NOT NULL,
  aggregate_version INTEGER NOT NULL DEFAULT 1, payload TEXT NOT NULL DEFAULT '{}',
  metadata TEXT DEFAULT '{}', occurred_at TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_audit_events (id TEXT PRIMARY KEY, actor_kind TEXT NOT NULL DEFAULT '',
  actor_ref TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '', detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT DEFAULT (datetime('now')));
` + SELF_HEALING_LOGS_DDL;

function mkdb(): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  return d as unknown as AnyDb;
}
let seq = 0;
function addTask(db: AnyDb, id: string, status: string, parent = '', ctx: Record<string, unknown> = {}): void {
  db.prepare('INSERT INTO wa_tasks (id, project_id, title, status, parent_task_id, context_json) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, 'proj', id, status, parent, JSON.stringify(ctx));
}
function addDoc(db: AnyDb, dbTaskId: string, filePath: string): string {
  const id = `d${++seq}`;
  db.prepare("INSERT INTO wa_deliverables (id, project_id, task_id, type, name, file_path, status) VALUES (?, 'proj', ?, 'doc', ?, ?, 'completed')")
    .run(id, dbTaskId, id, filePath);
  return id;
}
function ctxOf(db: AnyDb, id: string): Record<string, unknown> {
  const r = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(id) as { context_json?: string } | undefined;
  try { return JSON.parse(r?.context_json || '{}') as Record<string, unknown>; } catch { return {}; }
}
function convCount(db: AnyDb, id: string): number {
  const r = db.prepare('SELECT COUNT(*) AS c FROM wa_task_conversations WHERE task_id = ? AND content LIKE \'[停摆]%\'').get(id) as { c?: number } | undefined;
  return Number(r?.c) || 0;
}
function healingCount(db: AnyDb): number {
  const r = db.prepare('SELECT COUNT(*) AS c FROM wa_self_healing_logs').get() as { c?: number } | undefined;
  return Number(r?.c) || 0;
}

function main(): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr_zx_20261202_6_s1_'));
  try {
    console.log('\n=== zx_20261202_6 S1 父任务自身∪后代产出 ===');
    {
      const db = mkdb();
      const f1 = path.join(tmp, 'child1.md');
      const f2 = path.join(tmp, 'child2.md');
      fs.writeFileSync(f1, '# child 1\n');
      fs.writeFileSync(f2, '# child 2\n');
      addTask(db, 'p', 'paused');
      addTask(db, 'c1', 'completed', 'p');
      addTask(db, 'c2', 'completed', 'p');
      addTask(db, 'other', 'completed');
      addDoc(db, 'c1', f1);
      addDoc(db, 'c2', f2);
      addDoc(db, 'other', path.join(tmp, 'other.md'));

      eq(taskOwnTreeDeliverableCount(db, 'p'), 2, 'A1 父任务自身∪后代计数包含两件子任务产出');
      eq(taskOwnTreeDeliverableCount(db, 'c1'), 1, 'A2 子任务只数自己');
      eq(taskOwnTreeDeliverableCount(db, 'other'), 1, 'A3 无关任务不被父树计入');
      eq(taskOwnTreeDeliverableCount(db, 'missing'), 0, 'A4 未知任务返回 0（不抛）');

      const caps = completionCapFloors(db, {
        taskId: 'p', workingDir: tmp, archetype: 'document',
        hasDeliverables: taskOwnTreeDeliverableCount(db, 'p') > 0,
      });
      eq(caps.cap, 95, 'A5 父任务有后代产出 ⇒ document 类封顶不再压 45');
      ok(!caps.typeNote.includes('document类无产出物'), 'A6 反证：不再写“父任务无产出物”注记', caps.typeNote);

      const capsRun = completionCapFloors(db, {
        taskId: 'p', workingDir: tmp, archetype: 'document',
        hasDeliverables: true,
        runArtifacts: { mutations: 0, newDeliverables: 0 },
      });
      eq(capsRun.cap, 95, 'A7 有子任务 ⇒ 本轮零写入不压降（与 childCount 豁免同向）');
      ok(!capsRun.typeNote.includes('本轮无新增产出'), 'A8 反证：不写“本轮无新增产出”注记', capsRun.typeNote);
    }

    console.log('\n=== zx_20261202_6 S1 反例仍压 45 ===');
    {
      const db = mkdb();
      addTask(db, 'lonely', 'paused');
      const caps = completionCapFloors(db, {
        taskId: 'lonely', workingDir: tmp, archetype: 'document',
        hasDeliverables: taskOwnTreeDeliverableCount(db, 'lonely') > 0,
      });
      eq(caps.cap, 45, 'B1 无子/无产出的 document 任务仍压 45');
      ok(caps.typeNote.includes('document类无产出物'), 'B2 注记仍如实点名该封顶', caps.typeNote);

      const capsRun = completionCapFloors(db, {
        taskId: 'lonely', workingDir: tmp, archetype: 'document',
        hasDeliverables: false,
        runArtifacts: { mutations: 0, newDeliverables: 0 },
      });
      eq(capsRun.cap, 45, 'B3 无子任务 + 本轮零写入仍压 45');
      ok(capsRun.typeNote.includes('本轮无新增产出'), 'B4 注记仍如实点名该封顶', capsRun.typeNote);
      ok(capsRun.typeNote.includes('document类无产出物') && capsRun.typeNote.includes('本轮无新增产出'), 'B5 同一反例可同时命中两道封顶（两因都可见）', capsRun.typeNote);
    }

    console.log('\n=== zx_20261202_6 S1 停摆说明区分“等用户回复” ===');
    {
      const db = mkdb();
      addTask(db, 'pWait', 'paused', '', { pause_reason: PAUSE_REASON_CHILDREN_INCOMPLETE });
      addTask(db, 'w1', 'paused', 'pWait', { pause_reason: PAUSE_REASON_AWAITING_INPUT });
      const r1 = noticeStalledWaitingParents(db as never);
      eq(r1.noticed, [], 'C1 子任务 awaiting_input ⇒ 父不写停摆说明');
      eq(recordedPauseNote(JSON.stringify(ctxOf(db, 'pWait'))), '', 'C2 父 pause_note 零写');
      eq(convCount(db, 'pWait'), 0, 'C3 [停摆] 会话行零写');
      eq(healingCount(db), 0, 'C4 自愈账零写');

      addTask(db, 'pStuck', 'paused', '', { pause_reason: PAUSE_REASON_CHILDREN_INCOMPLETE });
      addTask(db, 'q1', 'paused', 'pStuck', { pause_reason: PAUSE_REASON_QUALITY_BELOW_BAR });
      const r2 = noticeStalledWaitingParents(db as never);
      eq(r2.noticed, ['pStuck'], 'C5 子任务 quality_below_bar ⇒ 父仍写停摆说明');
      const note = recordedPauseNote(JSON.stringify(ctxOf(db, 'pStuck')));
      ok(note.includes('[停摆]') && note.includes('质量分未达交付标准'), 'C6 停摆说明逐子点名真因', note);
      eq(convCount(db, 'pStuck'), 1, 'C7 [停摆] 会话行 0→1');
      eq(healingCount(db), 1, 'C8 自愈账 0→1');

      const txt = stallNoticeText([{ id: 'q1', title: '真停子', state: 'paused', why: '质量分未达交付标准' }]);
      ok(txt.includes('不会自动恢复') && txt.includes('不会再自动派发'), 'C9 真停子任务仍如实说“不会自动恢复”（不过度放宽）');
    }

    console.log('\n=== zx_20261202_6 S1 静态接线 ===');
    {
      const rd = (p: string): string => fs.readFileSync(path.join(__dirname, '..', p), 'utf-8');
      const fin = rd('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
      const ae = rd('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
      ok(fin.includes('taskOwnTreeDeliverableCount(db, taskId)'), 'W1 finalize 的 hasDeliverables 接“自身∪后代”计数');
      ok(fin.includes('本任务树（含子任务）登记'), 'W2 finalize 检查 2 对父任务如实报 INFO（不再 WARN 无产出物）');
      ok(ae.includes('taskOwnTreeDeliverableCount(db, taskId)'), 'W3 assessCompletionQuality 同接“自身∪后代”计数');
      ok(ae.includes('!hasChildren'), 'W4 runArtifacts 封顶对有子任务的任务豁免');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
