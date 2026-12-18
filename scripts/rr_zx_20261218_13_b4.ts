/**
 * rr_zx_20261218_13_b4 —— 修复轮 B4（M-17）：里程碑依赖解析补全 + 收口任务空依赖防误跑。
 *
 * A `extractMilestoneBrief` 依赖解析：
 *   - `**依赖：**S1–S7`（冒号在粗体内）+ 号段展开 ⇒ S1..S7；
 *   - `depends_on：S1, S2` / `**依赖**：S1` 兼容；
 *   - 排期表首格 `S8（S_final）` 括注可命中，依赖列 S1–S7 展开；
 *   - 既有 zx_20261218_12.md 的 S8 实文可解析出 7 个前置（真标本回归）；
 *   - 正文里的「依赖：…S9」不被误当依赖声明（反侧）。
 * B `finalMilestoneDepGuard`：收口/最终里程碑空依赖且还有其它里程碑 ⇒ block；有依赖/非收口/单里程碑 ⇒ 不拦。
 * C 静态接线：hook 调用 guard 并带显式确认；brief 支持 `depends_on` / boldInside。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { extractMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';
import { finalMilestoneDepGuard } from '../apps/worker-ant-desktop/src/main/core/milestone-dep-guard.js';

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

function docWithS8(depLine: string): string {
  return `# 方案

> 里程碑编号：S1–S8

## 11. S8（S_final）收口：全量回归与验收闭环

${depLine}

正文：依赖：S9 是示例，不算。
`;
}

function groupA(): void {
  console.log('\n【A】依赖解析（冒号在内/下划线/号段/排期表括注）');
  const b1 = extractMilestoneBrief(docWithS8('**依赖：**S1–S7（全部前序）'), 'S8');
  eq(b1?.dependsOn, ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'], 'A1 `**依赖：**S1–S7` 展开为 S1..S7');
  const b2 = extractMilestoneBrief(docWithS8('depends_on：S1, S2'), 'S8');
  eq(b2?.dependsOn, ['S1', 'S2'], 'A2 `depends_on：S1, S2` 识别（下划线变体）');
  const b3 = extractMilestoneBrief(docWithS8('**依赖**：S1'), 'S8');
  eq(b3?.dependsOn, ['S1'], 'A3 旧写法 `**依赖**：S1` 保持');
  const b4 = extractMilestoneBrief(docWithS8('**依赖：**S1–S3'), 'S8');
  eq(b4?.dependsOn, ['S1', 'S2', 'S3'], 'A4 号段不同端点（S1–S3）按前缀展开');
  eq(extractMilestoneBrief(docWithS8('**依赖：**S8'), 'S8')?.dependsOn, [], 'A5 去自身（只剩 S8 ⇒ 空）');

  // 排期表首格括注 S8（S_final）
  const tableDoc = `# 方案

> 里程碑编号：S1–S8

## 3. 总览

| 里程碑 | 名称 | 依赖 |
| --- | --- | --- |
| S1 | 甲 | 无 |
| S8（S_final） | 收口 | S1–S7 |

## 11. S8（S_final）收口：全量回归

无依赖声明行。
`;
  const bt = extractMilestoneBrief(tableDoc, 'S8');
  eq(bt?.dependsOn, ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'], 'A6 排期表首格 `S8（S_final）` 命中并按依赖列展开');
  ok(bt?.title === '收口', 'A7 排期表标题仍取主题列', String(bt?.title ?? ''));

  // 真标本：本轮 zx_20261218_12.md 的 S8
  const real = fs.readFileSync(path.join(ROOT, 'plans/improve/zx_20261218_12.md'), 'utf8');
  const br = extractMilestoneBrief(real, 'S8');
  eq(br?.dependsOn, ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'], 'A8 ★真标本 zx_20261218_12.md S8 可解析 7 个前置（旧实现为空）');
}

function groupB(): void {
  console.log('\n【B】finalMilestoneDepGuard 两侧');
  ok(finalMilestoneDepGuard({ milestone: 'S8', title: '收口：全量回归', dependsOn: [], otherMilestoneCount: 7 }).block,
    'B1 收口任务空依赖且还有其它里程碑 ⇒ 拦');
  ok(finalMilestoneDepGuard({ milestone: 'S_final', title: '收尾', dependsOn: [], otherMilestoneCount: 2 }).block,
    'B2 S_final 标题同样拦');
  ok(!finalMilestoneDepGuard({ milestone: 'S8', title: '收口：全量回归', dependsOn: ['S1'], otherMilestoneCount: 7 }).block,
    'B3 有依赖 ⇒ 不拦');
  ok(!finalMilestoneDepGuard({ milestone: 'S2', title: '记忆回执效果上屏', dependsOn: [], otherMilestoneCount: 7 }).block,
    'B4 普通标题空依赖 ⇒ 不拦（不误伤真实无依赖）');
  ok(!finalMilestoneDepGuard({ milestone: 'S8', title: '收口', dependsOn: [], otherMilestoneCount: 0 }).block,
    'B5 仅一个里程碑 ⇒ 不拦');
  ok(String(finalMilestoneDepGuard({ milestone: 'S8', title: '收口', dependsOn: [], otherMilestoneCount: 7 }).reason).includes('未解析出前置依赖'),
    'B6 拒绝理由可读（含修正出路）');
}

function groupC(): void {
  console.log('\n【C】静态接线');
  const brief = stripKeepingLines(fs.readFileSync(path.join(ROOT, A, 'src/main/core/plan-milestone-brief.ts'), 'utf8')).join('\n');
  ok(brief.includes('depends_on') && brief.includes('boldInsideRe') && brief.includes('rangeRe'),
    'C1 depends_on / boldInside / range 接线在册');
  const hook = stripKeepingLines(fs.readFileSync(path.join(ROOT, A, 'renderer/src/hooks/useMilestoneBoard.ts'), 'utf8')).join('\n');
  ok(hook.includes('finalMilestoneDepGuard({ milestone: m, title: brief.title, dependsOn: depMs') &&
     hook.includes('confirmDialog({') && hook.includes('仍要按「无前置依赖」创建吗？'),
    'C2 建单前调 guard 并需显式确认（默认不直接建）');
}

function main(): void {
  console.log('== zx_20261218_13 B4: 依赖解析补全 + 收口空依赖防误跑 ==');
  checkBuildPins(ok);
  groupA();
  groupB();
  groupC();
  console.log(`\n[rr_zx_20261218_13_b4] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
