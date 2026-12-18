/**
 * zx_20261218_9 B1 受控回归 —— 技能管理分页与加载更多。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { PROJECT_SKILLS_DDL } from '../apps/worker-ant-desktop/src/main/core/project-skills.js';
import {
  SKILL_LIST_MAX_LIMIT,
  parseSkillListPage,
  queryLocalSkills,
} from '../apps/worker-ant-desktop/src/main/core/local-skills-query.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(a: unknown, b: unknown, label: string): void {
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} = ${JSON.stringify(b)}`);
}

function testParse(): void {
  console.log('\n【A】分页入参解析');
  eq(parseSkillListPage(undefined), { limit: null, offset: 0 }, 'A1 无参 ⇒ 不限量/offset0（兼容旧全量）');
  eq(parseSkillListPage({}), { limit: null, offset: 0 }, 'A2 空对象 ⇒ 同上');
  eq(parseSkillListPage({ limit: 20, offset: 40 }), { limit: 20, offset: 40 }, 'A3 正常 limit/offset 透传');
  eq([parseSkillListPage({ limit: 0 }).limit, parseSkillListPage({ limit: -1 }).limit, parseSkillListPage({ limit: 'abc' }).limit],
    [null, null, null], 'A4 非法 limit ⇒ null（全量）');
  eq(parseSkillListPage({ limit: 9999 }).limit, SKILL_LIST_MAX_LIMIT, 'A5 过大 limit 夹到上限');
  eq([parseSkillListPage({ offset: -5 }).offset, parseSkillListPage({ offset: 'x' }).offset], [0, 0], 'A6 非法 offset ⇒ 0');
}

function testQuery(): void {
  console.log('\n【B】本地技能 UNION 分页查询（真实现 + 内存库）');
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE wa_skills (id TEXT PRIMARY KEY, name TEXT, description TEXT DEFAULT '', category TEXT DEFAULT '',
      status TEXT DEFAULT 'approved', project_id TEXT, created_at TEXT);
  `);
  // zx_20261218_11：夹具必须用**生产 DDL**（wa_project_skills 无 category 列）——旧夹具多造 category 列掩盖了真缺陷。
  db.exec(PROJECT_SKILLS_DDL);
  db.prepare("INSERT INTO wa_projects (id, name) VALUES ('p1','项目一')").run();
  const addProj = db.prepare('INSERT INTO wa_project_skills (id, project_id, name, description, status, created_at) VALUES (?,?,?,?,?,?)');
  // 40 approved + 7 rejected（项目技能）
  for (let i = 0; i < 47; i++) {
    const t = `2026-12-18 10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`;
    addProj.run(`pr${i}`, 'p1', `proj_${i}`, `desc ${i}`, i < 40 ? 'approved' : 'rejected', t);
  }
  // 3 全局技能（其中 1 条 draft 不算）
  const addGlobal = db.prepare('INSERT INTO wa_skills (id, name, description, category, status, project_id, created_at) VALUES (?,?,?,?,?,?,?)');
  addGlobal.run('g1', 'global_1', 'G1', 'ops', 'approved', null, '2026-12-18 11:00:01');
  addGlobal.run('g2', 'global_2', 'G2', 'ops', 'approved', '', '2026-12-18 11:00:02');
  addGlobal.run('g3', 'global_draft', 'G3', 'ops', 'draft', null, '2026-12-18 11:00:03');

  const p0 = queryLocalSkills(db as never, { limit: 20, offset: 0 });
  eq(p0.total, 49, 'B1 total=49（47 项目非 draft + 2 条非 draft 全局；draft 不计）');
  eq([p0.skills.length, p0.limit, p0.offset, p0.has_more], [20, 20, 0, true], 'B2 第一页 20 条且 has_more=true');
  ok(String(p0.skills[0]!.name) === 'global_2', 'B3 统一按 created_at DESC 排序（最新 global_2 在前）', String(p0.skills[0]!.name));
  ok(p0.skills.every((s) => s.status !== 'draft'), 'B4 draft 不返回');
  const p1 = queryLocalSkills(db as never, { limit: 20, offset: 20 });
  eq([p1.skills.length, p1.has_more], [20, true], 'B5 第二页 20 条且 has_more=true');
  const p2 = queryLocalSkills(db as never, { limit: 20, offset: 40 });
  eq([p2.skills.length, p2.has_more], [9, false], 'B6 第三页 9 条且 has_more=false');
  const all = queryLocalSkills(db as never);
  eq(all.skills.length, 49, 'B7 无参返回全量 49 条（旧 100/200 截断已去，47+ 全部可见）');
  ok(all.skills.some((s) => s.scope === 'global') && all.skills.some((s) => s.scope === 'project' && s.project_name === '项目一'),
    'B8 全局/项目两路合并且字段 scope/project_name 如实在册');
  const over = queryLocalSkills(db as never, { limit: 9999, offset: 0 });
  eq([over.limit, over.skills.length, over.has_more], [SKILL_LIST_MAX_LIMIT, 49, false], 'B9 过大 limit 夹到 200，仍全量返回');
  db.close();
}

function testStatic(): void {
  console.log('\n【C】前后端静态接线');
  const ipcSrc = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts'), 'utf-8');
  ok(ipcSrc.includes("from '../core/local-skills-query.js'") && ipcSrc.includes('return { data: queryLocalSkills(db as never, input) };'),
    'C1 skills:list 接线到 queryLocalSkills(db, input)');
  ok(!ipcSrc.includes("ORDER BY created_at DESC LIMIT 100") && !ipcSrc.includes("ORDER BY s.created_at DESC LIMIT 200"),
    'C2 旧 100/200 硬编码上限已移除');
  const ipcClient = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/renderer/src/lib/ipc.ts'), 'utf-8');
  ok(/list: \(input\?: \{ limit\?: number; offset\?: number \}\)/.test(ipcClient)
    && ipcClient.includes('has_more?: boolean'), 'C3 renderer skills.list 支持 limit/offset 且类型含分页元数据');

  const page = stripKeepingLines(fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/renderer/src/pages/SkillsPage.tsx'), 'utf-8')).join('\n');
  ok(page.includes('const SKILL_PAGE_SIZE = 20'), 'C4 分页大小常量 SKILL_PAGE_SIZE=20');
  ok(page.includes('ansProxy.getPaged<Skill>(`/api/v1/skills?limit=${SKILL_PAGE_SIZE}&offset=0`)')
    && !page.includes("ansProxy.get<Skill[]>('/api/v1/skills')"), 'C5 远端技能改 getPaged + 首屏 limit/offset');
  ok(page.includes('offset=${skills.length}') && page.includes('加载更多技能') && page.includes('已显示 {skills.length} / 共 {remoteTotal} 条'),
    'C6 远端技能加载更多（追加 offset=已加载数）与计数');
  ok(page.includes('skillsIpc.list({ limit: SKILL_PAGE_SIZE, offset: 0 })')
    && page.includes('offset: localSkills.length') && page.includes('加载更多本地技能') && page.includes('已显示 {localSkills.length} / 共 {localTotal} 条'),
    'C7 本地技能分页加载更多与计数');
  ok(page.includes('setRemoteHasMore(page.has_more)') && page.includes('setLocalHasMore(!!r.has_more)'),
    'C8 has_more 元数据驱动按钮显隐');
}

function main(): void {
  console.log('== zx_20261218_9 B1: 技能管理分页与加载更多 ==');
  checkBuildPins(ok);
  testParse();
  testQuery();
  testStatic();
  console.log(`\n[rr_zx_20261218_9_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
