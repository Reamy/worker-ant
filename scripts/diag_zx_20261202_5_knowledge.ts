/**
 * zx_20261202_5 S8：知识体三件"可查率"只读诊断（**绝不写用户真实库**）。
 *
 * 用法：apps/worker-ant-desktop/node_modules/.bin/tsx scripts/diag_zx_20261202_5_knowledge.ts
 * 输出：活跃项目逐项三件（画像/卡/水印）是否可查；缺件点名；末尾汇总可查率。
 * 补齐动作须由用户在桌面确认后逐项执行，本脚本不代写。
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { auditKnowledgeBody } from '../apps/worker-ant-desktop/src/main/core/project-knowledge-gate.js';

const dbPath = process.env.WA_DB || path.join(__dirname, '..', 'data', 'worker-ant-server.db');
const db = new DatabaseSync(dbPath, { readOnly: true });

const projects = db.prepare("SELECT id, name, status FROM wa_projects WHERE status = 'active' ORDER BY name").all() as Array<{ id: string; name: string; status: string }>;
let present = 0;
const missingProjects: Array<{ name: string; missing: string[] }> = [];

for (const p of projects) {
  const audit = auditKnowledgeBody(db as never, p.id);
  if (audit.allPresent) present += 1;
  else missingProjects.push({ name: p.name, missing: audit.missing });
  const detail = audit.pieces.map((x) => `${x.label}:${x.available ? x.count : '读不到'}`).join(' · ');
  console.log(`${audit.allPresent ? 'OK  ' : 'MISS'} ${p.name} — ${detail}`);
}

console.log(`\n活跃项目 ${projects.length} 个；三件齐 ${present} 个；可查率 ${projects.length ? ((present / projects.length) * 100).toFixed(1) : '—'}%`);
if (missingProjects.length > 0) {
  console.log('缺件项目：');
  for (const m of missingProjects) console.log(`  - ${m.name}: ${m.missing.join('、')}`);
}
console.log('（只读诊断；补齐须用户确认后逐项执行，本脚本不写库）');
db.close();
