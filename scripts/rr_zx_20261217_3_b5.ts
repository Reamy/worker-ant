/**
 * zx_20261217_3 B5 受控回归：摩擦与遗留清理（M-19、M-27、M-33）。
 *
 * 覆盖：
 *   · G1 `isExplicitSingleFileRead`：zx_20261218_1 S4 改钉——单文件只读 `sed -n '<范围>p' <单文件>` 与
 *     head/tail 同豁免；awk 仍不豁免，sed 的写回（`-i`）/多文件仍不豁免；
 *   · G2 破坏性命令拒绝文案保留原 error 并带临时件 hint（不再改判据串）；
 *   · G3 `rr_zx_20261209_1_s5` C6 改为按历史提交 576c907c 变更面判（确定性、不依赖工作区洁净度）；
 *   · G4 既有单文件只读豁免不回归（cat/head/grep/cat 多文件）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { isExplicitSingleFileRead } from '../apps/worker-ant-desktop/src/main/core/exec-strategy.js';
import { validateReadonlyBashCommand } from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

function groupG1(): void {
  console.log('\n【G1】探索配额口径复核（M-01：zx_20261218_1 S4 改钉——单文件只读 sed -n 与 head/tail 同豁免）');
  // 改钉理由（方案 zx_20261218_1 §7）：单文件只读 `sed -n '<范围>p' <单个文件>` 与 head/tail 同性质，
  //   却曾吃配额（规划任务 12/36 次，50 秒打满硬线）。豁免只认 `-n` + 纯行号范围脚本 + 恰好一个文件操作数；
  //   sed 的写回（-i）/多文件/复杂脚本与 awk 仍计配额（避免再绕过配额）。
  ok(isExplicitSingleFileRead({ command: "sed -n '130,175p' apps/worker-ant-desktop/src/main/core/node-request-runner.ts" }), 'G1-1 sed -n 单文件获豁免（S4 改钉，与 head 同尺）');
  ok(!isExplicitSingleFileRead({ command: "sed -i '1s/a/b/' core/a.ts" }), 'G1-1b sed -i 写回仍计探索（不豁免）');
  ok(!isExplicitSingleFileRead({ command: "sed -n '1,60p' core/a.ts core/b.ts" }), 'G1-1c sed 多文件仍计探索（不豁免）');
  ok(!isExplicitSingleFileRead({ command: "awk '{print $1}' core/a.ts" }), 'G1-2 awk 仍计探索（不扩单文件豁免）');
  ok(isExplicitSingleFileRead({ command: 'cat core/a.ts' }), 'G1-3 cat 单文件仍豁免（既有口径不变）');
  ok(isExplicitSingleFileRead({ command: 'head -n 50 core/a.ts' }), 'G1-4 head 单文件仍豁免（既有口径不变）');
  const ex = CODE(`${A}/src/main/core/exec-strategy.ts`);
  ok(ex.includes("'cat', 'head', 'tail', 'wc', 'grep', 'stat', 'file', 'shasum', 'md5sum'")
    && ex.includes("if (head === 'sed') return isReadonlySedRangePrint(")
    && ex.includes('SED_RANGE_PRINT_RE'),
    'G1-5 既有豁免名单原样 + sed 仅走 -n 行号范围的窄支（S4 改钉；awk 不在豁免内）');
}

function groupG2(): void {
  console.log('\n【G2】破坏性拒绝带临时件 hint（M-19/M-27）');
  const tg = CODE(`${A}/src/main/core/tool-guards.ts`);
  ok((tg.match(/hint: '临时文件请创建在 \/tmp/g) ?? []).length >= 3, 'G2-1 tool-guards 破坏性 payload 带 hint');
  const sh = CODE(`${A}/src/main/core/tools/shell.ts`);
  ok((sh.match(/hint: '临时文件请创建在 \/tmp/g) ?? []).length >= 2, 'G2-2 shell execute_command 破坏性回执带 hint');
  const res = validateReadonlyBashCommand('rm -rf /tmp/x');
  const payload = (res.ok ? {} : res.payload) as { error?: string; hint?: string; deny_kind?: string };
  ok(payload.error === '破坏性命令被拦截' && payload.deny_kind === 'destructive', 'G2-3 原 error/deny_kind 逐字不变（旧断言不破）', JSON.stringify(payload));
  ok(typeof payload.hint === 'string' && payload.hint.includes('/tmp'), 'G2-4 hint 给出临时件出路');
}

function groupG3(): void {
  console.log('\n【G3】C6 确定性改钉（M-33）');
  const f = 'scripts/rr_zx_20261209_1_s5.ts';
  const src = CODE(f);
  ok(src.includes('git diff-tree --no-commit-id --name-status -r 576c907c'), 'G3-1 C6 按 S5 提交 576c907c 变更面判');
  ok(!/git status --porcelain -- apps\/worker-ant-desktop\/src\/main\/services\//.test(src), 'G3-2 C6 不再读工作区 status（去时序依赖）');
  const diff = execSync('git diff-tree --no-commit-id --name-status -r 576c907c -- apps/worker-ant-desktop/src/main/services/ || true', { encoding: 'utf-8', cwd: root }).trim();
  ok(diff === '', 'G3-3 576c907c 对 services/ 变更面为空（真历史事实）', diff || '(空)');
}

function groupG4(): void {
  console.log('\n【G4】旧单文件豁免不回归');
  ok(isExplicitSingleFileRead({ command: 'cat core/a.ts' }), 'G4-1 cat 单文件豁免');
  ok(isExplicitSingleFileRead({ command: 'head -n 50 core/a.ts' }), 'G4-2 head 单文件豁免');
  ok(!isExplicitSingleFileRead({ command: 'cat core/a.ts core/b.ts' }), 'G4-3 cat 多文件不豁免');
  ok(!isExplicitSingleFileRead({ command: 'grep -rn foo core' }), 'G4-4 grep 递归不豁免');
}

async function main(): Promise<void> {
  console.log('== zx_20261217_3 B5: 摩擦与遗留清理（M-19/M-27/M-33）==');
  checkBuildPins(ok);
  groupG1();
  groupG2();
  groupG3();
  groupG4();
  console.log(`\n[rr_zx_20261217_3_b5] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
