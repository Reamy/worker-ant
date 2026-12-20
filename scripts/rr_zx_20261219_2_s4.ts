/**
 * zx_20261219_2 S4 受控复跑 —— 步级上下文来源账（把 prompt 按来源说清）。
 *
 * 判据（忠实于方案 zx_20261219_2 §S4）：
 *   A 纯函数 summarizeStepMessages：
 *      - stablePrefixEnd 前 system 记 systemPrefix、其后记 systemDynamic；
 *      - user / assistantText / assistantToolArgs（tool-call args JSON 长度）/ 工具结果按工具分桶
 *        （evidence=read_file·read_document / shell / search / write / other）严格相等；
 *      - toolCalls / evidenceCalls 计数正确；topTools 按字符降序、同字数按名码点序；
 *      - 坏 part/未知角色归 other 不抛；空输入全 0；tokens 走 token-estimate（char÷4 向上取整）。
 *   B 记账 recordStepAttribution / summarizeStepAttribution：
 *      - 无 injection_bill ⇒ false 且不改 context（反证保留）；
 *      - 有账单 ⇒ 行数 0→1、sources 落库可读回；不传 sources ⇒ 旧行形状无 sources 键；
 *      - 汇总 firstSources/peakSources 取首行/峰值步；旧行（无 sources）⇒ 不出现这两个键。
 *   C 静态接线：run-stream-sdk 在 runStep 调 summarizeStepMessages 并挂 __ctxSnapshot；
 *      exec-step 把 event.__ctxSnapshot 作为 sources 传入 recordStepAttribution；
 *      agent-executor 调用 runSteppedBranch 时带 stablePrefixEnd: prefixEnd。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟 / 网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { summarizeStepMessages, STEP_CONTEXT_BUCKETS } from '../apps/worker-ant-desktop/src/main/core/step-context-ledger.js';
import {
  buildStepAttributionRow,
  recordStepAttribution,
  readStepAttribution,
  summarizeStepAttribution,
} from '../apps/worker-ant-desktop/src/main/core/injection-bill.js';
import { estimateTokensFromChars } from '../apps/worker-ant-desktop/src/main/core/token-estimate.js';

let pass = 0;
let fail = 0;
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

type AnyDb = import('better-sqlite3').Database;
function mkDb(ctx: Record<string, unknown>): AnyDb {
  const d = new DatabaseSync(':memory:') as unknown as AnyDb;
  d.exec("CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}')");
  d.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t1', JSON.stringify(ctx));
  return d;
}

const sysA = '你现在是工蚁执行体。'.repeat(3);
const sysB = '稳定前缀第二段。'.repeat(2);
const dyn1 = '今天 2026-12-19。'.repeat(2);
const userMsg = '请修复这个 bug。';
const asstText = '我先读文件。';
const editArgs = { path: '/tmp/a.ts', old_string: 'x'.repeat(200), new_string: 'y'.repeat(300) };
const readArgs = { path: '/tmp/a.ts' };
const readOut = 'L'.repeat(1200);
const docOut = 'D'.repeat(800);
const bashOut = 'B'.repeat(500);
const searchOut = 'S'.repeat(400);
const writeOut = 'W'.repeat(600);
const unknownOut = 'U'.repeat(100);

const MESSAGES: unknown[] = [
  { role: 'system', content: sysA },
  { role: 'system', content: sysB },
  { role: 'system', content: dyn1 },
  { role: 'user', content: userMsg },
  {
    role: 'assistant',
    content: [
      { type: 'text', text: asstText },
      { type: 'tool-call', toolCallId: 'c1', toolName: 'edit_file', args: editArgs },
      { type: 'tool-call', toolCallId: 'c2', toolName: 'read_file', args: readArgs },
    ],
  },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c2', toolName: 'read_file', result: readOut }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c3', toolName: 'read_document', result: docOut }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c4', toolName: 'bash', result: bashOut }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c5', toolName: 'search_content', result: searchOut }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c6', toolName: 'write_file', result: writeOut }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c7', toolName: 'some_other_tool', result: unknownOut }] },
  { role: 'weird-role', content: 'Z'.repeat(7) },
];

async function main(): Promise<void> {
  console.log('\n【A】summarizeStepMessages 分桶账');
  const sum = summarizeStepMessages(MESSAGES, { stablePrefixEnd: 2 });
  eq(sum.chars.systemPrefix, sysA.length + sysB.length, 'A-1 systemPrefix = 稳定前缀两段之和');
  eq(sum.chars.systemDynamic, dyn1.length, 'A-2 systemDynamic = 动态 system');
  eq(sum.chars.user, userMsg.length, 'A-3 user 字符');
  eq(sum.chars.assistantText, asstText.length, 'A-4 assistantText 字符');
  eq(sum.chars.assistantToolArgs, JSON.stringify(editArgs).length + JSON.stringify(readArgs).length, 'A-5 assistantToolArgs = 两个 tool-call args JSON 长度');
  eq(sum.chars.toolEvidence, readOut.length + docOut.length, 'A-6 toolEvidence = read_file + read_document');
  eq(sum.chars.toolShell, bashOut.length, 'A-7 toolShell = bash');
  eq(sum.chars.toolSearch, searchOut.length, 'A-8 toolSearch = search_content');
  eq(sum.chars.toolWrite, writeOut.length, 'A-9 toolWrite = write_file');
  eq(sum.chars.toolOther, unknownOut.length, 'A-10 toolOther = 未知工具结果');
  eq(sum.chars.other, 7, 'A-11 未知角色内容归 other（不丢字）');
  eq(sum.toolCalls, 2, 'A-12 toolCalls=2');
  eq(sum.evidenceCalls, 1, 'A-13 evidenceCalls=1（仅 read_file tool-call）');
  const expectedTotal = STEP_CONTEXT_BUCKETS.reduce((n, b) => n + sum.chars[b], 0);
  eq(sum.totalChars, expectedTotal, 'A-14 totalChars = 各桶之和');
  for (const b of STEP_CONTEXT_BUCKETS) {
    if (sum.tokens[b] !== estimateTokensFromChars(sum.chars[b])) { ok(false, `A-15 tokens 同尺失败 ${b}`); break; }
  }
  ok(true, 'A-15 每桶 tokens 走 estimateTokensFromChars（char÷4 向上取整）');
  eq(sum.tokens.toolEvidence, estimateTokensFromChars(readOut.length + docOut.length), 'A-16 证据桶 token 与公式一致');
  ok(sum.topTools.length > 0 && sum.topTools[0]?.tool === 'read_file', 'A-17 topTools 首位为 read_file（结果+参数最大）', JSON.stringify(sum.topTools));
  ok(sum.topTools.length <= 5, 'A-18 topTools 至多 5 项');
  for (let i = 1; i < sum.topTools.length; i++) {
    ok(sum.topTools[i - 1]!.chars >= sum.topTools[i]!.chars, `A-19 topTools 降序 #${i}`);
  }

  const noBoundary = summarizeStepMessages(MESSAGES);
  eq(noBoundary.chars.systemPrefix, 0, 'A-20 缺 stablePrefixEnd ⇒ systemPrefix=0');
  eq(noBoundary.chars.systemDynamic, sysA.length + sysB.length + dyn1.length, 'A-21 缺 stablePrefixEnd ⇒ system 全记 dynamic');
  const empty = summarizeStepMessages([]);
  eq(empty.totalChars, 0, 'A-22 空输入 totalChars=0');
  eq(empty.totalTokens, 0, 'A-23 空输入 totalTokens=0');
  const bad = summarizeStepMessages([null, { role: 'assistant', content: [null, { type: 'tool-call', toolName: 'read_file' }] }, 'x']);
  ok(bad.totalChars >= 0 && bad.toolCalls === 1 && bad.evidenceCalls === 1, 'A-24 坏形状不抛且可计数（args 缺省按 {} 记）');
  const legacyShape = summarizeStepMessages([{ role: 'tool', content: 'raw-string-result' }]);
  eq(legacyShape.chars.toolOther, 'raw-string-result'.length, 'A-25 字符串形 tool 结果归 toolOther（不猜工具名）');

  console.log('\n【B】记账 recordStepAttribution / summarizeStepAttribution');
  {
    const db = mkDb({});
    eq(recordStepAttribution({ db, taskId: 't1', step: 1, promptTokens: 100, sources: sum }), false, 'B-1 无 injection_bill ⇒ false（不造账）');
    const raw = JSON.parse((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string }).context_json);
    eq(JSON.stringify(raw), '{}', 'B-2 无账单时 context_json 逐字未改');
  }
  {
    const db = mkDb({ injection_bill: { taskId: 't1', slots: [], dropped: [] }, context_watermark: { token_breakdown: { chars: { system: 100, memory: 20, knowledge: 0, history: 10, user: 5, tools: 200, output: 0 } } } });
    eq(recordStepAttribution({ db, taskId: 't1', step: 1, promptTokens: 300, sources: sum, at: '2026-12-19T00:00:00.000Z' }), true, 'B-3 有账单写入成功');
    const rows = readStepAttribution((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string }).context_json);
    eq(rows.length, 1, 'B-4 行数 0→1');
    eq(rows[0]?.sources?.chars.toolEvidence, sum.chars.toolEvidence, 'B-5 sources 落库可读回');
    eq(rows[0]?.sources?.toolCalls, 2, 'B-6 sources.toolCalls 保留');
    eq(recordStepAttribution({ db, taskId: 't1', step: 2, promptTokens: 800, sources: sum, at: '2026-12-19T00:00:01.000Z' }), true, 'B-7 第二行写入');
    eq(recordStepAttribution({ db, taskId: 't1', step: 3, promptTokens: 200, at: '2026-12-19T00:00:02.000Z' }), true, 'B-8 无 sources 行写入（旧形状）');
    const rows2 = readStepAttribution((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string }).context_json);
    eq(rows2.length, 3, 'B-9 行数 1→3');
    ok(!('sources' in (rows2[2] ?? {})), 'B-10 未传 sources 的行不含 sources 键（旧形状）');
    const s = summarizeStepAttribution(rows2);
    ok(!!s && s.steps === 3 && s.peakPromptTokens === 800, 'B-11 汇总 steps/peak');
    eq(s?.firstSources?.chars.toolEvidence, sum.chars.toolEvidence, 'B-12 firstSources 取首个带 sources 的行');
    eq(s?.peakSources?.chars.toolEvidence, sum.chars.toolEvidence, 'B-13 peakSources 取峰值步的 sources');
    const oldRows = [{ step: 1, promptTokens: 100, chars: {}, tokens: {}, share: {}, fold: {}, foldTotal: {}, at: '' }];
    const sOld = summarizeStepAttribution(oldRows);
    ok(!!sOld && !('firstSources' in sOld) && !('peakSources' in sOld), 'B-14 旧行（无 sources）⇒ 汇总不出现 firstSources/peakSources');
    const builtNoSrc = buildStepAttributionRow({ step: 1, promptTokens: 10, at: 'x' });
    ok(!('sources' in builtNoSrc), 'B-15 buildStepAttributionRow 无 sources 不写该键');
  }

  console.log('\n【C】静态接线');
  const sdk = strip(read('apps/worker-ant-desktop/src/main/core/run-stream-sdk.ts'));
  ok(sdk.includes('summarizeStepMessages(messages, { stablePrefixEnd: input.stablePrefixEnd })'), 'C-1 run-stream-sdk 在 runStep 按本步 messages 统计');
  ok(sdk.includes("__ctxSnapshot = ctxSnapshot") && sdk.includes('onStepFinish: finishWithSnapshot'), 'C-2 快照挂步事件并透传 onStepFinish');
  ok(sdk.includes('stablePrefixEnd: input.stablePrefixEnd'), 'C-3 runSteppedBranch 透传 stablePrefixEnd');
  const stepSrc = strip(read('apps/worker-ant-desktop/src/main/core/exec-step.ts'));
  ok(stepSrc.includes('__ctxSnapshot?: StepContextSummary') && stepSrc.includes('sources: event.__ctxSnapshot ?? null'), 'C-4 exec-step 把快照作为 sources 传入 recordStepAttribution');
  const execSrc = strip(read('apps/worker-ant-desktop/src/main/core/agent-executor.ts'));
  ok(execSrc.includes('messages, stablePrefixEnd: prefixEnd,'), 'C-5 agent-executor 给 runSteppedBranch 传稳定前缀边界');
  const billSrc = strip(read('apps/worker-ant-desktop/src/main/core/injection-bill.ts'));
  ok(billSrc.includes('inputs.sources') === false && billSrc.includes('sources: input.sources ?? null'), 'C-6 injection-bill 读 sources 入账');

  console.log(`\n[rr_zx_20261219_2_s4] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
