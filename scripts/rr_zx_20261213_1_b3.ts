/**
 * zx_20261213_1 B3 受控回归：验收命令证据自动绑定（F30）+ 循环跳出提示（F21）+
 * 连续只读提示（F24）+ 探索硬上限可配（F22）。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  bindMatchingCommandEvidence,
  enforceEvidenceBoundChecks,
  type AcceptanceCheckItem,
  type EvidenceCommandIndex,
} from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';
import { deriveShellExploreQuota } from '../apps/worker-ant-desktop/src/main/core/tool-registry.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const read = (p: string) => fs.readFileSync(p, 'utf8');

function main(): void {
  checkBuildPins(ok);

  console.log('\n【A】F30 命令匹配的已有执行 run 自动绑给缺证据判据');
  const idx: EvidenceCommandIndex = {
    own: new Map([
      ['run:abc', { tool: 'execute_command', command: 'pnpm rr:all --skip-env --keep', ok: true, exitCode: 0, outputTail: '416/0' }],
      ['run:ro', { tool: 'bash', command: 'grep -n "x" file.ts', ok: true, exitCode: 0 }],
    ]),
  };
  const check: AcceptanceCheckItem = {
    criterion: '`rr:all` 0 失败：`pnpm rr:all` 退出码 0', passed: true, reason: '416/0', evidence_refs: [],
  };
  const bound = bindMatchingCommandEvidence([check], idx);
  ok((bound[0]!.evidence_refs ?? []).includes('run:abc'), 'A1 自动绑上同命令执行 run', JSON.stringify(bound[0]!.evidence_refs));
  const enforced = enforceEvidenceBoundChecks(bound, new Set(['run:abc', 'run:ro']), idx);
  ok(enforced[0]!.passed === true, 'A2 绑定后不再被判证据缺失');

  const roOnly = bindMatchingCommandEvidence([{ ...check, criterion: '`grep -n "x" file.ts` 有输出' }], { own: new Map([['run:ro', { tool: 'bash', command: 'grep -n "x" file.ts', ok: true, exitCode: 0 }]]) });
  ok((roOnly[0]!.evidence_refs ?? []).length === 0, 'A3 只读 run 不当执行证据绑定');

  console.log('\n【B】F21 循环闸文案给出跳出指令');
  const step = read('apps/worker-ant-desktop/src/main/core/exec-step.ts');
  ok(step.includes('可改用 read_file/search_content，或改写命令'), 'B1 级别1 提示');
  ok(step.includes('请改用 read_file/search_content 或改写命令'), 'B2 暂停 note 提示');

  console.log('\n【C】F24 连续只读 ≥20 步提示落笔（zx_20261213_3 S5 起阈值收拢为可配一处）');
  // S5 把「是否该收口」的判定与文案搬进 `core/step-budget.ts`（可配阈值，缺省 20），
  //   执行体只在「取值 → 判 → 注一次」处调它；此处钉住**新落点**，不钉旧字面 `=== 20`。
  ok(step.includes('shouldInjectConcludeHint') && step.includes('buildConcludeHintText'),
    'C1 触发判定与文案经 step-budget 同一份（缺省阈值 20 由 S5 套件验）');
  const agent = read('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  ok(agent.includes('readOnlySteps: 0'), 'C2 执行体初始化计数');

  console.log('\n【D】F22 探索硬上限可配');
  const derived = deriveShellExploreQuota(60, 'code');
  const raised = deriveShellExploreQuota(60, 'code', undefined, 0, 60);
  ok(raised.hard >= 60 && raised.hard > derived.hard, 'D1 显式上限抬高 hard', `${derived.hard} -> ${raised.hard}`);
  ok(step.includes("engine.exploration_hard_cap"), 'D2 执行体读设置键');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
