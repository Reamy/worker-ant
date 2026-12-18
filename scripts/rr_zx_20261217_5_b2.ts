/**
 * zx_20261217_5 B2 受控回归：探索收敛与工具面出路一致（M-02、M-12、M-20）。
 *
 * 覆盖：
 *   A D3 收敛处置范围：`D3_GATE_TOOLS` 不含 `search_content`（不占配额的免费替代保留可用），
 *     只含 `search_web`（纯探索整工具禁）+ `execute_command`/`bash`（混合类逐调用窄化）；
 *     `isExplorationToolAlways('search_content')` 语义不变；收敛文案给出免费出路。
 *   B 工具面提示：`bash` 跑 `vitest` 被白名单拒时点名 `execute_command`（前缀与 hint 常量保持）；
 *     `curl` 等非测试命令不多嘴；`execute_command` 遇 `|` 给出 bash 单条只读管道出路。
 *
 * 纪律：零网络 / 零 electron；不以真实墙钟为判据；断言文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { D3_GATE_TOOLS, isExplorationToolAlways, MIXED_SHELL_TOOLS } from '../apps/worker-ant-desktop/src/main/core/exec-strategy.js';
import {
  SHELL_UNSUPPORTED_FORMS_HINT,
  shellRejectAdvice,
  validateReadonlyBashCommand,
} from '../apps/worker-ant-desktop/src/main/core/tool-guards.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(actual: T, expected: T, label: string): void {
  ok(actual === expected, label, `actual=${String(actual)} expected=${String(expected)}`);
}
const ROOT = path.join(__dirname, '..');
const CODE = (rel: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
const MAIN = 'apps/worker-ant-desktop/src/main/core';
const CWD = '/repo';

function sectionA(): void {
  console.log('\n【A】D3 收敛处置范围与免费替代一致');
  ok(!D3_GATE_TOOLS.includes('search_content'), 'A1 D3_GATE_TOOLS 不再含 search_content（免费替代不被收敛禁用）');
  ok(D3_GATE_TOOLS.includes('search_web'), 'A2 search_web 仍在收敛名单（纯探索仍整工具禁）');
  ok(D3_GATE_TOOLS.includes('execute_command') && D3_GATE_TOOLS.includes('bash'), 'A3 两把混合类 shell 仍在（逐调用窄化）');
  eq(isExplorationToolAlways('search_content'), true, 'A4 isExplorationToolAlways(search_content) 语义不变（纯探索）');
  eq(isExplorationToolAlways('search_web'), true, 'A5 search_web 仍纯探索');
  eq(isExplorationToolAlways('bash'), false, 'A6 bash 仍混合类');
  eq(isExplorationToolAlways('execute_command'), false, 'A7 execute_command 仍混合类');
  // 收敛时实际两路集合由同一常量派生
  const pure = D3_GATE_TOOLS.filter((k) => isExplorationToolAlways(k));
  const capped = D3_GATE_TOOLS.filter((k) => !isExplorationToolAlways(k));
  eq(pure.join(','), 'search_web', 'A8 收敛 pureKeys 仅 search_web（search_content 不在此列）');
  eq(capped.join(','), 'execute_command,bash', 'A9 收敛 cappedKeys 为两把 shell');
  ok(MIXED_SHELL_TOOLS.has('bash') && MIXED_SHELL_TOOLS.has('execute_command'), 'A10 混合类定义未动');
  const step = CODE(`${MAIN}/exec-step.ts`);
  ok(step.includes('const pureKeys = D3_GATE_TOOLS.filter(') && step.includes('isExplorationToolAlways(k)'),
    'A11 exec-step 收敛两路仍读同一常量（不手抄第二份）');
  ok(step.includes('不占探索配额的出路仍可用：read_file / search_content / list_files'),
    'A12 [探索收敛] 文案给出仍可用的免费出路');
  ok(step.includes('请改用 read_file / search_content / list_files'), 'A13 [配额熔断] 文案给出免费出路');
  const reg = CODE(`${MAIN}/tool-registry.ts`);
  ok(reg.includes('替代出路：read_file / search_content 不占本配额'), 'A14 配额文案仍承诺 search_content 免费替代');
  // 旧行为反证：若把 search_content 放回 D3，pureKeys 就会多出它 ⇒ 判据非恒真
  ok(['search_content', ...D3_GATE_TOOLS].filter((k) => isExplorationToolAlways(k)).join(',').includes('search_content'),
    'A15 反证：若 search_content 回到名单，会进入 pureKeys（A1 判据能抓到）');
}

function sectionB(): void {
  console.log('\n【B】工具面错误提示出路一致');
  const vit = validateReadonlyBashCommand('vitest run');
  const vitMsg = String((vit as { payload?: { error?: string } }).payload?.error ?? '');
  ok(!vit.ok, 'B1 bash 跑 vitest 仍被白名单拒（判据未放宽）');
  ok(vitMsg.startsWith('vitest 不在只读白名单。特权命令(安装依赖/启动服务)请用 ask_user→run_privileged。'),
    'B2 白名单拒原句前缀保持（护 rr_zx_20260915）');
  ok(vitMsg.includes('跑测试请改用 execute_command') && vitMsg.includes('pnpm test'),
    'B3 测试入口被拒时点名 execute_command 与示例', vitMsg.slice(0, 140));
  ok(vitMsg.includes(SHELL_UNSUPPORTED_FORMS_HINT), 'B4 仍含统一不支持形态提示');
  const curl = validateReadonlyBashCommand('curl https://x');
  const curlMsg = String((curl as { payload?: { error?: string } }).payload?.error ?? '');
  ok(curlMsg.startsWith('curl 不在只读白名单。特权命令(安装依赖/启动服务)请用 ask_user→run_privileged。')
    && !curlMsg.includes('跑测试请改用'), 'B5 非测试命令不误报测试提示');
  const pipeAdvice = shellRejectAdvice('|', 'execute_command', CWD);
  ok(pipeAdvice.includes('execute_command') && pipeAdvice.includes('确需管道请在 `bash` 里跑'),
    'B6 execute_command 遇 | 仍给出 bash 单条只读管道出路');
  const bashAlt = shellRejectAdvice(';', 'bash', CWD);
  ok(bashAlt.includes('execute_command'), 'B7 bash 分隔符拒绝仍点名 execute_command');
}

function main(): void {
  console.log('== zx_20261217_5 B2: 探索收敛与工具面出路一致 ==');
  checkBuildPins(ok);
  sectionA();
  sectionB();
  console.log(`\n[rr_zx_20261217_5_b2] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
