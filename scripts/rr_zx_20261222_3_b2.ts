/**
 * zx_20261222_3 B2 受控回归 —— 提交意图按分句判定（M-14 / M-09）。
 *
 * 覆盖（真源直引 `commitIntentOf` / `resolveCommitIntent`）：
 *   A 真标本：方案收口纪律句（含「勿 git add -A → git commit」）⇒ required（此前误判 forbidden）；
 *   B 既有 12 条标本不回归（C1–C12：禁止 / 交接 / 肯定优先 / 请勿 / 裸提及 / 没说 / 策略覆盖）；
 *   C 边界：跨句/跨分句否定不影响另一分句的肯定；只有 `git add` 被否定、`git commit` 肯定 ⇒ required。
 *
 * 纪律：断言文案不含失败字形；零网络 / 零 electron。
 */
import { commitIntentOf, resolveCommitIntent } from '../apps/worker-ant-desktop/src/main/core/commit-policy.js';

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

function main(): void {
  console.log('\n【A】真标本：方案模板收口纪律句 ⇒ required');
  {
    const closure = '本里程碑完成后只 git add 本里程碑涉及的文件（勿 git add -A）→ git commit，署名 Reamy、不加 Co-Authored-By，message 形如 `zx_20261222_2 S1 执行期拒绝同因熔断与出路提示`。';
    eq(commitIntentOf('S1 执行期拒绝同因熔断与出路提示', closure), 'required', 'A-1 收口纪律句（勿 git add -A → git commit）⇒ required（M-14 原误判 forbidden）');
    eq(commitIntentOf('S2 自演进闭环最后一公里', `按方案实施。\n\n**收口纪律**：**git 提交**：${closure}`), 'required', 'A-2 整段描述包裹收口纪律 ⇒ required');
    eq(commitIntentOf('S1', '只 git add 本里程碑文件，勿 git add -A，完成后 git commit。'), 'required', 'A-3 短句版「勿 git add -A … git commit」⇒ required');
    eq(commitIntentOf('S1', '完成后 git commit -m "x" -- a.ts'), 'required', 'A-4 明确 git commit 命令 ⇒ required');
  }

  console.log('\n【B】既有 12 条标本不回归（zx_20261202_5_s1 C1–C12）');
  {
    eq(commitIntentOf('S1', '不得 git add/commit/push'), 'forbidden', 'B-1 不得 git add/commit/push ⇒ forbidden');
    eq(commitIntentOf('S1', '不执行任何 git 操作（`git add` / `git commit` / `git amend` 全部禁止）'), 'forbidden', 'B-2 不执行任何 git 操作 ⇒ forbidden');
    eq(commitIntentOf('S1', '不要提交，本任务只落盘'), 'forbidden', 'B-3 不要提交 ⇒ forbidden');
    eq(commitIntentOf('S1', '提交由父任务统一做'), 'forbidden', 'B-4 提交由父任务统一做 ⇒ forbidden');
    eq(commitIntentOf('S1', '最后需要提交变更'), 'required', 'B-5 最后需要提交变更 ⇒ required');
    eq(commitIntentOf('S1', '请提交本任务文件，但不要提交他人改动'), 'required', 'B-6 肯定优先于否定 ⇒ required');
    eq(commitIntentOf('S1', '请勿提交'), 'forbidden', 'B-7 请勿提交 ⇒ forbidden');
    eq(commitIntentOf('S1', '本项目使用 git 管理'), 'required', 'B-8 裸提及 ⇒ required');
    eq(commitIntentOf('S1', '普通分析任务，产出放回结果里'), 'unspecified', 'B-9 没说 git/提交 ⇒ unspecified');
    eq(resolveCommitIntent({ title: 'S1', description: '最后需要提交变更' }, 'parent'), 'forbidden', 'B-10 commit_policy=parent 覆盖 ⇒ forbidden');
    eq(resolveCommitIntent({ title: 'S1', description: '不得 git commit' }, 'self'), 'required', 'B-11 commit_policy=self 覆盖 ⇒ required');
    eq(resolveCommitIntent({ title: 'S1', description: '不得 git commit' }, 'typo'), 'forbidden', 'B-12 非法策略回落题面 ⇒ forbidden');
  }

  console.log('\n【C】分句边界');
  {
    eq(commitIntentOf('S1', '不要动他人文件。请提交本任务改动。'), 'required', 'C-1 跨句：前句否定不吞后句肯定 ⇒ required');
    eq(commitIntentOf('S1', '不得 git commit。请提交说明文档。'), 'required', 'C-2 前句禁止 commit、后句请提交 ⇒ 肯定优先 required');
    eq(commitIntentOf('S1', '请勿 git add -A，也不要 git commit'), 'forbidden', 'C-3 git add 与 git commit 都被否定 ⇒ forbidden');
    eq(commitIntentOf('S1', '不要 git commit，产出放回结果里'), 'forbidden', 'C-4 明确不要 git commit ⇒ forbidden');
    eq(commitIntentOf('S1', '执行 git commit --amend 是不允许的'), 'forbidden', 'C-5 目标后禁止（git commit … 不允许）⇒ forbidden');
    eq(commitIntentOf('S1', 'do not commit the changes'), 'forbidden', 'C-6 英文否定 ⇒ forbidden');
    eq(commitIntentOf('S1', 'please commit the changes'), 'required', 'C-7 英文肯定 ⇒ required');
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
