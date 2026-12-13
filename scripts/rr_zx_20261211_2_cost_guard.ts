/**
 * zx_20261211_2 ③ 复跑 —— 同能力成本护栏：候选「完全满足能力(full) 且更便宜」才换，绝不降能力、fail-open。
 *
 * 判据：
 *   G-1 该换：候选 capabilities 覆盖 demand(missing=[]) 且 input 单价更低 ⇒ true；
 *   G-2 不换·缺能力：候选缺任一 demand ⇒ false（绝不降能力）；
 *   G-3 不换·不更便宜/价不可知/键缺失（capabilities 不可读、url/model_name 缺、价 NaN）⇒ false；
 *   G-4 接线在册：exec-model-select 在非 cost-optimal 策略下问「同能力+最便宜」并用 isCheaperFullMatch 把关。
 *   K   构建钉。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines, buildNotOlderThan } from './lib/rr-pins.js';
import { isCheaperFullMatch } from '../apps/worker-ant-desktop/src/main/core/model-request.js';

let pass = 0; let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const root = path.join(__dirname, '..');
const SELF_ROUND = /^(zx_\d{8}(?:_\d+)?)/.exec(path.basename(__filename).replace(/^rr_/, '').replace(/\.ts$/, ''))?.[1] ?? '';
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string) => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');
const cap = (caps: string[], url = 'u', name = 'm', price: unknown = 1) => ({ url, model_name: name, input_price_per_1k: price, capabilities: caps });

async function main(): Promise<void> {
  console.log(`\n【K】构建钉（${SELF_ROUND}）`);
  checkBuildPins(ok, { distDir: path.join(A, 'dist') });
  const execSrc = fs.readFileSync(path.join(root, `${A}/src/main/core/agent-executor.ts`), 'utf-8');
  const tag = /build:\s*'(zx_[0-9_]+)'/.exec(stripKeepingLines(execSrc).join('\n'))?.[1] ?? '';
  ok(!!tag && buildNotOlderThan(tag, SELF_ROUND), 'build 不早于本脚本轮次', `${tag} vs ${SELF_ROUND}`);

  console.log('\n【G-1】该换：full 且更便宜');
  ok(isCheaperFullMatch({ demandCaps: ['chat', 'function-calling', 'reasoning'], primaryInputPrice: 2, candidate: cap(['chat', 'function-calling', 'reasoning', 'code'], 'u', 'cheap', 0.5) }) === true,
    'G-1a ★完全满足能力 + 单价更低 ⇒ true');

  console.log('\n【G-2】不换·缺能力（绝不降能力）');
  ok(isCheaperFullMatch({ demandCaps: ['chat', 'reasoning'], primaryInputPrice: 2, candidate: cap(['chat'], 'u', 'cheap', 0.1) }) === false,
    'G-2a ★缺 reasoning ⇒ false（哪怕更便宜）');
  ok(isCheaperFullMatch({ demandCaps: ['chat', 'vision'], primaryInputPrice: 2, candidate: cap(['chat'], 'u', 'cheap', 0.1) }) === false,
    'G-2b 缺 vision ⇒ false');

  console.log('\n【G-3】不换·非更便宜/价不可知/键缺失');
  ok(isCheaperFullMatch({ demandCaps: ['chat'], primaryInputPrice: 1, candidate: cap(['chat'], 'u', 'm', 1) }) === false, 'G-3a 同价 ⇒ false');
  ok(isCheaperFullMatch({ demandCaps: ['chat'], primaryInputPrice: 1, candidate: cap(['chat'], 'u', 'm', 2) }) === false, 'G-3b 更贵 ⇒ false');
  ok(isCheaperFullMatch({ demandCaps: ['chat'], primaryInputPrice: 1, candidate: cap(['chat'], 'u', 'm', Number.NaN) }) === false, 'G-3c 候选价 NaN ⇒ false');
  ok(isCheaperFullMatch({ demandCaps: ['chat'], primaryInputPrice: Number.NaN, candidate: cap(['chat'], 'u', 'm', 0.1) }) === false, 'G-3d 主选价 NaN ⇒ false');
  ok(isCheaperFullMatch({ demandCaps: ['chat'], primaryInputPrice: 2, candidate: { url: 'u', model_name: 'm', input_price_per_1k: 0.1 } }) === false,
    'G-3e 候选无 capabilities 数组（不可读）⇒ false');
  ok(isCheaperFullMatch({ demandCaps: ['chat'], primaryInputPrice: 2, candidate: { model_name: 'm', input_price_per_1k: 0.1, capabilities: ['chat'] } }) === false,
    'G-3f 候选无 url ⇒ false');

  console.log('\n【G-4】接线在册');
  {
    const sel = CODE(`${A}/src/main/core/exec-model-select.ts`);
    ok(/modelStrategy !== 'cost-optimal'/.test(sel) && /strategy: 'cost-optimal'/.test(sel) && /isCheaperFullMatch\(/.test(sel) && /applySwap\(/.test(sel),
      'G-4a exec-model-select：非 cost-optimal 时问同能力+最便宜，用 isCheaperFullMatch 把关并走 applySwap 换用');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e: unknown) => { console.error(e); process.exit(1); });
