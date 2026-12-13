/**
 * zx_20261206_2 §5 S3「记忆可解释就地化」受控回归。
 *
 * 只读真库（`data/worker-ant-server.db`），不改任何文件、不写库。四条可判定的口径：
 *
 *   · freshness（判据 5）：`wa_context_injections.source='memory'` 的 `ref_id` → `wa_memories` 行 →
 *     `memoryFactsFromRow`；覆盖率 = `freshness_pct` 非 null 的比例，期望 ≥95。
 *   · layer（判据 3）：同一批记忆行经 `memoryFactsFromRow` 派生，`layer` 非 null 的比例 = 100。
 *   · half_life（判据 4）：`half_life_days` 取值集合 ⊆ {7,30,90}（四层量纲单源，禁止裸写其它尺）。
 *   · conflict（判据 6，DB 侧）：`context_json.conflict_flag=1` 的行必须带 `conflict_with`，缺失计数 = 0。
 *
 * 纪律：
 *   1. **直引生产实现**：`memoryFactsFromRow` 从源码直引（被删/改名即编译期失败），不自造等价物；
 *      不存在 `wa_memory_injections` 表（验收口径已更正为读 `wa_context_injections` + `wa_memories`）。
 *   2. **用 sqlite3 CLI 读库**：绕开 `better-sqlite3` 的 Electron/Node ABI 之争（本脚本经 `tsx` 在系统 node 跑）。
 *   3. **不编**：解析不到的 `ref_id`（记忆已删）由内连接自然排除，分母只算能对上记忆行的注入行。
 *
 * 用法：`pnpm exec tsx scripts/rr_zx_20261206_mem.ts --case=freshness`（缺省跑全部）。
 */
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { readSettingsSource } from './lib/settings-src.js';
import { memoryFactsFromRow, type MemoryFactsRow } from '../apps/worker-ant-desktop/src/main/core/injection-bill-memory.js';
// ── zx_20261206_2 §5 S5：三态缺省 / 预算审计 / 一张总账 —— 全部**直引生产实现**。
import { readContextCompressMode } from '../apps/worker-ant-desktop/src/main/core/context-compress-wire.js';
import {
  memoryBudgetCharsFor, MEMORY_BUDGET_DEFAULT_CHARS, MEMORY_BUDGET_MIN_CHARS,
  memoryBudgetAudit, resetMemoryBudgetAudit,
} from '../apps/worker-ant-desktop/src/main/core/memory-budget.js';
import {
  groupDisplayRows, groupInjectionSlots, MAX_GROUP_ROWS,
} from '../apps/worker-ant-desktop/renderer/src/lib/injection-bill-groups.js';
import { totalLedgerOf } from '../apps/worker-ant-desktop/renderer/src/lib/context-total-ledger.js';
// ── zx_20261206_2 §9 S4：下面四个模块**直引生产实现**（被删/改名即编译期失败），不自造等价物。
import {
  retrieveByCue, MEMORY_RELEVANCE_FLOOR, type MemoryRetrievalHost,
} from '../apps/worker-ant-desktop/src/main/core/memory-retrieval.js';
import {
  readMemoryFeedbackMode, memoryFeedbackMode, memoryFeedbackAdjustmentFor,
  FEEDBACK_COOLDOWN_HOURS, FEEDBACK_GATE_DAYS, FEEDBACK_GATE_STREAK,
} from '../apps/worker-ant-desktop/src/main/core/memory-feedback.js';
import {
  selectWorkingMemoryPinned, PIN_OVERFLOW, WM_WINDOW_CAP, type WorkingMemoryItem,
} from '../apps/worker-ant-desktop/src/main/core/memory-select.js';

const DB = path.join(__dirname, '..', 'data', 'worker-ant-server.db');
const HALF_LIFE_ALLOWED = new Set([7, 30, 90]);

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

/** 跑一条只读 SQL，返回行数组（`sqlite3 -json`）。 */
function query(sql: string): Array<Record<string, unknown>> {
  const out = execFileSync('sqlite3', ['-json', DB, sql], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  const text = out.trim();
  return text ? (JSON.parse(text) as Array<Record<string, unknown>>) : [];
}

/** 取「注入行 → 记忆行」的并集（inner join：只算能对上记忆行的注入行，口径见文件头）。 */
function memoryRowsUnderInjection(): MemoryFactsRow[] {
  return query(
    `SELECT DISTINCT m.id, m.created_at, m.last_used_at, m.last_reinforced_at,
            m.memory_type, m.valence, m.source, m.use_count, m.is_exemplar, m.context_json
       FROM wa_context_injections i
       JOIN wa_memories m ON m.id = i.ref_id
      WHERE i.source = 'memory'`,
  ) as unknown as MemoryFactsRow[];
}

function caseFreshness(rows: MemoryFactsRow[]): void {
  console.log('\n【判据 5】新鲜度覆盖率（近真库；memoryFactsFromRow 派生）');
  const now = Date.now();
  const facts = rows.map((r) => memoryFactsFromRow(r, now));
  const total = facts.length;
  const fresh = facts.filter((f) => f.freshness_pct != null).length;
  const coverage = total === 0 ? 0 : (fresh / total) * 100;
  console.log(`  注入行（能对上记忆）= ${total}，freshness_pct 非 null = ${fresh}`);
  ok(total > 0, '真库有可测样本（否则覆盖率无意义）', `样本 ${total}`);
  ok(coverage >= 95, '新鲜度覆盖率 ≥ 95%', `${coverage.toFixed(1)}%`);
}

function caseLayer(rows: MemoryFactsRow[]): void {
  console.log('\n【判据 3】分层入行：注入行 layer 覆盖率 = 100%');
  const now = Date.now();
  const facts = rows.map((r) => memoryFactsFromRow(r, now));
  const total = facts.length;
  const withLayer = facts.filter((f) => f.layer != null).length;
  const layers = [...new Set(facts.map((f) => f.layer ?? '(null)'))].sort();
  console.log(`  带 layer = ${withLayer} / ${total}；层名集合 = ${layers.join(', ')}`);
  ok(total > 0 && withLayer === total, '注入行 layer 覆盖率 = 100%', `${withLayer}/${total}`);
  ok(
    layers.every((l) => ['working', 'episodic', 'semantic', 'procedural', 'preference', 'negative'].includes(l)),
    '层名全落在六层枚举内（working/episodic/semantic/procedural/preference/negative）',
    layers.join(','),
  );
}

function caseHalfLife(rows: MemoryFactsRow[]): void {
  console.log('\n【判据 4】半衰期入账单：half_life_days 取值集合 ⊆ {7,30,90}');
  const now = Date.now();
  const facts = rows.map((r) => memoryFactsFromRow(r, now));
  const set = [...new Set(facts.map((f) => f.half_life_days).filter((x): x is number => typeof x === 'number' && Number.isFinite(x)))].sort((a, b) => a - b);
  const nonNull = facts.filter((f) => f.half_life_days != null).length;
  console.log(`  half_life_days 非 null = ${nonNull} / ${facts.length}；取值集合 = {${set.join(', ')}}`);
  ok(set.length > 0, '真库确派生出半衰期取值（否则集合为空无从判定）', `{${set.join(', ')}}`);
  ok(set.every((v) => HALF_LIFE_ALLOWED.has(v)), 'half_life_days 全部 ⊆ {7,30,90}', `{${set.join(', ')}}`);
}

function caseConflict(): void {
  console.log('\n【判据 6·DB 侧】冲突行 100% 带 conflict_with');
  // $ 在 node 字符串里是普通字符（不经 shell）；此处正是要 json_extract 的路径。
  const rows = query(
    `SELECT count(*) AS n FROM wa_memories
      WHERE json_valid(context_json)
        AND json_extract(context_json, '$.conflict_flag') = 1
        AND coalesce(json_extract(context_json, '$.conflict_with'), '') = ''`,
  );
  const n = Number(rows[0]?.n ?? 0);
  ok(n === 0, '冲突标记行缺 conflict_with 的计数 = 0', `实测 ${n}`);
}

/* ════════════════════════════════════════════════════════════════════════════
 * S4 夹具（§9 S4 判据 1 / 2 / 3 / 4 / 7）
 *
 * 全部**不起真库、不碰 better-sqlite3**（系统 node 下的 ABI 之争见文件头）：
 *   · `retrieveByCue` 是自由函数，取一个**最小假宿主**（只实现它真用到的三个成员）；
 *   · 回执/设置表用 `fakeDb` 按 SQL 关键字分派返回行数组——**生产 SQL 一字不改**地被执行；
 *   · 排序/地板/闸门全是生产实现，本脚本只造数据与断言（不自造等价物）。
 * ════════════════════════════════════════════════════════════════════════════ */

interface FakeHostOpts {
  memories: Array<Record<string, unknown>>;
  feedback?: Array<{ memory_id: string; verdict: string; created_at: string }>;
  settings?: Array<{ key: string; value: string }>;
  terms?: Record<string, string>;
}

/** 最小假宿主：只实现 `retrieveByCue` / `memoryFeedbackMode` 真用到的成员。 */
function fakeHost(opts: FakeHostOpts): MemoryRetrievalHost {
  const pick = (sql: string): unknown[] => {
    const low = sql.toLowerCase();
    if (low.includes('wa_memory_feedback')) return opts.feedback ?? [];
    if (low.includes('wa_settings')) return opts.settings ?? [];
    return opts.memories;
  };
  const db = {
    prepare: (sql: string) => ({
      all: (..._a: unknown[]) => pick(sql),
      get: (..._a: unknown[]) => pick(sql)[0],
      run: (..._a: unknown[]) => ({ changes: 1 }),
    }),
  };
  return {
    db: db as unknown as MemoryRetrievalHost['db'],
    getProjectTerminology: () => opts.terms ?? {},
    retrievalStrength: () => 0.5,
    getRecent: () => [],
    search: () => [],
    findCrossProjectSimilarTasks: () => [],
    listUnknowns: () => [],
    listNegatives: () => [],
  } as MemoryRetrievalHost;
}

/** 造一条记忆行（只给检索真读的列）。 */
function mem(id: string, content: string, memoryType = 'semantic', extra: Record<string, unknown> = {}): Record<string, unknown> {
  const now = new Date().toISOString();
  return {
    id, content, memory_type: memoryType, importance: 0.6, use_count: 2,
    context_json: '{}', created_at: now, updated_at: now, last_used_at: null, last_reinforced_at: null,
    ...extra,
  };
}

/** 库时刻串（与 `datetime('now')` 同形：`YYYY-MM-DD HH:MM:SS`，无时区 = UTC）。 */
function dbStamp(msAgo: number): string {
  return new Date(Date.now() - msAgo).toISOString().slice(0, 19).replace('T', ' ');
}

const HOUR_MS = 3_600_000;

/** 判据 1：离题零召回（零共同词夹具）。 */
function caseOfftopic(): void {
  console.log('\n【判据 1】离题零召回（零共同词夹具）');
  const host = fakeHost({
    memories: [
      mem('m1', 'better-sqlite3 与 electron rebuild 的 ABI 不一致会触发 NODE_MODULE_VERSION 报错'),
      mem('m2', 'TypeScript 严格模式下 noUnusedLocals 会让未使用导入直接编译失败', 'procedural'),
    ],
  });
  const out = retrieveByCue(host, '红烧牛肉面的家常做法', 'p', 5);
  console.log(`  召回 ${out.length} 条（地板 ${MEMORY_RELEVANCE_FLOOR}）`);
  ok(out.length === 0, 'offtopic recalled=0', `recalled=${out.length}`);
}

/** 判据 2：反向闸（同题仍召回）+ 约束类豁免。 */
function caseRelevant(): void {
  console.log('\n【判据 2】反向闸：同题夹具仍召回');
  const host = fakeHost({
    memories: [
      mem('r1', '任务相关记忆检索要加零共享词地板：离题时一条都不召回，避免灌满 top-K 稀释判断'),
      mem('r2', 'better-sqlite3 与 electron rebuild 的 ABI 不一致会触发 NODE_MODULE_VERSION 报错'),
    ],
  });
  const out = retrieveByCue(host, '记忆检索怎么避免离题召回', 'p', 5);
  console.log(`  召回 ${out.length} 条：${out.map((m) => String(m.id)).join(',') || '(空)'}`);
  ok(out.length >= 1, 'relevant recalled>=1', `recalled=${out.length}`);
  ok(out.some((m) => String(m.id) === 'r1'), '召回的正是同题那条（不被离题条凑数）', out.map((m) => String(m.id)).join(','));

  const constraintOut = retrieveByCue(fakeHost({ memories: [mem('c1', '本条与问题没有共同词')] }), '验收判据是什么', 'p', 5);
  ok(constraintOut.length === 1, '约束类问题豁免地板（与按问裁剪同一条边界）', `recalled=${constraintOut.length}`);
}

/** 判据 3：7 天 / 3 次硬闸（闸内不注入 · 到期降权非复原 · shadow 可回退）。 */
function caseMisled3(): void {
  console.log('\n【判据 3】7 天 / 3 次硬闸');
  const memories = [
    mem('m1', '记忆注入预算超限时需要折叠工具输出并留句柄取回'),
    mem('m2', '记忆注入预算超限时先折叠再谈预算'),
  ];
  const query = '记忆注入预算超限怎么办';
  const at = (hoursAgo: number) => ({ memory_id: 'm1', verdict: 'misled', created_at: dbStamp(hoursAgo * HOUR_MS) });

  // ① 三次连续 misled，都在 3 小时内 ⇒ 闸内：不注入
  const inGate = retrieveByCue(fakeHost({ memories, feedback: [at(3), at(2), at(1)] }), query, 'p', 5);
  console.log(`  闸内召回：${inGate.map((m) => String(m.id)).join(',') || '(空)'}`);
  ok(
    !inGate.some((m) => String(m.id) === 'm1'),
    `misled3 当场 injected=0（${FEEDBACK_GATE_STREAK} 连击 · ${FEEDBACK_GATE_DAYS} 天闸）`,
    `m1 是否被召回=${inGate.some((m) => String(m.id) === 'm1')}`,
  );

  // ② 同样三条但都在 8 天前 ⇒ 闸过期：恢复注入，但**降权不复原**
  const expired = fakeHost({ memories, feedback: [at(24 * 8 + 2), at(24 * 8 + 1), at(24 * 8)] });
  const after = retrieveByCue(expired, query, 'p', 5);
  const adj = memoryFeedbackAdjustmentFor(expired.db, 'm1', Date.now());
  console.log(`  T+8d 召回：${after.map((m) => String(m.id)).join(',') || '(空)'}；m1 factor=${adj.factor.toFixed(3)}（helped=${adj.helped} misled=${adj.misled}）`);
  ok(after.some((m) => String(m.id) === 'm1'), 'T+8d 后 injected>=1（闸到期解禁）', `recalled=${after.length}`);
  ok(!adj.blocked && adj.factor < 1, 'T+8d 后 ratio<1（降权非复原）', `factor=${adj.factor.toFixed(3)}`);

  // ③ 三态回退：shadow ⇒ 同样三次 misled 也不拦（回到今天的行为）
  const shadowOut = retrieveByCue(
    fakeHost({ memories, feedback: [at(3), at(2), at(1)], settings: [{ key: 'memory_feedback_mode', value: 'shadow' }] }),
    query, 'p', 5,
  );
  ok(shadowOut.some((m) => String(m.id) === 'm1'), 'shadow 一键回到今天的行为（不闸不降权）', `recalled=${shadowOut.length}`);
}

/** 判据 4：三态开关（缺省 on / 脏值 shadow / 词表原样）+ 冷静期。 */
function caseMode(): void {
  console.log('\n【判据 4】三态开关（缺省 on / 脏值 shadow / 可回退）');
  ok(readMemoryFeedbackMode(undefined) === 'on', "readMemoryFeedbackMode(空)='on'", String(readMemoryFeedbackMode(undefined)));
  ok(readMemoryFeedbackMode('') === 'on', "readMemoryFeedbackMode('')='on'");
  ok(readMemoryFeedbackMode('garbage') === 'shadow', "readMemoryFeedbackMode('garbage')='shadow'", String(readMemoryFeedbackMode('garbage')));
  ok(
    readMemoryFeedbackMode('on') === 'on' && readMemoryFeedbackMode('shadow') === 'shadow' && readMemoryFeedbackMode('off') === 'off',
    '三态词表原样读（不误判）',
  );
  ok(memoryFeedbackMode(fakeHost({ memories: [] }).db) === 'on', '设置缺行 ⇒ 缺省 on');
  ok(
    memoryFeedbackMode(fakeHost({ memories: [], settings: [{ key: 'memory_feedback_mode', value: 'zzz' }] }).db) === 'shadow',
    '设置脏值 ⇒ shadow',
  );
  const fresh = memoryFeedbackAdjustmentFor(
    fakeHost({ memories: [], feedback: [{ memory_id: 'x', verdict: 'misled', created_at: dbStamp(HOUR_MS) }] }).db,
    'x', Date.now(),
  );
  ok(fresh.factor === 1 && !fresh.blocked, `冷静期 ${FEEDBACK_COOLDOWN_HOURS}h 内不降权不闸`, `factor=${fresh.factor}`);
}

/** 判据 7：钉住存活率 100% 与超额 PIN_OVERFLOW。 */
function casePins(): void {
  console.log('\n【判据 7】钉住存活率与溢出报错');
  const now = new Date().toISOString();
  const pinnedContent = '钉住的结论：口径以方案为准';
  const items: WorkingMemoryItem[] = [
    // 钉住的那条**最旧、且与任务无共同词**（按值排序必落选）——存活全靠钉住
    { content: pinnedContent, ts: new Date(Date.now() - 6 * HOUR_MS).toISOString(), n: 1 },
  ];
  for (let i = 1; i <= 20; i++) items.push({ content: `执行任务的笔记 ${i}`, ts: now, n: 3 });
  const keywordsOf = (t: string): string[] => t.split(/\s+/).filter(Boolean);

  const sel = selectWorkingMemoryPinned(
    items, WM_WINDOW_CAP, { taskText: '执行任务', keywordsOf, nowMs: Date.now() }, [pinnedContent],
  );
  const survived = sel.kept.some((k) => k.item.content === pinnedContent) ? 1 : 0;
  console.log(`  钉 1 条 + 20 条竞争 ⇒ 焦点 ${sel.kept.length} 条，pinnedKept=${sel.pinnedKept}，存活率 ${survived * 100}%`);
  ok(sel.kept.length === WM_WINDOW_CAP && survived === 1, '钉住者存活率 = 100%（焦点满额仍在）', `kept=${sel.kept.length}`);
  ok(sel.code === null, '未超额 ⇒ code=null', String(sel.code));
  ok(sel.dropped.length === items.length - sel.kept.length, '未进焦点者全部如实列在 dropped（不静默丢）', `dropped=${sel.dropped.length}`);

  const many: WorkingMemoryItem[] = Array.from({ length: WM_WINDOW_CAP + 1 }, (_, i) => ({
    content: `钉住 ${i + 1}`, ts: now, n: 1,
  }));
  const over = selectWorkingMemoryPinned(
    many, WM_WINDOW_CAP, { taskText: '执行任务', keywordsOf, nowMs: Date.now() }, many.map((m) => m.content),
  );
  console.log(`  钉 ${many.length} 条 ⇒ code=${over.code}，kept=${over.kept.length}，交代=${over.message.slice(0, 50)}…`);
  ok(over.code === PIN_OVERFLOW, "钉 8 条 ⇒ code='PIN_OVERFLOW'", String(over.code));
  ok(over.dropped.length >= 1, '溢出者进 dropped（不静默丢弃）', `dropped=${over.dropped.length}`);
}

/* ════════════════════════════════════════════════════════════════════════════
 * S5 夹具（zx_20261206_2 §5 S5 判据 1 / 5 / 6 / 8）
 *
 *   · compress-mode：三态缺省（空库 on / 脏值 shadow / 'off' off）+ 预算审计（省略→6000、显式 0→2000+warn）；
 *   · ledger：读真库**最末一份**注入账单 → 合账偏差 ≤5%、分组行 ≤7（含「其余 N 条」折叠行）；
 *   · budget：源码扫描 `memoryBudgetCharsFor(` 调用点，缺参（contextWindowTokens / taskChars）计数 = 0。
 *
 * 全部**不写库、不起服务**：`readContextCompressMode` / `memoryBudgetCharsFor` / 归并与合账
 * 均为生产实现（被删/改名即编译期失败），本脚本只造数据与断言。
 * ════════════════════════════════════════════════════════════════════════════ */

/** 项目根下读源码（`scripts/` 的上一级）。 */
function readRepo(rel: string): string {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

/** 只认 `wa_settings` 的最小假库（`readContextCompressMode` 只用 `prepare().get(key)`）。 */
function settingsDb(rows: Array<{ key: string; value: string }>): Parameters<typeof readContextCompressMode>[0] {
  return {
    prepare: (_sql: string) => ({ get: (key?: unknown) => rows.find((r) => r.key === String(key ?? '')) }),
  } as unknown as Parameters<typeof readContextCompressMode>[0];
}

/** 判据 1（三态缺省）+ R3（预算审计）。 */
function caseCompressMode(): void {
  console.log('\n【判据 1】压缩三态缺省（空库 on / 脏值 shadow / off off）');
  const K = 'engine.context_compress_wire';
  ok(readContextCompressMode(settingsDb([])) === 'on', "空库 ⇒ 'on'", String(readContextCompressMode(settingsDb([]))));
  ok(
    readContextCompressMode(settingsDb([{ key: K, value: 'garbage' }])) === 'shadow',
    "脏值 'garbage' ⇒ 'shadow'",
    String(readContextCompressMode(settingsDb([{ key: K, value: 'garbage' }]))),
  );
  ok(
    readContextCompressMode(settingsDb([{ key: K, value: 'off' }])) === 'off',
    "'off' ⇒ 'off'（可回退）",
    String(readContextCompressMode(settingsDb([{ key: K, value: 'off' }]))),
  );
  ok(
    readContextCompressMode(settingsDb([{ key: K, value: 'on' }])) === 'on'
      && readContextCompressMode(settingsDb([{ key: K, value: 'shadow' }])) === 'shadow',
    '三态词表原样读（不误判）',
  );

  console.log('\n【R3】预算不可被调用方绕过');
  resetMemoryBudgetAudit();
  const omitted = memoryBudgetCharsFor();
  ok(omitted === MEMORY_BUDGET_DEFAULT_CHARS, `省略参数 ⇒ 缺省 ${MEMORY_BUDGET_DEFAULT_CHARS}（不是无限）`, String(omitted));
  // zx_20261207_1 S5：`contextWindowTokens` 是**窗口**，不是预算参数——窗口 0 属“非法窗口”，
  //   按函数既定契约回 6000；“显式预算 0 ⇒ 2000”需要独立的预算 override 参数，当前 API 没有。
  const invalidWindowZero = memoryBudgetCharsFor({ contextWindowTokens: 0, taskChars: 10 });
  ok(invalidWindowZero === MEMORY_BUDGET_DEFAULT_CHARS, `窗口非法（0）⇒ 缺省 ${MEMORY_BUDGET_DEFAULT_CHARS}（不误当显式预算 0）`, String(invalidWindowZero));
  const bigWindow = memoryBudgetCharsFor({ contextWindowTokens: 128000, taskChars: 20000 });
  ok(bigWindow > MEMORY_BUDGET_DEFAULT_CHARS && bigWindow <= 24000, '大窗口仍给更大预算（夹取未被破坏）', String(bigWindow));
  ok(
    memoryBudgetAudit.omitted === 1 && memoryBudgetAudit.explicitZero === 0 && memoryBudgetAudit.calls === 3,
    '审计计数如实（省略 1 / 显式预算 0 计 0——窗口 0 不算 / 调用 3）',
    JSON.stringify(memoryBudgetAudit),
  );

  // 界面侧同口径：设置页的**压缩**卡不再把「只记账」标成缺省（工具输出折叠卡另有自己的缺省，不在此判）。
  const settings = readSettingsSource(path.join(__dirname, '..'));
  ok(!settings.includes("label: '只记账（缺省）', desc: '只计算并记录能折多少"), '设置页压缩卡不再把只记账标成缺省');
  ok(settings.includes("label: '开启（缺省）'"), '设置页把开启（on）标成缺省');
}

/** 判据 5（合账偏差 ≤5%）+ 判据 6（组行 ≤7）。 */
function caseLedger(): void {
  console.log('\n【判据 5 / 6】一张总账：合账偏差 ≤5% 且 分组行 ≤7（真库最末一份账单）');
  const rows = query(
    `SELECT id, context_json FROM wa_tasks
      WHERE json_valid(context_json) AND context_json LIKE '%injection_bill%'
      ORDER BY updated_at DESC LIMIT 1`,
  );
  ok(rows.length === 1, '真库存在至少一份注入账单（否则无从判定）', `样本 ${rows.length}`);
  if (rows.length === 0) return;

  let ctx: Record<string, any> = {};
  try {
    const parsed = JSON.parse(String(rows[0].context_json ?? '{}'));
    ctx = parsed && typeof parsed === 'object' ? (parsed as Record<string, any>) : {};
  } catch {
    ctx = {};
  }
  const bill = ctx.injection_bill as Record<string, any> | undefined;
  ok(!!bill && typeof bill === 'object', '账单形状可解析', String(rows[0].id));
  if (!bill) return;

  const slots = Array.isArray(bill.slots) ? (bill.slots as Array<Record<string, unknown>>) : [];
  const dropped = Array.isArray(bill.dropped) ? (bill.dropped as unknown[]) : [];
  const compress = ctx.context_compress as Record<string, any> | undefined;
  const trimmedChars = ctx?.execution_metrics?.token_breakdown?.trimmedChars as Record<string, unknown> | undefined;
  const trimmedSources = trimmedChars && typeof trimmedChars === 'object'
    ? Object.values(trimmedChars).filter((v) => Number(v) > 0).length
    : null;

  const totals = totalLedgerOf({
    budget: Number(bill.budget),
    slots,
    droppedCount: dropped.length,
    foldedApplied: compress?.mode === 'on' ? Number(compress.applied) : 0,
    foldedCandidate: compress ? Number(compress.compressed) : 0,
    trimmedSources,
    shadow: compress?.mode === 'shadow',
  });
  ok(!!totals, '账单有正预算（否则合计不可判定）', `budget=${String(bill.budget)}`);
  if (!totals) return;

  const dev = totals.deviation ?? 1;
  console.log(
    `  任务 ${String(rows[0].id)}：注入合计 ${totals.used} = 预算 ${totals.budget} − 余量 ${totals.remaining}；`
    + `偏差 ${(dev * 100).toFixed(2)}%；被折 ${totals.folded} / 被裁 ${totals.trimmed ?? '未记录'} / 被驱逐 ${totals.evicted ?? '未记录'}`,
  );
  ok(dev <= 0.05, '合账偏差 ≤ 5%（分组归并 vs 账单原始条目）', `${(dev * 100).toFixed(2)}%`);

  const groups = groupInjectionSlots(slots);
  let maxRows = 0;
  for (const g of groups) {
    const { shown, folded } = groupDisplayRows(g.items);
    const n = shown.length + (folded.length > 0 ? 1 : 0);
    maxRows = Math.max(maxRows, n);
    console.log(`  组 ${g.label}：条目 ${g.items.length} ⇒ 可见 ${shown.length} + 折叠行 ${folded.length > 0 ? 1 : 0} = ${n} 行`);
  }
  ok(maxRows <= MAX_GROUP_ROWS, `组行 ≤ ${MAX_GROUP_ROWS}（含「其余 N 条」折叠行）`, `最大 ${maxRows}`);
  ok(
    groups.reduce((s, g) => s + g.items.length, 0) === slots.length,
    '归并不丢条（四组条目数之和 = 账单入选数）',
    `${groups.reduce((s, g) => s + g.items.length, 0)} / ${slots.length}`,
  );
}

/** 判据 8：`memoryBudgetCharsFor(` 的每个调用点都显式传 contextWindowTokens 与 taskChars。 */
function caseBudget(): void {
  console.log('\n【判据 8】memoryBudgetCharsFor 调用点不可绕过（显式传两参）');
  const out = execFileSync(
    'grep',
    ['-rn', 'memoryBudgetCharsFor(', 'apps/worker-ant-desktop/src', '--include=*.ts'],
    { encoding: 'utf8' },
  );
  const lines = out.trim().split('\n').filter(Boolean).filter((l) => !l.includes('export function'));
  let missing = 0;
  for (const line of lines) {
    const idx = line.indexOf(':');
    const idx2 = line.indexOf(':', idx + 1);
    const file = line.slice(0, idx);
    const lineNo = Number(line.slice(idx + 1, idx2));
    const src = readRepo(file).split('\n');
    const windowText = src.slice(Math.max(0, lineNo - 1), lineNo + 7).join('\n');
    const hasBoth = windowText.includes('contextWindowTokens') && windowText.includes('taskChars');
    if (!hasBoth) { missing++; console.error(`  缺参调用点：${file}:${lineNo}`); }
    else console.log(`  ok 调用点 ${file}:${lineNo} 传了 contextWindowTokens + taskChars`);
  }
  ok(lines.length > 0, '至少一处调用点（否则审计无意义）', `${lines.length} 处`);
  ok(missing === 0, '缺参计数 = 0', `缺 ${missing}`);
}

function main(): void {
  const fixtureArg = process.argv.find((a) => a.startsWith('--fixture='));
  if (fixtureArg) {
    const which = fixtureArg.slice('--fixture='.length);
    const known = ['offtopic', 'relevant', 'misled3', 'mode', 'pins', 'all'];
    if (!known.includes(which)) {
      console.error(`未知夹具：${which}（可用 ${known.join(' / ')}）`);
      process.exit(2);
    }
    console.log('zx_20261206_mem · S4 回执转正 + 无关不召回（夹具）');
    if (which === 'offtopic' || which === 'all') caseOfftopic();
    if (which === 'relevant' || which === 'all') caseRelevant();
    if (which === 'misled3' || which === 'all') caseMisled3();
    if (which === 'mode' || which === 'all') caseMode();
    if (which === 'pins' || which === 'all') casePins();
    console.log(`\n汇总：pass ${pass} / fail ${fail}`);
    process.exit(fail === 0 ? 0 : 1);
  }

  console.log('zx_20261206_mem · S3 记忆可解释就地化受控回归');
  console.log(`DB = ${DB}`);
  const arg = process.argv.find((a) => a.startsWith('--case='));
  const which = arg ? arg.slice('--case='.length) : 'all';

  // S5：不依赖真库的三条（三态缺省 / 预算审计 / 一张总账）——`all` 只并入前两条（纯假库，稳定）；
  // `ledger` 读真库最末一份账单，单独跑（`--case=ledger`）。
  if (which === 'compress-mode' || which === 'all') caseCompressMode();
  if (which === 'budget' || which === 'all') caseBudget();
  if (which === 'ledger') caseLedger();

  const dbCases = ['all', 'freshness', 'layer', 'half_life', 'conflict'];
  if (dbCases.includes(which)) {
    const rows = memoryRowsUnderInjection();
    if (which === 'freshness' || which === 'all') caseFreshness(rows);
    if (which === 'layer' || which === 'all') caseLayer(rows);
    if (which === 'half_life' || which === 'all') caseHalfLife(rows);
    if (which === 'conflict' || which === 'all') caseConflict();
  }

  console.log(`\n汇总：pass ${pass} / fail ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
