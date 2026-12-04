/**
 * zx_20261130_2 S4「三类提案同尺」受控复跑（M2 · 批二 · 闭环 · 第 1 位）。
 *
 * 判的是什么：`self-evolve-impact.ts` 的三类提案（rule / skill / threshold）能不能在
 *   **同一个 `ImpactReport` 形状**下算账，且「没有真源 / 没有样本 / 观察太短」三种不足
 *   **各说各的因由**，不混成 `flat`、不补 0。
 *
 * 分组：
 *   A 形状同尺（三 kind 键集一致、真源同样落在运行证据表）
 *   B rule 四态 + 与既有 `ruleProposalImpact` 结论一致（旧路不回归）
 *   C threshold 四态（载荷 denyKind / target 末段两条取键路径）+ 取不到键
 *   D skill 四态（运行证据里 `tool='skill'` 的失败行）+ 只认 skill 通道
 *   E 无真源（缺运行证据表）⇒ 三类都 `insufficient` + `no_signal_source`
 *   F 不该有结论的情形（未生效 / 类不在三类内 / 时间不可解析）
 *   G 只读卫生与既有导出（零写库关键字、两个既有导出一个不少）
 *
 * 纪律：夹具自造，零网络 / 零 electron；断言文案不含失败字形；不写「只为下一轮」的字面量。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { ensureSelfEvolveTable } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import {
  proposalImpact,
  ruleProposalImpact,
  thresholdDenyKind,
  type ImpactReport,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve-impact.js';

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

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const IMPACT_REL = 'src/main/core/self-evolve-impact.ts';
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261202-1-'));
let dbSeq = 0;
function mkdb(): Database.Database {
  const db = initDatabase(path.join(tmpRoot, `db-${++dbSeq}`));
  ensureSelfEvolveTable(db);
  return db;
}

const NOW = Date.parse('2026-12-02T00:00:00Z');
const DAY = 86_400_000;
const DECIDED_MS = NOW - 10 * DAY; // 观察满 10 天（> 最少 3 天）

function utc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** 插一条提案（kind / status / target / 载荷 / 生效时刻都可控）。 */
function seedProposal(
  db: Database.Database,
  input: { id: string; kind: string; target: string; status?: string; payload?: unknown; decidedMs?: number | null },
): void {
  const status = input.status ?? 'applied';
  const decided = input.decidedMs === null ? null : utc(input.decidedMs ?? DECIDED_MS);
  db.prepare(
    "INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, source, note, created_at, decided_at) VALUES (?, ?, ?, ?, ?, 'rr', '', ?, ?)",
  ).run(input.id, input.kind, input.target, JSON.stringify(input.payload ?? {}), status, utc(NOW - 40 * DAY), decided);
}

/** 插一条「同类拒绝」证据（rule / threshold 的信号）。 */
function seedDenial(db: Database.Database, denyKind: string, count: number, msAgo: number, prefix: string): void {
  const at = utc(NOW - msAgo);
  for (let i = 0; i < count; i++) {
    db.prepare(
      'INSERT INTO wa_task_runtime_evidence (id, task_id, tool, ok, deny_reason, created_at) VALUES (?, ?, ?, 0, ?, ?)',
    ).run(`${prefix}-${i}`, 't1', 'bash', `deny_kind=${denyKind}; 夹具拒绝`, at);
  }
}

/** 插一条「技能调用失败」证据（skill 的信号）。 */
function seedSkillFail(db: Database.Database, name: string, count: number, msAgo: number, prefix: string, tool = 'skill'): void {
  const at = utc(NOW - msAgo);
  for (let i = 0; i < count; i++) {
    db.prepare(
      'INSERT INTO wa_task_runtime_evidence (id, task_id, tool, command, ok, created_at) VALUES (?, ?, ?, ?, 0, ?)',
    ).run(`${prefix}-${i}`, 't1', tool, `skill:${name}`, at);
  }
}

function row(db: Database.Database, id: string): Record<string, unknown> {
  return db.prepare('SELECT * FROM wa_self_evolve_proposals WHERE id = ?').get(id) as Record<string, unknown>;
}

function impactOf(db: Database.Database, id: string): ImpactReport | null {
  return proposalImpact(db, row(db, id) as never, { now: NOW });
}

// ==================== A：形状同尺 ====================
function runA(): void {
  console.log('\n[A] 形状同尺');
  const db = mkdb();
  seedProposal(db, { id: 'a-rule', kind: 'rule', target: 'self_rules.deny_x', payload: { denyKind: 'deny_x', windowDays: 30 } });
  seedProposal(db, { id: 'a-thr', kind: 'threshold', target: 'self_threshold.deny_y', payload: { denyKind: 'deny_y', suggested: '40', windowDays: 30 } });
  seedProposal(db, { id: 'a-skill', kind: 'skill', target: 'self_skills.s1', payload: { name: 's1', windowDays: 30 } });
  seedDenial(db, 'deny_x', 30, 15 * DAY, 'ax');
  seedDenial(db, 'deny_x', 5, 5 * DAY, 'ax2');
  seedDenial(db, 'deny_y', 30, 15 * DAY, 'ay');
  seedDenial(db, 'deny_y', 5, 5 * DAY, 'ay2');
  seedSkillFail(db, 's1', 30, 15 * DAY, 'as');
  seedSkillFail(db, 's1', 5, 5 * DAY, 'as2');

  const r = impactOf(db, 'a-rule');
  const t = impactOf(db, 'a-thr');
  const s = impactOf(db, 'a-skill');
  ok(r !== null && t !== null && s !== null, '三类都产出报告（不再只有 rule 一条路）');
  const keysOf = (x: ImpactReport | null): string[] => Object.keys(x ?? {}).sort();
  eq(keysOf(t), keysOf(r), 'threshold 与 rule 键集一致（同一把尺）');
  eq(keysOf(s), keysOf(r), 'skill 与 rule 键集一致（同一把尺）');
  eq([r?.kind, t?.kind, s?.kind], ['rule', 'threshold', 'skill'], 'kind 如实回带');
  eq([r?.metric, t?.metric, s?.metric], ['deny', 'deny', 'skill_fail'], '计数口径按类分派');
  eq([r?.source?.table, t?.source?.table, s?.source?.table], ['wa_task_runtime_evidence', 'wa_task_runtime_evidence', 'wa_task_runtime_evidence'], '真源同表（可人工复核）');
  eq([r?.signalKey, t?.signalKey, s?.signalKey], ['deny_x', 'deny_y', 's1'], '信号键：拒绝类取 deny_kind，技能类取技能名');
  eq(r?.verdict, 'better', 'rule 同尺结论（30→5）');
  eq(s?.verdict, 'better', 'skill 同尺结论（失败 30→5）');
}

// ==================== B：rule 四态 + 旧路不回归 ====================
function runB(): void {
  console.log('\n[B] rule 四态');
  const db = mkdb();
  seedProposal(db, { id: 'b-better', kind: 'rule', target: 'self_rules.r_better', payload: { denyKind: 'r_better', windowDays: 30 } });
  seedProposal(db, { id: 'b-worse', kind: 'rule', target: 'self_rules.r_worse', payload: { denyKind: 'r_worse', windowDays: 30 } });
  seedProposal(db, { id: 'b-flat', kind: 'rule', target: 'self_rules.r_flat', payload: { denyKind: 'r_flat', windowDays: 30 } });
  seedProposal(db, { id: 'b-early', kind: 'rule', target: 'self_rules.r_early', payload: { denyKind: 'r_early', windowDays: 30 }, decidedMs: NOW - DAY });
  seedProposal(db, { id: 'b-nobase', kind: 'rule', target: 'self_rules.r_nobase', payload: { denyKind: 'r_nobase', windowDays: 30 } });
  for (const [kind, before, after, prefix] of [
    ['r_better', 30, 5, 'bb'],
    ['r_worse', 10, 12, 'bw'],
    ['r_flat', 30, 10, 'bf'],
    ['r_early', 5, 1, 'be'],
    ['r_nobase', 0, 3, 'bn'],
  ] as Array<[string, number, number, string]>) {
    if (before > 0) seedDenial(db, kind, before, 15 * DAY, `${prefix}b`);
    if (after > 0) seedDenial(db, kind, after, 5 * DAY, `${prefix}a`);
  }

  eq(impactOf(db, 'b-better')?.verdict, 'better', 'rule better');
  eq(impactOf(db, 'b-worse')?.verdict, 'worse', 'rule worse');
  eq(impactOf(db, 'b-flat')?.verdict, 'flat', 'rule flat');
  const early = impactOf(db, 'b-early');
  eq(early?.verdict, 'insufficient', 'rule 观察 <3 天 ⇒ insufficient');
  eq(early?.reason, 'too_early', '不足因由：观察太短');
  const noBase = impactOf(db, 'b-nobase');
  eq(noBase?.verdict, 'insufficient', 'rule 批准前无样本 ⇒ insufficient');
  eq(noBase?.reason, 'no_before_sample', '不足因由：无基线样本（不是 flat）');

  // 旧路不回归：既有 `ruleProposalImpact` 与同尺结论必须一致
  for (const id of ['b-better', 'b-worse', 'b-flat', 'b-early']) {
    const legacy = ruleProposalImpact(db, row(db, id) as never, { now: NOW });
    eq(impactOf(db, id)?.verdict, legacy?.verdict, `${id}：同尺结论 == 既有 ruleProposalImpact`);
  }
  eq(impactOf(db, 'b-better')?.before, 30, '同尺报告的批准前计数取自既有实现（30）');
  eq(Math.round((impactOf(db, 'b-better')?.daysSince ?? 0) * 100) / 100, 10, '观察天数按天归一（10）');
}

// ==================== C：threshold 四态 ====================
function runC(): void {
  console.log('\n[C] threshold 四态');
  const db = mkdb();
  // 取键路径①：载荷带 denyKind
  seedProposal(db, { id: 'c-pay', kind: 'threshold', target: 'self_threshold.th_a', payload: { denyKind: 'th_a', suggested: '50', windowDays: 30 } });
  // 取键路径②：载荷不带 denyKind，靠 target 末段
  seedProposal(db, { id: 'c-tgt', kind: 'threshold', target: 'self_threshold.th_b', payload: { suggested: '20', windowDays: 30 } });
  seedProposal(db, { id: 'c-flat', kind: 'threshold', target: 'self_threshold.th_c', payload: { denyKind: 'th_c', windowDays: 30 } });
  seedProposal(db, { id: 'c-nokey', kind: 'threshold', target: 'self_threshold.', payload: { suggested: '10' } });
  seedProposal(db, { id: 'c-nobase', kind: 'threshold', target: 'self_threshold.th_d', payload: { denyKind: 'th_d', windowDays: 30 } });
  seedDenial(db, 'th_a', 30, 15 * DAY, 'ca1');
  seedDenial(db, 'th_a', 5, 5 * DAY, 'ca2');
  seedDenial(db, 'th_b', 10, 15 * DAY, 'cb1');
  seedDenial(db, 'th_b', 12, 5 * DAY, 'cb2');
  seedDenial(db, 'th_c', 30, 15 * DAY, 'cc1');
  seedDenial(db, 'th_c', 10, 5 * DAY, 'cc2');
  seedDenial(db, 'th_d', 3, 5 * DAY, 'cd1');

  eq(thresholdDenyKind('self_threshold.exploration_limit'), 'exploration_limit', 'target 末段取键（合法形）');
  eq(thresholdDenyKind('self_threshold.'), '', 'target 末段取键（畸形 ⇒ 空，不猜）');
  eq(thresholdDenyKind('apps/main.ts'), '', '源码路径取不出键（不认）');

  eq(impactOf(db, 'c-pay')?.verdict, 'better', 'threshold 取载荷 denyKind ⇒ better');
  eq(impactOf(db, 'c-tgt')?.verdict, 'worse', 'threshold 取 target 末段 ⇒ worse');
  eq(impactOf(db, 'c-flat')?.verdict, 'flat', 'threshold flat');
  const noKey = impactOf(db, 'c-nokey');
  eq(noKey?.verdict, 'insufficient', 'threshold 取不到键 ⇒ insufficient');
  eq(noKey?.reason, 'no_signal_source', 'threshold 取不到键 ⇒ 因由为「无真源」');
  eq(noKey?.source, null, '取不到键时真源如实为 null（不冒充有真源）');
  eq(impactOf(db, 'c-nobase')?.reason, 'no_before_sample', 'threshold 批准前无样本 ⇒ 无基线（不混进 flat）');
}

// ==================== D：skill 四态 ====================
function runD(): void {
  console.log('\n[D] skill 四态');
  const db = mkdb();
  seedProposal(db, { id: 'd-better', kind: 'skill', target: 'self_skills.sk_better', payload: { name: 'sk_better', windowDays: 30 } });
  // 载荷不带 `name` ⇒ 技能名回落到 `text`（与 `applySkillProposal` 同一取值口径）；
  // 夹具里的证据行也必须按**同一个名字**落，否则数不出来是夹具自相矛盾，不是实现的问题。
  seedProposal(db, { id: 'd-worse', kind: 'skill', target: 'self_skills.sk_worse', payload: { text: 'sk_worse', windowDays: 30 } });
  seedProposal(db, { id: 'd-flat', kind: 'skill', target: 'self_skills.sk_flat', payload: { name: 'sk_flat', windowDays: 30 } });
  seedProposal(db, { id: 'd-noname', kind: 'skill', target: 'self_skills.x', payload: {} });
  seedSkillFail(db, 'sk_better', 30, 15 * DAY, 'db1');
  seedSkillFail(db, 'sk_better', 5, 5 * DAY, 'db2');
  seedSkillFail(db, 'sk_worse', 10, 15 * DAY, 'dw1');
  seedSkillFail(db, 'sk_worse', 12, 5 * DAY, 'dw2');
  seedSkillFail(db, 'sk_flat', 30, 15 * DAY, 'df1');
  seedSkillFail(db, 'sk_flat', 10, 5 * DAY, 'df2');
  // 同名的「非 skill 工具」失败不得计入技能账
  seedSkillFail(db, 'sk_better', 40, 5 * DAY, 'dz', 'bash');

  eq(impactOf(db, 'd-better')?.verdict, 'better', 'skill better（失败 30→5）');
  eq(impactOf(db, 'd-worse')?.verdict, 'worse', 'skill worse（失败 10→12）');
  eq(impactOf(db, 'd-flat')?.verdict, 'flat', 'skill flat（1/天 → 1/天）');
  eq(impactOf(db, 'd-worse')?.signalKey, 'sk_worse', 'skill 名回落到 text（与落库取值同口径）');
  const noName = impactOf(db, 'd-noname');
  eq(noName?.verdict, 'insufficient', 'skill 缺技能名 ⇒ insufficient');
  eq(noName?.reason, 'no_signal_source', 'skill 缺技能名 ⇒ 因由为「无真源」');
  eq(impactOf(db, 'd-better')?.after, 5, '只数 tool=skill 的失败行（bash 上的同名行不计）');
}

// ==================== E：缺真源 ====================
function runE(): void {
  console.log('\n[E] 缺真源（运行证据表不在）');
  const db = mkdb();
  seedProposal(db, { id: 'e-rule', kind: 'rule', target: 'self_rules.r', payload: { denyKind: 'r', windowDays: 30 } });
  seedProposal(db, { id: 'e-thr', kind: 'threshold', target: 'self_threshold.t', payload: { windowDays: 30 } });
  seedProposal(db, { id: 'e-skill', kind: 'skill', target: 'self_skills.s', payload: { name: 's', windowDays: 30 } });
  db.prepare('DROP TABLE wa_task_runtime_evidence').run();

  for (const id of ['e-rule', 'e-thr', 'e-skill']) {
    const r = impactOf(db, id);
    ok(r?.verdict === 'insufficient', `${id}：缺真源 ⇒ insufficient（不是 flat、不是 0 次）`);
    eq(r?.reason, 'no_signal_source', `${id}：缺真源 ⇒ 因由如实写明`);
    eq([r?.before, r?.after], [null, null], `${id}：读不到就留 null（不补 0）`);
  }
}

// ==================== F：不该有结论的情形 ====================
function runF(): void {
  console.log('\n[F] 不该有结论的情形');
  const db = mkdb();
  seedProposal(db, { id: 'f-pending', kind: 'rule', status: 'pending', target: 'self_rules.r', payload: { denyKind: 'r', windowDays: 30 } });
  seedProposal(db, { id: 'f-other', kind: 'other', target: 'self_rules.r', payload: { denyKind: 'r' } });
  seedProposal(db, { id: 'f-badtime', kind: 'rule', target: 'self_rules.r', payload: { denyKind: 'r', windowDays: 30 }, decidedMs: null });
  seedDenial(db, 'r', 30, 15 * DAY, 'fb');
  seedDenial(db, 'r', 5, 5 * DAY, 'fa');

  eq(impactOf(db, 'f-pending'), null, '未生效提案不谈前后（null，不是 flat）');
  eq(impactOf(db, 'f-other'), null, '类不在三类之内 ⇒ 不硬套 rule 的形状（null）');
  const bad = impactOf(db, 'f-badtime');
  eq(bad?.verdict, 'insufficient', '时间不可解析 ⇒ insufficient（不编结论）');
  eq(bad?.reason, 'bad_payload', '时间不可解析 ⇒ 因由如实（载荷/时间读不出）');
}

// ==================== G：只读卫生与既有导出 ====================
function runG(): void {
  console.log('\n[G] 只读卫生与既有导出');
  const src = fs.readFileSync(path.join(root, A, IMPACT_REL), 'utf-8');
  const writeHits = (src.match(/INSERT INTO|UPDATE |DELETE FROM/g) ?? []).length;
  eq(writeHits, 0, '只读模块：写库关键字计数为 0');
  ok(!/better-sqlite3.*run\(/.test(src), '不直接持有写句柄');
  eq((src.match(/export interface ImpactReport/g) ?? []).length, 1, 'ImpactReport 导出唯一');
  eq((src.match(/export function ruleProposalImpact/g) ?? []).length, 1, '既有 ruleProposalImpact 导出未删');
  eq((src.match(/export function proposalImpact/g) ?? []).length, 1, 'proposalImpact 导出唯一');
  ok(src.includes('no_signal_source'), '无真源三态有具名因由');
  eq((src.match(/IMPACT_(?:MIN_AFTER_DAYS|BETTER_RATIO|WORSE_RATIO)\s*=\s*/g) ?? []).length, 3, '阈值常量仍是三处定义（未新增、未改值口径）');
  ok(src.includes('IMPACT_MIN_AFTER_DAYS = 3') && src.includes('IMPACT_BETTER_RATIO = 0.7') && src.includes('IMPACT_WORSE_RATIO = 1.2'), '阈值常量值未被改动');
}

function main(): void {
  console.log('zx_20261130_2 S4 · 三类提案同尺');
  runA();
  runB();
  runC();
  runD();
  runE();
  runF();
  runG();
  console.log(`\n[收口] ${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exitCode = 1;
}

main();
