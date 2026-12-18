/**
 * zx_20261218_1 S2 受控回归 —— 上下文压缩扩容：三类 → 六类（+search / listing / json）。
 *
 * 触发来源：`plans/improve/zx_20261218_1.md` §5.2（设计要点）与 §5.3（验收判据）。
 * 改面：`apps/worker-ant-desktop/src/main/core/context-compress.ts`（COMPRESS_KINDS / detectKind /
 *   三类折叠器 / passthrough 文案），既有 rr `rr_zx_20261204_8_s5.ts` 的 T0-1 改钉恰六类（其余断言不动）。
 *
 * 本套件守 8 件事：
 *   T0 契约：恰六类名单（既有三类原序 + search/listing/json 排后）· 判定序 diff>log>terminal>search>listing>json
 *            · 既有三类样例 classify 不变 · 优先级（terminal 不输给 search）
 *   T1 search：正例 compressed:true / savedChars>0 / 同模板聚合折中段 / dropped ⊆ 原文 / 二次压幂等 / 门槛反例
 *   T2 listing：正例同套判据 / 同层聚合 / ls -l 也认 / 门槛反例
 *   T3 json：顶层数组折中段（前 n + 省略计数 + 后 n）· 顶层对象一级数组也折且不重排键序
 *            · dropped ⊆ 原文 · 二次压幂等 · 小数组认出但不折 ⇒ fail-open
 *   T4 fail-open：未知/非结构文本 ⇒ compressed:false 且 text 与原文逐字节相等（无节省字样）
 *   T5 不静默丢失：新三类 compressed=true ⇒ dropped 非空且逐行 ⊆ 原文
 *   T6 确定性 + 注解纪律：同输入两次逐字节相同；注解中文可读、无 % / 省 字样、不泄露内部枚举名
 *   T7 静态钉：单一名单（COMPRESS_KINDS 仅一处 export）· 阈值真源（searchMinLines/listingMinLines=5、
 *            占比复用 logMinRatio）· 判定顺序在源码里确实 search > listing > json
 *
 * 纪律：真源直 import（不猜文本）；每个新类型至少 1 正例 + 1 反例；dropped ⊆ 原文逐行核。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  COMPRESS_KINDS,
  COMPRESS_LIMITS,
  compress,
  compressJson,
  compressListing,
  compressSearch,
  detectKind,
  parseListingLine,
  parseSearchHit,
  safeCompress,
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
/** 逐字节相等（UTF-8）。 */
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

// ── 样例（真形状） ─────────────────────────────────────────────────────

/** search 样例：ripgrep 形状 —— 同文件同模板 30 条命中 + 另一文件 2 条不同模板 + 1 行非命中输出。 */
const searchSample = (() => {
  const lines: string[] = [];
  for (let i = 0; i < 30; i += 1) {
    lines.push(`src/main/core/task-scheduler.ts:${100 + i}:  console.log('tick', ${i}, 'ms');`);
  }
  lines.push('src/main/core/exec-context.ts:12:  const limit = 2000;');
  lines.push('src/main/core/exec-context.ts:40:  const budget = 3000;');
  lines.push('# rg 完成：共计 32 处命中');
  return lines.join('\n');
})();

/** search 反例 A：同模板命中只有 4 行（< searchMinLines=5）⇒ 认不出。 */
const searchTooFew = Array.from(
  { length: 4 },
  (_, i) => `src/main/core/task-scheduler.ts:${100 + i}:  console.log('tick', ${i}, 'ms');`,
).join('\n');

/** search 反例 B：命中 10 行但占比 10/30 < logMinRatio(0.6) ⇒ 认不出。 */
const searchLowRatio = [
  ...Array.from({ length: 10 }, (_, i) => `src/main/core/task-scheduler.ts:${100 + i}:  console.log('tick', ${i}, 'ms');`),
  ...Array.from({ length: 20 }, (_, i) => `这是第 ${i} 段普通说明文字，不是搜索输出，也不该被当成结构。`),
].join('\n');

/** listing 样例：tree 输出 —— 同一层 60 个条目（> listingKeepHead=5）+ 目录标题/兄弟文件。 */
const listingSample = (() => {
  const lines: string[] = ['apps/worker-ant-desktop/'];
  lines.push('├── src/');
  for (let i = 0; i < 60; i += 1) {
    lines.push(`│   ├── module-${String(i).padStart(2, '0')}-controller.ts`);
  }
  lines.push('├── package.json');
  lines.push('└── tsconfig.json');
  return lines.join('\n');
})();

/** listing 样例 B：`ls -l` 长格式（另一种清单形状）。 */
const lsLongSample = (() => {
  const lines: string[] = ['total 48'];
  for (let i = 0; i < 20; i += 1) {
    lines.push(`-rw-r--r--  1 reamy  staff  ${10000 + i * 7} Dec 18 10:0${i % 10} src/main/core/file-${i}.ts`);
  }
  return lines.join('\n');
})();

/** listing 反例 A：清单行只有 4 行（< listingMinLines=5）⇒ 认不出。 */
const listingTooFew = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'].join('\n');

/** listing 反例 B：清单行 6 行但占比 6/16 < 0.6 ⇒ 认不出。 */
const listingLowRatio = [
  ...Array.from({ length: 6 }, (_, i) => `src/main/core/file-${i}.ts`),
  ...Array.from({ length: 10 }, (_, i) => `这是第 ${i} 段普通说明文字，不是目录清单，也不该被当成结构。`),
].join('\n');

/** json 样例 A：顶层数组 40 项（pretty-print 2 空格，真形状）。 */
const jsonArraySample = JSON.stringify(
  Array.from({ length: 40 }, (_, i) => ({
    id: i,
    name: `item-${i}`,
    tags: ['a', 'b'],
    nested: { ok: true, score: i * 1.5 },
  })),
  null,
  2,
);

/** json 样例 B：顶层对象，一级数组值 30 项（键序 meta → items，不得重排）。 */
const jsonObjectSample = JSON.stringify(
  {
    meta: { version: 1, ok: true },
    items: Array.from({ length: 30 }, (_, i) => ({ id: i, name: `n-${i}` })),
  },
  null,
  2,
);

/** json 反例 A：小数组（3 项，撑过 minChars 但不达 jsonMinItems=12）⇒ 认出 json 但无可折。 */
const jsonSmallSample = JSON.stringify(
  Array.from({ length: 3 }, (_, i) => ({ id: i, blob: 'x'.repeat(500) })),
  null,
  2,
);

/** json 反例 B：括号不成对 / 不是合法 JSON。 */
const jsonBroken = '[{"id": 1}, {"id": 2}';

/** 无结构中文段落（认不出类型）。 */
const proseSample = '工蚁是一个自托管的智能体团队，它在本机改文件、跑命令、提交 git，把成果登记为一等工件。'.repeat(40);

/** 既有三类样例（用于「既有三类 classify 不变」的回归钉）。 */
const terminalSample = (() => {
  const lines: string[] = [];
  for (let i = 0; i < 30; i += 1) lines.push(` ✓ src/main/core/spec-${i}.test.ts > case ${i}  ${i + 1}ms`);
  lines.push(' × src/main/core/spec-3.test.ts > case 3  12ms');
  lines.push('   → expected 3 to be 4 // Object.is equality');
  for (let i = 0; i < 20; i += 1) lines.push(`     at step${i} (/app/node_modules/runner/src/run.ts:${100 + i}:${i + 1})`);
  lines.push('exit code 1');
  return lines.join('\n');
})();
const diffSample = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,3 +1,4 @@ function f()',
  ' ctx a',
  '-const x = 1;',
  '+const x = 2;',
].join('\n');
const logSample = (() => {
  const lines: string[] = [];
  for (let i = 0; i < 30; i += 1) {
    lines.push(`2026-12-18T10:00:${String(i % 60).padStart(2, '0')}.000Z INFO request handled in ${i}ms`);
  }
  lines.push('2026-12-18T10:01:00.000Z ERROR failed to connect database host=db1');
  return lines.join('\n');
})();

// ── T0 契约 ────────────────────────────────────────────────────────────
function groupT0(): void {
  console.log('\n=== T0 契约：恰六类名单 · 判定序 · 既有三类不变 ===');
  eq(
    [...COMPRESS_KINDS],
    ['terminal', 'diff', 'log', 'search', 'listing', 'json'],
    'T0-1 恰六类：既有三类原序 + 新三类排后（search > listing > json）',
  );
  eq(new Set(COMPRESS_KINDS).size, 6, 'T0-2 六类不重复');

  eq(detectKind(searchSample), 'search', 'T0-3 search 样例识别');
  eq(detectKind(listingSample), 'listing', 'T0-4 listing 样例（tree）识别');
  eq(detectKind(lsLongSample), 'listing', 'T0-4b listing 样例（ls -l）识别');
  eq(detectKind(jsonArraySample), 'json', 'T0-5 json 样例（顶层数组）识别');
  eq(detectKind(jsonObjectSample), 'json', 'T0-5b json 样例（顶层对象）识别');

  // 既有三类样例 classify 不变（新三类不得抢既有样例）。
  eq(detectKind(terminalSample), 'terminal', 'T0-6 既有终端样例仍判 terminal');
  eq(detectKind(diffSample), 'diff', 'T0-7 既有 diff 样例仍判 diff');
  eq(detectKind(logSample), 'log', 'T0-8 既有日志样例仍判 log');
  eq(detectKind(proseSample), null, 'T0-9 无结构文本仍 ⇒ null');

  // 优先级：terminal 不输给 search（既有的兜底闸不得被新类型抢走）。
  const terminalWithSearch = `${terminalSample}\n${searchSample}`;
  eq(detectKind(terminalWithSearch), 'terminal', 'T0-10 terminal 与 search 同时像 ⇒ terminal 优先');
  // 日志样例混入少量 search 形状行（log 占比仍过阈值）⇒ 仍判 log（不被新类型抢）。
  const logPlusSearch = `${logSample}\n${searchSample.split('\n').slice(0, 6).join('\n')}`;
  eq(detectKind(logPlusSearch), 'log', 'T0-11 log 样例混入 search 形状行 ⇒ 仍判 log（不抢既有样例）');
}

// ── T1 search ──────────────────────────────────────────────────────────
function groupT1(): void {
  console.log('\n=== T1 search：同文件同模板聚合折中段 · dropped ⊆ 原文 · 幂等 · 门槛反例 ===');
  // 真解析器复算命中行，避免「测试自己写一份口径」。
  const hits = searchSample.split('\n').filter((l) => parseSearchHit(l) !== null);
  eq(hits.length, 32, 'T1-0 样例按真解析器复算有 32 条命中行');

  const r = safeCompress(searchSample);
  ok(r.compressed, 'T1-1 search 样例确实被压缩', `folded=${r.folded}`);
  eq(r.kind, 'search', 'T1-2 类型判定为 search');
  ok(r.savedChars > 0, 'T1-3 savedChars > 0', `${r.savedChars}`);
  ok(r.text.length < searchSample.length, 'T1-4 字数下降', `${searchSample.length} → ${r.text.length}`);
  ok(r.text.split('\n')[0]!.startsWith('[folded: '), 'T1-5 首行是 `[folded: …]` 注解', r.text.split('\n')[0]);

  ok(r.text.includes('… （同模板 ×30）'), 'T1-6 同文件同模板 30 条折为一行计数 + ×30');
  ok(r.folded === 28, 'T1-7 被折行数 = 30 - 首1 - 尾1 = 28', `folded=${r.folded}`);
  ok(r.text.includes(hits[0]!), 'T1-8 组内首条命中保留（证据不丢）');
  ok(r.text.includes(hits[29]!), 'T1-9 组内末条命中保留（证据不丢）');
  ok(!r.text.includes(hits[10]!), 'T1-10 中段命中确实不在输出里（真折叠，不是「两边都有」）');
  ok(r.text.includes('src/main/core/exec-context.ts:12:  const limit = 2000;'), 'T1-11 其它文件不同模板命中原样保留');
  ok(r.text.includes('# rg 完成：共计 32 处命中'), 'T1-12 非命中行原样保留');

  // dropped ⊆ 原文（逐行核）。
  ok(r.dropped.trim().length > 0, 'T1-13 dropped 非空');
  const sub = droppedSubsetOf(r.dropped, searchSample);
  ok(sub.ok, `T1-14 dropped ⊆ 原文（逐行核，缺：${sub.missing || '无'}）`);
  ok(r.dropped.includes(hits[10]!), 'T1-15 具体被折行在 dropped 里（供调用方先落盘）');

  // 幂等：再压一次 ⇒ 不再压缩（含放开 minChars 后再跑一次，走真识别路径）。
  ok(!safeCompress(r.text).compressed, 'T1-16 再压一次 ⇒ compressed:false（幂等）');
  ok(!safeCompress(r.text, { minChars: 0 }).compressed, 'T1-17 放开 minChars 再压一次仍 compressed:false');
  ok(compressSearch(searchSample).folded > 0, 'T1-18 compressSearch 直接调用也交出 folded');
  eq(compress('search', searchSample).text, r.text, 'T1-19 compress(kind=search) 与 safeCompress 同一真源');

  // 门槛反例（N=5 + 占比 ≥ 0.6，复用 logMinRatio）。
  eq(detectKind(searchTooFew), null, 'T1-20 同模板命中 4 行（< 5）⇒ 认不出');
  eq(detectKind(searchLowRatio), null, 'T1-21 命中 10 行但占比 < 0.6 ⇒ 认不出');
  eq(COMPRESS_LIMITS.searchMinLines, 5, 'T1-22 门槛 N=5（与 logMinLines 同尺）');
  eq(COMPRESS_LIMITS.searchMinLines, COMPRESS_LIMITS.logMinLines, 'T1-23 searchMinLines === logMinLines（同一把尺）');
}

// ── T2 listing ─────────────────────────────────────────────────────────
function groupT2(): void {
  console.log('\n=== T2 listing：同层/同目录聚合 · dropped ⊆ 原文 · 幂等 · 门槛反例 ===');
  const items = listingSample.split('\n').filter((l) => parseListingLine(l) !== null);
  eq(items.length, listingSample.split('\n').length, 'T2-0 样例每行按真解析器都是清单行（tree / 路径）');

  const r = safeCompress(listingSample);
  ok(r.compressed, 'T2-1 listing 样例确实被压缩', `folded=${r.folded}`);
  eq(r.kind, 'listing', 'T2-2 类型判定为 listing');
  ok(r.savedChars > 0, 'T2-3 savedChars > 0', `${r.savedChars}`);
  ok(r.text.length < listingSample.length, 'T2-4 字数下降', `${listingSample.length} → ${r.text.length}`);
  ok(r.text.includes('… （同层折叠 55 项）'), 'T2-5 同层 60 条：留前 5 + 一行计数（折 55 项）');
  ok(r.text.includes('│   ├── module-00-controller.ts'), 'T2-6 同层保留的前 5 条之一在输出里');
  ok(r.text.includes('│   ├── module-04-controller.ts'), 'T2-7 同层第 5 条仍在输出里（前 5 条全留）');
  ok(!r.text.includes('│   ├── module-05-controller.ts'), 'T2-8 第 6 条起被折（输出里确实没有）');
  ok(r.text.includes('apps/worker-ant-desktop/'), 'T2-9 目录标题（非清单行）原样保留');
  ok(r.text.includes('├── package.json') && r.text.includes('└── tsconfig.json'), 'T2-10 未超阈值的短组原样保留');

  ok(r.dropped.trim().length > 0, 'T2-11 dropped 非空');
  const sub = droppedSubsetOf(r.dropped, listingSample);
  ok(sub.ok, `T2-12 dropped ⊆ 原文（逐行核，缺：${sub.missing || '无'}）`);
  ok(r.dropped.includes('│   ├── module-05-controller.ts'), 'T2-13 具体被折行在 dropped 里');

  ok(!safeCompress(r.text).compressed, 'T2-14 再压一次 ⇒ compressed:false（幂等）');
  ok(!safeCompress(r.text, { minChars: 0 }).compressed, 'T2-15 放开 minChars 再压一次仍 compressed:false');
  eq(compress('listing', listingSample).text, compressListing(listingSample).text, 'T2-16 compress(kind=listing) 与 compressListing 同一真源');

  // ls -l 形状也走 listing。
  const rLs = safeCompress(lsLongSample);
  eq(rLs.kind, 'listing', 'T2-17 ls -l 样例判 listing');
  ok(rLs.compressed && rLs.savedChars > 0, 'T2-18 ls -l 同层 20 行被压缩（留前 5）', `folded=${rLs.folded}`);
  ok(droppedSubsetOf(rLs.dropped, lsLongSample).ok, 'T2-19 ls -l 的 dropped ⊆ 原文');
  ok(!safeCompress(rLs.text, { minChars: 0 }).compressed, 'T2-20 ls -l 输出再压一次 ⇒ compressed:false');

  // 门槛反例。
  eq(detectKind(listingTooFew), null, 'T2-21 清单行 4 行（< 5）⇒ 认不出');
  eq(detectKind(listingLowRatio), null, 'T2-22 清单行 6 行但占比 < 0.6 ⇒ 认不出');
  eq(COMPRESS_LIMITS.listingMinLines, 5, 'T2-23 门槛 N=5');
  eq(COMPRESS_LIMITS.listingMinLines, COMPRESS_LIMITS.logMinLines, 'T2-24 listingMinLines === logMinLines（同一把尺）');
  ok(compressListing(listingSample).folded > 0, 'T2-25 compressListing 直接调用也交出 folded');
}

// ── T3 json ────────────────────────────────────────────────────────────
function groupT3(): void {
  console.log('\n=== T3 json：顶层数组折中段 · 顶层对象一级数组 · 不重排键序 · 幂等 ===');
  const r = safeCompress(jsonArraySample);
  ok(r.compressed, 'T3-1 顶层数组样例被压缩', `folded=${r.folded}`);
  eq(r.kind, 'json', 'T3-2 类型判定为 json');
  ok(r.savedChars > 0, 'T3-3 savedChars > 0', `${r.savedChars}`);
  ok(r.text.length < jsonArraySample.length, 'T3-4 字数下降', `${jsonArraySample.length} → ${r.text.length}`);
  ok(r.text.includes('… （省略 30 项）'), 'T3-5 40 项：留首 5 + 末 5，中段折为「省略 30 项」');
  ok(r.text.includes('"id": 0') && r.text.includes('"id": 4'), 'T3-6 前 5 项保留');
  ok(r.text.includes('"id": 35') && r.text.includes('"id": 39'), 'T3-7 后 5 项保留');
  ok(!r.text.includes('"id": 20'), 'T3-8 中段项确实不在输出里（真折，不是「两边都有」）');

  ok(r.dropped.trim().length > 0, 'T3-9 dropped 非空');
  const sub = droppedSubsetOf(r.dropped, jsonArraySample);
  ok(sub.ok, `T3-10 dropped ⊆ 原文（逐行核，缺：${sub.missing || '无'}）`);
  ok(r.dropped.includes('"id": 20'), 'T3-11 具体被折项在 dropped 里');

  ok(!safeCompress(r.text).compressed, 'T3-12 再压一次 ⇒ compressed:false（幂等：首行注解使 JSON.parse 失败）');
  ok(!safeCompress(r.text, { minChars: 0 }).compressed, 'T3-13 放开 minChars 再压一次仍 compressed:false');
  eq(compress('json', jsonArraySample).text, r.text, 'T3-14 compress(kind=json) 与 safeCompress 同一真源');

  // 顶层对象：一级数组值也折，且不重排键序（meta 仍在 items 前）。
  const ro = safeCompress(jsonObjectSample);
  ok(ro.compressed, 'T3-15 顶层对象（一级数组值 30 项）也被压缩', `folded=${ro.folded}`);
  eq(ro.kind, 'json', 'T3-16 顶层对象判 json');
  ok(ro.text.includes('… （省略 20 项）'), 'T3-17 对象内一级数组：留 5 + 末 5，折 20 项');
  ok(ro.text.indexOf('"meta"') >= 0 && ro.text.indexOf('"meta"') < ro.text.indexOf('"items"'), 'T3-18 键序不变（meta 仍在 items 前）');
  ok(droppedSubsetOf(ro.dropped, jsonObjectSample).ok, 'T3-19 对象路径 dropped ⊆ 原文');
  ok(!safeCompress(ro.text, { minChars: 0 }).compressed, 'T3-20 对象路径输出再压一次 ⇒ compressed:false');

  // 反例：认出 json 但项数不足 ⇒ 不折（fail-open 原样）。
  eq(detectKind(jsonSmallSample), 'json', 'T3-21 小数组（3 项）仍判 json');
  const rs = safeCompress(jsonSmallSample);
  ok(!rs.compressed && sameBytes(rs.text, jsonSmallSample), 'T3-22 小数组（< jsonMinItems=12）⇒ 不折，逐字节原样');
  ok((rs.reason ?? '').length > 0, 'T3-23 不折时给出可读原因', rs.reason);
  eq(detectKind(jsonBroken), null, 'T3-24 括号不成对的假 JSON ⇒ 认不出');
  ok(compressJson('not json').folded === 0, 'T3-25 compressJson 吃非 JSON ⇒ 无折叠（不抛）');
  eq(COMPRESS_LIMITS.jsonMinItems, 12, 'T3-26 jsonMinItems=12（超 11 项才折）');
}

// ── T4 fail-open ───────────────────────────────────────────────────────
function groupT4(): void {
  console.log('\n=== T4 fail-open：未知/非结构文本 ⇒ compressed:false 且与原文逐字节相等 ===');
  const SAVE_WORDS = ['节省', '省下', '省了', '压缩率', '%', 'saved', 'Saving'];
  const assertPassthrough = (r: ReturnType<typeof safeCompress>, source: string, label: string): void => {
    ok(!r.compressed, `${label}：compressed=false`);
    ok(sameBytes(r.text, source), `${label}：text 与原文字节相等`);
    eq(r.annotations, [], `${label}：annotations 为空`);
    eq(r.folded, 0, `${label}：folded=0`);
    eq(r.savedChars, 0, `${label}：savedChars=0`);
    eq(r.dropped, '', `${label}：dropped 为空`);
    ok(typeof r.reason === 'string' && r.reason.length > 0, `${label}：给出可读原因`, r.reason);
    eq(SAVE_WORDS.filter((w) => r.text.includes(w)), [], `${label}：输出零节省字样`);
  };
  assertPassthrough(safeCompress(proseSample), proseSample, 'T4-1 无结构文本');
  // 认不出类型的 passthrough 文案已同步为六类（不枚举错）。
  const r = safeCompress(proseSample);
  ok((r.reason ?? '').includes('search') && (r.reason ?? '').includes('json'), 'T4-2 认不出类型的文案同步六类', r.reason);
  // 下面三条用 minChars:0 走**真识别路径**（否则会先被 minChars 闸拦下，测不到「认不出 ⇒ 原样」）。
  const rFew = safeCompress(searchTooFew, { minChars: 0 });
  assertPassthrough(rFew, searchTooFew, 'T4-3 search 门槛以下（minChars 放开）');
  ok((rFew.reason ?? '').includes('认不出类型'), 'T4-3b 原因在「认不出类型」而非阈值', rFew.reason);
  const rFewListing = safeCompress(listingTooFew, { minChars: 0 });
  assertPassthrough(rFewListing, listingTooFew, 'T4-4 listing 门槛以下（minChars 放开）');
  ok((rFewListing.reason ?? '').includes('认不出类型'), 'T4-4b 原因在「认不出类型」而非阈值', rFewListing.reason);
  const rBroken = safeCompress(jsonBroken, { minChars: 0 });
  assertPassthrough(rBroken, jsonBroken, 'T4-5 坏 JSON（minChars 放开）');
  ok((rBroken.reason ?? '').includes('认不出类型'), 'T4-5b 原因在「认不出类型」而非阈值', rBroken.reason);
}

// ── T5 不静默丢失 ──────────────────────────────────────────────────────
function groupT5(): void {
  console.log('\n=== T5 不静默丢失：新三类 compressed=true ⇒ dropped 非空且 dropped ⊆ 原文 ===');
  const cases: Array<[string, string]> = [
    ['T5-1 search', searchSample],
    ['T5-2 listing', listingSample],
    ['T5-3 json', jsonArraySample],
  ];
  for (const [label, source] of cases) {
    const r = safeCompress(source);
    ok(r.compressed, `${label} 有压缩`, `folded=${r.folded}`);
    ok(r.dropped.trim().length > 0, `${label} dropped 非空（要折就必须交出被折的原文）`);
    const sub = droppedSubsetOf(r.dropped, source);
    ok(sub.ok, `${label} dropped ⊆ 原文（逐行核，缺：${sub.missing || '无'}）`);
    ok(r.dropped.split('\n').length >= r.folded, `${label} dropped 行数 ≥ folded`, `${r.dropped.split('\n').length} vs ${r.folded}`);
  }
}

// ── T6 确定性与注解纪律 ─────────────────────────────────────────────────
function groupT6(): void {
  console.log('\n=== T6 确定性 + 注解纪律：两次逐字节相同 · 中文可读 · 零百分比/省账 ===');
  for (const [label, sample] of [
    ['search', searchSample],
    ['listing', listingSample],
    ['json', jsonArraySample],
  ] as const) {
    const a = safeCompress(sample);
    const b = safeCompress(sample);
    ok(sameBytes(a.text, b.text) && a.folded === b.folded, `T6-x ${label}：同输入两次逐字节相同（确定性）`);
  }
  const banned = ['%', '节省', '省下', '省了', '压缩率', '降幅'];
  for (const [label, r] of [
    ['search', safeCompress(searchSample)],
    ['listing', safeCompress(listingSample)],
    ['json', safeCompress(jsonArraySample)],
  ] as const) {
    const hit = banned.filter((w) => r.text.includes(w) || r.annotations.some((a) => a.includes(w)));
    eq(hit, [], `T6-y ${label}：输出与注解零百分比/省账字样`);
    ok(r.annotations.length > 0 && r.annotations.every((a) => /[\u4e00-\u9fa5]/.test(a)), `T6-z ${label}：annotations 是可读中文短语`);
    ok(r.annotations.every((a) => !/terminal|diff|log|search|listing|json/.test(a)), `T6-w ${label}：annotations 不泄露内部枚举名`);
  }
}

// ── T7 静态钉 ──────────────────────────────────────────────────────────
function groupT7(): void {
  console.log('\n=== T7 静态钉：单一名单 · 阈值真源 · 判定顺序 ===');
  const src = read(MODULE_REL);
  eq((src.match(/export const COMPRESS_KINDS/g) ?? []).length, 1, 'T7-1 COMPRESS_KINDS 只 export 一处（不另立第二份名单）');
  ok(src.includes("['terminal', 'diff', 'log', 'search', 'listing', 'json'] as const"), 'T7-2 名单字面量就是六类定序');

  // 判定顺序：diff > log > terminal > search > listing > json（新三类排后，不抢既有样例）。
  const order = /looksLikeDiff\(lines\)\)\s*return\s*'diff'[\s\S]*?looksLikeLog\(lines\)\)\s*return\s*'log'[\s\S]*?looksLikeTerminal\(text\)\)\s*return\s*'terminal'[\s\S]*?looksLikeSearch\(lines\)\)\s*return\s*'search'[\s\S]*?looksLikeListing\(lines\)\)\s*return\s*'listing'[\s\S]*?looksLikeJson\(text\)\)\s*return\s*'json'/;
  ok(order.test(src), 'T7-3 detectKind 判定顺序 diff>log>terminal>search>listing>json');

  // 阈值真源：N=5 两处新常量 + 占比复用 logMinRatio（不另写 0.6）。
  ok(src.includes('hits / lines.length >= COMPRESS_LIMITS.logMinRatio'), 'T7-4 search 占比复用 logMinRatio');
  ok(src.includes('items / lines.length >= COMPRESS_LIMITS.logMinRatio'), 'T7-5 listing 占比复用 logMinRatio');
  eq(
    [COMPRESS_LIMITS.searchMinLines, COMPRESS_LIMITS.listingMinLines, COMPRESS_LIMITS.jsonKeepHead, COMPRESS_LIMITS.jsonKeepTail],
    [5, 5, 5, 5],
    'T7-6 新阈值全在 COMPRESS_LIMITS（N=5 / 首尾各 5）',
  );
  // 六类都在 compress() 的 switch 里（无哑类）。
  for (const kind of COMPRESS_KINDS) {
    ok(src.includes(`case '${kind}':`), `T7-7 compress() 有 case '${kind}'`);
  }
}

function main(): void {
  console.log('\n########## zx_20261218_1 S2 · 上下文压缩扩容：三类 → 六类 ##########');
  groupT0();
  groupT1();
  groupT2();
  groupT3();
  groupT4();
  groupT5();
  groupT6();
  groupT7();
}

main();
console.log(`\n[rr_zx_20261218_1_s2] ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
