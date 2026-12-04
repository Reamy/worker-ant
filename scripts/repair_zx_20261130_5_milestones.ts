/**
 * zx_20261130_5 S2/S6：假方案板清理 + 真实板绑定预览。
 *
 * 病根：M1 无 scheme_ref、`PeersPage.tsx` 被误判 doc，收口把 12 枚 M 号登记到 M1 自己名下。
 * 本脚本默认 **dry-run**；`--apply` 才删除（先写 JSON 备份）。`--bind-preview` 只打印真实板与候选落地任务。
 *
 * 用法：
 *   apps/worker-ant-desktop/node_modules/.bin/tsx scripts/repair_zx_20261130_5_milestones.ts
 *   ... --apply
 *   ... --bind-preview --plan cf15d38a-d7da-4572-9f67-c2f844b5fec7
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire('node:sqlite') as { DatabaseSync: new (p: string) => { prepare: (s: string) => { all: (...a: unknown[]) => unknown[]; run: (...a: unknown[]) => { changes: number } }; close: () => void } };

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const apply = process.argv.includes('--apply');
const bindPreview = process.argv.includes('--bind-preview');
const dbPath = arg('--db', path.join(process.cwd(), 'data/worker-ant-server.db'));
const planTaskId = arg('--plan', 'cf15d38a-d7da-4572-9f67-c2f844b5fec7');
const onlyTask = arg('--task', '');

if (!fs.existsSync(dbPath)) {
  console.error(`数据库不存在：${dbPath}`);
  process.exit(2);
}
const db = new DatabaseSync(dbPath);

type Row = { id: string; plan_task_id: string; milestone: string; status: string; updated_at: string; title: string; parent_task_id: string | null; context_json: string | null };
const rows = db.prepare(`
  SELECT m.id, m.plan_task_id, m.milestone, m.status, m.updated_at,
         t.title, t.parent_task_id, t.context_json
    FROM wa_plan_milestones m
    JOIN wa_tasks t ON t.id = m.plan_task_id
   ORDER BY t.parent_task_id, m.plan_task_id, m.milestone
`).all() as Row[];

const spurious = rows.filter((r) => {
  if (onlyTask && r.plan_task_id !== onlyTask) return false;
  if (!r.parent_task_id) return false; // 无父的方案根任务：自建板合法
  let ctx: Record<string, unknown> = {};
  try { ctx = JSON.parse(r.context_json || '{}') as Record<string, unknown>; } catch { return false; }
  const sr = ctx.scheme_ref as { plan_task_id?: unknown } | undefined;
  return !(typeof sr?.plan_task_id === 'string' && sr.plan_task_id.trim());
});

const byTask = new Map<string, Row[]>();
for (const r of spurious) {
  const arr = byTask.get(r.plan_task_id) || [];
  arr.push(r);
  byTask.set(r.plan_task_id, arr);
}
console.log(`扫描 ${rows.length} 行里程碑；疑似假板 ${spurious.length} 行 / ${byTask.size} 个实施子任务`);
for (const [taskId, list] of byTask) {
  console.log(`  ${taskId.slice(0, 8)} ${list[0]!.title}：${list.map((x) => x.milestone).sort().join('/')}`);
}

if (bindPreview) {
  console.log(`\n真实板预览（plan_task_id=${planTaskId.slice(0, 8)}）：`);
  for (const r of rows.filter((x) => x.plan_task_id === planTaskId)) {
    console.log(`  ${r.milestone}  ${r.status}  ${r.title}`);
  }
  const candidates = db.prepare('SELECT id, title, status FROM wa_tasks WHERE id != ? ORDER BY updated_at DESC LIMIT 80').all(planTaskId) as Array<{ id: string; title: string; status: string }>;
  console.log('候选落地任务（按标题含里程碑/端到端，仅打印，不写库）：');
  for (const c of candidates.filter((c) => /里程碑|端到端/.test(c.title))) {
    console.log(`  ${c.id.slice(0, 8)}  ${c.status}  ${c.title}`);
  }
}

if (!apply) {
  console.log('\n[dry-run] 未写库。确认无误后加 --task <id> --apply（只删该任务名下假板，先备份）。');
  db.close();
  process.exit(0);
}
if (!onlyTask) {
  console.error('\n拒绝全局 apply：历史板里可能混有合法的自建板。请显式 --task <任务id>（如 M1 的 89e0ccd5…）。');
  db.close();
  process.exit(2);
}

const backupDir = path.join(process.cwd(), 'data/backups');
fs.mkdirSync(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupFile = path.join(backupDir, `milestones_spurious_${stamp}.json`);
fs.writeFileSync(backupFile, JSON.stringify({ at: new Date().toISOString(), dbPath, rows: spurious }, null, 2));
console.log(`\n备份已写：${backupFile}`);
let changed = 0;
const del = db.prepare('DELETE FROM wa_plan_milestones WHERE id = ?');
for (const r of spurious) changed += del.run(r.id).changes;
console.log(`已删除 ${changed} 行假板里程碑`);
db.close();
