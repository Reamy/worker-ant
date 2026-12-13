/**
 * rr_zx_20261208_5_s2 —— 里程碑 S2「注入 ROI 从影子到生效」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261208_5.md` §5 S2（S2-1 三档读取 / S2-2 护栏常量+纯判据 /
 *   S2-3 降回落账 / S2-4 事件留痕 / S2-5 对账第三态 / S2-6 本脚本）。
 *
 * 纪律（承 rr_zx_20261208_5_s1 / rr_zx_20261120_1）：
 *   · **能 import 真实现就不猜文本**：三档映射、判据、夹逼、装配一跳全部跑真函数；
 *   · 只有"一处真源""单一定义"这类跨文件结构事实才读源码文本；
 *   · **零网络、零 LLM**：不调模型、不发请求；库表用生产 `initDatabase` 建（夹具按生产顺序）；
 *   · **影子/off 逐字节**：断言不是"差不多"——直接与 `applyContextBudget` 的返回对象整串比对，
 *     并检查降回之外的新路径**没往老账里加字段**。
 *
 * 守八件事：
 *   C1 三档读取：缺省/'0'/'false' → shadow、'1'/'on'/'true' → on、'off' → off；兼容壳与之同值
 *   C2 `off` 档：不算不裁 —— 预算与 `applyContextBudget` **逐字节相同**，账上如实写 mode='off'
 *   C3 `shadow` 档（＝改造前缺省）：不裁 + **账只老三格**（与改造前逐字节同形）
 *   C4 `on` 档：真裁，且单源单次裁剪**触顶 25%**（2000 字符只砍 500，不是一次砍到 400）
 *   C5 无引擎分 ⇒ **自动降回**：本单不裁、账上 guard、事件 `roi.budget_degraded`、档位落盘 shadow，
 *      下一单不再翻回 on（硬切换，不留模糊态）
 *   C6 `shouldDegrade` 纯判据：判据 a / 判据 b 各正负样本 + 样本不足不判 + 边界（正好 60 不算低）
 *   C7 对账三态可分辨：影子未生效 / 生效 / 已自动降回（+ off 单列，不冒充"样本不足"）
 *   C8 一处真源：判据读 S1 的 `quality-recompute`、阈值取 `QUALITY_BANDS.mid`、常量只在 `ROI_GUARD` 写一次
 */
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { applyContextBudget } from '../apps/worker-ant-desktop/src/main/core/context-budget.js';
import {
  ROI_GUARD,
  ROI_MAX_TRIM_RATIO,
  ROI_DEGRADE_STREAK,
  ROI_MIN_ENGINE_COVERAGE,
  ROI_BUDGET_KEY,
  roiBudgetModeOf,
  readRoiBudgetMode,
  readRoiBudgetSwitch,
  shouldDegrade,
  clampRoiCaps,
  readRoiGuardSamples,
  computeRoiBudget,
  roiBudgetCheckLine,
  roiCapsProposal,
  applyRoiAwareBudget,
  type RoiGuardSample,
} from '../apps/worker-ant-desktop/src/main/core/context-roi.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261208-5-s2-'));
let dbSeq = 0;
/** 生产同款建库（表结构走 initDatabase，不手抄 DDL）。 */
function mkdb(): Database.Database {
  const db = initDatabase(path.join(tmpRoot, `db-${++dbSeq}`));
  db.prepare("INSERT INTO wa_projects (id, name, working_dir) VALUES ('p','P',?)").run(tmpRoot);
  return db;
}
/** 档位落库（模拟用户设置）。 */
function setMode(db: Database.Database, value: string): void {
  db.prepare(
    "INSERT INTO wa_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(ROI_BUDGET_KEY, value);
}
function settingValue(db: Database.Database): string | null {
  const row = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(ROI_BUDGET_KEY) as
    | { value?: string }
    | undefined;
  return row?.value ?? null;
}
/**
 * ROI 账夹具（与 rr_zx_20261120_1 G1 同形）：基线 20 完成 / 5 失败 = 0.8；
 * knowledge 12 完成 / 8 失败 = 0.6（负 lift ⇒ 提案把上限压到 floor 10%）；memory 0.9（正 lift，不动）。
 */
function seedRoi(db: Database.Database): void {
  const insTask = db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, created_at, updated_at) VALUES (?, 'p', ?, ?, datetime('now'), datetime('now'))");
  const insInj = db.prepare("INSERT INTO wa_context_injections (id, task_id, source, ref_id, chars, est_tokens, outcome) VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < 25; i++) insTask.run(`base-${i}`, 't', i < 20 ? 'completed' : 'failed');
  for (let i = 0; i < 20; i++) {
    insTask.run(`k-${i}`, '知识任务', i < 12 ? 'completed' : 'failed');
    insInj.run(crypto.randomUUID(), `k-${i}`, 'knowledge', 'sec', 100, 25, i < 12 ? 'completed' : 'failed');
  }
  for (let i = 0; i < 20; i++) {
    insTask.run(`m-${i}`, '记忆任务', i < 18 ? 'completed' : 'failed');
    insInj.run(crypto.randomUUID(), `m-${i}`, 'memory', 'mem', 80, 20, i < 18 ? 'completed' : 'failed');
  }
}
/** 给某单补一条"引擎复算分"事件（`task.completed` 的 payload.quality，S1-1 落点清单的载体）。 */
function seedEngineScore(db: Database.Database, taskId: string, score: number): void {
  db.prepare(
    `INSERT INTO wa_event_log (event_id, event_type, aggregate_type, aggregate_id, aggregate_version, payload, metadata, occurred_at, created_at)
     VALUES (?, 'task.completed', 'task', ?, 0, ?, '{}', datetime('now'), datetime('now'))`,
  ).run(crypto.randomUUID(), taskId, JSON.stringify({ taskId, quality: { score, via: 'run_close' } }));
}
/** 给某单补自评账（`completion_quality` 单槽）。 */
function seedSelfScore(db: Database.Database, taskId: string, score: number): void {
  db.prepare("UPDATE wa_tasks SET context_json = json_set(context_json, '$.completion_quality', json(?)) WHERE id = ?").run(
    JSON.stringify({ score, via: 'finalize_task' }),
    taskId,
  );
}
/** 让"最近三单"可预测：把指定三单的 updated_at 抬到最前（其余保持更早）。 */
function markRecent(db: Database.Database, ids: string[]): void {
  db.prepare("UPDATE wa_tasks SET updated_at = datetime('now','+1 hour') WHERE status = 'completed'").run();
  const set = new Set(ids);
  const rows = db.prepare("SELECT id FROM wa_tasks WHERE status = 'completed'").all() as Array<{ id: string }>;
  for (const r of rows) {
    if (!set.has(r.id)) db.prepare("UPDATE wa_tasks SET updated_at = datetime('now','-1 hour') WHERE id = ?").run(r.id);
  }
}
const ledgerOf = (db: Database.Database, taskId: string): Record<string, unknown> | null => {
  const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get(taskId) as
    | { context_json?: string | null }
    | undefined;
  const ctx = JSON.parse(String(row?.context_json ?? '{}')) as { roi_budget?: Record<string, unknown> };
  return ctx.roi_budget ?? null;
};

// ── C1 三档读取 ─────────────────────────────────────────────────────────────
console.log('C1 三档读取 + 护栏常量 + 兼容壳');
{
  eq([ROI_GUARD.MAX_TRIM_RATIO, ROI_GUARD.DEGRADE_STREAK, ROI_GUARD.MIN_ENGINE_COVERAGE], [0.25, 3, 0.5], 'C1 三道护栏常量取值');
  eq([ROI_MAX_TRIM_RATIO, ROI_DEGRADE_STREAK, ROI_MIN_ENGINE_COVERAGE], [0.25, 3, 0.5], 'C1 三个具名别名同值同源');
  eq(roiBudgetModeOf(undefined), 'shadow', 'C1 缺省 → shadow（与改造前语义等价）');
  eq(roiBudgetModeOf('0'), 'shadow', "C1 '0' → shadow（与缺省同一分支）");
  eq(roiBudgetModeOf('false'), 'shadow', "C1 'false'（G3 迁移后的关写法）→ shadow");
  eq(roiBudgetModeOf('1'), 'on', "C1 '1' → on");
  eq(roiBudgetModeOf('true'), 'on', "C1 'true'（G3 迁移后的开写法）→ on");
  eq(roiBudgetModeOf('on'), 'on', "C1 'on' → on");
  eq(roiBudgetModeOf('off'), 'off', "C1 'off' → off（唯一\"不算\"的写法）");
  eq(roiBudgetModeOf('shadow'), 'shadow', "C1 'shadow'（降回落盘的写法）→ shadow");
  eq(roiBudgetModeOf('maybe'), 'shadow', 'C1 脏值 → shadow（不因脏值变敢开）');

  const db = mkdb();
  eq(readRoiBudgetMode(db), 'shadow', 'C1 库里没这行 → shadow');
  eq(readRoiBudgetSwitch(db), false, 'C1 兼容壳：缺省不裁');
  setMode(db, '1');
  eq([readRoiBudgetMode(db), readRoiBudgetSwitch(db)], ['on', true], "C1 '1' → on 且兼容壳同值");
  setMode(db, '0');
  eq([readRoiBudgetMode(db), readRoiBudgetSwitch(db)], ['shadow', false], "C1 '0' → shadow 且兼容壳不裁");
  setMode(db, 'off');
  eq([readRoiBudgetMode(db), readRoiBudgetSwitch(db)], ['off', false], "C1 'off' → off 且兼容壳不裁");
  setMode(db, 'maybe');
  eq(readRoiBudgetSwitch(db), false, 'C1 脏值 → 兼容壳按关（zx_20261120_1 H3 口径）');
  db.close();
}

// ── C2 off 档：不算不裁 ─────────────────────────────────────────────────────
console.log('C2 off 档：不算不裁（逐字节）');
{
  const db = mkdb();
  setMode(db, 'off');
  seedRoi(db);
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, status) VALUES ('off-1','p','off 单','running')").run();
  const chars = { knowledge: 2000, memory: 1000, history: 1000, user: 500, system: 500, tools: 500 };
  const direct = applyContextBudget({ chars, budgetTokens: 1000 });
  const got = computeRoiBudget(db, { taskId: 'off-1', projectId: 'p', chars, budgetTokens: 1000 });
  eq(got.mode, 'off', 'C2 档位 = off');
  eq(got.applied, false, 'C2 不裁');
  eq(got.budget, direct, 'C2 off 预算与 applyContextBudget 逐字节相同');
  const rec = ledgerOf(db, 'off-1')!;
  eq(rec.mode, 'off', 'C2 账上如实写 mode=off（不冒充样本不足）');
  ok(ledgerOf(db, 'off-1') !== null && String(roiBudgetCheckLine(db, 'off-1')).includes('off'), 'C2 收口账单列 off', String(roiBudgetCheckLine(db, 'off-1')));
  db.close();
}

// ── C3 shadow 档：与改造前逐字节（含账形状） ─────────────────────────────────
console.log('C3 shadow 档：不裁 + 老账形状不变');
{
  for (const [label, value] of [['缺省', null], ["'0'", '0'], ["'false'", 'false']] as Array<[string, string | null]>) {
    const db = mkdb();
    if (value !== null) setMode(db, value);
    seedRoi(db);
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status) VALUES ('sh-1','p','影子单','running')").run();
    const chars = { knowledge: 2000, memory: 1000, history: 1000, user: 500, system: 500, tools: 500 };
    const direct = applyContextBudget({ chars, budgetTokens: 1000 });
    const got = computeRoiBudget(db, { taskId: 'sh-1', projectId: 'p', chars, budgetTokens: 1000 });
    eq([got.mode, got.applied], ['shadow', false], `C3 ${label} → shadow / 不裁`);
    eq(got.budget, direct, `C3 ${label} 预算逐字节相同`);
    const rec = ledgerOf(db, 'sh-1')!;
    eq(Object.keys(rec).sort(), ['applied', 'at', 'proposal'], `C3 ${label} 账只老三格（未加字段）`);
    ok(
      (rec.proposal as { unchanged?: boolean }).unchanged === false,
      `C3 ${label} 影子期照算出可执行建议（只是不裁）`,
      JSON.stringify((rec.proposal as { caps?: unknown }).caps),
    );
    db.close();
  }
}

// ── C4 on 档：真裁 + 触顶 25% ────────────────────────────────────────────────
console.log('C4 on 档：真裁 + 单源单次最多砍 25%');
{
  const db = mkdb();
  setMode(db, '1');
  seedRoi(db);
  // 让最近三单都带"引擎分 90 / 自评 95"——尺够好 ⇒ 判据不命中 ⇒ 本单该真裁。
  const recent = ['k-0', 'k-1', 'm-0'];
  for (const id of recent) {
    seedSelfScore(db, id, 95);
    seedEngineScore(db, id, 90);
  }
  markRecent(db, recent);
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, status) VALUES ('on-1','p','开单','running')").run();

  const chars = { knowledge: 2000, memory: 1000, history: 1000, user: 500, system: 500, tools: 500 };
  // 预算给足（2000 token = 8000 字符 > 七源合计 5500 字符）：基线本身不裁，
  // 这样 khowledge 上出现的裁剪**只可能**来自 ROI，25% 夹逼才量得准。
  const budgetTokens = 2000;
  const direct = applyContextBudget({ chars, budgetTokens });
  eq(direct.trimmedChars.knowledge, 0, 'C4 基线自检：无 ROI 时 knowledge 不裁（夹具干净）');

  const got = computeRoiBudget(db, { taskId: 'on-1', projectId: 'p', chars, budgetTokens });
  eq([got.mode, got.applied], ['on', true], 'C4 on 档真裁');
  const trimmed = got.budget.trimmedChars.knowledge;
  // 提案上限 = round(2000×10%) = 200 token = 800 字符；但单次最多砍 25% ⇒ 只能砍 2000×25% = 500 字符
  eq(trimmed, 500, 'C4 单源单次触顶 25%（2000 → 1500 字符，砍 500）');
  ok(trimmed <= Math.floor(2000 * ROI_MAX_TRIM_RATIO), 'C4 裁剪不超过 ROI_MAX_TRIM_RATIO', String(trimmed));
  // 反证：不夹逼时（原始提案：knowledge 上限 200 token = 800 字符）会砍 1200 字符——
  //   夹逼确实是"防一次砍到底"的那道闸，不是摆设。
  const rawProposal = {
    caps: { knowledge: 200 } as Partial<Record<'knowledge' | 'memory', number>>,
    rationale: ['knowledge：负 lift'],
    unchanged: false,
    reason: 'x',
    rows: [],
    baseline: 0.8,
    samples: 65,
  };
  const unclamped = applyRoiAwareBudget({ chars, budgetTokens, proposal: rawProposal, apply: true });
  eq(unclamped.budget.trimmedChars.knowledge, 1200, 'C4 反证：不夹逼会砍 1200 字符');
  ok(trimmed < unclamped.budget.trimmedChars.knowledge, 'C4 夹逼后的裁剪量严格小于不夹逼', `${trimmed} / ${unclamped.budget.trimmedChars.knowledge}`);
  eq(got.budget.trimmedChars.memory, direct.trimmedChars.memory, 'C4 正 lift 源（memory）不动');
  const rec = ledgerOf(db, 'on-1')!;
  eq([rec.mode, rec.applied], ['on', true], 'C4 账上记 mode=on / applied=true');
  eq(rec.guard, undefined, 'C4 未降回 ⇒ 无 guard 字段');

  // 夹逼纯函数直喂：上限极低也不许一次砍到底
  const clamped = clampRoiCaps({ knowledge: 2000 }, { knowledge: 1 });
  eq(clamped.knowledge, 375, 'C4 clampRoiCaps：2000 字符最多砍到 1500 = 375 token');
  eq(clampRoiCaps({ knowledge: 300 }, { knowledge: 100 }).knowledge, undefined, 'C4 上限已高于现状 ⇒ 不夹逼（也就不裁）');
  db.close();
}

// ── C5 无引擎分 ⇒ 自动降回 ──────────────────────────────────────────────────
console.log('C5 无引擎分：自动降回 shadow（硬切换 + 留痕 + 事件）');
{
  const db = mkdb();
  setMode(db, '1');
  seedRoi(db);
  // 最近三单**都没有**引擎复算事件 ⇒ 判据 b（没有尺就不许省）命中
  const recent = ['k-2', 'k-3', 'm-1'];
  for (const id of recent) seedSelfScore(db, id, 95);
  markRecent(db, recent);

  // 判据本身先直跑一遍（读真库样本）
  const samples = readRoiGuardSamples(db, { projectId: 'p', excludeTaskId: 'deg-1' });
  eq(samples.length, 3, 'C5 窗口取到近 3 单');
  ok(samples.every((s) => s.engine === null), 'C5 三单都无引擎分（不补 0）', JSON.stringify(samples.map((s) => s.engine)));
  const verdict = shouldDegrade(samples);
  eq([verdict.degrade, verdict.samples, verdict.noEngineCount], [true, 3, 3], 'C5 判据 b 命中 ⇒ degrade');

  db.prepare("INSERT INTO wa_tasks (id, project_id, title, status) VALUES ('deg-1','p','降回单','running')").run();
  const chars = { knowledge: 2000, memory: 1000, history: 1000, user: 500, system: 500, tools: 500 };
  const baseline = applyContextBudget({ chars, budgetTokens: 1000 });
  const got = computeRoiBudget(db, { taskId: 'deg-1', projectId: 'p', chars, budgetTokens: 1000 });
  eq([got.mode, got.applied], ['shadow', false], 'C5 本单即按 shadow 走（不留再观察一轮）');
  eq(got.budget, baseline, 'C5 降回这一单不裁（预算逐字节回基线）');

  const rec = ledgerOf(db, 'deg-1')! as { guard?: { degraded?: boolean; hits?: number; samples?: number; reason?: string; fromMode?: string; toMode?: string; taskIds?: string[] } };
  eq(rec.guard?.degraded, true, 'C5 账上 guard.degraded=true');
  eq([rec.guard?.fromMode, rec.guard?.toMode], ['on', 'shadow'], 'C5 账上记清 on→shadow');
  eq(rec.guard?.samples, 3, 'C5 guard.samples=3');
  ok(!!rec.guard?.reason && rec.guard.reason.includes('无引擎复算分'), 'C5 guard.reason 说清判据 b', rec.guard?.reason ?? '');
  ok((rec.guard?.taskIds ?? []).length === 3, 'C5 guard 带样本 taskId（可回溯 S1 双栏）');

  const ev = db.prepare("SELECT payload FROM wa_event_log WHERE event_type = 'roi.budget_degraded' AND aggregate_id = 'deg-1'").all() as Array<{ payload?: string }>;
  eq(ev.length, 1, 'C5 事件 roi.budget_degraded 落一条');
  const payload = JSON.parse(String(ev[0]?.payload ?? '{}')) as { reason?: string; samples?: number; fromMode?: string; toMode?: string };
  ok(!!payload.reason && payload.samples === 3 && payload.fromMode === 'on' && payload.toMode === 'shadow', 'C5 事件 payload 自带 reason/samples（不必回读 context_json）', JSON.stringify(payload).slice(0, 120));
  eq(settingValue(db), 'shadow', 'C5 档位落盘 shadow（下一单不再翻回 on）');
  eq(readRoiBudgetMode(db), 'shadow', 'C5 读回档位 = shadow');

  // 下一单：档位已是 shadow ⇒ 不裁、不再发事件、不再写 guard（硬切换，不是"每次重判"）
  db.prepare("INSERT INTO wa_tasks (id, project_id, title, status) VALUES ('after-1','p','降回后','running')").run();
  const next = computeRoiBudget(db, { taskId: 'after-1', projectId: 'p', chars, budgetTokens: 1000 });
  eq([next.mode, next.applied], ['shadow', false], 'C5 降回后一单仍是 shadow / 不裁');
  eq(next.budget, baseline, 'C5 降回后一单预算回基线');
  eq((ledgerOf(db, 'after-1') as { guard?: unknown }).guard, undefined, 'C5 降回后不再写 guard');
  eq(
    (db.prepare("SELECT COUNT(*) AS c FROM wa_event_log WHERE event_type = 'roi.budget_degraded'").get() as { c: number }).c,
    1,
    'C5 降回事件只发一次（不重复刷）',
  );
  db.close();
}

// ── C6 shouldDegrade 纯判据：判据 a / b 正负 + 样本不足 + 边界 ────────────────
console.log('C6 shouldDegrade 纯判据');
{
  const S = (engine: number | null, verdict: string, taskId: string): RoiGuardSample => ({ taskId, engine, verdict, self: 95 });
  // 判据 a 正：3 单里 2 单低于 60
  const aHit = shouldDegrade([S(40, 'engine_lower', 'a1'), S(55, 'engine_lower', 'a2'), S(90, 'engine_higher', 'a3')]);
  eq([aHit.degrade, aHit.hit, aHit.lowCount, aHit.samples], [true, true, 2, 3], 'C6 判据 a 正样本 ⇒ 降回');
  ok(aHit.reason.includes('低于 60'), 'C6 判据 a 原因含阈值 60', aHit.reason);
  // 判据 a 负：3 单都够好
  const aMiss = shouldDegrade([S(90, 'engine_lower', 'b1'), S(85, 'engine_lower', 'b2'), S(95, 'engine_lower', 'b3')]);
  eq([aMiss.degrade, aMiss.hit], [false, false], 'C6 判据 a 负样本 ⇒ 不降回');
  // 判据 b 正：3 单全无引擎分（没有尺就不许省）
  const bHit = shouldDegrade([S(null, 'no_engine', 'c1'), S(null, 'no_engine', 'c2'), S(null, 'no_engine', 'c3')]);
  eq([bHit.degrade, bHit.noEngineCount], [true, 3], 'C6 判据 b 正样本 ⇒ 降回');
  // 判据 b 负：缺席 1/3（0.33）不超过 0.5，且低于 60 只有 1 单
  const bMiss = shouldDegrade([S(50, 'engine_lower', 'd1'), S(null, 'no_engine', 'd2'), S(90, 'engine_higher', 'd3')]);
  eq([bMiss.degrade, bMiss.lowCount, bMiss.noEngineCount], [false, 1, 1], 'C6 判据 b 负样本 ⇒ 不降回');
  // 样本不足：只有 2 单，哪怕两单都差也不判
  const few = shouldDegrade([S(30, 'engine_lower', 'e1'), S(20, 'engine_lower', 'e2')]);
  eq([few.degrade, few.hit, few.samples], [false, false, 2], 'C6 样本不足（2/3）⇒ 不降回');
  ok(few.reason.includes('样本不足'), 'C6 样本不足原因如实写 N/3', few.reason);
  // 边界：正好 60 不算"低于 60"
  const edge = shouldDegrade([S(60, 'engine_lower', 'f1'), S(60, 'engine_lower', 'f2'), S(null, 'no_engine', 'f3')]);
  eq([edge.degrade, edge.lowCount], [false, 0], 'C6 边界：engine=60 不算低（严格小于）');
  // 判据 a 的多数线：1 低 2 高 ⇒ 不降
  eq(shouldDegrade([S(30, 'engine_lower', 'g1'), S(80, 'engine_lower', 'g2'), S(85, 'engine_lower', 'g3')]).degrade, false, 'C6 仅 1 单低 ⇒ 不降（多数线 ≥2）');
}

// ── C7 对账三态可分辨 ───────────────────────────────────────────────────────
console.log('C7 对账三态（影子未生效 / 生效 / 已自动降回）');
{
  const db = mkdb();
  const put = (id: string, rec: unknown) => {
    db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, context_json) VALUES (?, 'p', '账', 'pending', ?)").run(id, JSON.stringify({ roi_budget: rec }));
  };
  const proposal = { caps: { knowledge: 100 }, rationale: ['x'], unchanged: false, reason: 'r', rows: [], baseline: 0.8, samples: 65 };
  put('t-none-ish', null);
  eq(roiBudgetCheckLine(db, 't-none-ish'), null, 'C7 无记录不出行（不编"未生效"）');
  put('t-shadow', { applied: false, proposal, at: 'now' });
  put('t-live', { applied: true, mode: 'on', proposal, at: 'now' });
  put('t-degraded', {
    applied: false, mode: 'shadow', proposal, at: 'now',
    guard: { degraded: true, at: 'now', reason: '近 3 单中 3 单无引擎复算分（占比 >0.5）', samples: 3, hits: 3, lowCount: 0, noEngineCount: 3, fromMode: 'on', toMode: 'shadow', taskIds: ['a', 'b', 'c'] },
  });
  const shadowLine = String(roiBudgetCheckLine(db, 't-shadow'));
  const liveLine = String(roiBudgetCheckLine(db, 't-live'));
  const degLine = String(roiBudgetCheckLine(db, 't-degraded'));
  ok(shadowLine.includes('影子') && shadowLine.includes('未生效'), 'C7 第一态：影子未生效', shadowLine);
  ok(liveLine.includes('上下文按效预算') && !liveLine.includes('未生效'), 'C7 第二态：已生效', liveLine);
  ok(degLine.includes('已自动降回影子') && degLine.includes('第 3 次命中') && degLine.includes('样本 3'), 'C7 第三态：已自动降回（含命中次数与样本）', degLine);
  ok(shadowLine !== degLine && liveLine !== degLine, 'C7 三态文案互不相同（可分辨）');
  db.close();
}

// ── C8 一处真源（源码结构事实） ─────────────────────────────────────────────
console.log('C8 一处真源：读 S1 / 阈值取 quality-gate / 常量只写一次');
{
  const roiSrc = read(`${A}/src/main/core/context-roi.ts`);
  const sbSrc = read(`${A}/src/main/core/settings-bool.ts`);
  ok(roiSrc.includes("from './quality-recompute.js'"), 'C8 判据读 S1 的 quality-recompute（S2 依赖 S1 的硬证据）');
  ok(roiSrc.includes('deriveQualityPair('), 'C8 用 S1 的唯一派生点取 pair（不自算差值/判读）');
  ok(roiSrc.includes('QUALITY_BANDS.mid') && !/const\s+\w*MID\w*\s*=\s*60/.test(roiSrc), 'C8 阈值取 QUALITY_BANDS.mid（不重写 60）');
  eq(roiSrc.split('export function shouldDegrade(').length - 1, 1, 'C8 shouldDegrade 只定义一次');
  eq(roiSrc.split('export const ROI_GUARD').length - 1, 1, 'C8 ROI_GUARD 只定义一处');
  const aliasBlock = roiSrc.slice(roiSrc.indexOf('export const ROI_MAX_TRIM_RATIO'), roiSrc.indexOf('export const ROI_MIN_ENGINE_COVERAGE') + 200);
  ok(/ROI_MAX_TRIM_RATIO = ROI_GUARD\.MAX_TRIM_RATIO/.test(aliasBlock) && /ROI_DEGRADE_STREAK = ROI_GUARD\.DEGRADE_STREAK/.test(aliasBlock), 'C8 别名读同一格（数值不写两遍）');
  ok(roiSrc.includes('budget_degraded'), 'C8 降回进事件流（roi.budget_degraded）');
  ok(sbSrc.includes('export function readSettingRaw') && sbSrc.includes("'context.roi_budget'"), 'C8 settings 读取仍在 settings-bool 一处（含原始串读口）');
  ok(!/INSERT INTO wa_roi|CREATE TABLE IF NOT EXISTS wa_roi/.test(roiSrc), 'C8 不新建表（复用 context_json.roi_budget 槽）');
}

console.log(`\n结果：pass=${pass} fail=${fail}`);
if (fail > 0) process.exitCode = 1;
