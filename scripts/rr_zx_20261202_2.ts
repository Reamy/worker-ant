/**
 * zx_20261130_2 S5「一张改进账 + 建议回滚」受控复跑（M2 · 批二 · 闭环 · 第 2 位）。
 *
 * 判的是什么：三件事——
 *   ① 一屏能答「已生效的自我改进整体是变好还是变坏」（四类分布，`insufficient` 不混进 `flat`）；
 *   ② 对 `worse` 提案只给**只读**的「建议回滚」标记，**提案状态一动不动**（回滚仍过人闸）；
 *   ③ 读不到就说读不到（缺表 ⇒ error、空库 ⇒ 全 0、单条坏载荷只记一笔不足且不中断）。
 *
 * 分组：
 *   A 汇总分布（四类 + 按类摊开）
 *   B 建议回滚是只读标记（worse 有、其余没有；库里状态仍 applied，零自动回滚）
 *   C 空库 / 缺表（全 0 不抛 vs 如实 error）
 *   D 单条坏载荷不中断
 *   E 只读卫生与接线（不调 decideProposal、页面有改进账）
 *
 * 纪律：夹具自造，零网络 / 零 electron；断言文案不含失败字形。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { ensureSelfEvolveTable } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import { impactSummary } from '../apps/worker-ant-desktop/src/main/core/self-evolve-impact.js';
import { buildKnowledgeInbox } from '../apps/worker-ant-desktop/src/main/core/knowledge-inbox.js';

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
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zx-20261202-2-'));
let dbSeq = 0;
function mkdb(): Database.Database {
  const db = initDatabase(path.join(tmpRoot, `db-${++dbSeq}`));
  ensureSelfEvolveTable(db);
  return db;
}

const NOW = Date.parse('2026-12-02T00:00:00Z');
const DAY = 86_400_000;
const DECIDED_MS = NOW - 10 * DAY;

function utc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function seedProposal(
  db: Database.Database,
  input: { id: string; kind: string; target: string; status?: string; payload?: unknown; decidedMs?: number | null; payloadRaw?: string },
): void {
  const status = input.status ?? 'applied';
  const decided = input.decidedMs === null ? null : utc(input.decidedMs ?? DECIDED_MS);
  db.prepare(
    "INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, source, note, created_at, decided_at) VALUES (?, ?, ?, ?, ?, 'rr', ?, ?, ?)",
  ).run(
    input.id,
    input.kind,
    input.target,
    input.payloadRaw ?? JSON.stringify(input.payload ?? {}),
    status,
    `夹具 ${input.id}`,
    utc(NOW - 40 * DAY),
    decided,
  );
}

function seedDenial(db: Database.Database, denyKind: string, count: number, msAgo: number, prefix: string): void {
  const at = utc(NOW - msAgo);
  for (let i = 0; i < count; i++) {
    db.prepare(
      'INSERT INTO wa_task_runtime_evidence (id, task_id, tool, ok, deny_reason, created_at) VALUES (?, ?, ?, 0, ?, ?)',
    ).run(`${prefix}-${i}`, 't1', 'bash', `deny_kind=${denyKind}; 夹具拒绝`, at);
  }
}

function seedSkillFail(db: Database.Database, name: string, count: number, msAgo: number, prefix: string): void {
  const at = utc(NOW - msAgo);
  for (let i = 0; i < count; i++) {
    db.prepare(
      'INSERT INTO wa_task_runtime_evidence (id, task_id, tool, command, ok, created_at) VALUES (?, ?, ?, ?, 0, ?)',
    ).run(`${prefix}-${i}`, 't1', 'skill', `skill:${name}`, at);
  }
}

/** 四类齐备的夹具：rule better / threshold worse / skill flat / rule insufficient（观察太短）。 */
function seedMixed(db: Database.Database): void {
  seedProposal(db, { id: 'm-rule-better', kind: 'rule', target: 'self_rules.r1', payload: { denyKind: 'r1', windowDays: 30 } });
  seedProposal(db, { id: 'm-thr-worse', kind: 'threshold', target: 'self_threshold.r2', payload: { denyKind: 'r2', windowDays: 30 } });
  seedProposal(db, { id: 'm-skill-flat', kind: 'skill', target: 'self_skills.s1', payload: { name: 's1', windowDays: 30 } });
  seedProposal(db, { id: 'm-rule-early', kind: 'rule', target: 'self_rules.r3', payload: { denyKind: 'r3', windowDays: 30 }, decidedMs: NOW - DAY });
  seedDenial(db, 'r1', 30, 15 * DAY, 'pb1');
  seedDenial(db, 'r1', 5, 5 * DAY, 'pa1');
  seedDenial(db, 'r2', 10, 15 * DAY, 'pw1');
  seedDenial(db, 'r2', 12, 5 * DAY, 'pw2');
  seedDenial(db, 'r3', 5, 12 * 60 * 60 * 1000, 'pe1');
  seedSkillFail(db, 's1', 30, 15 * DAY, 'ps1');
  seedSkillFail(db, 's1', 10, 5 * DAY, 'ps2');
}

// ==================== A：汇总分布 ====================
function runA(): void {
  console.log('\n[A] 改进账分布');
  const db = mkdb();
  seedMixed(db);
  const s = impactSummary(db, { now: NOW });
  eq([s.better, s.flat, s.worse, s.insufficient], [1, 1, 1, 1], '四类各一条（better / flat / worse / insufficient）');
  eq(s.total, 4, '合计 = 已生效提案条数（COUNT(*) 口径，非取样）');
  eq([s.byKind.rule.total, s.byKind.threshold.total, s.byKind.skill.total], [2, 1, 1], '按类摊开：规则 2 / 阈值 1 / 技能 1');
  eq([s.byKind.rule.better, s.byKind.rule.insufficient], [1, 1], '规则类内部：1 好转 + 1 样本不足');
  eq([s.byKind.threshold.worse, s.byKind.skill.flat], [1, 1], '阈值 1 变坏 / 技能 1 持平');
  ok(s.insufficient > 0 && s.flat > 0, '「样本不足」与「无变化」分开计（不互相冒充）');
  eq(s.better + s.flat + s.worse + s.insufficient, s.total, '四类之和 = 合计（无漏算）');

  // 只算某一类
  const onlySkill = impactSummary(db, { now: NOW, kind: 'skill' });
  eq([onlySkill.total, onlySkill.flat], [1, 1], '可按类单独算账');

  // 未生效（pending）不进账
  seedProposal(db, { id: 'm-pending', kind: 'rule', status: 'pending', target: 'self_rules.r9', payload: { denyKind: 'r9', windowDays: 30 } });
  eq(impactSummary(db, { now: NOW }).total, 4, '待审提案不进改进账（只算已生效/已回滚）');
}

// ==================== B：建议回滚是只读标记 ====================
function runB(): void {
  console.log('\n[B] 建议回滚是只读标记');
  const db = mkdb();
  seedMixed(db);
  const inbox = buildKnowledgeInbox(db, { limit: 50, nowMs: NOW });
  eq(inbox.improvements.status, 'ok', '改进账逐条组读取成功');
  const items = inbox.improvements.status === 'ok' ? inbox.improvements.items : [];
  eq(items.length, 4, '三类同尺逐条上屏（rule 2 + threshold 1 + skill 1）');

  const worse = items.find((x) => x.id === 'm-thr-worse');
  eq(worse?.recommendRollback, true, 'worse 提案带「建议回滚」标记');
  eq(worse?.impactReport?.verdict, 'worse', 'worse 标记的来源是同一把尺的结论');
  eq(items.filter((x) => x.id !== 'm-thr-worse').every((x) => x.recommendRollback === undefined), true, '非 worse 提案不带建议回滚');

  // ★ 核心：标记是只读的——库里状态一动不动，且没有任何提案被自动回滚
  const statuses = db.prepare("SELECT id, status FROM wa_self_evolve_proposals ORDER BY id").all() as Array<{ id: string; status: string }>;
  eq(statuses.find((x) => x.id === 'm-thr-worse')?.status, 'applied', 'worse 提案状态仍是 applied（没有自动回滚）');
  eq(statuses.filter((x) => x.status === 'rolled_back').length, 0, '全库零 rolled_back（本模块不写库）');
  ok(items.every((x) => x.status === 'applied'), '读模型原样回带状态（不因建议标记改口）');

  // 既有证据链不回归：规则类老路（rulesInEffect + impact）仍在
  eq(inbox.rulesInEffect.status, 'ok', '既有「已生效的自省规则」组仍在（旧路不删）');
  const rules = inbox.rulesInEffect.status === 'ok' ? inbox.rulesInEffect.items : [];
  ok(rules.length >= 1 && rules.some((x) => x.impact?.verdict === 'better'), '规则类老路仍带 ruleProposalImpact 结论');
}

// ==================== C：空库 / 缺表 ====================
function runC(): void {
  console.log('\n[C] 空库 / 缺表');
  const empty = mkdb();
  const s = impactSummary(empty, { now: NOW });
  eq([s.better, s.flat, s.worse, s.insufficient, s.total], [0, 0, 0, 0, 0], '空库 ⇒ 全 0（查过了，确实没有）');
  const emptyInbox = buildKnowledgeInbox(empty, { limit: 10 });
  eq(emptyInbox.impactSummary.status, 'ok', '空库的改进账读口仍成功');
  eq(emptyInbox.improvements.status === 'ok' ? emptyInbox.improvements.count : -1, 0, '空库逐条组计数为 0');

  // 缺表：如实报错，不回落成「没有改进」
  const noTable = mkdb();
  noTable.prepare('DROP TABLE wa_self_evolve_proposals').run();
  let threw = false;
  try { impactSummary(noTable, { now: NOW }); } catch { threw = true; }
  ok(threw, '缺表 ⇒ impactSummary 抛出（不把读不到写成全 0）');
  const badInbox = buildKnowledgeInbox(noTable, { limit: 10 });
  eq(badInbox.impactSummary.status, 'error', '缺表 ⇒ 读模型的改进账如实 error');
  eq(badInbox.improvements.status, 'error', '缺表 ⇒ 逐条组如实 error（不当作「没有」）');
}

// ==================== D：单条坏载荷不中断 ====================
function runD(): void {
  console.log('\n[D] 单条坏载荷不中断');
  const db = mkdb();
  seedMixed(db);
  seedProposal(db, { id: 'm-bad', kind: 'rule', target: 'self_rules.rbad', payloadRaw: '{不是 JSON' });
  const s = impactSummary(db, { now: NOW });
  eq(s.total, 5, '坏载荷的提案仍进合计（不隐身）');
  eq(s.insufficient, 2, '坏载荷只额外记一笔「样本不足」，其余照算');
  eq([s.better, s.flat, s.worse], [1, 1, 1], '已有结论不被坏载荷带偏');
  const inbox = buildKnowledgeInbox(db, { limit: 50 });
  const items = inbox.improvements.status === 'ok' ? inbox.improvements.items : [];
  const bad = items.find((x) => x.id === 'm-bad');
  ok(bad !== undefined, '坏载荷提案在逐条里如实出现');
  eq(bad?.impactReport?.verdict, 'insufficient', '坏载荷 ⇒ 结论为「样本不足」（不猜变坏）');
  eq(bad?.recommendRollback, undefined, '样本不足不带建议回滚（不误报坏）');
}

// ==================== E：只读卫生与接线 ====================
function runE(): void {
  console.log('\n[E] 只读卫生与接线');
  const read = (rel: string): string => fs.readFileSync(path.join(root, A, rel), 'utf-8');

  const inboxCore = read('src/main/core/knowledge-inbox.ts');
  ok(!inboxCore.includes('decideProposal('), '读模型不调 decideProposal（回滚只走人工闸）');
  ok(inboxCore.includes('recommendRollback'), '读模型带「建议回滚」只读标记');
  ok(inboxCore.includes('impactSummary'), '读模型带改进账汇总');
  ok(inboxCore.includes('rulesInEffect') && inboxCore.includes('ruleProposalImpact'), '既有「已生效规则 + 影响」老路仍在');

  const page = read('renderer/src/pages/InboxPage.tsx');
  ok(page.includes('改进账'), '待办页上屏改进账');
  ok(page.includes('建议回滚'), '待办页 worse 行给「建议回滚」');
  ok(page.includes("admin.selfEvolveDecide(p.id, 'rollback')"), '回滚仍调既有审批台（人闸不动）');
  ok(page.includes('已生效的自省规则'), '既有「已生效的自省规则」区块保留');
  ok(page.includes("p.kind !== 'rule'"), '规则类不重复上屏（同一件事不在两处各说一遍）');
  ok(page.includes('metricLabel'), '计数口径取 main 真源的人话（渲染层不重算）');
}

function main(): void {
  console.log('zx_20261130_2 S5 · 一张改进账 + 建议回滚');
  runA();
  runB();
  runC();
  runD();
  runE();
  console.log(`\n[收口] ${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exitCode = 1;
}

main();
