/**
 * zx_20261218_6 B1 受控回归 —— 总览模型状态探针瞬时超时误报（M-28）。
 *
 * 真事故：总览报「模型状态未读取——服务可达，但读取模型列表失败：无响应 — The operation was aborted due to timeout」。
 * 真因：setup.ipc.ts 的 probeModel 单次 8s、retries:0；Dashboard 只在挂载探一次且无重试入口。
 * 改法：probeModel retries:1（单次仍 8s 有界）+ 超时 detail 中文化；Dashboard 自动重探与「重新读取」按钮。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import { ansSignedRequest } from '../apps/worker-ant-desktop/src/main/core/ans-signed-request.js';
import { probeModelsLine } from '../apps/worker-ant-desktop/renderer/src/lib/probe-models.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(a: unknown, b: unknown, label: string): void {
  ok(JSON.stringify(a) === JSON.stringify(b), label, `${JSON.stringify(a)} = ${JSON.stringify(b)}`);
}

async function retryTests(): Promise<void> {
  console.log('\n【A】ansSignedRequest 超时重试语义（真实现 + mock fetch）');
  let calls = 0;
  const timeoutErr = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  const fetchImpl = (async () => {
    calls++;
    if (calls === 1) throw timeoutErr;
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const r = await ansSignedRequest(
    { baseUrl: 'http://127.0.0.1:27183', apiKey: 'k', secretKey: 's' },
    '/api/v1/models',
    { timeoutMs: 8000, retries: 1, fetchImpl },
  );
  eq([r.ok, r.status, r.attempts], [true, 200, 2], 'A1 首次超时第二次 200 ⇒ 成功且 attempts=2');
  eq(calls, 2, 'A2 两次 fetch（重试恰一次）');

  let calls2 = 0;
  const alwaysTimeout = (async () => { calls2++; throw timeoutErr; }) as unknown as typeof fetch;
  const r2 = await ansSignedRequest(
    { baseUrl: 'http://127.0.0.1:27183', apiKey: 'k', secretKey: 's' },
    '/api/v1/models',
    { timeoutMs: 8000, retries: 1, fetchImpl: alwaysTimeout },
  );
  eq([r2.ok, r2.status, r2.attempts, calls2], [false, 0, 2, 2], 'A3 持续超时 ⇒ 最多 2 次后如实失败（有界）');
  ok(/aborted|timeout/i.test(String(r2.detail ?? '')), 'A4 原始 detail 保留给诊断', String(r2.detail));
}

function staticTests(): void {
  console.log('\n【B】静态接线与文案回归');
  const setup = stripKeepingLines(fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/src/main/ipc/setup.ipc.ts'), 'utf-8')).join('\n');
  ok(setup.includes('{ timeoutMs: 8000, retries: 1 }'), 'B1 probeModel 单次 8s 有界 + 允许一次重试');
  ok(!/MODELS_PROBE_PATH, \{ timeoutMs: 8000, retries: 0 \}/.test(setup), 'B2 旧 retries:0 已去掉');
  ok(setup.includes('请求超时（${r.attempts} 次尝试）') && setup.includes("timedOut = !r.ok && r.status === 0"),
    'B3 超时 detail 转中文（保留 attempts）');

  const dash = stripKeepingLines(fs.readFileSync(path.join(__dirname, '../apps/worker-ant-desktop/renderer/src/pages/DashboardPage.tsx'), 'utf-8')).join('\n');
  ok(dash.includes('refreshModelProbe') && dash.includes('modelAvailability(true)'),
    'B4 Dashboard 抽出 refreshModelProbe');
  ok(dash.includes("modelProbe.read !== 'error'") && dash.includes("refreshModelProbe();"),
    'B5 读失败自动重探条件在册');
  ok(dash.includes('15_000') && /setTimeout\(\(\) => refreshModelProbe/.test(dash),
    'B6 读失败 15s 后自动重试');
  ok(dash.includes('重新读取') && /onClick=\{refreshModelProbe\}/.test(dash),
    'B7 错误 banner 提供「重新读取」按钮');
  ok(/refreshModelProbe\(\)/.test(dash) && /}, \[loadAll, refreshModelProbe\]\);/.test(dash),
    'B8 窗口聚焦/可见刷新同时刷新模型状态');

  const line = probeModelsLine({ read: 'error', note: '无响应 — 请求超时（2 次尝试）', catalog: 0, available: 0, hasChat: false, hasEmbedding: false });
  ok(!line.ok && line.text.includes('服务可达，但读取模型列表失败') && line.text.includes('请求超时'),
    'B9 probeModelsLine 三态文案保持并可显示中文超时原因', line.text);
}

async function main(): Promise<void> {
  console.log('== zx_20261218_6 B1: 模型状态探针误超时修复 ==');
  checkBuildPins(ok);
  await retryTests();
  staticTests();
  console.log(`\n[rr_zx_20261218_6_b1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
