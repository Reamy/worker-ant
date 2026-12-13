/**
 * zx_20261129_3「约·我」——A 组（协同队列可信化）的桌面侧受控回归。
 *
 * 钉住四件事：
 *   A「闸」`dispatchNodeRequest` 成为**唯一出口闸**：`participate_out=0` 时**不触网**、失败原因可读；
 *       开着时照常提交（两侧标本）。
 *   B「级」优先级自动沿用任务行 `priority`（显式入参优先）；越界夹到 0–9。
 *   C「尺」本机 weight 缺省 = 1.0（与 ANS 列默认同尺）；显式 0 保留。
 *   D「见」协同行的积压投影：未上报 ≠ 0；面板有积压行与 15 分钟警示。
 *   S「钉」构建钉、本轮方案在册、接线静态（项目分工 + 唯一闸 + 渲染层第二落点）。
 *
 * 纪律：零网络 / 零墙钟 / 夹具按生产初始化顺序；断言文案不含失败字形；不写"只为下一轮"的字面量。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, deriveBuildTag } from './lib/rr-pins.js';
import { readSettingsSource } from './lib/settings-src.js';
import {
  dispatchNodeRequest,
  type DispatchIo,
  type DispatchEventSink,
} from '../apps/worker-ant-desktop/src/main/core/node-dispatcher.js';
import { readLocalWeight } from '../apps/worker-ant-desktop/src/main/core/orchestrator.js';
import { readNodeBacklog } from '../apps/worker-ant-desktop/renderer/src/lib/node-view.js';
// zx_20261129_3 B 组：用户偏好第三记忆中心（身份解析 / 迁移 / 注入预算 / 候选制）。
import { resolveOwnerUserId } from '../apps/worker-ant-desktop/src/main/core/user-identity.js';
import {
  USER_PREFERENCES_DDL,
  USER_PREFERENCE_MAX_CHARS,
  createUserPreference,
  listUserPreferences,
  migrateLegacyUserPreferences,
  updateUserPreference,
  readInjectionPreferences,
} from '../apps/worker-ant-desktop/src/main/core/user-preferences-store.js';
import { readUserPreferenceBlock } from '../apps/worker-ant-desktop/src/main/core/user-preferences.js';
import type { AnsNodeRequest, NodeRequestSubmit } from '@worker-ant/shared-types';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const SELF_ROUND = path.basename(__filename, '.ts').replace(/^rr_/, '');
const RD = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const asDb = (d: DatabaseSync) => d as unknown as import('better-sqlite3').Database;

/* ── 夹具 ────────────────────────────────────────────────────────────────── */

function settingDb(settings: Record<string, string> = {}): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec("CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')))");
  d.exec("CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, aggregate_type TEXT NOT NULL, aggregate_id TEXT NOT NULL, event_type TEXT NOT NULL, payload TEXT DEFAULT '{}', occurred_at TEXT DEFAULT (datetime('now')))");
  d.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, priority INTEGER DEFAULT 0)`);
  for (const [k, v] of Object.entries(settings)) d.prepare('INSERT INTO wa_settings (key,value) VALUES (?,?)').run(k, v);
  return d;
}

/** 已入网 + 可派档（`primary`）：`isNodeEnrolled` 与 `canDispatch` 的前置条件按生产补齐。 */
function enrolledDb(extra: Record<string, string> = {}): DatabaseSync {
  return settingDb({
    'node.id': 'n-self',
    'node.resource_group': 'node:n-self',
    'node.role': 'primary',
    ans_api_key: 'wa_rr_enrolled_key',
    ...extra,
  });
}

function ansReq(over: Partial<AnsNodeRequest> = {}): AnsNodeRequest {
  return {
    id: 'req-0001', category: 'project_task', payload: {},
    requester_key_prefix: 'ab12', requester_node_id: 'n-self', target_node_id: 'n-other',
    status: 'pending', result: null,
    question: null, answer: null, question_status: null,
    created_at: '2026-11-29T00:00:00.000Z', claimed_at: null, done_at: null,
    ...over,
  };
}

function fakeIo(): { io: DispatchIo; submits: NodeRequestSubmit[] } {
  const submits: NodeRequestSubmit[] = [];
  const io: DispatchIo = {
    async submit(req) { submits.push(req); return ansReq(); },
    async get() { return ansReq(); },
    async answer() { return ansReq(); },
    async cancel() { return ansReq(); },
  };
  return { io, submits };
}

const noEmit: DispatchEventSink = () => undefined;

/* ── S：构建钉 / 方案在册 / 接线静态 ─────────────────────────────────────── */

function sectionS(): void {
  console.log('\n【S】构建钉与本轮方案');
  checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
  const plan = RD(`plans/improve/${SELF_ROUND}.md`);
  ok(plan.includes(SELF_ROUND), 'S1 本轮方案在册且带轮次名');
  ok(plan.includes('lease_expired') && plan.includes('participate_out'), 'S2 方案记下租约收口与唯一闸两个承重件');
  ok(plan.includes('wa_user_preferences'), 'S3 方案记下用户偏好独立表');
  const { tag } = deriveBuildTag(RD(`${A}/src/main/core/agent-executor.ts`));
  ok(tag >= SELF_ROUND, 'S4 构建钉不早于本脚本轮次', `${tag} >= ${SELF_ROUND}`);
  // 唯一闸：五路派发都经 dispatchNodeRequest —— 闸放在它内部即覆盖五路（语句形状钉）。
  const dispatcher = RD(`${A}/src/main/core/node-dispatcher.ts`);
  ok(dispatcher.includes("NODE_SETTING_KEYS.participateOut) !== '0'"), 'S5 唯一闸读的是本机派出去开关（语句形状）');
  ok(dispatcher.includes('participate-out-off'), 'S6 关闭时原因可读（不是静默不派）');
  // 手工派活按项目分工收窄（接线那一跳）。
  const ipc = RD(`${A}/src/main/ipc/nodes.ipc.ts`);
  ok(ipc.includes('buildDispatchPolicy(') && ipc.includes('projectId'), 'S7 手工派活读 projectId 并按项目分工收窄');
  // 渲染层第二落点：积压行与警示阈值。
  const peers = RD(`${A}/renderer/src/pages/PeersPage.tsx`);
  ok(peers.includes('readNodeBacklog') && peers.includes('待办积压'), 'S8 协同面板有积压行（renderer 落点）');
  ok(peers.includes('> 900'), 'S9 警示阈值与租约同尺（900s）');
  // ANS 侧同源：优先级/租约在提交与认领两处都读。
  const ansNodes = RD('apps/ans-server/src/routes/nodes.ts');
  ok(ansNodes.includes('normalizeRequestPriority') && ansNodes.includes('reclaimExpiredNodeRequests'), 'S10 ANS 侧优先级与惰性回收在册');
}

/* ── A：唯一闸（两侧标本） ───────────────────────────────────────────────── */

async function sectionA(): Promise<void> {
  console.log('\n【A】唯一闸：关则不触网，开则照常');
  {
    const db = enrolledDb({ 'node.participate_out': '0' });
    const { io, submits } = fakeIo();
    const r = await dispatchNodeRequest(asDb(db), { category: 'project_task' }, { io, emit: noEmit });
    eq(r.ok, false, 'A1 关闭「允许派出去」⇒ 不如实成功');
    ok(r.note.startsWith('participate-out-off'), 'A2 失败原因指明是哪个开关', r.note);
    eq(submits.length, 0, 'A3 不触网（提交次数 0，不是"发了但失败"）');
  }
  {
    const db = enrolledDb(); // 缺省允许
    const { io, submits } = fakeIo();
    const r = await dispatchNodeRequest(asDb(db), { category: 'project_task' }, { io, emit: noEmit });
    eq([r.ok, submits.length], [true, 1], 'A4 开着 ⇒ 照常提交一次');
  }
  {
    const db = enrolledDb({ 'node.participate_out': '1' });
    const { io, submits } = fakeIo();
    await dispatchNodeRequest(asDb(db), { category: 'project_task' }, { io, emit: noEmit });
    eq(submits.length, 1, 'A5 显式 1 与缺省同义（零变化）');
  }
}

/* ── B：优先级沿用与夹紧 ─────────────────────────────────────────────────── */

async function sectionB(): Promise<void> {
  console.log('\n【B】优先级自动沿用任务行');
  {
    const db = enrolledDb();
    db.prepare('INSERT INTO wa_tasks (id, priority) VALUES (?, ?)').run('t-1', 7);
    const { io, submits } = fakeIo();
    await dispatchNodeRequest(asDb(db), { category: 'project_task', payload: { origin_task_id: 't-1' } }, { io, emit: noEmit });
    eq(submits[0]?.priority, 7, 'B1 任务 priority=7 ⇒ 随单上送 7');
  }
  {
    const db = enrolledDb();
    const { io, submits } = fakeIo();
    await dispatchNodeRequest(asDb(db), { category: 'project_task', priority: 42 }, { io, emit: noEmit });
    eq(submits[0]?.priority, 42, 'B2 显式入参优先（ANS 侧负责 0–9 夹紧）');
  }
  {
    const db = enrolledDb();
    const { io, submits } = fakeIo();
    await dispatchNodeRequest(asDb(db), { category: 'project_task', payload: {} }, { io, emit: noEmit });
    // 0 不进提交体（旧形状逐字节不变；ANS 缺省即 0）——比"带个 0"更强的形状断言。
    eq(submits[0] !== undefined && 'priority' in submits[0], false, 'B3 查不到任务 ⇒ 不带 priority 键（缺省 0）');
  }
}

/* ── C：weight 同尺 ───────────────────────────────────────────────────────── */

function sectionC(): void {
  console.log('\n【C】本机 weight 缺省与 ANS 同尺');
  eq(readLocalWeight(asDb(enrolledDb())), 1, 'C1 未设置 ⇒ 1.0（不再 5）');
  eq(readLocalWeight(asDb(enrolledDb({ 'node.weight': '0' }))), 0, 'C2 显式 0 保留（不参与协同）');
  eq(readLocalWeight(asDb(enrolledDb({ 'node.weight': '7' }))), 7, 'C3 显式值原样');
  eq(readLocalWeight(asDb(enrolledDb({ 'node.weight': 'abc' }))), 1, 'C4 坏值 ⇒ 1（不抬成 5）');
}

/* ── D：积压投影 ─────────────────────────────────────────────────────────── */

function sectionD(): void {
  console.log('\n【D】积压投影：未上报 ≠ 0');
  eq(readNodeBacklog({}), { assigned: null, oldestSec: null }, 'D1 旧 ANS 未上报 ⇒ null（不画 0）');
  eq(readNodeBacklog({ assigned_count: 3, oldest_assigned_sec: 1800 }), { assigned: 3, oldestSec: 1800 }, 'D2 真值原样');
  eq(readNodeBacklog({ assigned_count: -1, oldest_assigned_sec: -5 }), { assigned: null, oldestSec: null }, 'D3 负值按未上报（不编）');
}

/* ── B：用户偏好第三记忆中心 ─────────────────────────────────────────────── */

function prefDb(opts: {
  users?: string[];
  projects?: Array<{ id: string; owner_id?: string }>;
  defaultOwner?: string;
} = {}): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(USER_PREFERENCES_DDL);
  d.exec("CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')))");
  d.exec("CREATE TABLE wa_projects (id TEXT PRIMARY KEY, owner_id TEXT DEFAULT '')");
  d.exec('CREATE TABLE wa_users (id TEXT PRIMARY KEY)');
  d.exec(
    "CREATE TABLE wa_memories (id TEXT PRIMARY KEY, user_id TEXT DEFAULT '', project_id TEXT, memory_type TEXT DEFAULT 'semantic', content TEXT DEFAULT '', source TEXT DEFAULT 'user_manual', importance REAL DEFAULT 0.5)",
  );
  for (const [id, owner] of (opts.projects ?? []).map((p) => [p.id, p.owner_id ?? ''] as const)) {
    d.prepare('INSERT INTO wa_projects (id, owner_id) VALUES (?, ?)').run(id, owner);
  }
  for (const id of opts.users ?? []) d.prepare('INSERT INTO wa_users (id) VALUES (?)').run(id);
  if (opts.defaultOwner) {
    d.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)').run('user.default_owner_id', opts.defaultOwner);
  }
  return d;
}

function sectionE(): void {
  console.log('\n【E】用户偏好第三记忆中心');
  {
    const db = prefDb();
    db.prepare(
      "INSERT INTO wa_memories (id,user_id,project_id,memory_type,content,source,importance) VALUES ('m1','u1',NULL,'semantic','偏好甲','user_onboarding',0.6)",
    ).run();
    db.prepare(
      "INSERT INTO wa_memories (id,user_id,project_id,memory_type,content,source,importance) VALUES ('m2','u1',NULL,'semantic','自动提取乙','auto_extract',0.5)",
    ).run();
    const first = migrateLegacyUserPreferences(db as never);
    eq([first.legacy, first.migrated], [2, 2], 'B1 旧 semantic 偏好迁入新表（2 条新建）');
    const rows = listUserPreferences(db as never, 'u1', ['accepted', 'pending']);
    eq(rows.length, 2, 'B2 新表两条：一条已生效、一条候选');
    eq(rows.filter((r) => r.status === 'pending').length, 1, 'B3 auto_extract 迁为 pending（不替用户预采纳）');
    const second = migrateLegacyUserPreferences(db as never);
    eq([second.migrated, second.skipped], [0, 2], 'B4 迁移幂等（重跑不增量）');
  }
  {
    const db = prefDb({ projects: [{ id: 'P0', owner_id: '' }] });
    eq(resolveOwnerUserId(db as never, 'P0'), '', 'B5 无 owner 且无用户表 ⇒ 不猜身份（空）');
    db.prepare('INSERT INTO wa_users (id) VALUES (?)').run('u-solo');
    eq(resolveOwnerUserId(db as never, 'P0'), 'u-solo', 'B6 无 owner 项目回落到单一用户');
    db.prepare("UPDATE wa_projects SET owner_id='u-owner' WHERE id='P0'").run();
    eq(resolveOwnerUserId(db as never, 'P0'), 'u-owner', 'B7 项目 owner 优先');
  }
  {
    const db = prefDb({ users: ['u1'] });
    createUserPreference(db as never, { userId: 'u1', content: '汇报先给结论再给证据', source: 'user_correction' });
    const block = readUserPreferenceBlock(db as never, 'P-no-owner');
    ok(block.text.includes('汇报先给结论再给证据'), 'B8 纠正来源（user_correction）可注入（修复纠正后消失）');
  }
  {
    const db = prefDb({ users: ['u1'] });
    for (let i = 0; i < 8; i += 1) {
      createUserPreference(db as never, { userId: 'u1', content: `X`.repeat(99) + String(i), source: 'user_manual' });
    }
    const injected = readInjectionPreferences(db as never, 'u1', USER_PREFERENCE_MAX_CHARS);
    eq(injected.items.length, 6, 'B9 600 字预算：100 字 × 8 条只取 6 条（整条跳过，不截半句）');
    eq(injected.chars, 600, 'B10 预算用满即止（600）');
    ok(injected.items.every((x) => x.content.length === 100), 'B11 入选条目长度原样（无截断）');
  }
  {
    const db = prefDb({ users: ['u1'] });
    createUserPreference(db as never, { userId: 'u1', content: '候选丙', source: 'auto_extract', status: 'pending' });
    ok(!readUserPreferenceBlock(db as never, '').text.includes('候选丙'), 'B12 候选不注入（pending 不进系统提示）');
    const row = listUserPreferences(db as never, 'u1', ['pending'])[0]!;
    updateUserPreference(db as never, row.id, { status: 'accepted' });
    ok(readUserPreferenceBlock(db as never, '').text.includes('候选丙'), 'B13 采纳后才注入（两跳生效）');
  }
  {
    const db = prefDb({ users: ['u1'] });
    const before = (db.prepare('SELECT COUNT(*) AS c FROM wa_memories').get() as { c: number }).c;
    createUserPreference(db as never, { userId: 'u1', content: '新写入口', source: 'user_manual' });
    const after = (db.prepare('SELECT COUNT(*) AS c FROM wa_memories').get() as { c: number }).c;
    eq(after, before, 'B14 新写入不再落 wa_memories（第三中心独立）');
  }
  {
    const page = RD(`${A}/renderer/src/pages/PreferencesPage.tsx`);
    ok(page.includes('待确认偏好') && page.includes("'preferences:accept'"), 'B15 偏好页有候选区与采纳口');
    ok(page.includes('PREF_MAX_CHARS') && page.includes('已生效的偏好'), 'B16 偏好页有预算提示与已生效区');
    // zx_20261204_4 目视：主题只保留「系统设置」一处；偏好页只留语言/每页条数。
    const settings = readSettingsSource(root);
    ok(page.includes('简体中文') && page.includes("label: '语言'") && !page.includes("label: '主题'"),
      'B17 偏好页只留语言/每页条数（主题已归系统设置，不再重复）');
    ok(settings.includes('跟随系统') && settings.includes('浅色') && settings.includes('深色'),
      'B17b 主题三种标签仍在系统设置一处（不回显 light/dark 原值）');
  }
}

function main(): void {
  sectionS();
  void sectionA().then(() => {
    void sectionB().then(() => {
      sectionC();
      sectionD();
      sectionE();
      console.log(`\n[rr_zx_20261129_3] ${pass} passed, ${fail} failed`);
      process.exit(fail > 0 ? 1 : 0);
    });
  });
}

main();
