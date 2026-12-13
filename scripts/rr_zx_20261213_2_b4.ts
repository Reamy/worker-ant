/**
 * zx_20261213_2 B4 受控回归：同名里程碑重复提交的软提示（F8）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkBuildPins } from './lib/rr-pins.js';
import { isGitCommitCommand, readHead, duplicateMilestoneCommitHint } from '../apps/worker-ant-desktop/src/main/core/git-commit-hint.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const git = (dir: string, ...args: string[]): string => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf-8' });

function main(): void {
  checkBuildPins(ok);

  console.log('\n【A】命令识别');
  ok(isGitCommitCommand('git commit -m "x"'), 'A1 识别 git commit');
  ok(!isGitCommitCommand('git status'), 'A2 不误认 git status');
  ok(!isGitCommitCommand('git commit-tree abc'), 'A3 不误认 commit-tree');

  console.log('\n【B】同名里程碑提交提示（真实临时仓）');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-commit-'));
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'rr@example.com');
  git(dir, 'config', 'user.name', 'RR');
  const f = path.join(dir, 'a.txt');
  fs.writeFileSync(f, '1');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'zx_20261213_2 测试里程碑');
  const before = readHead(dir);
  fs.writeFileSync(f, '2');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'zx_20261213_2 测试里程碑');
  const after = readHead(dir);
  const hint = duplicateMilestoneCommitHint(before, after);
  ok(!!hint && hint.includes('同名里程碑'), 'B1 同名补提交给出提示', String(hint));
  ok(duplicateMilestoneCommitHint(after, readHead(dir)) === null, 'B2 HEAD 未变不提示');

  fs.writeFileSync(f, '3');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'zx_20261213_2 另一笔');
  ok(duplicateMilestoneCommitHint(after, readHead(dir)) === null, 'B3 主题不同不提示');

  fs.writeFileSync(f, '4');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'ordinary commit');
  ok(duplicateMilestoneCommitHint(readHead(dir), null) === null, 'B4 非 zx 主题/无 HEAD 不提示');

  console.log('\n【C】接线');
  const shell = fs.readFileSync('apps/worker-ant-desktop/src/main/core/tools/shell.ts', 'utf8');
  ok(shell.includes('duplicateMilestoneCommitHint(commitHeadBefore, readHead(workingDir))'), 'C1 execute_command 已接线');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
