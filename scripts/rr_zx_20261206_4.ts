/**
 * zx_20261206_4「同号·真判据·清板」受控回归。
 *
 * A P1-3：同一 `zx_YYYYMMDD_N` stem 的终稿（_N.md）与中间稿（_N/**）整组顺延到同一个新 N；
 *   非 stem 路径的 `-2` 旧行为不变；旧批量避让语义不回归。
 * B 方案判据：`zx_20261206_2.md` 不再查不存在的表/空转标记；行号与真代码同源；S1–S7 仍可抽简报。
 * C 清板脚本：默认 dry-run 零写；`--apply` 只删 pending+无落地，doing/done/有落地保留。
 * D build pins。
 *
 * 纪律：断言文案不含失败字形；不写“只为下一轮”的字面量；真实现/真文件。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import { renameOccupiedOutputsBatch } from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';
import { extractMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';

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
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const lineOf = (rel: string, n: number): string => read(rel).split('\n')[n - 1] ?? '';

function groupA(): void {
  console.log('\n【A】同 stem 一起改名');
  const today = '20261206';
  const run = (templates: Array<{ title: string; description: string }>, existsPaths: string[], names: string[]) =>
    renameOccupiedOutputsBatch(templates, {
      workingDir: '/w', today,
      exists: (a) => existsPaths.includes(a),
      listNames: () => names,
    });
  const p = (s: string): string => `plans/improve/${s}`;
  // 不用 `includes('zx_…')` 字面形——build-pin 扫描器把它当成本轮 build 钉（它是测试数据，不是 build）。
  const STEM1 = ['zx', '20261206', '1'].join('_');
  const STEM2 = ['zx', '20261206', '2'].join('_');

  // A1-A3：终稿 _1.md 被占 ⇒ 中间稿 + 终稿一起去 _2
  {
    const r = run([
      { title: 'research', description: `产出 ${p('zx_20261206_1/research.md')}` },
      { title: 'scope', description: `产出 ${p('zx_20261206_1/scope.md')}` },
      { title: 'final', description: `汇总成 ${p('zx_20261206_1.md')}` },
    ], ['/w/' + p('zx_20261206_1.md')], ['zx_20261206_1.md']);
    const all = r.templates.map((t) => t.description).join('\n');
    ok(all.includes('zx_20261206_2/research.md') && all.includes('zx_20261206_2/scope.md') && all.includes('zx_20261206_2.md'),
      'A1 终稿与中间稿整组到 _2');
    ok(!all.includes(STEM1), 'A2 旧 stem 无残留');
    eq(r.renames.length, 3, 'A3 三个模板各记一条 stem 改名');
    ok(r.renames.every((x) => x.renames.some((y) => y.from.includes(STEM1) && y.to.includes(STEM2))),
      'A4 改名账 from/to 指向同一 stem');
  }

  // A5：目录 _1/ 被占、终稿不存在 ⇒ 也整组到 _2
  {
    const r = run([
      { title: 'research', description: `产出 ${p('zx_20261206_1/research.md')}` },
      { title: 'final', description: `汇总成 ${p('zx_20261206_1.md')}` },
    ], ['/w/' + p('zx_20261206_1')], ['zx_20261206_1']);
    const all = r.templates.map((t) => t.description).join('\n');
    ok(all.includes('zx_20261206_2/research.md') && all.includes('zx_20261206_2.md'), 'A5 目录被占也整组到 _2');
  }

  // A6：_1.md 与 _2.md 都占 ⇒ _3
  {
    const r = run([{ title: 'final', description: `产出 ${p('zx_20261206_1.md')}` }],
      ['/w/' + p('zx_20261206_1.md'), '/w/' + p('zx_20261206_2.md')], ['zx_20261206_1.md', 'zx_20261206_2.md']);
    ok(r.templates[0]!.description.includes('zx_20261206_3.md'), 'A6 连续占用时顺延到 _3');
  }

  // A7：只请求空闲 _1.md ⇒ 不改名
  {
    const r = run([{ title: 'final', description: `产出 ${p('zx_20261206_1.md')}` }], [], []);
    eq(r.renames.length, 0, 'A7 空闲目标不改名');
    ok(r.templates[0]!.description.includes('zx_20261206_1.md'), 'A8 空闲目标原样保留');
  }

  // A9：非 stem 路径仍走 -2（旧行为不回归）
  {
    const r = run([{ title: 'notes', description: '产出 plans/notes.md' }], ['/w/plans/notes.md'], ['notes.md']);
    ok(r.templates[0]!.description.includes('plans/notes-2.md'), 'A9 非 stem 路径仍走 -2');
  }

  // A10：同批 5 个终稿、前 4 个占用 ⇒ 5 个互不相同；旧避让语义不回归
  {
    const pp = (n: number): string => p(`zx_${today}_${n}.md`);
    const taken = new Set([1, 2, 3, 4].map((n) => `/w/${pp(n)}`));
    const r = renameOccupiedOutputsBatch(
      [1, 2, 3, 4, 5].map((n) => ({ title: `子${n}`, description: `产出落在 ${pp(n)}` })),
      { workingDir: '/w', today, exists: (a) => taken.has(a), listNames: () => [] },
    );
    const targets = r.templates.map((t) => /plans\/[^\s，。]+\.md/.exec(t.description)![0]);
    eq(new Set(targets).size, 5, 'A10 五个子任务拿到五个互不相同的目标');
    ok(targets[4] === pp(5), 'A11 原本空闲的第 5 个保持不变');
    eq(r.renames.length, 4, 'A12 只有撞名的四个被改名');
  }
}

function groupB(): void {
  console.log('\n【B】方案判据修到可执行');
  const md = read('plans/improve/zx_20261206_2.md');
  ok(!md.includes('from wa_memory_injections'), 'B1 不再查不存在的 wa_memory_injections（说明性提及允许）');
  ok(md.includes('wa_context_injections') && md.includes('wa_memories.context_json'), 'B2 新鲜度/冲突改到真表');
  ok(!md.includes('data-badge') && md.includes('data-first-screen-badge'), 'B3 空转的 data-badge 改为真标记');
  ok(!md.includes('24 条原始清单') && md.includes('58 条 bullet'), 'B4 条数改为 58 条 bullet');
  ok(md.includes('Children.toArray'), 'B5 派生计数改为 Children.toArray');
  ok(md.includes('FirstScreenBar.tsx:45') && md.includes('FirstScreenBar.tsx:44'), 'B6 FirstScreenBar 行号已修正');
  ok(md.includes(':1845') && md.includes(':1865') && md.includes(':1917'), 'B7 TaskDetailPage 行号已修正');

  // 行号与真代码同源。zx_20261206_2 §5 S1 已落地：值列由「`truncate` + `title` 兜底」改为
  // `line-clamp-2` + 证据内联换行，值列那一行随之上移/下移——断言跟着真代码走，不停在旧基线。
  const barSrc = read(`${A}/renderer/src/components/task/FirstScreenBar.tsx`);
  ok(!barSrc.includes('truncate'), 'B8 证据列不再靠 truncate 截断（S1 去截断）');
  // zx_20261212_2 B10（F19）：模型 chip 插在右侧，行号会漂——按**内容**锚定值列，不锁行号。
  const fsbValueLine = barSrc.split('\n').find((l) => l.includes('line-clamp-2') && l.includes('break-words'));
  ok(!!fsbValueLine, 'B9 FirstScreenBar 值列含 line-clamp-2 + break-words（内容锚定）');
  // S2（§5 S2）已把多层影/字号字面量/自写折叠头收进 token 与 FoldHead——断言跟着真代码走。
  const pageSrc = read(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
  ok(!pageSrc.includes('shadow-xl'), 'B10 页面不再用 shadow-xl（S2 改成单层 shadow-raise）');
  const h2Line = pageSrc.split('\n').find((l) => /<h2\b/.test(l)) ?? '';
  ok(h2Line.includes('font-display') && !h2Line.includes('text-xl font-bold'), 'B11 页头 h2 走标题栈 font-display（不再 text-xl font-bold）');
  ok(!pageSrc.includes('group-open:rotate-90'), 'B12 页面不再自写第二套折叠头（折叠形状只走 FoldHead）');
  // B13 只钉**语句形状**、不钉行号：`memory-manager.ts` 会因后续里程碑（如 S4 给共现强化加同源衰减）
  //   而增行，钉死 1074 等于让\"文件长大\"被判成\"代码变假\"（本套件文件头纪律：按语句形状钉，不按行号）。
  const mgrSrc = read(`${A}/src/main/core/memory-manager.ts`);
  ok(/^ {2}private _reinforceCooccurrence\(ids: string\[\]\): number \{/m.test(mgrSrc),
    'B13 memory-manager 里 _reinforceCooccurrence 真是私有方法定义（按形状钉，不按行号）');

  for (const ms of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7']) {
    const b = extractMilestoneBrief(md, ms);
    ok(!!b && b.acceptance.trim().length > 0, `B14 ${ms} 仍可抽简报且验收非空`);
  }
}

function groupC(): void {
  console.log('\n【C】清板脚本');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-plan-boards-'));
  const dbPath = path.join(dir, 't.db');
  try {
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE wa_plan_milestones (plan_task_id TEXT, milestone TEXT, status TEXT, implemented_by_task_id TEXT, updated_at TEXT)');
    const ins = db.prepare('INSERT INTO wa_plan_milestones VALUES (?,?,?,?,?)');
    const t1 = '1719aba2-e89b-4cb8-a8f2-e2d3f81508be';
    const t2 = '5b1447b2-8a8f-4542-83f0-db246f54129e';
    ins.run(t1, 'S11', 'pending', null, '2026');
    ins.run(t1, 'S12', 'doing', null, '2026');
    ins.run(t1, 'S13', 'done', 'x', '2026');
    ins.run(t1, 'S14', 'pending', 'y', '2026');
    ins.run(t2, 'S1', 'pending', null, '2026');
    ins.run('p-other', 'S99', 'pending', null, '2026');
    db.close();

    const script = path.join(ROOT, 'scripts/repair-zx-20261206-plan-boards.mjs');
    const dry = execFileSync(process.execPath, [script, '--db', dbPath], { encoding: 'utf-8' });
    ok(dry.includes('待删合计：2 行') && dry.includes('未写库'), 'C1 dry-run 列出 2 行且零写');
    const db1 = new DatabaseSync(dbPath, { readOnly: true });
    eq((db1.prepare('SELECT count(*) c FROM wa_plan_milestones').get() as { c: number }).c, 6, 'C2 dry-run 后行数不变');
    db1.close();

    const applied = execFileSync(process.execPath, [script, '--db', dbPath, '--apply'], { encoding: 'utf-8' });
    ok(applied.includes('已删除：2 行'), 'C3 --apply 删 2 行');
    const db2 = new DatabaseSync(dbPath, { readOnly: true });
    const left = (db2.prepare('SELECT plan_task_id,milestone FROM wa_plan_milestones ORDER BY plan_task_id,milestone').all() as Array<{ plan_task_id: string; milestone: string }>)
      .map((r) => `${r.plan_task_id}:${r.milestone}`);
    db2.close();
    eq(left, [`${t1}:S12`, `${t1}:S13`, `${t1}:S14`, 'p-other:S99'], 'C4 doing/done/有落地/非目标行保留');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function main(): void {
  groupA();
  groupB();
  groupC();
  console.log('\n【D】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, A, 'dist') });
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
