/**
 * zx_20261214_1 B12 受控回归 —— 环境与重跑（M18/M21/M23/M24）。
 *
 * 钉住三件事：
 *   A-1 ABI 漂移时 rr:all **自动**按 --skip-env 处理（不再让环境噪声污染 0 失败判据）；
 *   A-2 失败提示明确“先查 ABI、勿反复重跑”（走 skip+记因 或 退出桌面后重建）；
 *   R-1 桌面运行中执行 rebuild-ans-native 有显式提示（下次启动用 desktop:dev 切回 Electron ABI）。
 *
 * 纪律：只读源码 + 单套件实跑；零网络 / 零 electron。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const raw = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function main(): void {
  console.log('\n【A-1/A-2】rr:all 的 ABI 自动跳过与提示');
  const rr = raw('scripts/run-rr-all.mjs');
  ok(/explicitSkipEnv/.test(rr) && /已自动按 --skip-env 处理/.test(rr), 'A-1a ABI 漂移 ⇒ 自动 skip（区分显式/自动）');
  ok(/勿反复重跑/.test(rr) && /rebuild-ans-native 再跑真全量/.test(rr), 'A-2a 提示走 skip+记因或退出桌面后重建');

  console.log('\n【R-1】桌面运行中重建的提示');
  const rb = raw('scripts/rebuild-ans-native.sh');
  ok(/检测到 dev 桌面正在运行/.test(rb) && /desktop:dev/.test(rb), 'R-1a 重建脚本提示下次启动切回 Electron ABI');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
