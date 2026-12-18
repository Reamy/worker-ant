/**
 * zx_20261218_3 S2 受控回归 —— 拒绝文案同源 + 内联解释器同判：别把模型引向死路，只读探针同尺。
 *
 * 触发来源：`plans/improve/zx_20261218_3.md` §5（设计要点 / 验收判据）；核实底稿
 *   `plans/improve/zx_20261218_3_S2_核实.md`。
 * 病根（真事故 `fc4e262d` 监控 M-01 / M-02）：
 *   · M-01：`tool-guards` 的 `illegal_char` 拒绝建议「先 write_file 写临时文件（/tmp/x.py）再跑」，
 *     而 `write.ts` 的 scope 拒绝又把 `/tmp` 写拒掉 ⇒ 两份拒绝文案互指死路（rowid 23978→23979→23980）。
 *   · M-02：配额 36/36 打满后只读 `python3 -c` 仍放行、`grep -rn` 已被 `exploration_limit` 拒。
 *     v2 已订正前提：计数尺与拦截尺本就同判（都读 `isExplorationCall`）；真因是**分类白名单**
 *     （`python3`/`node` 在 `BUILD_RUN_COMMANDS` ⇒ 判「非探索」⇒ 既不计也不拦）。
 *
 * 改面：`core/tool-guards.ts`（提示去 `/tmp` 指引 + `shellReject*` 增可选 `{ writeScope }` 透传）·
 *   `core/task-scope.ts`（写范围三态口径 + `taskScopeDenialHint` 一处真源）·
 *   `core/tools/write.ts`（`TASK_SCOPE_HINT` 取同一真源，追加单行出路）·
 *   `core/tools/shell.ts`（两个工具构造处把任务权限边界传成 `writeScope`）·
 *   `core/exec-strategy.ts`（新增 `isReadOnlyInlineInterpreterProbe`，同一个 `isExplorationCall` 同计同拒）。
 *
 * 本套件守 5 件事（直引真函数，不另抄判据）：
 *   A  M-01 回放：多行 `python3 -c` 标本的拒绝 advice **不含** `/tmp/x.py`、含「单行」与「可写范围」；
 *      既有字面量（`python3 -c`/`python3 <file>`/`node <file>`/`heredoc`/`write_file`/`read_file`/`sed -n`/`cd`）仍在；
 *      可选 `writeScope`：受限（plans-only/read-only）补「本任务写范围不允许该路径」出路，read-write/缺省与现状逐字一致。
 *   B  M-01 同源：`plans-only` 下写 `/tmp/x.py` 的 scope 拒绝 hint 含可执行引导；
 *      `read-write`/缺省 hint 与改造前逐字一致；`write.ts` 两处 `hint: TASK_SCOPE_HINT` 仍引同一常量。
 *   C  M-02 同判（两侧标本）：`python3 -c` / `node -e` 与 `grep -rn` 同为探索且同计同拒；
 *      反侧 `python3 <测试脚本>` / `python3 -m py_compile` 仍不计；单文件只读豁免标本耗尽后仍放行；
 *      多行 `python3 -c`（含换行）仍走 `illegal_char` 判据、不误放。
 *   D  不越界：配额派生值 36 未抬；`READ_ONLY_BASH_CMDS`/`D3_GATE_TOOLS`/`isExplicitSingleFileRead` 未动；
 *      `isReadOnlyInlineInterpreterProbe` 只在一处定义、经同一个 `isExplorationCall` 被两处同引（不另造第二把尺）。
 *   E  接线静态面：shell.ts 两个工具构造处传 `writeScope`；tool-registry 的「不占本配额」文案仍同源。
 *
 * 纪律：零网络 / 零 electron；不以真实墙钟为判据；`checkBuildPins(ok)`。
 *
 * 运行：./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261218_3_s2.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  D3_GATE_TOOLS,
  READ_ONLY_BASH_CMDS,
  countsTowardToolQuota,
  isExplorationCall,
  isExplicitSingleFileRead,
  isProbeScriptCommand,
  isReadOnlyInlineInterpreterProbe,
  makeNonExplorationCappedTool,
} from '../apps/worker-ant-desktop/src/main/core/exec-strategy.js';
import {
  SHELL_UNSUPPORTED_FORMS_HINT,
  shellRejectAdvice,
  shellRejectPayload,
  shellRejectPayloadForChar,
  validateReadonlyBashCommand,
} from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';
import {
  TASK_SCOPE_BASE_HINT,
  TASK_SCOPE_RESTRICTED_GUIDANCE,
  checkWriteScope,
  parseTaskScope,
  taskScopeDenialHint,
  writeScopeKindOf,
  type WriteScopeKind,
} from '../apps/worker-ant-desktop/src/main/core/task-scope.js';
import { resolveExplorationQuota } from '../apps/worker-ant-desktop/src/main/core/step-budget.js';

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

const ROOT = path.join(__dirname, '..');
const MAIN = 'apps/worker-ant-desktop/src/main/core';
const CWD = '/work/proj';
const RAW = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const CODE = (rel: string): string => stripKeepingLines(RAW(rel)).join('\n');

/** 事故标本：多行 `python3 -c`（rowid 23978 被 `illegal_char` 拒的那条形态）。 */
const MULTILINE_PY = 'python3 -c "print(1)\nprint(2)"';
/** 事故标本：写 `/tmp/x.py`（rowid 23979 被 `deny_kind=scope` 拒）。 */
const TMP_WRITE_PATH = '/tmp/x.py';

const STUB = { description: '', parameters: {}, execute: async () => JSON.stringify({ ok: true, ran: true }) } as never;
const runCapped = async (
  tool: ReturnType<typeof makeNonExplorationCappedTool>,
  cmd: string,
): Promise<Record<string, unknown>> =>
  JSON.parse(await (tool.execute as (a: unknown) => Promise<string>)({ command: cmd })) as Record<string, unknown>;

// ── A M-01 回放：拒绝 advice 不再指向 /tmp；可选 writeScope 条件化 ───────────────
function groupA(): void {
  console.log('\n【A】M-01 回放：多行 python3 -c 的拒绝 advice 不再指向 /tmp，且含「单行」「可写范围」');

  const payload = shellRejectPayload(MULTILINE_PY, 'bash', CWD, true);
  ok(payload !== null, 'A1 多行 python3 -c 仍被字符层拒（判据未放宽）');
  const advice = String((payload ?? {}).advice ?? '');
  ok(advice.includes('单行'), 'A2 advice 含「单行」出路（不必写脚本文件）');
  ok(advice.includes('可写范围'), 'A3 advice 含「可写范围」语境');
  ok(!advice.includes('/tmp/x.py') && !advice.includes('/tmp/x.js'), 'A4 advice 不再含 /tmp/x.py / /tmp/x.js（不越出任务写范围）');
  ok((payload ?? {}).deny_kind === 'illegal_char', 'A5 deny_kind 仍为 illegal_char（判据未改）');

  // 既有字面量必须保留（rr_zx_20261215_3_b3 E4/E5 与 rr_zx_20261216_1_b3 H-1/H-2 依赖）
  const keep = ['python3 -c', 'python3 <file>', 'node <file>', 'heredoc', 'write_file', 'read_file', 'sed -n', 'cd', 'bash'];
  for (const lit of keep) {
    ok(SHELL_UNSUPPORTED_FORMS_HINT.includes(lit), `A6 既有字面量保留：${lit}`);
  }

  // 缺省不传 writeScope ⇒ 与「不传 opts」逐字一致（旧调用点兼容）
  const advDefault = shellRejectAdvice('\n', 'bash', CWD);
  const advUndef = shellRejectAdvice('\n', 'bash', CWD, {});
  eq(advUndef, advDefault, 'A7 传空 opts 与不传 opts 逐字一致（缺省兼容）');
  const advReadWrite = shellRejectAdvice('\n', 'bash', CWD, { writeScope: 'read-write' });
  eq(advReadWrite, advDefault, 'A8 writeScope=read-write 与缺省文案逐字一致（与现状兼容）');

  // 受限写范围 ⇒ 补一句真能走通的出路（不把人引向范围外路径）
  const advPlans = shellRejectAdvice('\n', 'bash', CWD, { writeScope: 'plans-only' });
  ok(advPlans.includes('仅方案') && advPlans.includes('plans/**'), 'A9 writeScope=plans-only 的 advice 点明只能写 plans/**');
  ok(advPlans.includes('python3 -c') && advPlans.includes('node -e'), 'A10 受限 advice 给出单行内联探针出路');
  ok(!advPlans.includes('/tmp/x.py'), 'A11 受限 advice 同样不含 /tmp/x.py');
  const advRo = shellRejectAdvice('\n', 'bash', CWD, { writeScope: 'read-only' });
  ok(advRo.includes('仅读') && advRo.includes('不能写文件'), 'A12 writeScope=read-only 的 advice 点明不可写文件');

  // 透传：shellRejectPayload / shellRejectPayloadForChar 也认 opts
  const payloadPlans = shellRejectPayload(MULTILINE_PY, 'bash', CWD, true, { writeScope: 'plans-only' });
  ok(String((payloadPlans ?? {}).advice ?? '').includes('仅方案'), 'A13 shellRejectPayload 透传 writeScope');
  const byChar = shellRejectPayloadForChar('\n', 'bash', CWD, { writeScope: 'plans-only' });
  ok(String(byChar.advice ?? '').includes('仅方案') && String(byChar.error ?? '').includes('仅方案'),
    'A14 shellRejectPayloadForChar 透传 writeScope（词形占位复现亦得）');

  // 写范围口径真源：task-scope 三态映射
  eq(writeScopeKindOf(parseTaskScope('仅方案')), 'plans-only', 'A15 writeScopeKindOf(仅方案) = plans-only');
  eq(writeScopeKindOf(parseTaskScope('仅读')), 'read-only', 'A16 writeScopeKindOf(仅读) = read-only');
  eq(writeScopeKindOf(parseTaskScope('')), 'read-write', 'A17 writeScopeKindOf(空) = read-write（缺省不收紧）');
}

// ── B M-01 同源：scope 拒绝 hint 含可执行引导；read-write 与现状兼容 ──────────────
function groupB(): void {
  console.log('\n【B】M-01 同源：plans-only 下写 /tmp/x.py 的 scope 拒绝 hint 有出路，read-write 与现状逐字一致');

  // 事故形态复现：仅方案任务写 /tmp/x.py ⇒ checkWriteScope 拒（判据一字未动）
  const scoped = parseTaskScope('仅方案');
  const verdict = checkWriteScope(scoped, TMP_WRITE_PATH, CWD);
  ok(!verdict.ok, 'B1 仅方案任务写 /tmp/x.py 仍被 checkWriteScope 拒（写范围未放宽）');

  /** 与 `tools/write.ts` 的 scope 拒绝载荷同一形状（`{ error, deny_kind:'scope', hint }`）。 */
  const scopePayload = (permissionScope: string, absPath: string, ws?: WriteScopeKind): Record<string, unknown> | null => {
    const v = checkWriteScope(parseTaskScope(permissionScope), absPath, CWD);
    if (v.ok) return null;
    return { error: v.reason, deny_kind: 'scope', hint: taskScopeDenialHint(ws) };
  };

  const pPlans = scopePayload('仅方案', TMP_WRITE_PATH, 'plans-only');
  const hintPlans = String((pPlans ?? {}).hint ?? '');
  ok(hintPlans.includes('改用单行 `python3 -c` / `node -e` 或 `read_file`/`search_content`'),
    'B2 plans-only 下 scope 拒绝 hint 含可执行引导（单行 python3 -c / node -e 或 read_file/search_content）');
  ok(hintPlans.includes('本任务写范围不允许该路径'), 'B3 hint 说明「本任务写范围不允许该路径」（与 shell 拒绝同源）');
  ok(hintPlans.includes(TASK_SCOPE_BASE_HINT), 'B4 既有 TASK_SCOPE_HINT 原句逐字保留（只追加，不替换）');

  // read-write / 缺省 ⇒ 与现状逐字一致（兼容）
  eq(taskScopeDenialHint('read-write'), TASK_SCOPE_BASE_HINT, 'B5 read-write 下 hint === 原句（与现状兼容）');
  eq(taskScopeDenialHint(), TASK_SCOPE_BASE_HINT, 'B6 缺省（不传）hint === 原句（与现状兼容）');
  ok(!TASK_SCOPE_BASE_HINT.includes('单行'), 'B7 原句本身未改字（出路句是独立追加）');
  // read-write 任务写 /tmp/x.py 本就不进 scope 拒绝（checkWriteScope 放行）——与现状一致
  eq(scopePayload('', TMP_WRITE_PATH, 'read-write'), null, 'B8 可写任务的 /tmp 写不经 scope 拒绝（现状不变）');

  // 同源：write.ts 的 TASK_SCOPE_HINT 取自同一纯函数（不在第二处手抄文案）
  const writeCode = CODE(`${MAIN}/tools/write.ts`);
  ok(writeCode.includes("const TASK_SCOPE_HINT = taskScopeDenialHint('plans-only');"),
    'B9 write.ts 的 TASK_SCOPE_HINT 取 task-scope 真源（受限口径）');
  eq((writeCode.match(/hint: TASK_SCOPE_HINT/g) ?? []).length, 2,
    'B10 write_file / edit_file 两处 scope 拒绝仍引同一常量（rr_zx_20261208_2 C9 口径不变）');
  ok(writeCode.includes("import { parseTaskScope, checkWriteScope, taskScopeDenialHint } from '../task-scope.js';"),
    'B11 write.ts 从 task-scope 导入真源（同源不抄写）');
  ok(TASK_SCOPE_RESTRICTED_GUIDANCE.includes('bash'), 'B12 出路句点名上一条 bash 拒绝建议（与 shell 建议同一出口）');
}

// ── C M-02 回归：两侧标本同判同计同拒 ───────────────────────────────────────
async function groupC(): Promise<void> {
  console.log('\n【C】M-02 同判：只读内联解释器探针与同类只读探索同计同拒（两侧标本）');

  const PROBES: ReadonlyArray<[string, string]> = [
    ['python3 -c "print(1)"', 'python3 -c 单行'],
    ["python3 -c 'import json; print(json.dumps({}))'", '单引号 + 引号内分号'],
    ['node -e "console.log(1)"', 'node -e 单行'],
    ['node --eval "console.log(1)"', 'node --eval 单行'],
    ['/usr/bin/python3 -c "print(1)"', '绝对路径 python3'],
  ];
  for (const [cmd, why] of PROBES) {
    eq(isReadOnlyInlineInterpreterProbe({ command: cmd }), true, `C1 探针判据 true：${why}`);
    eq(isExplorationCall('bash', { command: cmd }), true, `C2 isExplorationCall(bash) = true：${why}`);
    eq(isExplorationCall('execute_command', { command: cmd }), true, `C3 isExplorationCall(execute_command) = true：${why}`);
    eq(countsTowardToolQuota('bash', { command: cmd }, { fileReadsExempt: true }), true, `C4 countsTowardToolQuota(bash) = true：${why}`);
    eq(countsTowardToolQuota('execute_command', { command: cmd }, { fileReadsExempt: true }), true, `C5 countsTowardToolQuota(execute_command) = true：${why}`);
  }

  // 同类对照：grep -rn 一直计配额；探针现在与它同判
  eq(isExplorationCall('bash', { command: 'grep -rn x .' }), true, 'C6 对照：grep -rn x . 仍为探索（口径未动）');
  eq(countsTowardToolQuota('bash', { command: 'grep -rn x .' }, { fileReadsExempt: true }), true, 'C7 对照：grep -rn 仍计配额');

  // 处置尺：配额耗尽后，探针与 grep -rn 一起被 exploration_limit 拒
  const bashOn = makeNonExplorationCappedTool('bash', STUB, '探索配额耗尽(36次)', { fileReadsExempt: true });
  const execOn = makeNonExplorationCappedTool('execute_command', STUB, '探索配额耗尽(36次)', { fileReadsExempt: true });
  for (const [cmd, why] of PROBES) {
    eq((await runCapped(bashOn, cmd)).deny_kind, 'exploration_limit', `C8 耗尽后被拒(bash)：${why}`);
    eq((await runCapped(execOn, cmd)).deny_kind, 'exploration_limit', `C9 耗尽后被拒(execute_command)：${why}`);
  }
  eq((await runCapped(bashOn, 'grep -rn x .')).deny_kind, 'exploration_limit', 'C10 对照：grep -rn 耗尽后同样被拒（同拒）');

  // 反侧标本：测试/构建脚本仍不计探索（口径未动）
  const NEGATIVES: ReadonlyArray<[string, string]> = [
    ['python3 rr_zx_20261213_3_s5.ts', '测试脚本运行'],
    ['python3 scripts/rr_zx_20261218_3_s2.ts', 'rr 脚本运行'],
    ['node scripts/rr_zx_20261216_1_b1.ts', 'node 脚本运行'],
    ['python3 -m py_compile apps/x.py', 'py_compile 只读核验'],
    ['node --version', 'node --version'],
    ['python3', '缺脚本/开关'],
    ['python3 -c', '开关后无脚本'],
  ];
  for (const [cmd, why] of NEGATIVES) {
    eq(isReadOnlyInlineInterpreterProbe({ command: cmd }), false, `C11 探针判据 false：${why}`);
    eq(countsTowardToolQuota('bash', { command: cmd }, { fileReadsExempt: true }), false, `C12 不计配额(bash)：${why}`);
    eq(countsTowardToolQuota('execute_command', { command: cmd }, { fileReadsExempt: true }), false, `C13 不计配额(execute_command)：${why}`);
  }
  ok(isProbeScriptCommand({ command: 'python3 scripts/_probe_a.py' }) === true, 'C14 既有探针脚本规则未动（_probe*.py 仍计探索）');
  eq(isExplorationCall('bash', { command: 'python3 rr_zx_20261213_3_s5.ts' }), false, 'C15 反侧：测试脚本仍非探索调用');

  // 豁免标本（单文件只读——既有窄尺未动）：计数 false 且耗尽后仍放行
  const EXEMPT: ReadonlyArray<[string, string]> = [
    ['head -20 apps/x.ts', '单文件只读 head'],
    ["sed -n '1,60p' apps/x.ts", '单文件只读 sed -n（18_1 S4 豁免）'],
    ['cat apps/x.ts', '单文件只读 cat'],
  ];
  for (const [cmd, why] of EXEMPT) {
    eq(countsTowardToolQuota('bash', { command: cmd }, { fileReadsExempt: true }), false, `C16 豁免标本不计配额：${why}`);
    eq((await runCapped(bashOn, cmd)).ok, true, `C17 豁免标本耗尽后仍放行：${why}`);
  }
  // 开关关（旧调用形）：单文件只读照旧计（既有语义不动）
  eq(countsTowardToolQuota('bash', { command: "sed -n '1,60p' apps/x.ts" }), true, 'C18 无 opts（开关缺省）单文件 sed -n 仍计（既有语义）');

  // 多行 python3 -c（含换行）：仍走 illegal_char 判据，不被探针判据误放
  eq(isReadOnlyInlineInterpreterProbe({ command: MULTILINE_PY }), false, 'C19 多行 python3 -c 不是只读探针（含换行）');
  const ml = validateReadonlyBashCommand(MULTILINE_PY);
  ok(!ml.ok && ml.payload.deny_kind === 'illegal_char', 'C20 多行 python3 -c 仍走 illegal_char 判据（不误放）');

  // 引号外 shell 元字符：不算只读探针（管道/串联/重定向仍按原判据拒）
  const META: ReadonlyArray<[string, string]> = [
    ['python3 -c "print(1)" | head -3', '引号外管道'],
    ['python3 -c "print(1)" ; grep x f', '引号外分号串联'],
    ['python3 -c "print(1)" > out.txt', '引号外重定向'],
    ['node -e "x" &', '后台 &'],
  ];
  for (const [cmd, why] of META) {
    eq(isReadOnlyInlineInterpreterProbe({ command: cmd }), false, `C21 元字符未算只读探针：${why}`);
  }
}

// ── D 不越界：配额未抬 / 豁免与集合未动 / 判据只在一处 ─────────────────────────
function groupD(): void {
  console.log('\n【D】不越界：配额未抬、白名单与豁免名单未动、判据只在 isExplorationCall 一处同引');

  eq(resolveExplorationQuota(45, 'plan_profile'), { soft: 12, hard: 36 }, 'D1 规划档 45 步仍 hard 36（未抬配额上限）');
  eq(resolveExplorationQuota(45, 'research'), { soft: 12, hard: 36 }, 'D2 research 45 步仍 hard 36');
  eq(resolveExplorationQuota(80, 'code'), { soft: 12, hard: 40 }, 'D3 code 80 步仍 hard 40');
  ok(READ_ONLY_BASH_CMDS.has('sed') && READ_ONLY_BASH_CMDS.has('awk') && !READ_ONLY_BASH_CMDS.has('python3'),
    'D4 READ_ONLY_BASH_CMDS 未动（python3 未被塞进只读白名单）');
  eq(D3_GATE_TOOLS.join(','), 'search_web,execute_command,bash', 'D5 D3_GATE_TOOLS 逐项不变（收敛闸未动）');
  eq(isExplicitSingleFileRead({ command: "sed -n '1,60p' apps/x.ts" }), true, 'D6 单文件只读豁免判据未动（sed -n 仍豁免）');
  eq(isExplicitSingleFileRead({ command: 'head -20 apps/x.ts' }), true, 'D7 单文件只读豁免判据未动（head 仍豁免）');

  const exCode = CODE(`${MAIN}/exec-strategy.ts`);
  eq((exCode.match(/isReadOnlyInlineInterpreterProbe\(args\)/g) ?? []).length, 3,
    'D8 同一判据恰 3 处同引（bash 支 / execute_command 支 / countsTowardToolQuota）');
  ok(exCode.includes('!isReadOnlyProbeCommand(args) && !isProbeScriptCommand(args) && !isReadOnlyInlineInterpreterProbe(args)'),
    'D9 countsTowardToolQuota 与 isExplorationCall 引同一份判据（不另写第二处判断）');
  eq((exCode.match(/export function isReadOnlyInlineInterpreterProbe/g) ?? []).length, 1,
    'D10 判据只定义一处（不另造第二把尺）');
  ok(exCode.includes('const exploratory = isExplorationCall(toolName, args);'),
    'D11 处置尺（桩）仍只读 isExplorationCall（同判）');
  ok(exCode.includes('isReadOnlyProbeCommand(args) || isProbeScriptCommand(args) || isReadOnlyInlineInterpreterProbe(args)'),
    'D12 两把 shell 的探索分支同为「白名单 ∪ 探针脚本 ∪ 内联探针」');
}

// ── E 接线静态面 ──────────────────────────────────────────────────────────
function groupE(): void {
  console.log('\n【E】接线静态面：shell.ts 两处工具构造传 writeScope；tool-registry 文案仍同源');

  const shCode = CODE(`${MAIN}/tools/shell.ts`);
  ok(shCode.includes('const shellWriteScope = writeScopeKindOf(parseTaskScope(permissionScope));'),
    'E1 shell.ts 把任务权限边界归一成 writeScope（能取到才传，取不到归 read-write）');
  ok(shCode.includes("shellRejectPayload(args.command, 'execute_command', workingDir, readBoolSetting(db, 'engine.shell_advice_honest'), { writeScope: shellWriteScope })"),
    'E2 execute_command 字符级拒绝传 writeScope');
  ok(shCode.includes("shellRejectPayloadForChar(rejChar, 'bash', workingDir, { writeScope: shellWriteScope })"),
    'E3 bash 字符级拒绝传 writeScope');
  ok(shCode.includes("evaluateMultiSegment(args.command, 'execute_command', workingDir, { writeScope: shellWriteScope })"),
    'E4 execute_command 多段拒绝同样传 writeScope');
  eq((shCode.match(/' \+ SHELL_UNSUPPORTED_FORMS_HINT/g) ?? []).length, 2,
    'E5 两条 description 仍拼接同一提示常量（rr_zx_20261215_3_b3 E3 口径不变）');

  const tgCode = CODE(`${MAIN}/tool-guards.ts`);
  ok(tgCode.includes('export function taskScopeDenialHint') === false && tgCode.includes('export interface ShellRejectOptions'),
    'E6 tool-guards 只声明 opts 形状，写范围口径仍只来自 task-scope（未在此另抄）');
  ok(tgCode.includes('writeScopeHintFor(opts?.writeScope)'), 'E7 拒绝 advice 按可选 writeScope 条件化');

  const regCode = CODE(`${MAIN}/tool-registry.ts`);
  eq((regCode.match(/SINGLE_FILE_SELFCHECK_NOTE/g) ?? []).length, 3,
    'E8 配额文案「不占本配额」名单仍由同一处变量派生（未在第二处手抄）');
  ok(regCode.includes('isExplicitSingleFileRead') === false && RAW(`${MAIN}/tool-registry.ts`).includes('isExplicitSingleFileRead'),
    'E9 单文件只读豁免文案在注释里仍点名同一判据（口径未分家）');
}

async function main(): Promise<void> {
  console.log('== zx_20261218_3 S2: 拒绝文案同源 + 内联解释器同判 ==');
  checkBuildPins(ok);
  groupA();
  groupB();
  await groupC();
  groupD();
  groupE();
  console.log(`\n[rr_zx_20261218_3_s2] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
