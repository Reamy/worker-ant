/**
 * zx_20261130_4 S3/D2：清理被误登记为成果的引擎数据/构建缓存行。
 *
 * 默认 **dry-run**（只读、只打印）；`--apply` 只把匹配行置 `retired`（可恢复）；
 * `--apply --delete` 才真删。两种 apply 都会先写 JSON 备份到 `<dataDir>/backups/`。
 *
 * 判据与生产同源：`isEngineDataArtifact` + `isBuildCachePath`（不在这里另写一份路径正则）。
 *
 * 用法：
 *   apps/worker-ant-desktop/node_modules/.bin/tsx scripts/clean_zx_20261130_4_deliverables.ts
 *   ... --apply
 *   ... --apply --delete
 *   ... --db data/worker-ant-server.db --data-dir data
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { isEngineDataArtifact, isBuildCachePath } from '../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js';

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire('node:sqlite') as { DatabaseSync: new (p: string) => { prepare: (s: string) => { all: (...a: unknown[]) => unknown[]; run: (...a: unknown[]) => { changes: number } }; exec: (s: string) => void; close: () => void } };

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const apply = process.argv.includes('--apply');
const del = process.argv.includes('--delete');
const dbPath = arg('--db', path.join(process.cwd(), 'data/worker-ant-server.db'));
const dataDir = path.resolve(arg('--data-dir', path.join(process.cwd(), 'data')));

if (!fs.existsSync(dbPath)) {
  console.error(`数据库不存在：${dbPath}`);
  process.exit(2);
}

const db = new DatabaseSync(dbPath);
const rows = db.prepare(
  "SELECT id, task_id, name, file_path, status FROM wa_deliverables WHERE file_path IS NOT NULL AND file_path != '' ORDER BY task_id, file_path",
).all() as Array<{ id: string; task_id: string | null; name: string | null; file_path: string; status: string | null }>;

const hits = rows.filter((r) => {
  const p = String(r.file_path || '');
  return isBuildCachePath(p) || isEngineDataArtifact(p, dataDir);
});

const byKind = { build_cache: 0, engine_data: 0 };
const byTask = new Map<string, number>();
for (const r of hits) {
  const p = String(r.file_path);
  if (isBuildCachePath(p)) byKind.build_cache++;
  else byKind.engine_data++;
  const t = String(r.task_id || '(无任务)');
  byTask.set(t, (byTask.get(t) || 0) + 1);
}

console.log(`扫描 ${rows.length} 条交付物，命中噪声 ${hits.length} 条`);
console.log(`  build_cache=${byKind.build_cache} engine_data=${byKind.engine_data}`);
for (const [t, n] of [...byTask.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)) {
  console.log(`  ${t.slice(0, 8)} … ${n} 条`);
}

if (!apply) {
  console.log('\n[dry-run] 未写库。确认无误后加 --apply（只 retired）或 --apply --delete（真删）。');
  db.close();
  process.exit(0);
}

const backupDir = path.join(dataDir, 'backups');
fs.mkdirSync(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupFile = path.join(backupDir, `deliverables_noise_${stamp}.json`);
fs.writeFileSync(backupFile, JSON.stringify({ at: new Date().toISOString(), dbPath, dataDir, mode: del ? 'delete' : 'retire', rows: hits }, null, 2));
console.log(`\n备份已写：${backupFile}`);

let changed = 0;
if (del) {
  const stmt = db.prepare('DELETE FROM wa_deliverables WHERE id = ?');
  for (const r of hits) changed += stmt.run(r.id).changes;
  console.log(`已删除 ${changed} 条噪声交付物`);
} else {
  const stmt = db.prepare("UPDATE wa_deliverables SET status = 'retired' WHERE id = ? AND status != 'retired'");
  for (const r of hits) changed += stmt.run(r.id).changes;
  console.log(`已置 retired ${changed} 条噪声交付物（可用备份恢复 status）`);
}
db.close();
