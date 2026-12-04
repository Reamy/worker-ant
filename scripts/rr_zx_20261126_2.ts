/**
 * zx_20261126_2「协·升·真」受控复跑。
 *
 * 分组（按方案 §4）：
 *   A「尺」本机余力与对端同源（机器槽）、未知可靠性统一中性 0.5 并如实写"未测"
 *   B「契」派单理由补全七闸合成；协同面板新增「留在本机」组（有界 20 + 真实总数）
 *   C「升」沉淀队列筛选/排序；批量晋升逐条独立、部分成功如实、四种拒因继承
 *   D「账」用户偏好注入新来源 `user_preference` 可写可读，用户账本不空
 *   E「真」云 Provider 在线态回写 `wa_devices.online`，失败/未知不写、K-6 随之拦住
 *   F「钉」方案/基线在册 + build pins
 *
 * 纪律：直引生产函数；两侧标本同试；断言文案不含失败字形；轮次由载体自身派生。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { matchNode, type NodeMatchProfile } from '../apps/worker-ant-desktop/src/main/core/node-match.js';
import type { DispatchRequirements } from '../apps/worker-ant-desktop/src/main/core/task-capability.js';
import {
  CREATE_DISPATCH_REASON_LABEL,
  DISPATCH_BOARD_LOCAL_MAX,
  dispatchBoard,
  dispatchReasonForTask,
} from '../apps/worker-ant-desktop/src/main/core/collab-dispatch.js';
import {
  POSITIONS_DDL,
  listPromotionQueue,
  promotePositionLessons,
} from '../apps/worker-ant-desktop/src/main/core/positions.js';
import { INJECTION_SOURCES, INJECTION_SOURCE, INJECTION_SOURCE_LABEL } from '../apps/worker-ant-desktop/src/main/core/injection-sources.js';
import { readUserPreferenceBlock } from '../apps/worker-ant-desktop/src/main/core/user-preferences.js';
import { userLedger } from '../apps/worker-ant-desktop/src/main/core/knowledge-ledger.js';
import { livePatchFromProviderState } from '../apps/worker-ant-desktop/src/main/core/device-state-refresh.js';
import { deviceControlVerdict, getDevice, setDeviceLiveState } from '../apps/worker-ant-desktop/src/main/core/device-registry.js';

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

const root = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const ROUND = SELF.replace(/^rr_/, '');
const DESKTOP_SRC = path.join(root, 'apps/worker-ant-desktop/src/main');
const RENDERER = path.join(root, 'apps/worker-ant-desktop/renderer/src');
const readLines = (file: string): string[] => stripKeepingLines(fs.readFileSync(file, 'utf-8'));
const text = (file: string): string => fs.readFileSync(file, 'utf-8');

const req = (over: Partial<DispatchRequirements> = {}): DispatchRequirements => ({
  categories: ['code'], intents: [], deviceClasses: [], confidence: 0.6, source: 'rule', ...over,
});
const profile = (over: Partial<NodeMatchProfile> = {}): NodeMatchProfile => ({
  nodeId: 'peer-1', isLocal: false, online: true,
  categories: ['text', 'code'], intents: [], deviceClasses: [],
  freeRatio: 0.8, weight: 5, reliability: null, ...over,
});

// ── A「尺」───────────────────────────────────────────────────────────────
console.log('\n【A】本机余力同源 / 未知可靠性中性');
{
  const unknown = matchNode(profile({ reliability: null }), req());
  const neutral = matchNode(profile({ reliability: { successRate: 0.5, avgLatencyMs: null, samples: 10 } }), req());
  const above = matchNode(profile({ reliability: { successRate: 0.6, avgLatencyMs: null, samples: 10 } }), req());
  ok(unknown.veto === null, 'A1 未知可靠性不否决');
  eq(unknown.score, neutral.score, 'A2 ★未知按中性 0.5 计（与成功率 0.5 同分）');
  ok(above.score > unknown.score, 'A3 0.6 不再是"未测"的替身（未测低于 0.6）',
    `${unknown.score.toFixed(4)} < ${above.score.toFixed(4)}`);
  ok(unknown.reason.includes('未测'), 'A4 理由如实写"未测"', unknown.reason);

  const orch = readLines(path.join(DESKTOP_SRC, 'core/orchestrator.ts')).join('\n');
  ok(orch.includes('freeRatio: cap.localFreeRatio'), 'A5 本机余力取快照同源值');
  ok(!orch.includes('freeRatio: limit > 0'), 'A6 旧的"项目并发槽"不得残留在能力画像里');
  ok(orch.includes('freeRatioOfStatus(localEnv'), 'A7 与对端同引 freeRatioOfStatus');
}

// ── B「契」───────────────────────────────────────────────────────────────
function collabDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT DEFAULT '', owner_id TEXT DEFAULT '', working_dir TEXT DEFAULT '', context_json TEXT DEFAULT '{}');
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', title TEXT DEFAULT '', description TEXT DEFAULT '',
      status TEXT DEFAULT 'pending', priority INTEGER DEFAULT 0, context_json TEXT DEFAULT '{}',
      parent_task_id TEXT DEFAULT '', depends_on TEXT DEFAULT '', acceptance_criteria TEXT DEFAULT '',
      position_id TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE wa_project_nodes (project_id TEXT NOT NULL, node_id TEXT NOT NULL, participate INTEGER DEFAULT 1, role TEXT DEFAULT 'worker', weight INTEGER DEFAULT 1, PRIMARY KEY (project_id, node_id));
    CREATE TABLE wa_audit_events (id TEXT PRIMARY KEY, action TEXT DEFAULT '', target_id TEXT DEFAULT '', detail_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
  `);
  db.prepare("INSERT INTO wa_projects (id,name) VALUES ('p1','协同项目')").run();
  return db;
}

console.log('\n【B】派单理由七闸合成 / 留在本机组');
{
  const db = collabDb();
  db.prepare("INSERT INTO wa_tasks (id, project_id, title) VALUES ('t1','p1','写一份周报')").run();
  const view = dispatchReasonForTask(db as never, 't1');
  const keys = view.lines.map((l) => l.key);
  eq(keys, ['role', 'participate', 'mode', 'team', 'capacity', 'deps'], 'B1 任务详情理由行含七个闸的合成');
  const participate = view.lines.find((l) => l.key === 'participate');
  ok(!!participate?.value, 'B2 派发方向有值', participate?.value);
  const mode = view.lines.find((l) => l.key === 'mode');
  ok(!!mode?.value && mode.value.includes('能力优先'), 'B3 派发模式写明能力优先是否生效', mode?.value);
  const team = view.lines.find((l) => l.key === 'team');
  ok(team?.value === '未解锁（多机协同需团队版）', 'B4 团队闸未解锁如实写', team?.value);

  // 其余 24 件补到 25：本机未解锁团队版 ⇒ 一律"开关未开"，但**每条都要有理由**。
  for (let i = 2; i <= 25; i += 1) {
    db.prepare('INSERT INTO wa_tasks (id, project_id, title) VALUES (?, ?, ?)').run(`t${i}`, 'p1', `任务 ${i}`);
  }
  const board = dispatchBoard(db as never, 50);
  eq(board.enabled, false, 'B5 未解锁/未开 ⇒ enabled=false（不假装能派）');
  eq(board.eligible.length, 0, 'B6 开关关时"可派"组恒空');
  eq(board.localTotal, 25, 'B7 留在本机总数如实 25');
  eq(board.local.length, DISPATCH_BOARD_LOCAL_MAX, 'B8 上屏有界 20 条');
  ok(board.local.every((it) => it.label === CREATE_DISPATCH_REASON_LABEL['setting-off']), 'B9 每条带同一把尺给出的理由', board.local[0]?.label);
  ok(board.local.every((it) => it.reason === 'setting-off'), 'B10 机器码与文案同源');
  db.close();
}

// ── C「升」───────────────────────────────────────────────────────────────
function posDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(POSITIONS_DDL);
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', title TEXT DEFAULT '', status TEXT DEFAULT 'pending', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT DEFAULT '');
    CREATE TABLE wa_context_injections (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, source TEXT NOT NULL, ref_id TEXT NOT NULL,
      chars INTEGER DEFAULT 0, est_tokens INTEGER DEFAULT 0, outcome TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
  `);
  db.prepare("INSERT INTO wa_positions (id,name,rules_json) VALUES ('pos1','后端工程师','[]')").run();
  return db;
}
function lesson(db: DatabaseSync, id: string, over: Record<string, unknown> = {}): void {
  const row = {
    id, position_id: 'pos1', task_id: `task-${id}`, project_id: 'p1',
    content: `经验 ${id}`, status: 'accepted', source: 'retrospective', reusable: 1,
    created_at: '2026-11-25 00:00:00', ...over,
  };
  db.prepare(`INSERT INTO wa_position_lessons (id,position_id,task_id,project_id,content,status,source,reusable,promoted_to,retired_at,superseded_by,created_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    row.id, row.position_id, row.task_id, row.project_id, row.content, row.status, row.source,
    Number(row.reusable), (row.promoted_to as string) ?? null, (row.retired_at as string) ?? null,
    (row.superseded_by as string) ?? null, row.created_at,
  );
}
function inject(db: DatabaseSync, lessonId: string, n: number): void {
  for (let i = 0; i < n; i += 1) {
    db.prepare("INSERT INTO wa_context_injections (id,task_id,source,ref_id) VALUES (?,?,?,?)")
      .run(`ci-${lessonId}-${i}`, `t-${i}`, 'position', `lesson:${lessonId}`);
  }
}

console.log('\n【C】沉淀队列 / 批量晋升');
{
  const db = posDb();
  lesson(db, 'l1', { content: '改完必须跑回归再提交' });
  lesson(db, 'l2', { content: '先读真源再动手' });
  lesson(db, 'l3', { content: '已经晋升过的' , promoted_to: 'rules' });
  lesson(db, 'l4', { content: '还没采纳的', status: 'pending' });
  lesson(db, 'l5', { content: '不可迁移的', reusable: 0 });
  lesson(db, 'l6', { content: '已退休的', retired_at: '2026-11-20 00:00:00' });
  inject(db, 'l1', 5);
  inject(db, 'l2', 2);

  const queue = listPromotionQueue(db as never, 'pos1');
  eq(queue.map((l) => l.id), ['l1', 'l2'], 'C1 队列只含"已采纳∧可迁移∧未晋升/未退休/未替代"，按用上次数降序');
  eq(queue.map((l) => l.injectedCount), [5, 2], 'C2 用上次数取自注入账（不另立计数器）');

  const batch = promotePositionLessons(db as never, ['l1', 'l4'], 'rules');
  eq([batch.promoted, batch.skipped], [1, 1], 'C3 批量：一条成功一条被拒，部分成功不回滚');
  eq(batch.results.find((r) => r.id === 'l4')?.code, 'NOT_ACCEPTED', 'C4 未采纳的如实拒（继承晋升口四种拒因）');
  ok(batch.results.find((r) => r.id === 'l1')?.positionId === 'pos1', 'C5 成功项带真实岗位 id（审计按归属落）');
  const pos = db.prepare("SELECT rules_json FROM wa_positions WHERE id='pos1'").get() as { rules_json: string };
  ok(JSON.parse(pos.rules_json).includes('改完必须跑回归再提交'), 'C6 晋升后并入岗位四段', pos.rules_json);

  // 重复句 / 超长：各一条如实拒
  lesson(db, 'l7', { content: '改完必须跑回归再提交' });
  lesson(db, 'l8', { content: '长'.repeat(201) });
  const dup = promotePositionLessons(db as never, ['l7', 'l8'], 'rules');
  eq(dup.promoted, 0, 'C7 重复句与超长都不成');
  eq(dup.results.map((r) => r.code), ['ALREADY_IN_SECTION', 'LESSON_TOO_LONG'], 'C8 拒因逐条如实');

  // 上限：批量最多 50 条
  for (let i = 0; i < 60; i += 1) lesson(db, `x${i}`, { content: `批量经验 ${i}` });
  const many = promotePositionLessons(db as never, Array.from({ length: 60 }, (_, i) => `x${i}`), 'rules');
  eq(many.results.length, 50, 'C9 批量上限 50（不静默全量）');
  db.close();
}

// ── D「账」───────────────────────────────────────────────────────────────
console.log('\n【D】用户偏好注入真账');
{
  ok((INJECTION_SOURCES as readonly string[]).includes('user_preference'), 'D1 词表新增 user_preference');
  eq(INJECTION_SOURCE_LABEL.user_preference, '用户偏好', 'D2 中文名与来源同处');
  eq(INJECTION_SOURCE.userPreference, 'user_preference', 'D3 写口常量同键');

  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_memories (id TEXT PRIMARY KEY, user_id TEXT, project_id TEXT, memory_type TEXT, content TEXT, importance REAL DEFAULT 0.5, source TEXT DEFAULT 'user_manual', updated_at TEXT, created_at TEXT);
    CREATE TABLE wa_context_injections (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, source TEXT NOT NULL, ref_id TEXT NOT NULL,
      chars INTEGER DEFAULT 0, est_tokens INTEGER DEFAULT 0, outcome TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', context_json TEXT DEFAULT '{}', created_at TEXT, updated_at TEXT);
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, owner_id TEXT);
  `);
  db.prepare("INSERT INTO wa_projects (id,owner_id) VALUES ('p1','u')").run();
  db.prepare("INSERT INTO wa_memories (id,user_id,project_id,memory_type,content,importance,source,created_at,updated_at) VALUES ('m1','u',NULL,'semantic','回答用中文',0.9,'user_manual','2026-11-25 01:00:00','2026-11-25 01:00:00')").run();
  db.prepare("INSERT INTO wa_memories (id,user_id,project_id,memory_type,content,importance,source,created_at,updated_at) VALUES ('m2','u',NULL,'semantic','先给结论',0.8,'user_manual','2026-11-25 02:00:00','2026-11-25 02:00:00')").run();
  db.prepare("INSERT INTO wa_context_injections (id,task_id,source,ref_id) VALUES ('a','t1','user_preference','m1')").run();
  db.prepare("INSERT INTO wa_context_injections (id,task_id,source,ref_id) VALUES ('b','t2','memory','m1')").run();
  db.prepare("INSERT INTO wa_context_injections (id,task_id,source,ref_id) VALUES ('c','t3','user_preference','m2')").run();
  const ul = userLedger(db as never, 'u');
  const inj = ul.items.find((i) => i.key === 'injections');
  ok(inj?.available === true && inj.count === 3, 'D4 用户账本两源合计 3 行（新源 2 + 历史 memory 1）', `count=${inj?.count}`);

  const block = readUserPreferenceBlock(db as never, 'p1');
  ok(block.text.includes('1. 回答用中文'), 'D4b 读口拼出的偏好块与旧格式一致', block.text.trim());
  eq(block.injections.map((i) => i.ref_id), ['m1', 'm2'], 'D4c 注入账逐条带记忆 id');
  eq(readUserPreferenceBlock(db as never, 'nope').injections, [], 'D4d 无项目/无偏好 ⇒ 空块（不出段）');
  db.close();

  const exec = readLines(path.join(DESKTOP_SRC, 'core/agent-executor.ts')).join('\n');
  ok(exec.includes('preferences: userPrefInjections'), 'D5 执行器把偏好注入账交给记账口');
  const up = readLines(path.join(DESKTOP_SRC, 'core/user-preferences.ts')).join('\n');
  ok(exec.includes('readUserPreferenceBlock(db, projectId)'), 'D6 执行器经唯一读口取偏好（不再内联 SQL）');
  // zx_20261129_3 改真源：读口改走第三中心（`readInjectionPreferences`），但仍须给出"逐条 id + 字数"
  //   ——按符号重定向到新的唯一实现，语义只收紧不放宽。
  ok(up.includes('readInjectionPreferences(db, uid, USER_PREFERENCE_MAX_CHARS)') &&
    up.includes('ref_id: p.id') && up.includes('chars: p.content.length'),
    'D6b 读口同时给出"真进了上下文"的那几条（带 id/字数）', 'readInjectionPreferences + ref_id/chars');
  const mm = readLines(path.join(DESKTOP_SRC, 'core/memory-manager.ts')).join('\n');
  ok(mm.includes('INJECTION_SOURCE.userPreference'), 'D7 写口按新来源落行');
  const ledger = readLines(path.join(DESKTOP_SRC, 'core/knowledge-ledger.ts')).join('\n');
  ok(ledger.includes("ci.source IN ('memory', 'user_preference')"), 'D8 读口同时认新旧两源');
}

// ── E「真」───────────────────────────────────────────────────────────────
console.log('\n【E】云设备在线态回写');
{
  eq(livePatchFromProviderState({ ok: true, state: { values: {} }, online: false })?.online, false, 'E1 平台说离线 ⇒ 补丁带 false');
  eq(livePatchFromProviderState({ ok: true, state: { values: {} }, online: true })?.online, true, 'E2 平台说在线 ⇒ 补丁带 true');
  eq(livePatchFromProviderState({ ok: true, state: { values: {} } })?.online, null, 'E3 平台没说 ⇒ null（不写）');
  eq(livePatchFromProviderState({ ok: false, error: 'x' }), null, 'E4 查询失败 ⇒ 无补丁（不写、不抹旧值）');
  eq(livePatchFromProviderState({ ok: false, unsupported: true })?.online, undefined, 'E5 不支持查询 ⇒ 无补丁');

  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_devices (
      id TEXT PRIMARY KEY, name TEXT DEFAULT '', kind TEXT DEFAULT 'unknown', protocol TEXT NOT NULL,
      address TEXT NOT NULL, port INTEGER, capabilities_json TEXT DEFAULT '[]', controllable INTEGER DEFAULT 0,
      authorized INTEGER DEFAULT 0, status_json TEXT, first_seen TEXT DEFAULT (datetime('now')),
      last_seen TEXT DEFAULT (datetime('now')), alias TEXT DEFAULT '', online INTEGER,
      room TEXT DEFAULT '', kind_class TEXT NOT NULL DEFAULT '', desired_json TEXT
    );
  `);
  db.prepare("INSERT INTO wa_devices (id,name,kind,protocol,address,controllable,authorized,online,status_json) VALUES ('d1','客厅台灯','light','cloud','tuya:d1',1,1,1,'{}')").run();
  const patched = setDeviceLiveState(db as never, 'd1', livePatchFromProviderState({ ok: true, state: { values: {} }, online: false })!);
  eq(patched?.online, false, 'E6 明确离线回写到 online 列');
  const verdict = deviceControlVerdict(getDevice(db as never, 'd1'));
  eq(verdict.ok, false, 'E7 K-6 离线闸随之拦住');
  eq((verdict as { reason?: string }).reason, 'offline', 'E8 拒因是 offline（可行动）');

  const unknown = setDeviceLiveState(db as never, 'd1', livePatchFromProviderState({ ok: true, state: { values: { a: 1 } } })!);
  eq(unknown?.online, false, 'E9 平台没说 ≠ 在线：online 列保持原值');
  db.close();

  const tuya = text(path.join(DESKTOP_SRC, 'core/providers/tuya-cloud.ts'));
  ok(tuya.includes('online: detail.online') && !tuya.includes('state.online = detail.online'), 'E10 涂鸦在线态提升到顶层（不再混入 attributes）');
  const ha = text(path.join(DESKTOP_SRC, 'core/providers/homeassistant-rest.ts'));
  ok(ha.includes("row.state === 'unavailable' ? { online: false } : {}"), 'E11 HA 只有 unavailable 才是明确离线');
}

// ── F「钉」───────────────────────────────────────────────────────────────
console.log('\n【F】在册与接线');
{
  ok(fs.existsSync(path.join(root, 'plans/improve', `${ROUND}.md`)), 'F1 本轮方案在册');
  ok(fs.existsSync(path.join(root, 'data', `baseline_${ROUND}.json`)), 'F2 基线 JSON 在册');
  const ipc = readLines(path.join(DESKTOP_SRC, 'ipc/positions.ipc.ts')).join('\n');
  ok(ipc.includes("'positions:promoteLessons'"), 'F3 批量晋升 IPC 已注册');
  const api = readLines(path.join(RENDERER, 'lib/ipc.ts')).join('\n');
  ok(api.includes("'positions:promoteLessons'"), 'F4 渲染层调用名与主进程同键');
  const page = readLines(path.join(RENDERER, 'pages/PositionsPage.tsx')).join('\n');
  ok(page.includes('promoteLessons(') && page.includes('沉淀队列'), 'F5 岗位页有沉淀队列与批量入口');
  const peers = readLines(path.join(RENDERER, 'pages/PeersPage.tsx')).join('\n');
  ok(peers.includes('board.localTotal') && peers.includes('留在本机'), 'F6 协同面板显示"留在本机"与真实总数');
  checkBuildPins(ok);
}

console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
