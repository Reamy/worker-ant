/**
 * zx_20261202_5 S3（A4）一次性回填 —— 把已完成 `[Sub] S*` 任务落到方案看板。
 *
 * 病根：`milestoneOwnLabel` 曾用 `^S1` 锚定，`[Sub] S1 · …` 认不出 ⇒ `wa_plan_milestones` 全 pending；
 *   本脚本在**修复后**跑一次，把存量已完成任务的里程碑补成 done。
 *
 * 默认 **dry-run**（只打印将改什么）；`--apply` 才写库。
 * 只写：status=completed 的任务、标题号段在板上有对应行、且当前不是 done 的行。
 * 不猜：scheme_ref 缺失/板行不存在/号段认不出 一律跳过并列出原因。
 *
 * 用法：
 *   apps/worker-ant-desktop/node_modules/.bin/tsx scripts/backfill_zx_20261202_5_milestones.ts
 *   apps/worker-ant-desktop/node_modules/.bin/tsx scripts/backfill_zx_20261202_5_milestones.ts --apply
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stripMilestoneTitlePrefix } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';

const APPLY = process.argv.includes('--apply');
const dbPath = process.env.WA_DB || path.join(__dirname, '..', 'data', 'worker-ant-server.db');
const db = new DatabaseSync(dbPath);

interface Row { id: string; title: string; status: string; context_json: string | null; project_id: string | null }
interface Plan { plan_task_id: string }

function parseJson<T>(s: string | null | undefined): T | null {
  try { return JSON.parse(String(s ?? '{}')) as T; } catch { return null; }
}

const rows = db.prepare(
  "SELECT id, title, status, context_json, project_id FROM wa_tasks WHERE status = 'completed' AND title LIKE '%S%' ORDER BY updated_at ASC",
).all() as unknown as Row[];

const boardStmt = db.prepare('SELECT milestone, status FROM wa_plan_milestones WHERE plan_task_id = ? AND milestone = ?');
const doneStmt = db.prepare(
  "UPDATE wa_plan_milestones SET status = 'done', implemented_by_task_id = ?, updated_at = datetime('now') WHERE plan_task_id = ? AND milestone = ? AND status != 'done'",
);

const planned: Array<{ taskId: string; title: string; planTaskId: string; milestone: string; from: string }> = [];
const skipped: Array<{ taskId: string; title: string; reason: string }> = [];

for (const r of rows) {
  const clean = stripMilestoneTitlePrefix(r.title);
  const m = /^([A-Za-z]{1,3}\d{1,2})(?!\d)/.exec(clean);
  if (!m) { skipped.push({ taskId: r.id, title: r.title, reason: '标题无里程碑号段' }); continue; }
  const milestone = m[1]!.toUpperCase();
  const ctx = parseJson<{ scheme_ref?: Plan }>(r.context_json);
  const planTaskId = ctx?.scheme_ref?.plan_task_id;
  if (!planTaskId) { skipped.push({ taskId: r.id, title: r.title, reason: '无 scheme_ref.plan_task_id' }); continue; }
  const board = boardStmt.get(planTaskId, milestone) as { status?: string } | undefined;
  if (!board) { skipped.push({ taskId: r.id, title: r.title, reason: `板上无 ${milestone} 行` }); continue; }
  if (board.status === 'done') continue;
  planned.push({ taskId: r.id, title: r.title, planTaskId, milestone, from: String(board.status ?? '') });
}

console.log(`模式：${APPLY ? 'APPLY（写库）' : 'dry-run（不写库）'}`);
console.log(`候选任务 ${rows.length} 个；将回填 ${planned.length} 条；跳过 ${skipped.length} 条。`);
for (const p of planned) console.log(`  + ${p.milestone}  ${p.from} -> done  ${p.title}  (task ${p.taskId.slice(0, 8)})`);
if (skipped.length > 0) {
  console.log('跳过：');
  for (const s of skipped) console.log(`  - ${s.title}  (${s.reason})`);
}

if (APPLY) {
  let changed = 0;
  // node:sqlite 的 DatabaseSync 没有 better-sqlite3 的 `.transaction()`；显式 BEGIN/COMMIT。
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const p of planned) {
      const r = doneStmt.run(p.taskId, p.planTaskId, p.milestone);
      changed += Number(r.changes ?? 0);
    }
    db.exec('COMMIT');
    console.log(`已写库：${changed} 行变更。`);
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* 回滚失败保留原错 */ }
    throw e;
  }
} else {
  console.log('未写库。确认无误后加 --apply 重跑。');
}
db.close();
