/**
 * zx_20261213_4 B4 受控回归：内容充分性校验等待上限与 temperature 回退（F9）。
 *
 * 分组：
 *   A 常量：单份/整批同值、∈[12s,30s]（旧病根 150s 之下的有界等待）、waitMs 合流形状
 *   B temperature 回退：拒参识别 + 去参重试 + 仍在同一有界等待内
 *   C 可观测：成功路径记耗时（ms）
 *   Z build pins
 *
 * 运行：./apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261213_4_b4.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { LLM_VALIDATION_TIMEOUT_MS, LLM_VALIDATION_BUDGET_MS } from '../apps/worker-ant-desktop/src/main/core/output-validator.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const src = stripKeepingLines(fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/output-validator.ts'), 'utf-8')).join('\n');

function sectionA(): void {
  console.log('\n【A】等待上限');
  ok(LLM_VALIDATION_TIMEOUT_MS === LLM_VALIDATION_BUDGET_MS, 'A1 单份上限与整批预算同值', `${LLM_VALIDATION_TIMEOUT_MS}`);
  ok(LLM_VALIDATION_TIMEOUT_MS >= 12_000 && LLM_VALIDATION_TIMEOUT_MS <= 30_000, 'A2 有界（≥12s、≤30s；旧病根是 5×30s=150s 串行）', `${LLM_VALIDATION_TIMEOUT_MS}`);
  ok(/const waitMs = Math\.max\(1, Math\.min\(LLM_VALIDATION_TIMEOUT_MS, remainingMs\)\)/.test(src), 'A3 实际等待仍由单份上限 ∧ 本批剩余合流');
}

function sectionB(): void {
  console.log('\n【B】temperature 回退');
  ok(/\/temperature\/i\.test\(msg\)/.test(src), 'B1 识别"模型拒 temperature"');
  ok(src.includes('已去参重试'), 'B2 命中即去参重试一次');
  ok(/AbortSignal\.timeout\(remaining\)/.test(src), 'B3 重试仍受本批剩余时间约束（不另开无界等待）');
  ok(/remaining > 3_000/.test(src), 'B4 剩余不足 3s 不重试（不把有界等待拖长）');
}

function sectionC(): void {
  console.log('\n【C】可观测');
  ok(/ms: Date\.now\(\) - genStartedAt/.test(src) && src.includes('内容充分性校验完成'), 'C1 成功路径记录本次耗时');
  ok((src.match(/\[INFO\] 内容充分性未核/g) || []).length === 1, 'C2 未核文案仍一处真源（未新增第二处）');
}

function main(): void {
  checkBuildPins(ok);
  sectionA();
  sectionB();
  sectionC();
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
