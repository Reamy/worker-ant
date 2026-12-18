/**
 * zx_20261218_4 B5 受控回归 —— 工具面提示（M-14/M-17）+ 监控台账口径降噪（M-11②③）。
 */
import { checkBuildPins } from './lib/rr-pins.js';
import {
  validateReadonlyBashCommand,
  SAFE_READONLY_COMMANDS,
  SHELL_UNSUPPORTED_FORMS_HINT,
} from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';
import { gitWriteRefusal, COMMIT_TWO_STEP_TEMPLATE } from '../apps/worker-ant-desktop/src/main/core/git-write-policy.js';
import {
  buildBaselineReconcileChecks,
  isMonitorFindingsPath,
} from '../apps/worker-ant-desktop/src/main/core/start-baseline-reconcile.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);
}

function groupTsx(): void {
  console.log('\n【A】M-14 tsx 白名单拒绝提示');
  ok(!SAFE_READONLY_COMMANDS.has('tsx') && !SAFE_READONLY_COMMANDS.has('ts-node'), 'A1 白名单未扩（tsx/ts-node 仍不在）');
  const prefix = 'tsx 不在只读白名单。特权命令(安装依赖/启动服务)请用 ask_user→run_privileged。';
  const r = validateReadonlyBashCommand('./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/x.ts');
  const res = r as { ok?: boolean; payload?: { error?: string; deny_kind?: string } };
  ok(res.ok === false, 'A2 tsx 仍被 bash 拒（判据未放宽）');
  eq(res.payload?.deny_kind, 'not_in_whitelist', 'A3 deny_kind 仍为 not_in_whitelist');
  const msg = String(res.payload?.error ?? '');
  ok(msg.startsWith(prefix), 'A4 原句前缀保持');
  ok(msg.includes('execute_command') && msg.includes('tsx scripts/'), 'A5 提示改用 execute_command 并给 tsx 路径示例');
  ok(msg.includes(SHELL_UNSUPPORTED_FORMS_HINT), 'A6 仍附统一不支持形态提示');
  const nodeR = validateReadonlyBashCommand('ts-node scripts/x.ts');
  const nodeMsg = String((nodeR as { payload?: { error?: string } }).payload?.error ?? '');
  ok(nodeMsg.includes('execute_command') && nodeMsg.includes('tsx scripts/'), 'A7 ts-node 同样给出 execute_command 出路');
  // 既有 npx/vitest/curl 原样
  const npxMsg = String((validateReadonlyBashCommand('npx tsx scripts/x.ts') as { payload?: { error?: string } }).payload?.error ?? '');
  ok(npxMsg.includes('pnpm exec') && npxMsg.includes('node_modules/.bin/'), 'A8 npx 既有提示不变');
  const vitMsg = String((validateReadonlyBashCommand('vitest run') as { payload?: { error?: string } }).payload?.error ?? '');
  ok(vitMsg.includes('跑测试请改用 execute_command'), 'A9 vitest 既有提示不变');
}

function groupM17(): void {
  console.log('\n【B】M-17 裸 commit 路径限定提示（既有闸不改）');
  const bare = gitWriteRefusal('git commit -m "x"', { isSubtask: true });
  ok(bare?.deny_kind === 'git_commit_needs_pathspec', 'B1 子任务裸 commit 仍拒');
  ok(!!bare && bare.hint.includes(COMMIT_TWO_STEP_TEMPLATE) && bare.hint.includes('-- <你的文件...>'),
    'B2 提示含两步模板与路径限定示例');
  ok(gitWriteRefusal('git commit -m "x" -- a.ts', { isSubtask: true }) === null, 'B3 路径限定 commit 仍放行（两侧）');
}

function groupBaseline(): void {
  console.log('\n【C】M-11②③ 监控台账单列降噪');
  ok(isMonitorFindingsPath('plans/improve/zx_20261218_3_monitor_findings.md'), 'C1 台账路径识别（plans 下）');
  ok(isMonitorFindingsPath('plans\\improve\\zx_20261218_1_monitor_findings.md'), 'C2 反斜杠归一后识别');
  ok(!isMonitorFindingsPath('plans/improve/zx_20261218_4.md'), 'C3 普通方案文档不误判');

  const groups = {
    preexisting: ['plans/improve/zx_20261218_3_monitor_findings.md', 'plans/improve/zx_20261218_1_monitor_findings.md', 'src/a.ts'],
    added: ['plans/improve/other_monitor_findings.md', 'src/b.ts'],
    vanished: [],
  };
  const lines = buildBaselineReconcileChecks(groups, { title: '方案收口与提交', reportText: '本轮只提 src/a.ts 与 src/b.ts' });
  ok(lines.some((l) => l.includes('[INFO] 监控台账') && l.includes('zx_20261218_3_monitor_findings.md') && l.includes('other_monitor_findings.md')),
    'C4 监控台账单列 INFO 行');
  ok(!lines.some((l) => l.includes('开局既有改动 3 项')), 'C5 开局既有数量不含监控台账');
  ok(lines.some((l) => l.includes('开局既有改动 1 项') && l.includes('src/a.ts')), 'C6 普通开局既有 1 项仍如实报');
  ok(lines.some((l) => l.includes('本轮新增改动 1 项') && l.includes('src/b.ts')), 'C7 普通本轮新增仍如实报');
  ok(!lines.some((l) => l.startsWith('[WARN] 报告未逐条说明')), 'C8 报告说明普通既有后不因台账触发 WARN');

  const silent = buildBaselineReconcileChecks({ preexisting: ['src/a.ts', 'plans/improve/x_monitor_findings.md'], added: [], vanished: [] }, { title: '方案收口与提交', reportText: '无关' });
  const warnLine = silent.find((l) => l.startsWith('[WARN] 报告未逐条说明')) ?? '';
  ok(warnLine.includes('src/a.ts') && !warnLine.includes('x_monitor_findings.md'), 'C9 报告未提普通既有仍 WARN，且不列监控台账');

  // 反侧：无监控台账的普通组与旧行为一致
  const plain = buildBaselineReconcileChecks({ preexisting: ['a.txt', 'b.txt'], added: ['c.txt'], vanished: [] }, { title: '方案收口与提交', reportText: '无关' });
  ok(plain.some((l) => l.includes('开局既有改动 2 项')) && plain.some((l) => l.startsWith('[WARN] 报告未逐条说明')),
    'C10 普通路径组口径不变（旧行为）');
}

function main(): void {
  console.log('== zx_20261218_4 B5: 工具面提示与 finalize 口径降噪 ==');
  checkBuildPins(ok);
  groupTsx();
  groupM17();
  groupBaseline();
  console.log(`\n[rr_zx_20261218_4_b5] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
