/**
 * zx_20261204_9 S5「方·待」受控复跑 —— 方案完成后的 P/Q 待确认只读读模型。
 *
 * 分组：
 *   A 抽词与文档来源（P1/P2/Q1、章节优先、按文档去重、父任务下钻子任务）
 *   B 有界与精确计数（limit 生效、count 不截断）
 *   C 读不到 ≠ 0（删文档 ⇒ error；缺表 ⇒ error）
 *   D 知识待办五组接线（planPending 单组失败只影响该组）
 *   E 空态（无待确认 ⇒ ok/0）与只读（任务状态/交付物行数不变）
 *   F 静态接线（core / ipc / renderer 各一处；零写入 / 零 electron / 零网络）
 *
 * 纪律：断言文案不含失败字形；夹具按生产初始化顺序；不写「只为下一轮」的字面量；
 *       build 由 `checkBuildPins` 派生核对（build 值由控制端在收口时统一抬到本轮）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { checkBuildPins } from './lib/rr-pins.js';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import {
  extractPlanPendingItems,
  listPlanPending,
  PLAN_PENDING_DEFAULT_LIMIT,
} from '../apps/worker-ant-desktop/src/main/core/plan-pending.js';
import { buildKnowledgeInbox } from '../apps/worker-ant-desktop/src/main/core/knowledge-inbox.js';
import { ensureSelfEvolveTable } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';

let pass = 0;
let fail = 0;
let skipped = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
function skip(label: string): void { skipped++; console.log(`  · SKIP ${label}`); }

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const ROUND = SELF.replace(/^rr_/, '').replace(/_b\d+$/, '');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261204-9-b2-'));
let dbSeq = 0;
function mkdb(): Database.Database {
  return initDatabase(path.join(tmpRoot, `db-${++dbSeq}`));
}

/** 方案文档按生产惯例落在 plans/ 下（读口只认方案文档；见 core/plan-pending 的路径判据）。 */
function writeDoc(name: string, body: string): string {
  const dir = path.join(tmpRoot, 'plans', 'improve');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, name);
  fs.writeFileSync(p, body, 'utf-8');
  return p;
}

const PLAN1 = writeDoc('plan1.md', `# 夹具方案

## 一、背景
- P9 正文里的旧事，不在待确认章节，不该被抽。

## 二、待确认问题（实施前逐条裁定）

- **P1 容量上限取多少**：默认 256 MiB。
- P2 反例正文的最小长度。

## 三、验收
- Q9 验收段里的编号不是待确认。
`);

const PLAN2 = writeDoc('plan2.md', `# 骨架

### 待确认问题清单

- Q1 **多国语言是否立项**？默认不立项。
`);

const EMPTY = writeDoc('empty.md', `# 空文档

没有待确认项。
`);

const NONPLAN = writeDoc('nonplan.md', `## 待确认

- Q7 非方案任务的文档不该出现。
`);

// 真库标本（2026-12-04）：plan 类任务的子树交付物里混着 plans/ 之外的陈旧 README；
// 它不是方案文档，里面的 P/Q 不得混进待确认组，也不得因路径失效把整组打成 error。
const STRAY = path.join(tmpRoot, '参考项目', 'README.md');
fs.mkdirSync(path.dirname(STRAY), { recursive: true });
fs.writeFileSync(STRAY, '## 待确认\n\n- P8 路径不在 plans 下，不该出现。\n', 'utf-8');

function seedTask(
  db: Database.Database,
  input: { id: string; title: string; parent?: string; status?: string },
): void {
  db.prepare(
    'INSERT INTO wa_tasks (id, project_id, title, status, parent_task_id) VALUES (?, ?, ?, ?, ?)',
  ).run(input.id, 'p1', input.title, input.status ?? 'completed', input.parent ?? '');
}

function seedDeliverable(db: Database.Database, id: string, taskId: string, filePath: string): void {
  db.prepare(
    "INSERT INTO wa_deliverables (id, project_id, task_id, type, name, file_path) VALUES (?, 'p1', ?, 'doc', ?, ?)",
  ).run(id, taskId, path.basename(filePath), filePath);
}

/** 生产同序：先建表（initDatabase），再插行；父任务无自有 doc、子任务有 doc。 */
function seedPlanTree(db: Database.Database): void {
  db.prepare("INSERT INTO wa_projects (id, name) VALUES ('p1', '夹具项目')").run();
  seedTask(db, { id: 'plan-parent', title: '夹具新一轮方案规划' });
  seedTask(db, { id: 'plan-child', title: '撰写最终实施方案', parent: 'plan-parent' });
  seedTask(db, { id: 'plan-child-2', title: '整理问题清单', parent: 'plan-parent' });
  seedTask(db, { id: 'plan-child-3', title: '补充空文档', parent: 'plan-parent' });
  seedTask(db, { id: 'fix-root', title: '修复核实发现的问题' });
  seedDeliverable(db, 'd1', 'plan-child', PLAN1);
  seedDeliverable(db, 'd2', 'plan-child-2', PLAN2);
  seedDeliverable(db, 'd3', 'plan-child-3', EMPTY);
  seedDeliverable(db, 'd4', 'fix-root', NONPLAN);
  seedDeliverable(db, 'd5', 'plan-child-3', STRAY);
}

function labelOf(item: string): string {
  return /^([PQ]\d{1,2})/.exec(item)?.[1] ?? '';
}
function labelsOf(items: Array<{ item: string }>): string[] {
  return items.map((x) => labelOf(x.item)).sort();
}

// ==================== A：抽词与文档来源 ====================
function runA(): void {
  console.log('\n[A] 抽词与文档来源');
  const db = mkdb();
  seedPlanTree(db);
  const r = listPlanPending(db as never);
  ok(r.status === 'ok', '方案树读取成功');
  if (r.status !== 'ok') return;
  eq(labelsOf(r.items), ['P1', 'P2', 'Q1'], '抽出 P1/P2/Q1（按文档去重）');
  eq(r.count, 3, '计数 = 实际条目数（非文档数）');
  eq([...new Set(r.items.map((x) => path.basename(x.docPath)))].sort(), ['plan1.md', 'plan2.md'],
    '文档来源覆盖两份方案（父任务下钻子任务）');
  eq([...new Set(r.items.map((x) => x.taskId))], ['plan-parent'],
    '父任务先扫、认领文档（点击跳方案任务）');
  ok(!r.items.some((x) => ['P9', 'Q9', 'Q7', 'P8'].includes(labelOf(x.item))),
    '待确认章节外的 P9/Q9、非方案任务的 Q7、plans/ 外陈旧 README 的 P8 均不出现');
  eq(r.items[0]?.item.includes('**') ?? true, false, '条目原文已去掉加粗标记');

  // 章节优先 / 无待确认标题时全文回退——抽词规则本体的两只标本。
  eq(extractPlanPendingItems('## 待确认\n- Q1 是\n## 其他\n- Q2 不是'), ['Q1 是'], '只抽「待确认」章节');
  eq(extractPlanPendingItems('## 背景\n- P1 无待确认标题时全文回退'), ['P1 无待确认标题时全文回退'],
    '无待确认标题 ⇒ 全文按行首正则回退');
  eq(extractPlanPendingItems('```\n- P1 代码块内不算\n```\n## 待确认\n- P2 算'), ['P2 算'],
    '围栏代码块内的编号不算');
}

// ==================== B：有界与精确计数 ====================
function runB(): void {
  console.log('\n[B] 有界与精确计数');
  const db = mkdb();
  seedPlanTree(db);
  const lim = listPlanPending(db as never, { limit: 2 });
  ok(lim.status === 'ok', 'limit=2 读取成功');
  if (lim.status !== 'ok') return;
  eq(lim.count, 3, 'count 不随 limit 截断');
  eq(lim.items.length, 2, 'items 按 limit 有界');
  const lim0 = listPlanPending(db as never, { limit: 0 });
  ok(lim0.status === 'ok' && lim0.items.length === 3, 'limit=0 回落缺省（不返回空）');
  eq(PLAN_PENDING_DEFAULT_LIMIT, 20, '缺省展示上限 20');
}

// ==================== C：读不到 ≠ 0 ====================
function runC(): void {
  console.log('\n[C] 读不到 ≠ 0');
  const gone = writeDoc('gone.md', '## 待确认\n- Q3 会被删掉\n');
  const db = mkdb();
  db.prepare("INSERT INTO wa_projects (id, name) VALUES ('p1', '夹具项目')").run();
  seedTask(db, { id: 'plan-gone', title: '夹具方案规划' });
  seedDeliverable(db, 'd-gone', 'plan-gone', gone);
  fs.rmSync(gone);
  const r = listPlanPending(db as never);
  eq(r.status, 'error', '文档被删 ⇒ error（不回落成 0）');
  ok(r.status === 'error' && r.error.includes('gone.md'), '错误文案带具体文档路径');

  const noTable = mkdb();
  noTable.prepare('DROP TABLE wa_deliverables').run();
  const nt = listPlanPending(noTable as never);
  eq(nt.status, 'error', '缺 wa_deliverables ⇒ error');
  ok(nt.status === 'error' && nt.error.includes('wa_deliverables'), '缺表错误点名表');
}

// ==================== D：知识待办五组接线 ====================
function runD(): void {
  console.log('\n[D] 知识待办五组接线');
  const db = mkdb();
  ensureSelfEvolveTable(db as never);
  seedPlanTree(db);
  const r = buildKnowledgeInbox(db as never);
  for (const k of ['lessons', 'skills', 'packs', 'proposals', 'planPending'] as const) {
    ok(k in r, `第五组接线在册：${k}`);
  }
  eq(r.planPending.status, 'ok', 'planPending 成功读取');
  if (r.planPending.status === 'ok') {
    eq(labelsOf(r.planPending.items), ['P1', 'P2', 'Q1'], '待办页第五组与直读口条目一致');
    eq(r.planPending.count, 3, '第五组计数与文档条目一致');
  }
  eq(r.lessons.status, 'ok', '其余组照常（经验）');
  eq(r.skills.status, 'ok', '其余组照常（技能）');

  const broken = mkdb();
  ensureSelfEvolveTable(broken as never);
  seedPlanTree(broken);
  broken.prepare('DROP TABLE wa_deliverables').run();
  const b = buildKnowledgeInbox(broken as never);
  eq(b.planPending.status, 'error', '缺交付物表 ⇒ 仅第五组 error');
  eq(b.lessons.status, 'ok', '第五组失败不影响经验组');
  eq(b.skills.status, 'ok', '第五组失败不影响技能组');
  eq(b.packs.status, 'ok', '第五组失败不影响领域包组');
  eq(b.proposals.status, 'ok', '第五组失败不影响提案组');
}

// ==================== E：空态与只读 ====================
function runE(): void {
  console.log('\n[E] 空态与只读');
  const db = mkdb();
  db.prepare("INSERT INTO wa_projects (id, name) VALUES ('p1', '夹具项目')").run();
  seedTask(db, { id: 'clean-plan', title: '空方案规划' });
  seedDeliverable(db, 'd-empty', 'clean-plan', EMPTY);
  const r = listPlanPending(db as never);
  eq(r.status === 'ok' ? r.count : -1, 0, '无待确认文档 ⇒ ok/0');
  eq(r.status === 'ok' ? r.items.length : -1, 0, 'ok 且条目为空');

  // 只读：调用前后任务状态与交付物行数逐值不变。
  const before = db.prepare("SELECT id, status FROM wa_tasks ORDER BY id").all() as Array<{ id: string; status: string }>;
  const dBefore = db.prepare('SELECT COUNT(*) AS c FROM wa_deliverables').get() as { c: number };
  listPlanPending(db as never);
  buildKnowledgeInbox(db as never);
  const after = db.prepare("SELECT id, status FROM wa_tasks ORDER BY id").all() as Array<{ id: string; status: string }>;
  const dAfter = db.prepare('SELECT COUNT(*) AS c FROM wa_deliverables').get() as { c: number };
  eq(after, before, '读模型不改任务状态');
  eq(dAfter.c, dBefore.c, '读模型不改交付物行数');
}

// ==================== F：静态接线 ====================
function runF(): void {
  console.log('\n[F] 静态接线');
  const read = (rel: string): string => fs.readFileSync(path.join(root, A, rel), 'utf-8');
  const core = read('src/main/core/plan-pending.ts');
  ok(/export function listPlanPending/.test(core), 'core/plan-pending 读口在册');
  ok(core.includes('resolvePlanDocRows'), '文档来源复用 task-accounting 唯一真源');
  ok(!/from\s+'electron'/.test(core) && !/fetch\(|node:https?/.test(core), '读模型零 electron / 零网络');
  ok(!/\b(INSERT|UPDATE|DELETE)\b/i.test(core), '读模型零写入语句');

  const inbox = read('src/main/core/knowledge-inbox.ts');
  ok(inbox.includes('planPending') && inbox.includes('listPlanPending'), '待办读模型接第五组');
  const ipc = read('src/main/ipc/knowledge.ipc.ts');
  ok(ipc.includes("ipcMain.handle('knowledge:inbox'") && ipc.includes('buildKnowledgeInbox'),
    'knowledge:inbox 原样带出第五组');

  const page = read('renderer/src/pages/InboxPage.tsx');
  ok(page.includes('方案待确认'), '待办页有「方案待确认」组');
  ok(page.includes('ki.planPending'), '页面消费 planPending');
  ok(page.includes('navigate(`/tasks/${p.taskId}`)'), '条目点击跳任务详情');
  ok(page.includes('不当作「没有」'), '读失败如实上屏（不显示 0）');
}

(async () => {
  runA();
  runB();
  runC();
  runD();
  runE();
  runF();

  {
    checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
    ok(fs.existsSync(path.join(root, 'plans/improve', `${ROUND}.md`)), '本轮方案文件在场', ROUND);
  }

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped`);
  if (fail > 0) process.exitCode = 1;
})();
