/**
 * zx_20261216_1 B2 受控回归：验收超时/文案分型（M-09/M-12）、GUI 读写口（M-10）、
 * 98% 档保留 edit_file（M-15）、预算提示与策略同步（M-18/M-20）、降档提示分型（M-13）。
 *
 * 纪律：直引生产实现；`checkBuildPins(ok)`；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  ACCEPTANCE_TIMEOUT_DEFAULT_MS,
  ACCEPTANCE_TIMEOUT_MIN_MS,
  ACCEPTANCE_TIMEOUT_MAX_MS,
} from '../apps/worker-ant-desktop/src/main/core/settings-keys.js';
import { BUDGET_HARD_STOP_TOOLS, BUDGET_WARN_TOOLS } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';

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
const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');
const RAW = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

function groupT(): void {
  console.log('\n【T】验收超时缺省 600s（M-09/M-12）');
  eq(ACCEPTANCE_TIMEOUT_DEFAULT_MS, 600_000, 'T-1 验收超时缺省 600000ms');
  ok(ACCEPTANCE_TIMEOUT_MIN_MS === 30_000 && ACCEPTANCE_TIMEOUT_MAX_MS === 30 * 60_000, 'T-2 范围仍为 30s–30min');
  const acc = CODE(`${A}/src/main/core/exec-acceptance.ts`);
  ok(/readNumberSetting\(db, ACCEPTANCE_TIMEOUT_SETTING_KEY, ACCEPTANCE_TIMEOUT_DEFAULT_MS/.test(acc),
    'T-3 exec-acceptance 仍走常量读口（缺省随 settings-keys 单源）');
}

function groupP(): void {
  console.log('\n【P】验收暂停文案分型（timeout ≠ ANS 不可达）（M-09）');
  const src = CODE(`${A}/src/main/core/tools/control-finalize.ts`);
  ok(/accPayload as \{ error\?: \{ kind\?: unknown \} \}/.test(src) && /=== 'timeout'/.test(src),
    'P-1 从 accPayload.error.kind 判 timeout');
  ok(src.includes('验收核对超时（验收 LLM 调用超时'), 'P-2 timeout 分支文案明说「验收核对超时」而非 ANS 不可达');
  ok(src.includes('非 ANS 离线'), 'P-3 timeout 文案明示「非 ANS 离线」');
  ok(src.includes('验收核对异常（AI 服务不可达/无可用模型）'), 'P-4 非 timeout 分支保留 ANS 不可达文案');
  ok(src.includes('acceptance_error_kind'), 'P-5 返回块带 acceptance_error_kind 诊断键');
}

function groupG(): void {
  console.log('\n【G】GUI 读写口（M-10 + M-18/M-20）');
  const sp = RAW(`${A}/renderer/src/pages/SettingsPage.tsx`);
  ok(sp.includes('ACCEPTANCE_TIMEOUT_SETTING_KEY') && sp.includes('commitAcceptanceTimeoutSec'),
    'G-1 SettingsPage 引 settings-keys 常量并定义验收超时提交口');
  ok(/saveSetting\('验收核对超时', ACCEPTANCE_TIMEOUT_SETTING_KEY, String\(Number\(v\) \* 1000\)/.test(sp),
    'G-2 验收超时按秒 UI、毫秒落库并复用 saveSetting');
  ok(sp.includes('Token 预算上限（全局策略硬停阈值）') && sp.includes('全局策略闸'),
    'G-3 策略预算项说明写明「全局策略硬停阈值，与项目/任务预算分别生效」');
  const ss = RAW(`${A}/renderer/src/components/settings/ServiceSection.tsx`);
  ok(ss.includes('验收核对超时') && ss.includes('min={30}') && ss.includes('max={1800}') && ss.includes('commitAcceptanceTimeoutSec'),
    'G-4 ServiceSection 渲染验收超时输入（30–1800，onBlur 提交）');
  const bs = RAW(`${A}/renderer/src/components/task/TaskBudgetSeat.tsx`);
  ok(bs.includes('syncPolicyToBase') && bs.includes("invoke('settings:set', 'policy.budget_tokens'"),
    'G-5 TaskBudgetSeat 提供「同步全局策略上限到此值」（写 policy.budget_tokens）');
  ok(bs.includes('preview.policyPreemptsTask'), 'G-6 仅在策略先于任务/项目预算触发时显示同步按钮');
}

function groupB(): void {
  console.log('\n【B】98% 档保留 edit_file（M-15）');
  const has = (arr: readonly string[], t: string): boolean => arr.includes(t);
  ok(has(BUDGET_WARN_TOOLS, 'edit_file') && has(BUDGET_HARD_STOP_TOOLS, 'edit_file'),
    'B-1 95%/98% 两档均保留 edit_file');
  // zx_20261217_1 B2（修 M-19）：98% 档仍禁 read_file/bash；execute_command 保留但仅放行 git add/commit 收尾窄口
  //   （由 exec-step 包装 `isHardCapGitClosingCommand`；非收尾命令照拒）。旧断言「三者全禁」按新真源改钉。
  ok(!has(BUDGET_HARD_STOP_TOOLS, 'read_file') && !has(BUDGET_HARD_STOP_TOOLS, 'bash')
    && has(BUDGET_HARD_STOP_TOOLS, 'execute_command'),
    'B-2 98% 档禁 read_file/bash；execute_command 仅留 git 收尾窄口（修 M-19）');
  const es = CODE(`${A}/src/main/core/exec-step.ts`);
  ok(!es.includes("removed.includes('edit_file')"), 'B-3 exec-step 不再手工把 edit_file 塞进 removed');
  ok(es.includes('edit_file 完成当前原子改动'), 'B-4 98% 档提示语改为可 edit_file 完成原子改动');
}

function groupM(): void {
  console.log('\n【M】模型降档提示分型（M-13）');
  const ms = CODE(`${A}/src/main/core/exec-model-select.ts`);
  ok(ms.includes('costGuardrailSwapped'), 'M-1 成本护栏换用有显式标记 costGuardrailSwapped');
  ok(ms.includes('已由同能力成本护栏换用更便宜的'), 'M-2 护栏换用文案独立成句');
  ok(ms.includes('未出现在本次 ANS 选型返回的端点池中'), 'M-3 池外文案改为「未出现在本次选型返回的端点池中」（不称端点不可用）');
  ok(!ms.includes('不在本次可用端点中'), 'M-4 旧的「不在本次可用端点中」失真措辞已移除');
}

async function main(): Promise<void> {
  console.log('== zx_20261216_1 B2: 预算/验收/设置页/降档提示 ==');
  checkBuildPins(ok);
  groupT();
  groupP();
  groupG();
  groupB();
  groupM();
  console.log(`\n[rr_zx_20261216_1_b2] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}
void main();
