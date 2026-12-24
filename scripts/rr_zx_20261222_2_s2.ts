/**
 * zx_20261222_2 S2 受控回归（一）—— **待决提案预验证 · 读模型/UI 透传 · 静态接线**（方案 §S2）。
 *
 * 覆盖（真源直引，固定 nowMs）：
 *   A 段格式与解析：`formatPreverifySegment` / `parseLatestPreverify` 三态往返、多段取最新、
 *     `preverifyVerdictOf` 的 skipped 优先于 ok（`skipped(no_repo)` ⇒ skipped，不写 failed）；
 *   B 选条纯函数：正（pending ∧ holds ∧ 有命令 ⇒ 选）、反（insufficient / unknown / 无命令 / 非 pending ⇒ 不选）、
 *     边界（7 天内已预验证 ⇒ 不选；满 7 天 ⇒ 再选；limit 被钳在 3）；
 *   C `runPreverifyRound`（注入假 runner，不真跑子进程）：
 *     正 ⇒ `apply_result` 追加 `[预验证 <ISO>] ok`、`status` 仍 `pending`、既有前缀逐字节保留；
 *     边界 ⇒ runner 返回 `{ok:true, skipped:'no_repo'}` 写 `skipped:no_repo` 不写 `failed`；
 *     失败 ⇒ 写 `failed:<cmd>`；串行 ⇒ 最大并发 = 1、每轮 ≤3 条；
 *     再跑 ⇒ 7 天内不重跑（已预验证者不再选）；满 7 天 ⇒ 再选；
 *   D 读模型：`buildPendingHealth` 每条 pending 带 `preverify`（有记录 ⇒ {at,verdict}；无 ⇒ null）；
 *     `buildKnowledgeInbox` 第④组透传 `preverify`；
 *   E 静态接线：`core/jobs/index.ts` 注册 `self-evolve-preverify` / `self-evolve-impact-review`
 *     且均有 `_running` 重入闸（同 :772/:879/:905 范式）、预验证 2 分钟首跑 + 24h 一轮；
 *     pending-health / knowledge-inbox / admin.ipc / SelfEvolvePage 徽标 / event-bus 映射 / index.ts 发射器；
 *     不新建表、不改 `SELF_EVOLVE_STATUSES`、`decideProposal` 唯一、`self-evolve-impact.ts` 仍零写库。
 *
 * 纪律：固定 nowMs 不依赖真实墙钟；断言文案不含失败字形；零网络 / 零 electron。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureSelfEvolveTable, SELF_EVOLVE_STATUSES } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import { buildPendingHealth } from '../apps/worker-ant-desktop/src/main/core/self-evolve-pending-health.js';
import { buildKnowledgeInbox } from '../apps/worker-ant-desktop/src/main/core/knowledge-inbox.js';
import {
  PREVERIFY_COOLDOWN_DAYS,
  PREVERIFY_MAX_PER_ROUND,
  formatPreverifySegment,
  parseLatestPreverify,
  preverifyVerdictOf,
  preverifyEligibility,
  selectPreverifyCandidates,
  runPreverifyRound,
  type PreverifyRow,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve-preverify.js';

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
const NOW = Date.parse('2026-12-22T05:00:00Z');
const NOW_ISO = new Date(NOW).toISOString();
const DAY = 86_400_000;
const sqlUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  ensureSelfEvolveTable(db as never);
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE wa_task_runtime_evidence (id TEXT PRIMARY KEY, created_at TEXT, deny_reason TEXT);
  `);
  return db;
}

function insPending(
  db: DatabaseSync,
  input: { id: string; kind?: string; target?: string; payload: unknown; createdAtMs: number; applyResult?: string | null; status?: string; decidedMs?: number | null },
): void {
  db.prepare(
    'INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, created_at, decided_at, apply_result) VALUES (?,?,?,?,?,?,?,?)',
  ).run(
    input.id,
    input.kind ?? 'rule',
    input.target ?? `self_rules.${input.id}`,
    JSON.stringify(input.payload ?? {}),
    input.status ?? 'pending',
    sqlUtc(input.createdAtMs),
    input.decidedMs == null ? null : sqlUtc(input.decidedMs),
    input.applyResult ?? null,
  );
}

function seedDenials(db: DatabaseSync, denyKind: string, count: number, msAgo: number): void {
  const at = sqlUtc(NOW - msAgo);
  for (let i = 0; i < count; i++) {
    db.prepare('INSERT INTO wa_task_runtime_evidence (id, created_at, deny_reason) VALUES (?,?,?)')
      .run(`ev-${denyKind}-${msAgo}-${i}`, at, `deny_kind=${denyKind}; 样本`);
  }
}

function getRow(db: DatabaseSync, id: string): { status: string; apply_result: string | null } {
  return db.prepare('SELECT status, apply_result FROM wa_self_evolve_proposals WHERE id = ?').get(id) as never;
}

async function main(): Promise<void> {
  console.log('zx_20261222_2 S2 · 待决提案预验证与读模型');

  // ==================== A：段格式与解析 ====================
  console.log('\n【A】段格式与解析（三态往返 + skipped 优先）');
  {
    eq(PREVERIFY_MAX_PER_ROUND, 3, 'A-0 每轮上限常量 = 3（与 SELF_EVOLVE_PROPOSE_LIMIT 同口径）');
    eq(PREVERIFY_COOLDOWN_DAYS, 7, 'A-0b 冷却常量 = 7 天');

    const segOk = formatPreverifySegment(NOW_ISO, 'ok');
    eq(segOk, `[预验证 ${NOW_ISO}] ok`, 'A-1 ok 段格式');
    eq(parseLatestPreverify(segOk), { at: NOW_ISO, verdict: 'ok', detail: '' }, 'A-2 ok 段解析往返');

    const segFailed = formatPreverifySegment(NOW_ISO, 'failed', 'scripts/rr_zx_bad.ts');
    eq(segFailed, `[预验证 ${NOW_ISO}] failed:scripts/rr_zx_bad.ts`, 'A-3 failed 段格式带失败命令');
    eq(parseLatestPreverify(segFailed), { at: NOW_ISO, verdict: 'failed', detail: 'scripts/rr_zx_bad.ts' }, 'A-4 failed 段解析往返');

    const segSkipped = formatPreverifySegment(NOW_ISO, 'skipped', 'no_repo');
    eq(segSkipped, `[预验证 ${NOW_ISO}] skipped:no_repo`, 'A-5 skipped 段格式带因由');
    eq(parseLatestPreverify(segSkipped), { at: NOW_ISO, verdict: 'skipped', detail: 'no_repo' }, 'A-6 skipped 段解析往返');

    const multi = `既有留痕 · ${segFailed} · ${segOk}`;
    eq(parseLatestPreverify(multi)?.verdict, 'ok', 'A-7 多段 ⇒ 取最新一段（ok）');
    eq(parseLatestPreverify(multi)?.at, NOW_ISO, 'A-8 多段 ⇒ 最新段的时刻');
    eq(parseLatestPreverify('没有任何预验证段'), null, 'A-9 无段 ⇒ null（不编造记录）');
    eq(parseLatestPreverify(null), null, 'A-10 null 输入 ⇒ null（不抛）');

    eq(preverifyVerdictOf({ ok: true }), { verdict: 'ok', detail: '' }, 'A-11 runner ok ⇒ ok');
    eq(preverifyVerdictOf({ ok: false, failedCmd: 'scripts/rr_x.ts', tail: 'boom' }), { verdict: 'failed', detail: 'scripts/rr_x.ts' }, 'A-12 runner 非零 ⇒ failed:<cmd>');
    eq(preverifyVerdictOf({ ok: true, skipped: 'no_repo' }), { verdict: 'skipped', detail: 'no_repo' }, 'A-13 runner skipped(no_repo) ⇒ skipped（不是 failed，也不是 ok）');
    eq(preverifyVerdictOf({ ok: true, skipped: 'no_tsx' }), { verdict: 'skipped', detail: 'no_tsx' }, 'A-14 runner skipped(no_tsx) ⇒ skipped');
    eq(preverifyVerdictOf(null), { verdict: 'failed', detail: 'unknown' }, 'A-15 空结果 ⇒ failed:unknown（如实）');
  }

  // ==================== B：选条纯函数 ====================
  console.log('\n【B】selectPreverifyCandidates / preverifyEligibility 边界');
  {
    const cmds = ['scripts/rr_zx_20261222_2_s2.ts'];
    const mkRow = (id: string, createdAtMs: number, applyResult: string | null = null): PreverifyRow => ({
      id, kind: 'rule', target: `self_rules.${id}`, status: 'pending',
      payload_json: JSON.stringify({ denyKind: 'illegal_char', verify_cmds: cmds }),
      apply_result: applyResult, created_at: sqlUtc(createdAtMs),
    });
    const rows: PreverifyRow[] = [
      mkRow('b-ok', NOW - 10 * DAY),
      mkRow('b-recent', NOW - 9 * DAY, formatPreverifySegment(new Date(NOW - 1 * DAY).toISOString(), 'ok')),
      mkRow('b-stale', NOW - 8 * DAY, formatPreverifySegment(new Date(NOW - 8 * DAY).toISOString(), 'failed', 'scripts/rr_x.ts')),
      mkRow('b-inst', NOW - 7 * DAY),
      mkRow('b-nocmd', NOW - 6 * DAY),
      mkRow('b-other', NOW - 5 * DAY),
    ];
    // 覆盖 b-inst / b-nocmd 的载荷与状态
    (rows[3] as { payload_json: string }).payload_json = JSON.stringify({ denyKind: 'destructive', verify_cmds: cmds });
    (rows[4] as { payload_json: string }).payload_json = JSON.stringify({ denyKind: 'illegal_char' });
    (rows[5] as { status: string }).status = 'applied';

    const verdictOf = (id: string): string | undefined =>
      id === 'b-inst' ? 'insufficient' : id === 'b-other' ? 'unknown' : 'holds';

    const sel = selectPreverifyCandidates(rows, verdictOf, NOW, 99);
    eq(sel.map((c) => c.id), ['b-ok', 'b-stale'], 'B-1 只选 pending ∧ holds ∧ 有命令 ∧ 无 7 天内记录；limit 钳在 3 以内');
    ok(sel.length <= PREVERIFY_MAX_PER_ROUND, 'B-2 即使传 limit=99 也不超过 3 条/轮', String(sel.length));

    // 逐条反例：说出「为什么不选」
    eq(preverifyEligibility(rows[0], 'holds', NOW).ok, true, 'B-3 正：pending ∧ holds ∧ 有命令 ⇒ 可选');
    eq(preverifyEligibility(rows[3], 'insufficient', NOW), { ok: false, reason: 'health_not_holds' }, 'B-4 反：insufficient ⇒ 不选（因由 health_not_holds）');
    eq(preverifyEligibility(rows[4], 'holds', NOW), { ok: false, reason: 'no_verify_cmds' }, 'B-5 反：无 verify_cmds ⇒ 不选');
    eq(preverifyEligibility(rows[5], 'holds', NOW), { ok: false, reason: 'not_pending' }, 'B-6 反：非 pending ⇒ 不选');
    eq(preverifyEligibility(rows[1], 'holds', NOW), { ok: false, reason: 'preverified_within_cooldown' }, 'B-7 边界：1 天前预验证过 ⇒ 7 天内不重跑');
    eq(preverifyEligibility(rows[2], 'holds', NOW).ok, true, 'B-8 边界：8 天前预验证过 ⇒ 冷却已过可选');
    eq(preverifyEligibility(mkRow('b-unk', NOW - 1 * DAY), 'unknown', NOW), { ok: false, reason: 'health_not_holds' }, 'B-9 反：health=unknown ⇒ 不选');

    // limit 真生效（取前 2）
    const two = [
      mkRow('b-l1', NOW - 4 * DAY),
      mkRow('b-l2', NOW - 3 * DAY),
      mkRow('b-l3', NOW - 2 * DAY),
    ];
    eq(selectPreverifyCandidates(two, () => 'holds', NOW, 2).map((c) => c.id), ['b-l1', 'b-l2'], 'B-10 limit=2 时按 created_at 升序取前 2');
  }

  // ==================== C：runPreverifyRound 端到端（注入假 runner） ====================
  console.log('\n【C】runPreverifyRound：追加落账 · 状态不变 · skipped 不写 failed · 串行 ≤3');
  {
    const db = makeDb();
    seedDenials(db, 'illegal_char', 25, 2 * DAY); // 30 天内 25 ≥ 20 ⇒ holds
    seedDenials(db, 'destructive', 3, 2 * DAY);   // 3 < 20 ⇒ insufficient
    const cmds = ['scripts/rr_zx_20261222_2_s2.ts'];
    // zx_20261222_3 B4（M-17）：p1/p2/p3 用**不同**命令，保留「runner 各被调一次」的隔离验证；
    //   同命令去重单列在 `rr_zx_20261222_3_b4.ts` 测（同轮同命令只跑一次）。
    const payload = (kind: string, withCmds = true, cmdsOverride?: string[]): unknown => ({
      denyKind: kind, windowDays: 30, evidenceCount: 10,
      ...(withCmds ? { verify_cmds: cmdsOverride ?? cmds } : {}),
    });

    insPending(db, { id: 'p1', payload: payload('illegal_char', true, ['scripts/rr_zx_a.ts']), createdAtMs: NOW - 100 * DAY, applyResult: '既有留痕A：人工已看过' });
    insPending(db, { id: 'p2', payload: payload('illegal_char', true, ['scripts/rr_zx_b.ts']), createdAtMs: NOW - 90 * DAY });
    insPending(db, { id: 'p3', payload: payload('illegal_char', true, ['scripts/rr_zx_c.ts']), createdAtMs: NOW - 80 * DAY });
    insPending(db, { id: 'p4', payload: payload('illegal_char'), createdAtMs: NOW - 70 * DAY });
    insPending(db, { id: 'p-inst', payload: payload('destructive'), createdAtMs: NOW - 60 * DAY });
    insPending(db, { id: 'p-nocmd', payload: payload('illegal_char', false), createdAtMs: NOW - 50 * DAY });
    insPending(db, { id: 'p-applied', payload: payload('illegal_char'), createdAtMs: NOW - 40 * DAY, status: 'applied', decidedMs: NOW - 20 * DAY });

    // 健康度用真实现（buildPendingHealth）算，验证「预验证选条读的就是同一把尺」
    const health = buildPendingHealth(db as never, { nowMs: NOW });
    const healthById = new Map(health.items.map((it) => [it.id, it.verdict] as const));
    eq(healthById.get('p1'), 'holds', 'C-1 buildPendingHealth 判 p1 = holds');
    eq(healthById.get('p-inst'), 'insufficient', 'C-2 buildPendingHealth 判 p-inst = insufficient');

    const calls: string[][] = [];
    let active = 0;
    let maxActive = 0;
    const fakeRun = async (c: readonly string[]): Promise<{ ok: boolean; failedCmd?: string; skipped?: string; tail?: string }> => {
      calls.push([...c]);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      const idx = calls.length; // 1-based 第几次调用
      if (idx === 1) return { ok: true };
      if (idx === 2) return { ok: true, skipped: 'no_repo' };
      return { ok: false, failedCmd: 'scripts/rr_zx_bad.ts', tail: 'boom' };
    };

    const r1 = await runPreverifyRound(db as never, { nowMs: NOW, health, runVerify: fakeRun });
    eq(r1.selected, ['p1', 'p2', 'p3'], 'C-3 第一轮选条 = 前 3 条（p4 未选、insufficient / 无命令 / applied 不选）');
    eq(calls.length, 3, 'C-4 runner 只被调 3 次（≤3 条/轮）');
    eq(maxActive, 1, 'C-5 串行执行：最大并发 = 1');

    const row1 = getRow(db, 'p1');
    ok(String(row1.apply_result ?? '').startsWith('既有留痕A：人工已看过'), 'C-6 既有 apply_result 前缀逐字节保留', String(row1.apply_result));
    ok(String(row1.apply_result ?? '').includes(`[预验证 ${NOW_ISO}] ok`), 'C-7 正：p1 追加 `[预验证 <ISO>] ok`');
    eq(row1.status, 'pending', 'C-8 正：预验证后 p1 status 仍 pending（人工闸不动）');

    const row2 = getRow(db, 'p2');
    eq(row2.apply_result, `[预验证 ${NOW_ISO}] skipped:no_repo`, 'C-9 边界：runner skipped(no_repo) ⇒ 段写 skipped:no_repo');
    ok(!String(row2.apply_result ?? '').includes('failed'), 'C-10 边界：skipped 不写 failed');
    eq(row2.status, 'pending', 'C-11 边界：p2 status 仍 pending');

    const row3 = getRow(db, 'p3');
    ok(String(row3.apply_result ?? '').includes(`[预验证 ${NOW_ISO}] failed:scripts/rr_zx_bad.ts`), 'C-12 失败：写 failed:<cmd>');
    eq(row3.status, 'pending', 'C-13 失败：p3 status 仍 pending');

    eq(getRow(db, 'p4').apply_result, null, 'C-14 本轮未选中的 p4 不被触碰');
    eq(getRow(db, 'p-inst').apply_result, null, 'C-15 insufficient 的 p-inst 不被触碰');
    eq(getRow(db, 'p-nocmd').apply_result, null, 'C-16 无命令的 p-nocmd 不被触碰');
    eq(getRow(db, 'p-applied').apply_result, null, 'C-17 非 pending 的 p-applied 不被触碰');

    // 读模型（C 轮之后）：p1 带 preverify、p4 为 null
    const healthAfter = buildPendingHealth(db as never, { nowMs: NOW });
    const h1 = healthAfter.items.find((i) => i.id === 'p1');
    const h4 = healthAfter.items.find((i) => i.id === 'p4');
    eq(h1?.preverify, { at: NOW_ISO, verdict: 'ok' }, 'C-18 读模型：p1.preverify = { at, verdict: ok }');
    eq(h4?.preverify, null, 'C-19 读模型：未预验证的 p4.preverify = null（不是编成通过）');
    eq(healthAfter.summary.total, 6, 'C-20 读模型 summary：待决总数不变（预验证不改状态）');

    // 再跑一轮（1 小时后）：p1/p2/p3 在 7 天冷却内 ⇒ 不再选；p4 被选
    const calls2: string[][] = [];
    const fakeRun2 = async (c: readonly string[]): Promise<{ ok: boolean }> => { calls2.push([...c]); return { ok: true }; };
    const health2 = buildPendingHealth(db as never, { nowMs: NOW + 3_600_000 });
    const r2 = await runPreverifyRound(db as never, { nowMs: NOW + 3_600_000, health: health2, runVerify: fakeRun2 });
    eq(r2.selected, ['p4'], 'C-21 7 天内不重跑：已预验证的 p1-p3 不再选，轮到未跑的 p4');
    eq(calls2.length, 1, 'C-22 第二轮 runner 只被调 1 次');
    eq(getRow(db, 'p1').apply_result, row1.apply_result, 'C-23 第二轮未改 p1 的 apply_result（逐字节一致）');

    // 满 7 天后再跑：p1 重新可被选（冷却到期）
    const health3 = buildPendingHealth(db as never, { nowMs: NOW + 8 * DAY });
    const r3 = await runPreverifyRound(db as never, { nowMs: NOW + 8 * DAY, health: health3, runVerify: async () => ({ ok: true }) });
    ok(r3.selected.includes('p1') && r3.selected.includes('p2'), 'C-24 满 7 天后重新可选（p1/p2 入选）', r3.selected.join(','));
    ok(r3.selected.length <= PREVERIFY_MAX_PER_ROUND, 'C-25 满 7 天再跑仍 ≤3 条/轮');
    const h1b = buildPendingHealth(db as never, { nowMs: NOW + 8 * DAY }).items.find((i) => i.id === 'p1');
    eq(h1b?.preverify?.at, new Date(NOW + 8 * DAY).toISOString(), 'C-26 读模型取的是最新预验证段');
  }

  // ==================== D：knowledge-inbox 透传 ====================
  console.log('\n【D】knowledge-inbox 第④组透传 preverify');
  {
    const db = makeDb();
    seedDenials(db, 'illegal_char', 25, 2 * DAY);
    insPending(db, {
      id: 'k1',
      payload: { denyKind: 'illegal_char', windowDays: 30, evidenceCount: 10, verify_cmds: ['scripts/rr_x.ts'] },
      createdAtMs: NOW - 10 * DAY,
      applyResult: `人工留痕 · [预验证 ${NOW_ISO}] ok`,
    });
    insPending(db, {
      id: 'k2',
      payload: { denyKind: 'illegal_char', windowDays: 30, evidenceCount: 10, verify_cmds: ['scripts/rr_x.ts'] },
      createdAtMs: NOW - 9 * DAY,
    });
    const inbox = buildKnowledgeInbox(db as never, { nowMs: NOW });
    const items = inbox.proposals.status === 'ok' ? inbox.proposals.items : [];
    const k1 = items.find((p) => p.id === 'k1');
    const k2 = items.find((p) => p.id === 'k2');
    eq(k1?.preverify, { at: NOW_ISO, verdict: 'ok' }, 'D-1 有预验证段 ⇒ 第④组透传 { at, verdict }');
    eq(k2?.preverify, null, 'D-2 无预验证段 ⇒ 第④组 preverify = null（未跑）');
    ok(!!k1?.health && k1.health.verdict === 'holds', 'D-3 health 与 preverify 同源同份（holds 仍在）');
  }

  // ==================== E：静态接线 ====================
  console.log('\n【E】静态接线（两个作业 · 重入闸 · 首跑节奏 · 读模型/UI/事件）');
  {
    const jobs = read('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
    for (const [name, guard] of [
      ['self-evolve-preverify', '_selfEvolvePreverifyRunning'],
      ['self-evolve-impact-review', '_selfEvolveImpactReviewRunning'],
    ] as const) {
      const reg = jobs.indexOf(`scheduler.register('${name}', async () => {`);
      ok(reg >= 0, `E-1 ${name} 已注册`);
      const letIdx = jobs.indexOf(`let ${guard} = false;`);
      const ifIdx = jobs.indexOf(`if (${guard}) return;`, reg);
      const trueIdx = jobs.indexOf(`${guard} = true;`, reg);
      const falseIdx = jobs.indexOf(`${guard} = false;`, reg);
      ok(letIdx >= 0 && ifIdx > reg && trueIdx > ifIdx && falseIdx > trueIdx, `E-2 ${name} 有 _running 重入闸（let → if return → true → finally false，同 :772/:879/:905 范式）`);
      ok(jobs.includes(`scheduler.enqueue('${name}', {}).catch(() => {}); }, 24 * 3_600_000);`), `E-3 ${name} 每 24h 一轮`);
    }
    ok(jobs.includes("scheduler.enqueue('self-evolve-preverify', {}).catch(() => {}); }, 2 * 60_000);"), 'E-4 预验证启动后 2 分钟首跑');
    ok(jobs.includes("scheduler.enqueue('self-evolve-impact-review', {}).catch(() => {}); }, 6 * 60_000);"), 'E-5 复盘启动后 6 分钟首跑');
    ok(jobs.includes('buildPendingHealth(db, { nowMs })'), 'E-6 预验证作业用 pending-health 同源判定 holds');
    ok(jobs.includes('runVerifyCmds(cmds, repoRoot ? { repoRoot } : {})'), 'E-7 预验证复用既有 runVerifyCmds（不改 runner）');

    const preSrc = read('apps/worker-ant-desktop/src/main/core/self-evolve-preverify.ts');
    ok(!/CREATE TABLE/i.test(preSrc), 'E-8 预验证不新建表');
    ok(preSrc.includes("status = 'pending'") && !/SET\s+status\s*=/i.test(preSrc), 'E-9 预验证只追加 apply_result，不改 status');

    const ph = read('apps/worker-ant-desktop/src/main/core/self-evolve-pending-health.ts');
    ok(ph.includes('parseLatestPreverify(row.apply_result)') && ph.includes('preverify: preverify ?'), 'E-10 pending-health 每条 pending 增 preverify 字段');

    const kb = read('apps/worker-ant-desktop/src/main/core/knowledge-inbox.ts');
    ok(kb.includes('preverifyById') && kb.includes('preverify,'), 'E-11 knowledge-inbox 第④组透传 preverify');

    const ipc = read('apps/worker-ant-desktop/src/main/ipc/admin.ipc.ts');
    ok(ipc.includes('parseLatestPreverify(row.apply_result)'), 'E-12 selfEvolve:impact 行带 preverify（SelfEvolvePage 数据源）');

    const page = read('apps/worker-ant-desktop/renderer/src/pages/SelfEvolvePage.tsx');
    ok(page.includes('PREVERIFY_META') && page.includes('预验证通过') && page.includes('预验证失败') && page.includes('预验证未跑') && page.includes('预验证跳过'), 'E-13 SelfEvolvePage 提案行含预验证徽标（通过/失败/跳过/未跑）');

    const bus = read('apps/worker-ant-desktop/src/main/core/event-bus.ts');
    eq((bus.match(/'self_evolve\.impact_demote_candidate'/g) ?? []).length >= 2, true, 'E-14 event-bus 同时加 union 与聚合映射（否则事件不落库）');

    const mainSrc = read('apps/worker-ant-desktop/src/main/index.ts');
    ok(mainSrc.includes('setImpactReviewEmitter((type, data) => eventBus.emit(type, data))'), 'E-15 index.ts 装配复盘事件发射器');

    const se = read('apps/worker-ant-desktop/src/main/core/self-evolve.ts');
    eq(SELF_EVOLVE_STATUSES, ['pending', 'approved', 'rejected', 'applied', 'unverified', 'quarantined', 'rolled_back', 'retired'], 'E-16 SELF_EVOLVE_STATUSES 常量未改');
    eq((se.match(/export function decideProposal/g) ?? []).length, 1, 'E-17 decideProposal 仍唯一（人工闸未绕）');
    ok(!se.includes('preverify'), 'E-18 decideProposal 所在文件零预验证接线（人工闸函数体未被触及）');

    const impactSrc = read('apps/worker-ant-desktop/src/main/core/self-evolve-impact.ts');
    eq((impactSrc.match(/INSERT INTO|UPDATE |DELETE FROM/g) ?? []).length, 0, 'E-19 self-evolve-impact.ts 仍为只读模块（零写库关键字）');
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
