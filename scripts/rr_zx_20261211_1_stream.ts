/**
 * zx_20261211_1 S1 复跑 —— 工具调用流式上屏（生成中即可见"正在调用 <tool>"）。
 *
 * 判据：
 *   T-1 `makeStreamCallbacks` 节流回调两只标本：
 *       · 有 tool-call 增量 ⇒ `emitTool(name,args)` 在节流后发出（含工具名与参数片段）；
 *       · 纯文本步（只 textDelta）⇒ `emitTool` 一次都不调用（不误报工具）。
 *   T-2 接线在册：`run-stream-sdk` 识别 `tool-call-streaming-start`/`tool-call-delta`；
 *       `agent-executor` 广播 `toolDelta`；renderer `TaskProgress` 消费 `streamingTool`、`electron.d.ts` 增 `toolDelta`。
 *   T-3 renderer `TaskDetailPage` 消费 `event.toolDelta` 并在 `step_finished`/离开执行态时重置。
 *
 * 纪律：G-6 无轮次字面量（由载体派生）；判据文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines, buildNotOlderThan } from './lib/rr-pins.js';
import { makeStreamCallbacks } from '../apps/worker-ant-desktop/src/main/core/run-stream-sdk.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0; let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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

  console.log('\n【T-1】节流回调两只标本');
  {
    const emitted: string[] = [];
    const tools: Array<[string, string]> = [];
    let touched = 0;
    const cb = makeStreamCallbacks({ touchWd: () => { touched++; }, emit: (d) => emitted.push(d), emitTool: (n, a) => tools.push([n, a]), throttleMs: 10 });
    cb.onChunk();
    cb.onTextDelta('hello');
    cb.onToolDelta('read_file', '{"path"');
    cb.onToolDelta('read_file', ':"x"}');
    await sleep(45);
    ok(touched === 1, 'T-1a 有分片即触活动（看门狗）');
    eq(emitted.join(''), 'hello', 'T-1b ★纯文本增量经节流后发出');
    ok(tools.length === 1 && tools[0]![0] === 'read_file' && tools[0]![1].includes('path'), 'T-1c ★工具调用增量经节流后发出（工具名+参数片段）', JSON.stringify(tools));
    cb.onStepEnd();
  }
  {
    // 反证：纯文本步不调用 emitTool
    const tools: Array<[string, string]> = [];
    const cb = makeStreamCallbacks({ touchWd: () => {}, emit: () => {}, emitTool: (n, a) => tools.push([n, a]), throttleMs: 10 });
    cb.onChunk();
    cb.onTextDelta('just text');
    await sleep(30);
    cb.onStepEnd();
    eq(tools.length, 0, 'T-1d ★纯文本步不误发工具增量（emitTool 0 次）');
  }

  console.log('\n【T-2】接线在册');
  {
    const rss = CODE(`${A}/src/main/core/run-stream-sdk.ts`);
    ok(/tool-call-streaming-start/.test(rss) && /tool-call-delta/.test(rss) && /chunk\.type === 'tool-call'\)/.test(rss) && /onToolDelta/.test(rss),
      'T-2a run-stream-sdk 识别工具分片（流式 start/delta + 完成态 tool-call）并回调 onToolDelta');
    const exec = CODE(`${A}/src/main/core/agent-executor.ts`);
    ok(/toolDelta: \{ name, args \}/.test(exec) && /onToolDelta/.test(exec),
      'T-2b agent-executor 广播 toolDelta 并接线 onToolDelta');
    const dts = CODE(`${A}/renderer/src/types/electron.d.ts`);
    ok(/toolDelta\?: \{ name\?: string; args\?: string \}/.test(dts), 'T-2c electron.d.ts 增 toolDelta 字段');
    const prog = CODE(`${A}/renderer/src/components/task/TaskProgress.tsx`);
    ok(/streamingTool/.test(prog) && /正在调用/.test(prog), 'T-2d TaskProgress 消费 streamingTool 并显示"正在调用"');
  }

  console.log('\n【T-3】TaskDetailPage 消费与重置');
  {
    const pg = CODE(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
    ok(/event\.toolDelta/.test(pg) && /setStreamingTool/.test(pg), 'T-3a 消费 event.toolDelta → setStreamingTool');
    ok(/setStreamingTool\(null\)/.test(pg), 'T-3b step_finished/离开执行态时重置 streamingTool');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e: unknown) => { console.error(e); process.exit(1); });
