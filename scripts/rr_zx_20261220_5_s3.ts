/**
 * zx_20261220_5 S3 回归 —— 运行副产物留存治理（探针有界 + 后台日志清理 + 删任务清快照）。
 *
 * 覆盖：
 *   A 探针有界：trimProbeMessages/requestShape 首 4+尾 24（保留 total/omitted、脱敏不变）；
 *     writeProbeEntry 单文件 2MB 封顶并写 capped 终止行、之后不再增长、新 tag 首写重置；
 *   B pruneReasoningProbes：>7 天删除、活跃任务保护、非 jsonl 不碰、maxTotalBytes 从最旧删到线下；
 *   C pruneBackgroundJobLogs：>7 天删除、running/leftover 行引用保护、终态行引用可删、非 .log 不碰、缺表/缺目录不抛；
 *   D pruneOrphanWorldSnapshots + deleteTaskSubtree 清本任务快照（别任务保留）；
 *   E 静态接线：每日 end-receipt-retention 调 pruneBackgroundJobs / pruneBackgroundJobLogs / pruneReasoningProbes /
 *     pruneOrphanWorldSnapshots；index.ts 传 dataDir；agent-executor 的 probe 字面不变；无新定时器/作业名。
 * 纪律：断言文案不含失败字形；临时目录 + fs.utimesSync 造旧 mtime，不依赖墙钟；内存库。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  requestShape, trimProbeMessages, writeProbeEntry, PROBE_MESSAGE_KEEP, PROBE_FILE_MAX_BYTES,
} from '../apps/worker-ant-desktop/src/main/core/ai-reasoning.js';
import {
  pruneReasoningProbes, pruneBackgroundJobLogs, pruneOrphanWorldSnapshots,
} from '../apps/worker-ant-desktop/src/main/core/runtime-artifacts.js';
import { deleteTaskSubtree } from '../apps/worker-ant-desktop/src/main/core/task-delete.js';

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
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const tmpDir = (tag: string): string => fs.mkdtempSync(path.join(os.tmpdir(), `rr-5-s3-${tag}-`));

function writeOld(p: string, content: string, daysAgo: number): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  const t = new Date(Date.now() - daysAgo * 86_400_000);
  fs.utimesSync(p, t, t);
}

function main(): void {
  console.log('\n【A】探针有界（trimProbeMessages / requestShape / writeProbeEntry）');
  {
    ok(PROBE_MESSAGE_KEEP === 28 && PROBE_FILE_MAX_BYTES === 2 * 1024 * 1024, 'A-1 常量 28 条 / 2MB', `${PROBE_MESSAGE_KEEP}/${PROBE_FILE_MAX_BYTES}`);
    const big = Array.from({ length: 100 }, (_, i) => ({ role: i === 0 ? 'system' : (i === 99 ? 'tool' : 'user'), content: `第${i}条`, reasoning_content: i % 2 === 0 ? 'r' : undefined }));
    const tr = trimProbeMessages(big);
    ok(tr.total === 100 && tr.omitted === 72 && tr.kept.length === 28, 'A-2 trim: total=100 omitted=72 kept=28', `${tr.total}/${tr.omitted}/${tr.kept.length}`);
    ok(tr.kept[0] === big[0] && tr.kept[27] === big[99], 'A-3 首(fixed system) 尾(最新 tool) 保留');
    const small = trimProbeMessages([1, 2, 3]);
    eq([small.kept.length, small.total, small.omitted], [3, 3, 0], 'A-4 ≤28 条原样返回（omitted=0）');
    const shape = requestShape({ model: 'm', messages: big }, []) as Record<string, unknown>;
    ok(Array.isArray(shape.messages) && (shape.messages as unknown[]).length === 28 && shape.messagesTotal === 100 && shape.messagesOmitted === 72,
      'A-5 requestShape: messages 28 + messagesTotal/omitted 齐备');
    const shapeSmall = requestShape({ model: 'm', messages: [{ role: 'assistant', content: '绝密正文SENTINEL', reasoning_content: '绝密思考SENTINEL' }] }, []) as Record<string, unknown>;
    const shapeStr = JSON.stringify(shapeSmall);
    ok(!shapeStr.includes('SENTINEL') && shapeStr.includes('"messagesTotal":1') && shapeStr.includes('"messagesOmitted":0'), 'A-6 脱敏不变 + 新计数键在场');
    ok(shapeSmall.messagesTotal === 1 && (shapeSmall.messages as unknown[]).length === 1, 'A-7 1 条消息时窗口不增不减');
  }
  {
    const dir = tmpDir('probe-write');
    const tag = `probe-${Date.now()}`;
    const probe = { dir, tag };
    const entry = { at: 't', phase: 'request', model: 'm', messages: [{ role: 'user', contentLen: 1 }], pad: 'x'.repeat(10_000) };
    for (let i = 0; i < 260; i++) writeProbeEntry(probe, { ...entry, i });
    const file = path.join(dir, `${tag}.jsonl`);
    const size1 = fs.statSync(file).size;
    ok(size1 <= PROBE_FILE_MAX_BYTES + 256, 'A-8 持续写入后单文件 ≤ 2MB + capped 行', `${size1} vs ${PROBE_FILE_MAX_BYTES}`);
    const text = fs.readFileSync(file, 'utf-8');
    ok(/"phase":"capped"/.test(text) && /"reason":"file_size_cap"/.test(text), 'A-9 超限写一条 capped/file_size_cap 终止行');
    writeProbeEntry(probe, { ...entry, i: 999 });
    const size2 = fs.statSync(file).size;
    ok(size2 === size1, 'A-10 capped 后继续写不再增长', `${size2} vs ${size1}`);
    // 新 tag 首写重置（w）
    const file2 = path.join(dir, 'newtag.jsonl');
    fs.writeFileSync(file2, 'OLD-CONTENT\n');
    writeProbeEntry({ dir, tag: 'newtag' }, { at: 't', phase: 'request', marker: 'NEW' });
    const t2 = fs.readFileSync(file2, 'utf-8');
    ok(t2.includes('NEW') && !t2.includes('OLD-CONTENT'), 'A-11 新 tag 首写覆盖旧文件（w 语义不变）');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log('\n【B】pruneReasoningProbes');
  {
    const base = tmpDir('prune-probe');
    const dir = path.join(base, 'reasoning-probe');
    writeOld(path.join(dir, 'old1.jsonl'), 'a'.repeat(100), 10);
    writeOld(path.join(dir, 'old2.jsonl'), 'b'.repeat(200), 8);
    writeOld(path.join(dir, 'fresh.jsonl'), 'c'.repeat(300), 1);
    writeOld(path.join(dir, 'active-old.jsonl'), 'd'.repeat(400), 10);
    writeOld(path.join(dir, 'note.txt'), 'x', 10);
    const res = pruneReasoningProbes(base, { keepDays: 7, activeTaskIds: new Set(['active-old']) });
    eq(res, { files: 2, bytes: 300 }, 'B-1 默认参数只删 old1/old2（2 文件 300B）');
    ok(!fs.existsSync(path.join(dir, 'old1.jsonl')) && !fs.existsSync(path.join(dir, 'old2.jsonl')), 'B-2 old1/old2 已删');
    ok(fs.existsSync(path.join(dir, 'fresh.jsonl')) && fs.existsSync(path.join(dir, 'active-old.jsonl')) && fs.existsSync(path.join(dir, 'note.txt')),
      'B-3 fresh / active-old / 非 jsonl 保留');
    // maxTotalBytes：三个全新文件各 1000B，上限 1500 ⇒ 删最旧两份
    const base2 = tmpDir('prune-probe-cap');
    const dir2 = path.join(base2, 'reasoning-probe');
    writeOld(path.join(dir2, 'a.jsonl'), 'a'.repeat(1000), 2);
    writeOld(path.join(dir2, 'b.jsonl'), 'b'.repeat(1000), 1.5);
    writeOld(path.join(dir2, 'c.jsonl'), 'c'.repeat(1000), 1);
    const res2 = pruneReasoningProbes(base2, { keepDays: 7, maxTotalBytes: 1500 });
    eq(res2.files, 2, 'B-4 maxTotalBytes 超限从最旧删到线下（删 2 份）');
    ok(fs.existsSync(path.join(dir2, 'c.jsonl')) && !fs.existsSync(path.join(dir2, 'a.jsonl')) && !fs.existsSync(path.join(dir2, 'b.jsonl')), 'B-5 留的是最新 c');
    eq(pruneReasoningProbes(path.join(base2, 'nope')), { files: 0, bytes: 0 }, 'B-6 缺目录返回 {0,0}');
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(base2, { recursive: true, force: true });
  }

  console.log('\n【C】pruneBackgroundJobLogs');
  {
    const base = tmpDir('prune-bg');
    const dir = path.join(base, 'background_jobs');
    const d = new DatabaseSync(':memory:');
    d.exec('CREATE TABLE wa_background_jobs (id TEXT PRIMARY KEY, status TEXT, log_path TEXT)');
    const p1 = path.join(dir, 'orphan-old.log');
    const p2 = path.join(dir, 'running-old.log');
    const p3 = path.join(dir, 'exited-old.log');
    const p4 = path.join(dir, 'fresh.log');
    writeOld(p1, 'a'.repeat(10), 10);
    writeOld(p2, 'b'.repeat(20), 10);
    writeOld(p3, 'c'.repeat(30), 10);
    writeOld(p4, 'd'.repeat(40), 1);
    writeOld(path.join(dir, 'old.txt'), 'e', 10);
    d.prepare("INSERT INTO wa_background_jobs (id,status,log_path) VALUES ('j-run','running',?)").run(p2);
    d.prepare("INSERT INTO wa_background_jobs (id,status,log_path) VALUES ('j-exit','exited',?)").run(p3);
    const res = pruneBackgroundJobLogs(d as never, base, 7);
    eq(res, { files: 2, bytes: 40 }, 'C-1 只删 orphan-old + exited-old（2 文件 40B）');
    ok(!fs.existsSync(p1) && !fs.existsSync(p3), 'C-2 无引用/终态引用旧日志已删');
    ok(fs.existsSync(p2) && fs.existsSync(p4) && fs.existsSync(path.join(dir, 'old.txt')), 'C-3 running 引用 / fresh / 非 .log 保留');
    const dNoTable = new DatabaseSync(':memory:');
    eq(pruneBackgroundJobLogs(dNoTable as never, base, 7), { files: 0, bytes: 0 }, 'C-4 缺表返回 {0,0} 不抛（不盲删）');
    eq(pruneBackgroundJobLogs(d as never, path.join(base, 'nope'), 7), { files: 0, bytes: 0 }, 'C-5 缺目录返回 {0,0}');
    fs.rmSync(base, { recursive: true, force: true });
  }

  console.log('\n【D】孤儿世界快照 + 删任务级联');
  {
    const d = new DatabaseSync(':memory:');
    d.exec(`
      CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT, description TEXT, status TEXT DEFAULT 'completed', context_json TEXT DEFAULT '{}', workflow_config TEXT DEFAULT '{}', priority INTEGER DEFAULT 0, depends_on TEXT DEFAULT '', parent_task_id TEXT DEFAULT '', source TEXT DEFAULT 'user', acceptance_criteria TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE wa_world_snapshots (id TEXT PRIMARY KEY, task_id TEXT, kind TEXT, captured_at TEXT, file_count INTEGER DEFAULT 0, truncated INTEGER DEFAULT 0, payload_json TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, type TEXT, name TEXT, description TEXT, file_path TEXT, status TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE wa_deliverable_versions (id TEXT PRIMARY KEY, deliverable_id TEXT, file_path TEXT, content_snapshot TEXT, size INTEGER, version INTEGER, changed_by TEXT, created_at TEXT);
      CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER, created_at TEXT);
      CREATE TABLE wa_notifications (id TEXT PRIMARY KEY, event_id TEXT, type TEXT, task_id TEXT, project_id TEXT, title TEXT, body TEXT, read_at TEXT, created_at TEXT);
      CREATE TABLE wa_jobs (id TEXT PRIMARY KEY, type TEXT, payload TEXT, status TEXT, retry_count INTEGER, max_retries INTEGER, scheduled_at TEXT, started_at TEXT, completed_at TEXT, error TEXT, created_at TEXT);
      CREATE TABLE wa_task_runtime_evidence (id TEXT PRIMARY KEY, task_id TEXT);
      CREATE TABLE wa_task_files (id TEXT PRIMARY KEY, task_id TEXT);
      CREATE TABLE wa_context_injections (id TEXT PRIMARY KEY, task_id TEXT);
    `);
    d.prepare("INSERT INTO wa_tasks (id, title, status) VALUES ('t1','T1','completed')").run();
    d.prepare("INSERT INTO wa_tasks (id, title, status) VALUES ('t2','T2','completed')").run();
    const ins = d.prepare("INSERT INTO wa_world_snapshots (id, task_id, kind, captured_at, payload_json) VALUES (?,?,?,?,?)");
    ins.run('s1', 't1', 'before', '2026-12-01', '{}');
    ins.run('s2', 't1', 'after', '2026-12-01', '{}');
    ins.run('s-other', 't2', 'before', '2026-12-01', '{}');
    ins.run('s-orphan', 'deleted-task', 'before', '2026-12-01', '{}');
    eq(pruneOrphanWorldSnapshots(d as never), 1, 'D-1 pruneOrphanWorldSnapshots 只删无主 1 行');
    eq((d.prepare("SELECT id FROM wa_world_snapshots ORDER BY id").all() as Array<{ id: string }>).map((r) => r.id), ['s-other', 's1', 's2'], 'D-2 有主行保留');
    eq(pruneOrphanWorldSnapshots(d as never), 0, 'D-3 幂等返回 0');
    const del = deleteTaskSubtree(d as never, 't1');
    ok(del.ok && del.deletedIds.length === 1, 'D-4 删除 t1 成功');
    eq((d.prepare("SELECT id FROM wa_world_snapshots ORDER BY id").all() as Array<{ id: string }>).map((r) => r.id), ['s-other'], 'D-5 删任务级联清本任务快照，别任务保留');
    const empty = new DatabaseSync(':memory:');
    eq(pruneOrphanWorldSnapshots(empty as never), 0, 'D-6 缺表返回 0 不抛');
  }

  console.log('\n【E】静态接线');
  {
    const jobs = stripComments(read('apps/worker-ant-desktop/src/main/core/jobs/index.ts'));
    ok(/import \{ pruneBackgroundJobs \} from '\.\.\/background-jobs\.js'/.test(jobs), 'E-1 jobs/index 引入 pruneBackgroundJobs');
    ok(/import \{ pruneReasoningProbes, pruneBackgroundJobLogs, pruneOrphanWorldSnapshots \} from '\.\.\/runtime-artifacts\.js'/.test(jobs), 'E-2 引入三个副产物清理函数');
    ok(/import \{ TERMINAL_STATUSES \} from '\.\.\/status-terms\.js'/.test(jobs), 'E-3 引入终态词表（活跃任务反向取）');
    const handlerAt = jobs.indexOf("scheduler.register('end-receipt-retention'");
    const handlerEnd = jobs.indexOf("scheduler.enqueue('end-receipt-retention'", handlerAt);
    const handler = jobs.slice(handlerAt, handlerEnd > handlerAt ? handlerEnd : handlerAt + 4000);
    ok(/pruneBackgroundJobs\(db, 7\)/.test(handler), 'E-4 每日 handler 调 pruneBackgroundJobs(db, 7)');
    ok(/pruneBackgroundJobLogs\(db, deps\.dataDir, 7\)/.test(handler), 'E-5 每日 handler 调 pruneBackgroundJobLogs');
    ok(/pruneReasoningProbes\(deps\.dataDir, \{ keepDays: 7, activeTaskIds \}\)/.test(handler), 'E-6 每日 handler 调 pruneReasoningProbes（带 activeTaskIds）');
    ok(/pruneOrphanWorldSnapshots\(db\)/.test(handler), 'E-7 每日 handler 调 pruneOrphanWorldSnapshots');
    ok(/status NOT IN \(\$\{placeholders\}\)/.test(handler) && /TERMINAL_STATUSES/.test(handler), 'E-8 活跃任务集按终态词表反向取（不手抄状态词）');
    const regCount = (jobs.match(/scheduler\.register\(/g) ?? []).length;
    const newTimers = (jobs.match(/setInterval\(/g) ?? []).length;
    ok(regCount > 0 && newTimers > 0 && !/storage-retention|prune-runtime/.test(jobs), 'E-9 未新增作业名/专属定时器（挂既有每日作业）');

    const idx = read('apps/worker-ant-desktop/src/main/index.ts');
    ok(/registerAllJobs\(\{[\s\S]{0,180}?dataDir,/.test(idx), 'E-10 main/index 向 registerAllJobs 传 dataDir');

    const exec = read('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
    ok(/probe:\s*\{ dir: path\.join\(ctx\.dataDir, 'reasoning-probe'\), tag: taskId \}/.test(exec), 'E-11 agent-executor probe 字面不变');
    const ar = stripComments(read('apps/worker-ant-desktop/src/main/core/ai-reasoning.ts'));
    ok(/export function writeProbeEntry\(/.test(ar) && !/\bprobeWrite\(/.test(ar), 'E-12 probeWrite 统一改名/调用 writeProbeEntry（无旧名残留）');
    ok(/messagesTotal: trimmed\.total/.test(ar) && /messagesOmitted: trimmed\.omitted/.test(ar), 'E-13 requestShape 输出 total/omitted');
    const td = read('apps/worker-ant-desktop/src/main/core/task-delete.ts');
    ok(/DELETE FROM wa_world_snapshots WHERE task_id = \?/.test(td), 'E-14 task-delete 级联清 wa_world_snapshots');
  }

  console.log(`\n汇总：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
