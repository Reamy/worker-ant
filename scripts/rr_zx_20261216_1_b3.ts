/**
 * zx_20261216_1 B3 受控回归：密钥闸中文误报（M-21）、ask_user 选项清洗（M-22）、
 * 工具形态提示（M-02）、探索配额勿绕（M-14）、拆解超时（M-01）。
 *
 * 纪律：直引生产实现；`checkBuildPins(ok)`；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { scanForSecrets } from '../apps/worker-ant-desktop/src/main/core/secret-scan.js';
import { parseToolOptionsInput } from '../apps/worker-ant-desktop/src/main/core/im/options.js';
import {
  isExplorationCall,
  isProbeScriptCommand,
  countsTowardToolQuota,
} from '../apps/worker-ant-desktop/src/main/core/exec-strategy.js';
import {
  DECOMPOSE_CHAT_TIMEOUT_MS,
  DECOMPOSE_RETRY_TIMEOUT_MS,
} from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';
import { SHELL_UNSUPPORTED_FORMS_HINT } from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';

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
const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

function groupS(): void {
  console.log('\n【S】密钥闸中文文件名不再误报（M-21）');
  const cn = 'A股智能投资顾问_20261215_S3震荡做T做深与反量化公式实施报告.md';
  const hits = scanForSecrets(`REPORT = "${cn}"`);
  eq(hits.filter((h) => h.kind === 'high_entropy'), [], 'S-1 引号内中文报告文件名不命中 high_entropy');
  eq(scanForSecrets(`path = "scripts/test_a20261215_s5.py:946 --某后缀cn"`).filter((h) => h.kind === 'high_entropy'), [],
    'S-2 其它中文长串也不误报');
  // 真凭据仍报（ASCII 高熵 + 云 key 前缀）
  const fakeToken = 'Ab3' + 'Cd9' + 'Ef7' + '!Gh1' + 'Jk5' + 'Lm8' + 'Np2' + 'Qr4' + 'St6';
  ok(scanForSecrets(`token = "${fakeToken}"`).some((h) => h.kind === 'high_entropy'), 'S-3 真 ASCII 高熵 token 仍命中 high_entropy');
  const cloud = 'sk-' + 'a1b2c3d4e5f6g7h8i9j0k1l2';
  ok(scanForSecrets(`key = "${cloud}"`).some((h) => h.kind === 'cloud_key'), 'S-4 云 key 仍命中 cloud_key（未放宽）');
  const src = CODE(`${A}/src/main/core/secret-scan.ts`);
  ok(src.includes('if (/[㐀-鿿]/.test(token)) continue;') || /\[㐀-鿿\]/.test(src),
    'S-5 源码含 CJK 跳过判据');
}

function groupO(): void {
  console.log('\n【O】ask_user 选项清洗（M-22）');
  const jsonStr = JSON.stringify([
    'A（推荐）用可复算真值 0.0893%',
    'B 按方案字面保留 0.093%',
    'C 卡面并列两者',
  ]);
  const out = parseToolOptionsInput(jsonStr);
  eq(out, ['A（推荐）用可复算真值 0.0893%', 'B 按方案字面保留 0.093%', 'C 卡面并列两者'],
    'O-1 JSON 数组字符串被正确解析为 3 条干净选项（无 [" / "] 残留）');
  ok((out ?? []).every((s) => !s.includes('["') && !s.includes('"]') && !/^"|"$/.test(s)), 'O-2 选项无残缺括号/引号');
  eq(parseToolOptionsInput('是,否'), ['是', '否'], 'O-3 旧逗号写法保持 2 条');
  eq(parseToolOptionsInput(['A｜B']), ['A', 'B'], 'O-4 数组单元素全角｜拆分不回归');
  eq(parseToolOptionsInput('["未闭合"'), ['未闭合'], 'O-5 非法 JSON 回落旧规则不抛');
}

function groupE(): void {
  console.log('\n【E】探索配额勿被探针脚本绕过（M-14）');
  const probe = { command: 'python3 scripts/_probe_a20261215_s1_scan.py' };
  const probe2 = { command: 'python3 scripts/_probe_a20261215_s1_grep.py 2>&1 | head -5' };
  const sandbox = { command: 'python3 data/_sandbox/_s5_wait_full.py log.txt 30' };
  const normalTest = { command: 'python3 scripts/test_a20261215_s5.py' };
  const pyCompile = { command: 'python3 -m py_compile scripts/x.py' };
  const nodeRun = { command: 'node scripts/rr_zx_20261216_1_b1.ts' };
  ok(isProbeScriptCommand(probe) === true, 'E-1 scripts/_probe_*.py 运行判为探针脚本');
  ok(isProbeScriptCommand(probe2) === true, 'E-2 带管道/重定向的 _probe 脚本仍判探针');
  ok(isProbeScriptCommand(sandbox) === true, 'E-3 data/_sandbox/*.py 一次性脚本判探针');
  ok(isProbeScriptCommand(normalTest) === false, 'E-4 正常测试脚本不计探索');
  ok(isProbeScriptCommand(pyCompile) === false, 'E-5 py_compile 核验不计探索');
  ok(isProbeScriptCommand(nodeRun) === false, 'E-6 rr 脚本运行不计探索');
  ok(isExplorationCall('execute_command', probe) === true, 'E-7 isExplorationCall(execute_command, 探针) = true');
  ok(isExplorationCall('bash', probe) === true, 'E-8 isExplorationCall(bash, 探针) = true');
  ok(countsTowardToolQuota('bash', probe) === true, 'E-9 countsTowardToolQuota(bash, 探针) = true');
  ok(countsTowardToolQuota('execute_command', probe) === true, 'E-10 countsTowardToolQuota(execute_command, 探针) = true');
  ok(countsTowardToolQuota('execute_command', normalTest) === false, 'E-11 正常测试命令不吃探索额度');
  const src = CODE(`${A}/src/main/core/exec-strategy.ts`);
  ok(/isReadOnlyProbeCommand\(args\) \|\| isProbeScriptCommand\(args\)/.test(src), 'E-12 exec-strategy 两处 shell 分支都或上 isProbeScriptCommand');
}

function groupD(): void {
  console.log('\n【D】拆解超时放宽（M-01）');
  eq(DECOMPOSE_CHAT_TIMEOUT_MS, 30_000, 'D-1 DECOMPOSE_CHAT_TIMEOUT_MS = 30s');
  eq(DECOMPOSE_RETRY_TIMEOUT_MS, 40_000, 'D-2 DECOMPOSE_RETRY_TIMEOUT_MS = 40s');
}

function groupH(): void {
  console.log('\n【H】工具形态提示（M-02）');
  ok(SHELL_UNSUPPORTED_FORMS_HINT.includes('python3 <file>'), 'H-1 替代出路明确给出 python3 <file>');
  ok(SHELL_UNSUPPORTED_FORMS_HINT.includes('heredoc'), 'H-2 不支持形态补上 heredoc（python3 - <<EOF）');
  // zx_20261218_3 S2（M-01 / M-07）：H-3 原断言「提示写 /tmp 临时文件」与任务写范围打架——
  //   仅方案任务只可写 `plans/**`、仅读任务不可写，`write.ts` 的 scope 拒绝会把 `/tmp` 写拒掉，
  //   两份拒绝文案互指死路。**改钉为更强形状**（不是放宽）：断言**不再**指 `/tmp/x.py`，
  //   且给出「可写范围」与「单行」内联探针两条真能走通的出路。
  ok(!SHELL_UNSUPPORTED_FORMS_HINT.includes('/tmp/x.py'), 'H-3a 提示不再指向 /tmp/x.py（拒绝建议不越出任务写范围）');
  ok(!SHELL_UNSUPPORTED_FORMS_HINT.includes('/tmp/x.js'), 'H-3b 提示不再指向 /tmp/x.js');
  ok(SHELL_UNSUPPORTED_FORMS_HINT.includes('可写范围') && SHELL_UNSUPPORTED_FORMS_HINT.includes('单行')
    && SHELL_UNSUPPORTED_FORMS_HINT.includes('node -e'),
    'H-3c 替代出路改说「可写范围」+「单行」内联探针（python3 -c / node -e）');
}

async function main(): Promise<void> {
  console.log('== zx_20261216_1 B3: 工具闸/配额/效率 ==');
  checkBuildPins(ok);
  groupS();
  groupO();
  groupE();
  groupD();
  groupH();
  console.log(`\n[rr_zx_20261216_1_b3] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}
void main();
