/**
 * zx_20261202_5 S1 受控回归 —— 「建单与提交纪律」。
 *
 * 覆盖三组（对应方案 §4 S1 的 A1/A2）：
 *   T 标题清洗：空/空白/仅 `[Sub] ` 一律拒；`[Sub] ` 不双前缀；普通标题原样 trim。
 *   C 提交意图：否定句（不得/不执行任何 git 操作/由父任务统一提交）⇒ forbidden；
 *              肯定指令（请提交/最后需要提交）⇒ required；裸提及保持旧行为；
 *              `commit_policy` 显式覆盖。
 *   G git 写形状：amend 全拒；子任务裸 commit/-a 拒、带 `-- <paths>` 放行；root 裸 commit 放行；
 *              `commit-graph`/`git log` 不误判。
 *   接线：`resource.ts`/`control.ts` 用清洗入口；`control-finalize.ts` 用三态判据 + 路径限定话术；
 *         `shell.ts` 在 execute_command/bash/run_privileged 三处都调 git 写闸。
 *
 * 纪律：直引生产真实现；断言文案不含失败字形；不新增 build 钉字面量；`checkBuildPins(ok)` 不传 distDir。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { cleanTaskTitle, cleanSubagentTitle } from '../apps/worker-ant-desktop/src/main/core/task-title.js';
import { commitIntentOf, resolveCommitIntent } from '../apps/worker-ant-desktop/src/main/core/commit-policy.js';
import { gitWriteRefusal } from '../apps/worker-ant-desktop/src/main/core/git-write-policy.js';
import { gitGateVerdict } from '../apps/worker-ant-desktop/src/main/core/task-file-ledger.js';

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

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (p: string): string => fs.readFileSync(path.join(root, p), 'utf-8');

function groupTitle(): void {
  eq(cleanTaskTitle('  修标题  '), { ok: true, title: '修标题' }, 'T1 普通标题 trim 后保留');
  ok(!cleanTaskTitle('').ok, 'T2 空标题被拒');
  ok(!cleanTaskTitle('   ').ok, 'T3 纯空白标题被拒');
  ok(!cleanTaskTitle(undefined).ok, 'T4 undefined 标题被拒（不落 undefined）');
  eq(cleanSubagentTitle('[Sub] S1 · 三心口径'), { ok: true, title: 'S1 · 三心口径' }, 'T5 子任务标题剥一次 [Sub] 前缀');
  eq(cleanSubagentTitle('[Sub] [Sub] S1 · x'), { ok: true, title: 'S1 · x' }, 'T6 重复 [Sub] 前缀被折叠（不出现 [Sub] [Sub]）');
  ok(!cleanSubagentTitle('[Sub] ').ok, 'T7 只有 [Sub] 前缀 ⇒ 被拒');
  ok(!cleanSubagentTitle(undefined).ok, 'T8 undefined 子任务标题被拒');
}

function groupCommitIntent(): void {
  eq(commitIntentOf('S1', '不得 git add/commit/push'), 'forbidden', 'C1 「不得 git commit」⇒ forbidden（不再逼提交）');
  eq(commitIntentOf('S1', '不执行任何 git 操作（`git add` / `git commit` / `git amend` 全部禁止）'), 'forbidden', 'C2 「不执行任何 git 操作」⇒ forbidden');
  eq(commitIntentOf('S1', '不要提交，本任务只落盘'), 'forbidden', 'C3 「不要提交」⇒ forbidden');
  eq(commitIntentOf('S1', '提交由父任务统一做'), 'forbidden', 'C4 「提交由父任务统一做」⇒ 交接，不是要求本任务提交');
  eq(commitIntentOf('S1', '最后需要提交变更'), 'required', 'C5 「最后需要提交变更」⇒ required');
  eq(commitIntentOf('S1', '请提交本任务文件，但不要提交他人改动'), 'required', 'C6 肯定指令优先于否定 ⇒ required（整体要提交）');
  eq(commitIntentOf('S1', '请勿提交'), 'forbidden', 'C7 「请勿提交」不被当成「请提交」');
  eq(commitIntentOf('S1', '本项目使用 git 管理'), 'required', 'C8 裸提及保持旧行为 ⇒ required');
  eq(commitIntentOf('S1', '普通分析任务，产出放回结果里'), 'unspecified', 'C9 完全没提 git/提交 ⇒ unspecified');
  eq(resolveCommitIntent({ title: 'S1', description: '最后需要提交变更' }, 'parent'), 'forbidden', 'C10 commit_policy=parent 覆盖题面 ⇒ forbidden');
  eq(resolveCommitIntent({ title: 'S1', description: '不得 git commit' }, 'self'), 'required', 'C11 commit_policy=self 覆盖题面 ⇒ required');
  eq(resolveCommitIntent({ title: 'S1', description: '不得 git commit' }, 'typo'), 'forbidden', 'C12 非法策略不猜、回落题面 ⇒ forbidden');
}

function groupGitWrite(): void {
  const sub = { isSubtask: true };
  const rootTask = { isSubtask: false };
  ok(gitWriteRefusal('git commit -m "x"', sub)?.deny_kind === 'git_commit_needs_pathspec', 'G1 子任务裸 commit ⇒ 拒（需 -- <paths>）');
  ok(gitWriteRefusal('git commit -m "x" -- a.ts b.ts', sub) === null, 'G2 子任务带 -- <paths> ⇒ 放行');
  ok(gitWriteRefusal('git commit -a -m "x" -- a.ts', sub)?.deny_kind === 'git_commit_bulk_forbidden', 'G3 子任务 -a ⇒ 拒（即使带路径）');
  ok(gitWriteRefusal('git commit -am "x"', sub)?.deny_kind === 'git_commit_bulk_forbidden', 'G4 子任务 -am ⇒ 拒');
  ok(gitWriteRefusal('git commit -m "x"', rootTask) === null, 'G5 root 裸 commit ⇒ 放行（父任务收口路径）');
  ok(gitWriteRefusal('git commit --amend --no-edit', rootTask)?.deny_kind === 'git_amend_forbidden', 'G6 root 也禁 --amend');
  ok(gitWriteRefusal('git commit --amend --no-edit', sub)?.deny_kind === 'git_amend_forbidden', 'G7 子任务禁 --amend');
  ok(gitWriteRefusal('git -C repo commit -m x', sub)?.deny_kind === 'git_commit_needs_pathspec', 'G8 git -C 形式仍识别');
  ok(gitWriteRefusal('git commit-graph write', sub) === null, 'G9 commit-graph 不误判');
  ok(gitWriteRefusal('git log --oneline -1', sub) === null, 'G10 只读 git 不误判');
  ok(gitWriteRefusal('git commit -m x', { isSubtask: true, commitPolicy: 'parent' })?.deny_kind === 'git_commit_forbidden', 'G11 commit_policy=parent ⇒ 子任务 commit 被拒');
  ok(gitWriteRefusal('git commit -m x', { isSubtask: false, commitPolicy: 'forbid' })?.deny_kind === 'git_commit_forbidden', 'G12 commit_policy=forbid ⇒ root 也拒');

  // 既有提交闸纯函数语义未被改坏：题面要求提交 + 有 shell + 自有文件脏 ⇒ block。
  const verdict = gitGateVerdict({ mentionsGit: true, hasShell: true, owned: ['/r/a.ts'], dirt: [{ root: '/r', lines: [' M a.ts'] }] });
  eq(verdict.mode, 'block', 'G13 既有 gitGateVerdict 语义不变（要求提交 + 脏 ⇒ block）');
  eq(gitGateVerdict({ mentionsGit: false, hasShell: true, owned: [], dirt: [] }).mode, 'pass', 'G14 不要求提交 ⇒ pass');
}

function groupWiring(): void {
  const resource = read(`${A}/src/main/core/tools/resource.ts`);
  const control = read(`${A}/src/main/core/tools/control.ts`);
  const finalize = read(`${A}/src/main/core/tools/control-finalize.ts`);
  const shell = read(`${A}/src/main/core/tools/shell.ts`);

  ok(resource.includes('cleanSubagentTitle('), 'W1 spawn_subagent 走标题清洗入口');
  ok(control.includes('cleanTaskTitle('), 'W2 create_task 走标题清洗入口');
  ok(resource.includes("commit_policy: { type: 'string'") && control.includes("commit_policy: { type: 'string'"), 'W3 两个建单工具都暴露 commit_policy');
  ok(finalize.includes('resolveCommitIntent('), 'W4 finalize 使用三态提交意图判据');
  ok(finalize.includes("commitIntent === 'forbidden'"), 'W5 否定/父策略分支存在（不硬拦）');
  ok(finalize.includes('git commit -m "<说明>" --'), 'W6 拦截话术为路径限定 commit');
  ok(!finalize.includes('&& git commit -m'), 'W7 反证：旧的裸 add && commit 话术已移除');
  ok((shell.match(/gitWriteGuard\('/g) ?? []).length >= 3, 'W8 shell 三处入口（execute_command/bash/run_privileged）都接 git 写闸');
}

function main(): void {
  console.log('\n=== zx_20261202_5 S1 标题清洗 ===');
  groupTitle();
  console.log('\n=== zx_20261202_5 S1 提交意图 ===');
  groupCommitIntent();
  console.log('\n=== zx_20261202_5 S1 git 写形状 ===');
  groupGitWrite();
  console.log('\n=== zx_20261202_5 S1 接线 ===');
  groupWiring();
  const okPins = (cond: boolean, label: string, detail?: string): void => ok(cond, label, detail);
  checkBuildPins(okPins);
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
