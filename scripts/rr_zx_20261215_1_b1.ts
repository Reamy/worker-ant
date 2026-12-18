/**
 * zx_20261215_1 B1 受控回归：提交/工具闸摩擦治理（M-14 + M-03 + M-04）。
 *
 * 覆盖：
 *   A 提交两步模板：组合 add+commit 仍拒且错误文案/提示含两步模板；单独 add / commit -- paths 放行；
 *     bulk/amend/forbid 仍拒；密钥闸组合文案同读两步模板；真密钥样式仍被 secretGateForCommand 拦。
 *   B 只读 bash 前导 cd 剥离：`cd <workingDir> && …` / `;` 放行；异目录 cd、关闭多段开关、
 *     单段纯 cd 仍拒；`sqlite3`/`tsx` 仍不在白名单；`cut`/`ps` 放行。
 *   C 接线：shell.ts 校验调用确传 workingDir；能力简报含提交纪律。
 *
 * 纪律：零 electron、纯函数 + node:sqlite 不需要；断言文案不含失败字形；
 *   本文件不得出现可被 scanForSecrets 命中的字面量口令（测试串运行时拼接）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gitWriteRefusal, COMMIT_TWO_STEP_TEMPLATE, hasGitAddSubcommand } from '../apps/worker-ant-desktop/src/main/core/git-write-policy.js';
import { secretGateForCommand, scanForSecrets, hasGitAddBeforeCommitOrPush } from '../apps/worker-ant-desktop/src/main/core/secret-scan.js';
import {
  validateReadonlyBashCommand,
  SAFE_READONLY_COMMANDS,
  buildToolConstraintBrief,
} from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function groupCommitTemplate(): void {
  console.log('\n【A】提交两步模板与判据不放宽');
  const sub = { isSubtask: true };
  const rootTask = { isSubtask: false };

  // 组合命令：仍被 git 写形状闸拒，且文案给两步可执行模板
  const combo = 'git add a.ts && git commit -m "x"';
  ok(hasGitAddSubcommand(combo), 'A1 组合命令识别出含 git add 子命令');
  const r = gitWriteRefusal(combo, sub);
  eq(r?.deny_kind, 'git_commit_needs_pathspec', 'A2 子任务 add && commit 仍拒（判据不放宽）');
  ok(!!r && r.error.includes(COMMIT_TWO_STEP_TEMPLATE), 'A3 拒因 error 含两步模板（同一真源常量）');
  ok(!!r && r.hint.includes('git add -- <你的文件...>') && r.hint.includes('git commit -m "<说明>" -- <你的文件...>'), 'A4 拒因 hint 给可直接照做的两条命令');
  ok(!!r && r.error.includes('不能组合'), 'A5 组合形状的 error 优先点出组合问题');

  // 单独两条仍放行（两侧标本）
  ok(gitWriteRefusal('git add -- a.ts', sub) === null, 'A6 单独 git add -- 放行（无 commit）');
  ok(gitWriteRefusal('git commit -m "x" -- a.ts', sub) === null, 'A7 单独路径限定 commit 放行');
  ok(gitWriteRefusal('git commit -m "x" -- a.ts b.ts', sub) === null, 'A8 多路径限定 commit 放行');

  // 无 add 的裸 commit 仍拒，但文案也有两步模板
  const bare = gitWriteRefusal('git commit -m "x"', sub);
  eq(bare?.deny_kind, 'git_commit_needs_pathspec', 'A9 子任务裸 commit 仍拒');
  ok(!!bare && bare.hint.includes(COMMIT_TWO_STEP_TEMPLATE), 'A10 裸 commit 拒因也含两步模板');

  // bulk / amend / forbid 仍拒
  eq(gitWriteRefusal('git commit -a -m "x" -- a.ts', sub)?.deny_kind, 'git_commit_bulk_forbidden', 'A11 子任务 -a 仍拒（即使带路径）');
  eq(gitWriteRefusal('git add a.ts && git commit -am "x"', sub)?.deny_kind, 'git_commit_bulk_forbidden', 'A12 组合 + -am 仍拒');
  eq(gitWriteRefusal('git commit --amend --no-edit', rootTask)?.deny_kind, 'git_amend_forbidden', 'A13 root --amend 仍拒');
  eq(gitWriteRefusal('git commit --amend --no-edit -- a.ts', sub)?.deny_kind, 'git_amend_forbidden', 'A14 子任务路径限定 --amend 仍拒');
  eq(gitWriteRefusal('git commit -m x', { isSubtask: true, commitPolicy: 'parent' })?.deny_kind, 'git_commit_forbidden', 'A15 commit_policy=parent 仍拒');
  ok(gitWriteRefusal('git commit -m x', rootTask) === null, 'A16 root 裸 commit 放行（父任务收口路径不变）');

  // 密钥闸组合文案同读两步模板；真密钥仍拦（临时真 git 仓库）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-rr-b1-secret-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'rr@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'RR'], { cwd: dir, stdio: 'ignore' });
    const fakeKey = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
    ok(scanForSecrets(`k = ${JSON.stringify(fakeKey)}`).some((h) => h.kind === 'cloud_key'), 'A17 真密钥样式仍被测出（cloud_key）');
    fs.writeFileSync(path.join(dir, 'secret.py'), `KEY = ${JSON.stringify(fakeKey)}\n`, 'utf-8');
    execFileSync('git', ['add', 'secret.py'], { cwd: dir, stdio: 'ignore' });

    const comboGate = secretGateForCommand('git add secret.py && git commit -m x', dir);
    ok(comboGate.blocked && comboGate.payload?.deny_kind === 'secret_in_commit', 'A18 组合 add+commit 仍被密钥闸拒');
    ok(String(comboGate.payload?.error ?? '').includes(COMMIT_TWO_STEP_TEMPLATE), 'A19 密钥闸组合 error 含两步模板');
    ok(String(comboGate.payload?.hint ?? '').includes(COMMIT_TWO_STEP_TEMPLATE), 'A20 密钥闸组合 hint 含两步模板');
    ok(hasGitAddBeforeCommitOrPush('git add secret.py && git commit -m x'), 'A21 hasGitAddBeforeCommitOrPush 判据仍在册');

    const stagedGate = secretGateForCommand('git commit -m x -- secret.py', dir);
    ok(stagedGate.blocked && String(stagedGate.payload?.error ?? '').includes('疑似明文凭据'),
      'A22 已暂存真密钥：单独 commit 仍被扫出并拦');
    ok(stagedGate.blocked && Array.isArray(stagedGate.payload?.hits) && (stagedGate.payload?.hits as unknown[]).length > 0,
      'A23 真密钥拦截载荷仍带 hits（因由未丢）');

    execFileSync('git', ['reset', '-q'], { cwd: dir, stdio: 'ignore' });
    fs.writeFileSync(path.join(dir, 'clean.py'), 'print("ok")\n', 'utf-8');
    execFileSync('git', ['add', 'clean.py'], { cwd: dir, stdio: 'ignore' });
    const cleanGate = secretGateForCommand('git commit -m clean -- clean.py', dir);
    ok(!cleanGate.blocked, 'A24 干净暂存 + 路径限定 commit 放行（未误伤正常提交）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function groupCdAndWhitelist(): void {
  console.log('\n【B】前导 cd 剥离与只读白名单');
  const work = path.resolve(os.tmpdir(), 'wa-rr-b1-work');
  const view = (cmd: string, allowMultiSegment = true, workingDir: string | undefined = work) =>
    validateReadonlyBashCommand(cmd, { allowMultiSegment, workingDir });

  // 等价前导 cd 放行
  ok(view(`cd ${work} && git status`).ok, 'B1 cd <workingDir> && git status 放行');
  ok(view(`cd ${work} && ls -la`).ok, 'B2 cd <workingDir> && ls 放行');
  ok(view(`cd ${work}; grep -n x f.txt`).ok, 'B3 cd <workingDir> ; grep 放行（分号形式）');
  ok(view('cd . && git status --short').ok, 'B4 相对路径 cd . 解析后等于 workingDir 放行');
  ok(view(`cd ${work}/ && pwd`).ok, 'B5 尾斜杠等价路径放行');
  ok(view(`cd "${work} with space" && ls`, true, `${work} with space`).ok, 'B6 含空格目录（引号）解析等价放行');

  // 异目录 / 关闭开关 / 单段纯 cd / 危险命令仍拒
  const etc = view('cd /etc && cat /etc/hosts');
  ok(!etc.ok, 'B7 异目录 cd /etc && cat 仍拒');
  const etcErr = etc.ok ? '' : String((etc.payload as { error?: string }).error ?? '');
  ok(etcErr.includes('execute_command'), 'B8 异目录 cd 仍给原提示（点名 execute_command）');
  ok(!view(`cd ${work} && cat a.txt > out.txt`).ok, 'B9 剥离后仍逐段校验：重定向仍拒');
  ok(!view(`cd ${work} && rm -rf /tmp/x`).ok, 'B10 剥离后仍逐段校验：破坏性仍拒');
  ok(!view(`cd ${work} && sqlite3 x.db ".tables"`).ok, 'B11 剥离后 whitelist 外命令仍拒');
  ok(!view(`cd ${work} && ls`, false).ok, 'B12 多段开关关时 cd && 仍拒（不因剥离改变旧行为）');
  ok(!validateReadonlyBashCommand(`cd ${work}`, { allowMultiSegment: true, workingDir: work }).ok,
    'B13 单段纯 cd <-workingDir> 维持拒绝（最小改动，未放宽单段 cd 判据）');
  ok(!validateReadonlyBashCommand(`cd ${work} && ls`, { allowMultiSegment: true }).ok,
    'B14 未传 workingDir 时 cd && 仍拒（旧调用点行为不变）');
  // zx_20261217_1 B2（修 M-16）：放行 `cd <workingDir 内子目录> && 只读命令`（校验时剥前缀，执行仍原命令）；
  //   越出 workingDir 的 cd 仍拒。旧断言「子目录 cd 一律拒」按新真源改钉（不是放宽）。
  ok(view(`cd ${work}/sub && ls`).ok, 'B15 工作目录内子目录 cd && ls 放行（B2 修 M-16）');
  ok(!view(`cd ${work}/../outside && ls`).ok, 'B15b 越出工作目录的相对 cd 仍拒');

  // cut/ps 放行；sqlite3/tsx 仍拒
  ok(SAFE_READONLY_COMMANDS.has('cut') && SAFE_READONLY_COMMANDS.has('ps'), 'B16 SAFE_READONLY_COMMANDS 含 cut / ps');
  ok(!SAFE_READONLY_COMMANDS.has('sqlite3') && !SAFE_READONLY_COMMANDS.has('tsx'), 'B17 sqlite3 / tsx 不进只读白名单');
  ok(validateReadonlyBashCommand('cut -d, -f1 a.csv').ok, 'B18 cut 只读调用放行');
  ok(validateReadonlyBashCommand('ps aux').ok, 'B19 ps 只读调用放行');
  const sqlite = validateReadonlyBashCommand('sqlite3 data/x.db ".tables"');
  ok(!sqlite.ok && sqlite.payload.deny_kind === 'not_in_whitelist', 'B20 sqlite3 仍拒且带 not_in_whitelist');
  const tsx = validateReadonlyBashCommand('tsx scripts/x.ts');
  ok(!tsx.ok && tsx.payload.deny_kind === 'not_in_whitelist', 'B21 tsx 仍拒且带 not_in_whitelist');
}

function groupWiring(): void {
  console.log('\n【C】接线与简报');
  const shell = read(`${A}/src/main/core/tools/shell.ts`);
  ok(shell.includes('validateReadonlyBashCommand(command, { allowMultiSegment: readBoolSetting(db, \'engine.shell_multi_segment\'), workingDir })'),
    'C1 bash 校验调用点已传 workingDir（与开关同处）');
  const brief = buildToolConstraintBrief();
  ok(brief.includes('提交纪律') && brief.includes(COMMIT_TWO_STEP_TEMPLATE), 'C2 能力简报含提交纪律与两步模板');
  ok(brief.includes('cd <当前工作目录>'), 'C3 能力简报说明等价前导 cd 会被剥离');
  ok(brief.includes(`共 ${SAFE_READONLY_COMMANDS.size} 条`), 'C4 简报白名单条数由集合派生（未手抄）');
  const selfText = fs.readFileSync(__filename, 'utf-8');
  eq(scanForSecrets(selfText), [], 'C5 本回归脚本自身零命中（提交自身不被密钥闸拦）');
}

function main(): void {
  console.log('== zx_20261215_1 B1: 提交与工具闸摩擦 ==');
  groupCommitTemplate();
  groupCdAndWhitelist();
  groupWiring();
  console.log(`\n[rr_zx_20261215_1_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
