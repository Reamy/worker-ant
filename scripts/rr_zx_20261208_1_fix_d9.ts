/**
 * rr_zx_20261208_1_fix_d9 —— 缺陷 D9「并行 code 里程碑同树互踩」的受控回归。
 *
 * 病灶：一次「开始实施」由调度器**并行**拉起多个 code 里程碑，它们在同一棵工作树里改同一批文件——
 *   各自的 typecheck / git status 读到别人的半成品，于是「假 typecheck 通过」或「假暂停」。
 *
 * 治法（引擎兜底串行，用户 2026-12-08 裁定）：从 pending 挑任务时，若该任务是 code 形态，且
 *   **同一工作目录**下已有 `status='executing'` 的 code 任务，则本轮跳过（任务保持 pending，
 *   下一跳再看）。非 code 形态完全不受此闸；`paused/completed` 不占位；同一批扫描里已选中的
 *   code 任务也占位（否则同一次扫描会同时入队两个）。
 *
 * 纪律（承 rr_zx_20261208_1_fix_d4b / rr_zx_20261022_2）：
 *   · 直引**真调度器类与真私有方法**（被删/改名即编译期失败，不扫字符串冒充行为）。
 *   · 两侧标本同试：code vs 非 code、同目录 vs 异目录、executing vs paused/completed。
 *   · 计数器类断言给 0→1 正面值，不以"不抛"代替。
 *   · 断言文案不含失败字形（`rr:all` 汇总器按字形计数）。
 *   · 静态断言先 `stripKeepingLines` 剥注释。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TaskScheduler } from '../apps/worker-ant-desktop/src/main/core/task-scheduler.js';
import { stripKeepingLines } from './lib/rr-pins.js';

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

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-d9-'));
const dirA = path.join(tmpRoot, 'work-a');
const dirB = path.join(tmpRoot, 'work-b');
const dirShared = path.join(tmpRoot, 'work-shared');
for (const d of [dirA, dirB, dirShared]) fs.mkdirSync(d, { recursive: true });

/* ── 夹具 schema：逐列照抄 database.ts 中本套件触达的表（不缺列、不放宽 NOT NULL）── */
const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '');
CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT DEFAULT '', status TEXT DEFAULT 'active',
  working_dir TEXT DEFAULT '', context_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT 'p1', parent_task_id TEXT DEFAULT '',
  title TEXT DEFAULT '', description TEXT DEFAULT '', status TEXT DEFAULT 'pending', priority INTEGER DEFAULT 0,
  context_json TEXT DEFAULT '{}', depends_on TEXT DEFAULT '', source TEXT DEFAULT 'test',
  acceptance_criteria TEXT DEFAULT '', quality_score REAL, aggregate_version INTEGER DEFAULT 0,
  position_id TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL,
  content TEXT DEFAULT '', tool_calls TEXT, token_count INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT DEFAULT '{}',
  status TEXT DEFAULT 'pending', retry_count INTEGER DEFAULT 0, max_retries INTEGER DEFAULT 3,
  scheduled_at TEXT, started_at TEXT, completed_at TEXT, error TEXT,
  created_at TEXT DEFAULT (datetime('now')));
`;

type AnyDb = import('better-sqlite3').Database;
const mkdb = (): AnyDb => {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  return d as unknown as AnyDb;
};

const addProject = (db: AnyDb, id: string, opts: { workingDir?: string; status?: string; maxConcurrency?: number } = {}): void => {
  db.prepare('INSERT INTO wa_projects (id, name, status, working_dir, context_json) VALUES (?, ?, ?, ?, ?)')
    .run(id, id, opts.status ?? 'active', opts.workingDir ?? '',
      JSON.stringify(opts.maxConcurrency ? { rhythm: { maxConcurrency: opts.maxConcurrency } } : {}));
};

interface FixtureTask {
  id: string;
  project?: string;
  title?: string;
  status?: string;
  ctx?: Record<string, unknown>;
  priority?: number;
  createdAt?: string;
  parent?: string;
}
// 形态可靠的题面标本（走生产分类器真判，不写死 archetype）：
const CODE_TITLE = '实现订单导出模块';
const CODE_TITLE_2 = '实现权限校验模块';
const DOC_TITLE = '撰写产品需求文档';
const DOC_TITLE_2 = '撰写项目复盘报告';

const addTask = (db: AnyDb, t: FixtureTask): void => {
  db.prepare(`INSERT INTO wa_tasks (id, project_id, parent_task_id, title, description, status, priority, context_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, '', ?, ?, ?, COALESCE(?, datetime('now')), datetime('now'))`)
    .run(t.id, t.project ?? 'p1', t.parent ?? '', t.title ?? `T-${t.id}`, t.status ?? 'pending',
      t.priority ?? 0, JSON.stringify(t.ctx ?? {}), t.createdAt ?? null);
};
const statusOf = (db: AnyDb, id: string): string =>
  (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(id) as { status: string }).status;
const setStatus = (db: AnyDb, id: string, st: string): void => {
  db.prepare('UPDATE wa_tasks SET status = ?, updated_at = datetime(\'now\') WHERE id = ?').run(st, id);
};
const picked = (sch: TaskScheduler): string[] =>
  [...(sch as unknown as { pending: Map<string, unknown> }).pending.keys()].sort();
const runScan = (sch: TaskScheduler): void =>
  (sch as unknown as { scanReadyTasks(): void }).scanReadyTasks();

/* ══════════════════ A. 形态判定（真分类器 + 指定覆盖） ══════════════════ */
function groupA(): void {
  console.log('\n【A】code 形态判定：题面分类 / 执行体回写 / 手动与节点指定（三处真源）');
  const db = mkdb();
  const sch = new TaskScheduler(db as never);
  const form = (row: Record<string, unknown>): boolean =>
    (sch as unknown as { isCodeFormTask(r: Record<string, unknown>): boolean }).isCodeFormTask(row);

  eq([form({ id: 'a1', title: CODE_TITLE, context_json: '{}' }), form({ id: 'a2', title: DOC_TITLE, context_json: '{}' })],
    [true, false],
    'A-1 ★两侧标本：编码题面判 code、文档题面判非 code（走生产分类器，不写死形态）');
  eq([form({ id: 'a3', title: 'x', context_json: JSON.stringify({ archetype: 'code' }) }),
    form({ id: 'a4', title: 'x', context_json: JSON.stringify({ archetype: 'document' }) })],
    [true, false],
    'A-2 ★执行体写回的 `context_json.archetype` 生效（续跑任务按上一轮最终档，不重新猜）');
  eq([form({ id: 'a5', title: 'x', context_json: JSON.stringify({ archetype_override: 'code' }) }),
    form({ id: 'a6', title: CODE_TITLE, context_json: JSON.stringify({ archetype_override: 'document' }) })],
    [true, false],
    'A-3 ★★手动指定优先于题面（两个方向都试）：题面不像码但手动定 code ⇒ 是；题面像码但手动定 document ⇒ 不是');
  eq([form({ id: 'a7', title: 'x', context_json: JSON.stringify({ node_archetype: 'code' }) }),
    form({ id: 'a8', title: 'x', context_json: 'not json' })],
    [true, false],
    'A-4 节点指定同源生效；坏 JSON 判不出 ⇒ 不挡（串行是增益，不因一条坏账冻住调度）');
  eq([form({ id: 'a9', title: '你好', context_json: '{}' }), form({ id: 'a10', title: '', context_json: '' })],
    [false, false],
    'A-5 ★非 code 与空题面都判 false（非 code 形态完全不受此闸）');
}

/* ══════════════════ B. 同项目 code 串行（DB executing + 同批已选） ══════════════════ */
function groupB(): void {
  console.log('\n【B】同项目：code 并发 = 1（同批只起 1 个；完成/暂停后放行）');

  // B-1 两个 code 同批 pending ⇒ 恰起 1 个，另一个仍是 pending
  {
    const db = mkdb();
    addProject(db, 'p1');
    addTask(db, { id: 'c1', title: CODE_TITLE, createdAt: '2026-01-01 00:00:01' });
    addTask(db, { id: 'c2', title: CODE_TITLE_2, createdAt: '2026-01-01 00:00:02' });
    const sch = new TaskScheduler(db as never);
    runScan(sch);
    eq(picked(sch), ['c1'], 'B-1 ★★同批两个 code 只入队 1 个（先到先得），且不是 0 个（串行不是罢停）');
    eq([statusOf(db, 'c1'), statusOf(db, 'c2')], ['pending', 'pending'],
      'B-2 两行在库里都仍是 pending（软闸只入内存队列；"被跳过"不是"被收掉"）');
  }

  // B-3 第一个完成 ⇒ 第二个下一轮被拉起
  {
    const db = mkdb();
    addProject(db, 'p1');
    addTask(db, { id: 'c1', title: CODE_TITLE, createdAt: '2026-01-01 00:00:01' });
    addTask(db, { id: 'c2', title: CODE_TITLE_2, createdAt: '2026-01-01 00:00:02' });
    const s1 = new TaskScheduler(db as never);
    runScan(s1);
    eq(picked(s1), ['c1'], 'B-3 第一跳恰起 c1');
    setStatus(db, 'c1', 'completed');
    const s2 = new TaskScheduler(db as never);
    runScan(s2);
    eq(picked(s2), ['c2'], 'B-4 ★★c1 完成后下一跳放行 c2（completed 不占此闸）');
  }

  // B-5 第一个暂停 ⇒ 第二个仍被拉起（暂停不等于永久堵死）
  {
    const db = mkdb();
    addProject(db, 'p1');
    addTask(db, { id: 'c1', title: CODE_TITLE, status: 'executing', ctx: { archetype: 'code' } });
    addTask(db, { id: 'c2', title: CODE_TITLE_2 });
    const s1 = new TaskScheduler(db as never);
    runScan(s1);
    eq(picked(s1), [], 'B-5 ★在跑的 code 占住同目录 ⇒ 另一件本轮不入队（0 个，不是 0 误伤全部）');
    setStatus(db, 'c1', 'paused');
    const s2 = new TaskScheduler(db as never);
    runScan(s2);
    eq(picked(s2), ['c2'], 'B-6 ★★paused 不占此闸：上一件暂停后下一件当轮放行（否则一条暂停会永久堵死后续）');
  }

  // B-7 DB 快照路径：executing 是同目录 code，pending 自己也同目录
  {
    const db = mkdb();
    addProject(db, 'p1');
    addTask(db, { id: 'run', title: CODE_TITLE, status: 'executing', ctx: { archetype: 'code' } });
    addTask(db, { id: 'wait', title: CODE_TITLE_2 });
    const sch = new TaskScheduler(db as never);
    runScan(sch);
    eq(picked(sch), [], 'B-7 ★真库查询路径：`status=\'executing\'` 精确匹配到在跑的 code ⇒ 待办保持不入队');
    eq([statusOf(db, 'run'), statusOf(db, 'wait')], ['executing', 'pending'],
      'B-8 在跑者未被改动、待办仍是 pending（闸只跳过，不碰状态）');
  }
}

/* ══════════════════ C. 非 code 不受限 / 工作目录边界 ══════════════════ */
function groupC(): void {
  console.log('\n【C】非 code 并行、跨目录/跨项目不互挡');

  // C-1 两个文档任务并行
  {
    const db = mkdb();
    addProject(db, 'p1');
    addTask(db, { id: 'd1', title: DOC_TITLE });
    addTask(db, { id: 'd2', title: DOC_TITLE_2 });
    const sch = new TaskScheduler(db as never);
    runScan(sch);
    eq(picked(sch), ['d1', 'd2'], 'C-1 ★两个非 code 任务照旧并行（串行闸只限 code）');
  }

  // C-2 code 在跑 + 文档待办 ⇒ 文档照起
  {
    const db = mkdb();
    addProject(db, 'p1', { workingDir: dirShared });
    addTask(db, { id: 'run', title: CODE_TITLE, status: 'executing', ctx: { archetype: 'code' } });
    addTask(db, { id: 'doc', title: DOC_TITLE });
    const sch = new TaskScheduler(db as never);
    runScan(sch);
    eq(picked(sch), ['doc'], 'C-2 ★同目录已有 code 在跑，非 code 待办不受此闸（code + 文档并发不被挡）');
  }

  // C-3 跨项目无工作目录：互不挡
  {
    const db = mkdb();
    addProject(db, 'p1');
    addProject(db, 'p2');
    addTask(db, { id: 'c1', project: 'p1', title: CODE_TITLE, status: 'executing', ctx: { archetype: 'code' } });
    addTask(db, { id: 'c2', project: 'p2', title: CODE_TITLE_2 });
    const sch = new TaskScheduler(db as never);
    runScan(sch);
    eq(picked(sch), ['c2'], 'C-3 ★跨项目且都没配工作目录 ⇒ 各按项目分组，互不挡（"无目录则同项目"）');
  }

  // C-4 跨项目但共用同一工作目录：互挡
  {
    const db = mkdb();
    addProject(db, 'p1', { workingDir: dirShared });
    addProject(db, 'p2', { workingDir: dirShared });
    addTask(db, { id: 'c1', project: 'p1', title: CODE_TITLE, status: 'executing', ctx: { archetype: 'code' } });
    addTask(db, { id: 'c2', project: 'p2', title: CODE_TITLE_2 });
    const sch = new TaskScheduler(db as never);
    runScan(sch);
    eq(picked(sch), [], 'C-4 ★★两个项目共用同一工作目录 ⇒ 同树不并行（挡住的是树，不是项目名）');
  }

  // C-5 跨项目、不同工作目录：不互挡
  {
    const db = mkdb();
    addProject(db, 'p1', { workingDir: dirA });
    addProject(db, 'p2', { workingDir: dirB });
    addTask(db, { id: 'c1', project: 'p1', title: CODE_TITLE, status: 'executing', ctx: { archetype: 'code' } });
    addTask(db, { id: 'c2', project: 'p2', title: CODE_TITLE_2 });
    const sch = new TaskScheduler(db as never);
    runScan(sch);
    eq(picked(sch), ['c2'], 'C-5 ★不同工作目录 ⇒ 两个 code 可并行（不过度串行，保住既有并行语义）');
  }

  // C-6 同目录尾部斜杠归一：`/x/` 与 `/x` 是同一棵树
  {
    const db = mkdb();
    addProject(db, 'p1', { workingDir: dirShared + path.sep });
    addProject(db, 'p2', { workingDir: dirShared });
    addTask(db, { id: 'c1', project: 'p1', title: CODE_TITLE, status: 'executing', ctx: { archetype: 'code' } });
    addTask(db, { id: 'c2', project: 'p2', title: CODE_TITLE_2 });
    const sch = new TaskScheduler(db as never);
    runScan(sch);
    eq(picked(sch), [], 'C-6 ★目录键归一（`path.resolve`）：带尾部斜杠与不带的同树必须互挡，否则绕过闸只差一个字符');
  }
}

/* ══════════════════ D. 接线：在既有 10s 扫描节拍上、无新增轮询 ══════════════════ */
function groupD(): void {
  console.log('\n【D】接线：闸在 `scanReadyTasks` 内、复用既有节拍、状态精确匹配');
  const src = stripKeepingLines(fs.readFileSync(path.join(ROOT, A, 'src/main/core/task-scheduler.ts'), 'utf-8')).join('\n');

  ok(/const busyCodeKeys = this\.codeBusyWorkKeys\(\);/.test(src),
    'D-1 ★扫描入口真建"在跑 code 占用的工作目录键"快照（不是只写了方法不调用）');
  ok(/if \(codeWorkKey && busyCodeKeys\.has\(codeWorkKey\)\) \{[\s\S]{0,200}?continue;/.test(src),
    'D-2 ★命中即 `continue`（任务保持 pending，等下一跳再说）');
  ok(/if \(codeWorkKey\) busyCodeKeys\.add\(codeWorkKey\);/.test(src),
    'D-3 ★选中后把本任务的目录键补进快照（否则同一次扫描会同时入队两个 code）');

  const busyFn = /private codeBusyWorkKeys\(\): Set<string> \{([\s\S]*?)\n  \}/.exec(src)?.[1] ?? '';
  ok(/WHERE status = 'executing'/.test(busyFn),
    'D-4 ★★"在跑"只认 `status = \'executing\'` 精确匹配（DB 查，不靠内存残留）');
  ok(!/(paused|completed|failed|archived)/.test(busyFn),
    'D-5 ★反证：占位集合**不含** paused/completed/failed/archived（否则一条暂停永久堵死后续）');

  const scanFn = /private scanReadyTasks\(\): void \{([\s\S]*?)\n  \}\n/.exec(src)?.[1] ?? '';
  ok(/const busyCodeKeys = this\.codeBusyWorkKeys\(\);/.test(scanFn) && /if \(codeWorkKey && busyCodeKeys\.has\(codeWorkKey\)\)/.test(scanFn),
    'D-6 ★闸确实在 `scanReadyTasks` 内（复用既有 10s 扫描节拍，未新增轮询定时器）');
  ok(!/setInterval\([\s\S]{0,80}codeBusyWorkKeys/.test(src),
    'D-7 ★反证：零处为串行闸新起 `setInterval`（不新增轮询）');
  ok(/const codeWorkKey = this\.isCodeFormTask\(task\) \? this\.workKeyOf\(task\) : '';/.test(scanFn),
    'D-8 ★非 code 任务取空键 ⇒ 不进闸（形态判定在选任务这一跳上，不是凭空挡）');
}

function main(): void {
  console.log('\n=== D9 A 形态判定 ===');
  groupA();
  console.log('\n=== D9 B 同项目 code 串行 ===');
  groupB();
  console.log('\n=== D9 C 非 code / 目录边界 ===');
  groupC();
  console.log('\n=== D9 D 接线 ===');
  groupD();
}

try {
  main();
} catch (e) {
  console.error('套件异常：', e);
  fail++;
} finally {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* best-effort */ }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261208_1_fix_d9: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}
