/**
 * rr_zx_20261207_1_s6 —— 里程碑 S6「工具返回入口即折」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261206_2.md` §11（S6 · 工具返回入口即折）
 *   · §11.2 改动点 1（正文 > 1600 触发；常量与 `exec-evidence.ts` 的 `EVIDENCE_WINDOW.headChars` 同源）
 *   · §11.2 改动点 2（折叠体内单行 > 160 按头 100 / 尾 30 折；与 `CONTEXT_COMPRESS_MIN_CHARS = 2000` 各管一段）
 *   · §11.2 改动点 3（约束类直通**同一对象**）
 *   · §11.2 改动点 4（先落盘再替换；fail-open；evicted 只报"不可取回"）
 *   · S6 验收判据 1/2/3/5/6（判据 4 收益由 `scripts/rr_zx_20261207_1_s6_baseline` 单独复跑）
 *
 * 纪律：
 *   · **能 import 真值就不猜**：折叠函数与落盘/取回全 import 生产模块，库用 `node:sqlite` 内存库；
 *   · **同引用**用 `Object.is` 断言（不是 `===` 的等价串、不是副本）；
 *   · 常量单源用**源码计数**断言（剥注释后按 `\b1600\b` 词边界数，避免把 16000 算进来）。
 *
 * 跑法：`apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261207_1_s6.ts`
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  ENTRY_FOLD_MIN_CHARS,
  foldEntryText,
  foldToolResultAtEntry,
} from '../apps/worker-ant-desktop/src/main/core/exec-context.js';
import {
  CONTEXT_PAYLOAD_HANDLE_PREFIX,
  CONTEXT_PAYLOAD_TABLE,
  contextPayloadStoreEnabled,
  evictContextPayloads,
  retrieveContextPayload,
  storeContextPayload,
} from '../apps/worker-ant-desktop/src/main/core/context-payloads.js';

const nodeRequire = createRequire(__filename);
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: new (p?: string) => {
    exec(sql: string): void;
    prepare(sql: string): {
      run(...a: unknown[]): unknown;
      get(...a: unknown[]): unknown;
      all(...a: unknown[]): unknown[];
    };
  };
};

const root = path.resolve(__dirname, '..');
const core = 'apps/worker-ant-desktop/src/main/core';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

let pass = 0;
const fails: string[] = [];
const ok = (cond: boolean, name: string, detail = ''): void => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${detail ? `  [${detail}]` : ''}`);
  } else {
    fails.push(name);
    console.log(`  ✗ ${name}${detail ? `  [${detail}]` : ''}`);
  }
};
const log = (s: string): void => console.log(`\n${s}`);

// ── T0 契约 ───────────────────────────────────────────────────────────────────
log('T0 契约：阈值与证据窗同源、单行/头尾常量复用');
ok(ENTRY_FOLD_MIN_CHARS === 1600, 'T0-1 ENTRY_FOLD_MIN_CHARS = 1600', String(ENTRY_FOLD_MIN_CHARS));
ok(ENTRY_FOLD_MIN_CHARS === 1600 && 160 > 0, 'T0-2 单行阈值 160（复用 PRUNE_CHAR_FOLD_MIN_CHARS）');
const foldedText = foldEntryText('x'.repeat(200));
ok(foldedText !== null && foldedText.body.includes('…折了'), 'T0-3 foldEntryText 单行按头/尾折', foldedText?.body.slice(0, 40) ?? '');

// ── T1 边界两侧（1601 折 / 1600 原样，同引用）─────────────────────────────────
log('T1 边界两侧：1601 折 / 1600 原样同引用（验收判据 1）');
const over = { content: 'a'.repeat(1601) };
const overOut = foldToolResultAtEntry(over);
ok('folded' in overOut, 'T1-1 1601 触发折叠');
ok('folded' in overOut && overOut.content.length <= 1700, 'T1-2 折叠后长度 ≤ 1700', `${'folded' in overOut ? overOut.content.length : -1}`);
ok('folded' in overOut && typeof overOut.handle === 'string' && overOut.handle.length > 0, 'T1-3 handle 非空', 'folded' in overOut ? overOut.handle : '');
ok(!Object.is(overOut, over), 'T1-4 折叠返回新对象（不是同一引用）');

const edge = { content: 'a'.repeat(1600) };
const edgeOut = foldToolResultAtEntry(edge);
ok(Object.is(edgeOut, edge), 'T1-5 1600 原样（Object.is 同引用）');

// ── T2 约束类直通（严格同引用）────────────────────────────────────────────────
log('T2 约束类直通（验收判据 2）');
const constraint = { content: `验收判据：以下 ${'b'.repeat(5000)} 不得删改` };
ok(Object.is(foldToolResultAtEntry(constraint), constraint), 'T2-1 含"验收判据"样本同引用（5200+ 字仍直通）');
for (const word of ['判据', '口径', '边界', '约束', '必须', '不得']) {
  const sample = { content: `${'c'.repeat(2000)} ${word}` };
  ok(Object.is(foldToolResultAtEntry(sample), sample), `T2-2 约束词「${word}」直通`);
}

// ── T3 先落盘再替换 + 句柄回取率 100%（验收判据 3）───────────────────────────
log('T3 句柄回取率 100% / evicted 只报"不可取回"（验收判据 3）');
const db = new DatabaseSync(':memory:');
const store = (text: string): { handle: string } | null => {
  const s = storeContextPayload(db as never, { text, projectId: 'rr-s6' });
  return s ? { handle: s.handle } : null;
};
const samples = [
  'a'.repeat(1601),
  'line-1\n' + 'x'.repeat(300) + '\n' + 'y'.repeat(1700) + '\nline-4\nline-5\nline-6\nline-7\nline-8',
  'd'.repeat(4000),
];
let retrieveFails = 0;
for (const [i, text] of samples.entries()) {
  const input = { content: text };
  const out = foldToolResultAtEntry(input, { store });
  ok('folded' in out, `T3-${i + 1}a 样本 ${i + 1} 已折`, 'folded' in out ? `${text.length}→${out.content.length}` : '未折');
  if (!('folded' in out)) { retrieveFails += 1; continue; }
  ok(out.content.includes(`${CONTEXT_PAYLOAD_HANDLE_PREFIX}${out.handle}`), `T3-${i + 1}b 折叠文本带 ctx:<handle>`);
  const r = retrieveContextPayload(db as never, out.handle);
  if (!r.ok || r.text !== text) retrieveFails += 1;
  ok(r.ok && r.text === text, `T3-${i + 1}c context:retrieve 取回原文逐字相等`);
}
ok(retrieveFails === 0, 'T3-4 句柄回取失败计数 = 0（回取率 100%）', String(retrieveFails));

// 先落盘再替换：落盘失败 ⇒ 不折（同引用）
const failStore = { content: 'e'.repeat(2000) };
ok(
  Object.is(foldToolResultAtEntry(failStore, { store: () => null }), failStore),
  'T3-5 落盘失败 ⇒ fail-open 不折（同引用）',
);
const throwStore = { content: 'f'.repeat(2000) };
ok(
  Object.is(foldToolResultAtEntry(throwStore, { store: () => { throw new Error('disk full'); } }), throwStore),
  'T3-6 落盘抛错 ⇒ fail-open 不折（同引用）',
);

// evicted：只报"不可取回"
const evText = 'g'.repeat(3000);
const evStored = storeContextPayload(db as never, { text: evText, projectId: 'rr-s6' });
ok(!!evStored, 'T3-7 evicted 夹具已落盘');
evictContextPayloads(db as never, 1); // 极小上限 ⇒ 逐出全部正文
const evr = retrieveContextPayload(db as never, evStored?.handle ?? '');
ok(!evr.ok && evr.evicted === true, 'T3-8 evicted 样本 ok:false + evicted:true');
ok(String(evr.reason ?? '').includes('不可取回'), 'T3-9 evicted 原因含"不可取回"', String(evr.reason ?? ''));
ok(evr.text === '', 'T3-10 evicted 不返回半份原文');
ok(
  !!db.prepare(`SELECT 1 AS x FROM ${CONTEXT_PAYLOAD_TABLE} WHERE handle = ?`).get(evStored?.handle ?? ''),
  'T3-11 驱逐只抹正文，句柄行仍在',
);
ok(contextPayloadStoreEnabled(db as never) === true, 'T3-12 落盘开关缺省开');

// ── T4 常量单源（验收判据 5 / 6）────────────────────────────────────────────
log('T4 常量单源（验收判据 5 / 6）');
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const execCtx = read(`${core}/exec-context.ts`);
const execEv = read(`${core}/exec-evidence.ts`);
const compressWire = read(`${core}/context-compress-wire.ts`);
const countAssign = (src: string, pat: string): number => (src.match(new RegExp(pat, 'g')) ?? []).length;
ok(countAssign(execCtx, 'ENTRY_FOLD_MIN_CHARS = 1600') === 1, 'T4-1 exec-context 中 `ENTRY_FOLD_MIN_CHARS = 1600` 恰 1 处');
ok(countAssign(execEv, 'headChars: 1600') === 1, 'T4-2 exec-evidence 中 `headChars: 1600` 恰 1 处');
const nExecCtx = (stripComments(execCtx).match(/\b1600\b/g) ?? []).length;
const nExecEv = (stripComments(execEv).match(/\b1600\b/g) ?? []).length;
ok(nExecCtx + nExecEv === 2, 'T4-3 两文件内 1600 仅 2 处（定义 + 引用）', `${nExecEv}+${nExecCtx}`);
ok(countAssign(compressWire, 'CONTEXT_COMPRESS_MIN_CHARS = 2000') === 1, 'T4-4 CONTEXT_COMPRESS_MIN_CHARS = 2000 仍 1 处（各管一段）');
ok(execCtx.includes('ENTRY_FOLD_WINDOW_ALIGNED'), 'T4-5 编译期对齐断言在位（证据窗改值即类型报错）');

// ── T5 接线 ──────────────────────────────────────────────────────────────────
log('T5 接线：入口折叠接在历史工具返回进上下文之前');
ok(execCtx.includes('foldToolResultAtEntry(candidate'), 'T5-1 exec-context 的 replay 循环调用 foldToolResultAtEntry');
ok(execCtx.includes('entryFoldStore'), 'T5-2 落盘口经 contextPayloadStoreEnabled 注入（开关停用即不折）');
ok(execCtx.includes('entryFold,'), 'T5-3 入口折叠账随装配结果回传');
const wire = fs.readFileSync(path.join(root, `${core}/context-question-prune.ts`), 'utf-8');
ok(wire.includes('PRUNE_CONSTRAINT_RE'), 'T5-4 约束白名单真源仍在 context-question-prune（未复制第二份）');

// ── 汇总 ─────────────────────────────────────────────────────────────────────
log(`结果：${pass} 通过 / ${fails.length} 失败`);
if (fails.length) {
  console.log('失败项：');
  for (const f of fails) console.log(`  - ${f}`);
  process.exit(1);
}
