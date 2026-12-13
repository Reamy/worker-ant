/**
 * zx_20261210_7 复跑 —— 「身份 · 根治」reasoning 身份回填（根治 zx_20261209_1 S4 回归）。
 *
 * 真标本：任务 b25f02bb 在 _6 真机仍 400——请求里 asst=3（pro 消息夹 flash 消息）但 pro 仅 2 回合，
 *   位置回填错位 ⇒ deepseek thinking 端点 `400 reasoning_content must be passed back`。
 *
 * 判据（真源直 import `backfillReasoningContent`，无网络）：
 *   I-1 身份模式·交错安全：回合带 tool_call id 键；请求里 pro 消息夹在 flash 消息之间 ⇒
 *       **pro 消息精确拿到自己的 reasoning，flash 消息（无键）一条都不动**；
 *   I-2 顺序无关：把 pro 消息放到序列前/后，都按 id 命中（不依赖位置）；
 *   I-3 正文哈希兜底：无 tool_call、有正文的回合按正文哈希命中；
 *   I-4 错误键不误伤：键对不上 ⇒ 不贴（返回 false，零改动）；
 *   I-5 兼容：回合无 key ⇒ 退回位置语义（条数相等按序补 / 不等不补）；
 *   I-6 接线在册（源码含身份匹配与 tool_call id 捕获）。
 *
 * 纪律：G-6 无轮次字面量（轮次由文件名派生）；判据文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines, buildNotOlderThan } from './lib/rr-pins.js';
import { backfillReasoningContent, reasoningKeyOfMessage } from '../apps/worker-ant-desktop/src/main/core/ai-reasoning.js';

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

type Msg = Record<string, unknown>;
const asstWithId = (ids: string[], extra: Msg = {}): Msg => ({ role: 'assistant', content: '', tool_calls: ids.map((id) => ({ id })), ...extra });

async function main(): Promise<void> {
  console.log(`\n【K】构建钉（${SELF_ROUND}）`);
  checkBuildPins(ok, { distDir: path.join(A, 'dist') });
  const src = fs.readFileSync(path.join(root, `${A}/src/main/core/agent-executor.ts`), 'utf-8');
  const tag = /build:\s*'(zx_[0-9_]+)'/.exec(stripKeepingLines(src).join('\n'))?.[1] ?? '';
  ok(!!tag && buildNotOlderThan(tag, SELF_ROUND), '当前 build 快照不早于本脚本轮次', `${tag} vs ${SELF_ROUND}`);

  console.log('\n【I-1】身份模式·交错安全：pro 消息夹在 flash 消息之间也精确回填');
  {
    // 顺序：flash(A) → pro(P) → flash(B)。回合只有 pro 的 P（带键 tc:p1）。
    const body = { messages: [
      { role: 'user', content: 'U' },
      asstWithId(['a1']),           // flash 产出，无 reasoning、无对应回合
      { role: 'tool', content: 'ra', tool_call_id: 'a1' },
      asstWithId(['p1']),           // pro 产出，应对应回合 P
      { role: 'tool', content: 'rp', tool_call_id: 'p1' },
      asstWithId(['b1']),           // flash 产出
      { role: 'tool', content: 'rb', tool_call_id: 'b1' },
    ] } as { messages: Msg[] };
    const changed = backfillReasoningContent(body, [{ text: '', reasoning: 'PRO_REASON', key: 'tc:p1' }]);
    ok(changed === true, 'I-1a 身份回填命中');
    eq(body.messages[3]!.reasoning_content, 'PRO_REASON', 'I-1b ★pro 消息（id p1）拿到自己的 reasoning');
    eq(body.messages[1]!.reasoning_content, undefined, 'I-1c flash 消息 a1 不被写（无键/无回合）');
    eq(body.messages[5]!.reasoning_content, undefined, 'I-1d flash 消息 b1 不被写');
  }

  console.log('\n【I-2】顺序无关：pro 消息放最前/最后都按 id 命中');
  {
    const body = { messages: [
      { role: 'user', content: 'U' },
      asstWithId(['p9']),           // pro 放最前
      { role: 'tool', content: 'r', tool_call_id: 'p9' },
      asstWithId(['f9']),           // flash 在后
    ] } as { messages: Msg[] };
    backfillReasoningContent(body, [{ text: '', reasoning: 'R9', key: 'tc:p9' }]);
    eq(body.messages[1]!.reasoning_content, 'R9', 'I-2a 最前位置的 pro 消息按 id 命中');
    eq(body.messages[3]!.reasoning_content, undefined, 'I-2b 后面的 flash 消息不动');
  }

  console.log('\n【I-3】正文哈希兜底：无 tool_call 的纯文本回合按 txt 键命中');
  {
    const textAsst: Msg = { role: 'assistant', content: '思考后的一段正文' };
    const key = reasoningKeyOfMessage(textAsst); // 与捕获侧同源（txt:sha8(正文)）
    ok(key.startsWith('txt:'), 'I-3a 纯文本消息的身份键是 txt: 前缀', key);
    const body = { messages: [
      { role: 'user', content: 'U' },
      textAsst,
    ] } as { messages: Msg[] };
    const changed = backfillReasoningContent(body, [{ text: '', reasoning: 'TXT_REASON', key }]);
    ok(changed === true, 'I-3b 正文哈希键命中回填');
    eq(textAsst.reasoning_content, 'TXT_REASON', 'I-3c 纯文本 assistant 拿到 reasoning');
  }

  console.log('\n【I-4】错误键不误伤：回合键与任何消息都不匹配 ⇒ 零改动');
  {
    const body = { messages: [ asstWithId(['x1']), asstWithId(['x2']) ] } as { messages: Msg[] };
    const changed = backfillReasoningContent(body, [{ text: '', reasoning: 'R', key: 'tc:zzz' }]);
    ok(changed === false, 'I-4a 不匹配 ⇒ 返回 false');
    ok(body.messages.every((m) => m.reasoning_content === undefined), 'I-4b 零改动');
  }

  console.log('\n【I-5】兼容：无 key ⇒ 退回位置语义');
  {
    const bEqual = { messages: [ asstWithId(['t1']), asstWithId(['t2']) ] } as { messages: Msg[] };
    const c1 = backfillReasoningContent(bEqual, [{ text: '', reasoning: 'T1' }, { text: '', reasoning: 'T2' }]);
    ok(c1 === true, 'I-5a 相等 ⇒ 按序补');
    eq([bEqual.messages[0]!.reasoning_content, bEqual.messages[1]!.reasoning_content], ['T1', 'T2'], 'I-5b 位置 T1/T2');

    const bUnequal = { messages: [ asstWithId(['t1']), asstWithId(['t2']), asstWithId(['t3']) ] } as { messages: Msg[] };
    const c2 = backfillReasoningContent(bUnequal, [{ text: '', reasoning: 'T1' }]);
    ok(c2 === false, 'I-5c 条数不等（无 key）⇒ 不补');
    ok(bUnequal.messages.every((m) => m.reasoning_content === undefined), 'I-5d 零改动');
  }

  console.log('\n【I-6】接线在册');
  {
    const r = CODE(`${A}/src/main/core/ai-reasoning.ts`);
    ok(/function reasoningKeyOfMessage/.test(r) && /'tc:' \+ \[\.\.\.new Set\(ids\)\]\.sort\(\)\.join\(','\)/.test(r),
      'I-6a 身份键函数在册（tc: 前缀 + 排序去重）');
    ok(/turnToolIds/.test(r) && /turns\.push\(\{ text: turnText, reasoning: turnReasoning, \.\.\.\(key \? \{ key \} : \{\}\) \}\)/.test(r),
      'I-6b 捕获侧已把 tool_call id → 键随回合入账');
    ok(/if \(turns\.every\(\(t\) => typeof t\.key === 'string' && t\.key\.length > 0\)\)/.test(r),
      'I-6c 回填侧身份模式分支在册');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e: unknown) => { console.error(e); process.exit(1); });
