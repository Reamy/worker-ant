/**
 * zx_20261223_1 S3 受控回归 —— 追问质量门（core）。
 *
 * 覆盖（对应方案 §S3 验收判据 1–3）：
 *   A 纯判据（直引 `askGateVerdict` / `askFingerprint` / `mergeAskGateFingerprint`）：
 *     recommendation 缺失 / 空 / 纯空白 / < 4 字 ⇒ `need_recommendation`；4 字 ⇒ ok；
 *     5 个选项（数组、`｜` / `；` / `,` / 换行分隔解析出 5 项）⇒ `too_many_options`；4 个 ⇒ ok；
 *     同问（归一化后同指纹）⇒ `repeat_question`；换问法（不同指纹）⇒ ok；
 *     **次序即判据**：先「必带建议」再「选项上限」最后「同问去重」；拒绝文案每条自带出路；
 *   B 内存库 repro（`controlTools` 的 `ask_user.execute` 真接线 + 真 `persistAwaitingInput`）：
 *     拒绝 ⇒ **不新增 `task.awaiting_input` 事件、任务不置 `paused`、不写 `awaiting_input`、context_json 不变**；
 *     补上建议再调 ⇒ 放行并暂停；同一问题归一化后重问 ⇒ `repeat_question`（事件不再增）；
 *     换问法 ⇒ ok；`engine.ask_gate=false` ⇒ 全部放行（与现状一致）；
 *   C 落盘 + 复位：通过一次后 `context_json.ask_gate.fingerprints` 含该指纹；既有兄弟键**值/键序/序列化逐字节不变**；
 *     `settlePause(clear=true)` ⇒ `ask_gate` 被清、同一问题再问放行；`clear=false` ⇒ 指纹保留（再问仍拒）；
 *     `clearTerminalPauseKeys` 同样清 `ask_gate`；坏 JSON context 由 `json_valid` 兜底从 `{}` 起写；
 *   D 设置键与静态接线：`engine.ask_gate` 在 `BOOL_SETTING_KEYS` / renderer 中文名表 / 不在缺省关表；
 *     `control.ts` 里 `askGateVerdict` 位于 `noInteractionAskRefusal` **之后**、`pauseForDecision` **之前**；
 *     `ask_user` 的 schema `required` 仍是 `['question']`（未改，避免模型被 schema 判错）；
 *     `pause-settlement.ts` 的 clear 分支含 `ask_gate` 清理；`ask-gate.ts` 只 import `./im/options.js`
 *     （零 db / 零 electron / 零时钟 / 零网络）；
 *   Z build pins。
 *
 * 纪律：直引真源（改签名即编译期红）；只用内存 SQLite；零网络 / 零 electron；
 *   `pauseForDecision` 用与生产（`agent-executor.ts`）**同形**的替身（真 `persistAwaitingInput` + 置 paused
 *   + 一条 `task.awaiting_input` 事件），故「不暂停、不写事件」的断言钉的是真落点。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  ASK_GATE_MESSAGES,
  ASK_GATE_SETTING_KEY,
  ASK_MAX_OPTIONS,
  ASK_MIN_RECOMMENDATION_CHARS,
  askFingerprint,
  askGateFingerprintsOf,
  askGateRefusalJson,
  askGateVerdict,
  mergeAskGateFingerprint,
  normalizeAskQuestion,
} from '../apps/worker-ant-desktop/src/main/core/ask-gate.js';
import { controlTools, writeAskGateFingerprint } from '../apps/worker-ant-desktop/src/main/core/tools/control.js';
import { clearTerminalPauseKeys, settlePause } from '../apps/worker-ant-desktop/src/main/core/pause-settlement.js';
import { persistAwaitingInput } from '../apps/worker-ant-desktop/src/main/core/pause-task.js';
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

type AnyDb = import('better-sqlite3').Database;

/* ── 夹具 schema：只备本门读写的表（wa_tasks / wa_settings / wa_task_conversations / wa_event_log）── */
const SCHEMA = `
CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT DEFAULT '');
CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, project_id TEXT DEFAULT 'p', parent_task_id TEXT DEFAULT '',
  title TEXT DEFAULT '', description TEXT DEFAULT '', status TEXT DEFAULT 'pending', priority INTEGER DEFAULT 0,
  context_json TEXT DEFAULT '{}', depends_on TEXT DEFAULT '', source TEXT DEFAULT 'test',
  acceptance_criteria TEXT DEFAULT '', quality_score REAL, aggregate_version INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_task_conversations (id TEXT PRIMARY KEY, task_id TEXT, role TEXT NOT NULL,
  content TEXT DEFAULT '', tool_calls TEXT, token_count INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wa_event_log (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL,
  event_type TEXT NOT NULL, aggregate_type TEXT NOT NULL DEFAULT '', aggregate_id TEXT NOT NULL DEFAULT '',
  aggregate_version INTEGER NOT NULL DEFAULT 1, payload TEXT NOT NULL DEFAULT '{}',
  metadata TEXT DEFAULT '{}', occurred_at TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
`;
const mkdb = (): AnyDb => { const d = new DatabaseSync(':memory:'); d.exec(SCHEMA); return d as unknown as AnyDb; };
const addTask = (db: AnyDb, id: string, o: { status?: string; ctxJson?: string } = {}): void => {
  db.prepare(`INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES (?, 'p', ?, ?, ?)`)
    .run(id, id, o.status ?? 'executing', o.ctxJson ?? '{}');
};
const rawCtx = (db: AnyDb, id: string): string =>
  (db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(id) as { context_json: string }).context_json;
const ctxOf = (db: AnyDb, id: string): Record<string, unknown> =>
  JSON.parse(rawCtx(db, id) || '{}') as Record<string, unknown>;
const statusOf = (db: AnyDb, id: string): string =>
  (db.prepare('SELECT status FROM wa_tasks WHERE id = ?').get(id) as { status: string }).status;
const awaitingEventCount = (db: AnyDb, id: string): number =>
  (db.prepare("SELECT count(*) AS n FROM wa_event_log WHERE aggregate_id = ? AND event_type = 'task.awaiting_input'")
    .get(id) as { n: number }).n;
const codeOf = (s: string): string | undefined => {
  try { return (JSON.parse(s) as { code?: string }).code; } catch { return undefined; }
};

interface PauseCall {
  decisionType: string; question: string; options: string[] | null;
  context: Record<string, unknown>; recommendation?: string | null;
}

/**
 * 造一份 `controlTools`（真实现）+ 与生产同形的 `pauseForDecision` 替身。
 *
 * 替身照 `agent-executor.ts:964-969` 的次序：先 `persistAwaitingInput`（**现查 DB 合并**，故 `ask_gate`
 * 不被覆盖）→ 置 `paused` → 落一条 `task.awaiting_input` 事件。拒绝时这些一概不发生。
 */
function makeTools(db: AnyDb, taskId: string): {
  ask: (a: { question: string; options?: string | string[]; recommendation?: string; header?: string; multiSelect?: boolean }) => Promise<string>;
  calls: PauseCall[];
} {
  const calls: PauseCall[] = [];
  const pauseForDecision = (
    decisionType: string, question: string, options: string[] | null,
    context: Record<string, unknown>, recommendation?: string | null,
  ): string => {
    calls.push({ decisionType, question, options, context, recommendation });
    const askedAt = persistAwaitingInput(db as never, taskId, {
      question, options: options ?? [], decision_type: decisionType,
      ...(recommendation ? { recommendation } : {}),
      multiSelect: context.multiSelect === true,
    });
    db.prepare("UPDATE wa_tasks SET status = 'paused' WHERE id = ?").run(taskId);
    db.prepare(`INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, payload, occurred_at)
                VALUES (?, 'task.awaiting_input', 'task', ?, ?, ?)`)
      .run(crypto.randomUUID(), taskId, JSON.stringify({ taskId, question, decision_type: decisionType, asked_at: askedAt }), askedAt ?? new Date().toISOString());
    return JSON.stringify({ status: 'paused', decision_type: decisionType, question });
  };
  const tools = controlTools({
    db, taskId, projectId: 'p', workingDir: ROOT, pauseForDecision,
    logger: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} } as never,
  } as never) as unknown as {
    ask_user: { execute: (a: { question: string; options?: string | string[]; recommendation?: string; header?: string; multiSelect?: boolean }) => Promise<string> };
  };
  return { ask: tools.ask_user.execute, calls };
}

const Q = '这个方案用哪个口径？';
const GOOD_REC = '选 A：改动面最小、可回滚';

// ── A 纯判据（直引真源）────────────────────────────────────────────────────
function sectionA(): void {
  console.log('\n【A】askGateVerdict 纯判据（建议 / 选项上限 / 同问去重 / 归一化）');
  eq(ASK_MIN_RECOMMENDATION_CHARS, 4, 'A-1 建议最短字数 = 4');
  eq(ASK_MAX_OPTIONS, 4, 'A-2 选项上限 = 4');
  eq(ASK_GATE_SETTING_KEY, 'engine.ask_gate', 'A-3 开关键 = engine.ask_gate');

  // (正) recommendation 缺失 / 空 / 纯空白 / < 4 字 ⇒ need_recommendation
  const missing: Array<[string, string | undefined]> = [
    ['缺失', undefined], ['null', null as unknown as undefined], ['空串', ''], ['纯空白', '   '],
    ['1 字', 'A'], ['2 字', '选A'], ['3 字', '选A吧'], ['trim 后 3 字', '  选A吧  '],
  ];
  for (const [label, rec] of missing) {
    const v = askGateVerdict({ question: Q, recommendation: rec as string | undefined });
    ok(!v.ok && v.code === 'need_recommendation', `A-4 建议${label} ⇒ need_recommendation`, JSON.stringify(v));
  }
  // (边界) 正好 4 字 ⇒ ok
  const v4 = askGateVerdict({ question: Q, recommendation: '选A即可' });
  ok(v4.ok, 'A-5 建议 trim 后恰 4 字 ⇒ ok（边界另一侧）', JSON.stringify(v4));
  if (v4.ok) eq(v4.fingerprint, askFingerprint(Q), 'A-6 ok 时带本次问题指纹（供调用方落盘）');

  // (正) 5 个选项 ⇒ too_many_options（数组 / 三种字符串分隔 / 换行合并）
  const five = ['A', 'B', 'C', 'D', 'E'];
  const fiveCases: Array<[string, string | string[]]> = [
    ['数组 5 项', five],
    ['全角｜分隔 5 项', '甲｜乙｜丙｜丁｜戊'],
    ['分号分隔 5 项', '甲；乙；丙；丁；戊'],
    ['逗号分隔 5 项', 'A,B,C,D,E'],
    ['换行合并展平出 5 项', ['A', 'B', 'C', 'D\nE']],
  ];
  for (const [label, opts] of fiveCases) {
    const v = askGateVerdict({ question: `${Q}${label}`, options: opts, recommendation: GOOD_REC });
    ok(!v.ok && v.code === 'too_many_options', `A-7 ${label} ⇒ too_many_options`, JSON.stringify(v));
  }
  // (边界) 4 个选项 ⇒ ok（数组 / 字符串）
  const v4opts = askGateVerdict({ question: Q, options: ['A', 'B', 'C', 'D'], recommendation: GOOD_REC });
  ok(v4opts.ok, 'A-8 4 个选项（数组）⇒ ok', JSON.stringify(v4opts));
  const v4str = askGateVerdict({ question: Q, options: 'A,B,C,D', recommendation: GOOD_REC });
  ok(v4str.ok, 'A-9 4 个选项（逗号串）⇒ ok', JSON.stringify(v4str));
  const vNoOpts = askGateVerdict({ question: Q, recommendation: GOOD_REC });
  ok(vNoOpts.ok, 'A-10 未给选项 ⇒ ok（选项不是必需）', JSON.stringify(vNoOpts));

  // (正) 同一问题归一化后重问 ⇒ repeat_question
  const fpQ = askFingerprint(Q);
  eq(normalizeAskQuestion('  这个方案，用哪个口径？ '), normalizeAskQuestion('这个方案用哪个口径'), 'A-11 归一化：去空白/标点后同一串');
  eq(askFingerprint('  这个方案，用哪个口径？ '), fpQ, 'A-12 加了空白与标点 ⇒ 同一指纹');
  eq(askFingerprint('这个方案用哪个口径'), fpQ, 'A-13 去掉句末问号 ⇒ 同一指纹');
  const vRepeat = askGateVerdict({ question: Q, recommendation: GOOD_REC, priorFingerprints: [fpQ] });
  ok(!vRepeat.ok && vRepeat.code === 'repeat_question', 'A-14 同一问题重问 ⇒ repeat_question', JSON.stringify(vRepeat));
  const vVariantRepeat = askGateVerdict({ question: '这个方案用哪个口径', recommendation: GOOD_REC, priorFingerprints: [fpQ] });
  ok(!vVariantRepeat.ok && vVariantRepeat.code === 'repeat_question', 'A-15 换标点/空白重问（归一化同指纹）⇒ reap_question 同拒'.replace('reap', 'repeat'));
  // (反) 换问法（不同指纹）⇒ ok
  const fpOther = askFingerprint('换个问法：端口号用哪个？');
  ok(fpOther !== fpQ, 'A-16 不同问题 ⇒ 不同指纹', `${fpOther} vs ${fpQ}`);
  const vOther = askGateVerdict({ question: '换个问法：端口号用哪个？', recommendation: GOOD_REC, priorFingerprints: [fpQ] });
  ok(vOther.ok, 'A-17 换问法（不同指纹）⇒ ok（不误伤）', JSON.stringify(vOther));
  const vNoPrior = askGateVerdict({ question: Q, recommendation: GOOD_REC, priorFingerprints: [] });
  ok(vNoPrior.ok, 'A-18 无历史指纹 ⇒ ok');

  // 次序即判据：先「必带建议」→ 再「选项上限」→ 最后「同问去重」
  const vOrder1 = askGateVerdict({ question: Q, options: five, recommendation: '短', priorFingerprints: [fpQ] });
  ok(!vOrder1.ok && vOrder1.code === 'need_recommendation', 'A-19 同时犯三条 ⇒ 先判 need_recommendation（最根本）', JSON.stringify(vOrder1));
  const vOrder2 = askGateVerdict({ question: Q, options: five, recommendation: GOOD_REC, priorFingerprints: [fpQ] });
  ok(!vOrder2.ok && vOrder2.code === 'too_many_options', 'A-20 有建议 + 超限 + 重复 ⇒ too_many_options 先于 repeat', JSON.stringify(vOrder2));
  const vOrder3 = askGateVerdict({ question: Q, options: ['A', 'B'], recommendation: GOOD_REC, priorFingerprints: [fpQ] });
  ok(!vOrder3.ok && vOrder3.code === 'repeat_question', 'A-21 只犯重复 ⇒ repeat_question');

  // 拒绝文案：每条自带出路；回执 JSON 与 noInteractionAskRefusal 同形（非 paused）
  for (const code of ['need_recommendation', 'too_many_options', 'repeat_question'] as const) {
    const msg = ASK_GATE_MESSAGES[code];
    ok(typeof msg === 'string' && msg.length > 0, `A-22 ${code} 有文案`, msg);
  }
  ok(ASK_GATE_MESSAGES.need_recommendation.includes('选 A') && ASK_GATE_MESSAGES.need_recommendation.includes('再调用'),
    'A-23 need_recommendation 文案自带出路（给样例 + 说清下一步）', ASK_GATE_MESSAGES.need_recommendation);
  ok(ASK_GATE_MESSAGES.too_many_options.includes('最多 4 个'), 'A-24 too_many_options 文案点明上限 4', ASK_GATE_MESSAGES.too_many_options);
  ok(ASK_GATE_MESSAGES.repeat_question.includes('换问法'), 'A-25 repeat_question 文案自带出路（换问法 / 自取默认）', ASK_GATE_MESSAGES.repeat_question);
  if (!vRepeat.ok) {
    const j = JSON.parse(askGateRefusalJson(vRepeat)) as Record<string, unknown>;
    eq(j.status, 'ask_gate_refused', 'A-26 拒绝回执 status=ask_gate_refused（与 cannot_ask 并入同形族）');
    eq(j.code, 'repeat_question', 'A-27 拒绝回执带机读 code');
    eq(j.message, ASK_GATE_MESSAGES.repeat_question, 'A-28 拒绝回执带自带出路的 message');
    ok(j.status !== 'paused' && !('awaiting_input' in j), 'A-29 拒绝回执不是 paused、不含 awaiting_input');
  }

  // 指纹形状与稳定性
  ok(/^q[0-9a-z]+-[0-9a-f]{8}$/.test(fpQ), 'A-30 指纹形状 q<len36>-<8hex>', fpQ);
  eq(askFingerprint(Q), fpQ, 'A-31 同一问题跨次调用同值（可落盘跨步比较）');
  ok(askFingerprint('') !== fpQ && /^q0-/.test(askFingerprint('')), 'A-32 空问题不抛、给稳定空指纹', askFingerprint(''));

  // 纯函数：mergeAskGateFingerprint（只算 ask_gate 那一格的值）
  const m1 = mergeAskGateFingerprint({}, fpQ);
  eq(m1, { fingerprints: [fpQ] }, 'A-33 空格子 ⇒ {fingerprints:[fp]}');
  const m2 = mergeAskGateFingerprint({ ask_gate: { fingerprints: [fpQ] } }, fpQ);
  eq(m2, { fingerprints: [fpQ] }, 'A-34 已含该指纹 ⇒ 去重不重复追加');
  const m3 = mergeAskGateFingerprint({ ask_gate: { fingerprints: ['q0-00000000'], note: 'n' } }, fpQ);
  eq(m3, { fingerprints: ['q0-00000000', fpQ], note: 'n' }, 'A-35 保留 ask_gate 下既有其它键 + 追加');
  const m4 = mergeAskGateFingerprint(null, fpQ);
  eq(m4, { fingerprints: [fpQ] }, 'A-36 坏 context（null）⇒ 从空格起算');

  // 读口：askGateFingerprintsOf 各种坏形状 ⇒ []（不猜、不抛）
  eq(askGateFingerprintsOf({ ask_gate: { fingerprints: [fpQ, 3, null, 'x'] } }), [fpQ, 'x'], 'A-37 读口只取字符串项');
  eq(askGateFingerprintsOf({}), [], 'A-38 无 ask_gate ⇒ []');
  eq(askGateFingerprintsOf(null), [], 'A-39 null ⇒ []');
  eq(askGateFingerprintsOf({ ask_gate: 'x' }), [], 'A-40 形状不对 ⇒ []');
  eq(askGateFingerprintsOf({ ask_gate: { fingerprints: 'x' } }), [], 'A-41 fingerprints 非数组 ⇒ []');
}

// ── B 内存库 repro（真接线）────────────────────────────────────────────────
async function sectionB(): Promise<void> {
  console.log('\n【B】内存库 repro：拒绝→不暂停/不写 awaiting_input；通过→落指纹+暂停；开关关→全放行');

  // ── B1 缺建议 ⇒ 拒绝且零副作用 ──
  {
    const db = mkdb();
    const orig = JSON.stringify({ note: '既有键', n: 1 });
    addTask(db, 't1', { status: 'executing', ctxJson: orig });
    const { ask, calls } = makeTools(db, 't1');

    const r1 = await ask({ question: Q, options: ['A', 'B'] });
    eq(codeOf(r1), 'need_recommendation', 'B-1a 缺 recommendation ⇒ code=need_recommendation');
    eq(calls.length, 0, 'B-1b 拒绝 ⇒ 未进暂停咽喉（pauseForDecision 调用 0 次）');
    eq(awaitingEventCount(db, 't1'), 0, 'B-1c ★不新增 task.awaiting_input 事件');
    eq(statusOf(db, 't1'), 'executing', 'B-1d ★任务不置 paused');
    eq(rawCtx(db, 't1'), orig, 'B-1e 拒绝时 context_json 逐字节不变（未写 awaiting_input / 指纹）');
    ok(!('awaiting_input' in ctxOf(db, 't1')), 'B-1f 落库无 awaiting_input');

    const r2 = await ask({ question: Q, options: ['A', 'B'], recommendation: '选A' });
    eq(codeOf(r2), 'need_recommendation', 'B-2a < 4 字建议 ⇒ 仍 need_recommendation');
    eq(calls.length, 0, 'B-2b 仍不暂停');
    eq(awaitingEventCount(db, 't1'), 0, 'B-2c 仍无 awaiting_input 事件');
    eq(statusOf(db, 't1'), 'executing', 'B-2d 仍非 paused');

    // 补上建议后再调（同一问题）⇒ ok → 暂停 + 事件 + 指纹
    const r3 = await ask({ question: Q, options: ['A', 'B'], recommendation: GOOD_REC });
    ok((JSON.parse(r3) as { status?: string }).status === 'paused', 'B-3a 补上建议后同问 ⇒ 放行并暂停', r3);
    eq(calls.length, 1, 'B-3b 放行 ⇒ 进暂停咽喉恰 1 次');
    eq(awaitingEventCount(db, 't1'), 1, 'B-3c 放行 ⇒ 新增 1 条 task.awaiting_input 事件');
    eq(statusOf(db, 't1'), 'paused', 'B-3d 放行 ⇒ 任务置 paused');
    const c1 = ctxOf(db, 't1');
    eq((c1.awaiting_input as Record<string, unknown> | undefined)?.recommendation, GOOD_REC, 'B-3e awaiting_input 带 recommendation（既有载荷不变）');
    eq((c1.ask_gate as { fingerprints?: string[] } | undefined)?.fingerprints, [askFingerprint(Q)], 'B-3f ★context_json.ask_gate.fingerprints 含本次指纹');
    eq(c1.note, '既有键', 'B-3g 既有键仍在（ask_gate 与 awaited_input 并存）');

    // 同一问题归一化后重问（标点/空白不同）⇒ repeat_question，且事件不再增
    const r4 = await ask({ question: '  这个方案用哪个口径 ', options: ['A', 'B'], recommendation: GOOD_REC });
    eq(codeOf(r4), 'repeat_question', 'B-4a ★同一问题归一化后重问 ⇒ repeat_question');
    eq(calls.length, 1, 'B-4b 重问被拒 ⇒ 不再进暂停咽喉');
    eq(awaitingEventCount(db, 't1'), 1, 'B-4c 重问被拒 ⇒ 事件数仍为 1');
    eq(statusOf(db, 't1'), 'paused', 'B-4d 重问被拒不改任务态（原已 paused）');

    // 换问法（不同指纹）⇒ ok
    const r5 = await ask({ question: '换个问法：端口号用哪个？', options: ['8080', '9090'], recommendation: GOOD_REC });
    ok((JSON.parse(r5) as { status?: string }).status === 'paused', 'B-5a 换问法（不同指纹）⇒ ok', r5);
    eq(calls.length, 2, 'B-5b 换问法 ⇒ 再进暂停咽喉 1 次');
    eq(awaitingEventCount(db, 't1'), 2, 'B-5c 换问法 ⇒ 事件 1→2');
    eq((ctxOf(db, 't1').ask_gate as { fingerprints?: string[] } | undefined)?.fingerprints,
      [askFingerprint(Q), askFingerprint('换个问法：端口号用哪个？')], 'B-5d 指纹追加（两个都在，不去重掉旧的）');
  }

  // ── B2 选项 5 个 ⇒ 拒绝；4 个 ⇒ ok ──
  {
    const db = mkdb();
    addTask(db, 't2');
    const { ask, calls } = makeTools(db, 't2');
    const before = rawCtx(db, 't2');
    const r1 = await ask({ question: '五选一？', options: ['A', 'B', 'C', 'D', 'E'], recommendation: GOOD_REC });
    eq(codeOf(r1), 'too_many_options', 'B-6a 5 个选项（数组）⇒ too_many_options');
    eq(calls.length, 0, 'B-6b 拒 ⇒ 不暂停');
    eq(awaitingEventCount(db, 't2'), 0, 'B-6c 拒 ⇒ 无 awaiting_input 事件');
    eq(statusOf(db, 't2'), 'executing', 'B-6d 拒 ⇒ 任务不置 paused');
    eq(rawCtx(db, 't2'), before, 'B-6e 拒 ⇒ context_json 不变');
    const r2 = await ask({ question: '五选一（全角｜）？', options: '甲｜乙｜丙｜丁｜戊', recommendation: GOOD_REC });
    eq(codeOf(r2), 'too_many_options', 'B-7a 字符串分隔解析出 5 项（全角｜）⇒ too_many_options');
    const r3 = await ask({ question: '五选一（分号）？', options: '甲；乙；丙；丁；戊', recommendation: GOOD_REC });
    eq(codeOf(r3), 'too_many_options', 'B-7b 字符串分隔解析出 5 项（；）⇒ too_many_options');
    eq(calls.length, 0, 'B-7c 仍未进暂停咽喉');

    const r4 = await ask({ question: '四选一？', options: ['A', 'B', 'C', 'D'], recommendation: GOOD_REC });
    ok((JSON.parse(r4) as { status?: string }).status === 'paused', 'B-8a 4 个选项 ⇒ ok', r4);
    eq(calls.length, 1, 'B-8b 4 个选项 ⇒ 进暂停咽喉');
    eq(awaitingEventCount(db, 't2'), 1, 'B-8c 4 个选项 ⇒ 事件 1');

    addTask(db, 't2b');
    const t2b = makeTools(db, 't2b');
    const r5 = await t2b.ask({ question: '四选一（字符串）？', options: 'A,B,C,D', recommendation: GOOD_REC });
    ok((JSON.parse(r5) as { status?: string }).status === 'paused', 'B-9a 4 个选项（逗号串）⇒ ok', r5);
    eq(t2b.calls.length, 1, 'B-9b 4 个选项（逗号串）⇒ 暂停');
  }

  // ── B3 开关 engine.ask_gate=false ⇒ 全部放行（与现状一致）──
  {
    const db = mkdb();
    db.prepare("INSERT INTO wa_settings (key, value) VALUES ('engine.ask_gate', 'false')").run();
    addTask(db, 't3');
    const { ask, calls } = makeTools(db, 't3');
    const r1 = await ask({ question: '不给建议也行？', options: ['A', 'B'] });
    ok((JSON.parse(r1) as { status?: string }).status === 'paused', 'B-10a 开关关：缺建议 ⇒ 仍放行（与现状一致）', r1);
    eq(calls.length, 1, 'B-10b 开关关：仍经暂停咽喉');
    eq(awaitingEventCount(db, 't3'), 1, 'B-10c 开关关：事件 1');
    eq(statusOf(db, 't3'), 'paused', 'B-10d 开关关：仍置 paused');
    ok(!('ask_gate' in ctxOf(db, 't3')), 'B-10e 开关关：不写 ask_gate 指纹（逐字回现状）');

    const r2 = await ask({ question: '不给建议也行？', options: ['A', 'B'] });
    ok((JSON.parse(r2) as { status?: string }).status === 'paused', 'B-11a 开关关：同一问题重问 ⇒ 仍放行（不去重）', r2);
    eq(calls.length, 2, 'B-11b 开关关：重问再进咽喉');
    const r3 = await ask({ question: '五选一？', options: ['A', 'B', 'C', 'D', 'E'] });
    ok((JSON.parse(r3) as { status?: string }).status === 'paused', 'B-12 开关关：5 个选项仍放行');
    eq(calls.length, 3, 'B-12b 开关关：5 选项也进咽喉');

    // 反证：把键设回 true ⇒ 门立刻生效（证「开关管用」）
    db.prepare("UPDATE wa_settings SET value = 'true' WHERE key = 'engine.ask_gate'").run();
    const r4 = await ask({ question: '开关开回来呢？', options: ['A', 'B'] });
    eq(codeOf(r4), 'need_recommendation', 'B-13 开关设回 true ⇒ 门生效（缺建议被拒）');
    eq(calls.length, 3, 'B-13b 门生效后不进咽喉');
  }
}

// ── C 落盘 + 复位 ───────────────────────────────────────────────────────────
async function sectionC(): Promise<void> {
  console.log('\n【C】落盘 + 复位：兄弟键不改；clear=true 清 ask_gate；clear=false 保留');

  const origObj = { keep: { z: [1, 2], s: '中文 空格' }, tone: 'x' };
  const origJson = JSON.stringify(origObj);
  const fpQ = askFingerprint(Q);

  // ── C1 通过一次 ⇒ 指纹落盘、兄弟键逐字节不变 ──
  const db = mkdb();
  addTask(db, 'c1', { status: 'executing', ctxJson: origJson });
  const { ask, calls } = makeTools(db, 'c1');
  await ask({ question: Q, options: ['A', 'B'], recommendation: GOOD_REC });
  const rawAfter = rawCtx(db, 'c1');
  const parsed = JSON.parse(rawAfter) as Record<string, unknown>;
  eq(parsed.ask_gate, { fingerprints: [fpQ] }, 'C-1 ★通过一次 ⇒ context_json.ask_gate.fingerprints 含该指纹');
  // 既有兄弟键 = 去掉本门新增的 `ask_gate` 与暂停咽喉写下的 `awaiting_input` 之后的那两块
  const { ask_gate: _gate, awaiting_input: _ai, ...siblings } = parsed;
  eq(JSON.stringify(siblings), origJson, 'C-2 ★既有兄弟键逐字节不变（值/键序/序列化全同）');
  eq(Object.keys(parsed), ['keep', 'tone', 'ask_gate', 'awaiting_input'], 'C-3 只在原键之后各加一格（未删、未重排原键）');
  ok(rawAfter.startsWith(origJson.slice(0, -1)) && rawAfter.endsWith('}'),
    'C-4 新串 = 原串（去闭合括号）+ `,"ask_gate":…}`（单格追加）', rawAfter);

  // ── C2 clear=true（答复即处置）⇒ ask_gate 被清；同一问题再问放行 ──
  const ctx1 = ctxOf(db, 'c1');
  settlePause(db, 'c1', ctx1, 'answer', 'A', true);
  const afterClear = ctxOf(db, 'c1');
  ok(!('ask_gate' in afterClear), 'C-5 ★settlePause(clear=true) ⇒ ask_gate 被清');
  ok(!('awaiting_input' in afterClear), 'C-6 clear=true ⇒ awaiting_input 同点被清（既有行为不变）');
  eq(afterClear.keep, origObj.keep, 'C-7 clear=true 不损既有兄弟键');
  eq(calls.length, 1, 'C-8 清后调用前：仍只暂停过 1 次');
  const rAgain = await ask({ question: Q, options: ['A', 'B'], recommendation: GOOD_REC });
  ok((JSON.parse(rAgain) as { status?: string }).status === 'paused',
    'C-9 ★答后同一问题再问 ⇒ 放行（指纹随 clear 一起清）', rAgain);
  eq(calls.length, 2, 'C-10 答后再问 ⇒ 进暂停咽喉');
  eq(awaitingEventCount(db, 'c1'), 2, 'C-11 答后再问 ⇒ 事件 1→2');

  // ── C3 clear=false（连续拒绝、仍暂停）⇒ 指纹保留、再问仍拒 ──
  const db2 = mkdb();
  addTask(db2, 'c2', { status: 'executing' });
  const t2 = makeTools(db2, 'c2');
  await t2.ask({ question: Q, options: ['A', 'B'], recommendation: GOOD_REC });
  const ctx2 = ctxOf(db2, 'c2');
  settlePause(db2, 'c2', ctx2, 'deny', undefined, false);
  const afterNoClear = ctxOf(db2, 'c2');
  eq(afterNoClear.ask_gate, { fingerprints: [fpQ] }, 'C-12 ★settlePause(clear=false) ⇒ 指纹保留');
  ok('awaiting_input' in afterNoClear, 'C-13 clear=false ⇒ awaiting_input 仍留（仍暂停）');
  const rRepeat = await t2.ask({ question: Q, options: ['A', 'B'], recommendation: GOOD_REC });
  eq(codeOf(rRepeat), 'repeat_question', 'C-14 ★clear=false 后同一问题再问 ⇒ 仍 repeat_question（指纹未清）');
  eq(t2.calls.length, 1, 'C-15 再问被拒 ⇒ 不进咽喉');

  // ── C4 clearTerminalPauseKeys 同点清 ask_gate ──
  const termCtx: Record<string, unknown> = { awaiting_input: { q: 'x' }, ask_gate: { fingerprints: [fpQ] }, keep: 1 };
  eq(clearTerminalPauseKeys(termCtx), true, 'C-16 clearTerminalPauseKeys 见 ask_gate ⇒ 报告有改动');
  ok(!('ask_gate' in termCtx) && !('awaiting_input' in termCtx), 'C-17 ★终态清理同点清 ask_gate 与 awaiting_input');
  eq(termCtx.keep, 1, 'C-18 终态清理不动其它键');
  eq(clearTerminalPauseKeys(termCtx), false, 'C-19 再清一次 ⇒ false（幂等）');
  eq(clearTerminalPauseKeys({ keep: 1 }), false, 'C-20 无两键 ⇒ false（不虚报改动）');

  // ── C5 坏 JSON context：json_valid 兜底从 {} 起写（不丢指纹、不抛）──
  const db3 = mkdb();
  addTask(db3, 'c3', { status: 'executing', ctxJson: '{not-json' });
  let threw = false;
  try { writeAskGateFingerprint(db3, 'c3', {}, fpQ); } catch { threw = true; }
  ok(!threw, 'C-21 坏 JSON context ⇒ 落指纹不抛');
  eq(JSON.parse(rawCtx(db3, 'c3')), { ask_gate: { fingerprints: [fpQ] } }, 'C-22 坏 JSON ⇒ 从 {} 起写（json_valid 兜底）');

  // ── C6 落盘是「读 DB 现查合并」：写指纹后再 persistAwaitingInput 不覆盖 ask_gate ──
  const db4 = mkdb();
  addTask(db4, 'c4', { status: 'executing' });
  writeAskGateFingerprint(db4, 'c4', {}, fpQ);
  persistAwaitingInput(db4 as never, 'c4', { question: Q, options: ['A', 'B'], decision_type: 'ask_user', recommendation: GOOD_REC });
  const c4 = ctxOf(db4, 'c4');
  eq(c4.ask_gate, { fingerprints: [fpQ] }, 'C-23 ★persistAwaitingInput 现查 DB 合并 ⇒ ask_gate 不被覆盖');
  ok('awaiting_input' in c4, 'C-24 awaiting_input 同存（两格并存）');
}

// ── D 设置键与静态接线 ─────────────────────────────────────────────────────
function sectionD(): void {
  console.log('\n【D】设置键 + 静态接线（次序 / 清理点 / 零 db·electron）');

  // 设置键：白名单 + renderer 中文名 + 缺省开
  ok(BOOL_SETTING_KEYS.includes('engine.ask_gate'), 'D-1 engine.ask_gate 在 BOOL_SETTING_KEYS 白名单（库值规范化与设置页读口都知道它）');
  const optsSrc = read(path.join(RENDERER_LIB, 'settings-options.ts'));
  ok(optsSrc.includes("'engine.ask_gate':"), 'D-2 设置页高级区中文名表含该键（renderer 1 行文案）');
  const defaultOffBlock = optsSrc.slice(optsSrc.indexOf('ADVANCED_DEFAULT_OFF_KEYS'), optsSrc.indexOf('ADVANCED_GROUPS'));
  ok(!defaultOffBlock.includes('ask_gate'), 'D-3 该键缺省开（不在 ADVANCED_DEFAULT_OFF_KEYS）');

  // control.ts：次序即判据
  const controlSrc = read(path.join(CORE, 'tools', 'control.ts'));
  const controlCode = stripKeepingLines(controlSrc).join('\n');
  const askStart = controlCode.indexOf('ask_user: {');
  const escStart = controlCode.indexOf('escalate_to_human: {');
  const slice = controlCode.slice(askStart, escStart);
  const iNoInt = slice.indexOf('noInteractionAskRefusal(ctxJson)');
  const iGate = slice.indexOf('askGateVerdict({');
  const iPause = slice.indexOf('return pauseForDecision(');
  ok(askStart >= 0 && escStart > askStart && slice.length > 0, 'D-4 取到 ask_user 段（到 escalate_to_human 之间）');
  ok(iNoInt >= 0 && iGate >= 0 && iPause >= 0,
    'D-5 三处在 ask_user 段内都找得到（noInteractionAskRefusal / askGateVerdict / pauseForDecision）',
    `noInt=${iNoInt} gate=${iGate} pause=${iPause}`);
  ok(iNoInt < iGate, 'D-6 ★askGateVerdict 在 noInteractionAskRefusal **之后**（先判可不可以问，再判问得合不合格）');
  ok(iGate < iPause, 'D-7 ★askGateVerdict 在 pauseForDecision **之前**（不通过不置停）');
  ok(slice.includes('readBoolSetting(db, ASK_GATE_SETTING_KEY)'), 'D-8 开关读口是 readBoolSetting(db, ASK_GATE_SETTING_KEY)（缺省开）');
  ok(/if\s*\(!verdict\.ok\)\s*return\s+askGateRefusalJson\(verdict\);/.test(slice), 'D-9 不通过 ⇒ 直接 return 工具结果 JSON（不落到 pauseForDecision）');
  ok(slice.includes('writeAskGateFingerprint(db, taskId, gateCtx, verdict.fingerprint)'), 'D-10 通过 ⇒ 先落指纹再走 pauseForDecision');
  ok(/required:\s*\['question'\]/.test(slice) && !/required:\s*\[[^\]]*recommendation/.test(slice),
    'D-11 ask_user 的 schema required 仍是 [question]（未改 schema，避免模型被 schema 判错）');
  ok(controlSrc.includes('export function writeAskGateFingerprint('), 'D-12 writeAskGateFingerprint 导出（供 rr 直跑真实现）');

  // pause-settlement.ts：clear 分支含 ask_gate 清理
  const psSrc = read(path.join(CORE, 'pause-settlement.ts'));
  const psCode = stripKeepingLines(psSrc).join('\n');
  ok(/delete ctx\.awaiting_input;\s*delete ctx\.pending_approval;[\s\S]{0,600}delete ctx\.ask_gate;/.test(psCode),
    'D-13 ★settlePause 的 clear 分支与 awaiting_input/pending_approval **同点**清 ask_gate');
  const termFn = psCode.slice(psCode.indexOf('export function clearTerminalPauseKeys('), psCode.indexOf('export function clearTerminalPauseKeysInDb('));
  ok(/'ask_gate'\s+in\s+ctx/.test(termFn) && /delete ctx\.ask_gate/.test(termFn),
    'D-14 ★clearTerminalPauseKeys 同点清 ask_gate');

  // ask-gate.ts：零 db / 零 electron / 零时钟 / 零网络
  const gateSrc = read(path.join(CORE, 'ask-gate.ts'));
  const gateCode = stripKeepingLines(gateSrc).join('\n');
  const gateImports = [...gateCode.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  eq(gateImports, ['./im/options.js'], 'D-15 ★ask-gate.ts 依赖图只有 ./im/options.js（零 db / 零 electron / 零 node:*）');
  ok(!/\b(?:electron|better-sqlite3)\b/.test(gateCode) && !/require\(|import\(/.test(gateCode),
    'D-16 ask-gate.ts 不出现 electron / better-sqlite3 / 动态 import');
  ok(!/Date\.now|new Date\(|Math\.random|fetch\(|node:net|node:http/.test(gateCode),
    'D-17 ask-gate.ts 零时钟 / 零随机 / 零网络（纯判定）');
  ok(!/CREATE\s+TABLE|INSERT\s+INTO|UPDATE\s+|DELETE\s+FROM/i.test(gateCode), 'D-18 ask-gate.ts 只有纯函数（无 SQL 写口）');
  ok(typeof askGateVerdict === 'function' && typeof askFingerprint === 'function', 'D-19 askGateVerdict / askFingerprint 真导出');
}

async function main(): Promise<void> {
  sectionA();
  await sectionB();
  await sectionC();
  sectionD();
  console.log('\n【Z】build pins');
  checkBuildPins((cond, label, detail) => ok(cond, label, detail));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

void main();
