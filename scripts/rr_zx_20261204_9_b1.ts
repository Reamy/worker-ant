/**
 * zx_20261204_9 S4+S6「案」受控复跑：方案文档 lint（里程碑声明 / 父题面落点 / 空性提示）、
 * 拆解提示词硬规则、收口 [WARN] 接线。纯函数 + 源码静态钉，不触网、不碰开发库。
 *
 * 分组：
 *   A 里程碑声明：真解析器同源——`**里程碑编号**` 报、去掉 `**` 不报且 collectMilestones 0→S1–S9
 *   B 父题面落点：缺“排版”报、补“排版留专项轮”消失
 *   C 空性提示：`### S1` 无标记报、补“验收判据”消失
 *   D 提示词：含 plans/improve 追加硬规则；不含时任务描述后零追加（逐字节锚点）
 *   E 接线：control-finalize 收口走 lintPlanDoc/resolvePlanDocRows；task-decompose 走 planDocRuleOf
 *   Z build pins
 *
 * 运行：./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261204_9_b1.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { lintPlanDoc, isPlanDocTaskText, planDocRuleOf } from '../apps/worker-ant-desktop/src/main/core/plan-doc-lint.js';
import { buildDecomposePrompt } from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';
import { collectMilestones, parseMilestoneScheme } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';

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
const hasCode = (issues: Array<{ code: string }>, code: string): boolean => issues.some((i) => i.code === code);

/* ── A 里程碑声明 ───────────────────────────────────────────────────── */

function sectionA(): void {
  console.log('\n【A】里程碑声明（真解析器同源）');
  const sections = ['S1 甲', 'S2 乙', 'S3 丙', 'S4 丁', 'S5 戊', 'S6 己', 'S7 庚', 'S8 辛', 'S9 壬']
    .map((s) => `### ${s}`).join('\n');

  // 真反例：`**` 插在“里程碑编号”与冒号之间 ⇒ parseMilestoneScheme 仍 null。
  const buggy = `> **里程碑编号**：S1–S9\n${sections}\n`;
  eq(parseMilestoneScheme(buggy), null, 'A1 `> **里程碑编号**：S1–S9` 真解析器返回 null');
  ok(hasCode(lintPlanDoc(buggy), 'milestone_declaration'), 'A2 该形态必须报 milestone_declaration（不靠“含字样”宽松判据）');
  // A_20261205_7：声明行损坏时**从标题推断**同号段（仍由 A2 lint 报声明损坏，不静默丢号）。
  eq([...collectMilestones(buggy)].sort(), ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9'], 'A3 真取号口对 buggy 文本从标题推断 S1–S9（声明损坏不静默丢号）');

  // 去掉 `**` ⇒ 声明可解析，lint 该条消失；collectMilestones 0 → S1–S9。
  const fixed = buggy.replace('**里程碑编号**', '里程碑编号');
  ok(parseMilestoneScheme(fixed) !== null, 'A4 去掉 `**` 后声明可解析');
  ok(!hasCode(lintPlanDoc(fixed), 'milestone_declaration'), 'A5 去掉 `**` 后 milestone_declaration 消失');
  eq([...collectMilestones(fixed)].sort(), ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9'], 'A6 collectMilestones 由 0 变 S1–S9');

  // 反证：正文没有 S/M 号 ⇒ 不报（避免把纯中文方案误判）。
  ok(!hasCode(lintPlanDoc('### 第一阶段\n验收判据：可核对'), 'milestone_declaration'), 'A7 正文无 S/M 号 ⇒ 不报');

  // 真实方案文件对照：当前形态是否带 `**` 决定是否该报（文件若已被修正，则不报）。
  try {
    const real = fs.readFileSync(path.join(ROOT, 'plans/improve/zx_20261204_8.md'), 'utf-8');
    const shouldReport = real.includes('**里程碑编号**');
    eq(hasCode(lintPlanDoc(real), 'milestone_declaration'), shouldReport,
      `A8 真实 _8 文件：${shouldReport ? '仍带 `**` ⇒ 应报' : '已无 `**` ⇒ 不应报'}`);
  } catch {
    ok(true, 'A8 真实 _8 文件缺席 ⇒ 跳过（内联标本已覆盖解析器行为）');
  }
}

/* ── B 父题面落点 ───────────────────────────────────────────────────── */

function sectionB(): void {
  console.log('\n【B】父题面落点');
  const parent = '- 界面排版：列表页与详情页重排';
  const doc = '> 里程碑编号：S1–S1\n### S1 甲\n验收判据：可滚动';
  const issues = lintPlanDoc(doc, { parentDescription: parent });
  ok(hasCode(issues, 'parent_requirement'), 'B1 父题面含“界面排版”、文档无“排版” ⇒ parent_requirement');
  ok(issues.some((i) => i.code === 'parent_requirement' && i.message.includes('界面排版')), 'B2 告警点名缺失条目（界面排版）');

  const fixed = `${doc}\n\n排版留专项轮（本轮不做，已登记）。`;
  ok(!hasCode(lintPlanDoc(fixed, { parentDescription: parent }), 'parent_requirement'), 'B3 方案补“排版留专项轮”后该条消失');

  // 未传父描述 ⇒ 不猜、不报（非方案父任务路径）。
  ok(!hasCode(lintPlanDoc(doc), 'parent_requirement'), 'B4 未给 parentDescription ⇒ 不跑该判据');

  // 反证：父描述里没有 `- ` 条目 ⇒ 不报。
  ok(!hasCode(lintPlanDoc(doc, { parentDescription: '随便一段没有条目的说明' }), 'parent_requirement'), 'B5 父描述无条目 ⇒ 不报');
}

/* ── C 空性提示 ─────────────────────────────────────────────────────── */

function sectionC(): void {
  console.log('\n【C】空性提示（改前为假）');
  const bare = '### S1 甲\n做一点事，写得挺满。\n### S2 乙\n验收判据：可执行命令核实';
  const issues = lintPlanDoc(bare);
  eq(issues.filter((i) => i.code === 'vacuity_hint').length, 1, 'C1 仅 S1 缺标记 ⇒ 恰好 1 条 vacuity_hint');
  ok(issues.some((i) => i.code === 'vacuity_hint' && i.message.includes('S1')), 'C2 告警点名 S1');

  const fixed = '### S1 甲\n反例：改前此处无入口。\n### S2 乙\n验收判据：可执行命令核实';
  eq(lintPlanDoc(fixed).filter((i) => i.code === 'vacuity_hint').length, 0, 'C3 补“反例”后消失');

  // `### M1` 不在本轮判据面内（S4 明确只对 S 号章节）。
  eq(lintPlanDoc('### M1 甲\n做一点事').filter((i) => i.code === 'vacuity_hint').length, 0, 'C4 `### M1` 不判（本轮只覆盖 S 号章节）');
}

/* ── D 拆解提示词 ───────────────────────────────────────────────────── */

function sectionD(): void {
  console.log('\n【D】拆解提示词硬规则');
  eq(isPlanDocTaskText('按 plans/improve/zx_demo.md 产出'), true, 'D1 含 plans/improve ⇒ 方案任务');
  eq(isPlanDocTaskText('命名规则 zx_YYYYMMDD_N'), true, 'D2 含命名规则 ⇒ 方案任务');
  eq(isPlanDocTaskText('做一件事'), false, 'D3 普通任务 ⇒ 非方案任务');

  // 未命中：planDocRuleOf 逐字节为空。
  eq(planDocRuleOf('做一件事'), '', 'D4 未命中时规则段为空串（零字节追加）');
  const plain = buildDecomposePrompt('做一件事');
  ok(!plain.includes('方案文档硬规则'), 'D5 未命中时提示词无“方案文档硬规则”');
  ok(plain.includes('任务描述：做一件事\n\n请以JSON数组格式返回'),
    'D6 未命中时任务描述后**直接**接固定正文（无任何条件段插入）');

  // 命中：追加硬规则三段要求。
  const desc = '请按 plans/improve/zx_demo.md 产出方案';
  const p = buildDecomposePrompt(desc);
  ok(p.includes('方案文档硬规则'), 'D7 含 plans/improve ⇒ 出现方案文档硬规则');
  ok(p.includes('里程碑编号：<实际号段>'), 'D8 规则要求可解析声明行');
  ok(p.includes('plans/improve/zx_YYYYMMDD_N/'), 'D9 规则限定中间稿目录');
  ok(p.includes('父要求逐条对照表') && p.includes('反例行'), 'D10 规则要求父要求对照表与每里程碑反例行');
  ok(p.includes(desc), 'D11 题面原文仍逐字保留');
}

/* ── E 接线 ─────────────────────────────────────────────────────────── */

function sectionE(): void {
  console.log('\n【E】接线（收口 + 提示词）');
  const cf = readSrc('core/tools/control-finalize.ts');
  const td = readSrc('core/task-decompose.ts');
  const pl = readSrc('core/plan-doc-lint.ts');
  ok(cf.includes('isPlanDocTaskText(planDesc)'), 'E1 收口按方案任务判据进入 lint');
  // zx_20261206_3 S1：文档口复用不变，但**只认顶层终稿**（中间稿在子目录，不参与登板取号）。
  //   旧断言钉的是 `resolvePlanDocRows(db, taskId)` 的字面串；此处重定向到更强的新形状，不放宽。
  ok(cf.includes('resolvePlanDocRows(db, taskId, { topLevelOnly: true })'), 'E2 取文档口复用 resolvePlanDocRows 且只认顶层终稿（不另写“找文档”）');
  ok(cf.includes('lintPlanDoc(docTexts.join'), 'E3 收口调用统一 lint 实现');
  ok(cf.includes('checks.push(`[WARN] ${issue.message}`)'), 'E4 只以 [WARN] 入账（不阻断、不改分）');
  ok(td.includes('planDocRuleOf(taskDescription)') && td.includes('${planDocRule}'), 'E5 拆解提示词走 planDocRuleOf 条件追加');
  // zx_20261204_10 S1：lint 还要复用 `collectMilestones`（判据补抽），故按“从真源模块具名引入 parseMilestoneScheme”断言，
  //   不钉死整行字面量（更强真源：只要引入的是同一个解析器，多引一个同源函数不算分家）。
  ok(/import \{[^}]*\bparseMilestoneScheme\b[^}]*\} from '\.\/task-accounting\.js'/.test(pl), 'E6 声明判据直接复用真解析器');
  ok(!pl.includes('里程碑编号\\s*[：:]'), 'E7 未另写第二份声明解析正则');
  eq((pl.match(/export function lintPlanDoc\b/g) ?? []).length, 1, 'E8 lintPlanDoc 只有一处实现');
}

function main(): void {
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(ROOT, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
