/**
 * rr_zx_20261204_8_s5 —— 里程碑 S5「确定性压缩层（三类）+ fail-open」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261204_8.md` §1.2（B1 新增 `context-compress.ts`）、§2.2（三类压缩器规则）、
 *   §1.2 三条硬不变量（fail-open / 不静默丢失 / 不承诺百分比）、§2.6 判据与反例、§三 S5 行
 *   （完成判据「三类单测 + 不可解析原样返回用例」）。实施台账：`plans/improve/zx_20261204_8/S5_回填.md`。
 *
 * 纪律（承 rr_zx_20261204_8_s1..s4）：
 *   · **能 import 真值就不猜文本**：三类压缩器、识别函数、模板化、阈值全部 import 生产模块；
 *   · 样例是**真形状**（vitest 输出 / git diff / 带时间戳日志），不是为通过而造的三行玩具；
 *   · 断言优先断言**语义**（失败用例名还在不在、签名行还在不在、error 全文还在不在），
 *     而不是「输出里有某个字」；
 *   · 「不静默丢失」用 `dropped ⊆ 原文` 逐行核，而不是只看 folded 数字。
 *
 * 本套件守 9 件事：
 *   T0 契约：三类名单固定、`detectKind` 纯函数、`compress` 未知类型不抛
 *   T1 终端/测试输出：注解 / 去 ANSI / 重复折 ×N / 堆栈首5末5 / 证据行全留 / 字数下降
 *   T2 diff：文件名与 hunk 头保留 / 3 行上下文 / 签名行捞回 / hunk 数超阈值折中段
 *   T3 日志：时间范围 + 各级别计数 / 同模板聚合 / 唯一 error 全文 / 续行不丢
 *   T4 fail-open：认不出 / 太短 / 压不小 / 参数读取异常 ⇒ 逐字节原样 + 零节省字样 + 不抛
 *   T5 不静默丢失：compressed=true ⇒ dropped 非空且 dropped ⊆ 原文（三类各核）
 *   T6 不承诺百分比：输出与注解里没有 `%`、没有「省/节省/压缩率」字样
 *   T7 边界：零 IO / 零 import / 无调用点（S5 不接线，删文件即回滚）
 *   T8 确定性与识别优先级：同输入两次逐字节相同 + 类型判定矩阵
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  COMPRESS_KINDS,
  COMPRESS_LIMITS,
  compress,
  compressDiff,
  compressLog,
  compressTerminal,
  countAnsi,
  detectKind,
  parseDiffBlocks,
  parseLogLine,
  safeCompress,
  stripAnsi,
  templateOf,
} from '../apps/worker-ant-desktop/src/main/core/context-compress.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const MODULE_REL = 'apps/worker-ant-desktop/src/main/core/context-compress.ts';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
/** 去掉注释后只看代码（防注释里写着「不 import」被当成真的没 import）。 */
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
const countOf = (hay: string, needle: string): number => hay.split(needle).length - 1;

// ── 样例（真形状） ─────────────────────────────────────────────────────

/** 终端样例：vitest 风格（ANSI 色码 + 失败用例 + 21 帧堆栈 + 12 条连续重复行 + 汇总/耗时/退出码）。 */
const FRAME_COUNT = 20;
const terminalSample = (() => {
  const vt: string[] = [];
  vt.push('\u001B[32m> worker-ant-desktop@1.0.0 test\u001B[0m');
  vt.push('\u001B[90m> vitest run\u001B[0m');
  vt.push('');
  for (let i = 0; i < 30; i += 1) vt.push(` ✓ src/main/core/spec-${i}.test.ts > case ${i}  ${i + 1}ms`);
  vt.push(' × src/main/core/spec-3.test.ts > case 3  12ms');
  vt.push('   → expected 3 to be 4 // Object.is equality');
  // 这一行本身是 V8 帧，故它与下面 20 帧同属一个块：共 1 + FRAME_COUNT = 21 帧
  vt.push('     at src/main/core/spec-3.test.ts:88:12');
  for (let i = 0; i < FRAME_COUNT; i += 1) {
    vt.push(`     at step${i} (/app/node_modules/runner/src/run.ts:${100 + i}:${i + 1})`);
  }
  vt.push('');
  vt.push(' Test Files  1 failed | 30 passed (31)');
  vt.push('      Tests  1 failed | 30 passed (31)');
  vt.push('   Duration  2.31s');
  vt.push(' (node:45812) [ExperimentalWarning] punycode is deprecated');
  for (let i = 0; i < 12; i += 1) vt.push('--- retrying handler ---');
  vt.push('exit code 1');
  return vt.join('\n');
})();
const STACK_TOTAL_FRAMES = 1 + FRAME_COUNT;
const STACK_FOLDED = STACK_TOTAL_FRAMES - COMPRESS_LIMITS.stackHeadFrames - COMPRESS_LIMITS.stackTailFrames;
const DUP_FOLDED = 12 - 1;

/** diff 样例 A：同一文件 10 个 hunk（每 hunk 体 9 行，短于折叠阈值 ⇒ 只测 hunk 级折叠）。 */
const diffManyHunks = (() => {
  const d: string[] = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1111111..2222222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
  ];
  for (let h = 0; h < 10; h += 1) {
    d.push(`@@ -${h * 20 + 1},7 +${h * 20 + 1},9 @@ function hunk${h}(input)`);
    for (let i = 0; i < 6; i += 1) d.push(` context ${h}-${i}`);
    d.push(`-const removed${h} = ${h};`);
    d.push(`+const added${h} = ${h};`);
  }
  return d.join('\n');
})();

/** diff 样例 B：单 hunk、体 66 行（中段含一条函数签名，必须被捞回；总量 > minChars 才走压缩路径）。 */
const diffBigHunk = (() => {
  const added = 60;
  const d: string[] = ['--- a/src/m.ts', '+++ b/src/m.ts', '@@ -10,6 +10,60 @@', ' ctx a', ' ctx b', ' ctx c'];
  for (let i = 0; i < added; i += 1) {
    d.push(i === 20 ? '+export function computeTotal(items) {' : `+  row${i} = build(${i});`);
  }
  d.push(' ctx d', ' ctx e', ' ctx f');
  return d.join('\n');
})();

/** 日志样例：202 条 INFO（同模板）+ 50 条 WARN（同模板）+ 2 条唯一 ERROR（其一带续行）+ 收尾 INFO。 */
const logSample = (() => {
  const l: string[] = ['2026-12-04T10:00:00.000Z INFO boot start version=1.2.3'];
  for (let i = 0; i < 200; i += 1) {
    l.push(`2026-12-04T10:00:${String(i % 60).padStart(2, '0')}.001Z INFO request handled in ${i}ms`);
  }
  for (let i = 0; i < 50; i += 1) {
    l.push(`2026-12-04T10:01:00.100Z WARN slow query ${i}ms table=users`);
  }
  l.push('2026-12-04T10:02:00.500Z ERROR failed to connect database host=db1');
  l.push('    at Pool.connect (/app/src/db.ts:42:11)');
  l.push('2026-12-04T10:02:01.700Z ERROR unhandled rejection code=500');
  l.push('2026-12-04T10:02:02.900Z INFO shutdown requested');
  return l.join('\n');
})();

/** 无结构纯中文段落（认不出类型）。 */
const proseSample = '工蚁是一个自托管的智能体团队，它在本机改文件、跑命令、提交 git，把成果登记为一等工件。'.repeat(40);

/** 逐字节比较（UTF-8）。 */
const bytes = (s: string): Buffer => Buffer.from(s, 'utf-8');
const sameBytes = (a: string, b: string): boolean => bytes(a).equals(bytes(b));
/** `dropped ⊆ 原文`：dropped 的每个非空行都能在原文里找到。 */
function droppedSubsetOf(dropped: string, source: string): { ok: boolean; missing: string } {
  const miss = dropped
    .split('\n')
    .filter((l) => l.trim() !== '')
    .find((l) => !source.includes(l));
  return { ok: miss === undefined, missing: miss ?? '' };
}

// ── T0 契约 ────────────────────────────────────────────────────────────
function groupT0(): void {
  console.log('\n=== T0 契约：三类名单固定 / detectKind 纯函数 / compress 未知类型不抛 ===');
  // zx_20261218_1 S2 改钉：三类 → 恰六类（既有三类原序不动，新三类排在其后 search > listing > json）。
  eq([...COMPRESS_KINDS], ['terminal', 'diff', 'log', 'search', 'listing', 'json'],
    'T0-1 恰六类（既有三类原序 + S2 扩 search/listing/json；名单唯一真源）');
  eq(typeof detectKind(''), 'object', 'T0-2 空串 ⇒ null（object 即 null）');
  eq(detectKind(terminalSample), 'terminal', 'T0-3 终端样例识别');
  eq(detectKind(diffManyHunks), 'diff', 'T0-4 diff 样例识别');
  eq(detectKind(logSample), 'log', 'T0-5 日志样例识别');
  eq(detectKind(proseSample), null, 'T0-6 无结构文本 ⇒ null（认不出就说不认得）');
  // 未知类型（运行期脏值）不得抛，按原样返回。
  let threw = false;
  let out = '';
  try {
    const r = compress('unknown-kind' as never, terminalSample);
    out = r.text;
  } catch {
    threw = true;
  }
  ok(!threw, 'T0-7 compress 传未知 kind 不抛');
  ok(sameBytes(out, terminalSample), 'T0-8 compress 传未知 kind ⇒ 逐字节原样');
  eq(COMPRESS_LIMITS.stackHeadFrames, 5, 'T0-9 堆栈保留首 5 帧（方案 §2.2 原文口径）');
  eq(COMPRESS_LIMITS.stackTailFrames, 5, 'T0-10 堆栈保留末 5 帧');
  eq(COMPRESS_LIMITS.diffContextLines, 3, 'T0-11 diff 每 hunk 保留 3 行上下文');
}

// ── T1 终端 / 测试输出 ─────────────────────────────────────────────────
function groupT1(): void {
  console.log('\n=== T1 终端：注解 / 去 ANSI / 重复折 ×N / 堆栈首5末5 / 证据行全留 ===');
  const r = safeCompress(terminalSample);
  ok(r.compressed, 'T1-1 终端样例确实被压缩', `folded=${r.folded}`);
  eq(r.kind, 'terminal', 'T1-2 类型判定为 terminal');
  const lines = r.text.split('\n');
  ok(lines[0]!.startsWith('[folded: ') && lines[0]!.endsWith(']'), 'T1-3 首行是 `[folded: …]` 注解', lines[0]);

  const parts = r.annotations.join(' | ');
  ok(r.annotations.some((a) => a.includes(`重复 ${DUP_FOLDED} 行`)), 'T1-4 注解如实报「重复 N 行」', parts);
  ok(r.annotations.some((a) => a.includes(`堆栈 ${STACK_FOLDED} 行`)), 'T1-5 注解如实报「堆栈 N 行」', parts);
  ok(countAnsi(terminalSample) > 0 && r.annotations.some((a) => a.includes('ANSI 转义')), 'T1-6 注解如实报「ANSI 转义 N 处」');

  ok(!r.text.includes('\u001B'), 'T1-7 输出不含任何 ANSI 转义（颜色码不是内容）');
  ok(r.text.includes('--- retrying handler --- … ×12'), 'T1-8 连续 12 条相同行折为 `<行> … ×12`（原文仍在行内）');

  // 堆栈：首 5 与末 5 帧在，中段折掉且有可读标记。
  ok(r.text.includes('at src/main/core/spec-3.test.ts:88:12'), 'T1-9 堆栈首帧保留');
  ok(r.text.includes(`at step${FRAME_COUNT - 1} (`), 'T1-10 堆栈末帧保留');
  ok(r.text.includes(`… （堆栈折叠 ${STACK_FOLDED} 行）`), 'T1-11 中段位置有可读折叠标记');
  const keptFrames = (r.text.match(/^\s+at step\d+ /gm) ?? []).length;
  eq(keptFrames, COMPRESS_LIMITS.stackTailFrames + 4, 'T1-12a 保留的 `step*` 帧 = 末 5 帧 + 头 5 帧里的 4 帧（第 1 帧给了断言行）');
  ok(r.text.includes('at step0 (') && !r.text.includes('at step4 ('), 'T1-12b 头 5 帧在位、紧随其后的中段帧已折');
  ok(!r.text.includes('at step10 ('), 'T1-12c 中段帧确实不在输出里（不是「两边都有」的假折叠）');
  // 必须保留：失败用例名 / 断言原文 / 退出码 / 耗时 / 汇总行。
  ok(r.text.includes('× src/main/core/spec-3.test.ts > case 3'), 'T1-13 失败用例名保留');
  ok(r.text.includes('expected 3 to be 4'), 'T1-14 断言原文保留');
  ok(r.text.includes('exit code 1'), 'T1-15 退出码保留');
  ok(r.text.includes('Duration  2.31s'), 'T1-16 耗时保留');
  ok(r.text.includes('Test Files  1 failed | 30 passed (31)'), 'T1-17 测试汇总行全留');

  ok(r.text.length < terminalSample.length, 'T1-18 字数下降', `${terminalSample.length} → ${r.text.length}`);
  eq(r.outputChars, r.text.length, 'T1-19 outputChars 与实际输出一致');
  eq(r.originalChars, terminalSample.length, 'T1-20 originalChars 与原文一致');
  ok(r.savedChars === terminalSample.length - r.text.length, 'T1-21 savedChars === 原文字符 - 输出字符（仅比较口径）');
}

// ── T2 diff ────────────────────────────────────────────────────────────
function groupT2(): void {
  console.log('\n=== T2 diff：文件名/hunk 头保留 · 3 行上下文 · 签名行捞回 · hunk 超阈值折中段 ===');
  // A. 10 个 hunk：前 3 + 后 3 展开，中间 4 个折为「4 个 hunk 未展开」。
  const a = safeCompress(diffManyHunks);
  ok(a.compressed, 'T2-1 多 hunk diff 被压缩', `folded=${a.folded}`);
  eq(a.kind, 'diff', 'T2-2 类型判定为 diff');
  const headKeep = COMPRESS_LIMITS.diffKeepHunksHead;
  const tailKeep = COMPRESS_LIMITS.diffKeepHunksTail;
  const middleHunks = 10 - headKeep - tailKeep;
  ok(a.text.includes(`… （${middleHunks} 个 hunk 未展开`), 'T2-3 hunk 超阈值时折中段并如实计数', `middle=${middleHunks}`);
  ok(a.text.includes('diff --git a/src/a.ts b/src/a.ts'), 'T2-4 文件名（git 头）保留');
  ok(a.text.includes('--- a/src/a.ts') && a.text.includes('+++ b/src/a.ts'), 'T2-5 文件级 ---/+++ 保留');
  ok(a.text.includes('function hunk0(input)'), 'T2-6 第 1 个 hunk 头保留');
  ok(a.text.includes(`function hunk${9}(input)`), 'T2-7 最后 1 个 hunk 头保留');
  ok(!a.text.includes('function hunk5(input)'), 'T2-8 中段第 6 个 hunk 头确实被折掉（不是「看着缩了其实没折」）');

  // B. 单 hunk 46 行体：首 3 + 末 3 + 签名行，中段折为计数。
  const b = safeCompress(diffBigHunk);
  ok(b.compressed, 'T2-9 大 hunk diff 被压缩', `folded=${b.folded}`);
  ok(b.text.includes('@@ -10,6 +10,60 @@'), 'T2-10 hunk 头（含行号与上下文函数名）保留');
  ok(b.text.includes(' ctx a') && b.text.includes(' ctx b') && b.text.includes(' ctx c'), 'T2-11 前 3 行上下文保留');
  ok(b.text.includes(' ctx d') && b.text.includes(' ctx e') && b.text.includes(' ctx f'), 'T2-12 后 3 行上下文保留');
  ok(b.text.includes('+export function computeTotal(items) {'), 'T2-13 中段函数签名行被捞回保留（方案「被删/增的关键行（含函数签名）」）');
  ok(/… （折叠 \d+ 行：\+\d+ \/ -\d+）/.test(b.text), 'T2-14 折叠处给出「+新增 / -删除」计数');
  ok(!b.text.includes('+  row10 = build(10);'), 'T2-15 中段非签名行确定被折（dropped 里有，输出里没有）');
  ok(b.dropped.includes('+  row10 = build(10);'), 'T2-16 被折的行原样进了 dropped（供 S6 落盘）');
  ok(b.text.length < diffBigHunk.length, 'T2-17 字数下降', `${diffBigHunk.length} → ${b.text.length}`);

  // 解析器结构：块序列以 head 开头，hunk 头不吞下一文件的 `---`。
  const blocks = parseDiffBlocks(diffBigHunk.split('\n'));
  eq(blocks[0]?.kind, 'head', 'T2-18 diff 解析首个块是文件头');
  eq(blocks.filter((x) => x.kind === 'hunk').length, 1, 'T2-19 单 hunk 文件解析出恰 1 个 hunk');
  const twoFiles = parseDiffBlocks(['--- a/x', '+++ b/x', '@@ -1 +1 @@', '-a', '+b', '--- a/y', '+++ b/y', '@@ -1 +1 @@', '-c', '+d']);
  eq(twoFiles.filter((x) => x.kind === 'hunk').length, 2, 'T2-20 第二个文件的 `--- a/y` 不被吞进上一 hunk（切块边界正确）');
}

// ── T3 日志 ────────────────────────────────────────────────────────────
function groupT3(): void {
  console.log('\n=== T3 日志：时间范围 + 各级别计数 · 同模板聚合 · 唯一 error 全文 · 续行不丢 ===');
  const r = safeCompress(logSample);
  ok(r.compressed, 'T3-1 日志样例被压缩', `folded=${r.folded}`);
  eq(r.kind, 'log', 'T3-2 类型判定为 log');

  // 级别计数用真解析器复算，避免「测试自己写一份口径」。
  const expected: Record<string, number> = {};
  for (const line of logSample.split('\n')) {
    const rec = parseLogLine(line);
    if (rec) expected[rec.level] = (expected[rec.level] ?? 0) + 1;
  }
  ok(r.text.includes(`INFO ×${expected.INFO}`), 'T3-3 注解含 INFO 计数（真解析器复算）', `INFO=${expected.INFO}`);
  ok(r.text.includes(`WARN ×${expected.WARN}`), 'T3-4 注解含 WARN 计数', `WARN=${expected.WARN}`);
  ok(r.text.includes('ERROR ×2'), 'T3-5 注解含 ERROR 计数');
  ok(r.text.includes('2026-12-04T10:00:00.000Z') && r.text.includes('2026-12-04T10:02:02.900Z'), 'T3-6 时间范围首尾保留');
  ok(r.annotations.some((x) => x.startsWith('时间范围 ')), 'T3-7 注解里给出「时间范围 A → B」');
  ok(r.annotations.some((x) => x.includes('同模板去重')), 'T3-8 注解里给出「同模板去重 N 行」');

  ok(r.text.includes('… （同模板 ×200）'), 'T3-9 同模板 200 条折为一条 + ×200（首尾各留一条原文）');
  ok(r.text.includes('… （同模板 ×50）'), 'T3-10 WARN 同模板 50 条折叠');
  ok(r.text.split('\n').filter((l) => l.includes('request handled in')).length === 2, 'T3-10b 该模板只留首末两条原文');
  ok(r.text.includes('failed to connect database host=db1'), 'T3-11 唯一 ERROR 消息全文保留（排障要读的就是它）');
  ok(r.text.includes('unhandled rejection code=500'), 'T3-12 第二条唯一 ERROR 全文保留');
  ok(r.text.includes('    at Pool.connect (/app/src/db.ts:42:11)'), 'T3-13 ERROR 的续行（堆栈行）未被丢');
  ok(r.text.includes('shutdown requested'), 'T3-14 末条（时间窗口右端）保留');
  ok(r.text.length < logSample.length, 'T3-15 字数下降', `${logSample.length} → ${r.text.length}`);
  ok(r.text.split('\n').length < logSample.split('\n').length / 10, 'T3-16 行数大幅下降（>10 倍）');

  eq(templateOf('request handled in 12ms'), templateOf('request handled in 987ms'), 'T3-17 模板化抹掉数字（同模板才可聚合）');
  ok(templateOf('user 550e8400-e29b-41d4-a716-446655440000 ok').includes('<uuid>'), 'T3-18 模板化抹掉 UUID');
  eq(parseLogLine('    at foo (x.ts:1:2)'), null, 'T3-19 无时间戳的续行不算日志记录（不会被当成新事件）');
  eq(parseLogLine('2026-12-04T10:00:00Z WARNING disk 90%').level, 'WARN', 'T3-20 WARNING 归一为 WARN');
}

// ── T4 fail-open ───────────────────────────────────────────────────────
function groupT4(): void {
  console.log('\n=== T4 fail-open：认不出 / 太短 / 压不小 / 参数异常 ⇒ 逐字节原样 + 零节省字样 ===');
  const SAVE_WORDS = ['节省', '省下', '省了', '压缩率', '%', 'saved', 'Saving'];
  const assertPassthrough = (r: ReturnType<typeof safeCompress>, source: string, label: string): void => {
    ok(!r.compressed, `${label}：compressed=false`);
    ok(sameBytes(r.text, source), `${label}：text 与原文字节相等`);
    eq(r.annotations, [], `${label}：annotations 为空`);
    eq(r.folded, 0, `${label}：folded=0`);
    eq(r.savedChars, 0, `${label}：savedChars=0（不报任何节省）`);
    eq(r.dropped, '', `${label}：dropped 为空（没有可落盘的内容）`);
    ok(typeof r.reason === 'string' && r.reason.length > 0, `${label}：给出可读原因`, r.reason);
    const leak = SAVE_WORDS.filter((w) => r.text.includes(w));
    eq(leak, [], `${label}：输出里零节省字样（方案「不得输出任何节省字样」）`);
  };

  // ① 认不出类型。
  assertPassthrough(safeCompress(proseSample), proseSample, 'T4-1 无结构文本');
  // ② 太短。
  const tiny = '✓ pass';
  const rTiny = safeCompress(tiny);
  assertPassthrough(rTiny, tiny, 'T4-2 低于 minChars');
  ok((rTiny.reason ?? '').includes('阈值'), 'T4-3 太短时原因写明阈值');
  // ③ 认出类型但压不小（200 行互不相同的失败行：无重复、无堆栈）。
  const noFold = Array.from({ length: 200 }, (_, i) => `✓ case ${i} passed in ${i}ms`).join('\n');
  const rNoFold = safeCompress(noFold);
  assertPassthrough(rNoFold, noFold, 'T4-4 认出 terminal 但无可折');
  ok(['压完不比原文小', '无折叠发生'].includes(rNoFold.reason ?? ''), 'T4-5 压不小时原因如实', rNoFold.reason);
  // ④ 强制 kind 判错 ⇒ 也不得压坏（diff 压缩器吃终端文本应原样）。
  const rWrongKind = safeCompress(terminalSample, { kind: 'diff' });
  ok(rWrongKind.compressed === false && sameBytes(rWrongKind.text, terminalSample), 'T4-6 强制错类型 ⇒ 原样返回（压缩器不硬折）');
  // ⑤ 参数读取抛异常 ⇒ catch 兜住，不阻断主流程。
  const throwingOptions = {
    get minChars(): number {
      throw new Error('boom-options');
    },
  } as unknown as { minChars: number };
  let threw = false;
  let rThrow: ReturnType<typeof safeCompress> | null = null;
  try {
    rThrow = safeCompress(terminalSample, throwingOptions);
  } catch {
    threw = true;
  }
  ok(!threw, 'T4-7 内部异常不外抛（压缩绝不阻断主流程）');
  ok(rThrow !== null && !rThrow.compressed, 'T4-8 异常路径 compressed=false');
  ok(rThrow !== null && sameBytes(rThrow.text, terminalSample), 'T4-9 异常路径逐字节原样');
  ok((rThrow?.reason ?? '').includes('fail-open'), 'T4-10 异常原因带 fail-open 标记', rThrow?.reason);
  // ⑥ 非字符串入参（上游类型失守时的最后一道闸）。
  const rNonString = safeCompress(42 as unknown as string);
  ok(!rNonString.compressed && rNonString.text === '' && (rNonString.reason ?? '').includes('不是字符串'), 'T4-11 非字符串 ⇒ 不压、不替换、给出原因');

  // 反向：同一套断言不得把「真的压了」误判成原样。
  const real = safeCompress(terminalSample);
  ok(real.compressed && !sameBytes(real.text, terminalSample), 'T4-12 反证：真压缩时 compressed=true 且文本已变');
}

// ── T5 不静默丢失 ──────────────────────────────────────────────────────
function groupT5(): void {
  console.log('\n=== T5 不静默丢失：compressed=true ⇒ dropped 非空且 dropped ⊆ 原文 ===');
  const cases: Array<[string, string, string]> = [
    ['T5-1 终端', terminalSample, stripAnsi(terminalSample)],
    ['T5-2 diff', diffBigHunk, diffBigHunk],
    ['T5-3 日志', logSample, logSample],
  ];
  for (const [label, source, comparable] of cases) {
    const r = safeCompress(source);
    ok(r.compressed, `${label} 有压缩`, `folded=${r.folded}`);
    ok(r.dropped.trim().length > 0, `${label} dropped 非空（要折就必须交出被折的原文）`);
    const sub = droppedSubsetOf(r.dropped, comparable);
    ok(sub.ok, `${label} dropped ⊆ 原文（逐行核，缺：${sub.missing || '无'}）`);
    ok(r.dropped.split('\n').length >= r.folded, `${label} dropped 行数 ≥ folded${''}`, `${r.dropped.split('\n').length} vs ${r.folded}`);
  }

  // 反证：压缩器自身也不许「折了但不交出来」——直接调 compress 同样要交出 dropped。
  const raw = compressTerminal(terminalSample);
  ok(raw.dropped.trim().length > 0, 'T5-4 compress() 直接调用也交出 dropped（不是只有 safeCompress 才交）');
  const rd = compressDiff(diffBigHunk);
  ok(rd.dropped.includes('+  row11 = build(11);'), 'T5-5 diff 的 dropped 含具体被折行');
  const rl = compressLog(logSample);
  ok(rl.dropped.includes('request handled in 5ms'), 'T5-6 日志的 dropped 含具体被折行');
  ok(!rl.text.includes('request handled in 5ms'), 'T5-7 该行确实不在输出里（避免「两边都有」的假折叠）');
}

// ── T6 不承诺百分比 ────────────────────────────────────────────────────
function groupT6(): void {
  console.log('\n=== T6 不承诺百分比：输出/注解零 `%`、零「省」字样 ===');
  const banned = ['%', '节省', '省下', '省了', '压缩率', '降幅'];
  for (const [label, r] of [
    ['终端', safeCompress(terminalSample)],
    ['diff', safeCompress(diffBigHunk)],
    ['日志', safeCompress(logSample)],
  ] as const) {
    const hit = banned.filter((w) => r.text.includes(w) || r.annotations.some((a) => a.includes(w)));
    eq(hit, [], `T6-x ${label}：输出与注解零百分比/省账字样`);
  }
  // annotations 必须可读（中文、非空、无内部枚举值）。
  const r = safeCompress(terminalSample);
  ok(r.annotations.length > 0 && r.annotations.every((a) => /[\u4e00-\u9fa5]/.test(a)), 'T6-1 annotations 是可读中文短语');
  const rd = safeCompress(diffBigHunk);
  ok(rd.annotations.every((a) => !/terminal|diff|log/.test(a)), 'T6-2 annotations 不泄露内部枚举名');
}

// ── T7 边界：纯函数 / 零 IO / 无调用点 ─────────────────────────────────
function groupT7(): void {
  console.log('\n=== T7 边界：零 IO · 零 import · 无调用点（S5 不接线，删文件即回滚） ===');
  const src = read(MODULE_REL);
  const code = strip(src);
  ok(!/^\s*import\s/m.test(code), 'T7-1 模块零 import（连 token-estimate 都不引，保持可直跑）');
  ok(!/require\s*\(/.test(code), 'T7-2 无 require');
  ok(!/\bprocess\./.test(code), 'T7-3 无 process（不读环境、不读文件）');
  ok(!/\bfs\.|node:fs|electron|from 'ai'/.test(code), 'T7-4 无 IO / 无 electron / 无 ai SDK');
  // 只查「真的用了 async/await」，不查词表里的关键字字面量（DIFF_SIGNATURE_RE 里列了 `async|await` 这两个词）。
  ok(!/\basync\s+function\b|\bawait\s+[A-Za-z_$]/.test(code), 'T7-5 全同步纯函数（无 async 函数/await/超时预算）');
  ok(!/\bPromise\b|\.then\s*\(/.test(code), 'T7-5b 无 Promise 链（不会把压缩变成异步等待）');
  ok(!/Math\.random|Date\.now|new Date\(/.test(code), 'T7-6 无时间/随机源（输出确定可复现）');
  ok(src.includes('S6'), 'T7-7 文件头写明 S6 接入点（本步零接线的原因可追溯）');

  // zx_20261204_10 S6：S5 已接线（`context-compress-wire.ts` 是唯一接线层）。
  //   原断言「零调用点」的前提已由 S6 正当改变；按更强真源重钉：直接引用压缩器的**只有接线层**，
  //   exec-context 只经接线层调用，不绕过（不许散落成第二份压缩入口）。
  const srcRoot = path.join(root, 'apps/worker-ant-desktop/src');
  const selfAbs = path.join(root, MODULE_REL);
  const directImporters: string[] = [];
  for (const entry of fs.readdirSync(srcRoot, { recursive: true, encoding: 'utf-8' })) {
    const abs = path.join(srcRoot, entry);
    if (!/\.(ts|tsx)$/.test(abs) || abs === selfAbs) continue;
    if (!fs.statSync(abs).isFile()) continue;
    if (/from\s+'\.\/context-compress\.js'/.test(fs.readFileSync(abs, 'utf-8'))) directImporters.push(entry);
  }
  eq(directImporters.sort(), ['main/core/context-compress-wire.ts'],
    'T7-8 直接引用压缩器的只有接线层（唯一接线点，不散落）');
  const execCtxSrc = fs.readFileSync(path.join(srcRoot, 'main/core/exec-context.ts'), 'utf-8');
  ok(execCtxSrc.includes("from './context-compress-wire.js'") && !execCtxSrc.includes("from './context-compress.js'"),
    'T7-8b exec-context 只经接线层调用（不绕过 wire 直连压缩器）');

  // 与本轮既有折叠层不重复造轮子：只声明不重复，不改它。
  const foldRel = 'apps/worker-ant-desktop/src/main/core/tool-result-fold.ts';
  ok(fs.existsSync(path.join(root, foldRel)), 'T7-9 既有 `tool-result-fold.ts` 仍在原位（本步不改它）');
  ok(!read(foldRel).includes('context-compress'), 'T7-10 既有折叠层未被本步改动（面最小）');
}

// ── T8 确定性与识别优先级 ──────────────────────────────────────────────
function groupT8(): void {
  console.log('\n=== T8 确定性 + 识别优先级（diff > log > terminal） ===');
  for (const [label, sample] of [
    ['终端', terminalSample],
    ['diff', diffBigHunk],
    ['日志', logSample],
  ] as const) {
    const a = safeCompress(sample);
    const b = safeCompress(sample);
    ok(sameBytes(a.text, b.text) && a.folded === b.folded, `T8-x ${label}：同输入两次逐字节相同（确定性）`);
  }

  // 优先级：含 `@@` 但无文件头的文本**不得**判成 diff（否则普通文本被当补丁折）。
  const hunkOnly = ['@@ 随便一段 @@', 'foo', 'bar', 'baz'].join('\n');
  ok(detectKind(hunkOnly) !== 'diff', 'T8-1 仅有 `@@` 无文件头 ⇒ 不判 diff');
  // 日志占比不足 ⇒ 不判 log（避免把偶带时间戳的终端输出当日志）。
  const fewLogs = [`2026-12-04T10:00:00Z INFO one`, ...Array.from({ length: 20 }, (_, i) => `✓ case ${i} passed`)].join('\n');
  eq(detectKind(fewLogs), 'terminal', 'T8-2 时间戳行占比低 ⇒ 归 terminal（不误判日志）');
  // log 与 diff 同时像时，diff 优先（结构更死、折错代价更高）。
  const both = `${logSample}\n${diffBigHunk}`;
  eq(detectKind(both), 'diff', 'T8-3 diff 与 log 同时像 ⇒ diff 优先');
  eq(detectKind('   \n\n  '), null, 'T8-4 纯空白 ⇒ null');
  eq(detectKind(logSample.slice(0, 10)), null, 'T8-5 日志片段不足阈值 ⇒ null（认不出就不猜）');
}

function main(): void {
  console.log('\n########## zx_20261204_8 S5 · 确定性压缩层（三类）+ fail-open ##########');
  groupT0();
  groupT1();
  groupT2();
  groupT3();
  groupT4();
  groupT5();
  groupT6();
  groupT7();
  groupT8();
}

main();
console.log(`\n[rr_zx_20261204_8_s5] ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
