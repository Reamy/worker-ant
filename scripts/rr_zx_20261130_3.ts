/**
 * zx_20261130_3「扫得到 / 说得清」受控复跑（node:sqlite 内存库行为 + 源码静态防回归；绝不触碰开发库）。
 *
 * 病根（真库标本 cf15d38a「20261130新一轮方案规划」）：规划父任务把 5 份方案文档全派给子任务、
 *   自身名下 0 个 doc 交付物；plan:backfill 只查 `WHERE task_id = 本任务` ⇒ 读到 0 份 ⇒「重新扫描方案」
 *   恒报"未检出里程碑号"。且该文案把「零文档」与「有文档无号」合成一句 ⇒ 误导。
 *
 * 分组：
 *   R1 运行时：resolvePlanDocRows 自持优先 + 下钻子树 + type 过滤 + 防回声
 *   R2 端到端：父任务经子任务文档取号（有声明⇒登出 S 号；无声明⇒空但 docCount>0）
 *   R3 文案：useMilestoneBoard 按文档数分因（无文档 / 有文档无号）
 *   R4 接线：回填走统一取文档口 + 子树遍历复用 task-family（不另写一份）
 *   Z build pins
 *
 * 运行：./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261130_3.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { resolvePlanDocRows, collectMilestones } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire('node:sqlite') as { DatabaseSync: new (p?: string) => { exec: (s: string) => void } };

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

const ROOT = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');
const DESKTOP_SRC = path.join(ROOT, 'apps/worker-ant-desktop/src/main');
const readSrc = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(DESKTOP_SRC, rel), 'utf-8')).join('\n');

type SQLite = { prepare: (s: string) => { all: (...a: unknown[]) => unknown[]; get: (...a: unknown[]) => unknown; run: (...a: unknown[]) => { changes: number } } };
function makeDb(): SQLite {
  const db = new DatabaseSync(':memory:') as unknown as SQLite;
  db.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, parent_task_id TEXT DEFAULT '');
CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT, type TEXT NOT NULL, file_path TEXT);`);
  return db;
}
const rowsOf = (db: SQLite, root: string): string[] =>
  resolvePlanDocRows(db as unknown as Parameters<typeof resolvePlanDocRows>[0], root)
    .map((r) => String(r.file_path ?? '')).filter(Boolean).sort();

/* ── R1 运行时：取文档口 ─────────────────────────────────────────────── */

function sectionR1(): void {
  console.log('\n【R1】resolvePlanDocRows 行为');
  const db = makeDb();
  const insT = db.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)');
  const insD = db.prepare('INSERT INTO wa_deliverables (id, task_id, type, file_path) VALUES (?, ?, ?, ?)');
  // 树：P ─ c1 ─ g1；P ─ c2；P ─ c3(无文档)
  insT.run('P', '');
  insT.run('c1', 'P'); insT.run('c2', 'P'); insT.run('c3', 'P');
  insT.run('g1', 'c1');
  insD.run('dA', 'c1', 'doc', 'A.md');
  insD.run('dB', 'c2', 'doc', 'B.md');
  insD.run('dG', 'g1', 'doc', 'G.md');
  insD.run('dX', 'c1', 'file', 'X.bin'); // 非 doc：必须被 type 过滤掉

  eq(rowsOf(db, 'P'), ['A.md', 'B.md', 'G.md'], 'R1a 父任务无自有文档 ⇒ 下钻全部后代（含孙 g1），非 doc 被过滤');
  eq(rowsOf(db, 'c1'), ['A.md'], 'R1b 任务有自有文档 ⇒ 只用自有、不下钻（不回声 g1 的 G.md）');
  eq(rowsOf(db, 'c3'), [], 'R1c 无自有文档且无后代 ⇒ 空');
  eq(rowsOf(db, 'g1'), ['G.md'], 'R1d 叶子任务自有文档 ⇒ 直接返回');
}

/* ── R2 端到端：父任务经子任务文档取号 ─────────────────────────────────── */

function sectionR2(): void {
  console.log('\n【R2】端到端取号（父无文档 / 子有文档）');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-20261130_3-'));
  const declDoc = path.join(tmp, 'plan_with_decl.md');
  const plainDoc = path.join(tmp, 'plan_no_decl.md');
  fs.writeFileSync(declDoc, '> 里程碑编号：S1–S4\n\n### S1 甲\n### S2 乙\n### S3 丙\n### S4 丁\n');
  fs.writeFileSync(plainDoc, '### S1 甲\n### S2 乙\n');

  try {
    // 复刻 admin.ipc 的取号循环（取文档口 → 读文件 → 统一取号口 collectMilestones）
    const backfill = (db: SQLite, root: string): { registered: string[]; docCount: number } => {
      const found = new Set<string>();
      let docCount = 0;
      for (const r of resolvePlanDocRows(db as unknown as Parameters<typeof resolvePlanDocRows>[0], root)) {
        if (!r.file_path) continue;
        let c = '';
        try { c = fs.readFileSync(r.file_path, 'utf-8'); } catch { continue; }
        docCount++;
        for (const ms of collectMilestones(c)) found.add(ms);
      }
      return { registered: [...found].sort(), docCount };
    };

    // 场景甲：父无文档、子①持「带声明」文档
    const dbA = makeDb();
    dbA.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('PA', '');
    dbA.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('ka', 'PA');
    dbA.prepare('INSERT INTO wa_deliverables (id, task_id, type, file_path) VALUES (?, ?, ?, ?)').run('da', 'ka', 'doc', declDoc);
    const a = backfill(dbA, 'PA');
    eq(a.registered, ['S1', 'S2', 'S3', 'S4'], 'R2a 父任务从子任务声明文档登出 S1–S4');
    eq(a.docCount, 1, 'R2b 读到 1 份文档');

    // 场景乙：父无文档、子①持「无声明」文档（S 号在正文但未声明）
    const dbB = makeDb();
    dbB.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('PB', '');
    dbB.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('kb', 'PB');
    dbB.prepare('INSERT INTO wa_deliverables (id, task_id, type, file_path) VALUES (?, ?, ?, ?)').run('db2', 'kb', 'doc', plainDoc);
    const b = backfill(dbB, 'PB');
    // A_20261205_7：无声明但标题/排期表有 S 号 ⇒ 按文档自身推断（这正是防 M9 假里程碑的修法）。
    eq(b.registered, ['S1', 'S2'], 'R2c 无声明但标题有 S ⇒ 推断 S1/S2（不默认 M）');
    eq(b.docCount, 1, 'R2d 但确实读到 1 份文档 ⇒ 文案应走「有文档无号」支');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 清理失败不阻断 */ }
  }
}

/* ── R3 文案分因 ───────────────────────────────────────────────────────── */

function sectionR3(): void {
  console.log('\n【R3】useMilestoneBoard 分因文案');
  const um = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts'), 'utf-8');
  ok(um.includes('均未挂任何方案文档'), 'R3a 零文档时如实说"未挂文档"（不再谎报"未检出号"）');
  ok(um.includes('未检出里程碑号'), 'R3b 有文档无号时仍给声明式写法');
  ok(um.includes('docCount === 0'), 'R3c 以 docCount 分因（无文档支）');
  ok(um.includes('docCount: number'), 'R3d 回填返回值带 docCount');
  ok(um.includes('已扫描 ${docCount} 份方案文档'), 'R3e 有文档无号支报出文档份数');
}

/* ── R4 接线 ───────────────────────────────────────────────────────────── */

function sectionR4(): void {
  console.log('\n【R4】接线');
  const admin = readSrc('ipc/admin.ipc.ts');
  const bf = readSrc('core/plan-milestone-backfill.ts');
  const ta = readSrc('core/task-accounting.ts');
  // zx_20261206_1 S19：回填抽到唯一实现；断言按**符号**重定向到新真源（不是放宽）。
  ok(admin.includes('backfillPlanMilestones'), 'R4a0 回填委托唯一实现');
  // zx_20261206_3 S1：回的仍是**唯一**取文档口，但要求只认顶层终稿（中间稿子目录不参与登板取号）。
  //   旧断言钉字面串；此处重定向到更强的新形状，不放宽。
  ok(bf.includes('resolvePlanDocRows(db, planTaskId, { topLevelOnly: true })'), 'R4a 回填走统一取文档口且只认顶层终稿');
  ok(bf.includes('for (const ms of collectMilestones(c)) found.add(ms)'), 'R4b 取号口未分家（仍走 collectMilestones）');
  // zx_20261207_4 S2：回填另回传跨板同名自愈结果 repaired（更强的新形状，不放宽）。
  ok(/return \{ registered: msList, linked, docCount, pruned, repaired \}/.test(bf), 'R4c 回传 docCount + pruned + repaired 对账');
  ok(ta.includes('export function resolvePlanDocRows'), 'R4d 取文档口只有一处实现');
  ok(ta.includes('collectDescendants'), 'R4e 子树遍历复用 task-family（不另写一份）');
  ok(!/WITH RECURSIVE/.test(ta), 'R4f 未另写递归 SQL 子树遍历（单一实现）');
}

function main(): void {
  sectionR1();
  sectionR2();
  sectionR3();
  sectionR4();

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
