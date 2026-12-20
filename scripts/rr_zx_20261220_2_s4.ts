/**
 * zx_20261220_2 S4 受控回归 —— 待决提案证据时效复核与上屏。
 *
 * 覆盖（真源直引，固定 nowMs）：
 *   A `buildPendingHealth`：holds / insufficient / unknown、ageDays、stale14、thenEvidence、坏时间不编 0、只读不改状态；
 *   B 读口接线：`buildKnowledgeInbox` 第④组带 health.text；`buildSelfEvolveDigest` 增 pendingHealth 与 summary 同源同值；
 *   C 静态：InboxPage 渲染 health.text、OpsPage 消费 digest.pendingHealth、docs 边界文案（证据已不足/证据未知）在册。
 * 纪律：固定 nowMs 不依赖真实墙钟；断言文案不含失败字形；零网络。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildPendingHealth,
  pendingHealthText,
} from '../apps/worker-ant-desktop/src/main/core/self-evolve-pending-health.js';
import { ensureSelfEvolveTable } from '../apps/worker-ant-desktop/src/main/core/self-evolve.js';
import { buildKnowledgeInbox, pendingProposalCount } from '../apps/worker-ant-desktop/src/main/core/knowledge-inbox.js';
import { buildSelfEvolveDigest } from '../apps/worker-ant-desktop/src/main/core/self-evolve-digest.js';
import { DENIAL_RULE_TEMPLATES } from '../apps/worker-ant-desktop/src/main/core/self-evolve-scan.js';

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
const NOW = Date.parse('2026-12-20T12:00:00Z');
const sqlUtc = (daysAgo: number): string => new Date(NOW - daysAgo * 86400_000).toISOString().slice(0, 19).replace('T', ' ');

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  ensureSelfEvolveTable(db as never);
  db.exec(`
    CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE wa_task_runtime_evidence (id TEXT PRIMARY KEY, created_at TEXT, deny_reason TEXT);
    CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, updated_at TEXT, quality_score REAL, context_json TEXT DEFAULT '{}', status TEXT DEFAULT 'completed');
    CREATE TABLE wa_event_log (id TEXT PRIMARY KEY, event_type TEXT, aggregate_id TEXT, payload TEXT, occurred_at TEXT);
    CREATE TABLE wa_memories (id TEXT PRIMARY KEY, content TEXT, memory_type TEXT, valence TEXT, updated_at TEXT, deleted_at TEXT);
  `);
  return db;
}
function insPending(db: DatabaseSync, id: string, kind: string, target: string, payload: unknown, createdAt: string): void {
  db.prepare('INSERT INTO wa_self_evolve_proposals (id, kind, target, payload_json, status, created_at) VALUES (?,?,?,?,?,?)')
    .run(id, kind, target, JSON.stringify(payload), 'pending', createdAt);
}

function main(): void {
  const db = makeDb();
  // ① 20 天前 pending（denyKind）：30 天内 25 次 → holds；当时 10
  insPending(db, 'p-hold', 'rule', 'self_rules.illegal_char', { text: DENIAL_RULE_TEMPLATES.illegal_char, denyKind: 'illegal_char', windowDays: 30, evidenceCount: 10 }, sqlUtc(20));
  const ev = db.prepare('INSERT INTO wa_task_runtime_evidence (id, created_at, deny_reason) VALUES (?,?,?)');
  for (let i = 0; i < 25; i++) ev.run(`e${i}`, sqlUtc(1), 'deny_kind=illegal_char; x');
  // ② 2 天前 pending（quality_low）：现查 5 < 20 → insufficient
  insPending(db, 'p-insp', 'rule', 'self_rules.quality_low', { text: '质量低', signal: 'quality_low', band: 60, windowDays: 30, evidenceCount: 20 }, sqlUtc(2));
  const tk = db.prepare('INSERT INTO wa_tasks (id, updated_at, quality_score, status) VALUES (?,?,?,?)');
  for (let i = 0; i < 5; i++) tk.run(`t${i}`, sqlUtc(1), 45, 'completed');
  // ③ 坏时间 pending（threshold）→ unknown + ageDays null
  insPending(db, 'p-unk', 'threshold', 'self_healing.daemon_stale_minutes', { current: 10, suggested: 15 }, 'not-a-time');

  console.log('\n【A】buildPendingHealth');
  const health = buildPendingHealth(db as never, { nowMs: NOW });
  eq(health.readable, true, 'A-1 可读');
  eq(health.summary, { total: 3, stale14: 1, insufficient: 1, unknown: 1, holds: 1 }, 'A-2 summary 精确（含 stale14）');
  const hold = health.items.find((x) => x.id === 'p-hold');
  ok(hold?.ageDays === 20 && hold?.verdict === 'holds' && hold?.thenEvidence === 10, 'A-3 holds 项：age=20 / then=10 / verdict=holds', JSON.stringify(hold));
  eq(hold?.now, { status: 'ok', count: 25, threshold: 20 }, 'A-4 holds 项现查 count=25 threshold=20');
  ok(!!hold && hold.text.includes('待决 20 天') && hold.text.includes('当时 10') && hold.text.includes('现在 25') && hold.text.includes('阈值 20'), 'A-5 人话文案含年龄/前后证据/阈值', hold?.text);
  const insp = health.items.find((x) => x.id === 'p-insp');
  ok(insp?.verdict === 'insufficient' && insp?.ageDays === 2 && insp?.now.status === 'ok' && insp.now.count === 5 && insp.now.threshold === 20, 'A-6 insufficient 项：现查 5 < 20', JSON.stringify(insp));
  ok(!!insp && insp.text.includes('证据已不足'), 'A-7 不足项文案含「证据已不足」', insp?.text);
  const unk = health.items.find((x) => x.id === 'p-unk');
  ok(unk?.verdict === 'unknown' && unk?.ageDays === null && unk?.now.status === 'unknown', 'A-8 无现查口径项 unknown + 坏时间 ageDays=null（不编 0）', JSON.stringify(unk));
  ok(!!unk && unk.text.includes('证据未知'), 'A-9 未知项文案含「证据未知」', unk?.text);
  eq(pendingHealthText(hold!), hold!.text, 'A-10 pendingHealthText 纯函数与产出同值');

  // 只读性
  const statusesBefore = db.prepare("SELECT id, status FROM wa_self_evolve_proposals ORDER BY id").all();
  buildPendingHealth(db as never, { nowMs: NOW });
  const statusesAfter = db.prepare("SELECT id, status FROM wa_self_evolve_proposals ORDER BY id").all();
  eq(statusesAfter, statusesBefore, 'A-11 只读：不修改任何提案状态');
  eq(pendingProposalCount(db as never), 3, 'A-12 pendingProposalCount 不因 stale 减少');

  console.log('\n【B】Inbox / Digest 接线');
  const inbox = buildKnowledgeInbox(db as never, { nowMs: NOW, limit: 20 });
  ok(inbox.proposals.status === 'ok' && inbox.proposals.count === 3, 'B-1 knowledge-inbox 第④组读到 3 条 pending');
  const item = inbox.proposals.status === 'ok' ? inbox.proposals.items.find((p) => p.id === 'p-hold') : undefined;
  ok(!!item?.health && item.health.verdict === 'holds' && item.health.ageDays === 20 && item.health.text.includes('现在 25'), 'B-2 第④组每条带 health（与 buildPendingHealth 同源）', JSON.stringify(item?.health));
  const dig = buildSelfEvolveDigest(db as never, { now: NOW });
  ok(dig.pendingHealth.ok, 'B-3 周报 pendingHealth 可读');
  if (dig.pendingHealth.ok) eq(dig.pendingHealth.value.summary, health.summary, 'B-4 周报 pendingHealth.summary 与 buildPendingHealth 同值');

  console.log('\n【C】静态接线');
  const inboxPage = read('apps/worker-ant-desktop/renderer/src/pages/InboxPage.tsx');
  ok(inboxPage.includes('p.health.text'), 'C-1 InboxPage 渲染待审提案 health 文案');
  const opsPage = read('apps/worker-ant-desktop/renderer/src/pages/OpsPage.tsx');
  ok(opsPage.includes('pendingHealth') && opsPage.includes('待决证据复核'), 'C-2 OpsPage 自省周报消费 pendingHealth');
  const healthSrc = read('apps/worker-ant-desktop/src/main/core/self-evolve-pending-health.ts');
  ok(healthSrc.includes('证据已不足') && healthSrc.includes('证据未知'), 'C-3 文案三态在 main 同源');
  db.close();

  console.log(`\n[rr_zx_20261220_2_s4] ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main();
