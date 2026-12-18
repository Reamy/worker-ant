/**
 * zx_20261217_1 B2 受控回归：执行通道健壮性（修 M-19 / M-16 / M-23）。
 *
 * 覆盖（直跑生产真实现 + 静态接线；每项两只标本）：
 *   G1 98% 硬上限收尾窄口：BUDGET_HARD_STOP_TOOLS 保留 execute_command；只放行单条 git add/commit（路径限定），
 *      其它命令（pnpm/git status/--amend/-A/组合命令）仍拒；exec-step 已包 `budget_hard_cap` 守卫
 *   G2 `cd <工作目录内子目录> && <只读命令>` 校验放行（执行仍原命令）；越出工作目录 / 写命令 / 单条 `cd` 仍拒
 *   G3 探索配额熔断不暂停：不再 abort / pauseTask；只落限流提示，配额计数仍可到 5
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { isHardCapGitClosingCommand, validateReadonlyBashCommand } from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';
import { BUDGET_HARD_STOP_TOOLS } from '../apps/worker-ant-desktop/src/main/core/exec-strategy.js';
import { ExploreQuotaLedger } from '../apps/worker-ant-desktop/src/main/core/tool-registry.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const ROOT = path.join(__dirname, '..');
const readCode = (rel: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');

function groupG1(): void {
  console.log('\n【G1】98% 硬上限收尾窄口：git add/commit 放行，其它仍拒');
  ok(BUDGET_HARD_STOP_TOOLS.includes('execute_command'), 'G1-1 硬限名单保留 execute_command（窄口）');
  ok(!BUDGET_HARD_STOP_TOOLS.includes('read_file') && !BUDGET_HARD_STOP_TOOLS.includes('bash'),
    'G1-2 read_file/bash 仍在硬限禁用（不放宽大输出回传）');

  // 正例：路径限定的 add / commit
  ok(isHardCapGitClosingCommand('git add -- "plans/improve/zx_20261217_1.md" "scripts/rr.ts"'), 'G1-3 放行 git add -- <路径...>');
  ok(isHardCapGitClosingCommand('git commit -m "zx_20261217_1 B2 收尾" -- "apps/worker-ant-desktop/src/main/core/exec-step.ts"'), 'G1-4 放行 git commit -m <msg> -- <路径>');
  // 反例：非收尾 / 破坏路径限定 / 改史 / 组合命令
  ok(!isHardCapGitClosingCommand('pnpm build'), 'G1-5 拒 pnpm build');
  ok(!isHardCapGitClosingCommand('git status'), 'G1-6 拒 git status');
  ok(!isHardCapGitClosingCommand('git add -A'), 'G1-7 拒 git add -A');
  ok(!isHardCapGitClosingCommand('git add .'), 'G1-8 拒 git add .');
  ok(!isHardCapGitClosingCommand('git commit --amend -m x'), 'G1-9 拒 --amend');
  ok(!isHardCapGitClosingCommand('git add -- a && pnpm test'), 'G1-10 拒组合命令 &&');
  ok(!isHardCapGitClosingCommand('git add -- a | head'), 'G1-11 拒管道');

  const step = readCode('apps/worker-ant-desktop/src/main/core/exec-step.ts');
  ok(step.includes('HARD_CAP_GIT_GUARD') && step.includes('isHardCapGitClosingCommand(cmd)') && step.includes("deny_kind: 'budget_hard_cap'"),
    'G1-12 exec-step 硬限禁用处已包 git 收尾守卫（budget_hard_cap）');
  ok(step.includes('execute_command 仅放行 git add / git commit 收尾提交'),
    'G1-13 98% 提示文案说明 execute_command 仅收尾提交');
}

function groupG2(): void {
  console.log('\n【G2】只读 bash：cd 工作目录内子目录前缀放行；越界/写命令/单 cd 仍拒');
  const opts = { allowMultiSegment: true, workingDir: ROOT };
  const sub = 'apps/worker-ant-desktop/src/main/core';
  const v1 = validateReadonlyBashCommand(`cd ${sub} && grep -n "foo" task-archetype.ts`, opts);
  ok(v1.ok, 'G2-1 放行 cd <工作目录内子目录> && 单条只读命令', JSON.stringify(v1));
  const v2 = validateReadonlyBashCommand(`cd ${sub}; sed -n '1,5p' task-archetype.ts`, opts);
  ok(v2.ok, 'G2-2 放行 cd <子目录>; 单条只读命令', JSON.stringify(v2));
  const v3 = validateReadonlyBashCommand('cd /etc && cat passwd', opts);
  ok(!v3.ok, 'G2-3 拒越出工作目录的 cd（/etc）', JSON.stringify(v3));
  const v4 = validateReadonlyBashCommand(`cd ${sub} && pnpm build`, opts);
  ok(!v4.ok, 'G2-4 拒 cd 子目录后的写/构建命令（pnpm 不在只读白名单）', JSON.stringify(v4));
  const v5 = validateReadonlyBashCommand(`cd ${sub}`, opts);
  ok(!v5.ok, 'G2-5 拒单条 cd（无后续只读命令）', JSON.stringify(v5));
  const v6 = validateReadonlyBashCommand(`cd ../../.. && ls`, opts);
  ok(!v6.ok, 'G2-6 拒相对路径越出工作目录的 cd', JSON.stringify(v6));
}

function groupG3(): void {
  console.log('\n【G3】探索配额熔断不再暂停任务');
  const step = readCode('apps/worker-ant-desktop/src/main/core/exec-step.ts');
  ok(step.includes('探索类调用已限流（继续按配额拒绝）') && step.includes('任务继续运行'),
    'G3-1 第 5 次拒绝落限流提示');
  ok(!step.includes("d.controller.abort(new Error('探索配额连续拒绝熔断'))"),
    'G3-2 不再 abort 本 run');
  // 该分支不再 pauseTask：断言「配额熔断」提示后到 capNonExploration 结束之间没有 pauseTask 调用
  const idx = step.indexOf('[配额熔断]');
  const after = idx >= 0 ? step.slice(idx, idx + 700) : '';
  ok(idx >= 0 && !/pauseTask\s*\(/.test(after), 'G3-3 熔断分支不调用 pauseTask（任务保持 executing）');
  const ledger = new ExploreQuotaLedger();
  ok(ledger.noteDenial() === 1, 'G3-4 拒绝计数 0→1 正面断言');
  const arr = [ledger.noteDenial(), ledger.noteDenial(), ledger.noteDenial(), ledger.noteDenial()];
  ok(arr.join(',') === '2,3,4,5', 'G3-5 第 5 次仍可达（计数语义未变）', arr.join(','));
}

function main(): void {
  checkBuildPins(ok);
  groupG1();
  groupG2();
  groupG3();
  console.log(`\n合计：pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
}

main();
