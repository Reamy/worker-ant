/**
 * zx_20261222_2 S3 受控回归 —— **方案里程碑取号 · 文档 lint 小节号防误认**（方案 §S3）。
 *
 * 覆盖（真源直引，零网络 / 零 electron）：
 *   A 取号（`core/task-accounting.ts` `collectMilestones`，G7）：
 *     正：声明 `里程碑编号：S1–S2` + `## S1 甲` + `### S1.1 小节` + `## S2 乙` ⇒ 只返回 S1、S2；
 *         含 `### S_final` ⇒ 另返回 S_final；排期表行 `| S2 | 名称 |` 仍收；
 *     反（G9）：无声明 `## M2.5 过渡` ⇒ 仍是一枚 `M2.5`（无声明路径逐字不改）；
 *     边界：声明 S1–S3 时 `## S4 超范围` 被过滤；正文轮次引用（`zx_YYYYMMDD_N Sx`）不被误收；
 *         本方案真文档 `plans/improve/zx_20261222_2.md` ⇒ 只有 S1/S2/S3/S_final（无任何小数号）；
 *   B 文档 lint（`core/plan-doc-lint.ts`，G8）：
 *     正：`### S1` 内嵌 `### S1.1` 小节 + `**验收判据**` ⇒ 不报 `vacuity_hint` 也不报 `milestone_brief_acceptance`；
 *     正：判据写成小节标题 `### S1.1 验收判据` ⇒ 不再报空性（标题行收进 S1 节体）；
 *     反：`### S1.1` 不再被认作 S1 节头（不再凭它开出一个空节）；
 *     反：真缺判据的文档仍报 `vacuity_hint` + `milestone_brief_acceptance`；
 *     边界：真章节 `### S2 …` 仍截断节体（← S1 节的标记不外溢到 S2）；
 *   C 静态：声明号段小数过滤那一行在位；`SECTION_HEAD_RE` 带 `(?![\d.])`、`SUBSECTION_HEAD_RE` 在位；
 *     `extractMilestoneBrief` 既有 `(?!\.\d)` 保护未改；`collectMilestones` 仍唯一取号口。
 *
 * 纪律：断言文案不含失败字形；不读活库；不改任何文件（只读 + 纯函数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { collectMilestones, parseMilestoneScheme } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';
import { lintPlanDoc } from '../apps/worker-ant-desktop/src/main/core/plan-doc-lint.js';
import { extractMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';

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
const sorted = (s: Iterable<string>): string[] => [...s].sort();
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

/* ── A 取号 ─────────────────────────────────────────────────────────── */

function sectionA(): void {
  console.log('\n【A】collectMilestones：声明号段下小数号不作里程碑');

  // 正：声明 S1–S2 + `## S1 甲` + `### S1.1 小节` + `## S2 乙` ⇒ 只 S1、S2
  const pos = ['> 里程碑编号：S1–S2', '', '## S1 甲', '### S1.1 小节', '- 小节内容', '## S2 乙'].join('\n');
  eq(sorted(collectMilestones(pos)), ['S1', 'S2'], 'A1 声明 S1–S2 + ### S1.1 小节 ⇒ 只返回 S1、S2（无 S1.1）');
  eq(parseMilestoneScheme(pos), { prefix: 'S', min: 1, max: 2 }, 'A2 声明解析为 S1–S2（前置条件）');

  // 正：含 `### S_final` ⇒ 另返回 S_final
  const withFinal = `${pos}\n### S_final 收口\n`;
  eq(sorted(collectMilestones(withFinal)), ['S1', 'S2', 'S_final'], 'A3 含 ### S_final ⇒ 另返回 S_final');

  // 正：v1 真实病灶形（### S1.1–### S1.5 / ### S2.1–### S2.5 共 8 枚 → 应只有 S1、S2、S_final）
  const v1 = [
    '> 里程碑编号：S1–S2',
    '### S1 甲',
    '### S1.1 缺口（实读）',
    '### S1.2 设计',
    '### S1.3 落点文件',
    '### S1.4 验收判据',
    '### S1.5 收口纪律',
    '### S2 乙',
    '### S2.1 缺口（实读）',
    '### S2.5 收口纪律',
    '### S_final 收口：全量回归',
  ].join('\n');
  eq(sorted(collectMilestones(v1)), ['S1', 'S2', 'S_final'], 'A4 v1 病灶形：8 枚号收敛为 S1 / S2 / S_final 三枚');

  // 正：排期表行仍是结构性号
  const tableDoc = ['> 里程碑编号：S1–S2', '', '| Sx | 名称 | 完成判据 |', '|---|---|---|', '| S1 | 甲 | 判据甲 |', '| S2 | 乙 | 判据乙 |', '| S1.1 | 子 | 判据丙 |'].join('\n');
  eq(sorted(collectMilestones(tableDoc)), ['S1', 'S2'], 'A5 排期表行：S1.1 表行同样不作里程碑，S1/S2 仍收');

  // 反（G9）：无声明 ⇒ 既有行为逐字不变
  eq(sorted(collectMilestones('## M2.5 过渡')), ['M2.5'], 'A6 无声明 ## M2.5 过渡 ⇒ 仍是一枚 M2.5（G9）');
  eq(sorted(collectMilestones('## M2.5 过渡\n### M2.6 子节')), ['M2.5', 'M2.6'], 'A7 无声明时小数号仍按旧行为收（不误伤）');
  eq(sorted(collectMilestones('## M0 甲\n## M1 乙\n## S0 丙')), ['M0', 'M1'], 'A8 无声明 ⇒ 仍只认 M（旧行为）');

  // 边界：声明 S1–S3 时 S4 越界过滤、小数号过滤、正文轮次引用不误收
  const outOfRange = ['> 里程碑编号：S1–S3', '## S1 甲', '## S2 乙', '## S3 丙', '## S4 超范围', '### S2.1 小节'].join('\n');
  eq(sorted(collectMilestones(outOfRange)), ['S1', 'S2', 'S3'], 'A9 声明 S1–S3：## S4 越界与 ### S2.1 小数号均被过滤');

  const roundRef = ['> 里程碑编号：S1–S3', '承接 zx_20261222_2 的 S2 已落地', '## S1 甲'].join('\n');
  eq(sorted(collectMilestones(roundRef)), ['S1'], 'A10 正文轮次引用（zx_20261222_2 的 S2）不被误收');

  const declOnly = '> 里程碑编号：S1–S2\n';
  eq(sorted(collectMilestones(declOnly)), [], 'A11 只有声明行（端点不是里程碑）⇒ 空集');

  // 真文档：本方案 v2 只有 S1/S2/S3/S_final 四枚
  const real = read('plans/improve/zx_20261222_2.md');
  const realFound = sorted(collectMilestones(real));
  eq(realFound, ['S1', 'S2', 'S3', 'S_final'], 'A12 真文档 plans/improve/zx_20261222_2.md ⇒ 只有 S1 / S2 / S3 / S_final');
  ok(realFound.every((m) => !m.includes('.')), 'A13 真文档取号不含任何小数号伪里程碑');
}

/* ── B 文档 lint ────────────────────────────────────────────────────── */

function codesOf(doc: string): string[] {
  return lintPlanDoc(doc, { rootPlan: true }).map((i) => i.code).sort();
}
function messagesOf(doc: string): string[] {
  return lintPlanDoc(doc, { rootPlan: true }).map((i) => i.message);
}

function sectionB(): void {
  console.log('\n【B】lintPlanDoc：### S1.1 小节不再误判（G8）');

  // 正：`### S1` 内嵌 `### S1.1` 小节 + `**验收判据**`（判据在 S1 节内、小节之前）
  const lOk = [
    '> 里程碑编号：S1–S2',
    '',
    '### S1 甲',
    '',
    '**缺口**：实读缺口',
    '',
    '**验收判据**：',
    '',
    '- 新脚本 rr_zx_20261222_2_s3.ts 断言通过且退出码为 0',
    '',
    '### S1.1 小节',
    '',
    '- 小节内容',
    '',
    '### S2 乙',
    '',
    '**缺口**：实读缺口',
    '',
    '**验收判据**：',
    '',
    '- 新脚本 rr_zx_20261222_2_s3.ts 断言通过且退出码为 0',
  ].join('\n');
  eq(codesOf(lOk), [], 'B1 ### S1 内嵌 ### S1.1 小节 + **验收判据** ⇒ 不报空性也不报无完成判据');

  // 正：判据写成小节标题形 `### S1.1 验收判据` ⇒ 标题行收进 S1 节体，空性不再误报
  const lSubHead = [
    '> 里程碑编号：S1–S2',
    '',
    '### S1 甲',
    '',
    '**缺口**：实读缺口',
    '',
    '### S1.1 验收判据',
    '',
    '- 新脚本 rr_zx_20261222_2_s3.ts 断言通过且退出码为 0',
    '',
    '### S2 乙',
    '',
    '**验收判据**：',
    '',
    '- 新脚本 rr_zx_20261222_2_s3.ts 断言通过且退出码为 0',
  ].join('\n');
  ok(!codesOf(lSubHead).includes('vacuity_hint'), 'B2 ### S1.1 验收判据 小节标题 ⇒ 不再报空性（vacuity_hint）');

  // 反：`### S1.1` 不再被认作 S1 节头（旧实现会开出一个吃掉标题行的空节 ⇒ 报空性）
  const onlySub = ['> 里程碑编号：S1–S2', '', '### S1.1 验收判据', '', '- 新脚本 rr_zx_20261222_2_s3.ts 断言通过且退出码为 0'].join('\n');
  ok(!codesOf(onlySub).includes('vacuity_hint'), 'B3 只有 ### S1.1 时不再凭它开 S1 节（无空性误报）');
  eq(sorted(collectMilestones(onlySub)), [], 'B4 只有 ### S1.1 时 collectMilestones 为空集（小数号不作里程碑）');

  // 反：真缺判据的文档仍报（空性 + 无完成判据）
  const lMissing = [
    '> 里程碑编号：S1–S2',
    '',
    '### S1 甲',
    '',
    '**缺口**：实读缺口',
    '',
    '### S1.1 小节',
    '',
    '- 小节内容',
    '',
    '### S2 乙',
    '',
    '**缺口**：实读缺口',
  ].join('\n');
  const missingCodes = codesOf(lMissing);
  ok(missingCodes.includes('vacuity_hint'), 'B5 真缺判据 ⇒ 仍报空性（vacuity_hint）', missingCodes.join(','));
  ok(missingCodes.includes('milestone_brief_acceptance'), 'B6 真缺判据 ⇒ 仍报无完成判据（milestone_brief_acceptance）', missingCodes.join(','));
  ok(messagesOf(lMissing).some((m) => /章节 S1 /.test(m) || /里程碑 S1 /.test(m)), 'B7 真缺判据的告警指向 S1');
  ok(!messagesOf(lMissing).some((m) => /S1\.1/.test(m)), 'B8 告警文案里不出现伪里程碑 S1.1');

  // 边界：真章节 `### S2 …` 仍截断节体（S1 节没有标记时不能被 S2 的标记救回）
  const lCut = [
    '> 里程碑编号：S1–S2',
    '',
    '### S1 甲',
    '',
    '**缺口**：实读缺口',
    '',
    '### S2 乙',
    '',
    '**验收判据**：',
    '',
    '- 新脚本 rr_zx_20261222_2_s3.ts 断言通过且退出码为 0',
  ].join('\n');
  const cutCodes = codesOf(lCut);
  ok(cutCodes.includes('vacuity_hint'), 'B9 真章节 ### S2 仍截断节体（S1 缺标记仍报空性）', cutCodes.join(','));
  ok(messagesOf(lCut).some((m) => /章节 S1 /.test(m)), 'B10 被截断后的空性告警指向 S1（不是 S2）');

  // 边界：`## S2 乙`（h2）同样截断
  const lCutH2 = [
    '> 里程碑编号：S1–S2',
    '',
    '### S1 甲',
    '',
    '**缺口**：实读缺口',
    '',
    '## S2 乙',
    '',
    '**验收判据**：',
    '',
    '- 新脚本 rr_zx_20261222_2_s3.ts 断言通过且退出码为 0',
  ].join('\n');
  ok(codesOf(lCutH2).includes('vacuity_hint'), 'B11 ## S2 标题同样截断 S1 节体（不越界收标记）');

  // 正（真标本）：本方案 v2 文档 lint 零问题（S1–S3 的验收判据都在 ### Sx 节内）
  const real = read('plans/improve/zx_20261222_2.md');
  eq(codesOf(real), [], 'B12 真文档 plans/improve/zx_20261222_2.md lint 零问题（不再报空性/无完成判据）');
}

/* ── C 静态与 G9 钉点 ───────────────────────────────────────────────── */

function sectionC(): void {
  console.log('\n【C】静态接线与 G9 兼容钉点');

  const acct = read('apps/worker-ant-desktop/src/main/core/task-accounting.ts');
  ok(acct.includes("if (scheme && String(m[1] ?? '').includes('.')) continue;"),
    'C1 task-accounting：声明号段下小数 token 过滤在唯一取号口内');
  eq((acct.match(/export function collectMilestones\b/g) ?? []).length, 1,
    'C2 collectMilestones 仍唯一（未新增第二套取号口）');

  const lint = read('apps/worker-ant-desktop/src/main/core/plan-doc-lint.ts');
  ok(lint.includes('const SECTION_HEAD_RE = /^###\\s+(S\\d{1,2})(?![\\d.])/;'),
    'C3 SECTION_HEAD_RE 带负向前瞻 (?![\d.])');
  ok(lint.includes('const SUBSECTION_HEAD_RE = /^#{1,3}\\s+S\\d{1,2}\\.\\d+\\b/;'),
    'C4 SUBSECTION_HEAD_RE 在位（小节号标题不截断节体）');
  ok(/if \(SUBSECTION_HEAD_RE\.test\(line\)\) \{ cur\.body\.push\(line\); continue; \}/.test(lint),
    'C5 sSections：命中小节号标题时不截断当前节体');

  const brief = read('apps/worker-ant-desktop/src/main/core/plan-milestone-brief.ts');
  ok(brief.includes('(?!\\\\.\\\\d)'), 'C6 extractMilestoneBrief 的 (?!\\.\\d) 保护未被改动');
  ok(!brief.includes('SUBSECTION_HEAD_RE'), 'C7 lint 的小节号常量未渗进 brief 模块');

  // G9 钉点 1：无声明时 `## M2.5 过渡` 仍是一枚
  eq(sorted(collectMilestones('## M2.5 过渡')), ['M2.5'], 'C8 G9：无声明 ## M2.5 过渡 仍返回 [M2.5]');
  // G9 钉点 2：`### S1.1` 不被 S1 误认（extractMilestoneBrief）
  ok(extractMilestoneBrief('### S1.1 子项名\n内容', 'S1') === null,
    'C9 G9：extractMilestoneBrief(### S1.1 子项名, S1) === null');
  // 正向：S1 仍可抽出（防“一刀切全 null”）
  ok(extractMilestoneBrief('### S1 甲\n**验收判据**：\n- 判据甲', 'S1')?.title === '甲',
    'C10 extractMilestoneBrief(### S1 甲, S1) 仍抽出（未被误伤）');
}

function main(): void {
  console.log('zx_20261222_2 S3 受控回归：方案里程碑取号 · 文档 lint 小节号防误认');
  sectionA();
  sectionB();
  sectionC();
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
}

main();
