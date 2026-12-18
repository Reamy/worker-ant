/**
 * zx_20261217_3 B2 受控回归：暂停立即中止 + 步数末步预留收尾白名单（M-02、M-30/M-31）。
 *
 * 病根：
 *   · S6 撞末步预留后工具被裁到只剩 write_file/finalize，`execute_command`/`bash`/`read_file` 全禁 ⇒
 *     无法 typecheck/build/提交，只能写 handover + ask_user 求用户选「恢复」(M-30/M-31)；
 *   · S1 早期用户暂停后 run 未及时终止（等到 watchdog 9 分钟 + orphan 60s，M-02；叠加 B1 的
 *     error 分片吞错）。
 *
 * 覆盖：G1 `isStepCapClosingCommand` 两只标本；G2 exec-step 末步预留接线；G3 暂停中止句柄行为 + 接线；G4 99% 硬限窄口不回归。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { isHardCapGitClosingCommand, isStepCapClosingCommand } from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';
import { abortTaskRun, hasTaskRun, registerTaskRun, unregisterTaskRun } from '../apps/worker-ant-desktop/src/main/core/task-run-registry.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

function groupG1(): void {
  console.log('\n【G1】末步预留收尾命令判据（两只标本）');
  ok(isStepCapClosingCommand('git add -- "plans/improve/zx_20261217_3.md"'), 'G1-1 放行 git add -- <路径>');
  ok(isStepCapClosingCommand('git commit -m "zx_20261217_2 S1 收尾" -- apps/worker-ant-desktop/src/main/core/exec-step.ts'), 'G1-2 放行 git commit -m -- <路径>');
  ok(isStepCapClosingCommand('pnpm typecheck'), 'G1-3 放行 pnpm typecheck');
  ok(isStepCapClosingCommand('pnpm build'), 'G1-4 放行 pnpm build');
  ok(isStepCapClosingCommand('pnpm --filter @worker-ant/desktop typecheck'), 'G1-5 放行 pnpm --filter typecheck');
  ok(isStepCapClosingCommand('pnpm --filter @worker-ant/desktop-renderer build'), 'G1-6 放行 pnpm --filter build');
  ok(isStepCapClosingCommand('pnpm rr:all --keep'), 'G1-7 放行 pnpm rr:all');
  ok(isStepCapClosingCommand('node scripts/run-rr-all.mjs --jobs 8'), 'G1-8 放行 run-rr-all');
  ok(isStepCapClosingCommand('apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261217_2_s1.ts'), 'G1-9 放行 tsx rr 脚本');
  ok(isStepCapClosingCommand('cd /Users/yangmujiang/works/my/study/worker-ant && pnpm typecheck'), 'G1-10 放行单条 cd <路径> && 收尾命令');
  ok(!isStepCapClosingCommand('pnpm install'), 'G1-11 拒 pnpm install');
  ok(!isStepCapClosingCommand('rm -rf scripts'), 'G1-12 拒 rm');
  ok(!isStepCapClosingCommand('curl http://x'), 'G1-13 拒 curl');
  ok(!isStepCapClosingCommand('git add -A'), 'G1-14 拒 git add -A');
  ok(!isStepCapClosingCommand('pnpm build && pnpm typecheck'), 'G1-15 拒组合 &&');
  ok(!isStepCapClosingCommand('pnpm typecheck | tail -20'), 'G1-16 拒管道');
  ok(!isStepCapClosingCommand('node -e "x"'), 'G1-17 拒裸 node -e');
  ok(!isStepCapClosingCommand(''), 'G1-18 拒空命令');
}

function groupG2(): void {
  console.log('\n【G2】exec-step 末步预留接线');
  const src = CODE(`${A}/src/main/core/exec-step.ts`);
  ok(/OUTPUT_ONLY_TOOLS = new Set\(\['write_file', 'edit_file', 'create_deliverable', 'register_deliverable', 'finalize_task', 'ask_user', 'execute_command'\]\)/.test(src),
    'G2-1 末步预留保留 execute_command');
  ok(src.includes('isStepCapClosingCommand(cmd)') && src.includes("deny_kind: 'step_cap_tool'"), 'G2-2 execute_command 包收尾白名单窄口');
  ok(src.includes('STEP_CAP_EXEC_GUARD'), 'G2-3 窄口幂等标记在位');
  ok(!/OUTPUT_ONLY_TOOLS = new Set\(\['write_file'[^\n]*'read_file'/.test(src), 'G2-4 末步预留不放开 read_file');
}

function groupG3(): void {
  console.log('\n【G3】暂停立即中止（句柄行为 + 接线）');
  const ctrl = new AbortController();
  registerTaskRun('t-b2', ctrl);
  ok(hasTaskRun('t-b2'), 'G3-1 登记在途 run');
  ok(abortTaskRun('t-b2', '被 interrupt 中断') === true, 'G3-2 abortTaskRun 返回 true');
  ok(ctrl.signal.aborted === true, 'G3-3 signal 立即 aborted');
  ok(String((ctrl.signal.reason as Error)?.message || '').includes('interrupt'), 'G3-4 abort reason 带 interrupt 关键字（catch 据此走中断支）');
  unregisterTaskRun('t-b2', ctrl);
  ok(abortTaskRun('t-b2', 'x') === false, 'G3-5 无句柄时返回 false（不假装断了）');
  const exe = CODE(`${A}/src/main/core/agent-executor.ts`);
  const iInterrupt = exe.indexOf('export function interruptTask');
  ok(iInterrupt >= 0 && exe.indexOf('pauseTask(db, { taskId, reason: PAUSE_REASON_USER_INTERRUPT })', iInterrupt) > iInterrupt,
    'G3-6 interruptTask 先落 paused');
  ok(exe.indexOf("abortTaskRun(taskId, '被 interrupt 中断')", iInterrupt) > iInterrupt,
    'G3-7 interruptTask 随即中止在途 run');
  const ipc = CODE(`${A}/src/main/ipc/project.ipc.ts`);
  ok(/status === 'paused'[\s\S]{0,600}\['running', 'executing', 'preparing', 'planning'\]\.includes\(task\.status\)[\s\S]{0,200}interruptTask\(db, id\)/.test(ipc),
    'G3-8 GUI 暂停在途态走 interruptTask（暂停即中止）');
  const sdk = CODE(`${A}/src/main/core/run-stream-sdk.ts`);
  ok((sdk.match(/if \(streamError && !ToolExecutionError\.isInstance\(streamError\)\) throw streamError;/g) ?? []).length === 2,
    'G3-9 B1 错误分片抛回 catch（防暂停后仍在吞错空转）');
}

function groupG4(): void {
  console.log('\n【G4】98% 硬限窄口不回归');
  ok(isHardCapGitClosingCommand('git add -- a.ts'), 'G4-1 硬限放行 git add -- <路径>');
  ok(!isHardCapGitClosingCommand('pnpm build'), 'G4-2 硬限仍拒 pnpm build（旧判据不被 B2 放宽）');
  ok(!isHardCapGitClosingCommand('pnpm typecheck'), 'G4-3 硬限仍拒 pnpm typecheck');
  ok(!isStepCapClosingCommand('git add -A'), 'G4-4 末步预留同样拒 git add -A');
}

async function main(): Promise<void> {
  console.log('== zx_20261217_3 B2: 暂停中止与步数末步预留收尾白名单（M-02/M-30/M-31）==');
  checkBuildPins(ok);
  groupG1();
  groupG2();
  groupG3();
  groupG4();
  console.log(`\n[rr_zx_20261217_3_b2] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
