/**
 * zx_20261204_9 S8「界」受控复跑：任务级写作用域（显式 `permission_scope` 才拒，shell 先影子）。
 *
 * 分组：
 *   A「析」`parseTaskScope` 四态（空/仅读/仅方案/不认识）——每态两只标本。
 *   B「判」`checkWriteScope`：unrestricted 全放行；read-only 全拒；plans-only 只放行 plans/**（含 `plans/../src` 反证）。
 *   C「形」`isWriteShapedCommand`：rm/git commit/pnpm install 命中；ls/git status/pnpm test 不命中。
 *   D「填」`suggestPermissionScope`：仅读/仅方案两只标本 + 不预填。
 *   E「影」真 `shellTools.execute_command`：enforce=0 记 `scope_shadow` 后照常执行；enforce=1 拒且不执行；只读命令零影响。
 *   F「线」静态接线：ToolDeps/buildTools/write/shell/settings/renderer 三处都在册。
 *   G「写」真 `writeTools.write_file`：仅读任务写 src/ 被拒、不落盘、落 scope 证据。
 *
 * 纪律：直引生产函数/真实现；两侧标本同试；断言文案不含失败字形；不写「只为下一轮」的字面量。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  parseTaskScope,
  checkWriteScope,
  isWriteShapedCommand,
  suggestPermissionScope,
} from '../apps/worker-ant-desktop/src/main/core/task-scope.js';
import { shellTools } from '../apps/worker-ant-desktop/src/main/core/tools/shell.js';
import { writeTools } from '../apps/worker-ant-desktop/src/main/core/tools/write.js';
import { RUNTIME_EVIDENCE_DDL } from '../apps/worker-ant-desktop/src/main/core/runtime-evidence.js';
import { BACKGROUND_JOBS_DDL } from '../apps/worker-ant-desktop/src/main/core/background-jobs.js';
import { readSettingsSource } from './lib/settings-src.js';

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

/* ── A「析」parseTaskScope ─────────────────────────────────────────────────── */
function sectionA(): void {
  console.log('\n【A】parseTaskScope 四态');
  eq(parseTaskScope('').mode, 'unrestricted', 'A1 空串 ⇒ unrestricted');
  eq(parseTaskScope('   ').mode, 'unrestricted', 'A2 纯空白 ⇒ unrestricted');
  eq(parseTaskScope('随便写写，能跑就行').mode, 'unrestricted', 'A3 不认识 ⇒ unrestricted');
  eq(parseTaskScope('仅读').mode, 'read-only', 'A4 仅读 ⇒ read-only');
  eq(parseTaskScope('只读，不改文件').mode, 'read-only', 'A5 只读 ⇒ read-only');
  eq(parseTaskScope('read-only').mode, 'read-only', 'A6 read-only ⇒ read-only');
  eq(parseTaskScope('no-write mode').mode, 'read-only', 'A7 no-write ⇒ read-only');
  eq(parseTaskScope('仅方案').mode, 'plans-only', 'A8 仅方案 ⇒ plans-only');
  eq(parseTaskScope('只写方案').mode, 'plans-only', 'A9 只写方案 ⇒ plans-only');
  eq(parseTaskScope('plans-only').mode, 'plans-only', 'A10 plans-only ⇒ plans-only');
  eq(parseTaskScope('只写 plans/ 目录').mode, 'plans-only', 'A11 plans/ ⇒ plans-only');
}

/* ── B「判」checkWriteScope ────────────────────────────────────────────────── */
function sectionB(): void {
  console.log('\n【B】checkWriteScope');
  const wd = path.join(os.tmpdir(), 'wa-rr-c2-scope-wd');
  const unrestricted = parseTaskScope('');
  const readOnly = parseTaskScope('仅读');
  const plansOnly = parseTaskScope('仅方案');

  ok(checkWriteScope(unrestricted, path.join(wd, 'plans/improve/x.md'), wd).ok, 'B1 unrestricted 放行 plans/');
  ok(checkWriteScope(unrestricted, path.join(wd, 'src/main/a.ts'), wd).ok, 'B2 unrestricted 放行 src/');

  const roPlans = checkWriteScope(readOnly, path.join(wd, 'plans/improve/x.md'), wd);
  const roSrc = checkWriteScope(readOnly, path.join(wd, 'src/main/a.ts'), wd);
  ok(!roPlans.ok, 'B3 read-only 拒 plans/');
  ok(!roSrc.ok, 'B4 read-only 拒 src/');
  ok(!roPlans.ok && roSrc.ok === false && roPlans.reason.includes('仅读'), 'B5 read-only 拒绝文案点明「仅读」');

  ok(checkWriteScope(plansOnly, path.join(wd, 'plans/improve/x.md'), wd).ok, 'B6 plans-only 放行 plans/improve/x.md');
  ok(checkWriteScope(plansOnly, path.join(wd, 'plans/x.md'), wd).ok, 'B7 plans-only 放行 plans/x.md');
  const poSrc = checkWriteScope(plansOnly, path.join(wd, 'src/main/a.ts'), wd);
  ok(!poSrc.ok, 'B8 plans-only 拒 src/main/a.ts');
  ok(!poSrc.ok && poSrc.reason.includes('仅方案'), 'B9 plans-only 拒绝文案点明「仅方案」');
  ok(!checkWriteScope(plansOnly, path.join(wd, 'plans/../src/main/a.ts'), wd).ok, 'B10 plans/../src 解析后越界被拒');
  ok(!checkWriteScope(plansOnly, path.join(os.tmpdir(), 'other/plans/x.md'), wd).ok, 'B11 工作目录外的 plans/ 不冒充本任务 plans/');
}

/* ── C「形」isWriteShapedCommand ───────────────────────────────────────────── */
function sectionC(): void {
  console.log('\n【C】isWriteShapedCommand 两只标本');
  for (const cmd of [
    'rm -rf build',
    'mv a b',
    'cp a b',
    'mkdir -p plans/x',
    'touch /tmp/x',
    'chmod +x run.sh',
    'tee out.txt',
    'truncate -s 0 log',
    'sed -i "s/a/b/" f',
    'perl -pi -e "s/a/b/" f',
    'git add .',
    'git commit -m "x"',
    'git push',
    'npm install',
    'npm i',
    'pnpm install',
    'pnpm add lodash',
    'yarn add lodash',
    'echo hi && touch x',
  ]) {
    ok(isWriteShapedCommand(cmd), `C1 命中：${cmd}`);
  }
  for (const cmd of [
    'ls -la',
    'git status',
    'git log --oneline',
    'git diff HEAD',
    'pnpm test',
    'pnpm test -- --run',
    'npm test',
    'grep -rn "git commit" src',
    'cat f | grep x',
    'find . -name "*.ts" -newer x',
  ]) {
    ok(!isWriteShapedCommand(cmd), `C2 不命中：${cmd}`);
  }
}

/* ── D「填」suggestPermissionScope ─────────────────────────────────────────── */
function sectionD(): void {
  console.log('\n【D】suggestPermissionScope 预填词表');
  eq(suggestPermissionScope('这是只读分析，请勿修改任何文件'), '仅读', 'D1 仅读 ⇒ 仅读');
  eq(suggestPermissionScope('只读核查报告'), '仅读', 'D2 只读 ⇒ 仅读');
  eq(suggestPermissionScope('只出方案，不动代码'), '仅方案', 'D3 只出方案/不动代码 ⇒ 仅方案');
  eq(suggestPermissionScope('先不启动实施，给我计划'), '仅方案', 'D4 不启动实施 ⇒ 仅方案');
  eq(suggestPermissionScope('实现登录功能并补测试'), '', 'D5 无关键词 ⇒ 不预填');
  eq(suggestPermissionScope(''), '', 'D6 空串 ⇒ 不预填');
}

/* ── E「影」真 execute_command ─────────────────────────────────────────────── */
interface EvidenceRow { c: number }
function rawCount(db: DatabaseSync, taskId: string, kind: string): number {
  const row = db.prepare(
    `SELECT COUNT(*) c FROM wa_task_runtime_evidence WHERE task_id = ? AND deny_reason LIKE ?`,
  ).get(taskId, `deny_kind=${kind}%`) as EvidenceRow | undefined;
  return Number(row?.c ?? 0);
}

function shellDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);');
  db.exec(RUNTIME_EVIDENCE_DDL);
  db.exec(BACKGROUND_JOBS_DDL);
  return db;
}

function makeTools(db: DatabaseSync, dir: string, permissionScope: string | null) {
  return shellTools({
    db,
    taskId: 'rr-c2-shell',
    projectId: 'rr-c2-proj',
    workingDir: dir,
    pauseForDecision: () => '',
    commandWriteQueue: { enqueue: () => undefined },
    permissionScope,
  } as never);
}

async function sectionE(): Promise<void> {
  console.log('\n【E】shell 写作用域：影子 / 强制 / 只读零影响');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-c2-shell-'));
  const db = shellDb();
  try {
    // enforce=0（缺省）：仅读任务的写形命令先记影子、仍执行。
    const shadowTools = makeTools(db, dir, '仅读');
    const shadowFile = path.join(dir, 'probe-shadow.txt');
    const shadowRes = String(await shadowTools.execute_command.execute({ command: `touch ${shadowFile}` }));
    ok(fs.existsSync(shadowFile), 'E1 enforce=0：写形命令照常执行（文件已落盘）', shadowRes.slice(0, 80));
    ok(!shadowRes.includes('"deny_kind":"scope"'), 'E2 enforce=0：未被拒绝');
    ok(rawCount(db, 'rr-c2-shell', 'scope_shadow') === 1, 'E3 enforce=0：证据多一条 scope_shadow（0→1）', `count=${rawCount(db, 'rr-c2-shell', 'scope_shadow')}`);

    // 只读命令：受限 scope 下不记影子、不拒绝。
    const before = rawCount(db, 'rr-c2-shell', 'scope_shadow');
    const readRes = String(await shadowTools.execute_command.execute({ command: 'echo hello' }));
    ok(!readRes.includes('"deny_kind":"scope"'), 'E4 只读命令不被 scope 拒绝');
    ok(rawCount(db, 'rr-c2-shell', 'scope_shadow') === before, 'E5 只读命令不新增 scope_shadow', `count=${rawCount(db, 'rr-c2-shell', 'scope_shadow')}`);

    // enforce=1：同一条写形命令被拒、且不执行。
    db.prepare("INSERT OR REPLACE INTO wa_settings (key, value) VALUES ('engine.task_scope_enforce', 'true')").run();
    const enforcedFile = path.join(dir, 'probe-enforced.txt');
    const enforcedRes = String(await shadowTools.execute_command.execute({ command: `touch ${enforcedFile}` }));
    ok(enforcedRes.includes('"deny_kind":"scope"'), 'E6 enforce=1：写形命令被拒（deny_kind=scope）', enforcedRes.slice(0, 100));
    ok(!fs.existsSync(enforcedFile), 'E7 enforce=1：被拒命令未执行（文件不存在）');
    ok(rawCount(db, 'rr-c2-shell', 'scope') >= 1, 'E8 enforce=1：落一条 scope 拒绝证据');

    // unrestricted：即使 enforce=1 也不受影响。
    const freeTools = makeTools(db, dir, '');
    const freeFile = path.join(dir, 'probe-free.txt');
    const freeRes = String(await freeTools.execute_command.execute({ command: `touch ${freeFile}` }));
    ok(fs.existsSync(freeFile), 'E9 unrestricted 任务在 enforce=1 下照常写', freeRes.slice(0, 80));
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ── G「写」write_file 真拒绝（先于路径审批/写盘） ────────────────────────── */
async function sectionG(): Promise<void> {
  console.log('\n【G】write_file 对显式 scope 的写口拒绝');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-c2-write-'));
  const db = new DatabaseSync(':memory:');
  db.exec(RUNTIME_EVIDENCE_DDL);
  try {
    const tools = writeTools({
      db,
      taskId: 'rr-c2-write',
      projectId: 'rr-c2-proj',
      workingDir: dir,
      permissionScope: '仅读',
      logger: { debug: () => undefined, warn: () => undefined, error: () => undefined },
    } as never);
    const target = path.join(dir, 'src/main/a.ts');
    const res = String(await tools.write_file.execute({ filePath: target, content: 'x' }));
    ok(res.includes('"deny_kind":"scope"') && res.includes('仅读'), 'G1 仅读任务写 src/ 被拒（deny_kind=scope）', res.slice(0, 100));
    ok(!fs.existsSync(target), 'G2 被拒后文件未落盘');
    const row = db.prepare(
      "SELECT COUNT(*) c FROM wa_task_runtime_evidence WHERE task_id='rr-c2-write' AND deny_reason LIKE 'deny_kind=scope%'",
    ).get() as EvidenceRow | undefined;
    ok(Number(row?.c ?? 0) === 1, 'G3 落一条 scope 拒绝证据（0→1）', `count=${row?.c}`);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ── F「线」静态接线 ───────────────────────────────────────────────────────── */
function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), 'utf-8');
}
function sectionF(): void {
  console.log('\n【F】静态接线');
  const deps = read('apps/worker-ant-desktop/src/main/core/tools/deps.ts');
  const ae = read('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  const write = read('apps/worker-ant-desktop/src/main/core/tools/write.ts');
  const shell = read('apps/worker-ant-desktop/src/main/core/tools/shell.ts');
  const settings = read('apps/worker-ant-desktop/src/main/core/settings-bool.ts');
  const settingsPage = readSettingsSource(root);
  const tasksPage = read('apps/worker-ant-desktop/renderer/src/pages/TasksPage.tsx');
  const detailPage = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');

  ok(deps.includes('permissionScope'), 'F1 ToolDeps 声明 permissionScope');
  ok(ae.includes('permission_scope') && ae.includes('permissionScope'), 'F2 buildTools 读 permission_scope 并传入 deps');
  ok(write.includes('checkWriteScope') && write.includes('parseTaskScope') && write.includes("denyKind: 'scope'"), 'F3 write.ts 写口接 checkWriteScope + scope 证据');
  ok(shell.includes('isWriteShapedCommand') && shell.includes('scope_shadow') && shell.includes('engine.task_scope_enforce'), 'F4 shell.ts 接写形判定/影子/强制开关');
  ok(settings.includes("'engine.task_scope_enforce'") && settings.includes("'engine.runtime_evidence_collapse'"), 'F5 两键在 BOOL_SETTING_KEYS 白名单');
  ok(settingsPage.includes("'engine.task_scope_enforce'") && settingsPage.includes("'engine.runtime_evidence_collapse'"), 'F6 SettingsPage 两键有中文名');
  ok(settingsPage.includes('ADVANCED_DEFAULT_OFF_KEYS') && settingsPage.includes("'engine.task_scope_enforce',"), 'F7 task_scope_enforce 进缺省关显示集合');
  const prefillHook = read('apps/worker-ant-desktop/renderer/src/hooks/useScopePrefill.ts');
  ok(tasksPage.includes('useScopePrefill(') && prefillHook.includes('suggestPermissionScope'), 'F8 TasksPage 建单表单预填（共用 hook + 词表一处）');
  ok(detailPage.includes('useScopePrefill(') && prefillHook.includes('suggestPermissionScope'), 'F9 TaskDetailPage 建单表单预填（共用 hook + 词表一处）');
}

async function main(): Promise<void> {
  console.log(`\n=== ${SELF} 受控复跑开始 ===`);
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  await sectionE();
  await sectionG();
  sectionF();
  console.log(`\n=== ${SELF} 受控复跑结束 ===`);
  console.log(`通过: ${pass}  失败: ${fail}${fail + pass === 0 ? '  （0 断言）' : ''}`);
  console.log(`结果: pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
