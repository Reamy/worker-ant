/**
 * zx_20261212_2 B1 受控回归：Token 账（F18）。
 *
 * 病根（2026-12-12 实测，S1/S2/S3 共 337 次调用全部 `tokensEstimated:true`）：
 *   · Ark 端点流式响应不回 usage ⇒ `promptTokens/completionTokens` 全 null；
 *   · usage 缺席时估算取 `ctxAssembledChars`，而它只在执行开始时算一次（初始 messages），
 *     不随对话增长 ⇒ 越跑越少报（本地 20h 0.81M vs 控制台 9M+）。
 *
 * 本轮修法：
 *   ① Ark 端点用 `compatibility:'strict'`，令 OpenAI provider 带 `stream_options.include_usage`；
 *   ② usage 仍缺席时，估算基数按每步新增内容增长（`addAssembledChars(outChars)`）；
 *   ③ 被看门狗 abort 的调用单独记估算（`tokens_aborted_est`/`aborted_calls`），不混进 tokens_used。
 *
 * 纪律：直引生产纯函数；源码形状断言钉接线顺序；文案不含失败字形；`checkBuildPins(ok)`。
 */
import fs from 'node:fs';
import { checkBuildPins } from './lib/rr-pins.js';
import { stepTokenDelta, estimateTokensFromChars } from '../apps/worker-ant-desktop/src/main/core/token-estimate.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const EXEC_STEP = 'apps/worker-ant-desktop/src/main/core/exec-step.ts';
const AGENT_EXEC = 'apps/worker-ant-desktop/src/main/core/agent-executor.ts';
const AI_PROVIDER = 'apps/worker-ant-desktop/src/main/core/ai-provider.ts';

function groupUsagePresent(): void {
  console.log('\n【A】usage 在场：逐字采用，不估算');
  const d = stepTokenDelta({ usage: { promptTokens: 12345, completionTokens: 678 }, inChars: 999999, outChars: 999999 });
  ok(!d.estimated, 'A1 usage 在场不标 estimated');
  ok(d.prompt === 12345 && d.completion === 678 && d.total === 13023, 'A2 prompt/completion 逐字采用', JSON.stringify(d));
}

function groupUsageAbsent(): void {
  console.log('\n【B】usage 缺席：按字符估算，基数可增长');
  const a = stepTokenDelta({ inChars: 40000, outChars: 8000 });
  ok(a.estimated, 'B1 usage 缺席标 estimated');
  ok(a.prompt === estimateTokensFromChars(40000), 'B2 prompt 取 inChars 估算', String(a.prompt));
  ok(a.completion === estimateTokensFromChars(8000), 'B3 completion 取 outChars 估算', String(a.completion));
  const grown = stepTokenDelta({ inChars: 40000 + 12000, outChars: 8000 });
  ok(grown.prompt > a.prompt, 'B4 基数增长后估算变大（不再恒用开局快照）', `${a.prompt} -> ${grown.prompt}`);
}

function groupWiring(): void {
  console.log('\n【C】接线：每步回写估算基数；Ark 才开 strict；abort 单独记账');
  const src = fs.readFileSync(EXEC_STEP, 'utf8');
  const iDelta = src.indexOf('const stepDelta = stepTokenDelta(');
  const iAdd = src.indexOf('d.addAssembledChars?.(outChars)');
  ok(iDelta >= 0 && iAdd >= 0 && iDelta < iAdd, 'C1 先算本步 delta，再把本步产出计入下一步基数', `delta=${iDelta} add=${iAdd}`);

  const agent = fs.readFileSync(AGENT_EXEC, 'utf8');
  ok(agent.includes('addAssembledChars: (n: number) => { ctxAssembledChars += Math.max(0, Number(n) || 0); }'),
    'C2 执行体提供 addAssembledChars，累加 ctxAssembledChars');
  ok(agent.includes('noteAbortedCallEstimated(db, taskId, ctxAssembledChars)'), 'C3 abort 估算在 watchdog 处接线');
  ok(src.includes('tokens_aborted_est') && src.includes('aborted_calls'), 'C3b abort 估算单独落账（helper 在 exec-step）');

  const provider = fs.readFileSync(AI_PROVIDER, 'utf8');
  ok(provider.includes("compatibility: options.baseURL.includes('volces.com') ? 'strict' : 'compatible'"),
    'C4 仅 Ark 端点开 strict（DeepSeek/Ollama 保持原行为）');
}

function main(): void {
  checkBuildPins(ok);
  groupUsagePresent();
  groupUsageAbsent();
  groupWiring();
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
