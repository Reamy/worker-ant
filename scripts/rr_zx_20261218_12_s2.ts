/**
 * rr_zx_20261218_12_s2 —— 里程碑 S2「记忆回执效果上屏 + 零回执自省」的受控回归。
 *
 * 依据：`plans/improve/zx_20261218_12.md` §5（S2）。守六件事：
 *   A `memoryFeedbackEffect` 同源扩字段 `lastFeedbackAt`（不改既有字段语义）：
 *     2 条回执（1 helped + 1 misled，均回填 >24h）⇒ records=2 / downweighted=1 / lastFeedbackAt=最新一行；
 *     新写入回执（未满 24h 冷静期）⇒ downweighted=0（冷静期未被绕过）；3 连 misled ⇒ blocked=1（硬闸照旧）；
 *     0 回执 ⇒ records=0 / lastFeedbackAt=null；旧库缺表 ⇒ 不抛、records=0、lastFeedbackAt=null；全只读。
 *   B 「回执效果」卡视图纯函数：0 回执 ⇒ empty=true + `尚无回执` + items=[]（不拿数字 0 冒充）；
 *     非空态四项与 effect 逐项一致；records>0 但 lastFeedbackAt=null ⇒ 上屏 `—`（不把 null 显示成时间）。
 *   C `detectZeroFeedback`：注入 120 / 回执 0 ⇒ 产 1 条 pending 待办；同自然周再扫 ⇒ 不重复（去重键）；
 *     注入 10（低于阈值）⇒ 不产；有回执 ⇒ 不产；阈值/窗口读 `wa_settings`（键名一处真源）；
 *     旧库缺表 ⇒ 不抛、不产待办；只产待办、不改任何权重（不改回执表 / 不写规则清单）。
 *   D ISO 自然周键（`YYYY-Www`）口径核对（参考周：2026-01-01 属 2026-W01 等）。
 *   S 静态接线：`MemoriesPage.tsx` 引 `memory:feedbackEffect` 与「回执效果」卡文案；IPC 注册并直调
 *     `memoryFeedbackEffect`（不重算第二份）；`self-evolve-scan.ts` / jobs 引 `detectZeroFeedback`；
 *     事件类别不新增（`knowledge.changed` 仍归 `approval.needed`）；既有回执判据一字未改。
 *
 * 纪律：真源直 import（改签名即编译期红）；不删旧断言；断言文案不含通过/失败字形。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  memoryFeedbackEffect, latestFeedbackAtOf,
} from '../apps/worker-ant-desktop/src/main/core/memory-injection-stats.js';
import {
  feedbackEffectCardOf, MEMORY_FEEDBACK_EFFECT_EMPTY_LABEL,
  type MemoryFeedbackEffectLike,
} from '../apps/worker-ant-desktop/src/main/core/memory-feedback-view.js';
import {
  detectZeroFeedback, isoWeekKeyOf,
  ZERO_FEEDBACK_MIN_INJECTIONS_KEY, ZERO_FEEDBACK_WINDOW_DAYS_KEY,
  ZERO_FEEDBACK_DEFAULT_MIN_INJECTIONS, ZERO_FEEDBACK_RULE_TEXT,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve-scan.js';
import {
  FEEDBACK_COOLDOWN_HOURS, FEEDBACK_GATE_STREAK, MEMORY_FEEDBACK_VERDICTS,
} from '../apps/worker-ant-desktop/src/main/core/memory-feedback.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const code = (rel: string): string => stripKeepingLines(read(rel)).join('\n');

/** 固定注入时钟：2026-12-18（周五）12:00Z —— ISO 周 2026-W51 内。 */
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** 毫秒 → 库时刻串（`YYYY-MM-DD HH:MM:SS`，UTC；与 `datetime('now')` 同形）。 */
function utcText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

interface DbOpts { withFeedback?: boolean; withInjections?: boolean; withSettings?: boolean }

/** 内联最小库：只建本里程碑用到的三张表（+ 需要时由 recordProposal 自建提案表）。 */
function newDb(opts: DbOpts = {}): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  if (opts.withSettings !== false) {
    db.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
  }
  if (opts.withFeedback !== false) {
    db.exec(`
      CREATE TABLE wa_memory_feedback (
        id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, task_id TEXT NOT NULL,
        verdict TEXT NOT NULL, created_at TEXT NOT NULL
      );
    `);
  }
  if (opts.withInjections !== false) {
    db.exec(`
      CREATE TABLE wa_context_injections (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL, source TEXT NOT NULL, ref_id TEXT NOT NULL,
        chars INTEGER NOT NULL DEFAULT 0, est_tokens INTEGER NOT NULL DEFAULT 0,
        outcome TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
      );
    `);
  }
  return db;
}

function addFeedback(db: DatabaseSync, id: string, memoryId: string, verdict: string, createdAt: string): void {
  db.prepare('INSERT INTO wa_memory_feedback (id, memory_id, task_id, verdict, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, memoryId, 't-fb', verdict, createdAt);
}

/** 造 n 条 memory 注入（`source='memory'`；另掺 1 条非 memory 行，不应被计数）。 */
function seedMemoryInjections(db: DatabaseSync, n: number, createdAt: string): void {
  const ins = db.prepare(
    'INSERT INTO wa_context_injections (id, task_id, source, ref_id, chars, est_tokens, outcome, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (let i = 0; i < n; i += 1) ins.run(`inj-${i}`, 't-inj', 'memory', `m-${i % 7}`, 20, 10, 'pending', createdAt);
  // 非 memory 来源：不计入「记忆注入」。
  ins.run('inj-other', 't-inj', 'knowledge', 'sec-1', 50, 30, 'pending', createdAt);
}

// ── A memoryFeedbackEffect：同源扩字段 + 冷静期 + 硬闸 + 空/缺表 ────────────────
function sectionA(): void {
  console.log('\n【A】memoryFeedbackEffect：lastFeedbackAt 同源 + 24h 冷静期 + 硬闸 + 空/缺表');

  // A-1 2 条回执（1 helped + 1 misled，均 >24h）⇒ records=2 / downweighted=1 / lastFeedbackAt=最新一行
  const db = newDb();
  addFeedback(db, 'f-help', 'm-help', 'helped', utcText(NOW - 30 * HOUR));
  addFeedback(db, 'f-misled', 'm-misled', 'misled', utcText(NOW - 25 * HOUR));
  const before = JSON.stringify(db.prepare('SELECT * FROM wa_memory_feedback ORDER BY id').all());

  const e = memoryFeedbackEffect(db as never, NOW);
  eq(e.records, 2, 'A1 两条回执 ⇒ records=2（含冷静期内，但两条都已过冷静期）');
  eq(e.helped, 1, 'A2 过冷静期的 helped 计 1');
  eq(e.misled, 1, 'A3 过冷静期的 misled 计 1');
  eq(e.downweighted, 1, 'A4 单条 misled 的记忆净负降权 ⇒ downweighted=1（既有字段语义未改）');
  eq(e.blocked, 0, 'A5 未成 3 连 misled ⇒ blocked=0');
  ok(e.gateDays > 0, 'A6 gateDays 仍由 FEEDBACK_GATE_DAYS 派生（>0）', String(e.gateDays));
  eq(e.lastFeedbackAt, utcText(NOW - 25 * HOUR), 'A7 lastFeedbackAt = 最新一行（25h 前，不是 30h 前那行）');
  eq(e.mode, 'on', 'A8 缺省模式仍为 on（未改开关语义）');

  // A-2 latestFeedbackAtOf：顺序无关 / 跳过不可解析行
  eq(
    latestFeedbackAtOf([
      { created_at: utcText(NOW - 25 * HOUR) },
      { created_at: 'not-a-time' },
      { created_at: '' },
      { created_at: utcText(NOW - 30 * HOUR) },
    ]),
    utcText(NOW - 25 * HOUR),
    'A9 latestFeedbackAtOf 取时刻最大者、跳过空串与不可解析行',
  );
  eq(latestFeedbackAtOf([]), null, 'A10 latestFeedbackAtOf 空数组 ⇒ null');

  // A-3 冷静期未被绕过：新写入回执（未满 24h）⇒ downweighted=0；满 24h 后才计分
  const fresh = newDb();
  addFeedback(fresh, 'f-new', 'm-new', 'misled', utcText(NOW - 1 * HOUR));
  const eFresh = memoryFeedbackEffect(fresh as never, NOW);
  eq(eFresh.records, 1, 'A11 新写入回执仍进 records（含冷静期内）');
  eq(eFresh.downweighted, 0, 'A12 未满 24h 冷静期 ⇒ downweighted=0（冷静期未被绕过）');
  eq(eFresh.misled, 0, 'A13 未满 24h 的 misled 不计入 misled 数');
  eq(eFresh.lastFeedbackAt, utcText(NOW - 1 * HOUR), 'A14 lastFeedbackAt 仍取最新一行（含冷静期内的回执）');
  const eMature = memoryFeedbackEffect(fresh as never, NOW - 1 * HOUR + FEEDBACK_COOLDOWN_HOURS * HOUR + 1000);
  eq(eMature.downweighted, 1, 'A15 同一行满 24h 冷静期后 ⇒ downweighted=1（变化只因时钟前进）');

  // A-4 硬闸照旧：同一记忆 3 连 misled（过冷静期）⇒ blocked=1
  const gate = newDb();
  for (let i = 0; i < FEEDBACK_GATE_STREAK; i += 1) {
    addFeedback(gate, `f-g${i}`, 'm-gate', 'misled', utcText(NOW - (30 - i) * HOUR));
  }
  const eGate = memoryFeedbackEffect(gate as never, NOW);
  eq(eGate.blocked, 1, 'A16 3 连 misled（均在闸期内）⇒ blocked=1（硬闸判据未改）');
  eq(eGate.downweighted, 0, 'A17 被硬闸拦下的记忆不再计入 downweighted（既有互斥语义未改）');

  // A-5 0 回执 ⇒ records=0 / lastFeedbackAt=null（不是 ''、不是假时刻）
  const empty = newDb();
  const eEmpty = memoryFeedbackEffect(empty as never, NOW);
  eq(eEmpty.records, 0, 'A18 0 回执 ⇒ records=0');
  eq(eEmpty.lastFeedbackAt, null, 'A19 0 回执 ⇒ lastFeedbackAt=null');
  eq([eEmpty.helped, eEmpty.misled, eEmpty.blocked, eEmpty.downweighted], [0, 0, 0, 0], 'A20 0 回执 ⇒ 其余账全 0');

  // A-6 旧库缺表 ⇒ 不抛、records=0、lastFeedbackAt=null
  const old = newDb({ withFeedback: false });
  let threw = false;
  let eOld: ReturnType<typeof memoryFeedbackEffect> | null = null;
  try {
    eOld = memoryFeedbackEffect(old as never, NOW);
  } catch {
    threw = true;
  }
  ok(!threw, 'A21 旧库缺 wa_memory_feedback 表：不抛');
  eq(eOld?.records, 0, 'A22 缺表 ⇒ records=0（真 0：账里没有行）');
  eq(eOld?.lastFeedbackAt, null, 'A23 缺表 ⇒ lastFeedbackAt=null（不编时刻）');

  // A-7 只读：调用前后回执表逐行相同
  const after = JSON.stringify(db.prepare('SELECT * FROM wa_memory_feedback ORDER BY id').all());
  ok(before === after, 'A24 memoryFeedbackEffect 只读：调用前后回执表逐行相同');
  ok((db.prepare('SELECT COUNT(*) AS c FROM wa_memory_feedback').get() as { c: number }).c === 2,
    'A25 回执行数仍为 2（未写库）');

  db.close();
  fresh.close();
  gate.close();
  empty.close();
  old.close();
}

// ── B 「回执效果」卡视图：空态「尚无回执」不拿数字 0 冒充 + 逐项一致 ────────────
function sectionB(): void {
  console.log('\n【B】回执效果卡视图：0 回执空态「尚无回执」 + 非空态逐项一致');

  const emptyView = feedbackEffectCardOf({ mode: 'on', records: 0, helped: 0, misled: 0, blocked: 0, downweighted: 0, gateDays: 7, lastFeedbackAt: null });
  ok(emptyView.empty === true, 'B1 0 回执 ⇒ empty=true（UI 空态标志为 true）');
  eq(emptyView.emptyLabel, '尚无回执', 'B2 空态文案 = 「尚无回执」');
  eq(emptyView.emptyLabel, MEMORY_FEEDBACK_EFFECT_EMPTY_LABEL, 'B3 空态文案取唯一真源常量');
  eq(emptyView.items, [], 'B4 空态 items=[]（不渲染任何数字 0 冒充「已统计为 0」）');

  // 非空态：用 A-1 同款 effect 逐项对账
  const db = newDb();
  addFeedback(db, 'f-help', 'm-help', 'helped', utcText(NOW - 30 * HOUR));
  addFeedback(db, 'f-misled', 'm-misled', 'misled', utcText(NOW - 25 * HOUR));
  const effect = memoryFeedbackEffect(db as never, NOW);
  const like: MemoryFeedbackEffectLike = effect;
  const card = feedbackEffectCardOf(like);
  ok(card.empty === false, 'B5 有回执 ⇒ empty=false');
  eq(card.emptyLabel, '', 'B6 非空态不带空态文案');
  eq(card.items.map((i) => i.key), ['records', 'downweighted', 'blocked', 'lastFeedbackAt'], 'B7 卡上四项：被回执 / 被降权 / 被闸 / 最近回执');
  const byKey = Object.fromEntries(card.items.map((i) => [i.key, i.value]));
  eq(byKey.records, String(effect.records), 'B8 卡「被回执」= effect.records（逐项一致，不重算）');
  eq(byKey.records, '2', 'B9 卡「被回执」数字 = 2');
  eq(byKey.downweighted, String(effect.downweighted), 'B10 卡「被降权」= effect.downweighted');
  eq(byKey.downweighted, '1', 'B11 卡「被降权」数字 = 1');
  eq(byKey.blocked, String(effect.blocked), 'B12 卡「被闸」= effect.blocked');
  eq(byKey.blocked, '0', 'B13 卡「被闸」数字 = 0（有回执时的真 0，不是空态）');
  eq(byKey.lastFeedbackAt, effect.lastFeedbackAt as string, 'B14 卡「最近回执」= effect.lastFeedbackAt');
  eq(byKey.lastFeedbackAt, utcText(NOW - 25 * HOUR), 'B15 卡「最近回执」时刻 = 最新一行');

  // records>0 但 lastFeedbackAt=null ⇒ 上屏 `—`（不把 null 显示成时间）
  const odd = feedbackEffectCardOf({ mode: 'shadow', records: 1, helped: 0, misled: 0, blocked: 0, downweighted: 0, gateDays: 7, lastFeedbackAt: null });
  const oddLast = odd.items.find((i) => i.key === 'lastFeedbackAt');
  eq(oddLast?.value, '—', 'B16 lastFeedbackAt=null 且有回执 ⇒ 上屏 `—`（不显示 null / 假时刻）');
  ok(!/null|undefined/.test(odd.items.map((i) => i.value).join('|')), 'B17 卡上不出现 null/undefined 字样');
  eq(feedbackEffectCardOf(null).empty, true, 'B18 未读到 effect（null）按空态处理，不崩');
  db.close();
}

// ── C detectZeroFeedback：零回执自省（阈值 / 去重 / 缺表 / 不改权重） ──────────
function sectionC(): void {
  console.log('\n【C】detectZeroFeedback：久无回执 ⇒ 一条待办；同周不重复；阈值/回执/缺表反例');

  // C-1 注入 120 次、回执 0 ⇒ 产 1 条待办
  const db = newDb();
  seedMemoryInjections(db, 120, utcText(NOW - DAY));
  const r1 = detectZeroFeedback(db as never, { now: NOW });
  ok(r1.readOk === true, 'C1 正常库 readOk=true');
  eq(r1.injections, 120, 'C2 注入计数=120（只算 source=memory，非 memory 行不计）');
  eq(r1.feedbacks, 0, 'C3 窗口内回执=0');
  eq(r1.weekKey, '2026-W51', 'C4 ISO 自然周键 = 2026-W51');
  eq(r1.created.length, 1, 'C5 注入 120 / 回执 0 ⇒ 产 1 条待办');
  const prop = db.prepare('SELECT id, kind, target, payload_json, status, source, note, counter_evidence, counter_required FROM wa_self_evolve_proposals').all() as Array<Record<string, unknown>>;
  eq(prop.length, 1, 'C6 待办表恰 1 行');
  eq(prop[0]?.status, 'pending', 'C7 只产 pending（不自动批准、不自动生效）');
  eq(prop[0]?.kind, 'rule', 'C8 走既有 rule 类知识待办（不新增类别）');
  eq(prop[0]?.target, 'self_rules.zero_feedback_2026_w51', 'C9 target 含同自然周去重键（self_rules 命名空间）');
  const payload = JSON.parse(String(prop[0]?.payload_json ?? '{}')) as Record<string, unknown>;
  eq(payload.text, ZERO_FEEDBACK_RULE_TEXT, 'C10 payload.text = 固定规则文本');
  eq(payload.signal, 'zero_feedback', 'C11 payload.signal = zero_feedback');
  eq(payload.injections, 120, 'C12 payload.injections 留证据可回查');
  eq(payload.weekKey, '2026-W51', 'C13 payload.weekKey 记去重键');
  ok(String(prop[0]?.counter_evidence ?? '').startsWith('grep:'), 'C14 带合格反例（grep: 前缀，过反例必填闸）');
  eq(prop[0]?.counter_required, 1, 'C15 requireCounter=true（人工闸照旧）');

  // C-2 同周再扫 ⇒ 不重复（去重键）
  const r2 = detectZeroFeedback(db as never, { now: NOW + DAY });
  eq(r2.created.length, 0, 'C16 同自然周再扫 ⇒ 不重复产');
  eq(r2.skipped[0]?.reason, 'pending_exists', 'C17 跳过原因 = pending_exists（同周 target 去重）');
  eq((db.prepare('SELECT COUNT(*) AS c FROM wa_self_evolve_proposals').get() as { c: number }).c, 1, 'C18 待办表仍 1 行');

  // C-3 次周仍零回执 ⇒ 一个新周键（同自然周只提醒一次，不是永不再提醒）
  const dbNext = newDb();
  seedMemoryInjections(dbNext, 120, utcText(NOW + 7 * DAY - DAY));
  const rNext = detectZeroFeedback(dbNext as never, { now: NOW + 7 * DAY });
  eq(rNext.weekKey, '2026-W52', 'C19 次周周键 = 2026-W52（与 2026-W51 不同）');
  eq(rNext.created.length, 1, 'C20 次周仍零回执 ⇒ 再提醒一条');
  const nextTarget = (dbNext.prepare('SELECT target FROM wa_self_evolve_proposals').get() as { target?: string })?.target;
  ok(String(nextTarget).endsWith('2026_w52'), 'C21 次周 target 挂新周键（不与上周撞 target）', String(nextTarget));

  // C-4 注入 10 次（低于阈值）⇒ 不产
  const dbLow = newDb();
  seedMemoryInjections(dbLow, 10, utcText(NOW - DAY));
  const rLow = detectZeroFeedback(dbLow as never, { now: NOW });
  eq(rLow.injections, 10, 'C22 注入 10 次（只计 memory 行）');
  eq(rLow.created.length, 0, 'C23 注入 10 次（低于阈值 100）⇒ 不产');
  eq(rLow.skipped[0]?.reason, 'below_threshold', 'C24 跳过原因 = below_threshold');

  // C-5 有回执 ⇒ 不产
  const dbFb = newDb();
  seedMemoryInjections(dbFb, 120, utcText(NOW - DAY));
  addFeedback(dbFb, 'f-1', 'm-0', 'helped', utcText(NOW - HOUR));
  const rFb = detectZeroFeedback(dbFb as never, { now: NOW });
  eq(rFb.feedbacks, 1, 'C25 窗口内回执=1');
  eq(rFb.created.length, 0, 'C26 有回执 ⇒ 不产');
  eq(rFb.skipped[0]?.reason, 'has_feedback', 'C27 跳过原因 = has_feedback');
  ok(!tableExists(dbFb, 'wa_self_evolve_proposals'), 'C28 有回执时连提案表都不碰（无待办落库）');

  // C-6 阈值 / 窗口读 wa_settings（键名一处真源）
  const dbSet = newDb();
  seedMemoryInjections(dbSet, 120, utcText(NOW - DAY));
  dbSet.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(ZERO_FEEDBACK_MIN_INJECTIONS_KEY, '150');
  const rHi = detectZeroFeedback(dbSet as never, { now: NOW });
  eq(rHi.minInjections, 150, 'C29 阈值取 wa_settings 键值（150）而非写死 100');
  eq(rHi.created.length, 0, 'C30 阈值抬到 150 ⇒ 注入 120 不够，不产');
  dbSet.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(ZERO_FEEDBACK_MIN_INJECTIONS_KEY, '50');
  const rLo = detectZeroFeedback(dbSet as never, { now: NOW });
  eq(rLo.minInjections, 50, 'C31 阈值降到 50 同源生效');
  eq(rLo.created.length, 1, 'C32 阈值 50 ⇒ 注入 120 够，产 1 条');
  ok(ZERO_FEEDBACK_DEFAULT_MIN_INJECTIONS === 100, 'C33 缺省阈值 = 100（方案口径）');

  const dbWin = newDb();
  seedMemoryInjections(dbWin, 120, utcText(NOW - 3 * DAY));
  dbWin.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run(ZERO_FEEDBACK_WINDOW_DAYS_KEY, '1');
  const rWin = detectZeroFeedback(dbWin as never, { now: NOW });
  eq(rWin.windowDays, 1, 'C34 观察窗读 wa_settings 键值（1 天）');
  eq(rWin.injections, 0, 'C35 3 天前的注入落出 1 天窗 ⇒ 计 0');
  eq(rWin.created.length, 0, 'C36 窗口内无注入 ⇒ 不产');

  // C-7 旧库缺表 ⇒ 不抛、不产待办
  const old = newDb({ withInjections: false, withFeedback: false });
  let threw = false;
  let rOld: ReturnType<typeof detectZeroFeedback> | null = null;
  try {
    rOld = detectZeroFeedback(old as never, { now: NOW });
  } catch {
    threw = true;
  }
  ok(!threw, 'C37 旧库缺表 ⇒ detectZeroFeedback 不抛');
  ok(rOld?.readOk === false, 'C38 readOk=false（读不到不是「零回执」）');
  eq(rOld?.created.length, 0, 'C39 缺表 ⇒ 不产待办');
  eq(rOld?.skipped[0]?.reason, 'read_failed', 'C40 跳过原因 = read_failed');
  ok(!tableExists(old, 'wa_self_evolve_proposals'), 'C41 缺表时没有待办落库（提案表都没建）');

  // C-8 不自动改任何权重：回执表/记忆表逐行不变、不写规则清单
  const dbRo = newDb();
  seedMemoryInjections(dbRo, 120, utcText(NOW - DAY));
  const snapInj = JSON.stringify(dbRo.prepare('SELECT * FROM wa_context_injections ORDER BY id').all());
  const snapFb = JSON.stringify(dbRo.prepare('SELECT * FROM wa_memory_feedback ORDER BY id').all());
  detectZeroFeedback(dbRo as never, { now: NOW });
  ok(JSON.stringify(dbRo.prepare('SELECT * FROM wa_context_injections ORDER BY id').all()) === snapInj, 'C42 注入账逐行不变（只读）');
  ok(JSON.stringify(dbRo.prepare('SELECT * FROM wa_memory_feedback ORDER BY id').all()) === snapFb, 'C43 回执账逐行不变（不自动改权重）');
  ok(!dbRo.prepare("SELECT 1 AS ok FROM wa_settings WHERE key = 'agent.self_rules'").get(), 'C44 不写 agent.self_rules（未自动生效任何规则）');
  ok(!dbRo.prepare("SELECT 1 AS ok FROM wa_settings WHERE key = 'memory_feedback_mode'").get(), 'C45 不改 memory_feedback_mode（开关不动）');

  db.close();
  dbNext.close();
  dbLow.close();
  dbFb.close();
  dbSet.close();
  dbWin.close();
  old.close();
  dbRo.close();
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as { ok?: number } | undefined;
  return !!row?.ok;
}

// ── D ISO 自然周键口径 ────────────────────────────────────────────────────────
function sectionD(): void {
  console.log('\n【D】ISO 自然周键：跨年 / 周界口径');
  eq(isoWeekKeyOf(Date.UTC(2026, 11, 18)), '2026-W51', 'D1 2026-12-18（周五）= 2026-W51');
  eq(isoWeekKeyOf(Date.UTC(2026, 11, 14)), '2026-W51', 'D2 2026-12-14（周一）= 同周 2026-W51');
  eq(isoWeekKeyOf(Date.UTC(2026, 11, 20)), '2026-W51', 'D3 2026-12-20（周日）= 同周 2026-W51');
  eq(isoWeekKeyOf(Date.UTC(2026, 11, 21)), '2026-W52', 'D4 2026-12-21（周一）= 次周 2026-W52');
  eq(isoWeekKeyOf(Date.UTC(2026, 0, 1)), '2026-W01', 'D5 2026-01-01（周四）= 2026-W01（首个周四所在周）');
  eq(isoWeekKeyOf(Date.UTC(2025, 11, 29)), '2026-W01', 'D6 2025-12-29（周一）属 2026-W01（跨年周归属按周四）');
}

// ── S 静态接线 ───────────────────────────────────────────────────────────────
function sectionS(): void {
  console.log('\n【S】静态接线：渲染层引新 IPC 与卡文案 / IPC 直调同源函数 / scan 作业接线 / 不新增类别');

  const view = code(`${A}/src/main/core/memory-feedback-view.ts`);
  ok(!/^\s*import\s/m.test(view), 'S1 memory-feedback-view.ts 零 import（renderer 可直引）');
  ok(view.includes('MEMORY_FEEDBACK_EFFECT_EMPTY_LABEL = \'尚无回执\''), 'S2 空态文案「尚无回执」真源在零依赖视图模块');
  ok(view.includes('export function feedbackEffectCardOf'), 'S3 视图纯函数 feedbackEffectCardOf 导出');

  const page = code(`${A}/renderer/src/pages/MemoriesPage.tsx`);
  ok(page.includes("'memory:feedbackEffect'"), 'S4 MemoriesPage 引新只读 IPC memory:feedbackEffect');
  ok(page.includes('回执效果'), 'S5 MemoriesPage 有「回执效果」卡文案');
  ok(page.includes('feedbackEffectCardOf'), 'S6 MemoriesPage 用同一份视图纯函数（不重算数字）');
  ok(page.includes('card.emptyLabel'), 'S7 空态上屏 card.emptyLabel（不是数字 0）');
  ok(page.includes('data-feedback-effect-empty'), 'S8 空态有可判定标记（data-feedback-effect-empty）');
  ok(!/setFeedbackEffect\(0\)/.test(page), 'S9 读不到时不写死 0 回执（不冒充已统计为 0）');

  const ipc = code(`${A}/src/main/ipc/admin.ipc.ts`);
  ok(ipc.includes("ipcMain.handle('memory:feedbackEffect'"), 'S10 IPC 注册 memory:feedbackEffect');
  ok(ipc.includes('memoryFeedbackEffect(db)'), 'S11 IPC handler 直接返回 memoryFeedbackEffect 结果（不重算第二份）');

  const stats = code(`${A}/src/main/core/memory-injection-stats.ts`);
  ok(stats.includes('lastFeedbackAt: string | null'), 'S12 MemoryFeedbackEffect 增只读字段 lastFeedbackAt');
  ok(stats.includes('lastFeedbackAt: latestFeedbackAtOf(rows)'), 'S13 lastFeedbackAt 由同一函数从同一批 rows 汇总');

  const scan = code(`${A}/src/main/core/self-evolve-scan.ts`);
  ok(scan.includes('export function detectZeroFeedback'), 'S14 self-evolve-scan.ts 导出 detectZeroFeedback');
  ok(scan.includes('detectZeroFeedback(db, opts)'), 'S15 全源汇总入口引 detectZeroFeedback');
  ok(scan.includes('ZERO_FEEDBACK_MIN_INJECTIONS_KEY'), 'S16 阈值键名一处真源');
  ok(!/INSERT\s+INTO\s+wa_settings/i.test(scan), 'S17 自省不直接写 wa_settings（不自动生效）');
  ok(!/INSERT\s+INTO\s+wa_memories|UPDATE\s+wa_memories/i.test(scan), 'S18 自省不写记忆表（不自动改权重）');

  const jobs = code(`${A}/src/main/core/jobs/index.ts`);
  ok(jobs.includes('detectZeroFeedback(db)'), 'S19 self-evolve-scan 作业接 detectZeroFeedback');
  ok(jobs.includes("emitKnowledgeChanged('self_evolve.scan'"), 'S20 产出后走既有 knowledge.changed 通道');

  const ch = code(`${A}/src/main/core/app-event-channel.ts`);
  ok(ch.includes("'knowledge.changed': 'approval.needed'"), 'S21 事件归类仍为 approval.needed（不新增事件类别）');

  // 既有判据一字未改
  const mf = code(`${A}/src/main/core/memory-feedback.ts`);
  ok(mf.includes("export const MEMORY_FEEDBACK_VERDICTS = ['helped', 'misled'] as const"), 'S22 回执词表未改');
  ok(mf.includes('export const FEEDBACK_COOLDOWN_HOURS = 24;'), 'S23 冷静期 24h 未改');
  ok(mf.includes('export const FEEDBACK_GATE_STREAK = 3;'), 'S24 硬闸 3 次未改');
  eq(FEEDBACK_COOLDOWN_HOURS, 24, 'S25 运行时常量：冷静期 = 24');
  eq(FEEDBACK_GATE_STREAK, 3, 'S26 运行时常量：硬闸 = 3');
  eq([...MEMORY_FEEDBACK_VERDICTS], ['helped', 'misled'], 'S27 运行时词表仍是两值');
}

function main(): void {
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionS();
  console.log('\n=== build pins ===');
  checkBuildPins(ok);
  console.log(`\n[rr_zx_20261218_12_s2] ${pass} passed, ${fail} failed`);
  process.exitCode = fail === 0 ? 0 : 1;
}

main();
