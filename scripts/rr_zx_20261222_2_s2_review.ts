/**
 * zx_20261222_2 S2 受控回归（二）—— **生效后到期复盘排程**（方案 §S2 验收判据 2）。
 *
 * 覆盖（真源直引，固定 nowMs = 2026-01-15T08:00:00Z，**与真实墙钟不同日**以证注入生效）：
 *   A 纯函数：`hasImpactReview` / `dueForImpactReview` / `isNegativeImpactVerdict` /
 *     `formatImpactReviewSegment` / `selectImpactReviewCandidates`（正 · 反 · 边界）；
 *   B `runImpactReviewRound`：
 *     正 ⇒ applied 满 7 天且无复盘记录 ⇒ 追加 `apply_result` 段 `[复盘 <ISO>] …`（既有前缀逐字节保留）
 *        + 负向（`worse` / `flat`）emit `self_evolve.impact_demote_candidate`；
 *     反 ⇒ 未到期（<7 天）/ 已复盘 / 非 applied（quarantined）/ 时间不可解析 ⇒ **不动**；
 *     正 ⇒ `better` 写段但**不** emit（不是负向）；
 *     再跑 ⇒ 已有复盘段 ⇒ 不动、不再 emit；
 *     发射器未注入 ⇒ 段照写、`emitted=false` + `emitterMissing=true`（如实上告，不假装留过痕）；
 *   C 静态：`jobs/index.ts` 注册 `self-evolve-impact-review` 且有 `_running` 重入闸；
 *     event-bus 同时加 union 与聚合映射；index.ts 装配 `setImpactReviewEmitter`；
 *     `self-evolve-impact.ts` 仍零写库（不改只读模块）。
 *
 * 纪律：固定 nowMs 注入，rr 不依赖墙钟；断言文案不含失败字形；零网络 / 零 electron。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureSelfEvolveTable } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import {
  IMPACT_REVIEW_AFTER_DAYS,
  setImpactReviewEmitter,
  hasImpactReview,
  dueForImpactReview,
  isNegativeImpactVerdict,
  formatImpactReviewSegment,
  selectImpactReviewCandidates,
  runImpactReviewRound,
  type ImpactReviewRow,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve-impact-review.js';
import type { ImpactReport } from '../apps/worker-ant-desktop/src/main/core/self-evolve-impact.js';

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

const root = path.join(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
// 固定「现在」：与真实墙钟（2026-12-22）不同日 —— 段里若出现这个时刻即证 nowMs 是注入的。
const NOW = Date.parse('2026-01-15T08:00:00Z');
const NOW_ISO = new Date(NOW).toISOString();
const DAY = 86_400_000;
const utc = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  ensureSelfEvolveTable(db as never);
  db.exec('CREATE TABLE wa_task_runtime_evidence (id TEXT PRIMARY KEY, task_id TEXT, tool TEXT, ok INTEGER, deny_reason TEXT, created_at TEXT)');
  return db;
}

function insRule(
  db: DatabaseSync,
  input: { id: string; denyKind?: string; decidedMs?: number | null; status?: string; applyResult?: string | null; createdAtMs?: number },
): void {
  const payload = input.denyKind ? { denyKind: input.denyKind, windowDays: 30, evidenceCount: 5 } : {};
  db.prepare(
    'INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, source, note, created_at, decided_at, apply_result) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run(
    input.id, 'rule', `self_rules.${input.id}`, JSON.stringify(payload), input.status ?? 'applied', 'rr', '',
    utc(input.createdAtMs ?? NOW - 40 * DAY),
    input.decidedMs == null ? null : utc(input.decidedMs),
    input.applyResult ?? null,
  );
}

function seedDenials(db: DatabaseSync, denyKind: string, count: number, atMs: number): void {
  const at = utc(atMs);
  for (let i = 0; i < count; i++) {
    db.prepare(
      'INSERT INTO wa_task_runtime_evidence (id, task_id, tool, ok, deny_reason, created_at) VALUES (?,?,?,0,?,?)',
    ).run(`ev-${denyKind}-${atMs}-${i}`, 't', 'shell', `deny_kind=${denyKind}; 样本`, at);
  }
}

function getRow(db: DatabaseSync, id: string): { status: string; apply_result: string | null } {
  return db.prepare('SELECT status, apply_result FROM wa_self_evolve_proposals WHERE id = ?').get(id) as never;
}

interface SeenEvent { type: string; data: Record<string, unknown>; }

function main(): void {
  console.log('zx_20261222_2 S2 · 生效后到期复盘排程（固定 nowMs 注入）');
  setImpactReviewEmitter(null); // 先清零模块级发射器，测试互不影响

  // ==================== A：纯函数 ====================
  console.log('\n【A】纯函数（选条 · 负向判据 · 段格式）');
  {
    eq(IMPACT_REVIEW_AFTER_DAYS, 7, 'A-0 到期观察窗常量 = 7 天');

    ok(hasImpactReview('既有 · [复盘 2026-01-10T00:00:00.000Z] worse：x'), 'A-1 已含复盘段 ⇒ true');
    ok(!hasImpactReview('既有留痕'), 'A-2 无复盘段 ⇒ false');
    ok(!hasImpactReview(null), 'A-3 null ⇒ false（不抛）');

    const row = (over: Partial<ImpactReviewRow>): ImpactReviewRow => ({
      id: 'x', kind: 'rule', target: 'self_rules.x', status: 'applied',
      decided_at: utc(NOW - 8 * DAY), payload_json: '{"denyKind":"k"}', apply_result: null, ...over,
    });
    eq(dueForImpactReview(row({}), NOW), true, 'A-4 正：applied 且满 7 天且无复盘段 ⇒ 到期');
    eq(dueForImpactReview(row({ decided_at: utc(NOW - 6 * DAY) }), NOW), false, 'A-5 反：未满 7 天 ⇒ 不到期');
    eq(dueForImpactReview(row({ decided_at: utc(NOW - 7 * DAY) }), NOW), true, 'A-6 边界：恰满 7 天 ⇒ 到期');
    eq(dueForImpactReview(row({ apply_result: '[复盘 2026-01-10T00:00:00.000Z] worse：x' }), NOW), false, 'A-7 反：已复盘 ⇒ 不再到期');
    eq(dueForImpactReview(row({ status: 'unverified' }), NOW), true, 'A-8b 正：unverified（已生效未验证）同样到期复盘（zx_20261222_3 B4 / M-16）');
    eq(dueForImpactReview(row({ status: 'quarantined' }), NOW), false, 'A-8 反：非 applied/unverified ⇒ 不选');
    eq(dueForImpactReview(row({ status: 'pending' }), NOW), false, 'A-9 反：pending ⇒ 不选');
    eq(dueForImpactReview(row({ decided_at: null }), NOW), false, 'A-10 反：时间不可解析 ⇒ 不选（不编已满 7 天）');
    eq(dueForImpactReview(row({ decided_at: 'not-a-time' }), NOW), false, 'A-11 反：坏时间串 ⇒ 不选');

    eq(isNegativeImpactVerdict('worse'), true, 'A-12 负向：worse ⇒ true（回升）');
    eq(isNegativeImpactVerdict('flat'), true, 'A-13 负向：flat ⇒ true（未降）');
    eq(isNegativeImpactVerdict('better'), false, 'A-14 better ⇒ 非负向');
    eq(isNegativeImpactVerdict('insufficient'), false, 'A-15 insufficient（不知道）⇒ 不冒充负向');

    const report: ImpactReport = {
      kind: 'rule', target: 'self_rules.k', signalKey: 'k', source: null, metric: 'deny', metricLabel: '同类拒绝',
      windowDays: 30, before: 3, beforePerDay: 0.1, after: 6, afterPerDay: 0.6, daysSince: 10, verdict: 'worse',
    };
    const seg = formatImpactReviewSegment(report, NOW_ISO);
    ok(seg.startsWith(`[复盘 ${NOW_ISO}] worse：`), 'A-16 段格式：`[复盘 <ISO>] <verdict>：` 前缀', seg);
    ok(seg.includes('k') && seg.includes('同类拒绝') && seg.includes('0.10 次/天') && seg.includes('0.60 次/天'), 'A-17 段带信号键 / 口径 / 前后频率');
    const insReport: ImpactReport = {
      ...report, verdict: 'insufficient', before: null, beforePerDay: null, after: null, afterPerDay: null, daysSince: 0, reason: 'no_signal_source',
    };
    const insSeg = formatImpactReviewSegment(insReport, NOW_ISO);
    ok(insSeg.includes('insufficient（no_signal_source）') && insSeg.includes('未知') && !insSeg.includes(' 0.00 次/天'), 'A-18 `null` 读数显示「未知」不补 0；insufficient 附因由');

    // 选条：多条按 decided_at 升序，未到期/已复盘被过滤
    const rows: ImpactReviewRow[] = [
      { id: 'a-old', kind: 'rule', target: 't', status: 'applied', decided_at: utc(NOW - 12 * DAY), payload_json: '{}', apply_result: null },
      { id: 'a-new', kind: 'rule', target: 't', status: 'applied', decided_at: utc(NOW - 8 * DAY), payload_json: '{}', apply_result: null },
      { id: 'a-young', kind: 'rule', target: 't', status: 'applied', decided_at: utc(NOW - 2 * DAY), payload_json: '{}', apply_result: null },
      { id: 'a-done', kind: 'rule', target: 't', status: 'applied', decided_at: utc(NOW - 20 * DAY), payload_json: '{}', apply_result: '[复盘 2026-01-01T00:00:00.000Z] worse：x' },
    ];
    eq(selectImpactReviewCandidates(rows, NOW).map((r) => r.id), ['a-old', 'a-new'], 'A-19 选条：按 decided_at 升序，过滤未到期与已复盘');
    eq(selectImpactReviewCandidates(rows, NOW, 1).map((r) => r.id), ['a-old'], 'A-20 选条：limit 生效（取最早一条）');
  }

  // ==================== B：runImpactReviewRound ====================
  console.log('\n【B】runImpactReviewRound：到期复盘 · 负向 emit · 未到期/已复盘不动');
  {
    const db = makeDb();
    const decided10 = NOW - 10 * DAY; // 满 10 天（≥7）
    insRule(db, { id: 'r-worse', denyKind: 'k_worse', decidedMs: decided10, applyResult: '回归门通过：scripts/rr_x.ts' });
    insRule(db, { id: 'r-flat', denyKind: 'k_flat', decidedMs: decided10 });
    insRule(db, { id: 'r-better', denyKind: 'k_better', decidedMs: decided10, applyResult: '既有留痕 B' });
    insRule(db, { id: 'r-notdue', denyKind: 'k_notdue', decidedMs: NOW - 3 * DAY });
    insRule(db, { id: 'r-reviewed', denyKind: 'k_reviewed', decidedMs: decided10, applyResult: '既有留痕 C · [复盘 2026-01-05T00:00:00.000Z] worse：旧账' });
    insRule(db, { id: 'r-quarantined', denyKind: 'k_q', status: 'quarantined', decidedMs: decided10 });
    insRule(db, { id: 'r-badtime', denyKind: 'k_bad', decidedMs: null });

    // r-worse：批准前 30 天 3 次（0.10/天）→ 批准后 10 天 6 次（0.60/天）⇒ worse
    seedDenials(db, 'k_worse', 3, decided10 - 5 * DAY);
    seedDenials(db, 'k_worse', 6, NOW - 2 * DAY);
    // r-flat：前 30 次/30 天（1.00/天）→ 后 10 次/10 天（1.00/天）⇒ flat
    seedDenials(db, 'k_flat', 30, decided10 - 1 * DAY);
    seedDenials(db, 'k_flat', 10, NOW - 1 * DAY);
    // r-better：前 10 次/30 天（0.33/天）→ 后 0 次 ⇒ better
    seedDenials(db, 'k_better', 10, decided10 - 1 * DAY);

    const events: SeenEvent[] = [];
    const emit = (type: string, data: Record<string, unknown>): void => { events.push({ type, data }); };

    const r1 = runImpactReviewRound(db as never, { nowMs: NOW, emit });
    eq(r1.reviewed.map((x) => x.id).sort(), ['r-better', 'r-flat', 'r-worse'], 'B-1 到期且未复盘的 3 条被复盘（未到期 / 已复盘 / 非 applied / 坏时间 不选）');
    eq(r1.reviewed.find((x) => x.id === 'r-worse')?.verdict, 'worse', 'B-2 r-worse 判定 = worse');
    eq(r1.reviewed.find((x) => x.id === 'r-flat')?.verdict, 'flat', 'B-3 r-flat 判定 = flat');
    eq(r1.reviewed.find((x) => x.id === 'r-better')?.verdict, 'better', 'B-4 r-better 判定 = better');
    eq(r1.reviewed.find((x) => x.id === 'r-better')?.negative, false, 'B-5 better 非负向');

    // 段写入 + 前缀逐字节保留
    const worseRow = getRow(db, 'r-worse');
    ok(String(worseRow.apply_result ?? '').startsWith('回归门通过：scripts/rr_x.ts'), 'B-6 既有 apply_result 前缀逐字节保留', String(worseRow.apply_result));
    ok(String(worseRow.apply_result ?? '').includes(`[复盘 ${NOW_ISO}] worse：`), 'B-7 正：追加 `[复盘 <注入的 nowMs ISO>] worse：…`');
    ok(!String(worseRow.apply_result ?? '').includes('2026-12-22'), 'B-8 段里用注入的 nowMs（2026-01-15），不是真实墙钟');
    eq(worseRow.status, 'applied', 'B-9 复盘不改 status（只陈述事实）');

    const flatRow = getRow(db, 'r-flat');
    ok(String(flatRow.apply_result ?? '').startsWith(`[复盘 ${NOW_ISO}] flat：`), 'B-10 r-flat 无既有留痕 ⇒ 段直接作为 apply_result');
    ok(String(flatRow.apply_result ?? '').includes('k_flat'), 'B-11 段带信号键 k_flat');

    const betterRow = getRow(db, 'r-better');
    ok(String(betterRow.apply_result ?? '').startsWith('既有留痕 B'), 'B-12 r-better 既有前缀逐字节保留');
    ok(String(betterRow.apply_result ?? '').includes(`[复盘 ${NOW_ISO}] better：`), 'B-13 better 也写复盘段');
    eq(r1.reviewed.find((x) => x.id === 'r-better')?.emitted, false, 'B-14 better 不发降权候选事件');

    // 负向 emit：仅 worse + flat
    eq(r1.reviewed.filter((x) => x.negative).map((x) => x.id).sort(), ['r-flat', 'r-worse'], 'B-15 负向 = worse + flat（未降或回升）');
    eq(events.length, 2, 'B-16 负向 emit 事件数 = 2');
    ok(events.every((e) => e.type === 'self_evolve.impact_demote_candidate'), 'B-17 事件类型 = self_evolve.impact_demote_candidate');
    eq(events.map((e) => e.data.proposalId).sort(), ['r-flat', 'r-worse'], 'B-18 事件 payload.proposalId 指向负向提案');
    eq(events.find((e) => e.data.proposalId === 'r-worse')?.data.verdict, 'worse', 'B-19 事件 payload 带 verdict 事实');
    eq(events.find((e) => e.data.proposalId === 'r-worse')?.data.at, NOW_ISO, 'B-20 事件 payload.at = 注入的 nowMs ISO');

    // 反例：不动
    eq(getRow(db, 'r-notdue').apply_result, null, 'B-21 反：未到期（3 天）⇒ 不动');
    eq(getRow(db, 'r-reviewed').apply_result, '既有留痕 C · [复盘 2026-01-05T00:00:00.000Z] worse：旧账', 'B-22 反：已复盘 ⇒ 不动（旧段原样）');
    eq(getRow(db, 'r-quarantined').apply_result, null, 'B-23 反：quarantined 非 applied ⇒ 不动');
    eq(getRow(db, 'r-badtime').apply_result, null, 'B-24 反：时间不可解析 ⇒ 不动');

    // 再跑同一 nowMs：已复盘的都带 `[复盘 …]` ⇒ 一条都不再动、不再 emit
    const events2: SeenEvent[] = [];
    const r2 = runImpactReviewRound(db as never, { nowMs: NOW, emit: (t, d) => { events2.push({ type: t, data: d }); } });
    eq(r2.reviewed.length, 0, 'B-25 再跑：已复盘 ⇒ 不再选');
    eq(events2.length, 0, 'B-26 再跑：不再重复 emit');
    eq(getRow(db, 'r-worse').apply_result, worseRow.apply_result, 'B-27 再跑：apply_result 逐字节一致');
    eq(getRow(db, 'r-notdue').apply_result, null, 'B-28 再跑：仍未到期的 r-notdue 仍不动');

    // 到了 7 天后再跑：r-notdue 到期被复盘（用新的 nowMs 注入）
    const later = NOW + 5 * DAY; // r-notdue 已满 8 天
    const r3 = runImpactReviewRound(db as never, { nowMs: later, emit: () => {} });
    ok(r3.reviewed.some((x) => x.id === 'r-notdue'), 'B-29 到 7 天后 r-notdue 被复盘（时间推进生效）');
  }

  // ==================== B2：发射器未注入如实上告 ====================
  console.log('\n【B2】发射器未注入：段照写 + emitterMissing 如实上告');
  {
    const db = makeDb();
    const decided10 = NOW - 10 * DAY;
    insRule(db, { id: 'e-worse', denyKind: 'k_worse', decidedMs: decided10 });
    seedDenials(db, 'k_worse', 3, decided10 - 5 * DAY);
    seedDenials(db, 'k_worse', 6, NOW - 2 * DAY);
    const r = runImpactReviewRound(db as never, { nowMs: NOW, emit: null });
    const item = r.reviewed.find((x) => x.id === 'e-worse');
    eq(item?.negative, true, 'B2-1 认得出负向');
    eq(item?.emitted, false, 'B2-2 未注入发射器 ⇒ emitted=false');
    eq(r.emitterMissing, true, 'B2-3 emitterMissing=true 如实上告');
    ok(String(getRow(db, 'e-worse').apply_result ?? '').includes(`[复盘 ${NOW_ISO}] worse：`), 'B2-4 段照写（不止于发事件）');
  }

  // ==================== C：静态接线 ====================
  console.log('\n【C】静态接线与只读纪律');
  {
    const jobs = read('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
    ok(jobs.includes("scheduler.register('self-evolve-impact-review', async () => {"), 'C-1 jobs/index.ts 注册 self-evolve-impact-review');
    ok(jobs.includes('if (_selfEvolveImpactReviewRunning) return;') && jobs.includes('let _selfEvolveImpactReviewRunning = false;'), 'C-2 有 _running 重入闸（同 :772/:879/:905 范式）');
    ok(jobs.includes('runImpactReviewRound(db, { nowMs: Date.now() })'), 'C-3 作业调用 runImpactReviewRound');

    const rv = read('apps/worker-ant-desktop/src/main/core/self-evolve-impact-review.ts');
    ok(
      rv.includes("status IN ('applied','unverified')")
        && rv.includes("WHERE id = ? AND status IN ('applied','unverified')")
        && (rv.match(/status IN \('applied','unverified'\)/g) ?? []).length >= 2,
      'C-4 只选 applied/unverified 且更新条件同条件（不碰别的状态；zx_20261222_3 B4 改钉）',
    );
    ok(rv.includes("COALESCE(apply_result,'') || ?"), 'C-5 追加写法与 markUnverifiedIfNoVerifyCmds 同口径');
    ok(rv.includes("'self_evolve.impact_demote_candidate'"), 'C-6 事件类型 = self_evolve.impact_demote_candidate');

    const bus = read('apps/worker-ant-desktop/src/main/core/event-bus.ts');
    eq((bus.match(/'self_evolve\.impact_demote_candidate'/g) ?? []).length >= 2, true, 'C-7 event-bus 同时加 union 与聚合映射');

    const mainSrc = read('apps/worker-ant-desktop/src/main/index.ts');
    ok(mainSrc.includes('setImpactReviewEmitter((type, data) => eventBus.emit(type, data))'), 'C-8 index.ts 装配复盘事件发射器');

    const impactSrc = read('apps/worker-ant-desktop/src/main/core/self-evolve-impact.ts');
    eq((impactSrc.match(/INSERT INTO|UPDATE |DELETE FROM/g) ?? []).length, 0, 'C-9 self-evolve-impact.ts 仍只读（零写库关键字）');
    eq((impactSrc.match(/export function proposalImpact/g) ?? []).length, 1, 'C-10 proposalImpact 导出唯一（复用未改）');
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
}

main();
