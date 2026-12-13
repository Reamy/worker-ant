/**
 * zx_20261209_2 S5「址」受控回归：任务 ID 抄错一位 / 8 位短 id 给出可自纠候选。
 *
 * 纪律（承 auto-memory）：
 *   - 用生产函数：`resolveTaskId` / `editDistance` 直读真源，`update_task_status` / `task_get` /
 *     `send_message_to_task` 全走 `buildTools` 的**真 execute**（内存库，不触网、不落盘）。
 *   - 两侧标本：命中 / 歧义 / 无关 / 跨项目 / 编辑距离边界 / 0→1 正面断言。
 *   - 无轮次字面量：轮次标识由 `path.basename(__filename)` 派生。
 *   - 断言文案不含成功/失败字形（`pnpm rr:all` 汇总器按失败字形计数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { resolveTaskId, editDistance } from '../apps/worker-ant-desktop/src/main/core/task-id-suggest.js';
import { buildTools } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';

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
const RD = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
/** 判接线读**去注释后**的代码。 */
const CODE = (rel: string) => stripKeepingLines(RD(rel)).join('\n');
const SELF_ROUND = path.basename(__filename).replace(/^rr_/, '').replace(/\.ts$/, '');

/** 夹具 schema：逐列照抄 `database.ts` DDL 中被这几条路径读到的列。 */
const SCHEMA = `
CREATE TABLE wa_tasks (
  id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', parent_task_id TEXT DEFAULT '',
  title TEXT DEFAULT '', description TEXT DEFAULT '', status TEXT DEFAULT 'pending',
  priority INTEGER DEFAULT 0, context_json TEXT DEFAULT '{}', depends_on TEXT DEFAULT '',
  source TEXT DEFAULT 'rr', acceptance_criteria TEXT DEFAULT '', quality_score REAL,
  created_at TEXT NOT NULL, updated_at TEXT DEFAULT ''
);
CREATE TABLE wa_task_conversations (
  id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL, content TEXT DEFAULT '',
  tool_calls TEXT, token_count INTEGER DEFAULT 0, created_at TEXT
);
`;

const REAL_ID = 'f966a724-1969-4fe0-9793-cc05df205003';
const TYPO_ID = 'f966a724-1969-4fe0-8793-cc05df205003';
const DUP_ID = 'f966a724-1969-4fe0-9793-cc05df205004';
const OTHER_PROJECT_ID = 'aaaaaaaa-1969-4fe0-9793-cc05df205003';
const UNRELATED_ID = '00000000-0000-4000-8000-000000000000';

type ToolBag = Record<string, { execute: (args: Record<string, unknown>) => Promise<unknown> }>;

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  return db;
}

function insertTask(db: DatabaseSync, row: { id: string; projectId: string; title: string; status: string; createdAt: string; parent?: string }): void {
  db.prepare(
    'INSERT INTO wa_tasks (id, project_id, parent_task_id, title, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(row.id, row.projectId, row.parent ?? '', row.title, row.status, row.createdAt);
}

async function call(tools: ToolBag, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return JSON.parse(String(await tools[name]!.execute(args))) as Record<string, unknown>;
}

async function main(): Promise<void> {
  console.log('\n【S5】任务 ID 近似提示与 8 位短 id');
  checkBuildPins(ok);

  const db = makeDb();
  insertTask(db, { id: 'parent-1', projectId: 'p1', title: '父任务', status: 'running', createdAt: '2026-12-09 00:00:00' });
  insertTask(db, { id: REAL_ID, projectId: 'p1', title: '核对报表', status: 'paused', createdAt: '2026-12-09 00:00:01', parent: 'parent-1' });
  insertTask(db, { id: 'bbbbbbbb-1969-4fe0-9793-cc05df205003', projectId: 'p1', title: '无关任务', status: 'pending', createdAt: '2026-12-09 00:00:02' });

  // ── P1 编辑距离边界 ──
  eq(editDistance(TYPO_ID, REAL_ID), 1, 'P1a 错一位 ⇒ 距离 1');
  ok(editDistance('abcdefgh', 'abXXXfgh') === 3, 'P1b 三处不同 ⇒ 距离 3（超过容差 2）', String(editDistance('abcdefgh', 'abXXXfgh')));
  eq(editDistance('', 'abc'), 3, 'P1c 空串距离 = 长度');

  // ── A 抄错一位 ⇒ 回候选且首位是真实 id ──
  const a = resolveTaskId(db, TYPO_ID, { projectId: 'p1' });
  ok(a.id === undefined && a.error === 'task_not_found', 'A1 抄错一位解析为 task_not_found', JSON.stringify(a));
  eq(a.suggestions?.[0]?.id, REAL_ID, 'A2 候选首位 == 真实 id');
  ok(a.suggestions?.[0]?.title === '核对报表' && a.suggestions?.[0]?.status === 'paused', 'A3 候选带 title/status');
  ok(!('suggestions' in (resolveTaskId(db, REAL_ID, { projectId: 'p1' }) as Record<string, unknown>)), 'A4 精确命中不带 suggestions 键');

  // ── B 大小写不敏感精确命中 ──
  const upper = resolveTaskId(db, REAL_ID.toUpperCase(), { projectId: 'p1' });
  eq(upper.id, REAL_ID, 'B1 大写输入解析回库内真实大小写');

  // ── C 8 位唯一前缀 ⇒ 直接命中 ──
  const c = resolveTaskId(db, 'f966a724', { projectId: 'p1' });
  eq(c.id, REAL_ID, 'C1 8 位前缀唯一命中 ⇒ 直接解析');
  ok(!('suggestions' in (c as Record<string, unknown>)), 'C2 唯一命中不带 suggestions 键');

  // ── D 8 位前缀歧义 ⇒ 候选 ≥2 ──
  insertTask(db, { id: DUP_ID, projectId: 'p1', title: '同前缀任务', status: 'running', createdAt: '2026-12-09 00:00:03' });
  const d = resolveTaskId(db, 'f966a724', { projectId: 'p1' });
  ok(d.id === undefined && d.error === 'task_not_found', 'D1 同前缀多条 ⇒ 判为 task_not_found（歧义）');
  ok((d.suggestions?.length ?? 0) >= 2, 'D2 歧义候选 ≥2', String(d.suggestions?.length));
  ok((d.suggestions ?? []).every((s) => s.id.toLowerCase().startsWith('f966a724')), 'D3 歧义候选都带该前缀');
  // 歧义标本用完即撤：后面 H/J 要复现「8 位前缀唯一」的成功路径。
  db.prepare('DELETE FROM wa_tasks WHERE id = ?').run(DUP_ID);

  // ── E 无关 id ⇒ 不编造 ──
  const e = resolveTaskId(db, UNRELATED_ID, { projectId: 'p1' });
  ok(e.id === undefined && e.error === 'task_not_found', 'E1 无关 id 判为 task_not_found');
  eq(e.suggestions, [], 'E2 无关 id 候选为空（不编造）');

  // ── F 不跨项目猜 ──
  insertTask(db, { id: OTHER_PROJECT_ID, projectId: 'p2', title: '别的项目任务', status: 'pending', createdAt: '2026-12-09 00:00:04' });
  const otherTypo = 'aaaaaaaa-1969-4fe0-9793-cc05df20500X';
  eq(resolveTaskId(db, otherTypo, { projectId: 'p1' }).suggestions, [], 'F1 p1 作用域内不提示 p2 的近似 id');
  eq(resolveTaskId(db, otherTypo, { projectId: 'p2' }).suggestions?.[0]?.id, OTHER_PROJECT_ID, 'F2 p2 作用域内命中本项目任务');

  // ── G 工具真实 execute：抄错一位回候选（错误路径不落库）──
  const tools = buildTools({ db } as never, 'parent-1', 'p1', '/tmp') as unknown as ToolBag;
  const convCount = () => (db.prepare('SELECT COUNT(*) AS c FROM wa_task_conversations WHERE task_id = ?').get(REAL_ID) as { c: number }).c;

  const g1 = await call(tools, 'update_task_status', { targetTaskId: TYPO_ID, status: 'archived', reason: '测试' });
  eq(g1.error, '任务不存在', 'G1 update_task_status 抄错一位回「任务不存在」');
  eq((g1.suggestions as Array<{ id: string }> | undefined)?.[0]?.id, REAL_ID, 'G2 update_task_status 附候选');
  ok(String(g1.hint ?? '').includes(REAL_ID), 'G3 update_task_status hint 点名建议 id');

  // ── H task_get：8 位短 id 解析成功（0→1 正面断言）──
  const h1 = await call(tools, 'task_get', { targetTaskId: 'f966a724' });
  eq(h1.id, REAL_ID, 'H1 task_get 8 位前缀解析到真实任务');
  eq(h1.conversationCount, 0, 'H2 初始会话数 0');
  db.prepare("INSERT INTO wa_task_conversations (id, task_id, role, content) VALUES ('c1', ?, 'assistant', '结论')").run(REAL_ID);
  const h2 = await call(tools, 'task_get', { targetTaskId: REAL_ID });
  eq(h2.conversationCount, 1, 'H3 插入一条会话后计数 0→1（正面断言）');

  // ── I task_get 抄错一位 ⇒ 附候选 ──
  const i1 = await call(tools, 'task_get', { targetTaskId: TYPO_ID });
  eq(i1.error, '任务不存在', 'I1 task_get 抄错一位回「任务不存在」');
  eq((i1.suggestions as Array<{ id: string }> | undefined)?.[0]?.id, REAL_ID, 'I2 task_get 附候选');

  // ── J send_message_to_task：解析不到不插孤儿行 ──
  const before = convCount();
  const j1 = await call(tools, 'send_message_to_task', { toTaskId: TYPO_ID, content: '你好' });
  eq(j1.error, '任务不存在', 'J1 send_message_to_task 抄错一位回「任务不存在」');
  eq((j1.suggestions as Array<{ id: string }> | undefined)?.[0]?.id, REAL_ID, 'J2 send_message_to_task 附候选');
  eq(convCount(), before, 'J3 解析不到时不插孤儿会话行');
  const j2 = await call(tools, 'send_message_to_task', { toTaskId: 'f966a724', content: '你好' });
  eq(j2.status, 'sent', 'J4 8 位前缀解析成功后正常投递');
  ok(convCount() > before, 'J5 投递成功新增会话行（0→1 方向）');

  // ── S 静态接线 ──
  const control = CODE(`${A}/src/main/core/tools/control.ts`);
  const readonly = CODE(`${A}/src/main/core/tools/readonly.ts`);
  const resource = CODE(`${A}/src/main/core/tools/resource.ts`);
  ok((control.match(/resolveTaskId\(/g) ?? []).length >= 2, 'S1 control.ts 至少两处调用 resolveTaskId（update_task_status / send_message_to_task）');
  ok(/update_task_status:[\s\S]*resolveTaskId\(/.test(control), 'S2 update_task_status 接线 resolveTaskId');
  ok(/send_message_to_task:[\s\S]*resolveTaskId\(/.test(control), 'S3 send_message_to_task 接线 resolveTaskId');
  ok((readonly.match(/resolveTaskId\(/g) ?? []).length >= 1, 'S4 readonly.ts 接线 resolveTaskId');
  ok(control.includes('suggestions') && readonly.includes('suggestions'), 'S5 错误体含 suggestions 字段');
  ok(resource.includes('update_task_status') && resource.includes('archived') && resource.includes('不要恢复重跑'), 'S6 await_subagents 提示补「归档=放弃 / 代交付不要重跑」');
  ok(fs.existsSync(path.join(ROOT, `${A}/src/main/core/task-id-suggest.ts`)), 'S7 解析器在册');
  ok(/^zx_\d{8}_\d+_s5$/.test(SELF_ROUND), 'S8 轮次标识由文件名派生', SELF_ROUND);

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
