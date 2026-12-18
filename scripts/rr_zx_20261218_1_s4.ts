/**
 * zx_20261218_1 S4 受控回归 —— 探索配额同尺：单文件只读 `sed -n` 与 `head/tail` 同豁免（M-01）。
 *
 * 触发来源：`plans/improve/zx_20261218_1.md` §7（设计要点 / 验收判据）；
 * 病根：本轮监控 M-01——规划任务 50 秒 / 36 次打满探索硬线，其中 12/36 是单文件只读
 *   `sed -n '181,260p' <单个文件>`（与已豁免的 head/tail 同性质却计配额）。
 * 改面：`core/exec-strategy.ts`（`isExplicitSingleFileRead` 补认 sed -n 窄支）·
 *   `core/tool-registry.ts`（单文件自检那句话一处变量两处文案同源）。
 *
 * 本套件守 5 件事（直引真函数，不另抄判据）：
 *   A  豁免正例：单文件只读 `sed -n '<行号范围>[p]' <单个文件>` ⇒ 豁免；既有 cat/head/tail/wc/grep… 口径不变。
 *   B  反例仍计配额（两侧标本）：sed -i / -e / -f / 无 -n / 写回命令（w/s）/ 多文件 / 管道 / 重定向 /
 *      通配 / 目录 / 无扩展名 / 缺操作数 / awk / grep -r / ls。
 *   C  计数尺与处置尺同判：`countsTowardToolQuota` 与 `makeNonExplorationCappedTool` 对同一标本同判
 *      （bash 与 execute_command 两把壳；开关开/关两侧）。
 *   D  开关仍有语义：`engine.explore_quota_file_reads` 关 ⇒ 单文件 sed -n 照旧计、照旧拒（回旧行为）。
 *   E  不越界：配额派生值（36 不抬）/ `READ_ONLY_BASH_CMDS` / `D3_GATE_TOOLS` 一字未动；文案同源。
 *
 * 纪律：零网络 / 零 electron；不以真实墙钟为判据；断言文案不含失败字形；`checkBuildPins(ok)`。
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
  makeNonExplorationCappedTool,
} from '../apps/worker-ant-desktop/src/main/core/exec-strategy.js';
import { resolveExplorationQuota } from '../apps/worker-ant-desktop/src/main/core/step-budget.js';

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
const MAIN = 'apps/worker-ant-desktop/src/main/core';
const RAW = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const CODE = (rel: string): string => stripKeepingLines(RAW(rel)).join('\n');

/** 正例：单文件只读 `sed -n '<范围>[p]' <单个文件>` ⇒ 豁免（不计数、不拒）。 */
const EXEMPT_SPECIMENS: ReadonlyArray<[string, string]> = [
  ["sed -n '1,60p' apps/x.ts", '验收正例 1：单文件行号范围'],
  ["sed -n '181,260p' plans/improve/zx_20261217_5.md", '验收正例 2：M-01 真标本'],
  ["sed -n '120p' apps/x.ts", '单行号 + p'],
  ["sed -n '1,$p' apps/x.ts", 'N,$ 行号范围'],
  ["sed -n 1,60p apps/x.ts", '未加引号的行号范围同样认'],
  ["/usr/bin/sed -n '1,60p' apps/x.ts", '绝对路径 sed 同样认'],
];

/** 反例：一律仍计配额（豁免判据不得被写形/多文件/复杂脚本绕过）。 */
const COUNTED_SPECIMENS: ReadonlyArray<[string, string]> = [
  ["sed -i '1s/a/b/' f", '验收反例：sed -i 写回'],
  ["sed -n '1,60p' a b", '验收反例：多文件'],
  ["sed -n '1,60p' f | grep x", '验收反例：引号外管道'],
  ["sed -n '1,60p' f > out", '验收反例：输出重定向'],
  ["awk 'NR<5' f", '验收反例：awk 仍不豁免'],
  ['grep -rn x .', '验收反例：grep -r 仍计配额'],
  ['ls src', '验收反例：ls 仍计配额'],
  ["sed -n -e '1,60p' f", '-e 多脚本/外部模式'],
  ["sed -n -f script.sed f", '-f 外部脚本'],
  ["sed '1,60p' f", '缺 -n（默认输出整份）'],
  ["sed -n '1,60p;w out' f", '写回命令 w（引号内分号）'],
  ["sed -n 's/a/b/p' f", '替换命令 s'],
  ["sed -n '1,60p' *.ts", '通配'],
  ["sed -n '1,60p' plans/", '目录'],
  ["sed -n '1,60p' Makefile", '无扩展名文件保守不豁免'],
  ["sed -n '1,60p'", '缺文件操作数'],
];

/** 原「单文件自检」老口径标本（不得回归）。 */
const LEGACY_EXEMPT: ReadonlyArray<string> = [
  'cat apps/x.ts',
  'head -n 50 apps/x.ts',
  'tail -n 20 apps/x.ts',
  'wc -l -c plans/improve/x.md',
  'grep -n "a|b" apps/x.ts',
  'stat apps/x.ts',
  'file apps/x.ts',
  'shasum apps/x.ts',
  'md5sum apps/x.ts',
];

const STUB = { description: '', parameters: {}, execute: async () => JSON.stringify({ ok: true, ran: true }) } as never;
const runCapped = async (
  tool: ReturnType<typeof makeNonExplorationCappedTool>,
  cmd: string,
): Promise<Record<string, unknown>> =>
  JSON.parse(await (tool.execute as (a: unknown) => Promise<string>)({ command: cmd })) as Record<string, unknown>;

// ── A 豁免正例（验收判据 1 正面）────────────────────────────────────────
function groupA(): void {
  console.log('\n【A】单文件只读 sed -n 豁免（正例两侧 + 老口径不回归）');
  for (const [cmd, why] of EXEMPT_SPECIMENS) {
    eq(isExplicitSingleFileRead({ command: cmd }), true, `A sed 豁免：${why}`, );
    console.log(`     · ${cmd}`);
  }
  for (const cmd of LEGACY_EXEMPT) {
    eq(isExplicitSingleFileRead({ command: cmd }), true, `A 老口径仍豁免：${cmd}`);
  }
  // 豁免只属 A3 配额尺：D3 收敛/循环分类（isExplorationCall）一字未动
  eq(isExplorationCall('bash', { command: "sed -n '1,60p' apps/x.ts" }), true, 'A isExplorationCall 仍判探索（D3 收敛闸未改）');
  eq(isExplorationCall('execute_command', { command: "sed -n '1,60p' apps/x.ts" }), true, 'A execute_command 同样仍判探索');
}

// ── B 反例仍计配额（验收判据 1 反面）────────────────────────────────────
function groupB(): void {
  console.log('\n【B】反例仍计配额（sed 写形/多文件/复杂脚本 + awk/grep -r/ls）');
  for (const [cmd, why] of COUNTED_SPECIMENS) {
    eq(isExplicitSingleFileRead({ command: cmd }), false, `B 不豁免：${why}`);
    console.log(`     · ${cmd}`);
  }
  // 经典写形/递归老反例也在
  eq(isExplicitSingleFileRead({ command: 'cat apps/x.ts apps/y.ts' }), false, 'B cat 多文件仍不豁免');
  eq(isExplorationCall('bash', { command: "awk 'NR<5' apps/x.ts" }), true, 'B awk 仍属探索分类（计配额）');
  eq(isExplorationCall('bash', { command: "sed -i '1s/a/b/' apps/x.ts" }), true, 'B sed -i 仍属探索分类（计配额，另由白名单拒）');
}

// ── C 计数尺与处置尺同判（验收判据 2 前半）──────────────────────────────
async function groupC(): Promise<void> {
  console.log('\n【C】计数尺 counts / 处置尺 capped tool 对同一标本同判');
  const bashOn = makeNonExplorationCappedTool('bash', STUB, '探索配额已满', { fileReadsExempt: true });
  const execOn = makeNonExplorationCappedTool('execute_command', STUB, '探索配额已满', { fileReadsExempt: true });
  const bashOff = makeNonExplorationCappedTool('bash', STUB, '探索配额已满', { fileReadsExempt: false });

  for (const [cmd, why] of EXEMPT_SPECIMENS) {
    // 计数尺：两把壳都不计（开关开）
    eq(countsTowardToolQuota('bash', { command: cmd }, { fileReadsExempt: true }), false, `C 计数尺 bash 不计：${why}`);
    eq(countsTowardToolQuota('execute_command', { command: cmd }, { fileReadsExempt: true }), false, `C 计数尺 exec 不计：${why}`);
    // 处置尺：两把壳都放行（抵达原实现）
    eq((await runCapped(bashOn, cmd)).ok, true, `C 处置尺 bash 放行：${why}`);
    eq((await runCapped(execOn, cmd)).ok, true, `C 处置尺 exec 放行：${why}`);
    // 开关关：计数尺照计、处置尺照拒（同一开关语义）
    eq(countsTowardToolQuota('bash', { command: cmd }, { fileReadsExempt: false }), true, `C-关 计数尺仍计：${why}`);
    eq((await runCapped(bashOff, cmd)).deny_kind, 'exploration_limit', `C-关 处置尺仍拒：${why}`);
  }
  for (const [cmd, why] of COUNTED_SPECIMENS) {
    eq(countsTowardToolQuota('bash', { command: cmd }, { fileReadsExempt: true }), true, `C 计数尺仍计：${why}`);
    eq(countsTowardToolQuota('execute_command', { command: cmd }, { fileReadsExempt: true }), true, `C 计数尺 exec 仍计：${why}`);
    eq((await runCapped(bashOn, cmd)).deny_kind, 'exploration_limit', `C 处置尺仍拒：${why}`);
    eq((await runCapped(execOn, cmd)).deny_kind, 'exploration_limit', `C 处置尺 exec 仍拒：${why}`);
  }
  // 收尾命令不误伤（对照）
  eq(countsTowardToolQuota('bash', { command: 'git status' }, { fileReadsExempt: true }), false, 'C 收尾命令不计配额（对照）');
  eq((await runCapped(bashOn, 'git status')).ok, true, 'C 收尾命令照常抵达原实现（对照）');
}

// ── D 开关语义（验收判据 2 后半）────────────────────────────────────────
function groupD(): void {
  console.log('\n【D】engine.explore_quota_file_reads 开关关闭时单文件 sed -n 照旧计');
  // 省略 opts（旧调用形）同样计 → 开关缺省=关，不能悄悄豁免
  eq(countsTowardToolQuota('bash', { command: "sed -n '1,60p' apps/x.ts" }), true, 'D 无 opts（开关缺省）⇒ 单文件 sed -n 仍计');
  eq(countsTowardToolQuota('execute_command', { command: "sed -n '1,60p' apps/x.ts" }), true, 'D 无 opts ⇒ execute_command 单文件 sed -n 仍计');
  eq(countsTowardToolQuota('bash', { command: "head -n 50 apps/x.ts" }), true, 'D 无 opts ⇒ head 仍计（旧行为逐字不变）');
  const step = CODE(`${MAIN}/exec-step.ts`);
  ok(step.includes("readBoolSetting(d.db, 'engine.explore_quota_file_reads')"), 'D 计数处读同一开关键');
  ok(step.includes('makeNonExplorationCappedTool(k, d.toolMap[k] as ToolStubLike, reason, { fileReadsExempt })'),
    'D 处置处按同一开关取值传给桩（两把尺同源）');
  ok(step.includes('isExplorationCall(k, args) && !(fileReadsExempt && isExplicitSingleFileRead(args))'),
    'D 证据补记与处置同判（放行了的单文件自检不记 exploration_limit）');
}

// ── E 不越界 + 文案同源（验收判据 3 的静态面）────────────────────────────
function groupE(): void {
  console.log('\n【E】不抬上限 / 白名单与 D3 未动 / 文案同源');
  // 配额派生值一字未动（本轮显式不抬 36）
  eq(resolveExplorationQuota(45, 'plan_profile'), { soft: 12, hard: 36 }, 'E 规划档 45 步仍 hard 36（未抬上限）');
  eq(resolveExplorationQuota(45, 'research'), { soft: 12, hard: 36 }, 'E research 45 步仍 hard 36');
  eq(resolveExplorationQuota(80, 'code'), { soft: 12, hard: 40 }, 'E code 80 步仍 hard 40');
  eq(resolveExplorationQuota(10, 'conversation'), { soft: 4, hard: 6 }, 'E conversation 逐值不变');

  // bash 白名单 / 探索分类集合 / D3 收敛闸一字未动
  ok(READ_ONLY_BASH_CMDS.has('sed') && READ_ONLY_BASH_CMDS.has('awk'), 'E READ_ONLY_BASH_CMDS 仍含 sed/awk（未动）');
  eq(D3_GATE_TOOLS.join(','), 'search_web,execute_command,bash', 'E D3_GATE_TOOLS 逐项不变（收敛闸未动）');

  // 判据一处：sed 豁免只走窄支（不在豁免名单里塞 sed）
  const exRaw = RAW(`${MAIN}/exec-strategy.ts`);
  const exCode = CODE(`${MAIN}/exec-strategy.ts`);
  ok(exCode.includes("if (head === 'sed') return isReadonlySedRangePrint("), 'E 判据唯一入口：sed 只在 isExplicitSingleFileRead 走窄支');
  ok(exCode.includes('SED_RANGE_PRINT_RE') && exCode.includes('function isReadonlySedRangePrint'),
    'E 窄支真源：SED_RANGE_PRINT_RE + isReadonlySedRangePrint');
  ok(exRaw.includes('与 `head/tail` 同豁免') && exRaw.includes('`awk` 仍不豁免'),
    'E exec-strategy 注释同步：sed 仅单文件只读 -n 与 head/tail 同豁免，awk 仍不豁免');

  // 文案同源：单文件自检那句话只写一处（变量），两处 hardMsg 共用
  const regRaw = RAW(`${MAIN}/tool-registry.ts`);
  const regCode = CODE(`${MAIN}/tool-registry.ts`);
  eq((regCode.match(/SINGLE_FILE_SELFCHECK_NOTE/g) ?? []).length, 3,
    'E 文案变量 SINGLE_FILE_SELFCHECK_NOTE 恰 3 处（1 定义 + 2 hardMsg 引用）');
  eq((regCode.match(/wc\/stat\/file\/shasum/g) ?? []).length, 1,
    'E 「单文件自检」字面只写一处（不在两份文案里各抄一份）');
  ok(regRaw.includes('单文件只读 `sed -n') && regRaw.includes('不占本配额'),
    'E 文案已同步含单文件只读 sed -n 不占本配额');
  ok(/hardMsg: `[^`]*\$\{SINGLE_FILE_SELFCHECK_NOTE\}/.test(regCode),
    'E 派生口 hardMsg 引同一变量（同源）');
}

async function main(): Promise<void> {
  console.log('== zx_20261218_1 S4: 探索配额同尺（单文件只读 sed -n 与 head/tail 同豁免）==');
  checkBuildPins(ok);
  groupA();
  groupB();
  await groupC();
  groupD();
  groupE();
  console.log(`\n[rr_zx_20261218_1_s4] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
