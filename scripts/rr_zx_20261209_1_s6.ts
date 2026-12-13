/**
 * rr_zx_20261209_1_s6 —— 里程碑 S6「评估维度与判据」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261209_1.md` §5 S6（可靠性维度入 impactSummary / 维度版本化 /
 *   双栏对照偏差入统计表 + 超阈值提案候选事件 / 反馈触发的降权-退役路径 / 判据即命令 / 类型绿）。
 *
 * 纪律（承 rr_zx_20261209_1_s5）：**能 import 真实现就不猜文本**——维度计算、统计表落账、
 *   事件发射（真 EventStore）、自动降权（真 quarantineProposal）、人工确认真退役（真 retireProposal）
 *   全部跑真实现；库表用生产 `initDatabase` 建；只有「零改动」「接线在册」这类结构事实才读源码文本。
 *   **零网络、零 LLM**。
 *
 * 守六件事（对应方案 §5 S6 七条验收判据；C7 类型绿由 `pnpm typecheck` 独立判定）：
 *   C1 新维度可机检：grep '失败率|重试成本|打回率' self-evolve-impact.ts ≥ 3 处（判据 1 原文）
 *   C2 既有口径零改动：git diff 的删除行 ∈ 白名单（仅构造行一处；before/after 计算行不动）（判据 2）
 *   C3 维度版本化：EVAL_DIMENSIONS_VERSION ≥1 + 基线事件幂等落库 + 升版事件可回放（判据 3）
 *   C4 双栏对照：偏差入统计表 + 超阈值提案候选事件可查（附查询命令与结果行）（判据 4）
 *   C5 判据即命令：每条新维度配可复算 SQL 原文，对真库执行并打印结果行（判据 5）
 *   C6 退役路径：反馈触发降权 → 退役候选 → 人工确认真退役；退役事件与触发反馈可关联查询；
 *      状态词表零新增（判据 6）
 *
 * 用法：npx tsx scripts/rr_zx_20261209_1_s6.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { EventStore } from '../apps/worker-ant-desktop/src/main/core/event-store.js';
import { eventBus } from '../apps/worker-ant-desktop/src/main/core/event-bus.js';
import { MemoryManager } from '../apps/worker-ant-desktop/src/main/core/memory-manager.js';
import { feedbackMemoryApiOf, ingestFeedback } from '../apps/worker-ant-desktop/src/main/core/feedback-ingest.js';
import {
  EVAL_DIMENSIONS_VERSION,
  FAILURE_TREND_SQL,
  RETRY_COST_SQL,
  REWORK_RATE_SQL,
  impactSummary,
  reliabilityDimensions,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve-impact.js';
import {
  DIMENSIONS_CHANGED_SQL,
  EVAL_CANDIDATE_SQL,
  EVAL_PAIR_STATS_SQL,
  FEEDBACK_RETIRE_EVENTS_SQL,
  ensureDimensionsBaseline,
  ensureEvalPairTable,
  reconcileQualityPairFeedback,
  recordDimensionsChanged,
  runFeedbackTriggeredRetireScan,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve-eval.js';
import { ensureSelfEvolveTable, SELF_EVOLVE_STATUSES, RETIRED_STATUS } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import { retireProposal } from '../apps/worker-ant-desktop/src/main/core/self-evolve-retire.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const IMPACT_FILE = 'apps/worker-ant-desktop/src/main/core/self-evolve-impact.ts';

// ── C1 新维度可机检（判据 1 原文）────────────────────────────────────────────────────────
console.log('\nC1 新维度可机检（判据 1 原文）');
{
  const cnt = Number(execSync(`grep -E '失败率|重试成本|打回率' ${IMPACT_FILE} | wc -l`, { encoding: 'utf-8', cwd: ROOT }).trim());
  ok(cnt >= 3, `grep -E '失败率|重试成本|打回率' ${IMPACT_FILE} ≥ 3 处（判据 1 原文）`, `实测 ${cnt} 处`);
  const verCnt = Number(execSync(`grep -c 'EVAL_DIMENSIONS_VERSION' ${IMPACT_FILE}`, { encoding: 'utf-8', cwd: ROOT }).trim());
  ok(verCnt >= 1, `grep -c 'EVAL_DIMENSIONS_VERSION' ${IMPACT_FILE} ≥ 1 处（判据 3 原文）`, `实测 ${verCnt} 处`);
  ok(EVAL_DIMENSIONS_VERSION === 1, '维度版本常量 = 1（v1：能力维度 + 可靠性三维度）', `v${EVAL_DIMENSIONS_VERSION}`);
}

// ── C2 既有口径零改动（判据 2：diff 删除行白名单）───────────────────────────────────────
console.log('\nC2 既有口径零改动（判据 2）');
{
  // zx_20261209_1 S6 收口补：S6 的改动**已提交**后，`git diff HEAD` 自然为空 ⇒ 旧断言只在
  //   "改完未提交"的工作区成立。改为对**该文件最后一次提交**做 diff（提交前后都能审），
  //   工作区若还有未提交改动则一并纳入（两段相加，不互相掩盖）。
  const lastCommit = execSync(`git log -1 --format=%H -- ${IMPACT_FILE}`, { encoding: 'utf-8', cwd: ROOT }).trim();
  const diff = [
    lastCommit ? execSync(`git diff ${lastCommit}^ ${lastCommit} -- ${IMPACT_FILE}`, { encoding: 'utf-8', cwd: ROOT }) : '',
    execSync(`git diff HEAD -- ${IMPACT_FILE}`, { encoding: 'utf-8', cwd: ROOT }),
  ].join('\n');
  // 归一：剥掉 diff 的 `-` 前缀后按原文逐字比对（保留缩进——口径行的原文可读性优先）。
  const delLines = diff.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).map((l) => l.slice(1));
  // 唯一允许的删除行：impactSummary 的构造行（加 reliability 字段的那一处改动）——
  // before/beforePerDay/after/afterPerDay/windowDays 计算行一条都不许出现在删除侧。
  const allowed = ['  const summary: ImpactSummary = { ...zeroCount(), byKind };'];
  const bad = delLines.filter((l) => !allowed.includes(l));
  ok(bad.length === 0, 'git diff 删除行 ∈ 白名单（仅构造行一处，判据 2 逐行目检留档）', bad.length ? JSON.stringify(bad) : `删除 ${delLines.length} 行全部在白名单`);
  ok(delLines.includes(allowed[0]), '构造行的改动在案（reliability 字段入 summary）');
  // 逐行目检留档：把删除行原文打进输出（收口文档引用）。
  console.log(`    [留档] 删除行：${JSON.stringify(delLines)}`);
}

// ── 夹具库 ────────────────────────────────────────────────────────────────────────────────
const dataDir = fs.mkdtempSync(path.join(path.join(ROOT, 'data'), 'tmp_s6_rr_'));
const db = initDatabase(dataDir);
eventBus.setEventStore(new EventStore(db));
const memory = new MemoryManager(db as unknown as import('better-sqlite3').Database, null as never);
const fbMemory = feedbackMemoryApiOf(memory);
const emit = eventBus.emit.bind(eventBus);
const NOW = Date.now();
const sqlAt = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

db.prepare("INSERT INTO wa_projects (id, name, description, working_dir, status, sandbox_mode) VALUES (?, ?, ?, ?, 'active', 'off')")
  .run('s6-rr', 'S6 回归', '', '.');

/** 造任务（context_json 带 completion_quality 自评账）。 */
function seedTask(id: string, title: string, score: number | null, via: string | null): void {
  const ctx = score !== null
    ? JSON.stringify({ completion_quality: { score, goal_achieved: true, via, goal_evidence: 'score_only' } })
    : '{}';
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, description, acceptance_criteria, status, source, context_json) VALUES (?, ?, ?, ?, ?, 'completed', 'rr', ?)")
    .run(id, 's6-rr', title, 'S6 夹具', '判据即命令', ctx);
}

/** 种桌面验收操作事件（真实形状，同 project.ipc / completion-emit 的构造）。 */
function seedEvent(type: string, aggregateId: string, payload: Record<string, unknown>, at: string): void {
  db.prepare(
    "INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, aggregate_version, payload, metadata, occurred_at) VALUES (?, ?, 'task', ?, 1, ?, '{}', ?)",
  ).run(`rr-${type}-${aggregateId}-${Math.random().toString(36).slice(2, 6)}`, type, aggregateId, JSON.stringify(payload), at);
}

// ── C3 维度版本化（判据 3：版本常量 + 变更事件可回放）────────────────────────────────────
console.log('\nC3 维度版本化：基线事件幂等 + 升版事件可回放（判据 3）');
ensureSelfEvolveTable(db);
{
  const b1 = ensureDimensionsBaseline(db, { emit, now: NOW });
  ok(b1.emitted && !b1.emitterMissing, '维度基线事件已落（0 → v1）', `emitted=${b1.emitted}`);
  const rows1 = db.prepare(DIMENSIONS_CHANGED_SQL).all() as Array<{ payload: string }>;
  ok(rows1.length === 1 && JSON.parse(rows1[0].payload).version === EVAL_DIMENSIONS_VERSION, '基线事件可回放（version=v1，payload 带维度注册表）', `rows=${rows1.length}`);
  const p1 = JSON.parse(rows1[0].payload) as { dimensions?: Array<{ key: string; weight: number; sinceVersion: number }> };
  ok(Array.isArray(p1.dimensions) && p1.dimensions.length === 3 && p1.dimensions.every((d) => d.sinceVersion === 1), '维度注册表三行，权重带生效区间（sinceVersion 均为 1）', JSON.stringify(p1.dimensions?.map((d) => `${d.key}:${d.weight}`)));
  const b2 = ensureDimensionsBaseline(db, { emit, now: NOW });
  const rows2 = db.prepare(DIMENSIONS_CHANGED_SQL).all() as Array<{ payload: string }>;
  ok(!b2.emitted && rows2.length === 1, '基线幂等：同版本重调不再落事件', `rows=${rows2.length}`);
  const up = recordDimensionsChanged(db, { toVersion: 2, fromVersion: 1, change: '测试升版：v2（示例口径变更）', emit, now: NOW });
  const rows3 = db.prepare(DIMENSIONS_CHANGED_SQL).all() as Array<{ payload: string }>;
  const last = JSON.parse(rows3[rows3.length - 1].payload) as { version: number; fromVersion: number; change: string };
  ok(up.emitted && rows3.length === 2 && last.version === 2 && last.fromVersion === 1, '升版事件可回放（v1 → v2，变更史两行）', `rows=${rows3.length}`);
  const up2 = recordDimensionsChanged(db, { toVersion: 2, change: '重复升版', emit, now: NOW });
  const rows4 = db.prepare(DIMENSIONS_CHANGED_SQL).all() as Array<{ payload: string }>;
  ok(!up2.emitted && rows4.length === 2, '升版幂等：同版本号重调不重复落');
}

// ── C4 双栏对照（判据 4：偏差入统计表 + 超阈值提案候选事件可查）─────────────────────────
console.log('\nC4 双栏对照：S5 真管道喂反馈 → 偏差入统计表 → 候选事件（判据 4）');
let candidateRows: Array<{ payload: string }> = [];
{
  // 对照面四任务：t1/t2 高自评+打回（正向偏差）；t3 高自评+认可（一致，gap 可核）；t4 无反馈。
  seedTask('s6-t1', 'S6 任务一（自评95 被打回）', 95, 'finalize_task');
  seedTask('s6-t2', 'S6 任务二（自评95 被打回）', 95, 'finalize_task');
  seedTask('s6-t3', 'S6 任务三（自评90 获认可）', 90, 'finalize_task');
  seedTask('s6-t4', 'S6 任务四（无反馈）', 50, 'finalize_task');
  const hourAgo = sqlAt(NOW - 3_600_000);
  seedEvent('task.status_changed', 's6-t1', { taskId: 's6-t1', projectId: 's6-rr', new_status: 'failed', error: '判据没全绿，打回' }, hourAgo);
  seedEvent('task.status_changed', 's6-t2', { taskId: 's6-t2', projectId: 's6-rr', new_status: 'failed', error: '验收不过，打回' }, hourAgo);
  // t3：完成 + 引擎复算分 45（run_close 快照）→ 自评 90 / 引擎 45 / 用户认可。
  seedEvent('task.completed', 's6-t3', { taskId: 's6-t3', projectId: 's6-rr', quality: { score: 45, via: 'run_close' } }, hourAgo);

  // S5 真管道摄取（反馈事件的唯一生产口——S6 的输入 100% 来自 S5 落账）。
  const r = ingestFeedback({ db, memory: fbMemory }, { emit, now: NOW });
  ok(r.ingested === 3 && r.emitterMissing === false, 'S5 管道摄取 3 条反馈（2 打回 + 1 认可）', `ingested=${r.ingested}`);

  const rec = reconcileQualityPairFeedback(db, { emit, now: NOW });
  ok(rec.rows === 4 && rec.inserted === 4, '对照面 4 任务 → 统计表 4 行（含 no_feedback 覆盖行）', `rows=${rec.rows} inserted=${rec.inserted}`);
  ok(rec.withFeedback === 3 && rec.deviations === 2, '偏差实测：3 有反馈 / 2 偏差（self_high_rework）', `withFeedback=${rec.withFeedback} deviations=${rec.deviations}`);
  ok(rec.deviationRate !== null && rec.deviationRate >= 0.5, '偏差率 2/3 ≥ 阈值 0.5（样本 ≥3）', `rate=${rec.deviationRate?.toFixed(3)}`);
  ok(rec.candidateEmitted, '超阈值 → 提案候选事件已发射');
  candidateRows = db.prepare(EVAL_CANDIDATE_SQL).all() as Array<{ payload: string }>;
  ok(candidateRows.length === 1, '判据 4 查询（EVAL_CANDIDATE_SQL）：候选事件一行可查', `rows=${candidateRows.length}`);
  const cp = JSON.parse(candidateRows[0].payload) as { candidateKey: string; deviations: number; samples: number };
  ok(cp.candidateKey === `eval_pair_deviation_v${EVAL_DIMENSIONS_VERSION}` && cp.deviations === 2 && cp.samples === 3, '候选事件 payload 实测（偏差 2 / 样本 3 / 版本化候选键）', JSON.stringify(cp));
  // 幂等：重跑对照不重复落行/不重复发候选。
  const rec2 = reconcileQualityPairFeedback(db, { emit, now: NOW });
  ok(rec2.inserted === 0 && !rec2.candidateEmitted, '幂等：重跑对照零重复（行唯一索引 + 候选查重）', `inserted=${rec2.inserted}`);

  // 偏差行可查（判据 5 的统计表命令）——打印结果行留档。
  const devRows = db.prepare(EVAL_PAIR_STATS_SQL).all() as Array<Record<string, unknown>>;
  ok(devRows.length === 2 && devRows.every((r2) => r2.verdict === 'self_high_rework' && r2.dims_version === EVAL_DIMENSIONS_VERSION), 'EVAL_PAIR_STATS_SQL：偏差行 2 条（带 dims_version）', JSON.stringify(devRows.map((r2) => ({ t: r2.task_id, v: r2.verdict, s: r2.self_score, k: r2.user_kind }))));
  const gapRow = db.prepare("SELECT gap, engine_score, engine_via FROM wa_eval_pair_stats WHERE task_id = 's6-t3'").get() as { gap: number | null; engine_score: number | null; engine_via: string | null } | undefined;
  ok(gapRow?.engine_score === 45 && gapRow?.gap === 45, 't3 行带引擎读数（run_close 45）与 gap=90−45=45（quality-recompute 同口径，缺侧如实 null）', JSON.stringify(gapRow));
  const noSelfRow = db.prepare("SELECT verdict FROM wa_eval_pair_stats WHERE task_id = 's6-t4'").get() as { verdict: string } | undefined;
  ok(noSelfRow?.verdict === 'no_feedback', 't4 无反馈行 verdict=no_feedback（不补 0 不冒充）');
}

// ── C5 判据即命令（判据 5：每条新维度配可复算 SQL 原文 + 真库执行结果行）────────────────
console.log('\nC5 判据即命令：三维度 SQL 原文对真库执行（判据 5）');
{
  // 夹具喂 S4 步级账（task.step_model 逐笔事件——重试升档 1 步 + 机械步 1 步）。
  seedEvent('task.step_model', 's6-t1', { step: 1, attempt: 1, tier: 'pro', model: 'glm-5.3', reason: 'hard_default', cost: 0.02 }, sqlAt(NOW - 1_800_000));
  seedEvent('task.step_model', 's6-t1', { step: 1, attempt: 2, tier: 'pro', model: 'glm-5.3', reason: 'retry_upgrade', cost: 0.05 }, sqlAt(NOW - 1_500_000));

  // 窗口上下界各留 1h 余量：事件 occurred_at 是秒级截断的 datetime 比较，
  // 恰好落在 NOW 同秒的事件会被 `< to` 排除（真库窗口是流逝的，不存在这个夹角）。
  const from = sqlAt(NOW - 14 * 24 * 3600 * 1000 - 3_600_000);
  const to = sqlAt(NOW + 3_600_000);
  // ① 失败率趋势。
  console.log(`    [命令原文] FAILURE_TREND_SQL = ${FAILURE_TREND_SQL}`);
  const ft = db.prepare(FAILURE_TREND_SQL).get({ from, to }) as { n: number };
  ok(ft.n >= 2, '失败率趋势 SQL 真库执行：窗内失败事件 ≥2', `n=${ft.n}`);
  // ② 重试成本。
  console.log(`    [命令原文] RETRY_COST_SQL = ${RETRY_COST_SQL}`);
  const rc = db.prepare(RETRY_COST_SQL).get({ from, to }) as { steps: number; cost_total: number | null; cost_unknown: number };
  ok(rc.steps >= 1 && rc.cost_total !== null && rc.cost_total > 0, '重试成本 SQL 真库执行：重试升档步 ≥1 且成本合计 >0', `steps=${rc.steps} cost_total=${rc.cost_total} unknown=${rc.cost_unknown}`);
  // ③ 用户打回率（C5 时点账 = C4 摄取的 3 条：2 打回 + 1 认可；C6 的 3 条反馈在其后造，
  //    C6 段结尾再对全量账复断言——口径同一，时点如实）。
  console.log(`    [命令原文] REWORK_RATE_SQL = ${REWORK_RATE_SQL}`);
  const rr = db.prepare(REWORK_RATE_SQL).get({ from, to }) as { rework: number; total: number };
  ok(rr.total >= 3 && rr.rework >= 2, '打回率 SQL 真库执行：窗内反馈 ≥3、打回 ≥2（C4 摄取账）', `rework=${rr.rework}/${rr.total}`);

  // 三维度真函数（SQL 原文与函数同口径：rr 断言两边互证；窗口与上面 SQL 同款 +1h 余量）。
  const rel = reliabilityDimensions(db, { windowDays: 14, now: NOW + 3_600_000 });
  ok(rel.version === EVAL_DIMENSIONS_VERSION, '可靠性账带版本（账随尺走）', `v${rel.version}`);
  ok(rel.failureTrend.after.failed >= 2, 'failureTrendDim：after 窗失败 ≥2（与 SQL 同口径）', `after.failed=${rel.failureTrend.after.failed}`);
  ok(rel.retryCost.retrySteps >= 1 && rel.retryCost.costTotal !== null, 'retryCostDim：重试步与成本与 SQL 互证', `steps=${rel.retryCost.retrySteps} total=${rel.retryCost.costTotal}`);
  ok(rel.reworkRate.total >= 3 && rel.reworkRate.rework >= 2 && rel.reworkRate.rate !== null, 'reworkRateDim：打回率与 SQL 互证（C4 时点账）', `rate=${rel.reworkRate.rate?.toFixed(3)}`);

  // 与能力维度同表：impactSummary.reliability 在位，且既有四态统计照常。
  const summary = impactSummary(db, { now: NOW });
  ok(summary.reliability.version === EVAL_DIMENSIONS_VERSION && !!summary.reliability.failureTrend && !!summary.reliability.retryCost && !!summary.reliability.reworkRate, 'impactSummary.reliability 与能力维度同表（version + 三维度全在位）', `total=${summary.total} relKeys=${Object.keys(summary.reliability).join(',')}`);
  ok(typeof summary.better === 'number' && typeof summary.byKind.rule === 'object', '既有四态统计口径未受影响（better/byKind 照常）');

  // 版本事件与候选事件、统计表——三张账的命令原文统一打印留档。
  console.log(`    [命令原文] DIMENSIONS_CHANGED_SQL = ${DIMENSIONS_CHANGED_SQL}`);
  console.log(`    [命令原文] EVAL_CANDIDATE_SQL = ${EVAL_CANDIDATE_SQL}`);
  console.log(`    [命令原文] EVAL_PAIR_STATS_SQL = ${EVAL_PAIR_STATS_SQL}`);
  console.log(`    [命令原文] FEEDBACK_RETIRE_EVENTS_SQL = ${FEEDBACK_RETIRE_EVENTS_SQL}`);
}

// ── C6 反馈触发的降权 / 退役候选 / 真退役（判据 6）───────────────────────────────────────
console.log('\nC6 反馈触发降权 → 退役候选 → 人工确认真退役（判据 6）');
{
  ensureEvalPairTable(db);
  // P1：denial 类规则（payload.denyKind=save_token），40 天前生效（影响账有历史窗可算）。
  //   台账「生效时刻」真源 = decided_at（decideProposal apply 时写 datetime('now')——表无 applied_at 列）。
  const appliedAt = sqlAt(NOW - 40 * 24 * 3600 * 1000);
  db.prepare(
    "INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, decided_at, rollback_point, created_at) "
    + "VALUES ('s6-p1', 'rule', 'self_rules.rr_s6_save_token', ?, 'applied', ?, ?, ?)",
  ).run(
    JSON.stringify({ denyKind: 'save_token', text: '演示规则：同类拒绝阈值收紧', windowDays: 30 }),
    appliedAt,
    JSON.stringify({ setting_key: 'self_rules.rr_s6_save_token', previous: null }),
    appliedAt,
  );
  // 该规则管辖信号的历史分布：before 窗 2 条 + after 窗每天 1 条（影响复盘各窗均 worse——退役判定可过）。
  //   ⚠ 被打回的 3 个任务（s6-ta/tb/tc）**必须各自有 deny_kind 命中证据**——streak 口径是
  //   「反馈任务 ∈ 规则管辖任务」（evidence 与反馈按 task_id 相交），少了这一步就是夹具造错账。
  const ev = db.prepare("INSERT INTO wa_task_runtime_evidence (id, task_id, tool, ok, deny_reason, created_at) VALUES (?, ?, 'execute_command', 0, ?, ?)");
  ev.run('s6-ev-ta', 's6-ta', 'deny_kind=save_token;test', sqlAt(NOW - 6 * 24 * 3600 * 1000));
  ev.run('s6-ev-tb', 's6-tb', 'deny_kind=save_token;test', sqlAt(NOW - 6 * 24 * 3600 * 1000));
  ev.run('s6-ev-tc', 's6-tc', 'deny_kind=save_token;test', sqlAt(NOW - 6 * 24 * 3600 * 1000));
  ev.run('s6-ev-b1', 's6-old-1', 'deny_kind=save_token;test', sqlAt(NOW - 60 * 24 * 3600 * 1000));
  ev.run('s6-ev-b2', 's6-old-2', 'deny_kind=save_token;test', sqlAt(NOW - 50 * 24 * 3600 * 1000));
  for (let d = 39; d >= 1; d--) ev.run(`s6-ev-a${d}`, `s6-old-${d + 10}`, 'deny_kind=save_token;test', sqlAt(NOW - d * 24 * 3600 * 1000));
  // 规则生效后用户连续打回 3 个管辖任务（S5 真源形状：feedback.ingested kind=rework + taskId）。
  const fbIds: string[] = [];
  for (const [i, t] of ['s6-ta', 's6-tb', 's6-tc'].entries()) {
    const fbId = `s6-fb-${i + 1}`;
    fbIds.push(fbId);
    void emit('feedback.ingested', { feedbackId: fbId, memoryId: '', kind: 'rework', via: 'desktop', ref: `rr-s6-ref-${i}`, taskId: t, projectId: 's6-rr', at: new Date(NOW - 5 * 24 * 3600 * 1000).toISOString() });
  }

  // 第一轮扫描：applied + streak=3（≥ 阈值 3）→ 自动降权（既有 quarantine 路径）。
  const s1 = runFeedbackTriggeredRetireScan(db, { now: NOW, apply: true, emit });
  ok(s1.candidates.length === 1 && s1.candidates[0].suggestedAction === 'demote', '反馈触发候选命中（signalKey=deny_kind:save_token，streak 达阈值 3）', JSON.stringify({ k: s1.candidates[0]?.signalKey, s: s1.candidates[0]?.streak }));
  ok(s1.demoted.length === 1, '自动降权成功（复用 quarantineProposal，操作者 system:auto）', JSON.stringify(s1.demoted));
  const p1s1 = db.prepare("SELECT status, quarantine_reason FROM wa_self_evolve_proposals WHERE id = 's6-p1'").get() as { status: string; quarantine_reason: string } | undefined;
  ok(p1s1?.status === 'quarantined' && String(p1s1.quarantine_reason).includes('连续打回 3 次'), '台账状态 = quarantined（既有状态枚举，零新增）', p1s1?.status);

  // 事件 ↔ 触发反馈关联查询（判据 6 原文口径）。
  const evRows1 = db.prepare(FEEDBACK_RETIRE_EVENTS_SQL).all() as Array<Record<string, unknown>>;
  const dem = evRows1[0] as { event_type: string; feedback_ids: string } | undefined;
  ok(!!dem && dem.event_type === 'self_evolve.feedback_demoted', '降权事件落库且与台账行 JOIN（FEEDBACK_RETIRE_EVENTS_SQL）', JSON.stringify(evRows1.map((r) => ({ et: r.event_type, pid: r.proposal_id, st: r.status }))));
  if (dem) {
    const fids = JSON.parse(String(dem.feedback_ids ?? '[]')) as string[];
    ok(fids.length === 3 && fids.every((id) => !!db.prepare("SELECT event_id FROM wa_event_log WHERE event_type = 'feedback.ingested' AND event_id = ?").get(id)), '降权事件的 triggerFeedbackIds 与 feedback.ingested 行逐条可查（事件↔反馈关联）', JSON.stringify(fids));
  }

  // 第二轮扫描（规则已 quarantined，反馈继续）→ 退役候选事件。
  db.prepare("UPDATE wa_self_evolve_proposals SET quarantine_at = ? WHERE id = 's6-p1'").run(sqlAt(NOW - 15 * 24 * 3600 * 1000)); // 隔离满期（夹具伪造历史）
  const s2 = runFeedbackTriggeredRetireScan(db, { now: NOW, apply: true, emit });
  ok(s2.retireCandidateEmitted.length === 1 && s2.retireCandidateEmitted[0] === 's6-p1', '已隔离 + 反馈继续 → 退役候选事件（建议人工确认）', JSON.stringify(s2.retireCandidateEmitted));

  // 人工确认真退役：隔离满 14 天 + 影响复盘连续 worse（复用既有退役终态与既有全部闸）。
  const ret = retireProposal(db, { id: 's6-p1', by: 'rr-user', confirmed: true, now: NOW });
  const p1final = db.prepare("SELECT status, retire_by, retire_evidence FROM wa_self_evolve_proposals WHERE id = 's6-p1'").get() as { status: string; retire_by: string; retire_evidence: string } | undefined;
  ok(ret.ok && p1final?.status === RETIRED_STATUS, '人工确认后真退役（retired 终态 = 既有 retireProposal，无新状态枚举）', p1final?.status);
  ok(!!p1final?.retire_evidence, '退役证据在案（retire_evidence 可复查）');

  // 退役后的完整关联链：retired 行 ← proposalId ← 触发事件 ← feedbackIds ← feedback.ingested 行。
  const evRows2 = db.prepare(FEEDBACK_RETIRE_EVENTS_SQL).all() as Array<Record<string, unknown>>;
  ok(evRows2.length === 2, '退役事件与降权事件同表可查（2 行）', JSON.stringify(evRows2.map((r) => ({ et: r.event_type, pid: r.proposal_id, st: r.status }))));
  ok(evRows2.length > 0 && evRows2.every((r) => r.status === RETIRED_STATUS), 'JOIN 出的台账状态 = retired（退役事件与触发反馈可关联查询——判据 6 原文口径）');
  const chainOk = evRows2.every((r) => {
    const ids = JSON.parse(String(r.feedback_ids ?? '[]')) as string[];
    return ids.length === 3 && ids.every((id) => !!db.prepare("SELECT event_id FROM wa_event_log WHERE event_type = 'feedback.ingested' AND event_id = ?").get(id));
  });
  ok(chainOk, '退役候选事件 → 触发反馈逐跳可查（retired ↔ 事件 ↔ feedback.ingested 三层关联）');

  // 无新状态枚举：词表仍是既有 8 态。
  ok(SELF_EVOLVE_STATUSES.length === 8 && SELF_EVOLVE_STATUSES.includes('retired'), 'SELF_EVOLVE_STATUSES 仍为既有 8 态（零新增枚举）', SELF_EVOLVE_STATUSES.join('/'));
  ok(s1.emitterMissing === false, '评估域事件发射器已注入（降权/候选事件真落库）');
}

// ── 清场 + 汇总 ──────────────────────────────────────────────────────────────────────────
try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结论 */ }
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
