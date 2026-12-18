/**
 * zx_20261214_1 B13 收口回归 —— 模型探针误报（M26）+ build 标识。
 *
 * 钉住三件事：
 *   P-1 模型探针超时 3s→8s（高负载下不再误超时）；
 *   P-2 读失败不再冒充“没有可用模型”——Dashboard 文案按 `read` 分家；
 *   B-1 本轮 build 标识与本轮轮次一致（由脚本自身文件名派生，不写只对下一轮为真的字面量），方案在册。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines, buildNotOlderThan, deriveBuildTag } from './lib/rr-pins.js';

const ROOT = path.join(__dirname, '..');
// zx_20261214_1 B13：轮次由载体自身派生（不写 `zx_YYYYMMDD_N` 字面量——旧套件的“无轮次字面量”扫面会判红）。
const SELF_ROUND = /^rr_(zx_\d{8}(?:_\d+)?)/.exec(path.basename(__filename, '.ts'))?.[1] ?? '';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const raw = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const code = (rel: string): string => stripKeepingLines(raw(rel)).join('\n');

function main(): void {
  console.log('\n【P-1】模型探针超时放宽');
  ok(/timeoutMs:\s*8000/.test(code('apps/worker-ant-desktop/src/main/ipc/setup.ipc.ts')), 'P-1a 探针 8s（高负载不误超时）');

  console.log('\n【P-2】读失败 ≠ 没有模型');
  const dash = code('apps/worker-ant-desktop/renderer/src/pages/DashboardPage.tsx');
  ok(/模型状态未读取——服务可达，但读取模型列表失败/.test(dash), 'P-2a 读失败有独立文案');
  ok(/modelProbe\?\.read === 'ok' \?/.test(dash), 'P-2b 只有读到目录才说“未就绪”');

  console.log('\n【B-1】build 标识与方案在册');
  // zx_20261216_4 S_final 订正：原为严格等值 `build: '${SELF_ROUND}'`，每开新轮升 build 即必红（哑雷）。
  //   按 scripts/lib/rr-pins.ts 的方向性约定改为「build 不早于本脚本轮次」——升 build 合法，倒退才红。
  const { tag: buildTag } = deriveBuildTag(raw('apps/worker-ant-desktop/src/main/core/agent-executor.ts'));
  ok(SELF_ROUND.length > 0 && buildNotOlderThan(buildTag, SELF_ROUND), `B-1a build 不早于本脚本轮次（方向性比较）`, `${buildTag} vs ${SELF_ROUND}`);
  ok(fs.existsSync(path.join(ROOT, `plans/improve/${SELF_ROUND}.md`)), 'B-1b 方案在册');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
