/**
 * zx_20261219_3 S2 受控复跑 —— 缓存友好折叠与稳定前缀（含工具指纹）。
 *
 * 判据（忠实于方案 zx_20261219_3 §S2）：
 *   A evaluateCacheProtect 两侧：
 *      - 命中 60% + 估算 100K/窗口 1M ⇒ protect（cache-healthy）；命中 10% ⇒ low-hit；
 *      - 命中 60% 且估算 = 600K/1M（边界）或 700K ⇒ context-pressure；窗口 null/0 ⇒ no-window；
 *      - 读数 null / prompt 0 ⇒ no-cache；估算缺失/0 ⇒ no-estimate；边界 25% 命中率允许保护。
 *   B compactRunHistory cacheProtect：
 *      - true ⇒ 消息与输入逐项相等（不改任何内容）、skippedReason=cache_protected、cacheProtectedSkips=1、无折叠计数；
 *      - false ⇒ 旧行为逐项一致（反证：12 条证据仍折 4 条）；
 *      - mode=off + cacheProtect=true ⇒ off 优先（skippedReason=off）。
 *   C run-step-loop：compact 第二参收到刚完成那一步的 usage（含 cacheReadTokens）。
 *   D 静态接线：run-stream-sdk 调 evaluateCacheProtect、传 cacheProtect、转发 contextWindowTokens、每步 noteEntryFoldUsage；
 *      agent-executor 传 contextWindowTokens: ctxWindowForWater、run_features 含 ctx_tools_hash/ctx_tools_chars。
 *   E fingerprintTools：同工具面同哈希、改描述/参数即变、count/chars 正确、空/坏输入不抛。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟 / 网络 / 数据库。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { CoreMessage } from 'ai';
import {
  evaluateCacheProtect, CACHE_PROTECT_MIN_HIT_RATIO, CACHE_PROTECT_CONTEXT_SAFE_RATIO,
} from '../apps/worker-ant-desktop/src/main/core/cache-fold-policy.js';
import { compactRunHistory } from '../apps/worker-ant-desktop/src/main/core/run-compact.js';
import { runSteppedLoop } from '../apps/worker-ant-desktop/src/main/core/run-step-loop.js';
import { fingerprintTools } from '../apps/worker-ant-desktop/src/main/core/context-prefix.js';

let pass = 0; let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  ok(got === want, label, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

class MemStore {
  map = new Map<string, string>();
  put(h: string, raw: string): boolean { if (!h || !raw) return false; this.map.set(h, raw); return true; }
  get(h: string): string | null { return this.map.get(h) ?? null; }
}
const toolMsg = (id: string, toolName: string, result: string): CoreMessage =>
  ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName, result }] }) as unknown as CoreMessage;
const asstCall = (id: string, toolName: string, args: Record<string, unknown>): CoreMessage =>
  ({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName, args }] }) as unknown as CoreMessage;
function evidenceSeq(count: number): CoreMessage[] {
  const msgs: CoreMessage[] = [{ role: 'user', content: 'go' } as CoreMessage];
  for (let i = 0; i < count; i++) {
    msgs.push(asstCall(`c${i}`, 'read_file', { path: `/repo/f${i}.ts` }));
    msgs.push(toolMsg(`c${i}`, 'read_file', `content-${i}-` + 'A'.repeat(2000)));
  }
  return msgs;
}

async function main(): Promise<void> {
  console.log('\n【A】evaluateCacheProtect');
  eq(CACHE_PROTECT_MIN_HIT_RATIO, 0.25, 'A-0a 命中率下限 0.25');
  eq(CACHE_PROTECT_CONTEXT_SAFE_RATIO, 0.6, 'A-0b 上下文安全比 0.6');
  {
    const d = evaluateCacheProtect({ prevCacheReadTokens: 6000, prevPromptTokens: 10000, estimatedPromptTokens: 100000, contextWindowTokens: 1000000 });
    ok(d.protect && d.reason === 'cache-healthy', 'A-1 命中 60% + 100K/1M ⇒ protect', JSON.stringify(d));
    eq(d.hitRatio, 0.6, 'A-2 hitRatio=0.6');
  }
  ok(!evaluateCacheProtect({ prevCacheReadTokens: 1000, prevPromptTokens: 10000, estimatedPromptTokens: 100000, contextWindowTokens: 1000000 }).protect, 'A-3 命中 10% ⇒ 不保护');
  eq(evaluateCacheProtect({ prevCacheReadTokens: 1000, prevPromptTokens: 10000, estimatedPromptTokens: 100000, contextWindowTokens: 1000000 }).reason, 'low-hit', 'A-4 原因 low-hit');
  eq(evaluateCacheProtect({ prevCacheReadTokens: 6000, prevPromptTokens: 10000, estimatedPromptTokens: 600000, contextWindowTokens: 1000000 }).reason, 'context-pressure', 'A-5 恰 60% 窗口 ⇒ context-pressure');
  eq(evaluateCacheProtect({ prevCacheReadTokens: 6000, prevPromptTokens: 10000, estimatedPromptTokens: 599999, contextWindowTokens: 1000000 }).protect, true, 'A-6 599999/1M ⇒ 保护');
  eq(evaluateCacheProtect({ prevCacheReadTokens: 6000, prevPromptTokens: 10000, estimatedPromptTokens: 700000, contextWindowTokens: 1000000 }).reason, 'context-pressure', 'A-7 700K/1M ⇒ context-pressure');
  eq(evaluateCacheProtect({ prevCacheReadTokens: 6000, prevPromptTokens: 10000, estimatedPromptTokens: 100, contextWindowTokens: null }).reason, 'no-window', 'A-8 窗口未知 ⇒ no-window（不保护）');
  eq(evaluateCacheProtect({ prevCacheReadTokens: null, prevPromptTokens: 10000, estimatedPromptTokens: 100, contextWindowTokens: 1000000 }).reason, 'no-cache', 'A-9 无缓存读数 ⇒ no-cache');
  eq(evaluateCacheProtect({ prevCacheReadTokens: 6000, prevPromptTokens: 0, estimatedPromptTokens: 100, contextWindowTokens: 1000000 }).reason, 'no-cache', 'A-10 prompt=0 ⇒ no-cache');
  eq(evaluateCacheProtect({ prevCacheReadTokens: 6000, prevPromptTokens: 10000, estimatedPromptTokens: 0, contextWindowTokens: 1000000 }).reason, 'no-estimate', 'A-11 估算 0 ⇒ no-estimate');
  eq(evaluateCacheProtect({ prevCacheReadTokens: 2500, prevPromptTokens: 10000, estimatedPromptTokens: 100000, contextWindowTokens: 1000000 }).protect, true, 'A-12 恰 25% 命中率 ⇒ 保护（边界含）');
  eq(evaluateCacheProtect({ prevCacheReadTokens: 2499, prevPromptTokens: 10000, estimatedPromptTokens: 100000, contextWindowTokens: 1000000 }).protect, false, 'A-13 24.99% ⇒ 不保护');
  eq(evaluateCacheProtect({ prevCacheReadTokens: 0, prevPromptTokens: 10000, estimatedPromptTokens: 100000, contextWindowTokens: 1000000 }).reason, 'low-hit', 'A-14 真实 0 命中 ⇒ low-hit');

  console.log('\n【B】compactRunHistory cacheProtect');
  {
    const seq = evidenceSeq(12);
    const before = JSON.stringify(seq.map((m) => (m as { content?: unknown }).content));
    const store = new MemStore();
    const p = compactRunHistory(seq, { mode: 'on', keepToolMessages: 6, minChars: 400, maxReplace: 12, store, handle: (n) => `p-${n}`, cacheProtect: true });
    eq(JSON.stringify(p.messages.map((m) => (m as { content?: unknown }).content)), before, 'B-1 protect=true ⇒ 消息内容逐字不变');
    eq(p.stats.skippedReason, 'cache_protected', 'B-2 skippedReason=cache_protected');
    eq(p.stats.cacheProtectedSkips, 1, 'B-3 cacheProtectedSkips=1');
    eq(p.stats.evidenceFolded + p.stats.argsFolded + p.stats.compressed, 0, 'B-4 无任何折叠计数');
    eq(store.map.size, 0, 'B-5 未向 store 写任何原文');
    const n = compactRunHistory(seq, { mode: 'on', keepToolMessages: 6, minChars: 400, maxReplace: 12, store: new MemStore(), handle: (k) => `n-${k}`, cacheProtect: false });
    eq(n.stats.evidenceFolded, 4, 'B-6 反证：cacheProtect=false ⇒ 旧行为照折 4 条');
    ok(n.stats.skippedReason !== 'cache_protected', 'B-7 反证：未被缓存保护');
    const off = compactRunHistory(seq, { mode: 'off', cacheProtect: true });
    eq(off.stats.skippedReason, 'off', 'B-8 mode=off 优先：skippedReason=off');
    eq(off.stats.cacheProtectedSkips, 0, 'B-9 off 不计缓存保护');
    ok(JSON.stringify(seq.map((m) => (m as { content?: unknown }).content)) === before, 'B-10 不修改入参 messages');
  }

  console.log('\n【C】run-step-loop 把上一步 usage 传给 compact');
  {
    const seen: Array<{ pt?: number; cr?: number } | undefined> = [];
    // 两步：第 1 步返回 tool-call 让循环继续并调用 compact（compact 仅在非末步/有工具时触发）
    const res = await runSteppedLoop({
      messages: [{ role: 'user', content: 'hi' } as CoreMessage],
      maxSteps: 3,
      runStep: async () => ({
        newMessages: [{ role: 'tool', content: 'r' } as never],
        text: '', finishReason: 'tool-calls',
        usage: { promptTokens: 278, completionTokens: 4, cacheReadTokens: 128, reasoningTokens: 4 },
      }),
      compact: (msgs, lastUsage) => {
        seen.push(lastUsage ? { pt: lastUsage.promptTokens, cr: lastUsage.cacheReadTokens ?? 0 } : undefined);
        return msgs;
      },
    });
    ok(seen.length >= 2, 'C-1 compact 被步间调用');
    eq(JSON.stringify(seen[0]), JSON.stringify({ pt: 278, cr: 128 }), 'C-2 compact 第二参含上一步 promptTokens/cacheReadTokens');
    eq(res.steps, 3, 'C-3 三步都跑到');
  }

  console.log('\n【D】静态接线');
  const sdk = strip(read('apps/worker-ant-desktop/src/main/core/run-stream-sdk.ts'));
  ok(sdk.includes('evaluateCacheProtect(') && sdk.includes('cacheProtect: cacheDecision.protect'), 'D-1 run-stream-sdk 调 evaluateCacheProtect 并传 cacheProtect');
  ok(sdk.includes('contextWindowTokens: input.contextWindowTokens') && sdk.includes('contextWindowTokens?: number'), 'D-2 run-stream-sdk 传递 contextWindowTokens');
  ok(sdk.includes('noteEntryFoldUsage(input.tools, out.usage)'), 'D-3 每步把 usage 喂给入口折叠器（折前算账即时生效）');
  const ae = strip(read('apps/worker-ant-desktop/src/main/core/agent-executor.ts'));
  ok(ae.includes('contextWindowTokens: ctxWindowForWater'), 'D-4 agent-executor 传 contextWindowTokens=ctxWindowForWater');
  ok(ae.includes('ctx_tools_hash: fingerprintTools(tools).hash') && ae.includes('ctx_tools_chars: fingerprintTools(tools).chars'), 'D-5 run_features 落工具指纹');
  ok(ae.includes('messages, stablePrefixEnd: prefixEnd, contextWindowTokens: ctxWindowForWater,'), 'D-6 runSteppedBranch 调用同行加参');

  console.log('\n【E】fingerprintTools');
  {
    const t1 = {
      read_file: { description: '读文件', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
      bash: { description: '只读命令', parameters: { type: 'object', properties: { command: { type: 'string' } } } },
    };
    const f1 = fingerprintTools(t1);
    const f2 = fingerprintTools(t1);
    eq(f1.hash, f2.hash, 'E-1 同工具面同哈希');
    eq(f1.count, 2, 'E-2 count=2');
    ok(f1.chars > 20, 'E-3 chars 计入 name/desc/params', String(f1.chars));
    const f3 = fingerprintTools({ ...t1, read_file: { ...t1.read_file, description: '读文件（改）' } });
    ok(f3.hash !== f1.hash, 'E-4 改描述 ⇒ 哈希变');
    const f4 = fingerprintTools({ ...t1, bash: { ...t1.bash, parameters: { type: 'object', properties: { command: { type: 'string' }, timeout: { type: 'number' } } } } });
    ok(f4.hash !== f1.hash, 'E-5 改参数 schema ⇒ 哈希变');
    const f5 = fingerprintTools({ ...t1, extra: { description: 'x', parameters: null } });
    ok(f5.hash !== f1.hash && f5.count === 3, 'E-6 增工具 ⇒ 哈希变 count+1');
    const empty = fingerprintTools(null);
    ok(JSON.stringify([empty.count, empty.chars]) === JSON.stringify([0, 0]), 'E-7 null/空输入 ⇒ 0/0 不抛');
    ok(empty.hash.length === 64, 'E-8 空输入仍为 64 位 sha256');
  }

  console.log(`\n[rr_zx_20261219_3_s2] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
