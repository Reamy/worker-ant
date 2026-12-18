/**
 * zx_20261218_10 B1 受控回归 —— 总览技能使用 Top 10 + 团队共享库/团队包支持技能。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { withTransaction } from '../apps/worker-ant-desktop/src/main/core/db-compat.js';
import {
  parseSkillToolResult,
  querySkillUsageStats,
} from '../apps/worker-ant-desktop/src/main/core/skill-usage-stats.js';
import {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  buildBundle,
  installBundle,
  validateBundle,
  type BundleDb,
} from '../apps/worker-ant-desktop/src/main/core/team-bundle.js';
import {
  importItem,
  listLocalItems,
  previewTeamBody,
  shareItem,
  TeamLibraryError,
} from '../apps/worker-ant-desktop/src/main/core/team-library.js';
import { PROJECT_SKILLS_DDL } from '../apps/worker-ant-desktop/src/main/core/project-skills.js';
import { TEAM_ITEM_KINDS, TEAM_ITEM_KIND_LABEL } from '@worker-ant/shared-types';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(a: unknown, b: unknown, label: string): void {
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} = ${JSON.stringify(b)}`);
}

function skillStatsTests(): void {
  console.log('\n【A】技能使用统计');
  const p1 = parseSkillToolResult('[skill] {"skill":"code_review","type":"prompt","instructions":"x"}');
  eq([p1?.name, p1?.error], ['code_review', false], 'A1 正常技能结果解析');
  const p2 = parseSkillToolResult('[skill] {"skill":"bad_skill","error":"执行失败"}');
  eq([p2?.name, p2?.error], ['bad_skill', true], 'A2 带 error 的技能结果计错');
  const p3 = parseSkillToolResult('[skill] {"error":"未知技能: ghost。可用: a, b"}');
  eq([p3?.name, p3?.error], ['ghost', true], 'A3 未知技能从 error 文案恢复技能名并计错');
  const p4 = parseSkillToolResult('[skill] {"stream":true,"path":"/x","size":9999,"preview":"{\\"skill\\":\\"long_skill\\",\\"type\\":\\"prompt\\"');
  eq([p4?.name, p4?.error], ['long_skill', false], 'A4 截断/落盘引用 JSON 走正则兜底');
  eq(parseSkillToolResult('[bash] ok'), null, 'A5 非 skill 工具行返回 null');

  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, content TEXT, token_count INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));`);
  const ins = db.prepare('INSERT INTO wa_task_conversations (id, task_id, role, content, created_at) VALUES (?,?,?,?,?)');
  for (let i = 0; i < 4; i++) ins.run(`a${i}`, 't', 'tool', '[skill] {"skill":"alpha","type":"prompt"}', new Date().toISOString());
  ins.run('ae', 't', 'tool', '[skill] {"skill":"alpha","error":"boom"}', new Date().toISOString());
  for (let i = 0; i < 3; i++) ins.run(`b${i}`, 't', 'tool', '[skill] {"skill":"beta"}', new Date().toISOString());
  ins.run('c1', 't', 'tool', '[skill] {"error":"未知技能: gamma"}', new Date().toISOString());
  ins.run('old', 't', 'tool', '[skill] {"skill":"ancient"}', new Date(Date.now() - 30 * 86400_000).toISOString());
  ins.run('bash1', 't', 'tool', '[bash] echo hi', new Date().toISOString());
  const all = querySkillUsageStats(db as never, { days: 7, limit: 10 });
  eq(all.total, 9, 'A6 近 7 天 skill 调用 9 次（窗口外与非 skill 行不计）');
  eq(all.stats[0], { skill_name: 'alpha', call_count: 5, error_count: 1 }, 'A7 Top1 alpha 5 次其中 1 次错');
  eq(all.stats[1], { skill_name: 'beta', call_count: 3, error_count: 0 }, 'A8 Top2 beta 3 次');
  eq(all.stats[2], { skill_name: 'gamma', call_count: 1, error_count: 1 }, 'A9 Top3 gamma（未知技能计入）');
  ok(!all.stats.some((s) => s.skill_name === 'ancient'), 'A10 30 天前的行不进 7 天窗口');
  eq(querySkillUsageStats(db as never, { days: 7, limit: 2 }).stats.length, 2, 'A11 limit=2 生效');
  eq(querySkillUsageStats(new DatabaseSync(':memory:') as never).stats, [], 'A12 缺表 ⇒ 空结果不抛');
  db.close();
}

function makeTeamDb(): BundleDb {
  const db = withTransaction(new DatabaseSync(':memory:')) as unknown as BundleDb;
  const exec = db as unknown as { exec(sql: string): void };
  exec.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE wa_task_templates (id TEXT PRIMARY KEY, name TEXT, category TEXT, description TEXT, subtasks TEXT, keywords TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE wa_memories (id TEXT PRIMARY KEY, content TEXT, memory_type TEXT, importance REAL, updated_at TEXT, reasoning TEXT);
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, type TEXT, name TEXT, description TEXT, file_path TEXT, status TEXT, created_at TEXT);
    CREATE TABLE wa_domain_packs (id TEXT PRIMARY KEY, name TEXT, description TEXT, pack_json TEXT, source_project_id TEXT, source_project_name TEXT, updated_at TEXT);
    CREATE TABLE wa_project_profiles (project_id TEXT PRIMARY KEY, version INTEGER, source_hash TEXT, profile_json TEXT, origin TEXT, source_project_name TEXT, generated_at TEXT, enabled INTEGER);
    CREATE TABLE wa_positions (id TEXT PRIMARY KEY, name TEXT, category TEXT, enabled INTEGER, updated_at TEXT);
    CREATE TABLE wa_skills (id TEXT PRIMARY KEY, name TEXT, description TEXT, category TEXT, config TEXT, status TEXT, project_id TEXT);
    CREATE TABLE wa_installed_bundles (id TEXT PRIMARY KEY, remote_item_id TEXT NOT NULL DEFAULT '', manifest_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, version TEXT NOT NULL, source_node_id TEXT NOT NULL, installed_at TEXT DEFAULT (datetime('now')), component_json TEXT NOT NULL DEFAULT '[]');
  `);
  exec.exec(PROJECT_SKILLS_DDL);
  db.prepare("INSERT INTO wa_projects (id, name) VALUES ('p1','项目一')").run();
  db.prepare("INSERT INTO wa_project_skills (id, project_id, name, description, steps_json, status, source) VALUES ('pr-ok','p1','skill_a','说明 A',?,'approved','memory')").run(JSON.stringify(['步骤一', '步骤二']));
  db.prepare("INSERT INTO wa_project_skills (id, project_id, name, description, steps_json, status, source) VALUES ('pr-no','p1','skill_no','未批准',?,'rejected','memory')").run(JSON.stringify(['x']));
  db.prepare("INSERT INTO wa_skills (id, name, description, category, config, status, project_id) VALUES ('g-ok','skill_g','说明 G','custom',?,'approved',NULL)").run(JSON.stringify({ instructions: ['全局步骤'] }));
  return db;
}

function teamSkillTests(): void {
  console.log('\n【B】团队共享库「技能」类目');
  ok((TEAM_ITEM_KINDS as readonly string[]).includes('skill') && TEAM_ITEM_KIND_LABEL.skill === '技能',
    'B1 词表含 skill 且人话名为「技能」');
  const db = makeTeamDb();
  const local = listLocalItems(db as never);
  eq(local.skills.map((s) => s.localId).sort(), ['g-ok', 'pr-ok'], 'B2 本机候选只列 approved 项目/全局技能（rejected 不列）');
  ok(local.skills.some((s) => s.kind === 'skill' && s.subtitle.includes('项目一')) && local.skills.some((s) => s.subtitle.includes('全局')),
    'B3 候选副标题区分项目/全局');
  const shared = shareItem(db as never, 'skill', 'pr-ok');
  eq([shared.kind, shared.title, shared.body.name, shared.body.description, shared.body.steps],
    ['skill', 'skill_a', 'skill_a', '说明 A', ['步骤一', '步骤二']], 'B4 分享载荷含 name/description/steps');
  const globalShared = shareItem(db as never, 'skill', 'g-ok');
  eq(globalShared.body.steps, ['全局步骤'], 'B5 全局技能从 config.instructions 取步骤');
  let rejectedErr: unknown = null;
  try { shareItem(db as never, 'skill', 'pr-no'); } catch (e) { rejectedErr = e; }
  ok(rejectedErr instanceof TeamLibraryError && String((rejectedErr as Error).message).includes('已批准'),
    'B6 未批准技能拒绝分享');
  const pv = previewTeamBody('skill', 'skill_a', shared.body);
  ok(pv.sections.some((s) => s.label === '步骤' && s.content.includes('1. 步骤一') && s.content.includes('2. 步骤二')),
    'B7 技能预览列出步骤');
  ok((pv.note ?? '').includes('待审批'), 'B8 预览注记说明导入落待审批草案');

  const imported = importItem(db as never, {
    id: '', kind: 'skill', title: 'skill_new', body: { name: 'skill_new', description: '导入', steps: ['s1', 's2'] },
    source_node_id: 'n1', created_at: '', updated_at: '',
  }, { projectId: 'p1' });
  const row = db.prepare('SELECT status, source, steps_json FROM wa_project_skills WHERE id = ?').get(imported.id) as { status: string; source: string; steps_json: string };
  eq([imported.kind, imported.target, row.status, row.source, JSON.parse(row.steps_json)],
    ['skill', 'wa_project_skills', 'draft', 'team_library', ['s1', 's2']], 'B9 导入技能落目标项目 draft（不绕过审批）');
  let dupErr: unknown = null;
  try {
    importItem(db as never, {
      id: '', kind: 'skill', title: 'skill_new', body: { name: 'skill_new', steps: ['s1'] },
      source_node_id: 'n1', created_at: '', updated_at: '',
    }, { projectId: 'p1' });
  } catch (e) { dupErr = e; }
  ok(dupErr instanceof TeamLibraryError && String((dupErr as Error).message).includes('同名'), 'B10 目标项目同名技能拒绝导入');
  let noProjErr: unknown = null;
  try {
    importItem(db as never, {
      id: '', kind: 'skill', title: 'x', body: { name: 'x', steps: ['s1'] },
      source_node_id: 'n1', created_at: '', updated_at: '',
    });
  } catch (e) { noProjErr = e; }
  ok(noProjErr instanceof TeamLibraryError && String((noProjErr as Error).message).includes('指定目标项目'),
    'B11 技能导入未指定目标项目 ⇒ 拒');

  console.log('\n【C】团队包包含技能（v3）');
  eq(BUNDLE_FORMAT_VERSION, 3, 'C1 团队包格式版本升 3');
  const built = buildBundle(db as never, { name: '技能包', version: '1.0.0', positionIds: [], templateIds: [], skillIds: ['g-ok'] });
  ok(built.ok, 'C2 仅技能也可组装团队包', built.ok ? '' : built.message);
  if (built.ok) {
    eq(built.value.components.skills, [{ name: 'skill_g', description: '说明 G', steps: ['全局步骤'] }], 'C3 包内 skills 组件就位');
  }
  const v2ok = validateBundle({
    format: BUNDLE_FORMAT, formatVersion: 2,
    manifest: { id: 'old', version: '1', name: '旧包' },
    components: { positions: [], templates: [{ name: 'T', subtasks: [] }] },
  });
  ok(v2ok.ok && v2ok.value.components.skills.length === 0, 'C4 v2 旧包仍可解析（skills 补空数组）');
  const badVer = validateBundle({ format: BUNDLE_FORMAT, formatVersion: 4 });
  eq(!badVer.ok && badVer.code, 'BAD_VERSION', 'C5 未知版本 4 ⇒ BAD_VERSION');
  const badSkill = validateBundle({
    format: BUNDLE_FORMAT, formatVersion: 3,
    manifest: { id: 'x', version: '1', name: '坏技能包' },
    components: { positions: [], templates: [], skills: [{ name: 'bad', steps: [] }] },
  });
  eq(!badSkill.ok && badSkill.code, 'BAD_SKILL', 'C6 技能缺步骤 ⇒ BAD_SKILL');
  if (built.ok) {
    const body = built.value as unknown as Record<string, unknown>;
    const bundlePv = previewTeamBody('bundle', '技能包', body);
    ok(bundlePv.sections.some((s) => s.label === '技能（1）' && s.content.includes('skill_g')),
      'C7 团队包预览列出技能节');
    const noTarget = installBundle(db, { body, sourceNodeId: 'n1', appVersion: '0.12.0', knownMcp: [], projectId: null });
    eq(!noTarget.ok && noTarget.code, 'SKILL_TARGET_REQUIRED', 'C8 含技能团队包无目标项目 ⇒ SKILL_TARGET_REQUIRED');
    const before = (db.prepare('SELECT count(*) c FROM wa_project_skills').get() as { c: number }).c;
    const inst = installBundle(db, { body, sourceNodeId: 'n1', appVersion: '0.12.0', knownMcp: [], projectId: 'p1' });
    ok(inst.ok, 'C9 指定目标项目后安装成功', inst.ok ? '' : `${inst.code}:${inst.message}`);
    if (inst.ok) {
      const comp = inst.components.find((c) => c.kind === 'skill');
      ok(!!comp, 'C10 安装回执列出 skill 组件');
      const sk = db.prepare('SELECT status, source FROM wa_project_skills WHERE id = ?').get(comp?.id ?? '') as { status: string; source: string } | undefined;
      eq([sk?.status, sk?.source], ['draft', 'team_library'], 'C11 包内技能落目标项目待审批草案');
    }
    const after = (db.prepare('SELECT count(*) c FROM wa_project_skills').get() as { c: number }).c;
    eq(after, before + 1, 'C12 技能表恰增 1 行（正面计数）');
  }
  db.close();
}

function staticTests(): void {
  console.log('\n【D】静态接线');
  const root = path.join(__dirname, '..');
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf-8');
  const admin = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
  ok(admin.includes("ipcMain.handle('admin:skillStats'") && admin.includes('querySkillUsageStats(db, { days: 7, limit: 10 })'),
    'D1 admin:skillStats 通道与 7 天/10 条口径在册');
  const dash = stripKeepingLines(read('apps/worker-ant-desktop/renderer/src/pages/DashboardPage.tsx')).join('\n');
  ok(dash.includes("invoke<{stats?:Array<{skill_name:string;call_count:number;error_count:number}>}>('admin:skillStats')")
    && dash.includes('技能使用 (Top 10'), 'D2 总览使用趋势拉取并渲染「技能使用 (Top 10)」卡');
  const page = stripKeepingLines(read('apps/worker-ant-desktop/renderer/src/pages/TeamLibraryPage.tsx')).join('\n');
  ok(page.includes('if (kind === \'skill\') return payload.local.skills') && page.includes("item.kind === 'skill'")
    && page.includes('skills={payload.local.skills}'), 'D3 TeamLibraryPage 技能候选/导入/新建弹层接线');
  const dlg = stripKeepingLines(read('apps/worker-ant-desktop/renderer/src/components/BundleCreateDialog.tsx')).join('\n');
  ok(dlg.includes('selectedSkills') && dlg.includes('skillIds: [...selectedSkills]') && dlg.includes('技能（{selectedSkills.size}'),
    'D4 BundleCreateDialog 技能多选与 skillIds 提交');
  const teamIpc = stripKeepingLines(read('apps/worker-ant-desktop/src/main/ipc/team.ipc.ts')).join('\n');
  ok(teamIpc.includes('skillIds: Array.isArray(o.skillIds)') && teamIpc.includes('projectId: typeof input?.projectId'),
    'D5 team.ipc 透传 skillIds / installBundle projectId');
  const ipcLib = stripKeepingLines(read('apps/worker-ant-desktop/renderer/src/lib/ipc.ts')).join('\n');
  ok(ipcLib.includes('skillIds?: string[]') && /installBundle: \(item: TeamItem, projectId\?: string \| null\)/.test(ipcLib),
    'D6 渲染层 IPC 类型支持 skillIds 与目标项目');
}

function main(): void {
  console.log('== zx_20261218_10 B1: 技能使用 Top10 + 团队共享库/团队包技能 ==');
  checkBuildPins(ok);
  skillStatsTests();
  teamSkillTests();
  staticTests();
  console.log(`\n[rr_zx_20261218_10_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
