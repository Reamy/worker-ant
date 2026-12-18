/**
 * zx_20261216_4 S5 自我改进参数回流闭环（A+B 联动 / 复用既有反馈账）受控回归。
 *
 * 目标（方案 §S5）：复用既有 `feedback-engine.ts` 与 `improvement-ledger.ts` 的账，
 *   新增 1–2 个 A/B 可调参数的**白名单 + 合法区间 clamp + 反馈回流写入 + 观察期门**，
 *   不新建表、不越界。两个参数各属一条主线（用户裁定 A：A/B 各一参、bounds 全派生自既有常量）：
 *     · A 主线 `entry_fold_min_chars`（入口折叠阈值，字符）
 *         下界 = `EVIDENCE_WINDOW.headChars`（= `ENTRY_FOLD_MIN_CHARS` 1600，编译期对齐）；
 *         上界 = `TOOL_FOLD_LIMITS.minChars`（4000）。
 *     · B 主线 `decompose_inflight_grace_ms`（拆解在途宽限，ms）
 *         下界 = 拆解超时上限 `DECOMPOSE_CHAT_TIMEOUT_MS + DECOMPOSE_RETRY_TIMEOUT_MS`（30s+40s=70s）；
 *         上界 = `AUTO_DECOMPOSE_CLAIM_TTL_MS`（15 分钟）。
 *   观察期门复用 `ADOPTION_MIN_OBSERVATION_DAYS`（7 天）——未满 7 天生效值**不变**。
 *
 * 覆盖（真源直 import + 假时钟 + 内存真库夹具，零网络零 LLM）：
 *   A 真源在册：白名单恰两参（A/B 各一）、bounds 逐一等于既有常量、观察期天数与采纳闸门同源、
 *     区间引用不另写数字、无 CREATE TABLE（不新建表）、无 exec-context 反向 import（不引环）。
 *   B 白名单与 clamp（越界反证）：越下界/越上界 ⇒ clamp 到边界并标 bound；边界值原样；白名单外 ⇒ null；
 *     非数值 ⇒ null。
 *   C 观察期门（纯函数）：0 天 / 3 天 / 6 天 23h 不放行；7 天放行；时间倒挂 0 天；声明口径生效。
 *   D 反馈回流闭环（真库夹具）：反馈触发 → 参数写入计数 0→1；未满 7 天生效值不变（仍 null）；
 *     满 7 天 settle 转生效；越界输入被 clamp 后落账；未知参数/非数值拒收且计数不动；
 *     既有反馈账 `strategy_adjustments` 留痕且旧条目保留；`feedback_tuning` 落库可查；
 *     既有 `adjustProjectStrategy` 行为不变且顺带过观察期门（过期提案被自动转生效）。
 *   E 接线静态断言：`adjustProjectStrategy` 两处出口都调 `settleFeedbackTuning`；
 *     `improvement-ledger.ts` 的观察天数派生自 `ADOPTION_MIN_OBSERVATION_DAYS`（不另写 7）。
 *
 * 纪律：判据文案不含失败字形（全量汇总按字形计失败数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stripKeepingLines } from './lib/rr-pins.js';
import {
  FEEDBACK_TUNING_PARAMS,
  clampFeedbackTuning,
  isFeedbackTuningParam,
  recordFeedbackTuning,
  settleFeedbackTuning,
  readFeedbackTuningLedger,
  getEffectiveFeedbackTuning,
  adjustProjectStrategy,
  getLearnedStrategy,
  getProjectThresholds,
  type ExecutionMetrics,
} from '../apps/worker-ant-desktop/src/main/core/feedback-engine.js';
import {
  ADOPTION_MIN_OBSERVATION_DAYS,
  PARAM_TUNING_OBSERVATION_DAYS,
  MS_PER_DAY,
  observationDaysBetween,
  judgeTuningActivation,
} from '../apps/worker-ant-desktop/src/main/core/improvement-ledger.js';
import { EVIDENCE_WINDOW } from '../apps/worker-ant-desktop/src/main/core/exec-evidence.js';
import { TOOL_FOLD_LIMITS } from '../apps/worker-ant-desktop/src/main/core/tool-result-fold.js';
import {
  AUTO_DECOMPOSE_CLAIM_TTL_MS,
  DECOMPOSE_CHAT_TIMEOUT_MS,
  DECOMPOSE_RETRY_TIMEOUT_MS,
} from '../apps/worker-ant-desktop/src/main/core/task-decompose.js';

type AnyDb = import('better-sqlite3').Database;

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const ROOT = path.join(__dirname, '..');
const CORE = 'apps/worker-ant-desktop/src/main/core';
const readSrc = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const readCode = (rel: string): string => stripKeepingLines(readSrc(rel)).join('\n');
const countOf = (s: string, sub: string): number => s.split(sub).length - 1;

/** 夹具库：与生产同形的 `wa_projects` 列（feedback-engine 的读写面）。 */
const SCHEMA = `
CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '',
  status TEXT DEFAULT 'active', cron_schedule TEXT, working_dir TEXT DEFAULT '',
  context_json TEXT DEFAULT '{}', sandbox_mode TEXT DEFAULT 'workspace',
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
`;

function mkdb(): AnyDb {
  const d = new DatabaseSync(':memory:');
  d.exec(SCHEMA);
  return d as unknown as AnyDb;
}
function addProject(db: AnyDb, id: string, ctx: Record<string, unknown> = {}): void {
  db.prepare('INSERT INTO wa_projects (id, name, status, context_json) VALUES (?, ?, ?, ?)')
    .run(id, id, 'active', JSON.stringify(ctx));
}
const ctxOf = (db: AnyDb, id: string): Record<string, unknown> =>
  JSON.parse((db.prepare('SELECT context_json FROM wa_projects WHERE id = ?').get(id) as { context_json: string }).context_json || '{}') as Record<string, unknown>;

/** 假时钟起点（固定 UTC，不依赖真实墙钟）。 */
const T0 = Date.parse('2026-12-16T04:00:00.000Z');
const DAY = MS_PER_DAY;

async function main(): Promise<void> {
  // ═══ A｜真源在册：白名单两参 + bounds 全派生自既有常量 + 观察期同源 ═══════════
  console.log('\n【A】真源在册：白名单 + 区间派生 + 观察期同源');
  const feSrc = readCode(`${CORE}/feedback-engine.ts`);
  const ilSrc = readCode(`${CORE}/improvement-ledger.ts`);
  const feRaw = readSrc(`${CORE}/feedback-engine.ts`);

  const keys = Object.keys(FEEDBACK_TUNING_PARAMS).sort();
  eq(keys, ['decompose_inflight_grace_ms', 'entry_fold_min_chars'], 'A1 白名单恰两参（A/B 各一）');
  eq(FEEDBACK_TUNING_PARAMS.entry_fold_min_chars.track, 'A', 'A2 折叠阈值属 A 主线');
  eq(FEEDBACK_TUNING_PARAMS.decompose_inflight_grace_ms.track, 'B', 'A3 拆解在途宽限属 B 主线');

  const fold = FEEDBACK_TUNING_PARAMS.entry_fold_min_chars;
  const grace = FEEDBACK_TUNING_PARAMS.decompose_inflight_grace_ms;
  eq(fold.min, EVIDENCE_WINDOW.headChars, 'A4 折叠阈值下界 = EVIDENCE_WINDOW.headChars（与 ENTRY_FOLD_MIN_CHARS 编译期对齐）');
  eq(fold.min, 1600, 'A5 折叠阈值下界 = 1600（既有下限）');
  eq(fold.max, TOOL_FOLD_LIMITS.minChars, 'A6 折叠阈值上界 = TOOL_FOLD_LIMITS.minChars');
  eq(fold.max, 4000, 'A7 折叠阈值上界 = 4000');
  eq(grace.min, DECOMPOSE_CHAT_TIMEOUT_MS + DECOMPOSE_RETRY_TIMEOUT_MS, 'A8 拆解宽限下界 = 拆解超时上限（首试 + 重试）');
  eq(grace.min, 70_000, 'A9 拆解超时上限 = 30s + 40s = 70s');
  eq(grace.max, AUTO_DECOMPOSE_CLAIM_TTL_MS, 'A10 拆解宽限上界 = auto_decompose_claim TTL');
  eq(grace.max, 900_000, 'A11 claim TTL = 15 分钟 = 900000ms');
  ok(fold.min < fold.max && grace.min < grace.max, 'A12 两个区间合法（min < max）');

  eq(PARAM_TUNING_OBSERVATION_DAYS, ADOPTION_MIN_OBSERVATION_DAYS, 'A13 参数回流观察期与采纳闸门同源（一处真数）');
  eq(ADOPTION_MIN_OBSERVATION_DAYS, 7, 'A14 观察期 = 7 天');
  ok(ilSrc.includes('PARAM_TUNING_OBSERVATION_DAYS = ADOPTION_MIN_OBSERVATION_DAYS'),
    'A15 观察天数派生自 ADOPTION_MIN_OBSERVATION_DAYS（不另写 7）');

  ok(feSrc.includes("from './improvement-ledger.js'"), 'A16 feedback-engine 从 improvement-ledger 引用（不另造真源）');
  ok(feRaw.includes("from './improvement-ledger.js'"), 'A17 feedback-engine 实际 import improvement-ledger');
  ok(feSrc.includes('EVIDENCE_WINDOW.headChars') && feSrc.includes('TOOL_FOLD_LIMITS.minChars'),
    'A18 A 线 bounds 引用既有常量（EVIDENCE_WINDOW / TOOL_FOLD_LIMITS）');
  ok(feSrc.includes('DECOMPOSE_CHAT_TIMEOUT_MS') && feSrc.includes('DECOMPOSE_RETRY_TIMEOUT_MS') && feSrc.includes('AUTO_DECOMPOSE_CLAIM_TTL_MS'),
    'A19 B 线 bounds 引用既有常量（拆解超时 / claim TTL）');
  ok(!feRaw.includes("from './exec-context.js'"), 'A20 feedback-engine 不反向 import exec-context（不引环）');
  ok(!feSrc.includes('CREATE TABLE') && !ilSrc.includes('CREATE TABLE'), 'A21 不新建表（两个模块均无 CREATE TABLE）');
  ok(!feSrc.includes('ADOPTION_MIN_OBSERVATION_DAYS = 7'), 'A22 feedback-engine 不另写观察天数 7 的字面量');

  // ═══ B｜白名单与 clamp（越界反证）═════════════════════════════════════════
  console.log('\n【B】白名单与区间 clamp（越界反证）');
  eq(isFeedbackTuningParam('entry_fold_min_chars'), true, 'B1 白名单内（折叠阈值）');
  eq(isFeedbackTuningParam('decompose_inflight_grace_ms'), true, 'B2 白名单内（拆解宽限）');
  eq(isFeedbackTuningParam('model_tier'), false, 'B3 白名单外参数不认');

  const lowFold = clampFeedbackTuning('entry_fold_min_chars', 100);
  ok(lowFold !== null && lowFold.value === 1600 && lowFold.clamped === true && lowFold.bound === 'min',
    'B4 折叠阈值越下界（100）⇒ clamp 到 1600 并标 min', JSON.stringify(lowFold));
  const highFold = clampFeedbackTuning('entry_fold_min_chars', 999_999);
  ok(highFold !== null && highFold.value === 4000 && highFold.clamped === true && highFold.bound === 'max',
    'B5 折叠阈值越上界（999999）⇒ clamp 到 4000 并标 max', JSON.stringify(highFold));
  const midFold = clampFeedbackTuning('entry_fold_min_chars', 2400);
  ok(midFold !== null && midFold.value === 2400 && midFold.clamped === false && midFold.bound === null,
    'B6 区间内（2400）原样通过、未 clamp');
  const edgeFold = clampFeedbackTuning('entry_fold_min_chars', 1600);
  const edgeFold2 = clampFeedbackTuning('entry_fold_min_chars', 4000);
  ok(edgeFold !== null && edgeFold.value === 1600 && edgeFold.clamped === false
    && edgeFold2 !== null && edgeFold2.value === 4000 && edgeFold2.clamped === false,
    'B7 边界值（1600 / 4000）原样通过（含边界不算越界）');

  const lowGrace = clampFeedbackTuning('decompose_inflight_grace_ms', 60_000);
  ok(lowGrace !== null && lowGrace.value === 70_000 && lowGrace.clamped === true && lowGrace.bound === 'min',
    'B8 拆解宽限越下界（60s）⇒ clamp 到 70s（不得低于拆解超时上限）', JSON.stringify(lowGrace));
  const highGrace = clampFeedbackTuning('decompose_inflight_grace_ms', 5_000_000);
  ok(highGrace !== null && highGrace.value === 900_000 && highGrace.clamped === true && highGrace.bound === 'max',
    'B9 拆解宽限越上界（5000s）⇒ clamp 到 900000ms（claim TTL）', JSON.stringify(highGrace));
  const midGrace = clampFeedbackTuning('decompose_inflight_grace_ms', 120_000);
  ok(midGrace !== null && midGrace.value === 120_000 && midGrace.clamped === false, 'B10 区间内（120s）原样通过');

  eq(clampFeedbackTuning('model_tier', 1), null, 'B11 白名单外参数 ⇒ null（拒收）');
  eq(clampFeedbackTuning('entry_fold_min_chars', 'abc'), null, 'B12 非数值（abc）⇒ null');
  eq(clampFeedbackTuning('entry_fold_min_chars', Number.NaN), null, 'B13 NaN ⇒ null');
  eq(clampFeedbackTuning('entry_fold_min_chars', ''), null, 'B14 空串 ⇒ null');
  eq(clampFeedbackTuning('entry_fold_min_chars', null), null, 'B15 null ⇒ null');

  // ═══ C｜观察期门（improvement-ledger 纯函数）═════════════════════════════════
  console.log('\n【C】观察期门（纯函数，假时钟）');
  eq(observationDaysBetween(T0, T0 + 3 * DAY), 3, 'C1 3 天 ⇒ 3');
  eq(observationDaysBetween(T0, T0 + 7 * DAY - 1), 6, 'C2 6 天 23h59m ⇒ 6（不足一天按 0 计）');
  eq(observationDaysBetween(T0, T0 + 7 * DAY), 7, 'C3 7 天整 ⇒ 7');
  eq(observationDaysBetween(T0, T0 - DAY), 0, 'C4 时间倒挂 ⇒ 0（不抛）');

  const v3 = judgeTuningActivation({ proposedAtMs: T0, nowMs: T0 + 3 * DAY });
  ok(v3.allowed === false && v3.days === 3 && v3.reason === 'observation_too_short',
    'C5 3 天未满 7 天 ⇒ 不放行（observation_too_short）', JSON.stringify(v3));
  const vShort = judgeTuningActivation({ proposedAtMs: T0, nowMs: T0 + 7 * DAY - 1 });
  ok(vShort.allowed === false && vShort.days === 6, 'C6 6 天 23h59m ⇒ 不放行');
  const v7 = judgeTuningActivation({ proposedAtMs: T0, nowMs: T0 + 7 * DAY });
  ok(v7.allowed === true && v7.days === 7 && v7.reason === null, 'C7 满 7 天 ⇒ 放行（reason=null）');
  const vDecl = judgeTuningActivation({ proposedAtMs: T0, nowMs: T0, observationDays: 7 });
  ok(vDecl.allowed === true, 'C8 声明观察 7 天 ⇒ 放行（与时钟口径取大）');
  const vInvert = judgeTuningActivation({ proposedAtMs: T0, nowMs: T0 - DAY });
  ok(vInvert.allowed === false && vInvert.days === 0, 'C9 时间倒挂 ⇒ 不放行（0 天）');

  // ═══ D｜反馈回流闭环（真库夹具 + 假时钟）════════════════════════════════════
  console.log('\n【D】反馈回流闭环（真库夹具）：计数 0→1 / 观察期门 / 越界 clamp / 既有账留痕');
  const db = mkdb();
  // 预置一条既有 strategy_adjustments 留痕：证明回流写入是「追加」不是「清空」。
  const legacyAdj = { at: '2026-12-10T00:00:00.000Z', adjustments: ['model: balanced→capability-best（任务失败）'], reason: 'failed' };
  addProject(db, 'p1', { strategy_adjustments: [legacyAdj] });

  eq(readFeedbackTuningLedger(db, 'p1'), null, 'D1 未触发反馈前参数回流账不存在（null）');
  eq(getEffectiveFeedbackTuning(db, 'p1', 'entry_fold_min_chars'), null, 'D2 未触发前无生效值');
  eq(ctxOf(db, 'p1').feedback_tuning, undefined, 'D3 未触发前 context_json 无 feedback_tuning 键');

  // D4 反馈触发（A 线折叠阈值 2000）→ 参数写入计数 0→1
  const r1 = recordFeedbackTuning(db, 'p1', { param: 'entry_fold_min_chars', value: 2000, nowMs: T0, source: 'rr_feedback' });
  ok(r1.ok === true && r1.writeCount === 1, 'D4 ★反馈触发 → 参数写入计数 0 变 1', JSON.stringify(r1));
  const l1 = readFeedbackTuningLedger(db, 'p1');
  ok(l1 !== null && l1.writeCount === 1, 'D5 落库账 writeCount === 1');
  eq(l1?.params.entry_fold_min_chars?.pending?.value, 2000, 'D6 待观察提案值 = clamp 后 2000');
  eq(l1?.params.entry_fold_min_chars?.pending?.proposedAt, new Date(T0).toISOString(), 'D7 提案时刻 = T0（假时钟）');
  eq(getEffectiveFeedbackTuning(db, 'p1', 'entry_fold_min_chars'), null, 'D8 提案≠生效：生效值仍为 null');

  // D9 未满 7 天：settle 不转生效（3 天后）
  const s3 = settleFeedbackTuning(db, 'p1', T0 + 3 * DAY);
  ok(s3.activated.length === 0 && s3.pending.length === 1 && s3.pending[0]!.days === 3,
    'D9 ★未满 7 天（3 天）⇒ 不转生效（activated 0 / pending 1）', JSON.stringify(s3));
  eq(getEffectiveFeedbackTuning(db, 'p1', 'entry_fold_min_chars'), null, 'D10 未满观察期生效值不变（仍 null）');
  eq(readFeedbackTuningLedger(db, 'p1')?.writeCount, 1, 'D11 settle 不改写参数写入计数（仍 1）');

  // D12 未满 7 天（6 天 23h59m）仍不生效
  const s6 = settleFeedbackTuning(db, 'p1', T0 + 7 * DAY - 1);
  ok(s6.activated.length === 0 && s6.pending.length === 1 && s6.pending[0]!.days === 6,
    'D12 6 天 23h59m ⇒ 仍不转生效', JSON.stringify(s6));

  // D13 满 7 天：settle 转生效
  const s7 = settleFeedbackTuning(db, 'p1', T0 + 7 * DAY);
  ok(s7.activated.length === 1 && s7.activated[0]!.param === 'entry_fold_min_chars' && s7.activated[0]!.value === 2000
    && s7.activated[0]!.days === 7, 'D13 ★满 7 天 ⇒ 转生效（2000，days=7）', JSON.stringify(s7));
  eq(getEffectiveFeedbackTuning(db, 'p1', 'entry_fold_min_chars'), 2000, 'D14 生效值已变 2000');
  eq(readFeedbackTuningLedger(db, 'p1')?.params.entry_fold_min_chars?.pending, undefined, 'D15 转生效后 pending 清空');
  const s7again = settleFeedbackTuning(db, 'p1', T0 + 7 * DAY + 1000);
  ok(s7again.activated.length === 0, 'D16 幂等：无 pending 再 settle ⇒ activated 0');

  // D17-B 越界输入被 clamp 后落账（B 线拆解宽限 10s → 夹到 70s）
  const r2 = recordFeedbackTuning(db, 'p1', { param: 'decompose_inflight_grace_ms', value: 10_000, nowMs: T0 + 7 * DAY });
  ok(r2.ok === true && r2.clamp?.clamped === true && r2.clamp?.bound === 'min' && r2.clamp?.value === 70_000 && r2.writeCount === 2,
    'D17 ★越界输入（10s）⇒ clamp 到 70000ms 并落账，写入计数 2', JSON.stringify(r2));
  eq(readFeedbackTuningLedger(db, 'p1')?.params.decompose_inflight_grace_ms?.pending?.value, 70_000, 'D18 落库 pending 值 = 70000（clamp 后）');

  // D19 越上界再给 A 线（999999 → 4000）：生效值此时不受 pending 影响
  const r3 = recordFeedbackTuning(db, 'p1', { param: 'entry_fold_min_chars', value: 999_999, nowMs: T0 + 8 * DAY });
  ok(r3.ok === true && r3.clamp?.clamped === true && r3.clamp?.bound === 'max' && r3.clamp?.value === 4000 && r3.writeCount === 3,
    'D19 ★越上界（999999）⇒ clamp 到 4000 并落账，写入计数 3', JSON.stringify(r3));
  eq(getEffectiveFeedbackTuning(db, 'p1', 'entry_fold_min_chars'), 2000, 'D20 新 pending 不改已有生效值（仍 2000）');

  // D21 两条 pending 均未满 7 天（分别提出于 T0+7d / T0+8d）→ settle at T0+8d 不生效
  const s8 = settleFeedbackTuning(db, 'p1', T0 + 8 * DAY);
  ok(s8.activated.length === 0 && s8.pending.length === 2, 'D21 两条 pending 均未满 7 天 ⇒ 都不转生效（activated 0 / pending 2）', JSON.stringify(s8));
  eq(getEffectiveFeedbackTuning(db, 'p1', 'entry_fold_min_chars'), 2000, 'D22 生效值仍未变（2000）');
  eq(getEffectiveFeedbackTuning(db, 'p1', 'decompose_inflight_grace_ms'), null, 'D23 B 线尚无生效值');

  // D24 到 T0+21d：两条都满 7 天 ⇒ 都转生效且值是 clamp 后的合法值
  const s21 = settleFeedbackTuning(db, 'p1', T0 + 21 * DAY);
  eq(s21.activated.length, 2, 'D24 T0+21d 两条 pending 均转生效');
  eq(getEffectiveFeedbackTuning(db, 'p1', 'entry_fold_min_chars'), 4000, 'D25 A 线生效值 = 4000（clamp 后）');
  eq(getEffectiveFeedbackTuning(db, 'p1', 'decompose_inflight_grace_ms'), 70_000, 'D26 B 线生效值 = 70000（clamp 后）');

  // D27 白名单外参数 / 非数值：拒收且计数不动
  const bad1 = recordFeedbackTuning(db, 'p1', { param: 'max_steps', value: 50, nowMs: T0 + 21 * DAY });
  ok(bad1.ok === false && bad1.reason === 'not_in_whitelist' && bad1.writeCount === 3,
    'D27 白名单外参数（max_steps）拒收，计数不动（3）', JSON.stringify(bad1));
  const bad2 = recordFeedbackTuning(db, 'p1', { param: 'entry_fold_min_chars', value: 'abc', nowMs: T0 + 21 * DAY });
  ok(bad2.ok === false && bad2.reason === 'not_a_number' && bad2.writeCount === 3,
    'D28 非数值输入拒收，计数不动（3）', JSON.stringify(bad2));
  const bad3 = recordFeedbackTuning(db, 'missing-project', { param: 'entry_fold_min_chars', value: 2000 });
  ok(bad3.ok === false && bad3.reason === 'project_not_found', 'D29 项目不存在 ⇒ project_not_found（不抛）');

  // D30 既有反馈账 strategy_adjustments：旧条目保留 + 回流留痕追加（≤10 条）
  const ctx1 = ctxOf(db, 'p1');
  const adj = Array.isArray(ctx1.strategy_adjustments) ? (ctx1.strategy_adjustments as Array<{ at?: string; adjustments?: string[]; reason?: string }>) : [];
  ok(adj.length > 1 && JSON.stringify(adj[0]) === JSON.stringify(legacyAdj),
    'D30 既有 strategy_adjustments 旧条目原样保留（追加不清空）', `len=${adj.length}`);
  ok(adj.some((e) => e.reason === 'param_tuning' && Array.isArray(e.adjustments) && e.adjustments.some((s) => s.includes('参数回流'))),
    'D31 闭环留痕写进既有反馈账 strategy_adjustments（reason=param_tuning）');
  ok(adj.length <= 10, 'D32 strategy_adjustments 仍守 ≤10 条上限', `len=${adj.length}`);
  const hist = readFeedbackTuningLedger(db, 'p1')?.history ?? [];
  ok(hist.filter((h) => h.action === 'proposed').length === 3 && hist.filter((h) => h.action === 'activated').length === 3,
    'D33 history 逐笔留痕（proposed 3 / activated 3）', `len=${hist.length}`);

  // D34 参数账落库可查（json_extract 直查）
  const jq = db.prepare("SELECT json_extract(context_json, '$.feedback_tuning.writeCount') AS c FROM wa_projects WHERE id = 'p1'").get() as { c: number };
  eq(jq.c, 3, 'D34 落库 json_extract($.feedback_tuning.writeCount) === 3');

  // D35 既有读侧不受影响：getLearnedStrategy / getProjectThresholds / adjustProjectStrategy 行为保留
  addProject(db, 'p2', {});
  const metrics: ExecutionMetrics = {
    taskId: 't1', projectId: 'p2', archetype: 'code', stepsUsed: 12, maxSteps: 30,
    toolCalls: 8, totalTokens: 10000, estimatedCost: 0.02, hasDeliverable: true,
    qualityScore: 85, status: 'completed', modelName: 'm',
    strategy: { modelStrategy: 'balanced', temperature: 0.7, maxSteps: 30 },
  };
  // p2 先落一条 8 天前提出的 A 线提案（用假时钟写旧提案）
  const rOld = recordFeedbackTuning(db, 'p2', { param: 'entry_fold_min_chars', value: 2200, nowMs: Date.now() - 8 * DAY });
  ok(rOld.ok === true && rOld.writeCount === 1, 'D35 p2 旧提案已落账（8 天前提出，writeCount 1）');
  eq(getEffectiveFeedbackTuning(db, 'p2', 'entry_fold_min_chars'), null, 'D36 尚未 settle ⇒ p2 生效值仍 null');
  // 调既有 adjustProjectStrategy（真墙钟 Date.now）：顺带过观察期门 ⇒ 8 天旧提案转生效
  const updatedStrategy = adjustProjectStrategy(db, 'p2', metrics);
  ok(updatedStrategy !== null && typeof updatedStrategy.modelStrategy === 'string',
    'D37 既有 adjustProjectStrategy 行为保留（返回策略对象）', JSON.stringify(updatedStrategy));
  eq(getEffectiveFeedbackTuning(db, 'p2', 'entry_fold_min_chars'), 2200, 'D38 ★adjustProjectStrategy 顺带过观察期门：8 天旧提案转生效（2200）');
  ok(getLearnedStrategy(db, 'p2') !== null, 'D39 getLearnedStrategy 仍可读（既有读侧不受影响）');
  eq(getProjectThresholds(db, 'p2').toolLoopWarn, 3, 'D40 getProjectThresholds 默认值保留（toolLoopWarn=3）');
  ok(ctxOf(db, 'p2').feedback_tuning !== undefined, 'D41 adjustProjectStrategy 写盘保留兄弟键 feedback_tuning（不覆盖）');

  // ═══ E｜接线与同源静态断言 ═══════════════════════════════════════════════
  console.log('\n【E】接线与同源静态断言');
  eq(countOf(feSrc, 'settleFeedbackTuning(db, projectId);'), 2,
    'E1 adjustProjectStrategy 两个出口各调一次 settleFeedbackTuning（反馈闭环顺带过观察期门）');
  ok(countOf(feSrc, 'export const FEEDBACK_TUNING_PARAMS') === 1, 'E2 白名单唯一真源（FEEDBACK_TUNING_PARAMS 恰 1 处定义）');
  ok(countOf(feSrc, 'export function clampFeedbackTuning') === 1, 'E3 clamp 唯一真源（恰 1 处定义）');
  ok(countOf(feSrc, 'export function recordFeedbackTuning') === 1 && countOf(feSrc, 'export function settleFeedbackTuning') === 1,
    'E4 回流写入口 / 观察期结算口各 1 处');
  ok(countOf(feSrc, 'export function getEffectiveFeedbackTuning') === 1, 'E5 生效值读口 1 处');
  ok(ilSrc.includes('export function judgeTuningActivation'), 'E6 观察期判定在 improvement-ledger（纯函数）');
  ok(pass > 0, 'E7 汇总可达');

  console.log(`\n[rr_zx_20261216_4_s5] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();
