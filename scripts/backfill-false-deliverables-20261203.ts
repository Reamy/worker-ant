/**
 * zx_20261203_6 S1-B：一次性清理「命令窗口按 mtime 误登记的假成果物」。
 *
 * 病根（真标本 task 99699905，怡寿里 S6）：`gen-contract-api --apply --force` 把 410 个内容未变的
 * `@generated` 文件重写一遍，命令窗口补登记只看 mtime ⇒ 372 件被登记为成果并打 acceptance_verified=1。
 *
 * 判据（全部满足才退休）：
 *   ① type IN ('code','doc') ∧ description LIKE '文件: %' ∧ file_path 非空；
 *   ② 该路径**不在** wa_task_files（不是本任务 write_file/edit_file 真写过的）；
 *   ③ 该路径在所属 git 仓里是**已跟踪且工作树干净**（内容 == HEAD）；
 *   ④ 未退休。
 * 非 git / 未跟踪 / 有改动 ⇒ 一律跳过（默认不含非 git，宁可不退也不误伤真成果）。
 *
 * 软退休：只把 status 置 'retired'（复用 `setDeliverableStatus` 唯一写口），不删行、保留版本历史。
 *
 * 用法：
 *   tsx scripts/backfill-false-deliverables-20261203.ts --task <taskId>            # dry-run
 *   tsx scripts/backfill-false-deliverables-20261203.ts --task <taskId> --apply    # 执行软退休
 */
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { collectRepoBoundary } from '../apps/worker-ant-desktop/src/main/core/repo-boundary.js';
import { setDeliverableStatus } from '../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js';

interface CandidateRow {
  id: string;
  task_id: string | null;
  project_id: string | null;
  type: string;
  file_path: string;
  working_dir: string | null;
}

const root = path.join(__dirname, '..');
const dbPath = path.join(root, 'data/worker-ant-server.db');
const argv = process.argv.slice(2);
const apply = argv.includes('--apply');
let taskId = '';
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--task') taskId = argv[++i] ?? '';
  else if (argv[i]!.startsWith('--task=')) taskId = argv[i]!.slice('--task='.length);
}
if (!taskId) {
  console.error('缺少 --task <taskId>（本脚本只做单任务清理，避免误伤）');
  process.exit(2);
}

/** 一个工作目录下"已跟踪且工作树干净"的绝对路径集合（跨自身仓 + 一层子仓）。 */
function cleanTrackedPaths(workingDir: string): Set<string> {
  const clean = new Set<string>();
  const abs = path.resolve(workingDir);
  let boundary: ReturnType<typeof collectRepoBoundary>;
  try { boundary = collectRepoBoundary(abs); } catch { return clean; }
  const roots: string[] = [];
  if (boundary.selfIsRepo) roots.push(abs);
  else if (boundary.toplevel) roots.push(path.resolve(boundary.toplevel));
  for (const name of boundary.repos) roots.push(path.join(abs, name));

  for (const repoRoot of roots) {
    try {
      const tracked = execFileSync('git', ['-C', repoRoot, 'ls-files', '-z'], {
        encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
      }).split('\0').filter(Boolean);
      const statusOut = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain', '-z'], {
        encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
      });
      const dirty = new Set<string>();
      for (const tok of statusOut.split('\0')) {
        if (tok.length >= 4) dirty.add(tok.slice(3));
      }
      for (const rel of tracked) {
        if (!dirty.has(rel)) clean.add(path.resolve(repoRoot, rel));
      }
    } catch { /* 单仓失败 ⇒ 跳过该仓（不误伤） */ }
  }
  return clean;
}

const db = new DatabaseSync(dbPath);
const rows = db.prepare(`
  SELECT d.id, d.task_id, d.project_id, d.type, d.file_path, p.working_dir
    FROM wa_deliverables d
    LEFT JOIN wa_projects p ON p.id = d.project_id
   WHERE d.type IN ('code','doc')
     AND d.description LIKE '文件: %'
     AND d.file_path IS NOT NULL
     AND d.status != 'retired'
     AND d.task_id = ?
     AND NOT EXISTS (SELECT 1 FROM wa_task_files f WHERE f.task_id = d.task_id AND f.path = d.file_path)
   ORDER BY d.file_path
`).all(taskId) as unknown as CandidateRow[];

const cleanByWd = new Map<string, Set<string>>();
const cleanFor = (wd: string): Set<string> => {
  let s = cleanByWd.get(wd);
  if (!s) { s = cleanTrackedPaths(wd); cleanByWd.set(wd, s); }
  return s;
};

const safe: CandidateRow[] = [];
const skipped: Array<{ row: CandidateRow; reason: string }> = [];
for (const r of rows) {
  if (!r.working_dir) { skipped.push({ row: r, reason: 'no_working_dir' }); continue; }
  const clean = cleanFor(r.working_dir);
  if (clean.has(path.resolve(r.file_path))) safe.push(r);
  else skipped.push({ row: r, reason: 'not_git_clean_tracked' });
}

console.log(`[backfill] task=${taskId} 候选=${rows.length} 可退休=${safe.length} 跳过=${skipped.length} mode=${apply ? 'APPLY' : 'DRY-RUN'}`);
for (const r of safe.slice(0, 5)) console.log(`  可退休  ${r.type}  ${path.basename(r.file_path)}`);
if (safe.length > 5) console.log(`  … 其余 ${safe.length - 5} 件同类`);
const reasons = skipped.reduce<Record<string, number>>((acc, s) => { acc[s.reason] = (acc[s.reason] ?? 0) + 1; return acc; }, {});
if (skipped.length > 0) console.log('  跳过原因：', JSON.stringify(reasons));
for (const s of skipped.slice(0, 8)) console.log(`  跳过    ${s.reason}  ${s.row.file_path}`);

if (!apply) {
  console.log('[backfill] dry-run 结束（未改库）。确认后加 --apply 执行软退休。');
  process.exit(0);
}

let changed = 0;
for (const r of safe) {
  const res = setDeliverableStatus(db as never, r.id, 'retired', 'backfill_false_command_deliverable');
  if (res.changed) changed++;
}
console.log(`[backfill] 已软退休 ${changed}/${safe.length} 件（status→retired，版本历史保留）`);
