/**
 * zx_20261123_2 「见·核」受控复跑。
 *
 * 来源：怡寿里两轮任务复盘——
 *   OSS 对接 `6f8b6f33`（63 步 / 探索拒绝 14 次 / 600 条历史文件未迁移）
 *   SMS 对接 `1effdead`（131 步 / 误派生 9170 修复任务 / 4 仓改动未提交仍标 completed）
 *
 * 分组（与方案 §三 批次一一对应）：
 *   A「见」收口显式列出**本任务自有**未提交文件（纯函数两侧标本 + 接线语句形状）
 *   B「核」「待核实」类延后项不自动立项（两侧标本 + 收口合并语句）
 *   C「钉」build 标识与方案/复跑脚本在册（checkBuildPins P1–P6）
 *
 * 纪律（承 CLAUDE.md 与 auto-memory）：
 *   · 直引生产函数；被删/改名即编译期失败。
 *   · 两侧标本同试；计数器类断言给 0→N 的正面值。
 *   · 断言文案不含失败字形；不以轮次字面量做等值断言。
 */
import path from 'node:path';
import fs from 'node:fs';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { computeOwnedDirty, ownedDirtyWarnLine } from '../apps/worker-ant-desktop/src/main/core/task-file-ledger.js';
import { extractDeferredItems } from '../apps/worker-ant-desktop/src/main/core/verification-issues.js';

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
const A = 'apps/worker-ant-desktop';

function srcText(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');
}
function codeHas(rel: string, needle: string, label: string): void {
  ok(srcText(rel).includes(needle), label, needle);
}

console.log('\n【A「见」本任务自有未提交文件】');
{
  const fakeRoot = path.resolve('/tmp/wa-rr-zx_20261123_2-owned');
  const ownedA = path.resolve(fakeRoot, 'src/a.ts');
  const ownedB = path.resolve(fakeRoot, 'src/b.ts');
  const dirt = [{ root: fakeRoot, lines: [' M src/a.ts', '?? src/other.ts'] }];
  // 正面：自有且脏 → 命中 1 个（从 0 变 1）
  eq(computeOwnedDirty([ownedA, ownedB], dirt), [ownedA], 'A1 自有且脏的路径被认出（0→1）');
  // 反面：脏的是别人的文件 → 空
  eq(computeOwnedDirty([ownedB], dirt), [], 'A2 他人脏文件不计入本任务');
  // 反面：无脏 → 空
  eq(computeOwnedDirty([ownedA, ownedB], []), [], 'A3 工作树干净 ⇒ 空');
  // 提示行：空不出行；非空出行且带 WARN 与条数
  eq(ownedDirtyWarnLine([]), null, 'A4 无自有脏文件 ⇒ 不出提示行');
  const line = ownedDirtyWarnLine([ownedA]);
  ok(!!line && line.startsWith('[WARN]') && line.includes('本任务自有 1 个文件未提交'), 'A5 有自有脏文件 ⇒ WARN 且带条数', line || '(null)');
  // 接线：两个收口出口都调用了 ownedDirtyCheckLine(db, taskId, workingDir)
  codeHas(`${A}/src/main/core/tools/control-finalize.ts`, 'ownedDirtyCheckLine(db, taskId, workingDir)', 'A6 finalize 出口接线');
  codeHas(`${A}/src/main/core/exec-finalize.ts`, 'ownedDirtyCheckLine(db, taskId, workingDir)', 'A7 run_close 出口接线');
  // 口径唯一：提交闸复用同一纯函数（不再内联第二份计算）
  codeHas(`${A}/src/main/core/task-file-ledger.ts`, 'computeOwnedDirty(input.owned, input.dirt)', 'A8 提交闸与收口提示同源');
}

console.log('\n【B「核」待核实类延后项不立项】');
{
  // 正面：待核实 + 核实遗漏，无"未实现/缺失"等可修信号 ⇒ advisories，不进 items
  const r1 = extractDeferredItems(['- 留待核实：9170 小程序注册（收口核对列为核实遗漏项）']);
  eq(r1.items, [], 'B1 待核实项不进 items（不派生修复）');
  eq(r1.advisories.length, 1, 'B2 待核实项进 advisories（从 0 变 1）');
  // 反面：真正的"留到后续补齐 X 缺失"仍立项
  const r2 = extractDeferredItems(['- 留到后续补齐导出功能缺失']);
  eq(r2.items.length, 1, 'B3 真缺口仍进 items');
  eq(r2.advisories.length, 0, 'B4 真缺口不进 advisories');
  // 两侧同句：既说待核实又说"未实现" ⇒ 可修优先，仍立项
  const r3 = extractDeferredItems(['- 留待核实，但登录接口未实现']);
  eq(r3.items.length, 1, 'B5 同句含可修信号 ⇒ 仍立项');
  eq(r3.advisories.length, 0, 'B6 同句含可修信号 ⇒ 不进 advisories');
  // 已完成/已作废行仍跳过
  const r4 = extractDeferredItems(['- 已完成导出，留到 B2']);
  eq(r4.items.length, 0, 'B7 已完成行仍跳过');
  // 交接项仍归 handoff（未回归）
  const r5 = extractDeferredItems(['- 留待子任务「后端测试」补齐']);
  eq(r5.items.length, 0, 'B8 交接项不进 items');
  eq(r5.handoffItems.length, 1, 'B9 交接项仍归 handoff');
  // 收口把 deferred.advisories 并入 advisories（只登记不立项）
  codeHas(`${A}/src/main/core/tools/control-finalize.ts`, '...deferred.advisories', 'B10 收口合并 deferred.advisories');
}

console.log('\n【C「钉」build 标识与在册】');
{
  const distDir = path.join(root, A, 'dist');
  checkBuildPins(ok, fs.existsSync(distDir) ? { distDir } : {});
}

console.log(`\n===== zx_20261123_2 汇总：${pass} pass / ${fail} fail =====`);
if (fail > 0) process.exit(1);
