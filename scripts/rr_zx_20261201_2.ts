/**
 * zx_20261130_2 S2（批三 · 全景）受控回归 —— 再巩固留痕（「谁把我改了」说得清）。
 *
 * 钉住四件事：
 *   N 非空判据：写侧把新证据 id 记进 `context_json.reconsolidated_from`，读口 `memoryDetail`
 *            如实还原 `reconsolidatedCount` 与 `reconsolidatedFrom`（含 80 字预览 + 时刻）；
 *   L 熔断同源：连写 4 次，计数仍为 `RECONSOLIDATION_MAX`（=3）、来源数组长度仍为 3、**保留最近 3**；
 *            计数熔断与数组截断**同一把这个上限**（`appendReconsolidationSource` 纯函数一处实现）；
 *   T 墓碑标记：来源记忆已进墓碑（`memory_type='deleted'` 且正文清空）⇒ 详情标 `tombstoned:true`，
 *            预览留空——如实标注不隐藏；
 *   M 零次数 & 接线：0 次重构 ⇒ `reconsolidatedCount=0`、`reconsolidatedFrom=[]`（界面据此不显示该节）；
 *            渲染层只读 main 侧字段、不重算熔断；详情读口零写库（只读卫生）。
 *
 * 纪律：零网络 / 零 electron / 零 better-sqlite3（`node:sqlite` 自建最小 DDL，字段形状照抄生产）；
 *   断言只做取值相等与包含关系，不抄分数幻数。写侧的「追加+截断」直接引**生产**纯函数，不另造等价物。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {
  RECONSOLIDATION_MAX,
  appendReconsolidationSource,
} from '../apps/worker-ant-desktop/src/main/core/memory-manager.js';
import { memoryDetail, type MemoryAdminDb } from '../apps/worker-ant-desktop/src/main/core/memory-admin.js';
import { stripKeepingLines } from './lib/rr-pins.js';

const SELF_ROUND = /^rr_(zx_\d{8}(?:_\d+)?)/.exec(path.basename(__filename, '.ts'))?.[1] ?? '';
const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}

/** 建最小 `wa_memories` / `wa_projects`（列形状照抄生产详情读口所需）。 */
function fixtureDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE wa_memories (
      id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, content TEXT, memory_type TEXT,
      importance REAL DEFAULT 0.5, reasoning TEXT DEFAULT '', source TEXT DEFAULT 'agent_execution',
      user_id TEXT DEFAULT '', valence TEXT DEFAULT 'neutral', context_json TEXT DEFAULT '{}',
      created_at TEXT, updated_at TEXT, use_count INTEGER DEFAULT 0, last_used_at TEXT,
      last_injected_at TEXT, injected_count INTEGER DEFAULT 0,
      success_count INTEGER DEFAULT 0, failure_count INTEGER DEFAULT 0, is_exemplar INTEGER DEFAULT 0,
      similar_to TEXT DEFAULT '', deleted_at TEXT, deleted_reason TEXT DEFAULT ''
    );
  `);
  return d;
}

function ins(
  d: DatabaseSync,
  row: { id: string; content: string; type?: string; ctx?: string; at?: string },
): void {
  d.prepare(`INSERT INTO wa_memories (id, content, memory_type, context_json, created_at)
             VALUES (?, ?, ?, ?, ?)`).run(
    row.id, row.content, row.type ?? 'semantic', row.ctx ?? '{}', row.at ?? '2026-11-01 00:00:00',
  );
}

// ══════════════════════════════════════════════════════════════════════
// N 非空判据（读口如实还原）
// ══════════════════════════════════════════════════════════════════════

function sectionN(): void {
  console.log('\n【N】非空判据（写一次 ⇒ 读口如实还原）');

  // N-1 纯函数：追加一条新证据 id
  eq(appendReconsolidationSource([], 'ev-1'), ['ev-1'], 'N-1 空数组追加一条 ⇒ [ev-1]');

  const d = fixtureDb();
  // 源记忆（真源，可回查）
  ins(d, { id: 'ev-1', content: '这是一条被用作新证据的记忆正文，用来验证 80 字预览与时刻回查。', at: '2026-11-02 03:04:05' });
  // 目标记忆：被重构 1 次，来源 = ev-1
  ins(d, {
    id: 'target', content: '被改写后的旧记忆',
    ctx: JSON.stringify({ reconsolidated_count: 1, reconsolidated_from: ['ev-1'] }),
  });

  const detail = memoryDetail(d as unknown as MemoryAdminDb, 'target');
  ok(!!detail, 'N-2 `memoryDetail` 取到目标记忆');
  eq(detail?.reconsolidatedCount, 1, 'N-3 ★计数如实还原 = 1');
  eq(detail?.reconsolidatedFrom.length, 1, 'N-4 ★来源数组长度 = 1');
  eq(detail?.reconsolidatedFrom[0]?.id, 'ev-1', 'N-5 来源 id 原样');
  eq(detail?.reconsolidatedFrom[0]?.tombstoned, false, 'N-6 源记忆存活 ⇒ 非墓碑');
  ok((detail?.reconsolidatedFrom[0]?.contentPreview ?? '').length > 0,
    'N-7 ★命中源记忆 ⇒ 有 80 字预览', detail?.reconsolidatedFrom[0]?.contentPreview);
  ok((detail?.reconsolidatedFrom[0]?.contentPreview ?? '').length <= 80, 'N-8 预览不超过 80 字');
  eq(detail?.reconsolidatedFrom[0]?.at, '2026-11-02 03:04:05', 'N-9 时刻原样回查');
}

// ══════════════════════════════════════════════════════════════════════
// L 熔断同源（连写 4 次仍为 3、保留最近 3）
// ══════════════════════════════════════════════════════════════════════

function sectionL(): void {
  console.log('\n【L】熔断同源（上限单一来源）');

  eq(RECONSOLIDATION_MAX, 3, 'L-1 上限常量 = 3（值不变，不改生产行为）');

  // 用生产纯函数模拟连写 4 次：每次追加一条新证据
  let from: string[] = [];
  for (const id of ['a', 'b', 'c', 'd']) from = appendReconsolidationSource(from, id);
  eq(from.length, RECONSOLIDATION_MAX, 'L-2 ★连写 4 次 ⇒ 来源数组长度仍 = 上限 3');
  eq(from, ['b', 'c', 'd'], 'L-3 ★超出丢最早，保留最近 3 条（b/c/d）');

  // 计数与数组上限同源：源码里熔断 guard 与数组截断都用 RECONSOLIDATION_MAX，不各写字面量
  const mm = readCode('apps/worker-ant-desktop/src/main/core/memory-manager.ts');
  ok(/>= RECONSOLIDATION_MAX/.test(mm), 'L-4 ★计数熔断用上限常量（不是字面量 3）');
  ok(/slice\(-RECONSOLIDATION_MAX\)/.test(mm), 'L-5 ★来源数组截断用同一上限常量（同源）');
  ok(!/_reconsolidatedCount\(older\)\s*>=\s*3/.test(mm), 'L-6 旧的字面量熔断已改（无 `>= 3` 硬编码）');
  ok(/export function appendReconsolidationSource/.test(mm), 'L-7 追加+截断是导出纯函数（读/写/回归同引一处）');
}

// ══════════════════════════════════════════════════════════════════════
// T 墓碑标记（源记忆已进墓碑 ⇒ tombstoned:true）
// ══════════════════════════════════════════════════════════════════════

function sectionT(): void {
  console.log('\n【T】墓碑标记（如实标注不隐藏）');

  const d = fixtureDb();
  // 来源记忆已进墓碑：memory_type='deleted'，正文已清空
  ins(d, { id: 'ev-dead', content: '', type: 'deleted' });
  // 另一个来源 id 根本不存在（已物理删/夹具缺）
  // 目标记忆：来源 = [ev-dead, ev-ghost]
  ins(d, {
    id: 'target2', content: '被改写后的旧记忆',
    ctx: JSON.stringify({ reconsolidated_count: 2, reconsolidated_from: ['ev-dead', 'ev-ghost'] }),
  });

  const detail = memoryDetail(d as unknown as MemoryAdminDb, 'target2');
  eq(detail?.reconsolidatedCount, 2, 'T-1 计数如实还原 = 2');
  eq(detail?.reconsolidatedFrom.length, 2, 'T-2 两个来源都在（不因查不到而丢）');
  const dead = detail?.reconsolidatedFrom.find((x) => x.id === 'ev-dead');
  const ghost = detail?.reconsolidatedFrom.find((x) => x.id === 'ev-ghost');
  eq(dead?.tombstoned, true, 'T-3 ★源记忆已进墓碑 ⇒ tombstoned:true');
  eq(dead?.contentPreview, '', 'T-4 墓碑来源预览留空（不拿空串冒充内容）');
  eq(ghost?.tombstoned, true, 'T-5 ★查不到的来源 id ⇒ 同样 tombstoned:true（读不到就当查不到）');
  eq(ghost?.contentPreview, '', 'T-6 查不到来源预览留空');
}

// ══════════════════════════════════════════════════════════════════════
// M 零次数 & 接线 & 只读卫生
// ══════════════════════════════════════════════════════════════════════

function sectionM(): void {
  console.log('\n【M】零次数 & 接线 & 只读卫生');

  const d = fixtureDb();
  ins(d, { id: 'plain', content: '从未被重构的一条', ctx: '{}' });
  const detail = memoryDetail(d as unknown as MemoryAdminDb, 'plain');
  eq(detail?.reconsolidatedCount, 0, 'M-1 ★0 次重构 ⇒ 计数 0');
  eq(detail?.reconsolidatedFrom, [], 'M-2 ★0 次重构 ⇒ 来源空数组（界面据此不显示该节）');

  // 坏 context_json ⇒ 不崩、按 0 次
  const d2 = fixtureDb();
  ins(d2, { id: 'bad', content: '坏上下文', ctx: '不是 JSON' });
  let threw = false;
  let d2detail: ReturnType<typeof memoryDetail> = null;
  try { d2detail = memoryDetail(d2 as unknown as MemoryAdminDb, 'bad'); } catch { threw = true; }
  ok(!threw, 'M-3 ★坏 context_json ⇒ 不崩');
  eq([d2detail?.reconsolidatedCount, d2detail?.reconsolidatedFrom], [0, []], 'M-4 坏上下文按 0 次、空来源处理');

  // 渲染层接线：出现「重构痕迹」且读 main 侧字段、不重算上限
  const page = readCode('apps/worker-ant-desktop/renderer/src/pages/MemoriesPage.tsx');
  const markerCount = (page.match(/重构痕迹/g) ?? []).length;
  eq(markerCount, 1, 'M-5 ★详情抽屉恰一处「重构痕迹」');
  ok(page.includes('detail.reconsolidatedCount') && page.includes('detail.reconsolidatedFrom'),
    'M-6 ★渲染层读 main 侧 `reconsolidatedCount` / `reconsolidatedFrom`（不重查库）');
  ok(/detail\.reconsolidatedCount\s*>=\s*1/.test(page), 'M-7 ≥1 次才显示该节（0 次不占版面）');
  ok(page.includes('源记忆已进墓碑'), 'M-8 墓碑来源如实标注（不隐藏）');
  ok(!/RECONSOLIDATION_MAX/.test(page), 'M-9 渲染层不引上限常量（不重算熔断）');

  // 只读卫生：详情读口只 SELECT，不写库
  const admin = readCode('apps/worker-ant-desktop/src/main/core/memory-admin.ts');
  ok(/function buildReconsolidatedFrom/.test(admin), 'M-10 来源回查是独立函数');
  ok(/SELECT content, created_at, memory_type FROM wa_memories WHERE id = \?/.test(admin),
    'M-11 ★来源回查只 SELECT（只读）');

  // 写侧：`reconsolidated_from` 写 + 读两处都在（grep ≥2 依据）
  const mm = readCode('apps/worker-ant-desktop/src/main/core/memory-manager.ts');
  ok((mm.match(/reconsolidated_from/g) ?? []).length >= 2, 'M-12 ★写侧 `reconsolidated_from` 写+读各一处（≥2）');
}

// ══════════════════════════════════════════════════════════════════════
// H 收口卫生
// ══════════════════════════════════════════════════════════════════════

function sectionH(): void {
  console.log('\n【H】收口卫生');

  ok(/^zx_\d{8}(?:_\d+)?$/.test(SELF_ROUND), 'H-1 本轮标识由载体自名派生且格式合法', SELF_ROUND);

  const selfLines = stripKeepingLines(fs.readFileSync(__filename, 'utf-8'));
  const dud = selfLines
    .map((line, i) => ({ line, i }))
    .filter(({ line }) => /(?:eq\([^,)]*,\s*|===?\s*|!==?\s*)'zx_\d{8}(?:_\d+)?'/.test(line));
  ok(dud.length === 0, 'H-2 本套件无「只为下一轮」字面量', dud.map((x) => `${x.i + 1}:${x.line.trim()}`).join(' | '));

  const selfText = fs.readFileSync(__filename, 'utf-8');
  ok(!/fs\.write/.test(selfText) && !/'w'\)/.test(selfText), 'H-3 本套件只读（不写盘，不造方案文件）');
  const badGlyphs = [0x2717, 0x2713].map((c) => String.fromCodePoint(c));
  ok(!badGlyphs.some((g) => selfText.includes(g)), 'H-4 本套件文案无失败/通过字形（全量汇总器按失败字形计数）');
  ok(/通过 \/ .*失败/.test(selfText), 'H-5 收尾行如实印出断言数（通过 / 失败）');
}

function main(): void {
  console.log(`rr_${SELF_ROUND} 受控回归（S2：再巩固留痕）`);
  sectionN();
  sectionL();
  sectionT();
  sectionM();
  sectionH();
  console.log(`\n${fail === 0 ? 'OK' : 'FAIL'} rr_${SELF_ROUND}: ${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
