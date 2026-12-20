/**
 * zx_20261204_2 「交·技」受控回归。
 *
 * 分组（与方案 §4 批次一一对应）：
 *   S1 交：远端有界随单回传（预算内真传 / 超限·二进制·密钥·根外 如实不传）
 *   S2 落：本机落件与登记（写盘 + 注册 + 幂等 + 哈希/路径围栏）
 *   S3 缺：缺件如实可见（applyArtifactReport / verifyReceipt partial / 人话标签）
 *   S4 见：项目技能进上下文（词表 + approved 名单 + 生产接线）
 *   S5 技：岗位技能回填/分享/适用条件显形
 *   S6 损：panorama 退役（不再开闸、作业不再调用）
 *
 * 纪律：直引生产实现；两只标本；静态接线按符号钉；build 由 checkBuildPins 派生核对。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, buildNotOlderThan } from './lib/rr-pins.js';
import {
  REMOTE_ARTIFACT_LIMITS,
  artifactBundleSummary,
  artifactTypeForName,
  collectRemoteArtifacts,
  parseRemoteArtifactBundle,
  remoteArtifactRoots,
  sanitizeRemoteArtifactName,
} from '../apps/worker-ant-desktop/src/main/core/remote-artifact.js';
import { landRemoteArtifacts } from '../apps/worker-ant-desktop/src/main/core/remote-artifact-landing.js';
import { applyArtifactReport, receiptNote, verifyRemoteReceipt } from '../apps/worker-ant-desktop/src/main/core/node-receipt.js';
import { verifyReceipt } from '../apps/worker-ant-desktop/src/main/core/dispatch-verdict.js';
import { hasLlmWork, noConsolidationWork } from '../apps/worker-ant-desktop/src/main/core/memory-consolidation-gate.js';
import { INJECTION_SOURCE_LABEL, INJECTION_SOURCES } from '../apps/worker-ant-desktop/src/main/core/injection-sources.js';
import { approvedProjectSkillNames } from '../apps/worker-ant-desktop/src/main/core/project-skills.js';
import { POSITION_SKILLS_DDL, ensurePositionSkillDraftsFromLessons } from '../apps/worker-ant-desktop/src/main/core/position-skills.js';
import { buildPositionPackage } from '../apps/worker-ant-desktop/src/main/core/position-package.js';
import { parsePositionPackage } from '../apps/worker-ant-desktop/src/main/core/position-package.js';
import { positionBlockDetail } from '../apps/worker-ant-desktop/src/main/core/positions.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const SELF = path.basename(__filename).replace(/\.ts$/, '');

type AnyDb = {
  prepare(sql: string): { get(...a: unknown[]): unknown; all(...a: unknown[]): unknown[]; run(...a: unknown[]): unknown };
  exec(sql: string): void;
};

function makeDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT, working_dir TEXT);
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT, status TEXT, context_json TEXT DEFAULT '{}',
      title TEXT, position_id TEXT, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE wa_deliverables (
      id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, type TEXT NOT NULL,
      name TEXT DEFAULT '', description TEXT DEFAULT '', file_path TEXT,
      status TEXT DEFAULT 'draft', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')),
      is_primary INTEGER DEFAULT 0
    );
    CREATE TABLE wa_positions (
      id TEXT PRIMARY KEY, name TEXT, category TEXT, description TEXT,
      rules_json TEXT, skills_json TEXT, knowledge_json TEXT, tools_json TEXT, mcp_json TEXT,
      sandbox_scope TEXT, duties_json TEXT, models_json TEXT, data_scope_json TEXT,
      approval_chain_json TEXT, deliverable_templates_json TEXT,
      participate INTEGER DEFAULT 1, enabled INTEGER DEFAULT 1, builtin INTEGER DEFAULT 0, version INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE wa_position_lessons (
      id TEXT PRIMARY KEY, position_id TEXT, task_id TEXT, project_id TEXT, content TEXT,
      status TEXT DEFAULT 'pending', source TEXT DEFAULT 'summary', reusable INTEGER DEFAULT 1,
      promoted_to TEXT DEFAULT '', promoted_at TEXT, origin TEXT DEFAULT 'local', applies_to TEXT DEFAULT '',
      verified_at TEXT, superseded_by TEXT, retired_at TEXT, retire_reason TEXT,
      created_at TEXT DEFAULT (datetime('now')), decided_at TEXT, decided_by TEXT,
      task_title TEXT, project_name TEXT
    );
    CREATE TABLE wa_project_skills (
      id TEXT PRIMARY KEY, project_id TEXT, name TEXT, description TEXT DEFAULT '',
      steps_json TEXT DEFAULT '[]', status TEXT DEFAULT 'draft', source_lesson_id TEXT DEFAULT '',
      use_count INTEGER DEFAULT 0, last_used_at TEXT,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE wa_context_injections (
      id TEXT PRIMARY KEY, task_id TEXT, source TEXT, ref_id TEXT, chars INTEGER DEFAULT 0,
      est_tokens INTEGER DEFAULT 0, outcome TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX idx_wa_context_injections_key ON wa_context_injections(task_id, source, ref_id);
  `);
  d.exec(POSITION_SKILLS_DDL);
  return d;
}

function tmpDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `rr_20261204_2_${label}_`));
}

function insertDeliv(db: AnyDb, id: string, taskId: string, name: string, filePath: string): void {
  db.prepare(
    `INSERT INTO wa_deliverables (id, project_id, task_id, type, name, file_path, status)
     VALUES (?, 'p1', ?, 'doc', ?, ?, 'completed')`,
  ).run(id, taskId, name, filePath);
}

function sectionS1(): void {
  console.log('\n【S1】远端有界随单回传');
  const db = makeDb();
  const base = tmpDir('s1');
  const dataDir = path.join(base, 'data');
  const projDir = path.join(base, 'proj');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p1','P',?)").run(projDir);

  const okFile = path.join(projDir, 'report.md');
  fs.writeFileSync(okFile, '# 结论\n真件。\n');
  const bigFile = path.join(projDir, 'big.txt');
  fs.writeFileSync(bigFile, 'x'.repeat(REMOTE_ARTIFACT_LIMITS.maxFileBytes + 1));
  const binFile = path.join(projDir, 'bin.dat');
  fs.writeFileSync(binFile, Buffer.from([0x61, 0x00, 0x62]));
  const secretFile = path.join(projDir, 'secret.md');
  // 不把 PEM 头写成连续字面量（否则本脚本自己会被“源码零私钥”反证判红）。
  const pemStart = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');
  const pemEnd = ['-----END', 'RSA PRIVATE KEY-----'].join(' ');
  fs.writeFileSync(secretFile, `${pemStart}\nMIIEowIBAAKCAQEA\n${pemEnd}\n`);
  const outsideFile = path.join(outside, 'escape.md');
  fs.writeFileSync(outsideFile, 'root outside');

  insertDeliv(db, 'd1', 't1', 'report.md', okFile);
  insertDeliv(db, 'd2', 't1', 'big.txt', bigFile);
  insertDeliv(db, 'd3', 't1', 'bin.dat', binFile);
  insertDeliv(db, 'd4', 't1', 'secret.md', secretFile);
  insertDeliv(db, 'd5', 't1', 'escape.md', outsideFile);

  const roots = remoteArtifactRoots(db as never, 'p1', dataDir);
  ok(roots.includes(path.resolve(projDir)) && roots.includes(path.resolve(dataDir)), 'S1-1 根 = 项目工作目录 + dataDir');

  const bundle = collectRemoteArtifacts({ db: db as never, taskId: 't1', roots });
  eq(bundle.declared, 5, 'S1-2 声明 5 件');
  eq(bundle.artifacts.length, 1, 'S1-3 只有预算内文本真传（0→1）');
  eq(bundle.artifacts[0]?.name, 'report.md', 'S1-4 真传件名');
  ok(bundle.artifacts[0]?.content.includes('真件'), 'S1-5 内容随单');
  const reasons = new Set(bundle.omitted.map((o) => o.reason));
  ok(reasons.has('too_large'), 'S1-6 超单件上限 ⇒ too_large');
  ok(reasons.has('binary'), 'S1-7 NUL/非文本 ⇒ binary');
  ok(reasons.has('secret'), 'S1-8 密钥命中 ⇒ secret');
  ok(reasons.has('out_of_root'), 'S1-9 根外 ⇒ out_of_root');
  ok(bundle.omitted.every((o) => !('content' in (o as unknown as Record<string, unknown>))), 'S1-10 未传件不带内容');

  const summary = artifactBundleSummary(bundle);
  ok(!('content' in (summary.artifacts[0] as unknown as Record<string, unknown>)), 'S1-11 持久化摘要不含正文');
  eq(summary.artifacts[0]?.bytes, Buffer.byteLength('# 结论\n真件。\n'), 'S1-12 字节数如实');

  eq(sanitizeRemoteArtifactName('../../etc/passwd'), 'passwd', 'S1-13 路径遍历名归一为 basename');
  eq(sanitizeRemoteArtifactName('a\u0000b.md'), 'ab.md', 'S1-14 控制字符洗掉');
  eq(artifactTypeForName('x.ts'), 'code', 'S1-15 代码扩展名 ⇒ code');
  eq(artifactTypeForName('x.md'), 'doc', 'S1-16 文档扩展名 ⇒ doc');

  const bad = parseRemoteArtifactBundle({ artifacts: [{ name: 'a.md', content: 'x', sha1: 's', bytes: 1 }, null, { name: '' }] });
  eq(bad.artifacts.length, 1, 'S1-17 坏形状逐条丢弃（不猜）');
  eq(parseRemoteArtifactBundle('nope').artifacts.length, 0, 'S1-18 非对象 ⇒ 空包');
}

function sectionS2(): void {
  console.log('\n【S2】本机落件与登记');
  const db = makeDb();
  const base = tmpDir('s2');
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p1','P',?)").run(path.join(base, 'proj'));
  db.prepare("INSERT INTO wa_tasks (id, project_id, status) VALUES ('t1','p1','completed')").run();

  const contentA = '# A\n正文 A\n';
  const contentB = 'export const b = 1;\n';
  const bundle = {
    declared: 2,
    artifacts: [
      { name: 'a.md', type: 'doc' as const, sha1: hash(contentA), bytes: Buffer.byteLength(contentA), content: contentA },
      { name: 'b.ts', type: 'code' as const, sha1: hash(contentB), bytes: Buffer.byteLength(contentB), content: contentB },
    ],
    omitted: [],
  };

  const r1 = landRemoteArtifacts(db as never, { dataDir, localTaskId: 't1', projectId: 'p1', nodeId: 'node-abcdef12', bundle });
  eq(r1.landed.length, 2, 'S2-1 两件落地（0→1）');
  eq(r1.created, 2, 'S2-2 两行成果登记');
  ok(fs.existsSync(path.join(dataDir, 'remote-artifacts', 't1', 'a.md')), 'S2-3 文件在 data/remote-artifacts/<task>/');
  const rows = db.prepare("SELECT COUNT(*) AS c FROM wa_deliverables WHERE task_id='t1'").get() as { c: number };
  eq(rows.c, 2, 'S2-4 成果行 2 条');
  const desc = db.prepare("SELECT description FROM wa_deliverables WHERE name='a.md'").get() as { description: string };
  ok(desc.description.includes('跨机回传'), 'S2-5 描述带出处');

  const r2 = landRemoteArtifacts(db as never, { dataDir, localTaskId: 't1', projectId: 'p1', nodeId: 'node-abcdef12', bundle });
  eq(r2.created, 0, 'S2-6 重放幂等：不新增行');
  const rows2 = db.prepare("SELECT COUNT(*) AS c FROM wa_deliverables WHERE task_id='t1'").get() as { c: number };
  eq(rows2.c, 2, 'S2-7 重放后仍 2 条');

  const badHash = { ...bundle.artifacts[0]!, name: 'bad.md', sha1: 'deadbeef' };
  const r3 = landRemoteArtifacts(db as never, { dataDir, localTaskId: 't1', projectId: 'p1', nodeId: 'node-abcdef12', bundle: { declared: 1, artifacts: [badHash], omitted: [] } });
  eq(r3.failed[0]?.reason, 'sha1_mismatch', 'S2-8 哈希不符 ⇒ 拒写');
  ok(!fs.existsSync(path.join(dataDir, 'remote-artifacts', 't1', 'bad.md')), 'S2-9 哈希不符 0 文件');

  const traversal = { ...bundle.artifacts[0]!, name: '../../evil.md' };
  const r4 = landRemoteArtifacts(db as never, { dataDir, localTaskId: 't1', projectId: 'p1', nodeId: 'node-abcdef12', bundle: { declared: 1, artifacts: [traversal], omitted: [] } });
  ok(r4.landed.length === 1 && r4.landed[0]!.filePath.startsWith(path.join(dataDir, 'remote-artifacts', 't1') + path.sep), 'S2-10 遍历名仍落在目标目录内');
  ok(!fs.existsSync(path.join(base, 'evil.md')), 'S2-11 未写到根外');

  const r5 = landRemoteArtifacts(db as never, { dataDir: null, localTaskId: 't1', projectId: 'p1', nodeId: 'n', bundle });
  eq(r5.failed[0]?.reason, 'no_data_dir', 'S2-12 无 dataDir ⇒ 如实不落件');
}

function hash(s: string): string {
  // 与生产同一算法（sha1）；这里只做夹具，不引入第二套判据。
  return crypto.createHash('sha1').update(Buffer.from(s, 'utf8')).digest('hex');
}

function sectionS3(): void {
  console.log('\n【S3】缺件如实可见');
  const base = verifyRemoteReceipt({
    localTaskId: 't1',
    result: { taskId: 't1', taskStatus: 'completed', outputs: [{ name: 'a.md', type: 'doc' }] },
    hasLocalEvent: true,
    checkedAt: '2026-12-04T00:00:00.000Z',
  });
  eq(base.verdict, 'verified', 'S3-1 基准：全齐 ⇒ verified');

  const complete = applyArtifactReport(base, { declared: 1, landed: 1, omitted: 0, failed: 0 });
  eq(complete.verdict, 'verified', 'S3-2 成果物全到 ⇒ 维持 verified');
  eq(complete.missing, [], 'S3-3 全到不补缺项');

  const partial = applyArtifactReport(base, { declared: 2, landed: 1, omitted: 1, failed: 0 });
  eq(partial.verdict, 'self-reported', 'S3-4 缺件 ⇒ self-reported');
  ok(partial.missing.includes('artifacts'), 'S3-5 缺项含 artifacts');
  ok(receiptNote(partial).includes('成果物未全到'), 'S3-6 人话含“成果物未全到”');

  const gate = verifyReceipt(
    { status: 'done', verdict: partial.verdict, missing: partial.missing, task_id: 't1' },
    { ok: true, basis: receiptNote(partial), evidence_ref: 'node-request:r1' },
  );
  ok(gate.ok && gate.partial === true, 'S3-7 缺件仍 ok（不误杀改派）且标 partial');
  ok(gate.reason.includes('缺件'), 'S3-8 结论不说“验收通过”');

  const failedBase = { ...base, verdict: 'failed' as const };
  eq(applyArtifactReport(failedBase, { declared: 1, landed: 0, omitted: 0, failed: 1 }).verdict, 'failed', 'S3-9 已 failed 不被覆写');
}

function sectionS4(): void {
  console.log('\n【S4】项目技能进上下文');
  ok((INJECTION_SOURCES as readonly string[]).includes('project_skill'), 'S4-1 注入来源词表含 project_skill');
  eq(INJECTION_SOURCE_LABEL.project_skill, '项目技能', 'S4-2 人话名“项目技能”');

  const db = makeDb();
  db.prepare("INSERT INTO wa_projects (id, name) VALUES ('p1','P')").run();
  db.prepare("INSERT INTO wa_project_skills (id, project_id, name, status) VALUES ('s1','p1','alpha','approved')").run();
  db.prepare("INSERT INTO wa_project_skills (id, project_id, name, status) VALUES ('s2','p1','beta','draft')").run();
  eq(approvedProjectSkillNames(db as never, 'p1'), ['alpha'], 'S4-3 只取 approved（draft 不出现）');

  const ec = fs.readFileSync(path.join(root, A, 'src/main/core/exec-context.ts'), 'utf-8');
  ok(ec.includes("add('project_skills'") && ec.includes('approvedProjectSkillsForInjection(') && ec.includes('recallSkills('), 'S4-4 exec-context 真接项目技能块（按任务相关性召回 + 注入行同源）');
  const ae = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
  ok(ae.includes('projectSkills: projectSkillRows'), 'S4-5 agent-executor 真写注入账');
  const mm = fs.readFileSync(path.join(root, A, 'src/main/core/memory-manager.ts'), 'utf-8');
  ok(mm.includes('INJECTION_SOURCE.projectSkill'), 'S4-6 写口按词表常量记 source');
}

function sectionS5(): void {
  console.log('\n【S5】岗位技能全链路');
  const db = makeDb();
  db.prepare("INSERT INTO wa_positions (id, name) VALUES ('pos1','财务')").run();
  db.prepare(
    `INSERT INTO wa_position_lessons (id, position_id, content, status, reusable, promoted_to)
     VALUES ('l1','pos1','先核三单再入账','accepted',1,'skills')`,
  ).run();

  const r1 = ensurePositionSkillDraftsFromLessons(db as never);
  eq(r1.created, 1, 'S5-1 已晋升经验回填草案（0→1）');
  const skill = db.prepare("SELECT status, approved_at FROM wa_position_skills WHERE source_lesson_id='l1'").get() as { status: string; approved_at: string | null };
  eq(skill.status, 'draft', 'S5-2 只产 draft');
  eq(skill.approved_at, null, 'S5-3 不自动批准');
  const r2 = ensurePositionSkillDraftsFromLessons(db as never);
  eq(r2.created, 0, 'S5-4 回填幂等');

  // 模拟人工批准（分享只带 approved；本步不是自动批准）。
  db.prepare("UPDATE wa_position_skills SET status='approved', approved_at=datetime('now') WHERE source_lesson_id='l1'").run();
  const built = buildPositionPackage(db as never, 'pos1');
  ok(built.ok, 'S5-5 岗位包可生成');
  if (built.ok) {
    eq(built.value.package.positionSkills?.length, 1, 'S5-6 岗位包带 1 条技能');
    const parsed = parsePositionPackage(JSON.stringify({ ...built.value.package, version: 2 }));
    ok(parsed.ok && parsed.value.positionSkills?.length === 1, 'S5-7 包可往返解析（分享/导入同形）');
  }
  const tl = fs.readFileSync(path.join(root, A, 'src/main/core/team-library.ts'), 'utf-8');
  ok(tl.includes('positionSkills: pkg.positionSkills'), 'S5-8 团队分享体真带 positionSkills');

  const withApply = positionBlockDetail(
    { name: '财务', description: '', rules: [], skills: [], knowledge: [] },
    [{ id: 'l1', content: '先核三单', status: 'accepted', appliesTo: '生产库' }],
  );
  ok(withApply.text.includes('（适用：生产库）'), 'S5-9 适用条件在注入块显形');
  const without = positionBlockDetail(
    { name: '财务', description: '', rules: [], skills: [], knowledge: [] },
    [{ id: 'l2', content: '先核三单', status: 'accepted' }],
  );
  ok(!without.text.includes('适用：'), 'S5-10 无适用条件不新增字');
}

function sectionS6(): void {
  console.log('\n【S6】panorama 退役');
  eq(hasLlmWork({ ...noConsolidationWork(), panoramaMissing: 1 }), false, 'S6-1 缺 panorama 不再开闸');
  for (const k of ['conflicts', 'abstractionCandidates', 'proceduralCandidates', 'applicabilityCandidates', 'beliefTasks'] as const) {
    eq(hasLlmWork({ ...noConsolidationWork(), [k]: 1 }), true, `S6-2 ${k}=1 仍开闸`);
  }
  const jobs = fs.readFileSync(path.join(root, A, 'src/main/core/jobs/index.ts'), 'utf-8');
  ok(!jobs.includes('synthesizeProjectKnowledge('), 'S6-3 巩固作业不再调 panorama');
  const gate = fs.readFileSync(path.join(root, A, 'src/main/core/memory-consolidation-gate.ts'), 'utf-8');
  ok(!/counts\.panoramaMissing\s*>\s*0/.test(gate), 'S6-4 开闸判据不再含 panoramaMissing');
}

function main(): void {
  sectionS1();
  sectionS2();
  sectionS3();
  sectionS4();
  sectionS5();
  sectionS6();

  {
    checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
    const src = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
    const m = /build:\s*'(zx_\d{8}(?:_\d+)?)'/.exec(src);
    const tag = m?.[1] ?? '';
    ok(buildNotOlderThan(tag, SELF.replace(/^rr_/, '')), 'build 不早于本套件轮次', `${tag} vs ${SELF}`);
    ok(fs.existsSync(path.join(root, 'plans/improve', `${SELF.replace(/^rr_/, '')}.md`)), '本轮方案文件在场');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}

main();
