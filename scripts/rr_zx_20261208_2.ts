/**
 * zx_20261208_2「界·口」受控回归：任务权限边界（预填判据 / 可改口 / 卡点指引）。
 *
 * 判据分组：
 *   A「填」预填：长描述里的叙述性「只读」不再压掉验收标准的「不动代码」；真只读两标本仍认。
 *   B「口」权限变更：改值 / 同值不写 / 终态拒改 / 清除 / 不存在——真写口直接跑内存库。
 *   C「线」接线：task:update / 详情页编辑器 / 列表编辑弹窗 / 写口 hint 一处不落。
 *   D「钉」build pins（从真源派生，不写字面量）。
 *
 * 纪律：
 *   - 轮次钉由 checkBuildPins 派生，不写「只为下一轮」的字面量；
 *   - 断言文案禁含失败字形（`pnpm rr:all` 汇总器按字形计数）；
 *   - 夹具按生产初始化顺序搭：先 DDL 再插数据行；
 *   - 计数器类断言有「值从 0 变 1」的正面断言（B1/B4）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  parseTaskScope,
  suggestPermissionScope,
  suggestPermissionScopeFromFields,
} from '../apps/worker-ant-desktop/src/main/core/task-scope.js';
import { applyTaskScopeChange } from '../apps/worker-ant-desktop/src/main/core/task-scope-change.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const SELF = path.basename(__filename).replace(/\.ts$/, '');

/* ── A「填」预填判据 ─────────────────────────────────────────────────────── */

function sectionA(): void {
  console.log('\n【A】预填：叙述性「只读」不再当权限边界');
  // 与本任务同形：长描述里只读扫描/只读查询是执行叙述；验收标准才是边界。
  const narrative = [
    '一、理论支撑与参考框架',
    '工蚁系统优化升级需融合以下多元思想与理论，作为功能设计的底层逻辑。'.repeat(6),
    '在项目研发场景中只读扫描仓库，结合语义/程序记忆与知识图谱识别技术栈、依赖与风险。',
    '执行前做权限检查：只读查询、草稿生成可自动；付款、申报、外发必须确认。',
    '其余要求见交付说明。'.repeat(6),
  ].join('\n');
  const acceptance = '1、只出规划方案，不动代码，不动手实施；\n2、规划方案中需要有里程碑节点，里程碑名称需要使用 S 开头后面带数字；';

  ok(narrative.length > 120, 'A1 夹具是真长描述（>120 字）', `实测 ${narrative.length}`);
  eq(suggestPermissionScope(narrative), '', 'A2 长描述里的「只读扫描/只读查询」不触发预填');
  eq(suggestPermissionScope(`${narrative} ${acceptance}`), '仅方案', 'A3 旧「拼成一串」口径也不再被叙述性只读压掉');
  eq(suggestPermissionScopeFromFields({ description: narrative, acceptance }), '仅方案', 'A4 字段分权：验收标准优先 ⇒ 仅方案');

  eq(suggestPermissionScope('这是只读分析，请勿修改任何文件'), '仅读', 'A5 真只读（同句含勿修改）仍 ⇒ 仅读');
  eq(suggestPermissionScope('只读核查报告'), '仅读', 'A6 短文本本身就是边界声明 ⇒ 仅读');
  const readOnlyLong = '本任务只读，不修改任何文件。' + '补充说明与背景材料。'.repeat(30);
  ok(readOnlyLong.length > 120, 'A7 真只读长文本 >120 字', `实测 ${readOnlyLong.length}`);
  eq(suggestPermissionScope(readOnlyLong), '仅读', 'A8 长文本同句含「不修改」仍 ⇒ 仅读');

  eq(suggestPermissionScope('只出方案，不动代码'), '仅方案', 'A9 只出方案 ⇒ 仅方案');
  eq(suggestPermissionScope('实现登录功能并补测试'), '', 'A10 无关键词 ⇒ 不预填');
  eq(suggestPermissionScopeFromFields({ description: '', acceptance: '' }), '', 'A11 两字段皆空 ⇒ 不预填');
  eq(suggestPermissionScopeFromFields({ description: '这是只读分析，请勿修改任何文件', acceptance: '' }), '仅读', 'A12 只有描述时仍可判只读');

  // 既有解析入口逐字不变（防 S1 改到 checkWriteScope 的词表）。
  eq(parseTaskScope('仅读').mode, 'read-only', 'A13 parseTaskScope 仅读 ⇒ read-only');
  eq(parseTaskScope('仅方案').mode, 'plans-only', 'A14 parseTaskScope 仅方案 ⇒ plans-only');
  eq(parseTaskScope('').mode, 'unrestricted', 'A15 parseTaskScope 空 ⇒ unrestricted');
}

/* ── B「口」权限变更 ─────────────────────────────────────────────────────── */

function scopeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, status TEXT, permission_scope TEXT, updated_at TEXT);');
  db.exec("INSERT INTO wa_tasks (id, status, permission_scope, updated_at) VALUES ('t-run', 'running', '仅读', '2020-01-01 00:00:00');");
  db.exec("INSERT INTO wa_tasks (id, status, permission_scope, updated_at) VALUES ('t-done', 'completed', '仅读', '2020-01-01 00:00:00');");
  db.exec("INSERT INTO wa_tasks (id, status, permission_scope, updated_at) VALUES ('t-arch', 'archived', '仅读', '2020-01-01 00:00:00');");
  return db;
}
function rowOf(db: DatabaseSync, id: string): { permission_scope?: string | null; updated_at?: string | null } | undefined {
  return db.prepare('SELECT permission_scope, updated_at FROM wa_tasks WHERE id = ?').get(id) as
    | { permission_scope?: string | null; updated_at?: string | null }
    | undefined;
}

function sectionB(): void {
  console.log('\n【B】applyTaskScopeChange 真写口');
  const db = scopeDb();
  try {
    const before = rowOf(db, 't-run');
    eq(before?.permission_scope, '仅读', 'B1 夹具初始为仅读');
    const r1 = applyTaskScopeChange(db, 't-run', '仅方案');
    ok(r1.ok && r1.changed, 'B2 仅读 → 仅方案：ok 且 changed', JSON.stringify(r1));
    eq(r1.from, '仅读', 'B3 返回原值 from=仅读');
    eq(r1.to, '仅方案', 'B4 返回新值 to=仅方案');
    eq(rowOf(db, 't-run')?.permission_scope, '仅方案', 'B5 库内真从「仅读」变「仅方案」（0→1 正面断言）');

    const stamp = rowOf(db, 't-run')?.updated_at;
    const r2 = applyTaskScopeChange(db, 't-run', '仅方案');
    ok(r2.ok && !r2.changed, 'B6 同值：ok 但 changed=false', JSON.stringify(r2));
    eq(rowOf(db, 't-run')?.updated_at, stamp, 'B7 同值不写库（updated_at 不动）');

    const r3 = applyTaskScopeChange(db, 't-done', '可写');
    ok(!r3.ok && r3.code === 'TASK_TERMINAL', 'B8 completed 拒改（TASK_TERMINAL）', JSON.stringify(r3));
    eq(rowOf(db, 't-done')?.permission_scope, '仅读', 'B9 completed 的值原样不动');

    const r4 = applyTaskScopeChange(db, 't-arch', '');
    ok(!r4.ok && r4.code === 'TASK_TERMINAL', 'B10 archived 拒改（TASK_TERMINAL）', JSON.stringify(r4));

    const r5 = applyTaskScopeChange(db, 't-run', '');
    ok(r5.ok && r5.changed, 'B11 空串 = 清除（changed）', JSON.stringify(r5));
    eq(rowOf(db, 't-run')?.permission_scope ?? null, null, 'B12 清除后库内为 NULL');

    const r6 = applyTaskScopeChange(db, 'nope', '仅方案');
    ok(!r6.ok && r6.code === 'NOT_FOUND', 'B13 不存在的任务 ⇒ NOT_FOUND', JSON.stringify(r6));
    const r7 = applyTaskScopeChange(db, '  ', '仅方案');
    ok(!r7.ok && r7.code === 'NOT_FOUND', 'B14 空 id ⇒ NOT_FOUND', JSON.stringify(r7));
  } finally {
    db.close();
  }
}

/* ── C「线」接线 ─────────────────────────────────────────────────────────── */

function sectionC(): void {
  console.log('\n【C】接线（去注释后的代码）');
  const read = (p: string): string => stripKeepingLines(fs.readFileSync(path.join(ROOT, p), 'utf-8')).join('\n');
  const ipc = read(`${A}/src/main/ipc/project.ipc.ts`);
  const libIpc = read(`${A}/renderer/src/lib/ipc.ts`);
  const detail = read(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  const tasksPage = read(`${A}/renderer/src/pages/TasksPage.tsx`);
  const editor = read(`${A}/renderer/src/components/task/TaskScopeEditor.tsx`);
  const prefill = read(`${A}/renderer/src/hooks/useScopePrefill.ts`);
  const write = read(`${A}/src/main/core/tools/write.ts`);

  ok(/task:update'[\s\S]*?permission_scope/.test(ipc), 'C1 task:update 入参解构含 permission_scope');
  ok(ipc.includes('applyTaskScopeChange(db, id, permission_scope)'), 'C2 task:update 调 core 唯一写口');
  ok(ipc.includes("action: 'task.scope_change'"), 'C3 权限变更落审计（动作名在册）');
  ok(libIpc.includes('permission_scope?: string'), 'C4 渲染层 tasks.update 类型含 permission_scope');
  ok(ipc.includes('t.permission_scope'), 'C4b task:list 也回传 permission_scope（列表编辑弹窗显示真值）');
  ok(editor.includes('parseTaskScope(') && editor.includes('permission_scope'), 'C5 编辑器用 core 词表判当前值（不手抄正则）');
  ok(detail.includes('<TaskScopeEditor'), 'C6 任务详情页已挂载权限编辑器');
  ok(tasksPage.includes('permissionScope') && tasksPage.includes('权限边界'), 'C7 任务列表编辑弹窗有权限边界字段');
  ok(prefill.includes('suggestPermissionScopeFromFields('), 'C8 建单预填走字段分权函数');
  const hintCount = (write.match(/hint: TASK_SCOPE_HINT/g) ?? []).length;
  eq(hintCount, 2, 'C9 write_file / edit_file 两处 scope 拒绝都带 hint');
  ok(!write.includes("deny_kind: 'scope' }}"), 'C10 旧的无 hint 载荷已不再出现');
}

/* ── D「钉」build pins ──────────────────────────────────────────────────── */

function sectionD(): void {
  console.log('\n【D】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, A, 'dist') });
}

/* ── main ───────────────────────────────────────────────────────────────── */

function main(): void {
  console.log(`\n=== ${SELF} 受控复跑开始 ===`);
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  console.log(`\n══════ 结果：${pass} 通过 / ${fail} 失败 ══════`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
