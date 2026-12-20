/**
 * zx_20261220_2 S5 受控回归 —— 用户偏好/习惯持续学习（候选制 + 证据 + 冲突）。
 *
 * 覆盖（真源直引）：
 *   A `preferenceTopicKey` / `learnPreferenceCandidates`：三路确定性候选只落 pending、带 evidence、同主题冲突标记、accepted 不被改；
 *   B 去重/上限/开关：同内容（accepted/pending/retired）跳过；每轮 ≤5；preferences.auto_learn=false 零写入；
 *   C 接线：admin.ipc 委托同一实现（无旧内联正则副本）；jobs 注册 preferences-learn；开关入 BOOL_SETTING_KEYS + 设置页中文名；habit 证据带 habitKind/count。
 * 纪律：断言文案不含失败字形；零网络；测试数据全在内存库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  PREFERENCE_AUTO_LEARN_SETTING_KEY,
  PREFERENCE_LEARN_MAX_PER_RUN,
  learnPreferenceCandidates,
  preferenceTopicKey,
} from '../apps/worker-ant-desktop/src/main/core/preference-learn.js';
import {
  USER_PREFERENCES_DDL,
  createUserPreference,
  listUserPreferences,
} from '../apps/worker-ant-desktop/src/main/core/user-preferences-store.js';
import { BOOL_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/settings-bool.js';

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
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const NOW = Date.parse('2026-12-20T12:00:00Z');
const UID = 'u1';

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(USER_PREFERENCES_DDL);
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, owner_id TEXT, context_json TEXT DEFAULT '{}');
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, status TEXT, context_json TEXT DEFAULT '{}', created_at TEXT, updated_at TEXT);
    CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wa_memories (
      id TEXT PRIMARY KEY, content TEXT, memory_type TEXT, project_id TEXT, source TEXT, user_id TEXT,
      deleted_at TEXT, updated_at TEXT DEFAULT (datetime('now'))
    );
  `);
  db.prepare("INSERT INTO wa_projects (id, owner_id, context_json) VALUES ('p1', ?, '{}')").run(UID);
  return db;
}
function addTask(db: DatabaseSync, id: string, model = 'deepseek-v4-flash'): void {
  db.prepare('INSERT INTO wa_tasks (id, project_id, status, context_json, created_at, updated_at) VALUES (?,?,?,?,?,?)')
    .run(id, 'p1', 'completed', JSON.stringify({ last_model: model, archetype: 'code' }), '2026-12-19 01:00:00', '2026-12-19 01:00:00');
}
function addConv(db: DatabaseSync, id: string, taskId: string, content: string): void {
  db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES (?,?,?,?)').run(id, taskId, 'assistant', content);
}

function main(): void {
  console.log('\n【A】preferenceTopicKey 与三路候选学习');
  eq(preferenceTopicKey('用户偏好你偏好的前端技术栈：Vue / Nuxt'), preferenceTopicKey('用户偏好你偏好的前端技术栈：React'), 'A-1 同主题（不同取值）抽出同一主题键');
  ok(preferenceTopicKey('用户偏好你偏好的前端技术栈：Vue / Nuxt') !== preferenceTopicKey('用户偏好你偏好的数据库：SQLite'), 'A-2 不同主题不同键');
  eq(preferenceTopicKey('我偏好使用模型 deepseek-v4-flash 来处理任务'), '', 'A-3 无冒号句式不强行抽主题');

  const db = makeDb();
  const accepted = createUserPreference(db as never, {
    userId: UID, content: '用户偏好你偏好的前端技术栈：Vue / Nuxt', source: 'user_onboarding', status: 'accepted',
  }).row!;
  const retired = createUserPreference(db as never, {
    userId: UID, content: '用户偏好你偏好的数据库：MySQL', source: 'auto_extract', status: 'retired',
  }).row!;
  addTask(db, 't1'); addTask(db, 't2'); addTask(db, 't3');
  addConv(db, 'c1', 't1', '好的。用户偏好：用户偏好你偏好的前端技术栈：React');
  addConv(db, 'c2', 't2', '收到。用户偏好：喜欢先给结论');
  const mi = db.prepare('INSERT INTO wa_memories (id, content, memory_type, project_id, source, user_id, deleted_at) VALUES (?,?,?,?,?,?,?)');
  mi.run('m1', '总是一句话回答', 'semantic', null, 'user_instruction', UID, null);
  mi.run('m2', '总是一句话回答', 'semantic', null, 'user_instruction', UID, null);
  // 同内容已退役（不应复活）+ 同内容已存在
  const retiredRow = db.prepare("SELECT id, content FROM wa_user_preferences WHERE id = ?").get(retired.id) as { content: string };
  addConv(db, 'c3', 't3', `用户偏好：${retiredRow.content}`);

  const r = learnPreferenceCandidates(db as never, { userId: UID, nowMs: NOW });
  ok(r.created >= 4, 'A-4 至少产出 4 条 pending（assistant×2 + repeated_instruction + habit）', `created=${r.created}`);
  ok(r.created <= PREFERENCE_LEARN_MAX_PER_RUN, 'A-5 单轮不超过上限 5');
  const all = listUserPreferences(db as never, UID, ['accepted', 'pending', 'retired']);
  const pending = all.filter((p) => p.status === 'pending');
  eq(pending.length, r.created, 'A-6 只新增 pending（accepted/retired 数不变）');
  eq(all.filter((p) => p.status === 'accepted').map((p) => p.content), [accepted.content], 'A-7 既有 accepted 偏好内容/计数不变');
  eq(all.filter((p) => p.status === 'retired').length, 1, 'A-8 retired 偏好未被复活/改写');

  const conflict = pending.find((p) => p.content.includes('前端技术栈：React'));
  ok(!!conflict, 'A-9 冲突候选落 pending');
  const ev = JSON.parse(conflict?.evidence_json || '{}') as Record<string, unknown>;
  eq(ev.signal, 'assistant_pattern', 'A-10 assistant 候选带 signal');
  eq(ev.count, 1, 'A-11 assistant 候选带 count');
  eq(ev.conflictsWith, accepted.id, 'A-12 同主题不同取值标 conflictsWith=既有 accepted id');
  ok(r.conflicts >= 1, 'A-13 conflicts 计数如实 >0');
  const repeated = pending.find((p) => p.content === '总是一句话回答');
  ok(!!repeated && JSON.parse(repeated.evidence_json).signal === 'repeated_instruction' && JSON.parse(repeated.evidence_json).count === 2, 'A-14 重复 user_instruction ⇒ signal=repeated_instruction / count=2');
  {
    const habit = pending.find((p) => p.content.includes('偏好使用模型'));
    ok(!!habit, 'A-15 habitSuggestions 产出候选');
    const hev = JSON.parse(habit?.evidence_json || '{}') as Record<string, unknown>;
    ok(hev.signal === 'habit' && typeof hev.habitKind === 'string' && hev.count === 3, 'A-16 habit 候选带 habitKind/count（样本命中数）', JSON.stringify(hev));
  }

  console.log('\n【B】去重 / 上限 / 开关');
  const again = learnPreferenceCandidates(db as never, { userId: UID, nowMs: NOW });
  eq([again.created, again.conflicts], [0, 0], 'B-1 二次跑同内容全部跳过（不重复灌）');
  ok(again.skipped >= 4, 'B-2 skipped 如实计数', `skipped=${again.skipped}`);

  // 上限：新库 6 条不同候选只取 1 条
  const db2 = makeDb(); addTask(db2, 't1'); addTask(db2, 't2');
  for (let i = 0; i < 6; i++) addConv(db2, `cx${i}`, 't1', `用户偏好：候选内容第${i}条说明文字`);
  const cap = learnPreferenceCandidates(db2 as never, { userId: UID, nowMs: NOW, maxCandidates: 1 });
  eq(cap.created, 1, 'B-3 maxCandidates=1 只落 1 条');
  eq(listUserPreferences(db2 as never, UID, ['pending']).length, 1, 'B-4 上限外的候选留在下一轮（不灌满）');

  // 开关 false
  const db3 = makeDb(); addTask(db3, 't1');
  addConv(db3, 'cz1', 't1', '用户偏好：关闭开关时不要写入任何候选');
  db3.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)').run(PREFERENCE_AUTO_LEARN_SETTING_KEY, 'false');
  const off = learnPreferenceCandidates(db3 as never, { userId: UID, nowMs: NOW });
  eq([off.created, off.skipped, off.conflicts], [0, 0, 0], 'B-5 开关 false 直接零结果');
  eq(listUserPreferences(db3 as never, UID, ['accepted', 'pending', 'retired']).length, 0, 'B-6 开关 false 不读不写');
  const db4 = makeDb(); addTask(db4, 't1');
  addConv(db4, 'cz2', 't1', '用户偏好：缺省开关时应正常产候选');
  eq(learnPreferenceCandidates(db4 as never, { userId: UID, nowMs: NOW }).created, 1, 'B-7 缺省开关（未设）正常学习');
  db.close(); db2.close(); db3.close(); db4.close();

  console.log('\n【C】接线、作业与设置词表');
  const admin = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  ok(admin.includes('learnPreferenceCandidates('), 'C-1 admin.ipc 委托 learnPreferenceCandidates');
  ok(!admin.includes('用户.*倾向于'), 'C-2 admin.ipc 不再保留旧内联正则副本');
  const jobs = read('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
  ok(jobs.includes("scheduler.register('preferences-learn'") && jobs.includes('_preferenceLearnRunning') && jobs.includes('PREFERENCE_AUTO_LEARN_SETTING_KEY'), 'C-3 jobs 注册 preferences-learn（单飞 + 开关）');
  ok(BOOL_SETTING_KEYS.includes(PREFERENCE_AUTO_LEARN_SETTING_KEY), 'C-4 preferences.auto_learn 在 BOOL_SETTING_KEYS 在册');
  const opts = read('apps/worker-ant-desktop/renderer/src/lib/settings-options.ts');
  ok(opts.includes(`'${PREFERENCE_AUTO_LEARN_SETTING_KEY}':`), 'C-5 设置页高级区有中文名（可点）');

  console.log(`\n[rr_zx_20261220_2_s5] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main();
