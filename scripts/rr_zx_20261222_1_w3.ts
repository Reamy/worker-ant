/**
 * rr_zx_20261222_1_w3 —— 修复轮 W3「密钥闸 high_entropy 豁免文件名形/时间戳修订号」（M-37）。
 */
import { scanForSecrets } from '../apps/worker-ant-desktop/src/main/core/secret-scan.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const high = (text: string): string[] => scanForSecrets(text).filter((h) => h.kind === 'high_entropy').map((h) => h.redacted);

function main(): void {
  console.log('\n########## zx_20261222_1 W3 · secret-scan high_entropy 豁免 ##########');
  // 真标本（A_20261221_1 S5 12-22 提交被拦的两类）
  ok(high(`"P1_adapter_20261222_090321_ef464b.txt"`).length === 0, 'W3-1 产物文件名形不报 high_entropy');
  ok(high(`rev='2026-12-22T10:08:29-weight-0510a292'`).length === 0, 'W3-2 时间戳修订号形不报 high_entropy');
  ok(high(`"P0_adapter_20261222_093052_c7706c.txt" "daily_todo_20261222_092929.txt"`).length === 0, 'W3-3 多文件名同行仍不误报');
  // 反例：真凭据规则不得被豁免
  ok(high(`token = "Ab3$xY9!kLm2@qRs8#tUv5wX7"`).length === 1, 'W3-4 真高熵 token 仍命中');
  const pwd = scanForSecrets(`password: "hunter2xx"`);
  ok(pwd.some((h) => h.kind === 'password_key'), 'W3-5 password_key 规则不变');
  const cloud = scanForSecrets(`key = "sk-ABCDEFGHIJKLMNOPQRSTUVWX123456"`); //gitleaks:allow 测试夹具（假密钥，cloud_key 规则标本；非真实凭据）
  ok(cloud.some((h) => h.kind === 'cloud_key'), 'W3-6 cloud_key 规则不变'); //gitleaks:allow 测试夹具（假密钥，cloud_key 规则标本；非真实凭据）
  ok(high(`"/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home"`).length === 0, 'W3-7 旧路径形豁免不回归');
  ok(high(`"A股智能投资顾问_20261221_S5收口全量回归实施报告.md"`).length === 0, 'W3-8 旧中文文件名豁免不回归');
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261222_1_w3: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}
main();
