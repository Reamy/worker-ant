/**
 * zx_20261211_2 复跑 —— ② 窗口化旧历史压缩（温和窗口 keep+摘要+句柄）+ ④「暂停却显执行中」门控。
 *
 * 判据：
 *   F-1 ② 激折叠两只标本：旧 tool 消息（超 keep 窗口、≥minChars）折成「一行摘要+句柄」并可回取原文；
 *       最近 keep 条与小消息**原样不动**；mode='on' 时正文替换、原文入 store。
 *   F-2 mode='shadow' 不替换消息（只记账）。
 *   W-1 接线：run-stream-sdk 的 runSteppedBranch 用 `aggressive:true`。
 *   E-1 ④ 门控：TaskDetailPage 的 exec 执行态章在 `statusView.flags.isPaused` 时不渲染（避免暂停又显"执行中"）。
 *   K   构建钉。
 *
 * 纪律：G-6 无轮次字面量；判据文案不含失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines, buildNotOlderThan } from './lib/rr-pins.js';
import { compactRunHistory } from '../apps/worker-ant-desktop/src/main/core/run-compact.js';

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
const root = path.join(__dirname, '..');
const SELF_ROUND = /^(zx_\d{8}(?:_\d+)?)/.exec(path.basename(__filename).replace(/^rr_/, '').replace(/\.ts$/, ''))?.[1] ?? '';
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string) => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

const toolMsg = (id: string, n: number) => ({ role: 'tool', toolCallId: id, content: `结果 ${id}\n` + 'x'.repeat(n) });
type Msg = { role: string; toolCallId?: string; content: string };

async function main(): Promise<void> {
  console.log(`\n【K】构建钉（${SELF_ROUND}）`);
  checkBuildPins(ok, { distDir: path.join(A, 'dist') });
  const execSrc = fs.readFileSync(path.join(root, `${A}/src/main/core/agent-executor.ts`), 'utf-8');
  const tag = /build:\s*'(zx_[0-9_]+)'/.exec(stripKeepingLines(execSrc).join('\n'))?.[1] ?? '';
  ok(!!tag && buildNotOlderThan(tag, SELF_ROUND), 'build 不早于本脚本轮次', `${tag} vs ${SELF_ROUND}`);

  console.log('\n【F-1】② 激折叠：旧 tool 折摘要+句柄，最近 keep 与小消息不动');
  {
    const store = new Map<string, string>();
    const msgs: Msg[] = [];
    for (let i = 0; i < 8; i++) msgs.push(toolMsg(`t${i}`, 500)); // 8 条 ~500 字 tool
    msgs.push({ role: 'tool', toolCallId: 'tiny', content: 'x'.repeat(100) }); // 小消息（<minChars）
    const { messages, stats } = compactRunHistory(msgs as never, {
      mode: 'on', keepToolMessages: 2, minChars: 300, maxReplace: 100, aggressive: true,
      store: { put: (h, raw) => { store.set(h, raw); return true; } }, handle: (n) => `h${n}`, handleLabel: 'H',
    });
    const out = messages as unknown as Msg[];
    ok(out[0]!.content.includes('旧工具结果已折叠') && out[0]!.content.includes('原文句柄'), 'F-1a ★最旧 tool 消息折成「摘要+句柄」', out[0]!.content.slice(0, 40));
    ok(out[7]!.content.startsWith('结果 t7') && out[7]!.content.length > 400, 'F-1b ★最近 keep 条完整保留（未折）');
    ok(out[8]!.content === 'x'.repeat(100), 'F-1d 小消息（<minChars）原样不动（fail-open）');
    ok(stats.compressed >= 6 && stats.applied >= 6 && store.size >= 6, 'F-1e ★原文入 store、正文已替换（0→≥6）', `compressed=${stats.compressed} store=${store.size}`);
    const hm = /原文句柄 (\S+?)（本 run 可取回）/.exec(out[0]!.content);
    ok(!!hm && store.has(hm[1]!) && store.get(hm[1]!) === `结果 t0\n` + 'x'.repeat(500),
      'F-1f ★文案里的句柄 == store 键（按展示句柄可回取原文；M-12 热修）', hm?.[1] ?? '');
  }

  console.log('\n【W-1b】生产形句柄：展示句柄与仓键一致（M-12 热修）');
  {
    const store = new Map<string, string>();
    const msgs: Msg[] = [toolMsg('p0', 600), toolMsg('p1', 600), toolMsg('p2', 600)];
    const { messages } = compactRunHistory(msgs as never, {
      mode: 'on', keepToolMessages: 1, minChars: 300, aggressive: true,
      store: { put: (h, raw) => { store.set(h, raw); return true; } },
      handle: (n) => `run-abcd1234-${n}`, // 生产 run-stream-sdk 同形（核心 id，不自带 h- 前缀）
    });
    const out = messages as unknown as Msg[];
    const hm = /原文句柄 (\S+?)（本 run 可取回）/.exec(out[0]!.content);
    ok(!!hm && hm[1] === 'h-run-abcd1234-1', 'W-1b 展示句柄=标签+核心 id（h-run-… 单前缀）', hm?.[1] ?? String(out[0]!.content).slice(0, 80));
    ok(!!hm && store.has(hm[1]!) && store.get(hm[1]!) === `结果 p0\n` + 'x'.repeat(600),
      'W-1c ★按展示句柄可从 store 取回原文（双前缀旧实现必 miss 的反证）');
    const rss2 = CODE(`${A}/src/main/core/run-stream-sdk.ts`);
    ok(/handle:\s*\(seq\)\s*=>\s*`run-\$\{input\.taskId\.slice\(0,\s*8\)\}-\$\{seq\}`/.test(rss2),
      'W-1d runSteppedBranch 的 handle 核心 id 不自带 h- 前缀');
  }

  console.log('\n【F-2】shadow 只记账不替换');
  {
    const msgs: Msg[] = [toolMsg('a', 500), toolMsg('b', 500), toolMsg('c', 500)];
    const before = JSON.stringify(msgs);
    const { stats } = compactRunHistory(msgs as never, { mode: 'shadow', keepToolMessages: 1, minChars: 300, aggressive: true, store: { put: () => true }, handle: (n) => `h${n}` });
    eq(JSON.stringify(msgs), before, 'F-2a shadow 不改动入参消息');
    ok(stats.compressed >= 1, 'F-2b shadow 仍记账压缩量', `compressed=${stats.compressed}`);
  }

  console.log('\n【F-3】生产形态：CoreToolMessage 数组 content 也能折叠（真机暴露：旧 contentString 只认字符串 ⇒ 生产死代码）');
  {
    const store = new Map<string, string>();
    // zx_20261215_1 B4（M-13）：read_file/read_document 证据不折 ⇒ 折叠样本改用仍可折的工具（bash）。
    const partsMsg = (id: string, n: number, toolName = 'bash') => ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName, result: `R${id}\n` + 'x'.repeat(n) }] });
    const msgs = [partsMsg('t0', 500), partsMsg('t1', 500), partsMsg('t2', 500), partsMsg('t3', 500)]; // keep=1 ⇒ 前 3 折
    const { messages, stats } = compactRunHistory(msgs as never, { mode: 'on', keepToolMessages: 1, minChars: 300, aggressive: true, store: { put: (h, r) => { store.set(h, r); return true; } }, handle: (n) => `h${n}` });
    const out = messages as unknown as Array<{ content: Array<Record<string, unknown>> }>;
    ok(Array.isArray(out[0]!.content) && out[0]!.content[0]!.type === 'tool-result' && String(out[0]!.content[0]!.result).includes('旧工具结果已折叠'),
      'F-3a ★数组 content 折成摘要（result 替换、结构仍为数组）', String(out[0]!.content[0]!.result).slice(0, 40));
    ok(out[0]!.content[0]!.toolCallId === 't0', 'F-3b ★toolCallId 配对保留');
    ok(stats.compressed >= 3 && stats.applied >= 3, 'F-3c 数组形态 compressed/applied ≥3', `compressed=${stats.compressed} applied=${stats.applied}`);
  }

  console.log('\n【M-13】证据不折：read_file / read_document 旧 tool 消息原样保留，其它工具仍折');
  {
    const store = new Map<string, string>();
    const partsMsg = (id: string, n: number, toolName: string) => ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName, result: `R${id}\n` + 'x'.repeat(n) }] });
    // 两侧标本：全读文件 ⇒ 一条不折；混入 bash ⇒ 只有 bash 折、读文件原样。
    const readOnly = [partsMsg('r0', 500, 'read_file'), partsMsg('r1', 500, 'read_file'), partsMsg('r2', 500, 'read_document')];
    const ro = compactRunHistory(readOnly as never, {
      mode: 'on', keepToolMessages: 1, minChars: 300, aggressive: true,
      store: { put: (h, r) => { store.set(h, r); return true; } }, handle: (n) => `h${n}`,
    });
    const roOut = ro.messages as unknown as Array<{ content: Array<Record<string, unknown>> }>;
    ok(String(roOut[0]!.content[0]!.result).startsWith('Rr0') && String(roOut[1]!.content[0]!.result).startsWith('Rr1'),
      'M-13a ★read_file/read_document 不被折叠（正文原样）');
    eq([ro.stats.eligible, ro.stats.compressed, ro.stats.applied, store.size], [0, 0, 0, 0],
      'M-13b 读文件跳过不计入 eligible/compressed/applied/store');
    eq(ro.stats.skippedReason, 'evidence_skipped', 'M-13c skippedReason 如实记 evidence_skipped（不误报 below_min_chars）');
    ok(!JSON.stringify(ro.messages).includes('旧工具结果已折叠'), 'M-13d 折叠文案不出现在读文件消息里');

    const mixed = [
      partsMsg('m0', 500, 'read_file'), partsMsg('m1', 500, 'bash'),
      partsMsg('m2', 500, 'read_document'), partsMsg('m3', 500, 'bash'), partsMsg('m4', 500, 'bash'),
    ];
    const mx = compactRunHistory(mixed as never, {
      mode: 'on', keepToolMessages: 1, minChars: 300, aggressive: true,
      store: { put: (h, r) => { store.set(h, r); return true; } }, handle: (n) => `h${n}`,
    });
    const mxOut = mx.messages as unknown as Array<{ content: Array<Record<string, unknown>> }>;
    ok(String(mxOut[0]!.content[0]!.result).startsWith('Rm0') && String(mxOut[2]!.content[0]!.result).startsWith('Rm2'),
      'M-13e 混合消息里 read_file/read_document 仍原样');
    ok(String(mxOut[1]!.content[0]!.result).includes('旧工具结果已折叠') && String(mxOut[3]!.content[0]!.result).includes('旧工具结果已折叠'),
      'M-13f ★同形状 bash 仍折成摘要（豁免不外溢到其它工具）');
    ok(String(mxOut[4]!.content[0]!.result).startsWith('Rm4'), 'M-13f2 最近 keep 条受保护（bash 原样）');
    eq([mx.stats.eligible, mx.stats.compressed], [2, 2], 'M-13g eligible 只计可折的 bash（2 条），读文件 2 条不计');
    eq(mxOut.map((m) => m.content[0]!.toolCallId), ['m0', 'm1', 'm2', 'm3', 'm4'], 'M-13h toolCallId 配对全部保留');
  }

  console.log('\n【W-1】接线：runSteppedBranch 用激进折叠');
  {
    const rss = CODE(`${A}/src/main/core/run-stream-sdk.ts`);
    ok(/keepToolMessages:\s*6/.test(rss) && /minChars:\s*400/.test(rss) && /aggressive:\s*true/.test(rss),
      'W-1a runSteppedBranch compact 选项=keep6/minChars400/aggressive');
  }

  console.log('\n【E-1】④ 暂停时不渲染"执行中"执行态章');
  {
    const pg = CODE(`${A}/renderer/src/pages/TaskDetailPage.tsx`);
    ok(/execBadgeView && !statusView\.flags\.isPaused/.test(pg),
      'E-1a execBadge 门控于 !isPaused（暂停不再显"执行中"）');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e: unknown) => { console.error(e); process.exit(1); });
