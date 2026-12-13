/**
 * zx_20261207_5「篇·判·依」受控回归。
 *
 * A 判据枚举：①②③… / （n） / n、 均按列表项收；`- **回滚**：` 等字段行终止判据块。
 * B 依赖抽取：档期行内联 `｜依赖：S1｜` 可抽；括号注记截断；`**依赖**：` 旧口径不回归。
 * C 文档集合：`includeDescendants` 三态（缺省自有优先 = 旧语义；显式并集去重；无自有仍下钻）。
 * D 接线：`plan:milestoneBrief` 确实用并集（按语句形状钉，不按注释）。
 * E build pins。
 *
 * 纪律：断言文案不含失败字形；不写“只为下一轮”的字面量；真实现/真函数，夹具按方案真实形状。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  extractMilestoneBrief,
  buildPlanMilestoneBrief,
} from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';
import { resolvePlanDocRows, isTopLevelPlanDocPath } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';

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
const readCode = (rel: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

/** 与真方案 A_20261207_1 同形：档期行内联依赖 + `**Sx 验收判据**：` + ①② 枚举 + 回滚字段行。 */
const REAL_SHAPE = [
  '### S1 账本时序与出口可信（指令账 → 推送账 → 出卡）',
  '',
  '- **档期**：2026-12-08（二）→ 12-09（三）｜依赖：无｜优先级 P0',
  '- **要解决的问题（L2 实证）**：账本滞后成了错误基准。',
  '- **拟改动落点**：`scripts/push_gate.py:6309`。',
  '- **口径**：账未就绪时判「不可判」。',
  '- **反例行**：只加快写入治时序不治基准。',
  '- **S1 验收判据**：',
  '  ① 甲一；',
  '  ② 甲二；',
  '  ③ 甲三；',
  '  ④ 甲四；',
  '  ⑤ 甲五。',
  '- **回滚**：开关 `push.ledger_truth_source`。',
  '',
  '### S2 前置门禁自愈（不再一轮失败全天断供）',
  '',
  '- **档期**：2026-12-10（四）→ 12-11（五）｜依赖：S1｜优先级 P0',
  '- **S2 验收判据**：',
  '  ① 乙一。',
  '- **回滚**：开关 `push.preflight_blocking`。',
  '',
  '### S3 单票单答案（跨卡一致）',
  '',
  '- **档期**：2026-12-14（一）→ 12-16（三）｜依赖：S1（与 S2 并行）｜优先级 P0',
  '- **S3 验收判据**：',
  '  ① 丙一。',
  '- **回滚**：按 endpoint 逐个切。',
  '',
].join('\n');

function groupA(): void {
  console.log('\n【A】判据枚举与字段终止');
  {
    const s1 = extractMilestoneBrief(REAL_SHAPE, 'S1');
    ok(!!s1, 'A0 S1 可从真形状抽取');
    const acc = s1?.acceptance ?? '';
    ok(acc.includes('① 甲一') && acc.includes('⑤ 甲五'), 'A1 ①②③ 枚举逐条收入（含圆圈号）');
    eq(acc.split('\n').length, 5, 'A2 S1 判据恰好 5 条（不吞回滚行）');
    ok(!acc.includes('回滚'), 'A3 `- **回滚**：` 字段行不进验收');
    ok(s1?.acceptance.startsWith('①'), 'A4 判据首条从 ① 起');
  }
  {
    // 旧口径：行内 `- **验收判据**：` + 后续 `- ` bullet（rr_zx_20261205_2 B-2 形状）
    const doc = [
      '### S2 乙',
      '- **验收判据**：乙零',
      '- 乙一',
      '- 乙二',
      '',
      '### S3 丙',
      '- **S3 验收判据**：',
      '- **回滚**：无',
    ].join('\n');
    ok((extractMilestoneBrief(doc, 'S2')?.acceptance ?? '').includes('乙零')
      && (extractMilestoneBrief(doc, 'S2')?.acceptance ?? '').includes('乙二'),
      'A5 行内 `- **验收判据**：` + bullet 旧口径不回归');
    ok((extractMilestoneBrief(doc, 'S3')?.acceptance ?? '') === '',
      'A6 只有回滚字段行时判据仍为空（不拿回滚凑数）');
  }
  {
    // 其他枚举：`（1）` / `1、` / `1.`
    const doc = [
      '### S1 丁',
      '- **S1 验收判据**：',
      '  （1）丁一',
      '  2、丁二',
      '  3. 丁三',
      '- **回滚**：无',
    ].join('\n');
    const acc = extractMilestoneBrief(doc, 'S1')?.acceptance ?? '';
    ok(acc.includes('丁一') && acc.includes('丁二') && acc.includes('丁三'), 'A7 （n）/ n、/ n. 三种枚举均可抽');
  }
  {
    // fenced code 原样收（rr_zx_20261206_3 B7 口径）
    const doc = [
      '### S1 戊',
      '**S1 验收判据**',
      '',
      '```bash',
      '# 1) 次序',
      "awk '/a<b/{print}' f",
      '```',
      '',
      '## 七、S2 下一段',
    ].join('\n');
    ok((extractMilestoneBrief(doc, 'S1')?.acceptance ?? '').includes("awk '/a<b/{print}'"),
      'A8 fenced code 判据仍原样收入（`# 1)` 不被当标题）');
  }
  {
    // 无环号、无 bullet、只有正文 ⇒ 空判据（不猜）
    const doc = ['### S1 己', '这里只有描述，没有判据。', '', '### S2 庚', '无判据'].join('\n');
    ok((extractMilestoneBrief(doc, 'S1')?.acceptance ?? '') === '', 'A9 无判据仍为空（不猜）');
  }
  {
    // 标签变体：`**验收标准**`（真方案最常见）、带括号注解、标题形
    const doc = [
      '### S1 辛',
      '- **S1 验收标准（可机检）**：',
      '  ① 辛一；',
      '  ② 辛二。',
      '- **回滚**：无。',
      '',
      '### S2 壬',
      '#### 验收条件',
      '- 壬一；',
      '- 壬二。',
      '',
      '### S3 癸',
      '- **完成判据**：癸一',
    ].join('\n');
    const s1 = extractMilestoneBrief(doc, 'S1')?.acceptance ?? '';
    ok(s1.includes('辛一') && s1.includes('辛二') && !s1.includes('回滚'), 'A10 `**验收标准（注解）**` 标签可抽且不吞回滚');
    const s2 = extractMilestoneBrief(doc, 'S2')?.acceptance ?? '';
    ok(s2.includes('壬一') && s2.includes('壬二'), 'A11 标题形 `#### 验收条件` 可抽');
    const s3 = extractMilestoneBrief(doc, 'S3')?.acceptance ?? '';
    ok(s3.includes('癸一'), 'A12 `**完成判据**` 标签可抽');
  }
  {
    // 中文序号列举
    const doc = [
      '### S1 子',
      '- **S1 验收判据**：',
      '  一、子一；',
      '  （二）子二。',
      '- **回滚**：无',
    ].join('\n');
    const acc = extractMilestoneBrief(doc, 'S1')?.acceptance ?? '';
    ok(acc.includes('子一') && acc.includes('子二'), 'A13 中文序号 `一、` / `（二）` 可抽');
  }
  {
    // 标题分隔符 `.` 与 `S1.1` 防误认
    ok(extractMilestoneBrief('### S1. 名称甲\n**S1 验收判据**\n- 甲一', 'S1')?.title === '名称甲',
      'A14 `### S1. 名称` 标题可抽');
    ok(extractMilestoneBrief('### S1.1 子项名\n内容', 'S1') === null,
      'A15 `### S1.1` 不被 S1 误认');
  }
  {
    // 排期表兜底：标题列名「里程碑」、表头带括号注解、含依赖列
    const doc = [
      '## §7 排期表',
      '',
      '| Sx | 里程碑 | 档期 | 交易日 | 依赖 | 完成判据（可机检口径） |',
      '|---|---|---|---|---|---|',
      '| S2 | 前置门禁自愈 | 12-10 | 2 | S1 | 成功轮次=调度轮次；相邻卡间隔 ≤60min |',
    ].join('\n');
    const b = extractMilestoneBrief(doc, 'S2');
    ok(b?.title === '前置门禁自愈', 'A16 排期表取「里程碑」列作标题');
    ok((b?.acceptance ?? '').includes('成功轮次'), 'A17 表头带括号注解的「完成判据」列可抽');
    eq(b?.dependsOn, ['S1'], 'A18 排期表依赖列可抽');
  }
}

function groupB(): void {
  console.log('\n【B】依赖抽取');
  {
    eq(extractMilestoneBrief(REAL_SHAPE, 'S2')?.dependsOn, ['S1'], 'B1 档期行内联 `｜依赖：S1｜` 可抽');
    eq(extractMilestoneBrief(REAL_SHAPE, 'S1')?.dependsOn, [], 'B2 `依赖：无` ⇒ 空数组');
    eq(extractMilestoneBrief(REAL_SHAPE, 'S3')?.dependsOn, ['S1'], 'B3 括号注记截断（与 S2 并行不算依赖）');
    eq(extractMilestoneBrief(REAL_SHAPE, 'S2')?.dependsOn?.includes('S2'), false, 'B4 去自身');
  }
  {
    const doc = [
      '### S2 辛',
      '- **依赖**：S1（同页文件串行改，避免冲突）。',
      '- **S2 验收判据**：',
      '  ① 庚一。',
    ].join('\n');
    eq(extractMilestoneBrief(doc, 'S2')?.dependsOn, ['S1'], 'B5 加粗 `**依赖**：` 旧口径不回归');
  }
  {
    const doc = [
      '### S4 壬',
      '**依赖**：S3、S1、S3。',
      '**S4 验收判据**',
      '- 辛一',
    ].join('\n');
    eq(extractMilestoneBrief(doc, 'S4')?.dependsOn, ['S3', 'S1'], 'B6 多依赖去重保序');
  }
  {
    const doc = ['### S5 癸', '- **档期**：2027-01-01 → 01-02', '**S5 验收判据**', '- 壬一'].join('\n');
    eq(extractMilestoneBrief(doc, 'S5')?.dependsOn, [], 'B7 无依赖字段 ⇒ 空数组');
  }
  {
    // M 板：前缀由里程碑号派生，不写死 S
    const doc = [
      '### M2 名称子',
      '- **档期**：2026-09-01 → 09-02｜依赖：M1｜优先级 P0',
      '- **M2 验收判据**：',
      '  - 丑一。',
    ].join('\n');
    eq(extractMilestoneBrief(doc, 'M2')?.dependsOn, ['M1'], 'B8 M 板依赖按自身前缀抽取');
  }
  {
    // 章节无依赖 ⇒ 回退排期表依赖列
    const doc = [
      '### S3 名称寅',
      '- **S3 验收判据**：',
      '  - 寅一。',
      '',
      '| Sx | 里程碑 | 依赖 | 完成判据 |',
      '|---|---|---|---|',
      '| S3 | 名称寅 | S2 | 寅一 |',
    ].join('\n');
    eq(extractMilestoneBrief(doc, 'S3')?.dependsOn, ['S2'], 'B9 章节无依赖时回退排期表依赖列');
  }
}

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, parent_task_id TEXT)');
  db.exec('CREATE TABLE wa_deliverables (task_id TEXT, type TEXT, file_path TEXT)');
  return db;
}
const asAccounting = (db: DatabaseSync): Parameters<typeof resolvePlanDocRows>[0] =>
  db as unknown as Parameters<typeof resolvePlanDocRows>[0];
const paths = (rows: Array<{ file_path: string | null }>): Array<string | null> => rows.map((r) => r.file_path);

function groupC(): void {
  console.log('\n【C】方案文档集合（includeDescendants）');
  {
    const db = makeDb();
    db.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('P', null);
    db.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('C', 'P');
    db.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('G', 'C');
    const insDoc = db.prepare('INSERT INTO wa_deliverables (task_id, type, file_path) VALUES (?, ?, ?)');
    insDoc.run('P', 'doc', '/proj/plans/project/main_plan_补充.md');
    insDoc.run('C', 'doc', '/proj/plans/project/main_plan.md');
    insDoc.run('G', 'doc', '/proj/plans/project/draft.md');
    insDoc.run('C', 'code', '/proj/scripts/x.py');
    insDoc.run('C', 'doc', '/proj/plans/project/main_plan.md');

    eq(paths(resolvePlanDocRows(asAccounting(db), 'P')), ['/proj/plans/project/main_plan_补充.md'],
      'C1 缺省逐字保旧语义：有自有只取自有');
    eq(paths(resolvePlanDocRows(asAccounting(db), 'P', { includeDescendants: true })), [
      '/proj/plans/project/main_plan_补充.md',
      '/proj/plans/project/main_plan.md',
      '/proj/plans/project/draft.md',
    ], 'C2 显式并集：自有在前 + 后代，按路径去重');
    eq(paths(resolvePlanDocRows(asAccounting(db), 'P', { includeDescendants: true, topLevelOnly: true })),
      ['/proj/plans/project/main_plan_补充.md', '/proj/plans/project/main_plan.md', '/proj/plans/project/draft.md'],
      'C3 plans/project 不在顶层终稿判据内时回退全量（不丢文档）');
    db.close();
  }
  {
    // 无自有文档 ⇒ 缺省仍下钻（zx_20261130_3 行为）
    const db = makeDb();
    db.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('Q', null);
    db.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('R', 'Q');
    db.prepare('INSERT INTO wa_deliverables (task_id, type, file_path) VALUES (?, ?, ?)').run('R', 'doc', '/w/plans/improve/x.md');
    eq(paths(resolvePlanDocRows(asAccounting(db), 'Q')), ['/w/plans/improve/x.md'], 'C4 无自有 ⇒ 缺省下钻（旧语义）');
    db.close();
  }
  {
    // 顶层终稿优先：plans/improve/*.md vs 子目录中间稿
    const db = makeDb();
    db.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('P2', null);
    db.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('C2', 'P2');
    const insDoc = db.prepare('INSERT INTO wa_deliverables (task_id, type, file_path) VALUES (?, ?, ?)');
    insDoc.run('P2', 'doc', '/w/plans/improve/note.md');
    insDoc.run('C2', 'doc', '/w/plans/improve/batch/draft.md');
    eq(paths(resolvePlanDocRows(asAccounting(db), 'P2', { includeDescendants: true, topLevelOnly: true })),
      ['/w/plans/improve/note.md'], 'C5 topLevelOnly 只留顶层终稿');
    db.close();
  }
  {
    // A股项目布局：终稿在 plans/project/，中间稿在 plans/improve/<轮次>/
    ok(isTopLevelPlanDocPath('/x/plans/project/A_20261207_1.md'), 'C6a `plans/project/*.md` 认作顶层终稿');
    ok(isTopLevelPlanDocPath('/x/plans/improve/zx_x.md'), 'C6b `plans/improve/*.md` 仍认作顶层终稿');
    ok(!isTopLevelPlanDocPath('/x/plans/improve/zx_x/draft.md'), 'C6c 子目录中间稿不算顶层');
    const db = makeDb();
    db.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('P3', null);
    db.prepare('INSERT INTO wa_tasks (id, parent_task_id) VALUES (?, ?)').run('C3', 'P3');
    const insDoc = db.prepare('INSERT INTO wa_deliverables (task_id, type, file_path) VALUES (?, ?, ?)');
    insDoc.run('P3', 'doc', '/w/plans/project/appendix.md');
    insDoc.run('C3', 'doc', '/w/plans/project/main.md');
    insDoc.run('C3', 'doc', '/w/plans/improve/batch/draft.md');
    eq(paths(resolvePlanDocRows(asAccounting(db), 'P3', { includeDescendants: true, topLevelOnly: true })),
      ['/w/plans/project/appendix.md', '/w/plans/project/main.md'],
      'C7 plans/project 与 plans/improve 顶层稿并列，子目录中间稿排除');
    db.close();
  }
}

function groupD(): void {
  console.log('\n【D】接线（按语句形状钉，不按注释）');
  {
    const ipc = readCode(`${A}/src/main/ipc/admin.ipc.ts`);
    ok(/plan:milestoneBrief/.test(ipc)
      && /resolvePlanDocRows\(db,\s*planTaskId,\s*\{\s*includeDescendants:\s*true\s*\}\)/.test(ipc),
      'D1 `plan:milestoneBrief` 显式取自有+后代');
    const accounting = readCode(`${A}/src/main/core/task-accounting.ts`);
    ok(/includeDescendants\?:\s*boolean/.test(accounting) && /opts\.includeDescendants === true/.test(accounting),
      'D2 并集分支由显式选项控制（缺省不触发）');
    const brief = readCode(`${A}/src/main/core/plan-milestone-brief.ts`);
    ok(/function listItemText\(/.test(brief) && /\[①②③/.test(brief), 'D3 判据枚举走 listItemText 一处真源');
    // zx_20261209_2 F6：依赖标签收口到 DEP_LABELS 一处真源（依赖/前置/依赖项/Depends on…），
    //   行内与粗体两条路径都从它派生——断言钉更强的新形状，不只认单一 `依赖` 字面。
    ok(/const DEP_LABELS = '[^']*依赖[^']*'/.test(brief)
      && brief.includes('new RegExp(`(?:^|[｜|])')
      && brief.includes('${DEP_LABELS}'), 'D4 行内依赖字段（`｜依赖：…`）由 DEP_LABELS 一处真源驱动');
    ok(brief.includes('.split(/[（(]/)'), 'D5 依赖段在首个括号处截断（注记不算依赖）');
  }
}

function groupE(): void {
  console.log('\n【E】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, A, 'dist') });
}

function main(): void {
  groupA();
  groupB();
  groupC();
  groupD();
  groupE();
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
