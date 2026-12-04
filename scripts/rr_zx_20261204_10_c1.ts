/**
 * rr_zx_20261204_10_c1 —— S6「确定性压缩层接线（先 shadow）」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261204_10.md` §7 S6。
 * 基线：`context-compress.ts` 全仓只有 `rr_zx_20261204_8_s5.ts` 引用，生产路径零调用点
 *   （`S6_回填.md` §85 自认「S5 压缩产物 dropped 的落盘接线未做」）。
 *
 * 本套件守六件事：
 *   A shadow：只记账、模型输入逐字不变
 *   B on：消息变短、原文按句柄可取回且 sha256 相等
 *   C off：完全不压
 *   D fail-open：认不出/压不小/落盘失败 ⇒ 原文逐字返回
 *   E 接线：exec-context 真的调用压缩层（不是只在 rr 里）
 *   F 设置：三态读写口可见；账落 context_json.context_compress 且保留兄弟键
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  compressKeptHistory,
  readContextCompressMode,
  writeContextCompressStats,
} from '../apps/worker-ant-desktop/src/main/core/context-compress-wire.js';
import { CONTEXT_PAYLOAD_DDL, retrieveContextPayload } from '../apps/worker-ant-desktop/src/main/core/context-payloads.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function short(s: string): string {
  return s.length > 160 ? `${s.slice(0, 160)}…(${s.length})` : s;
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${short(a)} vs ${short(e)}`);
}

const ROOT = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf-8');

function makeDb(): any {
  const db = new DatabaseSync(':memory:') as any;
  db.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT)');
  db.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
  db.exec(CONTEXT_PAYLOAD_DDL);
  db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t1', JSON.stringify({ keep_me: 'sibling' }));
  return db;
}
function bigLog(lines = 6000): string {
  return Array.from({ length: lines }, (_, i) => `2026-12-04T09:00:${String(i % 60).padStart(2, '0')}Z INFO [worker] repeated noise line ${'x'.repeat(20)}`).join('\n');
}
function keptOf(text: string): Array<{ role: string; content: string }> {
  return [{ role: 'user', content: text }, { role: 'assistant', content: '普通回复，不含日志' }];
}

function groupA(): void {
  const db = makeDb();
  const text = bigLog();
  const handles: any[] = [];
  const r = compressKeptHistory(db, 'p1', keptOf(text), 'shadow', handles);
  eq(r.kept[0]?.content, text, 'A1 shadow 下消息逐字不变');
  ok(r.stats.compressed > 0, 'A2 shadow 仍计算并记账 compressed>0', String(r.stats.compressed));
  eq(r.stats.mode, 'shadow', 'A3 mode=shadow 一起入账');
  eq(handles.length, 0, 'A4 shadow 不落盘、不产生句柄');
  ok(r.stats.foldedChars < r.stats.rawChars, 'A5 账上有 raw/folded 对比', `${r.stats.rawChars}->${r.stats.foldedChars}`);
}

function groupB(): void {
  const db = makeDb();
  const text = bigLog();
  const handles: any[] = [];
  const r = compressKeptHistory(db, 'p1', keptOf(text), 'on', handles);
  const out = String(r.kept[0]?.content);
  ok(out.length < text.length, 'B1 on 下消息变短', `${text.length}->${out.length}`);
  ok(out.includes('ctx:'), 'B2 折叠文本带句柄提示');
  eq(handles.length, 1, 'B3 产出一个原文句柄');
  const handle = String(handles[0]?.handle ?? '');
  const got = retrieveContextPayload(db, handle);
  eq(got.ok, true, 'B4 句柄可取回');
  eq(got.text, text, 'B5 取回原文逐字相等');
  eq(got.sha256.length, 64, 'B6 sha256 长度 64');
  eq(r.kept[1]?.content, '普通回复，不含日志', 'B7 不该命中的消息逐字不变');
}

function groupC(): void {
  const db = makeDb();
  const text = bigLog();
  const r = compressKeptHistory(db, 'p1', keptOf(text), 'off', []);
  eq(r.kept[0]?.content, text, 'C1 off 不压');
  eq(r.stats.compressed, 0, 'C2 off 不记压缩数');
}

function groupD(): void {
  const db = makeDb();
  const plain = [{ role: 'user', content: '这是一段普通对话，不是日志也不是 diff。'.repeat(200) }];
  const r1 = compressKeptHistory(db, 'p1', plain, 'on', []);
  eq(r1.kept[0]?.content, plain[0]!.content, 'D1 认不出类型 ⇒ 原文逐字返回');
  eq(r1.stats.applied, 0, 'D2 未应用任何替换');

  // 落盘失败（建表/写库全抛）⇒ 不替换
  const db2 = makeDb();
  const broken = {
    prepare: db2.prepare.bind(db2),
    exec: () => { throw new Error('storage down'); },
  };
  const r2 = compressKeptHistory(broken as any, 'p1', keptOf(bigLog()), 'on', []);
  eq(r2.kept[0]?.content, bigLog(), 'D3 落盘失败 ⇒ fail-open 原文不变');
  eq(r2.stats.applied, 0, 'D4 落盘失败不记 applied');

  // 整体停用口 `context.payload_store=0`：不得落盘、不得替换（与历史尾部落盘同口径）。
  const db3 = makeDb();
  db3.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)').run('context.payload_store', '0');
  const r3 = compressKeptHistory(db3, 'p1', keptOf(bigLog()), 'on', []);
  eq(r3.kept[0]?.content, bigLog(), 'D5 落盘开关关 ⇒ 原文逐字不变');
  eq(r3.stats.applied, 0, 'D6 落盘开关关不记 applied');
  ok(r3.stats.compressed > 0, 'D7 仍如实记「可折」数（不是假装没识别）', String(r3.stats.compressed));
}

function groupE(): void {
  const exec = read('apps/worker-ant-desktop/src/main/core/exec-context.ts');
  ok(exec.includes('compressKeptHistory('), 'E1 exec-context 真调用压缩层');
  ok(exec.includes('readContextCompressMode('), 'E2 读三态设置（off/shadow/on）');
  ok(exec.includes('writeContextCompressStats('), 'E3 压缩账落 context_json');
  const src = read('apps/worker-ant-desktop/src/main/core/context-compress.ts');
  ok(/export function safeCompress/.test(src), 'E4 safeCompress 仍是唯一 fail-open 入口');
}

function groupF(): void {
  const db = makeDb();
  db.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)').run('engine.context_compress_wire', 'on');
  eq(readContextCompressMode(db), 'on', 'F1 读回 on');
  db.prepare("UPDATE wa_settings SET value = 'ofb' WHERE key = 'engine.context_compress_wire'").run();
  eq(readContextCompressMode(db), 'shadow', 'F2 脏值回落 shadow');
  const s = read('apps/worker-ant-desktop/renderer/src/pages/SettingsPage.tsx');
  ok(s.includes('engine.context_compress_wire'), 'F3 设置页有读写键');
  ok(s.includes('确定性压缩') || s.includes('上下文压缩'), 'F4 设置页有可见卡片');

  const r = compressKeptHistory(db, 'p1', keptOf(bigLog()), 'shadow', []);
  writeContextCompressStats(db, 't1', r.stats);
  const ctx = JSON.parse(String((db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as any).context_json));
  eq(ctx.keep_me, 'sibling', 'F5 压缩账合并写保留兄弟键');
  eq(ctx.context_compress.mode, 'shadow', 'F6 context_compress 账已落库');

  // on 的替换不变量：连同句柄提示一起算必须更短（防「折完反而更长」+ foldedChars 低报）。
  const wire = read('apps/worker-ant-desktop/src/main/core/context-compress-wire.ts');
  ok(/next\.length\s*>=\s*content\.length/.test(wire), 'F7 on 模式只在「折叠文本 + 句柄提示」仍更短时才替换');
}

function main(): void {
  console.log('\n=== zx_20261204_10 S6 · 确定性压缩层接线（先 shadow） ===');
  groupA();
  groupB();
  groupC();
  groupD();
  groupE();
  groupF();
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261204_10_c1: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
