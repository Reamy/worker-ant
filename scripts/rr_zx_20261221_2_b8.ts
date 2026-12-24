/**
 * rr_zx_20261221_2_b8 —— 修复轮 B8「临时件不入交付物 + 验收覆盖口径读侧统一」（M-25 / M-28）受控回归。
 *
 * 钉：
 *   A  `isNonDeliverableNoisePath` / `isEngineDataArtifact`（真实现）：`data/tmp_*.py` 判噪声（不自动登记交付物）；
 *      `data/projects/...`、`data/attachments/...` 等业务文件不误伤（反例）；`data/tmp/...` 目录既有规则仍真。
 *   B  `acceptanceDisplayVerdict` / `acceptanceAcceptedByUser`（真实现）：
 *      `acceptance_unjudged` override ⇒ user_accepted_unjudged；`acceptance_failed_user_accepted` ⇒ user_accepted_failed；
 *      无 override 与旧 acceptanceVerdictOf 逐字一致（passed/failed/unjudged/not_checked）。
 *   C  `useAcceptanceView`（真实现·纯函数）：带 override 的完成任务不误报 acceptanceFailed，且暴露 acceptanceUserAccepted；
 *      无 override 的失败账仍 acceptanceFailed=true（反例）。
 *   D  静态接线：`write_file` 经 `isNonDeliverableNoisePath` 拦截（既有接线仍在）；useAcceptanceView 引新 helper。
 */
import fs from 'node:fs';
import path from 'node:path';
import { isNonDeliverableNoisePath, isEngineDataArtifact } from '../apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.js';
import { acceptanceDisplayVerdict, acceptanceAcceptedByUser, acceptanceVerdictOf } from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';
import { useAcceptanceView } from '../apps/worker-ant-desktop/renderer/src/hooks/useAcceptanceView.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (a: unknown, b: unknown, label: string): void =>
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
const ROOT = path.join(__dirname, '..');
const rd = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function groupA(): void {
  console.log('\n【A】临时件噪声排除');
  const dataDir = path.join(ROOT, 'data');
  ok(isNonDeliverableNoisePath(path.join(dataDir, 'tmp_rr_fail_scan.py'), dataDir) === true, 'A-1 data/tmp_*.py 判噪声');
  ok(isNonDeliverableNoisePath(path.join(dataDir, 'tmp_assert_dump.py'), dataDir) === true, 'A-2 data/tmp_assert_dump.py 判噪声');
  ok(isEngineDataArtifact(path.join(dataDir, 'tmp_show_lines.py'), dataDir) === true, 'A-3 引擎数据判据直接判 tmp 根文件');
  ok(isNonDeliverableNoisePath(path.join(dataDir, 'projects', 'x', 'report.md'), dataDir) === false, 'A-4 data/projects 业务文件不误伤');
  ok(isNonDeliverableNoisePath(path.join(dataDir, 'attachments', '20261221', 'a.png'), dataDir) === false, 'A-5 data/attachments 入站附件不误伤');
  ok(isNonDeliverableNoisePath(path.join(dataDir, 'tmp', 'x.py'), dataDir) === true, 'A-6 data/tmp/ 目录既有规则仍真');
}


function groupB(): void {
  console.log('\n【B】acceptanceDisplayVerdict / acceptanceAcceptedByUser');
  const acUnjudged = { checked_at: 't', verified: false, reason: 'criteria_path_missing', criteria_total: 0, passed_total: 0, passed: [], failed: [] };
  const acFailed = { checked_at: 't', verified: true, criteria_total: 4, passed_total: 2, passed: ['a', 'b'], failed: [{ criterion: 'c', reason: 'x' }, { criterion: 'd', reason: 'y' }] };
  const acPassed = { checked_at: 't', verified: true, criteria_total: 2, passed_total: 2, passed: ['a', 'b'], failed: [] };
  eq(acceptanceDisplayVerdict(acUnjudged, { kind: 'acceptance_unjudged', reason: 'r', by: 'user' }), 'user_accepted_unjudged', 'B-1 unjudged override ⇒ user_accepted_unjudged');
  eq(acceptanceDisplayVerdict(acFailed, { kind: 'acceptance_failed_user_accepted', reason: 'r', by: 'user' }), 'user_accepted_failed', 'B-2 failed_user_accepted override ⇒ user_accepted_failed');
  eq(acceptanceDisplayVerdict(acFailed, null), acceptanceVerdictOf(acFailed), 'B-3 无 override 与 acceptanceVerdictOf 逐字一致（failed）');
  eq(acceptanceDisplayVerdict(acUnjudged, null), acceptanceVerdictOf(acUnjudged), 'B-4 无 override（unjudged）一致');
  eq(acceptanceDisplayVerdict(acPassed, null), 'passed', 'B-5 passed 不受影响');
  ok(acceptanceAcceptedByUser({ kind: 'acceptance_unjudged' }) === true && acceptanceAcceptedByUser({ kind: 'acceptance_failed_user_accepted' }) === true, 'B-6 两种用户接受 override 均 true');
  ok(acceptanceAcceptedByUser(null) === false && acceptanceAcceptedByUser({}) === false && acceptanceAcceptedByUser({ kind: 'other' }) === false, 'B-7 无/异种 override false');
}

function groupC(): void {
  console.log('\n【C】useAcceptanceView 读侧合并');
  const acFailed = { checked_at: 't', verified: true, criteria_total: 4, passed_total: 2, passed: ['a', 'b'], failed: [{ criterion: 'c', reason: 'x' }, { criterion: 'd', reason: 'y' }] };
  const vAccepted = useAcceptanceView({
    ctx: { acceptance_check: acFailed, completion_override: { kind: 'acceptance_failed_user_accepted', reason: '用户接受 A', by: 'user' } } as never,
    snapshotActive: false, archivedSnap: null,
  } as never) as unknown as { acceptanceFailed: boolean; acceptanceUserAccepted?: boolean };
  ok(vAccepted.acceptanceFailed === false, 'C-1 用户已接受已判未达 ⇒ acceptanceFailed=false（不误报失败）');
  ok(vAccepted.acceptanceUserAccepted === true, 'C-2 暴露 acceptanceUserAccepted=true');
  const vPlain = useAcceptanceView({
    ctx: { acceptance_check: acFailed } as never, snapshotActive: false, archivedSnap: null,
  } as never) as unknown as { acceptanceFailed: boolean; acceptanceUserAccepted?: boolean };
  ok(vPlain.acceptanceFailed === true, 'C-3 无 override 的失败账仍 acceptanceFailed=true（反例不误放宽）');
  ok(vPlain.acceptanceUserAccepted === false, 'C-4 无 override 时 acceptanceUserAccepted=false');
  const acUnj = { checked_at: 't', verified: false, reason: 'criteria_path_missing', criteria_total: 0, passed_total: 0, passed: [], failed: [] };
  const vUnj = useAcceptanceView({
    ctx: { acceptance_check: acUnj, completion_override: { kind: 'acceptance_unjudged', reason: 'x', by: 'user' } } as never,
    snapshotActive: false, archivedSnap: null,
  } as never) as unknown as { acceptanceUserAccepted?: boolean };
  ok(vUnj.acceptanceUserAccepted === true, 'C-5 未判成用户接受 ⇒ acceptanceUserAccepted=true');
}

function groupD(): void {
  console.log('\n【D】静态接线');
  const write = rd('apps/worker-ant-desktop/src/main/core/tools/write.ts');
  ok(write.includes('isNonDeliverableNoisePath(realOrResolved(fp)'), 'D-1 write_file 仍经 isNonDeliverableNoisePath 判噪声');
  const dl = rd('apps/worker-ant-desktop/src/main/core/deliverable-lifecycle.ts');
  ok(dl.includes('tmp_'), 'D-2 deliverable-lifecycle 含 data/tmp_* 规则');
  const hv = rd('apps/worker-ant-desktop/renderer/src/hooks/useAcceptanceView.ts');
  ok(hv.includes('acceptanceAcceptedByUser') && hv.includes('acceptanceUserAccepted'), 'D-3 useAcceptanceView 引 helper 并暴露 acceptanceUserAccepted');
  const ac = rd('apps/worker-ant-desktop/src/main/core/acceptance-check.ts');
  ok(ac.includes('export function acceptanceDisplayVerdict') && ac.includes('export function acceptanceAcceptedByUser'), 'D-4 acceptance-check 导出两 helper');
}

function main(): void {
  console.log('\n########## zx_20261221_2 B8 · 临时件不入交付物 + 验收覆盖读侧统一 ##########');
  groupA();
  groupB();
  groupC();
  groupD();
}
main();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261221_2_b8: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
