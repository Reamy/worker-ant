/**
 * zx_20261130_2 S3（批三 · 全景）受控回归 —— 三中心迁移全景（候选视图，只读）。
 *
 * 钉住六件事：
 *   A 同源镜像：`MIGRATION_SOURCE_SECTIONS` 与 `position-capture.ts` 的 `POSITION_CAPTURE_SECTIONS` 一致
 *            （那边引 `node:crypto` 不能进渲染层，故本模块镜像一份，由本断言守住一致性）；
 *   B 跨项目达阈：同一条内容出现在 2 个不同项目 ⇒ `project_to_position` 候选；只在 1 个项目 ⇒ 不是候选；
 *   C 注入达阈：只在 1 个项目但被注入 3 次 ⇒ 仍是候选（注入表缺则 `injectionsAvailable:false`）；
 *   D 岗位反哺：未复验（`verified_at` 空）⇒ 候选；已复验 ⇒ 不是；**已晋升**（`promoted_to` 非空）⇒ 不重复反哺；
 *   E 习惯候选：样本足够（3 个带 `last_model` 的任务）⇒ 出「建议记住」候选；缺 `userId` ⇒ `available:false / no_user`；
 *   F 缺真源：三张真源表全缺 ⇒ 每方向一条 `available:false`（不崩、不补 0）；
 *   G 汇总同源：`summary.total === candidates.length`，且各方向计数 = 该方向行数；
 *   H 只读卫生：`knowledge-migration.ts` 里零写库语句。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3（`node:sqlite` 自建最小 DDL，列形状照抄生产）；
 *   断言只比较取值与包含关系，不抄幻数；直跑**生产** `buildMigrationCandidates`，不另造等价物。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildMigrationCandidates,
  MIGRATION_DIRECTIONS,
  MIGRATION_INJECTION_THRESHOLD,
  MIGRATION_PROJECT_THRESHOLD,
  MIGRATION_SOURCE_SECTIONS,
  type MigrationDb,
} from '../apps/worker-ant-desktop/src/main/core/knowledge-migration.js';
import { POSITION_CAPTURE_SECTIONS } from '../apps/worker-ant-desktop/src/main/core/position-capture.js';
import { stripKeepingLines } from './lib/rr-pins.js';

const SELF_ROUND = /^rr_(zx_\d{8}(?:_\d+)?)/.exec(path.basename(__filename, '.ts'))?.[1] ?? '';
const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

/* ── 夹具 ────────────────────────────────────────────────────────────────── */

const CROSS_CONTENT = '改完代码先跑 typecheck 再跑单测';
const SINGLE_CONTENT = '本项目专用的部署脚本放在 scripts/deploy.sh';
const INJECTED_CONTENT = '提交前用 pnpm typecheck 兜底';

function fixtureDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT DEFAULT '', owner_id TEXT DEFAULT '');
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, context_json TEXT DEFAULT '{}',
      created_at TEXT, updated_at TEXT
    );
    CREATE TABLE wa_project_knowledge (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, section TEXT NOT NULL,
      content TEXT NOT NULL, source_ref TEXT DEFAULT '', updated_at TEXT
    );
    CREATE TABLE wa_position_lessons (
      id TEXT PRIMARY KEY, position_id TEXT NOT NULL, task_id TEXT NOT NULL, project_id TEXT NOT NULL,
      content TEXT NOT NULL, status TEXT DEFAULT 'pending', source TEXT DEFAULT 'summary',
      reusable INTEGER DEFAULT 0, promoted_to TEXT, promoted_at TEXT, origin TEXT DEFAULT 'local',
      applies_to TEXT DEFAULT '', verified_at TEXT, superseded_by TEXT, retired_at TEXT,
      retire_reason TEXT DEFAULT '', created_at TEXT, decided_at TEXT, decided_by TEXT
    );
    CREATE TABLE wa_context_injections (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, source TEXT NOT NULL, ref_id TEXT NOT NULL,
      chars INTEGER DEFAULT 0, est_tokens INTEGER DEFAULT 0, outcome TEXT DEFAULT 'pending',
      created_at TEXT, updated_at TEXT
    );
  `);
  return d;
}

function seedBase(d: DatabaseSync): void {
  // 两个项目（同一条内容跨项目复现）；一个用户。
  d.exec(`
    INSERT INTO wa_projects (id, name, owner_id) VALUES ('p1', '项目一', 'u1'), ('p2', '项目二', 'u1');
    INSERT INTO wa_tasks (id, project_id, context_json, created_at, updated_at)
      VALUES ('t1', 'p1', '{"last_model":"deepseek-v4"}', '2026-11-20 01:00:00', '2026-11-20 01:00:00'),
             ('t2', 'p1', '{"last_model":"deepseek-v4"}', '2026-11-20 02:00:00', '2026-11-20 02:00:00'),
             ('t3', 'p1', '{"last_model":"deepseek-v4"}', '2026-11-20 03:00:00', '2026-11-20 03:00:00');
    INSERT INTO wa_project_knowledge (id, project_id, section, content, updated_at)
      VALUES ('k1', 'p1', 'criteria', '改完代码先跑 typecheck 再跑单测', '2026-11-21 00:00:00'),
             ('k2', 'p2', 'criteria', '改完代码先跑  typecheck  再跑单测', '2026-11-22 00:00:00'),
             ('k3', 'p1', 'recipes', '本项目专用的部署脚本放在 scripts/deploy.sh', '2026-11-22 00:00:00'),
             ('k4', 'p1', 'domain', '提交前用 pnpm typecheck 兜底', '2026-11-23 00:00:00'),
             ('k5', 'p1', 'service', '服务端口 27183', '2026-11-23 00:00:00');
    INSERT INTO wa_position_lessons (id, position_id, task_id, project_id, content, status, verified_at, promoted_to, created_at)
      VALUES ('l1', 'pos1', 't1', 'p1', '改完代码先跑 typecheck 再跑单测', 'pending', NULL, NULL, '2026-11-21 00:00:00'),
             ('l2', 'pos1', 't2', 'p1', '已有本机复验的稳定做法', 'accepted', '2026-11-22 00:00:00', NULL, '2026-11-22 00:00:00'),
             ('l3', 'pos1', 't3', 'p1', '已晋升为岗位规则的老经验', 'accepted', NULL, 'rules', '2026-11-22 00:00:00');
  `);
  // 注入达阈：`domain` 节在 p1 只有一条内容 ⇒ 注入数可唯一归属到它（阈值恰好达到）。
  const insInj = d.prepare(
    `INSERT INTO wa_context_injections (id, task_id, source, ref_id, created_at) VALUES (?, ?, 'knowledge', 'domain', '2026-11-23 00:00:00')`,
  );
  for (let i = 0; i < MIGRATION_INJECTION_THRESHOLD; i += 1) insInj.run(`ci${i}`, 't1');
}

const asDb = (d: DatabaseSync): MigrationDb => d as unknown as MigrationDb;

/* ── A 同源镜像 ──────────────────────────────────────────────────────────── */

function sectionA(): void {
  console.log('\n【A】可迁移节的同源镜像');
  eq([...MIGRATION_SOURCE_SECTIONS], [...POSITION_CAPTURE_SECTIONS], 'A-1 镜像节 == position-capture 真源');
  ok(
    !readCode('apps/worker-ant-desktop/src/main/core/knowledge-migration.ts').includes("from './position-capture.js'"),
    'A-2 本模块不 import position-capture（避免把 node:crypto 带进渲染层）',
  );
}

/* ── B/C 项目知识 → 岗位经验 ─────────────────────────────────────────────── */

function sectionBC(): void {
  console.log('\n【B/C】项目知识 → 岗位经验');
  const d = fixtureDb();
  seedBase(d);
  const r = buildMigrationCandidates(asDb(d), { userId: 'u1' });
  const p2p = r.candidates.filter((c) => c.direction === 'project_to_position');
  const cross = p2p.find((c) => c.title.includes('改完代码先跑 typecheck 再跑单测'));
  ok(!!cross, 'B-1 跨 2 个项目复现的内容进了候选');
  eq(cross?.evidence.projects, MIGRATION_PROJECT_THRESHOLD, 'B-2 该候选的跨项目数 = 阈值');
  ok(
    !p2p.some((c) => c.title.includes('deploy.sh')),
    'B-3 只在 1 个项目且未被注入的内容不是候选',
  );
  const injected = p2p.find((c) => c.title.includes('提交前用 pnpm typecheck 兜底'));
  ok(!!injected, 'C-1 单项目但注入达阈的内容仍是候选');
  eq(injected?.evidence.injections, MIGRATION_INJECTION_THRESHOLD, 'C-2 注入数 = 阈值');
  eq(injected?.evidence.injectionsAvailable, true, 'C-3 注入表在 ⇒ injectionsAvailable=true');
  ok(
    !p2p.some((c) => c.key.includes('service')),
    'B-4 非可迁移节（service）不进候选',
  );
  ok(p2p.every((c) => c.key.startsWith('p2p:')), 'B-5 候选键稳定前缀 p2p:');
}

/* ── D 岗位经验 → 项目知识 ──────────────────────────────────────────────── */

function sectionD(): void {
  console.log('\n【D】岗位经验 → 项目知识（反哺提示）');
  const d = fixtureDb();
  seedBase(d);
  const r = buildMigrationCandidates(asDb(d), { userId: 'u1' });
  const ptp = r.candidates.filter((c) => c.direction === 'position_to_project');
  ok(ptp.some((c) => c.key === 'ptp:l1'), 'D-1 未复验的经验进候选');
  ok(!ptp.some((c) => c.key === 'ptp:l2'), 'D-2 已在本机复验的经验不进候选');
  ok(!ptp.some((c) => c.key === 'ptp:l3'), 'D-3 已晋升的经验不重复反哺');
  const l1 = ptp.find((c) => c.key === 'ptp:l1');
  eq(l1?.evidence.verified, false, 'D-4 未复验证据如实标 verified=false');
}

/* ── E 任务习惯 → 用户偏好 ──────────────────────────────────────────────── */

function sectionE(): void {
  console.log('\n【E】任务习惯 → 用户偏好');
  const d = fixtureDb();
  seedBase(d);
  const r = buildMigrationCandidates(asDb(d), { userId: 'u1' });
  const h2u = r.candidates.filter((c) => c.direction === 'habit_to_user');
  ok(h2u.some((c) => String(c.evidence.kind) === 'model'), 'E-1 样本足够的模型习惯进候选');
  ok(h2u.every((c) => c.key.startsWith('h2u:')), 'E-2 习惯候选键前缀 h2u:');
  const noUser = buildMigrationCandidates(asDb(d), {});
  const bad = noUser.candidates.filter((c) => c.direction === 'habit_to_user');
  eq(bad.length, 1, 'E-3 缺 userId ⇒ 该方向一条占位行');
  eq(bad[0]?.available, false, 'E-4 缺 userId 如实 available=false');
  eq(bad[0]?.reason, 'no_user', 'E-5 缺 userId 的原因 = no_user');
}

/* ── F/G 缺真源 + 汇总同源 ──────────────────────────────────────────────── */

function sectionFG(): void {
  console.log('\n【F/G】缺真源不崩 + 汇总同源');
  const empty = new DatabaseSync(':memory:');
  let threw: string | null = null;
  let r: ReturnType<typeof buildMigrationCandidates> | null = null;
  try {
    r = buildMigrationCandidates(asDb(empty), { userId: 'u1' });
  } catch (e) {
    threw = (e as Error)?.message || String(e);
  }
  ok(threw === null, 'F-1 三表全缺时不抛异常', threw ?? '');
  eq(r?.candidates.length, MIGRATION_DIRECTIONS.length, 'F-2 每方向一条占位行');
  ok((r?.candidates ?? []).every((c) => c.available === false && !!c.reason), 'F-3 占位行均 available=false 且带原因');

  const d = fixtureDb();
  seedBase(d);
  const full = buildMigrationCandidates(asDb(d), { userId: 'u1' });
  eq(full.summary.total, full.candidates.length, 'G-1 summary.total = 逐行数之和');
  for (const dir of MIGRATION_DIRECTIONS) {
    eq(
      full.summary[dir],
      full.candidates.filter((c) => c.direction === dir).length,
      `G-2 ${dir} 计数 = 该方向行数`,
    );
  }
  const sum = full.summary.project_to_position + full.summary.position_to_project + full.summary.habit_to_user;
  eq(sum, full.summary.total, 'G-3 三方向之和 = total');
}

/* ── H 只读卫生 ──────────────────────────────────────────────────────────── */

function sectionH(): void {
  console.log('\n【H】只读卫生 + 收口');
  const code = readCode('apps/worker-ant-desktop/src/main/core/knowledge-migration.ts');
  ok(!/INSERT INTO|UPDATE |DELETE FROM/.test(code), 'H-1 聚合模块零写库语句（写走既有入口）');
  ok(/^zx_\d{8}(?:_\d+)?$/.test(SELF_ROUND), 'H-2 本轮标识由载体自名派生且格式合法', SELF_ROUND);
  const selfText = fs.readFileSync(__filename, 'utf-8');
  ok(!/fs\.write/.test(selfText), 'H-3 本套件只读（不写盘）');
  const badGlyphs = [0x2717, 0x2713].map((c) => String.fromCodePoint(c));
  ok(!badGlyphs.some((g) => selfText.includes(g)), 'H-4 本套件文案无失败/通过字形');
  ok(/通过 \/ .*失败/.test(selfText), 'H-5 收尾行如实印出断言数');
}

function main(): void {
  console.log(`rr_${SELF_ROUND} 受控回归（S3：三中心迁移全景）`);
  sectionA();
  sectionBC();
  sectionD();
  sectionE();
  sectionFG();
  sectionH();
  console.log(`\n${fail === 0 ? 'OK' : 'FAIL'} rr_${SELF_ROUND}: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
