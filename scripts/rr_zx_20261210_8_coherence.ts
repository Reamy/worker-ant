/**
 * zx_20261210_8 复跑 —— 「同类 · 不混」思考一致性锁。
 *
 * 真标本：b25f02bb 2026-12-10，pro=deepseek-flash(thinking) 与 flash=deepseek-chat(非 thinking)
 *   混进同一会话 ⇒ pro 请求回放 flash 的无 reasoning 消息 ⇒ `400 reasoning_content must be passed back`。
 *
 * 判据（真源直 import `flashCompatibleWithPro`）：
 *   C-1 pro 能力含 `reasoning`（thinking）⇒ 不可混 flash（返回 false，本 run 禁用降档）；
 *   C-2 pro 无 `reasoning`（非 thinking）⇒ 可混（true）；
 *   C-3 pro 能力不可知（null/非数组）⇒ 可混（true，不因读不到就误禁）；
 *   C-4 接线在册（agent-executor 确用该判据决定 flashTier）。
 *
 * 纪律：G-6 无轮次字面量；判据文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines, buildNotOlderThan } from './lib/rr-pins.js';
import { flashCompatibleWithPro } from '../apps/worker-ant-desktop/src/main/core/exec-step-routing.js';

let pass = 0; let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const root = path.join(__dirname, '..');
const SELF_ROUND = /^(zx_\d{8}(?:_\d+)?)/.exec(path.basename(__filename).replace(/^rr_/, '').replace(/\.ts$/, ''))?.[1] ?? '';
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string) => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

async function main(): Promise<void> {
  console.log(`\n【K】构建钉（${SELF_ROUND}）`);
  checkBuildPins(ok, { distDir: path.join(A, 'dist') });
  const src = fs.readFileSync(path.join(root, `${A}/src/main/core/agent-executor.ts`), 'utf-8');
  const tag = /build:\s*'(zx_[0-9_]+)'/.exec(stripKeepingLines(src).join('\n'))?.[1] ?? '';
  ok(!!tag && buildNotOlderThan(tag, SELF_ROUND), '当前 build 快照不早于本脚本轮次', `${tag} vs ${SELF_ROUND}`);

  console.log('\n【C-1】pro 为 thinking ⇒ 禁用 flash 降档');
  ok(flashCompatibleWithPro(['chat', 'function-calling', 'reasoning', 'streaming']) === false,
    'C-1a ★含 reasoning ⇒ 不可混 flash（false）');
  ok(flashCompatibleWithPro(['reasoning']) === false, 'C-1b 仅 reasoning 也判不可混');

  console.log('\n【C-2】pro 非 thinking ⇒ 允 flash 降档');
  ok(flashCompatibleWithPro(['chat', 'function-calling', 'streaming', 'code']) === true,
    'C-2a 无 reasoning ⇒ 可混（true）');
  ok(flashCompatibleWithPro([]) === true, 'C-2b 空能力表 ⇒ 可混');

  console.log('\n【C-3】能力不可知 ⇒ 可混（不误禁）');
  ok(flashCompatibleWithPro(null) === true, 'C-3a null ⇒ true');
  ok(flashCompatibleWithPro(undefined) === true, 'C-3b undefined ⇒ true');
  ok(flashCompatibleWithPro('reasoning') === true, 'C-3c 非数组脏数据 ⇒ true（读不到不当作 thinking）');

  console.log('\n【C-4】接线在册');
  {
    const routing = CODE(`${A}/src/main/core/exec-step-routing.ts`);
    ok(/export function flashCompatibleWithPro/.test(routing), 'C-4a exec-step-routing 导出判据');
    const exec = CODE(`${A}/src/main/core/agent-executor.ts`);
    ok(/flashTier: flashCompatibleWithPro\(modelCapabilities\) \? flashTier : null/.test(exec),
      'C-4b ★执行体按 pro 能力决定是否传 flashTier（thinking ⇒ null）');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e: unknown) => { console.error(e); process.exit(1); });
