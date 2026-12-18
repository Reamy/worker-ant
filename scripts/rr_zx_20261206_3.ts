/**
 * zx_20261206_3「板·单·令」受控回归。
 *
 * A 方案板去污染：根/子 gate、顶层终稿优先、19 行只 prune 12 枚假号
 * B 方案→实施简报：真实终稿 S1–S7 全部可抽且有验收；新增 `## 六、S1` / `**S1**` 表行 / fenced code 三种形状；lint 盲区补齐
 * C shell 守卫引号感知：引号内 `&&`/`>`/`;` 放行、引号外仍拒、`tr` 进白名单
 * D build pins（由 `checkBuildPins` 派生核对）
 *
 * 纪律：断言文案不含失败字形；不写“只为下一轮”的字面量；文档/代码一律读真实现或真文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const FINAL_PLAN = path.join(ROOT, 'plans/improve/zx_20261206_2.md');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

type AnyFn = (...a: never[]) => unknown;
async function mod(rel: string): Promise<Record<string, AnyFn | unknown>> {
  return (await import(path.join(ROOT, rel))) as unknown as Record<string, AnyFn | unknown>;
}

/** 最小 `wa_tasks` / `wa_deliverables` / `wa_plan_milestones`（列形状照抄生产所需）。 */
function fixtureDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, parent_task_id TEXT);
    CREATE TABLE wa_deliverables (task_id TEXT, type TEXT, file_path TEXT);
    CREATE TABLE wa_plan_milestones (plan_task_id TEXT, milestone TEXT, status TEXT, implemented_by_task_id TEXT, updated_at TEXT);
  `);
  return d;
}

async function groupA(): Promise<void> {
  console.log('\n【A】方案板去污染');
  const ta = await mod(`${A}/src/main/core/task-accounting.ts`);
  const isTopLevel = ta.isTopLevelPlanDocPath as ((p: string) => boolean) | undefined;
  ok(typeof isTopLevel === 'function', 'A1 导出 isTopLevelPlanDocPath（顶层终稿判据）');
  if (typeof isTopLevel === 'function') {
    ok(isTopLevel('plans/improve/zx_20261206_2.md') === true, 'A2 顶层 zx_YYYYMMDD_N.md 命中');
    ok(isTopLevel('plans/improve/zx_20261206_1/research.md') === false, 'A3 子目录中间稿不命中');
  }

  // 取文档口：父任务无自有文档 → 后代并集；topLevelOnly 时只认顶层终稿
  const db = fixtureDb() as unknown as Record<string, { run: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[]; exec: (s: string) => void }>;
  db.exec("INSERT INTO wa_tasks VALUES ('p', NULL), ('c', 'p')");
  db.exec("INSERT INTO wa_deliverables VALUES ('c', 'doc', 'plans/improve/zx_20261206_2.md'), ('c', 'doc', 'plans/improve/zx_20261206_1/research.md')");
  const resolve = ta.resolvePlanDocRows as ((db: unknown, id: string, opts?: { topLevelOnly?: boolean }) => Array<{ file_path: string | null }>) | undefined;
  ok(typeof resolve === 'function', 'A4 导出 resolvePlanDocRows');
  if (typeof resolve === 'function') {
    const all = resolve(db, 'p');
    eq(all.length, 2, 'A5 默认仍取后代全量（旧能力不变）');
    const top = resolve(db, 'p', { topLevelOnly: true });
    eq(top.map((r) => r.file_path), ['plans/improve/zx_20261206_2.md'], 'A6 topLevelOnly 只认顶层终稿');
  }

  const bf = await mod(`${A}/src/main/core/plan-milestone-backfill.ts`);
  const gate = bf.shouldAutoBoardPlanMilestones as ((i: { isRootPlan: boolean; schemeRefMode?: string | null }) => { ok: boolean; reason?: string }) | undefined;
  ok(typeof gate === 'function', 'A7 导出 shouldAutoBoardPlanMilestones（自动登板 gate）');
  if (typeof gate === 'function') {
    eq(gate({ isRootPlan: true }).ok, true, 'A8 根方案任务可登板');
    eq(gate({ isRootPlan: false }).ok, false, 'A9 子任务不登板');
    eq(gate({ isRootPlan: true, schemeRefMode: 'reference' }).ok, false, 'A10 reference 模式不登板');
  }

  const prune = ta.pruneUndeclaredPendingMilestones as ((db: unknown, id: string, found: Iterable<string>) => string[]) | undefined;
  ok(typeof prune === 'function', 'A11 导出 pruneUndeclaredPendingMilestones');
  if (typeof prune === 'function') {
    const pdb = fixtureDb() as unknown as Record<string, { run: (...a: unknown[]) => unknown; prepare: (s: string) => { run: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[] }; exec: (s: string) => void }>;
    const ins = pdb.prepare('INSERT INTO wa_plan_milestones VALUES (?,?,?,?,?)');
    const real = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'];
    const bogus = ['S11', 'S11.1', 'S11.2', 'S11.3', 'S11.4', 'S12', 'S12.1', 'S12.2', 'S12.3', 'S12.4', 'S14', 'S16'];
    for (const m of [...real, ...bogus]) ins.run('p', m, 'pending', null, '2026');
    const pruned = prune(pdb, 'p', real);
    eq(pruned.sort(), [...bogus].sort(), 'A12 19 行只 prune 12 枚假号');
    const left = (pdb.prepare('SELECT milestone FROM wa_plan_milestones ORDER BY milestone').all() as Array<{ milestone: string }>).map((r) => r.milestone);
    eq(left, real, 'A13 7 枚真号全部保留');
  }

  const cf = read(`${A}/src/main/core/tools/control-finalize.ts`);
  // zx_20261218_12 S7（M-04）改钉（更强）：gate + 回填收进唯一实现 `autoBoardPlanMilestones`——
  //   finalize_task 路与 run_close 路都只调它；control-finalize 不再自己拼 gate/回填。
  ok(cf.includes('autoBoardPlanMilestones('), 'A14 finalize 接线自动登板唯一实现 autoBoardPlanMilestones（S7 改钉）');
  ok(!cf.includes('shouldAutoBoardPlanMilestones(') && !cf.includes('backfillPlanMilestones('),
    'A14b 反证：control-finalize 不另写第二套 gate/回填（只调 autoBoardPlanMilestones）');
  ok(cf.includes('topLevelOnly: true'), 'A15 finalize 读文档走 topLevelOnly');
  const bfSrc = read(`${A}/src/main/core/plan-milestone-backfill.ts`);
  ok(bfSrc.includes('topLevelOnly: true'), 'A16 backfill 读文档走 topLevelOnly');
}

async function groupB(): Promise<void> {
  console.log('\n【B】方案→实施简报');
  const mb = await mod(`${A}/src/main/core/plan-milestone-brief.ts`);
  const extract = mb.extractMilestoneBrief as ((md: string, ms: string) => { title: string; acceptance: string; dependsOn: string[] } | null) | undefined;
  const build = mb.buildPlanMilestoneBrief as ((i: { planTitle: string; milestone: string; markdown: string; docPath: string }) => { title: string; acceptance: string } | null) | undefined;
  ok(typeof extract === 'function', 'B1 导出 extractMilestoneBrief');
  if (typeof extract === 'function' && typeof build === 'function') {
    const plan = fs.readFileSync(FINAL_PLAN, 'utf-8');
    const expectedDeps: Record<string, string[]> = { S1: [], S2: ['S1'], S3: ['S2'], S4: ['S3'], S5: ['S4'], S6: ['S5'], S7: ['S6'] };
    for (const ms of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7']) {
      const b = extract(plan, ms);
      ok(!!b, `B2 ${ms} 能从真实终稿抽出简报`);
      if (!b) continue;
      ok(b.acceptance.trim().length > 0, `B3 ${ms} 验收非空`, b.acceptance.slice(0, 40));
      eq(b.dependsOn, expectedDeps[ms], `B4 ${ms} 依赖链`);
      const full = build({ planTitle: '20261206新一轮优化规划方案', milestone: ms, markdown: plan, docPath: 'plans/improve/zx_20261206_2.md' });
      ok(!!full && full.acceptance.trim().length > 0, `B5 ${ms} buildPlanMilestoneBrief 非空且有验收`);
    }
    ok((extract(plan, 'S1')?.title ?? '').includes('首屏次序重排与三问可读性'), 'B6 S1 标题逐字');

    // 新形状 1：H2 + 中文序号 + fenced code 验收
    const h2 = [
      '## 六、S1 · 首屏次序重排与三问可读性',
      '目标：第一屏答三问。',
      '**S1 验收判据**',
      '',
      '```bash',
      '# 1) 次序',
      "awk '/a<b/{print}' f",
      '```',
      '',
      '## 七、S2 · 下一段',
    ].join('\n');
    const h2b = extract(h2, 'S1');
    ok(!!h2b && h2b.acceptance.includes("awk '/a<b/{print}'"), 'B7 H2 + 中文序号 + fenced code 可抽验收');

    // 新形状 2：加粗表行
    const boldTable = [
      '## 三、实施步骤',
      '',
      '| 步 | 内容 | 完成判据 |',
      '| --- | --- | --- |',
      '| **S2** | 乙 | 可机检 |',
    ].join('\n');
    const bt = extract(boldTable, 'S2');
    eq(bt?.title, '乙', 'B8 **S2** 表行标题可抽');
    eq(bt?.acceptance, '可机检', 'B9 **S2** 表行完成判据可抽');

    // 旧形状不回归
    const legacy = ['### S0 前置缺陷修复', '', '**S0 验收判据**', '', '- P1 回归', ''].join('\n');
    ok((extract(legacy, 'S0')?.acceptance ?? '').includes('P1 回归'), 'B10 旧 ### + bullet 不回归');
    eq(extract(legacy, 'S9'), null, 'B11 文档里没有的号仍返回 null');
  }

  const lintMod = await mod(`${A}/src/main/core/plan-doc-lint.ts`);
  const lint = lintMod.lintPlanDoc as ((t: string, o?: { rootPlan?: boolean; parentDescription?: string }) => Array<{ code: string; message: string }>) | undefined;
  ok(typeof lint === 'function', 'B12 导出 lintPlanDoc');
  if (typeof lint === 'function') {
    const plan = fs.readFileSync(FINAL_PLAN, 'utf-8');
    const finalIssues = lint(plan, { rootPlan: true }).filter((i) => i.code === 'milestone_brief_acceptance');
    eq(finalIssues, [], 'B13 真实终稿无 brief 告警');
    const missing = ['> 里程碑编号：S1–S1', '', '正文提到 S1，但没有任何章节或表行。', ''].join('\n');
    const hit = lint(missing, { rootPlan: true }).filter((i) => i.code === 'milestone_brief_acceptance');
    ok(hit.length >= 1 && hit.some((i) => i.message.includes('S1')), 'B14 声明了但抽不出简报 ⇒ lint 点名告警');
  }
}

async function groupC(): Promise<void> {
  console.log('\n【C】shell 守卫引号感知');
  const tg = await mod(`${A}/src/main/core/tool-guards.ts`);
  const v = tg.validateReadonlyBashCommand as ((cmd: string, o?: { allowMultiSegment?: boolean }) => { ok: boolean }) | undefined;
  const cls = tg.classifyShellReject as ((cmd: string, tool: string, cwd: string) => { ok: boolean }) | undefined;
  ok(typeof v === 'function' && typeof cls === 'function', 'C1 导出 validateReadonlyBashCommand / classifyShellReject');
  if (typeof v === 'function') {
    ok(v("awk '/x && y/{print}' f").ok, 'C2 引号内 && 放行');
    ok(v("awk 'BEGIN{printf \"a -> b\\n\"}' f").ok, 'C3 引号内 > 放行');
    ok(v("sed -n '/<\\/div>/p' f").ok, 'C4 sed 正则里的 > 放行');
    ok(v("grep -n 'a;b' f").ok, 'C5 引号内分号放行');
    ok(v("grep x f | tr '\\n' ' '").ok, 'C6 tr 进只读白名单');
    ok(!v('ls; pwd').ok, 'C7 引号外分号仍拒');
    ok(!v('echo > out.txt').ok, 'C8 引号外重定向仍拒');
    ok(!v('ls && pwd').ok, 'C9 多段开关关时引号外 && 仍拒');
    ok(!v('ls | head').ok === false, 'C10 bash 管道仍放行');
  }
  if (typeof cls === 'function') {
    ok(cls("grep -n 'a;b' f", 'execute_command', '/w').ok, 'C11 execute_command 引号内分号放行');
    ok(!cls('cd /x && git status', 'execute_command', '/w').ok, 'C12 execute_command 引号外 && 仍拒');
    ok(!cls('echo $HOME', 'execute_command', '/w').ok, 'C13 execute_command 引号外 $ 仍拒');
    ok(cls('echo $HOME', 'bash', '/w').ok, 'C14 bash 的 $ 仍放行');
  }
}

async function main(): Promise<void> {
  await groupA();
  await groupB();
  await groupC();
  console.log('\n【D】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, A, 'dist') });

  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

void main();
