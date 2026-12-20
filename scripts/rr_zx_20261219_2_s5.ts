/**
 * zx_20261219_2 S5 受控复跑 —— 证据与旧写工具参数按步龄折叠（run-compact aging）。
 *
 * 判据（忠实于方案 zx_20261219_2 §S5）：
 *   A 证据按步龄：12 条 read_file 结果（每条 ~2KB、不同路径）⇒ 最近 8 条逐字未动；更早 4 条折叠为含
 *     「旧证据已折叠 / 文件路径 / 摘要 / 原文句柄」的摘要且更短；句柄 store 逐字取回原文；重入不越折。
 *   B 同路径重读：旧证据与更新一条同 path ⇒ 旧的那条标「重复读取」并计入 dedupeFolded。
 *   C 开关：evidenceKeep=0 ⇒ 证据不折（旧行为，evidenceFolded=0）；argKeep=0 ⇒ 参数不折。
 *   D 旧写工具参数：6 个 write/edit tool-call 参数 ⇒ 最近 4 个原样、更早 2 个换成桩（__folded/tool/path/
 *     origChars/handle），toolCallId 保留，原 args JSON 可从 store 逐字取回；不改入参对象；重入幂等。
 *   E 三态/反证：off 逐字相等且新计数全 0；shadow 不改 messages 但计数入账；store 缺失 fail-open 原样保留。
 *   F 度量：同一长序列（20 步逐读文件）下，开启按步龄折叠的上下文总字符显著低于关闭基线（附数字）。
 *   G 静态：阈值常量在册；run-stream-sdk 生产参数（keepToolMessages=6/minChars=400/maxReplace=12/aggressive=true）
 *     未改；NON_FOLDABLE_TOOL_NAMES 仍为 read_file/read_document。
 * 纪律：断言文案不含失败字形；不依赖真实墙钟 / 网络 / 数据库。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { CoreMessage } from 'ai';
import { compactRunHistory, RUN_COMPACT_AGING_LIMITS, ARG_FOLDABLE_TOOL_NAMES, NON_FOLDABLE_TOOL_NAMES } from '../apps/worker-ant-desktop/src/main/core/run-compact.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq<T>(got: T, want: T, label: string): void {
  if (got === want) { ok(true, label); return; }
  const cut = (v: T): string => { const j = JSON.stringify(v); return j && j.length > 160 ? j.slice(0, 160) + '…' : String(j); };
  ok(false, label, `got=${cut(got)} want=${cut(want)}`);
}
const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

class MemStore {
  map = new Map<string, string>();
  put(h: string, raw: string): boolean { if (!h || !raw) return false; this.map.set(h, raw); return true; }
  get(h: string): string | null { return this.map.get(h) ?? null; }
}

const readResult = (i: number, size = 2000): string => `content-${i}-` + String.fromCharCode(65 + (i % 26)).repeat(size);
const contentOf = (m: CoreMessage): string => {
  const c = (m as { content?: unknown }).content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return String((c[0] as { result?: unknown })?.result ?? '');
  return '';
};
const toolMsg = (id: string, toolName: string, result: string): CoreMessage =>
  ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName, result }] }) as unknown as CoreMessage;
const asstCall = (id: string, toolName: string, args: Record<string, unknown>): CoreMessage =>
  ({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName, args }] }) as unknown as CoreMessage;
const handleOf = (s: string): string => /原文句柄 (\S+?)（/.exec(s)?.[1] ?? '';

function evidenceSequence(count: number, pathFor: (i: number) => string, size = 2000): CoreMessage[] {
  const msgs: CoreMessage[] = [{ role: 'user', content: '开始工作' } as CoreMessage];
  for (let i = 0; i < count; i++) {
    msgs.push(asstCall(`c${i}`, 'read_file', { path: pathFor(i) }));
    msgs.push(toolMsg(`c${i}`, 'read_file', readResult(i, size)));
  }
  return msgs;
}

function writeCallSequence(count: number): CoreMessage[] {
  const msgs: CoreMessage[] = [{ role: 'user', content: '改文件' } as CoreMessage];
  for (let i = 0; i < count; i++) {
    msgs.push(asstCall(`w${i}`, i % 2 ? 'edit_file' : 'write_file', {
      path: `/repo/file-${i}.ts`,
      old_string: 'x'.repeat(500),
      new_string: `new-${i}-` + 'y'.repeat(600),
    }));
    msgs.push(toolMsg(`w${i}`, 'write_file', JSON.stringify({ ok: true, path: `/repo/file-${i}.ts` })));
  }
  return msgs;
}

async function main(): Promise<void> {
  console.log('\n【A】证据按步龄折叠');
  const store = new MemStore();
  const seq = evidenceSequence(12, (i) => `/repo/f${i}.ts`);
  const allBefore = seq.map(contentOf);
  const beforeRaw = seq.filter((m) => (m as { role?: string }).role === 'tool').map(contentOf);
  const r = compactRunHistory(seq, { mode: 'on', keepToolMessages: 6, minChars: 400, maxReplace: 12, aggressive: true, store, handle: (n) => `t-${n}` });
  const toolMsgs = r.messages.filter((m) => (m as { role?: string }).role === 'tool');
  eq(toolMsgs.length, 12, 'A-1 消息数不减（不删消息）');
  let recentIntact = 0;
  let oldFolded = 0;
  for (let i = 0; i < 12; i++) {
    const txt = contentOf(toolMsgs[i]!);
    if (i < 4) {
      if (txt.includes('旧证据已折叠') && txt.includes(`/repo/f${i}.ts`) && txt.length < beforeRaw[i]!.length) oldFolded++;
      const h = handleOf(txt);
      if (h && store.get(h) === readResult(i)) { /* retrievable */ } else ok(false, `A-2 旧证据 ${i} 句柄回取失败`, h);
    } else if (txt === beforeRaw[i]) {
      recentIntact++;
    }
  }
  eq(oldFolded, 4, 'A-2 ★更早 4 条证据已折叠（含路径/摘要/句柄且更短）');
  eq(recentIntact, 8, 'A-3 ★最近 8 条证据逐字未动');
  eq(r.stats.evidenceFolded, 4, 'A-4 evidenceFolded=4');
  eq(r.stats.evidenceSkippedRecent, 8, 'A-5 evidenceSkippedRecent=8');
  eq(r.stats.storeEntries, 4, 'A-6 原文入仓 4 条');
  ok(r.stats.compressed > 0 && r.stats.applied === 4, 'A-7 compressed/applied 计数一致', `compressed=${r.stats.compressed} applied=${r.stats.applied}`);
  ok(handleOf(contentOf(toolMsgs[0]!)) !== '', 'A-8 折叠摘要给出可读句柄');
  // 重入不越折：对同一输出再 compact 一次 ⇒ 最近 8 条仍未动、折叠仍只有 4 条（旧折叠文本 <400 不再折）
  const again = compactRunHistory(r.messages, { mode: 'on', keepToolMessages: 6, minChars: 400, maxReplace: 12, aggressive: true, store, handle: (n) => `u-${n}` });
  eq(again.stats.evidenceFolded, 0, 'A-9 重入不再折叠已折叠证据（幂等）');
  eq(contentOf(again.messages.filter((m) => (m as { role?: string }).role === 'tool')[11]!), readResult(11), 'A-10 重入后最近证据仍未动');

  console.log('\n【B】同路径旧重读去重');
  const store2 = new MemStore();
  const seq2 = evidenceSequence(12, (i) => (i === 0 || i === 10 ? '/repo/dup.ts' : `/repo/g${i}.ts`));
  const r2 = compactRunHistory(seq2, { mode: 'on', keepToolMessages: 6, minChars: 400, maxReplace: 12, store: store2, handle: (n) => `d-${n}` });
  eq(r2.stats.evidenceFolded, 4, 'B-1 超窗 4 条折');
  eq(r2.stats.dedupeFolded, 1, 'B-2 同路径旧重读 1 条计入 dedupeFolded');
  const t0 = contentOf(r2.messages.filter((m) => (m as { role?: string }).role === 'tool')[0]!);
  ok(t0.includes('重复读取'), 'B-3 重复读取摘要带标识', t0.slice(0, 80));
  const t1 = contentOf(r2.messages.filter((m) => (m as { role?: string }).role === 'tool')[1]!);
  ok(!t1.includes('重复读取'), 'B-4 非同路径旧证据不带重复标识');

  console.log('\n【C】开关：evidenceKeep=0 / argKeep=0');
  const store3 = new MemStore();
  const r3 = compactRunHistory(evidenceSequence(12, (i) => `/repo/h${i}.ts`), { mode: 'on', keepToolMessages: 6, minChars: 400, maxReplace: 12, store: store3, handle: (n) => `e-${n}`, evidenceKeep: 0 });
  eq(r3.stats.evidenceFolded, 0, 'C-1 evidenceKeep=0 ⇒ 证据彻底不折（旧行为）');
  eq(r3.stats.skippedReason, 'evidence_skipped', 'C-2 跳过原因如实记 evidence_skipped');
  const r4 = compactRunHistory(writeCallSequence(6), { mode: 'on', keepToolMessages: 6, minChars: 400, maxReplace: 12, store: store3, handle: (n) => `a-${n}`, argKeep: 0 });
  eq(r4.stats.argsFolded, 0, 'C-3 argKeep=0 ⇒ 参数不折');

  console.log('\n【D】旧 write/edit 参数折叠');
  const store4 = new MemStore();
  const wseq = writeCallSequence(6);
  const origSnapshot = JSON.stringify(wseq);
  const r5 = compactRunHistory(wseq, { mode: 'on', keepToolMessages: 6, minChars: 400, maxReplace: 12, store: store4, handle: (n) => `p-${n}` });
  ok(JSON.stringify(wseq) === origSnapshot, 'D-1 不改入参 messages（原 args 仍在）');
  eq(r5.stats.argsFolded, 2, 'D-2 6 个写调用折更早 2 个（最近 4 个保留）');
  ok(r5.stats.foldedArgsChars > 1000, 'D-3 foldedArgsChars 记省下字符', String(r5.stats.foldedArgsChars));
  const asstMsgs = r5.messages.filter((m) => (m as { role?: string }).role === 'assistant') as Array<{ content: Array<Record<string, unknown>> }>;
  let stubs = 0;
  for (let i = 0; i < 6; i++) {
    const p = asstMsgs[i]!.content[0]!;
    const args = p.args as Record<string, unknown>;
    eq(p.toolCallId, `w${i}`, `D-4 第 ${i} 个 toolCallId 保留`);
    if (i < 2) {
      if (args.__folded === true) stubs++;
      eq(typeof args.tool, 'string', `D-5 第 ${i} 个桩带 tool`);
      eq(args.path, `/repo/file-${i}.ts`, `D-6 第 ${i} 个桩带 path`);
      ok(typeof args.origChars === 'number' && args.origChars > 1000, `D-7 第 ${i} 个桩记 origChars`);
      const h = String(args.handle ?? '');
      const origArgs = JSON.stringify({
        path: `/repo/file-${i}.ts`,
        old_string: 'x'.repeat(500),
        new_string: `new-${i}-` + 'y'.repeat(600),
      });
      eq(store4.get(h), origArgs, `D-8 第 ${i} 个桩句柄逐字取回原 args JSON`);
    } else {
      ok(args.__folded !== true && typeof args.new_string === 'string', `D-9 最近第 ${i} 个参数原样保留`);
    }
  }
  eq(stubs, 2, 'D-10 2 个桩均带 __folded=true');
  const r5b = compactRunHistory(r5.messages, { mode: 'on', keepToolMessages: 6, minChars: 400, maxReplace: 12, store: store4, handle: (n) => `q-${n}` });
  eq(r5b.stats.argsFolded, 0, 'D-11 重入不对桩二次折叠（幂等）');

  console.log('\n【E】三态 / fail-open 反证');
  const rOff = compactRunHistory(seq, { mode: 'off', keepToolMessages: 6, store, handle: (n) => `o-${n}` });
  ok(JSON.stringify(rOff.messages.map(contentOf)) === JSON.stringify(allBefore), 'E-1 off ⇒ 内容逐字相等');
  eq(rOff.stats.evidenceFolded + rOff.stats.argsFolded, 0, 'E-2 off ⇒ 新计数全 0');
  const rShadow = compactRunHistory(seq, { mode: 'shadow', keepToolMessages: 6, minChars: 400, maxReplace: 12, handle: (n) => `s-${n}` });
  ok(JSON.stringify(rShadow.messages.map(contentOf)) === JSON.stringify(allBefore), 'E-3 shadow ⇒ messages 逐字不变');
  ok(rShadow.stats.evidenceFolded === 4 && rShadow.stats.applied === 0 && rShadow.stats.storeEntries === 0, 'E-4 shadow ⇒ 只记账不替换', JSON.stringify({ f: rShadow.stats.evidenceFolded, a: rShadow.stats.applied, s: rShadow.stats.storeEntries }));
  const rNoStore = compactRunHistory(seq, { mode: 'on', keepToolMessages: 6, minChars: 400, maxReplace: 12, handle: (n) => `n-${n}` });
  ok(JSON.stringify(rNoStore.messages.map(contentOf)) === JSON.stringify(allBefore), 'E-5 store 缺失 ⇒ fail-open 原文原样');
  eq(rNoStore.stats.skippedReason, 'store_unavailable', 'E-6 store 缺失 ⇒ 如实记 store_unavailable');

  console.log('\n【F】长序列度量（20 步逐读文件，开 vs 关）');
  const longSeq = evidenceSequence(20, (i) => `/repo/long${i}.ts`, 3000);
  const totalChars = (ms: CoreMessage[]): number =>
    ms.reduce((n, m) => n + (typeof (m as { content?: unknown }).content === 'string' ? String((m as { content?: string }).content).length : JSON.stringify((m as { content?: unknown }).content ?? '').length), 0);
  const baseline = totalChars(longSeq);
  const stOn = new MemStore();
  const folded = compactRunHistory(longSeq, { mode: 'on', keepToolMessages: 6, minChars: 400, maxReplace: 12, store: stOn, handle: (n) => `L-${n}` }).messages;
  const after = totalChars(folded);
  ok(after < baseline, 'F-1 单次压缩后总字符下降', `before=${baseline} after=${after} saved=${baseline - after} (${((1 - after / baseline) * 100).toFixed(1)}%)`);
  ok(after <= baseline * 0.8, 'F-2 降幅达到 20% 以上（本夹具实测值见 detail）', `${baseline} → ${after}`);

  console.log('\n【G】静态口径');
  eq(RUN_COMPACT_AGING_LIMITS.evidenceKeep, 8, 'G-1 evidenceKeep 缺省 8');
  eq(RUN_COMPACT_AGING_LIMITS.argKeep, 4, 'G-2 argKeep 缺省 4');
  eq([...ARG_FOLDABLE_TOOL_NAMES].sort().join(','), 'edit_file,write_file', 'G-3 参数折叠仅 write_file/edit_file');
  eq([...NON_FOLDABLE_TOOL_NAMES].sort().join(','), 'read_document,read_file', 'G-4 证据工具名单未漂');
  const sdk = strip(read('apps/worker-ant-desktop/src/main/core/run-stream-sdk.ts'));
  ok(sdk.includes('keepToolMessages: 6') && sdk.includes('minChars: 400') && sdk.includes('maxReplace: 12') && sdk.includes('aggressive: true'), 'G-5 run-stream-sdk 生产参数未改');

  console.log(`\n[rr_zx_20261219_2_s5] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
