/**
 * zx_20261214_1 B5 受控回归 —— S_final 判据可被合法数据满足（M22）。
 *
 * 钉住三件事：
 *   A-1 `pnpm rr:all` 判据的判卷提示含「--skip-env + 逐条记因」口径；
 *   A-2 不含 rr:all 的判据逐字不变（空串，不误加）；
 *   W-1 接线：`exec-acceptance` 把该口径并入判卷提示（同一真源）。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { acceptancePromptAddendum, RR_ALL_SKIP_ENV_ADDENDUM } from '../apps/worker-ant-desktop/src/main/core/acceptance-check.js';

const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

function main(): void {
  console.log('\n【A-1】rr:all 判据的跳过口径');
  const add = acceptancePromptAddendum('rr:all 0 失败：`pnpm rr:all` 退出码 0 且 0 failed');
  ok(add === RR_ALL_SKIP_ENV_ADDENDUM && add.length > 0, 'A-1a 命中 pnpm rr:all ⇒ 返回同源口径');
  ok(/--skip-env/.test(add) && /skipped 不得顶替 failed/.test(add), 'A-1b 口径含 --skip-env 与 skipped 约束');

  console.log('\n【A-2】不含 rr:all 的判据不误加');
  ok(acceptancePromptAddendum('产物落在 plans/x.md 且非空') === '', 'A-2a 普通判据 ⇒ 空串');
  ok(acceptancePromptAddendum('') === '', 'A-2b 空判据 ⇒ 空串');

  console.log('\n【W-1】判卷提示接线');
  const ea = readCode('apps/worker-ant-desktop/src/main/core/exec-acceptance.ts');
  ok(/const acceptanceAddendum = acceptancePromptAddendum\(criteria\)/.test(ea), 'W-1a exec-acceptance 取同源口径');
  ok(/acceptanceAddendum\s*\?/.test(ea), 'W-1b 口径并入判卷提示（有值才追加）');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
