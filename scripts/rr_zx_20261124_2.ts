/**
 * zx_20261124_2「岗·续」受控复跑。
 *
 * 分组：
 *   A「单」任务→岗位建议：词面命中/不命中两标本、项目范围、停用/未绑定排除、空文本。
 *   C「积」经验建议：跨项目晋升（cross≥N）、注入门槛、退休建议（stale∧cross=0）、待复验；只读。
 *   D「时」时效边界：fresh/aging/stale/unverified（now 注入，不读墙钟）。
 *   E「像」画像/看板计数：新建议计数与 `usedLessons`；注入账不可读 ⇒ available=false。
 *   G「钉」build 轮次由 checkBuildPins 派生核对（P1–P6）。
 *
 * 纪律：直引生产函数；两侧标本同试；断言文案不含失败字形；
 *       不写「只为下一轮」的字面量；夹具先执行生产 DDL 再插行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { readSettingsSource } from './lib/settings-src.js';
import {
  POSITIONS_DDL,
  POSITION_CROSS_PROJECT_PROMOTE_MIN,
  decidePositionLesson,
  insertPositionLessonCandidate,
  lessonFreshness,
  listPositionLessons,
  listProjectPositionBoard,
  positionProfile,
  setProjectPositionEnabled,
  suggestPositionsForTask,
  type PositionDb,
} from '../apps/worker-ant-desktop/src/main/core/positions.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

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
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const NOW = '2026-11-24T00:00:00.000Z';

/* ── 夹具 ───────────────────────────────────────────────────────────────── */

interface Fixture {
  db: PositionDb;
  ids: {
    frontend: string;
    backend: string;
    devops: string;
    l1: string;
    l2: string;
    l3: string;
    l4: string;
    l5: string;
  };
}

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT, status TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending', position_id TEXT NOT NULL DEFAULT '',
      context_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT
    );
    CREATE TABLE wa_context_injections (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, source TEXT NOT NULL, ref_id TEXT NOT NULL,
      chars INTEGER NOT NULL DEFAULT 0, est_tokens INTEGER NOT NULL DEFAULT 0,
      outcome TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX idx_ctx_inj_u ON wa_context_injections (task_id, source, ref_id);
  `);
  db.exec(POSITIONS_DDL);
  db.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p1', '甲项目', 'active')").run();
  db.prepare("INSERT INTO wa_projects (id, name, status) VALUES ('p2', '乙项目', 'active')").run();
  return db;
}

function lessonIdOf(db: DatabaseSync, positionId: string, taskId: string): string {
  const row = db.prepare('SELECT id FROM wa_position_lessons WHERE position_id = ? AND task_id = ?').get(positionId, taskId) as { id?: string } | undefined;
  return String(row?.id ?? '');
}

function addInjection(db: DatabaseSync, id: string, taskId: string, lessonId: string, outcome: 'completed' | 'pending' | 'failed'): void {
  db.prepare(
    'INSERT INTO wa_context_injections (id, task_id, source, ref_id, chars, est_tokens, outcome) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, taskId, 'position', `lesson:${lessonId}`, 10, 5, outcome);
}

function makeFixture(): Fixture {
  const raw = makeDb();
  const db = raw as unknown as PositionDb;

  const frontend = db.prepare(
    "INSERT INTO wa_positions (id, name, category, description, skills_json, rules_json, knowledge_json) VALUES ('pos_front', '前端开发', 'dev', '负责前端页面开发，使用 React 与 TypeScript，组件用 Props 接口', '[\"React\",\"TypeScript\"]', '[]', '[]')",
  ).run();
  const backend = db.prepare(
    "INSERT INTO wa_positions (id, name, category, description, skills_json, rules_json, knowledge_json) VALUES ('pos_back', '后端开发', 'dev', '负责后端 API 开发，使用 Node.js 与 Express，路由要 JWT 验证，数据库查询加索引', '[\"Node.js\",\"Express\"]', '[]', '[]')",
  ).run();
  const devops = db.prepare(
    "INSERT INTO wa_positions (id, name, category, description, skills_json, rules_json, knowledge_json) VALUES ('pos_devops', '运维部署', 'ops', '负责部署与监控，使用 Docker 与 Kubernetes', '[]', '[]', '[]')",
  ).run();
  void frontend; void backend; void devops;

  // p1 启用 前端/后端；p2 只启用 运维。
  setProjectPositionEnabled(db, 'p1', 'pos_front', true);
  setProjectPositionEnabled(db, 'p1', 'pos_back', true);
  setProjectPositionEnabled(db, 'p2', 'pos_devops', true);

  // 任务（供注入账统计跨项目）。
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, position_id, status) VALUES ('t1', 'p1', '甲任务', 'pos_back', 'completed')").run();
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, position_id, status) VALUES ('t2', 'p2', '乙任务', 'pos_back', 'completed')").run();
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, position_id, status) VALUES ('t3', 'p1', '丙任务', 'pos_back', 'completed')").run();

  // 经验（先建表再插行；local 候选显式 verifiedAt 控制时效）。
  insertPositionLessonCandidate(db, { positionId: 'pos_back', taskId: 'les_task_1', projectId: 'p1', content: 'API 路由必须验 JWT', source: 'retrospective', reusable: true });
  insertPositionLessonCandidate(db, { positionId: 'pos_back', taskId: 'les_task_2', projectId: 'p1', content: '数据库慢查询先看执行计划', source: 'retrospective', reusable: true });
  insertPositionLessonCandidate(db, { positionId: 'pos_back', taskId: 'les_task_3', projectId: 'p1', content: '旧的部署脚本用 rsync 同步', source: 'retrospective', reusable: true, verifiedAt: '2026-01-01T00:00:00.000Z' });
  insertPositionLessonCandidate(db, { positionId: 'pos_back', taskId: 'les_task_4', projectId: 'p1', content: '新接口要写 OpenAPI 注释', source: 'retrospective', reusable: true, verifiedAt: '2026-11-01T00:00:00.000Z' });
  insertPositionLessonCandidate(db, { positionId: 'pos_back', taskId: 'les_task_5', projectId: 'p1', content: '公司内网 IP 段 10.0.0.0/8', source: 'imported', reusable: true, origin: 'imported', verifiedAt: null });

  const l1 = lessonIdOf(raw, 'pos_back', 'les_task_1');
  const l2 = lessonIdOf(raw, 'pos_back', 'les_task_2');
  const l3 = lessonIdOf(raw, 'pos_back', 'les_task_3');
  const l4 = lessonIdOf(raw, 'pos_back', 'les_task_4');
  const l5 = lessonIdOf(raw, 'pos_back', 'les_task_5');
  for (const id of [l1, l2, l3, l4, l5]) decidePositionLesson(db, id, 'accepted', 'fixture', NOW);

  // L1 跨 2 个项目（t1@p1, t2@p2）；L2 只在一个项目（t1 两次不同 ref 仍同 lesson，用两任务同项目）。
  addInjection(raw, 'inj1', 't1', l1, 'completed');
  addInjection(raw, 'inj2', 't2', l1, 'completed');
  addInjection(raw, 'inj3', 't1', l2, 'completed');

  return { db, ids: { frontend: 'pos_front', backend: 'pos_back', devops: 'pos_devops', l1, l2, l3, l4, l5 } };
}

/* ── A「单」 ─────────────────────────────────────────────────────────────── */

function sectionA(): void {
  console.log('\n【A】任务→岗位建议');
  const { db, ids } = makeFixture();

  const fe = suggestPositionsForTask(db, { projectId: 'p1', title: '开发前端 React 组件，TypeScript 编写页面' });
  ok(fe.length > 0, 'A1 命中岗给出候选');
  if (fe.length > 0) {
    eq(fe[0]!.positionId, ids.frontend, 'A2 前端任务首选前端岗');
    ok(fe[0]!.score > 0.5, 'A3 命中分高于阈值', `score=${fe[0]!.score.toFixed(3)}`);
    ok(fe[0]!.matched.length > 0 && fe[0]!.reason.includes(fe[0]!.matched[0]!), 'A4 理由点名命中词（可解释）');
  }
  ok(!fe.some((s) => s.positionId === ids.devops), 'A5 未绑定本项目的岗位不出现');
  ok(!fe.some((s) => s.positionId === ids.backend), 'A6 明显不相关的岗位不硬凑');

  const be = suggestPositionsForTask(db, { projectId: 'p1', title: '实现后端的 API 路由，加 JWT 验证' });
  ok(be.length > 0 && be[0]!.positionId === ids.backend, 'A7 后端任务首选后端岗');

  eq(suggestPositionsForTask(db, { projectId: 'p1', title: '写一篇文档说明' }), [], 'A8 泛词不命中任何岗');
  eq(suggestPositionsForTask(db, { projectId: 'p1', title: '   ' }), [], 'A9 空文本不推荐（没算出来≠不相关）');
  eq(suggestPositionsForTask(db, { projectId: '', title: '开发 React 组件' }), [], 'A10 无项目不推荐');

  // 停用岗位撤下：停用前端后，同一任务不再命中它。
  db.prepare("UPDATE wa_positions SET enabled = 0 WHERE id = 'pos_front'").run();
  const feOff = suggestPositionsForTask(db, { projectId: 'p1', title: '开发前端 React 组件，TypeScript 编写页面' });
  ok(!feOff.some((s) => s.positionId === ids.frontend), 'A11 停用岗位不参与推荐（反证）');
}

/* ── B「接」 ─────────────────────────────────────────────────────────────── */

const readSrc = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

function sectionB(): void {
  console.log('\n【B】建单接线（源码即真源）');
  const ipc = readSrc('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
  ok(ipc.includes('suggestPositionsForTask(db, { projectId, title: String(title'), 'B1 task:create 调用建议派生');
  ok(ipc.includes('task.positionSuggestion = positionSuggestion'), 'B2 建单回执附建议');
  ok(ipc.includes('mergeTaskContext(db, id, { position_suggested: positionSuggestion })'), 'B3 建议落 context_json（读改写）');
  // zx_20261202_5 S6：INSERT 增契约三列（wantedPositionId 之后、context_json 之前）——
  //   按更强的新形状钉：既有指派仍在写，且三列确实在同一句 INSERT 上。
  ok(ipc.includes('wantedPositionId,') && ipc.includes('deadline_at, permission_scope, deliverable_format, context_json'),
    'B4 既有指派路径不变（INSERT 仍写 wantedPositionId，并新增契约三列）');
  // 反证：建议块代码里不出现写 position_id / UPDATE wa_tasks（注释先剥）。
  const s0 = ipc.indexOf('let positionSuggestion');
  const s1 = ipc.indexOf('let attachmentsImported', s0);
  const block = s0 >= 0 && s1 > s0 ? stripKeepingLines(ipc.slice(s0, s1)).join('\n') : '';
  ok(block.length > 0, 'B5 已取出建议块（切片非空）');
  ok(!/position_id/.test(block) && !/UPDATE\s+wa_tasks/i.test(block), 'B6 建议块不写 position_id（只读）');

  const ctl = readSrc('apps/worker-ant-desktop/src/main/core/tools/control.ts');
  // zx_20261202_5 S1：标题先经 cleanTaskTitle 归一，建议派生改用 `title` 变量（更强：仍调同一真源）。
  ok(ctl.includes('suggestPositionsForTask(db, { projectId, title, description: args.description }'), 'B7 create_task 调用建议派生');
  ok(ctl.includes('position_suggested: suggestedPosition'), 'B8 create_task 落建议键');
  ok(ctl.includes('...(suggestedPosition ? { suggestedPosition } : {})'), 'B9 create_task 回执附建议');

  const pipc = readSrc('apps/worker-ant-desktop/src/main/ipc/positions.ipc.ts');
  ok(pipc.includes("ipcMain.handle('positions:suggest'") && pipc.includes('suggestPositionsForTask(db, {'), 'B10 positions:suggest 注册并调真源');
}

/* ── C「积」 ─────────────────────────────────────────────────────────────── */

function sectionC(): void {
  console.log('\n【C】经验生命周期建议');
  const { db, ids } = makeFixture();

  const rows = listPositionLessons(db, ids.backend, { now: NOW });
  const byId = new Map(rows.map((r) => [r.id, r]));

  const l1 = byId.get(ids.l1)!;
  ok(l1.crossProjectCount === 2, 'C1 跨项目数如实取注入账', `cross=${l1.crossProjectCount}`);
  ok(l1.injectedCount < 3, 'C2 该经验注入次数未达旧门槛', `injected=${l1.injectedCount}`);
  ok(l1.promoteSuggested, 'C3 跨 ≥N 项目即建议晋升（新路径）');

  const l2 = byId.get(ids.l2)!;
  ok(l2.crossProjectCount === 1 && l2.injectedCount < 3, 'C4 单项目少量注入', `cross=${l2.crossProjectCount} injected=${l2.injectedCount}`);
  ok(!l2.promoteSuggested, 'C5 单项目且未达注入门槛 ⇒ 不建议晋升（反证）');

  const l3 = byId.get(ids.l3)!;
  ok(l3.freshness === 'stale', 'C6 久未用且未验证 ⇒ stale', `freshness=${l3.freshness}`);
  ok(l3.crossProjectCount === 0 && l3.retireSuggested === true, 'C7 stale 且从未跨项目 ⇒ 建议退休');
  ok(!l3.promoteSuggested, 'C8 建议退休同时不建议晋升');

  const l4 = byId.get(ids.l4)!;
  ok(l4.freshness === 'fresh' && !l4.retireSuggested, 'C9 新鲜经验不建议退休（反证）');

  const l5 = byId.get(ids.l5)!;
  ok(l5.needsVerify === true, 'C10 未在本机验证（verified_at 空）⇒ 待复验');
  ok(!l5.promoteSuggested && !l5.retireSuggested, 'C11 待复验不冒充晋升/退休');

  // 只读：读完前后行逐字节不变。
  const before = JSON.stringify(db.prepare('SELECT * FROM wa_position_lessons ORDER BY id').all());
  listPositionLessons(db, ids.backend, { now: NOW });
  positionProfile(db, ids.backend, { now: NOW });
  const after = JSON.stringify(db.prepare('SELECT * FROM wa_position_lessons ORDER BY id').all());
  ok(after === before, 'C12 建议派生只读（不写经验行）');
}

/* ── D「时」 ─────────────────────────────────────────────────────────────── */

function sectionD(): void {
  console.log('\n【D】时效边界');
  const day = 86_400_000;
  const at = (daysAgo: number) => new Date(Date.parse(NOW) - daysAgo * day).toISOString();
  eq(lessonFreshness({ verifiedAt: at(89) }, null, NOW), 'fresh', 'D1 89 天 ⇒ fresh');
  eq(lessonFreshness({ verifiedAt: at(90) }, null, NOW), 'aging', 'D2 90 天 ⇒ aging');
  eq(lessonFreshness({ verifiedAt: at(179) }, null, NOW), 'aging', 'D3 179 天 ⇒ aging');
  eq(lessonFreshness({ verifiedAt: at(180) }, null, NOW), 'stale', 'D4 180 天 ⇒ stale');
  eq(lessonFreshness({ verifiedAt: '' }, null, NOW), 'unverified', 'D5 空验证时刻 ⇒ unverified');
  eq(lessonFreshness({ verifiedAt: at(300) }, at(10), NOW), 'fresh', 'D6 最近完成注入可刷新证据（max 口径）');
}

/* ── E「像」 ─────────────────────────────────────────────────────────────── */

function sectionE(): void {
  console.log('\n【E】画像与看板计数');
  const { db, ids } = makeFixture();

  const p = positionProfile(db, ids.backend, { now: NOW })!;
  ok(!!p, 'E1 画像可读');
  eq(p.lessons.promoteSuggested, 1, 'E2 建议晋升计数=1');
  eq(p.lessons.retireSuggested, 1, 'E3 建议退休计数=1');
  eq(p.lessons.needsVerify, 1, 'E4 待复验计数=1');

  const board = listProjectPositionBoard(db, 'p1');
  const back = board.find((r) => r.id === ids.backend)!;
  ok(!!back, 'E5 项目岗位卡含后端岗');
  eq(back.usedLessons, 2, 'E6 本项目实际用上 2 条不同经验（L1/L2）');

  // 注入账不可读 ⇒ 如实 available=false，不把"读不到"写成 0。
  const bare = makeDb();
  bare.exec('DROP TABLE wa_context_injections');
  bare.prepare("INSERT INTO wa_positions (id, name, category) VALUES ('px', '裸岗', 'dev')").run();
  const bareP = positionProfile(bare as unknown as PositionDb, 'px', { now: NOW })!;
  eq(bareP.injections.available, false, 'E7 注入账不可读 ⇒ available=false');
}

/* ── F「线」 ─────────────────────────────────────────────────────────────── */

function sectionF(): void {
  console.log('\n【F】开关与接线在册');
  const sb = readSrc('apps/worker-ant-desktop/src/main/core/settings-bool.ts');
  ok(sb.includes("'position.suggest_on'"), 'F1 开关在 BOOL_SETTING_KEYS（判据白名单）');
  const sp = readSettingsSource(root);
  ok(/['"]position\.suggest_on['"]\s*:\s*['"][^'"]+['"]/.test(sp), 'F2 设置页有中文名（承诺开关点得到）');
  const jobs = readSrc('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
  ok(!jobs.includes('position-lifecycle-scan'), 'F3 未新增岗位周期作业（只读派生，无后台改写）');
  // 词表第二落点：renderer 侧也真的消费了这些字段（不做"只加字段没人显示"的假落地）。
  const pp = readSrc('apps/worker-ant-desktop/renderer/src/pages/PositionsPage.tsx');
  ok(pp.includes('LESSON_FRESHNESS_LABEL') && pp.includes('l.retireSuggested') && pp.includes('l.needsVerify'), 'F4 岗位页展示时效与逐条建议');
  ok(pp.includes('profile.lessons.promoteSuggested') && pp.includes('profile.lessons.retireSuggested'), 'F5 岗位页展示建议计数');
  const card = readSrc('apps/worker-ant-desktop/renderer/src/components/ProjectPositionsCard.tsx');
  ok(card.includes('r.usedLessons'), 'F6 项目岗位卡显示本项目用上经验数');
  const td = readSrc('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
  ok(td.includes('positionsApi.suggest(') && td.includes('setPickedPositionId'), 'F7 建单页请求并展示建议');
  ok(td.includes('pickedPositionId ? true : undefined'), 'F8 采纳建议按显式指派建单');
  const ipcw = readSrc('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
  ok(ipcw.includes("positions:suggest") && ipcw.includes('PositionSuggestion'), 'F9 renderer IPC 包装在册');
}

/* ── G「钉」 ─────────────────────────────────────────────────────────────── */

function sectionG(): void {
  console.log('\n【G】build 轮次与方案/脚本在册');
  const distDir = path.join(root, 'apps/worker-ant-desktop/dist');
  checkBuildPins(ok, fs.existsSync(distDir) ? { distDir } : {});
}

/* ── main ───────────────────────────────────────────────────────────────── */

function main(): void {
  console.log(`\n=== ${SELF} 受控复跑开始 ===`);
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionF();
  sectionG();
  console.log(`\n=== ${SELF} 受控复跑结束 ===`);
  console.log(`通过: ${pass}  失败: ${fail}${fail + pass === 0 ? '  （0 断言）' : ''}`);
  // 与全量汇总器同格式（`scripts/run-rr-all.mjs` 的 parseTally 取此形状的最后一行）。
  console.log(`结果: pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
