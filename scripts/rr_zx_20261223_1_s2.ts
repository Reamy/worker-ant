/**
 * zx_20261223_1 S2 受控回归 —— 用户情绪 → 回执语气（core）。
 *
 * 覆盖：
 *   A 纯判据：`affectOfFeedback`（kind 合法 + TTL 内才出档；未知 kind / 缺 at / 坏 at / 过期 / 未来 / 自定义 ttl ⇒ neutral）
 *     + `affectLeadOf`（neutral ⇒ null）+ `AFFECT_LEAD` 三档不含任何状态词 + 词表**同源**（只引 feedback-ingest）；
 *   B 项目级读数 `latestFeedbackAffect`：同项目最近一条 rework/praise ⇒ 对应档；8 天前 / 别的项目 /
 *     kind 未知 / 无记录 / projectId 空 ⇒ neutral；payload.at 缺/坏退 occurred_at；两次都坏 ⇒ neutral；
 *     坏 JSON 跳过；缺 wa_event_log 表 ⇒ neutral 不抛；只读（前后快照逐行相同）；
 *   C **默认接线**（直调 `buildTaskNotice`）：项目最近一条 feedback 为 rework/praise 且在 7 天内 ⇒
 *     消息带该开场句（在结论行之后、状态词仍由 DB 现查）；无反馈 / 未知 kind / 8 天前 / **别的项目** ⇒
 *     与无反馈基线**逐字节相等**；`im.notice_affect=false` ⇒ 与基线逐字节相等；缺表 / 坏 JSON ⇒ 不抛且同基线；
 *     `extra.affect` 可覆盖（rework ⇒ 带句；neutral ⇒ 同基线）；
 *   D **不谎报**：DB 状态 failed、调用方传 completed（且项目有 rework 反馈）⇒ 仍说「失败」、不出现「已完成」，
 *     affect 不改变状态词；
 *   E 设置的键名实：`im.notice_affect` 在 BOOL_SETTING_KEYS / 设置页中文名表 / 不在 ADVANCED_DEFAULT_OFF_KEYS；
 *   F **静态接线**：`task-notice.ts` 引 `affectLeadOf` 与 `latestFeedbackAffect`；`buildTaskNotice(` 全仓
 *     调用点计数仍为 7（不因情绪改调用方签名）；`affect-tone.ts` 不出现第二份词表（只从 feedback-ingest import）、
 *     零 electron / 零网络；`git diff` 不动 feedback-ingest.ts 的写口；
 *   Z build pins。
 *
 * 纪律：直引真源（改签名即编译期红）；只用内存 SQLite；零网络 / 零 electron；
 *   「TTL 边界」用注入 nowMs 的纯函数钉，`buildTaskNotice` 走真时钟故只用 1 天 / 8 天这类宽裕偏移。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  AFFECT_LEAD,
  AFFECT_TTL_MS,
  AFFECT_FEEDBACK_WORDS,
  affectLeadOf,
  affectOfFeedback,
  latestFeedbackAffect,
} from '../apps/worker-ant-desktop/src/main/core/affect-tone.js';
import {
  FEEDBACK_PRAISE_WORDS,
  FEEDBACK_REWORK_WORDS,
} from '../apps/worker-ant-desktop/src/main/core/feedback-ingest.js';
import { buildTaskNotice } from '../apps/worker-ant-desktop/src/main/core/task-notice.js';
import { BOOL_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/settings-bool.js';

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
const CORE = path.join(ROOT, 'apps/worker-ant-desktop/src/main/core');
const RENDERER_LIB = path.join(ROOT, 'apps/worker-ant-desktop/renderer/src/lib');
const read = (abs: string): string => fs.readFileSync(abs, 'utf-8');

const DAY = 24 * 3600_000;
// 纯函数段用注入时钟；buildTaskNotice 段走真时钟（故只用 1 天 / 8 天这类宽裕偏移，不钉边界毫秒）。
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const REAL_NOW = Date.now();

/** 状态词（`task-notice.ts` 的 STATUS_WORD 口径）——开场句里一个都不许有。 */
const STATUS_WORD_RE = /已完成|失败|已暂停|待执行|准备中|执行中|已归档|偏离目标/;

/** 最小表集：wa_tasks / wa_settings + wa_event_log（`withEventLog:false` 即「缺表」标本）。 */
function newDb(opts: { withEventLog?: boolean } = {}): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT, parent_task_id TEXT,
      title TEXT, status TEXT, context_json TEXT
    );
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
  `);
  if (opts.withEventLog !== false) {
    db.exec(`
      CREATE TABLE wa_event_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL,
        event_type TEXT NOT NULL, aggregate_type TEXT NOT NULL DEFAULT '',
        aggregate_id TEXT NOT NULL DEFAULT '', aggregate_version INTEGER NOT NULL DEFAULT 1,
        payload TEXT NOT NULL DEFAULT '{}', metadata TEXT DEFAULT '{}',
        occurred_at TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now'))
      );
    `);
  }
  return db;
}

function addTask(
  db: DatabaseSync,
  id: string,
  o: { projectId?: string | null; title?: string; status?: string } = {},
): void {
  db.prepare(
    'INSERT INTO wa_tasks (id, project_id, parent_task_id, title, status, context_json) VALUES (?, ?, NULL, ?, ?, ?)',
  ).run(id, o.projectId ?? 'p1', o.title ?? '情绪任务', o.status ?? 'completed', '{}');
}

let fbSeq = 0;
/** 造一条 `feedback.ingested` 事件（payload 形状与 feedback-ingest 的 emit 同：kind/at/projectId/taskId…）。 */
function addFeedback(
  db: DatabaseSync,
  o: { projectId?: string; kind?: string; at?: string; occurredAt?: string; rawPayload?: string },
): void {
  fbSeq += 1;
  const payload = o.rawPayload ?? JSON.stringify({
    feedbackId: `fb-${fbSeq}`,
    memoryId: `m-${fbSeq}`,
    kind: o.kind,
    via: 'desktop',
    ref: `r-${fbSeq}`,
    taskId: 't1',
    taskId8: 't1',
    projectId: o.projectId ?? '',
    at: o.at,
  });
  db.prepare(
    "INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, payload, occurred_at) VALUES (?, 'feedback.ingested', 'feedback', 'feedback', ?, ?)",
  ).run(`ev-fb-${fbSeq}`, payload, o.occurredAt ?? o.at ?? iso(REAL_NOW));
}

// ── A 纯判据（注入时钟）──────────────────────────────────────────────────────
function sectionA(): void {
  console.log('\n【A】affectOfFeedback / affectLeadOf / AFFECT_LEAD');
  eq(AFFECT_TTL_MS, 7 * 24 * 3600_000, 'A-1 AFFECT_TTL_MS = 7 天');
  eq(affectOfFeedback({ kind: 'rework', at: iso(NOW - DAY) }, NOW), 'rework', 'A-2 1 天前 rework ⇒ rework');
  eq(affectOfFeedback({ kind: 'praise', at: iso(NOW - DAY) }, NOW), 'praise', 'A-3 1 天前 praise ⇒ praise');
  eq(affectOfFeedback({ kind: 'rework', at: iso(NOW - AFFECT_TTL_MS) }, NOW), 'rework', 'A-4 正好 7 天 ⇒ 仍在 TTL 内');
  eq(affectOfFeedback({ kind: 'rework', at: iso(NOW - AFFECT_TTL_MS - 1) }, NOW), 'neutral', 'A-5 7 天 + 1ms ⇒ neutral');
  eq(affectOfFeedback({ kind: 'rework', at: iso(NOW - 8 * DAY) }, NOW), 'neutral', 'A-6 8 天前 ⇒ neutral');
  eq(affectOfFeedback({ kind: 'unknown_kind', at: iso(NOW - DAY) }, NOW), 'neutral', 'A-7 kind 未知 ⇒ neutral');
  eq(affectOfFeedback({ at: iso(NOW - DAY) }, NOW), 'neutral', 'A-8 kind 缺 ⇒ neutral');
  eq(affectOfFeedback({ kind: 'rework' }, NOW), 'neutral', 'A-9 at 缺 ⇒ neutral');
  eq(affectOfFeedback({ kind: 'rework', at: 'not-a-date' }, NOW), 'neutral', 'A-10 at 坏 ⇒ neutral');
  eq(affectOfFeedback({ kind: 'rework', at: iso(NOW + DAY) }, NOW), 'neutral', 'A-11 未来时刻 ⇒ neutral（不猜）');
  eq(affectOfFeedback({ kind: 'rework', at: iso(NOW - 2 * DAY) }, NOW, DAY), 'neutral', 'A-12 自定义 ttl=1 天 ⇒ 2 天前 neutral');
  eq(affectOfFeedback({ kind: 'rework', at: iso(NOW - 2 * DAY) }, NOW, 3 * DAY), 'rework', 'A-13 自定义 ttl=3 天 ⇒ 2 天前 rework');
  eq(affectOfFeedback({ kind: 'rework', at: iso(NOW - DAY) }, Number.NaN), 'neutral', 'A-14 nowMs 非有限 ⇒ neutral');

  ok(typeof affectLeadOf('rework') === 'string' && affectLeadOf('rework') !== '', 'A-15 affectLeadOf(rework) 非空', String(affectLeadOf('rework')));
  ok(typeof affectLeadOf('praise') === 'string' && affectLeadOf('praise') !== '', 'A-16 affectLeadOf(praise) 非空', String(affectLeadOf('praise')));
  eq(affectLeadOf('neutral'), null, 'A-17 affectLeadOf(neutral) ⇒ null');
  eq(affectLeadOf('rework'), AFFECT_LEAD.rework, 'A-18 affectLeadOf(rework) 取自 AFFECT_LEAD 真源');
  eq(AFFECT_LEAD.neutral, '', 'A-19 AFFECT_LEAD.neutral 为空串');
  ok(!STATUS_WORD_RE.test(AFFECT_LEAD.rework), 'A-20 rework 开场句不含任何状态词', AFFECT_LEAD.rework);
  ok(!STATUS_WORD_RE.test(AFFECT_LEAD.praise), 'A-21 praise 开场句不含任何状态词', AFFECT_LEAD.praise);

  // 词表同源（G6：别抄第二份）
  ok(AFFECT_FEEDBACK_WORDS.praise === FEEDBACK_PRAISE_WORDS, 'A-22 praise 词表引用 === feedback-ingest 的 FEEDBACK_PRAISE_WORDS');
  ok(AFFECT_FEEDBACK_WORDS.rework === FEEDBACK_REWORK_WORDS, 'A-23 rework 词表引用 === feedback-ingest 的 FEEDBACK_REWORK_WORDS');
}

// ── B 项目级读数 latestFeedbackAffect ────────────────────────────────────────
function sectionB(): void {
  console.log('\n【B】latestFeedbackAffect：项目级 + TTL + 缺表 / 坏 JSON / 只读');
  const db = newDb();
  addTask(db, 't1', { projectId: 'p1' });
  eq(latestFeedbackAffect(db as never, { projectId: 'p1', nowMs: NOW }), 'neutral', 'B-1 无反馈 ⇒ neutral');
  eq(latestFeedbackAffect(db as never, { projectId: '', nowMs: NOW }), 'neutral', 'B-2 projectId 空 ⇒ neutral');

  addFeedback(db, { projectId: 'p1', kind: 'rework', at: iso(NOW - 1 * DAY) });
  const before = JSON.stringify(db.prepare('SELECT * FROM wa_event_log ORDER BY id').all());
  eq(latestFeedbackAffect(db as never, { projectId: 'p1', nowMs: NOW }), 'rework', 'B-3 同项目 1 天前 rework ⇒ rework');
  const after = JSON.stringify(db.prepare('SELECT * FROM wa_event_log ORDER BY id').all());
  eq(after, before, 'B-4 latestFeedbackAffect 只读（前后快照逐行相同）');
  eq(latestFeedbackAffect(db as never, { projectId: 'p2', nowMs: NOW }), 'neutral', 'B-5 反馈属别的项目 ⇒ neutral（跨项目不串）');

  addFeedback(db, { projectId: 'p1', kind: 'praise', at: iso(NOW - 0.5 * DAY) });
  eq(latestFeedbackAffect(db as never, { projectId: 'p1', nowMs: NOW }), 'praise', 'B-6 最近一条是 praise ⇒ praise（取最近一条）');

  addFeedback(db, { projectId: 'p1', kind: 'unknown_kind', at: iso(NOW - 0.1 * DAY) });
  eq(latestFeedbackAffect(db as never, { projectId: 'p1', nowMs: NOW }), 'neutral', 'B-7 最近一条 kind 未知 ⇒ neutral（更早的 praise 不再生效）');

  // 8 天前 ⇒ 过期
  const dbOld = newDb();
  addTask(dbOld, 't1', { projectId: 'p1' });
  addFeedback(dbOld, { projectId: 'p1', kind: 'rework', at: iso(NOW - 8 * DAY) });
  eq(latestFeedbackAffect(dbOld as never, { projectId: 'p1', nowMs: NOW }), 'neutral', 'B-8 8 天前 ⇒ neutral（TTL 过期）');

  // payload.at 缺 ⇒ 退 occurred_at
  const dbOcc = newDb();
  addTask(dbOcc, 't1', { projectId: 'p1' });
  addFeedback(dbOcc, { projectId: 'p1', kind: 'praise', occurredAt: iso(NOW - 1 * DAY) });
  eq(latestFeedbackAffect(dbOcc as never, { projectId: 'p1', nowMs: NOW }), 'praise', 'B-9 payload 无 at ⇒ 按 occurred_at 判 TTL');

  // payload.at 坏 ⇒ 退 occurred_at；两者都坏 ⇒ neutral
  const dbBadAt = newDb();
  addTask(dbBadAt, 't1', { projectId: 'p1' });
  addFeedback(dbBadAt, { projectId: 'p1', kind: 'praise', at: 'not-a-date', occurredAt: iso(NOW - 1 * DAY) });
  eq(latestFeedbackAffect(dbBadAt as never, { projectId: 'p1', nowMs: NOW }), 'praise', 'B-10 payload.at 坏 ⇒ 退 occurred_at');
  const dbBadAt2 = newDb();
  addTask(dbBadAt2, 't1', { projectId: 'p1' });
  addFeedback(dbBadAt2, { projectId: 'p1', kind: 'praise', at: 'bad', occurredAt: 'also-bad' });
  eq(latestFeedbackAffect(dbBadAt2 as never, { projectId: 'p1', nowMs: NOW }), 'neutral', 'B-11 at 与 occurred_at 都坏 ⇒ neutral');

  // 坏 JSON：跳过这一笔；坏 + 好 ⇒ 好的一笔仍生效
  const dbBadJson = newDb();
  addTask(dbBadJson, 't1', { projectId: 'p1' });
  addFeedback(dbBadJson, { rawPayload: '{not-json', occurredAt: iso(NOW - 1 * DAY) });
  eq(latestFeedbackAffect(dbBadJson as never, { projectId: 'p1', nowMs: NOW }), 'neutral', 'B-12 坏 JSON ⇒ neutral（不抛）');
  addFeedback(dbBadJson, { projectId: 'p1', kind: 'rework', at: iso(NOW - 1 * DAY) });
  eq(latestFeedbackAffect(dbBadJson as never, { projectId: 'p1', nowMs: NOW }), 'rework', 'B-13 坏 JSON 跳过，好的一笔仍生效');

  // 缺 wa_event_log 表 ⇒ neutral 不抛
  const dbNoLog = newDb({ withEventLog: false });
  addTask(dbNoLog, 't1', { projectId: 'p1' });
  let threw = false;
  let r = '';
  try { r = latestFeedbackAffect(dbNoLog as never, { projectId: 'p1', nowMs: NOW }); } catch { threw = true; }
  ok(!threw && r === 'neutral', 'B-14 缺 wa_event_log 表 ⇒ neutral 不抛', `threw=${threw} r=${r}`);

  // 无 projectId 的反馈行不进任何项目
  const dbNoProj = newDb();
  addTask(dbNoProj, 't1', { projectId: 'p1' });
  addFeedback(dbNoProj, { kind: 'rework', at: iso(NOW - 1 * DAY) });
  eq(latestFeedbackAffect(dbNoProj as never, { projectId: 'p1', nowMs: NOW }), 'neutral', 'B-15 payload.projectId 空 ⇒ 不进任何项目');
}

// ── C 默认接线：buildTaskNotice 直调 ─────────────────────────────────────────
/** 造一个只含 wa_tasks / wa_settings / wa_event_log 的库，并给一条 completed 任务（t1, project p1）。 */
function noticeDb(): DatabaseSync {
  const db = newDb();
  addTask(db, 't1', { projectId: 'p1', status: 'completed' });
  return db;
}
const msgOf = (db: DatabaseSync, extra?: { affect?: 'praise' | 'rework' | 'neutral' }): string =>
  buildTaskNotice(db as never, 't1', 'completed', extra).message;

function sectionC(): void {
  console.log('\n【C】默认接线：项目最近反馈 ⇒ 回执带开场句；neutral / 开关关 ⇒ 与基线逐字节相等');
  const baseDb = noticeDb();
  const base = buildTaskNotice(baseDb as never, 't1', 'completed');
  ok(base.message.includes('已完成'), 'C-1 基线消息带 DB 现查状态词「已完成」', base.message.split('\n')[0]);

  // (正) rework 7 天内 ⇒ 带 rework 开场句
  const dbRework = noticeDb();
  addFeedback(dbRework, { projectId: 'p1', kind: 'rework', at: iso(REAL_NOW - 1 * DAY) });
  const mRework = msgOf(dbRework);
  ok(mRework.includes(AFFECT_LEAD.rework), 'C-2 项目最近反馈 rework（1 天前）⇒ 消息带 rework 开场句', mRework.split('\n').slice(1).find((l) => l.includes('打回')));
  ok(mRework.includes('已完成'), 'C-3 带情绪开场后状态词仍从 DB 现查（「已完成」在）');
  eq(mRework.split('\n')[1], AFFECT_LEAD.rework, 'C-4 开场句在结论行之后（第 2 行）');
  ok(mRework !== base.message, 'C-5 带句消息与中性基线不同（默认接线确实生效）');

  // (正) praise 7 天内 ⇒ 带 praise 开场句
  const dbPraise = noticeDb();
  addFeedback(dbPraise, { projectId: 'p1', kind: 'praise', at: iso(REAL_NOW - 1 * DAY) });
  const mPraise = msgOf(dbPraise);
  ok(mPraise.includes(AFFECT_LEAD.praise), 'C-6 项目最近反馈 praise（1 天前）⇒ 消息带 praise 开场句');
  ok(!mPraise.includes(AFFECT_LEAD.rework), 'C-7 praise 档不串 rework 开场句');
  ok(mPraise !== base.message, 'C-8 praise 消息与中性基线不同');

  // (反) 无反馈 / kind 未知 / 8 天前 / 别的项目 ⇒ 与基线逐字节相等
  eq(msgOf(noticeDb()), base.message, 'C-9 无反馈 ⇒ 与基线逐字节相等');

  const dbUnknown = noticeDb();
  addFeedback(dbUnknown, { projectId: 'p1', kind: 'unknown_kind', at: iso(REAL_NOW - 1 * DAY) });
  eq(msgOf(dbUnknown), base.message, 'C-10 kind 未知 ⇒ 与基线逐字节相等');

  const dbOld = noticeDb();
  addFeedback(dbOld, { projectId: 'p1', kind: 'rework', at: iso(REAL_NOW - 8 * DAY) });
  eq(msgOf(dbOld), base.message, 'C-11 8 天前 ⇒ 与基线逐字节相等（TTL 过期）');

  const dbOther = noticeDb();
  addFeedback(dbOther, { projectId: 'p2', kind: 'rework', at: iso(REAL_NOW - 1 * DAY) });
  eq(msgOf(dbOther), base.message, 'C-12 feedback 属别的项目 ⇒ 与基线逐字节相等（跨项目不串）');

  // (边界) 开关 im.notice_affect=false ⇒ 与未开时逐字节相同
  const dbOff = noticeDb();
  addFeedback(dbOff, { projectId: 'p1', kind: 'rework', at: iso(REAL_NOW - 1 * DAY) });
  dbOff.prepare("INSERT INTO wa_settings (key, value) VALUES ('im.notice_affect', 'false')").run();
  eq(msgOf(dbOff), base.message, 'C-13 im.notice_affect=false ⇒ 与未开时逐字节相同');
  // 反证：开回去就带句（证「开关关」确实靠这个键）
  dbOff.prepare("UPDATE wa_settings SET value = 'true' WHERE key = 'im.notice_affect'").run();
  eq(msgOf(dbOff), mRework, 'C-14 把 im.notice_affect 设回 true ⇒ 与开时逐字节相同');

  // (边界) 缺 wa_event_log 表 ⇒ 不抛、与基线相等
  const dbNoLog = newDb({ withEventLog: false });
  addTask(dbNoLog, 't1', { projectId: 'p1', status: 'completed' });
  let threw = false;
  let mNoLog = '';
  try { mNoLog = buildTaskNotice(dbNoLog as never, 't1', 'completed').message; } catch { threw = true; }
  ok(!threw, 'C-15 缺 wa_event_log 表 ⇒ buildTaskNotice 不抛');
  eq(mNoLog, base.message, 'C-16 缺 wa_event_log 表 ⇒ 与基线逐字节相等');

  // (边界) 坏 JSON ⇒ 不抛、与基线相等
  const dbBadJson = noticeDb();
  addFeedback(dbBadJson, { rawPayload: '{not-json', occurredAt: iso(REAL_NOW - 1 * DAY) });
  let threw2 = false;
  let mBad = '';
  try { mBad = buildTaskNotice(dbBadJson as never, 't1', 'completed').message; } catch { threw2 = true; }
  ok(!threw2 && mBad === base.message, 'C-17 坏 JSON ⇒ 不抛且与基线逐字节相等', `threw=${threw2}`);

  // extra.affect 覆盖：rework ⇒ 带句；neutral ⇒ 同基线
  const mOverride = msgOf(noticeDb(), { affect: 'rework' });
  ok(mOverride.includes(AFFECT_LEAD.rework), 'C-18 extra.affect=rework 覆盖 ⇒ 消息带该开场句');
  eq(msgOf(dbRework, { affect: 'neutral' }), base.message, 'C-19 extra.affect=neutral 覆盖 ⇒ 与基线逐字节相等');

  // 旧库无 project_id 列 ⇒ 不猜项目 ⇒ 与基线相等、不抛
  const dbNoCol = newDb();
  dbNoCol.exec("CREATE TABLE wa_tasks_legacy AS SELECT 1 AS x");
  dbNoCol.exec('DROP TABLE wa_tasks');
  dbNoCol.exec("CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, title TEXT, status TEXT, context_json TEXT)");
  dbNoCol.prepare("INSERT INTO wa_tasks (id, title, status, context_json) VALUES ('t1', '情绪任务', 'completed', '{}')").run();
  let threw3 = false;
  let mNoCol = '';
  try { mNoCol = buildTaskNotice(dbNoCol as never, 't1', 'completed').message; } catch { threw3 = true; }
  ok(!threw3, 'C-20 旧库无 project_id 列 ⇒ 不抛');
  ok(mNoCol.includes('已完成') && !mNoCol.includes(AFFECT_LEAD.rework), 'C-21 旧库无 project_id 列 ⇒ 中性（不猜项目）');
}

// ── D 不谎报：状态词沿用 task-notice 同一把尺 ────────────────────────────────
function sectionD(): void {
  console.log('\n【D】不谎报：DB 状态 failed + 调用方传 completed ⇒ 仍说「失败」（affect 不改变）');
  const dbFail = newDb();
  addTask(dbFail, 't1', { projectId: 'p1', status: 'failed' });
  const nNeutral = buildTaskNotice(dbFail as never, 't1', 'completed');
  eq(nNeutral.status, 'failed', 'D-1 状态词来自 DB 现查（status=failed）');
  ok(nNeutral.message.includes('失败'), 'D-2 无情绪时仍说「失败」');
  ok(!nNeutral.message.includes('已完成'), 'D-3 无情绪时不出现「已完成」');

  addFeedback(dbFail, { projectId: 'p1', kind: 'rework', at: iso(REAL_NOW - 1 * DAY) });
  const nAffect = buildTaskNotice(dbFail as never, 't1', 'completed');
  eq(nAffect.status, 'failed', 'D-4 带情绪后 status 仍为 failed');
  ok(nAffect.message.includes('失败'), 'D-5 带情绪后仍说「失败」（不因 affect 改变状态词）');
  ok(!nAffect.message.includes('已完成'), 'D-6 带情绪后不出现「已完成」');
  ok(nAffect.message.includes(AFFECT_LEAD.rework), 'D-7 情绪开场句确实加上了（与状态词互不干扰）');
  eq(nAffect.level, 'fail', 'D-8 语气档仍由 DB 状态派生（level=fail）');
}

// ── E 设置键名实 ─────────────────────────────────────────────────────────────
function sectionE(): void {
  console.log('\n【E】设置键 im.notice_affect：白名单 / 中文名 / 缺省开');
  ok(BOOL_SETTING_KEYS.includes('im.notice_affect'), 'E-1 im.notice_affect 在 BOOL_SETTING_KEYS 白名单');
  const optsSrc = read(path.join(RENDERER_LIB, 'settings-options.ts'));
  ok(optsSrc.includes("'im.notice_affect':"), 'E-2 设置页高级区中文名表含该键（用户可见文案同源）');
  const defaultOffBlock = optsSrc.slice(optsSrc.indexOf('ADVANCED_DEFAULT_OFF_KEYS'), optsSrc.indexOf('ADVANCED_GROUPS'));
  ok(!defaultOffBlock.includes('notice_affect'), 'E-3 该键缺省开（不在 ADVANCED_DEFAULT_OFF_KEYS）');
}

// ── F 静态接线 ───────────────────────────────────────────────────────────────
function walkTs(dir: string, out: string[] = []): string[] {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkTs(p, out);
    else if (ent.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

function sectionF(): void {
  console.log('\n【F】静态接线：task-notice 引真源 / 调用点 7 / 无第二份词表 / 零 electron / 不动写口');
  const tnSrc = read(path.join(CORE, 'task-notice.ts'));
  const atSrc = read(path.join(CORE, 'affect-tone.ts'));
  const atCode = stripKeepingLines(atSrc).join('\n');

  ok(/import\s*\{[^}]*\baffectLeadOf\b[^}]*\blatestFeedbackAffect\b[^}]*\}\s*from\s*'\.\/affect-tone\.js'/.test(tnSrc)
    || (/import\s*\{[^}]*\baffectLeadOf\b[^}]*\}\s*from\s*'\.\/affect-tone\.js'/.test(tnSrc)
      && /import\s*\{[^}]*\blatestFeedbackAffect\b[^}]*\}\s*from\s*'\.\/affect-tone\.js'/.test(tnSrc)),
    'F-1 task-notice.ts 引 affectLeadOf 与 latestFeedbackAffect');
  ok(tnSrc.includes('affectLeadOf(resolveAffect('), 'F-2 task-notice.ts 用 affectLeadOf 拼开场句');
  ok(tnSrc.includes('latestFeedbackAffect(db, { projectId, nowMs: Date.now() })'), 'F-3 派生走 latestFeedbackAffect（项目级）');
  ok(tnSrc.includes("readBoolSetting(db, 'im.notice_affect')"), 'F-4 开关读口是 readBoolSetting（缺省开）');

  // buildTaskNotice( 调用点计数仍为 7（不含定义行）
  const srcFiles = walkTs(path.join(ROOT, 'apps/worker-ant-desktop/src'));
  let calls = 0;
  const sites: string[] = [];
  for (const f of srcFiles) {
    const lines = read(f).split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? '';
      if (!line.includes('buildTaskNotice(')) continue;
      if (/function\s+buildTaskNotice\s*\(/.test(line)) continue; // 定义行不算调用点
      calls += 1;
      sites.push(`${path.relative(ROOT, f)}:${i + 1}`);
    }
  }
  ok(calls === 7, 'F-5 buildTaskNotice( 全仓调用点计数仍为 7', `calls=${calls} — ${sites.join(' | ')}`);

  // 无第二份词表：词表只从 feedback-ingest import
  ok(/FEEDBACK_PRAISE_WORDS/.test(atSrc) && /FEEDBACK_REWORK_WORDS/.test(atSrc), 'F-6 affect-tone 从 feedback-ingest import 两份词表');
  ok(/from\s*'\.\/feedback-ingest\.js'/.test(atSrc), 'F-7 词表 import 来源是 ./feedback-ingest.js');
  ok(!/(?:\[\s*'打回'|\[\s*'通过'|\[\s*'重做'|\[\s*'认可')/.test(atSrc), 'F-8 affect-tone 不出现第二份 praise/rework 词表字面量');
  ok(!/'不合格'|'完成得好'|'返工'|'重派'/.test(atSrc), 'F-9 affect-tone 不含词面字面量（除了开场句自然用词）');

  // 零 electron / 零网络：依赖图只有 feedback-ingest
  const imports = [...atCode.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  eq(imports, ['./feedback-ingest.js'], 'F-10 affect-tone 依赖图只有 ./feedback-ingest.js（零 electron / 零网络）');
  ok(!/\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/.test(atCode) && !/node:net|node:http/.test(atCode), 'F-11 affect-tone 无网络调用');

  // 不动 feedback-ingest 写口：不引写口函数 + git diff 没动它
  ok(!/ingestFeedback/.test(tnSrc) && !/ingestFeedback/.test(atSrc), 'F-12 task-notice / affect-tone 不引用 feedback-ingest 的写口');
  let fbDiff = '';
  try {
    fbDiff = execFileSync(
      'git',
      ['diff', '--name-only', 'HEAD', '--', 'apps/worker-ant-desktop/src/main/core/feedback-ingest.ts'],
      { cwd: ROOT, encoding: 'utf-8' },
    );
  } catch { /* 非 git 环境：跳过（下面另有一条源码内容钉） */ }
  ok(fbDiff.trim() === '', 'F-13 git diff 不动 feedback-ingest.ts 的写口函数体', fbDiff.trim());
  const fbSrc = read(path.join(CORE, 'feedback-ingest.ts'));
  ok(fbSrc.includes('export function ingestFeedback(') && fbSrc.includes('export const FEEDBACK_EVENT_TYPE'), 'F-14 feedback-ingest 写口与事件常量仍在原处');

  // 不新增表 / 事件类型：affect-tone 只读 wa_event_log
  ok(!/CREATE\s+TABLE|INSERT\s+INTO|UPDATE\s+|DELETE\s+FROM/i.test(atCode), 'F-15 affect-tone 只有读（无 CREATE/INSERT/UPDATE/DELETE）');
}

function main(): void {
  sectionA();
  sectionB();
  sectionC();
  sectionD();
  sectionE();
  sectionF();
  console.log('\n【Z】build pins');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
