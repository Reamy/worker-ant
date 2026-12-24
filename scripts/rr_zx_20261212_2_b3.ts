/**
 * zx_20261212_2 B3 受控回归：验收判卷（F15/F16/F17）。
 *
 * 病根（2026-12-12 S2 实测）：
 *   · 第 1 条判据的 reason 写「已达成」，却因缺 `run:<id>` 被 enforceEvidenceBoundChecks 判 passed:false；
 *   · 第二次 finalize 时判卷 `criteria_echo_missing`，账本守卫保留 12:49 的旧失败账，质量仍被旧账压 45；
 *   · 任务详情只在“未判成”分支渲染「重新判卷」，判了但未达时用户找不到重判入口。
 *
 * 纪律：直引生产纯函数；源码形状断言钉接线；文案不含失败字形；`checkBuildPins(ok)`。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  enforceEvidenceBoundChecks,
  RUNTIME_EVIDENCE_REQUIRED_REASON,
  type AcceptanceCheckItem,
  type EvidenceCommandIndex,
} from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const CRITERION = '页面已有标准页头：`grep -c "PageHeader" apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx` ≥ 2（import + 使用）';

function groupEvidenceMissing(): void {
  console.log('\n【A】达成但缺 run 证据：降级理由不再自相矛盾');
  const checks: AcceptanceCheckItem[] = [{
    criterion: CRITERION,
    passed: true,
    reason: '已达成：import 与使用各一处，计数 2',
    evidence_refs: ['apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx'],
  }];
  const out = enforceEvidenceBoundChecks(checks, new Set(), undefined);
  ok(out[0]!.passed === false, 'A1 无执行 run 时降级');
  ok(String(out[0]!.reason).includes(RUNTIME_EVIDENCE_REQUIRED_REASON), 'A2 固定原句保留');
  ok(String(out[0]!.reason).startsWith('证据缺失（结论未采信）：'), 'A3 降级理由以「证据缺失」开头', String(out[0]!.reason));
  ok(!String(out[0]!.reason).startsWith('已达成'), 'A4 不再以「已达成」开头自相矛盾');
}

function groupBoundEvidence(): void {
  console.log('\n【B】有执行 run：不降级');
  const idx: EvidenceCommandIndex = {
    own: new Map([['run:abc', { tool: 'execute_command', command: 'grep -c PageHeader x.tsx', ok: true, exitCode: 0, outputTail: '2' }]]),
  };
  const out = enforceEvidenceBoundChecks([{
    criterion: CRITERION, passed: true, reason: '计数 2', evidence_refs: ['run:abc'],
  }], new Set(['run:abc']), idx);
  ok(out[0]!.passed === true, 'B1 引用本任务执行 run 时保持通过');
}

function groupWiring(): void {
  console.log('\n【C】接线：旧失败账不被复用；失败项有重判入口');
  const finalize = fs.readFileSync('apps/worker-ant-desktop/src/main/core/tools/control-finalize.ts', 'utf8');
  ok(finalize.includes('acceptance_unjudged_stale'), 'C1 本轮未判成+旧失败账被显式拦下');
  ok(finalize.includes('acceptanceUnjudged: currentAccUnjudged'), 'C2 旧账不参与质量封顶');
  ok(finalize.includes('currentAccUnjudged && effectiveConfirmUnjudged') && finalize.includes("'unjudged' as const")
    && finalize.includes('effectiveConfirmUnjudged = args.confirm_unjudged === true || !!priorUnjudgedAccept'),
    'C3 用户确认接受未判完成时，凭据如实记 unjudged（含应答持久化裁定）');

  const agent = fs.readFileSync('apps/worker-ant-desktop/src/main/core/agent-executor.ts', 'utf8');
  // zx_20261221_2 B5 改钉（更强）：跳过旧账压降的判据扩为「未判成 ∨ 用户已接受已判未达」两旗同用
  ok(agent.includes("if (!o.acceptanceUnjudged && !o.acceptanceFailedAccepted && (accVerdict === 'failed' || accVerdict === 'unjudged'))"),
    'C4 completionCapFloors 支持跳过旧账压降（未判成 / 用户已接受已判未达两旗）');

  const ui = fs.readFileSync('apps/worker-ant-desktop/renderer/src/components/task/TaskAcceptance.tsx', 'utf8');
  const iFailedMap = ui.indexOf('(acceptanceCheck.failed ?? []).map');
  const iRejudge = ui.indexOf('onRejudge', iFailedMap);
  ok(iFailedMap >= 0 && iRejudge > iFailedMap, 'C5 失败项分支里也渲染「重新判卷」');
  ok(!ui.includes('模型恢复即会重新判卷'), 'C6 删掉“恢复即重判”的假话');
}

function main(): void {
  checkBuildPins(ok);
  groupEvidenceMissing();
  groupBoundEvidence();
  groupWiring();
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
