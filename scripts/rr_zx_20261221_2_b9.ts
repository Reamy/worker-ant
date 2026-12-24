/**
 * rr_zx_20261221_2_b9 —— 修复轮 B9 热修「任务详情页空任务渲染崩溃（reading 'created_at' of null）」受控回归。
 *
 * 病根（用户 2026-12-21 13:44 报错）：S1 把状态/派生下沉到 `useTaskDetailState` 后，hook 在壳的
 *   `if (!selectedTask)` 守卫**之前**求值，`firstScreenElapsedMs/decideFirstScreen/buildTaskHeadlineView`
 *   直接 `task!` 解引用 ⇒ task=null 时 `TypeError: Cannot read properties of null (reading 'created_at')`。
 * 钉：
 *   A  `useTaskDetailState.ts` 不再存在未守卫的 `task!` 解引用；
 *   B  首屏派生改为 task 守卫（`task ? decideFirstScreen(...) : null`、`task && firstScreen ? buildTaskHeadlineView(...) : null`、
 *      `firstScreenElapsedMs` 的 `task ? … : 0`、`firstScreen?.needYou`）；
 *   C  静态：每个 `task!.` 出现必须在其所在行处于 `//` 注释或 `task ?` 条件分支（此处以 A 的全文件零 `task!.` 断言兜底）。
 */
import fs from 'node:fs';
import path from 'node:path';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const ROOT = path.join(__dirname, '..');
const hook = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/hooks/useTaskDetailState.ts'), 'utf-8');
const codeLines = hook.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l));
const code = codeLines.join('\n');

ok(!/task!\./.test(code), 'A-1 代码面零 `task!.` 非空解引用');
ok(!/task!\.created_at|task!\.title|task!\.status|task!\.updated_at/.test(code), 'A-2 无 created_at/title/status/updated_at 的 task! 直读');
ok(/const firstScreenElapsedMs = task \? elapsedMsBetweenDbTimes\(execStartedAt \?\? task\.created_at,[^\n]*: 0;/.test(hook), 'B-1 firstScreenElapsedMs 有 task 守卫（否则 0）');
ok(/const firstScreen = task \? decideFirstScreen\(\{ title: task\.title, status: task\.status,/.test(hook) && /\}\) : null;/.test(hook), 'B-2 decideFirstScreen 有 task 守卫（否则 null）');
ok(/const taskHeadline = task && firstScreen \? buildTaskHeadlineView\(\{ status: task\.status, firstScreen,/.test(hook) && /\}\) : null;/.test(hook), 'B-3 buildTaskHeadlineView 有 task&&firstScreen 守卫（否则 null）');
ok(/needYou: firstScreen\?\.needYou\.text \|\| undefined,/.test(hook), 'B-4 coreInfoFacts.needYou 可选链');
ok(/const firstScreenTerminal = statusView\.flags\.isCompleted/.test(hook), 'B-5 终端态判断仍在（未误删）');

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261221_2_b9: ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
