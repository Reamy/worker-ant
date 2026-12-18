/**
 * rr_zx_20261218_13_b1 —— 修复轮 B1（M-18）：验收判据抽取「引导行」不入判据 + 回显对齐两侧。
 *
 * 正例：`1. 新 scripts/…：` 下接嵌套子项 ⇒ 判据只含子项（4 条），回显 4 条 → verified=true；
 * 反例：无子项的冒号结尾判据保留；真正缺回显仍标 criteria_echo_missing；
 * 并存：failed 非空且 echo 缺失时 payload 两账都在（failed 仍列明确未达）。
 */
import { checkBuildPins } from './lib/rr-pins.js';
import { extractMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';
import { alignChecksToCriteria, buildAcceptanceCheckPayload } from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';
import fs from 'node:fs';
import path from 'node:path';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);
}

const S1_DOC = `# 方案

> 里程碑编号：S1–S1

## 4. S1 任务记忆回执

### 4.3 验收判据

1. 新 \`scripts/rr_zx_20261218_12_s1.ts\`：
   - （正）内存库造 3 条注入记录 ⇒ 降序返回 3 条、excerpt ≤60 字、total=3、不改库；
   - （正）提交一次「误导了」⇒ 行 +1 且 verdict=misled；
   - （反）任务 paused ⇒ 回执姿态纯判据 false；无注入 ⇒ items=[]；
   - （反）旧库缺表 ⇒ 读口 readable:false 不抛。
2. 静态接线：TaskInjectionBillCard.tsx 仍调既有 memory:feedback 且只用 helped/misled。
3. 受影响既有 rr 全绿。
4. 本里程碑有对应本地提交。
`;

const NO_CHILD_DOC = `# 方案

> 里程碑编号：S1–S1

## 4. S1 无子项

### 4.3 验收判据

1. 新 rr 直引纯函数。
2. 某条冒号结尾判据：
3. desktop typecheck + build 通过。
`;

function groupExtraction(): void {
  console.log('\n【A】引导行不入判据（两侧标本）');
  const b = extractMilestoneBrief(S1_DOC, 'S1');
  const lines = (b?.acceptance ?? '').split('\n').filter(Boolean);
  eq(lines.length, 7, 'A1 引导行不入 + 4 子项 + 3 其余 = 7 条判据（引导行不入）');
  ok(!lines.some((l) => l.startsWith('新 `scripts/rr_zx_20261218_12_s1.ts`')), 'A2 引导行文本不在判据里');
  ok(lines.some((l) => l.includes('（正）内存库造 3 条')) && lines.some((l) => l.includes('（反）旧库缺表')), 'A3 4 个嵌套子项仍逐条收入');
  ok(lines.some((l) => l.includes('静态接线')) && lines.some((l) => l.includes('本里程碑有对应本地提交')), 'A4 其余编号项仍收入');

  const b2 = extractMilestoneBrief(NO_CHILD_DOC, 'S1');
  const lines2 = (b2?.acceptance ?? '').split('\n').filter(Boolean);
  eq(lines2.length, 3, 'A5 无子项的既有判据不误吞（3 条照旧）');
  ok(lines2.some((l) => l.includes('某条冒号结尾判据：')), 'A6 冒号结尾但无子项 ⇒ 保留为判据');
}

function groupEcho(): void {
  console.log('\n【B】回显对齐：引导行修正后 4 条判据可对齐；真缺回显仍拦；failed 与未判成并存');
  const order = ['（正）甲', '（正）乙', '（反）丙', '（反）丁'];
  const checks = order.map((criterion) => ({ criterion, passed: true }));
  const aligned = alignChecksToCriteria(checks as never, order);
  eq(aligned.echoMissing, 0, 'B1 4 条回显 4 条 ⇒ echoMissing=0');
  const payload = buildAcceptanceCheckPayload(checks as never, '2026-12-19T00:00:00.000Z', order);
  ok(payload.verified === true && payload.criteria_total === 4 && payload.passed_total === 4, 'B2 4/4 判成交（verified=true）');

  const shortOrder = ['判据甲', '判据乙', '判据丙'];
  const shortChecks = [
    { criterion: '判据甲', passed: false, reason: '未做' },
    { criterion: '判据乙', passed: true },
  ];
  const al2 = alignChecksToCriteria(shortChecks as never, shortOrder);
  eq(al2.echoMissing, 1, 'B3 输入 3 条模型回 2 条 ⇒ echoMissing=1（真缺回显仍拦）');
  const p2 = buildAcceptanceCheckPayload(shortChecks as never, '2026-12-19T00:00:00.000Z', shortOrder);
  ok(p2.verified === false && p2.reason === 'criteria_echo_missing', 'B4 真缺回显 ⇒ verified=false / criteria_echo_missing');
  ok((p2.failed ?? []).some((f) => f.criterion === '判据甲' && f.reason === '未做'), 'B5 echo 缺失时 failed[] 仍保留明确失败项（不掩盖）');
}

function groupStatic(): void {
  console.log('\n【C】静态接线');
  const src = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.ts'), 'utf-8');
  ok(src.includes('isNestedGroupLead') && src.includes('if (isNestedGroupLead(lines, j)) continue;'), 'C1 引导行跳过接线在册');
  ok(src.includes('isNestedGroupLead(lines: readonly string[], idx: number)'), 'C2 纯判据函数在册');
}

function main(): void {
  console.log('== zx_20261218_13 B1: 验收判据引导行不入判据 ==');
  checkBuildPins(ok);
  groupExtraction();
  groupEcho();
  groupStatic();
  console.log(`\n[rr_zx_20261218_13_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
