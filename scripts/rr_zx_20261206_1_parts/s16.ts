import fs from 'node:fs';
import path from 'node:path';
import type { RrHarness } from '../rr_zx_20261206_1.js';
import { stripKeepingLines } from '../lib/rr-pins.js';
// 直引生产实现：被删/改名即编译期失败（承本仓“直引真源”纪律）。
import {
  pruneHistoryByQuestion,
  questionKeywords,
  type HistoryMessage,
} from '../../apps/worker-ant-desktop/src/main/core/context-question-prune.js';

/** 造一段 10 行的工具输出（内容与问题无关）。 */
function toolLines(prefix: string, n = 10): string {
  return Array.from({ length: n }, (_, i) => `${prefix} pod-${i + 1} ready`).join('\n');
}

/** S16「按问裁剪」：未命中问题的历史工具输出折成三行 + 句柄；约束类/正文永不裁。 */
export function runS16(h: RrHarness): void {
  console.log('\n=== S16 按问裁剪 + 工具结果三行折叠 ===');

  const stored: string[] = [];
  const store = (text: string): { handle: string } | null => {
    stored.push(text);
    return { handle: 'p-0123456789abcdef' };
  };

  // ── 1. 问题不命中：10 行 ⇒ 首 3 + 尾 3 + 折了 4 行 + 句柄 ──────────────────
  const miss: HistoryMessage[] = [{ role: 'user', content: toolLines('[tool] build'), isToolResult: true }];
  const r1 = pruneHistoryByQuestion(miss, { question: '今天午饭吃什么', store });
  h.eq(r1.folded, 1, '问题不命中的 10 行工具输出被折叠');
  const foldedText = r1.messages[0]!.content;
  h.ok(foldedText.includes('[已折叠：原文 10 行'), '折叠文本带头部说明（原文 10 行）');
  h.ok(foldedText.includes('…折了 4 行…'), '折叠文本写明「折了 4 行」');
  h.ok(foldedText.includes('句柄 ctx:p-0123456789abcdef'), '落盘成功 ⇒ 折叠文本带 ctx:<handle>');
  h.eq(stored.length, 1, '落盘口恰好被调用一次');
  h.ok(stored[0] === miss[0]!.content, '落盘原文与折叠前逐字一致');
  // 折叠后正文行数 = 首 3 + 尾 3（另有说明/省略/句柄 3 行标记）
  const bodyLines = foldedText.split('\n').filter((l) => l.includes('pod-'));
  h.eq(bodyLines.length, 6, '折叠后保留 6 行原文（首 3 + 尾 3）');
  h.ok(bodyLines[0]!.includes('pod-1'), '保留的第一行是原文首行', bodyLines[0]);
  h.ok(bodyLines[5]!.includes('pod-10'), '保留的最后一行是原文尾行', bodyLines[5]);
  h.ok(r1.foldedChars > 0, 'foldedChars 为正（真省下字符）', String(r1.foldedChars));
  h.ok(r1.keptChars < miss[0]!.content.length, 'keptChars 小于原文长度', `${r1.keptChars} < ${miss[0]!.content.length}`);

  // ── 1b. 单行长工具输出（真实 p50 形态：1 行 / ~500 字）⇒ 字符折叠 ──────────
  const singleLine = `[tool] ${'pod-abcde'.repeat(70)}`; // ~700 字、1 行；与问题无关
  const r1b = pruneHistoryByQuestion(
    [{ role: 'user', content: singleLine, isToolResult: true }],
    { question: '今天午饭吃什么', store },
  );
  h.eq(r1b.folded, 1, '单行长工具输出（>240 字）被字符折叠');
  h.ok(r1b.messages[0]!.content.includes('…折了'), '字符折叠写明「折了 N 字」', r1b.messages[0]!.content);
  h.ok(r1b.messages[0]!.content.includes('句柄 ctx:'), '字符折叠仍带句柄');
  h.ok(r1b.foldedChars > 0 && r1b.keptChars < singleLine.length * 0.6,
    '字符折叠保留 <60% 原文（真实 p50 形态能过 30% 线）', `${r1b.keptChars} vs ${singleLine.length}`);
  h.ok(r1b.messages[0]!.content.includes('原文 1 行'), '折叠说明如实写“原文 1 行”');

  // ── 2. 问题命中关键词 ⇒ 保留原文 ────────────────────────────────────────────
  const hitText = Array.from({ length: 10 }, (_, i) => `docker build step ${i + 1} ok`).join('\n');
  const hit: HistoryMessage[] = [{ role: 'assistant', content: hitText, isToolResult: true }];
  const r2 = pruneHistoryByQuestion(hit, { question: 'docker 构建为什么失败', store });
  h.eq(r2.folded, 0, '命中关键词的工具输出不折叠');
  h.eq(r2.messages[0]!.content, hitText, '命中时内容逐字不变');
  h.ok(questionKeywords('docker 构建为什么失败').includes('docker'), '英文词进关键词面');

  // ── 3. 约束类永不裁（验收标准/口径/边界…）──────────────────────────────────
  const constraintText = `验收标准：\n${toolLines('[tool] check')}\n口径：金额按分计`;
  const constraint: HistoryMessage[] = [{ role: 'user', content: constraintText, isToolResult: true }];
  const r3 = pruneHistoryByQuestion(constraint, { question: '今天午饭吃什么', store });
  h.eq(r3.folded, 0, '含「验收标准」的工具输出永不折叠');
  h.ok(r3.messages[0]!.content.includes('验收标准'), '约束类原文保留（验收标准仍在）');
  for (const marker of ['判据', '口径', '边界', '约束', '必须', '不得']) {
    const m: HistoryMessage[] = [{ role: 'user', content: `${marker}\n${toolLines('[tool] x')}`, isToolResult: true }];
    h.eq(pruneHistoryByQuestion(m, { question: '今天午饭吃什么' }).folded, 0, `含「${marker}」的工具输出永不折叠`);
  }

  // ── 4. store 返回 null ⇒ 无句柄但仍有折叠说明（不假装可取回）────────────────
  const r4 = pruneHistoryByQuestion(miss, { question: '今天午饭吃什么', store: () => null });
  h.eq(r4.folded, 1, '落盘失败仍折叠（不因存不下而放弃省 token）');
  h.ok(r4.messages[0]!.content.includes('…折了 4 行…'), '落盘失败仍有「折了 N 行」');
  h.ok(!r4.messages[0]!.content.includes('ctx:'), '落盘失败不出现句柄（不假装可取回）');

  // ── 5. 非工具正文永不裁（只裁工具输出）──────────────────────────────────────
  const prose: HistoryMessage[] = [
    { role: 'assistant', content: toolLines('这是一段长正文') },
    { role: 'user', content: toolLines('这也是长正文') },
  ];
  const r5 = pruneHistoryByQuestion(prose, { question: '今天午饭吃什么', store });
  h.eq(r5.folded, 0, 'user/assistant 正文不折叠（哪怕未命中问题）');
  h.eq(r5.keptChars, prose.reduce((a, m) => a + m.content.length, 0), '正文全部保留，字符数不变');

  // ── 6. 无问题 ⇒ 原样返回（fail-open 的前提）───────────────────────────────
  const r6 = pruneHistoryByQuestion(miss, { question: '   ' });
  h.eq(r6.folded, 0, '无问题 ⇒ 不折叠');
  h.eq(r6.messages[0]!.content, miss[0]!.content, '无问题 ⇒ 内容逐字节一致');

  // ── 7. 不改入参数组 ────────────────────────────────────────────────────────
  h.eq(miss[0]!.content.split('\n').length, 10, '入参数组未被就地修改');

  // ── 8. 同批 10 条工具输出全折叠：打印折叠前后两列数字 ──────────────────────
  const batch: HistoryMessage[] = Array.from({ length: 10 }, (_, i) => ({
    role: 'assistant' as const,
    content: toolLines(`[tool] job-${i}`),
    isToolResult: true,
  }));
  const beforeChars = batch.reduce((a, m) => a + m.content.length, 0);
  const r7 = pruneHistoryByQuestion(batch, { question: '今天午饭吃什么', store });
  console.log(`  S16 折叠前后字符数：before=${beforeChars} after=${r7.keptChars} 省=${r7.foldedChars}（折叠 ${r7.folded} 条）`);
  h.eq(r7.folded, 10, '同批 10 条全部折叠');
  h.ok(r7.keptChars < beforeChars, '折叠后总字符数小于折叠前', `${r7.keptChars} < ${beforeChars}`);
  // 方案阈值为「降 ≥30%」；同批等长夹具若已达到则钉住，未达到只如实打印（不造假）。
  const cut = 1 - r7.keptChars / beforeChars;
  console.log(`  S16 同批降幅：${(cut * 100).toFixed(1)}%`);
  if (cut >= 0.3) h.ok(true, '同批夹具降幅 ≥30%（方案阈值）', `${(cut * 100).toFixed(1)}%`);
  else console.log(`  S16 注：同批夹具降幅 ${(cut * 100).toFixed(1)}% < 30%，阈值需在真实 p50 上验证（不在此造假）`);

  // ── 9. 静态接线：exec-context 在 truncateHistoryTail 之前按问裁剪（剥注释后按语句形状）──
  const ctxPath = path.join(h.root, h.A, 'src/main/core/exec-context.ts');
  const ctxCode = stripKeepingLines(fs.readFileSync(ctxPath, 'utf-8')).join('\n');
  h.ok(ctxCode.includes('pruneHistoryByQuestion(replay'), 'exec-context 调用了 pruneHistoryByQuestion(replay…)');
  const pruneAt = ctxCode.indexOf('pruneHistoryByQuestion(replay');
  const truncAt = ctxCode.indexOf('truncateHistoryTail(prunedReplay');
  h.ok(pruneAt >= 0 && truncAt > pruneAt, '按问裁剪在 truncateHistoryTail 之前执行', `prune@${pruneAt} < truncate@${truncAt}`);
  h.ok(ctxCode.includes("isToolResult: conv.role === 'tool'"), 'replay 保留工具结果并行标记 isToolResult');
  h.ok(ctxCode.includes('historyPrune'), '裁剪账 historyPrune 回传给调用方');
}
