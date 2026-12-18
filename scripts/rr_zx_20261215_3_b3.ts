/**
 * zx_20261215_3 B3 受控回归：探索配额口径与 bash 摩擦（M-09 + 全轮拒绝聚合）。
 *
 * 覆盖：
 *   A 探索判据：只读 sed/awk 与 grep/head/cat 同尺计入探索；收尾命令（pnpm/git/node/tsc）零误伤；
 *     READ_ONLY_BASH_CMDS 与 SAFE_READONLY_COMMANDS 均含 sed/awk。
 *   B 配额耗尽行为：makeNonExplorationCappedTool 包装后，bash `sed -n`/`awk` 被拒 exploration_limit；
 *     收尾命令仍抵达原实现（两只标本）。
 *   C 单文件豁免：zx_20261218_1 S4 改钉——单文件只读 `sed -n '<范围>p' <单文件>` 与 head/tail 同豁免；
 *     awk 仍不豁免，sed 的写回（`-i`）/多文件仍不豁免。
 *   D 写形反例：`sed -i` 与带输出重定向仍被 bash 白名单拒（判据未放宽）。
 *   E 提示文案：SHELL_UNSUPPORTED_FORMS_HINT 单处真源；tool-guards/shell.ts 均引用；
 *     多条拒绝载荷与工具 description 同读该常量；文案含不支持形态与替代出路。
 *
 * 纪律：直引生产实现；断言文案不含失败字形；`checkBuildPins(ok)`；无轮次字面量。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  READ_ONLY_BASH_CMDS,
  BUILD_RUN_COMMANDS,
  isExplorationCall,
  isExplicitSingleFileRead,
  makeNonExplorationCappedTool,
} from '../apps/worker-ant-desktop/src/main/core/exec-strategy.js';
import {
  SAFE_READONLY_COMMANDS,
  SHELL_UNSUPPORTED_FORMS_HINT,
  validateReadonlyBashCommand,
  shellRejectPayloadForChar,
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
const A = 'apps/worker-ant-desktop/src/main/core';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function sectionExploration(): void {
  console.log('\n【A】探索判据：sed/awk 与既有只读命令同尺');
  const expBash = (cmd: string): boolean => isExplorationCall('bash', { command: cmd });
  const expExec = (cmd: string): boolean => isExplorationCall('execute_command', { command: cmd });

  // 正面：只读读文件形态计入探索（两侧壳同判，与 grep/head/cat 同尺）
  eq(expBash("sed -n '1,5p' plans/x.md"), true, 'A1 bash sed -n 计入探索');
  eq(expBash("awk '{print $1}' plans/x.md"), true, 'A2 bash awk 计入探索');
  eq(expBash('grep -n foo plans/x.md'), true, 'A3 bash grep 仍计入探索');
  eq(expBash('head -n 5 plans/x.md'), true, 'A4 bash head 仍计入探索');
  eq(expBash('cat plans/x.md'), true, 'A5 bash cat 仍计入探索');
  eq(expExec("sed -n '1,5p' plans/x.md"), true, 'A6 execute_command sed -n 同步计入探索');
  eq(expExec("awk '{print $1}' plans/x.md"), true, 'A7 execute_command awk 同步计入探索');

  // 反例：收尾/执行命令不计探索（BUILD_RUN_COMMANDS 仍优先）
  eq(expBash('pnpm rr:all'), false, 'A8 bash pnpm rr:all 不计探索');
  eq(expBash('git commit -m x'), false, 'A9 bash git commit 不计探索');
  eq(expBash('node x.mjs'), false, 'A10 bash node 不计探索');
  eq(expBash('tsc --noEmit'), false, 'A11 bash tsc 不计探索');
  eq(expExec('mvn test'), false, 'A12 execute_command mvn test 不计探索');
  eq(expBash('sed -i s/a/b/ f'), true, 'A13 sed -i 字符串仍属探索分类（由白名单另拒，非放宽）');
  ok(!BUILD_RUN_COMMANDS.has('sed') && !BUILD_RUN_COMMANDS.has('awk'), 'A14 sed/awk 不在 BUILD_RUN_COMMANDS');

  // 真源：两个集合均含 sed/awk
  ok(SAFE_READONLY_COMMANDS.has('sed') && SAFE_READONLY_COMMANDS.has('awk'), 'A15 SAFE_READONLY_COMMANDS 含 sed/awk');
  ok(READ_ONLY_BASH_CMDS.has('sed') && READ_ONLY_BASH_CMDS.has('awk'), 'A16 READ_ONLY_BASH_CMDS 含 sed/awk');
}

async function sectionQuota(): Promise<void> {
  console.log('\n【B】配额耗尽：sed/awk 被拒，收尾命令照常放行');
  const stub = { description: '', parameters: {}, execute: async () => JSON.stringify({ ok: true, ran: true }) } as never;
  const run = async (tool: ReturnType<typeof makeNonExplorationCappedTool>, cmd: string): Promise<Record<string, unknown>> =>
    JSON.parse(await (tool.execute as (a: unknown) => Promise<string>)({ command: cmd })) as Record<string, unknown>;
  const capped = makeNonExplorationCappedTool('bash', stub, '探索配额已满');
  const cappedExec = makeNonExplorationCappedTool('execute_command', stub, '探索配额已满');

  eq((await run(capped, "sed -n '1,5p' plans/x.md")).deny_kind, 'exploration_limit', 'B1 配额满：bash sed -n 被拒 exploration_limit');
  eq((await run(capped, "awk '{print $1}' plans/x.md")).deny_kind, 'exploration_limit', 'B2 配额满：bash awk 被拒 exploration_limit');
  eq((await run(cappedExec, "sed -n '1,5p' plans/x.md")).deny_kind, 'exploration_limit', 'B3 配额满：execute_command sed -n 同样被拒');
  eq((await run(capped, 'grep -n foo plans/x.md')).deny_kind, 'exploration_limit', 'B4 配额满：grep 同尺被拒（对照）');

  // 收尾命令不误伤：抵达原实现
  eq((await run(capped, 'git status')).ok, true, 'B5 配额满：git status 照常抵达原实现');
  eq((await run(capped, 'pnpm test')).ok, true, 'B6 配额满：pnpm test 照常抵达原实现');
  eq((await run(cappedExec, 'mvn test')).ok, true, 'B7 配额满：execute_command mvn test 照常抵达原实现');
}

function sectionSingleFileAndWriteForms(): void {
  console.log('\n【C/D】单文件豁免不扩与写形反例');
  // zx_20261218_1 S4（M-01 改钉）：单文件只读 `sed -n '<范围>p' <单文件>` 与 head/tail 同豁免（取代旧「不扩」裁定）；
  //   sed 的写回/多文件仍不豁免（C1b/C1c），awk 仍不豁免（C2 保持）。
  eq(isExplicitSingleFileRead({ command: "sed -n '1,5p' plans/x.md" }), true, 'C1 sed -n 单文件获豁免（zx_20261218_1 S4 改钉，与 head 同尺）');
  eq(isExplicitSingleFileRead({ command: "sed -i '1s/a/b/' plans/x.md" }), false, 'C1b sed -i 写回不获豁免（仍计探索）');
  eq(isExplicitSingleFileRead({ command: "sed -n '1,5p' plans/x.md plans/y.md" }), false, 'C1c sed 多文件不获豁免（仍计探索）');
  eq(isExplicitSingleFileRead({ command: "awk '{print $1}' plans/x.md" }), false, 'C2 awk 不获单文件豁免（仍计探索）');
  eq(isExplicitSingleFileRead({ command: 'head -n 5 plans/x.md' }), true, 'C3 head 单文件豁免旧口径不变');

  const sedI = validateReadonlyBashCommand('sed -i s/a/b/ plans/x.md');
  ok(!sedI.ok && String(sedI.payload.error).includes('sed -i 禁止'), 'D1 sed -i 仍被 bash 拒绝');
  const redir = validateReadonlyBashCommand("awk '{print $1}' plans/x.md > out.txt");
  ok(!redir.ok, 'D2 awk 带输出重定向仍被 bash 拒绝');
}

function sectionHint(): void {
  console.log('\n【E】不支持形态提示：单处真源 + 接线 + 出路');
  const tgCode = stripKeepingLines(read(`${A}/tool-guards.ts`)).join('\n');
  const shCode = stripKeepingLines(read(`${A}/tools/shell.ts`)).join('\n');

  // 单处真源
  ok(tgCode.includes('export const SHELL_UNSUPPORTED_FORMS_HINT'), 'E1 tool-guards 导出提示常量');
  ok(shCode.includes("from '../tool-guards.js'") && shCode.includes('SHELL_UNSUPPORTED_FORMS_HINT'),
    'E2 tools/shell.ts 从 tool-guards 导入同一常量（注：import 在注释剥离后仍保留）');
  const descRefs = (shCode.match(/' \+ SHELL_UNSUPPORTED_FORMS_HINT/g) ?? []).length;
  eq(descRefs, 2, 'E3 bash 与 execute_command 两条 description 均拼接同一常量');

  // 文案内容：不支持形态 + 替代出路
  ok(SHELL_UNSUPPORTED_FORMS_HINT.includes('变量赋值') && SHELL_UNSUPPORTED_FORMS_HINT.includes('while')
    && SHELL_UNSUPPORTED_FORMS_HINT.includes('xargs') && SHELL_UNSUPPORTED_FORMS_HINT.includes('sh')
    && SHELL_UNSUPPORTED_FORMS_HINT.includes('python3 -c') && SHELL_UNSUPPORTED_FORMS_HINT.includes('|'),
    'E4 提示列出本轮高频不支持形态（赋值/while/xargs/sh/多行 python3 -c/管道）');
  ok(SHELL_UNSUPPORTED_FORMS_HINT.includes('read_file') && SHELL_UNSUPPORTED_FORMS_HINT.includes('sed -n')
    && SHELL_UNSUPPORTED_FORMS_HINT.includes('write_file') && SHELL_UNSUPPORTED_FORMS_HINT.includes('node <file>')
    && SHELL_UNSUPPORTED_FORMS_HINT.includes('bash') && SHELL_UNSUPPORTED_FORMS_HINT.includes('cd'),
    'E5 提示给出可执行出路（read_file/sed -n/write_file+node/单条 bash 管道/不 cd）');

  // 拒绝载荷实际带提示（代表标本，走真函数）
  const illegal = validateReadonlyBashCommand('cat a\nrm b');
  ok(!illegal.ok && String(illegal.payload.error).includes(SHELL_UNSUPPORTED_FORMS_HINT),
    'E6 bash illegal_char 载荷含提示');
  const interp = validateReadonlyBashCommand('bash script.sh');
  ok(!interp.ok && String(interp.payload.message).includes(SHELL_UNSUPPORTED_FORMS_HINT),
    'E7 bash 解释器拒绝载荷含提示');
  const wl = validateReadonlyBashCommand('curl https://x');
  ok(!wl.ok && String(wl.payload.error).includes(SHELL_UNSUPPORTED_FORMS_HINT),
    'E8 bash not_in_whitelist 载荷含提示');
  const varAssign = validateReadonlyBashCommand('D=1; ls $D');
  ok(!varAssign.ok && String(varAssign.payload.error).includes(SHELL_UNSUPPORTED_FORMS_HINT),
    'E9 变量赋值拒绝载荷含提示');
  const cd = validateReadonlyBashCommand('cd /etc');
  ok(!cd.ok && String(cd.payload.error).includes(SHELL_UNSUPPORTED_FORMS_HINT),
    'E10 bash cd 拒绝载荷含提示');
  const pipe = shellRejectPayloadForChar('|', 'execute_command', '/w');
  ok(String(pipe.error).includes(SHELL_UNSUPPORTED_FORMS_HINT), 'E11 execute_command 管道拒绝载荷含提示');
  // 反例：bash 惩罚仍生效，提示不是放行
  ok(!validateReadonlyBashCommand('xargs grep x').ok, 'E12 xargs 仍被拒（单加提示未放宽判据）');
  ok(!validateReadonlyBashCommand('while true do ls done').ok, 'E13 while 仍被拒（单加提示未放宽判据）');
  // 既有前缀保留
  ok(String(illegal.payload.error).startsWith('命令含换行符'), 'E14 illegal_char 既有前缀保持');
  ok(String(wl.payload.error).startsWith('curl 不在只读白名单。'), 'E15 白名单既有前缀保持');
}

void (async () => {
  console.log('\n=== rr_zx_20261215_3_b3 受控复跑开始 ===');
  sectionExploration();
  await sectionQuota();
  sectionSingleFileAndWriteForms();
  sectionHint();
  console.log('\n【F】build 轮次钉');
  checkBuildPins(ok);
  console.log(`\n[rr_zx_20261215_3_b3] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
