/**
 * zx_20261218_4 B1 受控回归 —— M-18 验收判据抽取不被嵌套子项截断。
 *
 * 病根：`plan-milestone-brief.ts` 的 `acceptanceFromSection` 把缩进 ≥2 的嵌套子项
 *   （`   - **M-01 回放**：…`）当成「下一个字段行」而 break ⇒ S2/S3 子任务验收判据只剩首行
 *   （「`scripts/rr_zx_20261218_3_s2.ts`：」），验收 1/1 无判别力。
 * 改法：仅顶层（缩进 ≤1）字段行打断判据；嵌套子项经 `listItemText` 收入；`plan-doc-lint` 新增
 *   `acceptance_too_short` 提示疑似截断。
 */
import { checkBuildPins } from './lib/rr-pins.js';
import { extractMilestoneBrief } from '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.js';
import { lintPlanDoc } from '../apps/worker-ant-desktop/src/main/core/plan-doc-lint.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);
}

const S2_DOC = `# 方案

> 里程碑编号：S1–S2

## 5. S2 拒绝文案同源 + 内联解释器同判

### 5.3 验收判据

1. \`scripts/rr_zx_20261218_3_s2.ts\`：
   - **M-01 回放**：拒绝文案不含 /tmp
   - **M-02 回放**：python3 -c 同计同拒
2. 既有影响面 rr 全绿：\`rr_zx_20261216_1_b3.ts\`
3. desktop \`pnpm typecheck\` + \`pnpm build\` 通过。
4. 本里程碑有对应本地 git 提交。

- **回滚**：恢复旧版文案
- **依赖**：S1
`;

const S1_DOC = `# 方案

> 里程碑编号：S1

## 4. S1 零产出只读链升级闸

### 4.3 验收判据

1. 新 rr 直引纯函数。
2. 既有影响面 rr 全绿。
3. desktop typecheck + build 通过。

- **回滚**：恢复旧版 step-budget.ts
`;

function groupExtraction(): void {
  console.log('\n【A】验收判据抽取');
  const s2 = extractMilestoneBrief(S2_DOC, 'S2');
  ok(!!s2, 'A1 S2 简报可抽取');
  const acc = s2?.acceptance ?? '';
  ok(acc.includes('M-01 回放') && acc.includes('M-02 回放'), 'A2 嵌套子项 M-01/M-02 收入判据（不再被截断）', acc.slice(0, 120));
  ok(acc.includes('既有影响面 rr 全绿') && acc.includes('rr_zx_20261216_1_b3'), 'A3 编号后续项收入');
  ok(acc.includes('typecheck') && acc.includes('git 提交'), 'A4 第 3/4 项收入');
  ok(!acc.includes('回滚') && !acc.includes('依赖：S1'), 'A5 顶层字段行仍截断（不吞回滚/依赖）', acc.slice(-80));

  const s1 = extractMilestoneBrief(S1_DOC, 'S1');
  ok(!!s1 && s1.acceptance.includes('新 rr 直引纯函数') && s1.acceptance.includes('typecheck')
    && !s1.acceptance.includes('回滚'), 'A6 无嵌套子项的既有写法照旧全收');
}

function groupLint(): void {
  console.log('\n【B】acceptance_too_short lint');
  const stubDoc = `# 方案

> 里程碑编号：S1

## 1. S1 名称

- **验收判据**：\`scripts/x.ts\`：
- **回滚**：恢复
`;
  const stubs = lintPlanDoc(stubDoc).filter((i) => i.code === 'acceptance_too_short');
  eq(stubs.length, 1, 'B1 只剩标题+冒号的截断判据被 acceptance_too_short 命中');

  const fullDoc = `# 方案

> 里程碑编号：S1

## 1. S1 名称

- **验收判据**：
- 需通过 typecheck 与全量回归
- **回滚**：恢复
`;
  eq(lintPlanDoc(fullDoc).filter((i) => i.code === 'acceptance_too_short').length, 0, 'B2 完整判据不命中（反侧标本）');
  eq(lintPlanDoc(S2_DOC).filter((i) => i.code === 'acceptance_too_short').length, 0, 'B3 S2 真实形（嵌套子项）不命中');
}

function groupStatic(): void {
  console.log('\n【C】静态接线');
  const fs = require('node:fs') as typeof import('node:fs');
  const path = require('node:path') as typeof import('node:path');
  const briefSrc = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/plan-milestone-brief.ts'), 'utf-8');
  ok(briefSrc.includes('fieldIndent <= 1') && briefSrc.includes('field[2]'), 'C1 判据只认顶层字段行（缩进 ≤1）');
  const lintSrc = fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/core/plan-doc-lint.ts'), 'utf-8');
  ok(lintSrc.includes('acceptance_too_short') && lintSrc.includes('bare.length < 8'), 'C2 lint 新增判据在册');
}

function main(): void {
  console.log('== zx_20261218_4 B1: 验收判据抽取不被嵌套子项截断 ==');
  checkBuildPins(ok);
  groupExtraction();
  groupLint();
  groupStatic();
  console.log(`\n[rr_zx_20261218_4_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
