/**
 * zx_20261217_5 B1 受控回归：收口闸（验收证据绑定 / 步数续跑文案 / 达成口径）。
 *
 * 覆盖（直跑真实现，不 mock 业务逻辑）：
 *   A 验收证据自动绑定（M-17）：只读 run 引用不构成执行证据，但仍按判据里的脚本路径 / 命令绑到
 *     本任务**执行类** run（S1 真标本复现）；无匹配执行 run 时仍降级（不放宽）；已带执行 run 不重复绑。
 *   B finalize premature 派生（M-19）：预算触顶 + 验收全过（含豁免）⇒ premature=false（goal_achieved 可 true）；
 *     预算触顶 + 未全过（failed/unjudged/none）⇒ premature=true；`goalAchievedOf(premature=true)` 契约不变。
 *   C 步数上限自动续跑文案（M-16）：`prematurePauseGuidance` 自动续跑 ⇒ 明示将自动续跑且不说「请人工恢复」；
 *     非自动续跑 ⇒ 保留原人工恢复文案；续额未发放 ⇒ 回人工文案。
 *
 * 纪律：零网络 / 零 electron；不以真实墙钟为判据；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  bindMatchingCommandEvidence,
  enforceEvidenceBoundChecks,
  type AcceptanceCheckItem,
  type EvidenceCommandIndex,
} from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';
import { finalizePrematureOf, goalAchievedOf } from '../apps/worker-ant-desktop/src/main/core/task-outcome.js';
import { prematurePauseGuidance, type StepCapContinuation } from '../apps/worker-ant-desktop/src/main/core/step-budget.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(actual: T, expected: T, label: string): void {
  ok(actual === expected, label, `actual=${String(actual)} expected=${String(expected)}`);
}

const ROOT = path.join(__dirname, '..');
const CODE = (rel: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

function sectionA(): void {
  console.log('\n【A】验收证据自动绑定（M-17，S1 真标本复现）');
  const idx: EvidenceCommandIndex = {
    own: new Map([
      ['run:ro1', { tool: 'bash', command: 'grep -n "x" file.ts', ok: true, exitCode: 0 }],
      ['run:ro2', { tool: 'bash', command: "sed -n '1,40p' file.ts", ok: true, exitCode: 0 }],
      ['run:exec1', { tool: 'execute_command', command: 'apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261217_4_s1.ts', ok: true, exitCode: 0, outputTail: '79 passed, 0 failed' }],
      ['run:execFail', { tool: 'execute_command', command: 'apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261217_4_s1.ts', ok: false, exitCode: 1 }],
    ]),
  };
  // A1 S1 真题面判据（路径在反引号里）+ 模型误引两条只读 run
  const s1Item: AcceptanceCheckItem = {
    criterion: '`scripts/rr_zx_20261217_4_s1.ts`：私网地址通过、公网/回环地址拒（与 `isPrivateAddress` 同尺）；无可用地址 ⇒ `reachable: null`。',
    passed: true,
    reason: 'B 段通过、D 段通过',
    evidence_refs: ['run:ro1', 'run:ro2'],
  };
  const bound = bindMatchingCommandEvidence([s1Item], idx);
  const refs = bound[0]!.evidence_refs ?? [];
  ok(refs.includes('run:exec1'), 'A1-1 只读引用仍补绑同命令执行 run（优先 exit=0）', JSON.stringify(refs));
  eq(refs[0], 'run:exec1', 'A1-2 执行 run 置于首位（物化证据显示真实命令/退出码）');
  ok(!refs.includes('run:execFail'), 'A1-3 不绑失败执行 run（有 exit=0 时优先成功者）');
  const enforced = enforceEvidenceBoundChecks(bound, new Set(['run:ro1', 'run:ro2', 'run:exec1']), idx);
  ok(enforced[0]!.passed === true && !enforced[0]!.evidence_missing, 'A1-4 绑上执行 run 后不再被判「证据缺失」');

  // A2 只读引用且判据里没有可匹配的执行路径 ⇒ 仍降级（不放宽）
  const roOnlyItem: AcceptanceCheckItem = {
    criterion: '`scripts/rr_zx_99999999_9_none.ts`：某测试通过',
    passed: true,
    reason: 'x',
    evidence_refs: ['run:ro1'],
  };
  const roBound = bindMatchingCommandEvidence([roOnlyItem], idx);
  ok(!(roBound[0]!.evidence_refs ?? []).some((r) => r === 'run:exec1' || r === 'run:execFail'),
    'A2-1 无匹配执行 run 不悬空绑定执行证据');
  const roEnforced = enforceEvidenceBoundChecks(roBound, new Set(['run:ro1', 'run:ro2', 'run:exec1']), idx);
  ok(roEnforced[0]!.passed === false && roEnforced[0]!.evidence_missing === true,
    'A2-2 仅只读 run ⇒ 仍判证据缺失（强度未放宽）');

  // A3 旧行为保留：无 run 引用 + 判据全命令匹配 ⇒ 仍自动绑
  const oldItem: AcceptanceCheckItem = {
    criterion: '`rr:all` 0 失败：`pnpm rr:all` 退出码 0', passed: true, reason: 'ok', evidence_refs: [],
  };
  const idx2: EvidenceCommandIndex = {
    own: new Map([
      ['run:abc', { tool: 'execute_command', command: 'pnpm rr:all --skip-env --keep', ok: true, exitCode: 0 }],
    ]),
  };
  const oldBound = bindMatchingCommandEvidence([oldItem], idx2);
  ok((oldBound[0]!.evidence_refs ?? []).includes('run:abc'), 'A3 无引用时按命令自动绑（既有 A1 语义保留）');

  // A4 已带执行 run ⇒ 原样不改（不重复绑）
  const hasExec: AcceptanceCheckItem = {
    criterion: '`scripts/rr_zx_20261217_4_s1.ts`：x', passed: true, reason: 'x', evidence_refs: ['run:exec1'],
  };
  const same = bindMatchingCommandEvidence([hasExec], idx);
  eq((same[0]!.evidence_refs ?? []).join(','), 'run:exec1', 'A4 已带执行 run 不重复绑');

  // A5 只读 run 仍不当执行证据（旧 rr_zx_20261213_1_b3 A3 语义）
  const a3 = bindMatchingCommandEvidence([{
    criterion: '`grep -n "x" file.ts` 有输出', passed: true, evidence_refs: [],
  }], { own: new Map([['run:ro', { tool: 'bash', command: 'grep -n "x" file.ts', ok: true, exitCode: 0 }]]) });
  eq((a3[0]!.evidence_refs ?? []).length, 0, 'A5 只读 run 不当执行证据绑定');
}

function sectionB(): void {
  console.log('\n【B】finalize premature / 达成口径（M-19）');
  ok(finalizePrematureOf(true, 'acceptance_passed') === false, 'B1 预算触顶 + 验收全过 ⇒ premature=false');
  ok(finalizePrematureOf(true, 'acceptance_passed_with_waivers') === false, 'B2 预算触顶 + 豁免全过 ⇒ premature=false');
  ok(finalizePrematureOf(true, 'acceptance_failed') === true, 'B3 预算触顶 + 验收未过 ⇒ premature=true');
  ok(finalizePrematureOf(true, 'unjudged') === true, 'B4 预算触顶 + 验收未判成 ⇒ premature=true');
  ok(finalizePrematureOf(true, 'none') === true, 'B5 预算触顶 + 无验收凭据 ⇒ premature=true');
  ok(finalizePrematureOf(false, 'acceptance_failed') === false, 'B6 预算未触顶 ⇒ premature=false（不越权）');
  ok(goalAchievedOf(true, 0, 95, 'acceptance_passed', true) === false, 'B7 goalAchievedOf(premature=true) 契约保持不变');
  ok(goalAchievedOf(true, 0, 95, 'acceptance_passed', finalizePrematureOf(true, 'acceptance_passed')) === true,
    'B8 S1 情形：预算触顶但验收全过 ⇒ goal_achieved=true');
  const cf = CODE('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts');
  ok(cf.includes('finalizePrematureOf(budgetCapReached(ctxJson), finEvidence)'),
    'B9 finalize 入口读写同一真源 finalizePrematureOf');
  ok(!cf.includes('const finPremature = budgetCapReached(ctxJson);'), 'B10 旧一刀切派生已移除');
  const to = CODE('apps/worker-ant-desktop/src/main/core/task-outcome.ts');
  ok(to.includes('export function finalizePrematureOf('), 'B11 finalizePrematureOf 在 task-outcome 导出');
}

function sectionC(): void {
  console.log('\n【C】步数上限自动续跑文案一致（M-16）');
  const granted: StepCapContinuation = { grantedSteps: 108, granted: true, grants: 1, limit: 3 };
  const auto = prematurePauseGuidance(true, granted);
  ok(auto.includes('系统将自动续跑') && auto.includes('第 1/3 次') && auto.includes('续额 108 步'),
    'C1 自动续跑 ⇒ 明示将自动续跑与次数/续额', auto);
  ok(!auto.includes('请核验产出后"恢复继续"'), 'C2 自动续跑时不再说请人工点恢复');
  const manual = prematurePauseGuidance(false, granted);
  ok(manual.includes('已暂停待人工') && manual.includes('恢复继续'), 'C3 非自动续跑 ⇒ 保留人工恢复文案', manual);
  const exhausted: StepCapContinuation = { grantedSteps: 0, granted: false, grants: 3, limit: 3 };
  const fallback = prematurePauseGuidance(true, exhausted);
  ok(fallback.includes('已暂停待人工') && !fallback.includes('系统将自动续跑'),
    'C4 续额未发放 ⇒ 回人工文案，不谎称自动续跑', fallback);
  const ec = CODE('apps/worker-ant-desktop/src/main/core/exec-close.ts');
  ok(ec.includes('shouldAutoResumeOnStepCap({ ...ctxJson, pause_reason: PAUSE_REASON_QUALITY_BELOW_BAR }).due'),
    'C5 autoResumeDue 与调度器同一真源 shouldAutoResumeOnStepCap');
  const guidanceUses = (ec.match(/prematurePauseGuidance\(autoResumeDue, capCont\)/g) ?? []).length;
  eq(guidanceUses, 2, 'C6 两个暂停出口同源使用 prematurePauseGuidance');
  ok(ec.includes('撞${capWord}上限后${pathWord}'), 'C7 收口复核行既有形状保留（护 rr_zx_20261205_5）');
}

function main(): void {
  console.log('== zx_20261217_5 B1: 收口闸（证据绑定 / 续跑文案 / 达成口径）==');
  checkBuildPins(ok);
  sectionA();
  sectionB();
  sectionC();
  console.log(`\n[rr_zx_20261217_5_b1] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
