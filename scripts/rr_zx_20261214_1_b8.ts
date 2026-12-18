/**
 * zx_20261214_1 B8 受控回归 —— 降级通知同名可辨（M1）。
 *
 * 钉住四件事：
 *   N-1 同名换端点 ⇒ 文案说「同一模型的其他供应商/端点」并带名字/端点；
 *   N-2 换不同模型 ⇒ 文案说「已切换至 X（供应商 · 主机）」，不冒充同名；
 *   N-3 未换路 ⇒ 如实说探活失败、仍按原模型继续；
 *   W-1 判「同名」的基准来自 `pinned.requested`（不是 ANS 首跳返回名），且文案走同一纯函数。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripKeepingLines } from './lib/rr-pins.js';
import { degradeNoticeText } from '../apps/worker-ant-desktop/src/main/core/model-selection.js';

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
  console.log('\n【N-1/N-2/N-3】降级通知文案');
  const same = degradeNoticeText({ swapped: true, sameModel: true, modelName: 'deepseek-v4-pro', where: '字节跳动豆包 · ark.example.com' });
  ok(/同一模型的其他供应商\/端点/.test(same) && /deepseek-v4-pro/.test(same) && /ark\.example\.com/.test(same),
    'N-1a 同名换端点 ⇒ 说清同一模型与换到哪', same);
  const diff = degradeNoticeText({ swapped: true, sameModel: false, modelName: 'other-model', where: '供应商 · host' });
  ok(/已切换至 other-model/.test(diff) && !/同一模型/.test(diff), 'N-2a 换不同模型 ⇒ 不冒充同名', diff);
  const none = degradeNoticeText({ swapped: false, sameModel: false, modelName: 'deepseek-v4-pro', noSwapReason: '探活未通过', probedUrl: 'https://x' });
  ok(/探活未通过/.test(none) && /仍按 deepseek-v4-pro 继续/.test(none) && /https:\/\/x\/models/.test(none), 'N-3a 未换路 ⇒ 如实说探活与继续', none);

  console.log('\n【W-1】基准来自 pinned.requested 且文案同源');
  const ems = readCode('apps/worker-ant-desktop/src/main/core/exec-model-select.ts');
  ok(/const primaryModelName = String\(pinned\?\.requested \|\| modelResult\.model_name \|\| '未知'\)/.test(ems),
    'W-1a 同名判据基准 = pinned.requested');
  ok(/degradeNoticeText\(\{/.test(ems), 'W-1b 降级通知走同一纯函数');
  ok(!/const primaryModelName = String\(modelResult\.model_name/.test(ems), 'W-1c 不再用 ANS 首跳返回名作基准');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
