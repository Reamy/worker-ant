/**
 * zx_20261212_2 B9 受控回归：记账按 ANS 模型行 UUID 归因（F26）。
 *
 * 病根（2026-12-13 实测）：字节 DeepSeek-V4-Pro（id `00d55bf4-…`）显示「暂无经 ANS 记账的调用」，
 *   而 701 条调用都记在 `model_id='deepseek-v4-pro'` 下——那是同名系统行的 **id**。
 *   引擎上报写的是 `d.modelName`（`exec-step.ts:324`），不是 ANS 模型行 UUID。
 *
 * 修法：选型结果携带 `modelId`（ANS 返回的 `model_id`），主步记账优先用它；缺失才回退模型名。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';
import { sanitizeModelSelection } from '../apps/worker-ant-desktop/src/main/core/model-selection.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const RAW = {
  strategySource: 'natural', strategy: 'capability-best', model: 'deepseek-v4-pro',
  endpoint: '云端', capabilityMatch: 'full', modelId: '00d55bf4-4eeb-487e-87f1-b02df0604644',
  inputPricePer1k: 0.009, outputPricePer1k: 0.027, currency: 'CNY', pinned: null,
};

function main(): void {
  checkBuildPins(ok);

  console.log('\n【A】选型结果保留模型行 UUID');
  const sel = sanitizeModelSelection(RAW);
  ok(!!sel, 'A1 记录可洗形');
  ok(sel?.modelId === RAW.modelId, 'A2 modelId 原样保留', String(sel?.modelId));
  const legacy = sanitizeModelSelection({ ...RAW, modelId: undefined });
  ok(legacy?.modelId === '', 'A3 旧账无 modelId ⇒ 空串（记账回退模型名）', String(legacy?.modelId));

  console.log('\n【B】接线：选型带上 model_id、记账优先用 UUID');
  const selectSrc = fs.readFileSync('apps/worker-ant-desktop/src/main/core/exec-model-select.ts', 'utf8');
  ok(selectSrc.includes('modelId: String(modelResult.model_id ?? \'\')'), 'B1 选型从 ANS 回包取 model_id');
  ok(selectSrc.includes('if (cheaper.model_id) modelResult.model_id = cheaper.model_id'),
    'B2 成本护栏换模型时 model_id 随跳更新');
  const stepSrc = fs.readFileSync('apps/worker-ant-desktop/src/main/core/exec-step.ts', 'utf8');
  ok(stepSrc.includes('model_id: d.modelId || d.modelName'), 'B3 主步记账优先用模型行 UUID');

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
