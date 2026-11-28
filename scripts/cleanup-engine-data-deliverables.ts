/**
 * zx_20261126_3「洁」一次性存量清理：把**引擎自有数据文件**误登记成的成果行删掉。
 *
 * 病根（真标本 2026-11-26，`bf08d6f0` 任务树）：dev 下 dataDir 在工作树内，命令写盘归因窗口
 *   只按 mtime 取数、不区分写者 ⇒ `worker-ant-server.db` / `*-wal` / `reasoning-probe/*.jsonl`
 *   被登记成 completed 成果并打验收✓（12 条里 5 条）。代码侧已由 `isEngineDataArtifact` 拦住新增，
 *   本脚本只处理**已经落库的**存量脏行。
 *
 * 进清单须**同时**满足两条（缺一不删）：
 *   ① `file_path` 是绝对路径，且落在 `--data-dir` 内；
 *   ② `isEngineDataArtifact(file_path, dataDir)` 为真（与引擎写口**同一把尺**，不另抄一份）。
 * 只删数据目录内的引擎件；`data/projects/**`、`data/attachments/**` 等业务文件不在清单内。
 *
 * 删除动作与 GUI `deliverable:delete` 同形：先经既有状态写口 `setDeliverableStatus(...,'deleted')`
 *   发 `deliverable.status_changed`，再删 `wa_deliverable_versions` 与该行，并落一条
 *   `wa_audit_events`（`recordAudit`，动作 `deliverable.cleanup_engine_data`）。全程单行事务——
 *   "状态已 deleted 但行还在"是清单里看得见的假结果，不能留。
 *
 * 用法（桌面包的 tsx；仓根 `npx tsx` 不存在）：
 *   apps/worker-ant-desktop/node_modules/.bin/tsx scripts/cleanup-engine-data-deliverables.ts
 *   apps/worker-ant-desktop/node_modules/.bin/tsx scripts/cleanup-engine-data-deliverables.ts --apply
 *   可加 `--db <path>` / `--data-dir <path>`；桌面端正在跑时 `--apply` 拒绝写库（`--force` 强写）。
 *
 * 显式点删（`--ids <id,id>`）：用于"不在本机数据目录内、但确认是垃圾"的存量行（如别的项目里
 *   被登记成成果的 `.db`）。它**绕过** `isEngineDataArtifact` 判据，只认给出的 id；仍会先打印
 *   每行的 name/file_path/status 供核对，删除语义与审计与默认路完全一致。宁少不多：不接受空列表。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { isEngineDataArtifact } from '../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js';

const ROOT = path.join(__dirname, '..');
const VIA = 'cleanup_engine_data';

interface Args {
  dbPath: string;
  dataDir: string;
  apply: boolean;
  force: boolean;
  ids: string[];
}

function parseArgs(argv: string[]): Args {
  let dbPath = path.join(ROOT, 'data', 'worker-ant-server.db');
  let apply = false;
  let force = false;
  let dataDir = '';
  let ids: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--apply') apply = true;
    else if (a === '--force') force = true;
    else if (a === '--ids') ids = String(argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--db') dbPath = path.resolve(ROOT, argv[++i] ?? dbPath);
    else if (a === '--data-dir') dataDir = path.resolve(ROOT, argv[++i] ?? '');
  }
  // 数据目录缺省 = 库所在目录（dev 下即仓库 `data/`；单机脚本按"库与数据同处"取，不猜 userData）。
  if (!dataDir) dataDir = path.dirname(dbPath);
  return { dbPath, dataDir, apply, force, ids };
}

function die(msg: string): never {
  console.error(`\nERROR ${msg}`);
  process.exit(1);
}

function electronRunning(): boolean {
  try { return execFileSync('pgrep', ['-f', 'worker-ant-desktop'], { encoding: 'utf-8' }).trim().length > 0; }
  catch { return false; } // pgrep 无匹配时退出码 1
}

interface Row {
  id: string;
  project_id: string | null;
  task_id: string | null;
  name: string | null;
  file_path: string;
  status: string;
}

function scan(db: DatabaseSync, dataDir: string, ids: string[]): { candidates: Row[]; scanned: number } {
  if (ids.length > 0) {
    const rows = db.prepare(
      `SELECT id, project_id, task_id, name, file_path, status FROM wa_deliverables WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at, rowid`,
    ).all(...ids) as unknown as Row[];
    return { candidates: rows, scanned: ids.length };
  }
  const rows = db.prepare(
    "SELECT id, project_id, task_id, name, file_path, status FROM wa_deliverables WHERE COALESCE(file_path, '') <> '' ORDER BY created_at, rowid",
  ).all() as unknown as Row[];
  const candidates = rows.filter((r) => path.isAbsolute(String(r.file_path ?? '')) && isEngineDataArtifact(String(r.file_path), dataDir));
  return { candidates, scanned: rows.length };
}

function printCandidates(c: Row[], mode: string, dbPath: string, dataDir: string, scanned: number): void {
  console.log(`[cleanup-engine-data] db=${dbPath}`);
  console.log(`[cleanup-engine-data] dataDir=${dataDir}`);
  console.log(`[cleanup-engine-data] mode=${mode}  扫描成果行 ${scanned} 条`);
  console.log(`\n候选（数据目录内的引擎自有文件）：${c.length} 条`);
  c.forEach((r, i) => {
    console.log(`  #${i + 1} ${r.id}`);
    console.log(`      name:      ${r.name ?? ''}`);
    console.log(`      file_path: ${r.file_path}`);
    console.log(`      project:   ${r.project_id ?? '(无项目)'}  task: ${r.task_id ?? '(无任务)'}  status=${r.status}`);
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.dbPath)) die(`库不存在：${args.dbPath}`);
  if (args.apply && electronRunning() && !args.force) {
    die('桌面端正在运行：`--apply` 默认拒绝写库（防并发写）。请关闭桌面后重试，或加 `--force`。');
  }
  const db = new DatabaseSync(args.dbPath);
  const { candidates, scanned } = scan(db, args.dataDir, args.ids);
  if (args.ids.length > 0) {
    const found = new Set(candidates.map((r) => r.id));
    const missing = args.ids.filter((id) => !found.has(id));
    if (missing.length > 0) console.log(`\n注意：以下 id 不在库中（不删）：${missing.join(', ')}`);
  }
  printCandidates(candidates, args.apply ? 'APPLY' : 'DRY-RUN', args.dbPath, args.dataDir, scanned);
  if (!args.apply) {
    console.log('\n（dry-run：未写库。确认无误后加 `--apply` 执行。）');
    return;
  }
  if (candidates.length === 0) { console.log('\n无候选，未写库。'); return; }

  const { setDeliverableStatus } = await import('../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js');
  const { recordAudit } = await import('../apps/worker-ant-desktop/src/main/core/audit-log.js');
  type AnyDb = Parameters<typeof setDeliverableStatus>[0];
  type AuditDb = Parameters<typeof recordAudit>[0];
  const wired = db as unknown as AnyDb & AuditDb;

  let deleted = 0;
  for (const c of candidates) {
    db.exec('BEGIN');
    try {
      // 先发事件、后删行：删完再取行就只剩一句"不知道原来是什么"（与 GUI `deliverable:delete` 同序）。
      setDeliverableStatus(wired, c.id, 'deleted', VIA);
      db.prepare('DELETE FROM wa_deliverable_versions WHERE deliverable_id = ?').run(c.id);
      db.prepare('DELETE FROM wa_deliverables WHERE id = ?').run(c.id);
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch { /* 回滚失败时保留原始错误 */ }
      die(`删除 ${c.id} 失败（已回滚）：${(e as Error).message}`);
    }
    // 审计行在提交之后写：`recordAudit` 永不抛，写失败只留 warn，不让旁账改变"已删除"的结局。
    recordAudit(wired, {
      actorKind: 'system',
      action: 'deliverable.cleanup_engine_data',
      targetType: 'deliverable',
      targetId: c.id,
      detail: { name: c.name, file_path: c.file_path, project_id: c.project_id, task_id: c.task_id, via: VIA },
    });
    deleted += 1;
  }
  console.log(`\n已删除 ${deleted} 条（审计动作 deliverable.cleanup_engine_data）。`);
}

main().catch((e) => die((e as Error).message));
