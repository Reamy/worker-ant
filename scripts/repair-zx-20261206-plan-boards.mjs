#!/usr/bin/env node
/**
 * zx_20261206_4 S3「清板」：清掉 20261206 规划任务 5 个中间稿子任务各自误登的里程碑板。
 *
 * 病根：`zx_20261206_3` S1 之前，S19 自动登板对每个题面提到 plans/improve 的子任务都跑，
 *   5 个中间稿子任务各自挂了一块板（1719:4 / 5b14:7 / 37e8:10 / 229a:5 / 410e:7），
 *   污染「关联方案」候选。父板（73d841e5）的 12 枚假号已由用户「重新扫描方案」prune 掉，不在此脚本范围。
 *
 * 口径（与 `pruneUndeclaredPendingMilestones` 同一窄类）：
 *   只删 `status='pending' AND (implemented_by_task_id IS NULL OR '')`；
 *   `doing`/`done`/已有落地任务的行一律不动。
 *
 * 用法：
 *   node scripts/repair-zx-20261206-plan-boards.mjs                 # dry-run（默认，零写）
 *   node scripts/repair-zx-20261206-plan-boards.mjs --apply         # 真删
 *   node scripts/repair-zx-20261206-plan-boards.mjs --db /tmp/x.db  # 指定库（rr 用）
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const TARGETS = [
  '1719aba2-e89b-4cb8-a8f2-e2d3f81508be', // 梳理现状与理论映射
  '5b1447b2-8a8f-4542-83f0-db246f54129e', // 确定核心事项与里程碑
  '37e89272-4d7c-4106-8c11-35d40e0e6466', // 撰写任务详情页方案
  '229a7dde-5318-4ec8-930d-2783b9ad0bdf', // 撰写记忆与上下文方案
  '410ee38b-4f2b-4456-804b-d5f0ee627615', // 汇总定稿方案文档
];

function arg(name, fallback = '') {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const apply = process.argv.includes('--apply');
const dbPath = arg('--db', path.join(process.cwd(), 'data/worker-ant-server.db'));

if (!fs.existsSync(dbPath)) {
  console.error(`库不存在：${dbPath}`);
  process.exit(2);
}

const db = new DatabaseSync(dbPath);
const placeholders = TARGETS.map(() => '?').join(', ');
const where = `plan_task_id IN (${placeholders}) AND status = 'pending' AND (implemented_by_task_id IS NULL OR implemented_by_task_id = '')`;

const rows = db.prepare(
  `SELECT plan_task_id, milestone, status, implemented_by_task_id FROM wa_plan_milestones WHERE ${where} ORDER BY plan_task_id, milestone`,
).all(...TARGETS);

const byPlan = new Map();
for (const r of rows) {
  const k = String(r.plan_task_id);
  if (!byPlan.has(k)) byPlan.set(k, []);
  byPlan.get(k).push(String(r.milestone));
}

console.log(`库：${dbPath}`);
console.log(`模式：${apply ? 'APPLY（会写库）' : 'dry-run（零写）'}`);
console.log(`目标子任务：${TARGETS.length} 个`);
for (const id of TARGETS) {
  const list = byPlan.get(id) ?? [];
  console.log(`  ${id.slice(0, 8)}：${list.length} 行${list.length ? `（${list.join('、')}）` : ''}`);
}
console.log(`待删合计：${rows.length} 行（只删 pending + 无落地）`);

if (!apply) {
  console.log('未写库。确认后加 --apply 执行。');
  db.close();
  process.exit(0);
}

const del = db.prepare(`DELETE FROM wa_plan_milestones WHERE ${where}`);
const res = del.run(...TARGETS);
const changes = Number(res?.changes ?? 0);
console.log(`已删除：${changes} 行`);
db.close();
