/**
 * zx_20261201_2 B6 受控回归——启动拆解：超时一次有界重试；二次失败仍按单任务并留结构化因由。
 */
import fs from 'node:fs';
import path from 'node:path';
import { decomposeTask, DECOMPOSE_RETRY_TIMEOUT_MS, isRetryableDecomposeFailure } from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const TEMPLATE = JSON.stringify([
  { title: 'S1 形制', description: '做形制', acceptance_criteria: '词表一处', purpose: '支撑父目标' },
  { title: 'S2 感官', description: '做感官', acceptance_criteria: '端点可用', purpose: '支撑父目标' },
]);

async function run(details: string[], failCb: (r: string) => void): Promise<{ calls: number; out: unknown[] }> {
  let calls = 0;
  const out = await decomposeTask('请形成方案并拆成两个子任务', {
    deps: {
      resolveModel: async () => ({ url: 'http://127.0.0.1:1', api_key: 'k' }),
      chat: async () => {
        const d = details[Math.min(calls, details.length - 1)]!;
        calls++;
        if (d === 'ok') return { ok: true, text: TEMPLATE };
        return { ok: false, detail: d };
      },
    },
    onFailure: failCb,
  } as never);
  return { calls, out };
}

ok(isRetryableDecomposeFailure('The operation was aborted due to timeout'), 'timeout 可重试');
ok(!isRetryableDecomposeFailure('未取到可用的 chat 模型端点'), '无端点不重试');
ok(DECOMPOSE_RETRY_TIMEOUT_MS > 0, '重试超时为正数');

async function main(): Promise<void> {
  const first = await run(['The operation was aborted due to timeout', 'ok'], () => {});
  ok(first.calls === 2, '超时后重试一次', `calls=${first.calls}`);
  ok(first.out.length >= 2, '重试成功后建出模板', `n=${first.out.length}`);

  const failReasons: string[] = [];
  const second = await run(['timeout', 'timeout'], (r) => failReasons.push(r));
  ok(second.calls === 2, '两次超时只试两次（有界）', `calls=${second.calls}`);
  ok(second.out.length === 0, '二次失败返回空模板');
  ok(failReasons.length === 1 && /重试|timeout/i.test(failReasons[0]!), '失败因由如实回传', failReasons[0]);

  const ROOT = path.join(__dirname, '..');
  const src = fs.readFileSync(path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/task-decompose.ts'), 'utf8');
  ok(src.includes('decompose_failed'), '启动路落 decompose_failed 结构化因由');

  console.log(`\n[rr_zx_20261201_2_b6] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
