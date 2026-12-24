/**
 * zx_20261125_1「岗·域·屏·知·我」受控复跑。
 *
 * 分组（按方案 §5；本文件先落批1 A，其余组随批次追加）：
 *   A「配」拆解子任务按内容配岗：chooseAutoMatchPosition 四标本 + planSubtasksFromTemplate 三子任务三岗 +
 *     低置信/开关关回退 + 来源词表。
 *   G「钉」build 轮次由 checkBuildPins 派生核对（P1–P6）。
 *
 * 纪律：直引生产函数；两侧标本同试；断言文案不含失败字形；不写「只为下一轮」的字面量。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  POSITIONS_DDL,
  TASK_POSITION_SOURCES,
  TASK_POSITION_SOURCE_LABEL,
  BUILTIN_POSITION_IDS_V2,
  BUILTIN_POSITION_NAMES,
  POSITION_CATEGORY_LABEL,
  chooseAutoMatchPosition,
  seedBuiltinPositions,
  seedBuiltinPositionsV2,
  type PositionSuggestion,
} from '../apps/worker-ant-desktop/src/main/core/positions.js';
import { planSubtasksFromTemplate } from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';
import {
  MODEL_ADVISOR_SCOPES,
  filterAdvicesByScope,
  providerScopeOf,
} from '../apps/worker-ant-desktop/src/main/core/model-advisor.js';
import { decodeUserId } from '../apps/worker-ant-desktop/renderer/src/lib/current-user.js';
import { habitSuggestions, utcToShanghaiHour } from '../apps/worker-ant-desktop/src/main/core/user-habits.js';
import { positionLedger, projectLedger, userLedger } from '../apps/worker-ant-desktop/src/main/core/knowledge-ledger.js';
import { computeDiff } from '../apps/worker-ant-desktop/src/main/core/file-diff.js';
import { collectFileChangeEvents } from '../apps/worker-ant-desktop/src/main/core/file-change-log.js';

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

function suggestion(positionId: string, name: string, score: number, matched: string[] = ['a', 'b']): PositionSuggestion {
  return { positionId, name, score, matched, reason: `${name} 命中：${matched.join('、')}` };
}

function taskDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(POSITIONS_DDL);
  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      priority INTEGER NOT NULL DEFAULT 0,
      context_json TEXT NOT NULL DEFAULT '{}',
      parent_task_id TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'user',
      acceptance_criteria TEXT NOT NULL DEFAULT '',
      depends_on TEXT NOT NULL DEFAULT '',
      position_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
  `);
  return db;
}

function seedPositions(db: DatabaseSync, bind = true): void {
  const rows: Array<[string, string, string, string, string[], string[]]> = [
    ['pos_frontend', '前端工程师', '实现 React 页面与交互', 'React', ['React', '前端页面'], ['状态、错误、空态说清楚']],
    ['pos_backend', '后端工程师', '实现 Spring API 与数据库', 'API', ['Spring', 'API', '数据库'], ['输入在边界校验']],
    ['pos_qa', '测试工程师', '编写测试用例与自动化测试', '测试', ['测试用例', '自动化测试'], ['每个判据有反证标本']],
  ];
  for (const [id, name, desc, cat, skills, rules] of rows) {
    db.prepare(`INSERT INTO wa_positions (id,name,category,description,skills_json,rules_json,enabled,builtin,version)
      VALUES (?,?,?,?,?,?,1,0,1)`).run(id, name, cat, desc, JSON.stringify(skills), JSON.stringify(rules));
    if (bind) db.prepare(`INSERT INTO wa_project_positions (project_id,position_id,enabled) VALUES ('p',?,1)`).run(id);
  }
}

function addParent(db: DatabaseSync, id: string, positionId = ''): void {
  db.prepare(`INSERT INTO wa_tasks (id,project_id,title,description,status,context_json,parent_task_id,position_id)
    VALUES (?,'p','父任务','', 'executing','{}','',?)`).run(id, positionId);
}

function childRows(db: DatabaseSync, parentId: string): Array<{ position_id: string; context_json: string; title: string }> {
  return db.prepare(`SELECT position_id, context_json, title FROM wa_tasks WHERE parent_task_id = ? ORDER BY rowid ASC`).all(parentId) as never;
}

function sectionA(): void {
  console.log('\n【A】拆解子任务按内容配岗');

  eq(chooseAutoMatchPosition([]), null, 'A1 空候选 => null');
  ok(chooseAutoMatchPosition([suggestion('p1', 'A', 0.5), suggestion('p2', 'B', 0.2)])?.positionId === 'p1', 'A2 强 top + 边际 => 命中');
  eq(chooseAutoMatchPosition([suggestion('p1', 'A', 0.2)]), null, 'A3 低于 MIN_SCORE => null');
  eq(chooseAutoMatchPosition([suggestion('p1', 'A', 0.5), suggestion('p2', 'B', 0.45)]), null, 'A4 top/second 差 < MARGIN => null');
  eq(chooseAutoMatchPosition([suggestion('p1', 'A', 0.5, ['a'])]), null, 'A5 命中数 < MIN_HITS => null');

  const db = taskDb();
  seedPositions(db);
  addParent(db, 'parent');
  db.prepare("INSERT INTO wa_settings (key,value) VALUES ('position.auto_match_on','true') ON CONFLICT(key) DO UPDATE SET value='true'").run();
  // zx_20261127_10 DSP-1：`position.auto_apply_top` 缺省**关**（Q2 裁定：先只出建议）。
  //   本组断言测的是"高置信时确实会配岗"，故显式打开采纳开关——不是放宽，是把新两开关的现实钉住。
  db.prepare("INSERT INTO wa_settings (key,value) VALUES ('position.auto_apply_top','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  const r = planSubtasksFromTemplate(db as never, {
    parentTaskId: 'parent', projectId: 'p', depth: 0, source: 'test',
    template: [
      { title: '实现前端 React 页面', description: '用 React 实现页面交互', acceptance_criteria: '页面可用' },
      { title: '实现后端 Spring API', description: '用 Spring Boot 实现接口与数据库', acceptance_criteria: '接口可用' },
      { title: '编写测试用例', description: '为接口编写自动化测试用例', acceptance_criteria: '用例可复现' },
    ],
  });
  eq(r.created, 3, 'A6 三子任务全部落行');
  eq(r.positionMatches.length, 3, 'A7 回传三条岗位匹配');
  const rows = childRows(db, 'parent');
  eq(rows.map((x) => x.position_id), ['pos_frontend', 'pos_backend', 'pos_qa'], 'A8 三个子任务分别命中前端/后端/测试');
  const ctx = rows.map((x) => JSON.parse(x.context_json) as Record<string, unknown>);
  eq(ctx.map((c) => c.position_source), ['auto_matched', 'auto_matched', 'auto_matched'], 'A9 来源均为 auto_matched');
  ok(ctx.every((c) => {
    const m = c.position_match as { score?: number; matched?: string[] } | undefined;
    return typeof m?.score === 'number' && Array.isArray(m?.matched) && (m.matched?.length ?? 0) > 0;
  }), 'A10 每条都带 position_match 分数/命中词');

  const db2 = taskDb();
  seedPositions(db2);
  addParent(db2, 'parent2', 'pos_frontend');
  db2.prepare("INSERT INTO wa_settings (key,value) VALUES ('position.auto_match_on','true') ON CONFLICT(key) DO UPDATE SET value='true'").run();
  db2.prepare("INSERT INTO wa_settings (key,value) VALUES ('position.auto_apply_top','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  const r2 = planSubtasksFromTemplate(db2 as never, {
    parentTaskId: 'parent2', projectId: 'p', depth: 0, source: 'test',
    template: [{ title: '整理项目文档', description: '把现有说明归档', acceptance_criteria: '文档归档' }],
  });
  const row2 = childRows(db2, 'parent2')[0]!;
  eq([row2.position_id, JSON.parse(row2.context_json).position_source], ['pos_frontend', 'parent'], 'A11 低置信 => 回退父岗位（不猜）');

  const db3 = taskDb();
  seedPositions(db3);
  addParent(db3, 'parent3');
  db3.prepare("INSERT INTO wa_settings (key,value) VALUES ('position.auto_match_on','false') ON CONFLICT(key) DO UPDATE SET value='false'").run();
  planSubtasksFromTemplate(db3 as never, {
    parentTaskId: 'parent3', projectId: 'p', depth: 0, source: 'test',
    template: [{ title: '实现前端 React 页面', description: '用 React 实现页面交互', acceptance_criteria: '页面可用' }],
  });
  const row3 = childRows(db3, 'parent3')[0]!;
  eq([row3.position_id, JSON.parse(row3.context_json).position_source], ['', 'none'], 'A12 开关关 => 逐字回旧行为（不自动配岗）');

  ok((TASK_POSITION_SOURCES as readonly string[]).includes('auto_matched'), 'A13 来源词表含 auto_matched');
  eq(TASK_POSITION_SOURCE_LABEL.auto_matched, '自动匹配', 'A14 来源中文名');
  const src = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/task-decompose.ts'), 'utf-8')).join('\n');
  ok(src.includes('chooseAutoMatchPosition') && src.includes('position.auto_match_on'), 'A15 拆解落行接线在册');
}

/* ── B「谱」 ─────────────────────────────────────────────────────────────── */

function positionDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(POSITIONS_DDL);
  db.exec("CREATE TABLE IF NOT EXISTS wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '', updated_at TEXT DEFAULT (datetime('now')))");
  return db;
}
function builtinCount(db: DatabaseSync): number {
  return Number((db.prepare("SELECT COUNT(*) c FROM wa_positions WHERE builtin=1").get() as { c: number }).c);
}

function sectionB(): void {
  console.log('\n【B】内置岗位全生命周期');
  eq(BUILTIN_POSITION_IDS_V2.length, 14, 'B1 V2 新增 14 个 ID');
  eq(BUILTIN_POSITION_NAMES.length, 27, 'B2 内置岗位名共 27（13+14）');
  eq(POSITION_CATEGORY_LABEL.product, '产品', 'B3 新类别中文名 product');
  eq(POSITION_CATEGORY_LABEL.security, '安全', 'B4 新类别中文名 security');

  const db = positionDb();
  eq(seedBuiltinPositions(db as never), 13, 'B5 V1 首次播 13');
  eq(seedBuiltinPositionsV2(db as never), 14, 'B6 V2 首次播 14');
  eq(builtinCount(db), 27, 'B7 合计 27');
  eq(seedBuiltinPositionsV2(db as never), 0, 'B8 V2 重复启动不再插');
  eq(seedBuiltinPositions(db as never), 0, 'B9 V1 在 version=2 时不再重播');
  eq(builtinCount(db), 27, 'B10 重复后仍 27');

  const deleted = positionDb();
  seedBuiltinPositions(deleted as never);
  deleted.prepare("DELETE FROM wa_positions WHERE id='pos_analyst'").run();
  deleted.prepare("UPDATE wa_settings SET value='1' WHERE key='positions_seed_version'").run();
  eq(seedBuiltinPositionsV2(deleted as never), 14, 'B11 只插 V2 14 个');
  eq(builtinCount(deleted), 26, 'B12 删掉的 V1 未被复活（13-1+14）');
  eq(Number((deleted.prepare("SELECT COUNT(*) c FROM wa_positions WHERE id='pos_analyst'").get() as { c: number }).c), 0, 'B13 pos_analyst 仍不在');

  const deletedV2 = positionDb();
  seedBuiltinPositions(deletedV2 as never);
  seedBuiltinPositionsV2(deletedV2 as never);
  deletedV2.prepare("DELETE FROM wa_positions WHERE id='pos_product'").run();
  eq(seedBuiltinPositionsV2(deletedV2 as never), 0, 'B14 V2 已播后删掉不复活');

  const collide = positionDb();
  collide.prepare("INSERT INTO wa_positions (id,name,category,description,skills_json,rules_json,enabled,builtin,version) VALUES ('custom1','产品经理','custom','','[]','[]',1,0,1)").run();
  seedBuiltinPositions(collide as never);
  seedBuiltinPositionsV2(collide as never);
  eq(Number((collide.prepare("SELECT COUNT(*) c FROM wa_positions WHERE id='pos_product'").get() as { c: number }).c), 0, 'B15 同名自定义岗不被内置覆盖（OR IGNORE）');

  const dbSrc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/database.ts'), 'utf-8')).join('\n');
  ok(dbSrc.includes('seedBuiltinPositionsV2'), 'B16 启动接线含 V2');
  const proj = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/ProjectDetailPage.tsx'), 'utf-8')).join('\n');
  ok(proj.includes('绑定全部内置岗位'), 'B17 项目岗位卡有一键绑定按钮');
  const posPage = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/PositionsPage.tsx'), 'utf-8')).join('\n');
  ok(posPage.includes('POSITION_CATEGORY_LABEL'), 'B18 岗位页类别走中文名真源');
}

/* ── C「屏」 ─────────────────────────────────────────────────────────────── */

function sectionC(): void {
  console.log('\n【C】产出物预览全屏');
  const src = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/DeliverablesPage.tsx'), 'utf-8')).join('\n');
  ok(src.includes('previewFull'), 'C1 存在 previewFull 状态');
  ok(src.includes('title="全屏预览"') && src.includes('Maximize2'), 'C2 全屏按钮挂 Maximize2');
  ok(src.includes('title="退出全屏"') && src.includes('Minimize2'), 'C3 退出全屏按钮挂 Minimize2');
  ok(src.includes("e.key !== 'Escape'") && src.includes('setPreviewFull(false)') && src.includes('setPreview(null)'), 'C4 Esc 分层退出');
  ok(src.includes('w-screen h-screen max-w-none max-h-screen rounded-none'), 'C5 全屏容器类');
  ok(src.includes('closePreview') && src.includes('setPreviewFull(false)'), 'C6 关闭/切换重置全屏');
  ok(src.includes('max-w-6xl mx-auto'), 'C7 全屏 Markdown 限宽');
  ok(src.includes('z-[100]'), 'C8 预览层高于成果抽屉/顶栏/Toast（全屏不被遮挡）');
  const drawer = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/DeliverableDrawer.tsx'), 'utf-8')).join('\n');
  ok(drawer.includes('Maximize2') && drawer.includes('title="全屏预览"') && drawer.includes('w-screen max-w-none')
    && drawer.includes("e.key !== 'Escape'") && drawer.includes('setFull(false)') && drawer.includes('z-[91]'),
    'C9 共用成果抽屉（项目详情/成果页抽屉）也支持全屏/Esc/还原');
  // zx_20261128_1 片 4：文件变更条目已搬到 components/task/FileChangeItem.tsx —— 判据按两处合计。
  const task = (stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'), 'utf-8')).join('\n')
    + '\n' + stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/FileChangeItem.tsx'), 'utf-8')).join('\n'));
  ok(task.includes('delivPreviewFull') && task.includes('title="全屏预览"') && task.includes('w-screen h-screen max-w-none max-h-screen rounded-none')
    && task.includes("e.key !== 'Escape'") && task.includes('z-[100]'),
    'C10 任务详情就地预览支持全屏/Esc/还原');
  ok(src.includes('<Portal>') && task.includes('<Portal>') && drawer.includes('<Portal>'),
    'C11 三处浮层挂 Portal 到 body（脱离内容容器的 stacking/overflow）');
  ok(task.includes('title="全屏查看"') && task.includes('setFull(true)') && task.includes('max-h-none') && task.includes('退出全屏'), 'C12 文件变更条目支持全屏正文/diff');
}

/* ── D「域」 ─────────────────────────────────────────────────────────────── */

function sectionD(): void {
  console.log('\n【D】模型建议范围与折叠');
  eq([...MODEL_ADVISOR_SCOPES], ['all', 'cn', 'global', 'local'], 'D1 范围词表');
  eq(providerScopeOf('deepseek'), 'cn', 'D2 deepseek => cn');
  eq(providerScopeOf('openai'), 'global', 'D3 openai => global');
  eq(providerScopeOf('ollama'), 'local', 'D4 ollama => local');
  eq(providerScopeOf('unknown-x'), 'unknown', 'D5 未知 => unknown');
  eq(providerScopeOf('deepseek', [{ id: 'deepseek', scope: 'global' }]), 'global', 'D6 catalog 显式 scope 优先');

  const items = [
    { provider_id: 'deepseek', provider_scope: 'cn' },
    { provider_id: 'openai', provider_scope: 'global' },
    { provider_id: 'ollama', provider_scope: 'local' },
    { provider_id: 'x', provider_scope: 'unknown' },
    { provider_id: '', provider_scope: 'unknown' },
  ] as never;
  eq((filterAdvicesByScope(items, 'all') as Array<{ provider_id: string }>).length, 5, 'D7 all 全留');
  eq((filterAdvicesByScope(items, 'cn') as Array<{ provider_id: string }>).map((x) => x.provider_id), ['deepseek', ''], 'D8 cn 只留 cn + 系统 info');
  eq((filterAdvicesByScope(items, 'global') as Array<{ provider_id: string }>).map((x) => x.provider_id), ['openai', ''], 'D9 global 留 global + 系统 info');
  eq((filterAdvicesByScope(items, 'local') as Array<{ provider_id: string }>).map((x) => x.provider_id), ['ollama', ''], 'D10 local 留 local + 系统 info');

  const page = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/ModelsPage.tsx'), 'utf-8')).join('\n');
  ok(page.includes('useState(false)') && page.includes('advisorOpen'), 'D11 建议默认折叠');
  ok(page.includes("label: '中国'") && page.includes("label: '全球'") && page.includes("label: '本地'"), 'D12 三个范围页签');
  ok(page.includes('model.advisor_scope'), 'D13 范围写 DB');
  const json = JSON.parse(fs.readFileSync(path.join(root, 'apps/ans-server/src/data/recommended-models.json'), 'utf-8')) as { providers?: Array<{ id?: string; scope?: string }> };
  const scopeOf = (id: string): string | undefined => json.providers?.find((p) => p.id === id)?.scope;
  eq([scopeOf('deepseek'), scopeOf('openai')], ['cn', 'global'], 'D14 catalog provider scope 在册（ollama 目录未列，走 D4 内置映射）');
  const adv = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/model-advisor.ts'), 'utf-8')).join('\n');
  ok(adv.includes('provider_scope') && adv.includes('filterAdvicesByScope'), 'D15 main 范围字段/过滤在册');
  const route = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/ans-server/src/routes/models.ts'), 'utf-8')).join('\n');
  ok(route.includes('providers: config.providers.map'), 'D16 ANS /recommended 下发 providers/scope（目录显式优先真正生效）');
}

/* ── E「我」 ─────────────────────────────────────────────────────────────── */

function tokenOf(payload: Record<string, unknown>): string {
  return `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
}

function sectionE(): void {
  console.log('\n【E】用户偏好找回');
  eq(decodeUserId(tokenOf({ sub: 'u-1' })), 'u-1', 'E1 sub 优先');
  eq(decodeUserId(tokenOf({ id: 2 })), '2', 'E2 id 数字转字符串');
  eq(decodeUserId(tokenOf({ email: 'x@y' })), null, 'E3 无 sub/id => null');
  eq(decodeUserId('bad'), null, 'E4 坏 token => null');
  const pref = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/PreferencesPage.tsx'), 'utf-8')).join('\n');
  const wizard = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/PreferencesWizardPage.tsx'), 'utf-8')).join('\n');
  ok(pref.includes('currentUserId') && !pref.includes("'default'"), 'E5 偏好页走 currentUserId，无 default 回退');
  ok(wizard.includes('currentUserId') && !wizard.includes("'default'"), 'E6 向导走 currentUserId，无 default 回退');
  const ipc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts'), 'utf-8')).join('\n');
  ok(ipc.includes('knowledge:ledger') && ipc.includes('preferences:habits'), 'E7 新只读 IPC 在册');
  const mainFiles = fs.readdirSync(path.join(root, 'apps/worker-ant-desktop/src/main'), { recursive: true, encoding: 'utf-8' })
    .filter((f) => f.endsWith('.ts'));
  const authMeHandlers = mainFiles.reduce((n, f) => {
    const body = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main', f), 'utf-8')).join('\n');
    return n + (body.match(/ipcMain\.handle\('auth:me'/g) ?? []).length;
  }, 0);
  eq(authMeHandlers, 1, 'E8 auth:me 全 main 只注册一处（重复会抛 second handler，GUI 启动实测）');
}

/* ── F「知」 ─────────────────────────────────────────────────────────────── */

function sectionF(): void {
  console.log('\n【F】知识总账与习惯');
  eq(utcToShanghaiHour('2026-11-25 16:00:00'), 0, 'F1 UTC 16:00 => 本地次日 00:00');
  eq(utcToShanghaiHour('2026-11-25T15:59:00Z'), 23, 'F2 UTC 15:59 => 本地 23:00');
  eq(utcToShanghaiHour('bad'), null, 'F3 坏时刻 => null');
  eq(utcToShanghaiHour('2026-11-25T16:00:00+08:00'), 16, 'F4 带时区串不被重复加 8h');

  const empty = new DatabaseSync(':memory:');
  const p = projectLedger(empty as never, 'p');
  ok(p.items.every((i) => i.available === false), 'F5 空库项目台账全部 available=false（不补 0）');
  const pos = positionLedger(empty as never, 'x');
  ok(pos.items.every((i) => i.available === false), 'F6 空库岗位台账全部 available=false');
  const u = userLedger(empty as never, 'u');
  ok(u.items.every((i) => i.available === false), 'F7 空库用户台账全部 available=false');
  eq(habitSuggestions(empty as never, 'u'), [], 'F8 空库无习惯建议');
  empty.close();

  const posLedgerDb = new DatabaseSync(':memory:');
  posLedgerDb.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, owner_id TEXT, context_json TEXT DEFAULT '{}');
    CREATE TABLE wa_project_knowledge (id TEXT PRIMARY KEY, project_id TEXT, section TEXT, content TEXT, source_ref TEXT, updated_at TEXT);
    CREATE TABLE wa_memories (id TEXT PRIMARY KEY, user_id TEXT, project_id TEXT, memory_type TEXT, content TEXT, updated_at TEXT, created_at TEXT, deleted_at TEXT);
  `);
  posLedgerDb.prepare("INSERT INTO wa_projects (id,owner_id) VALUES ('p','u')").run();
  posLedgerDb.prepare("INSERT INTO wa_project_knowledge (id,project_id,section,content,source_ref,updated_at) VALUES ('k1','p','domain','x','r','2026-11-25 01:00:00')").run();
  posLedgerDb.prepare("INSERT INTO wa_project_knowledge (id,project_id,section,content,source_ref,updated_at) VALUES ('k2','p','domain','y','r','2026-11-25 02:00:00')").run();
  posLedgerDb.prepare("INSERT INTO wa_memories (id,user_id,project_id,memory_type,content,updated_at,created_at) VALUES ('m1','u',NULL,'semantic','pref1','2026-11-25 01:00:00','2026-11-25 01:00:00')").run();
  posLedgerDb.prepare("INSERT INTO wa_memories (id,user_id,project_id,memory_type,content,updated_at,created_at) VALUES ('m2','u',NULL,'semantic','pref2','2026-11-25 02:00:00','2026-11-25 02:00:00')").run();
  const pl = projectLedger(posLedgerDb as never, 'p');
  const kn = pl.items.find((i) => i.key === 'knowledge');
  ok(kn?.available === true && kn.count === 2 && kn.latestAt === '2026-11-25 02:00:00', 'F9 项目知识计数/最近时刻');
  ok(pl.items.find((i) => i.key === 'brief')?.available === false, 'F10 缺表 => available=false（不补 0）');
  const ul = userLedger(posLedgerDb as never, 'u');
  const prefItem = ul.items.find((i) => i.key === 'preferences');
  ok(prefItem?.available === true && prefItem.count === 2, 'F11 用户偏好计数 2');
  posLedgerDb.close();

  const habitDb = new DatabaseSync(':memory:');
  habitDb.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, owner_id TEXT, context_json TEXT DEFAULT '{}');
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT, context_json TEXT DEFAULT '{}', created_at TEXT, updated_at TEXT);
  `);
  habitDb.prepare("INSERT INTO wa_projects (id,owner_id,context_json) VALUES ('p','u',?)").run(JSON.stringify({ tool_usage: { 'bash:code': { toolName: 'bash', successCount: 8, failCount: 0 } } }));
  for (let i = 0; i < 10; i++) {
    habitDb.prepare("INSERT INTO wa_tasks (id,project_id,context_json,created_at,updated_at) VALUES (?,?,?,?,?)")
      .run(`t${i}`, 'p', JSON.stringify({ last_model: i < 7 ? 'deepseek-v4-flash' : 'openai-x', archetype: i < 6 ? 'code' : 'document' }), '2026-11-25 01:30:00', '2026-11-25 01:30:00');
  }
  const hs = habitSuggestions(habitDb as never, 'u');
  ok(hs.some((s) => s.kind === 'model' && s.value === 'deepseek-v4-flash' && s.evidence.includes('10')), 'F12 模型习惯 top1 + 证据');
  ok(hs.some((s) => s.kind === 'active_hours' && s.value.includes('09:00')), 'F13 时段习惯 09:00（UTC 01:30）');
  ok(hs.some((s) => s.kind === 'tools' && s.value === 'bash'), 'F14 工具习惯');
  ok(hs.some((s) => s.kind === 'archetype' && s.value.length > 0), 'F15 形态习惯');
  eq(Number((habitDb.prepare('SELECT COUNT(*) c FROM wa_tasks').get() as { c: number }).c), 10, 'F16 习惯只读，任务行不变');
  habitDb.close();
}

/* ── H「diff」 ───────────────────────────────────────────────────────────── */

function sectionH(): void {
  console.log('\n【H】文件变更 diff 不丢大文件改动');
  const before = Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`).join('\n');
  const after = before.replace('line 700', 'line 700 changed');
  const d = computeDiff(before, after);
  ok(d.hunks.length > 0 && d.additions === 1 && d.deletions === 1, 'H1 第 700 行改动在 400 行后仍产 diff');
  ok(d.hunks[0]?.oldStart >= 690 && d.hunks[0]?.oldStart <= 705, 'H2 hunk 行号带窗口偏移（不是从 1 起）');
  ok(d.hunks[0]?.lines.some((l) => l.type === 'add' && l.content === 'line 700 changed'), 'H3 新增行内容原样');
  eq(d.truncated, false, 'H4 大文件小改动不误标截断');
  const same = computeDiff(before, before);
  eq([same.hunks.length, same.additions, same.deletions], [0, 0, 0], 'H5 大文件无改动 ⇒ 空 diff（不编造）');
  const tail = computeDiff(before, before + '\nline 1001');
  ok(tail.hunks.length === 1 && tail.additions === 1 && tail.deletions === 0, 'H6 末尾追加仍可见');
  const small = computeDiff('a\nb\nc', 'a\nB\nc');
  ok(small.hunks.length === 1 && small.additions === 1 && small.deletions === 1, 'H7 小文件 diff 不受影响');

  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY, event_type TEXT, aggregate_type TEXT, aggregate_id TEXT, payload TEXT, occurred_at TEXT);
    CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, file_path TEXT, updated_at TEXT);
  `);
  db.prepare("INSERT INTO wa_deliverables(id,file_path,updated_at) VALUES('d1','/w/plan.md','2026-11-25 00:00:00')").run();
  db.prepare("INSERT INTO wa_event_log(event_type,aggregate_type,aggregate_id,payload,occurred_at) VALUES('file.edited','task','t1',?,'2026-11-25 00:00:01')").run(JSON.stringify({ filePath: '/w/plan.md', action: 'edited', hunks: [], truncated: true }));
  const fc = collectFileChangeEvents(db as never, 't1');
  eq(fc.items[0]?.deliverableId, 'd1', 'H8 旧事件按路径补成果 id（可直达内容/版本）');
  db.close();
  const taskSrc = (stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'), 'utf-8')).join('\n')
    + '\n' + stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/FileChangeItem.tsx'), 'utf-8')).join('\n'));
  ok(taskSrc.includes('查看成果') && taskSrc.includes('截断区外') && taskSrc.includes('deliverableId'), 'H9 详情页为空 diff 显示成因并提供成果入口');
  const writeSrc = stripKeepingLines(fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tools/write.ts'), 'utf-8')).join('\n');
  ok(writeSrc.includes('deliverableId: editedDeliverableId'), 'H10 edit_file 事件携带成果 id');
}

/* ── G「钉」 ─────────────────────────────────────────────────────────────── */

function sectionG(): void {
  console.log('\n【G】build 轮次与方案/脚本在册');
  const distDir = path.join(root, 'apps/worker-ant-desktop/dist');
  checkBuildPins(ok, fs.existsSync(distDir) ? { distDir } : {});
}

function main(): void {
  console.log(`\n=== ${SELF} 受控复跑开始 ===`);
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionF();
  sectionH();
  sectionG();
  console.log(`\n=== ${SELF} 受控复跑结束 ===`);
  console.log(`通过: ${pass}  失败: ${fail}${fail + pass === 0 ? '  （0 断言）' : ''}`);
  console.log(`结果: pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
