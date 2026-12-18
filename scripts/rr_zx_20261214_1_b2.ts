/**
 * zx_20261214_1 B2 受控回归 —— 看门狗按**真实 prompt 体量**放大（M9）。
 *
 * 钉住三件事：
 *   D-1 纯函数的阈值：80K chars 起 2×；≥240K chars 封顶 3×（≤540s）；
 *   D-2 真标本量级：S2 第 45 步 promptTokens≈150541 ⇒ chars≈602164 ⇒ idle 540000（不再 180000）；
 *   D-3 接线：`exec-step.ts` 每步把 `stepPrompt` 推给 `onStepPromptTokens`；`agent-executor.ts`
 *       以 `let wdCfg` + `refreshWdCfgFromStep` 重算（不是整轮只算一次的 const）。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { DEFAULT_WATCHDOG, scaleWatchdogForContext } from '../apps/worker-ant-desktop/src/main/core/exec-watchdog.js';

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
  console.log('\n【D-1】纯函数：按 chars 放大 idle/首包阈值');
  const c60 = scaleWatchdogForContext(DEFAULT_WATCHDOG, 60_000);
  ok(c60.idleMs === 180_000 && c60.firstTokenMs === 360_000, 'D-1a 60K chars ⇒ 1×（180s/360s）', `idle=${c60.idleMs}`);
  const c100 = scaleWatchdogForContext(DEFAULT_WATCHDOG, 100_000);
  ok(c100.idleMs === 360_000 && c100.firstTokenMs === 720_000, 'D-1b 100K chars ⇒ 2×（360s/720s）', `idle=${c100.idleMs}`);
  const c600 = scaleWatchdogForContext(DEFAULT_WATCHDOG, 600_000);
  ok(c600.idleMs === 540_000 && c600.firstTokenMs === 1_080_000, 'D-1c 600K chars ⇒ 封顶 3×（540s/1080s）', `idle=${c600.idleMs}`);

  console.log('\n【D-2】真标本量级：150541 prompt tokens');
  const chars = 150_541 * 4;
  const c150k = scaleWatchdogForContext(DEFAULT_WATCHDOG, chars);
  ok(c150k.idleMs === 540_000, 'D-2a 150541 token ⇒ idle 540s（旧实现 180s）', `chars=${chars} idle=${c150k.idleMs}`);

  console.log('\n【D-3】接线：每步真实 prompt 体量推给看门狗');
  const step = readCode('apps/worker-ant-desktop/src/main/core/exec-step.ts');
  ok(/onStepPromptTokens\?\.\(stepPrompt\)/.test(step), 'D-3a exec-step.ts 每步调用 onStepPromptTokens(stepPrompt)');
  const ex = readCode('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  ok(/let wdCfg = scaleWatchdogForContext/.test(ex), 'D-3b agent-executor.ts 的 wdCfg 是可变绑定（let）');
  ok(/onStepPromptTokens:\s*\(n: number\)\s*=>\s*\{[^}]*wdCfg = scaleWatchdogForContext/.test(ex), 'D-3c stepScope 接 onStepPromptTokens → 重算 wdCfg');
  ok(/scaleWatchdogForContext\(watchdogConfig\(\),\s*n\s*\*\s*TOKEN_CHARS_PER_UNIT\)/.test(ex), 'D-3d 重算用同一真源 scaleWatchdogForContext（n×4）');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
