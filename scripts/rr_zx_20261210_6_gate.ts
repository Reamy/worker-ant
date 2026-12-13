/**
 * zx_20261210_6 复跑 —— 「一致 · 可进」reasoning 回填一致性闸门。
 *
 * 真标本：任务 b25f02bb 2026-12-10 修后复跑，`deepseek-flash` thinking 模式仍回
 *   `400 The reasoning_content ... must be passed back`。探针实证：
 *   bt=0（不回填）恒成功；bt=1 且「回合数 ≠ assistant 消息数」（**部分回填**）恒 400。
 *
 * 判据（真源直 import `backfillReasoningContent`，无网络）：
 *   G-1 混合/续跑（回合数 ≠ assistant 数）⇒ 一条都不改、返回 false（不制造部分 round-trip）；
 *   G-2 纯单模（回合数 == assistant 数）⇒ 按序完整回填（保留对真·reasoning 模型的支持）；
 *   G-3 复刻 b25f02bb 400 前形状（19 条 assistant + 1 回合）⇒ 0 条被写；
 *   G-4 接线在册（源码含闸门条件）。
 *
 * 纪律（承 auto-memory）：
 *   G-6 无轮次字面量（轮次由 `path.basename(__filename)` 派生，只做方向性比较）；
 *   ⚠ 判据文案不得含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines, buildNotOlderThan } from './lib/rr-pins.js';
import { backfillReasoningContent } from '../apps/worker-ant-desktop/src/main/core/ai-reasoning.js';

let pass = 0; let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const SELF_ROUND = /^(zx_\d{8}(?:_\d+)?)/.exec(path.basename(__filename).replace(/^rr_/, '').replace(/\.ts$/, ''))?.[1] ?? '';
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string) => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

async function main(): Promise<void> {
  console.log(`\n【K】构建钉（${SELF_ROUND}）`);
  checkBuildPins(ok, { distDir: path.join(A, 'dist') });
  const src = fs.readFileSync(path.join(root, `${A}/src/main/core/agent-executor.ts`), 'utf-8');
  const tag = /build:\s*'(zx_[0-9_]+)'/.exec(stripKeepingLines(src).join('\n'))?.[1] ?? '';
  ok(!!tag && buildNotOlderThan(tag, SELF_ROUND), '当前 build 快照不早于本脚本轮次（方向性比较）', `${tag} vs ${SELF_ROUND}`);

  console.log('\n【G-1】混合/续跑（回合数 ≠ assistant 数）⇒ 一条都不补');
  {
    const body = {
      messages: [
        { role: 'system', content: 'S' },
        { role: 'user', content: 'U' },
        { role: 'assistant', content: 'old1' },
        { role: 'tool', content: 'r1' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'a' }] },
        { role: 'tool', content: 'r2' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'b' }] },
      ],
    } as { messages: Array<Record<string, unknown>> };
    const changed = backfillReasoningContent(body, [{ text: '', reasoning: 'NEW' }]);
    ok(changed === false, 'G-1a ★回合 1 ≠ assistant 4 ⇒ 返回 false（不改）');
    const anyRc = body.messages.some((m) => m.reasoning_content !== undefined);
    ok(!anyRc, 'G-1b ★任何 assistant 都未被写入（杜绝部分 round-trip）');
  }

  console.log('\n【G-2】纯单模（回合数 == assistant 数）⇒ 完整按序回填');
  {
    const b = {
      messages: [
        { role: 'user', content: 'U' },
        { role: 'assistant', content: 'A1', tool_calls: [{ id: 't' }] },
        { role: 'tool', content: 'R1' },
        { role: 'assistant', content: 'A2' },
      ],
    } as { messages: Array<Record<string, unknown>> };
    const changed = backfillReasoningContent(b, [{ text: 'A1', reasoning: 'T1' }, { text: 'A2', reasoning: 'T2' }]);
    ok(changed === true, 'G-2a 相等 ⇒ 回填命中');
    eq(b.messages[1]!.reasoning_content, 'T1', 'G-2b 第 1 回合落第 1 条 assistant');
    eq(b.messages[3]!.reasoning_content, 'T2', 'G-2c 第 2 回合落第 2 条 assistant');
  }

  console.log('\n【G-3】复刻 b25f02bb 400 前形状：19 条 assistant + 1 回合 ⇒ 0 条被写');
  {
    const msgs: Array<Record<string, unknown>> = [{ role: 'system', content: 'S' }];
    for (let i = 0; i < 19; i++) msgs.push({ role: 'assistant', content: '', tool_calls: [{ id: `t${i}` }] });
    backfillReasoningContent({ messages: msgs }, [{ text: '', reasoning: 'R' }]);
    const written = msgs.filter((m) => m.reasoning_content !== undefined).length;
    eq(written, 0, 'G-3a ★19 条 assistant + 1 回合 ⇒ 0 条被写（正是曾触发 400 的"部分回填"形状）');
  }

  console.log('\n【G-4】接线在册');
  {
    const reasoning = CODE(`${A}/src/main/core/ai-reasoning.ts`);
    ok(/if \(turns\.length !== asst\.length\) return false/.test(reasoning),
      'G-4a 一致性闸门在册（回合数≠assistant 数 ⇒ 不回填）');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e: unknown) => { console.error(e); process.exit(1); });
