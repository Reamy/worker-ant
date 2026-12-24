/**
 * zx_20261222_3 B4 受控回归 —— 自演进新作业开关 + unverified 复盘 + 预验证同命令去重（M-15/M-16/M-17）。
 *
 * 覆盖：
 *   A 开关登记：`engine.self_evolve_preverify_on` / `engine.self_evolve_impact_review_on` 在 BOOL_SETTING_KEYS 与
 *     renderer 中文名表在册（且不在缺省关名单）；
 *   B 作业门：jobs/index.ts 两个作业入口都有 `readBoolSetting(db, '…_on')` 返回门；
 *   C 同命令去重：两条待决提案绑同一 verify_cmds + 一条绑不同命令 ⇒ runner 只被调 2 次、三条各追加一段、
 *     status 仍 pending；
 *   D unverified：`dueForImpactReview` / `selectImpactReviewCandidates` 认 unverified、不认 pending/quarantined；
 *     `runImpactReviewRound` 真写库：unverified 到期 ⇒ 追加 `[复盘 …]` 段且 status 仍 unverified。
 *
 * 纪律：固定 nowMs 注入，rr 不依赖墙钟；断言文案不含失败字形；零网络 / 零 electron。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BOOL_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/settings-bool.js';
import { ensureSelfEvolveTable } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import { runPreverifyRound } from '../apps/worker-ant-desktop/src/main/core/self-evolve-preverify.js';
import {
  dueForImpactReview,
  selectImpactReviewCandidates,
  runImpactReviewRound,
  setImpactReviewEmitter,
  type ImpactReviewRow,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve-impact-review.js';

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
const NOW = Date.parse('2026-01-15T08:00:00Z');
const NOW_ISO = new Date(NOW).toISOString();
const DAY = 86_400_000;
const utc = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

async function main(): Promise<void> {
  setImpactReviewEmitter(null);

  console.log('\n【A】开关登记');
  {
    ok(BOOL_SETTING_KEYS.includes('engine.self_evolve_preverify_on'), 'A-1 engine.self_evolve_preverify_on 在 BOOL_SETTING_KEYS');
    ok(BOOL_SETTING_KEYS.includes('engine.self_evolve_impact_review_on'), 'A-2 engine.self_evolve_impact_review_on 在 BOOL_SETTING_KEYS');
    const opts = read('apps/worker-ant-desktop/renderer/src/lib/settings-options.ts');
    ok(opts.includes("'engine.self_evolve_preverify_on'") && opts.includes("'engine.self_evolve_impact_review_on'"), 'A-3 renderer 高级设置中文名表含两键');
    const defaultOff = opts.slice(opts.indexOf('ADVANCED_DEFAULT_OFF_KEYS'), opts.indexOf('ADVANCED_GROUPS'));
    ok(!defaultOff.includes('self_evolve_preverify_on') && !defaultOff.includes('self_evolve_impact_review_on'), 'A-4 两键缺省开（不在 ADVANCED_DEFAULT_OFF_KEYS）');
  }

  console.log('\n【B】作业入口开关门');
  {
    const jobs = read('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
    ok(jobs.includes("if (!readBoolSetting(db, 'engine.self_evolve_preverify_on')) return;"), 'B-1 preverify 作业入口有 readBoolSetting 门');
    ok(jobs.includes("if (!readBoolSetting(db, 'engine.self_evolve_impact_review_on')) return;"), 'B-2 impact-review 作业入口有 readBoolSetting 门');
    const preIdx = jobs.indexOf("scheduler.register('self-evolve-preverify'");
    const preGate = jobs.indexOf("engine.self_evolve_preverify_on", preIdx);
    ok(preIdx >= 0 && preGate > preIdx && preGate - preIdx < 500, 'B-3 preverify 门在作业处理器内（注册后 500 字内）');
    const rvIdx = jobs.indexOf("scheduler.register('self-evolve-impact-review'");
    const rvGate = jobs.indexOf("engine.self_evolve_impact_review_on", rvIdx);
    ok(rvIdx >= 0 && rvGate > rvIdx && rvGate - rvIdx < 500, 'B-4 impact-review 门在作业处理器内');
  }

  console.log('\n【C】预验证同轮同命令去重（M-17）');
  {
    const db = new DatabaseSync(':memory:');
    ensureSelfEvolveTable(db as never);
    const ins = (id: string, cmds: string[], createdAtMs: number): void => {
      const payload = { denyKind: 'illegal_char', windowDays: 30, evidenceCount: 10, verify_cmds: cmds };
      db.prepare(
        'INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, source, note, created_at, apply_result) VALUES (?,?,?,?,?,?,?,?,?)',
      ).run(id, 'rule', `self_rules.${id}`, JSON.stringify(payload), 'pending', 'rr', '', utc(createdAtMs), null);
    };
    ins('p1', ['scripts/rr_zx_20261128_3.ts'], NOW - 100 * DAY);
    ins('p2', ['scripts/rr_zx_20261128_3.ts'], NOW - 90 * DAY);
    ins('p3', ['scripts/rr_zx_20261222_2_s3.ts'], NOW - 80 * DAY);

    const calls: string[][] = [];
    const fakeRun = async (cmds: readonly string[]) => { calls.push([...cmds]); return { ok: true }; };
    const health = { items: [{ id: 'p1', verdict: 'holds' }, { id: 'p2', verdict: 'holds' }, { id: 'p3', verdict: 'holds' }] };
    const r = await runPreverifyRound(db as never, { nowMs: NOW, health, runVerify: fakeRun });

    eq(r.selected, ['p1', 'p2', 'p3'], 'C-1 三条均入选（cap=3）');
    eq(calls.length, 2, 'C-2 同命令去重：runner 只被调 2 次（p1/p2 共用一次、p3 另一次）');
    eq(calls[0], ['scripts/rr_zx_20261128_3.ts'], 'C-3 第一次调用的是共享命令');
    eq(calls[1], ['scripts/rr_zx_20261222_2_s3.ts'], 'C-4 第二次调用的是 p3 的不同命令');
    eq(r.results.length, 3, 'C-5 结果仍逐提案各一条（3 条）');
    eq(r.results.filter((x) => x.verdict === 'ok').length, 3, 'C-6 复用结果 ⇒ p1/p2 同样记 ok');
    for (const id of ['p1', 'p2', 'p3']) {
      const row = db.prepare('SELECT status, apply_result FROM wa_self_evolve_proposals WHERE id = ?').get(id) as { status: string; apply_result: string | null };
      ok(String(row.apply_result ?? '').includes(`[预验证 ${NOW_ISO}] ok`), `C-7 ${id} 追加 [预验证 <ISO>] ok`);
      eq(row.status, 'pending', `C-8 ${id} status 仍 pending`);
    }
  }

  console.log('\n【D】unverified 纳入到期复盘（M-16）');
  {
    const base: ImpactReviewRow = {
      id: 'u1', kind: 'rule', target: 'self_rules.u1', status: 'unverified',
      decided_at: utc(NOW - 8 * DAY), payload_json: '{"denyKind":"k"}', apply_result: null,
    };
    eq(dueForImpactReview(base, NOW), true, 'D-1 dueForImpactReview：unverified 满 7 天 ⇒ true');
    eq(dueForImpactReview({ ...base, decided_at: utc(NOW - 6 * DAY) }, NOW), false, 'D-2 unverified 未满 7 天 ⇒ false');
    eq(dueForImpactReview({ ...base, status: 'pending' }, NOW), false, 'D-3 pending 仍不选');

    const db = new DatabaseSync(':memory:');
    ensureSelfEvolveTable(db as never);
    db.exec('CREATE TABLE wa_task_runtime_evidence (id TEXT PRIMARY KEY, task_id TEXT, tool TEXT, ok INTEGER, deny_reason TEXT, created_at TEXT)');
    db.prepare(
      'INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, source, note, created_at, decided_at, apply_result) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run('u-round', 'rule', 'self_rules.k', JSON.stringify({ denyKind: 'k_round', windowDays: 30, evidenceCount: 5 }), 'unverified', 'rr', '', utc(NOW - 40 * DAY), utc(NOW - 10 * DAY), '未验证留痕');
    for (let i = 0; i < 3; i++) {
      db.prepare('INSERT INTO wa_task_runtime_evidence (id, task_id, tool, ok, deny_reason, created_at) VALUES (?,?,?,0,?,?)')
        .run(`ev-${i}`, 't', 'shell', 'deny_kind=k_round; 样本', utc(NOW - 20 * DAY));
    }
    const sel = selectImpactReviewCandidates([base, { ...base, id: 'p', status: 'pending' }], NOW);
    eq(sel.map((x) => x.id), ['u1'], 'D-4 selectImpactReviewCandidates 选 unverified、不选 pending');

    const events: Array<{ type: string }> = [];
    setImpactReviewEmitter((type, data) => { events.push({ type }); return data; });
    const r = runImpactReviewRound(db as never, { nowMs: NOW, emit: (t) => { events.push({ type: String(t) }); return 1; } });
    const row = db.prepare('SELECT status, apply_result FROM wa_self_evolve_proposals WHERE id = ?').get('u-round') as { status: string; apply_result: string | null };
    ok(String(row.apply_result ?? '').startsWith('未验证留痕') && String(row.apply_result ?? '').includes(`[复盘 ${NOW_ISO}]`), 'D-5 runImpactReviewRound 对 unverified 追加复盘段且保留前缀', String(row.apply_result));
    eq(row.status, 'unverified', 'D-6 复盘后 status 仍 unverified（不改状态）');
    ok(r.reviewed.some((x) => x.id === 'u-round'), 'D-7 reviewed 含 u-round');
    setImpactReviewEmitter(null);
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error('rr_zx_20261222_3_b4 异常：', e); process.exit(1); });
