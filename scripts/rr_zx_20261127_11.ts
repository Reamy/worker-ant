/**
 * zx_20261127_11「准·扩」受控复跑：里程碑识别的收紧（位数/轮次引用）与声明式扩宽（S0–S4）。
 *
 * 分组：
 *   A 收紧：垃圾大号、轮次条目引用、真号不丢
 *   B 扩宽：声明式号段（前缀/范围/声明优先/无声明回 M）
 *   C 承接：标题认号与"谁还没承接"的前缀推断
 *   D 接线：两条文档扫描走同一个取号口
 *   Z build pins
 *
 * 纯函数 + 内存库，不触网。
 */
import path from 'node:path';
import fs from 'node:fs';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  collectMilestones,
  isMilestoneRoundRef,
  milestoneFromTitle,
  milestoneOwnLabel,
  milestonePrefixOf,
  parseMilestoneScheme,
  unclaimedMilestones,
} from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';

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
const DESKTOP_SRC = path.join(root, 'apps/worker-ant-desktop/src/main');
const readSrc = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(DESKTOP_SRC, rel), 'utf-8')).join('\n');
const sorted = (s: Set<string>): string[] => [...s].sort();

/* ── A「准」────────────────────────────────────────────────────────────── */

function sectionA(): void {
  console.log('\n【A】收紧误报');

  eq(sorted(collectMilestones('## M0 筑基\n## M1 接线')), ['M0', 'M1'], 'A1 正常 M 号照旧抽出');

  // 真库 189 行真号必须一枚不丢
  const real: string[] = [];
  for (let i = 0; i <= 10; i++) real.push(`M${i}`);
  eq(sorted(collectMilestones(real.map((m) => `## ${m} 标题`).join('\n'))), [...real].sort(), 'A2 M0–M10 十一枚全部仍在（不误伤真号）');

  // 垃圾大号（真库板 2255cd37 的 4 行）
  for (const bad of ['M2026', 'M2569', 'M33333', 'M333333']) {
    eq(sorted(collectMilestones(`## ${bad} 计划`)), [], `A3-${bad} 3 位以上一律不是里程碑`);
  }

  // 轮次条目引用（真库 39f50525 的 M6 就是这么来的）
  eq(sorted(collectMilestones('界**（`zx_20261106_3` M6 已落地）：只有父 failed 才')), [], 'A4 轮次引用里的 M6 不算里程碑');
  eq(sorted(collectMilestones('上一轮见 zx_20261115_2。本轮 M4 完成')), ['M4'], 'A5 轮次号在**上一句**里 ⇒ 不影响本句的 M4');
  eq(sorted(collectMilestones('M4 已完成（承接 zx_20261115_2）')), ['M4'], 'A6 轮次号在**号之后** ⇒ M4 仍成立');
  eq(sorted(collectMilestones('zx_20261115_2` M4–M6 全部落地')), [], 'A7 轮次号紧邻在号前 ⇒ M4/M6 都不算');

  // 小数段（zx_20261027_1 M1 的既有语义）
  eq(sorted(collectMilestones('## M2.5 过渡')), ['M2.5'], 'A8 小数段仍是一枚');

  // 纯函数边界
  ok(isMilestoneRoundRef('zx_20260101_1 M3', 15), 'A9 isMilestoneRoundRef 直判（是）');
  ok(!isMilestoneRoundRef('前面没什么事 M3', 7), 'A10 isMilestoneRoundRef 直判（否）');
  eq(sorted(collectMilestones('')), [], 'A11 空文本 ⇒ 空集');
}

/* ── B「扩」────────────────────────────────────────────────────────────── */

function sectionB(): void {
  console.log('\n【B】声明式扩宽');

  const doc = '> 里程碑编号：S0–S4\n\n## S0 甲\n## S1 乙\n## S2 丙\n## S3 丁\n## S4 戊\n';
  eq(sorted(collectMilestones(doc)), ['S0', 'S1', 'S2', 'S3', 'S4'], 'B1 声明 S0–S4 ⇒ 抽到五枚阶段');

  eq(parseMilestoneScheme('> 里程碑编号：S0–S2'), { prefix: 'S', min: 0, max: 2 }, 'B2 声明解析（全角破折号）');
  eq(parseMilestoneScheme('里程碑编号: M0-M5'), { prefix: 'M', min: 0, max: 5 }, 'B3 声明解析（半角连字符）');
  eq(parseMilestoneScheme('> 里程碑编号：S0–M4'), null, 'B4 两端前缀不一致 ⇒ 声明无效（不认）');
  eq(parseMilestoneScheme('没有这句话'), null, 'B5 无声明 ⇒ null');

  eq(sorted(collectMilestones('> 里程碑编号：S0–S2\n## S0 甲\n## S2 丙\n## S4 超范围')), ['S0', 'S2'], 'B6 范围生效：声明外的 S4 不抽');

  eq(sorted(collectMilestones('> 里程碑编号：S0–S4\n## S0 甲\n## M0 旧号')), ['S0'], 'B7 声明优先：正文里的 M0 **不混抽**');

  eq(sorted(collectMilestones('## M0 甲\n## M1 乙\n## S0 丙')), ['M0', 'M1'], 'B8 无声明 ⇒ 仍只认 M（逐字回旧行为）');

  eq(sorted(collectMilestones('> 里程碑编号：S0–M4\n## M0 甲')), ['M0'], 'B9 声明无效时回落到 M');
}

/* ── C「承」────────────────────────────────────────────────────────────── */

function sectionC(): void {
  console.log('\n【C】承接侧认号');

  eq(milestoneFromTitle('S0 实施：分号归一化 + 界面立闸', ['S']), 'S0', 'C1 给了前缀集 ⇒ 认得出 S0');
  eq(milestoneFromTitle('S0 实施：分号归一化'), null, 'C2 不给前缀集 ⇒ 不猜（仍只认 M）');
  eq(milestoneFromTitle('M1 实施：原语迁移'), 'M1', 'C3 缺省仍认 M（旧行为）');
  eq(milestoneOwnLabel('V2 升级方案', ['S']), null, 'C4 别的前缀不会被误认成里程碑');
  eq(sorted(milestonePrefixOf(['S0', 'S1', 'M2'])), ['M', 'S'], 'C5 前缀提取');

  eq(unclaimedMilestones(['S0', 'S1'], ['S0 实施：甲', '界面优化']), ['S1'], 'C6 S 号段下能认出"谁没承接"');
  eq(unclaimedMilestones(['M0'], ['M0 实施：甲']), [], 'C7 M 号段行为不变');
  eq(unclaimedMilestones(['S0'], ['V2 升级']), ['S0'], 'C8 反证：无关标题不会被当成承接者');
}

/* ── D「接线」──────────────────────────────────────────────────────────── */

function sectionD(): void {
  console.log('\n【D】接线');
  const cf = readSrc('core/tools/control-finalize.ts');
  const admin = readSrc('ipc/admin.ipc.ts');
  const bf = readSrc('core/plan-milestone-backfill.ts');
  ok(cf.includes('for (const ms of collectMilestones(c)) found.add(ms)'), 'D1 收口侧文档扫描走统一取号口');
  // zx_20261206_1 S19：手工回填抽到唯一实现；断言按符号重定向到新真源。
  ok(bf.includes('for (const ms of collectMilestones(c)) found.add(ms)'), 'D2 手工回填侧同样走统一取号口');
  ok(admin.includes('backfillPlanMilestones'), 'D2b 手工回填委托唯一实现');
  ok(readSrc('core/task-accounting.ts').includes('export function collectMilestones'), 'D3 取号口只有一处实现');
  ok(!/const re = milestoneTokenRegex\(\);\s*let mm;/.test(cf) && !/const re = milestoneTokenRegex\(\);\s*let mm;/.test(admin),
    'D4 两处不再各自 `new RegExp` 循环');
}

/* ── E「扫」────────────────────────────────────────────────────────────── */

function sectionE(): void {
  console.log('\n【E】重新扫描方案的 GUI 入口（B4）');
  // zx_20261128_1 §14 第 3 步：里程碑取数/写口已收进 useMilestoneBoard.ts —— 判据按**两处合计**。
  const td = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'), 'utf-8')
    + '\n' + fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts'), 'utf-8');
  // zx_20261128_1 片 2：两张卡已搬到 components/task/TaskMilestones.tsx —— 判据按**两处合计**。
  // zx_20261128_1 §14 第 3 步：取数与写口已收进 useMilestoneBoard.ts —— E2–E5 按**两处合计**判。
  const tm = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/components/task/TaskMilestones.tsx'), 'utf-8')
    + '\n' + fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/renderer/src/hooks/useMilestoneBoard.ts'), 'utf-8');
  eq(((td + tm).match(/重新扫描方案/g) ?? []).length >= 2, true, 'E1 卡片两态都给了入口（已登板 / 未登板）');
  // zx_20261130_3：回填返回值加 docCount（分因文案需要）——E2 重钉新形，仍钉"走既有 IPC、不新造通道"。
  ok(/invoke<\{ registered: string\[\]; linked: number; docCount: number; pruned\?: string\[\] \}>\('plan:backfill'/.test(td), 'E2 走既有 IPC plan:backfill（不新造通道；回传 docCount + pruned 对账）');
  // zx_20261130_3：单句"未检出里程碑号"已按文档数拆成两支——E3 重钉双支（无文档 / 有文档无号），强于旧单串。
  ok(td.includes('均未挂任何方案文档') && td.includes('未检出里程碑号'), 'E3 扫不到时分因如实说（无文档 / 有文档无号，不是静默空转）');
  ok(td.includes('> 里程碑编号：S0–S4'), 'E4 提示里给出声明式写法（与 B2 的声明语法同源）');
  ok(td.includes('setPlanTick((x) => x + 1)'), 'E5 扫描后刷新看板（复用既有重载触发）');
}

function main(): void {
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
