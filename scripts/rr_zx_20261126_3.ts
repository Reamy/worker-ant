/**
 * zx_20261126_3「收·洁·承·名」受控复跑。
 *
 * 分组（按方案 §3）：
 *   A「洁·探针尺」 reasoning-probe 在 SQL / JS 两侧同义；旧探针标本不回归
 *   B「洁·引擎件」 isEngineDataArtifact：库族/探针/快照/日志为真，业务文件与数据目录外为假
 *   C「洁·写口」   合法文件仍能登记（0 → 1 正面断言）；flush 守卫已接线且两处都传 dataDir
 *   D「承·摘要」   完成通知读 completion_summary；detail 优先；两处都空才说「未附摘要」
 *   E「承·后续」   收尾承诺判定两侧；有子任务/pending intent 时不提示
 *   F「名·判型」   推进方案不再判 code；实施方案仍判 code；撰写方案仍 document
 *   G「钉」        方案/基线在册、build pins
 *
 * 纪律：直引生产函数；两侧标本同试；断言文案不含失败字形；轮次由载体自身派生。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { docNotProbe, isEngineDataArtifact, isProbePath } from '../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js';
import { ensureDocDeliverable } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import { buildTaskNotice } from '../apps/worker-ant-desktop/src/main/core/task-notice.js';
import { detectFollowUpCommitment, followUpCommitmentCheckLine } from '../apps/worker-ant-desktop/src/main/core/follow-up-commitment.js';
import { classifyArchetypeDetailed, classifyArchetypeKeywordDetailed } from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';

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
const readLines = (file: string): string[] => stripKeepingLines(fs.readFileSync(file, 'utf-8'));

/** 最小库：本轮涉及的六张表（列只取生产读点会碰到的）。 */
function newDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_deliverables (
      id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, type TEXT NOT NULL, name TEXT,
      description TEXT, file_path TEXT, status TEXT DEFAULT 'draft', created_at TEXT, updated_at TEXT
    );
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT, parent_task_id TEXT, title TEXT, status TEXT DEFAULT 'pending', context_json TEXT
    );
    CREATE TABLE wa_memories (
      id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, memory_type TEXT, context_json TEXT
    );
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
  `);
  return db;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${ROUND}-`));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(path.join(dataDir, 'projects', 'p1'), { recursive: true });
fs.mkdirSync(path.join(dataDir, 'reasoning-probe'), { recursive: true });
fs.mkdirSync(path.join(dataDir, 'world-snapshot-diffs'), { recursive: true });
fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
fs.mkdirSync(path.join(dataDir, 'attachments', '20261126'), { recursive: true });
const legitReport = path.join(dataDir, 'projects', 'p1', 'report.md');
for (const f of [legitReport, path.join(dataDir, 'worker-ant-server.db'), path.join(dataDir, 'worker-ant-server.db-wal'), path.join(dataDir, 'reasoning-probe', 't1.jsonl'), path.join(dataDir, 'logs', 'x.log')]) {
  fs.writeFileSync(f, 'x');
}

// ── A「洁·探针尺」────────────────────────────────────────────────────────
console.log('\n【A】探针尺：reasoning-probe 两侧同义');
{
  ok(isProbePath('/repo/data/reasoning-probe/abc.jsonl'), 'A1 JS 尺认 reasoning-probe');
  ok(!isProbePath('/repo/data/projects/p1/report.md'), 'A2 JS 尺不误伤业务报告');
  ok(isProbePath('/repo/scripts/0_probe.md') && isProbePath('/repo/reports/tools/probe-x.py'), 'A3 旧探针标本不回归');

  const db = newDb();
  const ins = db.prepare('INSERT INTO wa_deliverables (id, project_id, task_id, type, name, file_path, status) VALUES (?, ?, ?, ?, ?, ?, ?)');
  ins.run('d1', 'p', 't1', 'doc', 'a', '/repo/data/reasoning-probe/abc.jsonl', 'completed');
  ins.run('d2', 'p', 't1', 'doc', 'report', '/repo/data/projects/p1/report.md', 'completed');
  ins.run('d3', 'p', 't1', 'doc', 'b', '/repo/scripts/0_probe.md', 'completed');
  const kept = db.prepare(`SELECT id FROM wa_deliverables WHERE ${docNotProbe('')} ORDER BY id`).all() as Array<{ id: string }>;
  eq(kept.map((r) => r.id), ['d2'], 'A4 SQL 尺只留业务报告（探针与 reasoning-probe 都排除）');
  db.close();
}

// ── B「洁·引擎件」────────────────────────────────────────────────────────
console.log('\n【B】引擎自有数据文件判定');
{
  ok(isEngineDataArtifact(path.join(dataDir, 'worker-ant-server.db'), dataDir), 'B1 主库为真');
  ok(isEngineDataArtifact(path.join(dataDir, 'worker-ant-server.db-wal'), dataDir), 'B2 WAL 为真');
  ok(isEngineDataArtifact(path.join(dataDir, 'worker-ant-server.db-shm'), dataDir), 'B3 SHM 为真');
  ok(isEngineDataArtifact(path.join(dataDir, 'reasoning-probe', 't1.jsonl'), dataDir), 'B4 推理探针为真');
  ok(isEngineDataArtifact(path.join(dataDir, 'world-snapshot-diffs', 't1.json'), dataDir), 'B5 世界快照差异为真');
  ok(isEngineDataArtifact(path.join(dataDir, 'logs', 'x.log'), dataDir), 'B6 运行日志为真');
  ok(!isEngineDataArtifact(legitReport, dataDir), 'B7 data/projects 下的业务报告为假');
  ok(!isEngineDataArtifact(path.join(dataDir, 'attachments', '20261126', 'a.png'), dataDir), 'B8 入站附件为假');
  ok(!isEngineDataArtifact(path.join(dataDir, 'reasoning-probe', 't1.txt'), dataDir), 'B9 只按形态收窄：探针目录里的非 jsonl 不判引擎件');
  ok(!isEngineDataArtifact(path.join(tmp, 'foo.db'), dataDir), 'B10 数据目录外的同名 db 不判引擎件（不误伤项目自己的库成果）');
  ok(!isEngineDataArtifact('', dataDir) && !isEngineDataArtifact(legitReport, ''), 'B11 空入参不判真');
}

// ── C「洁·写口」────────────────────────────────────────────────────────
console.log('\n【C】合法文件仍能登记 / flush 守卫已接线');
{
  const db = newDb();
  const before = (db.prepare('SELECT COUNT(*) AS c FROM wa_deliverables').get() as { c: number }).c;
  const r = ensureDocDeliverable(db as never, { projectId: 'p', taskId: 't1', absPath: legitReport, displayPath: 'data/projects/p1/report.md', via: 'rr' });
  const after = (db.prepare('SELECT COUNT(*) AS c FROM wa_deliverables').get() as { c: number }).c;
  ok(r.created === true, 'C1 合法文件登记成功');
  eq([before, after], [0, 1], 'C2 成果行数从 0 变 1（正面断言）');
  db.close();

  const ae = readLines(path.join(DESKTOP_SRC, 'core/agent-executor.ts')).join('\n');
  ok(ae.includes('isNonDeliverableNoisePath'), 'C3 agent-executor 引用了统一噪声判据（引擎件 + 构建缓存）');
  // zx_20261212_1 P1-d（A-F5）：命令写窗口 **不再** 自动登记 doc 交付物（用户拍板）——
  //   register 回调用 A-F5 标记早返，且不再出现 `ensureDocDeliverable(... projectId: win.projectId ...)` 建行调用。
  // zx_20261218_4 B6 改钉（更强，非放宽）：仍钉「不自动建 doc 交付物」（无 projectId: win.projectId 建行调用），
  //   并钉新事实——register 只补记本任务写入账（recordTaskFile，限工作目录内）。
  ok(/register: \(absPath: string, via: string, win: CommandWriteWindow\)/.test(ae)
    && ae.includes('recordTaskFile(db, taskId, abs, via)')
    && !ae.includes('projectId: win.projectId, taskId, absPath,'),
    'C4 flush 的 register 回调不建 doc 交付物；只补记本任务写入账（M-21）');
  const calls = ae.match(/flushTaskCommandWrites\(db, commandWriteQueue, taskId, [^)]*ctx\.dataDir\)/g) ?? [];
  eq(calls.length, 2, 'C5 两处 flush 调用都传了 ctx.dataDir');
}

// ── D「承·摘要」────────────────────────────────────────────────────────
console.log('\n【D】完成通知读 completion_summary');
{
  const db = newDb();
  const ins = db.prepare('INSERT INTO wa_tasks (id, project_id, parent_task_id, title, status, context_json) VALUES (?, ?, ?, ?, ?, ?)');
  const summary = '已完成推广方案收口：三份文档星期与世界订正，产出落盘并登记。下一步待你确认。';
  ins.run('t-with', 'p', '', '有摘要的任务', 'completed', JSON.stringify({ completion_summary: summary }));
  ins.run('t-none', 'p', '', '无摘要的任务', 'completed', JSON.stringify({}));

  const withSummary = buildTaskNotice(db as never, 't-with', 'completed');
  ok(withSummary.body.includes('已完成推广方案收口'), 'D1 有摘要时通知含摘要内容', withSummary.body.split('\n')[1] ?? '');
  ok(!withSummary.body.includes('未附摘要'), 'D2 有摘要时不再说「未附摘要」');

  const noSummary = buildTaskNotice(db as never, 't-none', 'completed');
  ok(noSummary.body.includes('未附摘要'), 'D3 真没有摘要时仍如实说「未附摘要」');

  const caller = buildTaskNotice(db as never, 't-with', 'completed', { detail: '调用方转述：只改了两行。' });
  ok(caller.body.includes('调用方转述'), 'D4 调用方 detail 优先于账上摘要');
  ok(!caller.body.includes('已完成推广方案收口'), 'D5 detail 存在时不重复账上摘要');
  db.close();
}

// ── E「承·后续」─────────────────────────────────────────────────────────
console.log('\n【E】收尾承诺的承接判定');
{
  const realSummary = '产出经用户逐项确认的推广方案；仅 §7-8 历史节点回填待你给链接，不阻断开工。';
  ok(detectFollowUpCommitment(realSummary), 'E1 真标本摘要命中（待你给 + 不阻断开工）');
  ok(!detectFollowUpCommitment('方案已交付，产出物已登记。待你确认。'), 'E2 只说「待你确认」不算承诺');
  ok(!detectFollowUpCommitment('全部完成，无需你操作。'), 'E3 普通收尾不命中');

  const db = newDb();
  db.prepare('INSERT INTO wa_tasks (id, project_id, parent_task_id, title, status, context_json) VALUES (?, ?, ?, ?, ?, ?)').run('t1', 'p', '', '主任务', 'completed', '{}');
  const line = followUpCommitmentCheckLine(db as never, { taskId: 't1', projectId: 'p', summary: realSummary });
  ok(!!line && line.includes('没有承接'), 'E4 无承接时给出 WARN');

  db.prepare('INSERT INTO wa_memories (id, project_id, task_id, memory_type, context_json) VALUES (?, ?, ?, ?, ?)')
    .run('m1', 'p', 't1', 'prospective', JSON.stringify({ prospective: { status: 'pending' } }));
  eq(followUpCommitmentCheckLine(db as never, { taskId: 't1', projectId: 'p', summary: realSummary }), null, 'E5 有 pending 前瞻记忆时不提示');

  db.prepare('DELETE FROM wa_memories').run();
  db.prepare('INSERT INTO wa_tasks (id, project_id, parent_task_id, title, status, context_json) VALUES (?, ?, ?, ?, ?, ?)').run('c1', 'p', 't1', '子任务', 'executing', '{}');
  eq(followUpCommitmentCheckLine(db as never, { taskId: 't1', projectId: 'p', summary: realSummary }), null, 'E6 有未终态子任务时不提示');

  db.prepare("UPDATE wa_tasks SET status = 'completed' WHERE id = 'c1'").run();
  ok(!!followUpCommitmentCheckLine(db as never, { taskId: 't1', projectId: 'p', summary: realSummary }), 'E7 子任务已终态不算承接');
  eq(followUpCommitmentCheckLine(db as never, { taskId: 't1', projectId: 'p', summary: '全部完成。' }), null, 'E8 非承诺摘要不提示');
  db.close();
}

// ── F「名·判型」────────────────────────────────────────────────────────
console.log('\n【F】原型判型两侧');
{
  const realTask = '产品推广营运规划方案编写。1、工蚁系统的推广运营需融合以下多元思想与方法论。2、关注商业化，商业计划方案文件存放于 business-plan 下，请继续推进商业化方案 business-plan/plans/biz_20261022.md 推进与完善。';
  const kw = classifyArchetypeKeywordDetailed(realTask);
  eq(kw?.archetype, 'document', 'F1 真标本判 document');
  eq(kw?.reason, '明确文档生成意图', 'F2 理由可读');
  const final = classifyArchetypeDetailed(realTask);
  eq(final.archetype, 'document', 'F3 能力升级不推翻（无运行/编译信号）');

  const impl = classifyArchetypeKeywordDetailed('按计划分步实施方案 plans/improve/x.md，先跑测试再提交');
  eq(impl?.archetype, 'code', 'F4 正标本「按计划分步实施方案」仍判 code');

  const writePlan = classifyArchetypeKeywordDetailed('撰写一份实施方案，写到 docs/plan.md');
  eq(writePlan?.archetype, 'document', 'F5 既有负标本「撰写一份实施方案」仍判 document');

  const pushOnly = classifyArchetypeKeywordDetailed('继续推进商业化方案');
  ok(pushOnly?.archetype !== 'code', 'F6 「推进商业化方案」不再判 code', String(pushOnly?.archetype));

  const dev = classifyArchetypeKeywordDetailed('开发支付模块');
  eq(dev?.archetype, 'code', 'F7 真编码任务不回归');
}

// ── G「钉」──────────────────────────────────────────────────────────────
console.log('\n【G】在册与接线');
{
  ok(fs.existsSync(path.join(root, 'plans/improve', `${ROUND}.md`)), 'G1 本轮方案在册');
  ok(fs.existsSync(path.join(root, 'data', `baseline_${ROUND}.json`)), 'G2 基线 JSON 在册');
  const cf = readLines(path.join(DESKTOP_SRC, 'core/tools/control-finalize.ts')).join('\n');
  ok(cf.includes('followUpCommitmentCheckLine'), 'G3 收口检查已接线');
  const tn = readLines(path.join(DESKTOP_SRC, 'core/task-notice.ts')).join('\n');
  ok(tn.includes('completionSummaryOf(ctxJson)'), 'G4 通知摘要回退已接线');
  checkBuildPins(ok);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
