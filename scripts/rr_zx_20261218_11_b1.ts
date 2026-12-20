/**
 * zx_20261218_11 B1 受控回归 —— 生产 DDL 下本地技能查询不再因缺 category 列抛错（本地技能恒空根因）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { PROJECT_SKILLS_DDL } from '../apps/worker-ant-desktop/src/main/core/project-skills.js';
import { queryLocalSkills } from '../apps/worker-ant-desktop/src/main/core/local-skills-query.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(a: unknown, b: unknown, label: string): void {
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} = ${JSON.stringify(b)}`);
}

function main(): void {
  console.log('== zx_20261218_11 B1: 本地技能查询对齐生产 DDL ==');
  checkBuildPins(ok);
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE wa_skills (id TEXT PRIMARY KEY, name TEXT, description TEXT DEFAULT '', category TEXT DEFAULT '',
      enabled INTEGER DEFAULT 1, status TEXT DEFAULT 'approved', project_id TEXT, config TEXT DEFAULT '{}', created_at TEXT);
  `);
  db.exec(PROJECT_SKILLS_DDL);
  db.prepare("INSERT INTO wa_projects (id, name) VALUES ('p1','项目一')").run();
  db.prepare("INSERT INTO wa_project_skills (id, project_id, name, description, steps_json, status, source) VALUES ('pr1','p1','proj_skill','说明',?,'approved','memory')").run(JSON.stringify(['s1']));
  db.prepare("INSERT INTO wa_skills (id, name, description, category, status, project_id, created_at) VALUES ('g1','global_skill','说明','ops','approved',NULL,'2026-12-18 00:00:00')").run();
  let r: ReturnType<typeof queryLocalSkills> | null = null;
  try { r = queryLocalSkills(db as never, { limit: 20, offset: 0 }); } catch (e) { console.error('query err', (e as Error).message); }
  ok(!!r, 'A1 生产 DDL（wa_project_skills 无 category 列）下查询不抛错');
  if (r) {
    eq(r.total, 2, 'A2 total=2（项目 1 + 全局 1）');
    const proj = r.skills.find((s) => s.id === 'pr1');
    const glob = r.skills.find((s) => s.id === 'g1');
    eq([proj?.scope, proj?.category, proj?.project_name], ['project', '', '项目一'], 'A3 项目技能 category 空串占位、项目名/作用域如实在册');
    eq([glob?.scope, glob?.category], ['global', 'ops'], 'A4 全局技能保留自身 category');
    ok(r.total >= 2 && !r.has_more, 'A5 小结果集 has_more=false');
  }
  db.close();

  const src = stripKeepingLines(fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/local-skills-query.ts'), 'utf-8')).join('\n');
  ok(src.includes("'' AS category") && !/SELECT s\.id, s\.name, s\.description, s\.category/.test(src),
    'B1 项目分支改空串占位（不再读不存在的 s.category）');
  const page = stripKeepingLines(fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/renderer/src/pages/SkillsPage.tsx'), 'utf-8')).join('\n');
  ok(page.includes('setLocalError((e as Error).message)') && page.includes('本地技能读取失败'),
    'B2 本地技能读取失败如实上屏（不再静默成空列表）');
  ok(page.includes("onClick={() => { void load(); void loadDrafts(); void loadLocal(); void loadFunnel(); }}"),
    'B3 刷新按钮同时刷新远端/草稿/本地/技能体检');

  console.log(`\n[rr_zx_20261218_11_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
