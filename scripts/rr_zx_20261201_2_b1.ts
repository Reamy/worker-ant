/**
 * zx_20261201_2 B1 受控回归——规划类任务不得被"编译/执行"这类散文词升成 code。
 *
 * 两只标本：
 *   A 规划题面：含"把我想法编译成已完成/形成新一轮方案/.md 产出"，无显式命令 ⇒ 不得 code；
 *   B 真代码题面：含 `src/foo.ts` 与 `pnpm test` ⇒ 必须 code（不得因修 A 而误伤）。
 *
 * 纪律：零网络 / 零 electron；不写"只为下一轮"的字面量。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyArchetypeDetailed,
  hasExplicitShellSignal,
  isPlanProfileTask,
} from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import { classifyTaskGuidance } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const PLAN_TEXT = [
  '请根据以下说明提炼出对工蚁有价值的功能，并形成新的一轮方案：',
  'AI 时代的代表不是某个产品，而是“现实编译器”——把“我想要”编译成“已完成”的世界。',
  '放大的是意图与执行；把一句话变成一套行动。最终交付 plans/improve/zx_next.md 方案文档。',
].join('\n');

const CODE_TEXT = '请修复 src/foo.ts 的解析错误，运行 pnpm test 验证后提交。';

const plan = classifyArchetypeDetailed(PLAN_TEXT);
ok(plan.archetype !== 'code', '规划题面不因"编译/执行"散文词升 code', `archetype=${plan.archetype}`);
ok(isPlanProfileTask(PLAN_TEXT), '规划题面命中 plan_profile');
ok(!hasExplicitShellSignal(PLAN_TEXT), '规划题面没有显式 shell 命令');

const code = classifyArchetypeDetailed(CODE_TEXT);
ok(code.archetype === 'code', '真代码题面仍判 code', `archetype=${code.archetype}`);
ok(hasExplicitShellSignal(CODE_TEXT), '真代码题面命中显式 shell 命令');

// 接线：规划引导要带里程碑声明；执行体要把 plan_profile 落账并封顶 60；exec-step 要按子档取配额。
const guide = classifyTaskGuidance(`新功能探索规划\n${PLAN_TEXT}\n输出 .md 方案文档`);
ok(!!guide && guide.includes('里程碑编号'), '规划引导含里程碑声明提示', guide ?? 'null');
const ROOT = path.join(__dirname, '..');
const execSrc = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/agent-executor.ts'), 'utf8');
ok(execSrc.includes('plan_profile'), '执行体落 plan_profile 账');
const budgetSrc = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/step-budget.ts'), 'utf8');
ok(budgetSrc.includes('Math.min(60, maxSteps)'), '规划子档步数封顶 60（纯函数）');
const stepSrc = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/exec-step.ts'), 'utf8');
ok(stepSrc.includes('quotaKeyOfTask(d.db, d.taskId') && stepSrc.includes('exploreQuotaKey'),
  'exec-step 按 plan_profile 取探索配额（经 quotaKeyOfTask 一处判定）');

console.log(`\n[rr_zx_20261201_2_b1] ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
