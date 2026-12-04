/**
 * 一次性核验（S8 验收③）：真实库里的「项目知识体三件」可查率。
 *
 * 只读打开（readOnly:true），不写任何东西；不进入 `rr:all`（文件名不是 `rr_zx_*`）。
 * 用法：`node apps/worker-ant-desktop/node_modules/.bin/tsx scripts/verify_zx_20261202_4_s8_knowledge.ts`
 * 目的：把方案 §5 S8 验收③「活跃项目知识体可查率 100%（画像/卡/水印各 ≥ 1）」
 *   从"内存库证明实现可用"推进到"真库现状是什么"——**跑不出就不写**。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { auditKnowledgeBody } from '../apps/worker-ant-desktop/src/main/core/project-knowledge-gate.js';

const root = path.join(__dirname, '..');
const candidates = [
  'data/worker-ant-server.db',
  'data/ans-server.db',
  'data/worker-ant.db',
  'data/wa.db',
];

const ACTIVE = "status = 'active'";

for (const rel of candidates) {
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) { console.log(`— ${rel}: 不存在`); continue; }
  const size = fs.statSync(file).size;
  if (size === 0) { console.log(`— ${rel}: 0 字节（空库，跳过）`); continue; }
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch (e) {
    console.log(`— ${rel}: 打开失败 ${(e as Error).message}`);
    continue;
  }
  try {
    const hasProjects = db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='wa_projects'").get() as { c?: number };
    if (Number(hasProjects?.c) !== 1) { console.log(`— ${rel}: 无 wa_projects（非引擎库）`); continue; }
    const projects = db.prepare(`SELECT id, name FROM wa_projects WHERE ${ACTIVE} ORDER BY updated_at DESC`).all() as Array<{ id: string; name: string }>;
    console.log(`\n=== ${rel}（${(size / 1024 / 1024).toFixed(1)} MB）活跃项目 ${projects.length} 个 ===`);
    if (projects.length === 0) { console.log('  · 无 active 项目，可查率无从谈起（不编数据）'); continue; }
    let allThree = 0;
    for (const p of projects.slice(0, 20)) {
      const a = auditKnowledgeBody(db, p.id);
      const flags = a.pieces.map((x) => `${x.key}=${x.available ? x.count : 'NA'}`).join(' ');
      if (a.allPresent) allThree++;
      console.log(`  · ${p.name || p.id}: ${flags}${a.missing.length ? `  缺:${a.missing.join(',')}` : ''}`);
    }
    console.log(`  ⇒ 抽样 ${Math.min(20, projects.length)} 个项目，三件齐 ${allThree} 个（可查率 ${((allThree / Math.min(20, projects.length)) * 100).toFixed(0)}%）`);
  } catch (e) {
    console.log(`— ${rel}: 查询失败 ${(e as Error).message}`);
  } finally {
    db.close();
  }
}
