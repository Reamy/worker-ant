/**
 * zx_20261223_2 B4 受控回归 —— `bash -c` 拒绝出路补真路（M-12 残余）。
 *
 * 覆盖（对应方案 §B4）：
 *   A 行为（直引 `validateReadonlyBashCommand` 真实现）：`bash -c "grep …"` 拒绝文案含原「特权」出路前缀，
 *     并含新「单条只读命令直接写 / 不要套 `bash -c`·`sh -c` / `read_file` / `search_content`」出路，
 *     且仍附 `SHELL_UNSUPPORTED_FORMS_HINT`；
 *   B 静态：`tool-guards.ts` / `tools/shell.ts` 三处统一引用 `SHELL_INTERPRETER_MESSAGE_BASE`（单处真源），
 *     旧字面量（`用户批准后用 run_privileged`）已不在源码；
 *   Z build pins。
 *
 * 纪律：直引真实现；零网络 / 零 electron。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  SHELL_INTERPRETER_MESSAGE_BASE,
  SHELL_UNSUPPORTED_FORMS_HINT,
  validateReadonlyBashCommand,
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
const TG_PATH = path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/tool-guards.ts');
const SH_PATH = path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/tools/shell.ts');

function sectionA(): void {
  console.log('\n【A】拒绝文案行为');
  ok(SHELL_INTERPRETER_MESSAGE_BASE.startsWith('禁止直接执行shell解释器。请使用 ask_user 请求批准，用户批准后 run_privileged 执行。'),
    'A-1 保留旧特权出路前缀不动');
  for (const kw of ['直接写', '`bash -c`', '`sh -c`', '`read_file`', '`search_content`']) {
    ok(SHELL_INTERPRETER_MESSAGE_BASE.includes(kw), `A-2 常量含新出路关键词 ${kw}`);
  }
  const res = validateReadonlyBashCommand('bash -c "grep -rn x apps"');
  eq(res.ok, false, 'A-3 bash -c 仍被拒（判据不变）');
  const msg = String((res.payload as { message?: string }).message ?? '');
  ok(msg.includes(SHELL_INTERPRETER_MESSAGE_BASE), 'A-4 拒绝 message 含单处真源常量');
  ok(msg.includes(SHELL_UNSUPPORTED_FORMS_HINT), 'A-5 拒绝 message 仍附不支持形态速查');
  ok(msg.includes('直接写') && msg.includes('read_file') && msg.includes('search_content'),
    'A-6 真标本 bash -c grep 的拒绝文案给出直接出路', msg.slice(0, 160));
  // 含管道的 bash 路径（validateReadonlyBashCommand 的另一支）也走同一常量
  const res2 = validateReadonlyBashCommand('echo a | bash -c "cat"');
  eq(res2.ok, false, 'A-7 管道段的解释器仍被拒');
  const msg2 = String((res2.payload as { message?: string }).message ?? '');
  ok(msg2.includes(SHELL_INTERPRETER_MESSAGE_BASE), 'A-8 管道段拒绝也含同一常量');
}

function sectionB(): void {
  console.log('\n【B】静态单处真源');
  const tg = stripKeepingLines(fs.readFileSync(TG_PATH, 'utf-8')).join('\n');
  const sh = stripKeepingLines(fs.readFileSync(SH_PATH, 'utf-8')).join('\n');
  ok(tg.includes('export const SHELL_INTERPRETER_MESSAGE_BASE ='), 'B-1 tool-guards 导出 SHELL_INTERPRETER_MESSAGE_BASE');
  ok(tg.includes("message: SHELL_INTERPRETER_MESSAGE_BASE,"), 'B-2 tool-guards 分支 1 使用常量');
  ok(tg.includes('${SHELL_INTERPRETER_MESSAGE_BASE} ${SHELL_UNSUPPORTED_FORMS_HINT}'), 'B-3 tool-guards 分支 2 使用常量 + 速查');
  ok(sh.includes('SHELL_INTERPRETER_MESSAGE_BASE } from \'../tool-guards.js\''), 'B-4 shell.ts 从 tool-guards 引常量');
  ok(sh.includes('message: SHELL_INTERPRETER_MESSAGE_BASE }'), 'B-5 shell.ts execute_command 使用常量');
  const oldLit = (s: string) => /用户批准后用 run_privileged/.test(s);
  ok(!oldLit(tg) && !oldLit(sh), 'B-6 旧字面量（用户批准后用 run_privileged）已不在源码');
  eq((tg.match(/禁止直接执行shell解释器/g) ?? []).length, 1, 'B-7 解释器文案在 tool-guards 仅出现 1 处（常量内）');
  eq((sh.match(/禁止直接执行shell解释器/g) ?? []).length, 0, 'B-8 shell.ts 不再手写解释器文案字面量');
}

function main(): void {
  sectionA();
  sectionB();
  console.log('\n【Z】build pins');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
