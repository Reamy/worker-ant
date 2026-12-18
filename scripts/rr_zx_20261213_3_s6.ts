/**
 * zx_20261213_3 S6 受控复跑：「上下文少重复提交」——不变件 / 可变件分别计量 + 压缩前置。
 *
 * 覆盖方案 S6（`plans/improve/zx_20261213_3.md`）的四条机检判据：
 *   ① 不变件 / 可变件分别计量：装配时能报出各自估算 token；
 *   ② 压缩前置生效：装配阶段即裁剪不变件，**无需等超预算**；
 *   ③ 语义不丢：只删不编（删掉的段落必能在更早位置逐字找到，输出不含任何新字）；
 *   ④ 水位与压缩口径同真源（与 S5 同尺：`contentChars` → `estimateTokensFromChars`）。
 *
 * 断言两类：
 *   ① 行为断言**动态 import 真实现**（`splitContextParts` / `compactUnchangedParts` /
 *      `planSystemContextCompaction` 直调），不另写等价逻辑；
 *   ② 静态断言一律 `stripComments` 后再比对（防注释关键词假阳性），并断言**接线顺序**
 *      （先压不变件，再走 64K 总闸）与**单一调用点**（防长出第二份实现）。
 *
 * ⚠ 本文件不打开任何真库、不改生产字符串，只读源码。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  splitContextParts,
  compactUnchangedParts,
  planSystemContextCompaction,
  contentChars,
  UNCHANGED_PARTS_BUDGET_TOKENS,
} from '../apps/worker-ant-desktop/src/main/core/context-compaction.js';
import { estimateTokensFromChars } from '../apps/worker-ant-desktop/src/main/core/token-estimate.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXEC = path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/agent-executor.ts');
const CCTX = path.join(ROOT, 'apps/worker-ant-desktop/src/main/core/context-compaction.ts');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
}

/** 去注释（保持行结构），供静态断言用——避免"注释里写了关键字"造成假阳性。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/(^|[^:])\/\/.*$/, '$1'))
    .join('\n');
}

const read = (p: string): string => fs.readFileSync(p, 'utf-8');

type Msg = { role: string; content: unknown };

/** 夹具：稳定前缀（不变件）2 条 + 可变件 3 条。 */
function fixture(): { messages: Msg[]; stablePrefixEnd: number } {
  const sysPrompt = `## 核心规则\n${'规则一：先理解任务再动手。'.repeat(6)}\n\n## 工具纪律\n${'工具调用后须分析结果。'.repeat(6)}`;
  const projectBrief = `## 项目须知\n${'本项目为多智能体任务执行平台。'.repeat(6)}\n\n## 沙箱\n${'工作区模式，禁止破坏性命令。'.repeat(6)}`;
  const messages: Msg[] = [
    { role: 'system', content: sysPrompt },
    { role: 'system', content: projectBrief },
    { role: 'user', content: '任务：帮我把 README 补一段安装说明。' },
    { role: 'assistant', content: '好的，我先读 README。' },
    { role: 'tool', content: 'README.md 共 300 行……' },
  ];
  return { messages, stablePrefixEnd: 2 };
}

function main(): void {
  console.log('\n=== S6 · 不变件 / 可变件分别计量（真实现直调）===');
  {
    const { messages, stablePrefixEnd } = fixture();
    const split = splitContextParts(messages, stablePrefixEnd);
    ok(split.unchangedTokens > 0, 'A1 装配时能报出**不变件**估算 token', `unchangedTokens=${split.unchangedTokens}`);
    ok(split.variableTokens > 0, 'A2 装配时能报出**可变件**估算 token', `variableTokens=${split.variableTokens}`);
    ok(split.unchangedMessages === 2 && split.variableMessages === 3, 'A3 条数分账（前缀 2 / 其余 3）',
      `${split.unchangedMessages}/${split.variableMessages}`);

    // 同真源：字符先分再折算 ⇒ 分组字符之和 = 总字符；totalTokens = 水位 approxTokens（同一函数、同一个值）。
    const totalChars = messages.reduce((a, m) => a + contentChars(m.content), 0);
    ok(split.unchangedChars + split.variableChars === totalChars, 'A4 字符分账严格闭合（Σ 分组 = 总字符）',
      `${split.unchangedChars}+${split.variableChars}=${totalChars}`);
    ok(split.totalTokens === estimateTokensFromChars(totalChars),
      'A5 totalTokens === 水位 approxTokens 的口径（estimateTokensFromChars(Σ contentChars)，与 S5 同真源）',
      `${split.totalTokens} === ${estimateTokensFromChars(totalChars)}`);
    ok(Math.abs(split.unchangedTokens + split.variableTokens - split.totalTokens) <= 1,
      'A6 两个分项之和与总量至多差 1（ceil 分度所致，如实标注而非假装相等）',
      `${split.unchangedTokens}+${split.variableTokens} vs ${split.totalTokens}`);

    const zero = splitContextParts(messages, 0);
    ok(zero.unchangedTokens === 0 && zero.unchangedMessages === 0, 'A7 边界：stablePrefixEnd=0 ⇒ 全部算可变件');
    const all = splitContextParts(messages, messages.length);
    ok(all.variableTokens === 0 && all.variableMessages === 0, 'A8 边界：stablePrefixEnd=len ⇒ 全部算不变件');

    ok(splitContextParts(messages, stablePrefixEnd, 10).unchangedOverBudget === true,
      'A9 不变件超出**自己的**预算时如实标记 overBudget（与 64K 总预算无关）');
    ok(splitContextParts(messages, stablePrefixEnd, 10_000_000).unchangedOverBudget === false,
      'A10 反证：预算足够大 ⇒ 不谎报超预算');
    ok(UNCHANGED_PARTS_BUDGET_TOKENS > 0 && UNCHANGED_PARTS_BUDGET_TOKENS === 16_000,
      'A11 不变件预算是一处常量（UNCHANGED_PARTS_BUDGET_TOKENS=16000），不是散落的魔数');
  }

  console.log('\n=== S6 · 压缩前置：装配即裁剪，无需等超预算 ===');
  {
    // 夹具：总 token 远低于 64K 总预算，但稳定前缀里有一段**逐字重复**的长段落。
    const dup = '纪律：不变件只压不改语义——删掉的每一段都还能在更早位置逐字找到，不得摘要、不得改写。'.repeat(3);
    const head = '## 系统提示\n你要高效、准确、可核验地完成任务；先理解任务，再制定计划，最后逐步执行。\n'.repeat(2);
    const messages: Msg[] = [
      { role: 'system', content: `${head}\n\n${dup}` },
      { role: 'system', content: `## 项目须知\n本项目是自托管多智能体平台。\n\n${dup}` },
      { role: 'user', content: '任务：把 diff 复核一遍。' },
    ];
    const stablePrefixEnd = 2;
    const before = splitContextParts(messages, stablePrefixEnd);
    const trimmed = compactUnchangedParts(messages, { stablePrefixEnd });

    ok(before.totalTokens < 64_000, 'B0 前置条件：总 token 远低于 64K 总预算（故总预算闸不会触发）',
      `totalTokens=${before.totalTokens}`);
    // 反证：同夹具走既有 64K 总闸——不超预算 ⇒ 一条都不删（"等超预算"确实等不到）。
    const gate = planSystemContextCompaction(messages, { budgetTokens: 64_000, optionalStart: 2, optionalEnd: 2 });
    ok(gate.removed === 0, 'B1 反证：既有 planSystemContextCompaction 在未超预算时 removed=0（等不到它来压）');
    ok(trimmed.savedTokens > 0 && trimmed.dedupedChars > 0,
      'B2 压缩前置生效：装配阶段即裁掉重复段落（无需等超预算）',
      `savedTokens=${trimmed.savedTokens}, dedupedChars=${trimmed.dedupedChars}`);
    const after = splitContextParts(trimmed.messages, trimmed.stablePrefixEnd);
    ok(after.unchangedTokens < before.unchangedTokens, 'B3 裁剪后不变件 token 确实下降',
      `${before.unchangedTokens} → ${after.unchangedTokens}`);

    // 只压不变件：可变件逐字不动。
    ok(JSON.stringify(trimmed.messages[trimmed.messages.length - 1]) === JSON.stringify(messages[messages.length - 1]),
      'B4 可变件一个字都不动（历史/user 原样返回）');

    // 整条重复 ⇒ 移除消息，并让 stablePrefixEnd 前移。
    const wholeDup: Msg[] = [
      { role: 'system', content: dup },
      { role: 'system', content: dup },
      { role: 'user', content: '任务：核对。' },
    ];
    const w = compactUnchangedParts(wholeDup, { stablePrefixEnd: 2 });
    ok(w.removedMessages === 1 && w.stablePrefixEnd === 1 && w.messages.length === 2,
      'B5 整条都是已有段落 ⇒ 移除该消息且 stablePrefixEnd 同步前移（历史区间下标不漂移）',
      `removed=${w.removedMessages}, prefixEnd=${w.stablePrefixEnd}`);

    // 空白折叠：只改排版，不改文字。
    const messy: Msg[] = [{ role: 'system', content: '## 标题   \n\n\n\n正文一行\t\n' }, { role: 'user', content: 'go' }];
    const m = compactUnchangedParts(messy, { stablePrefixEnd: 1 });
    const squash = (s: string): string => s.replace(/\s+/g, '');
    ok(m.foldedChars > 0 && squash(String(m.messages[0]!.content)) === squash('## 标题   正文一行'),
      'B6 空白折叠只压排版（行尾空白/连续空行），文字一字不少', `foldedChars=${m.foldedChars}`);
  }

  console.log('\n=== S6 · 语义不丢（只删不编）===');
  {
    const dup = '同一条规则：压缩只删不编，不改语义，不得把用户的裁定静默改回旧题面。'.repeat(5);
    const uniqA = '甲段：每步重发的静态块视作独立浪费源去压。';
    const uniqB = '乙段：可变件仍走既有 LLM 摘要与总预算闸。';
    const messages: Msg[] = [
      { role: 'system', content: `${uniqA}\n\n${dup}` },
      { role: 'system', content: `${dup}\n\n${uniqB}` },
      { role: 'user', content: '任务：复核。' },
    ];
    const out = compactUnchangedParts(messages, { stablePrefixEnd: 2 });
    const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();
    const inText = norm(messages.map((x) => String(x.content)).join('\n'));
    const outBlocks = out.messages
      .filter((x) => x.role === 'system')
      .flatMap((x) => String(x.content).split(/\n{2,}/))
      .map(norm)
      .filter(Boolean);
    ok(outBlocks.every((b) => inText.includes(b)), 'C1 **只删不编**：输出里的每一段都能在输入里逐字（归一化后）找到',
      `blocks=${outBlocks.length}`);
    const outText = norm(out.messages.map((x) => String(x.content)).join('\n'));
    ok(outText.includes(norm(dup)), 'C2 被去重的那段，原文仍留在**更早**的位置（不是删掉就没了）');
    ok(outText.includes(norm(uniqA)) && outText.includes(norm(uniqB)), 'C3 两段独有内容都还在（没有连带误删）');
    ok(out.savedTokens > 0 && splitContextParts(out.messages, out.stablePrefixEnd).unchangedTokens < splitContextParts(messages, 2).unchangedTokens,
      'C4 省下的 token 是真省（不是把字挪了个地方）');
    const ccSrc = stripComments(read(CCTX));
    ok(!/generateText|summary|摘要/.test(ccSrc.slice(ccSrc.indexOf('compactUnchangedParts'))),
      'C5 裁剪路径**不调用**任何摘要/改写（只删不编在实现上也成立）');
  }

  console.log('\n=== S6 · 接线、顺序与同真源（生产源码）===');
  {
    const exec = stripComments(read(EXEC));
    ok(exec.includes("from './context-compaction.js'") && exec.includes('compactUnchangedParts')
      && exec.includes('splitContextParts'), 'D1 执行体**真引入**两个新函数（不是只导出不用）');
    const callTrim = exec.indexOf('compactUnchangedParts(messages, { stablePrefixEnd: prefixEnd })');
    const callGate = exec.indexOf('planSystemContextCompaction(messages,');
    ok(callTrim >= 0 && callGate > callTrim,
      'D2 **顺序正确**：先压不变件（装配阶段），再走 64K 总预算闸',
      `trim@${callTrim} < gate@${callGate}`);
    ok(exec.split('compactUnchangedParts(').length - 1 === 1,
      'D3 不变件裁剪只有一个调用点（没有第二份实现/第二次重压）');
    const wmAt = exec.indexOf('context_watermark =');
    const splitAt = exec.indexOf('splitContextParts(messages, prefixEnd)');
    ok(splitAt > 0 && exec.indexOf('partsSplit', wmAt) > wmAt,
      'D4 分账结果落进 `context_watermark.partsSplit`（首屏/水位读得到，与 S5 同一条落库路径）');
    ok(exec.includes('const approxTokens = estimateTokensFromChars(ctxAssembledChars)')
      && exec.includes('const partsSplit = splitContextParts(messages, prefixEnd)'),
      'D5 水位 approTokens 与 partsSplit 同处、同源（一个数只有一个值）');
    const cctxSrc = stripComments(read(CCTX));
    ok(!/Math\.ceil\([^)]*\/\s*4\s*\)/.test(cctxSrc) && !/\/\s*4\b/.test(cctxSrc.replace(TOKEN_CHARS_REF, '')),
      'D6 估法不用第二套分度（字÷4 只在 token-estimate.ts）');
    ok(cctxSrc.includes('export function planSummaryChunks') && cctxSrc.includes('export function buildRuleDigest')
      && cctxSrc.includes('export function mergeCompactionSummaries') && cctxSrc.includes('export function planSystemContextCompaction')
      && cctxSrc.includes('export function truncateHistoryTail'),
      'D7 既有压缩语义仍在（为压不变件没有拆掉旧的五件真源）');
    const lines = read(EXEC).split('\n').length;
    ok(lines < 4000, 'D8 执行体行数额度（R-75a 棘轮 < 4000）未被本轮撑破', `lines=${lines}`);
  }

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

/** D6 用：允许出现的合法分度引用（常量名），避免把 `TOKEN_CHARS_PER_UNIT` 误判成手写 ÷4。 */
const TOKEN_CHARS_REF = /TOKEN_CHARS_PER_UNIT/g;

main();
